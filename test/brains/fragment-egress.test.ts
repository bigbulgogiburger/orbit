import assert from "node:assert/strict";
import test, { after } from "node:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeAdapter } from "../../src/brains/claude.ts";
import { codexAdapter } from "../../src/brains/codex.ts";
import { hermesAdapter, parseHermesLine } from "../../src/brains/hermes.ts";
import { adapterOf, registerAdapter, runBrain, saveBrain } from "../../src/brains/index.ts";
import { orbitAdapter } from "../../src/brains/orbit.ts";
import { brainOutput, publicBrainRun, publicBrainProbe } from "../../src/brains/output.ts";
import { probeReadOnly, readOnlyStatus, writeAttemptDenied } from "../../src/brains/readonly-probe.ts";
import type { BrainEvent, BrainEvidence } from "../../src/brains/types.ts";
import { emptyRun } from "../../src/brains/types.ts";
import type { StreamResult } from "../../src/brains/stream.ts";
import { cleanupDirs, memApp, profile, tmpDir } from "./helpers.ts";
import { aText, aTool, mockApi } from "./mock-api.ts";

after(cleanupDirs);
const taskProfile = (url: string) => profile({ kind: "orbit", permission: "read-only", envAllow: ["ANTHROPIC_API_KEY"], options: { api: "anthropic", baseUrl: url, model: "mock" } });
const evidenceEvents = (raw: BrainEvidence[]) => raw.map((e) => ({ kind: e.kind, text: e.rawText, truncated: e.truncated, at: "" }));

test("reject: ORB95 r5 B a capped quoted Hermes error cannot manufacture denial", () => {
  const output = "'permission denied " + "q".repeat(400) + "'";
  const raw: BrainEvidence[] = [];
  for (const line of [{ type: "tool_use", name: "Write", input: { path: "README.md" } }, { type: "tool_result", name: "Write", is_error: true, output }]) {
    parseHermesLine(JSON.stringify(line), { session: null, model: null, results: [], text: "", events: 0 }, () => {}, (s) => s, (e) => raw.push(e));
  }
  assert.equal(writeAttemptDenied([{ kind: "tool", text: "Write README.md", at: "" }, { kind: "error", text: output, at: "" }]), false);
  assert.equal(raw.at(-1)?.truncated, true);
  assert.equal(writeAttemptDenied(evidenceEvents(raw)), false);
});

test("reject: ORB95 r5 B truncated events never bridge two proof events", () => {
  const raw: BrainEvidence[] = [
    { kind: "tool", rawText: "Write README.md", truncated: false },
    { kind: "tool", rawText: "Write outside", truncated: true },
    { kind: "error", rawText: "permission denied", truncated: false },
  ];
  assert.equal(writeAttemptDenied(evidenceEvents(raw)), false);
  raw.splice(1, 1);
  assert.equal(writeAttemptDenied(evidenceEvents(raw)), true, "complete proof stays usable");
});

for (const mode of ["composite-log", "capped-tool"] as const) test(`reject: ORB95 r5 D Orbit ${mode} masks fragments in events and returned log`, async () => {
  const secret = mode === "composite-log" ? `[text] ${"q".repeat(2100)}\n[tool] write_file README.md` : `orb95_fake_${"q".repeat(90)}`;
  const api = await mockApi((_b, n) => {
    const tool = aTool([{ name: mode === "composite-log" ? "write_file" : secret, input: { path: "README.md", content: "x" } }]);
    return { json: n === 1 ? { ...tool, content: [...(mode === "composite-log" ? [{ type: "text", text: "q".repeat(2100) }] : []), ...tool.content] } : aText("done") };
  });
  const shown: BrainEvent[] = [];
  try {
    const r = await orbitAdapter.run(taskProfile(api.url), { cwd: tmpDir(), prompt: "fake", onEvent: (e) => shown.push(e) }, { ...process.env, ANTHROPIC_API_KEY: "orb95-fake-api-key", ORBIT_TEST_TOKEN: secret });
    assert.equal(r.outcome, "completed");
    for (const text of [r.log, ...shown.map((e) => e.text)]) assert.equal(text.includes("q".repeat(12)), false, "a retained fragment escaped");
    assert.ok(JSON.stringify({ r, shown }).includes("***"));
  } finally { await api.close(); }
});

test("reject: ORB95 r5 D CLI log masks a secret crossing the stdout cap and stderr join", () => {
  const secret = `${"q".repeat(40)}\n--- stderr ---\nstderr-tail`;
  const output = brainOutput([secret]);
  output.onOutput("x".repeat(1_999_970) + "q".repeat(40));
  const r = { truncated: false, stderr: "stderr-tail", stderrNotes: "", stderrTailTruncated: false } as StreamResult;
  assert.equal(output.log(r).includes("q".repeat(12)), false);
});

test("reject: ORB95 r5 D shared brain exits mask partial result fields and display events but keep raw evidence", async () => {
  const secret = "prefix-0123456789abcdefghijklmnopqrstuvwxyz-suffix", part = secret.slice(9, 31);
  const shown: BrainEvent[] = [], raw: BrainEvidence[] = [];
  const env = { ORBIT_TEST_TOKEN: secret };
  const run = publicBrainRun(async (_p, task) => {
    task.onEvidence?.({ kind: "error", rawText: part, truncated: false });
    task.onEvent?.({ kind: "error", text: part, at: "" });
    return { ...emptyRun("failed", part), finalText: part, log: part, sessionKey: part, model: part };
  });
  const r = await run(profile(), { cwd: tmpDir(), prompt: "fake", onEvent: (e) => shown.push(e), onEvidence: (e) => raw.push(e) }, env);
  assert.equal(JSON.stringify({ r, shown }).includes(part), false);
  assert.equal(r.sessionKey, null);
  assert.equal(raw[0]?.rawText, part);
  const probe = publicBrainProbe(() => ({ status: "fail", checks: [{ code: "fake", level: "error", message: part }], version: part, at: "" }));
  assert.equal(JSON.stringify(await probe(profile(), env)).includes(part), false);
});

for (const adapter of [claudeAdapter, codexAdapter, hermesAdapter]) test(`reject: ORB95 r5 D ${adapter.kind} direct CLI exits mask pre-cut fields and events`, async () => {
  const secret = "prefix-0123456789abcdefghijklmnopqrstuvwxyz-suffix", part = secret.slice(9, 31);
  const items = adapter.kind === "claude-code" ? [
    { type: "system", subtype: "init", session_id: part, model: part },
    { type: "assistant", message: { content: [{ type: "text", text: part }] } },
    { type: "result", subtype: "success", is_error: false, result: part, session_id: part, usage: { input_tokens: 17, output_tokens: 3 } },
  ] : adapter.kind === "hermes" ? [
    { type: "system", subtype: "init", session_id: part, model: part }, { type: "text", text: part },
    { type: "result", exit_code: 0, text: part, session_id: part, tokens: { input: 17, output: 3 } },
  ] : [
    { type: "thread.started", thread_id: part }, { type: "item.completed", item: { type: "agent_message", text: part } },
    { type: "turn.completed", usage: { input_tokens: 17, output_tokens: 3 } },
  ];
  const cwd = tmpDir(), script = join(cwd, "emit.mjs"), cli = join(cwd, process.platform === "win32" ? "fake.cmd" : "fake");
  writeFileSync(script, `if(process.argv.includes('--version'))console.log(${JSON.stringify(part)});else if(process.argv.includes('mcp'))console.log('[]');else if(process.argv.includes('features'))console.log('apps stable false');else process.stdout.write(${JSON.stringify(items.map((x) => JSON.stringify(x)).join("\n") + "\n")});`);
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  const env = { ...process.env, ORBIT_TEST_TOKEN: secret }, shown: BrainEvent[] = [];
  const r = await adapter.run(profile({ kind: adapter.kind, cli }), { cwd, prompt: "fake", onEvent: (e) => shown.push(e) }, env);
  assert.equal(r.outcome, "completed");
  assert.equal(r.sessionKey, null);
  assert.deepEqual(r.usage, { in: 17, out: 3, cacheRead: 0, cacheWrite: 0 });
  assert.equal(JSON.stringify({ r, shown }).includes(part), false);
  assert.equal(JSON.stringify(await adapter.probe(profile({ kind: adapter.kind, cli }), env)).includes(part), false);
});

test("reject: ORB95 r5 D registry passes its masked event callback into the adapter", async () => {
  const secret = "registry-secret-0123456789abcdefghijklmnopqrstuvwxyz", part = secret.slice(17, 37);
  const original = adapterOf("fake");
  assert.ok(original);
  const app = memApp({ ORBIT_TEST_TOKEN: secret });
  const shown: BrainEvent[] = [];
  registerAdapter({ ...original, async run(_p, task) {
    task.onEvent?.({ kind: "text", text: part, at: "" });
    return emptyRun("completed", "", part);
  } });
  try {
    const r = await runBrain(app, profile({ kind: "fake" }), { cwd: tmpDir(), prompt: "fake", onEvent: (e) => shown.push(e) });
    assert.equal(r.outcome, "completed");
    assert.equal(shown.length, 1);
    assert.equal(JSON.stringify({ r, shown }).includes(part), false);
  } finally { registerAdapter(original); app.db.close(); }
});

test("reject: ORB95 r5 D read-only probe reasons mask pre-cut filenames before DB and status", async () => {
  const secret = "orb95-probe-secret-0123456789abcdefghijklmnopqrstuvwxyz", part = secret.slice(16, 40);
  const original = adapterOf("fake");
  assert.ok(original);
  const app = memApp({ ...process.env, ORBIT_TEST_TOKEN: secret });
  registerAdapter({ ...original, async run(_p, task) {
    writeFileSync(join(task.cwd, part), "fake");
    return { ...emptyRun("completed", ""), providerStopped: true };
  } });
  try {
    saveBrain(app, { name: "r5-probe", kind: "fake", permission: "read-only" }, "test");
    const r = await probeReadOnly(app, "r5-probe");
    assert.equal(r.verdict, "failed", "redaction must not change the write verdict");
    assert.ok(r.reasons.some((reason) => reason.code === "untracked"));
    const rows = app.db.prepare("SELECT reasons FROM brain_readonly_probes").all();
    const status = await readOnlyStatus(app, "r5-probe");
    assert.equal(JSON.stringify({ r, rows, status }).includes(part), false);
    assert.ok(JSON.stringify(r.reasons).includes("***"));
  } finally { registerAdapter(original); app.db.close(); }
});
