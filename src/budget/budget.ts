// 예산 - 정책(전체·프로젝트·에이전트 × 실행 횟수·토큰·걸린 시간·금액 × 하루·한 달) · 입장 게이트 · soft/hard 사건 · "한도 올리고 재개" 카드.
// 규칙(D-025, 명세 §5.5):
//  · 예산 미설정은 통과가 아니다 - 범위에 정책이 하나도 없으면 막는다. 무제한(unlimited)을 명시해야 통과. 한도 0 은 0 이다.
//  · hard 한도에 닿으면 사건 + 긴급 알림 + 승인 카드(budget-raise). 카드는 접수만으로 안 풀리고, 적용 직전에 넷을 다시 본다.
//  · 함께 들어와 함께 넘지 않게: 실행 횟수는 "쓴 것 + 도는 것 + 1 ≤ 한도", 토큰·시간·금액은 정산 안 된 run 이 있으면 막는다.
//  · 창(하루·한 달)은 UTC 로 자르고, 창이 넘어가면 그 창의 사건은 저절로 풀린다(틱).
// 이 모듈은 읽힐 때(import) 입장 검사·run 끝 듣기·틱 작업·승인 종류를 등록한다.
import { type Approval, cardIdFor, ensureApprovals, getApproval, issueApproval, registerApprovalKind } from "../approvals/approvals.ts";
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, one, run, tx } from "../core/db.ts";
import { OrbitError, idOf, intIn, oneOfValue } from "../core/errors.ts";
import { type Admission, type AdmissionRequest, onRunEnded, registerAdmission, registerTickTask } from "../core/hooks.ts";
import { notify } from "../notify/notify.ts";
import { getAgent } from "../org/agents.ts";
import { getProject, listProjects } from "../org/projects.ts";
import {
  BUDGET_METRICS,
  BUDGET_SCOPES,
  BUDGET_WINDOWS,
  type BudgetMetric,
  type BudgetScope,
  type BudgetWindow,
  type CostEvent,
  type ScopeRef,
  type UsageSum,
  conversationContinues,
  ensureBudget,
  onLedgerChecked,
  onLedgerRepaired,
  metricValue,
  missingCostRuns,
  recordRunCost,
  unsettledRuns,
  usageBy,
  usageSum,
  windowKey,
  windowRange,
} from "./ledger.ts";

export type Budget = {
  id: string;
  scope: BudgetScope;
  /** 전체(global)면 null. */
  scopeId: string | null;
  metric: BudgetMetric;
  window: BudgetWindow;
  /** 한도. 0 은 0 이다(무제한이 아니다). unlimited 면 쓰지 않는다. */
  limit: number;
  unlimited: boolean;
  softPct: number;
  /** 한도에 닿으면 새 위임을 멈추는가. false 면 알림만 한다. */
  hardStop: boolean;
  version: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

export type Incident = {
  id: string;
  budgetId: string;
  windowKey: string;
  level: "soft" | "hard";
  openedAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  resolution: string | null;
  approvalId: string | null;
};

const MAX_LIMIT = 1e12;
const sv = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));

const toBudget = (r: Record<string, unknown>): Budget => ({
  id: String(r.id),
  scope: String(r.scope) as BudgetScope,
  scopeId: sv(r.scope_id),
  metric: String(r.metric) as BudgetMetric,
  window: String(r.win) as BudgetWindow,
  limit: Number(r.lim),
  unlimited: Number(r.unlimited) === 1,
  softPct: Number(r.soft_pct),
  hardStop: Number(r.hard_stop) === 1,
  version: Number(r.version),
  createdBy: String(r.created_by),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
});

const toIncident = (r: Record<string, unknown>): Incident => ({
  id: String(r.id),
  budgetId: String(r.budget_id),
  windowKey: String(r.window_key),
  level: String(r.level) as "soft" | "hard",
  openedAt: String(r.opened_at),
  resolvedAt: sv(r.resolved_at),
  resolvedBy: sv(r.resolved_by),
  resolution: sv(r.resolution),
  approvalId: sv(r.approval_id),
});

// ── 이름표(화면·알림·카드 문구) ──

export const METRIC_LABEL: Readonly<Record<BudgetMetric, string>> = { runs: "실행 횟수", tokens: "토큰", wall_ms: "걸린 시간", usd: "금액(USD)" };
export const WINDOW_LABEL: Readonly<Record<BudgetWindow, string>> = { day: "하루(UTC)", month: "한 달(UTC)" };

/** 지표 값을 사람이 읽는 글로. */
export function fmtMetric(metric: BudgetMetric, n: number): string {
  if (metric === "runs") return `${n.toLocaleString("en-US")}회`;
  if (metric === "tokens") return `${n.toLocaleString("en-US")} 토큰`;
  if (metric === "wall_ms") return `${(n / 60000).toLocaleString("en-US", { maximumFractionDigits: 1 })}분`;
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
}

/** 범위 이름(전체 · 프로젝트 이름 · 에이전트 이름). 대상이 지워졌으면 id 를 그대로. */
export function scopeName(app: App, b: Pick<Budget, "scope" | "scopeId">): string {
  if (b.scope === "global" || b.scopeId === null) return "전체";
  try {
    return b.scope === "project" ? getProject(app, b.scopeId).name : getAgent(app, b.scopeId).name;
  } catch {
    return b.scopeId;
  }
}

/** 이 정책의 결정을 할 사람을 가리는 프로젝트(전체면 null - 전체 역할로 본다). 에이전트 범위는 그 에이전트의 프로젝트. */
export function scopeProjectId(app: App, b: Pick<Budget, "scope" | "scopeId">): string | null {
  if (b.scope === "project") return b.scopeId;
  if (b.scope === "agent" && b.scopeId !== null) {
    try {
      return getAgent(app, b.scopeId).projectId;
    } catch {
      return null;
    }
  }
  return null;
}

// ── 정책 ──

export function getBudget(app: App, id: string): Budget {
  ensureBudget(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM budgets WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `예산 정책이 없어요: ${id}`);
  return toBudget(r);
}

export function listBudgets(app: App): Budget[] {
  ensureBudget(app);
  return all<Record<string, unknown>>(app.db, "SELECT * FROM budgets ORDER BY CASE scope WHEN 'global' THEN 0 WHEN 'project' THEN 1 ELSE 2 END, scope_id, metric, win").map(toBudget);
}

/** 요청(프로젝트·에이전트)에 걸리는 정책 - 전체 + 그 프로젝트 + 그 에이전트. */
export function budgetsFor(app: App, projectId: string | null, agentId: string | null): Budget[] {
  ensureBudget(app);
  const where = ["scope = 'global'"];
  const args: string[] = [];
  if (projectId !== null) (where.push("(scope = 'project' AND scope_id = ?)"), args.push(projectId));
  if (agentId !== null) (where.push("(scope = 'agent' AND scope_id = ?)"), args.push(agentId));
  return all<Record<string, unknown>>(app.db, `SELECT * FROM budgets WHERE ${where.join(" OR ")} ORDER BY id`, ...args).map(toBudget);
}

/** 한도 값 검사 - 0 이상 유한한 수(NaN·음수·무한 거절). 실행 횟수·토큰·시간은 정수. */
export function limitValue(v: unknown, metric: BudgetMetric): number {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > MAX_LIMIT) throw new OrbitError("BAD_INPUT", "한도는 0 이상의 숫자여야 해요(0 은 0 이에요 - 무제한은 unlimited 로 따로 정해요)");
  if (metric !== "usd" && !Number.isInteger(n)) throw new OrbitError("BAD_INPUT", `${METRIC_LABEL[metric]} 한도는 정수여야 해요`);
  return n;
}

const boolOf = (v: unknown, what: string): boolean => {
  if (typeof v !== "boolean") throw new OrbitError("BAD_INPUT", `${what}: true·false 로 적어 주세요`);
  return v;
};

function scopeIdOf(app: App, scope: BudgetScope, v: unknown): string {
  if (scope === "global") {
    if (v !== undefined && v !== null && v !== "") throw new OrbitError("BAD_INPUT", "전체 예산에는 대상 id 가 없어요");
    return "";
  }
  const id = idOf(v, scope === "project" ? "프로젝트" : "에이전트");
  if (scope === "project") getProject(app, id);
  else getAgent(app, id);
  return id;
}

export type BudgetInput = { scope?: unknown; scopeId?: unknown; metric?: unknown; window?: unknown; limit?: unknown; unlimited?: unknown; softPct?: unknown; hardStop?: unknown };

export function createBudget(app: App, input: BudgetInput, actor: string): Budget {
  ensureBudget(app);
  const scope = oneOfValue(input.scope, BUDGET_SCOPES, "예산 범위");
  const scopeId = scopeIdOf(app, scope, input.scopeId);
  const metric = oneOfValue(input.metric, BUDGET_METRICS, "예산 지표");
  const win = oneOfValue(input.window, BUDGET_WINDOWS, "예산 집계 기간");
  const unlimited = input.unlimited === undefined ? false : boolOf(input.unlimited, "무제한");
  if (!unlimited && (input.limit === undefined || input.limit === null || input.limit === "")) throw new OrbitError("BAD_INPUT", "한도를 정하거나 무제한을 명시하세요");
  const limit = unlimited ? 0 : limitValue(input.limit, metric);
  const softPct = input.softPct === undefined ? 80 : intIn(input.softPct, "soft 알림 비율(%)", 1, 100);
  const hardStop = input.hardStop === undefined ? true : boolOf(input.hardStop, "한도에서 멈춤");
  const at = app.now().toISOString();
  const id = newId("bud", app.now());
  return tx(app.db, () => {
    if (one(app.db, "SELECT 1 FROM budgets WHERE scope = ? AND scope_id = ? AND metric = ? AND win = ?", scope, scopeId, metric, win) !== undefined) {
      throw new OrbitError("CONFLICT", "같은 범위·지표·집계 기간의 정책이 이미 있어요 - 그 정책을 고쳐 주세요");
    }
    run(
      app.db,
      "INSERT INTO budgets (id, scope, scope_id, metric, win, lim, unlimited, soft_pct, hard_stop, version, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
      id, scope, scopeId, metric, win, limit, unlimited ? 1 : 0, softPct, hardStop ? 1 : 0, actor, at, at,
    );
    const b = getBudget(app, id);
    audit(app, actor, "budget.create", id, { scope, scopeId: b.scopeId, metric, window: win, limit, unlimited, softPct, hardStop });
    app.bus.emit("budget", { id, projectId: scopeProjectId(app, b) ?? undefined });
    return b;
  });
}

/** 이 정책의 지금 창에 열린 hard 사건(창이 지난 사건은 틱이 풀 때까지 남아 있어도 막지 않는다). */
function openHardNow(app: App, b: Budget, now: Date): Incident | null {
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM budget_incidents WHERE budget_id = ? AND window_key = ? AND level = 'hard' AND resolved_at IS NULL", b.id, windowKey(b.window, now));
  return r === undefined ? null : toIncident(r);
}

/** 열린 hard 사건이 있는 정책은 한도를 직접 고치거나 지우지 못한다 - 한도 올리기는 사건 카드로(hard 는 카드 적용으로만 풀린다). */
function refuseIfHard(app: App, b: Budget): void {
  rollWindows(app, app.now());
  if (openHardNow(app, b, app.now()) !== null) throw new OrbitError("CONFLICT", "이 예산은 한도에 닿아 멈춰 있어요 - 승인 카드로 한도를 올리거나 다음 집계 기간이 시작되길 기다려 주세요");
}

export function updateBudget(app: App, id: string, version: number, patch: BudgetInput & Record<string, unknown>, actor: string): Budget {
  ensureBudget(app);
  for (const k of Object.keys(patch)) if (!["limit", "unlimited", "softPct", "hardStop", "version"].includes(k)) throw new OrbitError("BAD_INPUT", `예산 정책에서 바꿀 수 없는 칸: ${k}`);
  return tx(app.db, () => {
    const cur = getBudget(app, id);
    if (cur.version !== version) throw new OrbitError("CONFLICT", "그 사이 정책이 바뀌었어요 - 새로 읽고 다시 하세요");
    // 멈춤을 풀 수 있는 칸(한도·무제한·멈춤 여부)은 열린 hard 사건이 있으면 못 바꾼다. soft 비율 같은 것은 바꿀 수 있다(그러면 열린 카드는 낡는다).
    if (patch.limit !== undefined || patch.unlimited !== undefined || patch.hardStop !== undefined) refuseIfHard(app, cur);
    const unlimited = patch.unlimited === undefined ? cur.unlimited : boolOf(patch.unlimited, "무제한");
    if (!unlimited && cur.unlimited && patch.limit === undefined) throw new OrbitError("BAD_INPUT", "무제한을 끄려면 한도를 함께 정하세요");
    const limit = patch.limit === undefined ? cur.limit : limitValue(patch.limit, cur.metric);
    const softPct = patch.softPct === undefined ? cur.softPct : intIn(patch.softPct, "soft 알림 비율(%)", 1, 100);
    const hardStop = patch.hardStop === undefined ? cur.hardStop : boolOf(patch.hardStop, "한도에서 멈춤");
    const n = run(
      app.db,
      "UPDATE budgets SET lim = ?, unlimited = ?, soft_pct = ?, hard_stop = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?",
      limit, unlimited ? 1 : 0, softPct, hardStop ? 1 : 0, app.now().toISOString(), id, version,
    );
    if (n !== 1) throw new OrbitError("CONFLICT", "그 사이 정책이 바뀌었어요 - 새로 읽고 다시 하세요");
    const b = getBudget(app, id);
    audit(app, actor, "budget.update", id, { from: { limit: cur.limit, unlimited: cur.unlimited, softPct: cur.softPct, hardStop: cur.hardStop }, to: { limit, unlimited, softPct, hardStop } });
    app.bus.emit("budget", { id, projectId: scopeProjectId(app, b) ?? undefined });
    return b;
  });
}

export function deleteBudget(app: App, id: string, actor: string): void {
  ensureBudget(app);
  tx(app.db, () => {
    const b = getBudget(app, id);
    refuseIfHard(app, b);
    run(app.db, "DELETE FROM budgets WHERE id = ?", id);
    run(app.db, "UPDATE budget_incidents SET resolved_at = ?, resolved_by = ?, resolution = 'deleted' WHERE budget_id = ? AND resolved_at IS NULL", app.now().toISOString(), actor, id);
    audit(app, actor, "budget.delete", id, { scope: b.scope, scopeId: b.scopeId, metric: b.metric, window: b.window, limit: b.limit, unlimited: b.unlimited });
    app.bus.emit("budget", { id, projectId: scopeProjectId(app, b) ?? undefined });
  });
}

// ── 사용량·상태 ──

const refOf = (b: Budget): ScopeRef => ({ scope: b.scope, scopeId: b.scopeId });

export function usageOfBudget(app: App, b: Budget, now: Date): UsageSum & { used: number; windowKey: string; start: string; end: string } {
  const { start, end } = windowRange(b.window, now);
  const u = usageSum(app, refOf(b), start, end);
  return { ...u, used: metricValue(u, b.metric), windowKey: windowKey(b.window, now), start, end };
}

/** 한도 올리기 제안 값 - 지금 한도의 두 배, 쓴 것의 1.5배, 쓴 것 + 한 단위 중 가장 큰 것. 늘 지금 사용량보다 크다. */
export function suggestLimit(b: Budget, used: number): number {
  const unit = b.metric === "runs" ? 1 : b.metric === "tokens" ? 1000 : b.metric === "wall_ms" ? 60_000 : 1;
  const n = Math.max(b.limit * 2, used * 1.5, used + unit, unit);
  const v = b.metric === "usd" ? Math.ceil(n * 100) / 100 : Math.ceil(n);
  return Math.min(v, MAX_LIMIT);
}

// ── 사건·알림·카드 ──

function openIncident(app: App, b: Budget, wk: string, level: "soft" | "hard"): { incident: Incident; created: boolean } {
  const cur = one<Record<string, unknown>>(app.db, "SELECT * FROM budget_incidents WHERE budget_id = ? AND window_key = ? AND level = ? AND resolved_at IS NULL", b.id, wk, level);
  if (cur !== undefined) return { incident: toIncident(cur), created: false };
  const id = newId("bin", app.now());
  run(app.db, "INSERT INTO budget_incidents (id, budget_id, window_key, level, opened_at) VALUES (?, ?, ?, ?, ?)", id, b.id, wk, level, app.now().toISOString());
  audit(app, "system", `budget.${level}`, b.id, { incidentId: id, windowKey: wk });
  app.bus.emit("budget", { id: b.id, projectId: scopeProjectId(app, b) ?? undefined });
  return { incident: toIncident(one<Record<string, unknown>>(app.db, "SELECT * FROM budget_incidents WHERE id = ?", id) as Record<string, unknown>), created: true };
}

export function getIncident(app: App, id: string): Incident {
  ensureBudget(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM budget_incidents WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `예산 멈춤 기록이 없어요: ${id}`);
  return toIncident(r);
}

function raiseCardText(app: App, b: Budget, used: number, newLimit: number): { title: string; body: string } {
  const who = scopeName(app, b);
  // raiseStaleReason 이 지표별로 실제 보는 것과 같게 - 가격은 usd, 사용량 모름은 tokens 만 본다.
  const metricCheck = b.metric === "usd" ? " · 가격 모르는 사용량이 없는지" : b.metric === "tokens" ? " · 사용량을 모르는 run 이 없는지" : "";
  return {
    title: `${who}: 예산 한도에 닿았어요 - ${METRIC_LABEL[b.metric]} ${WINDOW_LABEL[b.window]}`,
    body: [
      `지금 사용 ${fmtMetric(b.metric, used)} / 한도 ${fmtMetric(b.metric, b.limit)} - 새 위임이 멈춰 있어요.`,
      `'한도 올리고 재개'를 적용하면 이 예산의 한도를 올리고(새 한도: ${fmtMetric(b.metric, newLimit)}) 이 예산의 멈춤만 풀어요. 모두 멈춤·다른 예산의 멈춤은 그대로예요.`,
      `적용 직전에 다시 봐요: 정책이 그 사이 바뀌지 않았는지 · 새 한도가 지금 사용량보다 큰지 · 정산 안 된 run 이 없는지${metricCheck}. 하나라도 아니면 카드는 만료돼요.`,
    ].join("\n"),
  };
}

/** 사건의 "한도 올리고 재개" 카드를 낸다(같은 화면이면 같은 카드). newLimit 를 주지 않으면 제안 값. */
export function issueRaiseCard(app: App, incidentId: string, actor: string, newLimit?: unknown): Approval {
  ensureBudget(app);
  return tx(app.db, () => {
    const inc = getIncident(app, incidentId);
    if (inc.level !== "hard" || inc.resolvedAt !== null) throw new OrbitError("CONFLICT", "지금 열린 한도 멈춤이 아니에요");
    const b = getBudget(app, inc.budgetId);
    const now = app.now();
    if (inc.windowKey !== windowKey(b.window, now)) throw new OrbitError("CONFLICT", "다음 집계 기간이 시작돼 이 멈춤은 곧 저절로 풀려요");
    const used = usageOfBudget(app, b, now).used;
    const n = newLimit === undefined ? suggestLimit(b, used) : limitValue(newLimit, b.metric);
    if (!(n > used)) throw new OrbitError("BAD_INPUT", `새 한도는 지금 사용량(${fmtMetric(b.metric, used)})보다 커야 해요`);
    const t = raiseCardText(app, b, used, n);
    const a = issueApproval(app, {
      kind: "budget-raise",
      subjectKey: inc.id,
      projectId: scopeProjectId(app, b),
      title: t.title,
      body: t.body,
      options: [
        { answer: "approve", label: `한도 올리고 재개(새 한도: ${fmtMetric(b.metric, n)})`, effect: "적용 직전에 조건을 다시 확인해요. 맞으면 이 예산의 한도만 올리고 이번 멈춤만 풀어요." }, // ORB-432: 새 카드부터(옛 카드는 화면 표)
        { answer: "reject", label: "계속 멈춤", effect: b.limit > 0 ? "기록만 해요. 다음 집계 기간이 시작되면 저절로 풀려요." : "기록만 해요. 한도가 0 이라 다음 집계 기간이 시작돼도 저절로 풀리지 않아요." },
        { answer: "hold", label: "보류", effect: "보류로만 기록해요." },
      ],
      recommend: null,
      payload: { budgetId: b.id, budgetVersion: b.version, incidentId: inc.id, newLimit: n },
      createdBy: actor,
    });
    // 답이 이미 접수된 카드는 issueApproval 이 바꾸지 않고 그대로 돌려준다 - 다른 한도를 달라고 했는데 옛 카드를 성공처럼 돌려주지 않는다.
    if (a.status === "answered" && a.payload.newLimit !== n) throw new OrbitError("CONFLICT", "이 멈춤에는 답이 접수된 카드가 있어요 - 그 카드를 적용하거나 만료된 뒤 새 한도를 정해 주세요");
    run(app.db, "UPDATE budget_incidents SET approval_id = ? WHERE id = ?", a.id, inc.id);
    return a;
  });
}

/**
 * 열린 hard 사건에 카드가 있게 한다. 사람이 이미 답했거나(접수·적용) 그 답이 "계속 멈춤"이면 새 카드를 내지 않는다.
 * 열린 카드가 지금 정책 판을 가리키고 새 한도가 아직 사용량보다 크면 그대로 둔다 - 사람이 정한 새 한도(raise)를 자동 제안으로 덮지 않는다.
 */
function ensureRaiseCard(app: App, inc: Incident): void {
  ensureApprovals(app);
  const last = one<{ id: string; status: string }>(app.db, "SELECT id, status FROM approvals WHERE card_id = ? ORDER BY version DESC LIMIT 1", cardIdFor("budget-raise", inc.id));
  if (last !== undefined && (last.status === "answered" || last.status === "applied")) return;
  if (last !== undefined && last.status === "open") {
    const p = raisePayload(getApproval(app, last.id));
    const b = getBudget(app, inc.budgetId);
    if (p !== null && p.budgetVersion === b.version && p.newLimit > usageOfBudget(app, b, app.now()).used) return;
  }
  issueRaiseCard(app, inc.id, "system");
}

/** 이 창에 모르는 값(토큰 예산의 사용량·금액 예산의 가격)이 있으면 그 이름 - 한도 올리기 카드도 적용 때 낡음으로 막혀(raiseStaleReason) 창이 끝나야 풀린다. */
function unknownInWindow(b: Budget, u: ReturnType<typeof usageOfBudget>): "사용량" | "가격" | null {
  return b.metric === "tokens" && u.unknownUsage > 0 ? "사용량" : b.metric === "usd" && u.unpriced > 0 ? "가격" : null;
}

const windowEndText = (u: ReturnType<typeof usageOfBudget>): string => `${u.end.slice(0, 10)} 0시(UTC)`;

/** 모르는 값 때문에 카드로도 못 풀 때 언제·어떻게 풀리는지. 한도 0 은 새 창에서도 0 ≥ 0 이라 저절로 풀리지 않는다 - 그때는 카드로 올린다. */
function stuckTail(b: Budget, u: ReturnType<typeof usageOfBudget>): string {
  const end = windowEndText(u);
  if (b.limit > 0) return `집계 기간이 끝나는 ${end}에 풀려요`;
  return `집계 기간이 끝나는 ${end} 뒤에 승인 카드로 한도를 올릴 수 있어요`;
}

/** 사건의 한도 올리기 카드 최신 판이 '승인 아닌 답'으로 적용됐으면 그 답 - 접수만 된 답은 치지 않는다. 이때 ensureRaiseCard 는 새 카드를 내지 않는다. */
function keptStopped(app: App, inc: Incident): "reject" | "hold" | null {
  ensureApprovals(app);
  const last = one<{ status: string; answer: string | null }>(app.db, "SELECT status, answer FROM approvals WHERE card_id = ? ORDER BY version DESC LIMIT 1", cardIdFor("budget-raise", inc.id));
  if (last === undefined || last.status !== "applied") return null;
  return last.answer === "reject" || last.answer === "hold" ? last.answer : null;
}

/** 멈춤을 유지하기로 적용된 뒤의 안내 - 낼 카드가 없으니 카드로 보내지 않고 언제 풀리는지 말한다. */
function keptText(kept: "reject" | "hold", b: Budget, u: ReturnType<typeof usageOfBudget>, polite: boolean): string {
  const what = kept === "reject" ? "계속 멈춤으로" : "보류로";
  return `${what} 정해서 ${stuckTail(b, u)}${polite ? "." : ""}`;
}

/**
 * 사용량 모름으로 막는(멈춤) 토큰 예산을 창마다 한 번 알린다. 원장이 바뀔 때와 실제로 막을 때(정책을 나중에 만들거나 멈춤으로 바꾼 경우) 둘 다 부른다.
 * hard 사건 중에는 부르지 않는다 - 그때 '알림만으로 바꾸기'는 막혀 있고, 안내는 hard 알림이 한다.
 */
function notifyUnknownUsage(app: App, b: Budget, u: ReturnType<typeof usageOfBudget>): void {
  notify(app, {
    projectId: scopeProjectId(app, b),
    kind: "budget",
    severity: "warn",
    title: `${scopeName(app, b)}: 사용량을 모르는 실행이 있어 토큰 예산이 새 위임을 막아요`,
    body: `사용량을 모르는 실행은 0 토큰으로 치지 않아요. 그래서 기다려도 이번 집계 기간이 끝나는 ${windowEndText(u)} 전에는 풀리지 않아요. 지금 돌리려면 이 예산을 '알림만'으로 바꾸거나 토큰 대신 실행 횟수·걸린 시간 예산을 쓰세요.`,
    ref: "#/budget",
    dedupeKey: `budget:${b.id}:${u.windowKey}:unknown-usage`,
  });
}

function hardReached(app: App, b: Budget, u: ReturnType<typeof usageOfBudget>, now: Date): Incident {
  const wk = windowKey(b.window, now);
  const { incident, created } = openIncident(app, b, wk, "hard");
  if (created) {
    const what = unknownInWindow(b, u);
    notify(app, {
      projectId: scopeProjectId(app, b),
      kind: "budget",
      severity: "urgent",
      title: `${scopeName(app, b)}: 예산 한도에 닿아 새 위임을 멈췄어요`,
      body: `${METRIC_LABEL[b.metric]} ${WINDOW_LABEL[b.window]} - 사용 ${fmtMetric(b.metric, u.used)} / 한도 ${fmtMetric(b.metric, b.limit)}. ${what === null ? "승인 카드에서 한도를 올리고 재개할 수 있어요." : `${what}을 모르는 실행이 이번 집계 기간에 있어서 지금은 한도를 올리는 카드도 적용되지 않아요. ${stuckTail(b, u)}.`}`,
      ref: "#/budget",
      dedupeKey: `budget:${b.id}:${wk}:hard:${incident.id}`,
    });
  }
  ensureRaiseCard(app, incident);
  return incident;
}

/**
 * 예산 알림이 알린 상태가 지금도 그런가(ORB-324) - 홈 '막힘'이 이미 풀린 사건(카드 적용·원장 보정·창 넘어감·정책 지움)을 세지 않게.
 * 정책이 없거나 창이 지났으면 아니다 · hard 는 그 사건이 아직 열려 있을 때만 · soft 는 그 창의 경고 사건이 열려 있을 때만. 모양을 모르는 키는 그렇다고 본다(숨기지 않는다).
 */
export function budgetNoticeLive(app: App, dedupeKey: string | null, now: Date): boolean {
  const m = /^budget:([^:]+):([^:]+):([a-z-]+)(?::(.+))?$/.exec(dedupeKey ?? "");
  if (m === null) return true;
  const [, budgetId, wk, what, incidentId] = m as unknown as [string, string, string, string, string | undefined];
  ensureBudget(app);
  const br = one<Record<string, unknown>>(app.db, "SELECT * FROM budgets WHERE id = ?", budgetId);
  if (br === undefined) return false; // GUARD:orb324-budget-gone
  if (wk !== windowKey(toBudget(br).window, now)) return false;
  if (what === "hard") return incidentId === undefined || one(app.db, "SELECT 1 FROM budget_incidents WHERE id = ? AND resolved_at IS NULL", incidentId) !== undefined; // GUARD:orb324-hard-open
  // soft·넘음·가격 모름·사용량 모름은 같은 창에서 정책을 바꿔도(무제한·한도 올림) 사건이 닫히지 않는다 - 지금 정책과 사용량으로 다시 본다(ORB-324 Codex r1·r2)
  const b = toBudget(br);
  if (b.unlimited) return false;
  const u = usageOfBudget(app, b, now);
  if (what === "soft") return u.used >= (b.limit * b.softPct) / 100 && one(app.db, "SELECT 1 FROM budget_incidents WHERE budget_id = ? AND window_key = ? AND level = 'soft' AND resolved_at IS NULL", budgetId, wk) !== undefined; // GUARD:orb324-soft-now
  if (what === "over") return u.used >= b.limit; // GUARD:orb324-over-now
  if (what === "unpriced") return b.metric === "usd" && u.unpriced > 0;
  if (what === "unknown-usage") return b.metric === "tokens" && b.hardStop && u.unknownUsage > 0;
  return true;
}

/** 원장이 바뀐 뒤 한 정책을 다시 본다 - soft 알림 · hard 사건(멈춤 정책) 또는 긴급 알림(알림만 정책) · usd 정책의 가격 모름 경고. */
export function evaluateBudget(app: App, b: Budget, now: Date): void {
  if (b.unlimited) return;
  const u = usageOfBudget(app, b, now);
  const wk = u.windowKey;
  const pid = scopeProjectId(app, b);
  if (b.metric === "usd" && u.unpriced > 0) {
    notify(app, {
      projectId: pid,
      kind: "budget",
      severity: "warn",
      title: `${scopeName(app, b)}: 가격 모르는 사용량이 있어 금액 예산이 위임을 막아요`,
      body: "가격을 모르는 사용량은 0원으로 치지 않아요. 모델 프로필의 값 매기는 방식(pricing)을 정하거나 다음 집계 기간이 시작되길 기다려 주세요.",
      ref: "#/budget",
      dedupeKey: `budget:${b.id}:${wk}:unpriced`,
    });
  }
  if (u.used >= b.limit) {
    if (b.hardStop) hardReached(app, b, u, now);
    else
      notify(app, {
        projectId: pid,
        kind: "budget",
        severity: "urgent",
        title: `${scopeName(app, b)}: 예산 한도를 넘었어요. 알림만 하는 정책이에요`,
        body: `${METRIC_LABEL[b.metric]} ${WINDOW_LABEL[b.window]} - 사용 ${fmtMetric(b.metric, u.used)} / 한도 ${fmtMetric(b.metric, b.limit)}. 이 정책은 멈추지 않고 알리기만 해요.`,
        ref: "#/budget",
        dedupeKey: `budget:${b.id}:${wk}:over`,
      });
    return;
  }
  if (b.metric === "tokens" && u.unknownUsage > 0 && b.hardStop && openHardNow(app, b, now) === null) notifyUnknownUsage(app, b, u);
  if (b.limit > 0 && u.used >= (b.limit * b.softPct) / 100) {
    openIncident(app, b, wk, "soft");
    notify(app, {
      projectId: pid,
      kind: "budget",
      severity: "warn",
      title: `${scopeName(app, b)}: 예산의 ${b.softPct}% 를 썼어요`,
      body: `${METRIC_LABEL[b.metric]} ${WINDOW_LABEL[b.window]} - 사용 ${fmtMetric(b.metric, u.used)} / 한도 ${fmtMetric(b.metric, b.limit)}.`,
      ref: "#/budget",
      dedupeKey: `budget:${b.id}:${wk}:soft`,
    });
  }
}

/** 원장 줄 하나가 걸리는 정책들을 다시 본다. */
function evaluateFor(app: App, e: CostEvent, now: Date): void {
  for (const b of budgetsFor(app, e.projectId, e.agentId)) evaluateBudget(app, b, now);
}

/** run 하나를 원장에 적고(멱등) 걸리는 정책을 다시 본다. 이미 적힌 run 이면 아무것도 하지 않는다. */
export function settleRun(app: App, runId: string): CostEvent | null {
  const r = recordRunCost(app, runId);
  if (r === null) return null;
  if (r.created) evaluateFor(app, r.event, app.now());
  return r.event;
}

/**
 * 원장 보정(ORB-223) 뒤 지금 창의 열린 hard 사건을 다시 본다 - 잘못 센 사용량(두뇌 없는 관측 run)으로 열린 사건이 보정 뒤에도 막지 않게.
 * 고친 사용량이 한도 아래이고 모르는 값이 없을 때만 'ledger-fix' 로 푼다. 사람이 카드로 계속 멈춤·보류를 정한 사건은 그대로 둔다.
 */
export function resolveAfterRepair(app: App, now: Date): number {
  let n = 0;
  for (const inc of all<Record<string, unknown>>(app.db, "SELECT * FROM budget_incidents WHERE level = 'hard' AND resolved_at IS NULL").map(toIncident)) {
    const br = one<Record<string, unknown>>(app.db, "SELECT * FROM budgets WHERE id = ?", inc.budgetId);
    if (br === undefined) continue;
    const b = toBudget(br);
    if (inc.windowKey !== windowKey(b.window, now) || keptStopped(app, inc) !== null) continue;
    const u = usageOfBudget(app, b, now);
    if (!b.unlimited && (u.used >= b.limit || unknownInWindow(b, u) !== null)) continue;
    if (run(app.db, "UPDATE budget_incidents SET resolved_at = ?, resolved_by = 'system', resolution = 'ledger-fix' WHERE id = ? AND resolved_at IS NULL", now.toISOString(), inc.id) !== 1) continue;
    n++;
    audit(app, "system", "budget.resolve", inc.budgetId, { incidentId: inc.id, why: "ledger-fix" });
    notify(app, {
      projectId: scopeProjectId(app, b),
      kind: "budget",
      severity: "info",
      title: `${scopeName(app, b)}: 원장을 바로잡아 예산 멈춤이 풀렸어요`,
      body: `모니터링 읽기나 배포처럼 모델을 쓰지 않은 실행이 예산 사용량에 잘못 들어가 있었어요. 바로잡은 사용량은 ${fmtMetric(b.metric, u.used)} / 한도 ${fmtMetric(b.metric, b.limit)} 이에요.`,
      ref: "#/budget",
      dedupeKey: `budget:${b.id}:${inc.windowKey}:ledger-fix:${inc.id}`,
    });
    app.bus.emit("budget", { id: inc.budgetId });
  }
  return n + resolveSoftAfterRepair(app, now);
}
/**
 * soft(경고) 사건도 보정으로 풀린다(ORB-230) - 바로잡은 사용량이 경고 기준 아래이고 모르는 값이 없을 때만. 입장에는 영향 없음(표시만), 알림 없음.
 * 보정 직후와, 이미 보정이 끝난 DB 를 처음 열 때(원장 확인) 부른다.
 */
export function resolveSoftAfterRepair(app: App, now: Date): number {
  let n = 0;
  for (const inc of all<Record<string, unknown>>(app.db, "SELECT * FROM budget_incidents WHERE level = 'soft' AND resolved_at IS NULL").map(toIncident)) {
    const br = one<Record<string, unknown>>(app.db, "SELECT * FROM budgets WHERE id = ?", inc.budgetId);
    if (br === undefined) continue;
    const b = toBudget(br);
    if (inc.windowKey !== windowKey(b.window, now)) continue;
    const u = usageOfBudget(app, b, now);
    if (!b.unlimited && (u.used >= (b.limit * b.softPct) / 100 || unknownInWindow(b, u) !== null)) continue; // GUARD:orb230-soft-below
    if (run(app.db, "UPDATE budget_incidents SET resolved_at = ?, resolved_by = 'system', resolution = 'ledger-fix' WHERE id = ? AND resolved_at IS NULL", now.toISOString(), inc.id) !== 1) continue;
    n++;
    audit(app, "system", "budget.resolve", inc.budgetId, { incidentId: inc.id, why: "ledger-fix", level: "soft" });
    app.bus.emit("budget", { id: inc.budgetId });
  }
  return n;
}
onLedgerRepaired((app) => { resolveAfterRepair(app, app.now()); });
// 이미 보정된 DB 를 처음 열 때도 hard 까지 다시 본다(Codex 묶음 C1 r2) - 보기가 바뀌어(옛 배포 줄의 걸린 시간 0) 새 보정 줄 없이 사용량이 줄 수 있다.
// 창 안의 사용량은 보정으로만 줄어든다(원장은 덧붙이기만) - 지금 사용량이 한도 아래인데 열린 hard 는 잘못 센 사용량으로 열린 것이다.
onLedgerChecked((app) => { resolveAfterRepair(app, app.now()); });

/** 창이 지난 열린 사건을 푼다(정책이 지워졌으면 그 사건도). hard 가 풀리면 알린다. */
export function rollWindows(app: App, now: Date): number {
  ensureBudget(app);
  let n = 0;
  for (const inc of all<Record<string, unknown>>(app.db, "SELECT * FROM budget_incidents WHERE resolved_at IS NULL").map(toIncident)) {
    const br = one<Record<string, unknown>>(app.db, "SELECT * FROM budgets WHERE id = ?", inc.budgetId);
    const b = br === undefined ? null : toBudget(br);
    if (b !== null && inc.windowKey === windowKey(b.window, now)) continue;
    const changed = run(app.db, "UPDATE budget_incidents SET resolved_at = ?, resolved_by = 'system', resolution = ? WHERE id = ? AND resolved_at IS NULL", now.toISOString(), b === null ? "deleted" : "window", inc.id);
    if (changed !== 1) continue;
    n++;
    audit(app, "system", "budget.resolve", inc.budgetId, { incidentId: inc.id, why: b === null ? "deleted" : "window" });
    if (b !== null && inc.level === "hard") {
      // 한도 0 은 새 창에서도 0 ≥ 0 이라 다시 멈춘다 - "풀렸어요"라고 하지 않는다.
      notify(app, {
        projectId: scopeProjectId(app, b),
        kind: "budget",
        severity: "info",
        title: b.limit > 0 ? `${scopeName(app, b)}: 다음 집계 기간이 시작돼 예산 멈춤이 풀렸어요` : `${scopeName(app, b)}: 다음 집계 기간이 시작됐지만 한도가 0 이라 계속 멈춰요`,
        body: `${METRIC_LABEL[b.metric]} ${WINDOW_LABEL[b.window]} - ${inc.windowKey} 집계 기간이 끝났어요.${b.limit > 0 ? "" : " 새로 위임하려면 승인 카드로 한도를 올려 주세요."}`,
        ref: "#/budget",
        dedupeKey: `budget:${b.id}:${inc.windowKey}:rolled:${inc.id}`,
      });
    }
    app.bus.emit("budget", { id: inc.budgetId });
  }
  return n;
}

// ── 입장 검사 ──

const no = (code: string, reason: string): Admission => ({ ok: false, code, reason });

/**
 * 예산 입장 검사(두뇌를 부르는 일 - 위임·리뷰). 순서: ① 미설정 ② hard(닿음·열린 사건) ③ 가격 모름(usd) ④ 사용량 모름(tokens) ⑤ 동시 입장(runs 예약·미정산).
 * 무제한 정책은 스스로 막지 않지만, 같은 범위의 다른 한도 정책은 그대로 본다. hardStop 이 꺼진 정책은 알림만 한다.
 */
export function budgetAdmission(app: App, r: AdmissionRequest): Admission {
  // 배포는 두뇌 실행이 아니다 - 두뇌 예산 입장에서 뺀다(ORB-235, D-012·D-025 2026-11-15 변경). 배포는 ESTOP·진행 중 배포 잠금·적용된 카드 1장 = 요청 1번만 본다.
  if (r.kind !== "delegate" && r.kind !== "review" && r.kind !== "orb-look" && !r.kind.startsWith("observe")) return { ok: true }; // GUARD:deploy-budget
  ensureBudget(app);
  const now = app.now();
  const pols = budgetsFor(app, r.projectId, r.agentId);
  if (pols.length === 0) return no("BUDGET_UNSET", "예산 미설정이에요 - 예산 화면에서 한도를 정하거나 무제한으로 정해 주세요");
  const gating = pols.filter((b) => !b.unlimited && b.hardStop);
  const usage = new Map(gating.map((b) => [b.id, usageOfBudget(app, b, now)]));
  const label = (b: Budget) => `${scopeName(app, b)} ${METRIC_LABEL[b.metric]} ${WINDOW_LABEL[b.window]}`;
  // ORB-297 S06: 자동 일이 실행 횟수 한도의 마지막 자리를 쓰지 않게 - 한도 닿음 검사(사건을 여는 쪽)보다 먼저 보고, 막아도 사건을 열지 않는다.
  const leave = r.leaveRuns ?? 0;
  if (leave > 0) {
    const exclude = { runId: r.runId ?? null, workItemId: null };
    for (const b of gating) {
      if (b.metric !== "runs") continue;
      const used = (usage.get(b.id) as ReturnType<typeof usageOfBudget>).used;
      const pending = unsettledRuns(app, refOf(b), exclude).length;
      if (used + pending + 1 + leave > b.limit) return no("BUDGET_SPARE", `실행 횟수 한도 직전이라 자동 일을 건너뛰었어요(${label(b)}: 사용 ${used} + 도는 ${pending} / ${b.limit}) - 남은 자리는 사람이 시작하는 위임에 남겨 둬요`); // GUARD:orb297-spare
    }
  }
  for (const b of gating) {
    const u = usage.get(b.id) as ReturnType<typeof usageOfBudget>;
    const open = openHardNow(app, b, now);
    // 모르는 값이 창에 있으면 카드로도 못 푼다 - 될 수 없는 길을 안내하지 않는다.
    const what = unknownInWindow(b, u);
    const stuck = what === null ? null : `${what}을 모르는 실행이 이번 집계 기간에 있어서 지금은 한도를 올리는 카드도 적용되지 않아요. ${stuckTail(b, u)}`;
    if (open !== null) {
      ensureRaiseCard(app, open);
      const kept = keptStopped(app, open);
      return no("BUDGET_HARD", `예산 한도에 닿아 멈춰 있어요(${label(b)}) - ${stuck ?? (kept === null ? "승인 카드로 한도를 올리고 재개하세요" : keptText(kept, b, u, false))}`);
    }
    if (u.used >= b.limit) {
      hardReached(app, b, u, now);
      return no("BUDGET_HARD", `예산 한도에 닿았어요(${label(b)}: ${fmtMetric(b.metric, u.used)} / ${fmtMetric(b.metric, b.limit)})${stuck === null ? "" : ` - ${stuck}`}`);
    }
  }
  for (const b of gating) {
    if (b.metric === "usd" && (usage.get(b.id)?.unpriced ?? 0) > 0) return no("BUDGET_UNPRICED", `가격 모르는 사용량이 있어 금액 예산을 셀 수 없어요(${label(b)}) - 0원으로 치지 않아요`);
  }
  // 사용량 모름은 기다려도 풀리지 않는다 - 원장에 이미 들어간 모르는 값이라, 창이 끝나야 지나간다.
  for (const b of gating) {
    const u = usage.get(b.id) as ReturnType<typeof usageOfBudget>;
    if (b.metric === "tokens" && u.unknownUsage > 0) {
      notifyUnknownUsage(app, b, u);
      return no(
        "BUDGET_UNKNOWN_USAGE",
        `사용량을 모르는 실행 ${u.unknownUsage}건이 이번 집계 기간에 있어 토큰 사용량을 셀 수 없어요(${label(b)}). 0 으로 치지 않아서 집계 기간이 끝나는 ${windowEndText(u)} 전에는 풀리지 않아요. 지금 돌리려면 이 예산을 '알림만'으로 바꾸거나 토큰 대신 실행 횟수·걸린 시간 예산을 쓰세요`,
      );
    }
  }
  const exclude = { runId: r.runId ?? null, workItemId: r.kind === "delegate" ? (r.workItemId ?? null) : null };
  // 되묻기 대화의 이어지는 턴(ORB-197): 그 대화가 이미 실행 1번으로 정산됐으면(원장에서 다시 확인) runs 의 "+1" 만 뺀다. 위의 미설정·hard(사용 ≥ 한도)·가격·사용량 모름과
  // 아래 미정산 검사는 그대로 받는다.
  const thisRun = conversationContinues(app, r.clarify, r.agentId) ? 0 : 1;
  for (const b of gating) {
    const u = usage.get(b.id) as ReturnType<typeof usageOfBudget>;
    const pending = unsettledRuns(app, refOf(b), exclude).length;
    if (b.metric === "runs") {
      if (u.used + pending + thisRun > b.limit) return no("BUDGET_RESERVED", `지금 도는 실행까지 세면 실행 횟수 한도가 차요(${label(b)}: 사용 ${u.used} + 도는 ${pending} + 이번 ${thisRun} > ${b.limit})`);
    } else if (pending > 0) {
      return no("BUDGET_UNSETTLED", `정산 안 된 실행이 있어 ${METRIC_LABEL[b.metric]} 사용량을 몰라요(${label(b)}). 실행이 끝나 원장에 들어간 뒤 다시 시도하세요`);
    }
  }
  return { ok: true };
}

// ── 한도 올리고 재개(budget-raise) ──

type RaisePayload = { budgetId: string; budgetVersion: number; incidentId: string; newLimit: number };

function raisePayload(a: Approval): RaisePayload | null {
  const p = a.payload;
  if (typeof p.budgetId !== "string" || typeof p.incidentId !== "string") return null;
  if (typeof p.budgetVersion !== "number" || !Number.isInteger(p.budgetVersion)) return null;
  if (typeof p.newLimit !== "number" || !Number.isFinite(p.newLimit) || p.newLimit < 0) return null;
  return { budgetId: p.budgetId, budgetVersion: p.budgetVersion, incidentId: p.incidentId, newLimit: p.newLimit };
}

/** 적용 직전 네 조건(C9) + 사건이 아직 이 창에 열려 있는가. 하나라도 아니면 그 이유. */
export function raiseStaleReason(app: App, a: Approval): string | null {
  ensureBudget(app);
  const p = raisePayload(a);
  if (p === null) return "카드 내용이 온전하지 않아요";
  let b: Budget;
  try {
    b = getBudget(app, p.budgetId);
  } catch {
    return "예산 정책이 지워졌어요";
  }
  if (b.version !== p.budgetVersion) return "카드를 낸 뒤 예산 정책이 바뀌었어요";
  const inc = one<Record<string, unknown>>(app.db, "SELECT * FROM budget_incidents WHERE id = ?", p.incidentId);
  const now = app.now();
  if (inc === undefined || toIncident(inc).resolvedAt !== null) return "이 멈춤은 이미 풀렸어요";
  if (toIncident(inc).windowKey !== windowKey(b.window, now)) return "다음 집계 기간이 시작돼 이 멈춤이 끝났어요";
  const u = usageOfBudget(app, b, now);
  if (!(u.used < p.newLimit)) return "새 한도가 지금 사용량보다 크지 않아요";
  if (unsettledRuns(app, refOf(b)).length > 0) return "정산 안 된 run 이 있어요";
  if (b.metric === "usd" && u.unpriced > 0) return "가격 모르는 사용량이 남아 있어요";
  if (b.metric === "tokens" && u.unknownUsage > 0) return "사용량을 모르는 run 이 남아 있어요";
  return null;
}

registerApprovalKind("budget-raise", {
  label: "예산 한도 올리고 재개",
  // 한도는 예산 설정이다 - 정책 API 처럼 프로젝트 예산은 그 프로젝트 owner, 전체 예산은 전체 owner 만 답한다.
  answerBy: "manage",
  staleReason: raiseStaleReason,
  apply: (app, a, actor) => {
    const p = raisePayload(a) as RaisePayload;
    const b = getBudget(app, p.budgetId);
    const at = app.now().toISOString();
    // 정책 version 이 같을 때만 바꾼다(낡음 판정과 같은 덩어리 안 - 그 사이 다른 쓰기가 끼지 못한다).
    if (run(app.db, "UPDATE budgets SET lim = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ?", p.newLimit, at, b.id, p.budgetVersion) !== 1) throw new Error("예산 정책이 그 사이 바뀌었어요");
    // 이 사건 하나만 푼다 - 같은 예산의 soft 사건·다른 예산·ESTOP 의 멈춤은 그대로다.
    run(app.db, "UPDATE budget_incidents SET resolved_at = ?, resolved_by = ?, resolution = 'raised', approval_id = ? WHERE id = ? AND resolved_at IS NULL", at, actor, a.id, p.incidentId);
    audit(app, actor, "budget.raise", b.id, { from: b.limit, to: p.newLimit, incidentId: p.incidentId, approvalId: a.id });
    app.bus.emit("budget", { id: b.id, projectId: scopeProjectId(app, b) ?? undefined });
    return `한도를 올리고 이 예산의 멈춤을 풀었어요. 새 한도는 ${fmtMetric(b.metric, p.newLimit)} 예요`;
  },
});

// ── 화면 묶음 ──

export type BudgetState = "unlimited" | "ok" | "soft" | "hard" | "unpriced" | "unknown-usage" | "unsettled" | "over";

export type BudgetView = Budget & {
  scopeName: string;
  windowKey: string;
  windowStart: string;
  windowEnd: string;
  used: number;
  remaining: number | null;
  softAt: number | null;
  state: BudgetState;
  unpriced: number;
  unknownUsage: number;
  unsettledRuns: number;
  subscription: number;
  subscriptionUsd: number;
  openIncident: (Incident & { approvalStatus: string | null; keptStoppedNote: string | null }) | null;
};

function approvalStatusOf(app: App, id: string | null): string | null {
  if (id === null) return null;
  ensureApprovals(app);
  return one<{ status: string }>(app.db, "SELECT status FROM approvals WHERE id = ?", id)?.status ?? null;
}

export function budgetView(app: App, b: Budget, now: Date): BudgetView {
  const u = usageOfBudget(app, b, now);
  const pending = unsettledRuns(app, refOf(b)).length;
  const hard = openHardNow(app, b, now);
  const kept = hard === null ? null : keptStopped(app, hard);
  const state: BudgetState = b.unlimited
    ? "unlimited"
    : hard !== null || (b.hardStop && u.used >= b.limit)
      ? "hard"
      : u.used >= b.limit
        ? "over"
        : b.metric === "usd" && u.unpriced > 0
          ? "unpriced"
          : b.metric === "tokens" && u.unknownUsage > 0
            ? "unknown-usage"
            : b.metric !== "runs" && pending > 0
              ? "unsettled"
              : b.limit > 0 && u.used >= (b.limit * b.softPct) / 100
                ? "soft"
                : "ok";
  return {
    ...b,
    scopeName: scopeName(app, b),
    windowKey: u.windowKey,
    windowStart: u.start,
    windowEnd: u.end,
    used: u.used,
    remaining: b.unlimited ? null : Math.max(0, b.limit - u.used),
    softAt: b.unlimited ? null : (b.limit * b.softPct) / 100,
    state,
    unpriced: u.unpriced,
    unknownUsage: u.unknownUsage,
    unsettledRuns: pending,
    subscription: u.subscription,
    subscriptionUsd: u.subscriptionUsd,
    openIncident: hard === null ? null : { ...hard, approvalStatus: approvalStatusOf(app, hard.approvalId), keptStoppedNote: kept === null ? null : keptText(kept, b, u, true) },
  };
}

export type IncidentView = Incident & { scopeName: string; metric: BudgetMetric | null; window: BudgetWindow | null; approvalStatus: string | null };

/** 예산 화면 한 묶음 - 정책별 사용·남은 양·상태·열린 사건, 최근 사건, 이번 달(UTC) 두뇌별·프로젝트별 합계, 미설정 범위. */
export function budgetOverview(app: App) {
  ensureBudget(app);
  const now = app.now();
  const budgets = listBudgets(app);
  const policies = budgets.map((b) => budgetView(app, b, now));
  const byId = new Map(budgets.map((b) => [b.id, b]));
  const incidents: IncidentView[] = all<Record<string, unknown>>(app.db, "SELECT * FROM budget_incidents ORDER BY opened_at DESC LIMIT 50").map((r) => {
    const i = toIncident(r);
    const b = byId.get(i.budgetId);
    return { ...i, scopeName: b === undefined ? "(지운 정책)" : scopeName(app, b), metric: b?.metric ?? null, window: b?.window ?? null, approvalStatus: approvalStatusOf(app, i.approvalId) };
  });
  const month = windowRange("month", now);
  const hasGlobal = budgets.some((b) => b.scope === "global");
  const covered = new Set(budgets.filter((b) => b.scope === "project").map((b) => b.scopeId));
  const unsetProjects = hasGlobal ? [] : listProjects(app).filter((p) => !covered.has(p.id)).map((p) => ({ id: p.id, name: p.name }));
  const byProject = usageBy(app, "project_id", month.start, month.end).map((x) => {
    let name: string | null = null;
    if (x.key !== null) {
      try {
        name = getProject(app, x.key).name;
      } catch {
        name = null;
      }
    }
    return { ...x, name };
  });
  return {
    now: now.toISOString(),
    month: { key: windowKey("month", now), start: month.start, end: month.end },
    policies,
    incidents,
    unset: { global: !hasGlobal, projects: unsetProjects },
    unsettledRuns: unsettledRuns(app, { scope: "global", scopeId: null }).length,
    // 배포는 두뇌 예산에 세지 않는다(ORB-235) - 이번 달 배포 요청 수는 참고로만 보인다.
    deploys: { month: one<{ n: number }>(app.db, "SELECT COUNT(*) AS n FROM runs WHERE (CASE WHEN json_valid(refs) THEN json_extract(refs, '$.deploy') END) = 1 AND started_at >= ? AND started_at < ?", month.start, month.end)?.n ?? 0 },
    totals: { month: usageSum(app, { scope: "global", scopeId: null }, month.start, month.end), byBrain: usageBy(app, "brain", month.start, month.end), byProject },
  };
}

// ── 끼우기(import 시점) ──

registerAdmission("budget", budgetAdmission);

// run 이 끝나면 원장에 한 줄. 여기서 던져도 run 결과는 바뀌지 않는다(emitRunEnded 가 삼킨다) - 그 run 은 미정산으로 남아 입장을 막고, 틱이 다시 적는다.
onRunEnded("budget", (app, e) => {
  settleRun(app, e.runId);
});

// 틱: 원장에 못 들어간 run 을 다시 적고, 창이 넘어간 사건을 푼다(무비용 - DB 만 본다).
registerTickTask("budget", (app, now) => {
  ensureBudget(app);
  for (const id of missingCostRuns(app)) {
    try {
      settleRun(app, id);
    } catch {
      /* 다음 틱에 다시 - 그동안 미정산으로 남아 입장을 막는다 */
    }
  }
  rollWindows(app, now);
});

