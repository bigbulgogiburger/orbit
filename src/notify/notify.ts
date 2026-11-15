// 알림 — 사람이 알아야 할 일(깨진 검사·멈춘 run·만료 카드·예산·SLA…)을 한 곳에 남긴다. 웹은 늘 받고(SSE),
// 메신저·webhook 같은 창구는 registerDeliverer 로 끼운다(기본 없음). 같은 dedupeKey 는 한 번만 남는다(같은 경보 반복 방지).
// 배송 결과는 sent·ambiguous·refused·failed 로 따로 남기고, ambiguous(보냈는지 모름)는 다시 보내지 않는다.
import { type App, newId } from "../core/app.ts";
import { afterCommit, all, migrate, one, run } from "../core/db.ts";
import { runForApp, shuttingDown, trackBackground } from "../core/drain.ts";
import { OrbitError, oneOfValue, optText, text } from "../core/errors.ts";

export const SEVERITIES = ["info", "warn", "urgent"] as const;
export type Severity = (typeof SEVERITIES)[number];
export const DELIVERY_STATUSES = ["sent", "ambiguous", "refused", "failed"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

export type Notification = {
  id: string;
  projectId: string | null;
  kind: string;
  severity: Severity;
  title: string;
  body: string;
  /** 화면 안 길(#/…) 또는 대상 id. */
  ref: string | null;
  dedupeKey: string | null;
  at: string;
  readAt: string | null;
  deliveries: { channel: string; status: DeliveryStatus; detail: string; at: string }[];
};

export function ensureNotify(app: App): void {
  migrate(app.db, "notify", [
    `CREATE TABLE notifications (
       id TEXT PRIMARY KEY, project_id TEXT, kind TEXT NOT NULL, severity TEXT NOT NULL CHECK (severity IN ('info','warn','urgent')),
       title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', ref TEXT, dedupe_key TEXT UNIQUE, at TEXT NOT NULL, read_at TEXT)`,
    `CREATE TABLE notification_deliveries (
       notification_id TEXT NOT NULL, channel TEXT NOT NULL, status TEXT NOT NULL CHECK (status IN ('sent','ambiguous','refused','failed')),
       detail TEXT NOT NULL DEFAULT '', at TEXT NOT NULL, PRIMARY KEY (notification_id, channel))`,
    "CREATE INDEX notifications_at ON notifications (at)",
  ]);
}

const KIND = /^[a-z][a-z0-9._-]{0,39}$/;

function toNotification(app: App, r: Record<string, unknown>): Notification {
  const id = String(r.id);
  return {
    id,
    projectId: r.project_id === null ? null : String(r.project_id),
    kind: String(r.kind),
    severity: String(r.severity) as Severity,
    title: String(r.title),
    body: String(r.body),
    ref: r.ref === null ? null : String(r.ref),
    dedupeKey: r.dedupe_key === null ? null : String(r.dedupe_key),
    at: String(r.at),
    readAt: r.read_at === null ? null : String(r.read_at),
    deliveries: all<Record<string, unknown>>(app.db, "SELECT * FROM notification_deliveries WHERE notification_id = ? ORDER BY at", id).map((d) => ({
      channel: String(d.channel),
      status: String(d.status) as DeliveryStatus,
      detail: String(d.detail),
      at: String(d.at),
    })),
  };
}

export type NotifyInput = { projectId?: string | null; kind: string; severity?: Severity; title: string; body?: string; ref?: string | null; dedupeKey?: string | null };

/** 배송기 — 알림 하나를 바깥 창구로 보낸다. 결과를 돌려주면 기록한다. 던지면 failed. */
export type Deliverer = (app: App, n: Notification) => Promise<{ status: DeliveryStatus; detail?: string } | null>;
const deliverers = new Map<string, Deliverer>();

export function registerDeliverer(channel: string, fn: Deliverer): void {
  if (deliverers.has(channel)) throw new Error(`같은 이름의 창구가 있어요: ${channel}`);
  deliverers.set(channel, fn);
}

export function recordDelivery(app: App, notificationId: string, channel: string, status: DeliveryStatus, detail = ""): void {
  ensureNotify(app);
  run(
    app.db,
    "INSERT INTO notification_deliveries (notification_id, channel, status, detail, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(notification_id, channel) DO UPDATE SET status = excluded.status, detail = excluded.detail, at = excluded.at",
    notificationId, channel, oneOfValue(status, DELIVERY_STATUSES, "배송 결과"), detail.slice(0, 500), app.now().toISOString(),
  );
}

/** 알림을 남긴다. 같은 dedupeKey 가 이미 있으면 새로 남기지 않고 그것을 돌려준다(created=false). */
export function notify(app: App, i: NotifyInput): { notification: Notification; created: boolean } {
  ensureNotify(app);
  if (!KIND.test(i.kind)) throw new OrbitError("BAD_INPUT", `알림 종류 모양이 아니에요: ${i.kind}`);
  const severity = i.severity === undefined ? "info" : oneOfValue(i.severity, SEVERITIES, "심각도");
  const title = text(i.title, "알림 제목", { max: 200 });
  const body = optText(i.body, "알림 내용", { max: 4000, multiline: true }) ?? "";
  const dedupeKey = i.dedupeKey === undefined || i.dedupeKey === null ? null : text(i.dedupeKey, "중복 키", { max: 200 });
  if (dedupeKey !== null) {
    const hit = one<Record<string, unknown>>(app.db, "SELECT * FROM notifications WHERE dedupe_key = ?", dedupeKey);
    if (hit !== undefined) return { notification: toNotification(app, hit), created: false };
  }
  const id = newId("ntf", app.now());
  run(
    app.db,
    "INSERT INTO notifications (id, project_id, kind, severity, title, body, ref, dedupe_key, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id, i.projectId ?? null, i.kind, severity, title, body, i.ref ?? null, dedupeKey, app.now().toISOString(),
  );
  const n = getNotification(app, id);
  app.bus.emit("notification", { id, projectId: n.projectId ?? undefined });
  // 밖으로 나가는 배송은 이 알림을 쓴 덩어리가 커밋된 뒤에만(되돌려진 변경의 알림이 나가지 않게).
  afterCommit(app.db, () => deliver(app, n));
  return { notification: n, created: true };
}

function deliver(app: App, n: Notification): void {
  if (shuttingDown(app)) return;
  const id = n.id;
  for (const [channel, fn] of deliverers) {
    trackBackground(app, `notify/${channel}`, runForApp(app, () => fn(app, n))
      .then((r) => {
        if (r !== null) recordDelivery(app, id, channel, r.status, r.detail ?? "");
      })
      .catch((e: unknown) => {
        try {
          recordDelivery(app, id, channel, "failed", (e as Error).message ?? String(e));
        } catch {
          /* DB 가 닫혔다 */
        }
      }));
  }
}

export function getNotification(app: App, id: string): Notification {
  ensureNotify(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM notifications WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `알림이 없어요: ${id}`);
  return toNotification(app, r);
}

export function listNotifications(app: App, f: { projectId?: string; unread?: boolean; minSeverity?: Severity; limit?: number } = {}): Notification[] {
  ensureNotify(app);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (f.projectId !== undefined) (where.push("project_id = ?"), args.push(f.projectId));
  if (f.unread === true) where.push("read_at IS NULL");
  if (f.minSeverity === "warn") where.push("severity IN ('warn','urgent')");
  if (f.minSeverity === "urgent") where.push("severity = 'urgent'");
  const limit = Math.min(Math.max(f.limit ?? 100, 1), 500);
  return all<Record<string, unknown>>(app.db, `SELECT * FROM notifications ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY at DESC LIMIT ?`, ...args, limit).map((r) => toNotification(app, r));
}

export function markRead(app: App, id: string | "all"): number {
  ensureNotify(app);
  const at = app.now().toISOString();
  const n = id === "all" ? run(app.db, "UPDATE notifications SET read_at = ? WHERE read_at IS NULL", at) : run(app.db, "UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL", at, id);
  if (n > 0) app.bus.emit("notification", {});
  return n;
}

