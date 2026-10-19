import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { claudeAdapter, parseClaudeLine } from "../../src/brains/claude.ts";
import { codexAdapter, parseCodexLine, readOnlyPatchDenials } from "../../src/brains/codex.ts";
import { hermesAdapter, parseHermesLine } from "../../src/brains/hermes.ts";
import { brainOutput } from "../../src/brains/output.ts";
import { brainEnv } from "../../src/brains/env.ts";
import { runStream, type StreamResult } from "../../src/brains/stream.ts";
import { maskSecrets } from "../../src/runner/secrets.ts";
import { cleanupDirs, profile, tmpDir } from "./helpers.ts";

after(cleanupDirs);

function fixture(stdout: string, stderr = "") {
  const cwd = tmpDir();
  const script = join(cwd, "emit.mjs");
  writeFileSync(script, `if(process.argv.includes('mcp')) console.log('[]'); else if(process.argv.includes('features')) console.log('apps stable false'); else { process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)}); }`);
  const cli = join(cwd, process.platform === "win32" ? "fake.cmd" : "fake");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  return { cwd, cli };
}

const completed = { type: "turn.completed", usage: { input_tokens: 12, output_tokens: 3 } };
const jsonl = (...items: unknown[]) => items.map((x) => JSON.stringify(x)).join("\n") + "\n";

test("reject: ORB95 r1 raw stderr cannot invent read-only patch denial proof", async () => {
  const secret = "/tmp/orb95_fake:";
  const denial = "2026-10-18T12:00:00Z ERROR codex_core::tools::router: error=patch rejected: writing is blocked by read-only sandbox; rejected by user approval settings";
  const stderr = `2026-10-18T12:00:00Z ERROR codex_core::tools::router: error=apply_patch verification failed: Failed to find expected lines in ${secret}\n${denial}\n`;
  assert.equal(readOnlyPatchDenials(stderr), 0);
  assert.equal(readOnlyPatchDenials(maskSecrets(stderr, [secret])), 1, "fixture distinguishes masked evidence");
  const { cwd, cli } = fixture(jsonl(completed), stderr);
  const env = { ...process.env, ORBIT_TEST_TOKEN: secret };
  const events: string[] = [];
  const r = await codexAdapter.run(profile({ cli, kind: "codex" }), { cwd, prompt: "fake", onEvent: (e) => events.push(e.text) }, env);
  assert.equal(events.filter((e) => e.includes("apply_patch")).length, 0);
  assert.equal(r.outcome, "completed");
  assert.equal(r.log.includes(secret), false);
  // Also check the collector contract independently of adapter masking.
  const collected = await runStream({ cli, args: [], cwd, env: brainEnv(env, profile()), stdin: "", timeoutSec: 20, inactivitySec: 20, onLine: () => {} });
  assert.equal(collected.stderrTruncated, false);
  assert.equal(collected.stderr, stderr);
});

test("reject: ORB95 r1 multiline secret cannot change sandbox failure classification or usage", async () => {
  const secret = "orb95_fake_before\norb95_fake_after";
  const item = { type: "command_execution", status: "failed", exit_code: -1, aggregated_output: `Failed to create unified exec process: helper_unknown_error: ${secret}` };
  const event = { type: "item.completed", item };
  const raw = { session: null, lastText: "", completed: false, failed: null, usage: null, events: 0, sandboxFailure: undefined as string | undefined };
  parseCodexLine(JSON.stringify(event), raw, () => {}, (s) => maskSecrets(s, [secret]));
  assert.equal(raw.sandboxFailure, undefined);
  const { cwd, cli } = fixture(jsonl(event, completed));
  const events: string[] = [];
  const r = await codexAdapter.run(profile({ cli, kind: "codex" }), { cwd, prompt: "fake", onEvent: (e) => events.push(e.text) }, { ...process.env, ORBIT_TEST_TOKEN: secret });
  assert.equal(r.outcome, "completed");
  assert.equal(events.some((e) => e.includes("샌드박스 준비가 실패")), false);
  assert.deepEqual(r.usage, { in: 12, out: 3, cacheRead: 0, cacheWrite: 0 });
  assert.equal(r.log.includes("orb95_fake_before"), false);
});

for (const adapter of [claudeAdapter, hermesAdapter, codexAdapter]) test(`reject: ORB95 r1 ${adapter.kind} masks event text before its 2000 character cut`, async () => {
  const secret = "orb95_FAKE_ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const text = "x".repeat(1990) + secret;
  const event = adapter === claudeAdapter ? { type: "assistant", message: { content: [{ type: "text", text }] } }
    : adapter === hermesAdapter ? { type: "text", text }
      : { type: "item.completed", item: { type: "agent_message", text } };
  const { cwd, cli } = fixture(jsonl(event));
  const events: string[] = [];
  const r = await adapter.run(profile({ cli, kind: adapter.kind }), { cwd, prompt: "fake", onEvent: (e) => events.push(e.text) }, { ...process.env, ORBIT_TEST_TOKEN: secret });
  assert.equal(events.some((e) => e.includes(secret.slice(0, 10))), false);
  assert.ok(events.some((e) => e.endsWith("***")));
  assert.equal(r.finalText.includes(secret), false);
  assert.equal(r.log.includes(secret), false);
});

test("reject: ORB95 tool, warning and error display limits mask before cutting each field", () => {
  const secret = "orb95_FAKE_ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const mask = (s: string) => maskSecrets(s, [secret]);
  const events: string[] = [];
  const emit = (e: { text: string }) => events.push(e.text);
  const c = { session: null, model: null, final: null, lastText: "", events: 0 };
  parseClaudeLine(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "x".repeat(50) + secret, input: { file_path: "x".repeat(190) + secret } }] } }), c, emit, mask);
  const h = { session: null, model: null, results: [], text: "", events: 0 };
  parseHermesLine(JSON.stringify({ type: "tool_use", name: "x".repeat(50) + secret, input: "x".repeat(189) + secret }), h, emit, mask);
  parseHermesLine(JSON.stringify({ type: "tool_result", is_error: true, output: "x".repeat(290) + secret }), h, emit, mask);
  parseHermesLine(JSON.stringify({ type: "system", subtype: "x".repeat(30) + secret }), h, emit, mask);
  const d = { session: null, lastText: "", completed: false, failed: null, usage: null, events: 0 };
  parseCodexLine(JSON.stringify({ type: "item.completed", item: { type: "error", message: "x".repeat(290) + secret } }), d, emit, mask);
  for (const type of ["turn.failed", "error"]) parseCodexLine(JSON.stringify({ type, message: "x".repeat(490) + secret, error: { message: "x".repeat(490) + secret } }), d, emit, mask);
  assert.equal(events.length, 7);
  for (const text of events) {
    assert.equal(text.includes(secret.slice(0, 10)), false);
    assert.match(text, /\*\*\*/);
  }
  assert.equal(d.failed, "x".repeat(490) + secret, "judgment accumulator stays raw");
});

const result: StreamResult = { started: true, exitCode: 0, signal: null, ended: "exit", closed: true, treeStopped: true, stderr: "", stderrNotes: "", stderrTailTruncated: false, stderrTruncated: false, truncated: false, lines: 0 };

test("reject: ORB95 log masks original CRLF and blank-line secrets without parser cleanup", () => {
  const secret = "orb95_before\r\n\r\norb95_after";
  const output = brainOutput([secret]);
  output.onOutput("ordinary\r\norb95_before\r\n");
  output.onOutput("\r\norb95_after\r\nordinary\r\n");
  assert.equal(output.stdout(result), "ordinary\r\n***\r\nordinary\r\n");
});

test("reject: ORB95 stdout log cap masks full values before cutting and retained boundary fragments", () => {
  const secret = "orb95_FAKE_ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const full = brainOutput([secret]);
  full.onOutput("x".repeat(2_000_000 - 10) + secret);
  assert.ok(full.stdout(result).endsWith("***"));
  const partial = brainOutput([secret]);
  partial.onOutput("x".repeat(2_000_000 - 24) + secret.slice(0, 24));
  partial.onOutput(secret.slice(24));
  assert.ok(partial.stdout(result).endsWith("***"));
  assert.equal(partial.stdout(result).includes(secret.slice(0, 24)), false);
});

test("reject: ORB95 a secret crossing both stderr limits is masked before either side is lost", async () => {
  const secret = `orb95_double_cut_${"q".repeat(300_000)}_end`;
  const { cwd, cli } = fixture("", secret);
  // Force separate chunks so collection stops inside the full original value.
  writeFileSync(join(cwd, "emit.mjs"), `const s=${JSON.stringify(secret)}; let i=0; const t=setInterval(()=>{ if(i>=s.length){clearInterval(t);return;} process.stderr.write(s.slice(i,i+1024));i+=1024; },2);`);
  const output = brainOutput([secret]);
  const r = await runStream({ cli, args: [], cwd, env: brainEnv(process.env, profile()), timeoutSec: 20, inactivitySec: 20, onLine: () => {}, onOutput: output.onOutput });
  assert.equal(r.stderrTruncated, true);
  assert.equal(r.stderrTailTruncated, true);
  assert.equal(output.stderr(r).includes("q".repeat(32)), false);
  assert.match(output.stderr(r), /\*\*\*/);
});
