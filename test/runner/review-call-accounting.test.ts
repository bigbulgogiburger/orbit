import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { approveRepo } from "../../src/runner/repos.ts";
import { runReview } from "../../src/runner/review.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { costOfRun, listCosts } from "../../src/budget/ledger.ts";
import { addRepo } from "../../src/org/projects.ts";
import { getRun } from "../../src/org/runs.ts";
import { reviewAsRun } from "../../src/web/gitcards.ts";
import { claudeOut, cleanupAll, codexOut, commit, initRepo, tmp } from "./helpers.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(cleanupAll);
after(cleanup);
function setup(stdout: string, output = "claude-json") {
  const { dir, head: base } = initRepo({ "a.txt": "one\n" });
  const head = commit(dir, { "a.txt": "two\n" }, "change");
  const home = tmp("orbit-r4-home-");
  const marker = join(home, "called");
  const script = join(home, "fake.mjs");
  writeFileSync(script, `import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(marker)},'called');process.stdout.write(${JSON.stringify(stdout)});`);
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeFileSync(join(home, "agents.json"), JSON.stringify({ schemaVersion: 0, default: "fake", agents: { fake: { cli: process.execPath, argv: [script], output } } }));
  return { marker, opts: { repoDir: dir, home, base, head, env: { ...process.env } } };
}

for (const secret of [".json", ".txt", "rev-", "chg-", "sha256:", "2040-01-02T03:04:05.000Z"]) test(`reject: ORB95 r4 C metadata ${secret} is checked before a child is called`, async () => {
  const { marker, opts } = setup(claudeOut());
  const r = await runReview({ ...opts, now: () => new Date("2040-01-02T03:04:05.000Z"), env: { ...opts.env, ORBIT_TEST_TOKEN: secret } });
  assert.equal(r.kind, "refused");
  assert.equal(r.code, "SECRET_METADATA");
  assert.equal(existsSync(marker), false, "the metadata rejection discarded a real invocation");
});

for (const output of ["claude-json", "codex-jsonl"] as const) test(`reject: ORB95 r4 C a called ${output} review keeps spend after rejecting its answer`, async () => {
  const { marker, opts } = setup(output === "claude-json" ? claudeOut({ result: "not a findings object" }) : codexOut({ answer: "not a findings object" }), output);
  const r = await runReview(opts);
  assert.equal(existsSync(marker), true);
  assert.equal(r.kind, "review");
  assert.equal(r.review.status, "failed");
  assert.ok(r.spend?.usage);
  assert.ok(r.spend.usage.in > 0 && r.spend.usage.out > 0);
  assert.match(readFileSync(r.logPath, "utf8"), /사용량 토큰 입력/);
});

for (const output of ["claude-json", "codex-jsonl"] as const) test(`reject: ORB95 r4 C a failed called ${output} review reaches the real run and ledger exactly once`, async () => {
  const { marker, opts } = setup(output === "claude-json" ? claudeOut({ result: "not a findings object" }) : codexOut({ answer: "not a findings object" }), output);
  const app = memApp({ home: opts.home });
  const project = addRepo(app, { repoDir: opts.repoDir, actor: "test" });
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const r = await reviewAsRun(app, opts.repoDir, "test", { base: opts.base, head: opts.head, projectId: project.id, trigger: "human" });
  assert.equal(existsSync(marker), true);
  assert.ok(r.runId);
  const run = getRun(app, r.runId);
  assert.equal(run.status, "failed");
  assert.ok(run.usage && run.usage.in > 0 && run.usage.out > 0);
  const ledger = costOfRun(app, run.id);
  assert.equal(ledger?.usageKnown, true);
  assert.equal(ledger?.inTok, run.usage.in);
  assert.equal(ledger?.outTok, run.usage.out);
  const costs = listCosts(app, { projectId: project.id, from: "2000-01-01", to: "2100-01-01" });
  assert.equal(costs.events.length, 1);
  assert.equal(costs.totals.runs, 1);
  assert.equal(costs.totals.unknownUsage, 0);
});
