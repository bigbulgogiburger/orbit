// Codex 검토(1라운드)가 찾은 PASS 반례. 각 반례는 이제 HOLD 여야 한다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { freshnessOf } from "../../src/contract/freshness.ts";
import { judgeMergeGate } from "../../src/contract/judge.ts";
import { ContractError, parseHumanReview } from "../../src/contract/validate.ts";
import type { HoldReason, MergeGateInput } from "../../src/contract/types.ts";
import { answerReceived, cardIssued, current, gateInput, humanReview } from "./helpers.ts";

const NEW_TREE = "8".repeat(40);

function run(edit: (i: MergeGateInput) => void) {
  const input = gateInput();
  edit(input);
  return judgeMergeGate(input);
}
function assertHoldWith(v: { verdict: string; reasons: HoldReason[] }, reason: HoldReason) {
  assert.equal(v.verdict, "HOLD");
  assert.ok(v.reasons.includes(reason), `reasons=${JSON.stringify(v.reasons)} 에 ${reason} 이 없다`);
}

test("base 그대로 + head tree 변경 + 같은 patch-id(공백만 다른 diff 등): 사람 승인·답은 만료", () => {
  const cur = { ...current(), headTree: NEW_TREE, resultTree: NEW_TREE };
  assert.deepEqual(freshnessOf(humanReview(), cur), { fresh: false, reason: "STALE_TREE" });
  assert.deepEqual(freshnessOf(answerReceived(), cur), { fresh: false, reason: "STALE_TREE" });
  const v = run((i) => {
    i.current = cur;
    i.checks[0]!.subject.tree = NEW_TREE;
    i.aiReviews[0]!.subject.tree = NEW_TREE;
  });
  assertHoldWith(v, "STALE");
});

test("유효한 거절은 더 늦은 신원 미확인 승인이나 오래된 승인으로 뒤집히지 않는다", () => {
  const reject = { ...humanReview(), id: "hr-r", verdict: "reject" as const, at: "2026-09-30T12:00:00Z" };
  const unverified = humanReview();
  unverified.id = "hr-u";
  unverified.at = "2026-09-30T13:00:00Z";
  unverified.reviewer.identityVerified = "unknown";
  assertHoldWith(run((i) => i.humanReviews.push(reject, unverified)), "REJECTED");

  const stale = humanReview();
  stale.id = "hr-s";
  stale.at = "2026-09-30T13:00:00Z";
  stale.subject.patchId = "0".repeat(40);
  assertHoldWith(run((i) => i.humanReviews.push(reject, stale)), "REJECTED");

  // 같은 사람의 더 늦은, 신원 확인된 유효 승인은 거절을 뒤집는다.
  const later = { ...humanReview(), id: "hr-l", at: "2026-09-30T13:00:00Z" };
  assert.equal(run((i) => i.humanReviews.push(reject, later)).verdict, "PASS");
});

test("답은 발급되지 않은 카드 버전을 스스로 선언할 수 없다", () => {
  const a = answerReceived();
  a.cardVersion = 999;
  assert.equal(
    run((i) => {
      i.humanReviews = [];
      i.decisions = [cardIssued(), a];
    }).verdict,
    "HOLD",
  );
  // 발급 대상과 다른 대상에 단 답도 승인이 아니다.
  const b = answerReceived();
  b.target.headCommit = "7".repeat(40);
  assert.equal(
    run((i) => {
      i.humanReviews = [];
      i.decisions = [cardIssued(), b];
    }).verdict,
    "HOLD",
  );
});

test("보고 형식이 none·unknown 이거나 실행 명령이 없으면 NO_REPORT_OR_ZERO_RUN", () => {
  assertHoldWith(run((i) => (i.checks[0]!.report.format = "none")), "NO_REPORT_OR_ZERO_RUN");
  assertHoldWith(run((i) => (i.checks[0]!.report.format = "unknown")), "NO_REPORT_OR_ZERO_RUN");
  assertHoldWith(run((i) => (i.checks[0]!.commands = [])), "NO_REPORT_OR_ZERO_RUN");
});

test("개수가 서로 안 맞는 보고(run 5, 결과 0)는 NO_REPORT_OR_ZERO_RUN", () => {
  assertHoldWith(
    run((i) => (i.checks[0]!.report.counts = { run: 5, passed: 0, failed: 0, skipped: 0 })),
    "NO_REPORT_OR_ZERO_RUN",
  );
});

test("저장소 identity 는 루트 커밋 + 로컬 이름: 로컬 이름이 다르면 기록을 쓰지 않는다", () => {
  const v = run((i) => (i.current = { ...i.current, repo: { ...i.current.repo, localName: "other-project" } }));
  assertHoldWith(v, "STALE");
});

test("사람 검토 대체 경로: 확인 범위가 비었거나 검사 기록 ID 가 없거나 없는 ID 를 가리키면 리뷰가 아니다", () => {
  assert.throws(() => parseHumanReview({ ...humanReview(), checkedScope: "" }), ContractError);
  const onlyHuman = (ids: string[]) =>
    run((i) => {
      i.aiReviews = [];
      i.decisions = [];
      i.humanReviews[0]!.checkReceiptIds = ids;
    });
  assert.equal(onlyHuman(["chk-1"]).verdict, "PASS");
  assertHoldWith(onlyHuman([]), "NO_REVIEW");
  assertHoldWith(onlyHuman(["chk-missing"]), "NO_REVIEW");
});

// ── Codex 검토 2라운드 반례 ──

test("머지할 변경(change)의 head·patch-id 가 현재 값과 다르면 STALE", () => {
  assertHoldWith(run((i) => (i.change.head = { tree: NEW_TREE, commits: ["7".repeat(40)] })), "STALE");
  assertHoldWith(run((i) => (i.change.patchId = "0".repeat(40))), "STALE");
  assertHoldWith(run((i) => (i.change.patchId = "unknown")), "STALE");
});

test("카드마다 가장 늦은 유효한 답만 본다: 늦은 신원 미확인 승인·모르는 답은 옛 승인을 되살리지 않는다", () => {
  const lateUnverified = answerReceived();
  lateUnverified.at = "2026-09-30T12:00:00Z";
  lateUnverified.by.identityVerified = "unknown";
  assertHoldWith(
    run((i) => {
      i.humanReviews = [];
      i.decisions.push(lateUnverified);
    }),
    "IDENTITY_UNVERIFIED",
  );
  const lateOther = answerReceived();
  lateOther.at = "2026-09-30T12:00:00Z";
  lateOther.answer = "unknown-choice";
  assertHoldWith(
    run((i) => {
      i.humanReviews = [];
      i.decisions.push(lateOther);
    }),
    "AI_NOT_APPROVAL",
  );
});

test("사람 검토를 승인으로 쓸 때도 이 변경의 검사 기록을 가리켜야 한다", () => {
  assertHoldWith(
    run((i) => {
      i.decisions = [];
      i.humanReviews[0]!.checkReceiptIds = ["missing"];
    }),
    "AI_NOT_APPROVAL",
  );
});

test("전부 건너뛴 보고(실제로 돈 검사 0건)는 NO_REPORT_OR_ZERO_RUN", () => {
  assertHoldWith(
    run((i) => {
      i.checks[0]!.policy.maxSkipped = 5;
      i.checks[0]!.report.counts = { run: 5, passed: 0, failed: 0, skipped: 5 };
    }),
    "NO_REPORT_OR_ZERO_RUN",
  );
});

// ── Codex 델타 확인 반례 ──

test("거절은 카드의 최신 답이 승인일 때만 그 답으로 뒤집힌다(옛 승인 답은 못 뒤집는다)", () => {
  const reject = { ...humanReview(), id: "hr-r", verdict: "reject" as const, at: "2026-09-30T11:30:00Z" };
  reject.reviewer.name = "owner";
  const approve = answerReceived();
  approve.at = "2026-09-30T12:00:00Z";
  const other = answerReceived();
  other.at = "2026-09-30T13:00:00Z";
  other.answer = "자유 문구";
  assertHoldWith(run((i) => i.humanReviews.push(reject) && i.decisions.push(approve, other)), "REJECTED");
});
