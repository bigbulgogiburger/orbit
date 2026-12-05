// ORB-538 화면 - (R6) 확인한 「닫기」만 서버 대화를 닫는다(confirm 순수 함수 + 만들기 창 소스 · 동작), (R5) 감사 기록 화면이
// 서버 prefix 로 거르고 next 를 before 로 이어 읽는다(실제 페이지를 그려 부른 주소를 본다).
// 되돌리면 빨개지는 곳: closeAsk 의 closeChat · chatToClose · create-dialogs step 의 /close 부름 · noteBuilderChat 의 돌아온 id 닫기 ·
// settings 의 auditPath(prefix) · auditKinds 묶음 · 이어 읽기 effect(before).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import { type BuilderChat, chatToClose, closeAsk, CLOSE_CHAT_FAILED } from "../../ui/src/lib/confirm.ts";

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const req = createRequire(new URL("../../ui/package.json", import.meta.url));
const React = req("react");
const { renderToStaticMarkup } = req("react-dom/server");
const h = React.createElement;

test("ORB-538 closeAsk: 확인한 「닫기」(confirm)만 서버 대화를 닫는다 - 깨끗하게 닫히거나 묻기 · 계속 쓰기는 닫지 않는다", () => {
  assert.equal(closeAsk("confirm", true).closeChat, true);
  assert.equal(closeAsk("confirm", true).close, true);
  assert.equal(closeAsk("request", false).close, true, "빈 대화는 그냥 닫힌다");
  assert.equal(closeAsk("request", false).closeChat, false, "확인 없이 깨끗하게 닫히는 창은 이어 하기 대상 - 서버 대화를 닫지 않는다");
  assert.equal(closeAsk("request", true).closeChat, false);
  assert.equal(closeAsk("keep", true).closeChat, false);
  assert.equal(closeAsk("clean", false).closeChat, false);
});

test("ORB-538 chatToClose: id 를 알면 그 id, 첫 요청이 돌아오는 중이면 돌아오면 닫기 표시, 없으면 아무것도", () => {
  assert.deepEqual(chatToClose({ id: "clr-1" }), { id: "clr-1", token: null, next: null });
  assert.deepEqual(chatToClose({ starting: true, token: 7 }), { id: null, token: 7, next: null });
  assert.deepEqual(chatToClose({ gone: 7 }), { id: null, token: null, next: null });
  assert.deepEqual(chatToClose(null), { id: null, token: null, next: null });
});

test("ORB-538 만들기 창: step 의 확인 닫기가 chatToClose 결과로 /api/clarify/<id>/close 를 부르고, 실패는 알림만", () => {
  const d = ui("components/create-dialogs.tsx");
  assert.match(d, /const r = closeAsk\(ev, dirty\);[\s\S]{0,400}if \(r\.closeChat\) \{\s*closeBuilderChat\(\);\s*\}\s*if \(r\.close\) closeCreate\(\);/);
  assert.match(d, /function closeBuilderChat\(\): void \{\s*const target = chatToClose\(builderChatStore\.get\(\)\);\s*builderChatStore\.set\(target\.next\);\s*if \(target\.id !== null\) closeChatOnServer\(target\.id\);\s*if \(target\.token !== null\) closeWhenStarted\.add\(target\.token\);/);
  assert.match(d, /function closeChatOnServer\(id: string\): void \{\s*void post\(`\/api\/clarify\/\$\{enc\(id\)\}\/close`, \{\}\)\.catch\(\(\) => toast\(CLOSE_CHAT_FAILED, "warn"\)\);/);
  assert.match(d, /<AgentBuilder[\s\S]{0,200}onChat=\{noteBuilderChat\}/);
  const b = ui("components/agent-builder.tsx");
  assert.match(b, /onChat\?\.\(chatId === null \? null : \{ id: chatId \}\);/, "열린 대화 id 를 알린다");
  assert.match(b, /const token = \+\+startSeq;\s*onChat\?\.\(\{ starting: true, token \}\);[\s\S]{0,300}post<TurnReply>\("\/api\/clarify"[\s\S]{0,200}onChat\?\.\(s !== null \? \{ id: s\.id, token \} : \{ gone: token \}\);/, "첫 요청 전후로 같은 번호로 알린다");
});

test("ORB-538 noteBuilderChat: 첫 요청 중 닫기를 확인했으면 돌아온 id 로 닫고, 다음 창의 대화가 앞 표시를 덮지 않는다(Codex r1)", async () => {
  const d = ui("components/create-dialogs.tsx");
  const piece = d.slice(d.indexOf("function closeChatOnServer"), d.indexOf("function AgentCreate"));
  const posts: string[] = [];
  const toasts: string[] = [];
  let failNext = false;
  let value: BuilderChat = null;
  const store = { get: () => value, set: (v: BuilderChat) => { value = v; } };
  const mod = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(`${piece}\nmodule.exports = { noteBuilderChat, closeChatOnServer, closeBuilderChat };`, { loader: "ts", format: "cjs" }).code, {
    module: mod, builderChatStore: store, chatToClose, enc: encodeURIComponent, CLOSE_CHAT_FAILED,
    post: (p: string) => { posts.push(p); return failNext ? Promise.reject(new Error("x")) : Promise.resolve({}); },
    toast: (t: string, tone: string) => toasts.push(`${tone}:${t}`),
  });
  const { noteBuilderChat } = mod.exports;
  // 보통: 알린 id 를 적어 둔다(닫지 않는다)
  noteBuilderChat({ id: "clr-a" });
  assert.deepEqual(value, { id: "clr-a" });
  assert.deepEqual(posts, []);
  const { closeBuilderChat } = mod.exports;
  // 확인한 닫기 - id 를 알면 바로 닫는다
  closeBuilderChat();
  assert.deepEqual(posts, ["/api/clarify/clr-a/close"]);
  assert.equal(value, null);
  // A 의 첫 요청 중 닫기 확인 → 창이 사라지며 빈 알림 → B 창이 새 요청 시작 → A 의 id 가 늦게 돌아온다
  noteBuilderChat({ starting: true, token: 1 });
  closeBuilderChat();
  noteBuilderChat(null);
  noteBuilderChat({ starting: true, token: 2 });
  noteBuilderChat({ id: "clr-b", token: 1 });
  assert.deepEqual(posts, ["/api/clarify/clr-a/close", "/api/clarify/clr-b/close"], "B 가 시작해도 A 는 돌아오는 대로 닫힌다");
  assert.deepEqual(value, { starting: true, token: 2 }, "A 의 늦은 응답이 B 의 표시를 지우지 않는다");
  // B 는 닫지 않았으니 돌아온 id 를 적어 둔다(닫지 않는다)
  noteBuilderChat({ id: "clr-c", token: 2 });
  assert.deepEqual(value, { id: "clr-c", token: 2 });
  assert.equal(posts.length, 2);
  // 첫 요청이 id 없이 끝나면(gone) 그 번호 표시도 지운다
  noteBuilderChat({ starting: true, token: 3 });
  closeBuilderChat();
  noteBuilderChat({ gone: 3 });
  noteBuilderChat({ id: "clr-x", token: 3 });
  assert.deepEqual(value, { id: "clr-x", token: 3 }, "끝난 요청 번호로는 다시 닫지 않는다");
  assert.equal(posts.length, 2);
  // 닫기를 확인하지 않은 A(10) 를 두고 탭을 바꿔 B(11) 를 시작 → A 의 늦은 응답이 B 표시를 덮지 않고, 확인한 닫기는 B 를 닫는다(Codex d1)
  noteBuilderChat({ starting: true, token: 10 });
  noteBuilderChat(null);
  noteBuilderChat({ starting: true, token: 11 });
  noteBuilderChat({ id: "clr-a10", token: 10 });
  assert.deepEqual(value, { starting: true, token: 11 }, "앞 창의 늦은 응답이 지금 창의 표시를 덮었다");
  closeBuilderChat();
  noteBuilderChat({ id: "clr-b11", token: 11 });
  assert.deepEqual(posts.slice(2), ["/api/clarify/clr-b11/close"], "닫기 확인이 지금 대화 대신 앞 대화를 닫았다");
  // 닫기 실패는 알림 하나(창은 이미 닫혔다)
  failNext = true;
  mod.exports.closeChatOnServer("clr-c");
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(toasts, [`warn:${CLOSE_CHAT_FAILED}`]);
});

// ── 감사 기록 화면 - 실제 settings.tsx 를 그린다. useEffect 는 그리는 자리에서 바로 돌려 이어 읽기 요청 주소를 잡는다 ──

type Drawn = { html: string; paths: string[]; gets: string[]; exports: Record<string, any> };
function drawSettings(data: Record<string, unknown>, seed: Record<number, unknown> = {}): Drawn {
  const paths: string[] = [];
  const gets: string[] = [];
  let index = 0;
  const node = (tag: string) => (p: any) => h(tag, { "data-title": typeof p.title === "string" ? p.title : undefined }, typeof p.title === "string" ? null : p.title ?? null, p.description ?? null, p.actions ?? null, p.action ?? null, p.children ?? null);
  const loose = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : node("div")) });
  const common = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : k === "ListRow" ? node("li") : k === "ListGroup" ? node("ul") : k === "Section" ? node("section") : node("div")) });
  const react = {
    ...React,
    useState: (initial: unknown) => { const i = index++; return [i in seed ? seed[i] : typeof initial === "function" ? (initial as () => unknown)() : initial, () => {}]; },
    useEffect: (f: () => unknown) => { f(); },
    useRef: (v: unknown) => ({ current: v }),
  };
  const mod = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(ui("pages/settings.tsx"), { loader: "tsx", jsx: "automatic", format: "cjs" }).code, {
    module: mod, exports: mod.exports, window: { scrollY: 0, scrollTo() {} }, requestAnimationFrame: () => 0,
    require(id: string) {
      if (id === "react") return react;
      if (id === "@/components/common") return common;
      if (id === "@/components/ui/button") return { Button: ({ children, disabled }: any) => h("button", { disabled }, children) };
      if (id === "@/components/ui/native-select") return { NativeSelect: ({ children, value }: any) => h("select", { value, onChange() {} }, children), NativeSelectOption: ({ children, value }: any) => h("option", { value }, children) };
      if (id === "@/hooks/use-api") return { useApi: (path: string) => { paths.push(path); return { data: data[path], error: null, loading: false, reload() {} }; } };
      if (id === "@/hooks/use-directory") return { useDir: () => ({ work: [], agentOf: () => undefined, projectOf: () => undefined, actor: (raw: string) => ({ name: raw, kind: "other" }) }) };
      if (id === "@/lib/store") return { sessionStore: {}, openCreate() {}, useStore: () => ({ person: { id: "me", role: "owner" } }) };
      if (id === "@/lib/api") return { enc: encodeURIComponent, get: (p: string) => { gets.push(p); return new Promise(() => {}); } };
      if (id.startsWith("@/lib/")) return req(fileURLToPath(new URL(`../../ui/src/${id.slice(2)}.ts`, import.meta.url)));
      if (id.startsWith("@/") || id === "lucide-react") return loose;
      return req(id);
    },
  });
  const html = renderToStaticMarkup(h(mod.exports.SettingsPage));
  return { html, paths, gets, exports: mod.exports };
}
const rows = (ids: number[], action: string) => ids.map((id) => ({ id, at: "2026-12-04T00:00:00.000Z", actor: "person:p", action, subject: `work-${id}`, detail: {} }));
const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from - i);

test("ORB-538 감사 화면: 종류를 고르면 서버에 prefix 로 묻고, 펼칠 줄이 읽은 줄보다 많으면 next 를 before 로 이어 읽는다", () => {
  // useState 순번: 0 종류 · 1 펼친 줄 수(돌아와서 되살린 값처럼 100)
  const first = "/api/audit?limit=80&prefix=work";
  const d = drawSettings({ "/api/people": { people: [] }, [first]: { entries: rows(range(500, 80), "work.create"), next: 421, prefixes: ["approval", "work"] } }, { 0: "work", 1: 100 });
  assert.ok(d.paths.includes(first), `prefix 로 묻지 않았다: ${d.paths.join(" | ")}`);
  assert.deepEqual(d.gets, [`${first}&before=421`]);
  assert.match(d.html, /읽는 중이에요…|더 보기/);
});

test("ORB-538 감사 화면: 모든 종류는 prefix 없이 80건, next 가 null 이면 이어 읽지 않고 「더 보기」도 없다", () => {
  const all = "/api/audit?limit=80";
  const d = drawSettings({ "/api/people": { people: [] }, [all]: { entries: rows(range(10, 10), "run.end"), next: null, prefixes: ["run"] } });
  assert.ok(d.paths.includes(all));
  assert.deepEqual(d.gets, []);
  assert.doesNotMatch(d.html, /더 보기/);
  // 다 읽었지만 펼칠 줄이 남으면 이어 읽지 않고 버튼만
  const many = drawSettings({ "/api/people": { people: [] }, [all]: { entries: rows(range(200, 80), "run.end"), next: 121, prefixes: ["run"] } });
  assert.deepEqual(many.gets, [], "펼친 20줄은 읽은 80줄 안이라 아직 읽지 않는다");
  assert.match(many.html, /더 보기/);
  assert.doesNotMatch(many.html, /최근 80건/, "'최근 80건' 은 더 이상 맞는 말이 아니다");
});

test("ORB-538 감사 화면: 종류 목록은 첫 쪽 줄이 아니라 서버의 전체 접두 목록으로, 한 이름에 든 접두는 쉼표로 함께", () => {
  const all = "/api/audit?limit=80";
  // 첫 쪽에는 run 줄뿐이어도 목록에는 서버가 준 접두가 다 나온다
  const d = drawSettings({ "/api/people": { people: [] }, [all]: { entries: rows([3, 2, 1], "run.end"), next: null, prefixes: ["approval", "run", "zzz-a", "zzz-b", "Bad.Shape"] } });
  const { auditKinds, auditPath } = d.exports;
  assert.match(d.html, /<option value="zzz-a,zzz-b">기타 기록<\/option>/);
  assert.match(d.html, /<option value="approval">/);
  assert.doesNotMatch(d.html, /Bad\.Shape/, "서버가 받지 않는 모양은 고르기에 넣지 않는다");
  assert.deepEqual(JSON.parse(JSON.stringify(auditKinds(["zzz-b", "zzz-a"]))), [{ label: "기타 기록", value: "zzz-a,zzz-b" }]);
  assert.equal(auditPath(""), "/api/audit?limit=80");
  assert.equal(auditPath("zzz-a,zzz-b"), "/api/audit?limit=80&prefix=zzz-a%2Czzz-b");
});

test("ORB-538 감사 화면: 첫 쪽이 새 줄로 다시 읽혀 이어 읽은 줄과 사이가 비면 그것을 안다(Codex r1)", () => {
  const all = "/api/audit?limit=80";
  const d = drawSettings({ "/api/people": { people: [] }, [all]: { entries: rows([3, 2, 1], "run.end"), next: null, prefixes: ["run"] } });
  const { auditGap } = d.exports;
  const ids = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => ({ id: from - i }));
  // 이어 읽은 것(그때 첫 쪽 240~161 + 160~1)과 새 첫 쪽 360~281: 280~241 을 아무도 읽지 않았다
  assert.equal(auditGap(ids(360, 281), 281, ids(240, 1)), true);
  // 딱 붙은 쪽(첫 쪽 240~161, 이어 읽은 것 240~1)은 틈이 아니다
  assert.equal(auditGap(ids(240, 161), 161, ids(240, 1)), false);
  // 새 첫 쪽이 이어 읽은 줄과 겹치면 사이가 없다
  assert.equal(auditGap(ids(200, 121), 121, ids(160, 1)), false);
  // 첫 쪽이 끝까지(next 없음)면 첫 쪽만으로 다 있다
  assert.equal(auditGap(ids(260, 181), null, ids(160, 1)), false);
  assert.equal(auditGap([], 5, ids(4, 1)), false);
});

test("ORB-538 감사 화면: 이어 읽기 응답이 돌아오기 전에 첫 쪽이 새로 읽혀 사이가 비면 그 응답을 버린다(Codex d1)", () => {
  const all = "/api/audit?limit=80";
  const d = drawSettings({ "/api/people": { people: [] }, [all]: { entries: rows([3, 2, 1], "run.end"), next: null, prefixes: ["run"] } });
  const { nextMore } = d.exports;
  const page = (from: number, to: number, next: number | null) => ({ entries: rows(range(from, from - to + 1), "run.end"), next });
  // 첫 쪽 240~161 + 이어 읽은 160~81 을 담고 before=81 로 보낸 요청이 80~1 로 돌아왔다
  const base = [...page(240, 161, 161).entries, ...page(160, 81, 81).entries];
  // 기다리는 사이 첫 쪽이 새 줄 100개로 340~261 이 됐다 → 260~241 을 아무도 읽지 않았다 → 버린다
  assert.equal(nextMore(page(340, 261, 261), all, base, page(80, 1, null)), null, "사이가 빈 채 끝까지 읽은 것으로 남았다");
  // 새 줄이 한 쪽보다 적으면(260~181) 담은 첫 쪽과 겹쳐 사이가 없다 - 담는다
  const kept = JSON.parse(JSON.stringify(nextMore(page(260, 181, 181), all, base, page(80, 1, null))));
  assert.equal(kept.entries.length, 240);
  assert.equal(kept.next, null);
  assert.equal(kept.path, all);
  // 첫 쪽이 그대로여도 담는다(딱 붙은 쪽은 틈이 아니다)
  assert.notEqual(nextMore(page(240, 161, 161), all, base, page(80, 1, null)), null);
  // 화면은 응답이 돌아올 때의 첫 쪽(firstRef)으로 이것을 부른다(ORB-542: 그때 종류가 그대로일 때만)
  assert.match(ui("pages/settings.tsx"), /firstRef\.current = audit\.data;[\s\S]{0,3000}\.then\(\(page\) => \{\s*if \(pathRef\.current === at && moreSeq\.current === seq\) setMore\(nextMore\(firstRef\.current, at, base, page\)\);\s*\}\)/);
});
