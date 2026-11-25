// ORB-245 같은 브라우저에서 다시 로그인한 뒤의 옛 탭 - 서버는 CSRF 불일치를 SESSION_CHANGED(한국어 문구, 비밀 없음)로,
// 화면은 그 코드를 받거나 창에 초점이 돌아올 때 사람이 바뀐 것을 알아채 띠·새로 고침 버튼을 띄우고 옛 신원을 보이지 않는다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { addPerson, createProject, listProjects } from "../../src/org/projects.ts";
import { SESSION_CHANGED_TEXT } from "../../src/web/server.ts";
import { ApiError, api, setCsrf, setOnSessionChanged } from "../../ui/src/lib/api.ts";
import { IDENTITY_CHECK, SESSION_CHANGED, checkSessionChange, sessionChangeOf, sessionChangeText } from "../../ui/src/lib/session-change.ts";
import { call, cleanup, login, memApp, serve } from "./helpers.ts";

after(cleanup);

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("ORB-245 서버: 다른 탭의 새 로그인 쿠키 + 옛 CSRF 는 403 SESSION_CHANGED, 한국어 문구, 비밀 값 없음 - 아무것도 바뀌지 않는다", async () => {
  const app = memApp();
  const approver = addPerson(app, { name: "결정자", role: "approver" }, "test");
  const owner = addPerson(app, { name: "주인" }, "test");
  createProject(app, { name: "알파" }, "test");
  const ws = await serve(app);
  const oldTab = await login(app, ws, approver.id);
  const newTab = await login(app, ws, owner.id); // 같은 브라우저: 쿠키가 새 사람 것으로 바뀜
  const r = await call(ws.port, "/api/projects", { method: "POST", headers: { cookie: newTab.cookie, "x-orbit-csrf": oldTab.csrf, "content-type": "application/json" }, body: { name: "옛 탭에서" } });
  assert.equal(r.status, 403);
  const err = (r.json as { error: { code: string; message: string } }).error;
  assert.equal(err.code, SESSION_CHANGED);
  assert.equal(err.message, SESSION_CHANGED_TEXT);
  assert.match(err.message, /다른 탭에서 로그인이 바뀌었어요 - 새로 고침해 주세요/);
  assert.doesNotMatch(err.message, /CSRF|토큰/);
  for (const secret of [oldTab.csrf, newTab.csrf, newTab.cookie.split("=")[1]!]) assert.equal(r.text.includes(secret), false, "응답에 비밀 값이 있다");
  assert.equal(listProjects(app).some((p) => p.name === "옛 탭에서"), false);
  // CSRF 머리가 아예 없어도 같은 코드(브라우저가 아닌 요청도 막힘은 그대로)
  const none = await call(ws.port, "/api/projects", { method: "POST", headers: { cookie: newTab.cookie, "content-type": "application/json" }, body: { name: "머리 없음" } });
  assert.equal(none.status, 403);
});

test("ORB-245 판정: 사람이 바뀌었거나 같은 사람이 다시 로그인(새 세션)했으면 변경, 그대로면 null", () => {
  const cur = { person: { id: "a", name: "결정자" }, csrf: "c1" };
  assert.equal(sessionChangeOf(cur, { person: { id: "a", name: "결정자" }, csrf: "c1" }), null);
  assert.deepEqual(sessionChangeOf(cur, { person: { id: "o", name: "주인" }, csrf: "c2" }), { name: "주인", samePerson: false });
  assert.deepEqual(sessionChangeOf(cur, { person: { id: "a", name: "결정자" }, csrf: "c9" }), { name: "결정자", samePerson: true });
  assert.equal(sessionChangeOf(null, cur), null, "처음 읽기 전에는 판정하지 않는다");
  assert.match(sessionChangeText({ name: "주인", samePerson: false }), /^다른 탭에서 주인 님으로 로그인했어요 - .*「새로 고침」/);
  assert.match(sessionChangeText({ name: "결정자", samePerson: true }), /다시 로그인했어요/);
  assert.match(sessionChangeText({ name: null, samePerson: false }), /^다른 탭에서 로그인이 바뀌었어요/);
  for (const t of [sessionChangeText({ name: "주인", samePerson: false }), sessionChangeText({ name: null, samePerson: false })]) assert.doesNotMatch(t, /CSRF|토큰|쿠키/);
});

test("ORB-245 화면 api: SESSION_CHANGED 를 받으면 알림 함수를 부르고 한국어 글로 던진다 - 다른 403 은 부르지 않는다", async () => {
  const realFetch = globalThis.fetch;
  let seen = 0;
  setOnSessionChanged(() => void seen++);
  setCsrf("옛값");
  const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
  try {
    globalThis.fetch = reply(403, { error: { code: "SESSION_CHANGED", message: SESSION_CHANGED_TEXT } });
    await assert.rejects(api("POST", "/api/projects", { name: "x" }), (e: unknown) => e instanceof ApiError && e.code === "SESSION_CHANGED" && e.message === SESSION_CHANGED_TEXT);
    assert.equal(seen, 1);
    globalThis.fetch = reply(403, { error: { code: "FORBIDDEN", message: "권한이 없어요" } });
    await assert.rejects(api("POST", "/api/projects", { name: "x" }), /권한이 없어요/);
    assert.equal(seen, 1, "일반 권한 거절에 띠를 띄웠다");
  } finally {
    globalThis.fetch = realFetch;
    setOnSessionChanged(() => {});
  }
});

test("ORB-245 다시 읽기(checkSessionChange): 바뀌었을 때만 띠, 강제면 실패해도 띠, 이미 떠 있으면 안 읽음, 새 세션은 받아들이지 않음", async () => {
  const cur = { person: { id: "a", name: "결정자" }, csrf: "c1" };
  const run = async (force: boolean, latest: unknown, shown = false) => {
    const sets: unknown[] = [];
    let reads = 0;
    let current = cur;
    await checkSessionChange(force, {
      read: async () => { reads++; if (latest instanceof Error) throw latest; return latest as typeof cur; },
      current: () => current,
      shown: () => shown,
      set: (c) => sets.push(c),
    });
    current = cur;
    return { sets, reads, current };
  };
  assert.deepEqual((await run(false, cur)).sets, [], "그대로인데 띠를 띄웠다");
  assert.deepEqual((await run(false, { person: { id: "o", name: "주인" }, csrf: "c2" })).sets, [{ name: "주인", samePerson: false }]);
  assert.deepEqual((await run(false, new Error("끊김"))).sets, [], "초점 복귀 확인 실패는 띠가 아니다");
  assert.deepEqual((await run(true, new Error("끊김"))).sets, [{ name: null, samePerson: false }], "서버가 막았는데 띠가 없다");
  assert.deepEqual((await run(true, cur)).sets, [{ name: null, samePerson: false }]);
  const already = await run(true, cur, true);
  assert.equal(already.reads, 0);
  assert.deepEqual(already.sets, []);
  // main.tsx 는 이 함수만 쓰고, 새 CSRF·세션을 이 탭에 넣지 않는다
  const main = ui("main.tsx");
  // ORB-276: 연결 값은 sessionDeps 하나로 모으고, 세션 다시 읽기는 응답 주인 검사를 건너뛰는 readSession(= GET /api/session)
  const wire = main.slice(main.indexOf("const sessionDeps"), main.indexOf("async function start"));
  assert.match(wire, /const sessionDeps = \{ read: \(\) => readSession<Session>\(\),/);
  assert.match(wire, /const checkSession = \(force: boolean\) => checkSessionChange\(force, sessionDeps\);/);
  assert.match(ui("lib/api.ts"), /export const readSession = <T = unknown>\(\) => api<T>\("GET", "\/api\/session", undefined, \{ anyReader: true \}\);/);
  assert.doesNotMatch(wire, /setCsrf|sessionStore\.set/, "옛 탭이 새 세션을 조용히 받아들였다");
  assert.match(main, /setOnSessionChanged\(\(\) => void checkSession\(true\)\)/);
  assert.match(main, /window\.addEventListener\("focus", \(\) => void checkSession\(false\)\)/);
  assert.match(main, /if \(!document\.hidden\) void checkSession\(false\)/);
});

/** 띠 컴포넌트를 진짜 소스로 그린다(React 없이 - jsx 를 객체로). */
function renderBanner(change: unknown, inline = false) {
  const module = { exports: {} as Record<string, any> };
  const reloads: number[] = [];
  runInNewContext(transformSync(ui("components/session-banner.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment", location: { reload: () => reloads.push(1) },
    jsx: (type: unknown, props: Record<string, any> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (name === "@/lib/session-change") return { sessionChangeText };
      if (name === "@/lib/store") return { sessionChangeStore: {}, useStore: () => change };
      return new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
    },
  });
  return { tree: module.exports.SessionBanner({ inline }), reloads };
}
const flat = (n: any): any[] => (n === null || typeof n !== "object" ? [] : [n, ...(n.children ?? []).flatMap(flat)]);
const textOf = (n: any): string => (n === null || n === undefined || typeof n === "boolean" ? "" : typeof n !== "object" ? String(n) : (n.children ?? []).map(textOf).join(""));

test("ORB-245 띠: 바뀌지 않았으면 안 그림, 바뀌면 글 + 새로 고침(누를 때만 새로 고침) - 모달 덮개 위·모달 안에도", () => {
  assert.equal(renderBanner(null).tree, null);
  const { tree, reloads } = renderBanner({ name: "주인", samePerson: false });
  assert.equal(tree.props.role, "alert");
  assert.match(textOf(tree), /다른 탭에서 주인 님으로 로그인했어요/);
  assert.match(tree.props.className, /z-\[60\]/, "모달 덮개(z-50) 아래에 깔린다");
  assert.match(tree.props.className, /pointer-events-auto/);
  const btn = flat(tree).find((n) => n.type === "Button" && /새로 고침/.test(textOf(n)));
  assert.ok(btn, "새로 고침 버튼이 없다");
  assert.equal(reloads.length, 0, "그리기만 했는데 새로 고쳤다(적던 값이 사라진다)");
  btn.props.onClick();
  assert.equal(reloads.length, 1);
  assert.doesNotMatch(renderBanner({ name: "주인", samePerson: false }, true).tree.props.className, /sticky/);
  assert.match(ui("app.tsx"), /<SessionBanner \/>/);
  assert.match(ui("components/create-dialogs.tsx"), /<\/DialogHeader>\n\s+<SessionBanner inline \/>/, "만들기 창(모달) 안에서 새로 고침에 닿지 못한다");
});

test("ORB-245 신원: 띠가 뜨면 사이드바·홈 인사가 옛 이름 대신 '확인 필요'", () => {
  const side = ui("components/app-sidebar.tsx");
  assert.match(side, /const changed = useStore\(sessionChangeStore\) !== null;/);
  assert.match(side, /\{changed \? IDENTITY_CHECK : session\.person\.name\}/);
  assert.match(ui("pages/home.tsx"), /title=\{changed \? <>로그인 \{IDENTITY_CHECK\}<\/>/);
  assert.doesNotMatch(ui("pages/home.tsx"), /greeting\(/);
  assert.equal(IDENTITY_CHECK, "확인 필요");
});
