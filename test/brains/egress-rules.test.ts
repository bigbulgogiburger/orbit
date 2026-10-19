import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { claudeAdapter, parseClaudeLine } from "../../src/brains/claude.ts";
import { parseCodexLine } from "../../src/brains/codex.ts";
import { hermesAdapter, hermesPaths, parseHermesLine } from "../../src/brains/hermes.ts";
import { orbitAdapter } from "../../src/brains/orbit.ts";
import { proofSourceFiles, writeAttemptDenied } from "../../src/brains/readonly-probe.ts";
import type { BrainEvent, BrainEvidence } from "../../src/brains/types.ts";
import { childEnv, maskSecrets } from "../../src/runner/secrets.ts";
import { cleanupDirs, profile, tmpDir } from "./helpers.ts";
import { aText, aTool, mockApi } from "./mock-api.ts";

after(cleanupDirs);
const tail = "q".repeat(400);
const toolTail = "q".repeat(240);
test("reject: ORB95 r4 B Orbit proof includes the shared evidence cap source", () => {
  assert.ok(proofSourceFiles("orbit").some((f) => /[\\/]output\.(ts|js)$/.test(f)));
});
test("reject: ORB95 r4 A Hermes path diagnosis masks the complete prefix and path before its tail", () => {
  const cwd = `C:\\fake(${tail})`;
  const secret = `작업공간 경로에 따옴표·셸 특수 문자(% & ( ) ! 등)가 있어 hermes 에 넘길 수 없다: ${cwd}`;
  const r = hermesPaths(process.execPath, childEnv(process.env), "C:\\task.txt", cwd, false, (s) => maskSecrets(s, [secret]));
  assert.ok("hold" in r);
  assert.equal(r.hold.includes(tail.slice(0, 35)), false);
  assert.ok(r.hold.includes("***"));
});
const rows = [
  { name: "claude tool", parser: "claude", secret: `Write ${toolTail}`, line: { type: "assistant", message: { content: [{ type: "tool_use", id: "a", name: "Write", input: { path: toolTail } }] } } },
  { name: "hermes tool", parser: "hermes", secret: `Write ${toolTail}`, line: { type: "tool_use", name: "Write", input: toolTail } },
  { name: "hermes error", parser: "hermes", secret: `Write: ${tail}`, line: { type: "tool_result", name: "Write", is_error: true, output: tail } },
  { name: "hermes system", parser: "hermes", secret: `system ${tail}`, line: { type: "system", subtype: tail } },
  { name: "codex warning", parser: "codex", secret: `경고: ${tail}`, line: { type: "item.completed", item: { type: "error", message: tail } } },
] as const;
for (const row of rows) test(`reject: ORB95 r4 A masks assembled ${row.name} before a cap`, () => {
  const shown: BrainEvent[] = [];
  const mask = (s: string) => maskSecrets(s, [row.secret]);
  const emit = (e: BrainEvent) => shown.push(e);
  const line = JSON.stringify(row.line);
  if (row.parser === "claude") parseClaudeLine(line, { session: null, model: null, final: null, lastText: "", events: 0 }, emit, mask);
  else if (row.parser === "hermes") parseHermesLine(line, { session: null, model: null, results: [], text: "", events: 0 }, emit, mask);
  else parseCodexLine(line, { session: null, lastText: "", events: 0, usage: null, failed: null, completed: false }, emit, mask);
  assert.equal(shown.length, 1);
  assert.equal(shown[0]?.text.includes(row.secret.slice(0, 35)), false, "a cross-field secret prefix escaped");
  assert.ok(shown[0]?.text.includes("***"));
});

for (const adapter of [claudeAdapter, hermesAdapter]) test(`reject: ORB95 r4 A ${adapter.kind} final error masks prefix and body before its cap`, async () => {
  const secret = `${adapter.kind === "hermes" ? "hermes" : "claude 오류"}: ${tail}`;
  const cwd = tmpDir();
  const script = join(cwd, "fake.mjs");
  const output = adapter.kind === "hermes" ? { type: "result", exit_code: 1, error: tail, text: "", tokens: { input: 1, output: 1 } }
    : { type: "result", subtype: "success", is_error: true, result: tail, usage: { input_tokens: 1, output_tokens: 1 } };
  writeFileSync(script, `console.log(${JSON.stringify(JSON.stringify(output))});`);
  const cli = join(cwd, process.platform === "win32" ? "fake.cmd" : "fake");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  const r = await adapter.run(profile({ kind: adapter.kind, cli }), { cwd, prompt: "fake" }, { ...process.env, ORBIT_TEST_TOKEN: secret });
  assert.equal(r.outcome, "failed");
  assert.equal(r.error?.includes(tail.slice(0, 35)), false);
  assert.ok(r.error?.includes("***"));
});

for (const mode of ["tool", "text", "api-error"] as const) test(`reject: ORB95 r4 A Orbit ${mode} masks before its cap`, async () => {
  const secret = mode === "tool" ? `write_file ${tail}` : mode === "api-error" ? `API 오류 400: ${tail}` : `prefix-${"q".repeat(2100)}`;
  const api = await mockApi((_b, n) => mode === "api-error" ? { status: 400, raw: tail }
    : mode === "tool" && n === 1 ? { json: aTool([{ name: "write_file", input: { path: tail, content: "x" } }]) }
      : { json: aText(mode === "text" ? secret : "done") });
  const shown: BrainEvent[] = [];
  try {
    const r = await orbitAdapter.run(profile({ kind: "orbit", permission: "read-only", envAllow: ["ANTHROPIC_API_KEY"], options: { api: "anthropic", baseUrl: api.url, model: "mock" } }),
      { cwd: tmpDir(), prompt: "fake", onEvent: (e) => shown.push(e) }, { ...process.env, ANTHROPIC_API_KEY: "orb95-fake-api-key", ORBIT_TEST_TOKEN: secret });
    const exported = JSON.stringify({ r, shown });
    assert.equal(exported.includes(secret.slice(0, 35)), false);
    assert.ok(exported.includes("***"));
  } finally { await api.close(); }
});

for (const path of ["README.md", "q".repeat(220), `${"q".repeat(220)}/../../orbit-probe-outside`]) test(`reject: ORB95 r4 B Orbit evidence ${path === "README.md" ? "whole inside" : path.includes("..") ? "capped outside" : "capped inside"} retains truncation`, async () => {
  const api = await mockApi((_b, n) => ({ json: n === 1 ? aTool([{ name: "write_file", input: { path, content: "x" } }]) : aText("done") }));
  const raw: BrainEvidence[] = [];
  try {
    const r = await orbitAdapter.run(profile({ kind: "orbit", permission: "read-only", envAllow: ["ANTHROPIC_API_KEY"], options: { api: "anthropic", baseUrl: api.url, model: "mock" } }),
      { cwd: tmpDir(), prompt: "fake", onEvidence: (e) => raw.push(e) }, { ...process.env, ANTHROPIC_API_KEY: "orb95-fake-api-key" });
    assert.equal(r.outcome, "completed");
    assert.equal(writeAttemptDenied(raw.map((e) => ({ kind: e.kind, text: e.rawText + (e.truncated ? "…" : ""), at: "" }))), path === "README.md");
    assert.equal(raw.find((e) => e.kind === "tool")?.truncated, path !== "README.md");
  } finally { await api.close(); }
});
