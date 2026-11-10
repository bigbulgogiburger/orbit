import assert from "node:assert/strict";
import { after, test } from "node:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { makeApp } from "../../src/core/app.ts";
import { listAudit } from "../../src/core/audit.ts";
import { openDb, run } from "../../src/core/db.ts";
import { ensureBrains, getBrain, listBrains, runBrain } from "../../src/brains/index.ts";
import { ensureOrg } from "../../src/org/schema.ts";
import { getAgent } from "../../src/org/agents.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { cleanupDirs, profile, tmpDir } from "./helpers.ts";
import { modelFixture } from "./orb195-helpers.ts";

after(cleanupDirs);
function oldWorld() {
  const home = tmpDir("orbit-195-old-");
  const db = openDb(home);
  const app = makeApp({ home, db, env: { ...childEnv(process.env), HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, ORBIT_DEV: "" }, vault: createMemoryVault() });
  ensureOrg(app);
  db.exec("CREATE TABLE brains (name TEXT PRIMARY KEY, profile TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)");
  run(db, "INSERT INTO schema_steps (module, step, at) VALUES ('brains', 1, 'fixture')");
  const agent = (name: string, brain: string, status = "active", review: string | null = null) => run(db, "INSERT INTO agents (id, name, role, brain, review_brain, status, created_at, updated_at) VALUES (?, ?, 'builder', ?, ?, ?, 't', 't')", `agt-${name}`, name, brain, review, status);
  return { home, db, app, agent };
}

test("ORB-195-migrate: live old agent keeps its original profile and can execute through a fake CLI; second startup is inert", async () => {
  const w = oldWorld();
  w.agent("old-lead", "claude-code", "active", "codex-review");
  w.agent("old-retired", "codex", "retired");
  w.agent("old-hermes", "hermes");
  w.agent("old-fake", "fake");
  const cli = modelFixture("claude-code");
  const alias = join(cli.cwd, process.platform === "win32" ? "claude.cmd" : "claude");
  writeFileSync(alias, readFileSync(cli.cli));
  if (process.platform !== "win32") chmodSync(alias, 0o755);
  for (const k of Object.keys(w.app.env)) if (k.toUpperCase() === "PATH") delete w.app.env[k];
  w.app.env.PATH = `${cli.cwd}${delimiter}${process.env.PATH ?? process.env.Path ?? ""}`;
  ensureBrains(w.app);
  assert.deepEqual(listBrains(w.app).map((p) => p.name), ["claude-code"]);
  const p = getBrain(w.app, getAgent(w.app, "agt-old-lead").brain);
  assert.equal(p.cli, null);
  assert.equal(p.permission, "workspace-write");
  assert.equal(p.timeoutSec, 1800);
  assert.equal(p.builtin, false);
  assert.equal((await runBrain(w.app, p, { cwd: cli.cwd, prompt: "fake" })).outcome, "completed");
  const before = listAudit(w.app).filter((a) => a.action === "brain.migrate");
  assert.equal(before.length, 1);
  assert.deepEqual(before[0]?.detail, { names: ["claude-code"] });
  ensureBrains(w.app);
  assert.deepEqual(listAudit(w.app).filter((a) => a.action === "brain.migrate"), before);
  w.db.close();
  const reopened = makeApp({ home: w.home, db: openDb(w.home), env: w.app.env, vault: createMemoryVault() });
  ensureBrains(reopened);
  assert.equal(listAudit(reopened).filter((a) => a.action === "brain.migrate").length, 1);
  assert.deepEqual(listBrains(reopened).map((b) => b.name), ["claude-code"]);
  reopened.db.close();
});

test("ORB-195-migrate-preserve: custom same-name row survives; unused and review-only names are not created", () => {
  const w = oldWorld();
  w.agent("live-agent", "codex", "active", "claude-review");
  const custom = { ...profile({ name: "codex", kind: "codex", label: "user profile", model: "custom-model", options: { userMarker: true } }), builtin: undefined };
  run(w.db, "INSERT INTO brains (name, profile, created_at, updated_at) VALUES (?, ?, 't', 't')", "codex", JSON.stringify(custom));
  ensureBrains(w.app);
  const saved = getBrain(w.app, "codex");
  assert.equal(saved.label, "user profile");
  assert.equal(saved.model, "custom-model");
  assert.deepEqual(saved.options, { userMarker: true });
  assert.deepEqual(listBrains(w.app).map((b) => b.name), ["codex"]);
  assert.deepEqual(listAudit(w.app).find((a) => a.action === "brain.migrate")?.detail, { names: [] });
  w.db.close();
});

test("ORB-195-migrate-drafts: unfinished skill/template drafts count; histories, completed drafts and review profiles do not", () => {
  const w = oldWorld();
  w.db.exec("CREATE TABLE skill_drafts (brain TEXT, status TEXT); CREATE TABLE observe_template_drafts (data TEXT); CREATE TABLE runs (brain TEXT); CREATE TABLE cost_events (brain TEXT)");
  run(w.db, "INSERT INTO skill_drafts VALUES ('claude-review', 'open'), ('codex-review', 'closed')");
  run(w.db, "INSERT INTO observe_template_drafts VALUES (?)", JSON.stringify({ brain: "orbit", status: "open" }));
  run(w.db, "INSERT INTO observe_template_drafts VALUES (?)", JSON.stringify({ brain: "codex", status: "proposed" }));
  run(w.db, "INSERT INTO runs VALUES ('codex')");
  run(w.db, "INSERT INTO cost_events VALUES ('claude-code')");
  ensureBrains(w.app);
  assert.deepEqual(listBrains(w.app).map((b) => b.name), ["claude-review", "orbit"]);
  assert.equal(getBrain(w.app, "claude-review").permission, "read-only");
  w.db.close();
});
