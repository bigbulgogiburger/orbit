import assert from "node:assert/strict";
import test, { after } from "node:test";
import { applyApproval, getApproval, receiveApproval, sweepExpired } from "../../src/approvals/approvals.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { saveBrain } from "../../src/brains/index.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { listQueue, proposeDelegateStart } from "../../src/delegate/index.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { collect } from "../../src/observe/group.ts";
import { diagnose } from "../../src/observe/operations.ts";
import { addSource } from "../../src/observe/store.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { getWork, updateWork } from "../../src/org/work.ts";
import { initRepo, projectFiles, tapScript } from "../runner/helpers.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(cleanup);

test("진단은 대기 카드를 한 번 닫고, 같은 내용의 새 시작 카드 알림을 한 번만 보내요", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "시험 주인" }, "test");
  const { dir } = initRepo(projectFiles(tapScript({ pass: 1 })));
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  saveBrain(app, { name: "orb512-fake", kind: "fake", options: { scenario: "ok", reply: '{"reads":[],"summary":"진단했어요"}' } }, "test");
  const lead = createAgent(app, { name: "lead", role: "lead", projectId: project.id, brain: "orb512-fake" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const source = await addSource(app, { projectId: project.id, name: "시험 서버", agentId: lead.id,
    connection: { kind: "ssh", target: { alias: "fake-server" }, log: { kind: "tail", path: "/logs/app", lines: 10 } } }, owner.id);
  const workId = collect(app, source, { fingerprint: "orb512", eventKey: "event", message: "ERROR fixture", snippet: "test" }, app.now().toISOString()).incident.workItemId;
  const propose = (note?: string) => proposeDelegateStart(app, { workItemId: workId, actor: "observe", note }).approval!;
  const approve = (a: ReturnType<typeof propose>) => receiveApproval(app, { id: a.id, answer: "approve", personId: owner.id, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
  const local = requestUnattendedLocal(app, project.id, true, "test");
  approve(local);
  applyApproval(app, local.id, "test");
  const notices = (kind: string) => listNotifications(app, { projectId: project.id }).filter(n => n.kind === kind && n.ref !== `#/approvals/${local.id}`);
  const initial = propose();
  assert.equal(propose().id, initial.id);
  assert.equal(notices("approval.new").length, 1);
  assert.equal(approve(initial).status, "answered");
  assert.deepEqual(listQueue(app, { workItemId: workId }), []);

  // 진단이 아주 빨리 끝나도 중간 GET 없이 만료 이유가 남아야 해요.
  const first = await diagnose(app, workId, source.id, "human");
  assert.equal(first.status, "succeeded", first.data.summary);
  assert.equal(getWork(app, workId).status, "todo");
  const closed = getApproval(app, initial.id);
  assert.equal(closed.status, "expired");
  assert.match(closed.expiredReason ?? "", /진단하는 동안 이슈가 진행 중이 되어 이 카드를 닫았어요/);
  assert.equal(closed.viewHash, initial.viewHash);
  sweepExpired(app);
  assert.deepEqual(notices("approval.expired").map(n => n.body), [closed.expiredReason]);
  assert.throws(() => applyApproval(app, initial.id, "test"), /적용할 수 없는 상태/);
  assert.deepEqual(listQueue(app, { workItemId: workId }), []);

  const next = propose();
  assert.notEqual(next.id, initial.id);
  assert.notEqual(next.viewHash, initial.viewHash);
  assert.equal(propose().id, next.id);
  assert.equal(notices("approval.new").length, 2);
  assert.equal((await diagnose(app, workId, source.id, "human")).status, "succeeded");
  assert.equal(getApproval(app, next.id).status, "expired");
  assert.equal(notices("approval.expired").length, 2);
  const again = propose();
  assert.notEqual(again.id, next.id);
  assert.equal(notices("approval.new").length, 2, "같은 내용으로 진단 뒤 다시 낼 때는 새 알림이 없어요");

  assert.equal((await diagnose(app, workId, source.id, "human")).status, "succeeded");
  assert.equal(getApproval(app, again.id).status, "expired");
  const beforeEdit = getWork(app, workId);
  const edited = updateWork(app, workId, beforeEdit.version, { body: "사람이 이슈 본문만 고쳤어요." }, `person:${owner.id}`);
  assert.equal(edited.title, beforeEdit.title);
  assert.notEqual(edited.body, beforeEdit.body);
  const revised = propose();
  assert.notEqual(revised.id, again.id);
  assert.equal(revised.status, "open");
  assert.equal(propose().id, revised.id);
  const newNotices = notices("approval.new");
  assert.equal(newNotices.length, 3, "이슈 본문만 바뀌어도 새 알림을 보내요");
  assert.equal(newNotices.filter(n => n.ref === `#/approvals/${revised.id}`).length, 1);

  assert.equal((await diagnose(app, workId, source.id, "human")).status, "succeeded");
  const changed = propose("검토할 내용이 바뀌었어요.");
  assert.equal(propose("검토할 내용이 바뀌었어요.").id, changed.id);
  assert.equal(notices("approval.new").length, 4, "카드에 표시되는 메모가 바뀌어도 알려요");
  assert.equal(approve(changed).status, "answered");
  assert.deepEqual(listQueue(app, { workItemId: workId }), []);
  assert.equal(applyApproval(app, changed.id, "test").status, "applied");
  assert.deepEqual(listQueue(app, { workItemId: workId }).map(q => q.approvalId), [changed.id]);
});
