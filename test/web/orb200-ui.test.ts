// ORB-200 화면 - 권한 넓히기 승인 요청의 이름표와 근거 run 표시. 근거 run 은 id 와 실행 목록 링크만(run 상세 화면은 없다), 두뇌 글·권장은 그리지 않는다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as clarify from "../../ui/src/lib/clarify.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as runFilter from "../../ui/src/lib/run-filter.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import { RUN_ID_RE, type RunFocus, parseHash, runFocusOf } from "../../ui/src/lib/route.ts";

const uiDir = fileURLToPath(new URL("../../ui/src/", import.meta.url));
const ui = (p: string) => readFileSync(join(uiDir, p), "utf8").replaceAll("\r\n", "\n");

test("ORB-200-ui 승인 요청 종류 이름 - brain-permission 은 '권한 넓히기'", () => {
  assert.equal(labels.approvalKindText("brain-permission"), "권한 넓히기");
});

test("ORB-200-ui 근거가 된 실행 - 서버 payload 의 run id 만(모양 검사·10개 상한), 실행 목록 링크, 본문·모델 글을 따로 그리지 않는다", () => {
  const s = ui("pages/approvals.tsx");
  const fn = s.slice(s.indexOf("function EvidenceRuns"), s.indexOf("\n}\n", s.indexOf("function EvidenceRuns")));
  assert.ok(fn.length > 0, "근거가 된 실행 묶음이 없다");
  assert.match(fn, /aria-label="근거가 된 실행"/);
  assert.match(s, /\{\(a\.kind === "brain-permission" \|\| a\.kind === "skill-activate"\) && <EvidenceRuns a=\{a\} \/>\}/);
  assert.match(fn, /a\.kind === "brain-permission" \? \[p\.evidenceRunId\] : Array\.isArray\(p\.evidenceRunIds\)/);
  assert.match(fn, /RUN_ID_RE\.test\(x\)/);
  assert.equal(String(RUN_ID_RE), String(/^run-[A-Za-z0-9-]{1,80}$/));
  assert.match(fn, /\.slice\(0, 10\)/);
  assert.match(fn, /href=\{`#\/runs\?run=\$\{enc\(id\)\}`\}/);
  assert.doesNotMatch(fn, /a\.body|dangerouslySetInnerHTML|recommend/);
});

// ── R1(Codex MINOR): 근거 run 링크(#/runs?run=<id>)가 실제로 그 run 을 보여 준다 ──

type VNode = { type: unknown; props: Record<string, unknown>; children: unknown[] };
function expand(n: unknown): unknown {
  if (Array.isArray(n)) return n.map(expand);
  if (n === null || typeof n !== "object") return n;
  const v = n as VNode;
  if (typeof v.type === "function") return expand((v.type as (p: unknown) => unknown)({ ...v.props, children: v.children }));
  const slots = v.type === "ListRow" ? [v.props.title, v.props.meta, v.props.badges, v.props.time, v.props.action] : v.type === "EmptyState" || v.type === "Section" ? [v.props.action] : [];
  return { ...v, children: [...v.children, ...slots].map(expand) };
}
function flat(n: unknown, out: VNode[] = []): VNode[] {
  if (Array.isArray(n)) for (const x of n) flat(x, out);
  else if (n !== null && typeof n === "object") { out.push(n as VNode); for (const c of (n as VNode).children) flat(c, out); }
  return out;
}
function text(n: unknown): string {
  if (n === null || n === undefined || typeof n === "boolean") return "";
  if (Array.isArray(n)) return n.map(text).join("");
  if (typeof n === "object") return text((n as VNode).children);
  return String(n);
}
/** 실제 runs.tsx 를 vm 에서 그린다 - useApi 는 부른 길을 적고 미리 준 응답을 돌려준다. */
function runsScreen(focus: RunFocus, responses: Record<string, { data?: unknown; error?: Error; readOrder?: number }>, get?: (p: string) => Promise<unknown>, project = "", nextReadOrder = () => 0, deferUpdates = false, live?: {
  runChangeStore: { get: () => { id: string | null; projectId?: string | null; order: number } | null; subscribe: (listener: () => void) => () => void };
  reload: (path: string | null) => void;
}) {
  const calls: (string | null)[] = [];
  const hooks: unknown[] = [];
  const updates: (() => void)[] = [];
  let cursor = 0;
  const module = { exports: {} as Record<string, (p: unknown) => unknown> };
  const common = ui("components/common.tsx");
  const emptySource = common.slice(common.indexOf("export function EmptyState("), common.indexOf("/** 먼저 할 일 버튼들"));
  const jsx = (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children });
  const emptyState = runInNewContext(transformSync(`${emptySource.replace("export ", "")}\nEmptyState;`, {
    loader: "tsx", jsx: "transform", jsxFactory: "jsx",
  }).code, { jsx, Button: "Button" }) as (props: unknown) => unknown;
  runInNewContext(transformSync(ui("pages/runs.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx,
    require(name: string) {
      if (name === "@/hooks/use-activity") return { useActivity: () => ({ runs: [], connected: false }) };
      if (name === "@/hooks/use-api") return { nextReadOrder, useApi: (p: string | null) => { if (p !== null) calls.push(p); /* null 은 요청하지 않음(use-api) */ const r = p === null ? {} : responses[p] ?? {}; return { data: r.data, error: r.error ?? null, readOrder: r.readOrder, loading: false, reload: () => live?.reload(p) }; } };
      if (name === "@/lib/api") return { enc: encodeURIComponent, get };
      // ORB-294: 빈 실행 기록은 에이전트 유무로 길을 고른다 - 일하는 에이전트가 있으면 두뇌 목록을 읽지 않는다
      if (name === "@/hooks/use-directory") return { useDir: () => ({ ready: true, agents: [{ status: "active" }], projects: [{ id: "p&x", name: "프로젝트" }] }) };
      if (name === "@/hooks/use-permit") return { usePermit: () => ({ whyCreate: () => null, estop: { now: undefined, canLift: false } }) };
      if (name === "@/lib/empty") return { ...empty, runsEmpty: () => ({ title: "실행 기록이 없어요", hint: "", action: { label: "하트비트로", href: "#/heartbeat" } }) }; // 실행 기록 빈 상태 고르기는 진짜(ORB-312)
      if (name === "@/lib/clarify") return clarify;
      if (name === "@/lib/run-text") return runText; // ORB-255 - 실행 줄 글·종류 이름(진짜 모듈)
      if (name === "@/lib/run-filter") return runFilter; // ORB-297 - 거르기 주소(진짜 모듈)
      if (name === "react") return {
        useState: (v: unknown) => {
          const at = cursor++;
          if (!(at in hooks)) hooks[at] = typeof v === "function" ? v() : v;
          return [hooks[at], (next: unknown) => {
            const apply = () => { hooks[at] = typeof next === "function" ? next(hooks[at]) : next; };
            if (deferUpdates) updates.push(apply);
            else apply();
          }];
        },
        useRef: (v: unknown) => {
          const at = cursor++;
          if (!(at in hooks)) hooks[at] = { current: v };
          return hooks[at];
        },
        useEffect: (effect: () => unknown) => {
          const at = cursor++;
          if (!(at in hooks)) hooks[at] = effect();
        },
        useEffectEvent: (fn: () => void) => {
          const at = cursor++;
          hooks[at] = fn;
          return () => (hooks[at] as () => void)();
        },
      };
      if (name === "@/lib/store") return { sessionChangeStore: { get: () => null }, runChangeStore: live?.runChangeStore ?? { get: () => null, subscribe: () => () => {} } };
      if (name === "@/lib/utils") return { cn: (...xs: unknown[]) => xs.filter(Boolean).join(" ") };
      if (name === "@/lib/format") return { usd: String, num: String };
      if (name === "@/lib/labels") return { COST_STATUS: {}, RUN_KIND: {} };
      if (name === "@/components/common") return new Proxy({ EmptyState: emptyState }, { get: (target, key) => key === "EmptyState" ? target.EmptyState : String(key) });
      return new Proxy({}, { get: (_, key) => String(key) });
    },
  });
  return () => {
    cursor = 0;
    for (const apply of updates.splice(0)) apply();
    const tree = expand(module.exports.RunsPage!({ focus, project }));
    return { calls, tree, nodes: flat(tree), text: text(tree) };
  };
}
const renderRuns = (focus: RunFocus, responses: Parameters<typeof runsScreen>[1]) => runsScreen(focus, responses)();
// 목록은 기본 거르기(관측 정기 읽기 숨김, ORB-297)로 읽는다 - 가리킨 실행은 그 거르기와 상관없이 따로 읽는다.
const LIST_PATH = runFilter.runsQuery(runFilter.DEFAULT_RUN_FILTER);
const LIST = { [LIST_PATH]: { data: { runs: [] } } };
// 거른 목록이 비면 거르지 않은 전체가 있는지 한 번 더 본다(ORB-312 1) - 처음 빈 상태인지 거르기 안내인지 고르려고.
const ANY_PATH = "/api/runs?limit=1";
const oldRun = { id: "run-old-1", kind: "delegate", status: "held", summary: "근거", error: null, outcome: "no-change", costUsd: null, costStatus: "none", refs: {}, startedAt: "2026-10-01T00:00:00Z", agentId: null, brain: "ro", usage: null };

test("ORB-395: more uses the same filters, retries its cursor, and finishes only at null", async () => {
  const projectId = "p&x";
  const filter = { ...runFilter.DEFAULT_RUN_FILTER, projectId };
  const first = { ...oldRun, id: "run-first" };
  const second = { ...oldRun, id: "run-second" };
  const calls: string[] = [];
  let resolvePage!: (data: unknown) => void;
  let rejectPage!: (error: Error) => void;
  const responses = {
    [runFilter.runsQuery(filter)]: { data: { runs: [first], nextCursor: "first page/cursor" }, readOrder: 1 },
    [runFilter.runsQuery({ ...filter, problemsOnly: true })]: { data: { runs: [first], nextCursor: null }, readOrder: 5 },
  };
  const render = runsScreen({ asked: false, id: null }, responses, (path) => {
    calls.push(path);
    return new Promise((resolve, reject) => { resolvePage = resolve; rejectPage = reject; });
  }, projectId, () => calls.length + 2);
  const button = (name: string) => render().nodes.find((n) => ["Button", "button"].includes(String(n.type)) && text(n) === name);
  const click = (name: string) => (button(name)!.props.onClick as () => void)();
  const settle = () => new Promise((done) => setImmediate(done));
  const ids = () => render().nodes.filter((n) => n.type === "IdChip").map((n) => n.props.id);
  assert.doesNotMatch(render().text, /전체를 읽었어요/);
  const more = button("더 보기");
  assert.ok(more);
  (more.props.onClick as () => void)();
  (more.props.onClick as () => void)();
  assert.equal(calls.length, 1);
  const query = new URL(calls[0]!, "http://localhost").searchParams;
  assert.deepEqual(Object.fromEntries(query), { limit: "100", hide: "observe-read", projectId, before: "first page/cursor" });
  rejectPage(new Error("fixture"));
  await settle();
  assert.match(render().text, /이어 읽지 못했어요/);
  assert.deepEqual(ids(), [first.id]);
  click("더 보기");
  assert.equal(calls[1], calls[0]);
  const newer = { ...first, id: "run-newer", startedAt: "2026-10-02T00:00:00Z" };
  const finished = { ...first, status: "failed", summary: "첫 쪽에서 확인한 새 상태" };
  responses[runFilter.runsQuery(filter)] = { data: { runs: [newer, finished], nextCursor: "new first" }, readOrder: 4 };
  assert.deepEqual(ids(), [newer.id, first.id]);
  assert.match(render().text, /첫 쪽에서 확인한 새 상태/);
  resolvePage({ runs: [second, first], nextCursor: "next" });
  await settle();
  assert.deepEqual(ids(), [newer.id, first.id, second.id]);
  assert.match(render().text, /첫 쪽에서 확인한 새 상태/);
  assert.doesNotMatch(render().text, /전체를 읽었어요/);
  click("더 보기");
  assert.equal(new URL(calls[2]!, "http://localhost").searchParams.get("before"), "next");
  resolvePage({ runs: [], nextCursor: null });
  await settle();
  assert.deepEqual(ids(), [newer.id, first.id, second.id]);
  assert.match(render().text, /전체를 읽었어요/);
  assert.equal(button("더 보기"), undefined);
  click("문제만");
  click("전체 결과");
  assert.deepEqual(ids(), [newer.id, first.id]);
  click("더 보기");
  click("문제만");
  resolvePage({ runs: [{ ...oldRun, id: "run-too-late" }], nextCursor: null });
  await settle();
  assert.deepEqual(ids(), [first.id]);
  assert.match(render().text, /전체를 읽었어요/);
  assert.ok(render().calls.includes(runFilter.runsQuery({ ...filter, problemsOnly: true })));
  assert.equal(button("더 보기"), undefined);
});

test("RVE-3 첫 쪽에서 밀려난 실행도 최신 상태 하나를 유지하고 양쪽 응답의 읽기 순서를 지켜요", async () => {
  const first = { ...oldRun, id: "run-first", status: "running", endedAt: null as string | null, summary: "실행 중 옛 자료" };
  const newer = { ...first, id: "run-newer", summary: "다음 실행", startedAt: "2026-10-02T00:00:00Z" };
  const latest = { ...newer, id: "run-latest", summary: "마지막 실행", startedAt: "2026-10-03T00:00:00Z" };
  const failed = { ...first, status: "failed", endedAt: "2026-10-02T00:00:00Z", summary: "확인된 실패" };
  let order = 1;
  const responses = { [LIST_PATH]: { data: { runs: [first], nextCursor: "one" as string | null }, readOrder: order } };
  const showFirst = (runs: typeof first[], readOrder: number) => {
    responses[LIST_PATH] = { data: { runs, nextCursor: "moving" }, readOrder };
  };
  let resolvePage!: (data: unknown) => void;
  const render = runsScreen({ asked: false, id: null }, responses, () => new Promise((resolve) => { resolvePage = resolve; }), "", () => ++order);
  const more = () => (render().nodes.find((n) => ["Button", "button"].includes(String(n.type)) && text(n) === "더 보기")!.props.onClick as () => void)();
  const settle = () => new Promise((done) => setImmediate(done));
  const ids = () => render().nodes.filter((n) => n.type === "IdChip").map((n) => n.props.id);
  more();
  showFirst([newer, failed], ++order);
  assert.match(render().text, /확인된 실패/);
  showFirst([latest], ++order);
  assert.deepEqual(ids(), [latest.id, newer.id, first.id]);
  assert.match(render().text, /확인된 실패/);
  resolvePage({ runs: [first], nextCursor: "two" });
  await settle();
  assert.match(render().text, /확인된 실패/);
  more();
  const olderRead = order - 1;
  resolvePage({ runs: [{ ...newer, summary: "이어 읽기에서 갱신한 자료" }], nextCursor: null });
  await settle();
  showFirst([{ ...newer, summary: "늦게 도착한 옛 첫 쪽" }], olderRead);
  assert.match(render().text, /이어 읽기에서 갱신한 자료/);
  assert.doesNotMatch(render().text, /늦게 도착한 옛 첫 쪽/);
  assert.equal(ids().filter((id) => id === newer.id).length, 1);
  assert.match(render().text, /전체를 읽었어요/);
  showFirst([first], ++order);
  assert.match(render().text, /확인된 실패/, "이미 완료한 실행이 실행 중으로 되돌아갔어요");
  assert.doesNotMatch(render().text, /실행 중 옛 자료/);
});

test("RVF 실행 응답 모양이 틀리면 렌더 뒤에도 기존 행과 같은 커서의 재시도를 남겨요", async () => {
  const first = { ...oldRun, id: "run-first" };
  const older = { ...oldRun, id: "run-older" };
  const calls: string[] = [];
  let resolvePage!: (data: unknown) => void;
  const render = runsScreen({ asked: false, id: null }, { [LIST_PATH]: { data: { runs: [first], nextCursor: first.id } } }, (path) => {
    calls.push(path);
    return new Promise((resolve) => { resolvePage = resolve; });
  }, "", () => calls.length + 1, true);
  const clickMore = () => (render().nodes.find((n) => n.type === "Button" && text(n) === "더 보기")!.props.onClick as () => void)();
  const ids = () => render().nodes.filter((n) => n.type === "IdChip").map((n) => n.props.id);
  const settle = () => new Promise((done) => setImmediate(done));
  for (const malformed of [{ nextCursor: null }, null, { runs: null, nextCursor: null }, { runs: [null], nextCursor: null },
    { runs: [{ ...older, refs: null }], nextCursor: null }, { runs: [{ ...older, costUsd: "7" }], nextCursor: null },
    { runs: [{ ...older, usage: {} }], nextCursor: null }, { runs: [], nextCursor: 12 }, { runs: [older] }]) {
    clickMore();
    resolvePage(malformed);
    await settle();
    assert.doesNotThrow(() => render());
    assert.match(render().text, /이어 읽지 못했어요/);
    assert.doesNotMatch(render().text, /전체를 읽었어요/);
    assert.deepEqual(ids(), [first.id]);
  }
  clickMore();
  assert.ok(calls.every((call) => new URL(call, "http://localhost").searchParams.get("before") === first.id));
  resolvePage({ runs: [older], nextCursor: null });
  await settle();
  assert.deepEqual(ids(), [first.id, older.id]);
  assert.match(render().text, /전체를 읽었어요/);
});

test("FX8 오래된 실행이 늦게 실패하면 거른 목록을 처음부터 다시 읽을 수 있어요", async () => {
  const first = { ...oldRun, id: "run-first", startedAt: "2026-10-03T00:00:00Z" };
  const older = { ...oldRun, id: "run-older", startedAt: "2026-10-02T00:00:00Z" };
  const late = { ...oldRun, id: "run-late", status: "running" };
  const filter = { ...runFilter.DEFAULT_RUN_FILTER, problemsOnly: true };
  const path = runFilter.runsQuery(filter);
  const continuation = runFilter.runsQuery(filter, first.id);
  let order = 1;
  const responses = {
    [LIST_PATH]: { data: { runs: [first, older, late], nextCursor: null as string | null }, readOrder: order },
    [path]: { data: { runs: [first], nextCursor: first.id }, readOrder: order },
  };
  let change: { id: string; order: number } | null = null;
  let notify = () => {};
  const restored: (string | null)[] = [];
  const fetched: string[] = [];
  let nextRows = [older];
  const render = runsScreen({ asked: false, id: null }, responses, async (url) => {
    fetched.push(url);
    return { runs: nextRows, nextCursor: null };
  }, "", () => ++order, false, {
    runChangeStore: { get: () => change, subscribe: (listener) => { notify = listener; return () => {}; } },
    reload: (url) => { restored.push(url); },
  });
  const button = (name: string) => render().nodes.find((n) => ["Button", "button"].includes(String(n.type)) && text(n) === name);
  const click = (name: string) => (button(name)!.props.onClick as () => void)();
  const ids = () => render().nodes.filter((n) => n.type === "IdChip").map((n) => n.props.id);
  const signal = (id: string) => { change = { id, order: ++order }; notify(); };
  const settle = () => new Promise((done) => setImmediate(done));

  assert.deepEqual(ids(), [first.id, older.id, late.id]);
  click("문제만");
  click("더 보기");
  await settle();
  assert.deepEqual(ids(), [first.id, older.id]);
  assert.match(render().text, /전체를 읽었어요/);
  signal(first.id);
  assert.match(render().text, /전체를 읽었어요/, "첫 쪽에 이미 있는 실행은 여기서 다시 확인할 수 있어요");

  nextRows = [older, { ...late, status: "failed" }];
  signal(late.id);
  assert.doesNotMatch(render().text, /전체를 읽었어요/);
  signal(first.id);
  responses[path] = { data: { runs: [first], nextCursor: first.id }, readOrder: ++order };
  assert.deepEqual(ids(), [first.id, older.id]);
  assert.doesNotMatch(render().text, /전체를 읽었어요/, "첫 쪽이 같아도 아래쪽을 확인해야 해요");
  click("처음부터 다시 읽기");
  assert.deepEqual(restored, [path]);
  click("더 보기");
  await settle();
  assert.deepEqual(fetched, [continuation, continuation]);
  assert.deepEqual(ids(), [first.id, older.id, late.id]);
  assert.match(render().text, /전체를 읽었어요/);
});

test("FX9 첫 쪽을 새로 읽으면 거기서 확인한 변경 신호만 풀어요", async () => {
  const first = { ...oldRun, id: "run-first" };
  const older = { ...oldRun, id: "run-older" };
  const failed = { ...oldRun, id: "run-new-failure", status: "failed", summary: "새 실패" };
  const newer = { ...failed, id: "run-newer-failure" };
  const path = runFilter.runsQuery({ ...runFilter.DEFAULT_RUN_FILTER, problemsOnly: true });
  let order = 1;
  const responses = {
    [LIST_PATH]: { data: { runs: [first], nextCursor: first.id }, readOrder: order },
    [path]: { data: { runs: [first], nextCursor: first.id }, readOrder: order },
  };
  let change: { id: string | null; order: number } | null = null;
  let notify = () => {};
  const render = runsScreen({ asked: false, id: null }, responses,
    async () => ({ runs: [older], nextCursor: null }), "", () => ++order, true, {
      runChangeStore: { get: () => change, subscribe: (listener) => { notify = listener; return () => {}; } },
      reload: () => {},
    });
  const button = (name: string) => render().nodes.find((n) => ["Button", "button"].includes(String(n.type)) && text(n) === name);
  const click = (name: string) => (button(name)!.props.onClick as () => void)();
  const signal = (id: string | null) => { change = { id, order: ++order }; notify(); };
  const showFirst = (runs: typeof first[], readOrder = ++order) => {
    responses[path] = { data: { runs, nextCursor: first.id }, readOrder };
  };

  click("문제만");
  click("더 보기");
  await new Promise((done) => setImmediate(done));
  assert.match(render().text, /전체를 읽었어요/);

  const olderRead = ++order;
  signal(failed.id);
  showFirst([failed, first], olderRead);
  assert.ok(button("처음부터 다시 읽기"), "the first request started before the signal");
  showFirst([failed, first]);
  const fresh = render();
  assert.equal(fresh.nodes.find((n) => n.type === "IdChip")?.props.id, failed.id);
  assert.match(fresh.text, /전체를 읽었어요/);
  assert.equal(button("처음부터 다시 읽기"), undefined);

  signal(null);
  signal(newer.id);
  showFirst([newer, failed, first]);
  assert.ok(button("처음부터 다시 읽기"), "the signal without an ID is still outstanding");
  assert.doesNotMatch(render().text, /전체를 읽었어요/);
});

test("FX10-Runs 첫 쪽과 이어 읽은 쪽에 맞춰 프로젝트별 실행 신호를 처리해요", async (t) => {
  const project = "p&x";
  const first = { ...oldRun, id: "run-first", projectId: project };
  const older = { ...oldRun, id: "run-older", projectId: project };
  const filter = { ...runFilter.DEFAULT_RUN_FILTER, projectId: project, problemsOnly: true };
  const path = runFilter.runsQuery(filter);
  for (const [name, signalProject, loaded, reread] of [
    ["첫 쪽에서 다른 프로젝트", "other", false, false],
    ["첫 쪽에서 같은 프로젝트", project, false, false],
    ["이어 읽은 뒤 다른 프로젝트", "other", true, false],
    ["이어 읽은 뒤 같은 프로젝트", project, true, true],
    ["이어 읽은 뒤 프로젝트 모름", null, true, true],
  ] as const) await t.test(name, async () => {
    let order = 1;
    const firstPage = () => ({ data: { runs: [first], nextCursor: first.id }, readOrder: order });
    const responses = {
      [runFilter.runsQuery({ ...filter, problemsOnly: false })]: firstPage(),
      [path]: firstPage(),
    };
    let change: { id: string; projectId: string | null; order: number } | null = null;
    let notify = () => {};
    const fetched: string[] = [];
    const render = runsScreen({ asked: false, id: null }, responses, async (url) => {
      fetched.push(url);
      return { runs: [older], nextCursor: null };
    }, project, () => ++order, false, {
      runChangeStore: { get: () => change, subscribe: (listener) => { notify = listener; return () => {}; } },
      reload: () => {},
    });
    const button = (label: string) => render().nodes.find((n) => ["Button", "button"].includes(String(n.type)) && text(n) === label);
    const click = (label: string) => {
      const action = button(label);
      assert.ok(action, `${label} 버튼이 보여야 해요`);
      (action.props.onClick as () => void)();
    };
    const readMore = async () => {
      click("더 보기");
      await new Promise((done) => setImmediate(done));
      assert.deepEqual(fetched, [runFilter.runsQuery(filter, first.id)]);
    };
    click("문제만");
    assert.ok(button("더 보기"));
    if (loaded) {
      await readMore();
      assert.match(render().text, /전체를 읽었어요/);
    }

    change = { id: "run-changed", projectId: signalProject, order: ++order };
    notify();
    order++;
    responses[path] = firstPage();

    if (!loaded) await readMore();
    assert.equal(Boolean(button("처음부터 다시 읽기")), reread);
    assert.equal(/전체를 읽었어요/.test(render().text), !reread);
  });
});

test("FX11-Runs 첫 더 보기 응답을 기다릴 때 같은 프로젝트의 신호를 남겨요", async () => {
  const project = "p&x";
  const first = { ...oldRun, id: "run-first", projectId: project };
  const older = { ...oldRun, id: "run-older", projectId: project };
  const filter = { ...runFilter.DEFAULT_RUN_FILTER, projectId: project, problemsOnly: true };
  const path = runFilter.runsQuery(filter);
  const firstPage = { runs: [first], nextCursor: first.id };
  const responses = {
    [runFilter.runsQuery({ ...filter, problemsOnly: false })]: { data: firstPage, readOrder: 1 },
    [path]: { data: firstPage, readOrder: 1 },
  };
  let order = 1;
  let change: { id: string; projectId: string; order: number } | null = null;
  let notify = () => {};
  let resolvePage!: (data: unknown) => void;
  const render = runsScreen({ asked: false, id: null }, responses, (url) => {
    assert.equal(url, runFilter.runsQuery(filter, first.id));
    return new Promise((resolve) => { resolvePage = resolve; });
  }, project, () => ++order, true, {
    runChangeStore: { get: () => change, subscribe: (listener) => { notify = listener; return () => {}; } },
    reload: () => {},
  });
  const button = (label: string) => render().nodes.find((n) => ["Button", "button"].includes(String(n.type)) && text(n) === label);
  (button("문제만")!.props.onClick as () => void)();
  (button("더 보기")!.props.onClick as () => void)();
  change = { id: "run-late-failure", projectId: project, order: ++order };
  notify();
  resolvePage({ runs: [older], nextCursor: null });
  await new Promise((done) => setImmediate(done));
  responses[path] = { data: { ...firstPage }, readOrder: ++order };
  assert.ok(button("처음부터 다시 읽기"));
  assert.doesNotMatch(render().text, /전체를 읽었어요/);
});

test("RVF 새 첫 쪽이 이미 본 기록과 겹치지 않으면 새 경계부터 사이 기록을 읽어요", async () => {
  const run = (id: string) => ({ ...oldRun, id });
  const first = run("run-first"), older = run("run-older"), latest = run("run-latest"), middle = run("run-middle");
  const responses = { [LIST_PATH]: { data: { runs: [first], nextCursor: first.id as string | null }, readOrder: 1 } };
  const calls: string[] = [];
  let resolvePage!: (data: unknown) => void;
  const render = runsScreen({ asked: false, id: null }, responses, (path) => {
    calls.push(path);
    return new Promise((resolve) => { resolvePage = resolve; });
  }, "", () => calls.length + 2);
  const clickMore = () => (render().nodes.find((n) => n.type === "Button" && text(n) === "더 보기")!.props.onClick as () => void)();
  const ids = () => render().nodes.filter((n) => n.type === "IdChip").map((n) => n.props.id);
  const settle = () => new Promise((done) => setImmediate(done));
  const lastCursor = () => new URL(calls.at(-1)!, "http://localhost").searchParams.get("before");

  clickMore();
  resolvePage({ runs: [older], nextCursor: null });
  await settle();
  assert.match(render().text, /전체를 읽었어요/);
  responses[LIST_PATH] = { data: { runs: [latest], nextCursor: latest.id }, readOrder: 3 };
  assert.deepEqual(ids(), [latest.id, first.id, older.id]);
  assert.doesNotMatch(render().text, /전체를 읽었어요/);
  clickMore();
  assert.equal(lastCursor(), latest.id);
  resolvePage({ runs: [middle, first], nextCursor: first.id });
  await settle();
  assert.deepEqual(ids(), [latest.id, middle.id, first.id, older.id]);
  clickMore();
  assert.equal(lastCursor(), first.id);
  resolvePage({ runs: [older], nextCursor: null });
  await settle();
  assert.match(render().text, /전체를 읽었어요/);
});

test("RVF 사이 구간을 발견하기 전에 시작한 더 보기의 완료는 새 경계를 지우지 않아요", async () => {
  const first = { ...oldRun, id: "run-first" }, latest = { ...oldRun, id: "run-latest" };
  const responses = { [LIST_PATH]: { data: { runs: [first], nextCursor: first.id }, readOrder: 1 } };
  const calls: string[] = [];
  let resolvePage!: (data: unknown) => void;
  const render = runsScreen({ asked: false, id: null }, responses, (path) => {
    calls.push(path);
    return new Promise((resolve) => { resolvePage = resolve; });
  }, "", () => calls.length + 2);
  const clickMore = () => (render().nodes.find((n) => n.type === "Button" && text(n) === "더 보기")!.props.onClick as () => void)();
  clickMore();
  responses[LIST_PATH] = { data: { runs: [latest], nextCursor: latest.id }, readOrder: 3 };
  render();
  resolvePage({ runs: [oldRun], nextCursor: null });
  await new Promise((done) => setImmediate(done));
  assert.doesNotMatch(render().text, /전체를 읽었어요/);
  clickMore();
  assert.equal(new URL(calls.at(-1)!, "http://localhost").searchParams.get("before"), latest.id);
  resolvePage({ runs: [first, oldRun], nextCursor: null });
  await new Promise((done) => setImmediate(done));
  assert.match(render().text, /전체를 읽었어요/);
});

test("ORB-200-R1 해시 길 - #/runs?run=<id> 를 실행 화면 길로 읽고 run 을 넘긴다(모양이 틀리면 id 없음) · App 이 RunsPage 에 넘긴다", () => {
  const r = parseHash("#/runs?run=run-old-1");
  assert.equal(r.name, "runs");
  assert.deepEqual(runFocusOf(r.query), { asked: true, id: "run-old-1" });
  assert.deepEqual(runFocusOf(parseHash("#/runs?run=..%2Fapprovals").query), { asked: true, id: null });
  assert.deepEqual(runFocusOf(parseHash("#/runs?run=").query), { asked: true, id: null });
  assert.deepEqual(runFocusOf(parseHash("#/runs").query), { asked: false, id: null });
  assert.match(ui("app.tsx"), /case "runs":\s*\n\s*return <RunsPage key=\{r\.query\.get\("project"\) \?\? ""\} focus=\{runFocusOf\(r\.query\)\} project=\{r\.query\.get\("project"\) \?\? ""\} \/>;/);
});

test("ORB-200-R1 실행 화면 - run 이 있으면 /api/runs/<id> 로 그 run 하나를 따로 읽어 목록 맨 위 '가리킨 실행'에 그린다(최근 100건 밖이어도)", () => {
  const out = renderRuns({ asked: true, id: "run-old-1" }, { ...LIST, "/api/runs/run-old-1": { data: { run: oldRun } } });
  assert.deepEqual(out.calls, [LIST_PATH, ANY_PATH, "/api/runs/run-old-1"]);
  const sections = out.nodes.filter((n) => n.type === "Section").map((n) => n.props.title);
  assert.deepEqual(sections, ["가리킨 실행", "최근 0건"], "가리킨 실행이 맨 위가 아니다");
  const focused = out.nodes.find((n) => n.type === "Section" && n.props.title === "가리킨 실행")!;
  assert.ok(flat(focused).some((n) => n.type === "IdChip" && n.props.id === "run-old-1"), "가리킨 run 을 그리지 않았다");
});

test("ORB-200-R1 실행 화면 - 못 읽으면(404·권한 없음) '그 실행을 찾지 못했어요', 조용한 빈 화면이 아니다", () => {
  const out = renderRuns({ asked: true, id: "run-gone-1" }, { ...LIST, "/api/runs/run-gone-1": { error: new Error("없음") } });
  assert.match(out.text, /그 실행을 찾지 못했어요/);
  assert.equal(out.nodes.some((n) => n.type === "Section" && n.props.title === "가리킨 실행"), false);
});

test("ORB-200-R1 실행 화면 - run 값 모양이 틀리면 서버에 묻지 않고(요청 0건) 안내만 · run 이 없으면 지금처럼 목록만", () => {
  const bad = renderRuns(runFocusOf(new URLSearchParams("run=<script>")), LIST);
  assert.deepEqual(bad.calls.filter((p) => p !== null && p.startsWith("/api/runs/")), []);
  assert.match(bad.text, /그 실행을 찾지 못했어요/);
  const none = renderRuns({ asked: false, id: null }, LIST);
  assert.deepEqual(none.calls, [LIST_PATH, ANY_PATH]);
  assert.doesNotMatch(none.text, /찾지 못했어요|가리킨 실행/);
  assert.doesNotMatch(none.text, /전체를 읽었어요/);
});

test("ORB-312 1 실행 화면 렌더 - 전체가 0건이면 기본 거르기가 켜져 있어도 처음 빈 상태, 가려진 실행이 있을 때만 거르기 안내", () => {
  const first = renderRuns({ asked: false, id: null }, { ...LIST, [ANY_PATH]: { data: { runs: [] } } }).text;
  assert.match(first, /실행 기록이 없어요/, "처음 빈 상태(에이전트 길 - runsEmpty)가 아니다");
  assert.doesNotMatch(first, /거르기를 풀면|모니터링 정기 읽기 말고는/, "거르기 안내가 처음 빈 상태를 가린다");
  const hidden = renderRuns({ asked: false, id: null }, { ...LIST, [ANY_PATH]: { data: { runs: [oldRun] } } }).text;
  assert.match(hidden, /조건에 맞는 것이 없어요/);
  assert.doesNotMatch(hidden, /실행 기록이 없어요/);
  const filtered = renderRuns({ asked: false, id: null }, { ...LIST, [ANY_PATH]: { data: { runs: [oldRun] } } });
  assert.ok(filtered.nodes.some((n) => n.type === "Button" && n.children.includes("거르기 풀기")), "거르기를 풀 수 없다");
  const unread = renderRuns({ asked: false, id: null }, { ...LIST, [ANY_PATH]: { error: new Error("못 읽음") } }).text;
  assert.match(unread, /조건에 맞는 것이 없어요/, "전체를 못 읽었으면 처음 빈 상태로 단정하지 않는다");
});

// ── ORB-436 다: 「문제만」은 실패 · 보류에 더해 위임 때 검사가 실패 · 미확인인 후보도 보여요 ──
test("ORB-436 문제만: 서버는 성공 실행까지 주고 화면이 줄 표지로 걸러요 - 읽은 쪽에 문제가 없어도 더 읽을 기록이 있으면 '없음'이 아니라 더 보기예요", async () => {
  const filter = { ...runFilter.DEFAULT_RUN_FILTER, problemsOnly: true };
  const quiet = Array.from({ length: 100 }, (_, i) => ({ ...oldRun, id: `run-watch-${i}`, kind: "watch", status: "succeeded", outcome: "done", summary: "" }));
  const unknown = { ...oldRun, id: "run-check-unknown", kind: "delegate", status: "succeeded", outcome: "candidate", summary: "", refs: {} };
  const checkFailed = { ...oldRun, id: "run-check-failed", kind: "delegate", status: "succeeded", outcome: "candidate", summary: "", refs: { checkState: "FAILED" } };
  const passed = { ...oldRun, id: "run-check-pass", kind: "delegate", status: "succeeded", outcome: "candidate", summary: "", refs: { checkState: "PASS" } };
  const failed = { ...oldRun, id: "run-failed", status: "failed", summary: "실패" };
  let resolvePage!: (data: unknown) => void;
  const calls: string[] = [];
  const responses = {
    [runFilter.runsQuery(runFilter.DEFAULT_RUN_FILTER)]: { data: { runs: [], nextCursor: null }, readOrder: 1 },
    [runFilter.runsQuery(filter)]: { data: { runs: quiet, nextCursor: "c1" }, readOrder: 2 },
  };
  const render = runsScreen({ asked: false, id: null }, responses, (path) => {
    calls.push(path);
    return new Promise((resolve) => { resolvePage = resolve; });
  });
  const button = (name: string) => render().nodes.find((n) => ["Button", "button"].includes(String(n.type)) && text(n) === name);
  (button("문제만")!.props.onClick as () => void)();
  const empty = render();
  assert.ok(empty.calls.includes(runFilter.runsQuery(filter)));
  assert.equal(empty.nodes.filter((n) => n.type === "IdChip").length, 0, "성공한 정기 실행이 문제 줄로 남았어요");
  assert.match(empty.text, /읽은 100건에는 문제 실행이 없어요/);
  assert.equal(empty.nodes.some((n) => n.type === "EmptyState" || n.props?.["data-testid"] === "empty-state"), false, "더 읽을 기록이 있는데 비었다고 해요");
  assert.doesNotMatch(empty.text, /조건에 맞는/);
  (button("더 보기")!.props.onClick as () => void)();
  assert.equal(new URL(calls[0]!, "http://localhost").searchParams.get("status"), "failed,held,succeeded");
  resolvePage({ runs: [unknown, checkFailed, passed, failed], nextCursor: null });
  await new Promise((done) => setImmediate(done));
  const shown = render();
  assert.deepEqual(shown.nodes.filter((n) => n.type === "IdChip").map((n) => n.props.id), [unknown.id, checkFailed.id, failed.id]);
  const badges = shown.nodes.filter((n) => n.type === "StateBadge").map((n) => n.props.k);
  assert.deepEqual(badges, ["check-unknown", "check-failed", "failed"]);
  // 검사 표지 곁에는 '위임 때'가 보이는 글로 붙어요(D8-2) - 실패 줄에는 없어요
  assert.equal(shown.nodes.filter((n) => n.props?.["data-testid"] === "check-when" && text(n) === "위임 때").length, 2);
  // 머리의 실패 수는 보이는 줄 안의 수예요(서버가 준 성공 줄은 세지 않아요)
  assert.match(text(shown.nodes.find((n) => n.type === "PageHeader")!.props.meta as never), /✕ 실패 1 · 보이는 3건 중/);
  assert.doesNotMatch(shown.text, /문제 실행이 없어요/);
});
