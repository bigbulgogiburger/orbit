import assert from "node:assert/strict";
import test from "node:test";
import { activityStageText, activityStateText, activityTiming, activityVisible } from "../../ui/src/lib/activity.ts";
import { delegateStage } from "../../ui/src/lib/run-text.ts";

const startedAt = "2026-11-24T00:00:00.000Z";
const stageStartedAt = "2026-11-24T00:00:01.000Z";
const lastProgressAt = "2026-11-24T00:00:03.000Z";
const times = { startedAt, stageStartedAt, lastProgressAt };
const progress = Date.parse(lastProgressAt);

test("last progress uses 30-second and two-minute thresholds without treating repaint as progress", () => {
  assert.deepEqual(activityTiming(times, progress + 29_999), { state: "active", seconds: 29, text: "마지막 진행 신호 29초 전" });
  assert.equal(activityTiming(times, progress + 30_000).state, "quiet");
  assert.equal(activityTiming(times, progress + 119_999).state, "quiet");
  assert.equal(activityTiming(times, progress + 120_000).state, "long-quiet");
  assert.equal(activityStateText("quiet"), "지금은 조용해요.");
});

test("terminal rows expire at two minutes and unknown or future end times stay hidden", () => {
  assert.equal(activityVisible({ status: "running", endedAt: null }, progress), true);
  assert.equal(activityVisible({ status: "failed", endedAt: lastProgressAt }, progress + 119_999), true);
  assert.equal(activityVisible({ status: "failed", endedAt: lastProgressAt }, progress + 120_000), false);
  assert.equal(activityVisible({ status: "failed", endedAt: lastProgressAt }, progress - 1), false);
  assert.equal(activityVisible({ status: "failed", endedAt: null }, progress), false);
});

test("missing, corrupt or reversed clocks fail closed", () => {
  for (const [row, now] of [
    [{ ...times, lastProgressAt: null }, progress],
    [{ ...times, lastProgressAt: "invalid" }, progress],
    [{ ...times, startedAt: null }, progress],
    [times, progress - 1],
    [times, NaN],
    [{ ...times, lastProgressAt: startedAt }, progress],
    [{ ...times, stageStartedAt: "2026-11-23T23:59:00.000Z" }, progress],
  ] as const) assert.deepEqual(activityTiming(row, now), { state: "unknown", seconds: null, text: "마지막 진행 신호를 확인하지 못했어요." });
});

test("delegate stage uses the existing wording and terminal or unknown stages are explicit", () => {
  assert.equal(activityStageText({ kind: "delegate", stage: "check" }), delegateStage({ status: "running", refs: { stage: "check" } }));
  assert.equal(activityStageText({ kind: "delegate", stage: "done" }), "실행이 끝났어요.");
  assert.equal(activityStageText({ kind: "delegate", stage: null }), "위임의 현재 단계를 확인하지 못했어요.");
});
