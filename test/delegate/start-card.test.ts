// 착수 카드·하트비트 일꾼 시험(ORB-12 · spec §5.3) - 집기와 착수를 나눈다.
// 통과해야 하는 것: autoStart 끔이면 카드만(같은 화면이면 같은 카드), 적용된 카드 → 대기열 → 틱이 trigger human 으로 한 번만 시작(스냅샷 base),
// autoStart 켬 + 사람이 Orbit 에서 만든 일감은 바로 시작(trigger auto).
// 막혀야 하는 것(reject:): 접수만 된 카드로 시작, 카드 뒤 일감·담당·두뇌·두뇌 프로필·base 가 바뀐 카드 적용, 트래커·CLI·두뇌가 만든 일감의 autoStart,
// 거절한 같은 스냅샷을 다시 조르기, 적용 뒤 틱 전에 일감이 바뀐 대기열 줄.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type Approval, applyApproval, getApproval, listApprovals, receiveApproval } from "../../src/approvals/approvals.ts";
import { saveBrain } from "../../src/brains/index.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { runTickTasks, workerOf } from "../../src/core/hooks.ts";
import { DELEGATE_START, QUEUE_CLAIM_STALE_MS, type StartSnapshot, delegationDone, listQueue, proposeDelegateStart, startQueued } from "../../src/delegate/index.ts";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addPerson, setMember } from "../../src/org/projects.ts";
import { listRuns, startRun } from "../../src/org/runs.ts";
import { createWork, getWork, updateWork } from "../../src/org/work.ts";
import { createAgent, getAgent, setAgentStatus, updateAgent } from "../../src/org/agents.ts";
import { commit } from "../runner/helpers.ts";
import { cleanup, fakeBrain, gate, runOf, stubAdmissions, world, type World } from "./helpers.ts";

stubAdmissions();
after(cleanup);

const worker = () => {
  const w = workerOf("delegate");
  assert.ok(w !== undefined, "위임 일꾼이 등록돼 있다");
  return w;
};
const pick = (w: World) => worker()(w.app, { agentId: w.agent.id, workItemId: w.work.id, reason: "시험 집기" });
const startCards = (w: World): Approval[] => listApprovals(w.app, { kind: DELEGATE_START }).filter((a) => a.subjectKey === w.work.id);
const answer = (w: World, a: Approval, ans = "approve"): Approval => receiveApproval(w.app, { id: a.id, answer: ans, personId: w.owner.id, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
const delegateRuns = (w: World) => listRuns(w.app).filter((r) => r.kind === "delegate");
const okBrain = (w: World): void => {
  // 빠른 두뇌(바뀐 것 없음 → 보류) - 착수가 일어났는지만 볼 때.
  w.app.db.prepare("UPDATE agents SET brain = ?, version = version + 1 WHERE id = ?").run(fakeBrain(w.app, "fake-ok", "ok"), w.agent.id);
};

test("autoStart 끔: 일꾼은 카드만 낸다(outcome proposed) - 스냅샷 payload·선택지 시작/거절/보류, 다시 집어도 같은 카드", async () => {
  const w = world();
  const r1 = await pick(w);
  assert.equal(r1.outcome, "proposed");
  assert.equal(r1.runId, null);
  const cards = startCards(w);
  assert.equal(cards.length, 1);
  const a = cards[0] as Approval;
  const p = a.payload as unknown as StartSnapshot;
  assert.equal(p.agentId, w.agent.id);
  assert.equal(p.workItemId, w.work.id);
  assert.equal(p.workVersion, getWork(w.app, w.work.id).version);
  assert.equal(p.baseCommit, w.base);
  assert.equal(p.brain, "fake");
  assert.match(p.brainFingerprint, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(a.options.map((o) => o.label), ["시작", "거절", "보류"]);
  assert.match(a.body, /보안 샌드박스가 아니에요/);
  assert.match(a.body, /만든 이: 주인/, "만든 이는 이름으로");
  assert.equal(a.body.includes("person:"), false, "카드 본문에 사람 원본 id 가 보인다");
  assert.equal(/autoStart/.test(a.body), false, "autoStart 끔이면 자동 착수 안내가 없다");
  assert.equal(r1.hold, undefined, "카드를 낸 것은 막힘(hold)이 아니다");
  const r2 = await pick(w);
  assert.equal(r2.outcome, "proposed");
  assert.deepEqual(startCards(w).map((x) => x.id), [a.id], "같은 화면이면 같은 카드");
  assert.equal(delegateRuns(w).length, 0, "카드만 냈다 - 착수 없음");
  assert.equal(getWork(w.app, w.work.id).status, "todo");
});

test("ORB-195-start-card: a missing persisted brain makes the pending card stale and cannot enqueue execution", async () => {
  const w = world();
  okBrain(w);
  await pick(w);
  const card = startCards(w)[0]!;
  assert.ok(card);
  answer(w, card);
  // 외부 손상/옛 DB 를 재현한다. 정상 삭제는 살아 있는 에이전트 참조로 거절된다.
  w.app.db.prepare("DELETE FROM brains WHERE name = ?").run("fake-ok");
  assert.throws(() => applyApproval(w.app, card.id, `person:${w.owner.id}`), (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT");
  assert.equal(getApproval(w.app, card.id).status, "expired");
  assert.match(getApproval(w.app, card.id).expiredReason ?? "", /모델/);
  assert.equal(listQueue(w.app).length, 0);
});

test("reject: 접수만 된 카드로는 시작하지 않는다 → 적용하면 대기열 한 줄 → 틱이 trigger human·스냅샷 base 로 한 번만 시작", async () => {
  const w = world();
  okBrain(w);
  await pick(w);
  const a = answer(w, startCards(w)[0] as Approval);
  assert.equal(a.status, "answered");
  await runTickTasks(w.app, w.app.now());
  assert.equal(delegateRuns(w).length, 0, "접수만으로 시작했다");
  assert.deepEqual(listQueue(w.app), []);

  const applied = applyApproval(w.app, a.id, `person:${w.owner.id}`);
  assert.equal(applied.status, "applied");
  assert.match(String(applied.applyResult), /대기열/);
  assert.equal(delegateRuns(w).length, 0, "적용(apply)은 실행하지 않는다");
  assert.equal(listQueue(w.app).length, 1);
  assert.equal((await pick(w)).outcome, "queued", "대기 중이면 카드를 새로 내지 않는다");

  await runTickTasks(w.app, w.app.now());
  const runs = delegateRuns(w);
  assert.equal(runs.length, 1);
  const run = runs[0]!;
  assert.equal(run.refs.trigger, "human");
  assert.equal(run.refs.approvalId, a.id);
  assert.equal(run.refs.base, w.base);
  const q = listQueue(w.app)[0]!;
  assert.equal(q.startedRunId, run.id);
  const done = delegationDone(run.id);
  if (done !== null) await done;
  assert.equal(runOf(w.app, run.id).outcome, "no-change");

  await runTickTasks(w.app, w.app.now());
  assert.equal(delegateRuns(w).length, 1, "한 줄은 한 번만 시작한다");
});

test("reject: 카드 뒤 이슈 version·담당·모델·모델 프로필·기본 브랜치가 바뀌면 적용이 낡음으로 만료되고 대기열에 들어가지 않는다", async () => {
  const cases: [string, RegExp, (w: World) => void][] = [
    ["이슈 version", /이슈가 바뀌었어요/, (w) => void updateWork(w.app, w.work.id, getWork(w.app, w.work.id).version, { body: "바뀐 본문" }, "test")],
    [
      "담당",
      /담당이 바뀌었어요/,
      (w) => {
        const other = createAgent(w.app, { name: "builder-two", projectId: w.project.id, role: "builder", brain: "fake" }, "test");
        updateWork(w.app, w.work.id, getWork(w.app, w.work.id).version, { assigneeAgentId: other.id }, "test");
      },
    ],
    [
      "담당 에이전트 은퇴·교체",
      /은퇴한 에이전트/,
      (w) => {
        setAgentStatus(w.app, w.agent.id, "retired", "test");
        createAgent(w.app, { name: "lead-two", projectId: w.project.id, role: "lead", brain: "fake" }, "test");
      },
    ],
    ["모델", /모델이 바뀌었어요/, (w) => void updateAgent(w.app, w.agent.id, getAgent(w.app, w.agent.id).version, { brain: fakeBrain(w.app, "fake-other", "edit") }, "test")],
    ["모델 프로필", /모델 프로필이 바뀌었어요/, (w) => void saveBrain(w.app, { name: "fake", kind: "fake", permission: "workspace-write", options: { scenario: "ok" } }, "test")],
    ["기본 브랜치", /기본 브랜치가 움직였어요/, (w) => void commit(w.dir, { "moved.txt": "moved\n" }, "main 이 움직임")],
  ];
  for (const [what, why, change] of cases) {
    const w = world();
    await pick(w);
    const a = answer(w, startCards(w)[0] as Approval);
    change(w);
    // ORB-289 E-22: 적용을 누르기 전, 카드를 다시 읽기만 해도 낡음으로 만료된다(답 버튼이 남지 않게). 적용은 그 이유로 거절 - 효력 없음은 그대로.
    assert.equal(getApproval(w.app, a.id).status, "expired", `${what}: 열었는데 아직 답할 수 있게 보인다`);
    assert.throws(() => applyApproval(w.app, a.id, `person:${w.owner.id}`), (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT" && /적용할 수 없는 상태예요\(expired\)/.test(e.message) && why.test(e.message), what);
    assert.equal(getApproval(w.app, a.id).status, "expired", what);
    assert.match(String(getApproval(w.app, a.id).expiredReason), why, what);
    assert.deepEqual(listQueue(w.app), [], `${what}: 대기열에 들어갔다`);
    await runTickTasks(w.app, w.app.now());
    assert.equal(delegateRuns(w).length, 0, `${what}: 시작했다`);
  }
});

test("reject: 적용 뒤 틱 전에 이슈가 바뀌면 그 줄은 시작하지 않고(한 번만 집음) 이유를 남긴다", async () => {
  const w = world();
  await pick(w);
  const a = answer(w, startCards(w)[0] as Approval);
  applyApproval(w.app, a.id, `person:${w.owner.id}`);
  updateWork(w.app, w.work.id, getWork(w.app, w.work.id).version, { title: "제목이 바뀐 이슈" }, "test");
  await runTickTasks(w.app, w.app.now());
  assert.equal(delegateRuns(w).length, 0);
  const q = listQueue(w.app)[0]!;
  assert.ok(q.claimedAt !== null);
  assert.equal(q.startedRunId, null);
  assert.match(String(q.result), /낡음/);
});

test("autoStart 켬 + 사람(owner)이 Orbit 에서 만든 local 이슈: 카드 없이 바로 시작(trigger auto) - 무인 사전 검사는 그대로 걸린다", async () => {
  const w = world({ autoStart: true });
  okBrain(w);
  const r = await pick(w);
  assert.equal(r.outcome, "started");
  assert.ok(r.runId !== null);
  assert.equal(runOf(w.app, r.runId).refs.trigger, "auto");
  assert.equal(startCards(w).length, 0);
  const done = delegationDone(r.runId);
  if (done !== null) await done;

  // auto 를 막는 입장 검사(무인 실행 조건 자리)가 막으면 시작하지 않고 보류로 남는다.
  const w2 = world({ autoStart: true });
  okBrain(w2);
  gate.block = (q) => q.trigger === "auto";
  try {
    const r2 = await pick(w2);
    assert.equal(r2.outcome, "held");
    assert.equal(runOf(w2.app, String(r2.runId)).outcome, "admission:TEST_GATE");
    assert.equal(getWork(w2.app, w2.work.id).status, "todo");
  } finally {
    gate.block = null;
  }
});

test("reject: autoStart 여도 트래커 이슈·CLI(신원 미확인)·모델이 만든 이슈·viewer 가 만든 이슈는 카드를 거친다", async () => {
  const viewerWorld = world({ autoStart: true });
  const viewer = addPerson(viewerWorld.app, { name: "보는이", role: "viewer" }, "test");
  viewerWorld.app.db.prepare("UPDATE work_items SET created_by = ? WHERE id = ?").run(`person:${viewer.id}`, viewerWorld.work.id);
  const ws: [string, World][] = [
    ["트래커", world({ autoStart: true, source: "github" })],
    ["CLI", world({ autoStart: true, createdBy: "cli:someone" })],
    ["모델", world({ autoStart: true, createdBy: "agent:agt-x-00000000" })],
    ["viewer", viewerWorld],
  ];
  for (const [what, w] of ws) {
    const r = await pick(w);
    assert.equal(r.outcome, "proposed", what);
    assert.equal(r.runId, null, what);
    // 카드를 낸 것은 사람의 결정을 기다리는 정상 경로다 - hold 를 붙이면 하트비트가 "진척 없음"으로 세어 쿨다운·멈춤 카드를 낸다.
    assert.equal(r.hold, undefined, `${what}: 카드를 낸 것을 막힘(hold)으로 보고했다`);
    assert.match((startCards(w)[0] as Approval).body, /자동 착수\(autoStart\)가 켜져 있지만 이 이슈는 카드를 거쳐요/, `${what}: 카드 본문에 이유가 없어요`);
    assert.equal(delegateRuns(w).length, 0, `${what}: 카드 없이 시작했다`);
    assert.equal(startCards(w).length, 1, what);
  }
});

test("reject: 사람이 거절한 같은 스냅샷은 다시 조르지 않는다(declined) - 이슈가 바뀌면 새 카드", async () => {
  const w = world();
  await pick(w);
  const a = answer(w, startCards(w)[0] as Approval, "reject");
  applyApproval(w.app, a.id, `person:${w.owner.id}`);
  assert.deepEqual(listQueue(w.app), [], "거절은 대기열에 넣지 않는다");
  assert.equal((await pick(w)).outcome, "declined");
  assert.equal(startCards(w).length, 1);
  updateWork(w.app, w.work.id, getWork(w.app, w.work.id).version, { body: "다시 보세요" }, "test");
  const again = proposeDelegateStart(w.app, { workItemId: w.work.id, actor: "test" });
  assert.equal(again.outcome, "proposed");
  assert.equal(startCards(w).length, 2, "새 버전 카드");
});

// ── 리뷰 뒤 더한 반례: 적용된 착수 카드도 비상 정지·권한 회수·프로젝트 잠금을 넘지 못한다 ──

const approveAndApply = async (w: World, workItemId = w.work.id, by = w.owner.id): Promise<Approval> => {
  await worker()(w.app, { agentId: w.agent.id, workItemId, reason: "시험 집기" });
  const card = listApprovals(w.app, { kind: DELEGATE_START }).find((a) => a.subjectKey === workItemId && a.status === "open") as Approval;
  const a = receiveApproval(w.app, { id: card.id, answer: "approve", personId: by, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  return applyApproval(w.app, a.id, `person:${by}`);
};

test("reject: 비상 정지(ESTOP 파일)가 있으면 적용된 착수 카드도 시작하지 않고 줄을 남긴다 - 지우면 다음 틱에 시작", async () => {
  const w = world();
  okBrain(w);
  await approveAndApply(w);
  const estop = join(w.home, "ESTOP");
  writeFileSync(estop, JSON.stringify({ by: "test", at: w.app.now().toISOString(), reason: "시험" }));
  await runTickTasks(w.app, w.app.now());
  assert.equal(delegateRuns(w).length, 0, "ESTOP 중에 시작했다");
  assert.equal(listQueue(w.app)[0]?.claimedAt, null, "ESTOP 중에 줄을 집어 버렸다(풀어도 시작 못 함)");
  rmSync(estop);
  await runTickTasks(w.app, w.app.now());
  const runs = delegateRuns(w);
  assert.equal(runs.length, 1, "ESTOP 을 지웠는데 시작하지 않았다");
  assert.equal(runs[0]!.refs.trigger, "human");
  const done = delegationDone(runs[0]!.id);
  if (done !== null) await done;
});

test("reject: 적용 뒤 답한 사람의 결정 권한이 없어지면 그 카드로 시작하지 않는다", async () => {
  const w = world();
  okBrain(w);
  const ap = addPerson(w.app, { name: "승인자", role: "approver" }, "test");
  setMember(w.app, w.project.id, ap.id, "approver", "test");
  await approveAndApply(w, w.work.id, ap.id);
  assert.equal(listQueue(w.app).length, 1);
  setMember(w.app, w.project.id, ap.id, "viewer", "test");
  await runTickTasks(w.app, w.app.now());
  assert.equal(delegateRuns(w).length, 0, "권한이 없어진 사람의 답으로 시작했다");
  const q = listQueue(w.app)[0]!;
  assert.equal(q.startedRunId, null);
  assert.match(String(q.result), /결정 권한이 없어졌어요/);
});

test("reject: 같은 프로젝트에 도는 run 이 있으면 적용된 착수 줄은 기다린다(프로젝트당 동시 1) - 한 틱에 같은 프로젝트 둘을 함께 시작하지 않는다", async () => {
  const w = world();
  okBrain(w);
  const second = createWork(w.app, { projectId: w.project.id, title: "두 번째 이슈" }, `person:${w.owner.id}`);
  await approveAndApply(w);
  await approveAndApply(w, second.id);
  assert.equal(listQueue(w.app).length, 2);
  // 다른 run 이 돌고 있으면 아무것도 시작하지 않는다(줄도 집지 않는다).
  const other = startRun(w.app, { kind: "manual", projectId: w.project.id });
  const r0 = (await startQueued(w.app));
  assert.deepEqual(r0.started, []);
  assert.equal(r0.waiting.length, 2);
  assert.equal(listQueue(w.app).filter((x) => x.claimedAt !== null).length, 0, "기다리는 줄을 집어 버렸다");
  w.app.db.prepare("UPDATE runs SET status = 'succeeded', ended_at = ? WHERE id = ?").run(w.app.now().toISOString(), other.id);
  // 한 틱에 하나만.
  const r1 = (await startQueued(w.app));
  assert.equal(r1.started.length, 1, "한 틱에 같은 프로젝트 둘을 시작했다");
  assert.equal(r1.waiting.length, 1);
  const d1 = delegationDone(r1.started[0]!);
  if (d1 !== null) await d1;
  const r2 = (await startQueued(w.app));
  assert.equal(r2.started.length, 1, "앞 run 이 끝났는데 다음 줄을 시작하지 않았다");
  const d2 = delegationDone(r2.started[0]!);
  if (d2 !== null) await d2;
  assert.equal(delegateRuns(w).length, 2);
});

test("reject: 줄을 집은 뒤 시작 기록 전에 죽으면 - 오래된 집음은 회수해 다시 시작하고, 이미 시작된 위임 run 이 있으면 두 번 시작하지 않고 그 run 을 적는다(Codex r1)", async () => {
  const w = world();
  okBrain(w);
  await pick(w);
  const a = answer(w, startCards(w)[0] as Approval);
  applyApproval(w.app, a.id, `person:${w.owner.id}`);
  const setClaim = (at: string): void => void w.app.db.prepare("UPDATE delegate_queue SET claimed_at = ?, started_run_id = NULL, result = NULL WHERE approval_id = ?").run(at, a.id);
  const old = new Date(w.app.now().getTime() - QUEUE_CLAIM_STALE_MS - 1000).toISOString();

  // 방금 집은 줄(다른 틱이 시작하는 중일 수 있다)은 건드리지 않는다.
  const fresh = w.app.now().toISOString();
  setClaim(fresh);
  assert.deepEqual((await startQueued(w.app)).started, [], "방금 집은 줄을 가로챘다");
  assert.equal(listQueue(w.app)[0]?.claimedAt, fresh);

  // 집음만 남고 run 이 없으면(집은 직후 죽음) 회수해 다시 시작한다.
  setClaim(old);
  const r = (await startQueued(w.app));
  assert.equal(r.started.length, 1, "오래된 집음을 회수하지 않아 승인된 위임이 영영 시작되지 않는다");
  const runs = delegateRuns(w);
  assert.equal(runs.length, 1);
  const done = delegationDone(runs[0]!.id);
  if (done !== null) await done;

  // run 은 시작됐는데 줄에 적기 전에 죽었으면 - 회수는 그 run 을 적고 다시 시작하지 않는다.
  setClaim(old);
  assert.deepEqual((await startQueued(w.app)).started, []);
  assert.equal(delegateRuns(w).length, 1, "이미 시작된 위임을 또 시작했다");
  assert.equal(listQueue(w.app)[0]?.startedRunId, runs[0]!.id);
});
