import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { claudeAdapter } from "../../src/brains/claude.ts";
import { codexAdapter } from "../../src/brains/codex.ts";
import { hermesAdapter } from "../../src/brains/hermes.ts";
import { orbitAdapter } from "../../src/brains/orbit.ts";
import { publicBrainRun } from "../../src/brains/output.ts";
import { emptyRun } from "../../src/brains/types.ts";
import { cleanupDirs, profile, tmpDir } from "./helpers.ts";
import { aText, mockApi } from "./mock-api.ts";

after(cleanupDirs);
const secret = "orb95_check_0123456789abcdefghijklmnopqrstuvwxyz_suffix";
const answer = `---json\n{"name":"r6-final","description":"normal"}\n---\n${secret}\n`;
const env = { ...process.env, ORBIT_TEST_TOKEN: secret };
const jsonl = (...v: unknown[]) => v.map((x) => JSON.stringify(x)).join("\n") + "\n";

for (const adapter of [claudeAdapter, codexAdapter, hermesAdapter]) test(`reject: ORB95 r6 raw final ${adapter.kind} validates before redaction without a public raw field`, async () => {
  const cwd = tmpDir();
  const output = adapter.kind === "claude-code"
    ? jsonl({ type: "result", subtype: "success", is_error: false, result: answer })
    : adapter.kind === "codex"
      ? jsonl({ type: "item.completed", item: { type: "agent_message", text: answer } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } })
      : jsonl({ type: "result", exit_code: 0, text: answer, tokens: { input: 1, output: 1 } });
  const script = join(cwd, "emit.mjs");
  writeFileSync(script, `if(process.argv.includes('--version'))console.log('fake 1.0.0');else if(process.argv.includes('features'))console.log('apps stable false');else if(process.argv.includes('mcp'))console.log('[]');else process.stdout.write(${JSON.stringify(output)});`);
  const cli = join(cwd, process.platform === "win32" ? "fake.cmd" : "fake");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  const raw: string[] = [];
  const r = await adapter.run(profile({ kind: adapter.kind, cli }), { cwd, prompt: "fake", onFinalText: (s: string) => raw.push(s) }, env);
  assert.equal(r.outcome, "completed");
  assert.deepEqual(raw, [answer]);
  assert.equal(JSON.stringify(r).includes(secret), false);
  assert.ok(r.finalText.includes("***"));
});

test("reject: ORB95 r6 raw final Orbit validates the model answer before publish", async () => {
  const api = await mockApi(() => ({ json: aText(answer) }));
  try {
    const raw: string[] = [];
    const r = await orbitAdapter.run(profile({ kind: "orbit", permission: "read-only", envAllow: ["ANTHROPIC_API_KEY"], options: { api: "anthropic", baseUrl: api.url, model: "mock" } }),
      { cwd: tmpDir(), prompt: "fake", onFinalText: (s: string) => raw.push(s) }, { ...env, ANTHROPIC_API_KEY: "orb95-fake-api-key" });
    assert.equal(r.outcome, "completed");
    assert.deepEqual(raw, [answer]);
    assert.equal(JSON.stringify(r).includes(secret), false);
    assert.ok(r.finalText.includes("***"));
  } finally { await api.close(); }
});

test("reject: ORB95 r6 raw final nested public wrappers notify once and keep only masked return values", async () => {
  const raw: string[] = [];
  const run = publicBrainRun(publicBrainRun(async () => ({ ...emptyRun("completed", ""), finalText: answer, log: answer, providerStopped: true })));
  const r = await run(profile(), { cwd: tmpDir(), prompt: "fake", onFinalText: (s: string) => raw.push(s) }, env);
  assert.deepEqual(raw, [answer]);
  assert.equal(JSON.stringify(r).includes(secret), false);
  assert.ok(r.finalText.includes("***"));
});
