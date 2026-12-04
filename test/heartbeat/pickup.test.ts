// 일감 집기·재시도·막힘 - 일꾼(위임)이 없으면 skipped(no-worker) + 알림, 있으면 우선순위 순 하나를 맡기고 결과만 적는다(착수는 일꾼이 정한다).
// 일시 실패는 30초 + 결정론 지터 뒤 두 번까지 다시, 소진이 연속 3번이면 담당 에이전트를 멈추고 heartbeat-stuck 카드 - 적용해야 풀린다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { applyApproval, listApprovals, receiveApproval } from "../../src/approvals/approvals.ts";
import { REQUIRED_ADMISSIONS, type WorkerRequest, type WorkerResult, hasAdmission, registerAdmission, workerOf } from "../../src/core/hooks.ts";
import { MAX_RETRIES, STUCK_HOLD, heartbeatOverview, listWakes, reconcile, retryDelayMs, streakOf } from "../../src/heartbeat/index.ts";
import type { WorkerLookup } from "../../src/heartbeat/reconcile.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { getAgent } from "../../src/org/agents.ts";
import { addPerson, setMember } from "../../src/org/projects.ts";
import { createWork, getWork, updateWork } from "../../src/org/work.ts";
import { cleanup, clock } from "../web/helpers.ts";
import { world } from "./helpers.ts";

for (const n of new Set(Object.values(REQUIRED_ADMISSIONS).flat())) if (!hasAdmission(n)) registerAdmission(n, () => ({ ok: true }));

after(cleanup);

let mode: "ok" | "throw" | "throw-secret" | "throw-long-secret" | "hold" = "ok";
const calls: WorkerRequest[] = [];
const fakeWorker = async (_app: unknown, r: WorkerRequest): Promise<WorkerResult> => {
  calls.push(r);
  if (mode === "throw") throw new Error("잠깐 끊김");
  if (mode === "throw-secret") throw new Error(`잠깐 끊김 token=ghp_${"c".repeat(36)}`);
  // 토큰이 길이 상한(300자) 경계에 걸친다 - 먼저 자르면 "ghp_eeeeee" 조각이 가림 규칙(36자)에 안 걸린다.
  if (mode === "throw-long-secret") throw new Error(`${"x".repeat(290)}ghp_${"e".repeat(36)}`);
  if (mode === "hold") return { runId: null, outcome: "held", hold: "no_isolated_executor" };
  return { runId: null, outcome: "proposed" };
};
// 통합본에는 진짜 위임 일꾼(ORB-12)이 늘 등록돼 있다 - 하트비트 자체의 규칙은 일꾼 찾기를 바꿔 끼워 시험한다.
const NONE: WorkerLookup = () => undefined;
const FAKE: WorkerLookup = (k) => (k === "delegate" ? fakeWorker : undefined);
const tickNone = (app: Parameters<typeof reconcile>[0]) => reconcile(app, undefined, { workerOf: NONE });
const tick = (app: Parameters<typeof reconcile>[0]) => reconcile(app, undefined, { workerOf: FAKE });

test("이슈 집기: 일꾼(위임)이 없으면 skipped(no-worker) + info 알림이고 이슈·담당은 그대로 - autoPickup 이 꺼진 에이전트는 집지 않는다", async () => {
  const off = world();
  createWork(off.app, { projectId: off.project.id, title: "안 집힘" }, "test");
  await tickNone(off.app);
  assert.deepEqual(listWakes(off.app), [], "autoPickup 꺼진 에이전트가 이슈를 집었다");

  const w = world({ agent: { autoPickup: true } });
  const low = createWork(w.app, { projectId: w.project.id, title: "나중 일", priority: "P3" }, "test");
  const top = createWork(w.app, { projectId: w.project.id, title: "급한 일", priority: "P1" }, "test");
  const r = await tickNone(w.app);
  assert.deepEqual(r.results.map((x) => [x.work, x.status, x.reason]), [["pickup", "skipped", "no-worker"]]);
  const [wk] = listWakes(w.app);
  assert.deepEqual([wk?.source, wk?.target.workItemId], ["timer", top.id], "우선순위 순으로 집지 않았다");
  const n = listNotifications(w.app, { projectId: w.project.id }).find((x) => x.kind === "heartbeat.pickup");
  assert.equal(n?.severity, "info");
  for (const id of [top.id, low.id]) assert.deepEqual([getWork(w.app, id).status, getWork(w.app, id).assigneeAgentId], ["todo", null], "담당을 바꿨다");
});

test("FX14b RVS-2 masks legacy issue text before storing wake reasons and notices", async () => {
  const w = world({ agent: { autoPickup: true } });
  const item = createWork(w.app, { projectId: w.project.id, title: "placeholder" }, "test");
  const cookie = "C".repeat(32);
  const title = `legacy pickup orbit_sid_4747=${cookie}`;
  w.app.db.prepare("UPDATE work_items SET title = ? WHERE id = ?").run(title, item.id);
  await tickNone(w.app);
  const wake = listWakes(w.app).find((row) => row.work === "pickup")!;
  const notice = w.app.db.prepare("SELECT body FROM notifications WHERE kind = 'heartbeat.pickup'").get()!;
  assert.deepEqual(
    [wake.reason.includes(cookie), String(notice.body).includes(cookie)],
    [false, false],
    "pickup wake or notice stored an Orbit credential",
  );
  assert.match(wake.reason, /legacy pickup orbit_sid_4747=\*\*\*/);
  w.app.db.prepare("UPDATE wakes SET reason = ? WHERE id = ?").run(title, wake.id);
  const shown = heartbeatOverview(w.app).wakes.find((row) => row.id === wake.id);
  assert.equal(shown?.reason, "legacy pickup orbit_sid_4747=***");
  assert.equal(listWakes(w.app).find((row) => row.id === wake.id)?.reason === title, true);
});

test("ORB-373 이슈 집기: 일꾼이 있으면 위임하고 결과만 wake에 적는다 - 같은 이슈·같은 version은 다시 위임하지 않는다", async () => {
  mode = "ok";
  calls.length = 0;
  const w = world({ agent: { autoPickup: true } });
  const item = createWork(w.app, { projectId: w.project.id, title: "할 일" }, "test");
  const r = await tick(w.app);
  assert.deepEqual(r.results.map((x) => [x.work, x.status, x.reason]), [["pickup", "done", "proposed"]]);
  assert.deepEqual(calls.map((c) => [c.agentId, c.workItemId]), [[w.lead.id, item.id]]);
  assert.equal(calls[0]?.reason, `이슈 가져오기: ${item.title}`);
  assert.equal(listWakes(w.app)[0]?.outcome, "proposed");
  await tick(w.app);
  assert.equal(calls.length, 1, "같은 version 의 이슈를 또 맡겼다");
  updateWork(w.app, item.id, item.version, { title: "할 일(고침)" }, "test");
  await tick(w.app);
  assert.equal(calls.length, 2, "이슈가 바뀌었는데 다시 보지 않았다");
});

test("재시도 지터: sha256(wakeId) 에서 나와 같은 id 는 늘 같고 30~35초 안이다", () => {
  const ids = ["wake-a-00000000", "wake-b-00000000", "wake-c-00000000"];
  for (const id of ids) {
    assert.equal(retryDelayMs(id), retryDelayMs(id));
    assert.ok(retryDelayMs(id) >= 30_000 && retryDelayMs(id) < 35_000, String(retryDelayMs(id)));
  }
  assert.ok(new Set(ids.map(retryDelayMs)).size > 1, "지터가 흔들리지 않는다");
});

test("재시도·막힘: 일시 실패는 30초+지터 뒤 두 번 다시, 소진이 연속 3번이면 담당을 멈추고 heartbeat-stuck 카드 - 접수만으로는 안 풀리고 적용하면 풀린다", async () => {
  mode = "throw";
  const c = clock(new Date("2026-10-13T09:00:00.000Z"));
  const w = world({ now: c.now, agent: { autoPickup: true } });
  let item = createWork(w.app, { projectId: w.project.id, title: "자꾸 끊기는 일" }, "test");

  const chain = async (): Promise<void> => {
    const first = await tick(w.app);
    assert.deepEqual(first.results.map((x) => [x.status, x.reason]), [["failed", "retry-queued"]]);
    const failed = listWakes(w.app).find((x) => x.status === "failed" && x.attempt === 0);
    for (let a = 1; a <= MAX_RETRIES; a++) {
      const due = listWakes(w.app, { status: ["queued"] })[0];
      assert.deepEqual([due?.source, due?.attempt], ["retry", a]);
      assert.ok(due !== undefined && Date.parse(due.notBefore) - c.now().getTime() >= 30_000, "30초를 기다리지 않는다");
      const early = await tick(w.app);
      assert.equal(early.claimed, 0, "재시도 시각 전에 집었다");
      c.advance(35_000);
      await tick(w.app);
    }
    assert.ok(failed !== undefined);
  };

  await chain();
  assert.equal(streakOf(w.app, w.project.id).strikes, 1);
  assert.ok(listNotifications(w.app, { projectId: w.project.id }).some((x) => x.kind === "heartbeat.failed" && /: 이슈 가져오기가 끝나지 못했어요$/.test(x.title)), "실패 알림 제목(조사 포함)이 다르다");
  for (let i = 2; i <= 3; i++) {
    item = updateWork(w.app, item.id, item.version, { title: `자꾸 끊기는 일 ${i}` }, "test");
    // 쿨다운(1분 × 2^(n-1)) 동안은 자동 wake 를 집지 않는다.
    const cooling = await tick(w.app);
    assert.deepEqual([cooling.queued, cooling.claimed], [1, 0], "쿨다운 중에 집었다");
    c.advance(10 * 60_000);
    await chain();
    assert.equal(streakOf(w.app, w.project.id).strikes, i);
  }
  const held = getAgent(w.app, w.lead.id);
  assert.deepEqual(held.holds, [STUCK_HOLD], "세 번 막혔는데 멈추지 않았다");
  const [card] = listApprovals(w.app, { kind: "heartbeat-stuck", status: ["open"] });
  assert.ok(card !== undefined, "heartbeat-stuck 카드가 없다");
  assert.deepEqual(card.options.map((o) => o.label), ["다시 시도", "멈춤"]);
  assert.ok(listNotifications(w.app, { projectId: w.project.id }).some((x) => x.kind === "heartbeat.stuck" && x.severity === "urgent"));

  // 멈춘 동안은 새 일감이 와도 집지 않는다(담당을 자동으로 바꾸지 않는다).
  item = updateWork(w.app, item.id, item.version, { title: "멈춘 동안" }, "test");
  c.advance(24 * 3600_000);
  assert.deepEqual((await tick(w.app)).queued, 0);

  // reject: 멈춘 담당을 다시 돌리는 설정 변경 카드 - 프로젝트 approver 는 답하지 못한다(Codex r2).
  const appr = addPerson(w.app, { name: "승인자", role: "approver" }, "test");
  setMember(w.app, w.project.id, appr.id, "approver", "test");
  assert.throws(() => receiveApproval(w.app, { id: card.id, answer: "approve", personId: appr.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true }), /owner/, "approver 가 막힘 카드에 답했다");
  receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  assert.deepEqual(getAgent(w.app, w.lead.id).holds, [STUCK_HOLD], "접수만으로 멈춤이 풀렸다");
  applyApproval(w.app, card.id, "test");
  assert.deepEqual(getAgent(w.app, w.lead.id).holds, []);
  assert.equal(streakOf(w.app, w.project.id).strikes, 0);
  mode = "ok";
  const back = await tick(w.app);
  assert.deepEqual(back.results.map((x) => [x.status, x.reason]), [["done", "proposed"]]);
});

test("진척 없음: 일꾼이 hold 를 돌려주면 막힘 횟수가 오르고, 진척이 있으면 0 으로 돌아간다", async () => {
  const w = world({ agent: { autoPickup: true } });
  mode = "hold";
  let item = createWork(w.app, { projectId: w.project.id, title: "막히는 일" }, "test");
  await tick(w.app);
  assert.equal(streakOf(w.app, w.project.id).strikes, 1);
  assert.equal(listWakes(w.app)[0]?.outcome, "held:hold");
  mode = "ok";
  item = updateWork(w.app, item.id, item.version, { title: "풀린 일" }, "test");
  w.app.db.prepare("UPDATE heartbeat_streaks SET cooldown_until = NULL").run();
  await tick(w.app);
  assert.equal(streakOf(w.app, w.project.id).strikes, 0);
});

test("통합: 진짜 위임 일꾼(ORB-12) - autoStart 가 꺼진 담당이 집으면 delegate-start 결정 카드를 내고 wake 에 proposed 를 적는다(이슈는 todo 그대로)", async () => {
  assert.notEqual(workerOf("delegate"), undefined, "통합본에 위임 일꾼이 없다");
  const w = world({ agent: { autoPickup: true } });
  const item = createWork(w.app, { projectId: w.project.id, title: "위임할 일" }, "test");
  const r = await reconcile(w.app);
  assert.deepEqual(r.results.map((x) => [x.work, x.status]), [["pickup", "done"]], JSON.stringify(r));
  assert.equal(listWakes(w.app)[0]?.outcome, "proposed");
  const cards = listApprovals(w.app, { kind: "delegate-start", status: ["open"] });
  assert.equal(cards.length, 1, "착수 카드가 없다");
  assert.equal(getWork(w.app, item.id).status, "todo", "카드 적용 전인데 이슈가 시작됐다");
});

test("reject: 막혀(hold) 끝난 집기는 같은 이슈·같은 version 이어도 조건이 풀리면(예산 설정 등) 다시 집는다 - 막히지 않은 결과 뒤에는 다시 위임하지 않는다(Codex r1)", async () => {
  const c = clock(new Date("2026-10-14T09:00:00.000Z"));
  const w = world({ now: c.now, agent: { autoPickup: true } });
  mode = "hold";
  calls.length = 0;
  createWork(w.app, { projectId: w.project.id, title: "예산에 막힌 일" }, "test");
  await tick(w.app);
  assert.equal(calls.length, 1);
  assert.equal(listWakes(w.app)[0]?.outcome, "held:hold");
  mode = "ok";
  w.app.db.prepare("UPDATE heartbeat_streaks SET cooldown_until = NULL").run();
  c.advance(61_000);
  await tick(w.app);
  assert.equal(calls.length, 2, "막힘이 풀렸는데 같은 이슈를 다시 집지 않았다");
  await tick(w.app);
  assert.equal(calls.length, 2, "막히지 않은 결과 뒤에 같은 이슈를 또 맡겼다");
});

test("reject: 다른 일이 프로젝트 막힘 횟수를 지워도(정기 점검 성공 등) 막힌 집기는 이슈별로 늘어나는 대기(1분·2분…)를 지킨다 - 1분마다 되풀이하지 않는다(Codex r2)", async () => {
  const c = clock(new Date("2026-10-14T10:00:00.000Z"));
  const w = world({ now: c.now, agent: { autoPickup: true } });
  mode = "hold";
  calls.length = 0;
  createWork(w.app, { projectId: w.project.id, title: "계속 막히는 일" }, "test");
  const clearProject = () => w.app.db.prepare("UPDATE heartbeat_streaks SET strikes = 0, cooldown_until = NULL").run();
  await tick(w.app);
  assert.equal(calls.length, 1);
  clearProject();
  await tick(w.app);
  assert.equal(calls.length, 1, "막힌 바로 뒤에 같은 이슈를 다시 집었다(이슈별 대기 없음)");
  c.advance(61_000);
  await tick(w.app);
  assert.equal(calls.length, 2, "1분 대기 뒤 다시 집지 않았다");
  clearProject();
  c.advance(61_000);
  await tick(w.app);
  assert.equal(calls.length, 2, "두 번 막힌 뒤 1분 만에 또 집었다 - 대기가 늘지 않는다");
  c.advance(60_000);
  await tick(w.app);
  assert.equal(calls.length, 3, "2분 대기 뒤 다시 집지 않았다");
  // 프로젝트 막힘 횟수는 매번 지워졌어도 같은 일감이 STUCK_AFTER(3)번 막혔다 - 담당을 멈추고 막힘 카드로 묻는다.
  assert.deepEqual(getAgent(w.app, w.lead.id).holds, [STUCK_HOLD], "같은 이슈가 세 번 막혔는데 멈추지 않았다(막힘 판정 회피)");
  const [card] = listApprovals(w.app, { kind: "heartbeat-stuck", status: ["open"] });
  assert.ok(card !== undefined);
  // reject: owner 가 "다시 시도" 를 적용하면 일감별 막힘 이력도 새로 센다 - 바로 다시 집고, 한 번 더 막혀도 곧바로 다시 멈추지 않는다(Codex r3).
  receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  applyApproval(w.app, card.id, "test");
  await tick(w.app);
  assert.equal(calls.length, 4, "다시 시도를 적용했는데 늘어난 대기 때문에 집지 않았다");
  assert.deepEqual(getAgent(w.app, w.lead.id).holds, [], "다시 시도 뒤 막힘 한 번에 곧바로 다시 멈췄다(옛 이력을 셈)");
  assert.equal(listApprovals(w.app, { kind: "heartbeat-stuck", status: ["open"] }).length, 0);
  // reject: 위 막힘은 리셋과 같은 ms 에 끝났다 - 그래도 새 막힘으로 센다. 새로 세 번 막히면(사이에 프로젝트 횟수가 지워져도) 다시 멈춘다(Codex r4).
  clearProject();
  c.advance(61_000);
  await tick(w.app);
  assert.equal(calls.length, 5);
  clearProject();
  c.advance(121_000);
  await tick(w.app);
  assert.equal(calls.length, 6);
  assert.deepEqual(getAgent(w.app, w.lead.id).holds, [STUCK_HOLD], "리셋 뒤 새로 세 번 막혔는데 멈추지 않았다(같은 ms 막힘을 뺌)");
  mode = "ok";
});

test("reject: 실패 글에 토큰 모양이 있으면 가린 뒤에 wake 오류·재시도 이유·알림에 남긴다(Codex r2)", async () => {
  const c = clock(new Date("2026-10-14T11:00:00.000Z"));
  const w = world({ now: c.now, agent: { autoPickup: true } });
  mode = "throw-secret";
  createWork(w.app, { projectId: w.project.id, title: "비밀이 섞인 실패" }, "test");
  for (let i = 0; i <= MAX_RETRIES; i++) {
    await tick(w.app);
    c.advance(40_000);
  }
  mode = "ok";
  assert.ok(listWakes(w.app).some((x) => x.status === "failed"), "실패한 wake 가 없다");
  const seen = [JSON.stringify(listWakes(w.app)), JSON.stringify(listNotifications(w.app, { projectId: w.project.id }))];
  for (const t of seen) assert.doesNotMatch(t, /ghp_c/, "실패 글 속 토큰이 남았다");
});

test("reject: 길이 상한 경계에 걸친 토큰도 가린 뒤에 자른다 - 잘린 토큰 조각이 wake 오류·재시도 이유·알림에 남지 않는다(Codex r3)", async () => {
  const c = clock(new Date("2026-10-14T12:00:00.000Z"));
  const w = world({ now: c.now, agent: { autoPickup: true } });
  mode = "throw-long-secret";
  createWork(w.app, { projectId: w.project.id, title: "긴 실패 글" }, "test");
  for (let i = 0; i <= MAX_RETRIES; i++) {
    await tick(w.app);
    c.advance(40_000);
  }
  mode = "ok";
  assert.ok(listWakes(w.app).some((x) => x.status === "failed"), "실패한 wake 가 없다");
  const seen = [JSON.stringify(listWakes(w.app)), JSON.stringify(listNotifications(w.app, { projectId: w.project.id }))];
  for (const t of seen) assert.doesNotMatch(t, /ghp_e/, "잘린 토큰 조각이 남았다");
});
