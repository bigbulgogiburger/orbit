// 예산 API — 한도별 사용·상태·사건 보기, 정책 만들기·고치기·지우기(결정 권한이 있는 사람만), 비용 원장, 사건 카드(한도 올리기 제안).
import { budgetOverview, createBudget, deleteBudget, getBudget, getIncident, issueRaiseCard, scopeProjectId, updateBudget } from "../../budget/budget.ts";
import { type BudgetScope, listCosts, windowRange } from "../../budget/ledger.ts";
import type { App } from "../../core/app.ts";
import { OrbitError, idOf, intIn } from "../../core/errors.ts";
import { type Person, canApprove, canManageProject } from "../../org/projects.ts";
import { route } from "../router.ts";

/** 한도 올리기 카드 요청은 그 범위의 결정 권한(전체 owner·approver, 프로젝트 owner·approver)이 있는 사람이 한다 — 효력은 카드 적용 뒤. */
function mustDecide(app: App, person: Person, projectId: string | null): void {
  if (!canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 예산을 바꿀 결정 권한이 없어요`);
}

/** 예산 정책(한도) 만들기·고치기·지우기는 실행을 여는 설정이라 그 프로젝트 owner 만, 프로젝트에 묶이지 않은 범위는 전체 owner 만(2026-10-14 권한 규칙). */
function mustManage(app: App, person: Person, projectId: string | null): void {
  const ok = projectId === null ? person.role === "owner" : canManageProject(app, person.id, projectId);
  if (!ok) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 예산 정책을 바꿀 권한이 없어요`);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/** 기간 끝 — 날짜만 주면 그날을 포함한다(다음 날 0시 UTC 까지). */
function timeOf(v: string | null, what: string, end: boolean): string | null {
  if (v === null || v === "") return null;
  if (!DATE.test(v) && !ISO.test(v)) throw new OrbitError("BAD_INPUT", `${what}: YYYY-MM-DD 또는 ISO 시각(UTC, Z)으로 적어 주세요`);
  const t = Date.parse(DATE.test(v) ? `${v}T00:00:00.000Z` : v);
  if (!Number.isFinite(t)) throw new OrbitError("BAD_INPUT", `${what}: 읽지 못했어요`);
  return new Date(DATE.test(v) && end ? t + 86_400_000 : t).toISOString();
}

route("GET", "/api/budget", ({ app }) => budgetOverview(app));

route("POST", "/api/budgets", ({ app, body, person, actor }) => {
  const scopeId = typeof body.scopeId === "string" && body.scopeId !== "" ? body.scopeId : null;
  mustManage(app, person, scopeProjectId(app, { scope: body.scope as BudgetScope, scopeId }));
  return createBudget(app, body, actor);
});

route("PATCH", "/api/budgets/:id", ({ app, params, body, person, actor }) => {
  const b = getBudget(app, idOf(params.id, "예산 정책"));
  mustManage(app, person, scopeProjectId(app, b));
  return updateBudget(app, b.id, intIn(body.version, "version", 1, Number.MAX_SAFE_INTEGER), body, actor);
});

route("DELETE", "/api/budgets/:id", ({ app, params, person, actor }) => {
  const b = getBudget(app, idOf(params.id, "예산 정책"));
  mustManage(app, person, scopeProjectId(app, b));
  deleteBudget(app, b.id, actor);
  return { ok: true };
});

route("POST", "/api/budget/incidents/:id/raise", ({ app, params, body, person, actor }) => {
  const inc = getIncident(app, idOf(params.id, "예산 사건"));
  mustDecide(app, person, scopeProjectId(app, getBudget(app, inc.budgetId)));
  return issueRaiseCard(app, inc.id, actor, body.newLimit);
});

route("GET", "/api/costs", ({ app, query }) => {
  const month = windowRange("month", app.now());
  const from = timeOf(query.get("from"), "시작(from)", false) ?? month.start;
  const to = timeOf(query.get("to"), "끝(to)", true) ?? month.end;
  if (!(from < to)) throw new OrbitError("BAD_INPUT", "시작이 끝보다 앞이어야 해요");
  const p = query.get("projectId");
  const a = query.get("agentId");
  const l = query.get("limit");
  return {
    from,
    to,
    ...listCosts(app, {
      from,
      to,
      projectId: p === null || p === "" ? undefined : idOf(p, "프로젝트"),
      agentId: a === null || a === "" ? undefined : idOf(a, "에이전트"),
      limit: l === null || l === "" ? 200 : intIn(l, "limit", 1, 1000),
      brainOnly: query.get("brainOnly") === "1",
    }),
  };
});
