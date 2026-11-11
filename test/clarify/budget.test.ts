// ORB-197 되묻기 대화의 예산(G1) — 턴마다 run(토큰·시간·금액은 run 마다 원장에), 실행 횟수(runs) 지표만 대화 하나를 1번으로 센다.
// 막혀야 하는 것: 0번으로 두뇌를 부른 대화(첫 턴이 정산 전·두뇌 못 부름인데 다음 턴이 공짜), 한도가 찬 뒤 이어지는 턴, 남의 대화·일반 위임이 공짜가 되는 것,
// 과거 원장 집계가 바뀌는 것, 호출하는 쪽이 넘긴 값으로 "이어지는 턴" 이 되는 것. 기존 test/budget/* 는 고치지 않는다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { budgetAdmission, budgetOverview, createBudget, usageOfBudget } from "../../src/budget/budget.ts";
import { conversationContinues, costOfRun, listCosts } from "../../src/budget/ledger.ts";
import { all, run } from "../../src/core/db.ts";
import { type AdmissionRequest, hasAdmission, registerAdmission } from "../../src/core/hooks.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { clock, orgApp } from "../org/helpers.ts";

for (const n of ["estop", "unattended"]) if (!hasAdmission(n)) registerAdmission(n, () => ({ ok: true }));

function world() {
  const c = clock("2026-11-11T09:00:00.000Z");
  const app = orgApp({ now: c.now });
  addPerson(app, { name: "주인", role: "owner" }, "test");
  const p = createProject(app, { name: "가-프로젝트" }, "test");
  const lead = createAgent(app, { name: "lead-a", projectId: p.id }, "test");
  const usage = { in: 100, out: 20, cacheRead: 0, cacheWrite: 0 };
  /** 되묻기 대화의 턴 하나(run 종류 manual + refs.clarify — 엔진과 같은 모양). called=false 면 두뇌를 부르지 못하고 보류로 끝난다(원장 status none). */
  const turn = (conv: string, n: number, called = true) => {
    const id = startRun(app, { kind: "manual", projectId: p.id, brain: "fake", refs: { clarify: { id: conv, purpose: "agent", turn: n } } }).id;
    c.advance(5);
    if (called) endRun(app, id, { status: "succeeded", outcome: "completed", usage, costUsd: 0.01, costStatus: "estimated" });
    else endRun(app, id, { status: "held", outcome: "ESTOP", error: "보류" });
    return id;
  };
  const delegate = () => {
    const id = startRun(app, { kind: "delegate", agentId: lead.id, projectId: p.id, brain: "fake" }).id;
    c.advance(5);
    endRun(app, id, { status: "succeeded", outcome: "completed", usage, costUsd: 0.01, costStatus: "estimated" });
    return id;
  };
  const review = (o: Partial<AdmissionRequest> = {}): AdmissionRequest => ({ kind: "review", trigger: "human", skillDraft: true, agentId: null, projectId: p.id, brain: "fake", ...o });
  const budget = (o: Record<string, unknown>) => createBudget(app, { scope: "global", metric: "runs", window: "day", ...o }, "test");
  const used = (b: ReturnType<typeof budget>) => usageOfBudget(app, b, c.now()).used;
  return { c, app, p, lead, turn, delegate, review, budget, used };
}
const codeOf = (a: ReturnType<typeof budgetAdmission>): string => (a.ok ? "OK" : a.code);

test("ORB-197-budget ① 질문 3번 + 초안(턴 4번) = 실행 횟수 1 증가, 토큰은 4번 합 — 원장 줄은 턴마다 하나", () => {
  const w = world();
  const runs = w.budget({ limit: 100 });
  const tokens = w.budget({ metric: "tokens", limit: 1_000_000 });
  const ids = [1, 2, 3, 4].map((n) => w.turn("conv-a", n));
  assert.equal(w.used(runs), 1, "대화 하나가 실행 1번이 아니다");
  assert.equal(w.used(tokens), 4 * 120, "토큰은 턴 4번을 모두 센다");
  assert.deepEqual(ids.map((id) => costOfRun(w.app, id)?.countsRun), [true, false, false, false], "첫 턴만 1번을 맡는다");
  assert.equal(ids.every((id) => costOfRun(w.app, id)?.status !== "none"), true);
});

test("ORB-197-budget ② 첫 턴이 두뇌를 못 부르고 끝나면(none — 세지 않음) 다음 턴이 1번을 맡는다 — 0번으로 두뇌를 부른 대화가 없다", () => {
  const w = world();
  const runs = w.budget({ limit: 100 });
  const held = w.turn("conv-b", 1, false);
  assert.equal(costOfRun(w.app, held)?.status, "none");
  assert.equal(w.used(runs), 0);
  assert.equal(conversationContinues(w.app, { id: "conv-b", chargedRun: held }), false, "두뇌를 못 부른 run 을 1번으로 쳤다");
  const second = w.turn("conv-b", 2);
  assert.equal(costOfRun(w.app, second)?.countsRun, true, "두뇌를 처음 부른 턴이 1번을 맡지 않았다");
  assert.equal(w.used(runs), 1);
  w.turn("conv-b", 3);
  assert.equal(w.used(runs), 1);
});

test("ORB-197-budget ③ 한도 1/1 이 찬 상태(이 대화가 쓴 1번)에서 이어지는 턴도 막힌다(HARD) — 빼 주는 것은 +1 하나뿐", () => {
  const w = world();
  w.budget({ limit: 1 });
  const first = w.turn("conv-c", 1);
  const cont = { id: "conv-c", chargedRun: first };
  assert.equal(conversationContinues(w.app, cont), true);
  assert.equal(codeOf(budgetAdmission(w.app, w.review({ clarify: cont }))), "BUDGET_HARD", "한도가 찼는데 이어지는 턴이 통과했다");
});

test("ORB-197-budget ③' 한도 2: 대화가 1번을 쓴 뒤 이어지는 턴은 +1 없이 통과, 새 대화는 +1 로 센다", () => {
  const w = world();
  w.budget({ limit: 2 });
  w.delegate();
  const first = w.turn("conv-d", 1);
  assert.equal(codeOf(budgetAdmission(w.app, w.review({ clarify: { id: "conv-d", chargedRun: first } }))), "BUDGET_HARD", "사용 2/2 — 이어지는 턴도 hard");
  const w2 = world();
  w2.budget({ limit: 3 });
  w2.delegate();
  const f2 = w2.turn("conv-e", 1);
  assert.equal(codeOf(budgetAdmission(w2.app, w2.review({ clarify: { id: "conv-e", chargedRun: f2 } }))), "OK", "사용 2/3 — 이어지는 턴은 +0 이라 통과");
  // 도는 run 하나를 더 두면: 새 대화는 사용 2 + 도는 1 + 이번 1 = 4 > 3 → 막힘, 이어지는 턴은 2 + 1 + 0 = 3 → 통과
  startRun(w2.app, { kind: "delegate", agentId: w2.lead.id, projectId: w2.p.id, brain: "fake" });
  assert.equal(codeOf(budgetAdmission(w2.app, w2.review())), "BUDGET_RESERVED", "새 대화는 +1");
  assert.equal(codeOf(budgetAdmission(w2.app, w2.review({ clarify: { id: "conv-e", chargedRun: f2 } }))), "OK", "이어지는 턴은 +0");
});

test("ORB-197-budget ④ 대화 A 가 1번을 쓴 뒤 다른 대화 B·일반 위임은 여전히 1번씩 센다 — A 의 charged run 을 B 가 내밀어도 빼 주지 않는다", () => {
  const w = world();
  const runs = w.budget({ limit: 100 });
  const a1 = w.turn("conv-a", 1);
  w.turn("conv-a", 2);
  w.turn("conv-b", 1);
  w.delegate();
  assert.equal(w.used(runs), 3, "A 1 + B 1 + 위임 1");
  assert.equal(conversationContinues(w.app, { id: "conv-b", chargedRun: a1 }), false, "다른 대화의 run 으로 +1 을 뺐다");
  assert.equal(conversationContinues(w.app, { id: "conv-a", chargedRun: "run-없음" }), false);
  assert.equal(conversationContinues(w.app, { id: "conv-a", chargedRun: null }), false);
  assert.equal(conversationContinues(w.app, undefined), false);
});

test("ORB-197-budget ⑤ 기존 원장 줄(counts_run 칸 이전)은 1 로 읽혀 과거 집계가 그대로 — 열 기본값·CHECK·추가만 트리거", () => {
  const w = world();
  const runs = w.budget({ limit: 100 });
  const d = w.delegate();
  const cols = all<{ name: string; dflt_value: unknown; notnull: number }>(w.app.db, "PRAGMA table_info(cost_events)");
  const col = cols.find((x) => x.name === "counts_run");
  assert.ok(col, "counts_run 칸이 없다");
  assert.equal(String(col.dflt_value), "1");
  assert.equal(col.notnull, 1);
  // 칸 이전 줄 흉내: counts_run 을 적지 않고 넣으면 기본값 1
  run(w.app.db, "INSERT INTO cost_events (run_id, agent_id, project_id, brain, model, wall_ms, status, usage_known, idempotency_key, at) VALUES ('old-run', NULL, ?, 'fake', NULL, 0, 'estimated', 1, 'run:old-run', ?)", w.p.id, w.c.now().toISOString());
  assert.equal(w.used(runs), 2, "칸 이전 줄이 실행 횟수에서 빠졌다");
  assert.equal(costOfRun(w.app, d)?.countsRun, true);
  assert.throws(() => run(w.app.db, "UPDATE cost_events SET counts_run = 0 WHERE run_id = ?", d), /append-only/);
  assert.throws(() => run(w.app.db, "INSERT INTO cost_events (run_id, wall_ms, status, usage_known, counts_run, idempotency_key, at) VALUES ('x', 0, 'none', 1, 2, 'run:x', ?)", w.c.now().toISOString()), /CHECK/);
  const totals = listCosts(w.app, { from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" }).totals;
  assert.equal(totals.runs, 2);
});

test("ORB-197-budget ⑥ 원장의 0/1 은 run 의 refs.clarify(서버가 startRun 때만 적음)로만 정한다 — 대화가 아닌 run 에 clarify 칸 없는 refs 는 늘 1", () => {
  const w = world();
  const runs = w.budget({ limit: 100 });
  const odd = startRun(w.app, { kind: "manual", projectId: w.p.id, brain: "fake", refs: { clarify: "conv-x", counts_run: 0 } }).id;
  endRun(w.app, odd, { status: "succeeded", outcome: "completed", usage: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.01, costStatus: "estimated" });
  const odd2 = startRun(w.app, { kind: "manual", projectId: w.p.id, brain: "fake", refs: { clarify: "conv-x" } }).id;
  endRun(w.app, odd2, { status: "succeeded", outcome: "completed", usage: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.01, costStatus: "estimated" });
  assert.equal(w.used(runs), 2, "모양이 다른 refs 가 0번으로 셌다");
});

test("ORB-197-R1b ⑦ 예산 판정과 사람에게 보이는 '실행 횟수'는 같은 수 — 판정(usageOfBudget)·예산 화면(정책 사용·프로젝트별)·비용 목록·CLI 합계가 모두 대화 하나를 1번", () => {
  const w = world();
  const b = w.budget({ limit: 100 });
  for (const n of [1, 2, 3, 4]) w.turn("conv-z", n);
  w.delegate();
  const used = w.used(b);
  assert.equal(used, 2, "대화 1 + 위임 1");
  const ov = budgetOverview(w.app);
  assert.equal(ov.policies.find((x) => x.id === b.id)?.used, used, "예산 화면의 정책 사용량이 판정과 다르다");
  assert.equal(ov.totals.month.runs, used, "예산 화면의 이번 달 합계가 판정과 다르다");
  assert.equal(ov.totals.byProject.find((x) => x.key === w.p.id)?.runs, used, "예산 화면의 프로젝트별 실행 횟수가 판정과 다르다");
  assert.equal(ov.totals.byBrain.find((x) => x.key === "fake")?.runs, used, "예산 화면의 두뇌별 실행 횟수가 판정과 다르다");
  const costs = listCosts(w.app, { from: "2026-11-01T00:00:00.000Z", to: "2026-12-01T00:00:00.000Z" });
  assert.equal(costs.totals.runs, used, "비용 목록·CLI 합계(totals.runs)가 판정과 다르다");
  // 원장 줄(비용 건수)은 턴마다 하나 — sism 월간 보고서의 '건수'는 실행 횟수가 아니라 이 비용 줄 수다(가격 상태별).
  assert.equal(costs.totals.events, 5);
  assert.equal(costs.events.length, 5);
});
