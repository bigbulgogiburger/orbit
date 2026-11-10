import assert from "node:assert/strict";
import { after, test } from "node:test";
import { withBrainKey } from "../../src/brains/auth.ts";
import { getBrain, runBrain, saveBrain } from "../../src/brains/index.ts";
import { publicBrainRun } from "../../src/brains/output.ts";
import { setBrainKey } from "../../src/brains/secrets.ts";
import { emptyRun } from "../../src/brains/types.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { all } from "../../src/core/db.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { applyApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { collect } from "../../src/observe/group.ts";
import { diagnose } from "../../src/observe/operations.ts";
import { addSource } from "../../src/observe/store.ts";
import { cleanupDirs, profile } from "./helpers.ts";
import { FAKE_KEY, modelFixture, productionApp } from "./orb195-helpers.ts";

after(cleanupDirs);
test("ORB-195-final-text: actual CLI callback masks its vault key; ordinary and env-only raw summaries stay intact", async () => {
  const cli = modelFixture("claude-code", "in", true);
  const app = productionApp();
  try {
    const p = saveBrain(app, { name: "final-text", kind: "claude-code", cli: cli.cli, auth: { mode: "vault-key" } }, "test");
    await setBrainKey(app, p.name, FAKE_KEY, "test");
    let answer = "";
    const result = await runBrain(app, p, { cwd: cli.cwd, prompt: "fixture", onFinalText: s => { answer = s; } });
    assert.equal(result.outcome, "completed");
    assert.ok(!answer.includes(FAKE_KEY), "vault key reached the internal final-text callback");
    assert.equal(JSON.parse(answer).summary, "***");
    const ordinary = saveBrain(app, { name: "ordinary", kind: "claude-code", cli: cli.cli, auth: { mode: "env" } }, "test");
    await runBrain(app, ordinary, { cwd: cli.cwd, prompt: "fixture", onFinalText: s => { answer = s; } });
    assert.equal(JSON.parse(answer).summary, "fixture-plain-summary");
    const raw = JSON.stringify({ reads: [], summary: FAKE_KEY });
    const fallback = publicBrainRun(async () => ({ ...emptyRun("completed", ""), finalText: raw }));
    await withBrainKey(p, FAKE_KEY, () => fallback(p, { cwd: cli.cwd, prompt: "fixture", onFinalText: s => { answer = s; } }, app.env));
    assert.ok(!answer.includes(FAKE_KEY), "fallback callback must mask the vault key too");
    await fallback(profile({ auth: { mode: "env" } }), { cwd: cli.cwd, prompt: "fixture", onFinalText: s => { answer = s; } }, { MY_SECRET: FAKE_KEY });
    assert.ok(answer === raw, "env-only callbacks remain a raw validation channel");
  } finally { app.db.close(); }
});

test("ORB-195-final-text diagnosis: real operations brain persists no key in results, runs, diagnostics, memory or search rows", async () => {
  const cli = modelFixture("claude-code", "in", true);
  const app = productionApp({ disk: true });
  bootstrap(app);
  try {
    const p = saveBrain(app, { name: "diagnosis", kind: "claude-code", cli: cli.cli, auth: { mode: "vault-key" } }, "test");
    await setBrainKey(app, p.name, FAKE_KEY, "test");
    const owner = addPerson(app, { name: "fixture owner" }, "test");
    const project = createProject(app, { name: "fixture project" }, "test");
    const lead = createAgent(app, { name: "lead", projectId: project.id, brain: p.name }, "test");
    const ops = createAgent(app, { name: "ops", role: "ops", reportsTo: lead.id, projectId: project.id, brain: p.name }, "test");
    createBudget(app, { scope: "project", scopeId: project.id, metric: "tokens", window: "day", limit: 10000 }, "test");
    const card = requestUnattendedLocal(app, project.id, true, "test");
    receiveApproval(app, { id: card.id, answer: "approve", personId: owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
    applyApproval(app, card.id, "test");
    const source = await addSource(app, { name: "fixture source", projectId: project.id, agentId: ops.id, connection: { kind: "ssh", target: { alias: "fixture" }, log: { kind: "tail", path: "/logs/app", lines: 10 } } }, owner.id);
    const { incident } = collect(app, source, { fingerprint: "fixture", eventKey: "fixture", message: "ERROR fixture", snippet: "fixture log" }, app.now().toISOString());
    const result = await diagnose(app, incident.workItemId, source.id, "human");
    assert.equal(result.status, "succeeded");
    assert.ok(!JSON.stringify(result).includes(FAKE_KEY));
    for (const name of ["runs", "observe_diagnostics", "memories", "memories_fts"]) {
      assert.ok(all(app.db, `SELECT * FROM "${name}"`).length > 0, `${name} must actually be populated`);
    }
    for (const { name } of all<{ name: string }>(app.db, "SELECT name FROM sqlite_master WHERE type='table'")) {
      assert.ok(!JSON.stringify(app.db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all()).includes(FAKE_KEY), "key reached a DB table");
    }
    assert.equal(getBrain(app, p.name).auth?.mode, "vault-key");
  } finally { app.db.close(); }
});
