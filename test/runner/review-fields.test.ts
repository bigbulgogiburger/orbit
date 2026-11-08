import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { readContext } from "../../src/runner/context.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { diffOf, sha256, treeOf } from "../../src/runner/git.ts";
import { loadAgents, pickAgent } from "../../src/runner/agents.ts";
import { instructionsFingerprint } from "../../src/runner/review-parse.ts";
import { runReview, type ReviewOptions } from "../../src/runner/review.ts";
import { readStructuredOutput } from "../../src/runner/review-output.ts";
import { maskSecrets, variantsOf } from "../../src/runner/secrets.ts";
import { claudeOut, cleanupAll, codexOut, commit, initRepo, tmp, writeStructuredAgent } from "./helpers.ts";

after(cleanupAll);
const secret = "orb95-review-secret-ABCDEF012345";

async function scenario(answer = JSON.stringify({ findings: [{ required: true, text: secret }] })) {
  const { dir } = initRepo({ "seed.txt": "seed\n" });
  const base = commit(dir, { "a.txt": "one\n" }, "base after root");
  const head = commit(dir, { "a.txt": "two\n" }, "change");
  const home = tmp("orbit-r3-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeStructuredAgent(home, "text", answer);
  const opts: ReviewOptions = { repoDir: dir, home, base, head, env: { ...process.env, ORBIT_TEST_TOKEN: secret } };
  const read = (await readContext(opts));
  if (!read.ok) throw new Error(read.message);
  return { opts, ctx: read.ctx };
}

function config(home: string, edit: (entry: Record<string, unknown>) => void) {
  const file = join(home, "agents.json");
  const v = JSON.parse(readFileSync(file, "utf8"));
  edit(v.agents.fake);
  writeFileSync(file, JSON.stringify(v));
}

function absent(body: unknown, value = secret) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  for (const form of variantsOf(value)) assert.equal(text.includes(form), false, "review egress retained a secret form");
}

test("reject: ORB95 r3 review fields mask agent model, CLI, findings, log and returned notes before saving", async () => {
  const { opts, ctx } = (await scenario());
  const cli = join(tmp("orbit-r3-cli-"), `fake-${secret}${process.platform === "win32" ? ".cmd" : ""}`);
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  config(opts.home, (p) => { p.cli = cli; p.model = secret; });
  const r = await runReview({ ...opts, readContext: () => ({ ok: true, ctx: { ...ctx, baseNote: secret } }) });
  assert.equal(r.kind, "review");
  assert.equal(r.review.agent?.model, "***");
  assert.ok(r.review.agent?.cli.includes("***"));
  assert.deepEqual(r.notes, ["***"]);
  assert.equal(r.review.findings[0]?.text, "***");
  assert.equal(r.status.state, "FINDINGS", "masking names must not change current-record matching");
  absent(r);
  absent(readFileSync(r.reviewPath, "utf8"));
  absent(readFileSync(r.logPath, "utf8"));
  assert.deepEqual(Object.keys(r).sort(), ["kind", "logPath", "notes", "review", "reviewPath", "spend", "status"]);
});

test("reject: ORB95 r3 review fields mask both stored reason and status reason when CLI is missing", async () => {
  const { opts } = (await scenario());
  config(opts.home, (p) => { p.cli = join(tmp("orbit-r3-missing-"), secret); p.model = secret; });
  const r = await runReview(opts);
  assert.equal(r.kind, "review");
  assert.equal(r.review.status, "not-run");
  assert.equal(r.status.state, "NOT_RUN");
  assert.match(r.review.notRunReason ?? "", /\*\*\*/);
  assert.match(r.status.reason ?? "", /\*\*\*/);
  absent({ r, saved: readFileSync(r.reviewPath, "utf8"), log: readFileSync(r.logPath, "utf8") });
});

for (const branch of ["context", "unknown-agent", "bad-agents"] as const) test(`reject: ORB95 r3 review fields mask refused message in ${branch}`, async () => {
  const { opts } = (await scenario());
  let request: ReviewOptions = opts;
  if (branch === "context") request = { ...opts, readContext: () => ({ ok: false, code: "BAD_REV", message: `bad ${secret}` }) };
  if (branch === "unknown-agent") request = { ...opts, agent: secret };
  if (branch === "bad-agents") {
    writeFileSync(join(opts.home, "agents.json"), JSON.stringify({ schemaVersion: 0, agents: { [secret]: { cli: "bad;cli" } } }));
  }
  const r = await runReview(request);
  assert.equal(r.kind, "refused");
  absent(r);
});

const controls = ["repo.localName", "repo.rootCommit", "repo.hostUrl", "baseCommit", "headCommit", "tree", "base.tree", "patchId", "reviewPath", "logPath", "generated-review-id", "generated-change-id", "fingerprints", "at", "joined-review-path", "review-extension", "log-extension"] as const;
for (const field of controls) test(`reject: ORB95 r3 review fields refuse secret control metadata ${field} without saving a changed identity`, async () => {
  const { opts, ctx } = (await scenario());
  const profile = pickAgent(loadAgents(opts.home), undefined);
  assert.ok(profile);
  const diff = diffOf(ctx.top, ctx.baseCommit, ctx.headCommit);
  assert.notEqual(diff, null);
  const fingerprints = [`sha256:${sha256(diff!)}`, instructionsFingerprint(profile)];
  assert.notEqual(fingerprints[0], fingerprints[1]);
  assert.notEqual(ctx.repo.rootCommit, ctx.baseCommit);
  const value = field === "repo.localName" ? ctx.repo.localName
    : field === "repo.rootCommit" ? ctx.repo.rootCommit
      : field === "repo.hostUrl" ? "https://orb95-fake.invalid/repo"
        : field === "baseCommit" ? ctx.baseCommit : field === "headCommit" ? ctx.headCommit : field === "tree" ? ctx.headTree : field === "base.tree" ? treeOf(ctx.top, ctx.baseCommit)
          : field === "patchId" ? ctx.patchId : field === "reviewPath" ? ctx.store.reviews : field === "logPath" ? ctx.store.logs
            : field === "generated-review-id" ? "rev-" : field === "generated-change-id" ? "chg-" : field === "fingerprints" ? "sha256:" : field === "at" ? "2040-01-02T03:04:05.000Z"
              : field === "joined-review-path" ? `${ctx.headTree}-rev-` : field === "review-extension" ? ".json" : ".txt";
  for (const token of field === "fingerprints" ? fingerprints : [value]) {
    const r = await runReview({ ...opts, now: () => new Date("2040-01-02T03:04:05.000Z"), env: { ...process.env, ORBIT_TEST_TOKEN: token }, readContext: () => ({ ok: true, ctx: field === "repo.hostUrl" ? { ...ctx, repo: { ...ctx.repo, hostUrl: value } } : ctx }) });
    assert.equal(r.kind, "refused");
    if (r.kind !== "refused") throw new Error("secret identity was saved");
    assert.equal(r.code, "SECRET_METADATA");
    absent(r, token);
  }
  assert.equal(existsSync(ctx.store.reviews), false);
  assert.equal(existsSync(ctx.store.logs), false);
  assert.equal(existsSync(ctx.store.changes), false);
});

for (const kind of ["claude-json", "codex-jsonl"] as const) test(`ORB95 r3 review fields ${kind} accepts numeric spend and rejects secret strings in every numeric leaf`, () => {
  for (const value of [secret, 12345678]) {
    const stdout = kind === "claude-json"
      ? claudeOut({ usage: { input_tokens: value, output_tokens: value, cache_read_input_tokens: value, cache_creation_input_tokens: value }, modelUsage: undefined, total_cost_usd: value })
      : codexOut({ usage: { input_tokens: value, output_tokens: value, cached_input_tokens: value, cache_write_input_tokens: value } });
    const r = readStructuredOutput(kind, stdout, (s) => maskSecrets(s, [secret, "12345678"]));
    assert.equal(r.ok, true);
    assert.deepEqual(r.spend.usage, typeof value === "string" ? null : { in: kind === "claude-json" ? value : 0, out: value, cacheRead: value, cacheWrite: value });
    assert.equal(r.spend.usd, kind === "claude-json" && typeof value === "number" ? value : null);
    assert.equal(r.spend.costStatus, kind === "claude-json" && typeof value === "number" ? "estimated" : "unpriced");
    absent(r.spend);
  }
});
