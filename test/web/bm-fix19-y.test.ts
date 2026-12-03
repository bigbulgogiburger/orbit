import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { ApiError } from "../../ui/src/lib/api.ts";
import * as clarify from "../../ui/src/lib/clarify.ts";
import * as concurrent from "../../ui/src/lib/concurrent.ts";
import * as confirm from "../../ui/src/lib/confirm.ts";
import * as deployGuide from "../../ui/src/lib/deploy-guide.ts";
import * as deployRulesHelp from "../../ui/src/lib/deploy-rules-help.ts";
import * as deployText from "../../ui/src/lib/deploy-text.ts";
import * as deployWizard from "../../ui/src/lib/deploy-wizard.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as feedMotion from "../../ui/src/lib/feed-motion.ts";
import * as format from "../../ui/src/lib/format.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as cardText from "../../ui/src/lib/card-text.ts";
import * as workTitle from "../../ui/src/lib/work-title.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as notePage from "../../ui/src/lib/note-page.ts";
import * as pickup from "../../ui/src/lib/pickup.ts";
import * as pasteConnect from "../../ui/src/lib/paste-connect.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as route from "../../ui/src/lib/route.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as setup from "../../ui/src/lib/setup.ts";
import { fieldAria } from "../helpers/field-mock.ts";
import { connectPasteMock } from "../helpers/connect-paste-mock.ts";
import { knownActivity } from "./home-render.ts";

const src = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const noop = () => {};
const loose = new Proxy({}, { get: (_, key) => key === "__esModule" ? false : String(key) });
type Node = { type: any; props: Record<string, any>; children: unknown[] };
function load(path: string, mocks: Record<string, unknown> = {}) {
  const module = { exports: {} as Record<string, any> };
  const imports: Record<string, unknown> = {
    react: {
      createContext: () => ({ Provider: "Provider" }), useEffect: noop, useMemo: (f: () => unknown) => f(),
      useId: () => "field", useRef: (current: unknown) => ({ current }),
      useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, noop],
      useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
    },
    "@/components/connect-paste": connectPasteMock,
    cn: { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") },
    "@/hooks/use-route": { useRoute: () => ({ name: "home" }), useQueryState: () => ["all", noop] },
    "@/hooks/use-activity": { useActivity: () => knownActivity },
    "@/hooks/use-permit": { usePermit: () => ({ why: () => null }) },
    "@/components/ui/sidebar": new Proxy({ useSidebar: () => ({ isMobile: false }) }, {
      get: (target, key) => key === "useSidebar" ? target.useSidebar : String(key),
    }),
    "@/lib/decision": decision, "@/lib/empty": empty, "@/lib/feed-motion": feedMotion, "@/lib/format": format,
    "@/lib/labels": labels, "@/lib/note-page": notePage, "@/lib/pickup": pickup, "@/lib/plain": plain, "@/lib/card-text": cardText, "@/lib/work-title": workTitle, "@/lib/route": route,
    "@/lib/run-text": runText, "@/lib/setup": setup, "@/lib/api": { ApiError, enc: encodeURIComponent },
    "@/lib/session-change": { rolesForMe: () => ({ roles: null, foreign: false }) },
    "@/lib/store": { useStore: () => null, sessionStore: "session", sessionChangeStore: "changed" },
    ...mocks,
  };
  runInNewContext(transformSync(src(path), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment", URLSearchParams,
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require: (name: string) => imports[name] ?? loose,
  });
  return module.exports;
}

function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== "object" || !("children" in value)) return [];
  const n = value as Node;
  if (typeof n.type === "function") return nodes(n.type({ ...n.props, children: n.children }));
  return [n, ...nodes(n.children), ...["description", "actions", "action", "badges", "time"].flatMap(k => nodes(n.props[k]))];
}

function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (value && typeof value === "object" && "children" in value) return text(value.children);
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

const item = (kind: string, href: string, title: string) => ({ kind, href, title, projectId: "p", why: "지금 확인해 주세요", at: "2026-11-20T00:00:00Z" });
const card = item("decide", "#/approvals/open", "정할 카드");
const answered = item("apply", "#/approvals/answered", "접수한 카드");
const attention = {
  items: [
    card, answered, { ...item("blocked", "#/work/blocked", "막힌 이슈"), workOrigin: "ordinary" },
    { ...item("blocked", "#/work/notice", "긴급 알림"), notificationId: "n1" },
    { ...item("blocked", "#/work/monitoring", "모니터링 이슈"), workOrigin: "monitoring" },
  ],
  summary: { projects: 1, running: 1, agents: 1 },
};
const project = { id: "p", name: "프로젝트 P", mode: "si", repos: [], watchBranches: [] };
const lead = { id: "lead", name: "담당", projectId: "p", role: "lead", status: "active", holds: ["budget"] };
const reads: Record<string, unknown> = {
  "/api/people": { people: [] },
  "/api/projects": { projects: [project] },
  "/api/agents?all=1": { agents: [lead] },
  "/api/attention": attention,
  "/api/approvals?status=open&status=answered": { approvals: [{}] },
  "/api/work": { items: [{ id: "monitoring", externalRef: "observe:x", status: "blocked" }], counts: { open: 502, blocked: 7 } },
  "/api/work?monitoring=1&status=backlog&status=todo&status=in_progress&status=in_review&status=blocked": { items: [] },
};
const sidebarPaths = ["/api/attention", "/api/approvals?status=open&status=answered", "/api/work", "/api/agents?all=1"];

function directory(data = reads, failed?: string, changed = false) {
  const calls: string[] = [];
  const store = { sessionStore: "session", sessionChangeStore: "changed", useStore: (s: string) => s === "changed" && changed ? {} : null };
  const read = (path: string) => {
    calls.push(path);
    return { data: data[path], error: path === failed ? new Error("읽기 실패") : null, reload: noop };
  };
  const provider = load("hooks/use-directory.tsx", { "./use-api": { useApi: read }, "@/lib/store": store });
  const dir = provider.DirectoryProvider({ children: null }).props.value;
  const mocks = { "@/hooks/use-directory": { useDir: () => dir, MOOD_TEXT: {} }, "@/lib/store": store };
  const view = load("components/app-sidebar.tsx", { ...mocks, "@/hooks/use-api": { useApi: read } });
  return { dir, calls, mocks, badges: nodes(view.AppSidebar()).filter(n => n.type === "SidebarMenuBadge") };
}

test("Y1 사이드바는 디렉터리의 네 읽기만 쓰고 각 실패와 세션 변경에서 옛 숫자를 숨긴다", () => {
  const source = src("components/app-sidebar.tsx");
  assert.doesNotMatch(source, /\buseApi\s*[<(]/);
  const loaded = directory();
  for (const path of sidebarPaths) assert.equal(loaded.calls.filter(p => p === path).length, 1, path);
  assert.equal(loaded.badges.length, 6);
  assert.equal(directory({}).badges.length, 0);
  for (const [i, path] of sidebarPaths.entries()) {
    const hide = [/^볼 일|^프로젝트|^실행 중/, /^열린 승인 카드/, /^열린 이슈/, /^멈춘 에이전트/][i]!;
    const labels = directory(reads, path).badges.map(n => n.props["aria-label"]);
    assert.deepEqual(labels, loaded.badges.map(n => n.props["aria-label"]).filter(s => !hide.test(s)));
  }
  assert.equal(directory(reads, undefined, true).badges.length, 0);
});

function home(mocks: Record<string, unknown>) {
  return load("pages/home.tsx", {
    ...mocks, "@/hooks/use-api": { useApi: () => ({}) },
    "@/hooks/use-permit": { usePermit: () => ({ why: () => null, whyCreate: () => null }) },
  });
}

const queueCount = (view: Node[]) => text(view.find(n => /^기다리는 일 \d+건$/.test(n.props["aria-label"] ?? "")));
const homeView = (d: ReturnType<typeof directory>) => nodes(home(d.mocks).HomePage());

test("Y2 홈 대기열 머리와 사이드바는 같은 수를 표시하고 알림과 별도 모니터링 묶음은 집계에서 뺀다", () => {
  const ready = directory();
  const count = ready.badges.find(n => String(n.props["aria-label"]).startsWith("볼 일"));
  assert.equal(text(count), "3");
  assert.equal(count?.props["aria-label"], "볼 일 3건");
  assert.equal(queueCount(homeView(ready)), "3");
  assert.equal(queueCount(homeView(directory({}, undefined))), "");
  assert.equal(queueCount(homeView(directory(reads, "/api/attention"))), "");
  assert.equal(queueCount(homeView(directory(reads, undefined, true))), "");
});

test("ORB-402-21 홈 숫자는 대기열 출처로만 가르고 모니터링 묶음의 별도 오류를 알린다", () => {
  const monitoringPath = "/api/work?monitoring=1&status=backlog&status=todo&status=in_progress&status=in_review&status=blocked";
  const { [monitoringPath]: _m, ...withoutMonitoring } = reads;
  const homeBadge = (d: ReturnType<typeof directory>) => d.badges.find(n => String(n.props["aria-label"]).startsWith("볼 일"));
  const loading = directory(withoutMonitoring);
  assert.equal(text(homeBadge(loading)), "3");
  assert.equal(queueCount(homeView(loading)), "3");
  const failed = directory(reads, monitoringPath);
  assert.equal(text(homeBadge(failed)), "3");
  assert.equal(queueCount(homeView(failed)), "3");
  const failedPage = nodes(home(failed.mocks).HomePage());
  assert.match(failedPage.map(text).join(" "), /확인하지 못했어요.*다시 읽기/);
  // 일반 이슈 읽기 실패도 결정 수를 가리지 않는다.
  const workFailed = directory(reads, "/api/work");
  assert.equal(text(homeBadge(workFailed)), "3");
  assert.equal(queueCount(homeView(workFailed)), "3");
});

function projectPage(mocks: Record<string, unknown>, agents: unknown[] = [lead], member = true) {
  const person = { id: "reader", role: "member" };
  const requests: string[] = [];
  const page = load("pages/projects.tsx", {
    ...mocks, "@/pages/home": home(mocks), "@/pages/org": { holdText: (s: string) => s },
    "@/hooks/use-permit": { usePermit: () => ({ person, why: () => null }) },
    "@/hooks/use-api": { useApi: (p: string | null) => {
      if (p) requests.push(p);
      const members = member ? [{ personId: person.id, role: "viewer" }] : [];
      return { data: p?.startsWith("/api/projects/") ? { project, members, agents, approvals: [], runs: [], work: [] } : undefined };
    } },
  });
  const view = nodes(page.ProjectPage({ id: "p" }));
  assert.equal(requests.includes("/api/deploy/targets?projectId=p"), member);
  return view;
}

test("S5 fix1 only reads and shows the project deployment panel for a project member", () => {
  const { mocks } = directory();
  assert.ok(projectPage(mocks).some(node => node.type === "DeployPanel"));
  assert.equal(projectPage(mocks, [lead], false).some(node => node.type === "DeployPanel"), false);
});

test("Y3 프로젝트 결정 줄은 홈과 같은 표지와 시각을 오른쪽에 보여 준다", () => {
  const { mocks } = directory();
  const projectRows = projectPage(mocks);
  const homeRows = nodes(home(mocks).HomePage());
  for (const [item, state] of [[card, "open"], [answered, "answered"]] as const) {
    const row = (view: Node[]) => view.find(n => n.props.className === "d-row" && nodes(n.children).some(link => link.type === "a" && link.props.href === item.href));
    const projectRow = row(projectRows);
    const homeRow = row(homeRows);
    assert.ok(projectRow && homeRow);
    const end = (r: Node) => nodes(r.children).find(n => n.props.className === "d-end")!;
    const meta = (r: Node) => nodes(r.children).find(n => n.props.className === "d-meta")!;
    for (const r of [projectRow, homeRow]) {
      assert.equal(nodes(end(r).children).find(n => n.type === "StateBadge")?.props.k, state);
      assert.equal(nodes(end(r).children).find(n => n.type === "When")?.props.iso, item.at);
    }
    assert.equal(text(meta(projectRow)), text(meta(homeRow)));
  }
});

test("Y4 프로젝트 상세 머리와 저장은 테두리형이고 최근 실행의 하트비트 행동은 글 링크다", () => {
  const { mocks } = directory();
  const view = projectPage(mocks);
  assert.equal(view.find(n => n.type === "StatusStrip")?.props.label, "결정·적용 대기 2");
  const create = nodes(view.find(n => n.type === "PageHeader")?.props.actions).find(n => n.type === "Button");
  assert.equal(create?.props.variant, "outline");
  const runLink = view.find(n => n.type === "a" && n.props.href === "#/heartbeat");
  assert.equal(text(runLink), "하트비트로");
  const org = src("pages/org.tsx");
  assert.match(org, /<ActionButton\s+size="sm"\s+variant="outline"[^>]+disabled=\{!dirty \|\| left < 0 \|\| conflict\}/);
  assert.match(org, /<ActionButton\s+size="sm"\s+variant="outline"[^>]+disabled=\{!dirty\}/);
  assert.match(src("pages/work.tsx"), /variant=\{compact \? "default" : "outline"\}/);
});

test("Y5 가져오기 실패 행은 성공 이력이 있을 때만 마지막으로 가져온 이슈 수를 표시한다", () => {
  const t = { id: "t", display: "트래커", projectId: "p", kind: "jira", config: {}, lastJiraProbe: null, lastAttemptAt: card.at, counts: { open: 0, closed: 0 }, lastResult: { status: "failed", message: "가져오기 실패" }, lastSyncAt: null };
  const trackers = [
    t, { ...t, id: "old", lastResult: { ...t.lastResult, code: "GH_FAILED" }, lastSyncAt: card.at, counts: { open: 3, closed: 1 } },
    { ...t, id: "current", lastSyncAt: card.at, lastResult: { status: "ok", message: "" } },
  ];
  const screen = load("pages/trackers.tsx", {
    "@/hooks/use-directory": { useDir: () => ({ projectOf: () => project }) },
    "@/hooks/use-api": { useApi: () => ({ data: { trackers }, reload: noop }) },
  });
  const view = nodes(screen.TrackersPage());
  const rows = view.filter(n => n.type === "ListRow");
  assert.equal(rows.length, 3);
  assert.match(text(rows[0]!.props.meta), /아직 못 가져왔어요/);
  assert.doesNotMatch(text(rows[0]!.props.meta), /열림|닫힘/);
  assert.match(text(rows[1]!.props.meta), /마지막으로 가져온 이슈: 열림 3 · 닫힘 1/);
  for (const row of rows.slice(0, 2)) {
    assert.equal(row.props.wrapTitle, true);
    assert.equal(nodes(row.props.badges).filter(n => n.type === "Tone").map(text).join(""), "✕ 실패");
    assert.match(text(row.props.action), /지금 가져오기/);
  }
  assert.equal(text(rows[2]!.props.meta), "Jira · 프로젝트 P · 열림 0 · 닫힘 0");
  assert.equal(view.filter(n => n.type === "CodeHint" && n.props.code === "GH_FAILED").length, 1);
});

const fields = new Proxy({ fieldAria }, {
  get: (target, key) => key === "fieldAria" ? target.fieldAria : key === "__esModule" ? false : String(key),
});
const buttons = (view: unknown) => nodes(view).filter(n => n.type === "Button" || n.type === "ActionButton");
const variantOf = (n: Node) => n.props.variant ?? "default";

function deployPanel({ settings = false, history = true, hasRepo = true, actionVariant, canApprove = true }: {
  settings?: boolean; history?: boolean; hasRepo?: boolean; actionVariant?: "outline"; canApprove?: boolean;
} = {}) {
  const target = { id: "t", name: "대상", enabled: true, parameters: {}, transport: { kind: "https" }, secrets: {}, revisions: {} };
  const view = load("components/deploy.tsx", {
    "@/components/connect-paste": load("components/connect-paste.tsx", { "@/lib/paste-connect": pasteConnect }),
    "@/components/common": fields, "@/lib/confirm": confirm, "@/lib/concurrent": concurrent,
    "@/lib/deploy-guide": deployGuide, "@/lib/deploy-rules-help": deployRulesHelp, "@/lib/deploy-text": deployText, "@/lib/deploy-wizard": deployWizard,
    "@/lib/form-why": formWhy, "@/lib/paste-connect": pasteConnect,
    "@/hooks/use-directory": { useDir: () => ({ projectOf: () => ({ repos: hasRepo ? [{ rootCommit: "r", name: "저장소" }] : [] }) }) },
    "@/hooks/use-api": { useApi: (p: string | null) => ({ data: p?.startsWith("/api/deploy/targets?") ? { targets: [target], canApprove, canConfigure: true } : undefined, reload: noop }) },
    "@/lib/store": { useStore: () => ({ person: { role: "owner" } }) },
  });
  return view.DeployPanel({ projectId: "p", settings, history, actionVariant });
}

test("Y19b 프로젝트·이슈 배포의 제출과 저장은 테두리형이고 다른 사용처의 기본 제출은 남는다", () => {
  for (const opts of [{ settings: true }, { history: false }]) {
    const site = deployPanel({ ...opts, actionVariant: "outline" });
    const rendered = buttons(site);
    assert.ok(rendered.some(n => text(n) === "내용을 고정하고 카드 받기" && n.props.variant === "outline"));
    // ORB-510 R13: 머리의 「배포 대상 추가」는 「소스 추가」와 같은 목록 주 버튼(채움)이다 - 그 밖의 채운 버튼은 없다.
    assert.deepEqual(rendered.filter(n => variantOf(n) === "default").map(n => text(n).trim()), opts.settings ? ["배포 대상 추가"] : [], "상세 배포 구역에 채운 버튼이 남았다");
    if (opts.settings) {
      const add = nodes(site).filter(n => n.type === "a" && n.props.id === "deploy-add-p");
      assert.deepEqual(add.map(n => [text(n).trim(), n.props.href]), [["배포 대상 추가", "#/projects/p?deploy=add&step=1"]]);
      assert.match(rendered.map(text).join("|"), /연결 정보 저장/);
      assert.equal(rendered.filter(n => text(n) === "저장").length, 2, "사용자 이름·토큰 저장");
    }
  }
  assert.ok(buttons(deployPanel()).some(n => text(n) === "내용을 고정하고 카드 받기" && variantOf(n) === "default"));
  assert.equal(nodes(deployPanel({ history: false, actionVariant: "outline", canApprove: false })).some(n => n.props.id === deployGuide.DEPLOY_FORM_ID), false);
  assert.match(src("pages/projects.tsx"), /<DeployPanel projectId=\{p\.id\} settings actionVariant="outline" targetRead=\{targets\} \/>/);
  assert.match(src("pages/work.tsx"), /<DeployPanel projectId=\{w\.projectId\} history=\{false\} actionVariant="outline" \/>/);
});

test("Y19b 배포 띠와 프로젝트 최근 실행 빈 칸은 공용 보조 버튼 스타일을 쓰고 배포 초점 목적지는 남는다", () => {
  for (const opts of [{ settings: true }, { history: false }]) {
    const panel = deployPanel({ ...opts, hasRepo: false, actionVariant: "outline" }) as Node;
    const body = panel.children[0] as Node;
    assert.match(body.props.className, /\bsecondary-actions\b/);
    const focus = nodes(body).find(n => n.props.id === deployGuide.DEPLOY_FORM_ID)!;
    assert.equal(focus.props.tabIndex, -1);
    const need = nodes(focus).find(n => n.type === "NeedBox")!;
    assert.equal(need.props.need.actions[0].label, "저장소 붙이기");
    assert.equal(need.props.need.actions[0].preset.projectId, "p");
    const standalone = deployPanel({ ...opts, hasRepo: false }) as Node;
    assert.doesNotMatch((standalone.children[0] as Node).props.className, /\bsecondary-actions\b/);
  }
  const style = src("index.css");
  assert.match(style, /\.secondary-actions \[data-slot="button"\]\[data-variant="default"\] \{[^}]*border-color: var\(--border\);[^}]*background-color: var\(--card\);/);
  const { mocks } = directory();
  const projectView = projectPage(mocks);
  const section = projectView.find(n => n.type === "Section" && n.props.title === "최근 실행")!;
  assert.match(section.props.className, /\bsecondary-actions\b/);
  const primary = projectView.filter(n => (n.type === "Button" || n.type === "ActionButton") && variantOf(n) === "default");
  assert.deepEqual(primary, buttons(projectView.find(n => n.type === "StatusStrip")?.props.action));
  assert.deepEqual(primary.map(text), ["결정 보기"]);
});

const draft = { title: "이슈", body: "본문", kind: "task", priority: "P2" };
const question = { role: "assistant", text: "질문", question: { text: "어떻게 할까요?", options: [{ label: "그대로", description: "" }], recommended: 0 } };
const openChat = { id: "chat", purpose: "work", projectId: "p", status: "open", asked: 1, maxAsk: 20, busy: null, chat: [question], missing: [], slotLabels: {} };
const refinement = { version: 3, title: "원문", body: "", kind: "task", priority: "P2" };

test("Y19b 두 상세 대화는 시작·Grilling·전송·초안 제출을 테두리형으로 그린다", () => {
  assert.match(src("pages/work.tsx"), /<ExistingWorkChat titled=\{false\} key=\{w\.id\} work=\{w\}/);
  assert.match(src("pages/org.tsx"), /<AgentWorkChat key=\{a\.id\} agentId=\{a\.id\} list=\{chatList\} \/>/);
  const mocks = { "@/components/common": fields, "@/lib/clarify": clarify };
  const chat = load("components/clarify-chat.tsx", mocks);
  const draftCard = load("components/work-draft-card.tsx", mocks);
  const work = { id: "w", projectId: "p", assigneeAgentId: "lead", source: "local", status: "todo" };
  function draw(component: "AgentWorkChat" | "ExistingWorkChat", sessions: unknown[], canChat = true) {
    const list = { data: { canChat, sessions }, error: null, reload: noop };
    const view = load("components/work-chat.tsx", {
      ...mocks, "@/components/clarify-chat": chat, "@/components/work-draft-card": draftCard,
      "@/hooks/use-directory": { useDir: () => ({ agents: [lead] }) },
      "@/hooks/use-api": { useApi: () => list },
    });
    return buttons(view[component]({ work, agentId: "lead", list, onSaved: noop }));
  }
  for (const component of ["AgentWorkChat", "ExistingWorkChat"] as const) {
    const refine = component === "ExistingWorkChat" ? refinement : undefined;
    const views = [
      [draw(component, []), [refine ? "질문으로 이슈 다듬기" : "대화 시작"]],
      [draw(component, [{ ...openChat, refinement: refine }]), ["보내기", "그대로(추천)"]],
      [draw(component, [{ ...openChat, status: "drafted", draft, refinement: refine }]), [refine ? "같은 이슈에 저장" : "위임"]],
    ] as const;
    for (const [actions, labels] of views) {
      assert.equal(actions.filter(n => variantOf(n) === "default").length, 0, component);
      for (const label of labels) assert.ok(actions.some(n => text(n).trim() === label && n.props.variant === "outline"), label);
    }
    assert.equal(draw(component, [{ ...openChat, refinement: refine }], false).some(n => text(n).trim() === "보내기"), false);
  }
  const standalone = buttons(chat.ClarifyChat({ session: openChat, onSend: noop }));
  assert.ok(standalone.some(n => text(n).trim() === "보내기" && variantOf(n) === "default"));
  assert.ok(standalone.some(n => text(n).trim() === "그대로(추천)" && variantOf(n) === "default"));
});
