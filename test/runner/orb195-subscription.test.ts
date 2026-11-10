import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { runReview } from "../../src/runner/review.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { cleanupAll, commit, initRepo, tmp } from "./helpers.ts";

after(cleanupAll);
test("ORB-195-review-subscription: exact Claude executable gets only a declared token; other CLI is rejected", async () => {
  const { dir, head: base } = initRepo({ "a.txt": "one\n" }); const head = commit(dir, { "a.txt": "two\n" }, "fixture");
  const home = tmp("orb195-review-home-"); approveRepo({ home, repoDir: dir, now: new Date() });
  const bin = tmp("orb195-review-cli-"); const script = join(bin, "fixture.mjs");
  const token = "CLAUDE_CODE_OAUTH_TOKEN"; const value = "fixture-subscription-review-only-0123456789";
  writeFileSync(script, `console.log(JSON.stringify({findings:[{required:false,text:'oauth='+String(process.env.${token}!==undefined)}]}));`);
  const cli = join(bin, process.platform === "win32" ? "Claude.CMD" : "claude");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  const configure = (program: string, env: string[]) => writeFileSync(join(home, "agents.json"), JSON.stringify({ schemaVersion: 0, default: "fixture", agents: { fixture: { cli: program, argv: [], env } } }));
  const go = () => runReview({ repoDir: dir, base, head, home, env: { ...childEnv(process.env), [token]: value } });
  configure(cli, [token]); const allowed = await go(); assert.equal(allowed.kind, "review");
  if (allowed.kind !== "review") return;
  assert.equal(allowed.review.status, "succeeded"); assert.equal(allowed.review.findings[0]?.text, "oauth=true");
  assert.ok(!readFileSync(allowed.logPath, "utf8").includes(value)); assert.ok(!readFileSync(allowed.reviewPath, "utf8").includes(value));
  configure(cli, []); const omitted = await go(); assert.equal(omitted.kind, "review");
  if (omitted.kind === "review") { assert.equal(omitted.review.status, "succeeded"); assert.equal(omitted.review.findings[0]?.text, "oauth=false"); }
  configure(process.execPath, [token]); const rejected = await go(); assert.equal(rejected.kind, "refused");
  if (rejected.kind === "refused") { assert.equal(rejected.code, "BAD_AGENTS"); assert.match(rejected.message, /구독 로그인 토큰/); }
});
