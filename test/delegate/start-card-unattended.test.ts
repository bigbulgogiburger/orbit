// 착수 카드 위임과 실제 하트비트 게이트(ORB-145) - 착수 카드는 두뇌 실행 승인이지 모델이 쓴 코드를 이 PC 에서 돌리라는 승인이 아니다.
// 이 파일만 실제 입장 검사(estop·unattended·budget - 데몬 bootstrap)를 쓴다. 다른 위임 시험은 stubAdmissions() 대역 그대로다.
// 통과해야 하는 것: 적용된 무인 로컬 실행 허용 카드가 있으면 후보 검사가 돈다, ESTOP 이 풀리면 기다리던 착수가 다음 틱에 시작한다.
// 막혀야 하는 것(reject:): 허용 카드·격리 없이 착수 카드 위임의 후보 검사, 진행 중 ESTOP 뒤 후보 검사, ESTOP 중 사람의 직접 맡김,
// ESTOP 중 틱마다 늘어나는 감사·알림.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type Approval, applyApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { saveBrain } from "../../src/brains/index.ts";
import { createBudget } from "../../src/budget/budget.ts";
import type { App } from "../../src/core/app.ts";
import { listAudit } from "../../src/core/audit.ts";
import { CHECK_CONDITION_NOTE, ESTOP_CARD_NOTE, ESTOP_WAIT, type DelegateOutcome, beginDelegate, delegationDone, listQueue, proposeDelegateStart, startQueued } from "../../src/delegate/index.ts";
import { setEstop } from "../../src/heartbeat/index.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { createAgent } from "../../src/org/agents.ts";
import { type Person, type Project, addPerson, addRepo } from "../../src/org/projects.ts";
import { type Run, endRun, getRun, listRuns, startRun } from "../../src/org/runs.ts";
import { type WorkItem, createWork, getWork } from "../../src/org/work.ts";
import { initRepo, projectFiles, tapScript } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";
import { refOf } from "./helpers.ts";

after(cleanup);

type W = { app: App; dir: string; owner: Person; project: Project; work: WorkItem };

/** 실제 입장 검사가 모두 붙은 앱(데몬 bootstrap) · 무제한 예산 · 정책(TAP 3개 통과) 저장소 · 파일을 고치는 시험 두뇌 · 할 일 하나. */
function world(): W {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 })));
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  saveBrain(app, { name: "fake-edit", kind: "fake", permission: "workspace-write", timeoutSec: 10, inactivitySec: 10, options: { scenario: "edit" } }, "test");
  createAgent(app, { name: "card-lead", projectId: project.id, role: "lead", brain: "fake-edit" }, "test");
  const work = createWork(app, { projectId: project.id, title: "README 에 한 줄 추가" }, `person:${owner.id}`);
  return { app, dir, owner, project, work };
}

/** 착수 카드를 내고 owner 가 승인을 접수·적용한다(효력은 적용된 답만). */
function applyStartCard(w: W): Approval {
  const p = proposeDelegateStart(w.app, { workItemId: w.work.id, actor: "test" });
  assert.equal(p.outcome, "proposed");
  const a = p.approval as Approval;
  receiveApproval(w.app, { id: a.id, answer: "approve", personId: w.owner.id, seenViewHash: a.viewHash, channel: "web", identityVerified: true });
  return applyApproval(w.app, a.id, `person:${w.owner.id}`);
}

/** "무인 로컬 실행 허용" 카드를 owner 가 접수하고 적용한다. */
function allowLocal(w: W): void {
  const card = requestUnattendedLocal(w.app, w.project.id, true, "test");
  receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  applyApproval(w.app, card.id, "test");
}

const delegateRuns = (w: W): Run[] => listRuns(w.app).filter((r) => r.kind === "delegate");

/** 틱(착수 대기열 작업)을 한 번 돌리고, 시작한 위임이 있으면 끝까지 기다린다. */
async function tickAndSettle(w: W): Promise<DelegateOutcome[]> {
  const out = (await startQueued(w.app));
  const done: DelegateOutcome[] = [];
  for (const id of out.started) {
    const d = delegationDone(id);
    if (d !== null) done.push(await d);
  }
  return done;
}

test("ORB-145 reject: 착수 카드 위임 - 격리 실행 환경도 적용된 허용 카드도 없으면 후보를 검사하지 않고 held·admission:no_isolated_executor, 후보 브랜치는 남고 알림 1건", async () => {
  const w = world();
  const a = applyStartCard(w);
  const [o] = await tickAndSettle(w);
  assert.ok(o !== undefined, "적용된 착수 카드인데 틱이 시작하지 않았다(입장은 무인 조건으로 막지 않는다)");
  const r = getRun(w.app, o.runId);
  assert.equal(r.refs.approvalId, a.id);
  assert.equal(r.refs.trigger, "human");
  assert.deepEqual([r.status, r.outcome], ["held", "admission:no_isolated_executor"]);
  assert.equal(r.refs.receiptIds, undefined, "무인 조건 없이 후보를 검사했다(검사 기록이 생겼다)");
  assert.match(String(r.summary), /변경을 담은 branch는 남아 있어요/);
  assert.match(String(r.error), /no_isolated_executor/);
  assert.equal(typeof r.refs.commit, "string");
  assert.equal(refOf(w.dir, `refs/heads/orbit/${w.work.id}`), r.refs.commit, "후보 커밋 ref 가 남지 않았다");
  assert.equal(listAudit(w.app, { subject: r.id }).some((e) => e.action === "delegate.check"), false, "검사 감사가 남았다");
  const held = listNotifications(w.app, {}).filter((n) => n.kind === "delegate.held" && n.dedupeKey === `delegate:${r.id}`);
  assert.equal(held.length, 1, "사람에게 delegate.held 알림이 가지 않았다");
  assert.equal(getWork(w.app, w.work.id).status, "blocked");
});

test("ORB-145 이 PC 무인 실행 허용 카드가 적용돼 있으면 착수 카드 위임의 후보 검사가 돌아 검사 기록이 생긴다", async () => {
  const w = world();
  allowLocal(w);
  applyStartCard(w);
  const [o] = await tickAndSettle(w);
  assert.ok(o !== undefined, "틱이 시작하지 않았다");
  const r = getRun(w.app, o.runId);
  assert.equal(r.status, "succeeded", `${r.outcome} · ${r.error}`);
  assert.equal(Array.isArray(r.refs.receiptIds) && r.refs.receiptIds.length, 1, "후보 검사 기록이 없다");
  assert.equal(getWork(w.app, w.work.id).status, "in_review");
});

test("ORB-145 reject: 착수 카드 위임이 도는 중 ESTOP 이 켜지면 후보 검사 전에 held·admission:ESTOP - 검사 기록 없음, 후보 브랜치는 남는다", async () => {
  const w = world();
  allowLocal(w); // 무인 조건은 열어 두고 ESTOP 만 막게 한다.
  applyStartCard(w);
  const out = (await startQueued(w.app));
  assert.equal(out.started.length, 1, "ESTOP 전인데 시작하지 않았다");
  const runId = out.started[0] as string;
  // 두뇌가 끝나기 전(흐름은 두뇌 검진에서 처음 기다린다)에 ESTOP 을 켠다.
  setEstop(w.app, { on: true, by: "person:test", reason: "시험" });
  const o = await (delegationDone(runId) as Promise<DelegateOutcome>);
  const r = getRun(w.app, o.runId);
  assert.deepEqual([r.status, r.outcome], ["held", "admission:ESTOP"]);
  assert.equal(r.refs.receiptIds, undefined, "ESTOP 중에 후보를 검사했다");
  assert.match(String(r.error), /^ESTOP: 모두 멈춤 중이에요\. 하트비트에서 상태를 확인해 주세요\./);
  assert.match(r.summary, /검사 직전에 멈췄어요/); // ORB-291 보이는 말
  assert.equal(refOf(w.dir, `refs/heads/orbit/${w.work.id}`), r.refs.commit, "후보 커밋 ref 가 남지 않았다");
  assert.equal(getWork(w.app, w.work.id).status, "blocked");
});

test("ORB-145 reject: ESTOP 중 사람이 직접 위임한 위임(웹 위임과 같은 입력)은 보류 run admission:ESTOP - 이슈는 할 일, 시작 감사 없음", async () => {
  const w = world();
  allowLocal(w);
  setEstop(w.app, { on: true, by: "person:test" });
  const s = (await beginDelegate(w.app, { workItemId: w.work.id, actor: `person:${w.owner.id}`, trigger: "human", reason: "웹에서 사람이 위임" }));
  await s.done;
  assert.equal(s.status, "held");
  assert.match(String(s.hold), /^ESTOP: 모두 멈춤 중이라 위임을 시작하지 않았어요\./);
  const r = getRun(w.app, s.runId);
  assert.deepEqual([r.status, r.outcome], ["held", "admission:ESTOP"]);
  assert.equal(getWork(w.app, w.work.id).status, "todo");
  assert.equal(getWork(w.app, w.work.id).checkoutRunId, null);
  assert.equal(listAudit(w.app, { subject: r.id }).some((e) => e.action === "delegate.start"), false, "ESTOP 중인데 시작 감사가 남았다");
});

test("ORB-145 착수 카드 본문에 후보 검사 조건(격리·허용 카드·둘 다 없으면 보류)과 ESTOP 고지가 있다", () => {
  const w = world();
  const p = proposeDelegateStart(w.app, { workItemId: w.work.id, actor: "test" });
  const body = (p.approval as Approval).body;
  assert.ok(body.includes(`후보 검사: ${CHECK_CONDITION_NOTE}`), body);
  assert.ok(body.includes(ESTOP_CARD_NOTE), body);
  assert.match(body, /격리 실행 환경이 있으면 그 안에서/);
  assert.match(body, /적용된 무인 로컬 실행 허용 카드가 있으면 이 PC 에서/);
  assert.match(body, /둘 다 없으면 후보를 검사하지 않고 보류한 뒤 알려요\./);
  assert.doesNotMatch(body, /no_isolated_executor/, "본문 문장 속에 영어 사유 코드가 남았다(ORB-315)");
  assert.match(body, /모두 멈춤이 켜지면 이 위임은 시작하지 않고, 이미 돌고 있으면 후보 검사 전에 멈춰요/);
});

test("ORB-145 R9: ESTOP 중 적용된 착수 카드는 줄을 집지 않고 대기 이유를 한 번만 남긴다 - 틱 3번에도 감사·알림 1건, API 대기 줄에 이유, 풀면 다음 틱에 시작", async () => {
  const w = world();
  setEstop(w.app, { on: true, by: "person:test", reason: "시험" });
  const a = applyStartCard(w);
  for (let i = 0; i < 3; i++) {
    const out = (await startQueued(w.app));
    assert.deepEqual(out.started, [], "ESTOP 중에 시작했다");
    assert.deepEqual(out.waiting, [a.id]);
  }
  assert.equal(delegateRuns(w).length, 0, "ESTOP 중에 run 이 생겼다");
  const q = listQueue(w.app, { workItemId: w.work.id });
  assert.equal(q.length, 1);
  assert.equal(q[0]?.claimedAt, null, "ESTOP 중에 줄을 집어 버렸다(풀어도 시작 못 함)");
  assert.equal(q[0]?.result, ESTOP_WAIT);
  assert.equal(q[0]?.startedRunId, null);
  assert.equal(listAudit(w.app, { subject: a.id }).filter((e) => e.action === "delegate.queue.estop").length, 1, "틱마다 감사가 늘었다");
  assert.equal(listNotifications(w.app, {}).filter((n) => n.dedupeKey === `delegate-queue-estop:${a.id}`).length, 1, "틱마다 알림이 늘었다");

  // 위임 보기 API(일감 화면이 읽는 것)의 대기 줄에 그 이유가 보인다.
  const ws = await serve(w.app);
  const c = client(ws, await login(w.app, ws, w.owner.id));
  const v = (await c.get(`/api/work/${w.work.id}/runs`)).json as { queue: { approvalId: string; claimedAt: string | null; result: string | null }[] };
  assert.deepEqual(v.queue.map((x) => [x.approvalId, x.claimedAt, x.result]), [[a.id, null, ESTOP_WAIT]]);

  // 풀면 다음 틱에 시작한다 - 대기 이유는 시작 기록으로 덮인다.
  setEstop(w.app, { on: false, by: "person:test" });
  const done = await tickAndSettle(w);
  assert.equal(done.length, 1, "ESTOP 을 풀었는데 시작하지 않았다");
  const after = listQueue(w.app, { workItemId: w.work.id })[0];
  assert.notEqual(after?.claimedAt, null);
  assert.equal(after?.startedRunId, done[0]?.runId);
  assert.notEqual(after?.result, ESTOP_WAIT);
  assert.equal(listAudit(w.app, { subject: a.id }).filter((e) => e.action === "delegate.queue.estop").length, 1);
});

test("ORB-145 queue-estop-25: 모든 대기 줄에 사유·감사·알림 한 번, 해제 틱에 사유 전부 삭제 후 정상 시작", async () => {
  const w = world();
  allowLocal(w);
  const cards: Approval[] = [applyStartCard(w)];
  for (let i = 1; i < 25; i++) {
    const work = createWork(w.app, { projectId: w.project.id, title: `대기 이슈 ${i}` }, `person:${w.owner.id}`);
    cards.push(applyStartCard({ ...w, work }));
  }
  setEstop(w.app, { on: true, by: "person:test" });
  for (let i = 0; i < 4; i++) assert.deepEqual((await startQueued(w.app)).started, []);
  assert.equal(delegateRuns(w).length, 0);
  const queued = listQueue(w.app);
  assert.equal(queued.length, 25);
  for (const q of queued) {
    assert.equal(q.claimedAt, null, q.approvalId);
    assert.equal(q.startedRunId, null, q.approvalId);
    assert.equal(q.result, ESTOP_WAIT, `20건 뒤의 줄에도 대기 이유가 있어야 한다: ${q.approvalId}`);
    assert.equal(listAudit(w.app, { subject: q.approvalId }).filter((e) => e.action === "delegate.queue.estop").length, 1, q.approvalId);
    assert.equal(listNotifications(w.app, { limit: 500 }).filter((n) => n.dedupeKey === `delegate-queue-estop:${q.approvalId}`).length, 1, q.approvalId);
  }
  // 첫 20줄이 바쁜 프로젝트 때문에 그대로 기다려도 21번째 이후의 ESTOP 사유까지 지워져야 한다.
  const busy = startRun(w.app, { kind: "manual", projectId: w.project.id });
  setEstop(w.app, { on: false, by: "person:test" });
  assert.deepEqual((await startQueued(w.app)).started, []);
  assert.ok(listQueue(w.app).every((q) => q.claimedAt === null && q.result === null), "해제 뒤 20건 밖의 줄에 ESTOP 대기 이유가 남았다");
  endRun(w.app, busy.id, { status: "succeeded", outcome: "done" });
  for (let i = 0; i < cards.length; i++) {
    const [done] = await tickAndSettle(w);
    assert.ok(done !== undefined, `해제 뒤 ${i + 1}번째 이슈가 시작하지 않았다`);
    assert.deepEqual([done.status, done.outcome], ["succeeded", "candidate"], String(done.hold));
  }
  const finished = listQueue(w.app);
  assert.ok(finished.every((q) => q.claimedAt !== null && q.startedRunId !== null && q.result === "시작함"));
  assert.equal(new Set(finished.map((q) => q.startedRunId)).size, 25);
  for (const a of cards) assert.equal(listAudit(w.app, { subject: a.id }).filter((e) => e.action === "delegate.queue.estop").length, 1);
});
