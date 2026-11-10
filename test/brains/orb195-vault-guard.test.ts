import assert from "node:assert/strict";
import { after, test } from "node:test";
import { withBrainKey } from "../../src/brains/auth.ts";
import { claudeAdapter } from "../../src/brains/claude.ts";
import { codexAdapter } from "../../src/brains/codex.ts";
import { orbitAdapter } from "../../src/brains/orbit.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { cleanupDirs, profile, tmpDir } from "./helpers.ts";
import { aText, mockApi, oText } from "./mock-api.ts";
import { FAKE_KEY, modelFixture } from "./orb195-helpers.ts";

after(cleanupDirs);
const parent = (home: string): NodeJS.ProcessEnv => ({ ...childEnv(process.env), HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, ANTHROPIC_API_KEY: "fixture-parent-anthropic", CODEX_API_KEY: "fixture-parent-codex", OPENAI_API_KEY: "fixture-parent-openai" });

for (const adapter of [claudeAdapter, codexAdapter]) test(`ORB-195-vault-guard ${adapter.kind}: direct and copied profiles require their own key context before any CLI`, async () => {
  const cli = modelFixture(adapter.kind as "claude-code" | "codex");
  const p = profile({ kind: adapter.kind, cli: cli.cli, auth: { mode: "vault-key" } });
  const env = parent(cli.cwd);
  const task = { cwd: cli.cwd, prompt: "fixture" };
  for (const candidate of [p, { ...p }]) {
    const r = await adapter.run(candidate, task, env);
    assert.equal(cli.traces().length, 0, "missing key context must not start the model or helper CLI");
    assert.equal(r.outcome, "unavailable");
    assert.match(r.error ?? "", /키/);
  }
  const copied = await withBrainKey(p, FAKE_KEY, () => adapter.run({ ...p }, task, env));
  assert.equal(cli.traces().length, 0, "a copied profile must not borrow the original profile's key");
  assert.equal(copied.outcome, "unavailable");
  const ready = await withBrainKey(p, FAKE_KEY, () => adapter.run(p, task, env));
  assert.equal(ready.outcome, "completed");
  assert.ok(cli.traces().length > 0, "positive control must actually launch the fixture");
  assert.deepEqual(JSON.parse(ready.finalText).keys, [adapter.kind === "codex" ? "CODEX_API_KEY" : "ANTHROPIC_API_KEY"]);
});

for (const api of ["anthropic", "openai"] as const) test(`ORB-195-vault-guard orbit ${api}: missing or copied key context sends zero HTTP requests`, async () => {
  const server = await mockApi(() => ({ json: api === "anthropic" ? aText("fixture") : oText("fixture") }));
  const cwd = tmpDir();
  const p = profile({ kind: "orbit", model: "fixture", auth: { mode: "vault-key" }, options: { api, baseUrl: server.url } });
  const env = parent(cwd);
  const task = { cwd, prompt: "fixture" };
  try {
    for (const candidate of [p, { ...p }]) {
      const r = await orbitAdapter.run(candidate, task, env);
      assert.equal(server.calls.length, 0);
      assert.equal(r.outcome, "unavailable");
    }
    const copied = await withBrainKey(p, FAKE_KEY, () => orbitAdapter.run({ ...p }, task, env));
    assert.equal(server.calls.length, 0);
    assert.equal(copied.outcome, "unavailable");
    const ready = await withBrainKey(p, FAKE_KEY, () => orbitAdapter.run(p, task, env));
    assert.equal(ready.outcome, "completed");
    assert.equal(server.calls.length, 1, "positive control must actually send to the fixture");
    assert.ok(api === "anthropic" ? server.calls[0]!.headers["x-api-key"] === FAKE_KEY : server.calls[0]!.headers.authorization === `Bearer ${FAKE_KEY}`);
  } finally { await server.close(); }
});
