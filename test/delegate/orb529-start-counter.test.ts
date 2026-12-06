// ORB-529 - 모니터링 이슈의 횟수 · 마지막 시각만 바뀐 재읽기는 착수 카드를 낡게 하지 않는다.
// 판(version)은 지금처럼 오르고, 서버만 쓰는 칸(recount_rev)이 같은 UPDATE 로 함께 오른다. 카드는 "판 차이 = 그 칸 차이"일 때만 낡지 않은 것으로 본다.
// 사람이 바꾼 것 · 재읽기의 다른 변화는 지금처럼 만료한다. 횟수는 실제 collect 로 올린다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type Approval, applyApproval, approvalViewHash, getApproval, listApprovals, receiveApproval } from "../../src/approvals/approvals.ts";
import { workerOf } from "../../src/core/hooks.ts";
import { DELEGATE_START, delegationDone, listQueue, proposeDelegateStart, startQueued } from "../../src/delegate/index.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { collect } from "../../src/observe/group.ts";
import { addSource } from "../../src/observe/store.ts";
import { createAgent } from "../../src/org/agents.ts";
import { getProject, setRepoBranch, updateProject } from "../../src/org/projects.ts";
import { getRun, listRuns } from "../../src/org/runs.ts";
import { git } from "../../src/runner/git.ts";
import { createWork, getWork, transitionWork, updateWork } from "../../src/org/work.ts";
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
const addLogSource = (w: World, name: string, path = "/logs/app", alias = name) => addSource(w.app, {
  projectId: w.project.id, name, agentId: w.agent.id,
  connection: { kind: "ssh", target: { alias }, log: { kind: "tail", path, lines: 10 } },
}, w.owner.id);

async function incidentWorld() {
  const w = testWorld();
  const source = await (primarySource ??= addLogSource(w, "fixture-primary"));
  const piece = { fingerprint: `orb529-${++incidentNumber}`, eventKey: "initial", message: "ERROR fixture", snippet: "first failure\n마지막: retained log\n횟수: 100" };
  const first = collect(w.app, source, piece, firstAt);
  const work = getWork(w.app, first.incident.workItemId);
  // 같은 에러를 다시 읽는다 - 판은 지금처럼 오른다(편집 잠금 · 위임 프롬프트 신선도가 판에 기댄다).
  const again = (nextSource = source, at = lastAt) => collect(w.app, nextSource, { ...piece, eventKey: `repeat-${at}` }, at);
  const repeat = (nextSource = source) => {
    const next = again(nextSource);
    assert.equal(next.created, false);
    assert.equal(next.counted, true);
    assert.equal(next.incident.workItemId, work.id);
    assert.equal(next.incident.count, 2);
    assert.equal(next.incident.lastAt, lastAt);
    const current = getWork(w.app, work.id);
    assert.equal(current.version, work.version + 1);
    return current;
  };
  return { ...w, work, source, again, repeat };
}

function propose(w: World, note?: string) {
  return proposeDelegateStart(w.app, { workItemId: w.work.id, actor: `agent:${w.agent.id}`, ...(note === undefined ? {} : { note }) });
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
/** 칸(recountRev)이 없던 때 낸 옛 카드로 바꾼다 - payload 와 확인값을 그때 모양으로. */
function legacy(w: World, card: Approval): Approval {
  const { recountRev: _rev, ...payload } = card.payload;
  w.app.db.prepare("UPDATE approvals SET payload = ?, view_hash = ? WHERE id = ?").run(JSON.stringify(payload), approvalViewHash({ ...card, payload }), card.id);
  const old = getApproval(w.app, card.id);
  assert.equal("recountRev" in old.payload, false);
  return old;
}

test("같은 모니터링 에러를 다시 읽어도 열린 카드와 알림이 유지돼요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  assert.equal(typeof card.payload.recountRev, "number");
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
  // 두 번 더 올라도 같은 카드
  w.again(w.source, "2026-12-04T01:06:00.000Z");
  w.again(w.source, "2026-12-04T01:07:00.000Z");
  assert.equal(cardFor(w).id, card.id);
  assert.equal(getApproval(w.app, card.id).status, "open");
  assert.equal(notices(w).length, 1);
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

test("적용 카드의 착수 준비 중 횟수가 오르면 집음을 풀고 다음 틱에서 한 번 시작해요", async () => {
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

test("적용 카드의 착수 준비 중 사람이 제목을 바꾸면 낡음으로 시작하지 않아요", async () => {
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

test("같은 커밋의 다른 기본 브랜치는 새 카드와 확인값으로 보여요", async () => {
  const w = await incidentWorld();
  const first = cardFor(w);
  const branch = "orb529-same-commit";
  const root = w.project.repos[0]!.rootCommit;
  git(w.dir, ["branch", branch, w.base]);
  try {
    w.repeat();
    setRepoBranch(w.app, w.project.id, root, branch, actor(w));
    const changed = cardFor(w);
    assert.equal(changed.payload.baseCommit, first.payload.baseCommit);
    assert.match(changed.body, /기본 브랜치 orb529-same-commit 의 커밋/);
    assert.notEqual(changed.id, first.id);
    assert.notEqual(changed.viewHash, first.viewHash);
    // #545: 기본 브랜치 이름도 카드가 묶는 대상이라, 다시 제안하기 전 첫 읽기에서 낡음으로 만료돼요(옛 답 · 옛 카드로 시작하지 않는 것은 같다).
    const old = getApproval(w.app, first.id);
    assert.equal(old.status, "expired");
    assert.match(String(old.expiredReason), /기본 브랜치가 바뀌었어요/);
    assert.equal(notices(w).length, 2);
  } finally {
    setRepoBranch(w.app, w.project.id, root, null, actor(w));
  }
});

test("에러 횟수와 함께 카드 메모가 바뀌면 새 카드로 보여요", async () => {
  const w = await incidentWorld();
  const first = cardFor(w);
  w.repeat();
  const next = propose(w, "새 검토 메모").approval;
  assert.ok(next);
  assert.match(next.body, /새 검토 메모/);
  assert.notEqual(next.id, first.id);
  assert.notEqual(next.viewHash, first.viewHash);
  assert.equal(notices(w).length, 2);
});

const decisionChanges: [string, (w: World) => Record<string, unknown>][] = [
  ["제목", () => ({ title: "새 제목" })],
  ["담당", (w) => ({ assigneeAgentId: createAgent(w.app, { name: `other-${incidentNumber}`, projectId: w.project.id, role: "builder", brain: "fake" }, "test").id })],
  ["머리의 다른 줄", (w) => ({ body: w.work.body.replace(/^처음: .*$/m, "처음: 바꾼 내용") })],
  ["로그 조각의 횟수 줄", (w) => ({ body: w.work.body.replace("횟수: 100", "횟수: 101") })],
  ["저장소", (w) => ({ repoRoot: w.project.repos[0]!.rootCommit })],
  ["우선순위", () => ({ priority: "P1" })],
  ["앞 이슈", () => ({ dependsOn: [testWorld().work.id] })],
];

for (const [field, patch] of decisionChanges) {
  test(`모니터링 이슈에서 ${field} 변경이 있으면 카드를 만료해요`, async () => {
    const w = await incidentWorld();
    const card = cardFor(w);
    updateWork(w.app, w.work.id, w.work.version, patch(w), actor(w));
    assert.equal(getApproval(w.app, card.id).status, "expired");
  });
}

test("횟수가 오른 뒤 사람이 이슈를 고쳐도 카드를 만료해요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  const current = w.repeat();
  assert.equal(getApproval(w.app, card.id).status, "open");
  updateWork(w.app, current.id, current.version, { priority: "P1" }, actor(w));
  const expired = getApproval(w.app, card.id);
  assert.equal(expired.status, "expired");
  assert.equal(expired.expiredReason, "카드를 낸 뒤 이슈가 바뀌었어요");
});

test("같은 에러가 새 소스에도 생기면 카드를 만료해요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  const current = w.repeat(await addLogSource(w, `fixture-secondary-${incidentNumber}`));
  assert.equal(current.labels.length, w.work.labels.length + 1);
  assert.match(current.body, /^소스: .*fixture-secondary/m);
  assert.equal(getApproval(w.app, card.id).status, "expired");
});

test("같은 서버의 다른 로그 소스가 붙으면 소스 이름이 같아도 카드를 만료해요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  const sibling = await addLogSource(w, `fixture-other-log-${incidentNumber}`, "/logs/other", "fixture-primary");
  const current = w.repeat(sibling);
  assert.deepEqual(current.labels, w.work.labels, "소스 이름은 같아요");
  assert.equal(getApproval(w.app, card.id).status, "expired");
});

test("더 이른 시각의 같은 에러가 읽혀 「처음:」 줄이 바뀌면 카드를 만료해요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  const earlier = "2026-12-04T00:30:00.000Z";
  const next = w.again(w.source, earlier);
  assert.equal(next.incident.firstAt, earlier);
  const current = getWork(w.app, w.work.id);
  assert.notEqual(current.body.match(/^처음: .*$/m)?.[0], w.work.body.match(/^처음: .*$/m)?.[0]);
  assert.equal(current.version, w.work.version + 1);
  assert.equal(getApproval(w.app, card.id).status, "expired");
});

test("저장된 소스 이름이 본문과 다르면 재읽기가 이름을 맞추며 카드를 만료해요", async () => {
  const w = await incidentWorld();
  w.app.db.prepare("UPDATE work_items SET labels = '[]' WHERE id = ?").run(w.work.id);
  const card = cardFor({ ...w, work: getWork(w.app, w.work.id) });
  w.again();
  assert.deepEqual(getWork(w.app, w.work.id).labels, w.work.labels);
  assert.equal(getApproval(w.app, card.id).status, "expired");
});

test("사람이 고친 본문으로 낸 카드는 재읽기가 그 본문을 서버 글로 덮으면 만료해요", async () => {
  const w = await incidentWorld();
  const edited = updateWork(w.app, w.work.id, w.work.version, { body: `${w.work.body}\n\n사람 메모: 배포 뒤 다시 볼 것` }, actor(w));
  const card = cardFor({ ...w, work: edited });
  assert.equal(card.payload.workVersion, edited.version);
  w.again();
  const current = getWork(w.app, w.work.id);
  assert.doesNotMatch(current.body, /사람 메모/, "재읽기가 본문을 서버 글로 다시 써요");
  assert.match(current.body, /^횟수: 2$/m);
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
    const pickup = workerOf("delegate");
    assert.ok(pickup);
    const current = getWork(w.app, w.work.id);
    assert.equal((await pickup(w.app, { agentId: w.agent.id, workItemId: current.id, workVersion: current.version, reason: "시험 집기" })).outcome, "declined");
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

test("칸이 없는 옛 카드는 같은 판이면 같은 카드이고, 횟수만 올라도 판 번호로 만료해요", async () => {
  const w = await incidentWorld();
  const card = legacy(w, cardFor(w));
  assert.equal(cardFor(w).id, card.id, "같은 판에서는 옛 카드를 밀어내지 않아요");
  assert.equal(getApproval(w.app, card.id).status, "open");
  assert.equal(notices(w).length, 1);
  w.repeat();
  const expired = getApproval(w.app, card.id);
  assert.equal(expired.status, "expired");
  assert.equal(expired.expiredReason, "카드를 낸 뒤 이슈가 바뀌었어요");
});

test("칸이 없는 옛 카드를 거절했으면 같은 판에서 다시 내지 않아요", async () => {
  const w = await incidentWorld();
  const card = legacy(w, cardFor(w));
  assert.equal(answer(w, card, "reject").status, "answered");
  assert.equal(applyApproval(w.app, card.id, actor(w)).status, "applied");
  assert.deepEqual(propose(w), { outcome: "declined", approval: null });
  assert.deepEqual(cards(w).map((a) => a.id), [card.id]);
});

test("일반 이슈 본문의 마지막·횟수 줄도 결정 내용이에요", () => {
  const base = testWorld();
  const work = createWork(base.app, { projectId: base.project.id, title: "일반 이슈", body: "마지막: 처음\n횟수: 1\n\n일반 본문" }, actor(base));
  const w = { ...base, work };
  const card = cardFor(w);
  updateWork(w.app, w.work.id, w.work.version, { body: "마지막: 다음\n횟수: 2\n\n일반 본문" }, actor(w));
  assert.equal(getApproval(w.app, card.id).status, "expired");
});

// 상태를 돌렸다 되돌려 판만 오른 것은 사람이 바꾼 것이에요 - 내용이 같아도 카드는 낡아요(ORB-289 E-22).
test("모니터링 이슈를 백로그로 보냈다 되돌리면 횟수가 오른 뒤에도 접수된 카드를 만료해요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  assert.equal(answer(w, card, "approve").status, "answered");
  const current = w.repeat();
  transitionWork(w.app, current.id, "backlog", actor(w));
  transitionWork(w.app, current.id, "todo", actor(w));
  const expired = getApproval(w.app, card.id);
  assert.equal(expired.status, "expired");
  assert.equal(expired.expiredReason, "카드를 낸 뒤 이슈가 바뀌었어요");
  assert.throws(() => applyApproval(w.app, card.id, actor(w)));
  assert.deepEqual(queue(w), []);
});

test("사람이 모니터링 표지를 붙인 이슈도 판이 오르면 카드를 만료해요", () => {
  const base = testWorld();
  const work = createWork(base.app, { projectId: base.project.id, title: "표지만 붙인 이슈", body: "마지막: 처음\n횟수: 1\n\n본문", externalRef: `observe:orb529-fake-${++incidentNumber}` }, actor(base));
  const w = { ...base, work };
  const card = cardFor(w);
  transitionWork(w.app, work.id, "backlog", actor(w));
  transitionWork(w.app, work.id, "todo", actor(w));
  assert.equal(getApproval(w.app, card.id).status, "expired");
});

for (const value of ["reject", "hold"]) {
  test(`${value} 답을 적용한 일반 이슈를 백로그로 보냈다 되돌리면 새 카드를 내요`, () => {
    const base = testWorld();
    const work = createWork(base.app, { projectId: base.project.id, title: `되돌린 이슈 ${value}`, body: "본문" }, actor(base));
    const w = { ...base, work };
    const card = cardFor(w);
    assert.equal(answer(w, card, value).status, "answered");
    assert.equal(applyApproval(w.app, card.id, actor(w)).status, "applied");
    transitionWork(w.app, work.id, "backlog", actor(w));
    transitionWork(w.app, work.id, "todo", actor(w));
    const next = propose(w);
    assert.equal(next.outcome, "proposed");
    assert.ok(next.approval);
    assert.notEqual(next.approval.id, card.id);
    assert.equal(next.approval.status, "open");
  });
}

test("접수된 카드가 그 사이 낡았으면 집기가 그 카드로 끝나지 않고 새 카드를 내요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  assert.equal(answer(w, card, "approve").status, "answered");
  const changed = updateWork(w.app, w.work.id, w.work.version, { priority: "P1" }, actor(w));
  // 목록 · 상세를 읽지 않은 채로 바로 집는다 - 낡은 접수 카드가 DB 에 '접수됨'으로 남아 있다.
  assert.equal((w.app.db.prepare("SELECT status FROM approvals WHERE id = ?").get(card.id) as { status: string }).status, "answered");
  const pickup = workerOf("delegate");
  assert.ok(pickup);
  const result = await pickup(w.app, { agentId: w.agent.id, workItemId: changed.id, workVersion: changed.version, reason: "시험 집기" });
  assert.equal(result.outcome, "proposed");
  const next = cards(w).find((a) => a.status === "open");
  assert.ok(next, "새 카드가 없어요");
  assert.notEqual(next.id, card.id);
  assert.equal(next.payload.workVersion, changed.version);
  assert.equal(getApproval(w.app, card.id).status, "expired");
});

test("잘린 카드 제목 끝이 공백이어도 거절한 카드는 같은 판에서 다시 내지 않아요", () => {
  const base = testWorld();
  const project = getProject(base.app, base.project.id);
  const longName = `p${"x".repeat(78)}${incidentNumber % 10}`;
  updateProject(base.app, project.id, { name: longName }, actor(base));
  try {
    const prefix = `${longName}: '`;
    const workTitle = `${"a".repeat(199 - prefix.length)} ${"b".repeat(120 - (199 - prefix.length) - 1)}`;
    const work = createWork(base.app, { projectId: base.project.id, title: workTitle, body: "본문" }, actor(base));
    const w = { ...base, work };
    const card = cardFor(w);
    assert.equal(card.title.length, 199, "잘린 제목 끝 공백이 다듬어졌어요");
    assert.equal(answer(w, card, "reject").status, "answered");
    assert.equal(applyApproval(w.app, card.id, actor(w)).status, "applied");
    assert.deepEqual(propose(w), { outcome: "declined", approval: null });
  } finally {
    updateProject(base.app, project.id, { name: project.name }, actor(base));
  }
});

test("횟수가 오른 뒤 접수된 카드의 내용(기본 브랜치 이름)이 바뀌면 새 카드를 내고 옛 답으로 시작하지 않아요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  assert.equal(answer(w, card, "approve").status, "answered");
  const branch = `orb529-answered-${incidentNumber}`;
  const root = w.project.repos[0]!.rootCommit;
  git(w.dir, ["branch", branch, w.base]);
  try {
    w.repeat();
    setRepoBranch(w.app, w.project.id, root, branch, actor(w));
    const next = cardFor(w);
    assert.notEqual(next.id, card.id);
    assert.equal(next.status, "open");
    assert.match(next.body, new RegExp(`기본 브랜치 ${branch} 의 커밋`));
    const old = getApproval(w.app, card.id);
    assert.equal(old.status, "expired", "#545: 기본 브랜치 이름이 바뀐 접수 카드는 낡음으로 만료돼요");
    assert.match(String(old.expiredReason), /기본 브랜치가 바뀌었어요/);
    assert.throws(() => applyApproval(w.app, card.id, actor(w)));
    assert.deepEqual(queue(w), []);
  } finally {
    setRepoBranch(w.app, w.project.id, root, null, actor(w));
  }
});

test("소스 목록이 100개로 차 저장되지 못하는 소스가 같은 에러를 읽으면 자료가 그대로라 카드를 유지해요(되풀이해도)", async () => {
  const w = await incidentWorld();
  const row = w.app.db.prepare("SELECT data FROM observe_incidents WHERE work_item_id = ?").get(w.work.id) as { data: string };
  const data = JSON.parse(row.data) as { sourceIds: string[] };
  data.sourceIds = [...data.sourceIds, ...Array.from({ length: 100 - data.sourceIds.length }, (_, i) => `src-filler-${i}`)];
  w.app.db.prepare("UPDATE observe_incidents SET data = ? WHERE work_item_id = ?").run(JSON.stringify(data), w.work.id);
  const card = cardFor(w);
  const extra = await addLogSource(w, `fixture-full-${incidentNumber}`, "/logs/full", "fixture-primary");
  for (const at of ["2026-12-04T01:06:00.000Z", "2026-12-04T01:07:00.000Z"]) {
    const next = w.again(extra, at);
    assert.equal(next.counted, true);
    assert.equal(next.incident.sourceIds.length, 100);
    assert.equal(next.incident.sourceIds.includes(extra.id), false, "한도에 걸려 저장되지 않아요");
    assert.equal(getApproval(w.app, card.id).status, "open");
  }
  assert.equal(getWork(w.app, w.work.id).version, w.work.version + 2);
  assert.equal(cardFor(w).id, card.id);
  assert.equal(notices(w).length, 1);
});

test("판이 그대로여도 접수된 카드의 내용(기본 브랜치 이름)이 바뀌면 새 카드를 내고 옛 답으로 시작하지 않아요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  assert.equal(answer(w, card, "approve").status, "answered");
  const branch = `orb529-same-version-${incidentNumber}`;
  const root = w.project.repos[0]!.rootCommit;
  git(w.dir, ["branch", branch, w.base]);
  try {
    setRepoBranch(w.app, w.project.id, root, branch, actor(w));
    assert.equal(getWork(w.app, w.work.id).version, w.work.version);
    const next = cardFor(w);
    assert.notEqual(next.id, card.id);
    assert.equal(next.status, "open");
    const old = getApproval(w.app, card.id);
    assert.equal(old.status, "expired", "#545: 기본 브랜치 이름이 바뀐 접수 카드는 낡음으로 만료돼요");
    assert.match(String(old.expiredReason), /기본 브랜치가 바뀌었어요/);
    assert.throws(() => applyApproval(w.app, card.id, actor(w)));
    assert.deepEqual(queue(w), []);
  } finally {
    setRepoBranch(w.app, w.project.id, root, null, actor(w));
  }
});

test("기한이 지난 접수 카드는 다시 집을 때 만료하고 새 카드를 내요", async () => {
  const w = await incidentWorld();
  const card = cardFor(w);
  assert.equal(answer(w, card, "approve").status, "answered");
  assert.ok(card.expiresAt);
  const now = w.app.now;
  w.app.now = () => new Date(card.expiresAt!);
  try {
    const next = cardFor(w);
    assert.notEqual(next.id, card.id);
    assert.equal(next.status, "open");
    const old = getApproval(w.app, card.id);
    assert.equal(old.status, "expired");
    assert.equal(old.expiredReason, "deadline");
  } finally {
    w.app.now = now;
  }
});
