import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { mergeGate } from "../../src/merge/gate.ts";
import { resolveFinding } from "../../src/merge/merge.ts";
import { git } from "../../src/runner/git.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { runReview } from "../../src/runner/review.ts";
import { FAKE_AGENT, tmp } from "../runner/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { decide, mergeWorld, throwsCode, web, type World } from "./helpers.ts";

after(cleanup);

function profiles(home: string, codex = "clean", claude = "clean"): void {
  const entry = (mode: string) => ({ cli: "node", argv: [FAKE_AGENT, mode], timeoutSec: 60 });
  writeFileSync(join(home, "agents.json"), JSON.stringify({ schemaVersion: 0, default: "codex", agents: { codex: entry(codex), claude: entry(claude) } }));
}

const gate = async (w: World, agent?: string) => (await mergeGate(w.app, { projectId: w.projectId, path: w.path, agent }));

async function review(w: World, agent: string, second = 1) {
  const { s } = w;
  const r = await runReview({ repoDir: s.dir, home: s.home, base: s.base, head: s.head, agent, env: { ...process.env }, now: () => new Date(`2026-11-08T00:00:0${second}Z`) });
  assert.ok(r.kind === "review");
  assert.equal(r.review.status, "succeeded");
  return r.review;
}

test("ORB-149 gate matched: claude evidence is current and applied card approval passes", async () => {
  const w = await mergeWorld({ review: "none" });
  profiles(w.s.home);
  const r = await review(w, "claude");
  const before = (await gate(w));
  assert.equal(before.reasons.includes("STALE"), false, JSON.stringify(before.explain));
  assert.equal(before.evidence?.ai.state, "NO_FINDINGS");
  assert.equal(before.evidence?.ai.profile, "claude");
  assert.equal(before.evidence?.ai.reviewId, r.id);
  assert.equal(before.verdict, "HOLD", "지적 없음만으로 승인하지 않는다");
  (await decide(w));
  const after = (await gate(w));
  assert.equal(after.verdict, "PASS", JSON.stringify(after.explain));
  assert.deepEqual(after.blockers, []);
  assert.equal(after.evidence?.ai.profile, "claude");
});

test("ORB-149 gate other: codex required finding holds matched and named claude until accepted", async () => {
  const w = await mergeWorld({ review: "none" });
  profiles(w.s.home, "required-only");
  const required = await review(w, "codex");
  await review(w, "claude", 2);
  (await decide(w));
  for (const name of [undefined, "claude"]) {
    const g = (await gate(w, name));
    assert.equal(g.evidence?.ai.state, "NO_FINDINGS");
    assert.equal(g.evidence?.ai.profile, "claude");
    assert.deepEqual(g.reasons, [], "고른 프로필의 계약 판정은 통과하는 대조군");
    assert.equal(g.verdict, "HOLD");
    assert.ok(g.blockers.some((b) => b.code === "OTHER_PROFILE_FINDING_OPEN"), JSON.stringify(g.blockers));
    assert.deepEqual(g.evidence?.openFindings, [{ reviewId: required.id, findingId: required.findings[0]!.id, text: required.findings[0]!.text }]);
  }
  const beforeHash = (await gate(w)).gateHash;
  (await resolveFinding(w.app, { projectId: w.projectId, path: w.path, person: w.owner, via: web, reviewId: required.id, findingId: required.findings[0]!.id, kind: "accepted", reason: "검토 후 수용" }));
  const after = (await gate(w));
  assert.equal(after.verdict, "PASS", JSON.stringify(after.explain));
  assert.deepEqual(after.evidence?.openFindings, []);
  assert.equal(after.blockers.some((b) => b.code === "OTHER_PROFILE_FINDING_OPEN"), false);
  assert.notEqual(after.gateHash, beforeHash);
});

test("ORB-149 reject named gate: codex remains stale and unknown names reject BAD_INPUT", async () => {
  const w = await mergeWorld({ review: "none" });
  profiles(w.s.home);
  const r = await review(w, "claude");
  (await decide(w));
  const explicit = (await gate(w, "claude"));
  assert.equal(explicit.verdict, "PASS", JSON.stringify(explicit.explain));
  assert.equal(explicit.evidence?.ai.profile, "claude", "기본 codex 와 다른 명시 이름을 써야 한다");
  assert.equal(explicit.evidence?.ai.reviewId, r.id);
  const named = (await gate(w, "codex"));
  assert.equal(named.verdict, "HOLD");
  assert.ok(named.reasons.includes("STALE"), JSON.stringify(named.explain));
  assert.equal(named.evidence?.ai.state, "STALE");
  assert.equal(named.evidence?.ai.profile, "codex");
  (await throwsCode(async () => (await gate(w, "nope")), "BAD_INPUT"));
});

test("ORB-149 reject config gate: changed claude argv cannot revive review after applied approval", async () => {
  const w = await mergeWorld({ review: "none" });
  profiles(w.s.home);
  await review(w, "claude");
  profiles(w.s.home, "clean", "findings");
  (await decide(w));
  const g = (await gate(w));
  assert.equal(g.evidence?.decision.effective, true, "승인 부재가 아닌 리뷰 최신성 때문에 막혀야 한다");
  assert.equal(g.verdict, "HOLD");
  assert.ok(g.reasons.includes("STALE"), JSON.stringify(g.explain));
  assert.equal(g.evidence?.ai.state, "STALE");
  assert.equal(g.evidence?.ai.profile, "codex");
});

test("ORB-149 gate other repo: newer review of the same commits under another identity preserves PASS and profile", async () => {
  const w = await mergeWorld({ review: "none" });
  profiles(w.s.home);
  const own = await review(w, "codex");
  (await decide(w));
  const before = (await gate(w));
  assert.equal(before.verdict, "PASS", JSON.stringify(before.explain));
  assert.equal(before.evidence?.ai.profile, "codex");
  const otherPath = join(tmp("orbit-gate-other-repo-"), "linked");
  git(w.path, ["worktree", "add", "--detach", otherPath, w.s.head]);
  try {
    approveRepo({ home: w.s.home, repoDir: otherPath, name: "another-identity", now: new Date() });
    const other = await runReview({ repoDir: otherPath, home: w.s.home, base: w.s.base, head: w.s.head, agent: "claude", env: { ...process.env }, now: () => new Date("2026-11-08T00:00:02Z") });
    assert.ok(other.kind === "review");
    assert.equal(other.review.status, "succeeded");
    assert.equal(other.review.changeId, own.changeId);
    assert.equal(other.review.subject.headCommit, own.subject.headCommit);
    assert.equal(other.review.subject.repo.rootCommit, own.subject.repo.rootCommit);
    assert.notEqual(other.review.subject.repo.localName, own.subject.repo.localName);
    assert.ok(other.review.at > own.at);
    const after = (await gate(w));
    assert.equal(after.verdict, before.verdict, JSON.stringify(after.explain));
    assert.equal(after.evidence?.ai.profile, before.evidence?.ai.profile);
    assert.deepEqual(after.evidence?.ai, before.evidence?.ai);
  } finally {
    git(w.path, ["worktree", "remove", "--force", otherPath]);
  }
});
