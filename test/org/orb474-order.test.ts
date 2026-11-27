import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { createProject } from "../../src/org/projects.ts";
import { startRun } from "../../src/org/runs.ts";
import { createWork, transitionWork } from "../../src/org/work.ts";
import { carried, carriedSync, isAncestorSync, orderWaits, repoIssues, waitText, type CarriedOptions } from "../../src/org/order.ts";
import { gitSpawns } from "../../src/runner/git.ts";
import { orgApp } from "./helpers.ts";

const old = "2000-01-01T00:00:00Z";
const recent = "2026-11-26T00:00:00Z";
const missing = "f".repeat(40);

function repo(t: TestContext) {
  const top = mkdtempSync(join(tmpdir(), "orb474-order-"));
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const git = (args: string[], date = recent, input?: string) => execFileSync("git", args, {
    cwd: top, encoding: "utf8", input, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  }).trim();
  git(["init", "-b", "main"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.test"]);
  const commit = (name: string, date = recent) => {
    writeFileSync(join(top, name), name);
    git(["add", name]);
    git(["commit", "-m", name], date);
    return git(["rev-parse", "HEAD"]);
  };
  return { top, git, commit, root: commit("root", old) };
}

async function expectCarried<T extends { commits: string[] }>(
  top: string, items: T[], head: string, since: string | null, expected: T[] | null, options?: CarriedOptions,
) {
  assert.deepEqual(carriedSync(top, items, head, since, options), expected);
  assert.deepEqual(await carried(top, items, head, since, options), expected);
}

test("D2 reuses M1 dependencies and keeps all distinct delegate commits for that project and repo", (t) => {
  const app = orgApp();
  t.after(() => app.db.close());
  const projectId = createProject(app, { name: "P" }, "x").id;
  const other = createProject(app, { name: "Q" }, "x").id;
  const first = createWork(app, { projectId, title: "먼저 할 이슈", kind: "incident" }, "x");
  const second = createWork(app, { projectId, title: "두 번째 이슈", kind: "incident" }, "x");
  const candidate = createWork(app, { projectId, title: "후보 이슈", kind: "incident", dependsOn: [first.id, second.id] }, "x");
  const outside = createWork(app, { projectId: other, title: "다른 프로젝트" }, "x");
  const repoRoot = "a".repeat(40);
  const otherRoot = "b".repeat(40);
  const commits = Array.from({ length: 101 }, (_, i) => i.toString(16).padStart(40, "0"));
  for (const commit of [...commits, commits[0]!]) {
    startRun(app, { kind: "delegate", projectId, workItemId: candidate.id, refs: { repoRoot, commit } });
  }
  startRun(app, { kind: "delegate", projectId, workItemId: second.id, refs: { repoRoot } });
  startRun(app, { kind: "manual", projectId, workItemId: first.id, refs: { repoRoot, commit: missing } });
  startRun(app, { kind: "delegate", projectId: other, workItemId: outside.id, refs: { repoRoot, commit: missing } });
  transitionWork(app, candidate.id, "done", "person:test");
  transitionWork(app, first.id, "cancelled", "x");
  assert.equal(candidate.repoRoot, null);
  const rows = repoIssues(app, projectId, repoRoot);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], { workId: candidate.id, title: candidate.title, status: "done", commits });
  assert.deepEqual(repoIssues(app, projectId, otherRoot), []);
  const waits = orderWaits(app, projectId, repoRoot);
  assert.deepEqual(waits, [{ ...rows[0], waiting: [
    { id: first.id, title: first.title, status: "cancelled" },
    { id: second.id, title: second.title, status: "todo" },
  ] }]);
  assert.equal(waitText(waits[0]!.waiting), "먼저 끝나야 할 이슈가 있어요: 먼저 할 이슈 외 1개");
  transitionWork(app, first.id, "backlog", "x");
  transitionWork(app, first.id, "todo", "x");
  transitionWork(app, first.id, "done", "person:test");
  transitionWork(app, second.id, "done", "person:test");
  assert.deepEqual(orderWaits(app, projectId, repoRoot), []);
});

test("D2 recognizes ancestors including a commit added above the candidate and excludes the since history", async (t) => {
  const { top, root, commit } = repo(t);
  const candidate = commit("candidate");
  const head = commit("follow-up");
  const item = { commits: [candidate] };
  assert.equal(isAncestorSync(top, candidate, head), true);
  assert.equal(isAncestorSync(top, candidate, candidate), true);
  assert.equal(isAncestorSync(top, head, candidate), false);
  assert.equal(isAncestorSync(top, missing, candidate), null);
  await expectCarried(top, [item], head, root, [item]);
  await expectCarried(top, [item], head, candidate, []);
});

test("D2 matches real rebase and cherry-pick copies by stable patch id when branch names differ", async (t) => {
  const { top, root, git, commit } = repo(t);
  git(["switch", "-c", "candidate"]);
  const candidate = commit("candidate");
  git(["switch", "main"]);
  const next = commit("changed-base");
  git(["rebase", "main", "candidate"]);
  const rebased = git(["rev-parse", "HEAD"]);
  const item = { commits: [candidate] };
  assert.notEqual(rebased, candidate);
  await expectCarried(top, [item], rebased, next, [item]);
  git(["switch", "-c", "copy", root]);
  const copyBase = commit("copy-base");
  git(["cherry-pick", candidate]);
  const copy = git(["rev-parse", "HEAD"]);
  assert.notEqual(copy, candidate);
  await expectCarried(top, [item], copy, copyBase, [item]);
  await expectCarried(top, [item], copy, null, [item], { proof: true });
});

test("D2 uses an exact rewritten Orbit branch tip even when the old commit object is missing", async (t) => {
  const { top, git, root, commit } = repo(t);
  git(["switch", "-c", "orbit/work-a"]);
  const rewritten = commit("rewritten");
  const item = { workId: "work-a", commits: [missing] };
  await expectCarried(top, [item], rewritten, root, [item]);
  await expectCarried(top, [item], rewritten, rewritten, []);
  const extra = commit("extra");
  await expectCarried(top, [item], rewritten, root, []);
  await expectCarried(top, [{ commits: [missing] }], extra, root, []);
});

test("D2 scans past old committer dates and bounds only the filtered history when since is absent", async (t) => {
  const { top, git, root, commit } = repo(t);
  git(["switch", "-c", "delegate"]);
  const candidate = commit("candidate");
  git(["switch", "main"]);
  const history = (date: number) => Array.from({ length: 20_001 }, (_, i) =>
    "commit refs/heads/main\n" +
    `committer Test <test@example.test> ${date} +0000\n` +
    "data 0\n" + (i === 0 ? `from ${root}\n` : "") + "\n",
  ).join("");
  git(["fast-import", "--quiet", "--force"], recent, history(Date.parse(old) / 1000));
  git(["reset", "--hard", "main"]);
  git(["cherry-pick", candidate]);
  const head = commit("older-committer-than-its-parent", old);
  const item = { commits: [candidate] };
  const calls: string[][] = [];
  gitSpawns.calls = calls;
  t.after(() => { gitSpawns.calls = null; });
  await expectCarried(top, [item], head, null, [item]);
  assert.ok(calls.some((args) => args.some((arg) => arg.startsWith("--since-as-filter="))));
  assert.ok(!calls.some((args) => args.some((arg) => arg.startsWith("--since="))));
  git(["fast-import", "--quiet", "--force"], recent, history(Date.parse(recent) / 1000));
  await expectCarried(top, [item], git(["rev-parse", "main"]), null, null);
});

test("D2 returns unknown on git read failure and counts a candidate with over 100 recorded commits as carried", async (t) => {
  const { top, root } = repo(t);
  const item = { commits: [root] };
  await expectCarried(join(top, "missing"), [item], root, null, null);
  await expectCarried(top, [item], missing, null, null);
  await expectCarried(top, [item], root, missing, null);
  const large = { commits: Array.from({ length: 101 }, (_, i) => i.toString(16).padStart(40, "0")) };
  await expectCarried(top, [large], root, null, [large]);
});

test("D2 performs no git reads for an empty candidate list", async (t) => {
  const { top, root } = repo(t);
  const before = gitSpawns.n;
  await expectCarried(top, [], root, null, []);
  assert.equal(gitSpawns.n, before);
});
