// 배송 — notify 가 남긴 알림을 켜진 창구로 보낸다. 창구마다 결과를 sent·ambiguous·refused·failed 로 기록하고(배송 기록 칸 = 창구 id),
// 한 번 기록된 알림은 그 창구로 다시 보내지 않는다(ambiguous 포함 — 중복 방지). 비긴급은 주의력 예산 안에서만, 넘치면 묶음 대기열로.
// 보내는 본문은 비밀 가리기를 한 번 거친다(데몬 환경의 비밀 모양 값 + 창구 비밀 값 + 토큰 모양).
import { type Approval, getApproval } from "../approvals/approvals.ts";
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, one, run, tx } from "../core/db.ts";
import { assertActive, shutdownSignal, shuttingDown } from "../core/drain.ts";
import { type Deliverer, type Notification, ensureNotify, getNotification, recordDelivery } from "../notify/notify.ts";
import { outputMasker, secretValues } from "../runner/secrets.ts";
import type { SendResult } from "./http.ts";
import { sendSlack } from "./slack.ts";
import { type Channel, claimDigest, enqueueDigest, getChannel, isQueued, listChannels, secretOf, setTestResult, takeSlot } from "./store.ts";
import { sendTelegram } from "./telegram.ts";
import { type Outgoing, sendWebhook } from "./webhook.ts";

export type SendOpts = { timeoutMs?: number; signal?: AbortSignal };

/** 비밀 가리기 — 데몬 환경의 비밀 모양 값 + 모든 창구의 비밀 값 + 알려진 토큰 모양. */
export function maskOut(app: App, s: string): string {
  const values = secretValues(app.env);
  for (const ch of listChannels(app)) {
    const v = secretOf(app, ch);
    if (v !== null && v.length >= 4) values.push(v);
  }
  return outputMasker(values)(s);
}

const SEV_TEXT: Readonly<Record<string, string>> = { info: "[알림]", warn: "[주의]", urgent: "[긴급]" };
const APPROVAL_REF = /^#\/approvals\/(apr-[0-9a-z]{1,12}-[0-9a-f]{8})$/;
const REPO_REF = /^#\/projects\/[^/]+\/repos\/[^/]+$/;

/** 알림이 가리키는 승인 카드가 지금 열려 있으면 그 카드(보류 버튼을 붙일 대상). */
function openApprovalOf(app: App, ref: string | null): Approval | null {
  const m = ref === null ? null : APPROVAL_REF.exec(ref);
  if (m === null) return null;
  try {
    const a = getApproval(app, m[1] as string);
    return a.status === "open" ? a : null;
  } catch {
    return null;
  }
}

function outgoingOf(app: App, n: Pick<Notification, "id" | "kind" | "severity" | "title" | "body" | "ref" | "at">): Outgoing {
  return { id: n.id, kind: n.kind, severity: n.severity, title: maskOut(app, n.title), body: maskOut(app, n.body), ref: n.ref, at: n.at };
}

/** 메신저용 글 한 통. 승인 카드면 "승인·거절은 웹에서", git 결정 카드면 "웹에서 답하세요" 만 붙인다. */
export function messageText(o: Outgoing, approval: Approval | null, canHold: boolean): string {
  const lines = [`${SEV_TEXT[o.severity] ?? "[알림]"} ${o.title}`];
  if (o.body.trim() !== "") lines.push(o.body.trim());
  if (approval !== null) lines.push("", canHold ? "승인·거절은 Orbit 웹에서 답하세요. 여기서는 '보류'만 할 수 있어요." : "승인·거절·보류는 Orbit 웹에서 답하세요.");
  else if (o.ref !== null && REPO_REF.test(o.ref)) lines.push("", "결정은 Orbit 웹에서 답하세요.");
  return lines.join("\n");
}

async function sendKind(app: App, ch: Channel, o: Outgoing, approval: Approval | null, opts: SendOpts): Promise<SendResult> {
  const stop = shutdownSignal(app);
  opts = { ...opts, signal: opts.signal === undefined ? stop : AbortSignal.any([stop, opts.signal]) };
  switch (ch.kind) {
    case "webhook":
      return sendWebhook(app, ch, o, opts);
    case "slack":
      return sendSlack(app, ch, messageText(o, approval, false), opts);
    case "telegram": {
      // 보류 버튼은 그 카드의 선택지에 "보류"가 있을 때만 — 없으면 눌러도 접수되지 않으니 버튼 없이 "웹에서 답하세요" 만.
      const hold = approval !== null && approval.options.some((x) => x.answer === "hold") ? approval : null;
      return sendTelegram(app, ch, messageText(o, approval, hold !== null), hold, opts);
    }
  }
}

function delivered(app: App, notificationId: string, channelId: string): boolean {
  ensureNotify(app);
  return one(app.db, "SELECT 1 FROM notification_deliveries WHERE notification_id = ? AND channel = ?", notificationId, channelId) !== undefined;
}

/** 보내기 직전 표식 — 결과를 받기 전에 죽거나 겹쳐 불려도 "모름"으로 남아 다시 보내지 않는다. 결과가 오면 덮어쓴다. */
const IN_FLIGHT = "보내는 중 — 결과를 아직 몰라요(다시 보내지 않아요)"; // DB detail 로 저장·비교하는 고정 표지 — 바꾸지 않는다(ORB-340)

/** 429 등 미배송이 확실한 중단만 되돌린다. 상대가 받았는지 모르는 배송은 ambiguous를 그대로 둔다. */
function deferUnsent(app: App, channelId: string, ns: Notification[], digestDate?: string): void {
  tx(app.db, () => {
    for (const n of ns) {
      run(app.db, "DELETE FROM notification_deliveries WHERE notification_id = ? AND channel = ? AND status = 'ambiguous' AND detail = ?", n.id, channelId, IN_FLIGHT);
      if (digestDate !== undefined) enqueueDigest(app, channelId, n.id);
    }
    if (digestDate !== undefined) run(app.db, "UPDATE attention SET digest_at = NULL WHERE channel_id = ? AND date = ?", channelId, digestDate);
  });
}

export type DeliverOutcome = SendResult | { status: "queued"; detail: string } | null;

/**
 * 알림 하나를 창구 하나로. 이미 기록됐거나(어떤 결과든) 묶음 대기 중이면 아무것도 하지 않는다(null) — 다시 보내지 않는다.
 * 비긴급이 오늘 상한을 넘으면 보내지 않고 묶음 대기열에 넣는다. 보낸 결과는 배송 기록(창구 = 창구 id)으로 남긴다.
 * 자리 잡기·대기열은 첫 await 전에 끝난다(같은 알림이 겹쳐 와도 한 번만 센다).
 */
export async function deliverToChannel(app: App, ch: Channel, n: Notification, opts: SendOpts = {}): Promise<DeliverOutcome> {
  assertActive(app);
  if (delivered(app, n.id, ch.id) || isQueued(app, ch.id, n.id)) return null;
  if (takeSlot(app, ch, n.severity === "urgent") === "queue") {
    enqueueDigest(app, ch.id, n.id);
    app.bus.emit("channel", { id: ch.id });
    return { status: "queued", detail: "오늘 비긴급 상한을 넘어 묶음으로 보내요" };
  }
  const approval = openApprovalOf(app, n.ref);
  recordDelivery(app, n.id, ch.id, "ambiguous", IN_FLIGHT);
  const r = await sendKind(app, ch, outgoingOf(app, n), approval, opts);
  const detail = maskOut(app, r.detail);
  if (r.retryOnRestart) deferUnsent(app, ch.id, [n]);
  else recordDelivery(app, n.id, ch.id, r.status, detail);
  app.bus.emit("channel", { id: ch.id });
  return { status: r.status, detail };
}

/**
 * 이 프로세스가 바깥으로 보내는가 — 데몬 서비스 "gateway-send" 가 켠다. 오래 살지 않는 CLI 는 보내지 않는다(결과를 받기 전에 끝나며 DB 를 닫아
 * "보내는 중(모름)"으로 남고 다시 안 보낸다). CLI 가 남긴 알림은 데몬 틱이 sweepUnsent 로 이어 보낸다.
 */
let sending = false;
export function setGatewaySending(on: boolean): void {
  sending = on;
}
export const gatewaySending = (): boolean => sending;

/** 데몬 틱이 이어 보내는 범위 — 이보다 오래된 알림은 보내지 않는다(창구를 늦게 켜도 지난 알림이 쏟아지지 않게). */
export const SWEEP_WINDOW_MS = 30 * 60_000;

/**
 * 데몬 틱(attention): 보내지 않는 프로세스(CLI)가 남긴 최근 알림을 켜진 창구로 이어 보낸다 — 30분 안이고 창구를 마지막으로 고친 뒤의 것,
 * 그 창구에 배송 기록·묶음 대기가 없는 것만. 보내기 직전 표식(deliverToChannel)이 있어 겹친 틱·배송기가 두 번 보내지 않는다.
 */
export async function sweepUnsent(app: App, opts: SendOpts = {}): Promise<number> {
  ensureNotify(app);
  const since = new Date(app.now().getTime() - SWEEP_WINDOW_MS).toISOString();
  let n = 0;
  for (const ch of listChannels(app, { enabledOnly: true })) {
    if (shuttingDown(app)) break;
    const from = ch.updatedAt > since ? ch.updatedAt : since;
    const ids = all<{ id: string }>(
      app.db,
      `SELECT n.id FROM notifications n WHERE n.at >= ?
         AND NOT EXISTS (SELECT 1 FROM notification_deliveries d WHERE d.notification_id = n.id AND d.channel = ?)
         AND NOT EXISTS (SELECT 1 FROM channel_digest q WHERE q.channel_id = ? AND q.notification_id = n.id)
       ORDER BY n.at LIMIT 50`,
      from, ch.id, ch.id,
    );
    for (const { id } of ids) {
      if (shuttingDown(app)) break;
      try {
        if ((await deliverToChannel(app, ch, getNotification(app, id), opts)) !== null) n++;
      } catch (e) {
        try {
          if (!delivered(app, id, ch.id)) recordDelivery(app, id, ch.id, "failed", maskOut(app, (e as Error).message ?? String(e)));
        } catch {
          /* DB 가 닫혔다 */
        }
      }
    }
  }
  return n;
}

/** notify 에 끼우는 배송기 하나 — 켜진 창구 모두로 나눠 보내고 창구마다 기록한다(자기 이름으로는 기록하지 않는다). 데몬에서만 보낸다. */
export const gatewayDeliverer: Deliverer = async (app, n) => {
  if (!sending) return null;
  const chans = listChannels(app, { enabledOnly: true });
  await Promise.all(
    chans.map(async (ch) => {
      try {
        await deliverToChannel(app, ch, n);
      } catch (e) {
        try {
          if (!delivered(app, n.id, ch.id)) recordDelivery(app, n.id, ch.id, "failed", maskOut(app, (e as Error).message ?? String(e)));
        } catch {
          /* DB 가 닫혔다 */
        }
      }
    }),
  );
  return null;
};

/** 묶음 한 통 — 몇 건이 넘쳤는지와 제목 몇 줄. 자세한 것은 웹에. */
function digestOutgoing(app: App, ns: Notification[]): Outgoing {
  const shown = ns.slice(0, 15).map((n) => `• ${n.title}`);
  const more = ns.length > shown.length ? [`… 그리고 ${ns.length - shown.length}건 더`] : [];
  return outgoingOf(app, {
    id: newId("dgs", app.now()),
    kind: "gateway.digest",
    severity: "info",
    title: `비긴급 알림 ${ns.length}건을 묶어 보내요(오늘 상한을 넘었어요)`,
    body: [...shown, ...more, "", "자세한 내용은 Orbit 웹의 '지금 할 일'에서 보세요."].join("\n"),
    ref: "#/now",
    at: app.now().toISOString(),
  });
}

/**
 * 틱 작업(registerTickTask "attention") — 켜진 창구마다 묶음 대기열을 한 통으로 보낸다(창구마다 UTC 하루 한 통).
 * 대기열은 덩어리 하나로 가져가므로 겹친 틱이 두 번 보내지 않는다. 묶음 결과는 들어 있던 알림마다 배송 기록으로 남는다(모름이어도 다시 안 보냄).
 */
export async function flushDigests(app: App, opts: SendOpts = {}): Promise<{ channelId: string; count: number; status: string }[]> {
  const out: { channelId: string; count: number; status: string }[] = [];
  for (const ch of listChannels(app, { enabledOnly: true })) {
    if (shuttingDown(app)) break;
    const digestDate = app.now().toISOString().slice(0, 10);
    const ids = claimDigest(app, ch);
    if (ids.length === 0) continue;
    const ns: Notification[] = [];
    for (const id of ids) {
      try {
        ns.push(getNotification(app, id));
      } catch {
        /* 지워진 알림 */
      }
    }
    if (ns.length === 0) continue;
    const o = digestOutgoing(app, ns);
    for (const n of ns) recordDelivery(app, n.id, ch.id, "ambiguous", IN_FLIGHT);
    const r = await sendKind(app, ch, o, null, opts);
    const detail = maskOut(app, `묶음(${ns.length}건)으로 보냄 - ${r.detail}`);
    if (r.retryOnRestart) deferUnsent(app, ch.id, ns, digestDate);
    else for (const n of ns) recordDelivery(app, n.id, ch.id, r.status, detail);
    app.bus.emit("channel", { id: ch.id });
    out.push({ channelId: ch.id, count: ns.length, status: r.status });
  }
  return out;
}

/** 시험 발송 — 사람이 누른 한 통. 주의력 예산을 쓰지 않고, 결과는 창구 줄(마지막 시험)과 감사에 남는다. 꺼진 창구도 시험할 수 있다. */
export async function testChannel(app: App, id: string, actor: string, opts: SendOpts = {}): Promise<SendResult> {
  assertActive(app);
  const ch = getChannel(app, id);
  const o = outgoingOf(app, {
    id: newId("tst", app.now()),
    kind: "gateway.test",
    severity: "info",
    title: "Orbit 시험 발송",
    body: `알림 채널 '${ch.name}' 로 알림이 잘 가는지 보는 시험이에요. 메신저로는 알림과 '보류'만 해요 - 승인·거절은 Orbit 웹에서.`,
    ref: null,
    at: app.now().toISOString(),
  });
  const r = await sendKind(app, ch, o, null, opts);
  const detail = maskOut(app, r.detail);
  setTestResult(app, ch.id, r.status, detail);
  audit(app, actor, "channel.test", ch.id, { status: r.status });
  app.bus.emit("channel", { id: ch.id });
  return { status: r.status, detail };
}

export type DeliveryRow = { notificationId: string; title: string; severity: string; kind: string; status: string; detail: string; at: string };

/** 창구 하나의 배송 기록(최근 순) + 묶음 대기 중인 알림. */
export function channelDeliveries(app: App, id: string, limit = 50): { deliveries: DeliveryRow[]; queued: { notificationId: string; title: string; severity: string; queuedAt: string }[] } {
  const ch = getChannel(app, id);
  ensureNotify(app);
  const lim = Math.min(Math.max(limit, 1), 200);
  const rows = app.db
    .prepare(
      `SELECT d.notification_id AS nid, d.status, d.detail, d.at, n.title, n.severity, n.kind FROM notification_deliveries d
       LEFT JOIN notifications n ON n.id = d.notification_id WHERE d.channel = ? ORDER BY d.at DESC LIMIT ?`,
    )
    .all(ch.id, lim) as Record<string, unknown>[];
  const queued = app.db
    .prepare(`SELECT q.notification_id AS nid, q.queued_at, n.title, n.severity FROM channel_digest q LEFT JOIN notifications n ON n.id = q.notification_id WHERE q.channel_id = ? ORDER BY q.queued_at DESC LIMIT ?`)
    .all(ch.id, lim) as Record<string, unknown>[];
  return {
    deliveries: rows.map((r) => ({ notificationId: String(r.nid), title: String(r.title ?? "(지워진 알림)"), severity: String(r.severity ?? "info"), kind: String(r.kind ?? ""), status: String(r.status), detail: String(r.detail), at: String(r.at) })),
    queued: queued.map((r) => ({ notificationId: String(r.nid), title: String(r.title ?? "(지워진 알림)"), severity: String(r.severity ?? "info"), queuedAt: String(r.queued_at) })),
  };
}

/** 창구의 마지막 배송 결과(목록 화면용). */
export function lastDelivery(app: App, channelId: string): { status: string; detail: string; at: string } | null {
  ensureNotify(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT status, detail, at FROM notification_deliveries WHERE channel = ? ORDER BY at DESC LIMIT 1", channelId);
  return r === undefined ? null : { status: String(r.status), detail: String(r.detail), at: String(r.at) };
}
