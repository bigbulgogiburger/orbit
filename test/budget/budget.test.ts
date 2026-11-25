// 예산·비용 원장(ORB-29) - 원장 멱등·모르는 값은 0 이 아님·미설정은 막힘·hard 멈춤과 카드 적용으로만 재개·soft 한 번·창 넘김·범위·동시 입장·카드 낡음.
// 막혀야 하는 것: 예산 없는 위임, 한도 0, 접수만 된 카드로 재개, 도는 run 을 빼고 센 동시 입장, 정산 안 된 run 이 있는 토큰 예산, 낡은 카드 적용, 음수·NaN 한도.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Approval, applyApproval, getApproval, listApprovals, receiveApproval } from "../../src/approvals/approvals.ts";
import {
  budgetAdmission,
  budgetOverview,
  createBudget,
  deleteBudget,
  getBudget,
  getIncident,
  issueRaiseCard,
  limitValue,
  rollWindows,
  settleRun,
  suggestLimit,
  updateBudget,
} from "../../src/budget/budget.ts";
import { costOfRun, listCosts, missingCostRuns, unsettledRuns, windowKey, windowRange } from "../../src/budget/ledger.ts";
import { saveBrain } from "../../src/brains/registry.ts";
import { listAudit } from "../../src/core/audit.ts";
import { all, run } from "../../src/core/db.ts";
import { type AdmissionRequest, admit, emitRunEnded, hasAdmission, registerAdmission, runTickTasks } from "../../src/core/hooks.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { type CostStatus, type Usage, endRun, reapRuns, startRun } from "../../src/org/runs.ts";
import { clock, orgApp, throwsCode } from "../org/helpers.ts";

// 이 레인이 등록하지 않는 필수 입장 검사(ESTOP·무인 실행 조건 - ORB-28)만 대역으로 채운다.
for (const n of ["estop", "unattended"]) if (!hasAdmission(n)) registerAdmission(n, () => ({ ok: true }));

type RunOpt = { agent?: "a1" | "a2"; usage?: Usage | null; costUsd?: number | null; costStatus?: CostStatus; brain?: string | null; status?: "succeeded" | "failed" | "held"; kind?: "delegate" | "watch"; workItemId?: string };

function world(start = "2026-10-13T09:00:00.000Z") {
  const c = clock(start);
  const app = orgApp({ now: c.now });
  const owner = addPerson(app, { name: "주인", role: "owner" }, "test");
  const p1 = createProject(app, { name: "가-프로젝트" }, "test");
  const p2 = createProject(app, { name: "나-프로젝트" }, "test");
  const a1 = createAgent(app, { name: "lead-a", projectId: p1.id }, "test");
  const a2 = createAgent(app, { name: "lead-b", projectId: p2.id }, "test");
  const ag = { a1, a2 };
  const req = (o: Partial<AdmissionRequest> & { agent?: "a1" | "a2" } = {}): AdmissionRequest => {
    const a = ag[o.agent ?? "a1"];
    return { kind: "delegate", trigger: "human", agentId: a.id, projectId: a.projectId, ...o };
  };
  /** 두뇌를 부른 위임 run 하나를 시작한다(아직 도는 중). */
  const begin = (o: RunOpt = {}) => {
    const a = ag[o.agent ?? "a1"];
    return startRun(app, { kind: o.kind ?? "delegate", agentId: a.id, projectId: a.projectId, brain: o.brain === undefined ? "fake" : o.brain, workItemId: o.workItemId ?? null }).id;
  };
  const end = (id: string, o: RunOpt = {}) => {
    c.advance(60);
    endRun(app, id, {
      status: o.status ?? "succeeded",
      outcome: "completed",
      usage: o.usage === undefined ? { in: 100, out: 20, cacheRead: 0, cacheWrite: 0 } : o.usage,
      costUsd: o.costUsd === undefined ? 0.1 : o.costUsd,
      costStatus: o.costStatus ?? "estimated",
    });
    return id;
  };
  const finish = (o: RunOpt = {}) => end(begin(o), o);
  const answer = (a: Approval, ans: string) => receiveApproval(app, { id: a.id, answer: ans, personId: owner.id, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
  const raiseCards = () => listApprovals(app, { kind: "budget-raise", status: ["open", "answered"] });
  const notes = (sev?: string) => listNotifications(app, { limit: 500 }).filter((n) => n.kind === "budget" && (sev === undefined || n.severity === sev));
  const budget = (o: Record<string, unknown>) => createBudget(app, { scope: "global", metric: "runs", window: "day", ...o }, "test");
  return { c, app, owner, p1, p2, a1, a2, req, begin, end, finish, answer, raiseCards, notes, budget };
}

const codeOf = (a: ReturnType<typeof budgetAdmission>): string => (a.ok ? "OK" : a.code);

// ── 원장 ──

test("비용 원장: run 이 끝나면 한 줄 - 같은 run 을 두 번 알려도 한 줄이고, 원장은 고치거나 지우지 못한다", () => {
  const w = world();
  const id = w.finish({ usage: { in: 100, out: 20, cacheRead: 5, cacheWrite: 3 }, costUsd: 0.12, costStatus: "estimated" });
  const e = costOfRun(w.app, id);
  assert.ok(e !== null);
  assert.equal(e.status, "estimated");
  assert.equal(e.usd, 0.12);
  assert.deepEqual([e.inTok, e.outTok, e.cacheRead, e.cacheWrite], [100, 20, 5, 3]);
  assert.equal(e.wallMs, 60_000, "걸린 시간은 run 의 시작·끝(App.now)으로");
  assert.equal(e.usageKnown, true);
  assert.equal(e.agentId, w.a1.id);
  assert.equal(e.projectId, w.p1.id);
  emitRunEnded(w.app, { runId: id });
  settleRun(w.app, id);
  const m = windowRange("month", w.c.now());
  assert.equal(listCosts(w.app, { from: m.start, to: m.end }).events.length, 1, "같은 run 이 두 줄");
  assert.equal(listCosts(w.app, { from: m.start, to: m.end }).totals.tokens, 128);
  // reject: 덧붙이기만 - 고치기·지우기는 DB 가 막는다
  assert.throws(() => run(w.app.db, "UPDATE cost_events SET usd = 0"), /append-only/);
  assert.throws(() => run(w.app.db, "DELETE FROM cost_events"), /append-only/);
});

test("unpriced ≠ 0: 가격을 모르면 0원이 아니라 unpriced - 금액 합계에 넣지 않고 따로 세며, 금액 예산은 그 창에서 막는다", () => {
  const w = world();
  w.budget({ metric: "usd", limit: 10 });
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "OK");
  const id = w.finish({ costUsd: null, costStatus: "unpriced" });
  const e = costOfRun(w.app, id);
  assert.equal(e?.status, "unpriced");
  assert.equal(e?.usd, null, "모르는 금액을 0 으로 적었다");
  const m = windowRange("month", w.c.now());
  const t = listCosts(w.app, { from: m.start, to: m.end }).totals;
  assert.equal(t.usd, 0);
  assert.equal(t.unpriced, 1);
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_UNPRICED");
  assert.equal(w.notes("warn").filter((n) => /가격 모르는/.test(n.title)).length, 1, "가격 모름 경고");
  // 실행 횟수 예산만 있는 범위는 가격 모름으로 막지 않는다(usd 는 선택 지표)
  const v = world();
  v.budget({ metric: "runs", limit: 5 });
  v.finish({ costUsd: null, costStatus: "unpriced" });
  assert.equal(codeOf(budgetAdmission(v.app, v.req())), "OK");
});

test("값 매기는 방식: subscription_included 모델은 subscription(금액과 따로), metered 인데 금액이 없으면 unpriced, 사용량 칸이 이상하면 모름", () => {
  const w = world();
  saveBrain(w.app, { name: "sub-claude", kind: "claude-code", permission: "read-only", model: "opus", options: { pricing: "subscription_included" } }, "test");
  saveBrain(w.app, { name: "api-codex", kind: "codex", permission: "read-only", options: { pricing: "metered" } }, "test");
  const s = costOfRun(w.app, w.finish({ brain: "sub-claude", costUsd: 0.3, costStatus: "estimated" }));
  assert.equal(s?.status, "subscription");
  assert.equal(s?.model, "opus");
  const u = costOfRun(w.app, w.finish({ brain: "api-codex", costUsd: null, costStatus: "unpriced" }));
  assert.equal(u?.status, "unpriced");
  const bad = costOfRun(w.app, w.finish({ usage: { in: -1, out: 5, cacheRead: 0, cacheWrite: 0 } }));
  assert.equal(bad?.usageKnown, false, "음수 토큰을 그대로 믿었다");
  assert.equal(bad?.inTok, null);
  const m = windowRange("month", w.c.now());
  const t = listCosts(w.app, { from: m.start, to: m.end }).totals;
  assert.equal(t.subscription, 1);
  assert.equal(t.subscriptionUsd, 0.3);
  assert.equal(t.usd, 0.1, "구독 금액이 금액 합계에 섞였다");
});

test("모델을 부르지 않고 끝난 run(입장에서 막힘)은 none - 정산은 되지만 실행 횟수에 세지 않는다. 모델 없는 지켜보기 run 은 원장에 없다", () => {
  const w = world();
  w.budget({ metric: "runs", limit: 1 });
  const id = w.begin();
  w.c.advance(1);
  endRun(w.app, id, { status: "held", outcome: "admission-blocked" });
  assert.equal(costOfRun(w.app, id)?.status, "none");
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "OK", "모델을 부르지 않은 run 이 한도를 먹었다");
  const watch = w.finish({ kind: "watch", brain: null });
  assert.equal(costOfRun(w.app, watch), null);
  assert.deepEqual(unsettledRuns(w.app, { scope: "global", scopeId: null }), []);
});

// ── 입장 ──

test("예산 미설정은 통과가 아니다(C11): 정책이 없으면 위임·리뷰가 막히고, 무제한을 명시하면 통과 - 지켜보기는 예산과 무관", () => {
  const w = world();
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_UNSET");
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ kind: "review" }))), "BUDGET_UNSET");
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ kind: "watch" }))), "OK");
  const a = admit(w.app, w.req());
  assert.equal(a.ok, false);
  assert.equal(a.ok ? "" : a.code, "BUDGET_UNSET", "admit() 에 예산 검사가 등록되지 않았다");
  assert.match(a.ok ? "" : a.reason, /예산 미설정/);
  // 다른 프로젝트의 정책은 이 범위를 덮지 않는다
  w.budget({ scope: "project", scopeId: w.p2.id, unlimited: true });
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_UNSET");
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "OK");
  w.budget({ unlimited: true });
  assert.equal(admit(w.app, w.req()).ok, true);
});

test("한도 0 은 0 이다 - 무제한이 아니라 막힘이고 사건·카드가 생긴다. 무제한 정책이 함께 있어도 다른 한도 정책은 그대로 본다", () => {
  const w = world();
  w.budget({ unlimited: true });
  w.budget({ scope: "agent", scopeId: w.a1.id, limit: 0 });
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_HARD");
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "OK", "에이전트 한도가 다른 에이전트를 막았다");
  const cards = w.raiseCards();
  assert.equal(cards.length, 1);
  assert.equal(cards[0]?.payload.newLimit, 1);
  assert.equal(cards[0]?.projectId, w.p1.id, "에이전트 예산 카드는 그 에이전트의 프로젝트 결정");
  budgetAdmission(w.app, w.req());
  assert.equal(w.raiseCards().length, 1, "막힐 때마다 카드가 늘었다");
});

test("hard 도달: 사건·긴급 알림·카드. 접수만으로는 안 풀리고 적용하면 그 예산 사건 하나만 풀린다(다른 예산·soft 는 그대로)", () => {
  const w = world();
  const runs = w.budget({ metric: "runs", limit: 2, softPct: 50 });
  const toks = w.budget({ scope: "project", scopeId: w.p1.id, metric: "tokens", limit: 240 });
  w.finish();
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "OK");
  w.finish();
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_HARD");
  assert.equal(w.notes("urgent").length, 2, "두 예산 모두 hard 긴급 알림");
  const card = w.raiseCards().find((a) => a.payload.budgetId === runs.id) as Approval;
  assert.ok(card !== undefined);
  assert.equal(card.payload.budgetVersion, 1);
  assert.equal(card.payload.newLimit, 4);
  assert.equal(card.options[0]?.label, "한도 올리고 재개(새 한도: 4회)");
  assert.equal(card.options[1]?.label, "계속 멈춤");
  const answered = w.answer(card, "approve");
  assert.equal(answered.status, "answered");
  assert.equal(getBudget(w.app, runs.id).limit, 2, "접수만으로 한도가 바뀌었다");
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_HARD", "접수만으로 풀렸다");
  const done = applyApproval(w.app, card.id, "test");
  assert.equal(done.status, "applied");
  const b = getBudget(w.app, runs.id);
  assert.equal(b.limit, 4);
  assert.equal(b.version, 2);
  const inc = getIncident(w.app, card.payload.incidentId as string);
  assert.equal(inc.resolution, "raised");
  assert.equal(inc.approvalId, card.id);
  // 토큰 예산의 hard 는 그대로 - 여전히 막힌다
  const a = budgetAdmission(w.app, w.req());
  assert.equal(codeOf(a), "BUDGET_HARD");
  assert.match(a.ok ? "" : a.reason, /토큰/);
  const softOpen = all<{ n: number }>(w.app.db, "SELECT COUNT(*) AS n FROM budget_incidents WHERE budget_id = ? AND level = 'soft' AND resolved_at IS NULL", runs.id)[0]?.n;
  assert.equal(softOpen, 1, "soft 사건까지 풀렸다");
  assert.ok(listAudit(w.app, { subject: runs.id }).some((e) => e.action === "budget.raise"));
  assert.equal(getBudget(w.app, toks.id).limit, 240);
  // 다른 프로젝트는 전체 runs 예산만 본다 - 올라간 한도 안이라 통과
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "OK");
});

test("reject: '계속 멈춤'을 적용하면 아무것도 바뀌지 않고, 다음 입장 시도가 새 카드를 또 내지 않는다", () => {
  const w = world();
  const b = w.budget({ limit: 1 });
  w.finish();
  budgetAdmission(w.app, w.req());
  const card = w.raiseCards()[0] as Approval;
  w.answer(card, "reject");
  applyApproval(w.app, card.id, "test");
  assert.equal(getBudget(w.app, b.id).limit, 1);
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_HARD");
  assert.equal(w.raiseCards().length, 0, "사람이 '계속 멈춤'이라 했는데 새 카드가 또 떴다");
});

test("soft 알림은 창마다 한 번만", () => {
  const w = world();
  w.budget({ limit: 10, softPct: 20 });
  w.finish();
  assert.equal(w.notes("warn").length, 0);
  w.finish();
  w.finish();
  w.finish();
  assert.equal(w.notes("warn").length, 1);
  assert.match(w.notes("warn")[0]?.title ?? "", /20%/);
});

test("창 넘김: 하루 창은 UTC 자정에 바뀌고, 틱이 지난 창의 사건을 풀고 알린다 - 그 사건의 카드는 낡아 적용되지 않는다", async () => {
  const w = world("2026-10-13T23:50:00.000Z");
  w.budget({ limit: 1 });
  w.finish();
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_HARD");
  const card = w.raiseCards()[0] as Approval;
  w.answer(card, "approve");
  w.c.advance(15 * 60); // 2026-10-14T00:06Z
  assert.equal(windowKey("day", w.c.now()), "2026-10-14");
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "OK", "새 창인데 옛 사건이 막았다");
  assert.deepEqual(await runTickTasks(w.app, w.c.now()), []);
  const inc = getIncident(w.app, card.payload.incidentId as string);
  assert.equal(inc.resolution, "window");
  assert.equal(w.notes("info").length, 1);
  assert.throws(() => applyApproval(w.app, card.id, "test"), /적용 직전 확인에 걸려 카드를 만료했어요/);
  assert.equal(getApproval(w.app, card.id).expiredReason, "이 멈춤은 이미 풀렸어요"); // ORB-432: 예산 '창' → '집계 기간', '사건' → '멈춤'
  assert.equal(rollWindows(w.app, w.c.now()), 0, "두 번 풀었다");
});

test("UTC 창 경계 - 로컬 자정이 아니라 UTC 날짜·월", () => {
  const late = new Date("2026-10-13T23:59:59.999Z");
  assert.equal(windowKey("day", late), "2026-10-13");
  assert.deepEqual(windowRange("day", late), { start: "2026-10-13T00:00:00.000Z", end: "2026-10-14T00:00:00.000Z" });
  const dec = new Date("2026-12-31T23:00:00.000Z");
  assert.equal(windowKey("month", dec), "2026-12");
  assert.deepEqual(windowRange("month", dec), { start: "2026-12-01T00:00:00.000Z", end: "2027-01-01T00:00:00.000Z" });
});

test("범위: 에이전트·프로젝트 한도는 그 범위만 막는다", () => {
  const w = world();
  w.budget({ unlimited: true });
  w.budget({ scope: "agent", scopeId: w.a1.id, limit: 1 });
  w.budget({ scope: "project", scopeId: w.p2.id, metric: "tokens", limit: 1_000_000 });
  w.finish();
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_HARD");
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "OK");
  // 프로젝트 p2 의 토큰 예산은 p1 의 도는 run 을 보지 않는다
  w.begin({ agent: "a1" });
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "OK");
});

test("동시 입장(runs): 한도 1 에서 다른 run 이 돌고 있으면 두 번째는 거절 - 자기 run 은 빼고 센다", () => {
  const w = world();
  w.budget({ limit: 1 });
  const x = w.begin({ workItemId: "work-x" });
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "BUDGET_RESERVED");
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ runId: x }))), "OK", "자기 run 을 도는 run 으로 셌다");
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ workItemId: "work-x" }))), "OK", "같은 이슈를 체크아웃한 자기 위임 run 을 셌다");
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ kind: "review", workItemId: "work-x" }))), "BUDGET_RESERVED", "위임이 아닌 일이 남의 run 을 뺐다");
  w.end(x);
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "BUDGET_HARD");
});

test("동시 입장(토큰·시간·금액): 정산 안 된 run(도는 중·사용량 모름·원장 기록 실패)이 있으면 거절 - 틱이 원장을 채우면 풀린다", async () => {
  const w = world();
  w.budget({ metric: "tokens", limit: 1_000_000 });
  w.budget({ scope: "project", scopeId: w.p2.id, metric: "wall_ms", limit: 3_600_000 });
  const x = w.begin();
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "BUDGET_UNSETTLED");
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ runId: x }))), "OK");
  // 사용량을 모르는 run - 0 으로 치지 않는다
  w.end(x, { usage: null, costUsd: 0.5, costStatus: "estimated" });
  assert.equal(costOfRun(w.app, x)?.usageKnown, false);
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "BUDGET_UNKNOWN_USAGE", "사용량 모름을 기다리면 풀리는 미정산으로 안내했다");
  // 다음 날이면 그 창의 모르는 사용량은 지나갔다
  w.c.advance(86_400);
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "OK");
  // 원장 기록이 실패한 run(끝났는데 줄이 없음) - 듣는 쪽을 거치지 않고 끝난 run 을 흉내낸다
  const y = w.begin({ agent: "a2" });
  run(
    w.app.db,
    "UPDATE runs SET status = 'succeeded', outcome = 'completed', ended_at = ?, usage = ?, cost_usd = 0.2, cost_status = 'estimated' WHERE id = ?",
    w.c.now().toISOString(),
    JSON.stringify({ in: 40, out: 10, cacheRead: 0, cacheWrite: 0 }),
    y,
  );
  assert.deepEqual(missingCostRuns(w.app), [y]);
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_UNSETTLED");
  assert.deepEqual(await runTickTasks(w.app, w.c.now()), []);
  assert.equal(costOfRun(w.app, y)?.status, "estimated");
  assert.equal(costOfRun(w.app, y)?.usageKnown, true);
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "OK");
});

test("reject: 사용량 없이 성공·실패·취소한 run, 회수된 run(lease-expired)은 '쓴 것 없음'(none)이 아니라 사용량 모름 - 실행 횟수에 세고 토큰 예산은 막는다", async () => {
  const w = world();
  w.budget({ metric: "tokens", limit: 1_000_000 });
  w.budget({ scope: "project", scopeId: w.p1.id, metric: "runs", limit: 10 });
  // 두뇌가 끝까지 돌았는데 사용량·비용 상태가 빠진 run(endRun 의 기본값 none) - 두뇌를 안 부른 것으로 치면 0 토큰·0 회가 된다
  for (const status of ["succeeded", "failed", "cancelled"] as const) {
    const id = w.begin();
    w.c.advance(1);
    endRun(w.app, id, { status, outcome: "completed" });
    const e = costOfRun(w.app, id);
    assert.notEqual(e?.status, "none", `${status} 로 끝난 run 을 모델을 안 부른 것으로 쳤다`);
    assert.equal(e?.usageKnown, false, `${status}: 모르는 사용량을 0 으로 적었다`);
    assert.equal(e?.inTok, null);
  }
  // 데몬이 죽어 임대가 끝난 run - 회수(reap)가 비용 상태 없이 failed 로 닫는다
  const r = startRun(w.app, { kind: "delegate", agentId: w.a1.id, projectId: w.p1.id, brain: "fake", leaseSec: 1 });
  w.c.advance(5);
  assert.deepEqual(reapRuns(w.app).map((x) => x.id), [r.id]);
  const reaped = costOfRun(w.app, r.id);
  assert.equal(reaped?.status, "unpriced", "회수된 run 을 none 으로 적었다");
  assert.equal(reaped?.usageKnown, false);
  const m = windowRange("month", w.c.now());
  assert.equal(listCosts(w.app, { from: m.start, to: m.end }).totals.runs, 4, "사용량 모르는 run 을 실행 횟수에서 뺐다");
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_UNKNOWN_USAGE");
  // 틱이 다시 돌아도 모르는 사용량은 그대로 모름이다(창이 넘어가야 풀린다)
  assert.deepEqual(await runTickTasks(w.app, w.c.now()), []);
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_UNKNOWN_USAGE");
  // 보류로 끝났고 비용 상태 none - 입장·probe 에서 막혀 두뇌를 부르지 않은 run 만 none
  const held = w.begin({ agent: "a2" });
  endRun(w.app, held, { status: "held", outcome: "admission-blocked" });
  assert.equal(costOfRun(w.app, held)?.status, "none");
});

test("reject: 토큰 예산의 사용량 모름을 '기다리면 풀리는 미정산'으로 안내하지 않는다 - 창 끝·탈출구를 말하고, 도는 run 이 같이 있어도 이쪽을 먼저 말한다", () => {
  const w = world();
  const b = w.budget({ metric: "tokens", limit: 1_000_000 });
  const stateOf = () => budgetOverview(w.app).policies.find((p) => p.id === b.id)?.state;
  // 도는 run 만 있으면 미정산 - 끝나 원장에 들어가면 풀린다
  const x = w.begin();
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "BUDGET_UNSETTLED");
  assert.equal(stateOf(), "unsettled");
  w.end(x, { usage: null });
  const y = w.begin();
  const a = budgetAdmission(w.app, w.req({ agent: "a2" }));
  assert.equal(codeOf(a), "BUDGET_UNKNOWN_USAGE", "기다려도 안 풀리는 이유보다 도는 run 을 먼저 말했다");
  assert.ok(!a.ok);
  assert.match(a.reason, /run 1건/);
  assert.match(a.reason, /2026-10-14 0시\(UTC\)/, "창이 끝나는 때를 말하지 않았다");
  assert.match(a.reason, /알림만/, "지금 풀 방법을 말하지 않았다");
  assert.doesNotMatch(a.reason, /원장에 들어간 뒤 다시 시도/, "기다리면 풀린다고 안내했다");
  assert.equal(stateOf(), "unknown-usage");
  w.end(y);
  // 틱·시간이 창 안에서 흘러도 그대로다
  w.c.advance(3600);
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "BUDGET_UNKNOWN_USAGE");
  // 알림만으로 바꾸면 막지 않는다 - 사용량 모름 표시는 남는다
  updateBudget(w.app, b.id, b.version, { hardStop: false }, "test");
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "OK");
  assert.equal(stateOf(), "unknown-usage");
  // 창이 넘어가면 지나간다
  w.c.advance(86_400);
  assert.equal(stateOf(), "ok");
});

test("사용량 모름으로 막는 토큰 예산은 알림 하나(같은 창에서 한 번)로 알리고 - 알림만 정책은 막는다고 알리지 않는다", () => {
  const w = world();
  w.budget({ metric: "tokens", limit: 1_000_000 });
  w.budget({ scope: "project", scopeId: w.p2.id, metric: "tokens", limit: 1_000_000, hardStop: false });
  const unknownNotes = () => w.notes("warn").filter((n) => n.title.includes("사용량을 모르는 run"));
  w.finish({ usage: null });
  w.finish({ usage: null });
  assert.equal(unknownNotes().length, 1, "막는 토큰 예산의 사용량 모름을 알리지 않았거나 run 마다 알렸다");
  assert.match(unknownNotes()[0]?.body ?? "", /2026-10-14 0시\(UTC\) 전에는 풀리지 않아요/);
  assert.match(unknownNotes()[0]?.body ?? "", /알림만/);
  // 알림만 정책(p2) - 위임을 막지 않으니 막는다고 알리지 않는다
  w.finish({ agent: "a2", usage: null });
  assert.equal(unknownNotes().filter((n) => n.title.includes(w.p2.name)).length, 0, "알림만 정책을 막는다고 알렸다");
});

test("reject: 한도에 닿았는데 이 창에 사용량 모름이 있으면 '카드로 한도를 올리고 재개' 를 안내하지 않는다 - 카드도 적용되지 않으니 창이 끝나는 때를 말한다", () => {
  const w = world();
  w.finish({ usage: { in: 100, out: 20, cacheRead: 0, cacheWrite: 0 } });
  w.finish({ usage: null });
  w.budget({ metric: "tokens", limit: 100 });
  const first = budgetAdmission(w.app, w.req());
  assert.equal(codeOf(first), "BUDGET_HARD");
  assert.ok(!first.ok);
  assert.match(first.reason, /카드도 적용되지 않아요/);
  assert.match(first.reason, /2026-10-14 0시\(UTC\)에 풀려요/);
  const again = budgetAdmission(w.app, w.req());
  assert.equal(codeOf(again), "BUDGET_HARD");
  assert.ok(!again.ok);
  assert.doesNotMatch(again.reason, /승인 카드로 한도를 올리고 재개하세요/, "적용될 수 없는 카드를 안내했다");
  assert.match(again.reason, /카드도 적용되지 않아요/);
  const hard = w.notes("urgent").filter((n) => n.title.includes("예산 한도에 닿아"));
  assert.equal(hard.length, 1);
  assert.doesNotMatch(hard[0]?.body ?? "", /한도를 올리고 재개할 수 있어요/, "알림이 적용될 수 없는 카드를 안내했다");
  // 모르는 값이 없는 hard 는 여전히 카드를 안내한다
  const v = world();
  v.finish({ usage: { in: 100, out: 20, cacheRead: 0, cacheWrite: 0 } });
  v.budget({ metric: "tokens", limit: 100 });
  budgetAdmission(v.app, v.req());
  const plain = budgetAdmission(v.app, v.req());
  assert.ok(!plain.ok);
  assert.match(plain.reason, /승인 카드로 한도를 올리고 재개하세요/);
});

test("사용량 모름 알림의 미확인 항목 - 정책을 나중에 만들거나 멈춤으로 바꿔도 막을 때 알리고, hard 사건 중에는 쓸 수 없는 탈출구를 알리지 않고, 한도 0 은 '창이 끝나면 풀린다'고 하지 않는다", () => {
  const unknownNotes = (w: ReturnType<typeof world>) => w.notes("warn").filter((n) => n.title.includes("사용량을 모르는 run"));
  // ① 사용량 모름 run 이 원장에 있는 뒤에 정책을 만든다(원장 변화가 없어 평가가 돌지 않는다) - 막는 순간 알린다
  const a = world();
  a.finish({ usage: null });
  a.budget({ metric: "tokens", limit: 1_000_000 });
  assert.equal(unknownNotes(a).length, 0);
  assert.equal(codeOf(budgetAdmission(a.app, a.req())), "BUDGET_UNKNOWN_USAGE");
  assert.equal(unknownNotes(a).length, 1, "막았는데 알리지 않았다");
  budgetAdmission(a.app, a.req());
  assert.equal(unknownNotes(a).length, 1, "막을 때마다 알렸다");
  // 알림만 → 멈춤으로 바꾼 경우도 같다
  const b = world();
  const pol = b.budget({ metric: "tokens", limit: 1_000_000, hardStop: false });
  b.finish({ usage: null });
  assert.equal(unknownNotes(b).length, 0, "알림만 정책을 막는다고 알렸다");
  updateBudget(b.app, pol.id, pol.version, { hardStop: true }, "test");
  assert.equal(codeOf(budgetAdmission(b.app, b.req())), "BUDGET_UNKNOWN_USAGE");
  assert.equal(unknownNotes(b).length, 1);
  // ② hard 사건 중 - '알림만으로 바꾸기'는 막혀 있으니 사용량 모름 알림(그 탈출구 안내)을 내지 않는다
  const c = world();
  c.budget({ metric: "tokens", limit: 100 });
  c.finish({ usage: { in: 100, out: 20, cacheRead: 0, cacheWrite: 0 } });
  assert.equal(c.notes("urgent").filter((n) => n.title.includes("예산 한도에 닿아")).length, 1);
  c.finish({ usage: null });
  assert.equal(unknownNotes(c).length, 0, "hard 사건 중에 쓸 수 없는 탈출구를 알렸다");
  // ③ 한도 0 - 새 창에서도 0 ≥ 0 이라 저절로 안 풀린다
  const d = world();
  d.finish({ usage: null });
  d.budget({ metric: "tokens", limit: 0 });
  const zero = budgetAdmission(d.app, d.req());
  assert.equal(codeOf(zero), "BUDGET_HARD");
  assert.ok(!zero.ok);
  assert.doesNotMatch(zero.reason, /에 풀려요/, "한도 0 인데 창이 끝나면 풀린다고 안내했다");
  assert.match(zero.reason, /2026-10-14 0시\(UTC\) 뒤에 승인 카드로 한도를 올릴 수 있어요/);
  const zeroNote = d.notes("urgent").find((n) => n.title.includes("예산 한도에 닿아"));
  assert.doesNotMatch(zeroNote?.body ?? "", /에 풀려요/);
  const zeroCard = listApprovals(d.app, { kind: "budget-raise", status: ["open"] })[0];
  assert.match(zeroCard?.options.find((o) => o.answer === "reject")?.effect ?? "", /저절로 풀리지 않아요/, "한도 0 카드가 창이 넘어가면 풀린다고 했다");
  // 창이 넘어가도 한도 0 은 다시 멈춘다 - '멈춤이 풀렸어요'라고 알리지 않는다
  d.c.advance(86_400);
  rollWindows(d.app, d.c.now());
  const rolled = d.notes("info").filter((n) => n.title.includes("다음 집계 기간이 시작")); // ORB-432: 예산 '창' → '집계 기간'
  assert.equal(rolled.length, 1);
  assert.doesNotMatch(rolled[0]?.title ?? "", /풀렸어요/, "한도 0 인데 창 넘김에 풀렸다고 알렸다");
  assert.equal(codeOf(budgetAdmission(d.app, d.req())), "BUDGET_HARD");
});

test("사람이 정한 새 한도의 카드는 다음 입장 시도가 자동 제안 카드로 덮지 않는다 - 정책이 바뀌었거나 새 한도가 사용량 이하가 되면 새 판", () => {
  const w = hardWorld();
  const incidentId = w.card.payload.incidentId as string;
  const mine = issueRaiseCard(w.app, incidentId, "test", 5000);
  assert.equal(mine.payload.newLimit, 5000);
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_HARD");
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ agent: "a2" }))), "BUDGET_HARD");
  const live = w.raiseCards();
  assert.equal(live.length, 1);
  assert.equal(live[0]?.id, mine.id, "사람이 낸 카드를 자동 제안이 덮었다");
  assert.equal(getApproval(w.app, mine.id).status, "open");
  // 사람이 그 카드를 보고 답하고 적용할 수 있다
  w.answer(mine, "approve");
  applyApproval(w.app, mine.id, "test");
  assert.equal(getBudget(w.app, w.b.id).limit, 5000);
  // 낡은 열린 카드(정책 판이 바뀜)는 다음 입장이 새 판으로 바꾼다
  const v = hardWorld();
  updateBudget(v.app, v.b.id, 1, { softPct: 90 }, "test");
  assert.equal(codeOf(budgetAdmission(v.app, v.req())), "BUDGET_HARD");
  const next = v.raiseCards()[0] as Approval;
  assert.notEqual(next.id, v.card.id);
  assert.equal(next.payload.budgetVersion, 2);
  assert.equal(getApproval(v.app, v.card.id).status, "superseded");
  // reject: 답이 접수된 카드가 있을 때 다른 새 한도를 달라고 하면 옛 카드를 성공처럼 돌려주지 않는다
  const u = hardWorld();
  u.answer(u.card, "approve");
  throwsCode(() => issueRaiseCard(u.app, u.card.payload.incidentId as string, "test", 7777), "CONFLICT", "접수된 카드가 있는데 다른 한도");
  assert.equal(issueRaiseCard(u.app, u.card.payload.incidentId as string, "test", u.card.payload.newLimit).id, u.card.id, "같은 한도면 그 카드");
  assert.equal(getApproval(u.app, u.card.id).payload.newLimit, u.card.payload.newLimit);
});

// ── 한도 올리고 재개 카드의 낡음(C9) ──

function hardWorld(o: Record<string, unknown> = {}) {
  const w = world();
  const b = w.budget({ metric: "tokens", limit: 100, ...o });
  w.finish({ usage: { in: 100, out: 20, cacheRead: 0, cacheWrite: 0 } });
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_HARD");
  const card = w.raiseCards()[0] as Approval;
  return { ...w, b, card };
}

test("budget-raise 낡음: 카드 뒤 정책이 바뀌면 적용하지 않고 만료 - 다음 입장이 새 판 카드를 낸다", () => {
  const w = hardWorld();
  w.answer(w.card, "approve");
  updateBudget(w.app, w.b.id, 1, { softPct: 90 }, "test");
  assert.throws(() => applyApproval(w.app, w.card.id, "test"), /적용 직전 확인에 걸려 카드를 만료했어요/);
  assert.equal(getApproval(w.app, w.card.id).expiredReason, "카드를 낸 뒤 예산 정책이 바뀌었어요");
  assert.equal(getBudget(w.app, w.b.id).limit, 100);
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_HARD");
  const fresh = w.raiseCards()[0] as Approval;
  assert.equal(fresh.cardId, w.card.cardId);
  assert.equal(fresh.version, 2);
  assert.equal(fresh.payload.budgetVersion, 2);
});

test("budget-raise 낡음: 새 한도가 지금 사용량보다 크지 않으면 만료", () => {
  const w = hardWorld();
  const c2 = issueRaiseCard(w.app, w.card.payload.incidentId as string, "test", 200);
  assert.equal(c2.payload.newLimit, 200);
  w.answer(c2, "approve");
  w.finish({ usage: { in: 100, out: 0, cacheRead: 0, cacheWrite: 0 } }); // 이미 돌던 run 이 끝나 사용량 220
  assert.throws(() => applyApproval(w.app, c2.id, "test"), /적용 직전 확인에 걸려 카드를 만료했어요/);
  assert.equal(getApproval(w.app, c2.id).expiredReason, "새 한도가 지금 사용량보다 크지 않아요");
  assert.throws(() => issueRaiseCard(w.app, w.card.payload.incidentId as string, "test", 220), /커야/);
});

test("budget-raise 낡음: 정산 안 된 run 이 있으면 만료", () => {
  const w = hardWorld();
  w.answer(w.card, "approve");
  w.begin({ agent: "a2" });
  assert.throws(() => applyApproval(w.app, w.card.id, "test"), /적용 직전 확인에 걸려 카드를 만료했어요/);
  assert.equal(getApproval(w.app, w.card.id).expiredReason, "정산 안 된 run 이 있어요");
  assert.equal(getBudget(w.app, w.b.id).limit, 100);
});

test("budget-raise 낡음: 금액 예산에 가격 모르는 사용량이 남아 있으면 만료", () => {
  const w = world();
  const b = w.budget({ metric: "usd", limit: 1 });
  w.finish({ costUsd: 1.5, costStatus: "estimated" });
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_HARD");
  const card = w.raiseCards()[0] as Approval;
  assert.equal(card.payload.newLimit, 2.5);
  w.answer(card, "approve");
  w.finish({ costUsd: null, costStatus: "unpriced" });
  assert.throws(() => applyApproval(w.app, card.id, "test"), /적용 직전 확인에 걸려 카드를 만료했어요/);
  assert.equal(getApproval(w.app, card.id).expiredReason, "가격 모르는 사용량이 남아 있어요");
  assert.equal(getBudget(w.app, b.id).limit, 1);
});

test("열린 hard 사건이 있으면 한도·무제한·멈춤 여부를 직접 바꾸거나 지우지 못한다(카드로만) - soft 비율은 바꿀 수 있다", () => {
  const w = hardWorld();
  throwsCode(() => updateBudget(w.app, w.b.id, 1, { limit: 1000 }, "test"), "CONFLICT", "한도");
  throwsCode(() => updateBudget(w.app, w.b.id, 1, { unlimited: true }, "test"), "CONFLICT", "무제한");
  throwsCode(() => updateBudget(w.app, w.b.id, 1, { hardStop: false }, "test"), "CONFLICT", "멈춤 끄기");
  throwsCode(() => deleteBudget(w.app, w.b.id, "test"), "CONFLICT", "지우기");
  assert.equal(updateBudget(w.app, w.b.id, 1, { softPct: 50 }, "test").version, 2);
  throwsCode(() => updateBudget(w.app, w.b.id, 1, { softPct: 60 }, "test"), "CONFLICT", "옛 version");
});

test("reject: 음수·NaN·무한·글자 한도, 정수 아닌 실행 횟수, soft 0%·101%, 모르는 범위·지표·창, 전체 예산의 대상 id, 없는 대상, 한도도 무제한도 없음, 같은 정책 두 번", () => {
  const w = world();
  for (const limit of [-1, Number.NaN, Number.POSITIVE_INFINITY, "abc", "", null, 1.5]) throwsCode(() => w.budget({ limit }), "BAD_INPUT", `한도 ${String(limit)}`);
  throwsCode(() => w.budget({}), "BAD_INPUT", "한도 없음");
  for (const softPct of [0, 101, 50.5]) throwsCode(() => w.budget({ limit: 5, softPct }), "BAD_INPUT", `soft ${softPct}`);
  throwsCode(() => w.budget({ scope: "team", limit: 5 }), "BAD_INPUT");
  throwsCode(() => w.budget({ metric: "dollars", limit: 5 }), "BAD_INPUT");
  throwsCode(() => w.budget({ window: "week", limit: 5 }), "BAD_INPUT");
  throwsCode(() => w.budget({ scopeId: w.p1.id, limit: 5 }), "BAD_INPUT", "전체 예산에 대상");
  throwsCode(() => w.budget({ scope: "project", scopeId: "prj-zzz-00000000", limit: 5 }), "NOT_FOUND");
  throwsCode(() => w.budget({ unlimited: "yes" }), "BAD_INPUT");
  throwsCode(() => w.budget({ limit: 5, hardStop: "no" }), "BAD_INPUT");
  assert.equal(w.budget({ metric: "usd", limit: "0.5" }).limit, 0.5);
  w.budget({ limit: 0 });
  throwsCode(() => w.budget({ limit: 3 }), "CONFLICT", "같은 정책 두 번");
  throwsCode(() => limitValue(-0.01, "usd"), "BAD_INPUT");
  assert.equal(listCosts(w.app, { from: "2026-10-01T00:00:00.000Z", to: "2026-11-01T00:00:00.000Z" }).events.length, 0);
});

test("제안 한도는 늘 지금 사용량보다 크다", () => {
  const w = world();
  const b = w.budget({ metric: "usd", limit: 0 });
  assert.equal(suggestLimit(b, 0), 1);
  assert.equal(suggestLimit({ ...b, limit: 10 }, 12.34), 20);
  assert.equal(suggestLimit({ ...b, metric: "runs", limit: 3 }, 3), 6);
  assert.ok(suggestLimit({ ...b, metric: "tokens", limit: 100 }, 5000) > 5000);
});

test("화면 묶음: 미설정 범위·정책 상태(무제한·soft·hard)·사건·모델별 합계", () => {
  const w = world();
  let o = budgetOverview(w.app);
  assert.equal(o.unset.global, true);
  assert.deepEqual(o.unset.projects.map((p) => p.name).sort(), ["가-프로젝트", "나-프로젝트"]);
  w.budget({ unlimited: true });
  const soft = w.budget({ scope: "project", scopeId: w.p1.id, limit: 4, softPct: 50 });
  const hard = w.budget({ scope: "agent", scopeId: w.a2.id, limit: 1 });
  w.finish();
  w.finish();
  w.finish({ agent: "a2" });
  o = budgetOverview(w.app);
  assert.equal(o.unset.global, false);
  const st = new Map(o.policies.map((p) => [p.id, p]));
  assert.equal(o.policies.find((p) => p.unlimited)?.state, "unlimited");
  assert.equal(st.get(soft.id)?.state, "soft");
  assert.equal(st.get(soft.id)?.remaining, 2);
  assert.equal(st.get(soft.id)?.scopeName, "가-프로젝트");
  assert.equal(st.get(hard.id)?.state, "hard");
  assert.equal(st.get(hard.id)?.scopeName, "lead-b");
  assert.ok(st.get(hard.id)?.openIncident !== null);
  assert.equal(st.get(hard.id)?.openIncident?.approvalStatus, "open");
  assert.equal(o.totals.month.runs, 3);
  assert.equal(o.totals.byBrain.find((x) => x.key === "fake")?.runs, 3);
  assert.equal(o.totals.byProject.find((x) => x.key === w.p1.id)?.name, "가-프로젝트");
  assert.ok(o.incidents.some((i) => i.level === "hard" && i.scopeName === "lead-b"));
});

test("reject: 한도 올리기 카드는 예산 설정 권한이 있는 사람만 답한다 - 전체 예산은 전체 owner, 프로젝트 예산은 그 프로젝트 owner. approver 는 FORBIDDEN, 한도 그대로(Codex r1)", () => {
  const g = hardWorld();
  const appr = addPerson(g.app, { name: "승인자", role: "approver" }, "test");
  const answerBy = (app: typeof g.app, personId: string, a: Approval) => () => receiveApproval(app, { id: a.id, answer: "approve", personId, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
  throwsCode(answerBy(g.app, appr.id, g.card), "FORBIDDEN", "approver 가 전체 예산 한도 카드에 답했다");
  assert.equal(getApproval(g.app, g.card.id).status, "open");
  assert.equal(getBudget(g.app, g.b.id).limit, 100);

  // 프로젝트 예산: 그 프로젝트의 approver 구성원은 못 하고, owner 구성원은 한다. 답한 뒤 owner 에서 내려오면 적용하지 않는다(낡음).
  const w = world();
  const b = w.budget({ scope: "project", scopeId: w.p1.id, metric: "tokens", limit: 100 });
  w.finish({ usage: { in: 100, out: 20, cacheRead: 0, cacheWrite: 0 } });
  assert.equal(codeOf(budgetAdmission(w.app, w.req())), "BUDGET_HARD");
  const card = w.raiseCards()[0] as Approval;
  assert.equal(card.projectId, w.p1.id);
  const member = addPerson(w.app, { name: "구성원 승인자", role: "approver" }, "test");
  setMember(w.app, w.p1.id, member.id, "approver", "test");
  const powner = addPerson(w.app, { name: "프로젝트 주인", role: "approver" }, "test");
  setMember(w.app, w.p1.id, powner.id, "owner", "test");
  throwsCode(answerBy(w.app, member.id, card), "FORBIDDEN", "프로젝트 approver 가 예산 한도 카드에 답했다");
  answerBy(w.app, powner.id, card)();
  setMember(w.app, w.p1.id, powner.id, "approver", "test");
  assert.throws(() => applyApproval(w.app, card.id, "test"), /적용 직전 확인에 걸려 카드를 만료했어요/, "관리 권한을 잃은 사람의 답으로 한도를 올렸다");
  assert.equal(getBudget(w.app, b.id).limit, 100);
});

const whyNot = (a: ReturnType<typeof budgetAdmission>): string => (a.ok ? "" : a.reason);

function keptWorld(answer: "reject" | "hold", o: { apply?: boolean; limit?: number } = {}) {
  const w = world();
  const b = w.budget({ limit: o.limit ?? 1 });
  w.finish();
  budgetAdmission(w.app, w.req());
  const card = w.raiseCards()[0] as Approval;
  w.answer(card, answer);
  if (o.apply !== false) applyApproval(w.app, card.id, "test");
  const note = () => budgetOverview(w.app).policies.find((p) => p.id === b.id)?.openIncident?.keptStoppedNote;
  return { w, note };
}

test("ORB-185 '계속 멈춤' 적용 뒤: 입장 거절·예산 화면이 카드로 보내지 않고 창이 끝나는 시각을 말한다", () => {
  const { w, note } = keptWorld("reject");
  const a = budgetAdmission(w.app, w.req());
  assert.equal(codeOf(a), "BUDGET_HARD");
  assert.match(whyNot(a), /계속 멈춤으로 정해서 집계 기간이 끝나는 2026-10-14 0시\(UTC\)에 풀려요/); // ORB-432: 예산 '창' → '집계 기간', '사건' → '멈춤'
  assert.doesNotMatch(whyNot(a), /승인 카드/);
  assert.equal(note(), "계속 멈춤으로 정해서 집계 기간이 끝나는 2026-10-14 0시(UTC)에 풀려요.");
});

test("ORB-185 '보류' 적용 뒤에도 새 카드가 없으니 카드로 보내지 않는다 - 문구는 답별로", () => {
  const { w, note } = keptWorld("hold");
  assert.equal(w.raiseCards().length, 0);
  const a = budgetAdmission(w.app, w.req());
  assert.match(whyNot(a), /보류로 정해서/);
  assert.doesNotMatch(whyNot(a), /승인 카드/);
  assert.match(note() ?? "", /^보류로 정해서/);
});

test("ORB-185 한도 0 은 창이 끝나도 저절로 안 풀린다 - 창 뒤에 카드로 올린다고 말한다", () => {
  const { w, note } = keptWorld("reject", { limit: 0 });
  assert.match(whyNot(budgetAdmission(w.app, w.req())), /뒤에 승인 카드로 한도를 올릴 수 있어요/);
  assert.match(note() ?? "", /뒤에 승인 카드로 한도를 올릴 수 있어요/);
});

test("ORB-185 hard 알림은 사건이 처음 열릴 때 한 번 - 답을 적용해도 '카드로 올리라' 는 알림이 다시 나가지 않는다", () => {
  const w = world();
  w.budget({ limit: 1 });
  w.finish();
  budgetAdmission(w.app, w.req());
  assert.equal(w.notes("urgent").length, 1);
  const card = w.raiseCards()[0] as Approval;
  w.answer(card, "reject");
  applyApproval(w.app, card.id, "test");
  budgetAdmission(w.app, w.req());
  assert.equal(w.notes("urgent").length, 1, "적용 뒤 긴급 알림이 또 나갔다");
});

test("ORB-185 reject: 접수만 된 '계속 멈춤' 은 효력이 없다 - 안내가 바뀌지 않는다", () => {
  const { w, note } = keptWorld("reject", { apply: false });
  assert.equal(note(), null);
  assert.match(whyNot(budgetAdmission(w.app, w.req())), /승인 카드로 한도를 올리고 재개하세요/);
});

test("ORB-185 '계속 멈춤' 전(카드 답 없음)에는 안내가 그대로다", () => {
  const w = world();
  const b = w.budget({ limit: 1 });
  w.finish();
  budgetAdmission(w.app, w.req());
  assert.match(whyNot(budgetAdmission(w.app, w.req())), /승인 카드로 한도를 올리고 재개하세요/);
  assert.equal(budgetOverview(w.app).policies.find((p) => p.id === b.id)?.openIncident?.keptStoppedNote, null);
});

for (const [metric, limit, price, unknown] of [
  ["runs", 1, false, false],
  ["wall_ms", 1, false, false],
  ["tokens", 10, false, true],
  ["usd", 0.01, true, false],
] as const) {
  test(`ORB-185 budget-raise 카드의 적용 전 확인은 지표별로 맞다 - ${metric}`, () => {
    const w = world();
    w.budget({ metric, limit });
    w.finish();
    budgetAdmission(w.app, w.req());
    const body = (w.raiseCards()[0] as Approval).body;
    assert.match(body, /정산 안 된 run 이 없는지/);
    assert.equal(body.includes("가격 모르는 사용량이 없는지"), price, body);
    assert.equal(body.includes("사용량을 모르는 run 이 없는지"), unknown, body);
  });
}
