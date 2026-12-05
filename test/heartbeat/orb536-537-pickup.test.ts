// ORB-536 · ORB-537 - 이슈 상세 「담당」 아래 서버 글(pickupStatus).
// R06(#536-6): 가져가서 낸 카드가 끝났을 때 글이 '시작 카드' 다('착수' 없음).
// R15(#537-5): 이슈를 맡은 직속 에이전트가 쉬면(멈춤 · 막힘 · 은퇴) '다음 정기 확인 때 가져가요'(by 가 있음)를 약속하지 않고 쉬는 이유를 말한다 -
// 실제 일꾼(start-card 의 canWork)이 그 담당을 건너뛰는 것과 같은 판정. 리드가 쉬는 기존 글 · 담당이 다시 일하면 예전 약속은 그대로.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { issueApproval, listApprovals, registerApprovalKind, sweepExpired } from "../../src/approvals/approvals.ts";
import { APPROVALS_LIST_LIMIT } from "../../ui/src/lib/pickup.ts";
import { reconcile } from "../../src/heartbeat/index.ts";
import { pickupStatus } from "../../src/heartbeat/pickup-scope.ts";
import { createAgent, holdAgent, releaseAgent, setAgentStatus } from "../../src/org/agents.ts";
import { createWork, getWork } from "../../src/org/work.ts";
import { cleanup, client, clock, login, serve } from "../web/helpers.ts";
import { world } from "./helpers.ts";

after(cleanup);

/** 리드(스스로 가져오기 켬) + 리드 직속 ops 가 담당인 이슈(UAT49 #537-5 와 같은 꼴). */
function setup() {
  const w = world({ agent: { autoPickup: true, brain: "fake" } });
  const ops = createAgent(w.app, { name: "ops-watch", projectId: w.project.id, role: "ops", reportsTo: w.lead.id, brain: "fake" }, "test");
  const item = createWork(w.app, { projectId: w.project.id, title: "모니터링: 500 에러", assigneeAgentId: ops.id }, "observe");
  return { w, ops, item };
}

test("R06- 가져가서 낸 시작 카드가 만료로 끝나면 담당 칸 글이 '시작 카드가 시작 없이 끝났어요' 이고 '착수' 가 없다", async () => {
  const c = clock();
  const w = world({ now: c.now, agent: { autoPickup: true, brain: "fake" } });
  const item = createWork(w.app, { projectId: w.project.id, title: "주문 화면 안 열림" }, "test");
  await reconcile(w.app);
  const [card] = listApprovals(w.app, { kind: "delegate-start", status: ["open"] });
  assert.equal(card?.subjectKey, item.id, "시작 카드가 나오지 않았다");
  c.set(new Date(Date.parse(card!.expiresAt!) + 1000));
  assert.equal(sweepExpired(w.app), 1);
  const s = pickupStatus(w.app, getWork(w.app, item.id));
  assert.equal(s?.by, null);
  assert.match(s?.why ?? "", /가져가서 낸 시작 카드가 시작 없이 끝났어요\. 만료나 거절, 보류로 끝나서/);
  assert.doesNotMatch(s?.why ?? "", /착수/, "옛 낱말 '착수' 가 담당 칸 글에 남았다");
});

test("R15- 이슈를 맡은 직속 에이전트가 멈춰 있으면 '가져가요' 를 약속하지 않고 쉬는 이유를 말한다 - 다시 시작하면 예전 약속", () => {
  const { w, ops, item } = setup();
  assert.deepEqual(pickupStatus(w.app, getWork(w.app, item.id)), { by: w.lead.id, why: null }, "fixture: 쉬기 전에는 리드가 가져간다");
  setAgentStatus(w.app, ops.id, "paused", "test");
  const s = pickupStatus(w.app, getWork(w.app, item.id));
  assert.equal(s?.by, null, "담당이 멈췄는데 '다음 정기 확인 때 가져가요'(by 있음)를 약속한다");
  assert.equal(s?.why, "이 이슈를 맡은 에이전트 ops-watch가 멈춰 있어요. 다시 시작하면 가져가요");
  assert.doesNotMatch(s?.why ?? "", /착수|\(이\)|이\(가\)/);
  assert.ok(!(s?.why ?? "").includes(String.fromCharCode(0x2014)), "긴 줄표가 서버 글에 섞였다");
  setAgentStatus(w.app, ops.id, "active", "test");
  assert.deepEqual(pickupStatus(w.app, getWork(w.app, item.id)), { by: w.lead.id, why: null }, "담당이 다시 일하는데 약속이 돌아오지 않는다");
});

test("R15- 이슈를 맡은 직속 에이전트가 막혀 있으면(holds) 막힘을 말하고 막힘 코드 원문은 글에 넣지 않는다 · 은퇴면 담당을 바꾸라고 말한다", () => {
  const { w, ops, item } = setup();
  holdAgent(w.app, ops.id, "r15-budget-hold", "test");
  const held = pickupStatus(w.app, getWork(w.app, item.id));
  assert.equal(held?.by, null);
  assert.match(held?.why ?? "", /^이 이슈를 맡은 에이전트 ops-watch가 막혀 있어요\. 막힘이 풀리면 가져가요$/);
  assert.doesNotMatch(held?.why ?? "", /r15-budget-hold/, "막힘 코드 원문이 문장에 섞였다");
  releaseAgent(w.app, ops.id, "r15-budget-hold", "test");
  assert.deepEqual(pickupStatus(w.app, getWork(w.app, item.id)), { by: w.lead.id, why: null });
  setAgentStatus(w.app, ops.id, "retired", "test");
  const retired = pickupStatus(w.app, getWork(w.app, item.id));
  assert.equal(retired?.by, null);
  assert.match(retired?.why ?? "", /ops-watch가 은퇴했어요\. 이슈의 담당을 바꾸면 가져가요/);
});

test("R15- 리드가 직접 일하는 이슈(담당 없음)는 기존 판정 그대로 - 리드가 쉬면 기존 글, 직속이 쉬어도 담당 없는 이슈는 리드가 가져간다", () => {
  const { w, ops } = setup();
  const own = createWork(w.app, { projectId: w.project.id, title: "담당 없는 이슈" }, "test");
  setAgentStatus(w.app, ops.id, "paused", "test");
  assert.equal(pickupStatus(w.app, getWork(w.app, own.id))?.by, w.lead.id, "다른 에이전트가 쉰다고 리드가 직접 할 이슈까지 막았다");
  setAgentStatus(w.app, w.lead.id, "paused", "test");
  assert.deepEqual(pickupStatus(w.app, getWork(w.app, own.id)), { by: null, why: `이 프로젝트의 담당 에이전트(${w.lead.name})가 지금 쉬는 중이에요` }, "기존 리드 쉼 글이 바뀌었다");
});

test("R15- API: GET /api/work/:id 의 pickup 이 담당이 쉬는 동안 by 없이 이유를 싣는다(화면 담당 칸은 이 값을 그대로 그린다)", async () => {
  const { w, ops, item } = setup();
  setAgentStatus(w.app, ops.id, "paused", "test");
  const ws = await serve(w.app);
  const c = client(ws, await login(w.app, ws, w.owner.id));
  const wk = (await c.get(`/api/work/${item.id}`)).json as { pickup?: { by: string | null; why: string | null } };
  assert.equal(wk.pickup?.by, null, "API 가 쉬는 담당 이슈를 '리드가 가져감'으로 싣는다");
  assert.match(wk.pickup?.why ?? "", /ops-watch가 멈춰 있어요\. 다시 시작하면 가져가요/);
});

test("R15- 이미 낸 시작 카드가 끝난 이슈는 담당이 멈춰도 '다시 시작하면 가져가요' 를 약속하지 않는다 - 다시 내지 않는다는 이유가 먼저", async () => {
  const c = clock();
  const w = world({ now: c.now, agent: { autoPickup: true, brain: "fake" } });
  const ops = createAgent(w.app, { name: "ops-watch", projectId: w.project.id, role: "ops", reportsTo: w.lead.id, brain: "fake" }, "test");
  const item = createWork(w.app, { projectId: w.project.id, title: "모니터링: 500 에러", assigneeAgentId: ops.id }, "observe");
  await reconcile(w.app);
  const [card] = listApprovals(w.app, { kind: "delegate-start", status: ["open"] });
  assert.equal(card?.subjectKey, item.id, "시작 카드가 나오지 않았다");
  c.set(new Date(Date.parse(card!.expiresAt!) + 1000));
  assert.equal(sweepExpired(w.app), 1);
  setAgentStatus(w.app, ops.id, "paused", "test");
  const s = pickupStatus(w.app, getWork(w.app, item.id));
  assert.equal(s?.by, null);
  assert.match(s?.why ?? "", /가져가서 낸 시작 카드가 시작 없이 끝났어요/);
  assert.doesNotMatch(s?.why ?? "", /다시 시작하면 가져가요/, "다시 시작해도 가져가지 않는 이슈에 재개 약속을 한다");
});

test("R15- 앞 이슈를 기다리는데 담당도 쉬면 '그 이슈가 끝나면 가져가요' 를 약속하지 않고 두 사실을 말한다 - 담당이 다시 일하면 기다림 약속 그대로", () => {
  const { w, ops } = setup();
  const first = createWork(w.app, { projectId: w.project.id, title: "앞 일" }, "test");
  const later = createWork(w.app, { projectId: w.project.id, title: "뒤 일", assigneeAgentId: ops.id, dependsOn: [first.id] }, "observe");
  const waiting = pickupStatus(w.app, getWork(w.app, later.id));
  assert.match(waiting?.why ?? "", /그 이슈가 끝나면 가져가요$/, "fixture: 담당이 일하면 기다림 약속");
  setAgentStatus(w.app, ops.id, "paused", "test");
  const both = pickupStatus(w.app, getWork(w.app, later.id));
  assert.equal(both?.by, null);
  assert.doesNotMatch(both?.why ?? "", /가져가요/, "앞 이슈와 쉬는 담당이 겹쳤는데 가져간다고 약속한다");
  assert.match(both?.why ?? "", /ops-watch가 멈춰 있어요$/);
  assert.ok((both?.why ?? "").startsWith((waiting?.why ?? "").replace(/\. 그 이슈가 끝나면 가져가요$/, "")), "기다림 이유가 빠졌다");
});

registerApprovalKind("orb537-cap", { label: "상한 시험", apply: () => null });
test("R19- 화면이 읽는 /api/approvals?status=open&status=answered 는 화면 상한(APPROVALS_LIST_LIMIT)에서 잘린다 - 화면의 잘렸을 수 있음 판정과 서버가 같은 수", async () => {
  const w = world({ agent: { autoPickup: true, brain: "fake" } });
  for (let i = 0; i <= APPROVALS_LIST_LIMIT; i++) issueApproval(w.app, { kind: "orb537-cap", subjectKey: `cap-${i}`, projectId: w.project.id, title: `t${i}`, body: "b", createdBy: "test" });
  const ws = await serve(w.app);
  const c = client(ws, await login(w.app, ws, w.owner.id));
  const listed = (await c.get("/api/approvals?status=open&status=answered")).json as { approvals: unknown[] };
  assert.equal(listed.approvals.length, APPROVALS_LIST_LIMIT, "서버가 화면 상한과 다른 수에서 목록을 자른다");
});
