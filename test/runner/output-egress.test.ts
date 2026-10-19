import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import test, { after } from "node:test";
import { maskFor } from "../../src/brains/env.ts";
import { makeApp } from "../../src/core/app.ts";
import { openDb } from "../../src/core/db.ts";
import { customCheck, secretsCheck } from "../../src/heartbeat/routines.ts";
import { maskOut, deliverToChannel } from "../../src/gateway/deliver.ts";
import { createChannel } from "../../src/gateway/store.ts";
import { addMemory, memoryFile, searchMemory } from "../../src/memory/memory.ts";
import { notify, getNotification } from "../../src/notify/notify.ts";
import { createProject } from "../../src/org/projects.ts";
import { git } from "../../src/runner/git.ts";
import { pinPath, pinPolicy } from "../../src/runner/policy.ts";
import { outputMasker } from "../../src/runner/secrets.ts";
import { parseSkillMd } from "../../src/skills/skills.ts";
import { maskOf } from "../../src/tracker/tracker.ts";
import { cleanupAll, initRepo, policyText, projectFiles, tapScript, tmp } from "./helpers.ts";
import { closeMocks, mockServer, json } from "../gateway/helpers.ts";

after(async () => { await closeMocks(); cleanupAll(); });
const secret = "orb95_check_0123456789abcdefghijklmnopqrstuvwxyz_suffix", part = "456789abcdefghijklmnopqr";
const env = () => ({ ...process.env, ORBIT_TEST_TOKEN: secret });
const app = () => makeApp({ home: tmp("orbit-r6-app-"), db: openDb(":memory:"), env: env() });

test("reject: ORB95 r6 A brain environment output helper masks a partial secret", () => {
  assert.equal(maskFor(env())(`before ${part} after`), "before *** after");
});

test("reject: ORB95 r6 A secrets scan git error masks the config fragment", async () => {
  const { dir } = initRepo({ "ordinary.txt": "normal" });
  git(dir, ["config", "index.threads", part]);
  const r = await secretsCheck(dir, [secret]);
  assert.equal(r.outcome, "error");
  assert.equal(JSON.stringify(r).includes(part), false);
  assert.ok(r.details.some((s) => s.includes("***")));
});

test("reject: ORB95 r6 A scan filename is redacted while B token-shape detection stays unchanged", async () => {
  const { dir } = initRepo({ [part]: `token=ghp_${"a".repeat(36)}\n` });
  const r = await secretsCheck(dir, [secret]);
  assert.equal(r.outcome, "problems");
  assert.equal(r.problems.length, 1);
  assert.equal(JSON.stringify(r).includes(part), false);
  assert.ok(r.problems[0]?.includes("***"));
});

test("ORB95 r6 B ordinary fragments do not become secret-scan hits or rejected skills", async () => {
  const { dir } = initRepo({ "ordinary.txt": part });
  assert.equal((await secretsCheck(dir, [secret])).outcome, "ok");
  const skill = `---json\n{"name":"r6-normal","description":"normal"}\n---\n${part}\n`;
  assert.equal(parseSkillMd(skill, env()).body, part);
  assert.notEqual(outputMasker([secret])(part), part, "using the output policy for B would reject this normal input");
});

test("reject: ORB95 r6 A custom policy parse diagnosis masks an unknown-key fragment", async () => {
  const a = app();
  try {
    const { dir, head } = initRepo(projectFiles(tapScript({ pass: 2 })));
    const root = git(dir, ["rev-list", "--max-parents=0", "HEAD"]).trim();
    pinPolicy(a.home, root, policyText());
    writeFileSync(pinPath(a.home, root), JSON.stringify({ [part]: true }));
    const r = await customCheck(a, { path: dir, rootCommit: root }, head, "test");
    assert.equal(r.outcome, "no-command");
    assert.equal(JSON.stringify(r).includes(part), false);
    assert.ok(r.problems[0]?.includes("***"));
  } finally { a.db.close(); }
});

test("reject: ORB95 r6 A custom worktree git error masks an invalid commit fragment", async () => {
  const a = app();
  try {
    const { dir } = initRepo(projectFiles(tapScript({ pass: 2 })));
    const root = git(dir, ["rev-list", "--max-parents=0", "HEAD"]).trim();
    pinPolicy(a.home, root, policyText());
    await assert.rejects(customCheck(a, { path: dir, rootCommit: root }, part, "test"), (e: unknown) => {
      assert.ok(e instanceof Error);
      assert.equal(e.name, "Error");
      assert.equal(e.message.includes(part), false);
      assert.ok(e.message.includes("***"));
      return true;
    });
  } finally { a.db.close(); }
});

for (const failed of [false, true]) test(`reject: ORB95 r6 A custom command fragment masked; ${failed ? "problems" : "ok"} outcome unchanged`, async () => {
  const a = app();
  try {
    const script = `process.stderr.write(${JSON.stringify(part)});\n${tapScript({ pass: 2 }, failed ? 1 : 0)}`;
    const { dir, head } = initRepo(projectFiles(script));
    const root = git(dir, ["rev-list", "--max-parents=0", "HEAD"]).trim();
    pinPolicy(a.home, root, policyText());
    const r = await customCheck(a, { path: dir, rootCommit: root }, head, "test");
    assert.equal(r.outcome, failed ? "problems" : "ok");
    assert.equal(JSON.stringify(r).includes(part), false);
    assert.ok(r.details[0]?.includes("***"));
  } finally { a.db.close(); }
});

test("reject: ORB95 r6 A memory masks fragments in return JSONL and searchable index", () => {
  const a = app();
  try {
    const p = createProject(a, { name: "r6" }, "test");
    const m = addMemory(a, { projectId: p.id, kind: "failure", title: part, body: part, ref: part }, "test");
    const stored = readFileSync(memoryFile(a, p.id), "utf8");
    const search = searchMemory(a, { projectId: p.id, q: "" });
    assert.equal(JSON.stringify({ m, search, stored }).includes(part), false);
    assert.equal(m.kind, "failure");
    assert.equal(m.body, "***");
  } finally { a.db.close(); }
});

test("reject: ORB95 r6 A gateway masks channel-secret fragments before local mock delivery", async () => {
  const a = app();
  const server = await mockServer((_h, res) => json(res, 200, { ok: true }));
  try {
    a.env = { ORBIT_SIGNING_VALUE: secret }; // Not a secret-looking name; channel collection must still include it.
    const ch = createChannel(a, { kind: "webhook", name: "r6", config: { url: server.url }, secretEnv: "ORBIT_SIGNING_VALUE" }, "test");
    assert.equal(maskOut(a, part), "***");
    const n = notify(a, { kind: "test.r6", title: part, body: part, dedupeKey: "r6-fragment" }).notification;
    const r = await deliverToChannel(a, ch, n);
    assert.equal(r?.status, "sent");
    assert.equal(server.hits.length, 1);
    assert.equal(server.hits[0]!.body.includes(part), false);
    assert.equal(getNotification(a, n.id).deliveries[0]?.status, "sent");
  } finally { a.db.close(); }
});

test("reject: ORB95 r6 A tracker display masks parent and extra-token fragments after flattening", () => {
  const a = app();
  try {
    assert.equal(maskOf(a)(`before ${part} after`), "before *** after");
    a.env = {};
    assert.equal(maskOf(a, [secret])(part), "***");
  } finally { a.db.close(); }
});
