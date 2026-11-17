import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { createAgent, holdAgent, setAgentStatus } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { getWork } from "../../src/org/work.ts";
import { addSource } from "../../src/observe/store.ts";
import { collect, routeAgent } from "../../src/observe/group.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);
function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "monitoring" }, "test");
  const agent = createAgent(app, { name: "monitor", role: "ops", projectId: project.id }, "test");
  return { app, owner, project, agent };
}
test("ORB-344 source owner receives new incident without a lead; existing unassigned incidents stay unchanged", async () => {
  const w = world();
  const s = await addSource(w.app, { projectId: w.project.id, agentId: w.agent.id, name: "source",
    connection: { kind: "ssh", target: { alias: "server" }, log: { kind: "tail", path: "/var/log/app.log", lines: 10 } } }, w.owner.id);
  const piece = { fingerprint: "a", eventKey: "1", message: "ERROR example", snippet: "ERROR example" };
  const inc = collect(w.app, s, piece, w.app.now().toISOString()).incident;
  assert.equal(getWork(w.app, inc.workItemId).assigneeAgentId, w.agent.id);
  setAgentStatus(w.app, w.agent.id, "paused", "test");
  const old = collect(w.app, s, { ...piece, fingerprint: "b" }, w.app.now().toISOString()).incident;
  assert.equal(getWork(w.app, old.workItemId).assigneeAgentId, null);
  setAgentStatus(w.app, w.agent.id, "active", "test");
  collect(w.app, s, { ...piece, fingerprint: "b", eventKey: "2" }, w.app.now().toISOString());
  assert.equal(getWork(w.app, old.workItemId).assigneeAgentId, null);
});
test("ORB-344 unavailable or foreign source owner falls back to lead ops then builder", () => {
  const w = world();
  const lead = createAgent(w.app, { name: "lead", role: "lead", projectId: w.project.id }, "test");
  const builder = createAgent(w.app, { name: "builder", role: "builder", projectId: w.project.id, reportsTo: lead.id }, "test");
  const ops = createAgent(w.app, { name: "ops", role: "ops", projectId: w.project.id, reportsTo: lead.id }, "test");
  assert.equal(routeAgent(w.app, w.project.id, w.agent.id).id, w.agent.id);
  holdAgent(w.app, w.agent.id, "manual", "test");
  assert.equal(routeAgent(w.app, w.project.id, w.agent.id).id, ops.id);
  setAgentStatus(w.app, ops.id, "paused", "test");
  const foreign = createProject(w.app, { name: "other" }, "test");
  const other = createAgent(w.app, { name: "other", role: "ops", projectId: foreign.id }, "test");
  assert.equal(routeAgent(w.app, w.project.id, other.id).id, builder.id);
  setAgentStatus(w.app, builder.id, "retired", "test");
  assert.equal(routeAgent(w.app, w.project.id, "missing").id, null);
});
test("ORB-344 organization editor sends version and reportsTo with manager permission", () => {
  const ui = readFileSync(new URL("../../ui/src/pages/org.tsx", import.meta.url), "utf8");
  assert.match(ui, /<ReportsToEditor[^>]*canManage=\{q.data.canManageLook/);
  assert.match(ui, /version: agent.version, reportsTo: reportsTo \|\| null/);
  assert.match(ui, /a.id !== agent.id/);
  assert.match(ui, /CONFLICT_NOTICE/);
});
test("ORB-344 report target PATCH enforces permission, version and cycle checks", async () => {
  const w = world();
  const lead = createAgent(w.app, { name: "lead", role: "lead", projectId: w.project.id }, "test");
  const ws = await serve(w.app);
  const owner = client(ws, await login(w.app, ws, w.owner.id));
  const path = `/api/agents/${w.agent.id}`;
  const patch = { version: w.agent.version, reportsTo: lead.id };
  const viewer = addPerson(w.app, { name: "viewer", role: "viewer" }, "test");
  const v = client(ws, await login(w.app, ws, viewer.id));
  assert.equal((await v.patch(path, patch)).status, 403);
  const saved = await owner.patch(path, patch);
  assert.equal(saved.status, 200);
  assert.equal((saved.json as { reportsTo: string }).reportsTo, lead.id);
  assert.equal((await owner.patch(path, patch)).status, 409);
  assert.equal((await owner.patch(`/api/agents/${lead.id}`, {
    version: lead.version, reportsTo: w.agent.id,
  })).status, 409);
});
