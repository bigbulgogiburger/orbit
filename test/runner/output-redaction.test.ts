// ORB-91 r4: 바꾸지 않은 비밀을 Orbit 자신의 수집 상한·로그 처리가 노출하지 않는다.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { main } from "../../src/cli/main.ts";
import { openApp } from "../../src/daemon/daemon.ts";
import { createChannel } from "../../src/gateway/store.ts";
import { customCheck } from "../../src/heartbeat/routines.ts";
import { runCheck } from "../../src/runner/check.ts";
import { pinPolicy } from "../../src/runner/policy.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { runReview } from "../../src/runner/review.ts";
import { variantsOf } from "../../src/runner/secrets.ts";
import { cleanup, memApp } from "../web/helpers.ts";
import { cleanupAll, commit, initRepo, policyText, projectFiles, tmp } from "./helpers.ts";

after(cleanupAll);
after(cleanup);
const secret = `orb91_exact_secret_${"z".repeat(60)}`;
const env = (value: string) => ({ ...process.env, ORBIT_REVIEW_FIXTURE_SECRET: value });
const script = (stdout: string, stderr: string) => `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)});\n`;

async function review(stdout: string, stderr: string, value: string, maxOutputBytes?: number) {
  const { dir, head: base } = initRepo({ "a.txt": "one\n" });
  const head = commit(dir, { "a.txt": "two\n" });
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  const cli = join(home, "output.mjs");
  writeFileSync(cli, script(stdout, stderr));
  writeFileSync(join(home, "agents.json"), JSON.stringify({ schemaVersion: 0, default: "fake", agents: { fake: { cli: "node", argv: [cli], env: [], timeoutSec: 60, output: "codex-jsonl" } } }));
  const result = await runReview({ repoDir: dir, home, env: env(value), base, head, maxOutputBytes });
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("리뷰가 거절됨");
  assert.equal(result.review.status, "failed");
  return { result, log: readFileSync(result.logPath, "utf8") };
}

test("reject: ORB91-r4 review masks a literal multiline secret across broken JSON lines", async () => {
  const value = `orb91_fixture_\nsecret_${"z".repeat(16)}`;
  const { log } = await review(`{broken ${value}`, "", value);
  assert.equal(log.includes(value), false, "줄에 걸친 비밀 전체가 남았다");
  assert.ok(log.includes("{broken ***"));
});

test("reject: ORB91-r4 review masks a whole JSON-shaped secret before any cleanup", async () => {
  const value = '{"credential":"  orb91_json_exact_secret_123456  "}';
  const { log } = await review(value, "", value);
  assert.equal(log.includes("orb91_json_exact"), false, "JSON 문자열 정리가 전체 값 가림을 무효화함");
  assert.match(log, /--- stdout ---\n\*\*\*/);
});

test("ORB91-r4 review masks literal secrets in JSON keys and nested escaped JSON", async () => {
  const value = 'orb91_key_"secret"_\\path\nend-123456';
  const payload = JSON.stringify({ [value]: JSON.stringify({ nested: value }) });
  const { log } = await review(payload, "", value);
  for (const form of variantsOf(value)) assert.equal(log.includes(form), false, "키·중첩 문자열에 원래 비밀이 남음");
  assert.ok(log.includes("***"));
});

for (const channel of ["stdout", "stderr"] as const) {
  test(`reject: ORB91-r4 review ${channel} cap masks the trailing 32-character secret prefix`, async () => {
    const payload = channel === "stdout" ? JSON.stringify({ type: "error", message: `${"a".repeat(240)}${secret}` }) : `${"a".repeat(240)}${secret}`;
    const limit = payload.indexOf(secret) + 32;
    const { result, log } = await review(channel === "stdout" ? payload : "{}", channel === "stderr" ? payload : "", secret, limit);
    assert.match(result.review.notRunReason ?? "", /상한/);
    assert.equal(result.spend?.usage, null);
    assert.equal(log.includes(secret.slice(0, 8)), false, "수집 상한이 자른 비밀 앞부분이 남음");
  });
}

for (const channel of ["stdout", "stderr", "argv-utf8"] as const) {
  test(`reject: ORB91-r4 check ${channel} cap masks the saved output tail`, async () => {
    const value = channel === "argv-utf8" ? `orb91_exact_${"z".repeat(12)}한글_tail` : secret;
    const prefix = "a".repeat(240);
    const payload = `${prefix}${value}`;
    const stdout = channel === "stderr" ? "TAP version 13\n1..1\nok 1 - x\n# tests 1\n# pass 1\n# fail 0\n" : payload;
    const program = script(stdout, channel === "stderr" ? payload : "");
    const { dir, head } = initRepo(projectFiles(program));
    const home = tmp("orbit-home-");
    approveRepo({ home, repoDir: dir, now: new Date() });
    const cli = join(home, "output.mjs");
    writeFileSync(cli, program);
    const limit = channel === "argv-utf8" ? Buffer.byteLength(prefix + value.slice(0, value.indexOf("한"))) + 1 : prefix.length + 32;
    const o = await runCheck({ repoDir: dir, home, env: env(value), base: head, head, maxOutputBytes: limit, ...(channel === "argv-utf8" ? { wrap: async () => ({ cli: process.execPath, args: [cli] }) } : {}) });
    assert.equal(o.kind, "receipt");
    if (o.kind !== "receipt") throw new Error("검사가 거절됨");
    assert.notEqual(o.receipt.result, "passed");
    assert.equal(o.receipt.report.parsed, false);
    assert.equal(readFileSync(o.logPath, "utf8").includes(value.slice(0, 8)), false, "검사 로그에 잘린 비밀이 남음");
  });
}

test("ORB-415 CLI check masks configured channel values and unknown Telegram URL tokens before saving stderr", async () => {
  const home = tmp("orbit-home-");
  const configured = "1234567890:MockCheckChannelSecretABCDEFGH123456";
  const unknown = "9876543210:DifferentUnknownCheckSecret678901234";
  const fixtureEnv = { ...process.env, ORBIT_HOME: home, ORBIT_TG: configured };
  const app = openApp(home, fixtureEnv);
  try { createChannel(app, { kind: "telegram", name: "check fixture", config: { chatId: "123" }, secretEnv: "ORBIT_TG" }, "test"); }
  finally { app.db.close(); }
  const ordinary = "bot status failed";
  const stderr = `${ordinary}\nraw ${configured}\nhttps://api.telegram.org/bot${configured}/getMe\nhttps://api.telegram.org/bot${unknown}/getMe\n`;
  const program = `${script("", stderr)}process.exitCode = 1;\n`;
  const { dir, head } = initRepo(projectFiles(program));
  approveRepo({ home, repoDir: dir, now: new Date() });
  let output = "";
  const exit = await main(["check", "run", "--base", head, "--head", head, "--json"], {
    cwd: dir, env: fixtureEnv, out: (s) => { output += s; }, err: () => {},
  });
  assert.equal(exit, 1);
  const { logPath } = JSON.parse(output) as { logPath: string };
  const saved = readFileSync(logPath, "utf8").split("--- stderr ---").at(-1)!;
  assert.equal(saved.includes(configured), false, "설정한 채널 토큰이 stderr에 남았다");
  assert.equal(saved.includes(unknown), false, "미등록 Telegram URL 토큰이 stderr에 남았다");
  assert.ok(saved.includes(ordinary));
  assert.ok(saved.includes("raw ***"));
  assert.ok(saved.includes("https://api.telegram.org/***/getMe"));
});

test("reject: ORB91-r4 routine cap masks output before joining streams and slicing its tail", async () => {
  const bytes = 1024 * 1024;
  const program = `process.stdout.write("a".repeat(${bytes - 32}) + ${JSON.stringify(secret)});\n`;
  const { dir, head } = initRepo(projectFiles(program));
  const app = memApp();
  app.env = env(secret);
  const entry = approveRepo({ home: app.home, repoDir: dir, now: new Date() });
  pinPolicy(app.home, entry.rootCommit, policyText());
  const result = await customCheck(app, { path: dir, rootCommit: entry.rootCommit }, head, "test");
  assert.equal(JSON.stringify(result.details).includes(secret.slice(0, 8)), false, "정기 점검에 잘린 비밀이 남음");
  assert.ok(result.details.some((s) => s.includes("***")));
});
