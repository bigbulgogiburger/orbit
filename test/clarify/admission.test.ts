// ORB-197 되묻기 대화의 입장(ESTOP·예산) — 실제 엔진으로. 입장은 시작·두뇌 직전·끝난 뒤 세 번이고, 막히면 질문 수가 늘지 않고 두뇌 답은 버린다.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createBudget, usageOfBudget } from "../../src/budget/budget.ts";
import { costOfRun } from "../../src/budget/ledger.ts";
import { one } from "../../src/core/db.ts";
import { registerAdmission } from "../../src/core/hooks.ts";
import { setEstop } from "../../src/heartbeat/estop.ts";
import { clarifyTurn, startClarify } from "../../src/clarify/engine.ts";
import { listRuns } from "../../src/org/runs.ts";
import { cleanup } from "../web/helpers.ts";
import { during, seen, world } from "./helpers.ts";

after(cleanup);

// 입장 검사 사이에 끼어드는 시험용 검사 — n 번째 되묻기 입장(estop 검사가 지난 뒤)에서 ESTOP 을 켠다.
const probe: { at: number; n: number; on: ((app: Parameters<Parameters<typeof registerAdmission>[1]>[0]) => void) | null } = { at: 0, n: 0, on: null };
registerAdmission("clarify-test-probe", (app, r) => {
  if (r.clarify !== undefined && probe.on !== null && ++probe.n === probe.at) probe.on(app);
  return { ok: true };
});
const arm = (at: number, on: typeof probe.on) => Object.assign(probe, { at, n: 0, on });
const estopOn = (app: Parameters<NonNullable<typeof probe.on>>[0]) => void setEstop(app, { on: true, by: "test", reason: "시험 멈춤" });

test("ORB-197-admission ESTOP 이 켜진 채 시작 - 모델 부름 0, run held, 질문 수 0", async () => {
  arm(0, null);
  const w = world();
  setEstop(w.app, { on: true, by: w.owner.id, reason: "시험 멈춤" });
  const before = seen.length;
  const r = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "x" }, w.actor);
  assert.equal(r.result, "held");
  assert.equal(seen.length, before, "ESTOP 인데 모델을 불렀다");
  assert.equal(r.session.asked, 0);
  assert.equal(listRuns(w.app, { kind: "manual" })[0]!.status, "held");
  assert.equal(r.session.chat.at(-1)!.held, true);
});

test("ORB-197-admission 시작 입장이 지난 뒤(모델 직전) ESTOP - 두 번째 입장에서 막혀 모델 부름 0", async () => {
  const w = world();
  arm(1, estopOn); // 첫 입장(시작) 안에서 estop 검사가 지난 뒤에 켠다 → 두뇌 직전 입장이 본다
  const before = seen.length;
  const r = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "x" }, w.actor);
  arm(0, null);
  assert.equal(r.result, "held");
  assert.equal(seen.length, before, "모델 직전 ESTOP 인데 모델을 불렀다");
  assert.equal(r.session.asked, 0);
  assert.equal(listRuns(w.app, { kind: "manual" })[0]!.outcome, "ESTOP");
});

test("ORB-197-admission 모델이 도는 중 ESTOP - 끝난 뒤 입장에서 막혀 답을 버린다(질문 수 그대로, 대체 질문 없음)", async () => {
  arm(0, null);
  const w = world();
  during.fn = (app) => estopOn(app);
  const r = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "x" }, w.actor);
  during.fn = null;
  assert.equal(r.result, "held");
  assert.equal(r.session.asked, 0);
  assert.equal(r.session.chat.some((c) => c.question !== undefined || c.fallback), false);
  const run = listRuns(w.app, { kind: "manual" })[0]!;
  assert.equal(run.status, "held");
  assert.equal(costOfRun(w.app, run.id)?.status !== "none", true, "모델을 부른 run 의 비용이 원장에 없다");
});

test("ORB-197-admission 예산(실행 횟수) 한도 1 - 첫 턴이 1번을 쓰면 이어지는 턴은 HARD(사용 ≥ 한도), 모델 부름 1번", async () => {
  arm(0, null);
  const w = world({ budget: false });
  const b = createBudget(w.app, { scope: "global", metric: "runs", window: "day", limit: 1 }, "test");
  const before = seen.length;
  const a = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "x" }, w.actor);
  assert.equal(a.result, "asked");
  const c = await clarifyTurn(w.app, a.session.id, "다음", w.actor);
  assert.equal(c.result, "held");
  assert.equal(listRuns(w.app, { kind: "manual" })[0]!.outcome, "BUDGET_HARD");
  assert.equal(seen.length - before, 1);
  assert.equal(usageOfBudget(w.app, b, w.app.now()).used, 1);
});

test("ORB-197-admission 예산 한도 2 - 질문 3번 + 초안 = 실행 횟수 1, charged_run 은 첫 턴, 새 대화는 다시 +1", async () => {
  arm(0, null);
  const w = world({ budget: false, replies: { "asked=3 mode=ask]": JSON.stringify({ draft: { name: "shop-lead" }, notes: "초안" }) } });
  const b = createBudget(w.app, { scope: "global", metric: "runs", window: "day", limit: 2 }, "test");
  let r = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "x" }, w.actor);
  const first = listRuns(w.app, { kind: "manual" })[0]!.id;
  for (let i = 0; i < 3; i++) r = await clarifyTurn(w.app, r.session.id, "답", w.actor);
  assert.equal(r.result, "drafted");
  assert.equal(usageOfBudget(w.app, b, w.app.now()).used, 1, "대화 하나가 실행 1번이 아니다");
  assert.equal(one<{ charged_run: string }>(w.app.db, "SELECT charged_run FROM clarify_sessions WHERE id = ?", r.session.id)!.charged_run, first);
  const n = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "y" }, w.actor);
  assert.equal(n.result, "asked");
  assert.equal(usageOfBudget(w.app, b, w.app.now()).used, 2);
  const n2 = await clarifyTurn(w.app, n.session.id, "다음", w.actor);
  assert.equal(n2.result, "held", "사용 2/2 - 이어지는 턴도 막힌다");
});

test("ORB-197-admission 첫 턴이 ESTOP 으로 모델을 못 부르면 다음 턴이 1번을 맡는다 - charged_run 은 모델을 부른 턴", async () => {
  arm(0, null);
  const w = world({ budget: false });
  const b = createBudget(w.app, { scope: "global", metric: "runs", window: "day", limit: 5 }, "test");
  setEstop(w.app, { on: true, by: w.owner.id, reason: "멈춤" });
  const a = await startClarify(w.app, { purpose: "agent", projectId: w.p.id, brain: "builder", text: "x" }, w.actor);
  assert.equal(a.result, "held");
  assert.equal(one<{ charged_run: string | null }>(w.app.db, "SELECT charged_run FROM clarify_sessions WHERE id = ?", a.session.id)!.charged_run, null);
  setEstop(w.app, { on: false, by: w.owner.id });
  const c = await clarifyTurn(w.app, a.session.id, "다시", w.actor);
  assert.equal(c.result, "asked");
  const second = listRuns(w.app, { kind: "manual" })[0]!;
  assert.equal(costOfRun(w.app, second.id)?.countsRun, true);
  assert.equal(one<{ charged_run: string }>(w.app.db, "SELECT charged_run FROM clarify_sessions WHERE id = ?", a.session.id)!.charged_run, second.id);
  assert.equal(usageOfBudget(w.app, b, w.app.now()).used, 1);
});
