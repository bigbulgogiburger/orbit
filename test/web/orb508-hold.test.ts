import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { createOneAct } from "../../ui/src/lib/one-act.ts";
import { repoAction, type DecisionIo } from "../../ui/src/lib/one-act-card.ts";
import * as mergeGate from "../../ui/src/lib/merge-gate.ts";
import type { CardState } from "../../ui/src/lib/types.ts";

const gate: mergeGate.MergeGate = {
  verdict: "HOLD", reasons: [], blockers: [{ code: "NO_APPLIED_APPROVAL", message: "승인 적용 대기" }],
  explain: [], notes: [], gateHash: "gate", projectId: "p", targetRef: "refs/heads/main",
  targetOid: "base", head: "head", base: "base", headTree: "tree", resultTree: "result",
  changeId: null, policy: null, checkedOut: null, requiredScopes: [], branches: ["refs/heads/main"], recentMerges: [],
  evidence: {
    check: { state: "PASS", label: "통과", receiptId: "check" },
    ai: { state: "NO_FINDINGS", label: "지적 없음", reviewId: null, reason: null },
    openFindings: [],
    humanReviews: [{ id: "review", verdict: "approve", reviewer: "reviewer", selfReview: false, identityVerified: true, fresh: true, at: "2026-12-03" }],
    decision: { answer: null, effective: false, cardId: "card" },
  },
};
const options = { refusal: null, staleResolvable: false, requiresHumanReview: false };
const otherBlocker = { blockers: [...gate.blockers, { code: "TARGET_MOVED", message: "대상 변경" }] };
const cases = [
  ["사람 검토 뒤 적용한 승인만 남으면 풀 수 있어요", {}, true],
  ["승인 사유만 남아도 풀 수 있어요", { reasons: ["NO_APPROVAL"], blockers: [] }, true],
  ["사유와 막힘이 모두 비었으면 거부해요", { blockers: [] }, false],
  ["다른 막힘이 하나라도 있으면 거부해요", otherBlocker, false],
  ["버튼이 풀 수 없는 사유면 거부해요", { reasons: ["NO_EVIDENCE"] }, false],
  ["근거가 없으면 거부해요", { evidence: null }, false],
  ["통과한 판정은 HOLD로 보지 않아요", { verdict: "PASS" }, false],
] satisfies [string, Partial<mergeGate.MergeGate>, boolean][];
function checkHold(resolve: typeof mergeGate.resolvableHold, patch: Partial<mergeGate.MergeGate>, expected: boolean) {
  assert.equal(resolve({ ...gate, ...patch }, options), expected);
}
for (const [name, patch, expected] of cases) {
  test(name, () => checkHold(mergeGate.resolvableHold, patch, expected));
}
test("서버 거절을 받은 판정은 풀 수 없어요", () => {
  assert.equal(mergeGate.resolvableHold(gate, { ...options, refusal: { hash: "gate", text: "대상 변경" } }), false);
});
test("저장소가 현재 거절과 복구 조건을 순수 함수에 전달해요", () => {
  const repo = readFileSync(new URL("../../ui/src/pages/repo.tsx", import.meta.url), "utf8");
  assert.match(repo, /resolvableHold\(executableGate,\s*\{\s*refusal,\s*staleResolvable: resolvesApprovalStale,\s*requiresHumanReview: action\.requiresHumanReview,?\s*\}\)/);
});
test("막힘 검사 한 줄을 지운 사본은 같은 거부 시험에서 실패해요", () => {
  const source = readFileSync(new URL("../../ui/src/lib/merge-gate.ts", import.meta.url), "utf8");
  const guard = '    && gate.blockers.every((b) => b.code === "NO_APPLIED_APPROVAL") // GUARD:orb508-hold';
  assert.ok(source.includes(guard));
  const sourceWithoutGuard = source.replace(guard, "");
  const module = { exports: {} as Pick<typeof mergeGate, "resolvableHold"> };
  runInNewContext(transformSync(sourceWithoutGuard, { loader: "ts", format: "cjs" }).code, {
    module, exports: module.exports, require: () => ({ STATE: {} }),
  });
  assert.throws(() => checkHold(module.exports.resolvableHold, otherBlocker, false), {
    name: "AssertionError", actual: true, expected: false,
  });
});
test("사람 검토가 더 늦어도 적용한 거절 카드에 다시 답하거나 merge하지 않아요", async () => {
  const rejected = { ...gate, evidence: { ...gate.evidence!, decision: { ...gate.evidence!.decision, answer: "reject" } } };
  assert.equal(mergeGate.resolvableHold(rejected, options), true);
  const card: CardState = { available: true, cardId: "card", latest: 1, viewHash: "view",
    view: { head: "head", base: "base", tree: "tree" } as NonNullable<CardState["view"]>,
    versions: [{ version: 1, answer: "reject", applied: true, state: "ANSWERED", fresh: true, issuedViewHash: "view", identityVerified: true }] as CardState["versions"],
  };
  const io: DecisionIo = {
    get: async <T,>() => rejected as T,
    post: async () => assert.fail("적용한 거절 뒤에 쓰기를 보내면 안 돼요"),
  };
  const machine = createOneAct(() => {});
  await machine.press("view", repoAction({ base: "/repo", card, current: () => card, range: {}, answer: "approve", merge: rejected }, io), true);
  await machine.confirm("view");
  assert.equal(machine.state.status, "stale");
  assert.deepEqual(machine.state.completed, []);
});
