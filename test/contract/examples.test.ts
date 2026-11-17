// 예제 fixture 3건이 검사기를 통과하고, 판정이 fixture 의 expect 와 맞는지 본다.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { judgeMergeGate } from "../../src/contract/judge.ts";
import {
  parseAiReview,
  parseChange,
  parseCheckReceipt,
  parseDecisionEvent,
  parseHumanReview,
  parseMergeGateInput,
  parseMergeObservation,
} from "../../src/contract/validate.ts";
import type { DecisionEvent, HoldReason } from "../../src/contract/types.ts";

type Fixture = {
  env: string;
  note: string;
  records: {
    change: unknown;
    checks: unknown[];
    aiReviews: unknown[];
    humanReviews: unknown[];
    decisions: unknown[];
    gate: Record<string, unknown>;
    observation: unknown;
  };
  expect: { gate: "PASS" | "HOLD"; reasons: HoldReason[] };
};

const NAMES = ["github-c1", "gitlab-legacy", "git-only-airgap"] as const;

const load = (name: string): Fixture =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), "utf8")) as Fixture;

/** MergeGateInput 모양의 원본(아직 검사 전). gate 칸을 펼쳐 넣는다. */
function rawInput(f: Fixture, decisions: unknown[] = f.records.decisions): unknown {
  const r = f.records;
  return {
    schemaVersion: 0,
    change: r.change,
    ...r.gate,
    checks: r.checks,
    aiReviews: r.aiReviews,
    humanReviews: r.humanReviews,
    decisions,
  };
}

const isAnswer = (e: DecisionEvent): e is Extract<DecisionEvent, { type: "answer-received" }> =>
  e.type === "answer-received";

for (const name of NAMES) {
  test(`${name}: 기록이 parse* 를 통과하고 판정이 expect 와 같다`, () => {
    const f = load(name);
    const r = f.records;

    // 기록 종류별 검사기
    parseChange(r.change);
    r.checks.forEach((x) => parseCheckReceipt(x));
    r.aiReviews.forEach((x) => parseAiReview(x));
    r.humanReviews.forEach((x) => parseHumanReview(x));
    r.decisions.forEach((x) => parseDecisionEvent(x));

    // 게이트 입력 전체 검사 + 판정
    const result = judgeMergeGate(parseMergeGateInput(rawInput(f)));
    assert.equal(result.verdict, f.expect.gate);
    for (const reason of f.expect.reasons) {
      assert.ok(result.reasons.includes(reason), `이유 ${reason} 가 결과에 없음: ${result.reasons.join(",")}`);
    }
    if (f.expect.gate === "PASS") assert.deepEqual(result.reasons, []);
  });
}

test("git-only-airgap 변형: 사람 답(answer-received)을 빼면 HOLD + AI_NOT_APPROVAL", () => {
  const f = load("git-only-airgap");
  const withoutAnswer = f.records.decisions.filter((x) => parseDecisionEvent(x).type !== "answer-received");
  assert.ok(withoutAnswer.length < f.records.decisions.length, "원본에 answer-received 가 있어야 변형이 의미 있음");

  const result = judgeMergeGate(parseMergeGateInput(rawInput(f, withoutAnswer)));
  assert.equal(result.verdict, "HOLD");
  assert.ok(result.reasons.includes("AI_NOT_APPROVAL"), result.reasons.join(","));
});

test("github-c1: 결정 이벤트에 GitHub 호스트 답이 있고 observation 은 null", () => {
  const f = load("github-c1");
  const answers = f.records.decisions.map((x) => parseDecisionEvent(x)).filter(isAnswer);
  assert.ok(answers.length >= 1);
  assert.ok(answers.some((a) => a.adapter?.host === "github"));
  assert.equal(f.records.observation, null);
});

test("gitlab-legacy·git-only-airgap: 머지 모니터링이 parseMergeObservation 을 통과하고 via 는 orbit-merge", () => {
  for (const name of ["gitlab-legacy", "git-only-airgap"]) {
    const obs = parseMergeObservation(load(name).records.observation);
    assert.equal(obs.via, "orbit-merge", name);
  }
});

test("gitlab-legacy·git-only-airgap: 머지 모니터링이 게이트 입력과 맞물린다(옛 끝 = 기대 목표, 합친 tree = resultTree)", () => {
  for (const name of ["gitlab-legacy", "git-only-airgap"]) {
    const f = load(name);
    const input = parseMergeGateInput(rawInput(f));
    const obs = parseMergeObservation(f.records.observation);
    assert.equal(obs.changeId, input.change.id, name);
    assert.equal(obs.targetRef, input.targetRef, name);
    assert.equal(obs.oldOid, input.expectedTargetOid, name);
    assert.equal(obs.mergedTree, input.current.resultTree, name);
  }
});
