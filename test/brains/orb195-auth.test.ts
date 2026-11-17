import assert from "node:assert/strict";
import { after, test } from "node:test";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { authOf, withBrainKey } from "../../src/brains/auth.ts";
import { brainEnv } from "../../src/brains/env.ts";
import { claudeAdapter } from "../../src/brains/claude.ts";
import { getBrain, listBrains, parseProfile, probeBrain, runBrain, saveBrain } from "../../src/brains/index.ts";
import { brainKeyPresence, clearBrainKey, deleteBrainWithSecrets, saveBrainWithSecrets, setBrainKey } from "../../src/brains/secrets.ts";
import { runStream } from "../../src/brains/stream.ts";
import { launcherEnv } from "../../src/brains/winjob.ts";
import { listAudit } from "../../src/core/audit.ts";
import { all, run } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { createAgent, setAgentStatus } from "../../src/org/agents.ts";
import { createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { notify } from "../../src/notify/notify.ts";
import { childEnv, MODEL_KEY_NAMES } from "../../src/runner/secrets.ts";
import { runArgv } from "../../src/runner/proc.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanupDirs, profile, tmpDir } from "./helpers.ts";
import { FAKE_KEY, modelFixture, productionApp, recordingVault } from "./orb195-helpers.ts";
import { aText, aTool, lastToolResults, mockApi } from "./mock-api.ts";

after(cleanupDirs);
const code = (s: string) => (e: unknown): boolean => e instanceof OrbitError && e.code === s;
const absent = (value: unknown, secret = FAKE_KEY): void => { assert.ok(!JSON.stringify(value).includes(secret), "secret reached a public or stored field"); };
const input = (extra: Record<string, unknown> = {}) => ({ name: "model", kind: "claude-code", auth: { mode: "vault-key" }, ...extra });

test("ORB-195-kinds: production has no builtins/fake; development fake is explicit; legacy unsupported is listable and HOLD", async () => {
  const app = productionApp();
  assert.deepEqual(listBrains(app), []);
  app.env.ORBIT_DEV = "1";
  assert.deepEqual(listBrains(app), [], "development mode must be fixed at app startup");
  assert.throws(() => saveBrain(app, { name: "legacy", kind: "hermes" }, "test"), code("BAD_INPUT"));
  assert.throws(() => saveBrain(app, { name: "dummy", kind: "fake" }, "test"), code("BAD_INPUT"));
  const project = createProject(app, { name: "project" }, "test");
  assert.throws(() => createAgent(app, { name: "no-brain", projectId: project.id }, "test"), code("BAD_INPUT"));
  assert.throws(() => createAgent(app, { name: "fake-agent", projectId: project.id, brain: "fake" }, "test"), code("BAD_INPUT"));
  assert.equal((await runBrain(app, profile({ kind: "fake" }), { cwd: tmpDir(), prompt: "fake" })).outcome, "unavailable");
  run(app.db, "INSERT INTO brains (name, profile, created_at, updated_at) VALUES (?, ?, 't', 't')", "old", JSON.stringify({ ...profile(), name: "old", kind: "hermes" }));
  run(app.db, "INSERT INTO brains (name, profile, created_at, updated_at) VALUES (?, ?, 't', 't')", "old-fake", JSON.stringify({ ...profile(), name: "old-fake", kind: "fake", builtin: undefined }));
  assert.doesNotThrow(() => bootstrap(app), "legacy unsupported rows must not crash daemon bootstrap");
  assert.equal(listBrains(app)[0]?.unsupported, true);
  assert.equal(listBrains(app).length, 1, "stored fake must be hidden in production");
  assert.throws(() => getBrain(app, "old-fake"), code("NOT_FOUND"));
  assert.equal((await runBrain(app, getBrain(app, "old"), { cwd: tmpDir(), prompt: "fake" })).outcome, "unavailable");
  await deleteBrainWithSecrets(app, "old", "test");
  app.db.close();
  const dev = productionApp({ dev: true });
  assert.equal(getBrain(dev, "fake").kind, "fake");
  saveBrain(dev, { name: "custom-fake", kind: "fake", options: { scenario: "ok" } }, "test");
  assert.equal((await runBrain(dev, getBrain(dev, "custom-fake"), { cwd: tmpDir(), prompt: "fake" })).outcome, "completed");
  dev.db.close();
});

test("ORB-195-auth: old rows infer auth; fixed names reject OAuth, nonlocal and cli-login envAllow model names", () => {
  assert.equal(authOf(profile()).mode, "cli-login");
  assert.equal(authOf(profile({ envAllow: ["OPENAI_API_KEY"] })).mode, "env");
  assert.equal(authOf(profile({ kind: "orbit" })).mode, "env");
  for (const patch of [
    { auth: { mode: "vault-key", env: "CLAUDE_CODE_OAUTH_TOKEN" } },
    { options: { keyEnv: "ANTHROPIC_AUTH_TOKEN" } },
    { location: "ssh-host" }, { location: "docker-box" },
    { auth: { mode: "cli-login" }, envAllow: ["ANTHROPIC_API_KEY"] },
    { auth: { mode: "cli-login" }, envAllow: ["CODEX_API_KEY"] },
  ]) assert.throws(() => parseProfile(input(patch)), code("BAD_INPUT"));
  assert.equal(parseProfile(input({ kind: "codex" })).auth?.env, "CODEX_API_KEY");
});

test("ORB-195-cli-login: legacy allowed names and parent model/login values never reach the real fixture child", async () => {
  const cli = modelFixture("claude-code");
  const app = productionApp({ env: { ANTHROPIC_API_KEY: FAKE_KEY, OPENAI_API_KEY: "sk-test-openai-parent-only", CLAUDE_CODE_OAUTH_TOKEN: "sk-test-parent-oauth-only" } });
  const p = profile({ cli: cli.cli, auth: { mode: "cli-login" }, envAllow: [...MODEL_KEY_NAMES] });
  const result = await runBrain(app, p, { cwd: cli.cwd, prompt: "fake" });
  assert.equal(result.outcome, "completed");
  assert.ok(cli.traces().length >= 3);
  for (const row of cli.traces()) assert.deepEqual(row.keys, []);
  assert.ok(Object.keys(brainEnv(app.env, p)).every((n) => !MODEL_KEY_NAMES.has(n)));
  absent(result); app.db.close();
});

for (const kind of ["claude-code", "codex"] as const) test(`ORB-195-vault-${kind}: one read, one fixed main-child name, no helper/probe/check/other-brain key`, async () => {
  const cli = modelFixture(kind);
  const memory = createMemoryVault();
  let reads = 0;
  const app = productionApp({ vault: { ...memory, get: async (ref) => { reads++; return memory.get(ref); } }, env: { ANTHROPIC_API_KEY: "sk-test-parent-anthropic", OPENAI_API_KEY: "sk-test-parent-openai", CODEX_API_KEY: "sk-test-parent-codex", CLAUDE_CODE_OAUTH_TOKEN: "sk-test-parent-oauth" } });
  const p = saveBrain(app, input({ kind, cli: cli.cli }), "test");
  await setBrainKey(app, p.name, FAKE_KEY, "test");
  const shown: string[] = [];
  const r = await runBrain(app, p, { cwd: cli.cwd, prompt: "fake", onEvent: (e) => shown.push(e.text) });
  assert.equal(r.outcome, "completed");
  assert.equal(reads, 1, "execution reread the vault instead of reusing the snapshot");
  const name = kind === "codex" ? "CODEX_API_KEY" : "ANTHROPIC_API_KEY";
  assert.deepEqual(JSON.parse(r.finalText).keys, [name]);
  assert.equal(JSON.parse(r.finalText).echo, "***");
  absent({ r, shown });
  await probeBrain(app, p, true);
  const rows = cli.traces();
  assert.ok(rows.length >= 3);
  for (const row of rows.filter((row) => row.args.includes("--version") || row.args.includes("status") || row.args.includes("features") || row.args.includes("mcp"))) assert.deepEqual(row.keys, []);
  const other = { ...p, name: "other", auth: { mode: "cli-login" as const } };
  const otherResult = await runBrain(app, other, { cwd: cli.cwd, prompt: "fake" });
  assert.equal(otherResult.outcome, "completed");
  assert.deepEqual(JSON.parse(otherResult.finalText).keys, []);
  const check = await runArgv(process.execPath, ["-e", "console.log(JSON.stringify(Object.keys(process.env).filter(n=>n.endsWith('API_KEY')||n.includes('OAUTH'))))"], { cwd: cli.cwd, env: childEnv(app.env), timeoutSec: 10, maxBytes: 4096 });
  assert.deepEqual(JSON.parse(check.stdout), []);
  assert.ok(Object.keys(launcherEnv()).every((n) => !MODEL_KEY_NAMES.has(n)));
  const missing = { ...p, cli: join(cli.cwd, "missing.exe") };
  const failure = await withBrainKey(missing, FAKE_KEY, () => claudeAdapter.run(missing, { cwd: cli.cwd, prompt: "fake" }, app.env));
  assert.notEqual(failure.outcome, "completed");
  const launchOutput: string[] = [];
  const failedLaunch = await runStream({ cli: missing.cli!, args: [], cwd: cli.cwd, env: { ...childEnv(app.env), [name]: FAKE_KEY }, timeoutSec: 10, inactivitySec: 10, onLine: () => {}, onOutput: (s) => launchOutput.push(s) });
  assert.ok(failedLaunch.ended === "spawn-error" || failedLaunch.exitCode !== 0);
  absent({ failure, failedLaunch, launchOutput }); app.db.close();
});

test("ORB-195-vault-missing: absent/failing vault is unavailable; same parent name is never a fallback", async () => {
  const cli = modelFixture("claude-code");
  const app = productionApp({ env: { ANTHROPIC_API_KEY: FAKE_KEY } });
  const p = saveBrain(app, input({ cli: cli.cli }), "test");
  assert.equal((await runBrain(app, p, { cwd: cli.cwd, prompt: "fake" })).outcome, "unavailable");
  await setBrainKey(app, p.name, FAKE_KEY, "test");
  app.vault = { ...app.vault, get: async () => { throw new Error(FAKE_KEY); } };
  const r = await runBrain(app, p, { cwd: cli.cwd, prompt: "fake" });
  assert.equal(r.outcome, "unavailable");
  assert.equal(cli.traces().length, 0);
  assert.equal(await brainKeyPresence(app, p.name), null);
  absent({ r, probe: await probeBrain(app, p, true) }); app.db.close();
});

test("ORB-195-vault-binding: profile changed by another writer during the single vault read holds before any CLI call", async () => {
  const cli = modelFixture("claude-code");
  const app = productionApp();
  const p = saveBrain(app, input({ cli: cli.cli }), "test");
  await setBrainKey(app, p.name, FAKE_KEY, "test");
  const vault = app.vault;
  let reads = 0;
  app.vault = { ...vault, get: async (ref) => {
    reads++;
    run(app.db, "UPDATE brains SET profile = ? WHERE name = ?", JSON.stringify({ ...input({ kind: "codex", cli: cli.cli }), envAllow: [], label: "changed", model: null, permission: "read-only", timeoutSec: 60, inactivitySec: 30, location: "local", options: {} }), p.name);
    return vault.get(ref);
  } };
  const result = await runBrain(app, p, { cwd: cli.cwd, prompt: "fake" });
  assert.equal(result.outcome, "unavailable");
  assert.equal(reads, 1);
  assert.equal(cli.traces().length, 0);
  absent(result); app.db.close();
});

test("ORB-195-key-validation: bad/OAuth values and unavailable storage leave no plaintext file or reference", async () => {
  const app = productionApp({ disk: true });
  saveBrain(app, input(), "test");
  for (const value of ["short", "sk-ant-oat-fake-subscription", "sk-test has-space", "sk-test\nnewline", "x".repeat(16_385)]) {
    await assert.rejects(setBrainKey(app, "model", value, "test"), code("BAD_INPUT"));
  }
  app.vault = { status: async () => ({ ok: false, reason: FAKE_KEY }), get: async () => { throw new Error(FAKE_KEY); }, set: async () => { throw new Error(FAKE_KEY); }, delete: async () => { throw new Error(FAKE_KEY); } };
  await assert.rejects(setBrainKey(app, "model", FAKE_KEY, "test"), code("UNAVAILABLE"));
  assert.equal(await brainKeyPresence(app, "model"), false);
  assert.equal(existsSync(join(app.home, "vault")), false);
  app.db.close();
  for (const item of readdirSync(app.home)) assert.ok(!readFileSync(join(app.home, item)).includes(Buffer.from(FAKE_KEY)), "plaintext appeared on disk");
});

test("ORB-195-delete-unsaved: an agent using an unstored development brain does not override NOT_FOUND", async () => {
  const vault = recordingVault(); const app = productionApp({ dev: true, vault });
  try {
    const project = createProject(app, { name: "project" }, "test");
    const agent = createAgent(app, { name: "fake-user", projectId: project.id }, "test");
    assert.equal(agent.brain, "fake");
    assert.deepEqual(all(app.db, "SELECT name FROM brains WHERE name = ?", "fake"), []);
    await assert.rejects(deleteBrainWithSecrets(app, "fake", "test"), (e: unknown) => e instanceof OrbitError && e.code === "NOT_FOUND" && e.message === "저장된 사용자 모델이 아니에요");
    assert.equal(getBrain(app, "fake").kind, "fake");
    assert.deepEqual(vault.calls, [], "an unstored brain must not touch the vault");
  } finally { app.db.close(); }
});

test("ORB-195-delete-edit: active agents block; retired/review/history do not; remove/recreate and provider/auth changes clear keys", async () => {
  const vault = recordingVault(); const app = productionApp({ vault });
  const p = saveBrain(app, input(), "test");
  await setBrainKey(app, p.name, FAKE_KEY, "test");
  const project = createProject(app, { name: "project" }, "test");
  const agent = createAgent(app, { name: "real-agent", projectId: project.id, brain: p.name, reviewBrain: "codex" }, "test");
  await assert.rejects(deleteBrainWithSecrets(app, p.name, "test"), (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT" && e.message.includes(agent.name));
  assert.equal(await brainKeyPresence(app, p.name), true);
  setAgentStatus(app, agent.id, "retired", "test");
  const historical = startRun(app, { kind: "manual", brain: p.name });
  endRun(app, historical.id, { status: "succeeded", outcome: "fixture" });
  await deleteBrainWithSecrets(app, p.name, "test");
  assert.deepEqual([...vault.items], []);
  saveBrain(app, input(), "test");
  assert.equal(await brainKeyPresence(app, p.name), false);
  await setBrainKey(app, p.name, FAKE_KEY, "test");
  await saveBrainWithSecrets(app, input({ kind: "codex" }), "test");
  assert.equal(await brainKeyPresence(app, p.name), false);
  await setBrainKey(app, p.name, FAKE_KEY, "test");
  await saveBrainWithSecrets(app, input({ kind: "codex", auth: { mode: "cli-login" } }), "test");
  assert.equal(await brainKeyPresence(app, p.name), false);
  assert.equal(listAudit(app).filter((a) => a.action === "brain.secret.clear").length, 3, "deletion, provider change and auth change must each audit key cleanup");
  saveBrain(app, { name: "codex", kind: "codex" }, "test");
  createAgent(app, { name: "review-user", role: "builder", projectId: project.id, brain: p.name, reviewBrain: "codex" }, "test");
  await deleteBrainWithSecrets(app, "codex", "test");
  assert.throws(() => getBrain(app, "codex"), code("NOT_FOUND"));
  absent(listAudit(app)); app.db.close();
});

test("ORB-195-key-cleanup-failure: failed cleanup holds changes and reports a value-free audit; rejected fake edit preserves the existing key", async () => {
  const app = productionApp();
  saveBrain(app, input(), "test");
  await setBrainKey(app, "model", FAKE_KEY, "test");
  await assert.rejects(saveBrainWithSecrets(app, input({ kind: "fake", auth: { mode: "env" } }), "test"), code("BAD_INPUT"));
  assert.equal(await brainKeyPresence(app, "model"), true);
  assert.throws(() => saveBrain(app, input({ kind: "codex" }), "test"), code("CONFLICT"));
  app.vault = { ...app.vault, delete: async () => { throw new Error(FAKE_KEY); } };
  await assert.rejects(deleteBrainWithSecrets(app, "model", "test"), code("UNAVAILABLE"));
  await assert.rejects(saveBrainWithSecrets(app, input({ kind: "codex" }), "test"), code("UNAVAILABLE"));
  assert.equal(getBrain(app, "model").kind, "claude-code");
  assert.equal(await brainKeyPresence(app, "model"), true);
  assert.ok(listAudit(app).some((a) => a.action === "brain.secret.remaining"));
  absent(listAudit(app)); app.db.close();
});

test("ORB-195-run-error: an exception containing the key is masked in stderrNotes, log and public error", async () => {
  const cli = modelFixture("claude-code");
  const app = productionApp();
  const p = saveBrain(app, input({ cli: cli.cli }), "test");
  await setBrainKey(app, p.name, FAKE_KEY, "test");
  const r = await runBrain(app, p, { cwd: cli.cwd, prompt: "fake", onSpawn: () => { throw new Error(FAKE_KEY); } });
  assert.notEqual(r.outcome, "completed");
  absent(r);
  assert.ok(r.log.includes("***") || r.error?.includes("***"));
  app.db.close();
});

test("ORB-195-login: three states, only safe method/status; no personal fields in results or DB", async () => {
  for (const state of ["in", "out", "bad"] as const) {
    const cli = modelFixture("claude-code", state);
    const app = productionApp();
    const p = saveBrain(app, { name: "subscription", kind: "claude-code", cli: cli.cli, auth: { mode: "cli-login" } }, "test");
    const r = await probeBrain(app, p, true);
    assert.equal(r.login?.status, state === "in" ? "logged-in" : state === "out" ? "logged-out" : "unknown");
    assert.equal(r.status, state === "in" ? "pass" : state === "out" ? "fail" : "warn");
    assert.equal(r.login?.authMethod, state === "in" ? "claude.ai" : null);
    const serialized = JSON.stringify({ r, audit: listAudit(app) });
    for (const field of ["private-person", "private-fixture-org", "private-fixture-id"]) assert.ok(!serialized.includes(field));
    app.db.close();
  }
});

test("ORB-195-persistence: model output/error cannot leave key bytes in any DB table, notification, run log or files", async () => {
  const cli = modelFixture("claude-code");
  const app = productionApp({ disk: true });
  try {
    const p = saveBrain(app, input({ cli: cli.cli }), "test");
    await setBrainKey(app, p.name, FAKE_KEY, "test");
    const r = await runBrain(app, p, { cwd: cli.cwd, prompt: "fake" });
    assert.equal(r.outcome, "completed", "persistence evidence must include an actual fixture model run");
    assert.ok(r.finalText.includes('"echo":"***"'), "the model actually echoed the key and the result must mask it");
    const started = startRun(app, { kind: "manual", brain: p.name });
    endRun(app, started.id, { status: "succeeded", outcome: r.outcome, summary: r.finalText, error: r.error });
    notify(app, { kind: "fixture", severity: "info", title: "fixture result", body: r.finalText });
    writeFileSync(join(app.home, "model.log"), r.log);
    for (const row of all<{ name: string }>(app.db, "SELECT name FROM sqlite_master WHERE type = 'table'")) {
      assert.ok(/^[A-Za-z_][A-Za-z0-9_]*$/.test(row.name));
      absent(app.db.prepare(`SELECT * FROM "${row.name}"`).all());
    }
  } finally { app.db.close(); }
  for (const dir of [app.home, cli.cwd]) for (const file of readdirSync(dir)) assert.ok(!readFileSync(join(dir, file)).includes(Buffer.from(FAKE_KEY)), "secret bytes reached a fixture file");
});

test("ORB-195-orbit: vault key only in authentication header; tool commands get zero model keys", async () => {
  const cwd = tmpDir();
  const tool = join(cwd, "keys.mjs");
  writeFileSync(tool, "console.log(JSON.stringify(Object.keys(process.env).filter(n=>n.endsWith('API_KEY'))))");
  const api = await mockApi((_body, n) => ({ json: n === 1 ? aTool([{ name: "run", input: { argv: ["node", "keys.mjs"] } }]) : aText(FAKE_KEY) }));
  const app = productionApp({ env: { ANTHROPIC_API_KEY: "sk-test-parent-other-value" } });
  try {
    const p = saveBrain(app, input({ kind: "orbit", permission: "workspace-write", model: "fixture", options: { api: "anthropic", baseUrl: api.url, allowCommands: ["node"] } }), "test");
    await setBrainKey(app, p.name, FAKE_KEY, "test");
    const result = await runBrain(app, p, { cwd, prompt: "fake" });
    assert.equal(result.outcome, "completed");
    assert.ok(api.calls.length === 2);
    for (const call of api.calls) { assert.ok(call.headers["x-api-key"] === FAKE_KEY); absent(call.body); }
    const tools = lastToolResults(api.calls[1]!.body);
    assert.equal(tools.length, 1);
    assert.equal(tools[0]!.is_error, false);
    assert.deepEqual(tools[0]!.content.trim().split(/\r?\n/), ["종료 코드 0", "[]"], "the actual tool child must finish and report zero model key names");
    assert.equal(result.finalText, "***"); absent(result);
  } finally { app.db.close(); await api.close(); }
});

test("ORB-195-orbit-key-content: vault key in prompt or reflected tool arguments holds before another request, command or file write", async () => {
  const cwd = tmpDir();
  const target = join(cwd, "must-not-write.txt");
  const api = await mockApi(() => ({ json: aTool([{ name: "write_file", input: { path: "must-not-write.txt", content: FAKE_KEY } }]) }));
  const app = productionApp();
  try {
    const p = saveBrain(app, input({ kind: "orbit", permission: "workspace-write", model: "fixture", options: { api: "anthropic", baseUrl: api.url } }), "test");
    await setBrainKey(app, p.name, FAKE_KEY, "test");
    const prompt = await runBrain(app, p, { cwd, prompt: FAKE_KEY });
    assert.equal(prompt.outcome, "unavailable");
    assert.equal(api.calls.length, 0);
    const tool = await runBrain(app, p, { cwd, prompt: "fake" });
    assert.equal(tool.outcome, "failed");
    assert.equal(api.calls.length, 1);
    assert.equal(existsSync(target), false);
    assert.equal(tool.usageComplete, true, "rejecting a reflected key must retain known usage");
    absent({ prompt, tool, audit: listAudit(app) });
  } finally { app.db.close(); await api.close(); }
});
