// 리뷰 고침 fix1-FC - 이슈·프로젝트·에이전트 화면(W-1~W-9, TEXT-3).
// W-1 은 진짜 공용 ListGroup·ListRow(common.tsx 의 ORB-362 구간)와 진짜 React 로 이슈 목록을 그린다 - 모의 ListGroup 이 접힌 묶음이 사라지는 것을 가렸다.
// 나머지는 React 없이 화면 함수를 vm 에서 불러 나온 모양(type·props·children)을 본다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as labels from "../../ui/src/lib/labels.ts";
import * as goalWork from "../../ui/src/lib/goal-work.ts";
import * as emptyLib from "../../ui/src/lib/empty.ts";
import * as workTitle from "../../ui/src/lib/work-title.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as workLinks from "../../ui/src/lib/work-links.ts";
import { ApiError } from "../../ui/src/lib/api.ts";
import type { ActivityRun } from "../../ui/src/lib/activity.ts";

const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const h = React.createElement;
const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

/** common.tsx 의 ORB-362 구간(ListGroup·ListRow·StatusStrip …)을 그대로 - 바깥 부품만 대역(bm-frame-parts 와 같은 방식). */
function realParts(): Record<string, any> {
  const source = ui("components/common.tsx");
  const start = source.indexOf("// ── 목록 줄·지금 상태 줄·칸·숫자 (ORB-362)");
  assert.ok(start > 0, "공용 부품 구간 표시가 없다");
  const { code } = transformSync(
    `
import { Children, isValidElement } from 'react';
const cn = (...a) => a.flat(9).filter((x) => typeof x === 'string' && x !== '').join(' ');
const Tone = ({ tone, children, className }) => <span data-tone={tone} className={className}>{children}</span>;
const CodeHint = ({ code }) => (code ? <span data-code="">{code}</span> : null);
const Shimmer = ({ className }) => <div data-shimmer="" className={className} />;
const useDir = () => ({ attention: undefined });
${source.slice(start)}
`,
    { loader: "tsx", format: "cjs", jsx: "automatic" },
  );
  const mod = { exports: {} as Record<string, any> };
  const sandbox: Record<string, unknown> = { module: mod, exports: mod.exports, require: (name: string) => req(name) };
  sandbox.globalThis = sandbox;
  runInNewContext(code, sandbox);
  return mod.exports;
}

/** 이름만 있는 대역 부품 - 자식만 그린다. */
const stub = (name: string) => {
  const C = (p: { children?: unknown }) => h(`x-${name.toLowerCase()}`, null, p.children as never);
  return C;
};
const stubs = (base: Record<string, unknown> = {}) => new Proxy(base, { get: (t, k) => (k === "__esModule" ? false : Reflect.get(t, k) ?? stub(String(k))) });

const ITEMS = [
  { id: "w-todo", title: "할 일 하나", status: "todo" },
  { id: "w-done", title: "끝난 일", status: "done" },
  { id: "w-done2", title: "끝난 일 둘", status: "done" },
  { id: "w-cxl", title: "취소한 일", status: "cancelled" },
].map((w) => ({ ...w, projectId: "p1", priority: "P3", kind: "task", source: "local", externalRef: null, labels: [], assigneeAgentId: null, updatedAt: "2026-11-15T00:00:00Z", goalId: null }));

/** 이슈 목록(WorkPage)을 진짜 React·진짜 ListGroup 으로 그린 HTML. */
function workListHtml(props: Record<string, unknown>): string {
  const parts = realParts();
  const common = stubs({
    ListGroup: parts.ListGroup,
    ListRow: parts.ListRow,
    StateBadge: (p: { k: string; text?: string }) => h("span", null, p.text ?? labels.WORK[p.k]?.text ?? p.k),
  });
  const mod = { exports: {} as Record<string, any> };
  const { code } = transformSync(ui("pages/work.tsx"), { loader: "tsx", format: "cjs", jsx: "automatic" });
  runInNewContext(code, {
    module: mod,
    exports: mod.exports,
    require(name: string) {
      if (name === "react" || name === "react/jsx-runtime") return req(name);
      if (name === "@/components/common") return common;
      if (name === "@/components/ui/button") return { Button: (p: Record<string, any>) => h("button", { type: "button", "aria-expanded": p["aria-expanded"], "aria-label": p["aria-label"] }, p.children) };
      if (name === "@/lib/labels") return labels;
      if (name === "@/lib/goal-work") return goalWork;
      if (name === "@/lib/empty") return emptyLib;
      if (name === "@/lib/work-title") return workTitle;
      if (name === "@/lib/api") return { enc: encodeURIComponent, api() {}, post() {} };
      if (name === "cn") return { cn: (...a: unknown[]) => a.filter((x) => typeof x === "string").join(" ") };
      if (name === "@/components/create-dialogs") return { flatGoals: () => [] };
      if (name === "@/hooks/use-api") {
        return {
          useNow: () => 0,
          useApi: (p: string) => ({ data: p.startsWith("/api/work") ? { items: ITEMS.filter((w) => !props.status || w.status === props.status) } : { roots: [] }, error: null, reload() {} }),
        };
      }
      if (name === "@/hooks/use-activity") return { useActivity: () => ({ runs: [], connected: false }) };
      if (name === "@/hooks/use-directory") return { useDir: () => ({ ready: true, projects: [{ id: "p1", name: "프로젝트" }], projectOf: () => ({ name: "프로젝트" }), agentOf: () => undefined }) };
      return stubs();
    },
  });
  return renderToStaticMarkup(h(mod.exports.WorkPage, { projectId: "", ...props }));
}

test("W-1 이슈 목록의 접힌 완료·취소 묶음은 머리·개수·펼치기 버튼이 남고 줄만 숨는다(진짜 ListGroup)", () => {
  const html = workListHtml({});
  // 펼친 묶음(할 일)의 줄은 보인다
  assert.match(html, /href="#\/work\/w-todo"/);
  // 접힌 묶음 - 줄은 없고 머리와 펼치기 버튼(aria-expanded=false)은 남는다
  assert.doesNotMatch(html, /#\/work\/w-done|#\/work\/w-cxl/, "접힌 묶음의 줄이 보인다");
  assert.match(html, /<button[^>]*aria-expanded="false"[^>]*aria-label="완료 펼치기"/, "접힌 완료 묶음의 펼치기 버튼이 사라졌다");
  assert.match(html, /<button[^>]*aria-expanded="false"[^>]*aria-label="취소 펼치기"/, "접힌 취소 묶음의 펼치기 버튼이 사라졌다");
  assert.match(html, /<span>완료<\/span><\/span><span class="tnum[^"]*">2<\/span>/, "접힌 완료 묶음의 머리·개수가 없다");
  assert.match(html, /<span>취소<\/span><\/span><span class="tnum[^"]*">1<\/span>/, "접힌 취소 묶음의 머리·개수가 없다");
  // 펼친 묶음의 버튼은 접기다
  assert.match(html, /<button[^>]*aria-expanded="true"[^>]*aria-label="할 일 접기"/);
});

test("W-1 상태로 거르면 그 묶음은 접지 않고 줄을 보인다(진짜 ListGroup)", () => {
  const html = workListHtml({ status: "cancelled" });
  assert.match(html, /href="#\/work\/w-cxl"/);
  assert.match(html, /<button[^>]*aria-expanded="true"[^>]*aria-label="취소 접기"/);
});

// ── React 없이 화면 함수를 그리는 하네스(bm-w-hierarchy 와 같은 방식) ──
import * as format from "../../ui/src/lib/format.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as pickup from "../../ui/src/lib/pickup.ts";
import * as setup from "../../ui/src/lib/setup.ts";
import * as brains from "../../ui/src/lib/brains.ts";
import * as confirm from "../../ui/src/lib/confirm.ts";
import * as clarify from "../../ui/src/lib/clarify.ts";
import * as workProgress from "../../ui/src/lib/work-progress.ts";
import { fieldParts } from "../helpers/field-parts.ts";

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const jsx = (type: unknown, props: Node["props"] | null, ...children: unknown[]): Node => ({ type, props: props ?? {}, children });
const names = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
const nodes = (n: unknown): Node[] => (Array.isArray(n) ? n.flatMap(nodes) : n && typeof n === "object" && "children" in n ? [n as Node, ...nodes((n as Node).children)] : []);
const text = (n: unknown): string => (Array.isArray(n) ? n.map(text).join("") : n && typeof n === "object" && "children" in n ? text((n as Node).children) : typeof n === "string" || typeof n === "number" ? String(n) : "");
const fnNamed = (all: Node[], name: string): Node[] => all.filter((n) => typeof n.type === "function" && (n.type as { name: string }).name === name);
/** 지역 함수 부품까지 펼친다(조직도 갈래처럼 화면 파일 안 부품의 모양을 볼 때). */
const expand = (n: unknown): unknown => {
  if (Array.isArray(n)) return n.map(expand);
  if (!n || typeof n !== "object" || !("children" in n)) return n;
  const v = n as Node;
  if (typeof v.type === "function") return expand((v.type as (p: unknown) => unknown)({ ...v.props, children: v.children }));
  return { ...v, children: v.children.map(expand) };
};
function screen(file: string, extra: Record<string, unknown> = {}) {
  const slots: any[] = [];
  const effects: (() => void)[] = [];
  let cursor = 0;
  const mod = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(ui(file), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module: mod, exports: mod.exports, jsx, Fragment: "Fragment", location: { hash: String(extra.hash ?? "") },
    require(n: string) {
      if (n in extra) return extra[n];
      if (n === "react") return {
        useState: (v: unknown) => { const i = cursor++; if (!(i in slots)) slots[i] = typeof v === "function" ? v() : v; return [slots[i], (next: unknown) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }]; },
        useEffect: (f: () => void) => { effects.push(f); },
        useMemo: (calculate: () => unknown) => calculate(),
        useRef: (v: unknown) => { const i = cursor++; if (!(i in slots)) slots[i] = { current: v }; return slots[i]; },
        useId: () => "field",
      };
      if (n === "@/components/common") return fieldParts;
      if (n === "@/lib/clarify") return clarify;
      if (n === "@/lib/labels") return labels;
      if (n === "@/lib/format") return format;
      if (n === "@/lib/plain") return plain;
      if (n === "@/lib/decision") return decision;
      if (n === "@/lib/pickup") return pickup;
      if (n === "@/lib/work-title") return workTitle;
      if (n === "@/lib/run-text") return runText;
      if (n === "@/lib/work-links") return workLinks; // 이슈 화면의 저장소와 순서 칸(#469) - expand 가 그 부품까지 그린다
      if (n === "@/lib/work-progress") return workProgress;
      if (n === "@/lib/setup") return setup;
      if (n === "@/lib/brains") return brains;
      if (n === "@/lib/confirm") return confirm;
      if (n === "@/lib/store") return { bumpChange() {}, openCreate() {}, toast() {}, useStore: () => null, chatReturnStore: {}, clearChatReturn() {} };
      if (n === "@/lib/api") return { enc: encodeURIComponent, post: async () => ({}), api: async () => ({}) };
      if (n === "@/hooks/use-permit") return { usePermit: () => ({ why: () => null, estop: {} }) };
      if (n === "@/hooks/use-activity") return { useActivity: () => ({ runs: [], connected: false }) };
      if (n === "@/hooks/use-directory") return { MOOD_TEXT: { idle: "쉬는 중" }, useDir: () => ({ agentOf: () => ({ name: "담당" }), projectOf: () => null, leadOf: () => null, attention: { items: [] }, moodOf: () => "idle", work: [], agents: [], ready: true }) };
      if (n === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      return names;
    },
  });
  return (name: string, props: Record<string, unknown>) => {
    cursor = 0;
    const tree = mod.exports[name](props) as Node;
    for (const f of effects.splice(0)) f();
    return tree;
  };
}

const work = { id: "w", title: "일", projectId: "p", projectName: "프로젝트", status: "blocked", priority: "P1", version: 2, kind: "task", source: "local", createdBy: "system", assigneeAgentId: "agent", body: "본문", goalId: null, blockedBy: null };
const run = (fields: Record<string, unknown>) => ({ id: "run", status: "failed", outcome: null, refs: {}, error: null, ...fields });
function workPage(w: Record<string, unknown>, runs: unknown[], extra: Record<string, unknown> = {}) {
  return screen("pages/work.tsx", {
    "@/hooks/use-api": { useNow: () => 0, useApi: (path: string) => ({ data: path.endsWith("/runs") ? { runs, startCards: [], queue: [] } : path.startsWith("/api/clarify") ? { sessions: [] } : { ...work, ...w }, error: null, reload() {} }) },
    ...extra,
  });
}
const stripOf = (tree: unknown): Node => nodes(tree).find((n) => n.type === "StatusStrip")!;

const liveFixture: ActivityRun = {
  id: "run", kind: "delegate", status: "running", stage: "check",
  agent: { id: "agent", name: "담당", role: "lead", look: null },
  project: { id: "p", name: "프로젝트" }, issue: { id: "w", title: "이슈 제목" },
  startedAt: "2026-11-24T08:00:00.000Z", stageStartedAt: "2026-11-24T08:00:00.000Z",
  endedAt: null, lastProgressAt: "2026-11-24T08:00:10.000Z", waitingForHuman: false, activities: [],
};

test("ORB-430 issue detail connects only its checkout and keeps the delegation record and sidebar", () => {
  const records = [run({ id: "older", status: "running" }), run({ status: "running", live: true })];
  const tree = nodes(workPage({ status: "in_progress", checkoutRunId: "run" }, records, {
    "@/hooks/use-activity": { useActivity: () => ({ runs: [{ ...liveFixture, id: "older" }, liveFixture], connected: false }) },
  })("WorkItemPage", { id: "w" }));
  const strip = tree.find(n => n.type === "LiveStrip")!;
  assert.equal(strip.props.run, liveFixture);
  assert.equal(strip.props.connected, false);
  assert.equal(strip.props.live, true);
  assert.equal(tree.find(n => n.type === "ActivityStream")?.props.run, liveFixture);
  assert.equal(fnNamed(tree, "DelegateRuns")[0]?.props.v.runs, records);
  assert.equal(fnNamed(tree, "DelegateRuns")[0]?.props.stopInStrip, "run");
  assert.equal(fnNamed(tree, "DelegateBox").length, 1);
  assert.ok(tree.some(n => n.type === "aside"));
});

test("ORB-430 completion receipt uses only the completed candidate's scope, check and review", () => {
  const head = "a".repeat(40), base = "b".repeat(40), tree = "c".repeat(40);
  const record = run({ status: "succeeded", outcome: "candidate", kind: "delegate",
    startedAt: liveFixture.startedAt, endedAt: "2026-11-24T08:04:50.000Z",
    refs: { repoRoot: base, commit: head, base, tree, checkState: "PASS",
      receiptIds: ["check"], reviewIds: ["review"], cardIds: ["card"], cardVersion: 1 },
  });
  const calls: (string | null)[] = [];
  let reviewId = "review";
  let matchedHead = head;
  const render = workPage({}, [], {
    "@/hooks/use-api": { useApi: (path: string | null) => {
      calls.push(path);
      const data = path?.endsWith("/runs") ? { runs: [record], startCards: [], queue: [] }
        : path?.includes("/provenance?") ? { available: true, head: matchedHead, base, tree,
          self: { state: "PASS", receiptId: "check", counts: "테스트 6개 중 통과 6 · 실패 0 · 건너뜀 0" },
          ai: { state: "NO_FINDINGS", reviewId, total: 0 } }
        : path?.includes("/changes?") ? { totals: { files: 2 } }
        : { ...work, status: "in_review" };
      return { data, error: null, reload() {} };
    } },
  });
  function facts() {
    const screen = render("WorkItemPage", { id: "w" });
    assert.match(text(stripOf(screen).props.action), /바뀐 내용 보고 정하기/);
    const receipt = fnNamed(nodes(screen), "CandidateReceipt")[0]!;
    return text((receipt.type as (props: unknown) => unknown)(receipt.props));
  }
  assert.match(facts(), /4분 50초 걸렸어요.*파일 2개 고침.*검사 6\/6 통과.*AI 리뷰 지적 0개 \(승인 아님\).*결정 카드 v1/);
  assert.equal(calls.filter(path => path?.includes("?head=")).length, 2);
  assert.ok(calls.filter(path => path?.includes("?head=")).every(path => path?.endsWith("head=" + head + "&base=" + base)));
  reviewId = "another-review";
  assert.doesNotMatch(facts(), /AI 리뷰/);
  matchedHead = "d".repeat(40);
  assert.doesNotMatch(facts(), /6\/6|AI 리뷰/);
});

test("ORB-430 issue and run rows attach live activity without borrowing another run", () => {
  const item = { ...work, status: "in_progress", checkoutRunId: "run" };
  const row = screen("pages/work.tsx");
  assert.equal(nodes(row("Row", { w: item, projectName: "프로젝트", activity: liveFixture, connected: true }))
    .find(n => n.type === "ListRow")?.props.className, "work-live-row");
  const other = row("Row", { w: { ...item, checkoutRunId: "other" }, projectName: "프로젝트", activity: liveFixture, connected: true });
  assert.equal(nodes(other).find(n => n.type === "ListRow")?.props.className, undefined);
  const rows = screen("pages/runs.tsx", { "@/lib/utils": { cn: (...parts: unknown[]) => parts.filter(Boolean).join(" ") } });
  const current = run({ kind: "delegate", projectId: "p", workItemId: "w", status: "running", summary: "", costUsd: null });
  const rendered = rows("RunRows", { runs: [current], activities: new Map([["run", liveFixture]]), connected: true });
  const listRow = nodes(rendered).find(n => n.type === "ListRow")!;
  assert.match(text(listRow.props.title), /이슈 제목/);
  assert.ok(nodes(listRow.props.badges).some(n => n.type === "RunLine" && n.props.variant === "row"));
  const done = rows("RunRows", { runs: [{ ...current, status: "succeeded" }], activities: new Map([["run", liveFixture]]) });
  assert.ok(nodes(nodes(done).find(n => n.type === "ListRow")!.props.badges).some(n => n.type === "StateBadge" && n.props.k === "succeeded"));
});

test("ORB-375 현재 checkout의 실행 단계만 표시하고 완료를 추정하지 않는다", () => {
  for (const [stage, expected] of [
    ["brain", /모델이 변경을 만들고/],
    ["check", /에이전트가 만든 변경을 검사하고/],
    ["review", /AI가 리뷰하고/],
    ["card", /결정 카드를 준비하고/],
    ["done", /확인하지 못했어요/],
    [undefined, /확인하지 못했어요/],
  ] as const) {
    const earlier = run({ id: "other", status: "running", refs: { stage: "brain" } });
    const active = run({ status: "running", refs: { stage } });
    const strip = stripOf(workPage({ status: "in_progress", checkoutRunId: "run" }, [earlier, active])("WorkItemPage", { id: "w" }));
    assert.match(text(strip), expected);
    assert.doesNotMatch(text(strip), /완료|통과|끝났어요/);
  }
});

test("ORB-381 이슈 상세의 만든 이: 사람·에이전트 이름과 터미널·Orbit·서버 부품의 표시 이름을 그린다", () => {
  const people = { "person:p1": { kind: "person", id: "p1", name: "박미나" }, "agent:a1": { kind: "agent", id: "a1", name: "운영 담당" } };
  const common = screen("components/common.tsx", {
    "@/hooks/use-directory": { useDir: () => ({ actor: (id: keyof typeof people) => people[id], agentOf: () => null }) },
  });
  const parts = new Proxy({
    Actor: (p: Record<string, unknown>) => common("Actor", p),
    KV: (p: Record<string, unknown>) => common("KV", p),
  }, { get: (o, k) => Reflect.get(o, k) ?? Reflect.get(fieldParts, k) });
  for (const [createdBy, expected, href] of [
    ["person:p1", "박미나"], ["agent:a1", "운영 담당", "#/agents/a1"],
    ["cli:mina", "터미널 · mina"], ["cli", "터미널"], ["system", "Orbit"], ["", "Orbit"],
    ["observe", "모니터링"], ["heartbeat", "하트비트"], ["zzz", "zzz"],
  ] as const) {
    const tree = expand(workPage({ createdBy }, [], { "@/components/common": parts })("WorkItemPage", { id: "w" }));
    const row = nodes(tree).find((n) => n.children.some((c) => nodes(c)[0]?.type === "dt" && text(c) === "만든 이"));
    assert.ok(row, "만든 이가 속성에 없다");
    const value = nodes(row).find((n) => n.type === "dd");
    assert.equal(text(value), expected, createdBy);
    assert.equal(nodes(value).find((n) => n.type === "a")?.props.href, href, createdBy);
  }
});

test("W-3 막힘의 이유는 최근 실행이 보류·실패일 때만 그 실행에서 - 후보를 만든 실행이면 원인을 지어내지 않는다", () => {
  const candidate = run({ status: "succeeded", outcome: "candidate" });
  const strip = stripOf(workPage({ status: "blocked" }, [candidate])("WorkItemPage", { id: "w" }));
  assert.match(text(strip), /막혔어요\. 이유를 확인하지 못했어요/);
  assert.doesNotMatch(text(strip), /변경이 준비됐어요|결정 카드에서 정해요/);
  assert.equal(strip.props.code, null);
  // 막힘 사건이 그 성공 실행을 가리켜도(정상 API 에선 없지만) 보류·실패가 아니면 원인으로 쓰지 않는다(RV7)
  const pointed = stripOf(workPage({ status: "blocked", blockedBy: { kind: "run", runId: "run" } }, [candidate])("WorkItemPage", { id: "w" }));
  assert.match(text(pointed), /막혔어요\. 이유를 확인하지 못했어요/);
  assert.doesNotMatch(text(pointed), /변경이 준비됐어요|결정 카드에서 정해요/);
  assert.equal(pointed.props.code, null);
  // 실제로 보류된 실행이면 그 이유·코드를 쓴다
  const held = stripOf(workPage({ status: "blocked", blockedBy: { kind: "run", runId: "run" } }, [run({ status: "held", outcome: "admission:no_isolated_executor" })])("WorkItemPage", { id: "w" }));
  assert.match(text(held), /막혔어요\. 시작 전 확인에서 멈췄어요/);
  assert.equal(held.props.code, "no_isolated_executor");
});

test("W-3 할 일인데 지난 위임이 보류됐으면 그 사실과 이유를, 위임이 없으면 아직 시작 전이라고 말한다", () => {
  const held = stripOf(workPage({ status: "todo" }, [run({ status: "held", outcome: "admission:BUDGET_UNSET" })])("WorkItemPage", { id: "w" }));
  assert.match(text(held), /지난 위임이 보류됐어요 - 예산이 정해지지 않아 막혔어요/);
  assert.equal(held.props.code, "BUDGET_UNSET");
  const fresh = stripOf(workPage({ status: "todo" }, [])("WorkItemPage", { id: "w" }));
  assert.match(text(fresh), /아직 아무도 시작하지 않았어요/);
  assert.equal(fresh.props.code, null);
  // 할 일 + 최근 실행이 후보(성공)면 보류라고 말하지 않는다
  const done = stripOf(workPage({ status: "todo" }, [run({ status: "succeeded", outcome: "candidate" })])("WorkItemPage", { id: "w" }));
  assert.doesNotMatch(text(done), /보류|실패/);
});

test("W-3 검토 중인데 후보 범위를 모르면 검토 중 문장과 위임 기록 길 - '할 일로 옮기지 않았어요'로 떨어지지 않는다", () => {
  const strip = stripOf(workPage({ status: "in_review" }, [run({ status: "succeeded", outcome: "candidate" })])("WorkItemPage", { id: "w" }));
  assert.match(text(strip), /검토 중이에요/);
  assert.doesNotMatch(text(strip), /할 일로 옮기지 않았어요/);
  assert.equal(text(strip.props.action), "위임 기록 보기");
  // 백로그는 그대로
  assert.match(text(stripOf(workPage({ status: "backlog" }, [])("WorkItemPage", { id: "w" }))), /아직 할 일로 옮기지 않았어요/);
});

test("RF1 D3-3 and D3-5 keep the last candidate result while refreshing and warn on read failure", () => {
  const render = (runRead: { data?: unknown; loading: boolean; refreshing: boolean; error: Error | null }) =>
    stripOf(workPage({}, [], {
      "@/hooks/use-api": { useNow: () => 0, useApi: (path: string) => ({
        ...(path.endsWith("/runs") ? runRead : { data: path.startsWith("/api/clarify") ? { sessions: [] } : { ...work, status: "in_review" }, error: null }),
        reload() {},
      }) },
    })("WorkItemPage", { id: "w" }));
  const empty = { runs: [], startCards: [], queue: [] };
  const settled = { data: empty, loading: false, refreshing: false, error: null };
  const initial = { ...settled, data: undefined, loading: true };
  const pending = render(initial);
  assert.match(text(pending), /바뀐 내용의 범위를 읽고 있어요/);
  assert.doesNotMatch(text(pending), /확인하지 못했어요/);
  assert.equal(pending.props.tone, "muted");
  assert.equal(pending.props.state, undefined);
  for (const refreshing of [false, true]) {
    const unknown = render({ ...settled, refreshing });
    assert.match(text(unknown), /바뀐 내용의 범위를 확인하지 못했어요/);
    assert.equal(unknown.props.state, "in_review");
    assert.equal(unknown.props.tone, "warn");
  }
  for (const read of [initial, { ...settled, refreshing: true }]) {
    const failed = render({ ...read, error: new Error("read failed") });
    assert.match(text(failed), /확인하지 못했어요/);
    assert.doesNotMatch(text(failed), /읽고 있어요/);
    assert.equal(failed.props.tone, "warn");
    assert.equal(failed.props.icon, "?");
    assert.equal(failed.props.state, undefined);
  }
  const candidate = run({ status: "succeeded", outcome: "candidate", refs: { repoRoot: "repo", commit: "a".repeat(40), base: "b".repeat(40) } });
  const ready = render({ ...settled, data: { ...empty, runs: [candidate] }, refreshing: true });
  assert.match(text(ready), /에이전트가 일을 끝냈어요/);
  assert.equal(ready.props.state, "in_review");
  assert.equal(text(ready.props.action), "바뀐 내용 보고 정하기");
});

test("ORB-402-8 상태 줄의 위임 버튼으로 받은 예산 보류는 이유와 '지금 정하기'를 한 곳에 보여 준다", () => {
  const render = workPage({ status: "todo" }, []);
  const first = nodes(render("WorkItemPage", { id: "w" }));
  const small = stripOf(first).props.action as Node;
  assert.equal(small.props.compact, true);
  // 작은 버튼의 위임 결과(보류)를 화면이 받는다
  const action = nodes((small.type as (p: unknown) => unknown)(small.props)).find((n) => n.type === "ActionButton")!;
  action.props.after({ status: "held", hold: "BUDGET_UNSET: 예산이 없어요" });
  const again = nodes(render("WorkItemPage", { id: "w" }));
  const boxes = [stripOf(again).props.action as Node, ...fnNamed(again, "DelegateBox")]; // 작은 버튼은 상태 줄 action 속성 안
  assert.equal(boxes.length, 2);
  const side = boxes.find((b) => b.props.compact !== true)!;
  const inside = nodes((side.type as (p: unknown) => unknown)(side.props));
  const strip = stripOf(again);
  assert.match(text(strip), /위임이 보류됐어요.*예산이 정해지지 않아/);
  assert.equal(nodes(strip).filter((n) => n.type === "a" && n.props.href === "#/budget").length, 1);
  assert.equal(fnNamed(inside, "BudgetUnsetNote").length, 0, "곁칸에 같은 안내가 중복돼요");
  assert.equal(side.props.showAction, false, "같은 위임 버튼이 곁칸에도 있어요");
  // 다른 이슈로 옮기면 남기지 않는다
  const other = screen("pages/work.tsx", { "@/hooks/use-api": { useNow: () => 0, useApi: (p: string) => ({ data: p.endsWith("/runs") ? { runs: [], startCards: [], queue: [] } : { ...work, status: "todo", id: "w2" }, error: null, reload() {} }) } });
  assert.equal(fnNamed(nodes(other("WorkItemPage", { id: "w2" })), "DelegateBox")[0]!.props.lastHold, null);
});

test("ORB-402-8 저장된 예산과 감시 branch 보류는 상태 줄에서 이유와 바로 가기를 함께 보여 준다", () => {
  for (const [outcome, error, href, reason] of [
    ["admission:BUDGET_UNSET", null, "#/budget", /예산이 정해지지 않아/],
    ["error", "기본 브랜치(main)에서 커밋을 찾지 못했어요 - 감시 branch 를 바꿔 주세요", "#/projects/p", /감시 branch에서 커밋을 찾지 못했어요/],
  ] as const) {
    const tree = workPage({ status: "todo" }, [run({ status: "held", outcome, error })])("WorkItemPage", { id: "w" });
    const strip = stripOf(tree);
    assert.match(text(strip), reason);
    assert.equal(nodes(strip).filter((n) => n.type === "a" && n.props.href === href).length, 1);
  }
});

test("ORB-402-8 실행을 만들기 전 받은 감시 branch 보류에도 프로젝트 바로 가기가 생긴다", async () => {
  const hold = new ApiError(409, { code: "HOLD", message: "기본 브랜치(main)에서 커밋을 찾지 못했어요 - 감시 branch 를 바꿔 주세요" });
  const render = workPage({ status: "todo" }, [], { "@/lib/api": { ApiError, enc: encodeURIComponent, post: async () => { throw hold; } } });
  const small = stripOf(render("WorkItemPage", { id: "w" })).props.action as Node;
  const action = nodes((small.type as (p: unknown) => unknown)(small.props)).find((n) => n.type === "ActionButton")!;
  await assert.rejects(action.props.onAct({ version: 1 }), (error) => error === hold);
  const strip = stripOf(render("WorkItemPage", { id: "w" }));
  assert.match(text(strip), /감시 branch에서 커밋을 찾지 못했어요/);
  assert.equal(nodes(strip).filter((n) => n.type === "a" && n.props.href === "#/projects/p").length, 1);
});

// #537-1: 예산 미설정 보류 뒤 이슈 상세 - 같은 사유 문장과 「지금 정하기」 는 상단 띠 한 번. 기록 줄은 무슨 기록인지(제목)만.
const BUDGET_ERROR = "BUDGET_UNSET: 예산 미설정이에요 - 예산 화면에서 한도를 정하거나 무제한을 명시해 주세요";
/** 화면 파일 안 부품 노드를 그 자리에서 그린 노드들. */
const drawn = (n: Node): Node[] => nodes((n.type as (p: unknown) => unknown)({ ...n.props, children: n.children }));

test("R11- 예산 미설정 보류 뒤 이슈 상세: 사유와 「지금 정하기」 는 상단 띠 한 번, 위임 기록 줄은 제목만 남는다", () => {
  const held = run({ status: "held", outcome: "admission:BUDGET_UNSET", error: BUDGET_ERROR, summary: "시작 전 확인에서 멈췄어요. 이슈는 할 일로 남아요.", startedAt: "2026-12-04T00:00:00Z", endedAt: "2026-12-04T00:00:01Z" });
  const tree = nodes(workPage({ status: "todo" }, [held])("WorkItemPage", { id: "w" }));
  const strip = stripOf(tree);
  assert.match(text(strip), /위임이 보류됐어요 - 예산이 정해지지 않아 막혔어요/);
  assert.equal(nodes(strip).filter((n) => n.type === "a" && n.props.href === "#/budget").length, 1);
  const runs = fnNamed(tree, "DelegateRuns")[0]!;
  assert.equal(runs.props.budgetInStrip, true, "띠가 이미 말했다는 것을 위임 기록에 알리지 않아요");
  const rows = fnNamed(drawn(runs), "DelegateRunRow");
  assert.equal(rows.length, 1, "가장 최근 끝난 기록 줄(시험 전제)");
  const row = drawn(rows[0]!);
  assert.match(text(row), /예산이 정해지지 않아 막혔어요/, "기록 줄 제목(무슨 기록인지)은 남아요");
  assert.equal(fnNamed(row, "BudgetUnsetNote").length, 0, "기록 줄에 노란 안내가 또 있어요");
  assert.doesNotMatch(text(row), /예산 미설정|한도를 정하거나/, "기록 줄에 같은 사유 오류 한 줄이 또 있어요");
  assert.equal(row.filter((n) => n.type === "a" && n.props.href === "#/budget").length, 0, "「지금 정하기」 가 기록 줄에 또 있어요");
  // 띠가 없을 때(단독 기록 줄 - 지난 기록이나 할 일이 아닌 이슈)는 지금처럼 스스로 말한다
  const alone = drawn({ type: rows[0]!.type, props: { ...rows[0]!.props, budgetInStrip: false }, children: [] });
  assert.equal(fnNamed(alone, "BudgetUnsetNote").length, 1);
  assert.match(text(alone), /예산 미설정이에요/);
});

test("R11- 띠가 예산 보류를 말하지 않으면(할 일이 아닌 이슈) 기록 줄이 스스로 사유와 안내를 보인다", () => {
  const held = run({ status: "held", outcome: "admission:BUDGET_UNSET", error: BUDGET_ERROR, endedAt: "2026-12-04T00:00:01Z" });
  const tree = nodes(workPage({ status: "backlog" }, [held])("WorkItemPage", { id: "w" }));
  const runs = fnNamed(tree, "DelegateRuns")[0]!;
  assert.equal(runs.props.budgetInStrip, false);
  const row = drawn(fnNamed(drawn(runs), "DelegateRunRow")[0]!);
  assert.equal(fnNamed(row, "BudgetUnsetNote").length, 1);
  assert.match(text(row), /예산 미설정이에요/);
});

// #537-7: 모델 실행 중에 사람이 멈춰 할 일로 돌아온 이슈 - 위임 기록에는 '사람이 멈췄어요' 가 있는데 머리 줄만 '아직 아무도 시작하지 않았어요' 였다.
test("R17- 사람이 멈춘 위임 뒤 할 일 이슈의 머리 줄은 그 사실과 다음 길 - 아직 시작 전이라고 하지 않고 코드 표지도 없다", () => {
  const strip = stripOf(workPage({ status: "todo" }, [run({ status: "cancelled", outcome: "cancelled", summary: "사람이 멈췄어요(모델 실행 중)" })])("WorkItemPage", { id: "w" }));
  assert.equal(text(strip), "지난 위임을 사람이 멈췄어요 - 다시 하려면 「담당에게 위임」을 눌러 주세요.");
  assert.equal(strip.props.code, null);
  assert.equal(strip.props.state, "todo");
  // 위임이 없으면 그대로 '아직 아무도 시작하지 않았어요', 지난 위임이 보류면 보류 문장 그대로
  assert.match(text(stripOf(workPage({ status: "todo" }, [])("WorkItemPage", { id: "w" }))), /^아직 아무도 시작하지 않았어요\.$/);
  assert.match(text(stripOf(workPage({ status: "todo" }, [run({ status: "held", outcome: "admission:no_isolated_executor" })])("WorkItemPage", { id: "w" }))), /지난 위임이 보류됐어요/);
});

test("W-5 진행 중인 정리 대화가 있으면(ExistingWorkChat onActive) Grilling 접힘이 열리고, 사람이 접으면 그 값을 따른다", () => {
  const render = workPage({ status: "todo" }, []);
  const fold = (tree: unknown) => nodes(tree).find((n) => n.type === "details" && nodes(n).some((c) => c.type === "ExistingWorkChat"))!;
  const first = fold(render("WorkItemPage", { id: "w" }));
  assert.equal(first.props.open, false);
  nodes(first).find((c) => c.type === "ExistingWorkChat")!.props.onActive();
  const opened = fold(render("WorkItemPage", { id: "w" }));
  assert.equal(opened.props.open, true);
  opened.props.onToggle({ currentTarget: { open: false } });
  const closed = fold(render("WorkItemPage", { id: "w" }));
  assert.equal(closed.props.open, false);
  nodes(closed).find((c) => c.type === "ExistingWorkChat")!.props.onActive();
  assert.equal(fold(render("WorkItemPage", { id: "w" })).props.open, false, "사람이 접은 것을 다시 열었다");
});

test("W-5 ExistingWorkChat 은 열린 정리 대화가 있거나 예산에서 이 이슈로 돌아왔을 때만 onActive 를 부른다", () => {
  const session = (status: string) => ({ id: "clr-1", purpose: "work", projectId: "p", agentId: "a", status, busy: null, asked: 0, maxAsk: 20, missing: [], slotLabels: {}, chat: [], workItemId: "w", refinement: { version: 1, title: "요청", body: "원문", kind: "task", priority: "P2" } });
  const chatWith = (sessions: unknown[], back: unknown, error: Error | null = null) => {
    let called = 0;
    const tree = screen("components/work-chat.tsx", {
      hash: "#/work/w",
      "@/lib/store": { useStore: () => back, chatReturnStore: {}, clearChatReturn() {}, bumpChange() {}, openCreate() {}, toast() {} },
      "@/hooks/use-api": { useApi: () => ({ data: { canChat: true, sessions }, error, reload() {} }) },
      "@/hooks/use-directory": { useDir: () => ({ agents: [], leadOf: () => undefined }) },
    })("ExistingWorkChat", { work: { id: "w", projectId: "p", assigneeAgentId: null, source: "local", status: "todo" }, onSaved() {}, onActive: () => called++ });
    return { called, chat: nodes(tree).find((n) => n.type === "ClarifyChat") };
  };
  assert.equal(chatWith([session("open")], null).called, 1);
  assert.equal(chatWith([session("drafted")], null).called, 1);
  assert.equal(chatWith([session("saved")], null).called, 0);
  assert.equal(chatWith([], { returning: true, purpose: "work", href: "#/work/w" }).called, 1);
  assert.equal(chatWith([], { returning: true, purpose: "work", href: "#/work/other" }).called, 0);
  const live = { ...session("open"), busy: "turn", turnProgress: { stage: "model", receivedAt: new Date().toISOString() } };
  assert.equal(chatWith([live], null).chat?.props.session.turnProgress, live.turnProgress);
  // ORB-537-6: 다시 읽기 실패는 진행 정보를 지우는 대신 progressReadFailed 로 알린다(그때만 '확인하지 못했어요')
  assert.equal(chatWith([live], null, new Error("못 읽었어요")).chat?.props.progressReadFailed, true);
  assert.equal(chatWith([live], null).chat?.props.progressReadFailed, false);
});

const agent = { id: "agent", name: "새 에이전트", role: "developer", projectId: "p", status: "active", holds: ["custom-x", "heartbeat-stuck"], autoPickup: false, autoStart: false, brain: "model", heartbeatSec: 60, version: 1, updatedAt: "" };
function agentPage(canManageLook: boolean, a: Record<string, unknown> = agent, runs: unknown[] = []) {
  return screen("pages/org.tsx", { "@/hooks/use-api": { useApi: () => ({ data: { agent: a, runs, canManageLook }, error: null, reload() {} }) } })("AgentPage", { id: "agent" });
}

test("ORB-375 에이전트 상세도 진행 중인 위임의 카드 단계와 모름을 구분한다", () => {
  const active = { ...agent, holds: [] };
  const message = (refs: object) => text(stripOf(agentPage(false, active, [{ kind: "delegate", id: "run", status: "running", refs }])));
  assert.match(message({ stage: "card" }), /결정 카드를 준비하고 있어요/);
  assert.match(message({}), /현재 단계를 확인하지 못했어요/);
});

test("ORB-430 organization and agent detail use the matching mini row", () => {
  const a = { ...agent, holds: [], reports: [] };
  const neighbor = { ...a, id: "neighbor", name: "다른 에이전트" };
  const runRecord = run({ status: "running", kind: "delegate", projectId: "p", refs: { stage: "check" } });
  const render = screen("pages/org.tsx", {
    "@/hooks/use-activity": { useActivity: () => ({ runs: [liveFixture], connected: false }) },
    "@/hooks/use-permit": { usePermit: () => ({ whyCreate: () => null, why: () => null }) },
    "@/hooks/use-api": { useApi: (path: string | null) => ({
      data: path === "/api/org" ? { roots: [a, neighbor] }
        : path?.startsWith("/api/agents/") ? { agent: a, runs: [runRecord], canManageLook: false }
        : { sessions: [], brains: [] }, error: null, reload() {},
    }) },
  });
  const cards = nodes(expand(render("OrgPage", { presetProject: "" }))).filter(n => n.type === "ListRow");
  assert.equal(cards[0]?.props.title.props.run, liveFixture);
  assert.equal(cards[0]?.props.title.props.variant, "mini");
  assert.equal(cards[1]?.props.title, neighbor.name);
  const detail = render("AgentPage", { id: a.id });
  assert.ok(nodes(stripOf(detail)).some(n => n.type === "RunLine" && n.props.run === liveFixture
    && n.props.variant === "mini" && n.props.connected === false));
});

test("RVB 열린 권한 요청은 접힘 밖에서 한 번에 열고, 닫힌 카드·과거 실행은 기록에 남긴다", () => {
  // ORB-512 R24: 가장 늦게 끝난 위임(run-open)은 접힘 밖, 이전 위임은 「지난 위임 기록」 접힘 안
  const permissions = [
    run({ id: "run-open", endedAt: "2026-12-03T12:30:00.000Z", status: "held", writeDenied: true, permissionRequestId: "open-card", permissionRequest: { id: "open-card", status: "open" } }),
    run({ id: "run-answered", endedAt: "2026-12-03T12:20:00.000Z", status: "failed", writeDenied: true, permissionRequestId: "answered-card", permissionRequest: { id: "answered-card", status: "answered", answer: "hold" } }),
    run({ id: "run-closed", endedAt: "2026-12-03T12:10:00.000Z", status: "held", writeDenied: true, permissionRequestId: null, permissionRequest: { id: "closed-card", status: "applied", answer: "reject", appliedAt: new Date().toISOString() } }),
  ];
  const tree = workPage({}, permissions)("WorkItemPage", { id: "w" });
  const panel = nodes(tree).find((n) => typeof n.type === "function" && n.type.name === "DelegateRuns");
  assert.ok(panel);
  const rendered = expand(panel);
  const folded = nodes(rendered).find((n) => n.type === "details" && n.props.id === "work-delegate-runs");
  assert.ok(folded && folded.props.open === undefined);
  const linksTo = (v: unknown, id: string) => nodes(v).filter((n) => n.type === "a" && n.props.href === `#/approvals/${id}`);
  for (const id of ["open-card", "answered-card"]) {
    assert.equal(linksTo(rendered, id).length, 1);
    assert.equal(linksTo(folded, id).length, 0);
  }
  assert.match(text(rendered), /답이 접수됐고 아직 적용 전이에요/);
  assert.equal(linksTo(folded, "closed-card").length, 1);
  const chips = (v: unknown, id: string) => nodes(v).filter((n) => n.type === "IdChip" && n.props.id === id).length;
  assert.equal(chips(folded, "run-open"), 0, "가장 늦게 끝난 위임이 접힘 안에 있다");
  assert.equal(chips(rendered, "run-open"), 1);
  for (const r of permissions.slice(1)) assert.ok(nodes(folded).some((n) => n.type === "IdChip" && n.props.id === r.id));
});

test("W-2·TEXT-3 에이전트 설정의 멈춤 사유는 모두 - 사람 말 + 줄 끝 원래 코드, 모르는 코드는 뜻을 지어내지 않는다", () => {
  const all = nodes(agentPage(false));
  const holdRow = (ns: typeof all) => ns.filter((n) => n.type === "KV").flatMap((n) => n.props.rows as unknown[]).find((r) => Array.isArray(r) && r[0] === "멈춤 사유") as [string, unknown];
  const row = holdRow(all);
  const cell = nodes(row[1]);
  assert.deepEqual(cell.filter((n) => n.type === "CodeHint").map((n) => n.props.code), ["custom-x", "heartbeat-stuck"]);
  assert.match(text(row[1]), /같은 일이 계속 끝나지 못해 멈췄어요/);
  assert.match(text(row[1]), /멈춤 사유를 확인하지 못했어요/);
  assert.doesNotMatch(text(row[1]), /heartbeat-stuck|custom-x/, "원래 코드가 문장 속에 들어갔다");
  const none = holdRow(nodes(agentPage(false, { ...agent, holds: [] })));
  assert.equal(none[1], "없음");
});

test("W-2 멈춤 상태 문장은 사유가 있는 속성과 실제로 푸는 길을 가리킨다 - 권한이 없으면 누구에게 부탁하는지", () => {
  const viewer = text(nodes(agentPage(false)).find((n) => n.type === "StatusStrip"));
  assert.match(viewer, /속성에서 사유를 보고/);
  assert.match(viewer, /이 프로젝트를 관리하는 사람에게 풀어 달라고 부탁해 주세요/);
  assert.doesNotMatch(viewer, /멈춤 풀기/, "권한 없는 사람에게 없는 버튼을 가리킨다");
  const managerTree = agentPage(true);
  const manager = text(nodes(managerTree).find((n) => n.type === "StatusStrip"));
  assert.match(manager, /속성에서 사유를 보고 '멈춤 풀기'를 누를 수 있어요/);
  // 가리킨 버튼이 실제로 머리에 있다
  const header = nodes(managerTree).find((n) => n.type === "PageHeader")!;
  assert.equal(nodes(header.props.actions).filter((n) => n.type === "ActionButton" && /멈춤 풀기/.test(text(n))).length, 2);
  // 전사 에이전트는 전체 owner 에게
  assert.match(text(nodes(agentPage(false, { ...agent, projectId: null })).find((n) => n.type === "StatusStrip")), /전체 owner에게 풀어 달라고 부탁해 주세요/);
});

test("W-6 조직도의 보고 관계는 중첩 목록으로 전해지고 줄 끝 버튼 이름에 에이전트 이름이 있다", () => {
  const roots = [{ id: "lead", name: "리드", role: "lead", status: "active", holds: [], projectId: "p", brain: "model", reports: [{ id: "dev", name: "개발", role: "developer", status: "paused", holds: [], projectId: "p", brain: "model", reports: [] }] }];
  const tree = expand(screen("pages/org.tsx", {
    "@/hooks/use-permit": { usePermit: () => ({ whyCreate: () => null, why: () => null }) },
    "@/hooks/use-api": { useApi: (path: string) => ({ data: path === "/api/org" ? { roots } : { brains: [] }, error: null }) },
  })("OrgPage", { presetProject: "" }));
  const all = nodes(tree);
  const group = all.find((n) => n.type === "ListGroup")!;
  // ListGroup 의 줄(li 하나)은 뿌리 하나씩, 보고하는 에이전트는 그 안의 중첩 목록
  const sub = nodes(group).find((n) => n.type === "ul" && n.props.role === "list")!;
  assert.ok(sub, "보고 관계 중첩 목록이 없다");
  assert.equal(sub.props["aria-label"], "리드에게 보고하는 에이전트");
  const items = sub.children.flat().filter((c) => (c as Node)?.type === "li") as Node[];
  assert.equal(items.length, 1);
  assert.equal(nodes(items[0]).find((n) => n.type === "ListRow")?.props.title, "개발");
  // 줄 끝 버튼 이름 = 에이전트 이름 + 행동
  const actions = all.filter((n) => n.type === "ListRow").map((n) => n.props.action as Node); // 줄 끝 버튼은 ListRow action 속성 안
  assert.deepEqual(actions.map((b) => [b.type, text(b)]), [["ActionButton", "리드 멈추기"], ["ActionButton", "개발 다시 시작"]]);
  assert.ok(nodes(actions[0]).some((n) => n.type === "span" && n.props.className === "sr-only" && text(n) === "리드 "), "이름은 화면 낭독기에만 더한다");
});

const project = { id: "p", name: "프로젝트", mode: "sm", repos: [{ rootCommit: "root", name: "shop-api", path: "/x" }], watchBranches: ["release"], execLocation: "local", allowUnattendedLocal: false };
function projectPage(decideWhy: string | null) {
  return nodes(screen("pages/projects.tsx", {
    "@/components/deploy": { DeployPanel: "DeployPanel", openDeployForm() {} },
    "@/hooks/use-permit": { usePermit: () => ({ why: (k: string) => (k === "decide" ? decideWhy : null), estop: {} }) },
    "@/hooks/use-api": { useApi: (p: string | null) => ({ data: p === null ? undefined : p.startsWith("/api/deploy") ? { targets: [] } : { project, agents: [], work: [], runs: [], approvals: [], members: [] }, error: null, reload() {} }) },
  })("ProjectPage", { id: "p" }));
}

test("W-7 프로젝트 상세의 빈 이슈 안내는 머리의 이슈 버튼이 있을 때만 그 버튼을 가리킨다", () => {
  const issues = (all: Node[]) => all.find((n) => n.type === "Section" && n.props.title === "이슈")!;
  const viewer = projectPage("결정 권한이 없어요");
  assert.equal(text(nodes(issues(viewer)).find((n) => n.type === "ListGroup")!.props.empty), "열린 이슈가 없어요.");
  assert.equal(nodes(viewer.find((n) => n.type === "PageHeader")!.props.actions).some((n) => n.type === "Button" && /이슈/.test(text(n))), false);
  const owner = projectPage(null);
  assert.match(text(nodes(issues(owner)).find((n) => n.type === "ListGroup")!.props.empty), /머리의 이슈 버튼으로 새 일을 만들 수 있어요/);
  assert.equal(nodes(owner.find((n) => n.type === "PageHeader")!.props.actions).some((n) => n.type === "Button" && /이슈/.test(text(n))), true);
});

test("W-9 저장소 줄 링크 글은 확인되지 않은 branch 이름 없이 '변경 보기'", () => {
  const link = projectPage(null).find((n) => n.type === "a" && n.props.href === "#/projects/p/repos/root")!;
  assert.ok(link);
  assert.match(text(link), /변경 보기/);
  assert.doesNotMatch(text(link), /release|branch 의/);
});

test("W-8 양식 진행 문구의 조사는 josa 로 - '추가를'·'장소 저장을'·'만들기(꺼짐)을'", () => {
  const form = ui("components/spec-form.tsx");
  assert.match(form, /\{submitLabel\}\{josa\(submitLabel, "을", "를"\)\} 진행하는 중이에요…/);
  assert.doesNotMatch(form, /\{submitLabel\}을/);
  const line = (label: string) => `${label}${plain.josa(label, "을", "를")} 진행하는 중이에요…`;
  assert.equal(line("추가"), "추가를 진행하는 중이에요…");
  assert.equal(line("요청 받기"), "요청 받기를 진행하는 중이에요…");
  assert.equal(line("장소 저장"), "장소 저장을 진행하는 중이에요…");
  assert.equal(line("만들기(꺼짐)"), "만들기(꺼짐)을 진행하는 중이에요…");
});

test("ORB-436 D8-2 이슈 화면: 같은 변경의 더 새 검사 기록을 위임 때 검사와 같이 보여요 - 통과 뒤 실패도, 실패 뒤 통과도, 다른 변경의 기록은 아니에요", () => {
  const head = "a".repeat(40), base = "b".repeat(40), tree = "c".repeat(40);
  let checkState = "FAILED";
  let self: Record<string, unknown> | null = { state: "PASS", receiptId: "recheck", counts: "테스트 6개 중 통과 6 · 실패 0 · 건너뜀 0" };
  let matchedHead = head;
  const render = workPage({}, [], {
    "@/hooks/use-api": { useApi: (path: string | null) => {
      const record = run({ status: "succeeded", outcome: "candidate", kind: "delegate", startedAt: liveFixture.startedAt, endedAt: "2026-11-24T08:04:50.000Z",
        refs: { repoRoot: base, commit: head, base, tree, checkState, receiptIds: ["check"] } });
      const data = path?.endsWith("/runs") ? { runs: [record], startCards: [], queue: [] }
        : path?.includes("/provenance?") ? { available: true, head: matchedHead, base, tree, self, ai: null }
        : path?.includes("/changes?") ? { totals: { files: 2 } }
        : { ...work, status: "in_review" };
      return { data, error: null, reload() {} };
    } },
  });
  const facts = () => {
    const receipt = fnNamed(nodes(render("WorkItemPage", { id: "w" })), "CandidateReceipt")[0]!;
    return text((receipt.type as (props: unknown) => unknown)(receipt.props));
  };
  // 위임 때 실패, 그 뒤 같은 변경을 다시 검사해 통과
  assert.match(facts(), /위임 때 검사 실패.*위임 뒤 다시 검사 ✓ 통과/);
  // 위임 때 통과, 그 뒤 다시 검사해 실패 - 반대쪽도 그대로 말해요
  checkState = "PASS"; self = { state: "FAILED", receiptId: "recheck", counts: null };
  assert.match(facts(), /위임 때 검사 통과.*위임 뒤 다시 검사 ✕ 실패/);
  // 지금 판정이 위임 때 그 기록이면 더 말하지 않아요
  self = { state: "PASS", receiptId: "check", counts: "테스트 6개 중 통과 6 · 실패 0 · 건너뜀 0" };
  assert.match(facts(), /검사 6\/6 통과/);
  assert.doesNotMatch(facts(), /위임 뒤|위임 때/);
  // 기록이 없거나(null) 다른 변경이면 새 기록을 말하지 않아요
  self = { state: "NOT_RUN", receiptId: null, counts: null };
  assert.doesNotMatch(facts(), /위임 뒤/);
  self = { state: "PASS", receiptId: "recheck", counts: null };
  matchedHead = "d".repeat(40);
  assert.doesNotMatch(facts(), /위임 뒤/);
  assert.match(facts(), /위임 때 검사 통과/);
});
