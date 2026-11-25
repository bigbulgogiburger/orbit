// 초록 승격 금지 9종 - 기준 입력(PASS)에서 하나만 깨뜨리면 HOLD + 해당 이유.
import { test } from "node:test";
import assert from "node:assert/strict";
import { judgeEvidence, judgeMergeGate } from "../../src/contract/judge.ts";
import type { CheckReceipt, HoldReason, MergeGateInput } from "../../src/contract/types.ts";
import { OID, aiReview, answerReceived, current, gateInput, humanReview } from "./helpers.ts";

/** 기준 입력의 첫 검사 기록만 바꿔 게이트를 돌린다. */
function withCheck(edit: (r: CheckReceipt) => void) {
  const input = gateInput();
  edit(input.checks[0]!);
  return judgeMergeGate(input);
}
function withInput(edit: (i: MergeGateInput) => void) {
  const input = gateInput();
  edit(input);
  return judgeMergeGate(input);
}
function assertHold(v: { verdict: string; reasons: HoldReason[] }, reasons: HoldReason[]) {
  assert.equal(v.verdict, "HOLD");
  assert.deepEqual(v.reasons, reasons);
}

test("기준 입력은 PASS (게이트·검사 기록 모두)", () => {
  assert.deepEqual(judgeMergeGate(gateInput()), { verdict: "PASS", reasons: [] });
  assert.deepEqual(judgeEvidence(gateInput().checks[0]!, current()), { verdict: "PASS", reasons: [] });
});

test("① 증거 부재: 필수 scope 의 검사 기록이 없으면 NO_EVIDENCE", () => {
  assertHold(withInput((i) => (i.checks = [])), ["NO_EVIDENCE"]);
  assertHold(withInput((i) => (i.requiredScopes = ["test", "lint"])), ["NO_EVIDENCE"]);
  assertHold(withInput((i) => (i.requiredScopes = [])), ["NO_EVIDENCE"]);
});

test("① 증거 부재: result 가 passed 가 아니면 NO_EVIDENCE", () => {
  assertHold(withCheck((r) => (r.result = "failed")), ["NO_EVIDENCE"]);
  assertHold(withCheck((r) => (r.result = "unknown")), ["NO_EVIDENCE"]);
});

test("② 다른 tree 에서 돈 검사는 OTHER_TREE", () => {
  const v = withCheck((r) => (r.subject.tree = OID.other));
  assert.equal(v.verdict, "HOLD");
  assert.ok(v.reasons.includes("OTHER_TREE"));
  const u = withCheck((r) => (r.subject.tree = "unknown"));
  assert.equal(u.verdict, "HOLD");
  assert.ok(u.reasons.includes("OTHER_TREE"));
});

test("③ 정책을 head 에서 읽었거나 모르면 POLICY_UNPROTECTED", () => {
  assertHold(withCheck((r) => (r.policy.source = "head")), ["POLICY_UNPROTECTED"]);
  assertHold(withCheck((r) => (r.policy.source = "unknown")), ["POLICY_UNPROTECTED"]);
});

test("④ 신원 미확인(러너·검토자·답한 사람)은 IDENTITY_UNVERIFIED", () => {
  assertHold(withCheck((r) => (r.runner.identityVerified = "unknown")), ["IDENTITY_UNVERIFIED"]);
  assertHold(
    withInput((i) => {
      i.humanReviews[0]!.reviewer.identityVerified = false;
      const a = answerReceived();
      a.by.identityVerified = "unknown";
      i.decisions = [a];
    }),
    ["IDENTITY_UNVERIFIED"],
  );
});

test("⑤ 보고 부재·실행 0건은 NO_REPORT_OR_ZERO_RUN", () => {
  assertHold(withCheck((r) => (r.report.counts = "unknown")), ["NO_REPORT_OR_ZERO_RUN"]);
  assertHold(withCheck((r) => (r.report.parsed = false)), ["NO_REPORT_OR_ZERO_RUN"]);
  assertHold(withCheck((r) => (r.report.counts = { run: 0, passed: 0, failed: 0, skipped: 0 })), ["NO_REPORT_OR_ZERO_RUN"]);
  assertHold(withCheck((r) => (r.policy.minRun = 10)), ["NO_REPORT_OR_ZERO_RUN"]);
  assertHold(withCheck((r) => (r.report.counts = { run: 5, passed: 4, failed: 0, skipped: 1 })), ["NO_REPORT_OR_ZERO_RUN"]);
});

test("⑥ 가려진 실패는 MASKED_FAILURE", () => {
  assertHold(withCheck((r) => (r.maskedFailures = 1)), ["MASKED_FAILURE"]);
  assertHold(withCheck((r) => (r.maskedFailures = "unknown")), ["MASKED_FAILURE"]);
  assertHold(withCheck((r) => (r.commands[0]!.exitCode = 1)), ["MASKED_FAILURE"]);
  assertHold(withCheck((r) => (r.commands[0]!.exitCode = "unknown")), ["MASKED_FAILURE"]);
});

test("⑦ AI '지적 없음' 만으로는 승인이 아니다: AI_NOT_APPROVAL", () => {
  const v = withInput((i) => {
    i.aiReviews = [aiReview()]; // 지적 0건, 성공
    i.humanReviews = [];
    i.decisions = [];
  });
  assertHold(v, ["AI_NOT_APPROVAL"]);
  // judgeEvidence 에 AI 기록을 억지로 넣어도 HOLD
  const e = judgeEvidence(aiReview() as unknown as CheckReceipt, current());
  assert.equal(e.verdict, "HOLD");
  assert.ok(e.reasons.includes("AI_NOT_APPROVAL"));
});

test("⑧ 미커밋·미추적 파일 혼입은 DIRTY_WORKTREE", () => {
  assertHold(withCheck((r) => (r.worktree.strayPaths = ["scratch.txt"])), ["DIRTY_WORKTREE"]);
  assertHold(withCheck((r) => (r.worktree.clean = "unknown")), ["DIRTY_WORKTREE"]);
});

test("⑨ 오래된 기록은 STALE", () => {
  assertHold(withCheck((r) => (r.policy.fingerprint = "policy-0")), ["STALE"]);
  assertHold(withCheck((r) => (r.policy.fingerprint = "unknown")), ["STALE"]);
  assertHold(withCheck((r) => (r.subject.repo.rootCommit = OID.other)), ["STALE"]);
});

test("호스트 보고 검사 기록도 같은 규칙: counts·maskedFailures 가 unknown 이면 HOLD", () => {
  const v = withCheck((r) => {
    r.provenance = "host-reported";
    r.report = { format: "unknown", parsed: "unknown", sha256: null, counts: "unknown" };
    r.maskedFailures = "unknown";
    r.commands = [];
    r.adapter = {
      host: "github",
      tool: "check-run",
      checkRunId: 1,
      appId: "unknown",
      name: "test",
      conclusion: "success",
      completedAt: "unknown",
    };
  });
  assertHold(v, ["NO_REPORT_OR_ZERO_RUN", "MASKED_FAILURE"]);
});

test("리뷰: AI 실패·중단은 AI_REVIEW_FAILED, 리뷰가 없으면 NO_REVIEW, 필수 지적 미해결은 REQUIRED_FINDING_OPEN", () => {
  assertHold(
    withInput((i) => {
      i.aiReviews[0]!.status = "failed";
      i.humanReviews = [];
    }),
    ["AI_REVIEW_FAILED"],
  );
  assertHold(
    withInput((i) => {
      i.aiReviews[0]!.status = "not-run";
      i.humanReviews = [];
    }),
    ["NO_REVIEW"],
  );
  assertHold(
    withInput((i) => i.aiReviews[0]!.findings.push({ id: "f1", required: true, text: "x", resolution: null })),
    ["REQUIRED_FINDING_OPEN"],
  );
  // 사람 검토 기록이 있으면 AI 미실행이어도 리뷰 요건 충족
  assert.equal(withInput((i) => (i.aiReviews[0]!.status = "not-run")).verdict, "PASS");
});

test("승인: 거절은 REJECTED, 승인이 없으면 NO_APPROVAL, 목표가 움직이면 TARGET_MOVED", () => {
  assertHold(
    withInput((i) => {
      const r = humanReview();
      r.id = "hr-2";
      r.verdict = "reject";
      r.at = "2026-09-30T12:00:00Z";
      i.humanReviews.push(r);
    }),
    ["REJECTED"],
  );
  assertHold(
    withInput((i) => {
      i.aiReviews = [];
      i.humanReviews = [];
      i.decisions = [];
    }),
    ["NO_REVIEW", "NO_APPROVAL"],
  );
  assertHold(withInput((i) => (i.expectedTargetOid = OID.other)), ["TARGET_MOVED"]);
});

test("답 문구: reject 는 REJECTED, 승인 뒤 늦게 온 reject 가 이긴다, 모르는 답은 승인이 아니다", () => {
  assertHold(
    withInput((i) => {
      i.humanReviews = [];
      const a = answerReceived();
      a.answer = "reject";
      i.decisions = [i.decisions[0]!, a];
    }),
    ["AI_NOT_APPROVAL", "REJECTED"],
  );
  assertHold(
    withInput((i) => {
      i.humanReviews = [];
      const later = answerReceived();
      later.answer = "reject";
      later.at = "2026-09-30T12:00:00Z";
      i.decisions.push(later);
    }),
    ["AI_NOT_APPROVAL", "REJECTED"],
  );
  assertHold(
    withInput((i) => {
      i.humanReviews = [];
      const a = answerReceived();
      a.answer = "좋아요";
      i.decisions = [i.decisions[0]!, a];
    }),
    ["AI_NOT_APPROVAL"],
  );
});

test("다른 변경의 기록은 증거로 쓰지 않는다", () => {
  assertHold(withCheck((r) => (r.changeId = "chg-other")), ["NO_EVIDENCE"]);
});
