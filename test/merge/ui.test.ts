// 머지 게이트 화면 규칙(ui/src/lib/merge-gate.ts) — React 없이 순수 함수만.
// 확인창을 연 뒤 판정이 바뀌면 바뀜으로 막고 보내는 본문은 얼린 판정 그대로, 병합 버튼은 통과·범위 앎·깨끗한 체크아웃일 때만.
import assert from "node:assert/strict";
import test from "node:test";
import { changedSince } from "../../ui/src/lib/decision.ts";
import { type MergeGate, canMerge, decisionBadge, humanReviewBody, mergeBody, needsHuman, seenGateOf } from "../../ui/src/lib/merge-gate.ts";

const H = (c: string) => c.repeat(40);
function gate(o: Partial<MergeGate> = {}): MergeGate {
  return {
    verdict: "PASS",
    reasons: [],
    blockers: [],
    explain: [],
    notes: [],
    gateHash: `sha256:${"1".repeat(64)}`,
    projectId: "prj-a-00000000",
    targetRef: "refs/heads/main",
    targetOid: H("a"),
    head: H("b"),
    base: H("a"),
    headTree: H("c"),
    resultTree: H("c"),
    changeId: "chg-1",
    policy: { source: "protected-base", fingerprint: "blob:x" },
    requiredScopes: ["test"],
    evidence: { check: { state: "PASS", label: "[통과]", receiptId: "r" }, ai: { state: "NO_FINDINGS", label: "x", reviewId: "v", reason: null }, openFindings: [], humanReviews: [], decision: { cardId: "card-1", answer: "approve", effective: true } },
    checkedOut: null,
    branches: ["refs/heads/main"],
    recentMerges: [],
    ...o,
  };
}

test("확인창을 연 뒤 판정이 G1 → G2(새 head)로 바뀌면 바뀜으로 막고, 보내는 본문은 얼린 G1 이다", () => {
  const g1 = gate();
  const frozen = seenGateOf(g1);
  assert.ok(frozen !== null);
  const g2 = gate({ gateHash: `sha256:${"2".repeat(64)}`, head: H("d") });
  assert.equal(changedSince(frozen, seenGateOf(g1)), false);
  assert.equal(changedSince(frozen, seenGateOf(g2)), true);
  assert.deepEqual(mergeBody(frozen), { head: H("b"), base: H("a"), target: "refs/heads/main", seenGateHash: g1.gateHash });
  assert.deepEqual(humanReviewBody(frozen, "approve", "diff"), { head: H("b"), base: H("a"), target: "refs/heads/main", seenGateHash: g1.gateHash, verdict: "approve", checkedScope: "diff" });
});

test("reject: 범위를 모르는 판정은 얼릴 것이 없다(null) - 지금 값을 못 읽어도 바뀜으로 본다", () => {
  assert.equal(seenGateOf(gate({ head: null })), null);
  assert.equal(seenGateOf(gate({ base: null })), null);
  assert.equal(seenGateOf(gate({ gateHash: "" })), null);
  assert.equal(seenGateOf(undefined), null);
  assert.equal(changedSince(seenGateOf(gate()), null), true);
});

test("merge 버튼: 통과 + 막힘 없음 + 결과 tree 앎 + 체크아웃 폴더 깨끗(또는 없음)일 때만", () => {
  assert.equal(canMerge(gate()), true);
  assert.equal(canMerge(gate({ checkedOut: { path: "x", clean: true } })), true);
  for (const bad of [
    gate({ verdict: "HOLD", reasons: ["NO_APPROVAL"] }),
    gate({ blockers: [{ code: "CONFLICT", message: "x" }] }),
    gate({ resultTree: null }),
    gate({ targetOid: null }),
    gate({ checkedOut: { path: "x", clean: false } }),
  ]) {
    assert.equal(canMerge(bad), false, JSON.stringify(bad).slice(0, 120));
  }
  assert.equal(canMerge(undefined), false);
});

test("사람 검토 칸은 리뷰가 없거나 AI 리뷰가 실패한 보류에서만 - 승인이 없다는 이유로는 열지 않는다(승인은 카드)", () => {
  assert.equal(needsHuman(gate({ verdict: "HOLD", reasons: ["NO_REVIEW", "NO_APPROVAL"] })), true);
  assert.equal(needsHuman(gate({ verdict: "HOLD", reasons: ["AI_REVIEW_FAILED"] })), true);
  assert.equal(needsHuman(gate({ verdict: "HOLD", reasons: ["AI_NOT_APPROVAL"] })), false, "사람 검토 기록이 승인을 대신하는 것처럼 보였다");
  assert.equal(needsHuman(gate({ verdict: "HOLD", reasons: ["NO_APPROVAL"] })), false);
  assert.equal(needsHuman(gate({ verdict: "HOLD", reasons: ["TARGET_MOVED"] })), false);
  assert.equal(needsHuman(gate()), false);
  assert.equal(needsHuman(gate({ verdict: "HOLD", reasons: ["NO_REVIEW"], evidence: null })), false);
});

test("카드 뱃지: 효력은 서버의 effective 만 - 적용됐어도 오래된 승인·보류·거절은 '효력 있음'이 아니다", () => {
  assert.deepEqual(decisionBadge({ answer: "approve", effective: true }), { tone: "ok", text: "카드 승인 · 효력 있음" });
  for (const d of [
    { answer: "approve", effective: false },
    { answer: "hold", effective: false },
    { answer: "reject", effective: false },
    { answer: null, effective: false },
  ]) {
    const b = decisionBadge(d);
    assert.notEqual(b.tone, "ok", JSON.stringify(d));
    assert.doesNotMatch(b.text, /효력 있음/, JSON.stringify(d));
  }
  assert.match(decisionBadge({ answer: "approve", effective: false }).text, /효력 없음/);
});
