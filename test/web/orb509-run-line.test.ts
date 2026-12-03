import assert from "node:assert/strict";
import test from "node:test";
import type { ActivityRun } from "../../ui/src/lib/activity.ts";
import { activityRender } from "../helpers/activity-render.ts";

const now = Date.parse("2026-12-03T10:00:00Z");
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const run: ActivityRun = {
  id: "run-1", agent: null, project: null, issue: null, kind: "manual",
  status: "running", stage: null, startedAt: at(-60), stageStartedAt: null,
  lastProgressAt: at(-12), endedAt: null, waitingForHuman: false, activities: [],
};
const render = activityRender(now, { components: ["live-band", "activity-stream"], mocks: { "@/lib/store": { useStore: () => null } } });

test("R7 the home band shows an unknown stage once and keeps the confirmed movement time", () => {
  for (const kind of ["manual", "delegate"]) {
    const html = render("LiveBand", { runs: [{ ...run, kind }], connected: true });
    assert.equal((html.replace(/<[^>]*>/g, "").match(/단계를 확인 못 했어요/g) ?? []).length, 1, kind);
    assert.match(html, /12초 전 움직임/);
    assert.doesNotMatch(html, /마지막 활동 모름|걸린 시간 모름/);
  }
});

test("R7 known stage duration and activity stay visible, and an unconfirmed signal stays unknown", () => {
  const known = { ...run, kind: "delegate", stage: "brain", stageStartedAt: at(-55), activities: [{ at: at(-12), kind: "read", target: "file.ts" }] };
  const html = render("LiveBand", { runs: [known], connected: true });
  assert.match(html, /12초 전 움직임 · 모델 단계 55초째/);
  assert.match(html, /file\.ts/);
  assert.doesNotMatch(html, /단계를 확인 못 했어요/);
  const offline = render("LiveBand", { runs: [run], connected: false });
  assert.match(offline, /확인 못 함/);
  assert.doesNotMatch(offline, /12초 전 움직임/);
});

test("R7 a quiet run with no known stage has one stage message in the activity stream", () => {
  const html = render("ActivityStream", { run: { ...run, lastProgressAt: at(-40) }, connected: true });
  assert.equal((html.match(/단계를 확인 못 했어요/g) ?? []).length, 1);
});
