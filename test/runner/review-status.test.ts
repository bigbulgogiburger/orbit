import assert from "node:assert/strict";
import test from "node:test";
import type { AiReview, Current } from "../../src/contract/types.ts";
import { REVIEW_LABEL, type ReviewState, reviewStatusOf } from "../../src/runner/review-status.ts";
import { OID, aiReview, current, repo } from "../contract/helpers.ts";

const review = (o: Partial<AiReview> & { id: string }): AiReview => ({ ...aiReview(), ...o });
const at = (n: number): string => `2026-09-30T11:00:0${n}Z`;
const cur = (o: Partial<Current> = {}): Current => ({ ...current(), ...o });

test("기록이 없으면 미실행이다(사유: 기록 없음)", () => {
  const s = reviewStatusOf([], cur());
  assert.equal(s.state, "NOT_RUN");
  assert.equal(s.label, "[미실행]");
  assert.equal(s.reviewId, null);
  assert.match(s.reason ?? "", /기록이 없어요/);
});

test("지적 없음: 성공했고 지적이 0개면 NO_FINDINGS 이고 라벨에 승인 아님이 붙는다", () => {
  const s = reviewStatusOf([review({ id: "r1" })], cur());
  assert.equal(s.state, "NO_FINDINGS");
  assert.equal(s.label, "[지적 없음 · 승인 아님]");
  assert.deepEqual(s.findings, { total: 0, requiredOpen: 0 });
});

test("지적: 열린 필수 지적만 requiredOpen 에 센다(해결된 필수·제안은 뺀다)", () => {
  const findings: AiReview["findings"] = [
    { id: "f1", required: true, text: "열림", resolution: null },
    { id: "f2", required: true, text: "고침", resolution: { kind: "fixed", reason: "수정함" } },
    { id: "f3", required: false, text: "제안", resolution: null },
  ];
  const s = reviewStatusOf([review({ id: "r1", findings })], cur());
  assert.equal(s.state, "FINDINGS");
  assert.equal(s.label, "[지적]");
  assert.deepEqual(s.findings, { total: 3, requiredOpen: 1 });
});

test("실패·중단은 FAILED, 미실행은 NOT_RUN 이고 사유를 보인다", () => {
  const failed = reviewStatusOf([review({ id: "r1", status: "failed", notRunReason: "답을 읽지 못했다" })], cur());
  assert.equal(failed.state, "FAILED");
  assert.equal(failed.reason, "답을 읽지 못했다");
  const aborted = reviewStatusOf([review({ id: "r2", status: "aborted", notRunReason: "제한 시간" })], cur());
  assert.equal(aborted.state, "FAILED");
  assert.equal(aborted.label, REVIEW_LABEL.FAILED);
  const notRun = reviewStatusOf([review({ id: "r3", status: "not-run", notRunReason: "CLI 없음" })], cur());
  assert.equal(notRun.state, "NOT_RUN");
  assert.equal(notRun.reason, "CLI 없음");
  assert.equal(notRun.reviewId, "r3");
});

test("오래됨: tree·diff·지침 중 하나라도 바뀌면 지적도 지적 없음도 오래됨이다", () => {
  const withFindings = review({ id: "r1", findings: [{ id: "f1", required: true, text: "x", resolution: null }] });
  const clean = review({ id: "r2" });
  const cases: [Partial<Current>, string][] = [
    [{ headTree: OID.other }, "STALE_TREE"],
    [{ diffFingerprint: "diff-2" }, "STALE_DIFF"],
    [{ instructionsFingerprint: "instr-2" }, "STALE_INSTRUCTIONS"],
  ];
  for (const [change, reason] of cases) {
    for (const r of [withFindings, clean]) {
      const s = reviewStatusOf([r], cur(change));
      assert.equal(s.state, "STALE", `${reason} ${r.id}`);
      assert.equal(s.staleReason, reason);
      assert.equal(s.label, "[오래됨]");
      assert.equal(s.reviewId, r.id);
      assert.deepEqual(s.findings, { total: 0, requiredOpen: 0 }, "오래된 지적이 현재 근거로 나왔다");
    }
  }
});

test("모르는 값과는 비교할 수 없어 오래됨이다(diff 지문 unknown)", () => {
  const s = reviewStatusOf([review({ id: "r1", subject: { ...aiReview().subject, diffFingerprint: "unknown" } })], cur({ diffFingerprint: "unknown" }));
  assert.equal(s.state, "STALE");
  assert.equal(s.staleReason, "STALE_UNKNOWN");
});

test("다른 저장소의 기록은 같은 tree 여도 쓰지 않는다", () => {
  const other = review({ id: "r1", subject: { ...aiReview().subject, repo: { ...repo(), rootCommit: OID.other } } });
  const s = reviewStatusOf([other], cur());
  assert.equal(s.state, "NOT_RUN");
  assert.equal(s.reviewId, null);
});

test("맞는 기록이 여럿이면 성공한 것 중 가장 늦은 것을 쓴다 - 나중의 실패가 앞의 유효한 성공을 가리지 않는다", () => {
  const rs = [
    review({ id: "old-success", at: at(1) }),
    review({ id: "new-failure", at: at(5), status: "failed", notRunReason: "x" }),
    review({ id: "new-success", at: at(3), findings: [{ id: "f1", required: false, text: "t", resolution: null }] }),
  ];
  const s = reviewStatusOf(rs, cur());
  assert.equal(s.reviewId, "new-success");
  assert.equal(s.state, "FINDINGS");
  // 성공이 하나도 없으면 가장 늦은 맞는 기록이 상태다.
  const onlyFailures = [review({ id: "f-old", at: at(1), status: "failed", notRunReason: "a" }), review({ id: "f-new", at: at(4), status: "not-run", notRunReason: "b" })];
  const s2 = reviewStatusOf(onlyFailures, cur());
  assert.equal(s2.reviewId, "f-new");
  assert.equal(s2.state, "NOT_RUN");
});

test("오래된 성공은 최신 실패 뒤에서도 근거가 되지 않는다(맞는 기록만 본다)", () => {
  const rs = [review({ id: "stale-success", at: at(1), subject: { ...aiReview().subject, tree: OID.other } }), review({ id: "fresh-failure", at: at(4), status: "failed", notRunReason: "r" })];
  const s = reviewStatusOf(rs, cur());
  assert.equal(s.state, "FAILED");
  assert.equal(s.reviewId, "fresh-failure");
});

test("어느 상태의 라벨에도 통과·PASS·승인됨 표시가 없다", () => {
  for (const state of Object.keys(REVIEW_LABEL) as ReviewState[]) {
    const label = REVIEW_LABEL[state];
    assert.equal(/통과|PASS|승인됨|승인 완료/.test(label), false, `${state}: ${label}`);
  }
  assert.match(REVIEW_LABEL.NO_FINDINGS, /승인 아님/);
});
