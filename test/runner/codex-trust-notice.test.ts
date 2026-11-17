import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { BUILTIN_AGENTS } from "../../src/runner/agents.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { runReview } from "../../src/runner/review.ts";
import { CODEX_SAMPLE, cleanupAll, commit, initRepo, tmp } from "./helpers.ts";

after(cleanupAll);

test("Codex 리뷰의 trust 모니터링은 콜백·CLI notes·저장 로그에 남고 리뷰 판정·읽기 전용 인자는 바뀌지 않는다", async (t) => {
  const { dir, head: base } = initRepo({ "a.txt": "one\n" });
  const head = commit(dir, { "a.txt": "two\n" }, "change");
  const home = tmp("orbit-trust-review-");
  const config = join(home, ".codex", "config.toml");
  mkdirSync(join(home, ".codex"));
  writeFileSync(config, "model='keep-model'\n");
  const script = join(home, "fake.mjs");
  writeFileSync(script, `import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
const args=process.argv.slice(2);
if(args.includes('mcp')) console.log('[]');
else if(args.includes('features')) console.log('apps stable false');
else {
 writeFileSync(${JSON.stringify(join(home, "seen.json"))},JSON.stringify(args));
 appendFileSync(${JSON.stringify(config)},"\\n[projects.'"+process.cwd()+"']\\ntrust_level='trusted'\\n");
 process.stdout.write(readFileSync(${JSON.stringify(CODEX_SAMPLE)},'utf8'));
}
`);
  const cli = join(home, process.platform === "win32" ? "codex.cmd" : "codex");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(cli, 0o755);
  approveRepo({ home, repoDir: dir, now: new Date() });
  const argv = [...BUILTIN_AGENTS.codex!.argv];
  writeFileSync(join(home, "agents.json"), JSON.stringify({ schemaVersion: 0, default: "x", agents: { x: { cli, argv, output: "codex-jsonl" } } }));
  const notices: string[] = [];
  const result = await runReview({ repoDir: dir, home, env: { ...process.env, HOME: home, USERPROFILE: home }, base, head, onCodexTrust: (n) => notices.push(n) });
  assert.equal(result.kind, "review");
  if (result.kind !== "review") throw new Error("unreachable");
  assert.equal(result.review.status, "succeeded", result.review.notRunReason ?? "");
  assert.equal(notices.length, 1);
  assert.deepEqual(result.notes, notices);
  assert.ok(readFileSync(result.logPath, "utf8").includes(notices[0]!));
  assert.match(readFileSync(config, "utf8"), /trust_level='trusted'/);
  const seen: string[] = JSON.parse(readFileSync(join(home, "seen.json"), "utf8"));
  assert.deepEqual(seen.slice(seen.indexOf("exec"), seen.indexOf("exec") + argv.length), argv);
  assert.equal(seen.some((x) => /bypass|yolo|ignore-user-config/.test(x)), false);
  const logs: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: string | Uint8Array) => { logs.push(String(chunk)); return true; });
  const again = await runReview({ repoDir: dir, home, env: { ...process.env, HOME: home, USERPROFILE: home }, base, head, onCodexTrust: () => { throw new Error("private review observation error"); } });
  assert.equal(again.kind, "review");
  if (again.kind !== "review") throw new Error("unreachable");
  assert.equal(again.review.status, "succeeded", "모니터링 기록 실패가 리뷰 결과를 덮었다");
  assert.equal(again.notes.length, 1);
  assert.equal(logs.filter((line) => line.includes("Codex")).length, 1);
  assert.equal(logs.join("").includes("private review observation error"), false);
  const rejected: unknown[] = [];
  const listener = (error: unknown) => { rejected.push(error); };
  process.on("unhandledRejection", listener);
  let finished = false;
  try {
    const asyncResult = await runReview({ repoDir: dir, home, env: { ...process.env, HOME: home, USERPROFILE: home }, base, head, onCodexTrust: async () => {
      await new Promise<void>((done) => setImmediate(done));
      finished = true;
      throw new Error("private async review observation error");
    } });
    assert.equal(finished, true, "리뷰 콜백의 Promise 반환을 버렸다");
    assert.equal(asyncResult.kind, "review");
    if (asyncResult.kind !== "review") throw new Error("unreachable");
    assert.equal(asyncResult.review.status, "succeeded");
    assert.equal(asyncResult.notes.length, 1);
    await new Promise<void>((done) => setImmediate(done));
    assert.equal(rejected.length, 0);
    assert.equal(logs.filter((line) => line.includes("Codex")).length, 2);
    assert.equal(logs.join("").includes("private async review observation error"), false);
  } finally { await new Promise<void>((done) => setImmediate(done)); process.off("unhandledRejection", listener); }
});
