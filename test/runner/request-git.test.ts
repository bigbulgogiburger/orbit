// ORB-79: 한 계산 안의 git 중복만 줄인다. 다음 계산의 ref·정책·리뷰·승인 설정은 다시 읽어야 한다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import test, { after } from "node:test";
import { loadAgents, pickAgent } from "../../src/runner/agents.ts";
import { assessCard } from "../../src/runner/card.ts";
import { readContext } from "../../src/runner/context.ts";
import { defaultBase, diffOf, git, gitSpawns, patchIdOf, resolveCommit, sha256, treeOf, tryGit } from "../../src/runner/git.ts";
import { pinPolicy } from "../../src/runner/policy.ts";
import { reviewCurrent } from "../../src/runner/review.ts";
import { instructionsFingerprint } from "../../src/runner/review-parse.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { cardState, issueGitCard } from "../../src/web/gitcards.ts";
import { cleanup, memApp } from "../web/helpers.ts";
import { cardScenario, cleanupAll, commit, initRepo, policyText, writeAgents } from "./helpers.ts";

after(async () => { await cleanup(); cleanupAll(); });

async function callsOf(fn: () => void | Promise<void>): Promise<string[][]> {
  const calls: string[][] = [];
  gitSpawns.calls = calls;
  try { await fn(); } finally { gitSpawns.calls = null; }
  return calls;
}

// ref·경로 조회는 원래 개별 호출을 유지한다. 기존 10회에서 공유 diff 한 번만 줄인다.
test("ORB-79: 카드 화면 warm 계산은 git 9회 이하, 같은 diff는 한 번만 읽는다", async () => {
  const s = await cardScenario({ check: "none" });
  const app = memApp({ home: s.home });
  assert.equal((await cardState(app, s.dir)).available, true); // 기존 불변 객체 캐시만 데운다.
  const calls = (await callsOf(async () => assert.equal((await cardState(app, s.dir)).available, true)));
  assert.ok(calls.length <= 9, `카드 git ${calls.length}회: ${JSON.stringify(calls)}`);
  assert.equal(calls.filter((a) => a[0] === "diff").length, 1, "같은 범위 diff를 다시 읽었다");
});

test("ORB-79: 카드 발급 warm 계산도 git 9회 이하, diff 한 번으로 새 화면을 만든다", async () => {
  const s = await cardScenario({ check: "none" });
  const app = memApp({ home: s.home });
  (await cardState(app, s.dir));
  const calls = (await callsOf(async () => assert.equal((await issueGitCard(app, s.dir, "test")).kind, "issued")));
  assert.ok(calls.length <= 9, `발급 git ${calls.length}회: ${JSON.stringify(calls)}`);
  assert.equal(calls.filter((a) => a[0] === "diff").length, 1);
});

test("ORB-79: shared snapshot은 HEAD 이동 중에도 head·tree·diff·patch·지침 지문과 카드 리뷰가 일치한다", async () => {
  const s = await cardScenario({ check: "none", review: "clean" });
  const profile = pickAgent(loadAgents(s.home), undefined);
  assert.ok(profile);
  const expectedDiff = diffOf(s.dir, s.base, s.head);
  assert.ok(expectedDiff !== null);
  const expectedTree = treeOf(s.dir, s.head);
  const expectedPatch = patchIdOf(s.dir, s.base, s.head);
  const expectedInstructions = instructionsFingerprint(profile);
  const next = commit(s.dir, { "next.txt": "next\n" });
  git(s.dir, ["reset", "--hard", s.head]);
  const calls: string[][] = [];
  let moved = false;
  calls.push = (...items: string[][]): number => {
    if (!moved && items.some((a) => a[0] === "log")) {
      moved = true;
      const r = spawnSync("git", ["update-ref", "refs/heads/feat", next], { cwd: s.dir, env: childEnv(process.env), windowsHide: true, encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    }
    return Array.prototype.push.apply(calls, items);
  };
  gitSpawns.calls = calls;
  let first;
  try { first = (await readContext({ repoDir: s.dir, home: s.home, includeDiff: true })); } finally { gitSpawns.calls = null; }
  assert.equal(moved, true);
  assert.ok(first.ok);
  assert.equal(first.ctx.headCommit, s.head);
  assert.equal(first.ctx.baseCommit, s.base);
  assert.equal(first.ctx.headTree, expectedTree);
  assert.equal(first.ctx.diff, expectedDiff);
  assert.equal(first.ctx.patchId, expectedPatch);
  const current = (await reviewCurrent(first.ctx, profile, first.ctx.diff));
  assert.deepEqual(current.headCommits, [s.head]);
  assert.equal(current.baseCommit, s.base);
  assert.equal(current.headTree, expectedTree);
  assert.equal(current.resultTree, expectedTree);
  assert.equal(current.patchId, expectedPatch);
  assert.equal(current.diffFingerprint, `sha256:${sha256(expectedDiff)}`);
  assert.equal(current.instructionsFingerprint, expectedInstructions);
  const cardCalls = (await callsOf(async () => {
    const card = (await assessCard(first.ctx, s.home));
    assert.ok(card.ok);
    assert.equal(card.view.ai.state, "NO_FINDINGS", "처음 snapshot의 리뷰를 그대로 인정해야 한다");
    assert.equal(card.target.headCommit, s.head);
    assert.equal(card.target.patchId, expectedPatch);
  }));
  assert.equal(cardCalls.filter((a) => a[0] === "diff").length, 0, "카드가 공유 diff를 다시 읽었다");
  const second = (await readContext({ repoDir: s.dir, home: s.home, includeDiff: true }));
  assert.ok(second.ok);
  assert.equal(second.ctx.headCommit, next);
  assert.notEqual(second.ctx.headTree, first.ctx.headTree);
  assert.notEqual(second.ctx.patchId, first.ctx.patchId);
  assert.notEqual(second.ctx.diff, first.ctx.diff);
  const nextCurrent = (await reviewCurrent(second.ctx, profile, second.ctx.diff));
  assert.equal(nextCurrent.diffFingerprint, `sha256:${sha256(diffOf(s.dir, s.base, next)!)}`);
  assert.equal(nextCurrent.instructionsFingerprint, expectedInstructions);
  const nextCard = (await assessCard(second.ctx, s.home));
  assert.ok(nextCard.ok);
  // 새 tree 에는 이 변경의 리뷰가 없다 — 앞 변경의 리뷰를 빌려 '오래됨'으로 보이지 않고 게이트처럼 '미실행'(ORB-301). 옛 리뷰를 인정하지 않는 것은 같다.
  assert.equal(nextCard.view.ai.state, "NOT_RUN");
  assert.equal(nextCard.view.ai.reviewId, null, "앞 변경의 리뷰를 새 변경의 리뷰로 보였다");
});

test("ORB-79: 다음 카드 계산은 리뷰·정책·만료·승인 설정 변경을 기억된 판정으로 덮지 않는다", async () => {
  const s = await cardScenario({ check: "none", review: "clean" });
  const app = memApp({ home: s.home });
  const initial = (await cardState(app, s.dir));
  assert.equal(initial.view?.ai.state, "NO_FINDINGS");
  (await issueGitCard(app, s.dir, "test"));
  writeAgents(s.home, "findings"); // 지침 지문이 바뀌면 앞선 리뷰는 오래됨.
  const changedReview = (await cardState(app, s.dir));
  assert.equal(changedReview.view?.ai.state, "STALE");
  assert.notEqual(changedReview.viewHash, initial.viewHash);
  const read = (await readContext({ repoDir: s.dir, home: s.home }));
  assert.ok(read.ok);
  pinPolicy(s.home, read.ctx.repo.rootCommit, policyText({ minRun: 5 }));
  const changedPolicy = (await cardState(app, s.dir));
  assert.notEqual(changedPolicy.view?.policy.fingerprint, initial.view?.policy.fingerprint);
  assert.equal(changedPolicy.versions?.[0]?.state, "EXPIRED");
  assert.equal(changedPolicy.versions?.[0]?.expiredReason, "STALE_POLICY");
  const configFile = join(s.home, "config.json");
  const config = JSON.parse(readFileSync(configFile, "utf8")) as { repos: unknown[] };
  config.repos = [];
  writeFileSync(configFile, JSON.stringify(config));
  const unapproved = (await cardState(app, s.dir));
  assert.equal(unapproved.available, false);
  assert.equal(unapproved.code, "FORBIDDEN");
});

test("ORB-79: 없는 ref·옵션 모양·git 실행 실패는 기존 BAD_REV/NOT_A_REPO/unknown으로 막힌다", async () => {
  const s = await cardScenario({ check: "none" });
  for (const head of ["missing-ref", "--all", ""]) {
    assert.deepEqual((await readContext({ repoDir: s.dir, home: s.home, head })), { ok: false, code: "BAD_REV", message: `검사할 head 를 찾지 못했어요: ${head}` });
  }
  assert.deepEqual((await readContext({ repoDir: s.dir, home: s.home, base: "missing-base" })), { ok: false, code: "BAD_REV", message: "base 를 찾지 못했어요: missing-base" });
  assert.equal(patchIdOf(s.dir, "missing-base", s.head), "unknown");
  const path = process.env.PATH;
  try {
    process.env.PATH = "";
    assert.deepEqual((await readContext({ repoDir: s.dir, home: s.home })), { ok: false, code: "NOT_A_REPO", message: `git 저장소가 아니에요: ${s.dir}` });
    assert.equal(patchIdOf(s.dir, s.base, s.head), "unknown");
  } finally { if (path === undefined) delete process.env.PATH; else process.env.PATH = path; }
});

test("ORB-79: 하위 폴더에서도 top·공통 git 폴더는 같고 diff 보관은 요청한 계산에만 한다", async () => {
  const s = await cardScenario({ check: "none" });
  const sub = join(s.dir, "sub");
  mkdirSync(sub);
  const plain = (await readContext({ repoDir: sub, home: s.home }));
  const shared = (await readContext({ repoDir: sub, home: s.home, includeDiff: true }));
  assert.ok(plain.ok && shared.ok);
  assert.equal(realpathSync(plain.ctx.top), realpathSync(s.dir));
  assert.equal(join(realpathSync(dirname(shared.ctx.store.dir)), basename(shared.ctx.store.dir)), join(realpathSync(s.dir), ".git", "orbit"));
  assert.equal(plain.ctx.diff, undefined, "검사·재검증 문맥에 불필요하게 diff를 보관했다");
  assert.match(shared.ctx.diff ?? "", /feature\.txt/);
});

test("ORB-79: diff 읽기가 실패하면 patch와 리뷰 지문은 unknown, 같은 계산에서 재시도하지 않는다", async () => {
  const s = await cardScenario({ check: "none" });
  const object = join(s.dir, ".git", "objects", s.head.slice(0, 2), s.head.slice(2));
  const held = object + ".held";
  assert.equal(existsSync(object), true);
  const calls: string[][] = [];
  let hidden = false;
  calls.push = (...items: string[][]): number => {
    if (!hidden && items.some((a) => a[0] === "diff")) { renameSync(object, held); hidden = true; }
    return Array.prototype.push.apply(calls, items);
  };
  gitSpawns.calls = calls;
  try {
    const r = (await readContext({ repoDir: s.dir, home: s.home, includeDiff: true }));
    assert.ok(r.ok);
    assert.equal(r.ctx.patchId, "unknown");
    assert.equal(r.ctx.diff, null);
    const a = (await assessCard(r.ctx, s.home));
    assert.ok(a.ok);
    assert.equal(a.target.patchId, "unknown");
    assert.notEqual(a.view.recommend.answer, "approve");
    assert.equal(calls.filter((a) => a[0] === "diff").length, 1);
  } finally { gitSpawns.calls = null; if (hidden) renameSync(held, object); }
});

test("ORB-79: 기본 base의 symbolic origin/HEAD 우선·직접 ref 제외·dangling·tag peel 의미를 유지한다", () => {
  const { dir, head: base } = initRepo({ "base.txt": "base\n" });
  commit(dir, { "main.txt": "main\n" });
  git(dir, ["checkout", "-qb", "feat", base]);
  const head = commit(dir, { "feat.txt": "feat\n" });
  assert.equal(defaultBase(dir, head), base);
  git(dir, ["update-ref", "refs/remotes/origin/main", head]);
  git(dir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
  assert.equal(defaultBase(dir, head), head);
  git(dir, ["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"]);
  git(dir, ["update-ref", "refs/remotes/origin/HEAD", head]);
  assert.equal(defaultBase(dir, head), base, "symbolic이 아닌 origin/HEAD를 우선했다");
  git(dir, ["update-ref", "-d", "refs/remotes/origin/HEAD"]);
  git(dir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/missing"]);
  assert.equal(defaultBase(dir, head), base);
  git(dir, ["tag", "-a", "tagged", "-m", "tag", head], { configs: ["user.name=Test", "user.email=test@example.invalid"] });
  const tag = git(dir, ["rev-parse", "refs/tags/tagged"]).trim();
  git(dir, ["update-ref", "refs/remotes/origin/main", tag]);
  git(dir, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
  assert.equal(defaultBase(dir, head), head, "commit으로 풀리는 tag를 잃었다");
});

// ORB-79 이전 defaultBase의 개별 조회 순서와 결과를 비교한다.
function originalDefaultBase(cwd: string, head: string): string | null {
  const refs: string[] = [];
  const sym = tryGit(cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (sym.status === 0 && sym.stdout.trim() !== "") refs.push(sym.stdout.trim());
  refs.push("refs/heads/main", "refs/heads/master", "refs/remotes/origin/main", "refs/remotes/origin/master");
  for (const ref of refs) {
    const oid = resolveCommit(cwd, ref);
    if (oid === null) continue;
    const mb = tryGit(cwd, ["merge-base", oid, head]);
    if (mb.status === 0 && mb.stdout.trim() !== "") return mb.stdout.trim();
  }
  return null;
}

for (const withMaster of [true, false]) {
  test(`ORB-79: loose Main만 있어도 원래 base를 찾는다 (master=${withMaster})`, { skip: process.platform !== "win32" }, async () => {
    const s = await cardScenario({ check: "none" });
    const heads = join(s.dir, ".git", "refs", "heads");
    renameSync(join(heads, "main"), join(heads, "Main"));
    assert.equal(readdirSync(heads).includes("Main"), true);
    assert.equal(readdirSync(heads).includes("main"), false);
    assert.equal(resolveCommit(s.dir, "refs/heads/main"), s.base);
    if (withMaster) git(s.dir, ["update-ref", "refs/heads/master", s.head]);
    const original = originalDefaultBase(s.dir, s.head);
    assert.equal(original, s.base);
    assert.equal(defaultBase(s.dir, s.head), original);
    const read = (await readContext({ repoDir: s.dir, home: s.home, includeDiff: true }));
    assert.ok(read.ok);
    assert.equal(read.ctx.baseCommit, original);
    assert.equal(read.ctx.baseFallback, false);
  });
}
