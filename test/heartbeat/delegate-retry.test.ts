// #67: 실제 tick → 등록된 위임 일꾼 → fake hang → run 종료 경로(일꾼 대역 없음).
import assert from "node:assert/strict";
import test, { after, type TestContext } from "node:test";
import { applyApproval, getApproval, listApprovals, receiveApproval } from "../../src/approvals/approvals.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { getBrain, probeBrain, saveBrain } from "../../src/brains/index.ts";
import { awaitPending, emitRunEnded } from "../../src/core/hooks.ts";
import { beginDelegate } from "../../src/delegate/index.ts";
import { listWakes, setEstop, streakOf, tick } from "../../src/heartbeat/index.ts";
import { addStrike } from "../../src/heartbeat/store.ts";
import { reconcile } from "../../src/heartbeat/reconcile.ts";
import { raiseStuck } from "../../src/heartbeat/gates.ts";
import { createAgent, getAgent, holdAgent, releaseAgent, updateAgent } from "../../src/org/agents.ts";
import { listRuns } from "../../src/org/runs.ts";
import { createWork, finishCheckout, getWork, updateWork } from "../../src/org/work.ts";
import { cleanup, clock } from "../web/helpers.ts";
import { unattendedCard, world } from "./helpers.ts";

after(cleanup);

function unknownIncident(w: ReturnType<typeof setup>) {
  const ended = w.runs()[0]!;
  const wake = w.wakes().find((x) => x.id === ended.refs.wakeId)!;
  w.app.db.prepare("DELETE FROM wakes WHERE parent_id = ?").run(wake.id);
  w.app.db.prepare("UPDATE wakes SET status = 'claimed', outcome = NULL, ended_at = NULL, lease_until = ? WHERE id = ?").run(new Date(w.c.now().getTime() + 3_600_000).toISOString(), wake.id);
  w.app.db.prepare("UPDATE runs SET status = 'failed', outcome = 'unknown-terminal-result', refs = json_remove(refs, '$.retryable') WHERE id = ?").run(ended.id);
  emitRunEnded(w.app, { runId: ended.id });
  const card = listApprovals(w.app, { kind: "heartbeat-stuck", status: ["open", "answered"] })[0]!;
  assert.ok(card);
  return { ended, card };
}

test("reject: #67 r2 이전 사건의 접수 답은 새 미확인 종료의 멈춤을 풀지 않는다", async (t) => {
  const w = setup(t);
  await w.step();
  const first = unknownIncident(w);
  receiveApproval(w.app, { id: first.card.id, answer: "approve", personId: w.owner.id, seenViewHash: first.card.viewHash, channel: "web", identityVerified: true });
  releaseAgent(w.app, w.lead.id, "heartbeat-stuck", `person:${w.owner.id}`);
  w.c.advance(60_000);
  await w.step();
  const second = unknownIncident(w);
  assert.notEqual(first.ended.id, second.ended.id);
  assert.equal(second.card.payload.runId, second.ended.id, "카드가 그 미확인 종료 run에 묶이지 않았다");
  assert.notEqual(first.card.id, second.card.id, "새 사건이 옛 카드 id를 재사용했다");
  assert.notEqual(first.card.cardId, second.card.cardId, "카드 계보도 사건별로 달라야 한다");
  assert.throws(() => applyApproval(w.app, first.card.id, "test"), { code: "CONFLICT" });
  await w.step();
  assert.equal(w.runs().length, 2, "옛 답으로 자동 실행이 재개됐다");
  assert.deepEqual(getAgent(w.app, w.lead.id).holds, ["heartbeat-stuck"]);
  receiveApproval(w.app, { id: second.card.id, answer: "approve", personId: w.owner.id, seenViewHash: second.card.viewHash, channel: "web", identityVerified: true });
  applyApproval(w.app, second.card.id, "test");
  await w.step();
  assert.equal(w.runs().length, 3, "현재 사건의 새 승인은 재개해야 한다");
});

for (const answered of [false, true]) {
  test(`reject: #67 r2 다른 경로로 푼 사건의 카드는 만료 - answered=${answered}`, async (t) => {
    const w = setup(t);
    await w.step();
    const { card } = unknownIncident(w);
    if (answered) receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
    releaseAgent(w.app, w.lead.id, "heartbeat-stuck", "test");
    if (answered) assert.equal(getApproval(w.app, card.id).status, "expired", "카드 직접 조회가 옛 접수 답을 살려 두었다");
    else assert.equal(listApprovals(w.app, { kind: "heartbeat-stuck", status: ["open", "answered"] }).length, 0, "목록에 풀린 사건의 카드가 남았다");
    assert.equal(getApproval(w.app, card.id).status, "expired");
    assert.throws(() => receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true }), { code: "CONFLICT" });
  });
}

test("reject: #67 r2 이미 적용한 옛 답의 재적용도 새 사건에 효력이 없다", async (t) => {
  const w = setup(t);
  await w.step();
  const first = unknownIncident(w);
  receiveApproval(w.app, { id: first.card.id, answer: "approve", personId: w.owner.id, seenViewHash: first.card.viewHash, channel: "web", identityVerified: true });
  applyApproval(w.app, first.card.id, "test");
  w.c.advance(60_000);
  await w.step();
  const second = unknownIncident(w);
  assert.notEqual(first.card.cardId, second.card.cardId);
  assert.equal(applyApproval(w.app, first.card.id, "test").status, "applied");
  await w.step();
  assert.equal(w.runs().length, 2);
  assert.deepEqual(getAgent(w.app, w.lead.id).holds, ["heartbeat-stuck"]);
});

test("reject: #67 r2 같은 시각에도 run 또는 hold가 바뀌면 새 사건, 같은 사건은 멱등", (t) => {
  const w = setup(t);
  const card = raiseStuck(w.app, w.project.id, w.lead.id, 0, "unknown", "run-one");
  assert.equal(raiseStuck(w.app, w.project.id, w.lead.id, 0, "unknown", "run-one").id, card.id);
  receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  const next = raiseStuck(w.app, w.project.id, w.lead.id, 0, "unknown", "run-two");
  assert.notEqual(next.cardId, card.cardId, "같은 hold의 다른 run이 옛 답을 재사용했다");
  assert.equal(getApproval(w.app, card.id).status, "expired");
  assert.throws(() => applyApproval(w.app, card.id, "test"), { code: "CONFLICT" });
  releaseAgent(w.app, w.lead.id, "heartbeat-stuck", "test");
  const third = raiseStuck(w.app, w.project.id, w.lead.id, 0, "unknown", "run-two");
  assert.notEqual(third.cardId, next.cardId, "같은 시각에 다시 걸린 hold를 옛 hold로 보았다");
  const agent = getAgent(w.app, w.lead.id);
  updateAgent(w.app, agent.id, agent.version, { autoPickup: false }, "test");
  holdAgent(w.app, agent.id, "unrelated", "test");
  releaseAgent(w.app, agent.id, "unrelated", "test");
  receiveApproval(w.app, { id: third.id, answer: "approve", personId: w.owner.id, seenViewHash: third.viewHash, channel: "web", identityVerified: true });
  assert.equal(applyApproval(w.app, third.id, "test").status, "applied", "무관한 설정·다른 hold 변경이 현재 사건을 무효화했다");
  assert.equal(getAgent(w.app, agent.id).autoPickup, false);
});

test("reject: #67 r2 새 카드를 내기 전 재획득한 hold도 옛 접수 답으로 풀 수 없다", (t) => {
  const w = setup(t);
  const card = raiseStuck(w.app, w.project.id, w.lead.id, 0, "unknown", "run-one");
  receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  releaseAgent(w.app, w.lead.id, "heartbeat-stuck", "test");
  holdAgent(w.app, w.lead.id, "heartbeat-stuck", "test");
  assert.throws(() => applyApproval(w.app, card.id, "test"), { code: "CONFLICT" });
  assert.equal(getApproval(w.app, card.id).status, "expired");
  assert.deepEqual(getAgent(w.app, w.lead.id).holds, ["heartbeat-stuck"]);
});

function setup(t: TestContext, scenario = "hang") {
  // fake 두뇌의 10초 sleep만 1ms로 줄인다. 재시도 대기는 App.now 가짜 시계로 검증한다.
  // 실제 worktree·두뇌 어댑터·checkout/finish·틱·종료 훅은 그대로 실행한다.
  const realTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", ((fn: (...args: unknown[]) => void, ms: number | undefined, ...args: unknown[]) => realTimeout(fn, ms === 10_000 ? 1 : ms, ...args)) as typeof setTimeout);
  const c = clock(new Date("2026-10-17T02:00:00.000Z"));
  const w = world({ now: c.now, agent: { brain: "retry-hang", autoPickup: true, autoStart: true } });
  saveBrain(w.app, { name: "retry-hang", kind: "fake", permission: "workspace-write", timeoutSec: 10, inactivitySec: 10, options: { scenario } }, "test");
  unattendedCard(w);
  const item = createWork(w.app, { projectId: w.project.id, title: "일시 실패하는 일", assigneeAgentId: w.lead.id }, `person:${w.owner.id}`);
  const runs = () => listRuns(w.app, { projectId: w.project.id, kind: "delegate" });
  const wakes = () => listWakes(w.app, { projectId: w.project.id });
  const step = async () => { await tick(w.app); await awaitPending(); };
  return { ...w, c, item, runs, wakes, step };
}

test("reject: #67 자동 위임 inactivity는 30초+지터 × 두 번 재시도하고 소진 3회면 카드·담당 유지 - 내부 판 증가로 새 집기 금지", async (t) => {
  const w = setup(t);
  let count = 0;
  for (let chain = 1; chain <= 3; chain++) {
    await w.step();
    count++;
    assert.equal(w.runs().length, count);
    assert.equal(w.runs()[0]?.outcome, "brain:inactivity");
    for (let attempt = 1; attempt <= 2; attempt++) {
      const retry = w.wakes().find((x) => x.status === "queued" && x.source === "retry");
      assert.ok(retry, "비동기 위임 실패의 재시도 wake가 없다");
      assert.equal(retry.attempt, attempt);
      assert.equal(retry.target.workVersion, getWork(w.app, w.item.id).version, "checkout/finish 뒤 현재 판에 묶이지 않았다");
      const delay = Date.parse(retry.notBefore) - w.c.now().getTime();
      assert.ok(delay >= 30_000 && delay < 35_000, `대기 ${delay}ms`);
      const prior = w.runs()[0]!;
      emitRunEnded(w.app, { runId: prior.id });
      assert.equal(w.wakes().filter((x) => x.status === "queued" && x.source === "retry").length, 1, "중복 종료 통지로 재시도 중복");
      w.c.set(new Date(Date.parse(retry.notBefore) - 1));
      await w.step();
      assert.equal(w.runs().length, count, "재시도 시각 전에 내부 version을 새 일로 집었다");
      w.c.set(new Date(retry.notBefore));
      await w.step();
      count++;
      assert.equal(w.runs().length, count);
    }
    assert.equal(w.wakes().filter((x) => x.source === "retry" && x.parentId === w.wakes().find((x) => x.source === "retry" && x.attempt === 2)?.parentId).length, 2);
    assert.equal(w.wakes().filter((x) => x.status === "queued" && x.source === "retry").length, 0, "세 번째 재시도가 생겼다");
    assert.equal(streakOf(w.app, w.project.id).strikes, chain, "시작 성공이 소진 횟수를 지웠다: " + JSON.stringify(w.wakes().map((x) => ({ id: x.id, attempt: x.attempt, target: x.target, outcome: x.outcome, runId: x.runId }))));
    emitRunEnded(w.app, { runId: w.runs()[0]!.id });
    assert.equal(streakOf(w.app, w.project.id).strikes, chain, "중복 종료 통지로 소진을 두 번 셌다");
    await w.step();
    assert.equal(w.runs().length, count, "소진 직후 새 version으로 다시 집었다");
    assert.equal(getWork(w.app, w.item.id).assigneeAgentId, w.lead.id);
    if (chain < 3) w.c.set(new Date(streakOf(w.app, w.project.id).cooldownUntil!));
  }
  assert.equal(count, 9);
  const [card] = listApprovals(w.app, { kind: "heartbeat-stuck", status: ["open"] });
  assert.ok(card, "소진이 쌓였는데 막힘 카드가 없다");
  assert.deepEqual(getAgent(w.app, w.lead.id).holds, ["heartbeat-stuck"]);
  receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  await w.step();
  assert.equal(w.runs().length, 9, "막힘 카드 접수만으로 재개됐다");
  applyApproval(w.app, card.id, "test");
  await w.step();
  assert.equal(w.runs().length, 10, "막힘 카드 적용 뒤 새 집기가 안 된다");
  assert.equal(streakOf(w.app, w.project.id).strikes, 0);
});

test("reject: #67 재시도 대기 중 사람이 고친 진짜 새 판은 바로 집고 옛 재시도는 stale", async (t) => {
  const w = setup(t);
  await w.step();
  const old = w.wakes().find((x) => x.source === "retry" && x.status === "queued");
  assert.ok(old, "재시도가 없다");
  w.c.advance(10_000);
  const current = getWork(w.app, w.item.id);
  const edited = updateWork(w.app, current.id, current.version, { body: "사람이 고친 최신 본문" }, `person:${w.owner.id}`);
  await w.step();
  assert.equal(w.runs().length, 2, "사람이 고친 새 판을 옛 재시도 대기에 묶었다");
  assert.ok(w.wakes().some((x) => x.source === "timer" && x.target.workVersion === edited.version));
  w.c.set(new Date(old.notBefore));
  await w.step();
  assert.equal(w.runs().length, 2);
  assert.equal(w.wakes().find((x) => x.id === old.id)?.skipReason, "stale");
});

test("reject: #67 위임이 도는 중 사람 수정은 checkout/finish 증가로 덮지 않고 새 집기로 남긴다", async (t) => {
  const w = setup(t);
  await tick(w.app);
  const running = getWork(w.app, w.item.id);
  assert.equal(running.status, "in_progress");
  updateWork(w.app, running.id, running.version, { body: "실행 중 사람이 수정" }, `person:${w.owner.id}`);
  await awaitPending();
  assert.equal(w.wakes().filter((x) => x.source === "retry").length, 0, "실행 중 수정한 판을 옛 실행의 재시도로 썼다");
  await w.step();
  assert.equal(w.runs().length, 2, "실행 중 사람이 고친 판을 새로 집지 않았다");
});

test("reject: #67 재시도 직전 ESTOP·담당 상태·무인 입장을 다시 확인한다", async (t) => {
  const w = setup(t);
  await w.step();
  const retry = w.wakes().find((x) => x.status === "queued" && x.source === "retry");
  assert.ok(retry);
  setEstop(w.app, { on: true, by: "test" });
  w.c.set(new Date(retry.notBefore));
  await w.step();
  assert.equal(w.runs().length, 1, "ESTOP 중 재시도 시작");
  setEstop(w.app, { on: false, by: "test" });
  const a = requestUnattendedLocal(w.app, w.project.id, false, "test");
  receiveApproval(w.app, { id: a.id, answer: "approve", personId: w.owner.id, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
  applyApproval(w.app, a.id, "test");
  await w.step();
  assert.equal(w.runs().length, 2);
  assert.equal(w.runs()[0]?.outcome, "admission:no_isolated_executor", "재시도가 옛 입장 허용을 재사용했다");
  assert.equal(getWork(w.app, w.item.id).status, "todo");
});

test("reject: #67 재시도 전에 담당이 쉬면 위임을 시작하지 않는다", async (t) => {
  const w = setup(t);
  await w.step();
  const retry = w.wakes().find((x) => x.status === "queued" && x.source === "retry");
  assert.ok(retry);
  const a = getAgent(w.app, w.lead.id);
  updateAgent(w.app, a.id, a.version, { autoPickup: false }, "test");
  w.c.set(new Date(retry.notBefore));
  await w.step();
  assert.equal(w.runs().length, 1);
  assert.equal(w.wakes().find((x) => x.id === retry.id)?.skipReason, "auto_pickup_off");
});

test("reject: #67 영구 모델 실패는 blocked 그대로 두고 자동 재시도하지 않는다", async (t) => {
  const w = setup(t, "fail");
  await w.step();
  assert.equal(w.runs()[0]?.outcome, "brain:failed");
  assert.equal(getWork(w.app, w.item.id).status, "blocked");
  assert.equal(w.wakes().find((x) => x.source === "timer")?.status, "failed", "영구 실패를 집기 성공으로 닫았다");
  w.c.advance(3_600_000);
  await w.step();
  assert.equal(w.runs().length, 1);
  assert.equal(w.wakes().filter((x) => x.source === "retry").length, 0);
});

test("reject: #67 사람이 누른 위임의 일시 실패는 하트비트 재시도로 바꾸지 않는다", async (t) => {
  const w = setup(t);
  const s = (await beginDelegate(w.app, { workItemId: w.item.id, actor: `person:${w.owner.id}`, trigger: "human" }));
  const done = await s.done;
  assert.equal(done.outcome, "brain:inactivity");
  assert.equal(getWork(w.app, w.item.id).status, "todo");
  assert.deepEqual(w.wakes(), []);
  assert.equal(streakOf(w.app, w.project.id).strikes, 0);
});

test("reject: #67 종료 통지를 놓친 claimed 집기도 다음 틱에서 한 번만 마감한다", async (t) => {
  const w = setup(t);
  await w.step();
  const ended = w.runs()[0]!;
  const root = w.wakes().find((x) => x.source === "timer")!;
  // run 종료는 확정됐지만 종료 훅의 DB 변경은 롤백된 재시작 경계를 재현한다.
  w.app.db.prepare("DELETE FROM wakes WHERE parent_id = ?").run(root.id);
  w.app.db.prepare("UPDATE wakes SET status = 'claimed', outcome = NULL, ended_at = NULL, lease_until = ? WHERE id = ?").run(new Date(w.c.now().getTime() + 3_600_000).toISOString(), root.id);
  await w.step();
  assert.equal(w.runs().length, 1);
  assert.equal(w.wakes().find((x) => x.id === root.id)?.status, "failed");
  assert.equal(w.wakes().filter((x) => x.source === "retry").length, 1, "완료 run의 claimed wake가 남았다");
  emitRunEnded(w.app, { runId: ended.id });
  await w.step();
  assert.equal(w.wakes().filter((x) => x.source === "retry").length, 1);
});

test("reject: #67 재시도 전에 사람이 담당을 바꾸면 옛 담당에게 위임하지 않는다", async (t) => {
  const w = setup(t);
  await w.step();
  const retry = w.wakes().find((x) => x.source === "retry")!;
  const other = createAgent(w.app, { projectId: w.project.id, name: "other-worker", role: "builder", brain: "fake" }, "test");
  const current = getWork(w.app, w.item.id);
  updateWork(w.app, current.id, current.version, { assigneeAgentId: other.id }, `person:${w.owner.id}`);
  w.c.set(new Date(retry.notBefore));
  await w.step();
  assert.equal(w.runs().length, 1);
  assert.equal(w.wakes().find((x) => x.id === retry.id)?.skipReason, "stale");
  assert.equal(getWork(w.app, w.item.id).assigneeAgentId, other.id);
});

test("reject: #67 자동 위임의 즉시 건강검진 실패도 종료 연결을 놓치지 않는다", async (t) => {
  const w = setup(t);
  saveBrain(w.app, { name: "retry-hang", kind: "codex", cli: "orbit67-no-such-codex", model: "gpt-6.1-sol", permission: "workspace-write" }, "test");
  await w.step();
  assert.equal(w.runs()[0]?.outcome, "brain-unavailable");
  const retry = w.wakes().find((x) => x.source === "retry");
  assert.ok(retry, "즉시 종료한 위임의 연결을 놓쳤다");
  assert.ok(Date.parse(retry.notBefore) - w.c.now().getTime() >= 30_000);
});

test("reject: #67 다른 점검이 프로젝트 횟수를 지워도 같은 이슈의 소진 3회는 막힘 카드로 넘긴다", async (t) => {
  const w = setup(t);
  for (let chain = 1; chain <= 3; chain++) {
    await w.step();
    for (let attempt = 1; attempt <= 2; attempt++) {
      const retry = w.wakes().find((x) => x.source === "retry" && x.status === "queued");
      assert.ok(retry, `chain ${chain} attempt ${attempt}: 재시도가 없다`);
      assert.equal(retry.attempt, attempt);
      w.c.set(new Date(retry.notBefore));
      await w.step();
    }
    assert.equal(w.runs().length, chain * 3);
    assert.equal(w.wakes().filter((x) => x.outcome === "transient:hold").length, chain, "같은 이슈의 소진 이력을 잃었다");
    assert.equal(listApprovals(w.app, { kind: "heartbeat-stuck", status: ["open"] }).length, chain === 3 ? 1 : 0, "프로젝트 횟수 초기화로 같은 이슈의 소진 카드를 우회했다");
    if (chain < 3) {
      // 다른 점검 성공의 효과. 전역 strike와 일감 소진 이력은 서로 다른 집계다.
      w.app.db.prepare("UPDATE heartbeat_streaks SET strikes = 0, cooldown_until = NULL WHERE project_id = ?").run(w.project.id);
      w.c.advance(60_000 * 2 ** (chain - 1)); // 전역 횟수를 지워도 일감별 1분·2분 대기는 지킨다.
    }
  }
  assert.deepEqual(getAgent(w.app, w.lead.id).holds, ["heartbeat-stuck"]);
  assert.equal(getWork(w.app, w.item.id).assigneeAgentId, w.lead.id);
});

test("reject: #67 run 확정 뒤 wake 연결 전에 사라진 위임도 회수 후 같은 재시도로 잇는다", async (t) => {
  const w = setup(t);
  await w.step();
  const ended = w.runs()[0]!;
  const root = w.wakes().find((x) => x.source === "timer")!;
  w.app.db.prepare("DELETE FROM wakes WHERE parent_id = ?").run(root.id);
  // run은 확정됐지만 doPickup이 run_id를 적기 전에 끊긴 상태. reapRuns는 종료 통지 뒤 checkout을 놓는다.
  w.app.db.prepare("UPDATE wakes SET status = 'claimed', outcome = NULL, ended_at = NULL, run_id = NULL, lease_until = ? WHERE id = ?").run(new Date(w.c.now().getTime() + 3_600_000).toISOString(), root.id);
  w.app.db.prepare("UPDATE runs SET status = 'failed', outcome = 'orphaned', refs = json_remove(refs, '$.retryable') WHERE id = ?").run(ended.id);
  w.app.db.prepare("UPDATE work_items SET status = 'in_progress', checkout_run_id = ?, version = ? WHERE id = ?").run(ended.id, w.item.version + 1, w.item.id);
  emitRunEnded(w.app, { runId: ended.id });
  finishCheckout(w.app, w.item.id, ended.id, "todo", "system");
  await w.step();
  const closed = w.wakes().find((x) => x.id === root.id)!;
  assert.equal(closed.status, "failed", "회수 전에 run 연결을 놓쳐 claimed가 남았다");
  assert.equal(closed.runId, ended.id);
  assert.equal(w.runs().length, 1, "회수 뒤 내부 version을 새 집기로 시작했다");
  const retry = w.wakes().find((x) => x.source === "retry")!;
  assert.ok(retry);
  assert.equal(retry.target.workVersion, getWork(w.app, w.item.id).version);
  assert.ok(Date.parse(retry.notBefore) - w.c.now().getTime() >= 30_000);
});

test("reject: #67 r1 중단으로 skipped된 재시도는 다시 켜면 같은 계보·시도 번호로 재개한다", async (t) => {
  const w = setup(t);
  await w.step();
  const root = w.wakes().find((x) => x.source === "timer")!;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const retry = w.wakes().find((x) => x.source === "retry" && x.status === "queued")!;
    assert.ok(retry);
    assert.equal(retry.attempt, attempt);
    let a = getAgent(w.app, w.lead.id);
    updateAgent(w.app, a.id, a.version, { autoPickup: false }, "test");
    w.c.set(new Date(retry.notBefore));
    await w.step();
    assert.equal(w.wakes().find((x) => x.id === retry.id)?.skipReason, "auto_pickup_off");
    w.c.advance(7_200_000);
    await w.step();
    assert.equal(w.runs().length, attempt, "꺼진 동안 새 위임이 시작됐다");
    a = getAgent(w.app, w.lead.id);
    updateAgent(w.app, a.id, a.version, { autoPickup: true }, "test");
    await w.step();
    assert.equal(w.runs().length, attempt + 1, "skipped된 재시도가 timer 열쇠를 영원히 잡았다");
    const resumed = w.wakes().find((x) => x.id === w.runs()[0]!.refs.wakeId)!;
    assert.equal(resumed.source, "retry");
    assert.equal(resumed.attempt, attempt, "다시 켜자 시도 번호가 초기화됐다");
    assert.equal(resumed.parentId, root.id);
    assert.equal(getWork(w.app, w.item.id).assigneeAgentId, w.lead.id);
  }
  assert.equal(w.wakes().filter((x) => x.source === "timer").length, 1);
  assert.equal(w.wakes().filter((x) => x.source === "retry").length, 2, "멈춤·재개가 최대 두 번 제한을 우회했다");
  assert.equal(streakOf(w.app, w.project.id).strikes, 1);
});

for (const { status, retryable } of [{ status: "failed", retryable: undefined }, { status: "failed", retryable: false }, { status: "succeeded", retryable: false }]) {
  test(`reject: #67 r1 모르는 종료는 성공이 아니다 - ${status} retryable ${String(retryable)}`, async (t) => {
    const w = setup(t);
    await w.step();
    const root = w.wakes().find((x) => x.source === "timer")!;
    const ended = w.runs()[0]!;
    w.app.db.prepare("DELETE FROM wakes WHERE parent_id = ?").run(root.id);
    w.app.db.prepare("UPDATE wakes SET status = 'claimed', outcome = NULL, ended_at = NULL, lease_until = ? WHERE id = ?").run(new Date(w.c.now().getTime() + 3_600_000).toISOString(), root.id);
    w.app.db.prepare("UPDATE runs SET status = ?, outcome = 'unknown-terminal-result', refs = json_remove(refs, '$.retryable') WHERE id = ?").run(status, ended.id);
    if (retryable === false) w.app.db.prepare("UPDATE runs SET refs = json_set(refs, '$.retryable', json('false')) WHERE id = ?").run(ended.id);
    addStrike(w.app, w.project.id, "이전 실패");
    addStrike(w.app, w.project.id, "이전 실패");
    emitRunEnded(w.app, { runId: ended.id });
    assert.equal(w.wakes().find((x) => x.id === root.id)?.status, "failed", "모르는 실패를 성공으로 닫았다");
    assert.equal(streakOf(w.app, w.project.id).strikes, 2, "모르는 실패가 누적 소진을 지웠다");
    assert.equal(listApprovals(w.app, { kind: "heartbeat-stuck", status: ["open"] }).length, 1, "모르는 종료를 사람에게 넘기지 않았다");
    assert.deepEqual(getAgent(w.app, w.lead.id).holds, ["heartbeat-stuck"]);
    assert.equal(w.wakes().filter((x) => x.source === "retry").length, 0, "멈췄는지 모르는 실행을 자동 재시도했다");
    emitRunEnded(w.app, { runId: ended.id });
    w.c.advance(3_600_000);
    await w.step();
    assert.equal(w.runs().length, 1);
    assert.equal(listApprovals(w.app, { kind: "heartbeat-stuck", status: ["open"] }).length, 1);
    assert.equal(streakOf(w.app, w.project.id).strikes, 2);
    const card = listApprovals(w.app, { kind: "heartbeat-stuck", status: ["open"] })[0]!;
    receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
    await w.step();
    assert.equal(w.runs().length, 1, "카드 접수만으로 모르는 실행을 다시 맡겼다");
    applyApproval(w.app, card.id, "test");
    await w.step();
    assert.equal(w.runs().length, 2, "사람이 재개를 적용해도 옛 열쇠가 이슈를 잡았다");
  });
}

test("reject: #67 r1 실제 brain-missing은 성공으로 닫지 않고 프로필 복구 뒤 재시도한다", async (t) => {
  const w = setup(t);
  // 살아 있는 에이전트 참조를 가진 정상 삭제는 이제 거절한다. 외부 손상으로 프로필이 사라진 상황을 재현한다.
  w.app.db.prepare("DELETE FROM brains WHERE name = ?").run("retry-hang");
  await w.step();
  assert.equal(w.runs()[0]?.outcome, "brain-missing");
  const root = w.wakes().find((x) => x.source === "timer")!;
  assert.equal(root.status, "failed", "실제 brain-missing을 성공으로 닫았다");
  const retry = w.wakes().find((x) => x.source === "retry" && x.status === "queued");
  assert.ok(retry);
  saveBrain(w.app, { name: "retry-hang", kind: "fake", permission: "workspace-write", timeoutSec: 10, inactivitySec: 10, options: { scenario: "hang" } }, "test");
  w.c.set(new Date(Date.parse(retry.notBefore) - 1));
  await w.step();
  assert.equal(w.runs().length, 1);
  w.c.set(new Date(retry.notBefore));
  await w.step();
  assert.equal(w.runs().length, 2, "프로필 복구 뒤에도 이슈가 영원히 멈췄다");
  const resumed = w.wakes().find((x) => x.id === w.runs()[0]!.refs.wakeId)!;
  assert.equal(resumed.parentId, root.id);
  assert.equal(resumed.attempt, 1);
});

for (const cutAttempt of [0, 1]) {
  test(`reject: #67 r1 종료 저장 뒤 연결 전 끊김도 계보·30초 대기를 지킨다 - attempt ${cutAttempt}`, async (t) => {
    const w = setup(t);
    saveBrain(w.app, { name: "retry-hang", kind: "codex", cli: "orbit67-r1-no-such-codex", model: "gpt-6.1-sol", permission: "workspace-write" }, "test");
    await probeBrain(w.app, getBrain(w.app, "retry-hang"));
    let terminalBeforeLink = false;
    let maxRunning = 0;
    const stop = w.app.bus.on((e) => {
      if (e.topic !== "run" || !e.id) return;
      const row = w.app.db.prepare("SELECT status, refs FROM runs WHERE id = ?").get(e.id) as { status: string; refs: string };
      const wake = w.wakes().find((x) => x.id === JSON.parse(row.refs).wakeId);
      if (row.status !== "running" && wake?.status === "claimed" && wake.runId === null) terminalBeforeLink = true;
      maxRunning = Math.max(maxRunning, w.runs().filter((x) => x.status === "running").length);
    });
    t.after(stop);
    await w.step();
    assert.equal(terminalBeforeLink, true, "실제 종료 저장 → wake 연결 순서를 모니터링하지 못했다");
    const root = w.wakes().find((x) => x.source === "timer")!;
    if (cutAttempt === 1) {
      w.c.set(new Date(w.wakes().find((x) => x.source === "retry" && x.status === "queued")!.notBefore));
      await w.step();
    }
    const ended = w.runs()[0]!;
    assert.equal(ended.outcome, "brain-unavailable");
    const interrupted = w.wakes().find((x) => x.id === ended.refs.wakeId)!;
    w.app.db.prepare("DELETE FROM wakes WHERE parent_id = ? AND attempt > ?").run(root.id, cutAttempt);
    w.app.db.prepare("UPDATE wakes SET status = 'claimed', run_id = NULL, outcome = NULL, ended_at = NULL, lease_until = ?, boot_id = 'dead-r1-boot', pid = NULL WHERE id = ?").run(new Date(w.c.now().getTime() + 3_600_000).toISOString(), interrupted.id);
    await w.step();
    assert.equal(w.runs().length, cutAttempt + 1, "복구 틱이 대기를 건너뛰고 새 timer를 시작했다");
    assert.equal(w.wakes().find((x) => x.id === interrupted.id)?.runId, ended.id);
    const retry = w.wakes().find((x) => x.source === "retry" && x.status === "queued");
    assert.ok(retry);
    assert.equal(retry.parentId, root.id);
    assert.equal(retry.attempt, cutAttempt + 1);
    assert.equal(retry.target.pickupVersion, root.target.pickupVersion);
    assert.equal(retry.target.workVersion, getWork(w.app, w.item.id).version);
    const delay = Date.parse(retry.notBefore) - w.c.now().getTime();
    assert.ok(delay >= 30_000 && delay < 35_000);
    w.c.set(new Date(Date.parse(retry.notBefore) - 1));
    await w.step();
    assert.equal(w.runs().length, cutAttempt + 1);
    w.c.set(new Date(retry.notBefore));
    await Promise.all([tick(w.app), tick(w.app)]);
    await awaitPending();
    assert.equal(w.runs().length, cutAttempt + 2, "복구 뒤 같은 시각에 두 위임이 시작됐다");
    assert.ok(maxRunning <= 1, "같은 프로젝트의 위임 두 개가 동시에 돌았다");
  });
}

test("reject: #67 r1 연결 전 끊겼어도 살아 있는 위임은 회수·재시도하지 않는다", async (t) => {
  const w = setup(t);
  await tick(w.app);
  try {
    assert.equal(w.runs()[0]?.status, "running");
    const root = w.wakes().find((x) => x.source === "timer")!;
    const live = w.runs()[0]!;
    w.app.db.prepare("UPDATE wakes SET run_id = NULL, boot_id = 'dead-r1-boot', pid = NULL WHERE id = ?").run(root.id);
    await tick(w.app);
    const recovered = w.wakes().find((x) => x.id === root.id)!;
    assert.equal(recovered.status, "claimed", "살아 있는 위임의 wake를 실패로 회수했다");
    assert.equal(recovered.runId, live.id);
    assert.equal(w.wakes().filter((x) => x.source === "retry").length, 0, "위임이 도는데 재시도를 예약했다");
    assert.equal(w.runs().length, 1);
  } finally {
    await awaitPending();
  }
});

test("#67 r1 확인된 후보 성공만 wake를 성공으로 닫고 누적 실패를 지운다", async (t) => {
  const w = setup(t, "edit");
  await tick(w.app);
  addStrike(w.app, w.project.id, "이전 실패");
  addStrike(w.app, w.project.id, "이전 실패");
  await awaitPending();
  assert.equal(w.runs()[0]?.status, "succeeded");
  assert.equal(w.runs()[0]?.outcome, "candidate");
  assert.equal(getWork(w.app, w.item.id).status, "in_review");
  assert.equal(w.wakes().find((x) => x.source === "timer")?.status, "done");
  assert.equal(streakOf(w.app, w.project.id).strikes, 0);
  assert.equal(listApprovals(w.app, { kind: "heartbeat-stuck", status: ["open"] }).length, 0);
});

for (const pause of ["agent_unavailable", "no-worker"]) {
  test(`reject: #67 r1 ${pause}로 skipped된 예약도 조건이 풀리면 같은 재시도로 잇는다`, async (t) => {
    const w = setup(t);
    await w.step();
    const retry = w.wakes().find((x) => x.source === "retry" && x.status === "queued")!;
    w.c.set(new Date(retry.notBefore));
    if (pause === "agent_unavailable") {
      holdAgent(w.app, w.lead.id, "r1-pause", "test");
      await w.step();
    } else {
      await reconcile(w.app, undefined, { workerOf: () => undefined });
      await awaitPending();
    }
    assert.equal(w.wakes().find((x) => x.id === retry.id)?.skipReason, pause);
    assert.equal(w.runs().length, 1);
    if (pause === "agent_unavailable") releaseAgent(w.app, w.lead.id, "r1-pause", "test");
    await w.step();
    assert.equal(w.runs().length, 2, "조건이 풀렸는데 skipped 예약이 이슈를 잡았다");
    const resumed = w.wakes().find((x) => x.id === w.runs()[0]!.refs.wakeId)!;
    assert.equal(resumed.source, "retry");
    assert.equal(resumed.parentId, retry.parentId);
    assert.equal(resumed.attempt, 1);
  });
}
