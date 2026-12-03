import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import type { ActivityRun } from "../../ui/src/lib/activity.ts";
import { delegateResultOf, type DelegateResult } from "../../ui/src/lib/run-text.ts";
import { activityRender } from "../helpers/activity-render.ts";

// ORB-483: 위임 '한 일' 단계 줄이 검사 실패 · 리뷰 없음에도 '✓ 검사 ✓ 리뷰' 로 그려지던 결함.
// '✓' 는 실제로 통과한(리뷰는 마친) 단계에만, 모름은 확인 전 모양(next)이에요.

const now = Date.parse("2026-11-26T12:45:00.000Z");
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const candidate = (refs: Record<string, unknown>, summary: string) =>
  ({ kind: "delegate", status: "succeeded", outcome: "candidate", refs, summary });
const tail = " 결정 카드에서 변경을 보고 정해 주세요.";

test("delegateResultOf reads check like the run badge and gives review a tick only for a finished review", () => {
  const cases: [ReturnType<typeof candidate> | Parameters<typeof delegateResultOf>[0], DelegateResult][] = [
    // UAT48 S-16: 검사 실패 · 리뷰 에이전트 없음
    [candidate({ receiptIds: ["rcpt-1"], checkState: "FAILED", cardIds: ["card-1"] }, "검사 실패. AI 리뷰 기록이 없어요." + tail), { check: "fail", review: "none" }],
    [candidate({ receiptIds: ["rcpt-1"], checkState: "PASS", reviewIds: ["rv-1"] }, "검사 통과. AI 리뷰 지적 0개예요." + tail), { check: "pass", review: "done" }],
    // 리뷰 기록 id 는 not-run · 실패에도 남아요 - 그것만으로 ✓ 가 아니에요
    [candidate({ checkState: "PASS", reviewIds: ["rv-1"] }, "검사 통과. AI 리뷰를 하지 않았어요." + tail), { check: "pass", review: "none" }],
    [candidate({ checkState: "PASS", reviewIds: ["rv-1"] }, "검사 통과. AI 리뷰를 마치지 못했어요." + tail), { check: "pass", review: "fail" }],
    [candidate({ checkState: "PASS", reviewIds: ["rv-1"] }, "검사 통과." + tail), { check: "pass", review: "unknown" }],
    [candidate({ checkState: "PASS", reviewRefused: "NO_PROFILE: 없음" }, "검사 통과. AI 리뷰 기록이 없어요." + tail), { check: "pass", review: "fail" }],
    // 모름은 통과가 아니에요
    ...(["HOLD", "UNVERIFIED", "NOT_RUN", "STALE", "WHATEVER"] as const).map((state): [ReturnType<typeof candidate>, DelegateResult] =>
      [candidate({ checkState: state }, "검사 통과. AI 리뷰 기록이 없어요." + tail), { check: "unknown", review: "none" }]),
    // checkState 없는 옛 기록은 실행 줄 표지와 같이 요약 머리로 읽어요
    [candidate({}, "검사 통과. AI 리뷰 기록이 없어요." + tail), { check: "pass", review: "none" }],
    [candidate({}, "검사 실패. AI 리뷰 기록이 없어요." + tail), { check: "fail", review: "none" }],
    [candidate({}, ""), { check: "unknown", review: "unknown" }],
    // 아직 도는 위임: refs.checkState 만 믿고 리뷰는 모름
    [{ kind: "delegate", status: "running", outcome: null, refs: { checkState: "FAILED" }, summary: "" }, { check: "fail", review: "unknown" }],
    [{ kind: "delegate", status: "running", outcome: null, refs: { checkState: "PASS" }, summary: "" }, { check: "pass", review: "unknown" }],
    [{ kind: "delegate", status: "running", outcome: null, refs: {}, summary: "" }, { check: "unknown", review: "unknown" }],
  ];
  for (const [run, expected] of cases) assert.deepEqual(delegateResultOf(run), expected, JSON.stringify(run));
});

const run = (overrides: Partial<ActivityRun> = {}): ActivityRun => ({
  id: "run-mwxjo7kc", kind: "delegate", status: "succeeded", stage: "done",
  agent: null, project: { id: "project-1", name: "shop-api" }, issue: null,
  startedAt: at(-60), stageStartedAt: at(-10), endedAt: at(-10), lastProgressAt: null,
  waitingForHuman: true, activities: [], ...overrides,
});
const directory = { useDir: () => ({ projects: [{ id: "project-1" }], myRoles: { "project-1": "owner" } }) };
const sessionStore = {};
const render = activityRender(now, {
  components: ["activity-stream", "run-line", "ui/tooltip"],
  wrapper: "TooltipProvider",
  mocks: {
    "@/hooks/use-api": { useNow: () => now },
    "@/hooks/use-directory": directory, "./use-directory": directory,
    "@/lib/store": { sessionStore, useStore: (store: unknown) => store === sessionStore ? { person: { id: "actor-1", role: "owner" } } : null },
  },
});
const names = (html: string) => [...html.matchAll(/<li class="act-group" data-s="([a-z]+)">[\s\S]*?<span class="ag-name">([^<]*)<\/span>/g)]
  .map(m => `${m[1]}:${m[2]}`);
const failed: DelegateResult = { check: "fail", review: "none" };
const passed: DelegateResult = { check: "pass", review: "done" };

test("a failed check and no review never draw '✓ 검사' or '✓ 리뷰' in the done-work line", () => {
  for (const waitingForHuman of [true, false]) {
    const html = render("ActivityStream", { run: run({ waitingForHuman }), connected: true, result: failed });
    assert.match(html, /<h2[^>]*>한 일<\/h2>/);
    assert.doesNotMatch(html, /✓ 검사|✓ 리뷰/);
    const steps = names(html);
    assert.deepEqual(steps.slice(0, 4), ["done:✓ 모델", "fail:✕ 검사 실패", "skip:리뷰 안 함", "done:✓ 결정 카드"], html);
    assert.match(html, /data-dot="fail"[^>]*>[\s\S]*?✕ 검사 실패/);
  }
});

test("a passed delegate with a finished review keeps the four ticks", () => {
  const html = render("ActivityStream", { run: run(), connected: true, result: passed });
  assert.deepEqual(names(html), ["done:✓ 모델", "done:✓ 검사", "done:✓ 리뷰", "done:✓ 결정 카드", "wait:사람"]);
  const ended = render("ActivityStream", { run: run({ waitingForHuman: false }), connected: true, result: passed });
  assert.deepEqual(names(ended), ["done:✓ 모델", "done:✓ 검사", "done:✓ 리뷰", "done:✓ 결정 카드"]);
});

test("without a result, or with an unfinished review, the check and review stay in the before-check shape", () => {
  for (const result of [undefined, { check: "unknown", review: "unknown" }] as const) {
    const html = render("ActivityStream", { run: run(), connected: true, ...(result ? { result } : {}) });
    assert.deepEqual(names(html).slice(1, 3), ["next:검사", "next:리뷰"], html);
    assert.doesNotMatch(html, /✓ 검사|✓ 리뷰/);
  }
  const notRun = delegateResultOf(candidate({ checkState: "PASS", reviewIds: ["rv-1"] }, "검사 통과. AI 리뷰를 하지 않았어요." + tail));
  const html = render("ActivityStream", { run: run(), connected: true, result: notRun });
  assert.deepEqual(names(html).slice(1, 3), ["done:✓ 검사", "skip:리뷰 안 함"]);
  // 도는 중: 검사 실패 뒤 리뷰 단계여도 지나간 검사는 ✓ 가 아니에요
  const live = render("ActivityStream", { run: run({ status: "running", stage: "review", endedAt: null, lastProgressAt: at(-2), waitingForHuman: false }),
    connected: true, result: { check: "fail", review: "unknown" } });
  assert.deepEqual(names(live).slice(0, 3), ["done:✓ 모델", "fail:✕ 검사 실패", "now:리뷰"]);
});

test("a failed or cut run marks its failing step with the same ✕ sign", () => {
  const cut = render("ActivityStream", { run: run({ status: "failed", waitingForHuman: false }), connected: true, outcome: "orphaned" });
  assert.deepEqual(names(cut)[0], "fail:✕ 끊김", cut);
  const stopped = render("ActivityStream", { run: run({ status: "failed", stage: "brain", waitingForHuman: false }), connected: true });
  assert.match(stopped, /data-s="fail">[\s\S]*?<span class="ag-name">✕ /);
});

test("the server still writes the review sentences the step line reads", () => {
  // 화면은 위임 요약의 이 문장으로 리뷰를 마쳤는지 가려요 - 서버 글이 바뀌면 '✓ 리뷰' 가 조용히 사라지지 않게 여기서 깨져요
  const server = readFileSync(new URL("../../src/delegate/delegate.ts", import.meta.url), "utf8");
  for (const said of ["`AI 리뷰 지적 ${rv.review.findings.length}개예요.`", "\"AI 리뷰를 하지 않았어요.\"", "\"AI 리뷰를 마치지 못했어요.\"", "\"AI 리뷰 기록이 없어요.\""]) {
    assert.ok(server.includes(said), said);
  }
  assert.match(server, /refs\.reviewIds = \[rv\.review\.id\];/);
  assert.match(server, /refs\.reviewRefused = /);
});

test("the issue page hands the run's check and review result to the done-work line", () => {
  const source = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
  assert.match(source, /const streamResult = live \? \(activeRun\?\.id === live\.id \? delegateResultOf\(activeRun\) : undefined\) : finished && delegateResultOf\(finished\);/);
  assert.match(source, /<ActivityStream run=\{streamRun\}[^>]*\bresult=\{streamResult\}/);
});

test("while live updates are paused, the check and review signs stay at the paused result too", () => {
  // 리뷰 F1-4: 단계는 멈춘 스냅숏인데 표지는 최신 result 로 그려 '리뷰' 가 멈춘 채 '✓ 리뷰' 로 바뀌던 것
  const req = createRequire(new URL("../../ui/package.json", import.meta.url));
  const react = req("react");
  const jsx = req("react/jsx-runtime");
  const clicks = new Map<string, () => void>();
  const states: unknown[] = [];
  let cursor = 0;
  const interactive = activityRender(now, {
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
            clicks.set(children.filter(child => typeof child === "string").join("").trim(), props.onClick);
          }
          return jsx[name](type, props, key);
        },
      ]).concat([["Fragment", jsx.Fragment]])),
      "@/lib/store": { useStore: () => null },
    },
  });
  const html = (result: DelegateResult) => {
    cursor = 0;
    clicks.clear();
    return interactive("ActivityStream", { run: atCard, connected: true, result });
  };
  const atCard = run({ status: "running", stage: "card", endedAt: null, lastProgressAt: at(-2), waitingForHuman: false });
  const before: DelegateResult = { check: "pass", review: "unknown" };
  assert.deepEqual(names(html(before)).slice(1, 4), ["done:✓ 검사", "next:리뷰", "now:결정 카드"]);
  const pause = clicks.get("실시간 갱신 멈추기");
  assert.ok(pause);
  pause();
  const paused = html(passed);
  assert.match(paused, /실시간 갱신 다시 켜기/);
  assert.deepEqual(names(paused).slice(1, 4), ["done:✓ 검사", "next:리뷰", "now:결정 카드"], "멈춘 사이 리뷰 표지가 바뀌었다");
  assert.doesNotMatch(paused, /✓ 리뷰/);
  const resume = clicks.get("실시간 갱신 다시 켜기");
  assert.ok(resume);
  resume();
  assert.deepEqual(names(html(passed)).slice(1, 4), ["done:✓ 검사", "done:✓ 리뷰", "now:결정 카드"], "다시 켜면 최신 결과로");
});
