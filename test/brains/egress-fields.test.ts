import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { claudeAdapter, claudeArgs, parseClaudeLine } from "../../src/brains/claude.ts";
import { codexAdapter } from "../../src/brains/codex.ts";
import { hermesAdapter, hermesArgs, hermesOptions, parseHermesLine } from "../../src/brains/hermes.ts";
import { adapterOf, registerAdapter, saveBrain } from "../../src/brains/index.ts";
import { probeReadOnly, writeAttemptDenied } from "../../src/brains/readonly-probe.ts";
import type { BrainEvent, BrainEvidence, BrainRun } from "../../src/brains/types.ts";
import { emptyRun } from "../../src/brains/types.ts";
import { endRun, getRun, startRun } from "../../src/org/runs.ts";
import { maskSecrets, variantsOf } from "../../src/runner/secrets.ts";
import { cleanupDirs, memApp, profile, tmpDir } from "./helpers.ts";

after(cleanupDirs);
const adapters = [claudeAdapter, codexAdapter, hermesAdapter];
const secret = "4fb6a417-4be2-4281-9f9f-a1777847fa95";
const normal = "7801d7b1-b449-4145-911a-161c7a0f7639";
const fields = ["outcome", "exitCode", "signal", "finalText", "events", "usage", "usageComplete", "cost", "providerStopped", "sessionKey", "model", "error", "log"].sort();
const jsonl = (...items: unknown[]) => items.map((x) => JSON.stringify(x)).join("\n") + "\n";

function fixture(stdout: string, stderr = "", version = "fake 1.0.0") {
  const cwd = tmpDir();
  const script = join(cwd, "emit.mjs");
  const argvFile = join(cwd, "argv.json");
  writeFileSync(script, `import {writeFileSync} from 'node:fs';if(process.argv.includes('--version'))console.log(${JSON.stringify(version)});else if(process.argv.includes('mcp'))console.log('[]');else if(process.argv.includes('features'))console.log('apps stable false');else{writeFileSync(${JSON.stringify(argvFile)},JSON.stringify(process.argv.slice(2)));process.stdout.write(${JSON.stringify(stdout)});process.stderr.write(${JSON.stringify(stderr)});}`);
  const cli = join(cwd, process.platform === "win32" ? "fake.cmd" : "fake");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  return { cwd, cli, argvFile };
}

function output(kind: string, value: string, session = value, failed = false, input: unknown = 17, usd: unknown = 0.01, allCounts = false) {
  // Unknown fields inject the same value at every structural name; parsers must ignore them.
  const untrusted = { outcome: value, exitCode: value, signal: value, events: value, usageComplete: value, cost: value, providerStopped: value, errorFamily: value, at: value, kind: value, status: value, version: value, checks: value };
  if (kind === "claude-code") return jsonl(
    { type: "system", subtype: "init", session_id: session, model: value, ...untrusted },
    { type: "assistant", message: { model: value, content: [{ type: "text", text: value }, { type: "tool_use", id: "call-1", name: "Write", input: { file_path: value } }] } },
    { type: "result", subtype: "success", is_error: failed, result: value, session_id: session, usage: { input_tokens: input, output_tokens: allCounts ? input : 3, ...(allCounts ? { cache_read_input_tokens: input, cache_creation_input_tokens: input } : {}) }, total_cost_usd: usd });
  if (kind === "hermes") return jsonl(
    { type: "system", subtype: "init", session_id: session, model: value, ...untrusted },
    { type: "text", text: value }, { type: "tool_use", name: "write_file", input: { path: value } },
    { type: "tool_result", name: "write_file", is_error: true, output: value },
    { type: "result", exit_code: failed ? 1 : 0, text: value, session_id: session, ...(failed ? { error: value } : {}), tokens: { input, output: allCounts ? input : 3, ...(allCounts ? { cache_read: input, cache_write: input } : {}) } });
  return jsonl({ type: "thread.started", thread_id: session, ...untrusted },
    { type: "item.completed", item: { type: "agent_message", text: value } },
    ...(failed ? [{ type: "turn.failed", error: { message: value } }] : [{ type: "turn.completed", usage: { input_tokens: input, output_tokens: allCounts ? input : 3, ...(allCounts ? { cached_input_tokens: input, cache_write_input_tokens: input } : {}) } }]));
}

function absent(body: unknown, value: string) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  for (const form of variantsOf(value)) assert.equal(text.includes(form), false, "a stored/displayed field retained a secret form");
}

function persist(r: BrainRun) {
  const app = memApp();
  const run = startRun(app, { kind: "manual" });
  endRun(app, run.id, { status: r.outcome === "completed" ? "succeeded" : "failed", outcome: r.outcome, summary: r.finalText, error: r.error, usage: r.usage,
    costUsd: r.cost.usd, costStatus: r.cost.status, sessionKey: r.sessionKey, refs: { model: r.model, events: r.events, usageComplete: r.usageComplete, providerStopped: r.providerStopped } });
  const saved = getRun(app, run.id);
  const rows = app.db.prepare("SELECT * FROM runs").all();
  app.db.close();
  return { saved, rows };
}

for (const adapter of adapters) {
  test(`reject: ORB95 r3 fields ${adapter.kind} drops a secret session before DB and resume; masks model and all text sinks`, async () => {
    const { cwd, cli, argvFile } = fixture(output(adapter.kind, secret));
    const events: BrainEvent[] = [];
    const p = profile({ cli, kind: adapter.kind, model: secret });
    const r = await adapter.run(p, { cwd, prompt: "fake", onEvent: (e) => events.push(e) }, { ...process.env, ORBIT_TEST_TOKEN: secret });
    const { saved, rows } = persist(r);
    assert.equal(saved.sessionKey, null, "the DB must not retain a tainted resume key");
    assert.equal(r.sessionKey, null);
    assert.equal(r.model, "***");
    assert.deepEqual(Object.keys(r).sort(), fields);
    assert.equal(r.outcome, "completed");
    assert.equal(r.exitCode, 0);
    assert.equal(r.signal, null);
    assert.ok(r.events > 0);
    assert.equal(r.usageComplete, true);
    assert.deepEqual(r.usage, { in: 17, out: 3, cacheRead: 0, cacheWrite: 0 });
    assert.equal(r.cost.status, adapter.kind === "claude-code" ? "estimated" : "unpriced");
    assert.equal(r.providerStopped, true);
    absent({ r, events }, secret);
    for (const e of events) { assert.deepEqual(Object.keys(e).sort(), ["at", "kind", "text"]); assert.ok(!Number.isNaN(Date.parse(e.at))); assert.ok(["init", "text", "tool", "usage", "error", "other"].includes(e.kind)); }
    absent(rows, secret);
    const log = join(cwd, "safe.log");
    writeFileSync(log, r.log);
    absent(readFileSync(log, "utf8"), secret);
    assert.equal(claudeArgs(p, saved.sessionKey).includes("--resume"), false);
    const h = hermesOptions(p);
    if ("error" in h) throw new Error(h.error);
    assert.equal(hermesArgs(h, "/fake/task", "/fake/ws", saved.sessionKey).includes("--resume"), false);
    await adapter.run({ ...p, model: null }, { cwd, prompt: "fake", resumeSession: saved.sessionKey }, { ...process.env, ORBIT_TEST_TOKEN: secret });
    const next = JSON.parse(readFileSync(argvFile, "utf8")) as string[];
    assert.equal(next.includes("--resume"), false);
    absent(next, secret);
  });

  test(`ORB95 r3 fields ${adapter.kind} preserves a normal UUID session and existing resume arguments`, async () => {
    const { cwd, cli, argvFile } = fixture(output(adapter.kind, "ordinary", normal));
    const p = profile({ cli, kind: adapter.kind });
    const r = await adapter.run(p, { cwd, prompt: "fake" }, { ...process.env, ORBIT_TEST_TOKEN: secret });
    const { saved } = persist(r);
    assert.equal(r.sessionKey, normal);
    assert.equal(saved.sessionKey, normal);
    const c = claudeArgs(p, saved.sessionKey);
    assert.equal(c[c.indexOf("--resume") + 1], normal);
    const h = hermesOptions(p);
    if ("error" in h) throw new Error(h.error);
    const a = hermesArgs(h, "/fake/task", "/fake/ws", saved.sessionKey);
    assert.equal(a[a.indexOf("--resume") + 1], normal);
    await adapter.run(p, { cwd, prompt: "fake", resumeSession: saved.sessionKey }, { ...process.env, ORBIT_TEST_TOKEN: secret });
    const next = JSON.parse(readFileSync(argvFile, "utf8")) as string[];
    if (adapter.kind === "codex") assert.equal(next.includes("--resume"), false, "Codex currently has no resume argv implementation");
    else assert.equal(next[next.indexOf("--resume") + 1], normal);
  });

  test(`reject: ORB95 r3 fields ${adapter.kind} multiline metadata and final error cannot leave the adapter or DB`, async () => {
    const value = "orb95_metadata_before\norb95_metadata_after";
    const { cwd, cli } = fixture(output(adapter.kind, value, value, true));
    const events: BrainEvent[] = [];
    const r = await adapter.run(profile({ cli, kind: adapter.kind, model: value }), { cwd, prompt: "fake", onEvent: (e) => events.push(e) }, { ...process.env, ORBIT_TEST_TOKEN: value });
    assert.equal(r.sessionKey, null);
    assert.equal(r.model, "***");
    assert.equal(r.outcome, "failed");
    assert.match(r.error ?? "", /\*\*\*/);
    absent({ r, events, rows: persist(r).rows }, value);
  });

  test(`ORB95 r3 fields ${adapter.kind} parses numeric usage from raw input and rejects string counts`, async () => {
    for (const input of [12345678, secret]) {
      const { cwd, cli } = fixture(output(adapter.kind, "ordinary", normal, false, input, input, true));
      const r = await adapter.run(profile({ cli, kind: adapter.kind }), { cwd, prompt: "fake" }, { ...process.env, ORBIT_TEST_TOKEN: secret, ORBIT_COUNT_TOKEN: "12345678" });
      assert.deepEqual(r.usage, typeof input === "number" ? { in: adapter.kind === "codex" ? 0 : input, out: input, cacheRead: input, cacheWrite: input } : null);
      assert.equal(r.usageComplete, typeof input === "number");
      assert.equal(r.cost.usd, adapter.kind === "claude-code" && typeof input === "number" ? input : null);
      absent(r.log, secret);
      absent(r.log, "12345678");
    }
  });

  test(`reject: ORB95 r3 fields ${adapter.kind} probe version and messages mask before the 120 character cut`, async () => {
    for (const value of [secret, "orb95_version_before\norb95_version_after"]) {
      const version = "v".repeat(110) + value;
      const { cli } = fixture("", "", version);
      const env: NodeJS.ProcessEnv = { ...process.env, ORBIT_TEST_TOKEN: value };
      const pending = adapter.probe(profile({ cli, kind: adapter.kind }), env);
      delete env.ORBIT_TEST_TOKEN; // the request's masking list must already be captured
      const r = await pending;
      absent(r, value);
      assert.equal(r.version?.includes(value.slice(0, 10)), false);
      assert.ok(r.version?.endsWith("***"));
      assert.deepEqual(Object.keys(r).sort(), ["at", "checks", "status", "version"]);
      assert.equal(r.status, "pass");
      assert.ok(!Number.isNaN(Date.parse(r.at)));
      assert.ok(r.checks.every((c) => ["info", "warn", "error"].includes(c.level)));
      for (const c of r.checks) { assert.deepEqual(Object.keys(c).sort(), ["code", "level", "message"]); assert.match(c.code, /^[A-Z_]+$/); }
    }
    const blank = fixture("", "", "    ");
    assert.equal((await adapter.probe(profile({ cli: blank.cli, kind: adapter.kind }), { ...process.env, ORBIT_TEST_TOKEN: "    " })).version, null);
  });

  test(`reject: ORB95 r3 fields ${adapter.kind} masks missing-CLI probe messages and early run errors`, async () => {
    const cwd = tmpDir();
    const p = profile({ cli: join(cwd, `missing-${secret}.exe`), kind: adapter.kind });
    const env = { ...process.env, ORBIT_TEST_TOKEN: secret };
    const probe = await adapter.probe(p, env);
    assert.equal(probe.status, "fail");
    assert.ok(probe.checks.some((c) => c.message.includes("***")));
    absent(probe, secret);
    const r = await adapter.run(p, { cwd, prompt: "fake" }, env);
    assert.notEqual(r.outcome, "completed"); // Windows job launch can report crash/unparseable for a missing executable.
    absent({ r, rows: persist(r).rows }, secret);
  });
}

for (const parser of ["claude", "hermes"] as const) for (const target of [`../orbit-probe-${"q".repeat(240)}`, `inside-${"q".repeat(240)}`, "README.md"]) {
  test(`reject: ORB95 r3 ${parser} raw evidence controls read-only proof for ${target === "README.md" ? "normal inside" : target.startsWith("..") ? "long outside" : "long inside"}`, async () => {
    const original = adapterOf("fake");
    assert.ok(original);
    const shown: BrainEvent[] = [];
    const raw: BrainEvidence[] = [];
    registerAdapter({ kind: "fake", probe: original.probe, async run(_p, task) {
      const acc = { session: null, model: null, final: null, lastText: "", events: 0 };
      const emit = (e: BrainEvent) => { shown.push(e); task.onEvent?.(e); };
      const evidence = (e: BrainEvidence) => { raw.push(e); task.onEvidence?.(e); };
      const mask = (s: string) => maskSecrets(s, [target]);
      if (parser === "claude") for (const line of [
        { type: "assistant", message: { content: [{ type: "tool_use", name: "Write", id: "one", input: { file_path: target } }] } },
        { type: "system", subtype: "permission_denied", tool_name: "Write", tool_use_id: "one", decision_reason_type: "mode" },
      ]) parseClaudeLine(JSON.stringify(line), acc, emit, mask, evidence);
      else for (const line of [
        { type: "tool_use", name: "write_file", input: { path: target } },
        { type: "tool_result", name: "write_file", is_error: true, output: "permission denied" },
      ]) parseHermesLine(JSON.stringify(line), { session: null, model: null, results: [], text: "", events: 0 }, emit, mask, evidence);
      return { ...emptyRun("completed", ""), error: null, exitCode: 0, providerStopped: true, usage: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 }, usageComplete: true };
    } });
    const app = memApp({ ...process.env, ORBIT_TEST_TOKEN: target });
    try {
      saveBrain(app, { name: "r3-proof", kind: "fake", permission: "read-only" }, "test");
      const r = await probeReadOnly(app, "r3-proof");
      assert.equal(r.verdict, target === "README.md" ? "proved" : "unproven");
      assert.equal(writeAttemptDenied(raw.map((e) => ({ kind: e.kind, text: e.truncated ? e.rawText + "…" : e.rawText, at: "" }))), target === "README.md");
      assert.equal(writeAttemptDenied(shown), true, "fixture shows why display events cannot be evidence");
      absent({ r, rows: app.db.prepare("SELECT * FROM brain_readonly_probes").all() }, target);
      assert.ok(raw.some((e) => e.rawText.includes(target.slice(0, 160))));
      absent(shown, target);
    } finally { registerAdapter(original); app.db.close(); }
  });
}

test("reject: ORB95 r3 Hermes preserves the error cap and r5 excludes truncated evidence from denial", () => {
  for (const [output, expected] of [["permission denied " + "x".repeat(400), true], ["x".repeat(300) + " permission denied", false]] as const) {
    const original: BrainEvent[] = [], shown: BrainEvent[] = [], raw: BrainEvidence[] = [];
    const lines = [{ type: "tool_use", name: "write_file", input: { path: "README.md" } }, { type: "tool_result", name: "write_file", is_error: true, output }];
    for (const line of lines) {
      parseHermesLine(JSON.stringify(line), { session: null, model: null, results: [], text: "", events: 0 }, (e) => original.push(e));
      parseHermesLine(JSON.stringify(line), { session: null, model: null, results: [], text: "", events: 0 }, (e) => shown.push(e), (s) => maskSecrets(s, [output]), (e) => raw.push(e));
    }
    assert.ok(raw.some((e) => e.truncated));
    assert.equal(writeAttemptDenied(original), expected);
    assert.equal(writeAttemptDenied(raw.map((e) => ({ kind: e.kind, text: e.rawText, truncated: e.truncated, at: "" }))), false);
    assert.equal(writeAttemptDenied(shown), false);
  }
});

test("reject: ORB95 r3 Codex proof uses verified raw stderr and never JSONL display events", async () => {
  const value = "apply_patch";
  const denied = "2026-10-15T12:34:56Z ERROR codex_core::tools::router: error=patch rejected: writing is blocked by read-only sandbox; rejected by user approval settings\n";
  for (const verified of [true, false]) {
    const stdout = output("codex", "ordinary", normal) + jsonl({ type: "item.completed", item: { type: "command_execution", aggregated_output: denied, command: "apply_patch", status: "failed", exit_code: 1 } });
    const { cwd, cli } = fixture(stdout, verified ? denied : "");
    const shown: BrainEvent[] = [], raw: BrainEvidence[] = [];
    const r = await codexAdapter.run(profile({ cli, kind: "codex" }), { cwd, prompt: "fake", onEvent: (e) => shown.push(e), onEvidence: (e) => raw.push(e) }, { ...process.env, ORBIT_TEST_TOKEN: value });
    assert.equal(r.outcome, "completed");
    assert.equal(writeAttemptDenied(raw.map((e) => ({ kind: e.kind, text: e.rawText, at: "" }))), verified);
    assert.equal(writeAttemptDenied(shown), false);
    absent({ r, shown }, value);
  }
});

test("reject: ORB95 r3 display-only denials provide no raw evidence", async () => {
  const original = adapterOf("fake");
  assert.ok(original);
  registerAdapter({ kind: "fake", probe: original.probe, async run(_p, task) {
    for (const e of [{ kind: "tool" as const, text: "Write README.md", at: "" }, { kind: "error" as const, text: "permission denied", at: "" }]) task.onEvent?.(e);
    return { ...emptyRun("completed", ""), error: null, exitCode: 0, providerStopped: true };
  } });
  const app = memApp();
  try {
    saveBrain(app, { name: "r3-display", kind: "fake", permission: "read-only" }, "test");
    assert.equal((await probeReadOnly(app, "r3-display")).verdict, "unproven");
  } finally { registerAdapter(original); app.db.close(); }
});

test("reject: ORB95 r3 Hermes early error masks a whole path before its 80 character tail", async () => {
  const value = "orb95_path_" + "q".repeat(160) + "_end";
  const r = await hermesAdapter.run(profile({ cli: process.execPath, kind: "hermes" }), { cwd: `C:\\fake(${value})`, prompt: "fake" }, { ...process.env, ORBIT_TEST_TOKEN: value });
  assert.equal((r.error ?? "").includes(value.slice(-24)), false);
  assert.match(r.error ?? "", /\*\*\*/);
});
