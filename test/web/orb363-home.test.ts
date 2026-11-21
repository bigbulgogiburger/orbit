// ORB-363 홈을 "나를 기다리는 것" 대기열로 · 첫 세팅의 끝 · 에이전트 만들기 창.
// 진짜 home.tsx 를 esbuild 로 바꿔 vm 에서 그린다(React 없음) — 함수 컴포넌트(StatFilter·FeedCard·MonitoringGroup)는 펼쳐 그리고, 공용 부품은 이름만 남긴다.
// 막혀야 하는 것: 읽는 중·못 읽음을 0·"없어요"로 그리기, 결정보다 막힘이 먼저, 줄 안에 또 누르는 것, ?feed= 거르기를 잃기,
// 이슈 목록을 못 읽었는데 "첫 세팅이 끝났어요", 역할 설명이 고른 값과 따로 놀기, 모니터링 묶음이 새 요청을 부르거나 담당을 지어내기.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as labels from "../../ui/src/lib/labels.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as route from "../../ui/src/lib/route.ts";
import * as setup from "../../ui/src/lib/setup.ts";
import * as format from "../../ui/src/lib/format.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as feedMotion from "../../ui/src/lib/feed-motion.ts";
import * as notePage from "../../ui/src/lib/note-page.ts";
import * as brains from "../../ui/src/lib/brains.ts";

type Node = { type: any; props: Record<string, any>; children: unknown[] };
const src = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const ready = (data: unknown) => ({ data, loading: false, error: null, refreshing: false, reload() {} });
const loose = new Proxy({}, { get: (_, k) => (k === "__esModule" ? false : String(k)) });

type DirOver = Record<string, unknown>;
function dirOf(o: DirOver = {}) {
  const projects = (o.projects as { id: string; name: string }[] | undefined) ?? [{ id: "p", name: "shop-api", mode: "si", repos: [{}], archived: false }];
  const agents = (o.agents as unknown[] | undefined) ?? [{ id: "a1", name: "shop-lead", role: "lead", projectId: "p", status: "active", holds: [] }];
  return {
    ready: true, people: [], agents, projects, myRoles: {}, runs: [], approvals: [], work: [], workLoaded: true, monitoringWork: [],
    attention: { items: [], counts: {}, summary: { projects: 1, agents: 1, running: 0 } },
    attentionError: null, reloadAttention() {}, monitoringError: null, reloadMonitoring() {},
    agentOf: (id: string) => (agents as { id: string }[]).find((a) => a.id === id),
    projectOf: (id: string) => projects.find((p) => p.id === id),
    leadOf: () => undefined, actor: () => ({ name: "Orbit", kind: "system" }), moodOf: () => "idle",
    ...o,
  };
}

function home(o: { dir?: DirOver; feed?: string; runs?: unknown[]; notes?: unknown[]; reads?: string[]; brainResult?: unknown } = {}) {
  const module = { exports: {} as Record<string, any> };
  const dir = dirOf(o.dir);
  const mocks: Record<string, unknown> = {
    react: { useMemo: (fn: () => unknown) => fn(), useState: (v: unknown) => [v, () => {}] },
    "@/hooks/use-directory": { useDir: () => dir, MOOD_TEXT: { idle: "쉬는 중" } },
    "@/hooks/use-permit": { usePermit: () => ({ estop: {}, why: () => null, whyCreate: () => null, canCreate: () => true }) },
    "@/hooks/use-route": { useQueryState: () => [o.feed ?? "all", () => {}] },
    "@/hooks/use-api": { useApi: (p: string | null) => {
      if (p !== null) o.reads?.push(p);
      if (p === "/api/brains") return o.brainResult ?? ready({ brains: [] });
      if (p?.startsWith("/api/runs?")) return ready({ runs: o.runs ?? [] });
      if (p?.startsWith("/api/notifications")) return ready({ notifications: o.notes ?? [] });
      return ready({ channels: [] });
    } },
    "@/lib/store": { useStore: () => null, bumpChange() {}, openCreate() {} },
    "@/lib/labels": labels, "@/lib/run-text": runText, "@/lib/plain": plain, "@/lib/empty": empty, "@/lib/route": route, "@/lib/setup": setup,
    "@/lib/format": format, "@/lib/decision": decision, "@/lib/feed-motion": feedMotion, "@/lib/note-page": notePage,
    cn: { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") },
  };
  runInNewContext(transformSync(src("pages/home.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require: (name: string) => mocks[name] ?? loose,
  });
  const nodes: Node[] = [];
  const walk = (v: any): void => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== "object" || !("children" in v)) return;
    if (typeof v.type === "function") { walk(v.type({ ...v.props, children: v.children })); return; }
    nodes.push(v);
    v.children.forEach(walk);
    for (const k of ["description", "title", "meta", "badges", "action", "empty", "label", "icon"]) if (v.props[k] && typeof v.props[k] === "object") walk(v.props[k]);
  };
  walk(module.exports.HomePage());
  return nodes;
}
const textOf = (v: any): string => {
  if (v === null || v === undefined || typeof v === "boolean") return "";
  if (Array.isArray(v)) return v.map(textOf).join("");
  if (typeof v === "object" && "children" in v) return typeof v.type === "function" ? textOf(v.type({ ...v.props, children: v.children })) : v.children.map(textOf).join("");
  return String(v);
};
const allText = (nodes: Node[]) => nodes.map((n) => n.children.filter((c) => typeof c === "string" || typeof c === "number").join("")).join(" ");
const subtitle = (nodes: Node[]) => textOf(nodes.find((n) => n.type === "PageHeader")!.props.description);

const att = (kind: string, href: string, title: string) => ({
  kind, href, title, why: "왜 지금인지", projectId: "p", at: "2026-11-19T00:00:00Z", mark: "",
  workOrigin: kind === "blocked" && href.startsWith("#/work/") ? "ordinary" : undefined,
});

test("ORB-381 홈 담당 에이전트: 읽는 중, 실패와 재시도, 받은 목록과 빈 상태를 구분한다", () => {
  const descendants = (v: unknown): Node[] => {
    if (Array.isArray(v)) return v.flatMap(descendants);
    if (v === null || typeof v !== "object" || !("children" in v)) return [];
    return [v as Node, ...descendants(v.children)];
  };
  const crew = (dir: DirOver) => {
    const section = home({ dir }).find((n) => n.type === "Section" && n.props.title === "담당 에이전트");
    assert.ok(section, "담당 에이전트 구역이 없다");
    return descendants(section.children);
  };
  const loading = crew({ ready: false });
  assert.deepEqual(loading.map((n) => n.type), ["ListGroup", "ListSkeleton"]);
  assert.equal(loading[1]?.props.rows, 3);

  const error = new Error("디렉터리 읽기 실패");
  const retired = { id: "a2", name: "은퇴한 에이전트", role: "lead", projectId: "p", status: "retired", holds: [] };
  const current = { ...retired, id: "live agent", name: "운영 담당", status: "active" };
  const dir = { ready: false, readyError: error, agents: [retired, current], reloadDirectory: () => { dir.ready = true; } };
  const failed = crew(dir);
  assert.deepEqual(failed.map((n) => n.type), ["ErrorState"]);
  assert.equal(failed[0]?.props.error, error);
  failed[0]?.props.onRetry();
  const loaded = crew(dir);
  assert.deepEqual(loaded.map((n) => n.type), ["ListGroup", "ListRow"]);
  assert.equal(loaded[1]?.props.title, "운영 담당");
  assert.equal(loaded[1]?.props.href, "#/agents/live%20agent");

  const empty = crew({ ready: true, agents: [retired] });
  assert.ok(empty.some((n) => n.type === "HomeAgentEmpty"), "받은 목록이 비면 에이전트 빈 상태를 그린다");
  assert.equal(empty.some((n) => ["ListSkeleton", "ListRow", "ErrorState"].includes(n.type)), false);
});

test("ORB-363 읽는 중에는 숫자 자리 표시 · 목록 자리 표시 - 0·'없어요'를 보이지 않는다", () => {
  const n = home({ dir: { attention: undefined, attentionError: null } });
  const stats = n.filter((x) => x.type === "Stat");
  assert.equal(stats.length, 3);
  for (const s of stats) assert.equal(s.props.value, undefined, `${textOf(s.props.label)}: 읽는 중인데 값이 있다`);
  assert.ok(n.some((x) => x.type === "ListSkeleton"), "목록 자리 표시가 없다");
  assert.match(subtitle(n), /확인하는 중이에요\./);
  assert.doesNotMatch(subtitle(n) + allText(n), /없어요|0건/);
  assert.equal(n.some((x) => x.type === "EmptyState" || x.type === "ErrorState"), false);
});

test("ORB-363 못 읽으면 숫자는 '-'(null) · 목록은 ErrorState(다시 하기) - '0건'이라고 하지 않는다", () => {
  let retried = 0;
  const n = home({ dir: { attention: undefined, attentionError: new Error("읽기 실패"), reloadAttention: () => { retried++; } } });
  for (const s of n.filter((x) => x.type === "Stat")) assert.equal(s.props.value, null);
  const err = n.find((x) => x.type === "ErrorState");
  assert.ok(err, "못 읽음 표시가 없다");
  err.props.onRetry();
  assert.equal(retried, 1);
  assert.match(subtitle(n), /기다리는 일을 확인하지 못했어요\./);
  assert.doesNotMatch(subtitle(n), /0건|없어요/);
  assert.equal(n.some((x) => x.type === "ListSkeleton" || x.type === "EmptyState"), false);
});

test("ORB-363 묶음 순서는 일의 순서 - 결정(결정 대기 → 접수됨·적용 대기) → 막힘·확인 필요 · 상태 말은 승인 카드와 같다", () => {
  const items = [att("blocked", "#/work/w1", "막힌 이슈"), att("apply", "#/approvals/c2", "적용할 카드"), att("decide", "#/approvals/c1", "정할 카드")];
  const n = home({ dir: { attention: { items, counts: {}, summary: { projects: 1, agents: 1, running: 2 } } } });
  const groups = n.filter((x) => x.type === "ListGroup" && x.props.title !== undefined);
  assert.deepEqual(groups.map((g) => g.props.title).slice(0, 2), ["결정", "막힘·확인 필요"]);
  assert.deepEqual(groups.slice(0, 2).map((g) => g.props.count), [2, 1]);
  const rows = n.filter((x) => x.type === "ListRow" && x.props.wrapTitle === true);
  assert.deepEqual(rows.map((r) => r.props.title), ["정할 카드", "적용할 카드", "막힌 이슈"]);
  const badges = n.filter((x) => x.type === "StateBadge").map((b) => b.props.k);
  assert.deepEqual(badges.slice(0, 2), ["open", "answered"], "결정 줄 상태는 labels 의 '결정 대기'·'접수됨 · 적용 대기'");
  assert.equal(labels.STATE.open!.text, "결정 대기");
  assert.equal(labels.STATE.answered!.text, "접수됨 · 적용 대기");
  // 숫자 셋은 같은 피드에서 센다(ORB-317) · 머리 부제의 수도 같다
  assert.deepEqual(n.filter((x) => x.type === "Stat").map((s) => s.props.value), [2, 1, 2]);
  assert.match(subtitle(n), /사람이 볼 일이 3건 있어요\./);
});

test("ORB-402 홈 숫자 상자를 같은 높이로 채우고 실행 기록 탭 이름을 맞춘다", () => {
  const items = [att("apply", "#/approvals/c2", "적용할 카드")];
  const n = home({ dir: { attention: { items, summary: { running: 0 } } } });
  const stats = n.filter((x) => x.type === "Stat");
  assert.equal(stats.length, 3);
  for (const stat of stats) assert.match(stat.props.className ?? "", /\bh-full\b/);
  assert.equal(stats[0]!.props.hint, "적용 대기 1");
  assert.match(textOf(n.find((x) => x.type === "TabsTrigger" && x.props.value === "run")), /^실행 기록/);
});

test("ORB-402 모니터링 이슈를 읽기 전에는 빈 대기열을 확정하지 않는다", () => {
  for (const state of ["loading", "failed"]) {
    const n = home({ dir: { monitoringWork: undefined, monitoringError: state === "failed" ? new Error("읽기 실패") : null, work: [{ id: "w" }] } });
    assert.doesNotMatch(subtitle(n), /없어요|0건/);
    assert.match(subtitle(n), state === "loading" ? /확인하는 중/ : /확인하지 못했어요/);
    assert.equal(n.some((x) => x.type === "EmptyState"), false);
  }
});

test("ORB-402 늦게 받은 알림은 볼 일 수를 바꾸지 않고 알림 링크를 보존한다", () => {
  const urgent = { ...att("blocked", "#/agents/a1", "급한 알림"), notificationId: "n1" };
  const blocked = att("blocked", "#/work/w1", "막힌 이슈");
  const dir = { attention: { items: [urgent, blocked], summary: { running: 0 } } };
  const note = { id: "n1", title: "급한 알림", body: "확인해 주세요", ref: "#/agents/a1", severity: "warn", readAt: null };
  for (const notes of [[], [note]]) {
    const n = home({ dir, notes });
    assert.match(subtitle(n), /사람이 볼 일이 1건/);
    assert.equal(n.filter((x) => x.type === "Stat")[1]!.props.value, 1);
    assert.equal(n.filter((x) => x.type === "ListRow" && x.props.title === urgent.title && x.props.href === urgent.href).length, 1);
    if (notes.length) assert.equal(n.find((x) => x.type === "ListRow" && x.props.title === urgent.title)!.props.wrapTitle, true);
  }
});

test("ORB-383 merge 결정과 승인 카드의 종류가 구분되고 실제 카드 상태는 그대로다", () => {
  const items = [
    att("decide", "#/projects/p/repos/root?head=a&base=b", "merge 검토"),
    att("decide", "#/approvals/c1", "배포 요청"),
    att("apply", "#/projects/p/repos/root?head=c&base=d", "적용 대기 merge"),
    att("apply", "#/approvals/c2", "적용 대기 카드"),
  ];
  const rows = home({ dir: { attention: { items, summary: { running: 0 } } } }).filter((x) => x.type === "ListRow");
  for (const [i, item] of items.entries()) {
    const row = rows.find((x) => x.props.href === item.href)!;
    assert.match(textOf(row.props.badges), i % 2 === 0 ? /merge 결정/ : /승인 카드/);
    assert.equal(row.props.action, undefined);
  }
  assert.equal(rows[0]!.props.href, items[0]!.href);
  assert.doesNotMatch(src("pages/home.tsx"), /\bverb:/);
});

test("ORB-376 홈의 모델 목록 구독 하나를 첫 세팅·담당 빈 칸·완료·운영 안내가 공유한다", () => {
  const sm = { id: "p", name: "shop", mode: "sm", archived: false, repos: [] };
  const retired = { id: "a", status: "retired" };
  for (const [dir, consumers] of [
    [{ agents: [] }, ["FirstSetup", "HomeAgentEmpty"]],
    [{ agents: [retired], work: [{ id: "w" }] }, ["HomeAgentEmpty"]],
    [{ projects: [sm], work: [] }, ["SetupDone", "OperatingSetup"]],
    [{ projects: [sm], work: [{ id: "w" }] }, ["OperatingSetup"]],
    [{ work: [{ id: "w" }] }, []],
  ] as const) {
    const reads: string[] = [];
    const brainResult = { ...ready(undefined), error: new Error("목록 읽기 실패") };
    const n = home({ dir, reads, brainResult });
    assert.equal(reads.filter((p) => p === "/api/brains").length, consumers.length > 0 ? 1 : 0);
    for (const type of consumers) assert.equal(n.find((x) => x.type === type)?.props.brains, brainResult, type);
  }
});

test("ORB-363 줄 하나 = 그 일을 처리하는 화면으로 가는 링크 하나 - 줄 안에 단추·링크가 없고, href 는 서버가 준 답하는 화면 그대로", () => {
  const items = [att("decide", "#/projects/p/repos/r?head=abc&base=def", "shop-api · 결제 재시도 이슈")];
  const n = home({ dir: { attention: { items, counts: {}, summary: { projects: 1, agents: 1, running: 0 } } } });
  const row = n.find((x) => x.type === "ListRow" && x.props.title === "shop-api · 결제 재시도 이슈")!;
  assert.equal(row.props.href, "#/projects/p/repos/r?head=abc&base=def", "줄이 가리키는 곳이 바뀌었다");
  assert.equal(row.props.wrapTitle, true, "결정 줄 제목(이슈 이름)을 말줄임으로 가리면 안 된다(J6-1)");
  assert.equal(row.props.action, undefined, "결정 줄에 줄 끝 단추가 있다 - 홈에서 바로 답하지 않는다");
  const inside: Node[] = [];
  const grab = (v: any): void => { if (Array.isArray(v)) v.forEach(grab); else if (v && typeof v === "object" && "children" in v) { inside.push(v); v.children.forEach(grab); } };
  for (const k of ["title", "meta", "badges", "icon", "time"]) grab(row.props[k]);
  const pressable = inside.filter((x) => ["a", "button", "Button", "ActionButton", "AgentChip", "IdChip"].includes(x.type));
  assert.deepEqual(pressable.map((x) => x.type), [], "줄 안에 누르는 것이 있다");
  // 홈 소스 어디에도 줄마다 채운 '결정하러 가기' 단추가 없다
  assert.doesNotMatch(src("pages/home.tsx"), /variant=\{item\.group === "attention" && item\.filter === "decide" \? "default"/);
});

test("ORB-363 ?feed= 거르기 - 값이 있으면 그 묶음만, 숫자는 그 거르기 주소를 가리킨다(뒤로 가기 기억 ORB-262)", () => {
  const items = [att("decide", "#/approvals/c1", "정할 카드"), att("blocked", "#/work/w1", "막힌 이슈")];
  const dir = { attention: { items, counts: {}, summary: { projects: 1, agents: 1, running: 0 } } };
  const decideOnly = home({ dir, feed: "decide" });
  assert.deepEqual(decideOnly.filter((x) => x.type === "ListGroup" && x.props.title !== undefined).map((g) => g.props.title).filter((t) => t === "결정" || t === "막힘·확인 필요"), ["결정"]);
  assert.equal(decideOnly.some((x) => x.props.id === "feed-title"), false, "결정만 볼 때 소식이 섞였다");
  const alertOnly = home({ dir, feed: "alert" });
  assert.deepEqual(alertOnly.filter((x) => x.type === "ListGroup" && (x.props.title === "결정" || x.props.title === "막힘·확인 필요")).map((g) => g.props.title), ["막힘·확인 필요"]);
  const runOnly = home({ dir, feed: "run" });
  assert.equal(runOnly.some((x) => x.props.id === "wait-title"), false, "Run 기록만 볼 때 대기열이 섞였다");
  const all = home({ dir });
  assert.deepEqual(all.filter((x) => x.type === "Stat").map((s) => s.props.href), ["#/?feed=decide", "#/?feed=alert", "#/?feed=run"]);
  const on = home({ dir, feed: "decide" }).find((x) => x.type === "Stat")!;
  assert.equal(on.props.href, "#/", "고른 숫자를 다시 누르면 전체로");
  const s = src("pages/home.tsx");
  assert.match(s, /useQueryState\("feed", "all"\)/);
  assert.match(s, /<TabsList className=\{WRAP_TABS\}>/);
  assert.match(s, /<TabsTrigger value="notice">/);
  assert.match(s, /<TabsTrigger value="run">/);
});

test("ORB-363 기다리는 일이 없으면 다음 할 일을 말한다 - 이슈가 있으면 [이슈 보기], 첫 세팅이 끝났으면 큰 빈 상태 대신 그 안내", () => {
  const withIssues = home({ dir: { work: [{ id: "w" }], workLoaded: true } });
  const e = withIssues.find((x) => x.type === "EmptyState")!;
  assert.equal(e.props.title, empty.HOME_QUIET["has-issues"].title);
  assert.ok(textOf(e.props.action).includes("이슈 보기"));
  assert.equal(withIssues.filter((x) => x.type === "EmptyState").length, 1, "큰 빈 상태는 화면에 하나");
  assert.equal(withIssues.some((x) => x.type === "SetupDone"), false);
  const fresh = home({ dir: { work: [], workLoaded: true } });
  assert.ok(fresh.some((x) => x.type === "SetupDone"), "에이전트 있음 + 이슈 0 인데 세팅 끝 안내가 없다");
  assert.equal(fresh.some((x) => x.type === "EmptyState"), false, "세팅 끝 안내와 빈 상태가 같은 주 단추를 두 번 둔다");
  const unread = home({ dir: { work: [], workLoaded: false } });
  assert.equal(unread.some((x) => x.type === "SetupDone"), false, "이슈 목록을 못 읽었는데 '첫 세팅이 끝났어요'");
  assert.doesNotMatch(textOf(unread.find((x) => x.type === "EmptyState")?.props.hint), /이슈가 (하나도 )?없/);
});

test("ORB-363 세팅 끝 조건 - 에이전트 있음 + 이슈 목록을 읽었는데 0건 + 살아 있는 프로젝트(못 읽음은 '됨'이 아니다)", () => {
  const base = { ready: true, agents: [{}], projects: [{ archived: false }], work: [] as unknown[], workLoaded: true };
  assert.equal(setup.setupDone(base), true);
  assert.equal(setup.setupDone({ ...base, workLoaded: false }), false);
  assert.equal(setup.setupDone({ ...base, workLoaded: undefined }), false, "옛 사본(칸 없음)은 모름");
  assert.equal(setup.setupDone({ ...base, work: [{}] }), false);
  assert.equal(setup.setupDone({ ...base, agents: [] }), false, "에이전트가 없으면 첫 세팅 카드의 일");
  assert.equal(setup.setupDone({ ...base, projects: [{ archived: true }] }), false);
  assert.equal(setup.setupDone({ ...base, ready: false }), false);
  // 서버·브라우저에 '끝냈다' 표시를 두지 않는다
  assert.doesNotMatch(src("components/first-setup.tsx"), /localStorage|sessionStorage/);
  assert.match(src("pages/home.tsx"), /const done = setupDone\(dir\);/);
});

test("ORB-363 정한 예산을 한 줄로 - 지어내지 않는다", () => {
  assert.equal(setup.budgetSummary({ policies: [{ scope: "global", metric: "runs", window: "day", limit: 30, unlimited: false }] }), "하루 30회");
  assert.equal(setup.budgetSummary({ policies: [{ scope: "global", metric: "runs", window: "month", limit: 0, unlimited: false }] }), "한 달 0회");
  assert.equal(setup.budgetSummary({ policies: [{ scope: "global", metric: "runs", window: "day", limit: 0, unlimited: true }] }), "무제한");
  assert.equal(setup.budgetSummary({ policies: [{ scope: "global", metric: "usd", window: "day", limit: 5, unlimited: false }] }), "정해져 있어요");
  assert.equal(setup.budgetSummary({ policies: [{ scope: "project", scopeId: "p" }] }), "프로젝트마다 정해져 있어요");
  assert.equal(setup.budgetSummary({ policies: [] }), null);
  assert.equal(setup.budgetSummary(undefined), null);
  assert.equal(setup.budgetSummary({ policies: "x" }), null);
  assert.match(src("components/first-setup.tsx"), /\{budgetSummary\(budget\.data\) \?\? "정해져 있어요"\} · 바꾸려면/);
});

test("ORB-363 머리 부제 - 읽는 중·못 읽음·N건·없음을 다른 말로", () => {
  assert.equal(empty.homeLead({ loading: true, failed: false, total: 0, agents: 1 }), "확인하는 중이에요.");
  assert.equal(empty.homeLead({ loading: false, failed: true, total: 0, agents: 1 }), "기다리는 일을 확인하지 못했어요.");
  assert.equal(empty.homeLead({ loading: false, failed: false, total: 29, agents: 1 }), "사람이 볼 일이 29건 있어요.");
  assert.equal(empty.homeLead({ loading: false, failed: false, total: 0, agents: 0 }), empty.quietLead(0));
  for (const s of [empty.homeLead({ loading: false, failed: false, total: 29, agents: 1 }), empty.quietLead(0), empty.quietLead(2)]) assert.ok(s.length <= 80, s);
  assert.equal(empty.homeQuiet({ firstSetup: true, setupDone: false, projects: 0, workLoaded: false, work: 0 }), "none");
  assert.equal(empty.homeQuiet({ firstSetup: false, setupDone: true, projects: 1, workLoaded: true, work: 0 }), "none");
  assert.equal(empty.homeQuiet({ firstSetup: false, setupDone: false, projects: 0, workLoaded: true, work: 0 }), "no-project");
  assert.equal(empty.homeQuiet({ firstSetup: false, setupDone: false, projects: 1, workLoaded: true, work: 3 }), "has-issues");
  assert.equal(empty.homeQuiet({ firstSetup: false, setupDone: false, projects: 1, workLoaded: false, work: 0 }), "unknown");
});

test("ORB-363 모니터링이 만든 이슈 - 이미 읽은 목록만, 열린 것 모두(담당 없는 것이 먼저), 5건 + 늘 모두 보기", () => {
  const w = (i: number, a: string | null | undefined) => ({ id: `w${i}`, title: `에러 ${i}`, projectId: "p", createdAt: "2026-11-19T00:00:00Z", ...(a === undefined ? {} : { assigneeAgentId: a }) });
  const m = empty.monitoringRows([w(1, null), w(2, "a1"), w(3, null), w(4, null), w(5, null), w(6, null), w(7, null)]);
  assert.equal(m.title, "모니터링이 만든 이슈");
  assert.equal(m.judged, true);
  assert.equal(m.total, 7, "담당이 있는 열린 이슈를 세지 않았다");
  assert.deepEqual(m.rows.map((x) => x.id), ["w1", "w3", "w4", "w5", "w6"], "담당 없는 것이 먼저");
  assert.equal(m.more, 2);
  assert.deepEqual(empty.monitoringRows([w(1, "a1"), w(2, null)]).rows.map((x) => x.id), ["w2", "w1"]);
  const old = empty.monitoringRows([w(1, undefined), w(2, "a1")]);
  assert.equal(old.judged, false, "담당 칸이 없는 응답에 '담당 없음'을 지어냈다");
  assert.equal(old.title, "모니터링이 만든 이슈");
  assert.equal(old.total, 2);
  // 화면: 줄은 그 이슈로, 머리에는 이슈 목록의 모니터링 거르기로 가는 '모두 보기'가 늘 있다(기준선 띠의 진입점)
  const n = home({ dir: { monitoringWork: [w(1, null), w(3, null), w(4, null), w(5, null), w(6, null), w(7, null)] } });
  const g = n.find((x) => x.type === "ListGroup" && x.props.title === "모니터링이 만든 이슈")!;
  assert.equal(g.props.count, 6);
  assert.equal(textOf(g.props.action), "모두 보기");
  assert.equal(g.props.action.props.href, "#/work?monitoring=1");
  const rows = n.filter((x) => x.type === "ListRow" && String(x.props.href).startsWith("#/work/w"));
  assert.equal(rows.length, 5);
  assert.equal(rows[0]!.props.href, "#/work/w1");
  // 읽는 중이면 그리지 않는다(자리 표시도 없음) · 없으면 그리지 않는다
  assert.equal(home({ dir: { monitoringWork: undefined } }).some((x) => x.type === "ListGroup" && /모니터링/.test(String(x.props.title))), false);
  // 담당이 있는 이슈만 남아도 홈에서 사라지지 않는다 - 담당 이름을 덧붙이고 '담당 없음'은 달지 않는다
  const kept = home({ dir: { monitoringWork: [w(2, "a1")] } });
  const keptGroup = kept.find((x) => x.type === "ListGroup" && x.props.title === "모니터링이 만든 이슈")!;
  assert.equal(keptGroup.props.count, 1);
  assert.equal(textOf(keptGroup.props.action), "모두 보기");
  const keptRow = kept.find((x) => x.type === "ListRow" && x.props.href === "#/work/w2")!;
  assert.equal(keptRow.props.meta, "shop-api · shop-lead");
  assert.equal(keptRow.props.badges, undefined);
  assert.equal(home({ dir: { monitoringWork: [] } }).some((x) => x.type === "ListGroup" && /모니터링/.test(String(x.props.title))), false);
  // 못 읽었으면 '확인 못 함' + 다시 읽기
  const bad = home({ dir: { monitoringWork: undefined, monitoringError: new Error("x") } }).find((x) => x.type === "ListGroup" && x.props.title === "모니터링이 만든 이슈");
  assert.ok(bad && /확인하지 못했어요/.test(textOf(bad.props.empty)));
  // 모니터링 목록은 디렉터리에서 받고, 홈 조회는 기존 셋과 공용 모델 목록 하나뿐이다.
  assert.equal(src("pages/home.tsx").match(/useApi</g)?.length, 4);
  assert.doesNotMatch(src("pages/home.tsx"), /useApi[^\n]*\/api\/work/);
});

test("ORB-363 H4 역할 설명 줄은 고른 값에 따라 바뀌고, 고르는 글은 한국어 이름 + 쓰임 한마디 · 원값은 줄 끝 표지 하나", () => {
  for (const r of Object.keys(labels.ROLE)) assert.ok(setup.ROLE_DOES[r], `${r} 설명이 없다`);
  assert.notEqual(setup.ROLE_DOES.lead, setup.ROLE_DOES.builder);
  const c = src("components/create-dialogs.tsx");
  assert.match(c, /\{ name: "role", label: "역할", type: "select", options: Object\.entries\(ROLE\)\.map\(\(\[k, name\]\): \[string, string\] => \[k, ROLE_USE\[k\] \? `\$\{name\} - \$\{ROLE_USE\[k\]\}` : name\]\), value: role, pick: \(v\) => <RoleHelp role=\{v\} \/>, wide: true \}/);
  const help = c.slice(c.indexOf("function RoleHelp"), c.indexOf("/** 에이전트 만들기 — 설명해서"));
  assert.match(help, /const does = ROLE_DOES\[role\];/);
  assert.match(help, /\{role !== "lead" && <> \{START_MODE\.notLead\}<\/>\}/, "담당이 아니면 두 선택이 언제 효과가 있는지");
  // 역할 원값 표지의 툴팁은 '원인 코드'가 아니라 역할 원값(리뷰 H-6)
  assert.match(help, /<CodeHint code=\{role\} title="역할 원값" \/>/);
  assert.doesNotMatch(c, /`\$\{label\} \(\$\{value\}\)`/, "고르는 글에 영어 원값이 남았다");
  // 역할 문장에 서버가 하지 않는 일을 지어내지 않는다 — reviewer·qa 는 서버가 따로 다루지 않는다고 말한다
  assert.match(setup.ROLE_DOES.reviewer!, /따로 바꾸는 동작은 없어요/);
  assert.match(setup.ROLE_DOES.qa!, /따로 바꾸는 동작은 없어요/);
  // 일을 시작하는 방식: 기본 꺼짐 · 둘째는 승인을 건너뛴다는 것을 글이 말한다
  assert.match(setup.START_MODE.start, /승인 없이/);
  assert.match(setup.START_MODE.pickup, /승인을 물어요/);
  // 스스로 가져오기만 담당 에이전트만 효과가 있다 - 바로 시작은 맡은 에이전트의 설정이라 '담당 에이전트만'이 아니다(리뷰 H-1)
  assert.match(setup.START_MODE.pickupHint, /담당 에이전트만/);
  assert.doesNotMatch(setup.START_MODE.startHint, /담당 에이전트만/);
});

test("ORB-363 H3 에이전트를 만들면 같은 성공 알림 - 첫 세팅(stay)은 홈에 머물고, 다른 곳은 그 에이전트로", async () => {
  const run = async (preset: Record<string, string>) => {
    const moved: string[] = []; const toasts: string[] = [];
    const module = { exports: {} as Record<string, any> };
    runInNewContext(transformSync(src("components/create-dialogs.tsx") + "\nexport { specOf };", { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
      module, exports: module.exports, Fragment: "Fragment", jsx: () => null,
      require: (name: string) => name === "@/lib/api" ? { post: async () => ({ id: "agt-1", name: "shop-lead" }), put: async () => ({}), enc: encodeURIComponent }
        : name === "@/hooks/use-route" ? { go: (p: string) => moved.push(p) }
        : name === "@/lib/store" ? { toast: (t: string) => toasts.push(t), sessionStore: { get: () => ({ person: { role: "owner" } }) } }
        : name === "@/lib/plain" ? plain : name === "@/lib/labels" ? labels : name === "@/lib/brains" ? brains : name === "@/lib/setup" ? setup : name === "react" ? { useState: (v: unknown) => [v, () => {}], useEffect() {} } : loose,
    });
    await module.exports.specOf("agent", preset, { projects: [], agents: [], brains: [], reviewProfiles: [] }).onSubmit({ name: "shop-lead", role: "lead", brain: "b", projectId: "p" });
    return { moved, toasts };
  };
  const stay = await run({ stay: "1", projectId: "p" });
  assert.deepEqual(stay.moved, [], "첫 세팅에서 만들었는데 에이전트 상세로 넘어갔다");
  assert.deepEqual(stay.toasts, ["에이전트 shop-lead를 만들었어요"]);
  const elsewhere = await run({ projectId: "p" });
  assert.deepEqual(elsewhere.moved, ["#/agents/agt-1"]);
  assert.deepEqual(elsewhere.toasts, ["에이전트 shop-lead를 만들었어요"]);
  assert.match(src("components/first-setup.tsx"), /openCreate\("agent", projectId === null \? \{ stay: "1" \} : \{ projectId, stay: "1" \}\)/);
});

test("ORB-363 H4 꼭 채워야 하는 칸은 '필수' · 칸 이름은 위 · 오류는 칸 아래(Field) - 첫 세팅 예산 칸과 설명해서 만들기 칸", () => {
  const fs = src("components/first-setup.tsx");
  assert.match(fs, /<Field label="하루\(UTC 기준\) 모델 실행 한도" htmlFor="setup-budget-limit" required help="[^"]+" error=\{budgetLimitInvalid\(limit\) \? BUDGET_LIMIT_HINT : null\}>/);
  assert.match(fs, /\{\.\.\.fieldAria\("setup-budget-limit", \{ help: true, error: budgetLimitInvalid\(limit\), required: true \}\)\}/);
  const ab = src("components/agent-builder.tsx");
  assert.match(ab, /<Field label="대화할 모델" htmlFor="builder-brain" required /);
  assert.match(ab, /<Field label="어떤 에이전트가 필요한가요\?" htmlFor="builder-text" required /);
  // 고르는 줄에는 모델 이름만 — 종류·로그인·모델 글은 칸 아래 도움말(잘리던 것)
  assert.match(ab, /<NativeSelectOption key=\{b\.name\} value=\{b\.name\}>\n\s*\{b\.name\}\n\s*<\/NativeSelectOption>/);
  // 초안 카드의 칸 이름은 양식과 같은 말
  assert.match(ab, /const DRAFT_LABEL: Readonly<Record<string, string>> = \{ name: "이름", title: "직함", role: "역할", instructions: "지침" \};/);
});

test("ORB-363 네 파일 훑기 - 작은 글씨·큰 모서리·그러데이션·장식 클래스가 없다(DESIGN-SPEC 8절)", () => {
  const bad = /text-\[(9|10|10\.5|11|11\.5)px\]|rounded-(2xl|3xl|4xl|\[2[0-9]px\])|text-brand|bg-brand|\baurora\b|\blift\b|shadow-(soft|lift)|shadow-\[var|page-in|backdrop-blur|font-(bold|extrabold|black)|radial-gradient|linear-gradient/;
  for (const f of ["pages/home.tsx", "components/first-setup.tsx", "components/create-dialogs.tsx", "components/agent-builder.tsx", "lib/setup.ts", "lib/empty.ts", "hooks/use-directory.tsx"]) {
    const hits = src(f).split("\n").map((l, i) => [i + 1, l] as const).filter(([, l]) => bad.test(l));
    assert.deepEqual(hits, [], f);
  }
  // 홈에서 궤도 그림·제목 위 표지를 뺐다(OrbitHero 파일은 그대로 - 에이전트·조직도 화면으로 옮긴다)
  assert.doesNotMatch(src("pages/home.tsx"), /OrbitHero|오늘의 궤도/);
  assert.match(src("components/orbit-hero.tsx"), /export function OrbitHero/);
});

test("ORB-363 기다리는 일이 0건이어도 목록(사람·에이전트·프로젝트)을 아직 못 읽었으면 '없어요'·'프로젝트가 없어요'를 단정하지 않는다", () => {
  const n = home({ dir: { ready: false, projects: [], agents: [] } });
  assert.ok(n.some((x) => x.type === "ListSkeleton"));
  assert.equal(n.some((x) => x.type === "EmptyState" || x.type === "FirstSetup" || x.type === "SetupDone"), false);
  assert.match(subtitle(n), /확인하는 중이에요\./);
  assert.doesNotMatch(subtitle(n), /에이전트가 없어요/);
});

test("ORB-363 덧붙임 16:55 실행 소식 줄 끝에 실행 번호 칩(복사)과 비용이 있다 - 문장 속에는 없다", () => {
  const run = (id: string, costUsd: number | null) => ({ id, agentId: "a1", projectId: "p", workItemId: null, kind: "delegate", brain: "b", refs: {}, status: "succeeded", outcome: null, summary: "다 했어요", error: null, usage: null, costUsd, costStatus: "known", startedAt: "2026-11-19T00:00:00Z", endedAt: "2026-11-19T00:05:00Z" });
  const n = home({ runs: [run("run-abc123456789", 0.0123), run("run-nocost000000", null)] });
  // 실행 소식 줄(곁칸의 담당 에이전트 줄도 같은 주소라 줄 끝 자리가 있는 것만)
  const rows = n.filter((x) => x.type === "ListRow" && x.props.href === "#/agents/a1" && x.props.action !== undefined);
  assert.equal(rows.length, 2);
  for (const r of rows) {
    const id = textOf(r.props.title) + textOf(r.props.meta);
    assert.doesNotMatch(id, /run-abc123456789|run-nocost000000/, "실행 번호가 문장 속에 있다");
    // 칩은 줄 링크 밖(action 자리) - 링크 안에 단추를 넣지 않는다
    assert.equal(JSON.stringify(r.props.badges ?? null).includes("IdChip"), false);
  }
  const chips = n.filter((x) => x.type === "IdChip").map((x) => x.props.id);
  assert.deepEqual(chips.sort(), ["run-abc123456789", "run-nocost000000"]);
  const withCost = rows.find((r) => textOf(r.props.meta).includes("비용"))!;
  assert.ok(withCost, "비용 글이 없다");
  assert.match(textOf(withCost.props.meta), /· 비용 \$0\.0123$/, "비용은 덧붙임 끝에 예전 글 그대로");
  assert.equal(rows.filter((r) => textOf(r.props.meta).includes("비용")).length, 1, "비용이 없는 실행에 비용 글을 지어냈다");
});

// 리뷰 H-2: 피드는 모니터링 이슈 줄을 늘 뺀다 - 그 이슈로 가는 묶음은 거르기와 상관없이 보이고, 막힘 묶음이 '막힌 일이 없어요'라고 하지 않는다.
const monIssue = { id: "m1", title: "결제 서버 5xx", projectId: "p", createdAt: "2026-11-19T00:00:00Z", assigneeAgentId: null, externalRef: "observe:src-1", status: "blocked" };
test("ORB-402-21 uses the attention origin even when both separately loaded lists omit an issue", () => {
  const base = { items: [], counts: {}, summary: { projects: 1, agents: 1, running: 0 } };
  const rows = [
    { ...att("blocked", "#/work/new-monitor", "새 모니터링 이슈"), workOrigin: "monitoring" },
    { ...att("blocked", "#/work/ordinary", "일반 이슈"), workOrigin: "ordinary" },
    { ...att("blocked", "#/work/unknown", "출처가 없는 이슈"), workOrigin: undefined },
  ];
  const page = home({ dir: { work: [], monitoringWork: [], attention: { ...base, items: rows } } });
  const group = (title: string) => page.find((n) => n.type === "ListGroup" && n.props.title === title);
  function hrefs(value: unknown): string[] {
    if (Array.isArray(value)) return [...value].flatMap(hrefs);
    if (!value || typeof value !== "object" || !("children" in value)) return [];
    const node = value as Node;
    return [node.props.href ?? node.props.item?.href, ...hrefs(node.children)].filter((href): href is string => typeof href === "string");
  }
  const links = (title: string) => hrefs(group(title)?.children);
  assert.deepEqual(links("막힘·확인 필요"), ["#/work/ordinary"]);
  assert.deepEqual(links("출처 확인이 필요한 이슈"), ["#/work/unknown"]);
  assert.deepEqual(links("모니터링이 만든 이슈"), ["#/work/new-monitor"]);
  assert.match(subtitle(page), /사람이 볼 일이 1건/);
  const unknownOnly = home({ dir: { attention: { ...base, items: [rows[2]] } } });
  assert.match(subtitle(unknownOnly), /출처를 확인하지 못한 이슈/);
  assert.doesNotMatch(subtitle(unknownOnly), /0건|없어요/);
  assert.equal(unknownOnly.filter((n) => n.type === "Stat")[1]?.props.value, null);
  const loadingDirectory = home({ dir: { ready: false, attention: { ...base, items: [rows[2]] } } });
  assert.match(subtitle(loadingDirectory), /출처를 확인하지 못한 이슈/);
});
test("리뷰 H-2 거르기를 켜도 모니터링 이슈 묶음이 보이고, 막힌 모니터링 이슈가 있으면 '막힌 일이 없어요'라고 하지 않는다", () => {
  const dir = { work: [monIssue], monitoringWork: [monIssue], attention: { items: [{ ...att("blocked", "#/work/m1", "결제 서버 5xx"), workOrigin: "monitoring" }], counts: {}, summary: { projects: 1, agents: 1, running: 0 } } };
  for (const feed of ["all", "decide", "alert", "notice", "run"]) {
    const n = home({ dir, feed });
    const g = n.find((x) => x.type === "ListGroup" && x.props.title === "모니터링이 만든 이슈");
    assert.ok(g, `${feed} 거르기에서 모니터링 이슈 묶음이 사라졌다`);
    assert.ok(n.some((x) => x.type === "ListRow" && x.props.href === "#/work/m1"), `${feed}: 막힌 모니터링 이슈로 가는 줄이 없다`);
  }
  const alert = home({ dir, feed: "alert" });
  const blocked = alert.find((x) => x.type === "ListGroup" && x.props.title === "막힘·확인 필요")!;
  assert.equal(blocked.props.count, 0, "숫자는 그대로 피드에서 센다(ORB-317)");
  assert.doesNotMatch(String(blocked.props.empty), /막힌 일이 없어요/, "막힌 모니터링 이슈가 있는데 '막힌 일이 없어요'");
  assert.match(String(blocked.props.empty), /모니터링 이슈는 아래 '모니터링이 만든 이슈'에 있어요/);
  // 뺀 줄이 없으면 예전 말 그대로
  const none = home({ dir: { monitoringWork: [] }, feed: "alert" }).find((x) => x.type === "ListGroup" && x.props.title === "막힘·확인 필요")!;
  assert.equal(none.props.empty, "막힌 일이 없어요.");
});

// 리뷰 H-3: 서버가 볼 일이라고 한 줄(알림과 겹친 급한 알림·모니터링 이슈)이 피드에서 빠져 있으면 머리글·큰 빈 상태가 '지금 기다리는 일이 없어요'라고 하지 않는다.
test("리뷰 H-3 뺀 줄이 있으면 '지금 기다리는 일이 없어요' 대신 어디에 있는지 한 줄 - 숫자 칩은 피드 그대로, 큰 빈 상태는 그리지 않는다", () => {
  const urgent = { ...att("blocked", "#/agents/a1", "급한 알림"), notificationId: "n1" };
  const note = { id: "n1", projectId: "p", kind: "x", severity: "urgent", title: "급한 알림", body: "멈췄어요", ref: "#/agents/a1", at: "2026-11-19T00:00:00Z", readAt: null };
  const dir = { work: [{ id: "w" }], workLoaded: true, attention: { items: [urgent], counts: {}, summary: { projects: 1, agents: 1, running: 0 } } };
  const n = home({ dir, notes: [note] });
  assert.deepEqual(n.filter((x) => x.type === "Stat").map((s) => s.props.value), [0, 0, 0], "숫자 칩 세는 법(ORB-317)은 그대로");
  assert.doesNotMatch(subtitle(n), /기다리는 일이 없어요/, "서버가 볼 일이라고 한 알림이 있는데 '없어요'");
  assert.match(subtitle(n), /알림 1건은 아래 에이전트 소식에 있어요\./);
  assert.equal(n.filter((x) => x.type === "EmptyState").length, 0, "뺀 줄이 있는데 '지금 기다리는 일이 없어요' 큰 빈 상태");
  assert.equal(allText(n).split("알림 1건은").length - 1, 1, "어디에 있는지는 머리글이 한 번만 말한다");
  assert.ok(n.some((x) => x.type === "ListRow" && x.props.title === "급한 알림"), "그 알림은 소식에 남아 있다");
  // 에이전트 소식이 안 보이는 거르기면 '아래'라고 하지 않는다 · 모니터링도 같이 말한다
  const both = home({ dir: { ...dir, work: [monIssue], monitoringWork: [monIssue], attention: { items: [urgent, { ...att("blocked", "#/work/m1", "결제 서버 5xx"), workOrigin: "monitoring" }], counts: {}, summary: { projects: 1, agents: 1, running: 0 } } }, notes: [note], feed: "decide" });
  assert.match(subtitle(both), /알림 1건은 에이전트 소식의 알림 칸에, 모니터링 이슈는 아래 '모니터링이 만든 이슈'에 있어요\./);
  // 뺀 줄이 없으면 예전대로(머리글·큰 빈 상태 하나)
  const quiet = home({ dir: { work: [{ id: "w" }], workLoaded: true } });
  assert.match(subtitle(quiet), /지금 기다리는 일이 없어요/);
  assert.equal(quiet.filter((x) => x.type === "EmptyState").length, 1);
});
