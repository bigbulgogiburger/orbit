import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type Approval, applyApproval, approvalViewHash, getApproval, listApprovals, receiveApproval } from "../../src/approvals/approvals.ts";
import { workerOf } from "../../src/core/hooks.ts";
import { DELEGATE_START, delegationDone, listQueue, proposeDelegateStart, startQueued } from "../../src/delegate/index.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { collect } from "../../src/observe/group.ts";
import { addSource } from "../../src/observe/store.ts";
import { createAgent } from "../../src/org/agents.ts";
import { setRepoBranch } from "../../src/org/projects.ts";
import { getRun, listRuns } from "../../src/org/runs.ts";
import { git } from "../../src/runner/git.ts";
import { createWork, getWork, updateWork } from "../../src/org/work.ts";
import { cleanup, stubAdmissions, world, type World } from "./helpers.ts";

stubAdmissions();
after(cleanup);

const firstAt = "2026-12-04T01:00:00.000Z";
const lastAt = "2026-12-04T01:05:00.000Z";
let fixture: World | undefined;
let primarySource: ReturnType<typeof addLogSource> | undefined;
let incidentNumber = 0;
const testWorld = () => fixture ??= world({ brain: "orb529-ok" });
const actor = (w: World) => `person:${w.owner.id}`;
const addLogSource = (w: World, name: string) => addSource(w.app, {
  projectId: w.project.id, name, agentId: w.agent.id,
  connection: { kind: "ssh", target: { alias: name }, log: { kind: "tail", path: "/logs/app", lines: 10 } },
}, w.owner.id);

async function incidentWorld() {
  const w = testWorld();
  const source = await (primarySource ??= addLogSource(w, "fixture-primary"));
  const piece = { fingerprint: `orb529-${++incidentNumber}`, eventKey: "initial", message: "ERROR fixture", snippet: "first failure\n마지막: retained log\n횟수: 100" };
  const first = collect(w.app, source, piece, firstAt);
  const work = getWork(w.app, first.incident.workItemId);
  const repeat = (nextSource = source) => {
    const next = collect(w.app, nextSource, { ...piece, eventKey: "repeat" }, lastAt);
    assert.equal(next.created, false);
    assert.equal(next.counted, true);
    assert.equal(next.incident.workItemId, work.id);
    assert.equal(next.incident.count, 2);
    assert.equal(next.incident.lastAt, lastAt);
    const current = getWork(w.app, work.id);
    assert.equal(current.version, work.version + 1);
    return current;
  };
  return { ...w, work, repeat };
}

function propose(w: World) {
  return proposeDelegateStart(w.app, { workItemId: w.work.id, actor: `agent:${w.agent.id}` });
}

function cardFor(w: World): Approval {
  const card = propose(w).approval;
  assert.ok(card);
  return card;
}

const cards = (w: World) => listApprovals(w.app, { kind: DELEGATE_START }).filter((card) => card.subjectKey === w.work.id);
function notices(w: World) {
  const refs = new Set(cards(w).map((card) => `#/approvals/${card.id}`));
  return listNotifications(w.app, { projectId: w.project.id }).filter((notice) => notice.kind === "approval.new" && notice.ref !== null && refs.has(notice.ref));
}
const queue = (w: World) => listQueue(w.app, { workItemId: w.work.id });
const answer = (w: World, card: Approval, value: string) => receiveApproval(w.app, {
  id: card.id, answer: value, personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true,
});

test("같은 모니터링 에러를 다시 읽어도 열린 카드와 알림이 유지돼요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  assert.equal(notices(w).length, 1);
  const current = w.repeat();
  assert.match(w.work.body, /^횟수: 1$/m);
  assert.match(current.body, /^횟수: 2$/m);
  assert.notEqual(current.body.match(/^마지막: .*$/m)?.[0], w.work.body.match(/^마지막: .*$/m)?.[0]);
  assert.equal(getApproval(w.app, card.id).status, "open");
  assert.deepEqual(listApprovals(w.app, { kind: DELEGATE_START, status: ["open"] }).filter((a) => a.subjectKey === current.id).map((a) => a.id), [card.id]);

  const pickup = workerOf("delegate");
  assert.ok(pickup);
  const result = await pickup(w.app, { agentId: w.agent.id, workItemId: current.id, workVersion: current.version, reason: "시험 집기" });
  assert.equal(result.outcome, "proposed");
  assert.equal(result.runId, null);
  assert.deepEqual(cards(w).map((a) => a.id), [card.id]);
  assert.deepEqual(notices(w).map((n) => n.ref), [`#/approvals/${card.id}`]);
  const reused = cardFor(w);
  assert.equal(reused.id, card.id);
  assert.equal(reused.viewHash, card.viewHash);
  assert.equal(reused.body, card.body);
});

test("횟수가 올라가도 접수된 카드를 유지하고, 적용할 때만 대기열에 넣어요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  assert.equal(answer(w, card, "approve").status, "answered");
  w.repeat();
  assert.equal(getApproval(w.app, card.id).status, "answered");
  assert.equal(cardFor(w).id, card.id);
  assert.deepEqual(queue(w), []);
  assert.deepEqual(await startQueued(w.app), { started: [], skipped: [], waiting: [] });
  assert.equal(notices(w).length, 1);
  assert.equal(applyApproval(w.app, card.id, actor(w)).status, "applied");
  assert.deepEqual(queue(w).map((entry) => entry.approvalId), [card.id]);
  const started = await startQueued(w.app);
  assert.equal(started.started.length, 1);
  await delegationDone(started.started[0]!);
});

test("ORB-521-fix1: 적용 카드의 착수 준비 중 횟수가 오르면 다음 틱에서 한 번 시작해요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  answer(w, card, "approve");
  assert.equal(applyApproval(w.app, card.id, actor(w)).status, "applied");

  const starting = startQueued(w.app);
  assert.ok(queue(w)[0]?.claimedAt, "착수 준비가 진행 중이에요");
  w.repeat();
  const first = await starting;
  for (const runId of first.started) await delegationDone(runId);
  assert.deepEqual(first, { started: [], skipped: [], waiting: [card.id] });
  assert.equal(queue(w)[0]?.claimedAt, null);
  assert.equal(queue(w)[0]?.result, null);
  assert.equal(getApproval(w.app, card.id).status, "applied");

  const second = await startQueued(w.app);
  assert.equal(second.started.length, 1);
  const run = getRun(w.app, second.started[0]!);
  await delegationDone(run.id);
  assert.equal(run.refs.approvalId, card.id);
  assert.equal(run.refs.base, w.base);
  assert.equal(queue(w)[0]?.startedRunId, run.id);
  assert.deepEqual((await startQueued(w.app)).started, []);
  assert.deepEqual(listRuns(w.app, { workItemId: w.work.id }).map((entry) => entry.id), [run.id]);
});

test("ORB-521-fix1: 적용 카드의 착수 준비 중 결정 내용이 바뀌면 보류해요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  answer(w, card, "approve");
  assert.equal(applyApproval(w.app, card.id, actor(w)).status, "applied");

  const starting = startQueued(w.app);
  assert.ok(queue(w)[0]?.claimedAt, "착수 준비가 진행 중이에요");
  const current = w.repeat();
  updateWork(w.app, current.id, current.version, { title: "착수 준비 중 제목 변경" }, actor(w));
  const result = await starting;
  for (const runId of result.started) await delegationDone(runId);
  assert.deepEqual(result, {
    started: [], skipped: [{ approvalId: card.id, reason: "낡음: 카드를 낸 뒤 이슈가 바뀌었어요" }], waiting: [],
  });
  assert.equal(queue(w)[0]?.startedRunId, null);
  assert.deepEqual((await startQueued(w.app)).started, []);
  assert.deepEqual(listRuns(w.app, { workItemId: w.work.id }), []);
});

test("ORB-521-fix1: 같은 커밋의 다른 기본 브랜치는 새 카드와 확인값으로 보여요", async () => {
  const w = await incidentWorld();
  const first = cardFor(w);
  const branch = "orb529-same-commit";
  const root = w.project.repos[0]!.rootCommit;
  git(w.dir, ["branch", branch, w.base]);
  try {
    setRepoBranch(w.app, w.project.id, root, branch, actor(w));
    const changed = cardFor(w);
    assert.equal(changed.payload.baseCommit, first.payload.baseCommit);
    assert.match(changed.body, /기본 브랜치 orb529-same-commit 의 커밋/);
    assert.notEqual(changed.id, first.id);
    assert.notEqual(changed.viewHash, first.viewHash);
    assert.equal(getApproval(w.app, first.id).status, "superseded");
    assert.equal(notices(w).length, 2);
  } finally {
    setRepoBranch(w.app, w.project.id, root, null, actor(w));
  }
});

test("ORB-521-fix1: 에러 횟수와 함께 카드 메모가 바뀌면 새 카드로 보여요", async () => {
  const w = await incidentWorld();
  const first = cardFor(w);
  w.repeat();
  const next = proposeDelegateStart(w.app, { workItemId: w.work.id, actor: actor(w), note: "새 검토 메모" }).approval;
  assert.ok(next);
  assert.match(next.body, /새 검토 메모/);
  assert.notEqual(next.id, first.id);
  assert.notEqual(next.viewHash, first.viewHash);
  assert.equal(notices(w).length, 2);
});

const decisionChanges: [string, (w: World) => Record<string, unknown>][] = [
  ["제목", () => ({ title: "새 제목" })],
  ["담당", (w) => ({ assigneeAgentId: createAgent(w.app, { name: "other", projectId: w.project.id, role: "builder", brain: "fake" }, "test").id })],
  ["머리의 다른 줄", (w) => ({ body: w.work.body.replace(/^처음: .*$/m, "처음: 바꾼 내용") })],
  ["로그 조각의 횟수 줄", (w) => ({ body: w.work.body.replace("횟수: 100", "횟수: 101") })],
  ["저장소", (w) => ({ repoRoot: w.project.repos[0]!.rootCommit })],
  ["우선순위", () => ({ priority: "P1" })],
  ["앞 이슈", (w) => ({ dependsOn: [testWorld().work.id] })],
];

for (const [field, patch] of decisionChanges) {
  test(`모니터링 이슈에서 ${field} 변경이 있으면 카드를 만료해요`, async () => {
    const w = await incidentWorld();
    const card = cardFor(w);
    updateWork(w.app, w.work.id, w.work.version, patch(w), actor(w));
    assert.equal(getApproval(w.app, card.id).status, "expired");
  });
}

test("같은 에러가 새 소스에도 생기면 카드를 만료해요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  const current = w.repeat(await addLogSource(w, "fixture-secondary"));
  assert.equal(current.labels.length, w.work.labels.length + 1);
  assert.match(current.body, /^소스: .*fixture-secondary/m);
  assert.equal(getApproval(w.app, card.id).status, "expired");
});

for (const value of ["reject", "hold"]) {
  test(`${value} 답을 적용한 카드는 횟수만 오를 때 다시 내지 않아요`, async () => {
    const w = await incidentWorld();
    const card = cardFor(w);
    assert.equal(answer(w, card, value).status, "answered");
    assert.equal(applyApproval(w.app, card.id, actor(w)).status, "applied");
    w.repeat();
    assert.deepEqual(propose(w), { outcome: "declined", approval: null });
    assert.deepEqual(cards(w).map((a) => a.id), [card.id]);
    assert.equal(notices(w).length, 1);
    assert.deepEqual(queue(w), []);
  });
}

test("적용한 다음 횟수가 올라가도 같은 카드로 한 번만 착수해요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  answer(w, card, "approve");
  assert.equal(applyApproval(w.app, card.id, actor(w)).status, "applied");
  w.repeat();
  assert.deepEqual(propose(w), { outcome: "queued", approval: null });

  const result = await startQueued(w.app);
  assert.deepEqual(result.skipped, []);
  assert.deepEqual(result.waiting, []);
  assert.equal(result.started.length, 1);
  const run = getRun(w.app, result.started[0]!);
  await delegationDone(run.id);
  assert.equal(run.status, "running");
  assert.equal(run.workItemId, w.work.id);
  assert.equal(run.refs.approvalId, card.id);
  assert.equal(run.refs.base, w.base);
  assert.equal(queue(w)[0]?.startedRunId, run.id);
  assert.deepEqual((await startQueued(w.app)).started, []);
  assert.equal(notices(w).length, 1);
});

test("결정 지문이 없는 옛 카드는 횟수만 바뀌어도 판 번호로 만료해요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  const { decision: _decision, ...payload } = card.payload;
  w.app.db.prepare("UPDATE approvals SET payload = ?, view_hash = ? WHERE id = ?")
    .run(JSON.stringify(payload), approvalViewHash({ ...card, payload }), card.id);
  assert.equal(getApproval(w.app, card.id).status, "open");
  w.repeat();
  const expired = getApproval(w.app, card.id);
  assert.equal(expired.status, "expired");
  assert.equal(expired.expiredReason, "카드를 낸 뒤 이슈가 바뀌었어요");
});

test("일반 이슈 본문의 마지막·횟수 줄도 결정 내용이에요", () => {
  const base = testWorld();
  const work = createWork(base.app, { projectId: base.project.id, title: "일반 이슈", body: "마지막: 처음\n횟수: 1\n\n일반 본문" }, actor(base));
  const w = { ...base, work };
  const card = cardFor(w);
  updateWork(w.app, w.work.id, w.work.version, { body: "마지막: 다음\n횟수: 2\n\n일반 본문" }, actor(w));
  assert.equal(getApproval(w.app, card.id).status, "expired");
});
