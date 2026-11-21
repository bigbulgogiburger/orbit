import assert from "node:assert/strict";
import { after, test } from "node:test";
import { readFileSync } from "node:fs";
import { all } from "../../src/core/db.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { getWork, listWork, updateWork } from "../../src/org/work.ts";
import { createCustomer, createSlaPolicy, linkProjectCustomer } from "../../src/sism/customers.ts";
import { getRequest, submitRequest } from "../../src/sism/sla.ts";
import { createSession, getSession, MAX_ASK, MAX_TURNS, saveSession } from "../../src/clarify/store.ts";
import { clarifyDraft, clarifyTurn } from "../../src/clarify/engine.ts";
import { delegationDone } from "../../src/delegate/index.ts";
import { cleanup, client, login, serve } from "./helpers.ts";
import { ask, seen } from "../clarify/helpers.ts";
import { workDraft, workWorld } from "../clarify/work-helpers.ts";
import { STD_TARGETS } from "../sism/helpers.ts";
import { openWorkSession, readSession } from "../../ui/src/lib/clarify.ts";
after(cleanup);

async function world(budget = true) {
  const w = await workWorld({ ...(budget ? {} : { budget: false }), replies: {
    "ANSWER349": workDraft({ title: "주문 장애 수정", kind: "incident", priority: "P2" }, { goal: "주문 복구", scope: "주문 API", done: "주문 성공 테스트", constraints: "기존 결제 유지", priority: "P2" }),
  }, reply: ask("어떤 주문이 실패하나요?", { goal: "주문 복구" }) });
  const policy = createSlaPolicy(w.app, { name: "기본", targets: STD_TARGETS }, "test");
  const customer = createCustomer(w.app, { name: "가상고객-349", slaPolicyId: policy.id }, "test");
  linkProjectCustomer(w.app, w.project.id, customer.id, "test");
  const { item } = submitRequest(w.app, { projectId: w.project.id, title: "주문 실패 원문", body: "고객이 받은 오류 원문", reporter: "가상 요청자", kind: "incident", priority: "P2" }, `person:${w.owner.id}`);
  const ws = await serve(w.app);
  const o = client(ws, await login(w.app, ws, w.owner.id));
  const start = () => o.post("/api/clarify", { purpose: "work", agentId: w.agent.id, workItemId: item.id });
  return { ...w, item, ws, o, start };
}
const sessionOf = (r: { json: unknown }) => (r.json as { session: { id: string; workItemId: string; refinement: { version: number; body: string; title: string } } }).session;
const finalBody = { title: "주문 장애 수정", body: "## 목표\n주문 복구\n\n## 범위\n주문 API\n\n## 완료 기준\n주문 성공 테스트", priority: "P2" };

test("ORB-349 existing request is grilled and saved on the same issue, preserving original, SLA, policy and reporter", async () => {
  const w = await world();
  const before = getRequest(w.app, w.item.id);
  const snapshot = all(w.app.db, "SELECT * FROM sm_requests");
  const mark = seen.length;
  const opened = await w.start();
  assert.equal(opened.status, 200, opened.text);
  const s = sessionOf(opened);
  assert.equal(s.workItemId, w.item.id);
  assert.equal(s.refinement.body, w.item.body);
  assert.match(seen[mark]!.prompt, /고객이 받은 오류 원문/);
  assert.match(seen[mark]!.prompt, /비어 있는 칸만 하나씩/);
  assert.equal(getWork(w.app, w.item.id).respondedAt, null, "starting Grilling is not an SLA response");
  const answered = await w.o.post(`/api/clarify/${s.id}/turn`, { text: "ANSWER349" });
  assert.equal(answered.status, 200, answered.text);
  const draft = getSession(w.app, s.id).draft!;
  assert.match("body" in draft ? draft.body : "", /## 목표\n주문 복구[\s\S]*## 완료 기준\n주문 성공 테스트/);
  const saved = await w.o.post(`/api/clarify/${s.id}/apply`, { ...finalBody, version: w.item.version });
  assert.equal(saved.status, 200, saved.text);
  assert.equal(listWork(w.app).length, 1);
  const updated = getWork(w.app, w.item.id);
  assert.equal(updated.body, finalBody.body);
  for (const k of ["slaRespondBy", "slaResolveBy", "customerId", "createdBy", "respondedAt", "resolvedAt", "kind", "source"] as const) assert.equal(updated[k], w.item[k], k);
  assert.deepEqual(all(w.app.db, "SELECT * FROM sm_requests"), snapshot);
  assert.equal(getRequest(w.app, w.item.id).reporter, before.reporter);
  assert.equal(getSession(w.app, s.id).refinement?.body, w.item.body);
  assert.equal(getSession(w.app, s.id).status, "saved");
  assert.equal((saved.json as { session: { busy: unknown } }).session.busy, null);
  assert.equal((await w.o.post(`/api/clarify/${s.id}/apply`, { ...finalBody, version: updated.version })).status, 409);
  assert.equal((await w.o.post(`/api/clarify/${s.id}/commit`, { ...finalBody, kind: "incident" })).status, 409, "existing request cannot create a duplicate");
  const builder = createAgent(w.app, { name: "refined-builder349", role: "builder", projectId: w.project.id, brain: "reader" }, "test");
  const delegated = await w.o.post(`/api/work/${w.item.id}/delegate`, { version: updated.version, agentId: builder.id });
  assert.equal(delegated.status, 200, delegated.text);
  const run = delegated.json as { status: string; runId: string };
  assert.equal(run.status, "running", delegated.text);
  assert.equal((w.app.db.prepare("SELECT agent_id FROM runs WHERE id = ?").get(run.runId) as { agent_id: string }).agent_id, builder.id);
  await delegationDone(run.runId);
});

test("ORB-349 request sessions are isolated from new-work chats and duplicate starts are rejected", async () => {
  const w = await world();
  const fresh = await w.o.post("/api/clarify", { purpose: "work", agentId: w.agent.id, text: "별개 새 이슈" });
  assert.equal(fresh.status, 200, fresh.text);
  const first = await w.start();
  assert.equal(first.status, 200, first.text);
  assert.equal((await w.start()).status, 409);
  const next = submitRequest(w.app, { projectId: w.project.id, title: "다른 요청", kind: "inquiry", priority: "P3" }, "test").item;
  assert.equal((await w.o.post("/api/clarify", { purpose: "work", agentId: w.agent.id, workItemId: next.id })).status, 200);
  assert.notEqual(sessionOf(first).id, sessionOf(fresh).id);
});

test("ORB-349 fifty newer refinement sessions cannot hide an open agent chat or prevent continuing it", async () => {
  const w = await world();
  let time = Date.now(); // 로그인 세션과 같은 시계에서 출발(고정 날짜면 그 날 뒤에 세션이 깨짐)
  w.app.now = () => new Date(time);
  const opened = await w.o.post("/api/clarify", { purpose: "work", agentId: w.agent.id, text: "새 이슈 대화" });
  assert.equal(opened.status, 200, opened.text);
  const ordinary = sessionOf(opened);
  for (let i = 0; i < 50; i++) {
    time += 1000;
    const item = submitRequest(w.app, { projectId: w.project.id, title: `요청 ${i}`, kind: "inquiry", priority: "P3" }, "test").item;
    createSession(w.app, { purpose: "work", projectId: w.project.id, agentId: w.agent.id, brain: "reader", workItemId: item.id,
      refinement: { version: item.version, title: item.title, body: item.body, kind: item.kind, priority: item.priority } }, w.owner.id);
  }
  const response = await w.o.get(`/api/clarify?purpose=work&agentId=${w.agent.id}&refinement=0`);
  assert.equal(response.status, 200, response.text);
  assert.deepEqual((response.json as { sessions: { id: string }[] }).sessions.map(s => s.id), [ordinary.id]);
  assert.equal((response.json as { canChat: boolean }).canChat, true);
  const sessions = (response.json as { sessions: unknown[] }).sessions.map(readSession).filter(s => s !== null);
  assert.equal(openWorkSession(sessions)?.id, ordinary.id);
  const reply = await w.o.post(`/api/clarify/${ordinary.id}/turn`, { text: "이어서 답해요" });
  assert.equal(reply.status, 200, reply.text);
  assert.equal(sessionOf(reply).id, ordinary.id);
  assert.equal((await w.o.post("/api/clarify", { purpose: "work", agentId: w.agent.id, text: "중복 시작" })).status, 409);
  const refined = await w.o.get(`/api/clarify?purpose=work&agentId=${w.agent.id}&refinement=1`);
  assert.equal((refined.json as { sessions: unknown[] }).sessions.length, 50);
  time += 1000;
  const saved = createSession(w.app, { purpose: "work", projectId: w.project.id, agentId: w.agent.id, brain: "reader", workItemId: w.item.id }, w.owner.id);
  saved.status = "saved";
  assert.equal(saveSession(w.app, saved, null), true);
  const history = await w.o.get(`/api/clarify?purpose=work&agentId=${w.agent.id}&refinement=0`);
  assert.deepEqual((history.json as { sessions: { id: string }[] }).sessions.map(s => s.id), [saved.id, ordinary.id], "saved new-work chats with a linked issue remain ordinary chats");
  assert.equal((await w.o.get(`/api/clarify?purpose=work&agentId=${w.agent.id}&refinement=unknown`)).status, 400);
  const agentPage = readFileSync(new URL("../../ui/src/pages/org.tsx", import.meta.url), "utf8");
  assert.match(agentPage, /const chatList = useApi[^\n]*agentId=\$\{enc\(id\)\}&refinement=0/);
  assert.match(agentPage, /<AgentWorkChat key=\{a\.id\} agentId=\{a\.id\} list=\{chatList\} \/>/);
});

test("ORB-349 rejects unauthorized start, reply and save; agent must belong to the request project", async () => {
  const w = await world();
  const viewer = addPerson(w.app, { name: "보는 이", role: "viewer" }, "test");
  const v = client(w.ws, await login(w.app, w.ws, viewer.id));
  assert.equal((await v.post("/api/clarify", { purpose: "work", agentId: w.agent.id, workItemId: w.item.id })).status, 403);
  const p = createProject(w.app, { name: "다른 프로젝트" }, "test");
  const other = createAgent(w.app, { name: "other349", projectId: p.id, role: "builder", brain: "reader" }, "test");
  assert.equal((await w.o.post("/api/clarify", { purpose: "work", agentId: other.id, workItemId: w.item.id })).status, 403);
  const s = sessionOf(await w.start());
  assert.equal((await v.post(`/api/clarify/${s.id}/turn`, { text: "ANSWER349" })).status, 403);
  assert.equal((await v.post(`/api/clarify/${s.id}/apply`, { ...finalBody, version: 1 })).status, 403);
  assert.equal(getWork(w.app, w.item.id).version, 1);
});

test("ORB-349 save rejects stale issue versions and fields that could change SLA or customer", async () => {
  const w = await world();
  const s = sessionOf(await w.start());
  assert.equal((await w.o.post(`/api/clarify/${s.id}/apply`, { ...finalBody, version: 1 })).status, 409, "draft required");
  await w.o.post(`/api/clarify/${s.id}/turn`, { text: "ANSWER349" });
  for (const extra of [{ slaRespondBy: null }, { customerId: null }, { reporter: "변조" }, { kind: "task" }]) {
    assert.equal((await w.o.post(`/api/clarify/${s.id}/apply`, { ...finalBody, version: 1, ...extra })).status, 400);
  }
  updateWork(w.app, w.item.id, 1, { body: "다른 사람이 수정한 내용" }, "test");
  assert.equal((await w.o.post(`/api/clarify/${s.id}/apply`, { ...finalBody, version: 1 })).status, 409);
  assert.equal((await w.o.post(`/api/clarify/${s.id}/apply`, { ...finalBody, version: 2 })).status, 409, "cannot bypass the original version");
  assert.equal(getWork(w.app, w.item.id).body, "다른 사람이 수정한 내용");
  assert.equal(getSession(w.app, s.id).status, "drafted");
});

test("ORB-349 preserves 20-question and 40-turn caps for existing requests", async () => {
  const w = await world();
  const s = sessionOf(await w.start());
  const state = getSession(w.app, s.id);
  state.asked = MAX_ASK;
  assert.equal(saveSession(w.app, state, null), true);
  await clarifyTurn(w.app, s.id, "상한 뒤 정리", w.actor);
  assert.equal(getSession(w.app, s.id).asked, MAX_ASK);
  assert.equal(getSession(w.app, s.id).status, "drafted");
  const again = getSession(w.app, s.id);
  again.status = "open";
  again.turns = MAX_TURNS;
  saveSession(w.app, again, null);
  const calls = seen.length;
  await assert.rejects(clarifyTurn(w.app, s.id, "초과", w.actor), /모델 턴/);
  await clarifyDraft(w.app, s.id, w.actor);
  assert.equal(seen.length, calls);
});

test("ORB-349 refined request can target a builder and budget hold remains enforced", async () => {
  const w = await world(false);
  const builder = createAgent(w.app, { name: "builder349", role: "builder", projectId: w.project.id, brain: "reader" }, "test");
  const r = await w.o.post(`/api/work/${w.item.id}/delegate`, { version: 1, agentId: builder.id });
  assert.equal(r.status, 200, r.text);
  const result = r.json as { status: string; runId: string; hold: string };
  assert.equal(result.status, "held");
  assert.match(result.hold, /BUDGET_UNSET/);
  assert.equal((w.app.db.prepare("SELECT agent_id FROM runs WHERE id = ?").get(result.runId) as { agent_id: string }).agent_id, builder.id);
  assert.equal(getWork(w.app, w.item.id).status, "todo");
  await delegationDone(result.runId);
});

test("ORB-349 UI offers Grilling on existing requests and builder selection with frozen target", () => {
  const work = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
  const chat = readFileSync(new URL("../../ui/src/components/work-chat.tsx", import.meta.url), "utf8");
  assert.match(work, /<ExistingWorkChat/);
  assert.match(work, /aria-label="위임할 에이전트"/);
  assert.match(work, /agentId: agent\?\.id/);
  assert.match(work, /agentId: f.agentId/);
  assert.match(chat, /Grilling으로 정리/);
  assert.match(chat, /workItemId: work.id/);
  assert.match(chat, /\/apply/);
});
