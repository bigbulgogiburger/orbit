// ORB-545 - 착수 카드는 기본 브랜치 이름(baseRef)에도 묶인다. 같은 커밋을 가리키는 다른 브랜치로 바꾸면 접수된 카드로 시작하지 않는다.
// 다시 제안(propose)하지 않고 바로 적용하는 길을 잰다 - 제안이 먼저 돌면 본문 확인값 차이로 이미 밀려나 이 결함이 가려진다.
// 막혀야 하는 것: 이름이 바뀐 뒤 접수 카드 적용 · 적용 뒤 틱 전에 이름이 바뀐 줄의 시작.
// 지금처럼 가야 하는 것: 이름이 그대로면 시작, 칸이 없는 옛 카드는 이름을 보지 않고, 거절한 옛 카드는 다시 조르지 않는다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type Approval, applyApproval, approvalViewHash, getApproval, listApprovals, receiveApproval } from "../../src/approvals/approvals.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { runTickTasks, workerOf } from "../../src/core/hooks.ts";
import { DELEGATE_START, type StartSnapshot, delegationDone, listQueue, proposeDelegateStart } from "../../src/delegate/index.ts";
import { setRepoBranch } from "../../src/org/projects.ts";
import { listRuns } from "../../src/org/runs.ts";
import { getWork } from "../../src/org/work.ts";
import { git } from "../../src/runner/git.ts";
import { cleanup, fakeBrain, stubAdmissions, world, type World } from "./helpers.ts";

stubAdmissions();
after(cleanup);

const actor = (w: World) => `person:${w.owner.id}`;
const root = (w: World) => w.project.repos[0]!.rootCommit;
const cards = (w: World): Approval[] => listApprovals(w.app, { kind: DELEGATE_START }).filter((a) => a.subjectKey === w.work.id);
const delegateRuns = (w: World) => listRuns(w.app).filter((r) => r.kind === "delegate" && r.workItemId === w.work.id);
const answer = (w: World, a: Approval, value = "approve"): Approval =>
  receiveApproval(w.app, { id: a.id, answer: value, personId: w.owner.id, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
const okBrain = (w: World): void => {
  w.app.db.prepare("UPDATE agents SET brain = ?, version = version + 1 WHERE id = ?").run(fakeBrain(w.app, "fake-ok-545", "ok"), w.agent.id);
};
async function pick(w: World): Promise<Approval> {
  const worker = workerOf("delegate");
  assert.ok(worker);
  const r = await worker(w.app, { agentId: w.agent.id, workItemId: w.work.id, reason: "시험 집기" });
  assert.equal(r.outcome, "proposed");
  const live = cards(w).filter((a) => a.status === "open");
  assert.equal(live.length, 1);
  return live[0]!;
}
/** 같은 커밋(w.base)을 가리키는 다른 브랜치를 만들고 기본 브랜치로 정한다 - 커밋도 이슈 판도 그대로다. */
function sameCommitBranch(w: World, name: string): void {
  git(w.dir, ["branch", name, w.base]);
  const before = getWork(w.app, w.work.id).version;
  setRepoBranch(w.app, w.project.id, root(w), name, actor(w));
  assert.equal(getWork(w.app, w.work.id).version, before, "브랜치 이름을 바꿔도 이슈 판은 그대로");
}
/** baseRef 칸이 없던 때 낸 옛 카드로 바꾼다 - payload 와 확인값을 그때 모양으로. */
function legacy(w: World, card: Approval): Approval {
  const { baseRef: _ref, ...payload } = card.payload;
  w.app.db.prepare("UPDATE approvals SET payload = ?, view_hash = ? WHERE id = ?").run(JSON.stringify(payload), approvalViewHash({ ...card, payload }), card.id);
  const old = getApproval(w.app, card.id);
  assert.equal("baseRef" in old.payload, false);
  return old;
}

test("새 카드는 기본 브랜치 이름을 payload 에 싣고, 카드 본문 글은 그대로예요", async () => {
  const w = world();
  const card = await pick(w);
  const p = card.payload as unknown as StartSnapshot;
  assert.equal(p.baseRef, "main");
  assert.equal(p.baseCommit, w.base);
  assert.match(card.body, /기본 브랜치 main 의 커밋/);
  assert.match(card.body, /카드를 낸 뒤 이슈·담당·모델 프로필·기본 브랜치가 바뀌면 이 카드는 낡아 적용되지 않아요\./);
});

test("reject: 같은 커밋의 다른 브랜치로 바꾼 뒤 접수 카드를 바로 적용하면 대기열에 넣지 않고 시작하지 않아요 - 다시 물으면 새 이름의 새 카드", async () => {
  const w = world();
  okBrain(w);
  const card = answer(w, await pick(w));
  assert.equal(card.status, "answered");
  sameCommitBranch(w, "orb545-same-commit");
  assert.throws(() => applyApproval(w.app, card.id, actor(w)), (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT" && /기본 브랜치가 바뀌었어요/.test(e.message));
  const after = getApproval(w.app, card.id);
  assert.equal(after.status, "expired");
  assert.match(String(after.expiredReason), /기본 브랜치가 바뀌었어요/);
  assert.deepEqual(listQueue(w.app, { workItemId: w.work.id }), []);
  await runTickTasks(w.app, w.app.now());
  assert.deepEqual(delegateRuns(w), [], "옛 답으로 시작했다");
  const next = proposeDelegateStart(w.app, { workItemId: w.work.id, actor: `agent:${w.agent.id}` });
  assert.equal(next.outcome, "proposed");
  assert.ok(next.approval);
  assert.notEqual(next.approval.id, card.id);
  assert.equal(next.approval.status, "open");
  assert.equal((next.approval.payload as unknown as StartSnapshot).baseRef, "orb545-same-commit");
  assert.equal((next.approval.payload as unknown as StartSnapshot).baseCommit, w.base);
  assert.match(next.approval.body, /기본 브랜치 orb545-same-commit 의 커밋/);
});

test("reject: 적용 뒤 틱 전에 기본 브랜치 이름이 바뀌면 그 줄은 시작하지 않고 낡음으로 남아요", async () => {
  const w = world();
  okBrain(w);
  const card = answer(w, await pick(w));
  assert.equal(applyApproval(w.app, card.id, actor(w)).status, "applied");
  assert.equal(listQueue(w.app, { workItemId: w.work.id }).length, 1);
  sameCommitBranch(w, "orb545-after-apply");
  await runTickTasks(w.app, w.app.now());
  assert.deepEqual(delegateRuns(w), [], "이름이 바뀐 뒤 시작했다");
  const row = listQueue(w.app, { workItemId: w.work.id })[0]!;
  assert.ok(row.claimedAt !== null);
  assert.equal(row.startedRunId, null);
  assert.match(String(row.result), /낡음: 카드를 낸 뒤 프로젝트 기본 브랜치가 바뀌었어요/);
});

test("이름이 그대로면 접수 · 적용한 카드로 지금처럼 시작해요", async () => {
  const w = world();
  okBrain(w);
  const card = answer(w, await pick(w));
  assert.equal(applyApproval(w.app, card.id, actor(w)).status, "applied");
  await runTickTasks(w.app, w.app.now());
  const runs = delegateRuns(w);
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.refs.approvalId, card.id);
  const done = delegationDone(runs[0]!.id);
  if (done !== null) await done;
});

test("칸이 없는 옛 카드는 이름을 보지 않아요 - 접수한 옛 카드를 적용하면 지금처럼 시작해요", async () => {
  const w = world();
  okBrain(w);
  const card = legacy(w, answer(w, await pick(w)));
  assert.equal(card.status, "answered");
  assert.equal(applyApproval(w.app, card.id, actor(w)).status, "applied");
  await runTickTasks(w.app, w.app.now());
  const runs = delegateRuns(w);
  assert.equal(runs.length, 1);
  const done = delegationDone(runs[0]!.id);
  if (done !== null) await done;
});

test("칸이 없는 옛 카드를 거절했으면 같은 내용으로 다시 조르지 않아요", async () => {
  const w = world();
  const card = legacy(w, answer(w, await pick(w), "reject"));
  assert.equal(applyApproval(w.app, card.id, actor(w)).status, "applied");
  const again = proposeDelegateStart(w.app, { workItemId: w.work.id, actor: `agent:${w.agent.id}` });
  assert.equal(again.outcome, "declined");
  assert.equal(cards(w).length, 1);
});
