import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as empty from "../../ui/src/lib/empty.ts";
import * as goalWork from "../../ui/src/lib/goal-work.ts";
import * as labels from "../../ui/src/lib/labels.ts";

type Problem = { file: string; line: number; rule: string; value: string };
const patterns: [string, RegExp][] = [
  ["tiny-text", /\btext-\[(?:9|10|10\.5|11|11\.5)px\]/g],
  ["old-frame", /\b(?:rounded-(?:2xl|3xl|4xl)|text-brand|bg-brand|shadow-soft|shadow-lift|backdrop-blur(?:-[\w.\[\]-]+)?|font-(?:bold|extrabold|black))\b|(?<![\w-])(?:aurora|lift|page-in)(?![\w-])/g],
  ["direct-color", /#[0-9a-f]{3,8}\b|rgba?\(|\b(?:text|bg|border|ring|from|via|to|fill|stroke|shadow)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})(?:\/\d+)?\b/gi],
  ["gradient", /\bbg-(?:linear|gradient)-[\w-]+/g],
  // 구역(Section) 본문에 안쪽 여백을 주지 않는다 - 구역이 테두리 상자였던 때의 px-2 pb-2 가 남으면 그 안의 목록만 제목·다른 목록보다 안쪽으로 들어간다.
  // 테두리 상자(variant="boxed")의 안쪽 여백은 부품이 준다.
  ["section-inset", /\bbodyClassName="(?:[^"]*\s)?(?:[a-z]+:)?p[xytblr]?-[^"]*"/g],
];

// 색을 가져도 되는 것: 오브(마스코트·궤도 그림)와 제품 표지(로고) - DESIGN-SPEC "색을 가진 것은 오브와 상태뿐".
const COLORED = ["components/mascot.tsx", "components/orbit-hero.tsx", "components/brand.tsx"];
// 큰 빈 상태가 여럿인 화면 가운데, 서로 배타적인 갈래(삼항·이른 반환)라 한 번에 하나만 그려짐을 통합 때 확인한 것 - 개수를 고정한다.
// 개수가 달라지면(새 빈 상태가 늘면) 다시 걸린다 - 그때 다시 확인하고 이 표를 고친다.
const REVIEWED_EMPTY: Record<string, number> = { "pages/home.tsx": 2, "pages/work.tsx": 2 };

function scan(source: string, file: string): Problem[] {
  // CSS palette and quiet compatibility definitions are covered by bm-frame-tokens.
  if (file.endsWith(".css")) return [];
  const blankComment = (s: string) => s.replace(/[^\n]/g, " ");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, blankComment).replace(/^[ \t]*\/\/[^\n]*/gm, blankComment);
  const problems: Problem[] = [];
  const largeEmpty: number[] = [];
  const line = (at: number) => code.slice(0, at).split("\n").length;
  for (const [rule, pattern] of patterns) {
    if ((rule === "direct-color" || rule === "gradient") && COLORED.includes(file)) continue;
    for (const m of code.matchAll(pattern)) problems.push({ file, line: line(m.index), rule, value: m[0] });
  }
  for (const m of code.matchAll(/<EmptyState\b([\s\S]*?)\/>/g)) {
    const definitelyCompact = /\bcompact(?:\s*=\s*\{true\})?(?=\s|\/|$)/.test(m[1]!);
    if (!definitelyCompact) largeEmpty.push(line(m.index));
  }
  // A conservative source candidate: alternate render paths still need screen-lane review.
  if (file.startsWith("pages/") && largeEmpty.length > 1 && REVIEWED_EMPTY[file] !== largeEmpty.length) problems.push({ file, line: largeEmpty[0]!, rule: "multiple-large-empty-candidate", value: largeEmpty.join(",") });
  return problems;
}

const root = new URL("../../ui/src/", import.meta.url);
const files: string[] = [];
function walk(dir: string) {
  for (const e of readdirSync(new URL(dir, root), { withFileTypes: true })) {
    const path = dir + e.name;
    if (e.isDirectory()) walk(path + "/");
    else if (/\.(?:ts|tsx|css)$/.test(path)) files.push(path);
  }
}
walk("");
const problems = files.flatMap(f => scan(readFileSync(new URL(f, root), "utf8"), f));
const owned = (file: string) => file === "index.css" || file === "app.tsx" || file === "pages/login.tsx" || file.startsWith("components/ui/") || ["common", "app-sidebar", "topbar", "command-palette", "toaster", "mascot", "orbit-hero"].some(n => file === `components/${n}.tsx`);

test("ORB-362 frame pins: F-owned files contain no forbidden frame values", () => {
  assert.deepEqual(problems.filter(p => owned(p.file)), []);
});

test("ORB-362 frame pins: all UI files converge on the same rules after the screen lanes merge", t => {
  const summary: Record<string, Record<string, number>> = {};
  for (const p of problems) { const f = summary[p.file] ??= {}; f[p.rule] = (f[p.rule] ?? 0) + 1; }
  t.diagnostic(`FRAME_PIN_REMAINDER=${JSON.stringify(summary)}`);
  assert.deepEqual(problems, [], "Other screen lanes must remove their remaining values before the integrated gate passes.");

  // 이슈의 큰 빈 상태 둘은 서로 배타적이다. 거른 결과와 닫힌 이슈 안내는 작은 줄이다.
  type Node = { type: unknown; props: Record<string, unknown>; children: unknown[] };
  const nodes = (v: unknown): Node[] => {
    if (Array.isArray(v)) return v.flatMap(nodes);
    if (!v || typeof v !== "object" || !("children" in v)) return [];
    return [v as Node, ...nodes(v.children)];
  };
  const jsx = (type: unknown, props: Node["props"] | null, ...children: unknown[]): Node => ({ type, props: props ?? {}, children });
  const workSource = readFileSync(new URL("pages/work.tsx", root), "utf8");
  const { code } = transformSync(workSource, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" });
  const module = { exports: {} as { WorkPage: (props: { projectId: string }) => Node } };
  let dir: { ready: boolean; projects: { id: string; name: string }[] };
  let items: { id: string; projectId: string; status: string }[] | undefined;
  let view: "list" | "board";
  const mocks: Record<string, unknown> = {
    react: { useState: (v: unknown) => [typeof v === "function" ? v() : v] },
    cn: { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") },
    "@/hooks/use-directory": { useDir: () => ({ ...dir, projectOf: (id: string) => dir.projects.find(p => p.id === id) }) },
    "@/hooks/use-api": { useApi: (path: string) => ({ data: path === "/api/goals" ? { roots: [] } : items === undefined ? undefined : { items }, error: null }) },
    "@/hooks/use-activity": { useActivity: () => ({ runs: [], connected: false }) },
    "@/components/create-dialogs": { flatGoals: () => [] },
    "@/lib/empty": empty, "@/lib/goal-work": goalWork, "@/lib/labels": labels,
    "@/lib/api": { enc: encodeURIComponent },
  };
  const parts = new Proxy({}, { get: (_, key) => String(key) });
  runInNewContext(code, {
    module, exports: module.exports, jsx, Fragment: "Fragment",
    localStorage: { getItem: () => view }, require: (name: string) => mocks[name] ?? parts,
  });
  const project = { id: "p", name: "프로젝트" };
  for (const layout of ["list", "board"] as const) {
    view = layout;
    const render = (projectId = "") => nodes(module.exports.WorkPage({ projectId })).filter(n => n.type === "EmptyState");
    dir = { ready: true, projects: [] };
    items = undefined;
    assert.deepEqual(render(), [], view);
    items = [];
    assert.deepEqual(render().map(n => [n.props.title, n.props.compact === true]), [[empty.WORK_NEED_PROJECT.title, false]], view);
    assert.deepEqual(render("p").map(n => n.props.title), [empty.WORK_NEED_PROJECT.title], view);
    dir = { ready: true, projects: [project] };
    assert.deepEqual(render().map(n => [n.props.title, n.props.compact === true]), [["이슈가 없어요", false]], view);
    assert.deepEqual(render("p").map(n => n.props.compact), [true], view);
    items = [{ id: "closed", projectId: "p", status: "done" }];
    assert.deepEqual(render().map(n => n.props.compact), view === "list" ? [true] : [], view);
  }
});

test("ORB-362 frame pins: scanner rejects tiny text, old shapes, colors, gradients and multiple large empty states", () => {
  const broken = '<><div className="text-[11px] rounded-4xl bg-violet-500 bg-linear-135"/><EmptyState title="a"/><EmptyState title="b"/></>';
  assert.deepEqual(scan(broken, "pages/fixture.tsx").map(p => p.rule).sort(), ["direct-color", "gradient", "multiple-large-empty-candidate", "old-frame", "tiny-text"]);
  assert.deepEqual(scan('<><EmptyState compact/><EmptyState compact={true}/><ListRow title="a"/></>', "pages/fixture.tsx"), []);
  assert.equal(scan('// text-[11px] rounded-4xl\nconst x = "#/work";', "fixture.ts").length, 0, "Comments and route hashes are not color or class values.");
  assert.deepEqual(scan('<Section title="a" bodyClassName="px-2 pb-2"><ListGroup /></Section>', "pages/fixture.tsx").map(p => p.rule), ["section-inset"]);
  assert.deepEqual(scan('<Section title="a" bodyClassName="space-y-3 sm:px-5"><ListGroup /></Section>', "pages/fixture.tsx").map(p => p.rule), ["section-inset"]);
  assert.deepEqual(scan('<Section title="a" bodyClassName="space-y-3"><ListGroup /></Section>', "pages/fixture.tsx"), [], "Spacing between children is not an inset.");
});
