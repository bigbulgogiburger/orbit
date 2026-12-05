// 비용 원장 - run 이 끝나면 그 run 의 사용량·금액을 한 줄(cost_events) 덧붙인다. 고치거나 지우지 않는다(트리거가 막는다).
// 비용은 두뇌가 낸 구조 이벤트(run 의 usage·costUsd·costStatus)에서만 읽는다 - 자연어에서 긁지 않는다(D-025).
// 모르는 값은 0 이 아니다: 가격을 모르면 unpriced, 구독 CLI 는 subscription(금액 합계와 따로), 사용량을 모르면 usage_known=0.
// 두뇌를 부르지 않고 보류로 끝난 run(입장에서 막힘 등)은 none - 정산은 됐지만 쓴 것이 없다. 사용량 없이 성공·실패·취소·회수된 run 은 none 이 아니라 모름.
// 예외: 두뇌 없는 관측 run(고정 읽기·probe 등)은 실패해도 none - 두뇌를 부를 길이 없다(ORB-223). 잘못 들어간 옛 줄은 보정 표로 덧붙여 바로잡는다.
import type { App } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, inTx, migrate, one, run, tx } from "../core/db.ts";
import { getBrain } from "../brains/registry.ts";
import { authOf } from "../brains/auth.ts";
import { isPricingAuth, type Pricing, PRICINGS, pricingAuthOf, pricingFor } from "../brains/pricing.ts";
import { type Run, ensureRuns, getRun } from "../org/runs.ts";

export const BUDGET_SCOPES = ["global", "project", "agent"] as const;
export const BUDGET_METRICS = ["runs", "tokens", "wall_ms", "usd"] as const;
export const BUDGET_WINDOWS = ["day", "month"] as const;
export const COST_STATUSES = ["reported", "estimated", "unpriced", "subscription", "none"] as const;
// 값 매기는 방식은 brains/pricing.ts 가 원본이다(화면도 같이 쓴다, ORB-539).
export { PRICINGS, type Pricing };
/** 두뇌를 부르는 일의 run 종류 - 두뇌 이름이 없어도 이 종류면 예산에 센다(두뇌 이름을 빠뜨려 원장을 비켜 가지 않게). */
export const BUDGETED_RUN_KINDS = ["delegate", "skill-summary", "review", "skill-build", "skill-test", "skill-grade"] as const;

export type BudgetScope = (typeof BUDGET_SCOPES)[number];
export type BudgetMetric = (typeof BUDGET_METRICS)[number];
export type BudgetWindow = (typeof BUDGET_WINDOWS)[number];
export type LedgerStatus = (typeof COST_STATUSES)[number];

export type CostEvent = {
  id: number;
  runId: string;
  agentId: string | null;
  projectId: string | null;
  brain: string | null;
  model: string | null;
  /** null = 모름(0 이 아니다). */
  inTok: number | null;
  outTok: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  wallMs: number;
  usd: number | null;
  status: LedgerStatus;
  usageKnown: boolean;
  /** 실행 횟수(runs) 지표에 1번으로 세는가(ORB-197). 되묻기 대화의 두 번째 턴부터 0 - 대화 하나 = 1번. 다른 지표(토큰·시간·금액)는 줄마다 그대로 센다. */
  countsRun: boolean;
  idempotencyKey: string;
  at: string;
};

const list = (xs: readonly string[]): string => xs.map((x) => `'${x}'`).join(",");
/**
 * 두뇌를 부르지 않는 관측 run(ORB-223) - 고정 읽기·probe·명령 틀 시험·카드 실행. 두뇌 이름이 없고, 두뇌를 부르는 종류가 아니고, 진단이 아니다.
 * 두뇌 실행 횟수에 들지 않고, 실패해도 두뇌 때문에 "가격 모름"이 되지 않는다(SSH 는 none). 클라우드 읽기의 요금 모름만 unpriced 로 남는다. 예산 입장 검사는 그대로(D-028).
 */
export const isBrainlessObserveRun = (r: Pick<Run, "brain" | "kind" | "refs">): boolean =>
  r.brain === null && r.refs?.observe === true && r.refs?.operation !== "diagnosis" && !(BUDGETED_RUN_KINDS as readonly string[]).includes(r.kind);
const BRAINLESS_OBSERVE_SQL = `r.brain IS NULL AND (CASE WHEN json_valid(r.refs) THEN json_extract(r.refs, '$.observe') END) = 1 AND COALESCE((CASE WHEN json_valid(r.refs) THEN json_extract(r.refs, '$.operation') END), '') != 'diagnosis' AND r.kind NOT IN (${list(BUDGETED_RUN_KINDS)})`;
const BRAINLESS_FIX = "ORB-223 두뇌 없는 관측 run — 쓴 것 없음(none), 실행 횟수 아님";
const DEPLOY_FIX = "ORB-235 배포 run — 두뇌 실행이 아님, 쓴 것 없음(none)·실행 횟수 아님";
const DEPLOY_RUN_SQL = `r.brain IS NULL AND (CASE WHEN json_valid(r.refs) THEN json_extract(r.refs, '$.deploy') END) = 1 AND r.kind NOT IN (${list(BUDGETED_RUN_KINDS)})`;
const BUDGETED_SQL = `(r.brain IS NOT NULL OR r.kind IN (${list(BUDGETED_RUN_KINDS)}) OR (CASE WHEN json_valid(r.refs) THEN json_extract(r.refs, '$.observe') END) = 1)`; // GUARD:deploy-budgeted - 배포 run(refs.deploy)은 두뇌를 부르지 않아 원장·미정산에 넣지 않는다(ORB-235)

/** 예산 모듈의 표(정책·원장·사건). 함수 입구에서 부른다. */
export function ensureBudget(app: App): void {
  ensureRuns(app);
  migrate(app.db, "budget", [
    `CREATE TABLE budgets (
       id TEXT PRIMARY KEY,
       scope TEXT NOT NULL CHECK (scope IN (${list(BUDGET_SCOPES)})),
       scope_id TEXT NOT NULL DEFAULT '',
       metric TEXT NOT NULL CHECK (metric IN (${list(BUDGET_METRICS)})),
       win TEXT NOT NULL CHECK (win IN (${list(BUDGET_WINDOWS)})),
       lim REAL NOT NULL CHECK (lim >= 0),
       unlimited INTEGER NOT NULL DEFAULT 0 CHECK (unlimited IN (0, 1)),
       soft_pct INTEGER NOT NULL DEFAULT 80 CHECK (soft_pct BETWEEN 1 AND 100),
       hard_stop INTEGER NOT NULL DEFAULT 1 CHECK (hard_stop IN (0, 1)),
       version INTEGER NOT NULL DEFAULT 1,
       created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
       UNIQUE (scope, scope_id, metric, win));
     CREATE TABLE cost_events (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       run_id TEXT NOT NULL, agent_id TEXT, project_id TEXT, brain TEXT, model TEXT,
       in_tok INTEGER, out_tok INTEGER, cache_read INTEGER, cache_write INTEGER,
       wall_ms INTEGER NOT NULL DEFAULT 0, usd REAL,
       status TEXT NOT NULL CHECK (status IN (${list(COST_STATUSES)})),
       usage_known INTEGER NOT NULL CHECK (usage_known IN (0, 1)),
       idempotency_key TEXT NOT NULL UNIQUE, at TEXT NOT NULL);
     CREATE INDEX cost_events_at ON cost_events(at);
     CREATE INDEX cost_events_project ON cost_events(project_id, at);
     CREATE INDEX cost_events_agent ON cost_events(agent_id, at);
     CREATE TRIGGER cost_events_no_update BEFORE UPDATE ON cost_events BEGIN SELECT RAISE(ABORT, 'cost_events is append-only'); END;
     CREATE TRIGGER cost_events_no_delete BEFORE DELETE ON cost_events BEGIN SELECT RAISE(ABORT, 'cost_events is append-only'); END;
     CREATE TABLE budget_incidents (
       id TEXT PRIMARY KEY, budget_id TEXT NOT NULL, window_key TEXT NOT NULL,
       level TEXT NOT NULL CHECK (level IN ('soft', 'hard')),
       opened_at TEXT NOT NULL, resolved_at TEXT, resolved_by TEXT, resolution TEXT, approval_id TEXT);
     CREATE UNIQUE INDEX budget_incidents_one_open ON budget_incidents(budget_id, window_key, level) WHERE resolved_at IS NULL;
     CREATE INDEX budget_incidents_budget ON budget_incidents(budget_id, opened_at);`,
    // ORB-197: 실행 횟수 지표만 되묻기 대화 하나를 1번으로 센다. 기존 줄은 기본값 1 - 과거 집계가 바뀌지 않는다(ADD COLUMN 은 UPDATE 가 아니라 추가만 트리거에 걸리지 않는다).
    `ALTER TABLE cost_events ADD COLUMN counts_run INTEGER NOT NULL DEFAULT 1 CHECK (counts_run IN (0, 1))`,
    // ORB-223: 원장 줄은 고치지 않고 보정을 덧붙인다 - 읽기는 보정이 있으면 그 값을 쓰는 보기(cost_ledger)로 한다.
    // 되돌리기: cost_event_fixes 의 그 줄을 지우면 원래 값으로 읽힌다(원장 줄은 그대로다). 옛 줄 보정은 repairLedger 가 한다.
    `CREATE TABLE cost_event_fixes (
       event_id INTEGER PRIMARY KEY REFERENCES cost_events(id),
       status TEXT NOT NULL CHECK (status IN (${list(COST_STATUSES)})),
       counts_run INTEGER NOT NULL CHECK (counts_run IN (0, 1)),
       usage_known INTEGER CHECK (usage_known IS NULL OR usage_known = 1),
       reason TEXT NOT NULL, at TEXT NOT NULL);
     CREATE VIEW cost_ledger AS
       SELECT c.id, c.run_id, c.agent_id, c.project_id, c.brain, c.model,
              CASE WHEN f.usage_known = 1 THEN COALESCE(c.in_tok, 0) ELSE c.in_tok END AS in_tok,
              CASE WHEN f.usage_known = 1 THEN COALESCE(c.out_tok, 0) ELSE c.out_tok END AS out_tok,
              CASE WHEN f.usage_known = 1 THEN COALESCE(c.cache_read, 0) ELSE c.cache_read END AS cache_read,
              CASE WHEN f.usage_known = 1 THEN COALESCE(c.cache_write, 0) ELSE c.cache_write END AS cache_write,
              c.wall_ms, c.usd, COALESCE(f.status, c.status) AS status, COALESCE(f.usage_known, c.usage_known) AS usage_known,
              c.idempotency_key, c.at, COALESCE(f.counts_run, c.counts_run) AS counts_run
         FROM cost_events c LEFT JOIN cost_event_fixes f ON f.event_id = c.id;`,
    // ORB-235(Codex 묶음 C1 r1 MAJOR): 보정된 옛 배포 줄은 두뇌 실행이 아니므로 걸린 시간(wall_ms)도 0 - 실행 횟수만 빼면
    // 시간 한도 정책에서 맡기기가 계속 막힌다. 원장 줄은 그대로 두고 보기만 다시 만든다(보정을 지우면 원래 값으로 읽힌다).
    `DROP VIEW cost_ledger;
     CREATE VIEW cost_ledger AS
       SELECT c.id, c.run_id, c.agent_id, c.project_id, c.brain, c.model,
              CASE WHEN f.usage_known = 1 THEN COALESCE(c.in_tok, 0) ELSE c.in_tok END AS in_tok,
              CASE WHEN f.usage_known = 1 THEN COALESCE(c.out_tok, 0) ELSE c.out_tok END AS out_tok,
              CASE WHEN f.usage_known = 1 THEN COALESCE(c.cache_read, 0) ELSE c.cache_read END AS cache_read,
              CASE WHEN f.usage_known = 1 THEN COALESCE(c.cache_write, 0) ELSE c.cache_write END AS cache_write,
              CASE WHEN f.reason = '${DEPLOY_FIX}' THEN 0 ELSE c.wall_ms END AS wall_ms,
              c.usd, COALESCE(f.status, c.status) AS status, COALESCE(f.usage_known, c.usage_known) AS usage_known,
              c.idempotency_key, c.at, COALESCE(f.counts_run, c.counts_run) AS counts_run
         FROM cost_events c LEFT JOIN cost_event_fixes f ON f.event_id = c.id;`,
  ]);
  repairOnce(app);
}

const repaired = new WeakSet<object>();
const repairListeners: ((app: App) => void)[] = [];
/** 옛 줄을 바로잡은 직후(같은 덩어리 안) 부를 일 - 예산 정책 쪽이 열린 hard 사건을 다시 보려고 등록한다. */
export function onLedgerRepaired(fn: (app: App) => void): void {
  repairListeners.push(fn);
}
const checkListeners: ((app: App) => void)[] = [];
/** 프로세스마다 DB 하나에 한 번, 옛 줄 보정을 마친 뒤(고칠 줄이 없어도) 부를 일 - 이미 보정된 DB 의 남은 경고·멈춤 사건을 다시 보려고 등록한다(ORB-230·235). */
export function onLedgerChecked(fn: (app: App) => void): void {
  checkListeners.push(fn);
}

/**
 * ORB-223 이전에 잘못 들어간 원장 줄을 보정 표에 덧붙여 바로잡는다(원장 줄은 그대로). 두뇌 없는 관측 run 의 줄이 대상이다:
 * 실행 횟수에서 빼고(counts_run 0), 두뇌 사용량 모름(usage_known 0)은 0 으로(두뇌가 없다), 금액 0 이 확실한 줄(보고 $0 - SSH 읽기·카드 실행, 또는 SSH 원천의 가격 모름 - 읽기·probe 실패)은 none 으로.
 * 클라우드(CloudWatch·명령 틀) 읽기의 가격 모름은 클라우드 쪽 요금을 정말 모르므로 그대로 둔다(D-025 - 모름을 0 으로 치지 않는다).
 * 이미 맞는 줄은 건드리지 않아 몇 번 불러도 같다. 바로잡은 줄이 있으면 감사에 남긴다. 관측 원천 표는 관측 모듈 것이라 import 하지 않고 있을 때만 SQL 로 읽는다.
 */
export function repairLedger(app: App): number {
  ensureBudget(app);
  const hasSources = one(app.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'observe_sources'") !== undefined;
  const sshSource = hasSources
    ? `EXISTS (SELECT 1 FROM observe_sources s WHERE s.id = (CASE WHEN json_valid(r.refs) THEN json_extract(r.refs, '$.sourceId') END)
         AND (CASE WHEN json_valid(s.data) THEN json_extract(s.data, '$.connection.kind') END) = 'ssh')`
    : "0";
  const rows = all<{ id: number; status: string; next: string }>(
    app.db,
    `SELECT c.id, c.status, CASE WHEN c.status = 'reported' AND COALESCE(c.usd, 0) = 0 THEN 'none'
                                 WHEN c.status = 'unpriced' AND ${sshSource} THEN 'none' ELSE c.status END AS next
       FROM cost_events c JOIN runs r ON r.id = c.run_id
      WHERE ${BRAINLESS_OBSERVE_SQL} AND NOT EXISTS (SELECT 1 FROM cost_event_fixes f WHERE f.event_id = c.id)
        AND (c.counts_run = 1 OR c.usage_known = 0 OR (c.status = 'reported' AND COALESCE(c.usd, 0) = 0) OR (c.status = 'unpriced' AND ${sshSource}))`,
  ); // 상한 없음 - 한 번에 다 바로잡는다(일부만 고치고 "끝남"으로 기억하면 남은 줄이 계속 예산을 먹는다)
  // ORB-235 이전의 배포 run 줄 - 배포는 두뇌를 부르지 않는다(원장에 새로 들지 않는다). 옛 줄도 실행 횟수에서 빼고 쓴 것 없음(none)으로.
  const deploys = all<{ id: number; status: string }>(
    app.db,
    `SELECT c.id, c.status FROM cost_events c JOIN runs r ON r.id = c.run_id
      WHERE ${DEPLOY_RUN_SQL} AND NOT EXISTS (SELECT 1 FROM cost_event_fixes f WHERE f.event_id = c.id)`,
  ); // GUARD:orb235-old-deploy-rows
  if (rows.length === 0 && deploys.length === 0) return 0;
  const at = app.now().toISOString();
  tx(app.db, () => {
    // 두뇌 없는 run 의 두뇌 사용량은 0 이 확실하다 - 사용량 모름(usage_known 0)도 함께 바로잡는다.
    for (const x of rows) run(app.db, "INSERT INTO cost_event_fixes (event_id, status, counts_run, usage_known, reason, at) VALUES (?, ?, 0, 1, ?, ?)", x.id, x.next, BRAINLESS_FIX, at);
    if (rows.length > 0) audit(app, "system", "budget.ledger.fix", "cost_events", { reason: BRAINLESS_FIX, fixed: rows.length, toNone: rows.filter((x) => x.next !== x.status).length, eventIds: rows.slice(0, 200).map((x) => x.id) });
    for (const x of deploys) run(app.db, "INSERT INTO cost_event_fixes (event_id, status, counts_run, usage_known, reason, at) VALUES (?, 'none', 0, 1, ?, ?)", x.id, DEPLOY_FIX, at);
    if (deploys.length > 0) audit(app, "system", "budget.ledger.fix", "cost_events", { reason: DEPLOY_FIX, fixed: deploys.length, toNone: deploys.filter((x) => x.status !== "none").length, eventIds: deploys.slice(0, 200).map((x) => x.id) });
    // 잘못 센 사용량으로 열린 사건을 다시 본다(정책·사건은 budget.ts 몫이라 거기서 등록한다).
    for (const fn of repairListeners) fn(app);
  });
  app.bus.emit("budget", {});
  return rows.length + deploys.length;
}

/** 프로세스마다 DB 하나에 한 번 - 바깥 덩어리 밖에서 예산 모듈을 처음 쓸 때 옛 줄을 바로잡는다(덩어리 안이면 되돌려질 수 있어 다음 기회로 미룬다). */
function repairOnce(app: App): void {
  if (repaired.has(app.db) || inTx(app.db)) return;
  repaired.add(app.db);
  repairLedger(app);
  for (const fn of checkListeners) fn(app);
}

// ── 창(window) - 하루·한 달은 로컬 자정이 아니라 UTC 로 자른다. ──

export function windowKey(win: BudgetWindow, now: Date): string {
  const iso = now.toISOString();
  return win === "day" ? iso.slice(0, 10) : iso.slice(0, 7);
}

/** 창의 [시작, 끝) - ISO 글자로 비교한다(모두 toISOString 모양이라 글자 순서 = 시간 순서). */
export function windowRange(win: BudgetWindow, now: Date): { start: string; end: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const start = win === "day" ? new Date(Date.UTC(y, m, now.getUTCDate())) : new Date(Date.UTC(y, m, 1));
  const end = win === "day" ? new Date(Date.UTC(y, m, now.getUTCDate() + 1)) : new Date(Date.UTC(y, m + 1, 1));
  return { start: start.toISOString(), end: end.toISOString() };
}

// ── 원장 쓰기 ──

const sv = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const nv = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const toEvent = (r: Record<string, unknown>): CostEvent => ({
  id: Number(r.id),
  runId: String(r.run_id),
  agentId: sv(r.agent_id),
  projectId: sv(r.project_id),
  brain: sv(r.brain),
  model: sv(r.model),
  inTok: nv(r.in_tok),
  outTok: nv(r.out_tok),
  cacheRead: nv(r.cache_read),
  cacheWrite: nv(r.cache_write),
  wallMs: Number(r.wall_ms),
  usd: nv(r.usd),
  status: String(r.status) as LedgerStatus,
  countsRun: r.counts_run === undefined || r.counts_run === null ? true : Number(r.counts_run) === 1,
  usageKnown: Number(r.usage_known) === 1,
  idempotencyKey: String(r.idempotency_key),
  at: String(r.at),
});

export const isBudgetedRun = (r: Pick<Run, "brain" | "kind"> & { refs?: Run["refs"] }): boolean => r.brain !== null || r.refs?.observe === true || (BUDGETED_RUN_KINDS as readonly string[]).includes(r.kind);

/**
 * 두뇌 프로필의 값 매기는 방식. 정해 둔 글(options.pricing)이 이기고, 없으면 로그인 방식에서 따라온다(ORB-539 - 이 PC 로그인은 구독, API 키는 쓴 만큼).
 * 읽을 때 정한다 - 저장된 프로필·옛 원장 줄은 고치지 않는다. 두뇌가 지워졌으면 unknown.
 * run 이 두뇌를 부를 때의 로그인 방식을 남겼으면(refs.brainAuth) 그것을 쓴다 - 도는 사이 프로필을 바꿔도 그때의 방식으로 센다.
 * 기본으로 따라온 구독은 그 run 에 리뷰 비용이 더해졌으면(refs.reviewSpend) 쓰지 않는다 - 리뷰 모델의 API 요금이 구독에 묻혀 금액 예산에서 빠지지 않게.
 */
export function pricingOf(app: App, brain: string | null, at: { authMode?: unknown; reviewSpend?: unknown; reviewOnlySpend?: unknown } = {}): { pricing: Pricing; model: string | null } {
  if (brain === null) return { pricing: "unknown", model: null };
  try {
    const p = getBrain(app, brain);
    const mode = isPricingAuth(at.authMode) ? at.authMode : pricingAuthOf(p.kind, authOf(p).mode, p.envAllow);
    const f = pricingFor(p.options.pricing, mode);
    // 이때 run 의 금액은 위임이 리뷰 몫만 남긴다(본 실행은 구독 - ORB-542, delegate.ts finish). 위임이 리뷰 몫만 남겼다고 표시한 run(refs.reviewOnlySpend)은
    // 정산할 때 가격 글이 바뀌었어도 구독으로 빼지 않는다 - 리뷰 금액이 금액 예산에서 빠지지 않게(ORB-542 Codex r1).
    if (at.reviewSpend === true && (at.reviewOnlySpend === true || (f.source === "default" && f.pricing === "subscription_included"))) return { pricing: "unknown", model: p.model };
    return { pricing: f.pricing, model: p.model };
  } catch {
    return { pricing: "unknown", model: null };
  }
}

const tok = (v: unknown): number | null => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? v : null);

/**
 * 두뇌를 부르지 않고 끝났다고 볼 수 있는 run - 사용량이 없고, 보류(held)로 끝났는데 비용 상태가 none(입장·probe 에서 막힘)이거나 두뇌를 쓸 수 없었음(unavailable).
 * 성공·실패·취소로 끝났는데 사용량이 없는 run 은 두뇌를 불렀을 수 있다 - 회수된 run(orphaned·lease-expired)은 endRun 이 비용 상태를 none 으로 채운다.
 * 이런 run 을 "쓴 것 없음"으로 치지 않고 사용량 모름으로 둔다(D-025: 모르는 값은 0 이 아니다).
 * 예외: 위임이 모델을 띄우기 전에 끝났다고 남긴 서버 표지(refs.brainNotCalled - 연결 확인 중 멈춤 · 준비 단계 unavailable)는 쓴 것 없음이다(ORB-542).
 */
const brainNotCalled = (r: Run): boolean => r.usage === null && ((r.status === "held" && r.costStatus === "none") || r.outcome === "unavailable" || r.refs?.brainNotCalled === true);

/** run 하나의 원장 줄 내용을 정한다(쓰지 않는다). */
export function costOf(app: App, r: Run): Omit<CostEvent, "id" | "idempotencyKey" | "at" | "runId" | "agentId" | "projectId" | "brain" | "countsRun"> {
  const { pricing, model } = pricingOf(app, r.brain, { authMode: r.refs?.brainAuth, reviewSpend: r.refs?.reviewSpend, reviewOnlySpend: r.refs?.reviewOnlySpend });
  const wallMs = r.endedAt === null ? 0 : Math.max(0, Date.parse(r.endedAt) - Date.parse(r.startedAt)) || 0;
  if (brainNotCalled(r)) {
    return { model, inTok: 0, outTok: 0, cacheRead: 0, cacheWrite: 0, wallMs, usd: null, status: "none", usageKnown: true };
  }
  // 두뇌 없는 관측 run(ORB-223): 두뇌 사용량은 0 이 확실하다. 금액은 서버가 startRun 때 적은 연결 종류로만 정한다 - SSH 는 0(none),
  // 그 밖(CloudWatch·명령 틀, 연결 종류를 모르는 옛 run)은 클라우드 요금을 모른다(unpriced, D-025). 끝낸 쪽의 costStatus 는 보지 않는다(회수된 run 은 기본값 none 이다).
  if (isBrainlessObserveRun(r)) {
    return { model, inTok: 0, outTok: 0, cacheRead: 0, cacheWrite: 0, wallMs, usd: null, status: r.refs?.connection === "ssh" ? "none" : "unpriced", usageKnown: true };
  }
  const u = r.usage;
  // 네 칸 중 하나라도 모르거나 이상하면 사용량 전체를 모름으로 둔다(일부만 0 으로 채우지 않는다).
  const parts = u === null ? [null] : [tok(u.in), tok(u.out), tok(u.cacheRead), tok(u.cacheWrite)];
  const vals = parts.every((x): x is number => x !== null) ? parts : null;
  const usd = typeof r.costUsd === "number" && Number.isFinite(r.costUsd) && r.costUsd >= 0 ? r.costUsd : null;
  const status: LedgerStatus = pricing === "subscription_included" || r.costStatus === "subscription" ? "subscription" : usd !== null ? (r.costStatus === "reported" ? "reported" : "estimated") : "unpriced";
  return {
    model,
    inTok: vals?.[0] ?? null,
    outTok: vals?.[1] ?? null,
    cacheRead: vals?.[2] ?? null,
    cacheWrite: vals?.[3] ?? null,
    wallMs,
    usd,
    status,
    usageKnown: vals !== null,
  };
}

export const runCostKey = (runId: string): string => `run:${runId}`;

/** run 이 속한 되묻기 대화 id - 서버가 startRun 때만 적는 refs.clarify.id(요청 본문에서 오지 않는다). 아니면 null. */
export function conversationOf(r: Pick<Run, "refs">): string | null {
  const c = r.refs?.clarify;
  if (typeof c !== "object" || c === null) return null;
  const id = (c as { id?: unknown }).id;
  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * 그 대화의 다른 run 이 이미 실행 1번으로 정산됐나 - 원장에 counts_run=1 이고 두뇌를 부른(status != none) 줄이 있을 때만.
 * 같은 귀속(agent_id)일 때만 인정한다(ORB-313) - 에이전트 없이 정산된 옛 일감 대화 턴은 그 에이전트 몫의 1번이 아니다(더 센다).
 */
export function conversationCharged(app: App, conversationId: string, exceptRunId: string | null = null, agentId: string | null = null): boolean {
  ensureBudget(app);
  return one(
    app.db,
    `SELECT 1 FROM cost_ledger c JOIN runs r ON r.id = c.run_id
      WHERE c.counts_run = 1 AND c.status != 'none' AND r.id != ? AND c.agent_id IS ?
        AND (CASE WHEN json_valid(r.refs) THEN json_extract(r.refs, '$.clarify.id') END) = ? LIMIT 1`,
    exceptRunId ?? "", agentId, conversationId,
  ) !== undefined;
}

/**
 * 입장에서 runs 지표의 "+1" 을 빼도 되나(ORB-197) - 호출하는 쪽이 넘긴 chargedRun 을 원장에서 다시 확인한다:
 * 그 run 이 같은 대화(refs.clarify.id)이고, 원장에 실행 1번(counts_run=1)으로 두뇌를 부른 줄(status != none)이 있어야 한다. 하나라도 아니면 false(더 센다).
 */
export function conversationContinues(app: App, c: { id: string; chargedRun: string | null } | undefined, agentId: string | null = null): boolean {
  if (c === undefined || c.chargedRun === null || typeof c.id !== "string" || c.id === "") return false;
  ensureBudget(app);
  let r: Run;
  try { r = getRun(app, c.chargedRun); } catch { return false; }
  if (conversationOf(r) !== c.id) return false;
  const ev = costOfRun(app, c.chargedRun);
  // 같은 귀속(agent_id)으로 정산된 run 일 때만(ORB-313) - 귀속이 다르면 이번 범위에서는 아직 1번을 안 냈다.
  return ev !== null && ev.countsRun && ev.status !== "none" && ev.agentId === agentId;
}

export function costOfRun(app: App, runId: string): CostEvent | null {
  ensureBudget(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM cost_ledger WHERE idempotency_key = ?", runCostKey(runId));
  return r === undefined ? null : toEvent(r);
}

/** run 여럿의 원장 상태(보정 반영) - 화면이 구독 run 을 금액 대신 '구독'으로 보이게(ORB-539). 원장 줄이 없는 run 은 빠진다. */
export function ledgerStatusOfRuns(app: App, runIds: readonly string[]): Map<string, LedgerStatus> {
  const out = new Map<string, LedgerStatus>();
  if (runIds.length === 0) return out;
  ensureBudget(app);
  for (let i = 0; i < runIds.length; i += 200) {
    const keys = runIds.slice(i, i + 200).map(runCostKey);
    const rows = all<{ run_id: string; status: string }>(app.db, `SELECT run_id, status FROM cost_ledger WHERE idempotency_key IN (${keys.map(() => "?").join(",")})`, ...keys);
    for (const r of rows) if ((COST_STATUSES as readonly string[]).includes(r.status)) out.set(String(r.run_id), r.status as LedgerStatus);
  }
  return out;
}

/**
 * 끝난 run 의 원장 줄을 남긴다(멱등 - 같은 run 은 한 줄). 아직 도는 run·두뇌를 부르지 않는 종류의 run 은 null.
 * 이미 있으면 그 줄을 돌려준다(created=false).
 */
export function recordRunCost(app: App, runId: string): { event: CostEvent; created: boolean } | null {
  ensureBudget(app);
  const had = costOfRun(app, runId);
  if (had !== null) return { event: had, created: false };
  const r = getRun(app, runId);
  if (r.status === "running" || !isBudgetedRun(r)) return null;
  const c = costOf(app, r);
  // 되묻기 대화(refs.clarify.id)의 턴은 같은 대화의 다른 run 이 이미 1번으로 정산됐으면 0 - 대화 하나 = 실행 1번(ORB-197).
  // 앞선 run 이 두뇌를 부르지 못하고 끝났으면(status none - 세지 않음) 이 run 이 1번을 맡는다. 대화가 아닌 run 은 늘 1.
  const conv = conversationOf(r);
  // 두뇌 없는 관측 run 은 두뇌 실행 횟수에 들지 않는다(ORB-223) - 입장 검사는 그대로 받는다(D-028).
  const countsRun = !isBrainlessObserveRun(r) && (conv === null || !conversationCharged(app, conv, r.id, r.agentId));
  const n = run(
    app.db,
    `INSERT INTO cost_events (run_id, agent_id, project_id, brain, model, in_tok, out_tok, cache_read, cache_write, wall_ms, usd, status, usage_known, counts_run, idempotency_key, at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING`,
    r.id, r.agentId, r.projectId, r.brain, c.model, c.inTok, c.outTok, c.cacheRead, c.cacheWrite, c.wallMs, c.usd, c.status, c.usageKnown ? 1 : 0, countsRun ? 1 : 0, runCostKey(r.id), r.endedAt ?? app.now().toISOString(),
  );
  const ev = costOfRun(app, runId);
  if (ev === null) return null;
  if (n === 1) app.bus.emit("budget", { id: r.id, projectId: r.projectId ?? undefined });
  return { event: ev, created: n === 1 };
}

/** 끝났는데 원장 줄이 없는 run(듣는 쪽이 실패했거나 예산 모듈이 붙기 전에 끝남). 틱이 다시 적는다. */
export function missingCostRuns(app: App, limit = 200): string[] {
  ensureBudget(app);
  return all<{ id: string }>(
    app.db,
    `SELECT r.id FROM runs r WHERE r.status != 'running' AND ${BUDGETED_SQL}
       AND NOT EXISTS (SELECT 1 FROM cost_events c WHERE c.idempotency_key = 'run:' || r.id)
     ORDER BY r.ended_at LIMIT ?`,
    limit,
  ).map((x) => x.id);
}

// ── 원장 읽기 ──

export type ScopeRef = { scope: BudgetScope; scopeId: string | null };

function scopeSql(s: ScopeRef, alias = ""): { sql: string; args: string[] } {
  const p = alias === "" ? "" : `${alias}.`;
  if (s.scope === "project") return { sql: ` AND ${p}project_id = ?`, args: [s.scopeId ?? ""] };
  if (s.scope === "agent") return { sql: ` AND ${p}agent_id = ?`, args: [s.scopeId ?? ""] };
  return { sql: "", args: [] };
}

export type UsageSum = {
  runs: number;
  tokens: number;
  wallMs: number;
  /** 보고·추정 금액 합(구독은 따로). */
  usd: number;
  unpriced: number;
  unknownUsage: number;
  subscription: number;
  subscriptionUsd: number;
  events: number;
};

const SUM_COLS = `COUNT(CASE WHEN status != 'none' AND counts_run = 1 THEN 1 END) AS runs,
  COALESCE(SUM(COALESCE(in_tok, 0) + COALESCE(out_tok, 0) + COALESCE(cache_read, 0) + COALESCE(cache_write, 0)), 0) AS tokens,
  COALESCE(SUM(wall_ms), 0) AS wall_ms,
  COALESCE(SUM(CASE WHEN status IN ('reported', 'estimated') THEN usd END), 0) AS usd,
  COUNT(CASE WHEN status = 'unpriced' THEN 1 END) AS unpriced,
  COUNT(CASE WHEN usage_known = 0 THEN 1 END) AS unknown_usage,
  COUNT(CASE WHEN status = 'subscription' THEN 1 END) AS subscription,
  COALESCE(SUM(CASE WHEN status = 'subscription' THEN usd END), 0) AS subscription_usd,
  COUNT(*) AS events`;

const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;
const toSum = (r: Record<string, unknown> | undefined): UsageSum => ({
  runs: Number(r?.runs ?? 0),
  tokens: Number(r?.tokens ?? 0),
  wallMs: Number(r?.wall_ms ?? 0),
  usd: round6(Number(r?.usd ?? 0)),
  unpriced: Number(r?.unpriced ?? 0),
  unknownUsage: Number(r?.unknown_usage ?? 0),
  subscription: Number(r?.subscription ?? 0),
  subscriptionUsd: round6(Number(r?.subscription_usd ?? 0)),
  events: Number(r?.events ?? 0),
});

/** 범위·기간의 사용 합계. */
export function usageSum(app: App, s: ScopeRef, from: string, to: string): UsageSum {
  ensureBudget(app);
  const w = scopeSql(s);
  return toSum(one<Record<string, unknown>>(app.db, `SELECT ${SUM_COLS} FROM cost_ledger WHERE at >= ? AND at < ?${w.sql}`, from, to, ...w.args));
}

export const metricValue = (u: UsageSum, metric: BudgetMetric): number => (metric === "runs" ? u.runs : metric === "tokens" ? u.tokens : metric === "wall_ms" ? u.wallMs : u.usd);

/** 기간의 두뇌별·프로젝트별 합계. */
export function usageBy(app: App, by: "brain" | "project_id", from: string, to: string): (UsageSum & { key: string | null })[] {
  ensureBudget(app);
  const col = by === "brain" ? "brain" : "project_id";
  return all<Record<string, unknown>>(app.db, `SELECT ${col} AS k, ${SUM_COLS} FROM cost_ledger WHERE at >= ? AND at < ? GROUP BY ${col} ORDER BY events DESC LIMIT 200`, from, to).map((r) => ({
    key: sv(r.k),
    ...toSum(r),
  }));
}

/**
 * 정산 안 된 run - 그 범위에서 두뇌를 부르는 일인데 아직 돌고 있거나, 끝났는데 원장 줄이 없는 run.
 * exclude: 입장 중인 자기 run(runId), 또는 runId 를 모를 때 같은 일감을 체크아웃한 도는 위임 run(일감 하나에 체크아웃은 하나뿐이다).
 */
export function unsettledRuns(app: App, s: ScopeRef, exclude: { runId?: string | null; workItemId?: string | null } = {}): string[] {
  ensureBudget(app);
  const w = scopeSql(s, "r");
  const args: (string | number)[] = [...w.args];
  let ex = "";
  if (typeof exclude.runId === "string" && exclude.runId !== "") {
    ex = " AND r.id != ?";
    args.push(exclude.runId);
  } else if (typeof exclude.workItemId === "string" && exclude.workItemId !== "") {
    ex = " AND NOT (r.status = 'running' AND r.kind = 'delegate' AND r.work_item_id = ?)";
    args.push(exclude.workItemId);
  }
  return all<{ id: string }>(
    app.db,
    `SELECT r.id FROM runs r WHERE ${BUDGETED_SQL}
       AND (r.status = 'running' OR NOT EXISTS (SELECT 1 FROM cost_events c WHERE c.idempotency_key = 'run:' || r.id))${w.sql}${ex}
     LIMIT 1000`,
    ...args,
  ).map((x) => x.id);
}

/** brainOnly: 두뇌가 붙은 줄만(관측 읽기처럼 두뇌 없는 run 의 줄을 뺀다 - ORB-268 S005). */
export type CostFilter = { projectId?: string; agentId?: string; from: string; to: string; limit?: number; brainOnly?: boolean };

/**
 * 원장 줄이 '두뇌를 부르기 전에 보류된 run' 인가(ORB-268) - 비용 없음(none)이고 run 이 보류(held)로 끝났을 때.
 * estop: 모두 멈춤(ESTOP)으로 보류(되묻기 'ESTOP' · 맡기기 'admission:ESTOP'), blocked: 그 밖의 입장 막힘(예산 등).
 */
export type HeldKind = "estop" | "blocked";
export function heldOf(status: string, runStatus: unknown, runOutcome: unknown): HeldKind | null {
  if (status !== "none" || runStatus !== "held") return null;
  return typeof runOutcome === "string" && /(^|:)ESTOP$/.test(runOutcome) ? "estop" : "blocked";
}

export function listCosts(app: App, f: CostFilter): { events: (CostEvent & { held: HeldKind | null })[]; totals: UsageSum } {
  ensureBudget(app);
  const where: string[] = ["at >= ?", "at < ?"];
  const args: (string | number)[] = [f.from, f.to];
  if (f.projectId !== undefined) (where.push("project_id = ?"), args.push(f.projectId));
  if (f.agentId !== undefined) (where.push("agent_id = ?"), args.push(f.agentId));
  if (f.brainOnly === true) where.push("brain IS NOT NULL");
  const limit = Math.min(Math.max(f.limit ?? 200, 1), 1000);
  const cond = where.join(" AND ");
  // run 의 끝 상태는 같은 DB 의 runs 에서 읽기만 한다(보류 표지용 - 모듈 import 없음)
  const events = all<Record<string, unknown>>(
    app.db,
    `SELECT c.*, (SELECT r.status FROM runs r WHERE r.id = c.run_id) AS run_status, (SELECT r.outcome FROM runs r WHERE r.id = c.run_id) AS run_outcome
       FROM cost_ledger c WHERE ${cond} ORDER BY at DESC, id DESC LIMIT ?`,
    ...args,
    limit,
  ).map((r) => ({ ...toEvent(r), held: heldOf(String(r.status), r.run_status, r.run_outcome) }));
  const totals = toSum(one<Record<string, unknown>>(app.db, `SELECT ${SUM_COLS} FROM cost_ledger WHERE ${cond}`, ...args));
  return { events, totals };
}
