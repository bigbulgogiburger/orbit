// ORB-257 - 목표 화면에서 막힌 일감까지 두 번 안에. 숫자는 목표·상태로 거른 일감 목록 링크, 막힘이 있으면 이어진 일감이 펼쳐진 채 막힘부터.
// 일감 목록은 목표(하위 목표 포함)·상태로 거르고 거르기는 주소에 남는다. 순수 판정(ui/src/lib/goal-work.ts)은 직접 부르고,
// goals.tsx·work.tsx 는 vm 에서 실제로 그려 본다(React 없이 - useState·useApi 만 흉내).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as workTitle from "../../ui/src/lib/work-title.ts";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as goalWorkLib from "../../ui/src/lib/goal-work.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as emptyLib from "../../ui/src/lib/empty.ts";
import { parseHash } from "../../ui/src/lib/route.ts";
import { createGoal } from "../../src/org/goals.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { createWork, transitionWork } from "../../src/org/work.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

test.after(cleanup);

const { GOAL_WORK_ORDER, findGoal, goalWork, subtreeIds, workApiPath, workFilterOf, workListHref } = goalWorkLib;
const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");

type GoalFixture = { id: string; title: string; body: string; parentId: null; status: string; createdAt: string; updatedAt: string; total: number; done: number; blocked: number; children: GoalFixture[] };
const goal = (id: string, title: string, children: GoalFixture[] = [], n: Partial<{ total: number; done: number; blocked: number }> = {}): GoalFixture => ({ id, title, body: "", parentId: null, status: "active", createdAt: "", updatedAt: "", total: 0, done: 0, blocked: 0, ...n, children });
// 출시(g1) ⊃ 결제(g2). 막힌 일감은 하위 목표 g2 에 있다 - 서버 진척도 하위 목표까지 합쳐 센다(src/org/goals.ts goalTree).
const G2 = goal("g2", "결제 붙이기", [], { total: 2, done: 0, blocked: 1 });
const G1 = goal("g1", "출시", [G2], { total: 3, done: 1, blocked: 1 });
const ROOTS = [G1, goal("g3", "다른 목표")];
const work = (id: string, goalId: string | null, status: string, title = id) => ({ id, goalId, status, title, projectId: "p1", priority: "P3", kind: "task", source: "local", externalRef: null, labels: [], assigneeAgentId: null, updatedAt: "2026-11-15T00:00:00Z" });
const ITEMS = [work("w-todo", "g2", "todo", "카드 모양 정하기"), work("w-done", "g1", "done", "기획 끝"), work("w-cxl", "g1", "cancelled"), work("w-block", "g2", "blocked", "PG 계약 대기"), work("w-other", "g3", "blocked", "남의 막힘"), work("w-none", null, "todo")];

test("ORB-257 goalWork: 하위 목표까지 · 취소 빼고 · 막힘이 위로(같은 상태는 받은 순서)", () => {
  assert.deepEqual([...subtreeIds(G1)].sort(), ["g1", "g2"]);
  assert.deepEqual(goalWork(G1, ITEMS).map((w) => w.id), ["w-block", "w-todo", "w-done"]);
  assert.deepEqual(goalWork(G2, ITEMS).map((w) => w.id), ["w-block", "w-todo"]);
  assert.equal(findGoal(ROOTS, "g2")?.title, "결제 붙이기");
  assert.equal(findGoal(ROOTS, "없음"), null);
});

test("ORB-257 주소 거르기: workListHref ↔ workFilterOf 왕복 · 모르는 상태는 버림 · 빈 칸은 주소에 안 남김", () => {
  assert.equal(workListHref({}), "#/work");
  assert.equal(workListHref({ goalId: "g1", status: "blocked" }), "#/work?goal=g1&status=blocked");
  assert.equal(workListHref({ projectId: "p 1", goalId: "g1" }), "#/work?project=p+1&goal=g1");
  const r = parseHash(workListHref({ projectId: "p1", goalId: "g2", status: "blocked" }));
  assert.equal(r.name, "work");
  assert.deepEqual(workFilterOf(r.query), { projectId: "p1", goalId: "g2", status: "blocked" });
  assert.deepEqual(workFilterOf(new URLSearchParams("status=DROP%20TABLE&goal=g1")), { projectId: "", goalId: "g1", status: "" });
  for (const inherited of ["toString", "constructor", "__proto__", "hasOwnProperty"]) assert.equal(workFilterOf(new URLSearchParams(`status=${inherited}`)).status, "", `물려받은 이름 ${inherited} 을 상태로 받았다(Codex r2)`);
  assert.match(ui("app.tsx"), /return <WorkPage \{\.\.\.workFilterOf\(r\.query\)\} \/>;/);
});

test("ORB-257 workApiPath: 목표는 subgoals=1(하위 목표 포함)·상태는 서버에 - 화면이 잘린 목록을 거르지 않는다(Codex r1)", () => {
  assert.equal(workApiPath({}), "/api/work");
  assert.equal(workApiPath({ projectId: "p 1" }), "/api/work?projectId=p+1");
  assert.equal(workApiPath({ projectId: "p1", goalId: "g1", status: "blocked" }), "/api/work?projectId=p1&goalId=g1&subgoals=1&status=blocked");
  assert.equal(workApiPath({ goalId: "g1" }, GOAL_WORK_ORDER), "/api/work?goalId=g1&subgoals=1&status=blocked&status=in_review&status=in_progress&status=todo&status=backlog&status=done");
  assert.equal(GOAL_WORK_ORDER.includes("cancelled" as never), false);
  assert.match(ui("pages/work.tsx"), /useApi<\{ items: WorkItem\[\] \}>\(workApiPath\(\{ projectId, goalId, status, monitoring, sourceId \}\)\)/);
  const source = parseHash(workListHref({ projectId: "p1", sourceId: "src-1", monitoring: true }));
  assert.equal(workApiPath(workFilterOf(source.query)), "/api/work?projectId=p1&monitoring=1&sourceId=src-1");
  // 펼친 목록: 막힘을 따로 물어 상한에 밀리지 않게(Codex r2)
  assert.match(ui("pages/goals.tsx"), /useApi<\{ items: WorkItem\[\] \}>\(workApiPath\(\{ goalId: g\.id \}, \["blocked"\]\)\)/);
  assert.match(ui("pages/goals.tsx"), /workApiPath\(\{ goalId: g\.id \}, GOAL_WORK_ORDER\.filter\(\(st\) => st !== "blocked"\)\)/);
});

test("ORB-257 서버 /api/work?goalId=&subgoals=1&status= - 상한(500) 전에 하위 목표까지 거른다: 앞선 이슈 501개가 있어도 막힌 이슈가 나온다", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  const p = createProject(app, { name: "p" }, "test");
  const g1 = createGoal(app, { title: "출시" }, "test");
  const g2 = createGoal(app, { title: "결제", parentId: g1.id }, "test");
  const other = createGoal(app, { title: "다른 목표" }, "test");
  for (let i = 0; i < 501; i++) createWork(app, { projectId: p.id, title: `앞선 ${i}`, priority: "P1" }, "test");
  const blocked = createWork(app, { projectId: p.id, title: "PG 계약 대기", priority: "P4", goalId: g2.id }, "test");
  transitionWork(app, blocked.id, "blocked", "test");
  createWork(app, { projectId: p.id, title: "직속", priority: "P4", goalId: g1.id }, "test");
  transitionWork(app, createWork(app, { projectId: p.id, title: "남의 막힘", priority: "P4", goalId: other.id }, "test").id, "blocked", "test");
  const ws = await serve(app);
  const c = client(ws, await login(app, ws, owner.id));
  const ids = async (path: string): Promise<string[]> => {
    const r = await c.get(path);
    assert.equal(r.status, 200, path);
    return (r.json as { items: { title: string }[] }).items.map((w) => w.title);
  };
  assert.equal((await ids(`/api/work?projectId=${p.id}`)).includes("PG 계약 대기"), false, "시험 전제: 거르지 않으면 상한에 잘린다");
  assert.deepEqual(await ids(workApiPath({ projectId: p.id, goalId: g1.id, status: "blocked" })), ["PG 계약 대기"]);
  assert.deepEqual((await ids(workApiPath({ goalId: g1.id }))).sort(), ["PG 계약 대기", "직속"]);
  assert.deepEqual(await ids(`/api/work?goalId=${g1.id}`), ["직속"], "subgoals 없이는 지금처럼 바로 이어진 것만");
  assert.deepEqual(await ids(workApiPath({ goalId: "goal-없음" })), [], "없는 목표는 빈 목록(전부가 아니다)");
  // 같은 목표에 앞선 일감이 500개 넘어도 펼친 목록의 막힘 요청(따로)에는 막힌 일감이 있다(Codex r2)
  for (let i = 0; i < 500; i++) createWork(app, { projectId: p.id, title: `같은 목표 ${i}`, priority: "P1", goalId: g2.id }, "test");
  const together = await ids(workApiPath({ goalId: g1.id }, GOAL_WORK_ORDER));
  assert.equal(together.includes("PG 계약 대기"), false, "시험 전제: 한 번에 물으면 상한에 밀린다");
  assert.deepEqual(await ids(workApiPath({ goalId: g1.id }, ["blocked"])), ["PG 계약 대기"]);
  // 「모두 보기」가 가는 목록은 상한에 닿는다 - 화면이 그 사실을 알리고 막힘 거르기 길을 준다(Codex r3)
  assert.equal(goalWorkLib.workListCapped((await ids(workApiPath({ goalId: g1.id }))).length), true);
  assert.equal(goalWorkLib.WORK_LIST_CAP, 500);
  assert.match(readFileSync(new URL("../../src/org/work.ts", import.meta.url), "utf8"), /const limit = Math\.min\(Math\.max\(f\.limit \?\? 500, 1\), 2000\);/, "서버 상한이 바뀌면 WORK_LIST_CAP 도");
  const w = ui("pages/work.tsx");
  assert.match(w, /\{workListCapped\(items\.length\) && \([\s\S]{0,200}\{WORK_LIST_CAP\}건까지만 보여요[\s\S]{0,200}workListHref\(\{ projectId, goalId, status: "blocked", monitoring, sourceId \}\)/);
});

type VNode = { type: unknown; props: Record<string, unknown>; children: unknown[] };
function expand(n: unknown): unknown {
  if (Array.isArray(n)) return n.map(expand);
  if (n === null || typeof n !== "object") return n;
  const v = n as VNode;
  if (typeof v.type === "function") return expand((v.type as (p: unknown) => unknown)({ ...v.props, children: v.children }));
  return { ...v, children: v.children.map(expand) };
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
/** 서버 흉내 - /api/work 는 goalId·subgoals·status 를 서버처럼 거른다(ITEMS·ROOTS), 그 밖은 준 응답. */
function respond(path: string, responses: Record<string, unknown>): unknown {
  if (Object.hasOwn(responses, path)) return responses[path];
  if (!path.startsWith("/api/work")) return responses[path];
  const q = new URLSearchParams(path.split("?")[1] ?? "");
  const g = q.get("goalId");
  const ids = g === null ? null : q.get("subgoals") === "1" ? subtreeIds(findGoal(ROOTS, g) ?? goal(g, "")) : new Set([g]);
  const st = q.getAll("status");
  return { items: ITEMS.filter((w) => (ids === null || (w.goalId !== null && ids.has(w.goalId))) && (st.length === 0 || st.includes(w.status))) };
}
/** 화면 파일 하나를 vm 에서 그린다 - useApi 는 미리 준 응답, useState 는 처음 값 그대로. */
function render(file: string, exportName: string, props: Record<string, unknown>, responses: Record<string, unknown>, go: (href: string) => void = () => {}) {
  const module = { exports: {} as Record<string, (p: unknown) => unknown> };
  const loose = new Proxy({}, { get: (_, key) => (key === "__esModule" ? false : String(key)) });
  runInNewContext(transformSync(ui(file), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment", localStorage: { getItem: () => "list", setItem() {} },
    jsx(type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) { return { type, props: props ?? {}, children }; },
    require(name: string) {
      if (name === "@/hooks/use-activity") return { useActivity: () => ({ runs: [], connected: false }) };
      if (name === "@/components/common") return new Proxy({}, { get: (_, key) => {
        if (key === "ListGroup") return (p: any) => ({ type: "ul", props: { "aria-label": p["aria-label"] }, children: p.children });
        if (key === "ListRow") return (p: any) => ({ type: p.href ? "a" : "div", props: { href: p.href }, children: [p.title, p.meta, p.badges, p.action] });
        if (key === "StateBadge") return (p: any) => ({ type: "span", props: {}, children: [p.text ?? labels.WORK[p.k]?.text ?? p.k] });
        return String(key);
      } });
      if (name === "react") return { useState: (v: unknown) => [typeof v === "function" ? (v as () => unknown)() : v, () => {}] };
      if (name === "@/hooks/use-api") return { useApi: (p: string | null) => ({ data: p === null ? undefined : respond(p, responses), error: null, reload() {} }) };
      if (name === "@/hooks/use-route") return { go };
      // ORB-510 R14: 목표 만들기 버튼은 만들기 권한(whyCreate)을 읽는다 - 이 시험은 만들 수 있는 owner
      if (name === "@/hooks/use-permit") return { usePermit: () => ({ whyCreate: () => null, why: () => null }) };
      if (name === "@/hooks/use-directory") return { useDir: () => ({ ready: true, projects: [{ id: "p1", name: "프로젝트" }], projectOf: () => ({ name: "프로젝트" }) }) };
      if (name === "@/components/common") return new Proxy({
        ListRow: (p: any) => ({ type: "a", props: { href: p.href }, children: [p.icon, p.title, p.meta, p.badges, p.time] }),
        ListGroup: (p: any) => ({ type: "section", props: {}, children: [p.title, p.children] }),
      }, { get: (t, k) => Reflect.get(t, k) ?? (k === "__esModule" ? false : String(k)) });
      if (name === "@/lib/goal-work") return goalWorkLib;
      if (name === "@/lib/work-title") return workTitle; // ORB-295 - 진짜 모듈
      if (name === "@/lib/labels") return labels;
      if (name === "@/lib/empty") return emptyLib; // ORB-329 14 - 끝·취소만 남은 목록 판정은 진짜 모듈
      if (name === "@/lib/api") return { enc: encodeURIComponent, post() {} };
      if (name === "cn") return { cn: (...a: unknown[]) => a.filter(Boolean).join(" ") };
      if (name === "@/components/create-dialogs") return { flatGoals: (roots: { id: string; title: string }[]) => roots.map((g) => [g.id, g.title]) };
      return loose;
    },
  });
  return expand(module.exports[exportName]!(props));
}
const hrefs = (tree: unknown): string[] => flat(tree).filter((n) => n.type === "a").map((n) => String(n.props.href));

test("ORB-257 목표 화면(실제로 그림): 막힘 숫자 = 목표·막힘으로 거른 목록 링크(한 번) · 막힌 이슈 링크가 펼쳐진 채 맨 위(한 번)", () => {
  const tree = render("pages/goals.tsx", "GoalsPage", {}, { "/api/goals": { roots: ROOTS } });
  const links = hrefs(tree);
  // 길 1: 「막힘 1」 → 걸러진 일감 목록 → (그 목록에서 한 번 더) 일감
  assert.ok(links.includes("#/work?goal=g1&status=blocked"), JSON.stringify(links));
  assert.ok(links.includes("#/work?goal=g2&status=blocked"));
  assert.ok(links.includes("#/work?goal=g1"), "이슈 n/m 숫자가 링크가 아니다");
  // 길 2: 막힘이 있으면 처음부터 펼쳐져 막힌 일감이 바로 보인다(누르면 그 일감)
  const g1List = flat(tree).find((n) => n.type === "ul" && n.props["aria-label"] === "출시에 연결된 이슈");
  assert.ok(g1List, "막힘이 있는데 연결된 이슈가 펼쳐져 있지 않다");
  assert.deepEqual(hrefs(g1List).slice(0, 2), ["#/work/w-block", "#/work/w-todo"], "막힘이 맨 위가 아니다");
  assert.match(text(g1List), /PG 계약 대기막힘/);
  assert.equal(hrefs(g1List).includes("#/work/w-other"), false, "다른 목표의 이슈가 섞였다");
  assert.equal(hrefs(g1List).includes("#/work/w-cxl"), false, "취소된 이슈가 섞였다");
  // 막힘 없는 목표(g3)는 접혀 있다 - 버튼 하나로 편다
  // 펼치기는 줄 밖 버튼(aria-expanded) - summary 안에 버튼을 겹쳐 넣지 않는다(O3a-10)
  const toggles = flat(tree).filter((n) => "aria-expanded" in n.props);
  assert.deepEqual(toggles.map((n) => n.props["aria-expanded"]), [true, true, false]);
  assert.equal(flat(tree).filter((n) => n.type === "summary").length, 0, "목표 줄이 아직 summary 안에 버튼을 둔다");
});

test("ORB-257 이슈 목록(실제로 그림): 주소의 목표·상태로 걸러 막힌 이슈만 · 거르는 중 표시와 풀기 · 목표 칸이 주소를 바꾼다", () => {
  const responses = { "/api/goals": { roots: ROOTS } };
  const tree = render("pages/work.tsx", "WorkPage", { projectId: "", goalId: "g1", status: "blocked" }, responses);
  const rows = hrefs(tree).filter((h) => h.startsWith("#/work/"));
  assert.deepEqual(rows, ["#/work/w-block"], "목표·상태로 거르지 않았다");
  const all = text(tree);
  assert.match(all, /거르는 중/);
  assert.match(all, /목표 · 출시 \(하위 목표 포함\)/);
  assert.ok(hrefs(tree).includes("#/work"), "거르기 풀기 링크 없음");
  // 고르기 칸은 머리 아래 한 줄에 있다.
  const select = flat(tree).find((n) => n.type === "NativeSelect" && n.props["aria-label"] === "목표로 거르기");
  assert.equal(select?.props.value, "g1");
  // 거르기 없음 - 지금처럼 전부(상태별 묶음)
  const plain = render("pages/work.tsx", "WorkPage", { projectId: "" }, responses);
  // 끝·취소 묶음은 지금처럼 접혀 있다 - 보이는 줄은 막힘·할 일 넷
  assert.deepEqual(hrefs(plain).filter((h) => h.startsWith("#/work/")).sort(), ["#/work/w-block", "#/work/w-none", "#/work/w-other", "#/work/w-todo"]);
  assert.doesNotMatch(text(plain), /거르는 중/);
  // 맞는 일감이 없으면 거르기 풀기 안내(빈 상태가 '일감이 없어요'가 아니다)
  const none = render("pages/work.tsx", "WorkPage", { projectId: "", goalId: "g3", status: "done" }, responses);
  assert.equal(typeof flat(none).find((n) => n.type === "EmptyState")?.props.onClearFilters, "function");
  // 끝으로 거르면 접혀 있던 끝 묶음도 펼친다
  const done = render("pages/work.tsx", "WorkPage", { projectId: "", goalId: "g1", status: "done" }, responses);
  assert.deepEqual(hrefs(done).filter((h) => h.startsWith("#/work/")), ["#/work/w-done"]);
  // 프로젝트·목표 칸이 다른 거르기를 지우지 않는다
  const w = ui("pages/work.tsx");
  assert.match(w, /onChange=\{\(e\) => go\(workListHref\(\{ projectId: e\.target\.value, goalId, status, monitoring \}\)\)\}/);
  assert.match(w, /onChange=\{\(e\) => go\(workListHref\(\{ projectId, goalId: e\.target\.value, status, monitoring, sourceId \}\)\)\}/);
});

test("ORB-402-47 빈 목록의 공용 해제는 프로젝트에 남고 같은 해제 제어를 두 번 표시하지 않는다", () => {
  const went: string[] = [];
  const tree = render("pages/work.tsx", "WorkPage", { projectId: "p1", goalId: "g3", status: "done", monitoring: true, sourceId: "src-1" }, { "/api/goals": { roots: ROOTS } }, (href) => went.push(href));
  const empty = flat(tree).find((n) => n.type === "EmptyState");
  assert.equal(typeof empty?.props.onClearFilters, "function");
  (empty?.props.onClearFilters as () => void)();
  assert.deepEqual(went, ["#/work?project=p1"]);
  assert.equal(flat(tree).filter((n) => n.type === "a" && text(n) === "거르기 풀기").length, 0);
  const unfiltered = render("pages/work.tsx", "WorkPage", { projectId: "" }, { "/api/work": { items: [] } });
  const trulyEmpty = flat(unfiltered).find((n) => n.type === "EmptyState");
  assert.ok(trulyEmpty);
  assert.equal(trulyEmpty.props.onClearFilters, undefined);
});

test("ORB-257 이어진 이슈가 없으면 '이 목표에 이슈 만들기'(만들기 창이 목표를 미리 고른다)", () => {
  assert.match(ui("pages/goals.tsx"), /openCreate\("work", \{ goalId: g\.id \}\)/);
  assert.match(ui("components/create-dialogs.tsx"), /\{ name: "goalId", label: "목표\(선택\)", type: "select", options: \[\["", "없음"\], \.\.\.flatGoals\(d\.goals, " {2}"\)\], value: preset\.goalId \?\? "" \}/);
});
