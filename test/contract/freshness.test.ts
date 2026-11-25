// 유효기간 - tree 기준 만료, patch-id 로 승인 유지, "승인 만료"와 "재검사 필요" 분리.
import { test } from "node:test";
import assert from "node:assert/strict";
import { freshnessOf, observeHead } from "../../src/contract/freshness.ts";
import { judgeMergeGate } from "../../src/contract/judge.ts";
import type { DecisionEvent } from "../../src/contract/types.ts";
import {
  OID,
  aiReview,
  answerReceived,
  cardIssued,
  change,
  checkReceipt,
  current,
  gateInput,
  humanReview,
} from "./helpers.ts";

const NEW_COMMIT = "0".repeat(40);
const NEW_TREE = "8".repeat(40);

test("amend(같은 tree 새 커밋): 커밋이 이어 붙고 모든 기록이 유지된다", () => {
  const c = change();
  const next = observeHead(c, NEW_COMMIT, c.head.tree);
  assert.deepEqual(next.head.commits, [OID.head, NEW_COMMIT]);
  assert.equal(next.head.tree, c.head.tree);
  assert.deepEqual(c.head.commits, [OID.head], "원본은 바뀌지 않는다");
  assert.deepEqual(observeHead(next, NEW_COMMIT, c.head.tree).head.commits, [OID.head, NEW_COMMIT], "마지막 커밋을 다시 보면 그대로");
  assert.deepEqual(observeHead(next, OID.head, c.head.tree).head.commits, [NEW_COMMIT, OID.head], "A→B→A 면 A 가 끝(최신)");

  const cur = { ...current(), headCommits: next.head.commits };
  for (const rec of [checkReceipt(), aiReview(), humanReview(), answerReceived()]) {
    assert.deepEqual(freshnessOf(rec, cur), { fresh: true });
  }
  assert.equal(judgeMergeGate({ ...gateInput(), change: next, current: cur }).verdict, "PASS");
});

test("tree 변경: head 를 새로 잡고 검사·AI·결정이 만료된다", () => {
  const c = change();
  const next = observeHead(c, NEW_COMMIT, NEW_TREE);
  assert.deepEqual(next.head, { tree: NEW_TREE, commits: [NEW_COMMIT] });
  assert.equal(c.head.tree, OID.headTree, "원본은 바뀌지 않는다");

  const cur = {
    ...current(),
    headTree: NEW_TREE,
    resultTree: NEW_TREE,
    headCommits: [NEW_COMMIT],
    patchId: "patch-2",
    diffFingerprint: "diff-2",
  };
  assert.deepEqual(freshnessOf(checkReceipt(), cur), { fresh: false, reason: "STALE_TREE" });
  assert.deepEqual(freshnessOf(aiReview(), cur), { fresh: false, reason: "STALE_TREE" });
  assert.deepEqual(freshnessOf(humanReview(), cur), { fresh: false, reason: "STALE_PATCH" });
  assert.deepEqual(freshnessOf(answerReceived(), cur), { fresh: false, reason: "STALE_PATCH" });
});

test("base 이동 + 같은 patch-id: 사람 승인은 유지, 게이트는 RECHECK_REQUIRED (STALE 아님)", () => {
  const cur = { ...current(), baseCommit: OID.other, resultTree: NEW_TREE };
  assert.deepEqual(freshnessOf(humanReview(), cur), { fresh: true });
  assert.deepEqual(freshnessOf(answerReceived(), cur), { fresh: true });
  assert.deepEqual(freshnessOf(aiReview(), cur), { fresh: true });
  assert.deepEqual(freshnessOf(checkReceipt(), cur), { fresh: false, reason: "STALE_TREE" });

  const v = judgeMergeGate({ ...gateInput(), current: cur, expectedTargetOid: OID.other });
  assert.equal(v.verdict, "HOLD");
  assert.ok(v.reasons.includes("RECHECK_REQUIRED"));
  assert.ok(!v.reasons.includes("STALE"));
});

test("patch-id 변경: 사람 승인·답이 만료되고 게이트는 STALE", () => {
  const cur = { ...current(), patchId: "patch-2" };
  assert.deepEqual(freshnessOf(humanReview(), cur), { fresh: false, reason: "STALE_PATCH" });
  assert.deepEqual(freshnessOf(answerReceived(), cur), { fresh: false, reason: "STALE_PATCH" });
  const v = judgeMergeGate({ ...gateInput(), current: cur });
  assert.equal(v.verdict, "HOLD");
  assert.ok(v.reasons.includes("STALE"));
  assert.ok(!v.reasons.includes("RECHECK_REQUIRED"));
});

test("정책 변경: 검사·사람 검토·결정이 모두 만료된다", () => {
  const cur = { ...current(), policyFingerprint: "policy-2" };
  assert.deepEqual(freshnessOf(checkReceipt(), cur), { fresh: false, reason: "STALE_POLICY" });
  assert.deepEqual(freshnessOf(humanReview(), cur), { fresh: false, reason: "STALE_POLICY" });
  assert.deepEqual(freshnessOf(answerReceived(), cur), { fresh: false, reason: "STALE_POLICY" });
  assert.deepEqual(judgeMergeGate({ ...gateInput(), current: cur }), { verdict: "HOLD", reasons: ["STALE"] });
});

test("unknown 과 비교하면 not fresh (STALE_UNKNOWN)", () => {
  const r = checkReceipt();
  r.subject.tree = "unknown";
  assert.deepEqual(freshnessOf(r, current()), { fresh: false, reason: "STALE_UNKNOWN" });
  const p = checkReceipt();
  p.policy.fingerprint = "unknown";
  assert.deepEqual(freshnessOf(p, current()), { fresh: false, reason: "STALE_UNKNOWN" });
  const h = humanReview();
  h.subject.patchId = "unknown";
  assert.deepEqual(freshnessOf(h, current()), { fresh: false, reason: "STALE_UNKNOWN" });
  assert.deepEqual(freshnessOf(answerReceived(), { ...current(), patchId: "unknown" }), {
    fresh: false,
    reason: "STALE_UNKNOWN",
  });
});

test("AI 리뷰: diff·지침 fingerprint 가 바뀌면 만료", () => {
  assert.deepEqual(freshnessOf(aiReview(), { ...current(), diffFingerprint: "diff-2" }), {
    fresh: false,
    reason: "STALE_DIFF",
  });
  assert.deepEqual(freshnessOf(aiReview(), { ...current(), instructionsFingerprint: "instr-2" }), {
    fresh: false,
    reason: "STALE_INSTRUCTIONS",
  });
});

test("다른 저장소(rootCommit)의 기록은 STALE_TREE", () => {
  const cur = { ...current(), repo: { ...current().repo, rootCommit: OID.other } };
  assert.deepEqual(freshnessOf(humanReview(), cur), { fresh: false, reason: "STALE_TREE" });
  assert.deepEqual(freshnessOf(checkReceipt(), cur), { fresh: false, reason: "STALE_TREE" });
});

test("카드 버전: 최신 버전이 아니거나 만료 이벤트가 있으면 답은 승인이 아니다", () => {
  assert.deepEqual(freshnessOf(answerReceived(), current(), { latestCardVersion: 2 }), {
    fresh: false,
    reason: "STALE_CARD",
  });
  const expired: DecisionEvent = {
    schemaVersion: 0,
    type: "expired",
    cardId: "card-1",
    cardVersion: 1,
    reason: "STALE_CARD",
    at: "2026-09-30T12:00:00Z",
  };
  const onlyAnswer = { ...gateInput(), humanReviews: [], decisions: [cardIssued(), answerReceived()] };
  assert.equal(judgeMergeGate(onlyAnswer).verdict, "PASS");
  assert.deepEqual(judgeMergeGate({ ...onlyAnswer, decisions: [cardIssued(), answerReceived(), expired] }), {
    verdict: "HOLD",
    reasons: ["STALE"],
  });
});
