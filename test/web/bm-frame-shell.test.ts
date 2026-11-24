import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as empty from "../../ui/src/lib/empty.ts";
import { knownActivity } from "./home-render.ts";

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
type N = { type: any; props: Record<string, any>; children: any[] };
function sidebar(data: Partial<typeof loaded>, errors: string[] = []) {
  const module = { exports: {} as Record<string, any> };
  const loose = new Proxy({}, { get: (_, k) => k === "__esModule" ? false : String(k) });
  const available = (path: keyof typeof loaded) => data[path] !== undefined && !errors.includes(path);
  const dir = {
    attention: data["/api/attention"],
    approvals: data["/api/approvals?status=open&status=answered"]?.approvals ?? [],
    work: data["/api/work"]?.items ?? [], workCounts: data["/api/work"]?.counts,
    agents: data["/api/agents?all=1"]?.agents ?? [], runs: [], moodOf: () => "idle",
    countReady: {
      attention: available("/api/attention"), approvals: available("/api/approvals?status=open&status=answered"),
      work: available("/api/work"), agents: available("/api/agents?all=1"),
    },
  };
  runInNewContext(transformSync(ui("components/app-sidebar.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx" }).code, {
    module, exports: module.exports,
    Fragment: "Fragment",
    jsx: (type: any, props: any, ...children: any[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "cn") return { cn: (...xs: any[]) => xs.filter(Boolean).join(" ") };
      if (name === "@/lib/store") return { useStore: () => null };
      if (name === "@/lib/empty") return empty;
      if (name === "@/hooks/use-route") return { useRoute: () => ({ name: "home" }) };
      if (name === "@/hooks/use-activity") return { useActivity: () => knownActivity };
      if (name === "@/hooks/use-directory") return { useDir: () => dir, MOOD_TEXT: { idle: "쉬는 중" } };
      if (name === "@/components/ui/sidebar") return new Proxy({ useSidebar: () => ({ isMobile: false }) }, { get: (t, k) => k in t ? t[k as keyof typeof t] : String(k) });
      return loose;
    },
  });
  const nodes: N[] = [];
  const walk = (n: any) => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== "object") return;
    if (typeof n.type === "function") { walk(n.type({ ...n.props, children: n.children })); return; }
    nodes.push(n); n.children.forEach(walk);
  };
  walk(module.exports.AppSidebar());
  return { nodes, nav: module.exports.NAV, badges: nodes.filter(n => n.type === "SidebarMenuBadge") };
}
const loaded = {
  "/api/attention": { items: [{ kind: "decide", href: "#/approvals/a" }, { kind: "blocked", href: "#/work/b" }],
    summary: { projects: 3, running: 1 }, readOnlyDecisions: undefined as { kind: string; href: string }[] | undefined },
  "/api/approvals?status=open&status=answered": { approvals: [{}, {}] },
  "/api/work": { items: [], counts: { open: 502, blocked: 7 } },
  "/api/agents?all=1": { agents: [{ status: "active", holds: ["budget"] }] },
};

test("ORB-362 shell: sidebar counts hide before loading and on failure, including stale positive data", () => {
  assert.equal(sidebar({}).badges.length, 0);
  assert.equal(sidebar(loaded).badges.length, 6);
  assert.equal(sidebar(loaded, Object.keys(loaded)).badges.length, 0);
  assert.equal(sidebar({ "/api/attention": { items: [], summary: { projects: 0, running: 0 }, readOnlyDecisions: undefined }, "/api/approvals?status=open&status=answered": { approvals: [] }, "/api/work": { items: [], counts: { open: 0, blocked: 0 } }, "/api/agents?all=1": { agents: [] } }).badges.length, 0);
});

test("ORB-362 shell: counts are tabular 12px numbers, only home and approvals have primary color", () => {
  const { badges } = sidebar(loaded);
  for (const b of badges) {
    assert.match(b.props.className, /tnum.*text-xs/);
    assert.doesNotMatch(b.props.className, /text-bad|bg-info|animate-/);
  }
  assert.equal(badges.filter(b => b.props.className.includes("bg-primary")).length, 2);
  const work = badges.find(b => String(b.props["aria-label"]).includes("열린 이슈"))!;
  assert.equal(work.children.at(-1), 502);
  assert.match(work.props["aria-label"], /막힌 이슈 7건/);
});

test("RF1 B4: sidebar counts only actionable items even when the viewer can open decisions", () => {
  const base = loaded["/api/attention"];
  const readOnlyDecisions = [{ kind: "decide", href: "#/approvals/read" }];
  const waiting = (items: typeof base.items) => sidebar({ "/api/attention": { ...base, items, readOnlyDecisions } })
    .badges.find(b => /^볼 일/.test(b.props["aria-label"]));
  assert.equal(waiting([]), undefined);
  assert.equal(waiting(base.items)?.props["aria-label"], "볼 일 1건");
});

test("ORB-362 shell: navigation labels and order are preserved", () => {
  const { nav } = sidebar({});
  assert.deepEqual(Array.from(nav, (g: any) => g.label), ["오늘", "일", "조직", "설정"]);
  assert.deepEqual(Array.from(nav.flatMap((g: any) => g.items), (i: any) => i.label), ["홈", "승인 카드", "프로젝트", "이슈", "목표", "SI/SM", "트래커", "모니터링", "에이전트·조직도", "실행 기록", "하트비트", "모델", "메모리", "스킬", "사람·기록", "예산", "실행 환경", "알림 채널"]);
});

test("ORB-362 shell: search shrinks before the title and the frame has no aurora or entrance animation", () => {
  const top = ui("components/topbar.tsx");
  assert.match(top, /text-sm font-semibold md:min-w-fit md:shrink-0/);
  assert.match(top, /h-8 min-w-0[^"\n]*shrink[^"\n]*rounded-md/);
  assert.doesNotMatch(top, /bg-brand|text-white|backdrop-blur|shadow-\[/);
  assert.match(ui("app.tsx"), /px-4 pt-6 pb-16 outline-none lg:px-6/);
  assert.doesNotMatch(ui("app.tsx"), /className="aurora"|className="page-in"/);
  assert.match(ui("components/toaster.tsx"), /rounded-xl[^"\n]*shadow-\(--shadow-pop\)/);
});
