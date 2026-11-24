import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { ActivityRun } from "../../ui/src/lib/activity.ts";
import { activityRender } from "../helpers/activity-render.ts";

const now = Date.now();
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const run: ActivityRun = {
  id: "run-a123", agent: { id: "a", name: "backend-dev", role: null, look: null },
  project: { id: "p", name: "shop-api" }, issue: { id: "w /1", title: "API 주문 내역 요약 추가" },
  kind: "delegate", status: "running", stage: "brain", startedAt: at(-245),
  stageStartedAt: at(-245), lastProgressAt: at(-8), endedAt: null, waitingForHuman: false,
  activities: [{ at: at(-8), kind: "read", target: "summary.test.ts" }],
};
let render: ReturnType<typeof activityRender>;
test.before(() => { render = activityRender(now); });

test("band row shows who, where, what, latest activity and time in reading order, with no notices", () => {
  const html = render("RunLine", { run, connected: true });
  const labels = ["backend-dev", "shop-api", "API 주문 내역 요약 추가", "변경을 만드는 중", "읽었어요", "summary.test.ts", "움직이는 중"];
  const positions = labels.map(label => html.indexOf(label));
  assert.ok(positions.every((p, i) => p >= 0 && (i === 0 || p > positions[i - 1]!)), String(positions));
  assert.match(html, /aria-hidden="true">\d+초 전 움직임 · 모델 단계 4분째/);
  assert.match(html, /^<a href="#\/work\/w%20%2F1"/);
  assert.doesNotMatch(html, /샌드박스|효력|\sstyle=/);
});

test("missing labels get safe fallbacks and a disconnected row has no moving orb or tick", () => {
  const html = render("RunLine", {
    run: { ...run, agent: null, project: null, issue: null, kind: "manual", stage: "diagnosis", lastProgressAt: null, activities: [] },
    connected: false,
  });
  assert.match(html, /href="#\/runs\?run=run-a123"/);
  for (const label of ["이름 모름", "모니터링 진단", "마지막 활동 모름", "확인 못 함", "최근 활동을 다시 읽어야 해요"]) assert.ok(html.includes(label), label);
  assert.doesNotMatch(html, /data-mood="working"|class="[^"]*\btick\b|rl-project/);
});

test("live band has one status region, an empty state, and counts only running rows", () => {
  const ended = { ...run, id: "run-ended", status: "succeeded", stage: "done", endedAt: at(-5) };
  const html = render("LiveBand", { runs: [ended], connected: true });
  assert.match(html, /지금 일하는 에이전트가 없어요\. 이슈를 맡기면 여기에 한 줄씩 보여요\./);
  assert.match(html, /href="#\/work">이슈 보기/);
  assert.match(html, /끝났어요/);
  assert.equal(html.match(/role="status"/g)?.length, 1);
  const many = Array.from({ length: 6 }, (_, i) => ({ ...run, id: `run-${i}` }));
  const overflow = render("LiveBand", { runs: many, connected: true });
  assert.match(overflow, /실행 중 6개/);
  assert.match(overflow, /\+1명 더 보기/);
  const mixed = render("LiveBand", { runs: [ended, ...many.slice(0, 2)], connected: true });
  assert.ok(mixed.indexOf("끝났어요") > mixed.lastIndexOf("움직이는 중"));
});

test("orbit track reads progress and uses data attributes for four and five steps", () => {
  const labels = ["모델", "검사", "리뷰", "결정 카드", "사람"];
  const steps = labels.map((label, i) => ({ label, state: i === 0 ? "done" : i === 1 ? "now" : "next" }));
  const html = render("OrbitTrack", { steps, variant: "labels" });
  assert.match(html, /role="img" aria-label="진행 2\/5 · 검사" data-fill="25"/);
  assert.match(render("OrbitTrack", { steps: steps.slice(0, 4) }), /data-fill="33"/);
  assert.doesNotMatch(html, /\sstyle=/);
  assert.match(render("OrbitTrack", { steps: [{ label: "리뷰", state: "now" }] }), /리뷰 한 단계만 하는 실행/);
});

test("activity components use CSS tokens, finite motion and reduced-motion paths", () => {
  for (const name of ["run-line", "live-band", "live-pulse", "orbit-track"]) {
    const source = readFileSync(new URL(`../../ui/src/components/${name}.tsx`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /#[0-9a-f]{3,8}\b|\bstyle=|innerHTML|data:(?:image|font)/i, name);
  }
  const css = readFileSync(new URL("../../ui/src/index.css", import.meta.url), "utf8");
  assert.match(css, /animation:\s*tick 700ms var\(--ease-out\);/);
  assert.match(css, /animation:\s*line-in 1600ms var\(--ease-out\);/);
  assert.doesNotMatch(css, /@keyframes\s+drain\b|animation:\s*drain\b/);
  assert.match(css, /transition:\s*width 420ms var\(--ease-out\);/);
  for (const fill of [0, 25, 33, 50, 67, 75, 100]) assert.ok(css.includes(`data-fill="${fill}"`));
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.act-line\.is-new\s*\{[^}]*background: var\(--live-soft\)/);
});
