import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { runStream, type StreamOptions } from "../../src/brains/stream.ts";
import { brainOutput } from "../../src/brains/output.ts";
import { claudeAdapter } from "../../src/brains/claude.ts";
import { codexAdapter } from "../../src/brains/codex.ts";
import { hermesAdapter } from "../../src/brains/hermes.ts";
import { brainEnv } from "../../src/brains/env.ts";
import { cleanupDirs, profile, tmpDir } from "./helpers.ts";

after(cleanupDirs);
const secret = "orb95_fake_parent_secret_ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function adapterFixture(body: string): { cwd: string; cli: string } {
  const cwd = tmpDir();
  const script = join(cwd, "emit.mjs");
  writeFileSync(script, `if(process.argv.includes('mcp')) console.log('[]'); else if(process.argv.includes('features')) console.log('apps stable false'); else { ${body} }`);
  const cli = join(cwd, process.platform === "win32" ? "fake.cmd" : "fake");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  return { cwd, cli };
}

async function collect(script: string, values = [secret], maxBytes?: number) {
  const cwd = tmpDir();
  writeFileSync(join(cwd, "emit.mjs"), script);
  const lines: string[] = [];
  const output = brainOutput(values);
  const o = { cli: "node", args: ["emit.mjs"], cwd, env: brainEnv(process.env, profile()), timeoutSec: 20, inactivitySec: 20, onOutput: output.onOutput, onLine: (line: string) => lines.push(line), ...(maxBytes === undefined ? {} : { maxBytes }) };
  const result = await runStream(o as StreamOptions);
  // 수집기는 원문을 준다. 기존 누출 단언은 실제 로그·진단 출구에 그대로 적용한다.
  return { result: { ...result, stderr: output.stderr(result) }, rawLines: lines, lines: output.stdout(result).split("\n").map((l) => l.replace(/\r$/, "")).filter((l) => l.trim() !== "") };
}

test("reject: ORB95 stdout discarded chunk masks the retained partial line", async () => {
  const prefix = secret.slice(0, 24);
  const { result, lines } = await collect(`process.stdout.write(${JSON.stringify(prefix)}); setTimeout(() => process.stdout.write(${JSON.stringify(secret.slice(24))} + 'x'.repeat(128)), 250);`, [secret], 64);
  assert.equal(result.truncated, true);
  assert.equal(result.closed, true);
  assert.deepEqual(lines, ["***"]);
});

test("reject: ORB95 stderr head cut masks a full secret before keeping the tail", async () => {
  const suffix = secret.slice(-24);
  const text = `${"x".repeat(200)}${secret}${"z".repeat(64 * 1024 - suffix.length)}`;
  const { result } = await collect(`process.stderr.write(${JSON.stringify(text)});`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr.includes(suffix), false);
  assert.equal(result.truncated, false, "stderr must not change the stdout truncation flag");
  assert.equal(result.stderrTruncated, true);
});

test("reject: ORB95 stderr collection cut masks a secret prefix before the tail cut", async () => {
  const prefix = secret.slice(0, 24);
  const text = `${"x".repeat(256 * 1024 - prefix.length)}${secret}`;
  const { result } = await collect(`const s=${JSON.stringify(text)}; let i=0; const t=setInterval(()=>{ if(i>=s.length){clearInterval(t);return;} process.stderr.write(s.slice(i,i+1024)); i+=1024; },2);`);
  assert.equal(result.stderr.includes(prefix), false);
  assert.equal(result.stderr.includes("***"), true);
  assert.equal(result.stderrTruncated, true);
});

test("reject: ORB95 masks an original multiline secret split across child chunks at the log sink", async () => {
  const value = "orb95_before\norb95_after";
  const { lines } = await collect(`process.stdout.write(${JSON.stringify("orb95_before\n")}); setTimeout(()=>process.stdout.write(${JSON.stringify("orb95_after\nordinary\n")}),100);`, [value]);
  assert.equal(lines.join("\n").includes("orb95_before"), false);
  assert.equal(lines.join("\n").includes("orb95_after"), false);
  assert.ok(lines.includes("ordinary"));
});

test("ORB95 keeps a final ordinary line and short fragments without inventing truncation", async () => {
  const { result, lines } = await collect("process.stdout.write('ordinary\\r\\norb');");
  assert.deepEqual(lines, ["ordinary", "orb"]);
  assert.equal(result.truncated, false);
});

for (const adapter of [claudeAdapter, codexAdapter, hermesAdapter]) test(`reject: ORB95 ${adapter.kind} adapter masks parent-only secrets at stderr log and error sinks`, async () => {
  const text = `${"x".repeat(200)}${secret}${"z".repeat(64 * 1024 - 24)}`;
  const { cwd, cli } = adapterFixture(`process.stderr.write(${JSON.stringify(text)}); process.exitCode=1;`);
  const env = { ...process.env, ORBIT_TEST_TOKEN: secret };
  assert.equal(brainEnv(env, profile()).ORBIT_TEST_TOKEN, undefined);
  const r = await adapter.run(profile({ cli, kind: adapter.kind }), { cwd, prompt: "fake" }, env);
  assert.equal(r.log.includes(secret.slice(-24)), false);
  assert.notEqual(r.outcome, "completed");
});

test("reject: ORB95 parent-only secret prefix is absent from adapter log and final error after stderr collection cut", async () => {
  const text = `${"x".repeat(256 * 1024 - 24)}${secret}`;
  const { cwd, cli } = adapterFixture(`const s=${JSON.stringify(text)}; let i=0; const t=setInterval(()=>{ if(i>=s.length){clearInterval(t);process.exitCode=1;return;} process.stderr.write(s.slice(i,i+1024));i+=1024; },2);`);
  const r = await claudeAdapter.run(profile({ cli }), { cwd, prompt: "fake" }, { ...process.env, ORBIT_TEST_TOKEN: secret });
  assert.equal(r.log.includes(secret.slice(0, 24)), false);
  assert.equal((r.error ?? "").includes(secret.slice(0, 24)), false);
  assert.match(r.error ?? "", /\*\*\*/);
});

test("ORB95 shortened masked stderr cannot become new Codex read-only denial evidence", async () => {
  const value = "q".repeat(70_000);
  const denial = "2026-10-18T12:00:00Z ERROR codex_core::tools::router: error=patch rejected: writing is blocked by read-only sandbox; rejected by user approval settings";
  const text = `2026-10-18T12:00:00Z INFO fake: ${value}\n${denial}\n`;
  const { cwd, cli } = adapterFixture(`process.stderr.write(${JSON.stringify(text)}); process.exitCode=1;`);
  const events: string[] = [];
  const r = await codexAdapter.run(profile({ cli, kind: "codex" }), { cwd, prompt: "fake", onEvent: (e) => events.push(e.text) }, { ...process.env, ORBIT_TEST_TOKEN: value });
  assert.equal(events.filter((e) => e.includes("apply_patch")).length, 0);
  assert.equal(r.log.includes(value), false);
});

test("ORB95 complete JSONL lines keep numeric parser input before adapter masking", async () => {
  const line = '{"usage":{"input_tokens":12345678}}';
  const { result, rawLines } = await collect(`process.stdout.write(${JSON.stringify(line + "\n")});`, ["12345678"]);
  assert.deepEqual(rawLines, [line]);
  assert.equal(result.truncated, false);
  assert.equal(result.stderrTruncated, false);
});

test("reject: ORB95 multiline lookahead handles a leading newline and overlapping full values", async () => {
  const long = "\norb95_shared\norb95_end";
  const { lines } = await collect(`process.stdout.write(${JSON.stringify(long + "\nordinary\n")});`, [long, "orb95_shared\n"]);
  assert.equal(lines.join("\n").includes("orb95_end"), false);
  assert.ok(lines.includes("ordinary"));
});
