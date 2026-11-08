import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { readContext } from "../../src/runner/context.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { runReview, type ReviewOptions } from "../../src/runner/review.ts";
import { cleanupAll, commit, initRepo, tmp, writeStructuredAgent } from "./helpers.ts";

after(cleanupAll);
const secret = "orb95-fake-0123456789abcdefghijklmnopqrstuvwxyz-suffix", part = secret.slice(14, 38);
async function scenario() {
  const { dir } = initRepo({ "seed.txt": "seed\n" });
  const base = commit(dir, { "a.txt": "one\n" }, "base");
  const head = commit(dir, { "a.txt": "two\n" }, "change");
  const home = tmp("orbit-r5-review-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeStructuredAgent(home, "text", JSON.stringify({ findings: [{ required: true, text: part }] }));
  const opts: ReviewOptions = { repoDir: dir, home, base, head, env: { ...process.env, ORBIT_TEST_TOKEN: secret } };
  const read = (await readContext(opts));
  if (!read.ok) throw new Error(read.message);
  return { opts, ctx: read.ctx };
}

test("reject: ORB95 r5 D review masks fragments in returned fields, notes and saved JSON/log", async () => {
  const { opts, ctx } = (await scenario());
  const file = join(opts.home, "agents.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  config.agents.fake.model = part;
  writeFileSync(file, JSON.stringify(config));
  const r = await runReview({ ...opts, readContext: () => ({ ok: true, ctx: { ...ctx, baseNote: part } }) });
  assert.equal(r.kind, "review");
  assert.equal(r.review.status, "succeeded");
  assert.equal(r.status.state, "FINDINGS");
  assert.equal(JSON.stringify(r).includes(part), false);
  assert.equal(readFileSync(r.logPath, "utf8").includes(part), false);
  assert.equal(readFileSync(r.reviewPath, "utf8").includes(part), false);
});

test("reject: ORB95 r5 D review refuses partial secret identity metadata before calling the CLI", async () => {
  const { opts, ctx } = (await scenario());
  const marker = join(opts.home, "called");
  const file = join(opts.home, "agents.json");
  const config = JSON.parse(readFileSync(file, "utf8"));
  const script = join(opts.home, "mark.cjs");
  writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(marker)},'called')`);
  config.agents.fake.argv = [script];
  writeFileSync(file, JSON.stringify(config));
  const fragment = ctx.headCommit.slice(0, 20);
  const r = await runReview({ ...opts, env: { ...opts.env, ORBIT_TEST_TOKEN: `${fragment}-unseen-tail` } });
  assert.equal(r.kind, "refused");
  assert.equal(r.code, "SECRET_METADATA");
  assert.equal(JSON.stringify(r).includes(fragment), false);
  assert.equal(existsSync(marker), false);
});

test("reject: ORB95 r5 D review early refusal masks an already cut diagnostic", async () => {
  const { opts } = (await scenario());
  const r = await runReview({ ...opts, readContext: () => ({ ok: false, code: "BAD_REV", message: `bad ${part}` }) });
  assert.equal(r.kind, "refused");
  assert.equal(r.message, "bad ***");
});
