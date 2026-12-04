import assert from "node:assert/strict";
import test from "node:test";
import type { ActivityRun } from "../../ui/src/lib/activity.ts";
import { activityEntryView, activityView, activityViewKey, activityAnnouncement } from "../../ui/src/lib/activity-view.ts";

test("activity labels hide internal tool names and retain real file basenames", () => {
  const at = "2026-11-24T05:00:00.000Z";
  assert.equal(activityEntryView({ at, kind: "command", target: "command_execution" })?.target, null);
  assert.equal(activityEntryView({ at, kind: "tool", target: "file_change" })?.target, null);
  assert.equal(activityEntryView({ at, kind: "write", target: "file_change" })?.target, null);
  assert.equal(activityEntryView({ at, kind: "read", target: "example.ts" })?.target, "example.ts");
});

const start = Date.parse("2026-11-24T05:00:00.000Z");
const at = (seconds: number) => new Date(start + seconds * 1000).toISOString();
const run: ActivityRun = {
  id: "run-123", agent: null, project: null, issue: null, kind: "delegate", status: "running",
  stage: "brain", startedAt: at(0), stageStartedAt: at(0), lastProgressAt: at(240),
  endedAt: null, waitingForHuman: false,
  activities: [{ at: at(239), kind: "text", target: "ignored" }, { at: at(240), kind: "progress", target: null }],
};
const view = (seconds: number, patch: Partial<ActivityRun> = {}, connected = true, outcome?: string) =>
  activityView({ ...run, ...patch }, start + seconds * 1000, { connected, outcome });

test("activity view follows 29/30/119/120-second boundaries and uses the last visible activity", () => {
  const cases = [
    [29, "active", "움직이는 중", "29초 전 움직임 · 모델 단계 4분째", "모델 · 29초 전"],
    [30, "quiet", "30초째 조용해요", "아직 실행 중 · 모델 단계 4분째", "모델 · 30초째 조용"],
    [119, "quiet", "1분 59초째 조용해요", "아직 실행 중 · 모델 단계 5분째", "모델 · 1분 59초째 조용"],
    [120, "long-quiet", "2분째 조용해요", "아직 실행 중 · 모델 단계 6분째", "모델 · 2분째 조용"],
  ] as const;
  for (const [seconds, state, main, sub, mini] of cases) {
    const actual = view(240 + seconds);
    assert.deepEqual([actual.state, actual.main, actual.sub, actual.mini], [state, main, sub, mini]);
  }
  assert.deepEqual(view(246).last, { kind: "text", text: "글을 썼어요", target: null });
  assert.equal(view(246).detail.main, "모델이 변경을 만들고 있어요.");
  assert.equal(view(246).stream, "움직이는 중 · 6초 전 글을 썼어요");
});

test("check and card are busy at all known timings and hide model activities", () => {
  for (const [stage, name, short] of [["check", "검사", "검사 중"], ["card", "결정 카드", "결정 카드 만드는 중"]] as const) {
    for (const seconds of [29, 30, 119, 120]) {
      const actual = view(240 + seconds, { stage, stageStartedAt: at(240) });
      assert.equal(actual.state, "busy");
      assert.equal(actual.main, short);
      assert.equal(actual.last.text, "Orbit 이 이 PC 에서 돌리는 단계예요");
    }
    assert.equal(view(285, { stage, stageStartedAt: at(240) }).sub, `${name} 45초째`);
  }
});

test("missing, reversed and disconnected timing never looks active or busy", () => {
  for (const [patch, connected, reason] of [
    [{ lastProgressAt: null, stage: "check" }, true, "마지막 신호 시각을 못 읽었어요"],
    [{ lastProgressAt: "not-a-time" }, true, "마지막 신호 시각을 못 읽었어요"],
    [{ stageStartedAt: at(245), stage: "card" }, true, "이 PC 시계와 맞지 않아요"],
    [{ lastProgressAt: at(250) }, true, "이 PC 시계와 맞지 않아요"],
    [{}, false, "최근 활동을 다시 읽어야 해요"],
  ] as const) {
    const actual = view(246, patch, connected);
    assert.deepEqual([actual.state, actual.main, actual.sub, actual.mini, actual.mood],
      ["unknown", "확인 못 함", reason, "움직임 확인 못 함", "unknown"]);
  }
});

test("terminal rows expire at two minutes and waiting requires a confirmed successful run", () => {
  const ended = { status: "succeeded", endedAt: at(290), stage: "done" } as const;
  assert.equal(view(409, ended).visible, true);
  assert.equal(view(410, ended).visible, false);
  assert.equal(view(289, ended).visible, false);
  assert.equal(view(300, { ...ended, endedAt: null }).visible, false);
  // #536-1: 끝난 위임은 같은 실행의 기록 표지 없이는 '결과 확인 전'(옛 '끝났어요'는 기록과 이름이 달랐고, 후보 검사 실패도 끝남으로 읽혔다)
  assert.equal(view(300, { ...ended, waitingForHuman: null }).main, "결과 확인 전");
  const waiting = view(300, { ...ended, waitingForHuman: true });
  assert.deepEqual([waiting.state, waiting.stage, waiting.sub], ["waiting", "결정 카드가 준비됐어요", "4분 50초 걸렸어요"]);
  // #536-1: 끝난 상태 이름은 실행 기록 표(labels.ts STATE)와 같다 - 옛 '실패했어요' · '멈췄어요' · '보류됐어요'
  for (const [status, main] of [["failed", "실패"], ["cancelled", "취소"], ["held", "보류"]] as const) {
    const result = view(300, { ...ended, status, waitingForHuman: true });
    assert.deepEqual([result.state, result.main, result.mini], [status, main, main]);
  }
  assert.equal(view(300, { ...ended, status: "failed" }, true, "orphaned").sub, "Orbit 이 다시 켜지면서 끊겼어요");
  assert.equal(view(300, { ...ended, status: "failed" }, true, "raw error with a secret").sub, "실패 이유를 확인 못 했어요");
});

test("the repaint key and announcement ignore changing seconds and announce only transitions", () => {
  const key = (seconds: number) => activityViewKey(run, start + seconds * 1000, true);
  assert.equal(key(268), key(269));
  assert.notEqual(key(269), key(270));
  assert.equal(key(270), key(359));
  assert.notEqual(key(359), key(360));
  assert.equal(activityAnnouncement(run, view(268), view(269)), null);
  assert.equal(activityAnnouncement(run, view(269), view(270)), "이름 모름, 30초째 조용해요");
  assert.equal(activityAnnouncement(run, view(359), view(360)), "이름 모름, 2분째 조용해요");
  assert.equal(activityAnnouncement(run, view(269), view(269, {}, false)), "이름 모름, 확인 못 함");
  assert.equal(activityAnnouncement(run, view(269), view(269, { stage: "check" })), "이름 모름, 검사하는 중");
});
