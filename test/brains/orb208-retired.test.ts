// ORB-208 덧붙임 1 - 옛 판에서 hermes(더 지원하지 않는 옛 내장 두뇌)를 쓰던 에이전트. 등록부에 줄이 없어 "못 찾음"과 구분되지 않던 것을
// 서버가 에이전트 상세 응답의 brainRetired 로 알린다. 실행·건강검진은 그대로 막힌다(글만 정확해진다).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { brainRetired, retiredBrainName, saveBrain } from "../../src/brains/index.ts";
import { run } from "../../src/core/db.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인", role: "owner" }, "test");
  const p = createProject(app, { name: "가게" }, "test");
  saveBrain(app, { name: "cc", kind: "claude-code", permission: "read-only", options: {} }, "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  /** 에이전트 하나를 만들고 두뇌 이름만 바꾼다(옛 판에서 올라온 줄 흉내 - 저장 검사를 거치지 않는다). */
  const agentWith = (name: string, brain: string) => {
    const a = createAgent(app, { name, projectId: p.id, role: "qa" }, "test");
    run(app.db, "UPDATE agents SET brain = ? WHERE id = ?", brain, a.id);
    return a.id;
  };
  const detail = async (id: string) => {
    const r = await o.get(`/api/agents/${id}`);
    assert.equal(r.status, 200, r.text);
    return r.json as { brainRetired: boolean };
  };
  return { app, agentWith, detail };
}

test("ORB-208-retired retiredBrainName - 옛 내장 이름만 true", () => {
  assert.equal(retiredBrainName("hermes"), true);
  for (const n of ["claude-code", "codex", "orbit", "nope", ""]) assert.equal(retiredBrainName(n), false, n);
});

test("ORB-208-retired 에이전트 상세 brainRetired - 옛 이름을 가리키면 true, 그냥 없는 이름·있는 모델은 false", async () => {
  const w = await world();
  assert.equal((await w.detail(w.agentWith("old-lead", "hermes"))).brainRetired, true);
  assert.equal((await w.detail(w.agentWith("gone-lead", "no-such-brain"))).brainRetired, false, "그냥 없는 이름을 지원 끝남으로 보였다");
  assert.equal((await w.detail(w.agentWith("ok-lead", "cc"))).brainRetired, false, "있는 모델을 지원 끝남으로 보였다");
});

test("ORB-208-retired 같은 이름의 모델 줄이 등록부에 있으면(사람이 새로 만든 프로필) 옛 이름으로 보지 않는다", () => {
  const app = memApp();
  saveBrain(app, { name: "hermes", kind: "claude-code", permission: "read-only", options: {} }, "test");
  assert.equal(brainRetired(app, "hermes"), false);
  assert.equal(brainRetired(memApp(), "hermes"), true);
});
