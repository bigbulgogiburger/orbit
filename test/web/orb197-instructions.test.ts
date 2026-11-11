// ORB-197 R1b — 에이전트 상세의 지침 고치기가 부르는 서버 길(PATCH /api/agents/:id {instructions, version})을 실제 서버로 확인한다.
// 화면은 code === "CONFLICT" 만 "새로 읽기" 로 다루므로, 낡은 판이 정말 409 CONFLICT 로 오는지가 중요하다(HOLD 도 409).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import type { Agent } from "../../src/org/agents.ts";
import { getAgent } from "../../src/org/agents.ts";
import { type Project, addPerson } from "../../src/org/projects.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const alice = addPerson(app, { name: "앨리스", role: "approver" }, "test"); // 알파 프로젝트 owner
  const carol = addPerson(app, { name: "캐럴", role: "approver" }, "test"); // 알파 approver
  const dave = addPerson(app, { name: "데이브", role: "approver" }, "test"); // 베타 프로젝트 owner
  const viewer = addPerson(app, { name: "보기만", role: "viewer" }, "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const alpha = (await o.post("/api/projects", { name: "알파" })).json as Project;
  const beta = (await o.post("/api/projects", { name: "베타" })).json as Project;
  assert.equal((await o.put(`/api/projects/${alpha.id}/members/${alice.id}`, { role: "owner" })).status, 200);
  assert.equal((await o.put(`/api/projects/${alpha.id}/members/${carol.id}`, { role: "approver" })).status, 200);
  assert.equal((await o.put(`/api/projects/${beta.id}/members/${dave.id}`, { role: "owner" })).status, 200);
  const made = await o.post("/api/agents", { name: "alpha-lead", projectId: alpha.id, instructions: "## 할 일\n처음" });
  assert.equal(made.status, 200, made.text);
  const agent = made.json as Agent;
  const as = async (id: string) => client(ws, await login(app, ws, id));
  return { app, agent, a: await as(alice.id), c: await as(carol.id), d: await as(dave.id), v: await as(viewer.id) };
}
const errCode = (r: { json: unknown }) => (r.json as { error?: { code?: string } } | undefined)?.error?.code;

test("ORB-197-R1b 지침 저장 — 프로젝트 owner 가 {instructions, version} 으로 바꾸면 저장되고 판이 오른다, 다른 칸은 그대로", async () => {
  const w = await world();
  const before = getAgent(w.app, w.agent.id);
  const r = await w.a.patch(`/api/agents/${w.agent.id}`, { instructions: "## 할 일\n고친 지침", version: before.version });
  assert.equal(r.status, 200, r.text);
  const after1 = getAgent(w.app, w.agent.id);
  assert.equal(after1.instructions, "## 할 일\n고친 지침");
  assert.equal(after1.version, before.version + 1);
  for (const k of ["brain", "autoPickup", "autoStart", "heartbeatSec", "reportsTo", "title"] as const) assert.deepEqual(after1[k], before[k], k);
});

test("ORB-197-R1b 낡은 판(version)은 409 이고 code 가 CONFLICT — 지침은 그대로", async () => {
  const w = await world();
  const v = getAgent(w.app, w.agent.id).version;
  assert.equal((await w.a.patch(`/api/agents/${w.agent.id}`, { instructions: "먼저", version: v })).status, 200);
  const stale = await w.a.patch(`/api/agents/${w.agent.id}`, { instructions: "늦게", version: v });
  assert.equal(stale.status, 409);
  assert.equal(errCode(stale), "CONFLICT", "낡은 판이 CONFLICT 가 아니다 — 화면이 '새로 읽기'를 못 보인다");
  assert.equal(getAgent(w.app, w.agent.id).instructions, "먼저");
});

test("ORB-197-R1b 지침 8001자는 400, 8000자는 저장", async () => {
  const w = await world();
  const v = getAgent(w.app, w.agent.id).version;
  const long = await w.a.patch(`/api/agents/${w.agent.id}`, { instructions: "가".repeat(8001), version: v });
  assert.equal(long.status, 400, long.text);
  assert.equal(getAgent(w.app, w.agent.id).instructions, "## 할 일\n처음");
  assert.equal((await w.a.patch(`/api/agents/${w.agent.id}`, { instructions: "가".repeat(8000), version: v })).status, 200);
});

test("ORB-197-R1b approver·viewer·다른 프로젝트 owner 는 지침을 못 바꾼다(403) — 지침·판 그대로", async () => {
  const w = await world();
  const v = getAgent(w.app, w.agent.id).version;
  for (const [who, cl] of [["approver", w.c], ["viewer", w.v], ["다른 프로젝트 owner", w.d]] as const) {
    const r = await cl.patch(`/api/agents/${w.agent.id}`, { instructions: `${who} 가 고침`, version: v });
    assert.equal(r.status, 403, `${who}: ${r.status}`);
  }
  const now = getAgent(w.app, w.agent.id);
  assert.equal(now.instructions, "## 할 일\n처음");
  assert.equal(now.version, v);
});
