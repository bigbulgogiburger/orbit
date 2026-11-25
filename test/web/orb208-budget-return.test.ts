import { fieldParts } from "../helpers/field-parts.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as confirmLib from "../../ui/src/lib/confirm.ts";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { permitMock } from "../helpers/permit-mock.ts";
import * as budgetView from "../../ui/src/lib/budget-view.ts";
import * as format from "../../ui/src/lib/format.ts";
// 예산 화면이 권한(ORB-299)을 위해 읽는 목록·정책 범위 판단 — 진짜 순수 함수와 빈 목록
const budgetDir = { useDir: () => ({ ready: true, projects: [], agents: [], agentOf: () => undefined, myRoles: {} }) };
const budgetDeps = { "@/lib/format": format, "@/hooks/use-directory": budgetDir, "@/hooks/use-permit": permitMock({ useStore: () => person }, budgetDir), "@/lib/budget-view": budgetView };
const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
type VNode = { type: any; props: Record<string, any>; children: any[] };
const loose = new Proxy({}, { get: (_, k) => k === "__esModule" ? false : String(k) });
function load(file: string, mocks: Record<string, unknown> = {}, extra = "", globals: Record<string, unknown> = {}) {
  const module = { exports: {} as Record<string, any> };
  const state: any[] = []; let index = 0; const effects: (() => void)[] = [];
  const react = { useId: () => "chat-answer", useState(v: any) { const k = index++; if (!(k in state)) state[k] = typeof v === "function" ? v() : v; return [state[k], (x: any) => state[k] = typeof x === "function" ? x(state[k]) : x]; }, useEffect(f: () => void) { effects.push(f); }, useRef: (v: unknown) => ({ current: v }), useCallback: (v: unknown) => v };
  runInNewContext(transformSync(ui(file) + extra, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Promise, Error, URLSearchParams, location: { hash: "#/budget" }, ...globals, Fragment: "Fragment", jsx: (type: unknown, props: any, ...children: any[]) => ({ type, props: props ?? {}, children }),
    require: (n: string) => n in mocks ? mocks[n] : n === "@/components/common" ? fieldParts : n === "@/hooks/use-permit" ? permitMock(mocks["@/lib/store"], mocks["@/hooks/use-directory"]) : n === "react" ? react : n === "cn" ? { cn: (...xs: any[]) => xs.filter(Boolean).join(" ") } : n === "@/lib/confirm" ? confirmLib : loose,
  });
  return { exports: module.exports, render(name: string, props: any) { index = 0; const tree = module.exports[name](props); for (const f of effects.splice(0)) f(); return tree; } };
}
function nodes(n: any): VNode[] {
  if (Array.isArray(n)) return n.flatMap(nodes);
  if (n === null || typeof n !== "object" || !("children" in n)) return [];
  if (typeof n.type === "function") return nodes(n.type({ ...n.props, children: n.children }));
  return [n, ...n.children.flatMap(nodes)];
}
function text(n: any): string {
  if (n === null || n === undefined || typeof n === "boolean") return "";
  if (Array.isArray(n)) return n.map(text).join("");
  return typeof n === "object" ? text(n.children) : String(n);
}
/** 예산 머리 버튼 줄에서 '대화로 돌아가기' — ORB-266 이 같은 줄에 「정책 만들기」를 더했다. */
function backButton(v: VNode): VNode | undefined {
  return nodes(v.children[0].props.actions).find((n) => typeof n.props?.onClick === "function" && text(n) === "대화로 돌아가기");
}
import * as clarify from "../../ui/src/lib/clarify.ts";
import * as route from "../../ui/src/lib/route.ts";
function store() { return load("lib/store.ts", { react: { useSyncExternalStore: (_s: unknown, read: () => unknown) => read() }, "./route": route }).exports; }
const person = { person: { id: "p1", role: "owner" }, bootId: "boot" };
const session = (fields: Record<string, unknown> = {}) => ({ id: "clr-a-12345678", purpose: "work", projectId: "p", agentId: "a", status: "open", busy: null, asked: 0, maxAsk: 20, missing: [], slotLabels: {}, chat: [], ...fields });
function chat(s: unknown, readOnly = false) { return nodes(load("components/clarify-chat.tsx", { "@/lib/clarify": clarify, "@/lib/store": { toast() {}, rememberChatReturn() {} } }).render("ClarifyChat", { session: s, readOnly, onSend: async () => {} })); }
const held = { role: "assistant", held: true, code: "BUDGET_UNSET", text: "예산 없어서 멈췄어요" };
test("마지막 막힘은 목록 밖 띠 하나, 말풍선 없음", () => { const r = chat(session({ chat: [held] })); assert.equal(r.filter(x => x.type === "Notice").length, 1); assert.equal(r.filter(x => x.type === "Prose" && x.props.text === held.text).length, 0); assert.equal(r.filter(x => x.type === "a" && x.props.href === "#/budget").length, 1); });
test("지난 막힘 줄은 기록 보존", () => { const r = chat(session({ chat: [held, { role: "human", text: "다시" }] })); assert.equal(r.filter(x => x.type === "Notice").length, 0); assert.ok(r.some(x => x.type === "Prose" && x.props.text === held.text)); });
test("읽기 전용은 말풍선 기록만", () => { const r = chat(session({ chat: [held] }), true); assert.equal(r.filter(x => x.type === "Notice").length, 0); assert.ok(r.some(x => x.type === "Prose" && x.props.text === held.text)); });
test("모르는 코드도 이유 한 번, 예산 링크는 없음", () => { const r = chat(session({ chat: [{ ...held, code: "FUTURE" }] })); assert.equal(r.filter(x => x.type === "Notice").length, 1); assert.equal(r.filter(x => x.type === "a").length, 0); });
test("이슈 대화 왕복은 같은 세션을 메모리에서만 전달", () => { const s = store(); s.sessionStore.set(person); assert.equal(s.rememberChatReturn(session(), "#/agents/a"), true); assert.equal(s.beginChatReturn(), "#/agents/a"); assert.equal(s.chatReturnStore.get().sessionId, session().id); assert.equal(s.chatReturnStore.get().returning, true); });
test("ORB-349 existing-request Grilling can visit budget and return only to its own issue", () => {
  const s = store(); s.sessionStore.set(person);
  const request = session({ workItemId: "work-349", refinement: { version: 1, title: "요청", body: "원문", kind: "incident", priority: "P2" } });
  assert.equal(s.rememberChatReturn(request, "#/work/work-349"), true);
  assert.equal(s.beginChatReturn(), "#/work/work-349");
  assert.equal(s.chatReturnStore.get().sessionId, request.id);
  s.clearChatReturn();
  for (const href of ["#/work/other", "#/work", "#/agents/a", "#/budget", "https://example.invalid"]) assert.equal(s.rememberChatReturn(request, href), false, href);
  assert.equal(s.chatReturnStore.get(), null);
  assert.equal(s.rememberChatReturn(session(), "#/work/work-349"), false, "new-work chat has no existing request");
});
test("ORB-349 budget return reads the same existing-request chat without posting", () => {
  const s = store(); s.sessionStore.set(person);
  const request = session({ workItemId: "work-349", refinement: { version: 1, title: "요청", body: "원문", kind: "incident", priority: "P2" } });
  s.rememberChatReturn(request, "#/work/work-349"); s.beginChatReturn();
  const posts: unknown[] = [];
  const h = load("components/work-chat.tsx", {
    "@/lib/clarify": clarify, "@/lib/store": { ...s, toast() {} },
    "@/hooks/use-permit": { usePermit: () => ({ why: () => null }) },
    "@/hooks/use-directory": { useDir: () => ({ agents: [], leadOf: () => undefined }) },
    "@/hooks/use-api": { useApi: () => ({ data: { canChat: false, sessions: [request] }, error: null, reload() {} }) },
    "@/lib/api": { enc: encodeURIComponent, post: (...x: unknown[]) => posts.push(x) },
  }, "", { location: { hash: "#/work/work-349" } });
  const r = nodes(h.render("ExistingWorkChat", { work: { id: "work-349", projectId: "p", assigneeAgentId: null, source: "local", status: "todo" }, onSaved() {} }));
  const chat = r.find(n => n.type === "ClarifyChat")!;
  assert.equal(chat.props.session.id, request.id);
  assert.equal(chat.props.readOnly, true);
  assert.equal(s.chatReturnStore.get(), null);
  assert.equal(posts.length, 0);
});
test("만들기 대화 왕복도 같은 세션, 복귀 뒤 창 열기", () => { const s = store(); s.sessionStore.set(person); s.rememberChatReturn(session({ purpose: "agent", agentId: null }), "#/"); s.beginChatReturn(); assert.equal(s.restoreAgentChat("#/"), true); assert.equal(s.createStore_.get().preset.resumeClarifyId, session().id); assert.equal(s.chatReturnStore.get(), null); });
test("해시 이동 전에는 만들기 창을 열지 않음", () => { const s = store(); s.sessionStore.set(person); s.rememberChatReturn(session({ purpose: "agent", agentId: null }), "#/"); s.beginChatReturn(); assert.equal(s.restoreAgentChat("#/budget"), false); assert.equal(s.createStore_.get(), null); assert.equal(s.restoreAgentChat("#/"), true); });
test("외부·모르는 길·다른 에이전트 복귀 거절", () => { const s = store(); s.sessionStore.set(person); for (const href of ["https://example.invalid", "#/missing", "#/agents/b", "#/budget"]) assert.equal(s.rememberChatReturn(session(), href), false); assert.equal(s.chatReturnStore.get(), null); });
test("로그인한 사람이 바뀌면 복귀 정보 없음", () => { const s = store(); s.sessionStore.set(person); s.rememberChatReturn(session(), "#/agents/a"); s.sessionStore.set({ ...person, person: { id: "p2" } }); assert.equal(s.chatReturnStore.get(), null); });
test("서버 재시작 세션도 복귀 정보 비움", () => { const s = store(); s.sessionStore.set(person); s.rememberChatReturn(session(), "#/agents/a"); s.sessionStore.set({ ...person, bootId: "new" }); assert.equal(s.chatReturnStore.get(), null); });
test("새 대화 시작·복귀 완료 때 지움", () => { const s = store(); s.sessionStore.set(person); s.rememberChatReturn(session(), "#/agents/a"); s.clearChatReturn(); assert.equal(s.chatReturnStore.get(), null); assert.match(ui("components/work-chat.tsx"), /clearChatReturn\(/); });
test("새로고침에 해당하는 새 모듈에는 복귀 정보 없음", () => { const s = store(); s.sessionStore.set(person); s.rememberChatReturn(session(), "#/agents/a"); assert.equal(store().chatReturnStore.get(), null); });
test("권한 철회·닫힌 대화는 자동 시작·재전송 없이 서버 읽기", () => { const s = ui("components/agent-builder.tsx"); assert.match(s, /resumeClarifyId/); assert.match(s, /readOnly=\{session\.status !== "open"\}/); assert.match(ui("pages/budget.tsx"), /대화로 돌아가기/); assert.match(ui("app.tsx"), /restoreAgentChat/); assert.doesNotMatch(ui("lib/store.ts").slice(ui("lib/store.ts").indexOf("type ChatReturn")), /localStorage|sessionStorage|\bpost\(/); });

import * as brains from "../../ui/src/lib/brains.ts";
function builderResume(returned: unknown, error: Error | null = null) {
 const requests: string[] = []; const posts: unknown[] = [];
 const h = load("components/agent-builder.tsx", { "@/lib/clarify": clarify, "@/lib/brains": brains, "@/lib/api": { enc: encodeURIComponent, post: (...x: unknown[]) => { posts.push(x); return Promise.resolve({}); } }, "@/hooks/use-directory": { useDir: () => ({ projects: [] }) }, "@/hooks/use-api": { useApi: (p: string | null) => { if (p) requests.push(p); return { data: p?.startsWith("/api/clarify/") ? returned : p === "/api/brains" ? { brains: [] } : undefined, error: p?.startsWith("/api/clarify/") ? error : null }; } }, "@/lib/store": { useStore: () => person, sessionStore: {}, clearChatReturn() {}, toast() {}, createDirtyStore: { set() {} } } });
 const render = () => nodes(h.render("AgentBuilder", { projectId: "p", resumeClarifyId: session().id, onDraft() {}, onFormInstead() {} }));
 render(); return { tree: render(), requests, posts };
}
test("만들기 창은 복귀 id를 GET으로 읽고 같은 세션을 그림", () => { const r = builderResume(session({ purpose: "agent", agentId: null })); const chat = r.tree.find(n => n.type === "ClarifyChat")!; assert.equal(chat.props.session.id, session().id); assert.equal(chat.props.readOnly, false); assert.equal(r.requests.filter(p => p.startsWith("/api/clarify/")).length, 1); assert.equal(r.posts.length, 0); });
test("닫힌 만들기 대화는 복귀해도 읽기만, 자동 새 대화 없음", () => { const r = builderResume(session({ purpose: "agent", agentId: null, status: "closed" })); assert.equal(r.tree.find(n => n.type === "ClarifyChat")!.props.readOnly, true); assert.equal(r.posts.length, 0); });
test("만들기 권한 철회 403은 설명만, 새 시작 양식 없음", () => { const r = builderResume(undefined, new Error("권한이 없어요")); assert.ok(r.tree.some(n => n.type === "Notice" && /권한/.test(text(n)))); assert.equal(r.tree.some(n => n.type === "form" || n.type === "ClarifyChat"), false); assert.equal(r.posts.length, 0); });
test("잘못된 목적·id의 응답은 복원하지 않음", () => { for (const fields of [{ purpose: "work" }, { purpose: "agent", id: "other" }]) { const r = builderResume(session(fields)); assert.equal(r.tree.some(n => n.type === "ClarifyChat"), false); assert.match(text(r.tree), /확인하지 못/); } });
test("이슈 대화 복귀는 목록의 다른 열린 대화 대신 지정 세션", () => {
 const s = store(); s.sessionStore.set(person); s.rememberChatReturn(session(), "#/agents/a"); s.beginChatReturn();
 const posts: unknown[] = [];
 const h = load("components/work-chat.tsx", {
  "@/lib/clarify": clarify,
  "@/lib/store": { ...s, toast() {} },
  "@/lib/api": { enc: encodeURIComponent, post: (...x: unknown[]) => posts.push(x) },
 });
 const list = { data: { canChat: false, sessions: [session({ id: "other" }), session()] }, error: null, loading: false, refreshing: false, reload() {} };
 for (let i = 0; i < 2; i++) {
  const chat = nodes(h.render("AgentWorkChat", { agentId: "a", list })).find(n => n.type === "ClarifyChat");
  assert.ok(chat);
  assert.equal(chat.props.session.id, session().id);
  assert.equal(chat.props.readOnly, true);
  assert.equal(s.chatReturnStore.get(), null);
 }
 assert.deepEqual(posts, []);
});
test("예산 저장 후에도 돌아가기 버튼 유지, 누를 때만 이동", () => { const s = store(); s.sessionStore.set(person); s.rememberChatReturn(session(), "#/agents/a"); const moved: string[] = []; let saved = false;
 const h = load("pages/budget.tsx", { ...budgetDeps, "@/lib/store": s, "@/hooks/use-route": { go: (p: string) => moved.push(p) }, "@/lib/api": { enc: encodeURIComponent }, "@/hooks/use-api": { useApi: () => ({ data: { policies: [], incidents: [], unset: { global: false }, month: { key: "2026-11" }, totals: { month: {}, byBrain: [], byProject: [] }, saved }, error: null }) } });
 const first = h.render("BudgetPage", {}) as VNode; assert.ok(backButton(first), "대화로 돌아가기 버튼이 없다"); saved = true; const after = h.render("BudgetPage", {}) as VNode; assert.equal(moved.length, 0); backButton(after)!.props.onClick(); assert.deepEqual(moved, ["#/agents/a"]); });

test("해시 없는 첫 홈에서도 예산 복귀 주소 보존", () => { const s = store(); s.sessionStore.set(person); assert.equal(s.rememberChatReturn(session({ purpose: "agent", agentId: null }), ""), true); assert.equal(s.beginChatReturn(), "#/"); assert.equal(s.restoreAgentChat("#/"), true); });

/** effect의 의존성과 정리를 지키며 실제 EventTarget의 hashchange를 다음 task에 보낸다. */
function effects() {
 const slots: { deps: unknown[]; cleanup?: (() => void) | undefined }[] = []; let cursor = 0; const pending: (() => void)[] = [];
 return { react: { useState: (v: unknown) => [v, () => {}], useEffect(f: () => void | (() => void), deps: unknown[]) { const k = cursor++; const before = slots[k]; if (!before || deps.some((v, i) => !Object.is(v, before.deps[i]))) pending.push(() => { before?.cleanup?.(); slots[k] = { deps, cleanup: f() || undefined }; }); } }, render(f: () => void) { cursor = 0; f(); for (const fn of pending.splice(0)) fn(); }, cleanup() { slots.forEach(s => s.cleanup?.()); } };
}
async function navigationReturn(appSource = ui("app.tsx")) {
 const s = store(); s.sessionStore.set(person); s.rememberChatReturn(session({ purpose: "agent", agentId: null }), "#/");
 const events: string[] = []; const browser = new EventTarget(); const appEffects = effects(); const dialogEffects = effects();
 let hash = "#/budget"; let task: ReturnType<typeof setTimeout> | undefined;
 const location = { get hash() { return hash; }, set hash(next: string) { if (hash === next) return; hash = next; task = setTimeout(() => browser.dispatchEvent(new Event("hashchange")), 0); } };
 const window = { addEventListener: browser.addEventListener.bind(browser), removeEventListener: browser.removeEventListener.bind(browser), scrollTo() {} };
 const document = { title: "", hidden: false, documentElement: { dataset: {} }, getElementById: () => null, addEventListener() {}, removeEventListener() {} };
 const module = { exports: {} as Record<string, any> };
 runInNewContext(transformSync(appSource, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, { module, exports: module.exports, Promise, location, document, window, Fragment: "Fragment", jsx: (type: unknown, props: unknown, ...children: unknown[]) => ({ type, props, children }), require(n: string) { if (n === "react") return appEffects.react; if (n === "@/lib/store") return s; if (n === "@/hooks/use-route") return { useRoute: () => route.parseHash(location.hash) }; if (n === "@/components/app-sidebar") return { navLabelOf: () => "예산" }; return loose; } });
 const close = load("hooks/use-hash-close.ts", { react: dialogEffects.react }, "", { window });
 const go = load("hooks/use-route.ts", { "@/lib/route": route }, "", { window, location }).exports.go as (href: string) => void;
 const renderApp = () => appEffects.render(() => module.exports.App());
 const renderDialog = () => dialogEffects.render(() => close.exports.useHashClose(s.createStore_.get() !== null, (open: boolean) => { if (!open) s.closeCreate(); }));
 browser.addEventListener("hashchange", () => { events.push("hashchange"); renderApp(); });
 const unsubDialog = s.createStore_.subscribe(() => { events.push(s.createStore_.get() ? "open" : "close"); renderDialog(); });
 const unsubBack = s.chatReturnStore.subscribe(renderApp);
 renderApp(); renderDialog();
 try {
  const finished = new Promise<void>(resolve => browser.addEventListener("hashchange", () => setImmediate(resolve), { once: true }));
  const href = s.beginChatReturn(); assert.equal(href, "#/"); go(href);
  // location은 즉시 목적지여도 hashchange가 아직 안 온 시점이 반드시 있다.
  await Promise.resolve();
  const beforeEvent = s.createStore_.get();
  await finished;
  return { events, beforeEvent, intent: s.createStore_.get(), back: s.chatReturnStore.get() };
 } finally { if (task) clearTimeout(task); unsubDialog(); unsubBack(); appEffects.cleanup(); dialogEffects.cleanup(); }
}
test("예산 → 만들기 복귀는 실제 hashchange를 지난 뒤 열리고 닫히지 않음", async () => {
 const r = await navigationReturn();
 assert.equal(r.beforeEvent, null, "hashchange 전에 창을 열었어요");
 assert.equal(r.intent?.preset.resumeClarifyId, session().id, "뒤늦은 hashchange가 복원 창을 닫았어요");
 assert.deepEqual(r.events, ["hashchange", "open"]);
 assert.equal(r.back, null, "복원이 끝난 뒤에만 복귀 정보를 비워요");
});
test("예산 화면에서 연 만들기 대화도 그 자리 예산 설정 뒤 같은 세션으로 복귀", () => {
 const s = store(); s.sessionStore.set(person); s.openCreate("agent");
 assert.equal(s.rememberChatReturn(session({ purpose: "agent", agentId: null }), "#/budget"), true);
 assert.equal(s.createStore_.get(), null, "원래 창을 닫아 예산 칸을 쓸 수 있어요");
 const moves: string[] = [];
 const h = load("pages/budget.tsx", { ...budgetDeps, "@/lib/store": s, "@/hooks/use-route": { go: (p: string) => moves.push(p) }, "@/hooks/use-api": { useApi: () => ({ data: { policies: [], incidents: [], unset: { global: false }, month: { key: "2026-11" }, totals: { month: {}, byBrain: [], byProject: [] } }, error: null }) } });
 const view = h.render("BudgetPage", {}) as VNode;
 backButton(view)!.props.onClick();
 assert.deepEqual(moves, [], "같은 주소로는 hashchange를 기다리지 않아요");
 assert.equal(s.createStore_.get()?.preset.resumeClarifyId, session().id);
 assert.equal(s.chatReturnStore.get(), null);
});

// ── ORB-262 — 고른 값(프로젝트·검색어·탭·달)을 주소에 남겨 뒤로가기로 돌아와도 그대로 ──
import { parseHash as parseHash262, withQuery } from "../../ui/src/lib/route.ts";
test("ORB-262 withQuery: 길은 그대로 질의 칸만 바꾸고, 빈 값·null 은 칸을 뺀다", () => {
  assert.equal(withQuery("#/memory", { project: "prj-1", q: "TypeError" }), "#/memory?project=prj-1&q=TypeError");
  assert.equal(withQuery("#/memory?project=prj-1&q=x", { q: "" }), "#/memory?project=prj-1");
  assert.equal(withQuery("#/sism?tab=time", { month: "2026-10" }), "#/sism?tab=time&month=2026-10");
  assert.equal(withQuery("", { feed: "alert" }), "#/?feed=alert");
  assert.equal(withQuery("#/?feed=alert", { feed: null }), "#/");
  const back = parseHash262(withQuery("#/memory", { project: "prj 1", q: "결제 실패" }));
  assert.equal(back.name, "memory"); assert.equal(back.query.get("project"), "prj 1"); assert.equal(back.query.get("q"), "결제 실패");
  assert.equal(parseHash262(withQuery("#/", { feed: "alert" })).name, "home");
});
/** 진짜 use-route.ts 의 useQueryState — 주소(location.hash)를 replaceState 로 바꾸는지, 다시 열 때 주소에서 읽는지. */
function queryHook(hash: string) {
  const loc = { hash }; const replaced: string[] = [];
  const history = { state: null, replaceState(_s: unknown, _t: string, url: string) { replaced.push(url); loc.hash = url; } };
  const module = { exports: {} as Record<string, any> };
  let slot: unknown[] = []; let i = 0;
  const react = { useState: (init: any) => { const k = i++; if (!(k in slot)) slot[k] = typeof init === "function" ? init() : init; return [slot[k], (v: any) => { slot[k] = v; }]; }, useSyncExternalStore: (_s: unknown, r: () => unknown) => r() };
  const route = { parseHash: parseHash262, withQuery };
  runInNewContext(transformSync(ui("hooks/use-route.ts"), { loader: "ts", format: "cjs" }).code, { module, exports: module.exports, location: loc, history, window: { addEventListener() {}, removeEventListener() {} }, require: (n: string) => n === "react" ? react : n === "@/lib/route" ? route : loose });
  /** 한 번 그리기 — 훅을 부른 순서대로 자리를 쓴다(React 와 같음). */
  const render = (keys: [string, string][]) => { i = 0; return keys.map(([k, init]) => module.exports.useQueryState(k, init) as [string, (v: string) => void]); };
  return { render, loc, replaced, reopen() { slot = []; } };
}
test("ORB-262 useQueryState: 고르면 지금 주소에 남고(기록은 안 늘림), 뒤로가기로 다시 열면 그 값 - 기본값이면 칸을 뺀다", () => {
  const h = queryHook("#/memory");
  const KEYS: [string, string][] = [["project", ""], ["q", ""]];
  assert.deepEqual(h.render(KEYS).map(([v]) => v), ["", ""]);
  h.render(KEYS)[0]![1]("prj-e2e"); h.render(KEYS)[1]![1]("TypeError");
  assert.equal(h.loc.hash, "#/memory?project=prj-e2e&q=TypeError");
  // 「일감 보기」 → 다른 화면 → 뒤로가기: 화면이 새로 열리며 주소에서 읽는다.
  h.reopen();
  assert.deepEqual(h.render(KEYS).map(([v]) => v), ["prj-e2e", "TypeError"]);
  const home = queryHook("#/"); const FEED: [string, string][] = [["feed", "all"]];
  home.render(FEED)[0]![1]("notice"); assert.equal(home.loc.hash, "#/?feed=notice");
  home.render(FEED)[0]![1]("all"); assert.equal(home.loc.hash, "#/", "기본 탭이면 주소를 깨끗하게");
  assert.equal(home.replaced.length, 2);
});
test("ORB-262 메모리·홈·공수 화면이 고른 값을 useQueryState 로 둔다", () => {
  const mem = ui("pages/memory.tsx");
  for (const k of ['useQueryState("q", "")', 'useQueryState("kind", "")', 'useQueryState("project", "")']) assert.ok(mem.includes(k), k);
  assert.match(mem, /const \[draft, setDraft\] = useState\(q\);/, "돌아왔을 때 검색 칸에도 그 낱말");
  assert.match(ui("pages/home.tsx"), /useQueryState\("feed", "all"\)/);
  const sism = ui("pages/sism.tsx");
  assert.match(sism, /useQueryState\("project", ""\)/); assert.match(sism, /useQueryState\("month", thisMonth\(\)\)/);
});
