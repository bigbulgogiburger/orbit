// SM 요청과 SLA - 요청을 받으면 고객사의 SLA 정책으로 응답·해결 기한을 계산해 일감 칸(sla_respond_by·sla_resolve_by)에 넣고,
// 기한 설정은 sla_events('set')로 따로 남긴다(계약의 freshness 는 손대지 않는다). 시계는 App.now 한 곳(G1).
// 하트비트 틱 작업 "sla" 가 기한의 75% 가 지나면 주의(warn), 넘기면 긴급(urgent) 알림을 한 번씩 낸다. 완료·취소된 일감은 보지 않는다.
import type { App } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { maskOrbitAuth } from "../core/auth-secrets.ts";
import { all, jsonCol, one, run, tx } from "../core/db.ts";
import { OrbitError, idOf, oneOfValue, optText, text } from "../core/errors.ts";
import { registerTickTask } from "../core/hooks.ts";
import { notify } from "../notify/notify.ts";
import { getProject } from "../org/projects.ts";
import { PRIORITIES } from "../org/schema.ts";
import { type Priority, type WorkItem, createWork, getWork, maskWorkText } from "../org/work.ts";
import { type SlaClock, type SlaPolicy, findCustomer, getSlaPolicy } from "./customers.ts";
import { SM_KINDS, ensureSism } from "./schema.ts";
import { utc } from "./time.ts";

export type SmKind = (typeof SM_KINDS)[number];
/** 기한 상태: none 기한 없음 · ok 여유 · warn 75% 지남 · breach 넘김(아직 안 끝남) · met 지킴 · missed 늦게 끝남 · closed 취소(판정 안 함). */
export type SlaState = "none" | "ok" | "warn" | "breach" | "met" | "missed" | "closed";
export type SlaTargetName = "respond" | "resolve";

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** 임박 알림을 내는 지점 - 기한까지 걸리는 시간의 75%. */
export const WARN_RATIO = 0.75;

/**
 * start 부터 minutes 분 뒤의 기한. 업무 시간 계산이 아니면 그대로 더한다.
 * 업무 시간이면 월~금, bizStartHour~bizEndHour(UTC+utcOffsetMin 의 벽시계)만 센다 - 업무 시간 밖에 받은 요청은 다음 업무 시작부터 센다.
 * 공휴일은 모른다(주말만 뺀다).
 */
export function addSlaMinutes(start: Date, minutes: number, c: SlaClock): Date {
  if (!Number.isFinite(minutes) || minutes < 0) throw new OrbitError("BAD_INPUT", "시한(분)이 잘못됐어요");
  if (!c.businessHours) return new Date(start.getTime() + minutes * MIN);
  const off = c.utcOffsetMin * MIN;
  let t = start.getTime() + off; // 그 시간대의 벽시계를 UTC 칸에 담아 계산한다
  let left = minutes * MIN;
  // 하루에 최소 1시간은 센다 - 60일 시한도 이 횟수 안에 끝난다.
  for (let guard = 0; guard < 4000; guard++) {
    const d = new Date(t);
    const day0 = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const open = day0 + c.bizStartHour * 60 * MIN;
    const close = day0 + c.bizEndHour * 60 * MIN;
    const dow = d.getUTCDay();
    if (dow === 0 || dow === 6 || t >= close) {
      t = day0 + DAY;
      continue;
    }
    if (t < open) t = open;
    const avail = close - t;
    if (left <= avail) return new Date(t + left - off);
    left -= avail;
    t = day0 + DAY;
  }
  throw new OrbitError("BAD_INPUT", "업무 시간으로 기한을 계산하지 못했어요");
}

/** 기한 상태 하나를 정한다(시계는 부르는 쪽이 준다). doneAt 은 응답·해결한 시각. */
export function slaStateOf(o: { deadline: string | null; warnAt: string | null; doneAt: string | null; closed?: boolean; now: Date }): SlaState {
  if (o.deadline === null) return "none";
  if (o.doneAt !== null) return o.doneAt <= o.deadline ? "met" : "missed";
  if (o.closed === true) return "closed";
  const now = o.now.toISOString();
  if (now > o.deadline) return "breach";
  if (o.warnAt !== null && now >= o.warnAt) return "warn";
  return "ok";
}

/** 기한의 75% 지점. 접수 때 남긴 기한 설정('set')이 지금 기한과 같으면 그 지점을, 아니면(손으로 바꾼 기한) 만든 시각~기한의 75% 를 쓴다. */
function warnAtOf(app: App, w: { id: string; createdAt: string }, target: SlaTargetName, deadline: string | null): string | null {
  if (deadline === null) return null;
  const set = one<{ warn_at: string | null }>(app.db, "SELECT warn_at FROM sla_events WHERE work_item_id = ? AND target = ? AND kind = 'set' AND deadline = ? ORDER BY id DESC LIMIT 1", w.id, target, deadline);
  if (set?.warn_at !== undefined && set.warn_at !== null) return set.warn_at;
  const a = Date.parse(w.createdAt);
  const b = Date.parse(deadline);
  return new Date(a + Math.max(0, b - a) * WARN_RATIO).toISOString();
}

export type SmRequest = {
  workItemId: string;
  projectId: string;
  projectName: string;
  customerId: string | null;
  customerName: string | null;
  title: string;
  kind: string;
  priority: Priority;
  status: string;
  reporter: string;
  receivedAt: string;
  respondBy: string | null;
  resolveBy: string | null;
  respondWarnAt: string | null;
  resolveWarnAt: string | null;
  respondedAt: string | null;
  resolvedAt: string | null;
  respond: SlaState;
  resolve: SlaState;
  policyName: string | null;
  contractNote: string | null;
};

/** 응답·해결 두 기한의 상태(일감 하나). 응답은 "응답함"·진행 중 시각, 해결은 끝(done) 시각으로 판정하고 취소는 판정하지 않는다. */
export function slaOfWork(app: App, w: WorkItem, now: Date): { respond: SlaState; resolve: SlaState; respondWarnAt: string | null; resolveWarnAt: string | null } {
  const respondWarnAt = warnAtOf(app, w, "respond", w.slaRespondBy);
  const resolveWarnAt = warnAtOf(app, w, "resolve", w.slaResolveBy);
  const cancelled = w.status === "cancelled";
  const doneAt = w.status === "done" ? w.resolvedAt : null;
  return {
    respond: slaStateOf({ deadline: w.slaRespondBy, warnAt: respondWarnAt, doneAt: w.respondedAt ?? doneAt, closed: cancelled, now }),
    resolve: slaStateOf({ deadline: w.slaResolveBy, warnAt: resolveWarnAt, doneAt, closed: cancelled, now }),
    respondWarnAt,
    resolveWarnAt,
  };
}

function toRequest(app: App, r: Record<string, unknown>, now: Date): SmRequest {
  const w = getWork(app, String(r.work_item_id));
  const s = slaOfWork(app, w, now);
  const policy = jsonCol<{ name?: string } | null>(r.policy, null);
  return {
    workItemId: w.id,
    projectId: w.projectId,
    projectName: String(r.project_name ?? ""),
    customerId: r.customer_id === null ? null : String(r.customer_id),
    customerName: r.customer_name === null || r.customer_name === undefined ? null : String(r.customer_name),
    title: maskOrbitAuth(app, w.title),
    kind: w.kind,
    priority: w.priority,
    status: w.status,
    reporter: String(r.reporter),
    receivedAt: String(r.received_at),
    respondBy: w.slaRespondBy,
    resolveBy: w.slaResolveBy,
    respondWarnAt: s.respondWarnAt,
    resolveWarnAt: s.resolveWarnAt,
    respondedAt: w.respondedAt,
    resolvedAt: w.resolvedAt,
    respond: s.respond,
    resolve: s.resolve,
    policyName: policy?.name ?? null,
    contractNote: r.contract_note === null ? null : String(r.contract_note),
  };
}

const REQUEST_SELECT = `SELECT r.*, p.name AS project_name, c.name AS customer_name FROM sm_requests r
  JOIN work_items w ON w.id = r.work_item_id JOIN projects p ON p.id = r.project_id LEFT JOIN customers c ON c.id = r.customer_id`;

export function getRequest(app: App, workItemId: string): SmRequest {
  ensureSism(app);
  const r = one<Record<string, unknown>>(app.db, `${REQUEST_SELECT} WHERE r.work_item_id = ?`, workItemId);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `SM 요청이 없어요: ${workItemId}`);
  return toRequest(app, r, app.now());
}

/** 요청 목록 - open 이면 끝나지 않은 것만(우선순위·기한 순). */
export function listRequests(app: App, f: { customerId?: string; projectId?: string; open?: boolean; limit?: number } = {}): SmRequest[] {
  ensureSism(app);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (f.customerId !== undefined) (where.push("r.customer_id = ?"), args.push(f.customerId));
  if (f.projectId !== undefined) (where.push("r.project_id = ?"), args.push(f.projectId));
  if (f.open === true) where.push("w.status NOT IN ('done', 'cancelled')");
  const limit = Math.min(Math.max(f.limit ?? 200, 1), 500);
  const now = app.now();
  return all<Record<string, unknown>>(
    app.db,
    `${REQUEST_SELECT} ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY CASE WHEN w.status IN ('done', 'cancelled') THEN 1 ELSE 0 END, w.priority, COALESCE(w.sla_respond_by, w.sla_resolve_by, '9999'), r.received_at DESC LIMIT ?`,
    ...args,
    limit,
  ).map((r) => toRequest(app, r, now));
}

export type RequestInput = { projectId: unknown; kind: unknown; priority: unknown; title: unknown; body?: unknown; reporter?: unknown };

/**
 * SM 요청 접수 - 일감(kind incident·change·inquiry)을 만들고, 프로젝트의 고객사 SLA 정책으로 기한을 계산한다.
 * 고객사·정책이 없으면 기한 없이 받고 경고를 돌려준다. 계약 기간(UTC 날짜) 밖이면 받되 경고를 남긴다.
 */
export function submitRequest(app: App, i: RequestInput, actor: string): { item: WorkItem; request: SmRequest; warnings: string[]; slaComputed: boolean } {
  ensureSism(app);
  const kind = oneOfValue(i.kind, SM_KINDS, "요청 종류");
  const priority = oneOfValue(i.priority, PRIORITIES, "우선순위");
  const reporter = optText(i.reporter, "요청한 사람", { max: 80 }) ?? "";
  const title = text(i.title, "요청 제목", { max: 200 });
  const received = app.now();
  const receivedAt = received.toISOString();
  return tx(app.db, () => {
    const project = getProject(app, idOf(i.projectId, "프로젝트"));
    const warnings: string[] = [];
    const customer = findCustomer(app, project.customerId);
    if (project.customerId === null) warnings.push("프로젝트에 고객사가 없어 SLA 기한을 계산하지 않았어요");
    else if (customer === null) warnings.push("프로젝트에 연결된 고객사를 찾지 못해 SLA 기한을 계산하지 않았어요");
    let policy: SlaPolicy | null = null;
    if (customer !== null && customer.slaPolicyId === null) warnings.push(`${customer.name}: SLA 정책이 없어 기한을 계산하지 않았어요`);
    if (customer?.slaPolicyId != null) policy = getSlaPolicy(app, customer.slaPolicyId);
    let contractNote: string | null = null;
    const day = receivedAt.slice(0, 10);
    if (customer !== null && customer.contractStart !== null && day < customer.contractStart) contractNote = `계약 시작(${customer.contractStart}) 전에 받은 요청이에요`;
    if (customer !== null && customer.contractEnd !== null && day > customer.contractEnd) contractNote = `계약 기간(${customer.contractEnd}까지)이 끝난 뒤 받은 요청이에요`;
    if (contractNote !== null) warnings.push(`${contractNote}. 계약을 확인하세요. 날짜는 UTC 기준이에요`);

    const target = policy === null ? null : policy.targets[priority];
    const at = (m: number): string | null => (policy === null ? null : addSlaMinutes(received, m, policy).toISOString());
    const respondBy = target === null ? null : at(target.respondMin);
    const resolveBy = target === null ? null : at(target.resolveMin);
    // 75% 지점은 초 단위로 센다 - 분으로 버리면 짧은 시한(2분 → 1분, 50%)에서 임박이 일찍 온다(#484).
    const warnMin = (m: number): number => Math.floor(m * 60 * WARN_RATIO) / 60;
    const respondWarn = target === null ? null : at(warnMin(target.respondMin));
    const resolveWarn = target === null ? null : at(warnMin(target.resolveMin));

    const body = optText(i.body, "본문", { max: 20_000, multiline: true }) ?? "";
    const item = createWork(app, { projectId: project.id, title, body, kind, priority, customerId: customer?.id ?? null, slaRespondBy: respondBy, slaResolveBy: resolveBy }, actor);
    const snapshot = policy === null ? null : JSON.stringify({ id: policy.id, name: policy.name, target, clock: { businessHours: policy.businessHours, bizStartHour: policy.bizStartHour, bizEndHour: policy.bizEndHour, utcOffsetMin: policy.utcOffsetMin } });
    run(
      app.db,
      "INSERT INTO sm_requests (work_item_id, project_id, customer_id, reporter, received_at, policy_id, policy, contract_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      item.id, project.id, customer?.id ?? null, reporter, receivedAt, policy?.id ?? null, snapshot, contractNote,
    );
    if (respondBy !== null) run(app.db, "INSERT INTO sla_events (work_item_id, kind, target, deadline, warn_at, at) VALUES (?, 'set', 'respond', ?, ?, ?)", item.id, respondBy, respondWarn, receivedAt);
    if (resolveBy !== null) run(app.db, "INSERT INTO sla_events (work_item_id, kind, target, deadline, warn_at, at) VALUES (?, 'set', 'resolve', ?, ?, ?)", item.id, resolveBy, resolveWarn, receivedAt);
    audit(app, actor, "sism.request", item.id, { projectId: project.id, kind, priority, customerId: customer?.id ?? null, policyId: policy?.id ?? null, contract: contractNote === null ? "ok" : "outside" });
    app.bus.emit("sism", { id: item.id, projectId: project.id });
    return { item, request: getRequest(app, item.id), warnings, slaComputed: respondBy !== null && resolveBy !== null };
  });
}

/** 첫 응답을 기록한다(사람이 "응답함"을 누름). 이미 응답했으면 그대로 돌려준다. 취소된 일감은 거절. */
export function respondWork(app: App, workItemId: string, actor: string): { item: WorkItem; already: boolean } {
  ensureSism(app);
  return tx(app.db, () => {
    const w = getWork(app, workItemId);
    if (w.respondedAt !== null) return { item: maskWorkText(app, w), already: true };
    if (w.status === "cancelled") throw new OrbitError("CONFLICT", "취소된 이슈에는 응답을 기록하지 않아요");
    const at = app.now().toISOString();
    const n = run(app.db, "UPDATE work_items SET responded_at = ?, updated_at = ?, version = version + 1 WHERE id = ? AND responded_at IS NULL", at, at, w.id);
    if (n !== 1) return { item: maskWorkText(app, getWork(app, w.id)), already: true };
    const item = maskWorkText(app, getWork(app, w.id));
    run(app.db, "INSERT INTO sla_events (work_item_id, kind, target, deadline, warn_at, at) VALUES (?, 'responded', 'respond', ?, NULL, ?)", w.id, w.slaRespondBy, at);
    audit(app, actor, "sism.respond", w.id, { deadline: w.slaRespondBy });
    app.bus.emit("work", { id: w.id, projectId: w.projectId });
    app.bus.emit("sism", { id: w.id, projectId: w.projectId });
    return { item, already: false };
  });
}

const TARGET_TEXT: Readonly<Record<SlaTargetName, string>> = { respond: "응답", resolve: "해결" };

/** 틱 한 바퀴가 보는 일감 수 상한 - 아직 위반 알림을 내지 않은 기한이 가장 이른 것부터. */
export const SLA_SCAN_LIMIT = 2000;

/**
 * 틱 작업 한 바퀴 - 끝나지 않은 일감의 기한을 보고 75% 지남(warn)·넘김(urgent) 알림을 한 번씩 낸다.
 * 같은 (일감, 기한, 단계)는 sla_events 의 유일 색인과 알림 dedupeKey 로 두 번 나가지 않는다. 코드를 실행하지 않는다(무비용).
 */
export function slaTick(app: App, now: Date): { warned: number; breached: number } {
  ensureSism(app);
  let warned = 0;
  let breached = 0;
  // 위반 알림까지 낸 기한(그 기한 그대로)은 더 볼 일이 없다 - 빼지 않으면 오래 열린 위반 일감이 상한을 채워 새 요청이 밀린다.
  // 순서도 "아직 볼 기한" 중 가장 이른 것으로(응답한 일감의 지난 응답 기한이 앞자리를 차지하지 않게).
  const rows = all<{ id: string }>(
    app.db,
    `SELECT id FROM (
       SELECT w.id,
         CASE WHEN w.sla_respond_by IS NOT NULL AND w.responded_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM sla_events e WHERE e.work_item_id = w.id AND e.target = 'respond' AND e.kind = 'breach' AND e.deadline = w.sla_respond_by)
              THEN w.sla_respond_by END AS respond_due,
         CASE WHEN w.sla_resolve_by IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM sla_events e WHERE e.work_item_id = w.id AND e.target = 'resolve' AND e.kind = 'breach' AND e.deadline = w.sla_resolve_by)
              THEN w.sla_resolve_by END AS resolve_due
       FROM work_items w JOIN projects p ON p.id = w.project_id
       WHERE p.archived = 0 AND w.status NOT IN ('done', 'cancelled') AND (w.sla_respond_by IS NOT NULL OR w.sla_resolve_by IS NOT NULL))
     WHERE respond_due IS NOT NULL OR resolve_due IS NOT NULL
     ORDER BY MIN(COALESCE(respond_due, resolve_due), COALESCE(resolve_due, respond_due)) LIMIT ?`,
    SLA_SCAN_LIMIT,
  );
  for (const { id } of rows) {
    tx(app.db, () => {
      const w = getWork(app, id);
      if (w.status === "done" || w.status === "cancelled") return;
      const s = slaOfWork(app, w, now);
      for (const target of ["respond", "resolve"] as const) {
        const state = target === "respond" ? s.respond : s.resolve;
        const deadline = target === "respond" ? w.slaRespondBy : w.slaResolveBy;
        if (deadline === null || (state !== "warn" && state !== "breach")) continue;
        const ins = run(app.db, "INSERT OR IGNORE INTO sla_events (work_item_id, kind, target, deadline, warn_at, at) VALUES (?, ?, ?, ?, NULL, ?)", w.id, state, target, deadline, now.toISOString());
        if (ins !== 1) continue;
        const what = TARGET_TEXT[target];
        const title = maskOrbitAuth(app, w.title).slice(0, 150);
        notify(app, {
          projectId: w.projectId,
          kind: state === "warn" ? "sla.warn" : "sla.breach",
          severity: state === "warn" ? "warn" : "urgent",
          title: state === "warn" ? `SLA ${what} 기한 임박(75% 지남) - ${title}` : `SLA ${what} 기한 넘김 - ${title}`,
          body: `${what} 기한: ${utc(deadline)} (UTC)\n우선순위 ${w.priority}`,
          ref: `#/work/${w.id}`,
          dedupeKey: `sla:${w.id}:${target}:${state}:${deadline}`,
        });
        if (state === "warn") warned++;
        else breached++;
        app.bus.emit("sism", { id: w.id, projectId: w.projectId });
      }
    });
  }
  return { warned, breached };
}

registerTickTask("sla", (app, now) => {
  slaTick(app, now);
});
