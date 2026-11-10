import assert from "node:assert/strict";
import cp from "node:child_process";
import { chmodSync, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import { claudeAdapter } from "../../src/brains/claude.ts";
import { codexAdapter } from "../../src/brains/codex.ts";
import { fingerprintOf, fingerprintOfAsync } from "../../src/brains/readonly-probe.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { runReview } from "../../src/runner/review.ts";
import { cleanupAll, commit, initRepo, tmp } from "../runner/helpers.ts";
import { cleanupDirs, profile } from "./helpers.ts";
import { FAKE_KEY, modelFixture, productionApp } from "./orb195-helpers.ts";

after(() => { cleanupDirs(); cleanupAll(); });
const names = ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"];
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const restorePlatform = () => Object.defineProperty(process, "platform", platform);
const setPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, "platform", { ...platform, value });
const helperSource = (trace: string, found: string) => `require('node:fs').writeFileSync(${JSON.stringify(trace)},JSON.stringify(${JSON.stringify(names)}.filter(n=>process.env[n]!==undefined))); console.log(${JSON.stringify(found)});`;

for (const branch of ["win32", "linux"] as const) test(`ORB-195-FIX3 review ${branch} lookup gets no allowed secrets while the named Claude child does`, async () => {
  const { dir, head: base } = initRepo({ "a.txt": "one\n" }); const head = commit(dir, { "a.txt": "two\n" }, "fixture");
  const home = tmp("orb195-fix3-review-"); approveRepo({ home, repoDir: dir, now: new Date() });
  const bin = tmp("orb195-fix3-bin-"); const trace = join(bin, "lookup.json"), script = join(bin, "review.mjs");
  writeFileSync(script, `console.log(JSON.stringify({findings:[{required:false,text:JSON.stringify(${JSON.stringify(names)}.filter(n=>process.env[n]!==undefined))}]}));`);
  const cli = join(bin, process.platform === "win32" ? "claude.cmd" : "claude");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  writeFileSync(join(home, "agents.json"), JSON.stringify({ schemaVersion: 0, default: "fixture", agents: { fixture: { cli: "claude", argv: [], env: names } } }));
  const env = { ...childEnv(process.env), PATH: `${bin}${process.platform === "win32" ? ";" : ":"}${childEnv(process.env).PATH ?? ""}`, ...Object.fromEntries(names.map(n => [n, FAKE_KEY])) };
  const original = cp.execFile; const seen: string[] = [];
  const spy = mock.method(cp, "execFile", function (...args: unknown[]) {
    if (args[0] !== "where" && args[0] !== "which") return Reflect.apply(original, cp, args);
    seen.push(String(args[0])); restorePlatform();
    // 요청된 where/which를 실제 Node 가짜 찾기 자식으로 대체한다. 그 자식은 이름만 기록한다.
    return Reflect.apply(original, cp, [process.execPath, ["-e", helperSource(trace, cli)], args[2], args[3]]);
  });
  syncBuiltinESMExports();
  try {
    const result = await runReview({ repoDir: dir, base, head, home, env, get maxDiffChars() { setPlatform(branch); return 400000; } });
    assert.equal(result.kind, "review");
    if (result.kind !== "review") return;
    assert.equal(result.review.status, "succeeded");
    assert.deepEqual(JSON.parse(result.review.findings[0]?.text ?? "null"), names);
    assert.deepEqual(seen, [branch === "win32" ? "where" : "which"]);
    assert.deepEqual(JSON.parse(readFileSync(trace, "utf8")), []);
  } finally { restorePlatform(); spy.mock.restore(); syncBuiltinESMExports(); }
});

for (const entry of ["claude-probe", "codex-probe", "fingerprint-sync", "fingerprint-async"] as const) test(`ORB-195-FIX3 ${entry}: non-Windows which gets no token or model key`, async () => {
  const kind = entry === "codex-probe" ? "codex" : "claude-code";
  const fixture = modelFixture(kind); const cli = kind === "codex" ? "codex" : "claude";
  const found = join(fixture.cwd, process.platform === "win32" ? `${cli}.cmd` : cli); copyFileSync(fixture.cli, found);
  if (process.platform !== "win32") chmodSync(found, 0o755);
  const parent = { ...childEnv(process.env), PATH: `${fixture.cwd}${process.platform === "win32" ? ";" : ":"}${childEnv(process.env).PATH ?? ""}`, ...Object.fromEntries(names.map(n => [n, FAKE_KEY])) };
  const app = productionApp({ env: parent }); const trace = join(fixture.cwd, "lookup.json");
  const p = profile({ kind, cli, auth: { mode: "env" }, envAllow: names });
  const original = cp.spawnSync; let lookups = 0;
  const spy = mock.method(cp, "spawnSync", function (...args: unknown[]) {
    if (args[0] !== "which") return Reflect.apply(original, cp, args);
    lookups++; restorePlatform();
    return Reflect.apply(original, cp, [process.execPath, ["-e", helperSource(trace, found)], args[2]]);
  });
  syncBuiltinESMExports();
  try {
    setPlatform("linux");
    if (entry === "claude-probe" || entry === "codex-probe") assert.equal((await (kind === "codex" ? codexAdapter : claudeAdapter).probe(p, app.env)).status, "pass");
    else if (entry === "fingerprint-sync") assert.match(fingerprintOf(app, p), /^[0-9a-f]{64}$/);
    else assert.match(await fingerprintOfAsync(app, p), /^[0-9a-f]{64}$/);
    assert.equal(lookups, 1); assert.deepEqual(JSON.parse(readFileSync(trace, "utf8")), []);
  } finally { restorePlatform(); spy.mock.restore(); syncBuiltinESMExports(); app.db.close(); }
});
