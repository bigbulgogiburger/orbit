import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { getAgent, listAgents, type Agent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: "리뷰 이름 확인" }, "test");
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const create = (name: string, reviewBrain: unknown) => api.post("/api/agents", { name, role: "builder", projectId: project.id, reviewBrain });
  const profiles = () => writeFileSync(join(app.home, "agents.json"), JSON.stringify({ schemaVersion: 0, agents: { custom: { cli: "custom-review", argv: [] } } }));
  return { app, api, create, profiles };
}

test("ORB-154 create rejects unknown review profile without creating an agent", async () => {
  const w = await world();
  const r = await w.create("new-builder", "claude-review");
  assert.equal(r.status, 400, r.text);
  assert.match(r.text, /BAD_INPUT/);
  assert.match(r.text, /모르는 리뷰 프로필: claude-review - 내장 codex·claude 또는 agents.json 에 적은 이름/);
  assert.equal(listAgents(w.app).length, 0);
});

test("ORB-154 update rejects unknown review profile and preserves stored value and version", async () => {
  const w = await world();
  const created = await w.create("new-builder", "codex");
  assert.equal(created.status, 200, created.text);
  const a = created.json as Agent;
  const r = await w.api.patch(`/api/agents/${a.id}`, { version: a.version, reviewBrain: "missing-review" });
  assert.equal(r.status, 400, r.text);
  assert.match(r.text, /모르는 리뷰 프로필: missing-review/);
  assert.deepEqual(getAgent(w.app, a.id), a);
});

test("ORB-154 builtins and home agents.json profiles are accepted on create and update", async () => {
  const w = await world();
  w.profiles();
  for (const [index, reviewBrain] of ["codex", "claude", "custom"].entries()) {
    const r = await w.create(`builder-${index}`, reviewBrain);
    assert.equal(r.status, 200, r.text);
    const a = r.json as Agent;
    assert.equal(a.reviewBrain, reviewBrain);
    const updated = await w.api.patch(`/api/agents/${a.id}`, { version: a.version, reviewBrain: "custom" });
    assert.equal(updated.status, 200, updated.text);
    assert.equal((updated.json as Agent).reviewBrain, "custom");
  }
});

test("ORB-154 empty and null skip unreadable profiles on create and update", async () => {
  const w = await world();
  // A directory at the file path makes readFileSync fail if this path is read at all.
  mkdirSync(join(w.app.home, "agents.json"));
  for (const [index, reviewBrain] of ["", null].entries()) {
    const r = await w.create(`builder-${index}`, reviewBrain);
    assert.equal(r.status, 200, r.text);
    const a = r.json as Agent;
    assert.equal(a.reviewBrain, null);
    const updated = await w.api.patch(`/api/agents/${a.id}`, { version: a.version, reviewBrain });
    assert.equal(updated.status, 200, updated.text);
    assert.equal((updated.json as Agent).reviewBrain, null);
  }
});

test("ORB-154 corrupt profiles fail closed without exposing file contents", async () => {
  const w = await world();
  const r = await w.create("known-builder", "claude");
  assert.equal(r.status, 200, r.text);
  const a = r.json as Agent;
  const marker = "FAKE_PRIVATE_PROFILE_CONTENT";
  writeFileSync(join(w.app.home, "agents.json"), `{"${marker}":`);
  for (const response of [await w.create("new-builder", "codex"), await w.api.patch(`/api/agents/${a.id}`, { version: a.version, reviewBrain: "codex" })]) { // 이름을 바꾸는 수정이라 확인한다
    assert.equal(response.status, 400, response.text);
    assert.match(response.text, /BAD_INPUT/);
    assert.match(response.text, /agents.json/);
    assert.doesNotMatch(response.text, new RegExp(marker));
  }
  assert.deepEqual(getAgent(w.app, a.id), a);
  assert.equal(listAgents(w.app).length, 1);
});

test("ORB-154 removed profile does not block other edits, re-setting another unknown name is rejected, and it can be cleared", async () => {
  const w = await world();
  w.profiles();
  const r = await w.create("custom-builder", "custom");
  assert.equal(r.status, 200, r.text);
  const a = r.json as Agent;
  writeFileSync(join(w.app.home, "agents.json"), JSON.stringify({ schemaVersion: 0, agents: { another: { cli: "another-review" } } }));
  // 리뷰 이름을 건드리지 않는 수정(자동 집기 끄기 등)은 사라진 프로필 때문에 막히지 않는다 - 저장된 이름은 그대로 남는다.
  const other = await w.api.patch(`/api/agents/${a.id}`, { version: a.version, title: "다른 설정만 수정", autoPickup: false });
  assert.equal(other.status, 200, other.text);
  const b = other.json as Agent;
  assert.equal(b.title, "다른 설정만 수정");
  assert.equal(b.autoPickup, false);
  assert.equal(b.reviewBrain, "custom");
  // 화면 편집처럼 같은 이름을 그대로 다시 보내는 것도 바꾸는 것이 아니다.
  const same = await w.api.patch(`/api/agents/${a.id}`, { version: b.version, reviewBrain: "custom", heartbeatSec: 600 });
  assert.equal(same.status, 200, same.text);
  const c = same.json as Agent;
  assert.equal(c.reviewBrain, "custom");
  // 다른 모르는 이름으로 바꾸는 것은 거절하고 아무것도 바꾸지 않는다.
  const blocked = await w.api.patch(`/api/agents/${a.id}`, { version: c.version, reviewBrain: "missing-review" });
  assert.equal(blocked.status, 400, blocked.text);
  assert.match(blocked.text, /모르는 리뷰 프로필: missing-review/);
  assert.deepEqual(getAgent(w.app, a.id), c);
  const cleared = await w.api.patch(`/api/agents/${a.id}`, { version: c.version, reviewBrain: null });
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal((cleared.json as Agent).reviewBrain, null);
});

test("ORB-154 presence API reflects removed restored and corrupt profiles without changing storage", async () => {
  const w = await world();
  w.profiles();
  const created = await w.create("custom-builder", "custom");
  assert.equal(created.status, 200, created.text);
  const a = created.json as Agent;
  const read = async (known: boolean) => {
    const response = await w.api.get(`/api/agents/${a.id}`);
    assert.equal(response.status, 200, response.text);
    assert.equal((response.json as { reviewBrainKnown: boolean }).reviewBrainKnown, known);
    assert.deepEqual((response.json as { agent: Agent }).agent, a);
    assert.deepEqual(getAgent(w.app, a.id), a);
    return response;
  };
  await read(true);
  writeFileSync(join(w.app.home, "agents.json"), JSON.stringify({ schemaVersion: 0, agents: { another: { cli: "reviewer" } } }));
  await read(false);
  w.profiles();
  await read(true);
  writeFileSync(join(w.app.home, "agents.json"), '{"FAKE_PRIVATE_CONTENT":');
  assert.doesNotMatch((await read(false)).text, /FAKE_PRIVATE_CONTENT/);
});

test("ORB-154 presence API skips unreadable profile file for an agent without review", async () => {
  const w = await world();
  const created = await w.create("plain-builder", null);
  assert.equal(created.status, 200, created.text);
  mkdirSync(join(w.app.home, "agents.json"));
  const response = await w.api.get(`/api/agents/${(created.json as Agent).id}`);
  assert.equal(response.status, 200, response.text);
  assert.equal((response.json as { reviewBrainKnown: null }).reviewBrainKnown, null);
});
