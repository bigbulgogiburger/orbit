// 단독 실행. 방어를 하나씩 약하게 바꿔 대응 시험 실패를 확인하고 반드시 원래 바이트로 돌린다.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const cases = [
  { name: "cli-login model-name block", file: "src/brains/env.ts", from: '    if (authOf(p).mode !== "env" && MODEL_KEY_NAMES.has(name.toUpperCase())) continue;', to: "    // mutation: old envAllow forwarding", test: "ORB-195-cli-login" },
  { name: "probe has zero vault key", file: "src/brains/claude.ts", from: "    const childEnv = brainEnv(env, p);", to: "    const childEnv = modelEnv(env, p) ?? brainEnv(env, p);", test: "ORB-195-vault-claude-code" },
  { name: "snapshot participates in masking", file: "src/brains/auth.ts", from: "  return [...secretValues(env), ...(value === null ? [] : [value])];", to: "  return [...secretValues(env)];", test: "ORB-195-persistence" },
  { name: "vault-key requires execution context before any CLI", file: "src/brains/env.ts", from: "    if (name === null || value === null) return null;", to: "    if (name === null || value === null) return env; // mutation: silently fall back to a keyless environment", test: "ORB-195-vault-guard", testFile: "test/brains/orb195-vault-guard.test.ts" },
];
for (const c of cases) {
  assert.ok(!existsSync("D:/orbit-wt/GATE-RUNNING"), "conductor gate is running; mutation probe must wait");
  const original = readFileSync(c.file);
  const body = original.toString("utf8");
  assert.equal(body.split(c.from).length, 2, "mutation anchor must occur exactly once");
  try {
    writeFileSync(c.file, body.replace(c.from, c.to));
    const result = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", "--test", "--test-concurrency=2", `--test-name-pattern=${c.test}`, c.testFile ?? "test/brains/orb195-auth.test.ts"], { encoding: "utf8", timeout: 90_000, windowsHide: true });
    const summary = /(?:#|ℹ) fail (\d+)/.exec(result.stdout ?? "");
    console.log(JSON.stringify({ check: c.test, status: result.status, failures: summary?.[1] ?? null }));
    assert.ok(result.status !== null && result.status !== 0 && Number(summary?.[1]) > 0, "mutation was not caught by an assertion");
    assert.ok((result.stdout ?? "").includes(c.test), "corresponding regression did not run");
    console.log(JSON.stringify({ mutation: c.name, test: c.test, exit: result.status, failures: Number(summary[1]), restored: true }));
  } finally { writeFileSync(c.file, original); }
}
