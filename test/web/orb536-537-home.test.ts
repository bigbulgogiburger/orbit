// #536 · #537 home 레인 - 활동 줄의 끝난 상태 이름 · 기호(R1), 상태 말 한 번(R2), 에이전트 소식 시작 카드 알림 제목 접기(R14),
// 진행 정보가 아직 안 온 틈(R16), 이슈 상세 부품 두 개의 viewer 이유 한 번(R20 - LiveStrip · ExistingWorkChat 몫).
// 시험 이름은 DoD 명령이 --test-name-pattern 으로 고르는 'Rnn-' 로 시작한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import type { ActivityRun } from "../../ui/src/lib/activity.ts";
import {
  activityAnnouncement, activityRunResult, activityView, NO_STAGE_SENTENCE, READING_STAGE, RESULT_UNCHECKED, UNKNOWN_STAGE,
} from "../../ui/src/lib/activity-view.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as route from "../../ui/src/lib/route.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as cardText from "../../ui/src/lib/card-text.ts";
import * as workTitle from "../../ui/src/lib/work-title.ts";
import { WHY_VIEWER } from "../../ui/src/lib/permissions.ts";
import * as clarify from "../../ui/src/lib/clarify.ts";
import { fieldParts } from "../helpers/field-parts.ts";
import { activityRender } from "../helpers/activity-render.ts";
import { home, liveHtml } from "./home-render.ts";

const { STATE, SHARED_STATUS } = labels;
const now = Date.parse("2026-12-05T10:00:00.000Z");
const at = (seconds: number) => new Date(now + seconds * 1000).toISOString();
const run = (patch: Partial<ActivityRun> = {}): ActivityRun => ({
  id: "run-1", agent: { id: "a", name: "backend-dev", role: null, look: null },
  project: { id: "project-1", name: "shop-api" }, issue: { id: "w1", title: "주문 요약" },
  kind: "delegate", status: "running", stage: "brain", startedAt: at(-300), stageStartedAt: at(-300),
  lastProgressAt: at(-8), endedAt: null, waitingForHuman: false, activities: [], ...patch,
});
const ended = (patch: Partial<ActivityRun> = {}) => run({ status: "succeeded", stage: "done", endedAt: at(-5), ...patch });
const view = (r: ActivityRun, options: Partial<Parameters<typeof activityView>[2]> = {}) => activityView(r, now, { connected: true, ...options });
const visibleText = (html: string) => html.replace(/<[^>]*>/g, "").replace(/&#x27;/g, "'");
const count = (text: string, word: string) => text.split(word).length - 1;
const candidate = (checkState: string | undefined, summary: string) => ({
  id: "run-1", kind: "delegate", status: "succeeded", outcome: "candidate", summary, error: null,
  refs: checkState === undefined ? {} : { checkState }, startedAt: at(-300), costUsd: null,
});

// ── R1 ──

test("R01- 끝난 상태의 이름 · 기호는 실행 기록 표(STATE · SHARED_STATUS)와 같고 기호는 main 에 섞지 않는다", () => {
  const cases = [
    [ended({ kind: "routine" }), STATE.succeeded],
    [ended({ status: "failed" }), STATE.failed],
    [ended({ status: "cancelled" }), STATE.cancelled],
    [ended({ status: "held" }), STATE.held],
    [ended({ waitingForHuman: true }), SHARED_STATUS.open],
  ] as const;
  for (const [r, meta] of cases) {
    const v = view(r);
    assert.deepEqual([v.main, v.mini, v.mark, v.tone], [meta!.text, meta!.text, meta!.sym, meta!.tone], r.status);
    assert.ok(!v.main.includes(meta!.sym), "기호가 main 글에 섞였다");
  }
  assert.deepEqual([view(ended({ kind: "routine" })).main, view(ended({ status: "failed" })).main], ["성공", "실패"]);
  // 끝나지 않은 줄은 기호가 없다
  assert.equal(view(run()).mark, null);
});

test("R01- 위임 · 리뷰의 끝은 기록 표지(runBadge)를 따르고, 기록이 없으면 '결과 확인 전'이다(성공이라 하지 않는다)", () => {
  // 기록 없음 - LiveBand 가 기록을 못 찾아도 판정 함수를 부른다
  assert.deepEqual(activityRunResult(undefined), { badge: null });
  for (const kind of ["delegate", "review"] as const) {
    for (const options of [{}, activityRunResult(undefined), activityRunResult(null)]) {
      const v = view(ended({ kind }), options);
      assert.deepEqual([v.main, v.mark, v.tone], [RESULT_UNCHECKED.text, "?", "warn"], kind);
      assert.equal(RESULT_UNCHECKED.text, "결과 확인 전");
    }
  }
  // 기록이 있으면 실행 기록 줄과 같은 판정(runBadge(r, runLine(r).text))
  const records = [
    [candidate("PASS", "검사 통과. 변경이 준비됐어요."), "succeeded"],
    [candidate("FAILED", "검사 실패. 변경이 준비됐어요."), "check-failed"],
    [candidate(undefined, "변경이 준비됐어요."), "check-unknown"],
  ] as const;
  for (const [record, key] of records) {
    const result = activityRunResult(record);
    assert.equal(result.badge, runText.runBadge(record, runText.runLine(record).text));
    assert.equal(result.badge, key);
    const v = view(ended(), result);
    assert.deepEqual([v.main, v.mark], [STATE[key]!.text, STATE[key]!.sym], key);
  }
  const review = { id: "run-1", kind: "review", status: "succeeded", outcome: "NO_FINDINGS", summary: "AI 리뷰 지적 없음", error: null, refs: {} };
  const reviewed = view(ended({ kind: "review", stage: "done" }), activityRunResult(review));
  assert.deepEqual([reviewed.main, reviewed.mark], [STATE.NO_FINDINGS!.text, STATE.NO_FINDINGS!.sym]);
  // 낡은 기록(아직 running)은 믿지 않는다
  assert.equal(view(ended(), { badge: "running" }).main, "결과 확인 전");
  // 결정 대기는 지금처럼 먼저
  assert.equal(view(ended({ waitingForHuman: true }), { badge: "check-failed" }).main, SHARED_STATUS.open.text);
});

test("R01- 홈 「지금 · 방금 끝난 일」은 실행 기록 표(kind · refs 까지)로 같은 기호 · 이름을 그리고, 기록이 없으면 결과 확인 전", () => {
  const passed = ended({ id: "pass" });
  const failedCheck = ended({ id: "check" });
  const unknown = ended({ id: "none" });
  const routine = ended({ id: "routine", kind: "routine", issue: null });
  const records = [{ ...candidate("PASS", "검사 통과. 변경이 준비됐어요."), id: "pass" }, { ...candidate("FAILED", "검사 실패. 변경이 준비됐어요."), id: "check" }];
  const band = home({ runs: records, activity: { runs: [passed, failedCheck, unknown, routine], connected: true } }).find(n => n.type === "LiveBand")!;
  const rows = (liveHtml(now, band).match(/<a[^>]+run-line--band.*?<\/a>/g) ?? []).map(visibleText);
  assert.equal(rows.length, 4);
  assert.match(rows[0]!, /✓ 성공/);
  assert.match(rows[1]!, /✕ 검사 실패/);
  // 끝난 줄은 기호 하나 - 점 모양(실패는 네모 ■)을 같이 그리지 않는다
  assert.doesNotMatch(liveHtml(now, band), /class="p-dot"/); // 네 줄 모두 끝난 줄
  assert.doesNotMatch(rows[1]!, /성공/);
  assert.match(rows[2]!, /\? 결과 확인 전/);
  assert.doesNotMatch(rows[2]!, /성공|끝났어요/);
  assert.match(rows[3]!, /✓ 성공/);
});

test("R01- 조직도 mini 줄과 이슈 머리 띠도 같은 이름 · 기호 - 머리 띠는 기호가 한 번(✕ ✕ 실패 아님)", () => {
  const render = stripHarness("owner", ["run-line", "live-strip", "ui/tooltip"]);
  const mini = visibleText(render("RunLine", { run: ended({ status: "failed" }), connected: true, variant: "mini" }));
  assert.match(mini, /✕ 실패/);
  assert.doesNotMatch(mini, /실패했어요/);
  assert.match(visibleText(render("RunLine", { run: ended(), connected: true, variant: "mini" })), /\? 결과 확인 전/);
  const strip = render("LiveStrip", { run: ended({ status: "failed" }), connected: true });
  assert.match(strip, /<span aria-hidden="true">✕<\/span><span>실패<\/span>/);
  assert.equal(count(visibleText(strip), "✕"), 1, "머리 띠에 기호가 두 번");
  const held = render("LiveStrip", { run: ended({ status: "held" }), connected: true });
  assert.match(held, /<span aria-hidden="true">◇<\/span><span>보류<\/span>/);
  assert.match(render("LiveStrip", { run: ended(), connected: true }), /<span aria-hidden="true">\?<\/span><span>결과 확인 전<\/span>/);
  // 결정 대기는 지금처럼(◆ 검토 중 - 카드로 가는 띠)
  assert.match(render("LiveStrip", { run: ended({ waitingForHuman: true }), connected: true, reviewHref: "#/approvals/c" }), /<span aria-hidden="true">◆<\/span><span>검토 중<\/span>/);
});

// ── R2 ──

test("R02- 실패 · 보류 · 취소 줄은 상태 말이 한 번 - 가운데 단계 칸에 같은 말을 또 쓰지 않는다", () => {
  for (const status of ["failed", "held", "cancelled"] as const) assert.equal(view(ended({ status })).stage, null, status);
  const failed = ended({ id: "failed", status: "failed" });
  const held = ended({ id: "held", status: "held" });
  const cancelled = ended({ id: "cancelled", status: "cancelled" });
  const records = [{ id: "failed", kind: "delegate", status: "failed", outcome: "brain:failed", summary: "모델이 일을 마치지 못했어요.", refs: {}, error: null, startedAt: at(-300), costUsd: null }];
  const band = home({ runs: records, activity: { runs: [failed, held, cancelled], connected: true } }).find(n => n.type === "LiveBand")!;
  const rows = (liveHtml(now, band).match(/<a[^>]+run-line--band.*?<\/a>/g) ?? []).map(visibleText);
  assert.equal(rows.length, 3);
  for (const [row, word] of rows.map((row, i) => [row, ["실패", "보류", "취소"][i]!] as const)) {
    assert.equal(count(row, word), 1, `${word}: ${row}`);
  }
  assert.doesNotMatch(rows.join("\n"), /실패했어요|보류됐어요|멈췄어요|취소됐어요/);
});

test("R02- 화면 읽기 알림은 끝난 상태로 바뀔 때도 한 번 알린다", () => {
  const running = run();
  const before = view(running);
  for (const [status, word] of [["failed", "실패"], ["held", "보류"], ["cancelled", "취소"]] as const) {
    assert.equal(activityAnnouncement(running, before, view(ended({ status }))), `backend-dev, ${word}`);
  }
  assert.equal(activityAnnouncement(running, before, view(ended({ kind: "routine" }))), "backend-dev, 성공");
  const done = view(ended({ status: "failed" }));
  assert.equal(activityAnnouncement(running, done, done), null, "같은 상태를 다시 알렸다");
});

// ── R14 ──

const source = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
function buildFeed() {
  const module = { exports: {} as Record<string, any> };
  const mocks: Record<string, unknown> = { "@/lib/labels": labels, "@/lib/route": route, "@/lib/run-text": runText, "@/lib/plain": plain, "@/lib/empty": empty, "@/lib/card-text": cardText, "@/lib/work-title": workTitle };
  const loose = new Proxy({}, { get: (_, k) => k === "__esModule" ? false : String(k) });
  runInNewContext(transformSync(source("pages/home.tsx") + "\nexport { buildFeed };", { loader: "tsx", format: "cjs" }).code, { module, exports: module.exports, require: (n: string) => mocks[n] ?? loose });
  return module.exports.buildFeed as (dir: unknown, notes: unknown[]) => { title: string; notificationId?: string }[];
}

test("R14- 에이전트 소식의 시작 카드 알림 제목은 같은 id 의 열린 카드가 있고 제목이 글자까지 같을 때만 자리표를 접는다", () => {
  const issue = "모니터링: ERROR … … … path=/x";
  const head = "shop: '";
  const card = { id: "a1", title: `${head}${issue}'를 ops 에게 위임할까요?`, display: { issue: { start: head.length, text: issue } } };
  const dir = (approvals: unknown[]) => ({ attention: { items: [], summary: { running: 0 } }, work: [], monitoringWork: [], runs: [], approvals, actor() {}, agentOf() {}, leadOf() {}, projectOf() {} });
  const note = (title: string, ref = "#/approvals/a1") => ({ id: "n1", kind: "approval.new", severity: "info", ref, projectId: null, title, body: "", readAt: null, at: "2026-12-05T09:00:00.000Z" });
  const titleOf = (approvals: unknown[], n: unknown) => buildFeed()(dir(approvals), [n]).find(x => x.notificationId === "n1")!.title;

  const folded = titleOf([card], note(`승인 카드: ${card.title}`));
  assert.equal(folded, `승인 카드: ${cardText.cardTitleView(card)}`);
  assert.doesNotMatch(folded, /… …/);
  assert.match(folded, /ERROR … path=\/x/);
  // 옛 머리('결정 카드: ')도 같은 카드면 접고 지금 머리로
  assert.equal(titleOf([card], note(`결정 카드: ${card.title}`)), folded);
  // 카드가 디렉터리에 없으면(적용 · 만료) 원문 표 그대로 - 짐작하지 않는다
  assert.match(titleOf([], note(`승인 카드: ${card.title}`)), /… … …/);
  // 제목이 글자까지 맞지 않으면(잘림 · 가림) 그대로
  const cut = `승인 카드: ${card.title}`.slice(0, 30);
  assert.equal(titleOf([card], note(cut)), labels.noticeText({ kind: "approval.new", title: cut, body: "" }).title);
  // 다른 카드 id 를 가리키면 그대로
  assert.match(titleOf([card], note(`승인 카드: ${card.title}`, "#/approvals/other")), /… … …/);
});

// ── R16 ──

test("R16- 단계가 없는 실행 종류(정기 점검 · 스킬 요약 · 일반 manual)는 '단계 모름' · '단계를 확인 못 했어요' 대신 종류 이름", () => {
  for (const [kind, name] of [["routine", "정기 점검"], ["skill-summary", "스킬 요약"], ["manual", "사람이 시작"]] as const) {
    const active = view(run({ kind, stage: null, issue: null, stageStartedAt: null, lastProgressAt: at(-6) }));
    assert.equal(active.stage, null, kind);
    assert.equal(active.mini, `${name} · 6초 전`);
    assert.equal(active.detail.main, NO_STAGE_SENTENCE);
    const quiet = view(run({ kind, stage: null, issue: null, stageStartedAt: null, lastProgressAt: at(-40) }));
    assert.equal(quiet.mini, `${name} · 40초째 조용`);
    assert.equal(quiet.stream, name);
    for (const v of [active, quiet]) assert.doesNotMatch(JSON.stringify(v), /단계 모름|단계를 확인 못 했어요|확인하지 못했어요/, kind);
  }
});

test("R16- 위임이 막 시작한 틈(30초 안)의 단계 없음은 읽는 중, 그 뒤에도 없으면 '단계를 확인 못 했어요'", () => {
  const early = view(run({ stage: null, startedAt: at(-10), stageStartedAt: null, lastProgressAt: at(-2) }));
  assert.equal(early.stage, READING_STAGE);
  assert.match(early.mini, /^단계 읽는 중 · /);
  assert.doesNotMatch(JSON.stringify(early), /단계를 확인 못 했어요|단계 모름|확인하지 못했어요/);
  const late = view(run({ stage: null, startedAt: at(-31), stageStartedAt: null, lastProgressAt: at(-2) }));
  assert.equal(late.stage, UNKNOWN_STAGE);
  assert.match(late.mini, /^단계 모름 · /);
  // 연결이 끊기면 여전히 확인 못 함
  assert.equal(view(run({ stage: null, startedAt: at(-10), stageStartedAt: null }), { connected: false }).state, "unknown");
});

test("R16- 홈 줄 · 활동 줄기에서 단계 없는 종류는 '단계를 확인 못 했어요'가 없고, 줄기는 종류 이름을 지금 단계로 쓴다", () => {
  const render = activityRender(now, { components: ["live-band", "activity-stream"], mocks: { "@/lib/store": { useStore: () => null } } });
  const routine = run({ kind: "routine", stage: null, issue: null, stageStartedAt: null, lastProgressAt: at(-6) });
  const band = visibleText(render("LiveBand", { runs: [routine], connected: true }));
  assert.doesNotMatch(band, /단계를 확인 못 했어요|단계 모름/);
  assert.match(band, /정기 점검/);
  const stream = render("ActivityStream", { run: { ...routine, lastProgressAt: at(-40) }, connected: true });
  assert.doesNotMatch(stream, /단계를 확인 못 했어요/);
  assert.match(stream, /class="ag-name">(?:<!-- -->)?정기 점검</);
  const early = render("ActivityStream", { run: run({ stage: null, startedAt: at(-10), stageStartedAt: null, lastProgressAt: at(-2) }), connected: true });
  assert.match(early, /단계를 읽는 중이에요/);
  assert.doesNotMatch(early, /단계를 확인 못 했어요/);
});

// ── R20 (LiveStrip · ExistingWorkChat 몫 - 이슈 상세 화면 몫은 work 레인 시험) ──

function stripHarness(role: "owner" | "viewer", components: readonly string[] = ["live-strip", "ui/tooltip"]) {
  const directory = { useDir: () => ({ projects: [{ id: "project-1" }], myRoles: { "project-1": role } }) };
  const sessionStore = {};
  return activityRender(now, {
    components, wrapper: "TooltipProvider",
    mocks: {
      "@/hooks/use-api": { useNow: () => now },
      "@/hooks/use-directory": directory,
      "./use-directory": directory,
      "@/lib/store": { sessionStore, useStore: (store: unknown) => store === sessionStore ? { person: { id: "actor-1", role } } : null },
    },
  });
}

test("R20- LiveStrip: viewerWhyId 가 주어지면 viewer 이유를 다시 쓰지 않고 꺼진 멈추기 · 다시 위임하기가 그 줄을 가리킨다", () => {
  const viewer = stripHarness("viewer");
  const live = { run: run({ lastProgressAt: at(-120) }), connected: true, live: true };
  const pointed = viewer("LiveStrip", { ...live, viewerWhyId: "issue-viewer-why" });
  assert.doesNotMatch(pointed, /보기만 할 수 있는 계정이에요/);
  assert.match(pointed, /<button(?=[^>]*disabled="")(?=[^>]*aria-describedby="issue-viewer-why")[^>]*>[\s\S]*?멈추기<\/button>/);
  const cut = viewer("LiveStrip", { run: ended({ status: "failed" }), connected: true, outcome: "orphaned", onReassign() {}, viewerWhyId: "issue-viewer-why" });
  assert.doesNotMatch(cut, /보기만 할 수 있는 계정이에요/);
  assert.match(cut, /<button(?=[^>]*disabled="")(?=[^>]*aria-describedby="issue-viewer-why")[^>]*>다시 위임하기<\/button>/);
  // prop 이 없으면 지금 그대로 - 이유가 버튼 곁에
  assert.match(viewer("LiveStrip", live), /보기만 할 수 있는 계정이에요/);
  assert.match(viewer("LiveStrip", { run: ended({ status: "failed" }), connected: true, outcome: "orphaned", onReassign() {} }), /보기만 할 수 있는 계정이에요/);
  // viewer 가 아닌 사람의 다른 이유는 칸에 그대로
  const owner = stripHarness("owner")("LiveStrip", { ...live, live: false, viewerWhyId: "issue-viewer-why" });
  assert.match(owner, /여기서는 멈출 수 없어요/);
  assert.doesNotMatch(owner, /aria-describedby="issue-viewer-why"/);
});

type VNode = { type: unknown; props: Record<string, any>; children: unknown[] };
const textOf = (n: unknown): string => (Array.isArray(n) ? n.map(textOf).join("") : typeof n === "object" && n !== null && "children" in n ? textOf((n as VNode).children) : n === null || n === undefined || typeof n === "boolean" ? "" : String(n));
function existingChat(why: string | null, props: Record<string, unknown>) {
  const module = { exports: {} as Record<string, any> };
  const react = { useId: () => "id", useState: (init: unknown) => [init, () => {}], useEffect() {}, useRef: (current: unknown) => ({ current }) };
  const loose = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
  const mocks: Record<string, unknown> = {
    react, "@/components/common": fieldParts, "@/lib/permissions": { WHY_VIEWER }, "@/lib/clarify": clarify,
    "@/hooks/use-api": { useApi: () => ({ data: { sessions: [], canChat: false }, error: null, reload() {} }) },
    "@/hooks/use-directory": { useDir: () => ({ agents: [], leadOf: () => undefined }) },
    "@/hooks/use-permit": { usePermit: () => ({ why: () => why, estop: {} }) },
    "@/lib/store": { useStore: () => null },
    "@/lib/api": { enc: encodeURIComponent, post: async () => ({}) },
  };
  const code = transformSync(source("components/work-chat.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code;
  runInNewContext(code, {
    module, exports: module.exports, Promise, Error, Fragment: "Fragment",
    jsx: (type: unknown, p: VNode["props"] | null, ...children: unknown[]) => ({ type, props: p ?? {}, children }),
    require: (n: string) => mocks[n] ?? loose,
  });
  const out: VNode[] = [];
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n !== "object" || n === null || !("children" in n)) return;
    const v = n as VNode;
    if (typeof v.type === "function") return walk((v.type as (p: unknown) => unknown)({ ...v.props, children: v.children }));
    out.push(v);
    v.children.forEach(walk);
  };
  walk(module.exports.ExistingWorkChat({ work: { id: "w1", projectId: "project-1", assigneeAgentId: null, source: "local", status: "todo" }, onSaved() {}, ...props }));
  return out.find(n => n.type === "ActionButton" && /질문으로 이슈 다듬기/.test(textOf(n.children)))!;
}

test("R20- ExistingWorkChat: viewerWhyId 가 주어지고 이유가 WHY_VIEWER 이면 「질문으로 이슈 다듬기」 이유를 그리지 않고 그 줄을 가리킨다", () => {
  const pointed = existingChat(WHY_VIEWER, { viewerWhyId: "issue-viewer-why" });
  assert.ok(pointed, "「질문으로 이슈 다듬기」 버튼이 없다");
  assert.equal(pointed.props.disabled, true);
  assert.equal(pointed.props.disabledReason, null);
  assert.equal(pointed.props["aria-describedby"], "issue-viewer-why");
  // prop 이 없으면 지금 그대로
  const plainButton = existingChat(WHY_VIEWER, {});
  assert.equal(plainButton.props.disabledReason, WHY_VIEWER);
  assert.equal(plainButton.props["aria-describedby"], undefined);
  // viewer 가 아닌 사람의 다른 이유는 칸에 그대로
  const other = existingChat("결정 권한이 있는 사람만 할 수 있어요.", { viewerWhyId: "issue-viewer-why" });
  assert.equal(other.props.disabledReason, "결정 권한이 있는 사람만 할 수 있어요.");
  assert.equal(other.props["aria-describedby"], undefined);
});

test("R01- 이슈 머리 띠는 같은 실행의 기록(record)으로 표지를 정하고, 기록이 없으면 결과 확인 전", () => {
  const render = stripHarness("owner", ["run-line", "live-strip", "ui/tooltip"]);
  const failedRecord = { kind: "delegate", status: "succeeded", outcome: "candidate", summary: "검사 실패. 변경이 준비됐어요.", refs: { checkState: "FAILED" }, error: null };
  const okRecord = { kind: "delegate", status: "succeeded", outcome: "candidate", summary: "검사 통과. 변경이 준비됐어요.", refs: { checkState: "PASS" }, error: null };
  assert.match(render("LiveStrip", { run: ended(), connected: true, record: okRecord }), /<span aria-hidden="true">✓<\/span><span>성공<\/span>/);
  assert.match(render("LiveStrip", { run: ended(), connected: true, record: failedRecord }), /<span aria-hidden="true">✕<\/span><span>검사 실패<\/span>/);
  assert.match(render("LiveStrip", { run: ended(), connected: true, record: null }), /<span aria-hidden="true">\?<\/span><span>결과 확인 전<\/span>/);
  // 이슈 상세는 위임 기록 목록에서 같은 id 의 기록을 두 띠(살아 있는 · 끊긴)에 넘긴다
  const work = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
  assert.match(work, /<LiveStrip run=\{live\} connected=\{activity\.connected\} record=\{runs\?\.find\(r => r\.id === live\.id\) \?\? null\}/);
  assert.match(work, /<LiveStrip run=\{finishedActivity\}[^>]*record=\{runs\?\.find\(r => r\.id === finishedActivity\.id\) \?\? null\}/);
});

test("R01- 모델 실패로 보류된 실행(held · brain:failed)은 실행 기록처럼 ◇ 보류 - 홈만 ✕ 실패로 그리지 않는다", () => {
  const record = { kind: "delegate", status: "held", outcome: "brain:failed", summary: "모델이 일을 마치지 못했어요.", refs: {}, error: null };
  const result = activityRunResult(record);
  assert.equal(result.badge, "held", "실행 기록 표지(runBadge)가 보류가 아니다");
  const v = view(ended({ status: "held" }), result);
  assert.equal(v.state, "held");
  assert.equal(v.main, labels.SHARED_STATUS.held.text);
});
