// 계약 연결: 실제 러너가 만든 검사 영수증·AI 리뷰를 계약의 머지 판정(judgeMergeGate)에 넣어, AI 리뷰만으로는 통과가 없음을 확인한다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { judgeMergeGate } from "../../src/contract/judge.ts";
import type { AiReview, CheckReceipt, HumanReview, MergeGateInput, Verdict } from "../../src/contract/types.ts";
import { changeOf } from "../../src/runner/change.ts";
import { runCheck } from "../../src/runner/check.ts";
import { buildCurrent, readContext } from "../../src/runner/context.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { runReview } from "../../src/runner/review.ts";
import { type AgentSetup, cleanupAll, commit, initRepo, projectFiles, tapScript, tmp, writeAgents } from "./helpers.ts";

after(cleanupAll);

type Gate = { input: MergeGateInput; receipt: CheckReceipt; review: AiReview };

/** 실제 git 저장소에서 검사(통과)와 AI 리뷰를 돌려 머지 판정 입력을 만든다. 사람 승인·결정은 비어 있다. */
async function gate(mode: string, agent: AgentSetup = {}): Promise<Gate> {
  const { dir, head: base } = initRepo(projectFiles(tapScript({ pass: 3 })));
  const head = commit(dir, { "x.txt": "y\n" }, "change");
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeAgents(home, mode, agent);
  const env = { ...process.env };

  const checked = await runCheck({ repoDir: dir, home, env, base, head });
  assert.equal(checked.kind, "receipt");
  if (checked.kind !== "receipt") throw new Error("unreachable");
  assert.equal(checked.status.state, "PASS", "대조군: 검사 영수증은 통과여야 한다");
  const reviewed = await runReview({ repoDir: dir, home, env, base, head });
  assert.equal(reviewed.kind, "review");
  if (reviewed.kind !== "review") throw new Error("unreachable");

  const read = (await readContext({ repoDir: dir, home, base, head }));
  assert.ok(read.ok);
  if (!read.ok) throw new Error("unreachable");
  const ctx = read.ctx;
  const current = { ...buildCurrent(ctx, checked.receipt.policy.fingerprint), diffFingerprint: reviewed.review.subject.diffFingerprint, instructionsFingerprint: reviewed.review.subject.instructionsFingerprint };
  const input: MergeGateInput = {
    schemaVersion: 0,
    change: (await changeOf(ctx)),
    current,
    targetRef: "refs/heads/main",
    expectedTargetOid: ctx.baseCommit,
    requiredScopes: ["test"],
    checks: [checked.receipt],
    aiReviews: [reviewed.review],
    humanReviews: [],
    decisions: [],
  };
  return { input, receipt: checked.receipt, review: reviewed.review };
}

const approval = (g: Gate): HumanReview => ({
  schemaVersion: 0,
  id: "hr-1",
  changeId: g.input.change.id,
  provenance: "human-decision",
  reviewer: { name: "reviewer", selfReview: false, identityVerified: true },
  subject: {
    repo: g.input.current.repo,
    baseCommit: g.input.current.baseCommit,
    headCommit: g.input.current.headCommits[0] as string,
    tree: g.input.current.headTree,
    patchId: g.input.current.patchId,
    policyFingerprint: g.input.current.policyFingerprint,
  },
  checkedScope: "전체 diff",
  checkReceiptIds: [g.receipt.id],
  findings: [],
  verdict: "approve",
  at: new Date().toISOString(),
});

const reasons = (v: Verdict): string => v.reasons.join(",");

test("대조군: 통과한 검사 + 지적 없는 AI 리뷰 + 사람 승인이면 PASS 다(판정 입력이 맞게 만들어졌다는 증거)", async () => {
  const g = await gate("clean");
  g.input.humanReviews = [approval(g)];
  const v = judgeMergeGate(g.input);
  assert.equal(v.verdict, "PASS", reasons(v));
});

test("지적 없음 AI 리뷰 + 통과한 검사만으로는 머지 판정이 PASS 가 아니다(AI_NOT_APPROVAL)", async () => {
  const g = await gate("clean");
  assert.equal(g.review.status, "succeeded");
  assert.deepEqual(g.review.findings, []);
  const v = judgeMergeGate(g.input);
  assert.equal(v.verdict, "HOLD");
  assert.ok(v.reasons.includes("AI_NOT_APPROVAL"), reasons(v));
});

test("열린 필수 지적이 있으면 사람 승인이 있어도 REQUIRED_FINDING_OPEN 으로 막힌다", async () => {
  const g = await gate("required-only");
  assert.equal(g.review.findings.length, 1);
  g.input.humanReviews = [approval(g)];
  const v = judgeMergeGate(g.input);
  assert.equal(v.verdict, "HOLD");
  assert.ok(v.reasons.includes("REQUIRED_FINDING_OPEN"), reasons(v));
});

test("AI 리뷰가 실패한 기록뿐이면 리뷰 요건을 못 채운다(AI_REVIEW_FAILED) — 읽지 못한 답은 리뷰가 아니다", async () => {
  const g = await gate("prose");
  assert.equal(g.review.status, "failed");
  const v = judgeMergeGate(g.input);
  assert.equal(v.verdict, "HOLD");
  assert.ok(v.reasons.includes("AI_REVIEW_FAILED"), reasons(v));
  assert.equal(v.reasons.includes("AI_NOT_APPROVAL"), false);
});

test("다른 tree 의 AI 리뷰는 현재 판정에서 오래된 기록이다(STALE) — 근거로 쓰이지 않는다", async () => {
  const g = await gate("clean");
  g.input.current = { ...g.input.current, headTree: "0".repeat(40) };
  const v = judgeMergeGate(g.input);
  assert.equal(v.verdict, "HOLD");
  assert.ok(v.reasons.includes("STALE"), reasons(v));
  assert.equal(v.reasons.includes("AI_NOT_APPROVAL"), false, "오래된 리뷰가 현재 근거(aiOk)로 쓰였다");
});
