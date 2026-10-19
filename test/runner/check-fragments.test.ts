import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { runCheck } from "../../src/runner/check.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { cleanupAll, initRepo, projectFiles, tapScript, tmp } from "./helpers.ts";

after(cleanupAll);
const secret = "orb95_check_0123456789abcdefghijklmnopqrstuvwxyz_suffix";
const part = "456789abcdefghijklmnopqr";

for (const failed of [false, true]) test(`reject: ORB95 r6 check stderr fragment is absent from log receipt and status; ${failed ? "failure" : "pass"} verdict stays raw`, async () => {
  const script = `process.stderr.write(${JSON.stringify(part)});\n${tapScript(failed ? { pass: 1, fail: 1 } : { pass: 2 }, failed ? 1 : 0)}`;
  const { dir } = initRepo(projectFiles(script));
  const home = tmp("orbit-r6-check-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  const r = await runCheck({ repoDir: dir, home, env: { ...process.env, ORBIT_TEST_TOKEN: secret } });
  assert.equal(r.kind, "receipt");
  assert.equal(r.receipt.result, failed ? "failed" : "passed");
  assert.equal(r.status.state, failed ? "FAILED" : "PASS");
  assert.equal(r.verdict.verdict, failed ? "HOLD" : "PASS");
  assert.deepEqual(r.receipt.report.counts, { run: 2, passed: failed ? 1 : 2, failed: failed ? 1 : 0, skipped: 0 });
  for (const text of [readFileSync(r.logPath, "utf8"), readFileSync(r.receiptPath, "utf8"), JSON.stringify(r)]) {
    assert.equal(text.includes(part), false, "child stderr fragment escaped the check exit");
  }
  assert.ok(readFileSync(r.logPath, "utf8").includes("***"));
});
