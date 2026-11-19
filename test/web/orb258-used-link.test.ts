// ORB-258 — 이미 쓴 로그인 링크: 401 흰 바탕 평문(습니다체) 대신 앱 화면(같은 CSS·다크·해요체)이 '이미 썼거나 맞지 않아요'를 그린다.
// 세션이 있으면 「홈으로」. 명령 표기는 하나(npx orbit open) + 전역 설치 한 줄. 링크 값·쿠키는 본문에 없다.
// 서버는 진짜로 띄워 부르고, 화면(login.tsx)은 vm 에서 실제로 그린다(React 없이).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { addPerson } from "../../src/org/projects.ts";
import { mintLoginToken } from "../../src/web/auth.ts";
import { USED_LINK_FALLBACK } from "../../src/web/server.ts";
import * as text from "../../ui/src/lib/login-text.ts";
import { assertSecHeaders, call, cleanup, client, login, memApp, serve } from "./helpers.ts";

test.after(cleanup);
const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("ORB-258 서버: 쓴 링크·틀린 링크는 401 그대로, 본문은 앱 화면(index.html - 같은 CSS·theme-init) · 쿠키 없음 · 링크 값 없음 · 보안 머리 그대로", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  const ws = await serve(app);
  const t = mintLoginToken(app, owner.id);
  assert.equal((await call(ws.port, `/login?t=${t}`)).status, 303);
  const index = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
  for (const q of [`?t=${t}`, "?t=bad", ""]) {
    const r = await call(ws.port, `/login${q}`);
    assert.equal(r.status, 401, q);
    assert.equal(r.headers["set-cookie"], undefined, q);
    assert.match(String(r.headers["content-type"]), /^text\/html; charset=utf-8/);
    assert.equal(r.headers["cache-control"], "no-store");
    assert.equal(r.text, index, "앱 화면(index.html)이 아니다");
    assert.match(r.text, /<script src="\/theme-init\.js"><\/script>/, "다크 모드가 첫 그림 전에 정해지지 않는다");
    assert.match(r.text, /<link rel="stylesheet"[^>]*href="\/assets\/[^"]+\.css">/);
    assert.equal(r.text.includes(t), false, "링크 값이 본문에 있다");
    assert.doesNotMatch(r.text, /습니다/);
    assert.deepEqual(assertSecHeaders(r, `login ${q}`), []);
  }
  // 세션 없는 API 401 도 해요체 + 같은 명령 표기
  const api = await call(ws.port, "/api/session");
  assert.equal(api.status, 401);
  assert.match(String((api.json as { error: { message: string } }).error.message), /로그인이 필요해요 - 터미널에서 npx orbit open/);
  // 이미 로그인된 브라우저가 쓴 링크를 다시 열어도 새 세션·쿠키는 없다(화면이 홈 링크만 준다)
  const s = await login(app, ws, owner.id);
  const again = await call(ws.port, `/login?t=${t}`, { headers: { cookie: s.cookie } });
  assert.equal(again.status, 401);
  assert.equal(again.headers["set-cookie"], undefined);
  assert.equal((await client(ws, s).get("/api/session")).status, 200, "기존 세션은 그대로");
});

test("ORB-258 화면 빌드가 없을 때의 대체 본문도 해요체 · 같은 명령 · 인라인 스타일·스크립트 없음(CSP)", () => {
  assert.match(USED_LINK_FALLBACK, /이미 썼거나 맞지 않아요/);
  assert.match(USED_LINK_FALLBACK, /<code>npx orbit open<\/code>/);
  assert.doesNotMatch(USED_LINK_FALLBACK, /습니다|<script|style=/);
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
const textOf = (n: unknown): string => (n === null || n === undefined || typeof n === "boolean" ? "" : Array.isArray(n) ? n.map(textOf).join("") : typeof n === "object" ? textOf((n as VNode).children) : String(n));
function screen(name: string, props: Record<string, unknown> = {}): unknown {
  const module = { exports: {} as Record<string, (p: unknown) => unknown> };
  runInNewContext(transformSync(ui("pages/login.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx(type: unknown, p: Record<string, unknown> | null, ...children: unknown[]) { return { type, props: p ?? {}, children }; },
    require(n: string) {
      if (n === "@/lib/login-text") return text;
      return new Proxy({}, { get: (_, key) => (key === "__esModule" ? false : String(key)) });
    },
  });
  return expand(module.exports[name]!(props));
}

test("ORB-258 쓴 링크 화면(실제로 그림): 로그인 안내와 같은 템플릿·해요체 제목·명령 상자 하나 · 세션 있을 때만 「홈으로」(/)", () => {
  for (const signedIn of [false, true]) {
    const t = screen("UsedLinkScreen", { signedIn });
    const all = textOf(t);
    assert.equal(flat(t).find((n) => n.type === "h1") !== undefined && textOf(flat(t).find((n) => n.type === "h1")), text.USED_LINK_TITLE);
    assert.equal(all.split(text.OPEN_CMD).length - 1, 1, "명령 표기가 한 번이 아니다");
    assert.ok(all.includes(text.GLOBAL_NOTE));
    assert.ok(flat(t).some((n) => n.type === "main"), "로그인 안내와 같은 Shell 이 아니다");
    const home = flat(t).filter((n) => n.type === "a" && n.props.href === "/");
    assert.equal(home.length, signedIn ? 1 : 0, `signedIn=${signedIn}`);
    if (signedIn) assert.equal(textOf(home[0]), "홈으로");
    assert.doesNotMatch(all, /습니다/);
  }
  const login = textOf(screen("LoginScreen"));
  assert.equal(login.split(text.OPEN_CMD).length - 1, 1);
  assert.ok(login.includes("터미널에서 로그인 링크를 받아 주세요"));
  assert.ok(login.includes("한 번만 쓸 수 있고 10분 동안 열려요"));
});

test("ORB-258 진입점: /login 이면 주소의 링크 값을 지우고(replaceState) 쓴 링크 화면 - 세션 있으면 signedIn, 없으면(401) signedIn=false", () => {
  const m = ui("main.tsx");
  assert.match(m, /const usedLink = isLoginPath\(location\.pathname\);\n(\/\/[^\n]*\n)?if \(usedLink\) history\.replaceState\(null, "", "\/login"\);/);
  // ORB-296 S21: 로그인된 화면을 그린 뒤의 401 이면 '로그인이 끝났어요' 한 줄(첫 방문과 구별)
  assert.match(m, /root\.render\(<StrictMode>\{usedLink \? <UsedLinkScreen signedIn=\{false\} \/> : <LoginScreen ended=\{signedInOnce\} \/>\}<\/StrictMode>\);/);
  assert.match(m, /sessionStore\.set\(s\);\n {2}signedInOnce = true;/);
  assert.match(m, /if \(usedLink\) \{[\s\S]{0,200}<UsedLinkScreen signedIn \/>[\s\S]{0,80}return;\n {2}\}\n {2}setCsrf/);
  assert.equal(text.isLoginPath("/login"), true);
  assert.equal(text.isLoginPath("/"), false);
});

test("ORB-258 명령 표기 한 가지 - 화면 글의 'orbit open' 은 늘 'npx orbit open'(전역 설치 한 줄 GLOBAL_NOTE 만 예외)", () => {
  const root = new URL("../../ui/src/", import.meta.url);
  const bad: string[] = [];
  const walk = (rel: string) => {
    for (const e of readdirSync(new URL(rel, root), { withFileTypes: true })) {
      const p = rel + e.name;
      if (e.isDirectory()) walk(p + "/");
      else if (/\.(ts|tsx)$/.test(e.name) && p !== "lib/login-text.ts") {
        const src = readFileSync(new URL(p, root), "utf8").replaceAll("\r\n", "\n").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/[^\n]*/g, "$1");
        for (const m of src.matchAll(/(?<!npx )orbit open/g)) bad.push(`${p}: …${src.slice(Math.max(0, m.index! - 20), m.index! + 20)}…`);
      }
    }
  };
  walk("");
  assert.deepEqual(bad, []);
  assert.match(text.GLOBAL_NOTE, /orbit open/);
  assert.equal(text.OPEN_CMD, "npx orbit open");
});
