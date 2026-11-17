// ORB-313 에이전트 예산은 그 에이전트의 일감 대화에도 걸린다 — 입장 요청·run·원장에 그 에이전트 id. 에이전트 만들기 대화는 지금처럼 전체·프로젝트 예산만.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createBudget, getBudget, usageOfBudget } from "../../src/budget/budget.ts";
import { one } from "../../src/core/db.ts";
import { clarifyTurn, startClarify, startWorkClarify } from "../../src/clarify/engine.ts";
import { createSession, noteCharge } from "../../src/clarify/store.ts";
import { endRun, listRuns, startRun } from "../../src/org/runs.ts";
import { cleanup } from "../web/helpers.ts";
import { ask, seen } from "./helpers.ts";
import { workWorld } from "./work-helpers.ts";

after(cleanup);

const agentRuns = (w: Awaited<ReturnType<typeof workWorld>>, limit: number) =>
  createBudget(w.app, { scope: "agent", scopeId: w.agent.id, metric: "runs", window: "day", limit, hardStop: true }, "test");
const ledger = (w: Awaited<ReturnType<typeof workWorld>>, runId: string) =>
  one<{ agent_id: string | null; counts_run: number }>(w.app.db, "SELECT agent_id, counts_run FROM cost_events WHERE run_id = ?", runId);

test("ORB-313 에이전트 실행 횟수 한도 0 · 멈춤 - 그 에이전트 이슈 대화 첫 턴은 모델을 부르지 않고 보류, 대화에 예산 보류 문장", async () => {
  const w = await workWorld({ reply: ask("무엇을 할까요?") });
  agentRuns(w, 0);
  const before = seen.length;
  const r = await startWorkClarify(w.app, { agentId: w.agent.id, brain: undefined, text: "README 에 설치 방법을 적어 줘" }, w.actor);
  assert.equal(r.result, "held", "에이전트 예산 0 인데 대화 턴이 돌았다");
  assert.equal(seen.length, before, "에이전트 예산 0 인데 모델을 불렀다");
  const last = r.session.chat.at(-1)!;
  assert.equal(last.held, true);
  assert.equal(last.code, "BUDGET_HARD");
  assert.match(last.text, /예산/);
  const run = listRuns(w.app, { kind: "manual" })[0]!;
  assert.equal(run.status, "held");
  assert.equal(run.outcome, "BUDGET_HARD");
  assert.equal(run.agentId, w.agent.id, "보류된 대화 run 도 그 에이전트 몫이어야 한다");
});

test("ORB-313 한도가 남아 있으면 대화 턴 run·원장에 그 에이전트 id, 에이전트 정책 사용량이 1 오른다", async () => {
  const w = await workWorld({ reply: ask("무엇을 할까요?") });
  const b = agentRuns(w, 5);
  const before = seen.length;
  const r = await startWorkClarify(w.app, { agentId: w.agent.id, brain: undefined, text: "README 에 설치 방법을 적어 줘" }, w.actor);
  assert.notEqual(r.result, "held");
  assert.equal(seen.length, before + 1);
  const run = listRuns(w.app, { kind: "manual" })[0]!;
  assert.equal(run.agentId, w.agent.id);
  const c = ledger(w, run.id);
  assert.ok(c, "대화 턴이 원장에 없다");
  assert.equal(c.agent_id, w.agent.id, "원장 행이 에이전트 몫이 아니다");
  assert.equal(c.counts_run, 1);
  assert.equal(usageOfBudget(w.app, getBudget(w.app, b.id), w.app.now()).used, 1, "에이전트 정책 사용량이 그대로다");
});

test("ORB-313 에이전트 만들기 대화는 에이전트 예산을 받지 않는다 - 다른 에이전트 한도 0 이어도 돌고 run 의 에이전트는 비어 있다", async () => {
  const w = await workWorld({ reply: ask("어떤 에이전트를 만들까요?") });
  agentRuns(w, 0);
  const r = await startClarify(w.app, { purpose: "agent", projectId: w.project.id, brain: "reader", text: "리뷰 담당을 만들어 줘" }, w.actor);
  assert.notEqual(r.result, "held");
  const run = listRuns(w.app, { kind: "manual" })[0]!;
  assert.equal(run.agentId, null);
  assert.equal(ledger(w, run.id)?.agent_id ?? null, null);
});

test("ORB-313 한 대화 = 실행 1번은 에이전트 몫에서도 그대로 - 같은 대화 두 번째 턴은 원장 0, 사용량 1", async () => {
  const w = await workWorld({ replies: { "둘째": ask("두 번째 질문"), "첫째": ask("첫 번째 질문") } });
  const b = agentRuns(w, 5);
  const r1 = await startWorkClarify(w.app, { agentId: w.agent.id, brain: undefined, text: "첫째" }, w.actor);
  const r2 = await clarifyTurn(w.app, r1.session.id, "둘째", w.actor);
  assert.equal(r2.result, "asked");
  const runs = listRuns(w.app, { agentId: w.agent.id, kind: "manual" });
  assert.equal(runs.length, 2);
  assert.deepEqual(runs.map((r) => ledger(w, r.id)?.counts_run).sort(), [0, 1]);
  assert.equal(usageOfBudget(w.app, getBudget(w.app, b.id), w.app.now()).used, 1);
});

test("ORB-313 고치기 전에 에이전트 없이 정산된 옛 이슈 대화 - 이어지는 턴은 그 에이전트 몫의 1번으로 센다(옛 정산을 인정하지 않음)", async () => {
  const w = await workWorld({ reply: ask("무엇을 할까요?") });
  const b = agentRuns(w, 1);
  const s = createSession(w.app, { purpose: "work", projectId: w.project.id, agentId: w.agent.id, brain: "reader" }, w.actor);
  const old = startRun(w.app, { kind: "manual", projectId: w.project.id, brain: "reader", refs: { clarify: { id: s.id, purpose: "work", turn: 0 } } });
  endRun(w.app, old.id, { status: "succeeded", outcome: "completed", costStatus: "subscription", usage: { in: 10, out: 10, cacheRead: 0, cacheWrite: 0 } });
  noteCharge(w.app, s.id, old.id);
  assert.equal(ledger(w, old.id)?.agent_id ?? null, null);
  const r = await clarifyTurn(w.app, s.id, "README 설치 방법", w.actor);
  assert.equal(r.result, "asked");
  const run = listRuns(w.app, { agentId: w.agent.id, kind: "manual" })[0]!;
  assert.equal(ledger(w, run.id)?.counts_run, 1, "옛 정산(에이전트 없음)을 이 에이전트 몫으로 쳤다");
  assert.equal(usageOfBudget(w.app, getBudget(w.app, b.id), w.app.now()).used, 1, "에이전트 사용량이 0 그대로다");
  const r2 = await clarifyTurn(w.app, s.id, "하나 더", w.actor);
  assert.equal(r2.result, "held", "에이전트 한도 1 을 다 썼는데 다음 턴이 돌았다");
});
