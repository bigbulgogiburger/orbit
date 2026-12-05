// #537-10 (R20) - 보기 전용(viewer) 계정에게 '보기만 할 수 있는 계정이에요…' 는 화면마다 한 번.
// 이슈 상세(모니터링 이슈 포함)는 머리에 이유 한 줄(id work-viewer-why)을 두고, 꺼진 버튼은 칸마다 이유를 다시 쓰지 않고 aria-describedby 로 그 줄을 가리킨다.
// 모델 화면은 머리의 「모델 추가」 이유 한 줄(brain-add-why)만 남기고 줄 버튼은 그 줄을 가리킨다. viewer 가 아닌 사람의 서로 다른 이유는 칸마다 그대로.
// 화면 함수를 React 없이 vm 에서 부르고(bm-w-fix1 과 같은 하네스), 화면 파일 안 부품은 펼치고 속성(StatusStrip action · KV rows 등) 안까지 훑는다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { activityRender } from "../helpers/activity-render.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as format from "../../ui/src/lib/format.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as pickup from "../../ui/src/lib/pickup.ts";
import * as setup from "../../ui/src/lib/setup.ts";
import * as brains from "../../ui/src/lib/brains.ts";
import * as confirm from "../../ui/src/lib/confirm.ts";
import * as clarify from "../../ui/src/lib/clarify.ts";
import * as workTitle from "../../ui/src/lib/work-title.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as workLinks from "../../ui/src/lib/work-links.ts";
import * as workProgress from "../../ui/src/lib/work-progress.ts";
import * as permissions from "../../ui/src/lib/permissions.ts";
import { WHY_DECIDE, WHY_VIEWER } from "../../ui/src/lib/permissions.ts";
import { fieldParts } from "../helpers/field-parts.ts";
import type { ActivityRun } from "../../ui/src/lib/activity.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const jsx = (type: unknown, props: Node["props"] | null, ...children: unknown[]): Node => ({ type, props: props ?? {}, children });
const names = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
const isNode = (v: unknown): v is Node => !!v && typeof v === "object" && "type" in v && "props" in v && "children" in v;
/**
 * 화면 파일 안 부품(함수)은 펼치고, 자식뿐 아니라 속성 안의 노드(StatusStrip action · PageHeader meta · KV rows …)까지 모은다.
 * 함수 노드 자신도 남긴다 - 그 부품에 넘긴 속성(viewerWhyId 등)을 볼 수 있게.
 */
function deep(v: unknown): Node[] {
  if (Array.isArray(v)) return v.flatMap(deep);
  if (!isNode(v)) return [];
  if (typeof v.type === "function") return [v, ...deep((v.type as (p: unknown) => unknown)({ ...v.props, children: v.children }))];
  const inProps = Object.entries(v.props).filter(([k]) => k !== "children").flatMap(([, p]) => deep(p));
  return [v, ...inProps, ...deep(v.children)];
}

function screen(file: string, extra: Record<string, unknown> = {}) {
  const slots: any[] = [];
  let cursor = 0;
  const mod = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(ui(file), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module: mod, exports: mod.exports, jsx, Fragment: "Fragment", location: { hash: "" },
    require(n: string) {
      if (n in extra) return extra[n];
      if (n === "react") return {
        useState: (v: unknown) => { const i = cursor++; if (!(i in slots)) slots[i] = typeof v === "function" ? v() : v; return [slots[i], (next: unknown) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }]; },
        useEffect: () => {},
        useMemo: (calculate: () => unknown) => calculate(),
        useRef: (v: unknown) => { const i = cursor++; if (!(i in slots)) slots[i] = { current: v }; return slots[i]; },
        useId: () => "field",
      };
      if (n === "@/components/common") return fieldParts;
      if (n === "@/lib/permissions") return permissions; // WHY_VIEWER 를 진짜 상수로 비교해야 한다
      if (n === "@/lib/clarify") return clarify;
      if (n === "@/lib/labels") return labels;
      if (n === "@/lib/format") return format;
      if (n === "@/lib/plain") return plain;
      if (n === "@/lib/decision") return decision;
      if (n === "@/lib/pickup") return pickup;
      if (n === "@/lib/work-title") return workTitle;
      if (n === "@/lib/run-text") return runText;
      if (n === "@/lib/work-links") return workLinks;
      if (n === "@/lib/work-progress") return workProgress;
      if (n === "@/lib/setup") return setup;
      if (n === "@/lib/brains") return brains;
      if (n === "@/lib/confirm") return confirm;
      if (n === "@/lib/store") return { bumpChange() {}, openCreate() {}, toast() {}, useStore: () => null, sessionStore: {}, chatReturnStore: {}, clearChatReturn() {} };
      if (n === "@/lib/api") return { enc: encodeURIComponent, post: async () => ({}), api: async () => ({}), get: async () => null, del: async () => ({}) };
      if (n === "@/hooks/use-activity") return { useActivity: () => ({ runs: [], connected: false }) };
      if (n === "@/hooks/use-directory") return { MOOD_TEXT: { idle: "쉬는 중" }, useDir: () => ({ agentOf: () => ({ name: "담당" }), projectOf: () => null, leadOf: () => null, attention: { items: [] }, moodOf: () => "idle", work: [], agents: [], projects: [], ready: true }) };
      if (n === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      return names;
    },
  });
  return (name: string, props: Record<string, unknown>) => {
    cursor = 0;
    return mod.exports[name](props) as Node;
  };
}

const VIEWER_ID = "work-viewer-why";
const work = {
  id: "w", title: "주문 서버 에러", projectId: "p", projectName: "프로젝트", status: "todo", priority: "P1", version: 2, kind: "incident", source: "local",
  createdBy: "observe", assigneeAgentId: "agent", body: "본문", goalId: null, blockedBy: null, checkoutRunId: null, labels: [], externalRef: "observe:src:fp",
};
const run = (fields: Record<string, unknown>) => ({ id: "run", kind: "delegate", status: "failed", outcome: null, refs: {}, error: null, summary: null, startedAt: "2026-12-04T00:00:00Z", endedAt: null, ...fields });
const liveRun: ActivityRun = {
  id: "run", kind: "delegate", status: "running", stage: "brain",
  agent: { id: "agent", name: "담당", role: "lead", look: null },
  project: { id: "p", name: "프로젝트" }, issue: { id: "w", title: "주문 서버 에러" },
  startedAt: "2026-12-04T00:00:00.000Z", stageStartedAt: "2026-12-04T00:00:00.000Z",
  endedAt: null, lastProgressAt: "2026-12-04T00:00:10.000Z", waitingForHuman: false, activities: [],
};

/** 이 사람(권한 이유 why)으로 이슈 상세를 그려 펼친 노드. */
function issueScreen(why: string | null, w: Record<string, unknown> = {}, runs: unknown[] = [], activity: ActivityRun[] = []): Node[] {
  const render = screen("pages/work.tsx", {
    "@/hooks/use-permit": { usePermit: () => ({ why: () => why, estop: {} }) },
    "@/hooks/use-activity": { useActivity: () => ({ runs: activity, connected: true }) },
    "@/hooks/use-api": {
      useNow: () => 0,
      useApi: (path: string | null) => ({
        data: path === null ? undefined
          : path.endsWith("/runs") ? { runs, startCards: [], queue: [] }
          : path.startsWith("/api/clarify") ? { sessions: [] }
          : path.startsWith("/api/work?") ? { items: [] }
          : path.startsWith("/api/work/") ? { ...work, ...w }
          : undefined,
        error: null, loading: false, refreshing: false, reload() {},
      }),
    },
  });
  return deep(render("WorkItemPage", { id: "w" }));
}
const whysOf = (all: Node[], why: string) => all.filter((n) => n.type === "Why" && n.props.why === why);
const reasonButtons = (all: Node[], why: string) => all.filter((n) => n.type === "ActionButton" && n.props.disabledReason === why);

test("R20- 이슈 상세(모니터링 이슈 · 할 일): viewer 이유는 머리 한 줄, 꺼진 버튼은 칸마다 이유를 쓰지 않고 그 줄을 가리킨다", () => {
  const all = issueScreen(WHY_VIEWER);
  const once = whysOf(all, WHY_VIEWER);
  assert.equal(once.length, 1, `보기 전용 이유가 ${once.length}번 보여요`);
  assert.equal(once[0]!.props.id, VIEWER_ID, "머리 이유 줄에 가리킬 id 가 없어요");
  // 그 줄은 화면 머리(PageHeader meta) 안에 있다 - 아래 '진짜로 그린 머리' 시험이 meta 와 id 가 HTML 에 실리는지 본다(Codex 델타 6)
  const header = all.find((n) => n.type === "PageHeader");
  assert.ok(header && deep(header.props.meta).includes(once[0]!), "보기 전용 이유가 화면 머리 meta 밖에 있어요");
  assert.equal(reasonButtons(all, WHY_VIEWER).length, 0, "버튼 아래 이유 줄로 같은 말을 또 그려요");
  // 권한 때문에 꺼진 실행 버튼(상태 줄 위임 · 상태 바꾸기 · 저장 · 하위 이슈 더하기)은 모두 그 줄을 가리킨다
  const off = all.filter((n) => n.type === "ActionButton" && n.props.disabled === true);
  assert.ok(off.length >= 4, `꺼진 버튼이 ${off.length}개뿐 - 시험 전제(위임 · 상태 바꾸기 · 저장 · 하위 이슈 더하기)`);
  for (const b of off) assert.equal(b.props["aria-describedby"], VIEWER_ID, `꺼진 버튼이 이유 줄을 가리키지 않아요: ${JSON.stringify(b.props.busyLabel ?? b.props.ok ?? "")}`);
  const split = all.find((n) => n.type === "Button" && n.children.includes("3단계로 나누기"));
  assert.equal(split?.props["aria-describedby"], VIEWER_ID, "「3단계로 나누기」 가 이유 줄을 가리키지 않아요");
  // 다른 레인 부품(질문으로 이슈 다듬기 · 모니터링 자료)도 같은 줄을 가리키게 id 를 넘긴다
  assert.equal(all.find((n) => n.type === "ExistingWorkChat")?.props.viewerWhyId, VIEWER_ID);
  assert.equal(all.find((n) => n.type === "ObservationNote")?.props.viewerWhyId, VIEWER_ID);
});

test("R20- 이슈 상세(진행 중): 살아 있는 위임 띠와 위임 기록의 「멈추기」 도 머리 이유 줄을 가리킨다", () => {
  const all = issueScreen(WHY_VIEWER, { status: "in_progress", checkoutRunId: "run", externalRef: null }, [run({ id: "older", status: "running", live: true }), run({ status: "running", live: true })], [liveRun]);
  assert.equal(whysOf(all, WHY_VIEWER).length, 1);
  assert.equal(all.find((n) => n.type === "LiveStrip")?.props.viewerWhyId, VIEWER_ID, "위임 띠에 id 를 넘기지 않아요");
  const stop = all.filter((n) => n.type === "ActionButton" && n.props.confirmTitle === "위임을 멈출까요?");
  assert.equal(stop.length, 1, "위임 기록의 「멈추기」 가 없어요(시험 전제)");
  assert.equal(stop[0]!.props.disabledReason, null);
  assert.equal(stop[0]!.props["aria-describedby"], VIEWER_ID);
});

test("R20- viewer 가 아닌 사람(결정 권한 없는 approver)의 이유는 칸마다 그대로 - 머리 줄도 id 전달도 없다", () => {
  const all = issueScreen(WHY_DECIDE);
  assert.equal(whysOf(all, WHY_VIEWER).length, 0);
  assert.equal(all.filter((n) => n.type === "Why" && n.props.id === VIEWER_ID).length, 0, "viewer 가 아닌데 머리 이유 줄이 있어요");
  assert.ok(whysOf(all, WHY_DECIDE).length + reasonButtons(all, WHY_DECIDE).length >= 3, "칸마다의 이유가 사라졌어요");
  assert.equal(all.find((n) => n.type === "ExistingWorkChat")?.props.viewerWhyId, undefined);
  assert.equal(all.find((n) => n.type === "ObservationNote")?.props.viewerWhyId, undefined);
  for (const b of all.filter((n) => n.type === "ActionButton")) assert.notEqual(b.props["aria-describedby"], VIEWER_ID);
});

test("R20- 모니터링 자료 칸(ObservationNote): 이슈 상세가 준 id 가 있으면 viewer 이유를 다시 쓰지 않고 진단 · 카드 만들기 버튼이 그 줄을 가리킨다", () => {
  const data = {
    incident: { count: 2, routeReason: "담당 규칙", firstAt: "2026-12-04T00:00:00Z", lastAt: "2026-12-04T00:01:00Z", snippet: "가린 로그" },
    sources: [{ id: "src", name: "주문 서버", projectId: "p", agentId: "agent" }], diagnoses: [], actions: [{ sourceId: "src", name: "재시작" }], executions: [],
  };
  const draw = (why: string, viewerWhyId?: string) => deep(screen("pages/observe.tsx", {
    "@/hooks/use-permit": { usePermit: () => ({ why: () => why, estop: {} }) },
    "@/hooks/use-api": { useNow: () => 0, useApi: (path: string) => ({ data: path.startsWith("/api/observe/work/") ? data : undefined, error: null, reload() {} }) },
  })("ObservationNote", { workId: "w", projectId: "p", ...(viewerWhyId ? { viewerWhyId } : {}) }));
  const viewer = draw(WHY_VIEWER, VIEWER_ID);
  assert.equal(whysOf(viewer, WHY_VIEWER).length, 0, "머리 줄이 있는데 칸 안에 같은 말을 또 그려요");
  const buttons = viewer.filter((n) => n.type === "ActionButton");
  assert.equal(buttons.length, 2, "진단 · 카드 만들기 버튼(시험 전제)");
  for (const b of buttons) assert.equal(b.props["aria-describedby"], VIEWER_ID);
  // id 를 받지 않은 쓰임(머리 줄이 없는 곳)과 viewer 가 아닌 사람은 지금처럼 칸 안에 이유
  assert.equal(whysOf(draw(WHY_VIEWER), WHY_VIEWER).length, 2);
  assert.equal(whysOf(draw(WHY_DECIDE, VIEWER_ID), WHY_DECIDE).length, 2);
});

test("R20- 모델 화면: viewer 면 머리 이유 한 줄(brain-add-why)만 - 모델 줄마다 이유를 쓰지 않고 「연결 확인」 이 그 줄을 가리킨다", () => {
  const brain = (name: string) => ({ name, kind: "claude-code", label: "", model: null, permission: "read-only", timeoutSec: 900, auth: { mode: "cli-login" } });
  const draw = (role: string) => deep(screen("pages/brains.tsx", {
    "@/lib/store": { bumpChange() {}, openCreate() {}, useStore: () => ({ person: { id: "me", role } }), sessionStore: {} },
    "@/hooks/use-api": { useApi: () => ({ data: { brains: ["a", "b", "c", "d"].map(brain) }, error: null, reload() {} }) },
  })("BrainsPage", {}));
  const viewer = draw("viewer");
  const head = viewer.filter((n) => n.type === "Why" && n.props.id === "brain-add-why");
  assert.equal(head.length, 1, "머리 이유 줄(시험 전제)");
  assert.ok(head[0]!.props.why, "머리 이유 줄이 비었어요");
  assert.equal(reasonButtons(viewer, WHY_VIEWER).length, 0, "모델 줄마다 같은 이유를 또 그려요");
  assert.equal(whysOf(viewer, WHY_VIEWER).length, 0);
  const probes = viewer.filter((n) => n.type === "ActionButton" && n.children.includes(" 연결 확인"));
  assert.equal(probes.length, 4, "모델 4줄의 「연결 확인」(시험 전제)");
  for (const b of probes) {
    assert.equal(b.props.disabled, true);
    assert.equal(b.props.disabledReason, null);
    assert.equal(b.props["aria-describedby"], "brain-add-why");
  }
  // 그 밖의 꺼진 버튼(지우기 · 읽기 전용 확인)도 줄마다 이유를 쓰지 않고 같은 줄을 가리킨다
  for (const b of viewer.filter((n) => n.type === "ActionButton" && n.props.disabled === true)) assert.equal(b.props["aria-describedby"], "brain-add-why");
  // viewer 가 아닌 이유(모르는 역할 - '권한을 확인하는 중이에요')는 지금처럼 줄마다 그 이유
  const other = draw("unknown-role").filter((n) => n.type === "ActionButton" && n.children.includes(" 연결 확인"));
  assert.equal(other.length, 4);
  for (const b of other) {
    assert.equal(b.props.disabledReason, permissions.WHY_UNKNOWN, "viewer 가 아닌데 줄 이유를 지웠어요");
    assert.equal(b.props["aria-describedby"], undefined);
  }
});

// Codex 델타 6: 위 시험들은 PageHeader · Why 를 이름 노드로 그려, 머리가 meta 를 실제로 그리는지 · Why 가 id 를 HTML 에 싣는지는 묶지 못한다.
// 이슈 상세 머리와 같은 짜임(PageHeader meta 안의 Why id=work-viewer-why)을 진짜 공용 부품으로 그려 꺼진 버튼이 가리킬 요소가 HTML 에 있는지 본다.
test("R20- 진짜로 그린 머리: PageHeader meta 의 Why 가 id 와 이유 문장을 HTML 에 싣는다", () => {
  const render = activityRender(Date.parse("2026-12-04T00:00:00Z"), {
    source: `import { PageHeader, Why } from "@/components/common";
export function Head({ why, id }: { why: string; id: string }) {
  return <PageHeader title="이슈" meta={<><span>P1</span><Why id={id} why={why} className="basis-full" /></>} />;
}`,
  });
  const html = render("Head", { why: WHY_VIEWER, id: VIEWER_ID });
  // id 는 속성 이름 자체로(앞이 빈칸 - data-id 같은 다른 속성에 걸리지 않게), 문장은 HTML 로 바뀐 모양으로 센다(Codex 델타 7)
  const line = html.match(new RegExp(`<p(?:\\s[^>]*)?\\sid="${VIEWER_ID}"[^>]*>([^<]*)</p>`));
  assert.ok(line, `머리 HTML 에 id=${VIEWER_ID} 요소가 없어요`);
  const shown = WHY_VIEWER.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  assert.equal(line[1], shown);
  assert.equal(html.split(shown).length - 1, 1, "머리에 보기 전용 이유가 한 번이 아니에요");
});
