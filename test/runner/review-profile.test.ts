import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import type { AiReview } from "../../src/contract/types.ts";
import { loadAgents } from "../../src/runner/agents.ts";
import { assessCard } from "../../src/runner/card.ts";
import { runCheck } from "../../src/runner/check.ts";
import { readContext } from "../../src/runner/context.ts";
import { git } from "../../src/runner/git.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { saveResolution } from "../../src/runner/resolutions.ts";
import { instructionsFingerprint } from "../../src/runner/review-parse.ts";
import { chooseReviewProfile, otherProfileOpenFindings } from "../../src/runner/review-profile.ts";
import { runReview } from "../../src/runner/review.ts";
import { loadReceipts } from "../../src/runner/store.ts";
import { aiReview, current } from "../contract/helpers.ts";
import { cardScenario, cleanupAll, commit, FAKE_AGENT, tmp } from "./helpers.ts";

after(cleanupAll);

type Scenario = Awaited<ReturnType<typeof cardScenario>>;

function profiles(home: string, codex = "clean", claude = "clean"): void {
  const entry = (mode: string) => ({ cli: "node", argv: [FAKE_AGENT, mode], timeoutSec: 60 });
  writeFileSync(join(home, "agents.json"), JSON.stringify({ schemaVersion: 0, default: "codex", agents: { codex: entry(codex), claude: entry(claude) } }));
}

async function context(s: Scenario) {
  const read = (await readContext({ repoDir: s.dir, home: s.home, base: s.base, head: s.head }));
  assert.ok(read.ok);
  return read.ctx;
}

async function assess(s: Scenario, name?: string) {
  const a = (await assessCard((await context(s)), s.home, name));
  assert.ok(a.ok);
  return a;
}

async function review(s: Scenario, agent: string, second = 1) {
  const r = await runReview({ repoDir: s.dir, home: s.home, base: s.base, head: s.head, agent, env: { ...process.env }, now: () => new Date(`2026-11-08T00:00:0${second}Z`) });
  assert.equal(r.kind, "review");
  assert.ok(r.kind === "review");
  assert.equal(r.review.status, "succeeded");
  return r.review;
}

test("ORB-149 pick: named, newest match, default and explicit unknown", () => {
  const home = tmp("orbit-profile-");
  profiles(home);
  const agents = loadAgents(home);
  const codex = agents.byName.get("codex")!;
  const claude = agents.byName.get("claude")!;
  const r = (p: typeof codex, id: string, at: string): AiReview => ({ ...aiReview(), id, at, subject: { ...aiReview().subject, instructionsFingerprint: instructionsFingerprint(p) } });
  const older = r(codex, "a", "2026-11-08T00:00:01Z");
  const newer = r(claude, "b", "2026-11-08T00:00:02Z");
  assert.deepEqual(chooseReviewProfile(agents, "codex", [newer]), { profile: codex, name: "codex", how: "named" });
  assert.deepEqual(chooseReviewProfile(agents, undefined, [newer, older]), { profile: claude, name: "claude", how: "matched" });
  assert.equal(chooseReviewProfile(agents, undefined, [older, newer]).name, "claude");
  assert.equal(chooseReviewProfile(agents, undefined, [{ ...older, at: newer.at, id: "z" }, newer]).name, "codex", "같은 시각에는 id 내림차순");
  for (const rs of [[], [aiReview()]]) assert.deepEqual(chooseReviewProfile(agents, undefined, rs), { profile: codex, name: "codex", how: "default" });
  assert.deepEqual(chooseReviewProfile(agents, "nope", [newer]), { profile: undefined, name: "nope", how: "named" });
  // 명시 경로는 리뷰 목록에 접근할 필요도 없다.
  assert.equal(chooseReviewProfile(agents, "codex", new Proxy([], { get() { throw new Error("리뷰를 읽었다"); } })).profile, codex);
});

test("ORB-149 pick: succeeded first, failures only when no success matches", () => {
  const home = tmp("orbit-profile-");
  profiles(home);
  const agents = loadAgents(home);
  const r = (name: string, status: AiReview["status"], second: number): AiReview => ({ ...aiReview(), status, at: `2026-11-08T00:00:0${second}Z`, subject: { ...aiReview().subject, instructionsFingerprint: instructionsFingerprint(agents.byName.get(name)!) } });
  const success = r("codex", "succeeded", 1);
  const failure = r("claude", "failed", 2);
  assert.equal(chooseReviewProfile(agents, undefined, [failure, success]).name, "codex");
  assert.equal(chooseReviewProfile(agents, undefined, [failure, r("codex", "not-run", 1)]).name, "claude");
});

test("ORB-149 card matched: unnamed card uses claude and keeps its existing shape", async () => {
  const s = await cardScenario({ review: "none" });
  profiles(s.home);
  const r = await review(s, "claude");
  const a = (await assess(s));
  assert.equal(a.view.ai.state, "NO_FINDINGS");
  assert.equal(a.view.ai.reviewId, r.id);
  assert.deepEqual(a.view.gaps, []);
  assert.equal(a.view.recommend.answer, "approve");
  assert.equal(Object.hasOwn(a.view.ai, "profile"), false);
  assert.equal(a.hash, (await assess(s, "claude")).hash, "동일한 프로필의 기존 카드 형식·해시 유지");
});

test("ORB-149 card matched: later failed claude cannot hide earlier codex success", async () => {
  const s = await cardScenario({ review: "none" });
  profiles(s.home, "clean", "exit3");
  const good = await review(s, "codex");
  const failed = await runReview({ repoDir: s.dir, home: s.home, base: s.base, head: s.head, agent: "claude", env: { ...process.env }, now: () => new Date("2026-11-08T00:00:02Z") });
  assert.ok(failed.kind === "review");
  assert.equal(failed.review.status, "failed");
  const a = (await assess(s));
  assert.equal(a.view.ai.state, "NO_FINDINGS");
  assert.equal(a.view.ai.reviewId, good.id);
  assert.deepEqual(a.view.gaps, []);
});

test("ORB-149 reject config: changed claude argv stays STALE_INSTRUCTIONS", async () => {
  const s = await cardScenario({ review: "none" });
  profiles(s.home);
  await review(s, "claude");
  profiles(s.home, "clean", "findings");
  const a = (await assess(s));
  assert.equal(a.view.ai.state, "STALE");
  assert.equal(a.view.ai.staleReason, "STALE_INSTRUCTIONS");
  assert.equal(a.view.recommend.answer, "hold");
});

test("ORB-149 reject named: codex stays stale and unknown stays UNKNOWN", async () => {
  const s = await cardScenario({ review: "none" });
  profiles(s.home);
  const r = await review(s, "claude");
  const explicit = (await assess(s, "claude"));
  assert.equal(explicit.view.ai.state, "NO_FINDINGS", "기본 codex 와 다른 명시 이름을 써야 한다");
  assert.equal(explicit.view.ai.reviewId, r.id);
  const named = (await assess(s, "codex"));
  assert.equal(named.view.ai.state, "STALE");
  assert.equal(named.view.ai.staleReason, "STALE_INSTRUCTIONS");
  assert.equal((await assess(s, "nope")).view.ai.state, "UNKNOWN");
});

test("ORB-149 card other: open codex finding holds unnamed and explicit claude cards until resolved", async () => {
  const s = await cardScenario({ review: "none" });
  profiles(s.home, "required-only");
  const required = await review(s, "codex");
  await review(s, "claude", 2);
  for (const name of [undefined, "claude"]) {
    const a = (await assess(s, name));
    assert.equal(a.view.ai.state, "NO_FINDINGS");
    assert.equal(a.view.ai.requiredOpen, 0);
    assert.match(a.view.gaps.join("\n"), /다른 리뷰 프로필\(codex\).*열린 필수 지적 1건/);
    assert.equal(a.view.recommend.answer, "hold");
  }
  assert.equal(saveResolution((await context(s)).store, { schemaVersion: 0, reviewId: required.id, findingId: required.findings[0]!.id, resolution: { kind: "accepted", reason: "검토 후 수용" }, by: { name: "사람", identityVerified: true }, at: "2026-11-08T00:00:03Z" }), true);
  assert.deepEqual((await assess(s)).view.gaps, []);
  assert.equal((await assess(s)).view.recommend.answer, "approve");
});

test("ORB-149 card own-first: stale own review supplies reviewId and staleReason despite newer unrelated review", async () => {
  const s = await cardScenario({ review: "none" });
  profiles(s.home);
  const own = await review(s, "claude");
  profiles(s.home, "clean", "findings");
  const before = (await assess(s));
  assert.equal(before.view.ai.state, "STALE");
  assert.equal(before.view.ai.staleReason, "STALE_INSTRUCTIONS");
  git(s.dir, ["checkout", "-q", "-b", "other", s.base]);
  const head = commit(s.dir, { "other.txt": "unrelated change\n" });
  const other = await review({ ...s, head }, "claude", 2);
  assert.notEqual(other.changeId, before.changeId);
  assert.ok(other.at > own.at);
  const after = (await assess(s));
  assert.equal(after.view.ai.state, "STALE");
  assert.equal(after.view.ai.reviewId, own.id);
  assert.notEqual(after.view.ai.reviewId, other.id);
  assert.equal(after.view.ai.staleReason, "STALE_INSTRUCTIONS");
  assert.equal(after.view.recommend.answer, "hold");
});

test("ORB-149 card change: newer unrelated review and check leave fresh and stale own cards unchanged", async () => {
  for (const stale of [false, true]) {
    const s = await cardScenario({ review: "none" });
    profiles(s.home);
    const own = await review(s, "claude");
    if (stale) profiles(s.home, "clean", "findings");
    const before = (await assess(s));
    assert.equal(before.view.ai.state, stale ? "STALE" : "NO_FINDINGS");
    assert.equal(before.view.ai.staleReason, stale ? "STALE_INSTRUCTIONS" : null);
    assert.equal(before.view.ai.reviewId, own.id);
    assert.equal(before.view.checks.state, "PASS");
    const receipt = loadReceipts((await context(s)).store).receipts.find((r) => r.id === before.view.checks.receiptId);
    assert.ok(receipt !== undefined);
    git(s.dir, ["checkout", "-q", "-b", "other", s.base]);
    const head = commit(s.dir, { "other.txt": "another branch\n" });
    const other = await review({ ...s, head }, "claude", 2);
    assert.notEqual(other.changeId, before.changeId);
    assert.ok(other.at > own.at);
    const checked = await runCheck({ repoDir: s.dir, home: s.home, base: s.base, head, env: { ...process.env }, now: () => new Date(Date.parse(receipt.at) + 1000) });
    assert.ok(checked.kind === "receipt");
    assert.equal(checked.receipt.result, "passed");
    assert.notEqual(checked.receipt.changeId, before.changeId);
    assert.ok(checked.receipt.at > receipt.at);
    const after = (await assess(s));
    assert.deepEqual(after.view.ai, before.view.ai, stale ? "stale own review" : "fresh own review");
    assert.deepEqual(after.view.checks, before.view.checks);
    assert.equal(after.hash, before.hash);
  }
});

test("ORB-149 card other repo: newer review of the same commits under another identity cannot change this card", async () => {
  const s = await cardScenario({ review: "none" });
  profiles(s.home);
  const own = await review(s, "codex");
  const before = (await assess(s));
  assert.equal(before.view.ai.state, "NO_FINDINGS");
  assert.equal(before.view.ai.reviewId, own.id);
  const otherPath = join(tmp("orbit-profile-other-repo-"), "linked");
  git(s.dir, ["worktree", "add", "--detach", otherPath, s.head]);
  try {
    approveRepo({ home: s.home, repoDir: otherPath, name: "another-identity", now: new Date() });
    const other = await review({ ...s, dir: otherPath }, "claude", 2);
    assert.equal(other.changeId, own.changeId);
    assert.equal(other.subject.headCommit, own.subject.headCommit);
    assert.equal(other.subject.repo.rootCommit, own.subject.repo.rootCommit);
    assert.notEqual(other.subject.repo.localName, own.subject.repo.localName);
    assert.ok(other.at > own.at);
    const after = (await assess(s));
    assert.deepEqual(after.view.ai, before.view.ai);
    assert.equal(after.hash, before.hash);
  } finally {
    git(s.dir, ["worktree", "remove", "--force", otherPath]);
  }
});

test("ORB-149 pick: other findings require matching repo, tree, diff and current settings and deduplicate ids", () => {
  const home = tmp("orbit-profile-");
  profiles(home);
  const agents = loadAgents(home);
  const r: AiReview = { ...aiReview(), subject: { ...aiReview().subject, instructionsFingerprint: instructionsFingerprint(agents.byName.get("codex")!) }, findings: [
    { id: "f1", required: true, text: "열림", resolution: null },
    { id: "f2", required: false, text: "제안", resolution: null },
    { id: "f3", required: true, text: "고침", resolution: { kind: "fixed", reason: "수정함" } },
  ] };
  const expected = [{ profile: "codex", reviewId: r.id, findingId: "f1", text: "열림" }];
  assert.deepEqual(otherProfileOpenFindings(agents, "claude", [r, r], current()), expected);
  assert.deepEqual(otherProfileOpenFindings(agents, "codex", [r], current()), []);
  for (const subject of [
    { ...r.subject, repo: { ...r.subject.repo, localName: "other" } },
    { ...r.subject, tree: "0".repeat(40) },
    { ...r.subject, diffFingerprint: "unknown" },
    { ...r.subject, instructionsFingerprint: "old-config" },
  ]) assert.deepEqual(otherProfileOpenFindings(agents, "claude", [{ ...r, subject }], current()), []);
});
