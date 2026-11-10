import assert from "node:assert/strict";
import { after, test } from "node:test";
import { getBrain, listBrains, parseProfile, runBrain } from "../../src/brains/index.ts";
import { brainEnv } from "../../src/brains/env.ts";
import { orbitConfig } from "../../src/brains/orbit.ts";
import { run } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { main } from "../../src/cli/main.ts";
import { addPerson } from "../../src/org/projects.ts";
import { AgentsError, parseAgents } from "../../src/runner/agents.ts";
import { brainBody } from "../../ui/src/lib/brains.ts";
import { forwardBlockReason, MODEL_KEY_NAMES } from "../../src/runner/secrets.ts";
import { cleanup, client, login, serve } from "../web/helpers.ts";
import { cleanupDirs, profile } from "./helpers.ts";
import { FAKE_KEY, modelFixture, productionApp } from "./orb195-helpers.ts";

after(async () => { await cleanup(); cleanupDirs(); });
const tokenName = "CLAUDE_CODE_OAUTH_TOKEN";
test("ORB-195-forwarding: only an explicitly allowed env Claude Code receiver may get subscription names", () => {
  assert.equal(MODEL_KEY_NAMES.has(tokenName), true);
  assert.match(forwardBlockReason(tokenName) ?? "", /구독 로그인 토큰/);
  assert.notEqual(forwardBlockReason(tokenName.toLowerCase()), null);
  const blocked = (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT" && /구독 로그인 토큰/.test(e.message);
  assert.equal(parseProfile({ name: "allowed", kind: "claude-code", auth: { mode: "env" }, envAllow: [tokenName] }).auth?.mode, "env");
  assert.equal(parseProfile({ name: "inferred", kind: "claude-code", envAllow: [tokenName] }).auth?.mode, "env");
  for (const kind of ["codex", "orbit", "fake"]) assert.throws(() => parseProfile({ name: "blocked", kind, auth: { mode: "env" }, envAllow: [tokenName] }), blocked);
  for (const mode of ["cli-login", "vault-key"]) assert.throws(() => parseProfile({ name: "blocked", kind: "claude-code", auth: { mode }, envAllow: [tokenName] }), blocked);
  assert.throws(() => parseProfile({ name: "blocked-api", kind: "orbit", auth: { mode: "env" }, options: { keyEnv: tokenName } }), blocked);
  assert.ok("error" in orbitConfig(profile({ kind: "orbit", model: "fixture", auth: { mode: "env" }, envAllow: [tokenName], options: { keyEnv: tokenName } })));
  const agents = (name: string, cli = "claude") => JSON.stringify({ schemaVersion: 0, agents: { fixture: { cli, argv: ["-p"], env: [name] } } });
  assert.equal(parseAgents(agents("ANTHROPIC_API_KEY")).agents.length, 1);
  for (const cli of ["claude", "CLAUDE.EXE", "/tools/Claude.cmd"]) assert.equal(parseAgents(agents(tokenName, cli)).agents.length, 1);
  for (const cli of ["codex", "node", "claude.bat", "my-claude.cmd"]) assert.throws(() => parseAgents(agents(tokenName, cli)), (e: unknown) => e instanceof AgentsError && /구독 로그인 토큰/.test(e.message));
  const draft = { name: "ui-token", kind: "claude-code", mode: "env" as const, env: tokenName, keyEnv: "ANTHROPIC_API_KEY", api: "anthropic" as const, baseUrl: "", label: "fixture", model: null, permission: "read-only" as const, timeout: "" };
  assert.deepEqual(parseProfile(brainBody(null, draft)).envAllow, [tokenName]);
  assert.throws(() => parseProfile(brainBody(null, { ...draft, kind: "codex" })), blocked);
  const raw = profile({ envAllow: [tokenName], auth: { mode: "env" } });
  assert.equal(brainEnv({ [tokenName]: FAKE_KEY }, raw)[tokenName], FAKE_KEY);
  for (const p of [{ ...raw, envAllow: [] }, { ...raw, kind: "codex" as const }, { ...raw, auth: { mode: "cli-login" as const } }, { ...raw, auth: { mode: "vault-key" as const } }]) assert.equal(brainEnv({ [tokenName]: FAKE_KEY }, p)[tokenName], undefined);
});

test("ORB-195-forwarding API and CLI: subscription env relay allows Claude Code and rejects other receivers", async () => {
  const app = productionApp({ disk: true });
  const owner = addPerson(app, { name: "fixture owner" }, "test");
  const web = await serve(app); const c = client(web, await login(app, web, owner.id));
  try {
    for (const input of [
      { name: "blocked", kind: "codex", auth: { mode: "env" }, envAllow: [tokenName] },
      { name: "blocked-api", kind: "orbit", auth: { mode: "env" }, options: { keyEnv: tokenName } },
    ]) {
      const response = await c.post("/api/brains", input);
      assert.equal(response.status, 400);
      assert.match(JSON.stringify(response.json), /BAD_INPUT/);
      assert.match(JSON.stringify(response.json), /구독 로그인 토큰/);
    }
    assert.equal((await c.post("/api/brains", { name: "allowed", kind: "claude-code", auth: { mode: "env" }, envAllow: [tokenName] })).status, 200);
    const output: string[] = [];
    const cliOptions = { cwd: app.home, env: { ...app.env, ORBIT_HOME: app.home }, out: (s: string) => output.push(s), err: (s: string) => output.push(s) };
    const code = await main(["brain", "add", "blocked", "--kind", "codex", "--auth", "env", "--env", tokenName], cliOptions);
    assert.equal(code, 2);
    assert.ok(output.join("").includes("BAD_INPUT"));
    assert.equal(await main(["brain", "add", "allowed-cli", "--kind", "claude-code", "--auth", "env", "--env", tokenName], cliOptions), 0);
  } finally { await web.close(); app.db.close(); }
});

test("ORB-195-forwarding legacy rows: auth-less Claude keeps its token; other kinds and API keyEnv are sanitized", async () => {
  const cli = modelFixture("claude-code");
  const app = productionApp({ env: { [tokenName]: FAKE_KEY } });
  try {
    const { builtin: _b, auth: _auth, ...stored } = profile({ name: "legacy-oauth", cli: cli.cli, envAllow: [tokenName] });
    run(app.db, "INSERT INTO brains(name, profile, created_at, updated_at) VALUES(?, ?, 'fixture', 'fixture')", stored.name, JSON.stringify(stored));
    assert.doesNotThrow(() => listBrains(app));
    const p = getBrain(app, stored.name);
    assert.equal(p.auth?.mode, "env"); assert.deepEqual(p.envAllow, [tokenName]);
    assert.equal(brainEnv(app.env, { ...stored, builtin: false })[tokenName], FAKE_KEY);
    const result = await runBrain(app, p, { cwd: cli.cwd, prompt: "fixture" });
    assert.equal(result.outcome, "completed");
    assert.ok(cli.traces().length > 0);
    assert.ok(cli.traces().some(row => row.keys.includes(tokenName)));
    const codex = modelFixture("codex");
    for (const kind of ["codex", "orbit"] as const) {
      const name = `legacy-${kind}`;
      run(app.db, "INSERT INTO brains(name, profile, created_at, updated_at) VALUES(?, ?, 'fixture', 'fixture')", name, JSON.stringify({ ...stored, name, kind, cli: codex.cli, options: kind === "orbit" ? { keyEnv: tokenName } : {} }));
      const read = getBrain(app, name); assert.deepEqual(read.envAllow, []); assert.equal(read.options.keyEnv, undefined);
      assert.equal(brainEnv(app.env, read)[tokenName], undefined);
      const result = await runBrain(app, read, { cwd: codex.cwd, prompt: "fixture" });
      assert.equal(result.outcome, kind === "codex" ? "completed" : "unavailable");
    }
    assert.ok(codex.traces().length > 0); assert.ok(codex.traces().every(row => !row.keys.includes(tokenName)));
  } finally { app.db.close(); }
});
