import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import type { ActivityEntry, ActivityRun } from "../../ui/src/lib/activity.ts";
import { activityRender } from "../helpers/activity-render.ts";

const now = Date.parse("2026-11-24T14:10:00.000Z");
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const entry = (second: number, target: string | null, kind: ActivityEntry["kind"] = "read"): ActivityEntry =>
  ({ at: at(second), kind, target });
const run = (overrides: Partial<ActivityRun> = {}): ActivityRun => ({
  id: "one/run", kind: "delegate", status: "running", stage: "brain",
  agent: { id: "agent-1", name: "backend-dev", role: null, look: null },
  project: { id: "project-1", name: "shop-api" }, issue: null,
  startedAt: at(-290), stageStartedAt: at(-290), endedAt: null, lastProgressAt: at(-8),
  waitingForHuman: false, activities: [entry(-8, "summary.ts")], ...overrides,
});

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
function harness() {
  let role: "owner" | "viewer" = "owner";
  const sessionStore = {};
  const directory = { useDir: () => ({ projects: [{ id: "project-1" }], myRoles: { "project-1": role } }) };
  const render = activityRender(now, {
    components: ["live-strip", "activity-stream", "ui/tooltip"],
    wrapper: "TooltipProvider",
    mocks: {
      "@/hooks/use-api": { useNow: () => now },
      "@/hooks/use-directory": directory,
      "./use-directory": directory,
      "@/lib/store": {
        sessionStore, useStore: (store: unknown) => store === sessionStore ? { person: { id: "actor-1", role } } : null,
      },
    },
  });
  return { render, asViewer: () => { role = "viewer"; } };
}
const { render } = harness();

test("strip renders the real state, explanation, and stop emphasis for active, quiet, long-quiet, busy and unknown", () => {
  const cases = [
    { data: run(), connected: true, state: "active", strong: "모델이 변경을 만들고 있어요.", reason: /마지막 움직임 8초 전/, motion: true },
    { data: run({ lastProgressAt: at(-30) }), connected: true, state: "quiet", strong: "모델이 변경을 만들고 있어요.", reason: /조용할 수 있어요/, motion: false },
    // 리뷰 C 낮음: 오래 조용하면 굵은 글이 그 경고예요(quiet 와 굵은 글부터 달라요)
    { data: run({ lastProgressAt: at(-120) }), connected: true, state: "long-quiet", strong: "2분 넘게 새 움직임이 없어요.", reason: /더 기다리거나, 멈추고 다시 위임할 수 있어요/, motion: false },
    { data: run({ stage: "check", lastProgressAt: at(-120) }), connected: true, state: "busy", strong: "에이전트가 만든 변경을 검사하고 있어요.", reason: /PC 에서 돌리는 단계/, motion: false },
    { data: run({ stage: "card" }), connected: true, state: "busy", strong: "결정 카드를 준비하고 있어요.", reason: /PC 에서 돌리는 단계/, motion: false },
    { data: run({ stage: "check", lastProgressAt: null }), connected: true, state: "unknown", strong: "지금 상태를 확인하지 못했어요.", reason: /마지막 신호 시각을 못 읽었어요/, motion: false },
    { data: run({ stageStartedAt: at(-2) }), connected: true, state: "unknown", strong: "지금 상태를 확인하지 못했어요.", reason: /이 PC 시계와 맞지 않아요/, motion: false },
    { data: run(), connected: false, state: "unknown", strong: "지금 상태를 확인하지 못했어요.", reason: /최근 활동을 다시 읽어야 해요/, motion: false },
  ];
  for (const { data, connected, state, strong, reason, motion } of cases) {
    const strip = render("LiveStrip", { run: data, connected, live: true });
    assert.match(strip, new RegExp(`class="pulse" data-live="${state}"`));
    assert.ok(strip.includes(`<strong>${strong}</strong>`), strip);
    assert.match(strip, reason);
    assert.match(strip, /class="p-dot"/);
    assert.equal((strip.match(/role="status"/g) ?? []).length, 1);
    assert.equal(strip.includes('data-mood="working"'), motion, state);
    assert.match(strip, /href="#\/runs\?run=one%2Frun"/);
    assert.match(strip, new RegExp(`<button[^>]*data-variant="${state === "long-quiet" ? "default" : "outline"}"[^>]*>[\\s\\S]*?멈추기</button>`));
    const stream = render("ActivityStream", { run: data, connected });
    assert.match(stream, new RegExp(`data-live="${state}"`));
    // #436 가 10: 조용하다는 말과 단계 시간은 머리 띠에만 - 줄기의 '지금' 줄은 지금 하는 일(단계 글)만 말한다.
    // long-quiet 는 굵은 경고 한 번을 더 해요(리뷰 C 낮음). 줄기는 어느 쪽도 같은 말을 되풀이하지 않아요
    if (state === "quiet" || state === "long-quiet") {
      // 화면 읽기용 글(sr-only)은 aria-hidden 으로 숨긴 보이는 시각 글의 짝이라 세지 않는다 - 눈에 보이는 글만 센다
      const visible = (html: string) => html.replace(/<span class="sr-only">[^<]*<\/span>/g, " ").replace(/<[^>]+>/g, " ");
      const page = visible(strip + stream);
      assert.equal((page.match(/째 조용해요|새 움직임이 없어요|넘게 새 움직임|아직 실행 중|끝나지 않았어요/g) ?? []).length, state === "quiet" ? 2 : 3, page);
      assert.match(page, /조용해요[\s\S]*아직 실행 중 · 모델 단계/);
      // 머리 띠의 단계 시간은 넓으면 p-sub, 좁으면(<560px) ls-mobile-time 하나만 보여요(issue-activity.css) - 줄기는 되풀이하지 않아요
      assert.equal((visible(strip).match(/모델 단계 \d+분째/g) ?? []).length, 2, visible(strip));
      assert.match(strip, /<span class="ls-mobile-time">/);
      const now = visible(/<li class="act-line is-now">[\s\S]*?<\/li>/.exec(stream)?.[0] ?? "");
      assert.match(now, /지금\s+변경을 만드는 중/);
      assert.doesNotMatch(now, /조용|새 움직임|아직 실행 중|분째/);
    }
    assert.match(stream, new RegExp(`class="ag-node" data-dot="${state === "long-quiet" ? "warn-diamond" : state}"`));
  }
});

test("viewer and a run that cannot be stopped have a disabled stop with a visible reason", () => {
  const { render: renderAs, asViewer } = harness();
  const props = { run: run({ lastProgressAt: at(-120) }), connected: true, live: true };
  asViewer();
  const viewer = renderAs("LiveStrip", props);
  assert.match(viewer, /<button[^>]*disabled=""[^>]*>[\s\S]*?멈추기<\/button>/);
  assert.match(viewer, /보기만 할 수 있는 계정이에요/);
  const unavailable = render("LiveStrip", { ...props, live: false });
  assert.match(unavailable, /<button[^>]*disabled=""[^>]*>[\s\S]*?멈추기<\/button>/);
  assert.match(unavailable, /여기서는 멈출 수 없어요/);
});

test("finished runs keep a collapsed history for less than two minutes and interrupted runs say why", () => {
  const ended = run({ status: "succeeded", stage: "done", stageStartedAt: at(-119), endedAt: at(-119),
    waitingForHuman: true, activities: [entry(-121, "done.ts")] });
  const strip = render("LiveStrip", { run: ended, connected: true, reviewHref: "#/approvals/card" });
  assert.match(strip, /검토 중/);
  assert.match(strip, /바뀐 내용 보고 정하기/);
  assert.doesNotMatch(strip, /멈추기|data-mood="working"/);
  const recent = render("ActivityStream", { run: ended, connected: true });
  assert.match(recent, /<h2[^>]*>한 일<\/h2>/);
  assert.match(recent, /<details><summary[^>]*>활동 1줄 보기/);
  assert.match(recent, /data-dot="wait"/);
  assert.match(recent, /✓ 모델/);
  assert.doesNotMatch(recent, /실시간 갱신 멈추기/);
  const expired = render("ActivityStream", { run: { ...ended, endedAt: at(-120) }, connected: true });
  assert.match(expired, /자세한 활동 줄은 끝나고 2분 동안만 보여요/);
  assert.doesNotMatch(expired, /done\.ts|<details>/);
  const unknown = { ...ended, waitingForHuman: null };
  // ORB-536-1: 같은 실행의 기록 표지를 못 받은 끝난 위임은 성공이라 하지 않는다(예전 '끝났어요')
  assert.match(render("LiveStrip", { run: unknown, connected: true }), /결과 확인 전/);
  assert.match(render("LiveStrip", { run: unknown, connected: true, badge: "succeeded" }), /성공/);
  assert.doesNotMatch(render("ActivityStream", { run: unknown, connected: true }), /data-dot="wait"/);
  const failed = { ...ended, status: "failed", waitingForHuman: false };
  const cut = render("LiveStrip", { run: failed, connected: true, outcome: "orphaned", onReassign() {} });
  assert.match(cut, /이 실행은 끊겼어요.[\s\S]*Orbit 이 다시 켜지면서[\s\S]*다시 위임하기/);
});

test("the current stage shows six displayable rows and earlier stages and rows are capped at 50", () => {
  const activities = [
    ...Array.from({ length: 52 }, (_, i) => entry(i - 100, `file-${i}.ts`)),
    entry(-47, null, "command"), entry(-46, "model-body", "text"),
    entry(-45, "hidden-progress", "progress"), entry(-44, "hidden-start", "start"),
  ];
  const data = run({ stageStartedAt: at(-56), activities });
  const current = render("ActivityStream", { run: data, connected: true });
  assert.match(current, /앞의 42줄 보기/);
  assert.equal((current.match(/data-k="/g) ?? []).length, 6);
  assert.match(current, /명령을 실행했어요<\/span>/);
  assert.match(current, /글을 썼어요/);
  assert.doesNotMatch(current, /file-47\.ts|model-body|hidden-progress|hidden-start|style=/);
  assert.equal(current.split("명령 인자 · 파일 내용 · 모델 글은 보이지 않아요.").length, 2);
  const busy = render("ActivityStream", { run: { ...data, stage: "check" }, connected: true });
  assert.match(busy, /✓ 모델/);
  assert.match(busy, /앞의 38줄 보기/);
  assert.doesNotMatch(busy, /data-k="/);
});

test("pause freezes the rows and stage, accumulates new displayable lines over the rolling limit, then resumes", () => {
  const react = req("react");
  const jsx = req("react/jsx-runtime");
  const clicks = new Map<string, () => void>();
  const states: unknown[] = [];
  let cursor = 0;
  const renderInteractive = activityRender(now, {
    components: ["activity-stream"],
    mocks: {
      react: {
        ...react,
        useState(initial: unknown) {
          const index = cursor++;
          if (index === states.length) states.push(typeof initial === "function" ? initial() : initial);
          return [states[index], (update: unknown) => {
            states[index] = typeof update === "function" ? update(states[index]) : update;
          }];
        },
      },
      "react/jsx-runtime": Object.fromEntries(["jsx", "jsxs"].map(name => [name,
        (type: unknown, props: { onClick?: () => void; children?: unknown }, key?: string) => {
          if (props.onClick) {
            const children = Array.isArray(props.children) ? props.children : [props.children];
            const label = children.filter(child => typeof child === "string").join("");
            clicks.set(label.trim(), props.onClick);
          }
          return jsx[name](type, props, key);
        },
      ]).concat([["Fragment", jsx.Fragment]])),
      "@/lib/store": { useStore: () => null },
    },
  });
  function html(data: ActivityRun) {
    cursor = 0;
    clicks.clear();
    return renderInteractive("ActivityStream", { run: data, connected: true });
  }
  const first = Array.from({ length: 50 }, (_, i) => entry(i - 115, `old-${i}.ts`));
  assert.match(html(run({ activities: first })), /aria-pressed="false"/);
  const pause = clicks.get("실시간 갱신 멈추기");
  assert.ok(pause);
  pause();
  assert.match(html(run({ activities: first })), /aria-pressed="true"/);
  const next = [...first.slice(3), entry(-60, "new-one.ts"), entry(-59, "nobody", "progress"), entry(-59, "new-two.ts")];
  const paused = html(run({ activities: next }));
  assert.match(paused, /실시간 갱신 다시 켜기/);
  assert.match(paused, /멈춘 사이 2줄/);
  assert.match(paused, /old-49\.ts/);
  assert.doesNotMatch(paused, /new-one\.ts|new-two\.ts/);
  const later = [...next.slice(1), entry(-58, "new-three.ts")];
  const checked = run({ activities: later, stage: "check", stageStartedAt: at(-57) });
  const frozen = html(checked);
  assert.match(frozen, /멈춘 사이 3줄/);
  assert.match(frozen, /data-s="now"[\s\S]*?class="ag-name">모델<\/span>/);
  assert.match(html(checked), /멈춘 사이 3줄/);
  const last = Array.from({ length: 50 }, (_, i) => entry(-56 + i, `more-${i}.ts`));
  const review = run({ activities: last, stage: "review", stageStartedAt: at(-57) });
  assert.match(html(review), /멈춘 사이 53줄/);
  const resume = clicks.get("실시간 갱신 다시 켜기");
  assert.ok(resume);
  resume();
  const resumed = html(review);
  assert.match(resumed, /more-49\.ts/);
  assert.doesNotMatch(resumed, /old-49\.ts|멈춘 사이 \d+줄/);
  clicks.get("앞의 44줄 보기")!();
  const expanded = html(review);
  assert.equal((expanded.match(/data-k="/g) ?? []).length, 50);
  assert.ok(expanded.indexOf("more-0.ts") < expanded.indexOf("more-49.ts"));
});

test("360px component CSS keeps shrinkable columns and wrapped controls while mapping non-color status shapes", () => {
  const css = readFileSync(new URL("../../ui/src/components/issue-activity.css", import.meta.url), "utf8");
  const shared = readFileSync(new URL("../../ui/src/index.css", import.meta.url), "utf8");
  assert.match(css, /@media \(width < 560px\)[\s\S]*?36px minmax\(0, 1fr\)[\s\S]*?\.ot-label[^{]*\{[^}]*display: none/);
  assert.match(css, /\.act-line\s*\{[^}]*grid-template-columns: 64px 16px minmax\(0, 1fr\)/);
  assert.match(css, /\.al-target\s*\{[^}]*max-width: 100%[^}]*overflow-wrap: anywhere/);
  assert.match(css, /\.ls-actions\s*\{[^}]*flex-wrap: wrap/);
  assert.match(css, /\.work-detail-columns\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /@media \(width >= 960px\)[\s\S]*?grid-template-columns: minmax\(0, 1fr\) 280px/);
  assert.match(css, /\.work-live-row > a\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /@container \(width < 320px\)[\s\S]*?"stage" "last" "pulse" \/ minmax\(0, 1fr\)/);
  assert.match(css, /\[data-dot="warn-diamond"\][^{]*\{[^}]*rotate\(45deg\)/);
  assert.match(css, /\[data-dot="fail"\][^{]*\{[^}]*border-radius: 1px/);
  assert.match(css, /\[data-dot="unknown"\][^{]*\{[^}]*inset[^}]*--warn/);
  assert.match(shared, /data-live="busy"[^\r\n]*p-dot[^\r\n]*inset[^\r\n]*--live/);
  assert.match(shared, /data-live="ended"[^\r\n]*p-dot[^\r\n]*display: none/);
  assert.match(shared, /data-mood="working"[^\r\n]*\.m-body[^}]*animation: m-working/);
  assert.match(shared, /\.act-line\.is-new\s*\{[^}]*animation: line-in 1600ms/);
});
