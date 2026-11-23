import assert from "node:assert/strict";
import { after, test } from "node:test";
import { one } from "../../src/core/db.ts";
import { secretRef } from "../../src/observe/secrets.ts";
import type { Source } from "../../src/observe/types.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { createMemoryVault, type Vault } from "../../src/vault/index.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);

const password = "Orb412FixturePassword";
const target = { host: "example.invalid", port: 22, user: "operator", auth: { kind: "password" } };

async function world(vault: Vault = createMemoryVault()) {
  const app = memApp({ vault });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const agent = createAgent(app, { name: "monitor", role: "ops", projectId: project.id }, "test");
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const create = (user: string) => api.post("/api/observe/sources", {
    name: "fixture", projectId: project.id, agentId: agent.id,
    connection: { kind: "ssh", target: { ...target, user }, log: { kind: "journalctl", service: "app", since: new Date().toISOString() } },
  });
  return { app, api, create };
}

test("ORB-412 rejects an SSH username equal to the same source password when editing", async () => {
  const w = await world();
  const created = await w.create(target.user);
  assert.equal(created.status, 200, created.text);
  const path = `/api/observe/sources/${(created.json as Source).id}`;
  assert.equal((await w.api.put(`${path}/secret`, { field: "password", value: password })).status, 200);
  const response = await w.api.patch(path, { target: { ...target, user: password } });
  assert.equal(response.status, 400);
  assert.match(response.text, /시크릿 저장소/);
  assert.ok(!response.text.includes(password));
  const stored = one<{ data: string }>(w.app.db, "SELECT data FROM observe_sources")!.data;
  assert.ok(!stored.includes(password));
  const list = await w.api.get("/api/observe/sources");
  assert.equal(list.status, 200);
  assert.ok(!list.text.includes(password));
  assert.equal((await w.api.patch(path, { target: { ...target, user: "newoperator" } })).status, 200);
});

test("ORB-412 checks the password ref for the generated source ID before creating", async () => {
  const vault = createMemoryVault();
  let lookedUp: string | undefined;
  const w = await world({ ...vault, get: async ref => { lookedUp = ref; return password; } });
  const response = await w.create(password);
  assert.equal(response.status, 400);
  assert.match(response.text, /시크릿 저장소/);
  assert.ok(!response.text.includes(password));
  assert.match(lookedUp ?? "", /^observe\/obs-[a-z0-9-]+\/password$/);
  assert.equal(one(w.app.db, "SELECT 1 FROM observe_sources"), undefined);
});

test("ORB-412 rejects later SSH password registration with field guidance and keeps the vault unchanged", async () => {
  const vault = createMemoryVault();
  const w = await world(vault);
  const created = await w.create(password);
  assert.equal(created.status, 200, created.text);
  const { id } = created.json as Source;
  const path = `/api/observe/sources/${id}/secret`;
  assert.equal((await w.api.put(path, { field: "password", value: "another-fixture" })).status, 200);
  const response = await w.api.put(path, { field: "password", value: password });
  assert.equal(response.status, 400);
  assert.match(response.text, /사용자 이름.*시크릿 저장소/);
  assert.ok(!response.text.includes(password));
  assert.equal(await vault.get(secretRef(id, "password")), "another-fixture");
});
