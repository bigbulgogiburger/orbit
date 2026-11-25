// 로컬 웹 서버 보안 시험 - 막혀야 하는 요청이 실제로 막히는지: Host(DNS rebinding)·세션·한 번 쓰는 로그인 토큰·CSRF·Origin·
// Sec-Fetch-Site·JSON 아닌 본문·큰 본문·배열 본문·정적 경로 탈출·숨김 파일·보안 머리·/healthz 의 노출 범위.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { all } from "../../src/core/db.ts";
import { addPerson, listProjects } from "../../src/org/projects.ts";
import { mintLoginToken } from "../../src/web/auth.ts";
import { route } from "../../src/web/router.ts";
import { startWeb } from "../../src/web/server.ts";
import { tmp } from "../runner/helpers.ts";
import { type Res, assertSecHeaders, call, cleanup, client, clock, login, memApp, serve } from "./helpers.ts";

after(cleanup);

async function world(now?: () => Date) {
  const app = memApp({ now });
  const owner = addPerson(app, { name: "owner" }, "test");
  const other = addPerson(app, { name: "other" }, "test");
  const ws = await serve(app);
  return { app, owner, other, ws };
}

route("POST", "/api/orb413-diagnostic", ({ body }) => { throw new Error(String(body.text)); });

test("ORB-413 unexpected web errors mask pasted Orbit credentials before stderr", async (t) => {
  const { app, owner, ws } = await world();
  const session = await login(app, ws, owner.id);
  const pendingLogin = mintLoginToken(app, owner.id);
  const logs: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: unknown) => { logs.push(String(chunk)); return true; });
  const failure = await client(ws, session).post("/api/orb413-diagnostic", { text: `${session.cookie} ${pendingLogin} ${session.csrf}` });
  assert.equal(failure.status, 500, failure.text);
  assert.ok(logs.join("").includes(`orbit_sid_${ws.port}=*** *** ***`));
  for (const value of [session.cookie.split("=")[1]!, pendingLogin, session.csrf]) {
    assert.equal(logs.join("").includes(value) || failure.text.includes(value), false, "웹 진단에 인증 값이 남았다");
  }
});

test("RVP13-10 redacting another session's secret does not extend its idle lifetime", async (t) => {
  const c = clock();
  const { app, owner, other, ws } = await world(c.now);
  const busy = client(ws, await login(app, ws, owner.id));
  const idle = await login(app, ws, other.id);
  const logs: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: unknown) => { logs.push(String(chunk)); return true; });
  c.advance(11 * 3600_000);
  const result = await busy.post("/api/orb413-diagnostic", { text: `other session: ${idle.csrf}` });
  assert.equal(result.status, 500);
  assert.ok(logs.join("").includes("other session: ***"));
  assert.equal(logs.join("").includes(idle.csrf), false);
  c.advance(3600_000 + 1);
  assert.equal((await busy.get("/api/session")).status, 200);
  assert.equal((await client(ws, idle).get("/api/session")).status, 401);
});

test("startWeb: 루프백이 아닌 주소에는 띄우지 않는다", async () => {
  const app = memApp();
  await assert.rejects(startWeb(app, { port: 0, host: "0.0.0.0" }), /루프백/);
  await assert.rejects(startWeb(app, { port: 0, host: "192.168.0.10" }), /루프백/);
});

test("Host: 허용하지 않은 Host(다른 이름·포트 빠짐·다른 포트·끝 점)는 421 이고, 허용한 셋(127.0.0.1·localhost·[::1])만 통과한다", async () => {
  const { ws } = await world();
  for (const host of ["evil.example", `evil.example:${ws.port}`, "127.0.0.1", `127.0.0.1:${ws.port + 1}`, `localhost.:${ws.port}`, `127.0.0.1.nip.io:${ws.port}`]) {
    const r = await call(ws.port, "/healthz", { host });
    assert.equal(r.status, 421, `Host ${host} 가 막히지 않았다`);
  }
  for (const host of [`127.0.0.1:${ws.port}`, `localhost:${ws.port}`, `LOCALHOST:${ws.port}`, `[::1]:${ws.port}`]) {
    const r = await call(ws.port, "/healthz", { host });
    assert.equal(r.status, 200, `Host ${host} 가 통과하지 못했다`);
  }
});

test("Host: 틀린 Host 로 온 로그인은 421 이고 토큰을 태우지 않는다(rebinding 페이지가 토큰을 못 쓴다)", async () => {
  const { app, owner, ws } = await world();
  const t = mintLoginToken(app, owner.id);
  const bad = await call(ws.port, `/login?t=${t}`, { host: `attacker.example:${ws.port}` });
  assert.equal(bad.status, 421);
  assert.equal(bad.headers["set-cookie"], undefined);
  const good = await call(ws.port, `/login?t=${t}`);
  assert.equal(good.status, 303, "421 로 막힌 요청이 토큰을 써 버렸다");
});

test("세션: 쿠키 없는·모르는·다른 서버의 쿠키로 부른 /api 는 401 이고 데이터가 없다", async () => {
  const { app, owner, ws } = await world();
  const none = await call(ws.port, "/api/session");
  assert.equal(none.status, 401);
  assert.deepEqual((none.json as { error: { code: string } }).error.code, "UNAUTHENTICATED");
  assert.doesNotMatch(none.text, /owner/);
  for (const path of ["/api/projects", "/api/people", "/api/attention", "/api/audit", "/api/events"]) {
    assert.equal((await call(ws.port, path)).status, 401, `${path} 가 세션 없이 열렸다`);
  }
  const bogus = await call(ws.port, "/api/session", { headers: { cookie: `orbit_sid_${ws.port}=not-a-real-session-id-aaaaaaaaaa` } });
  assert.equal(bogus.status, 401);
  // 다른 포트의 서버에서 받은 세션은 이 서버에서 쓸 수 없다(쿠키 이름에 포트가 들어가고 세션은 서버 메모리에만 있다).
  const ws2 = await serve(app);
  const s2 = await login(app, ws2, owner.id);
  const sid = s2.cookie.split("=")[1] as string;
  assert.equal((await call(ws.port, "/api/session", { headers: { cookie: `orbit_sid_${ws.port}=${sid}` } })).status, 401);
  assert.equal((await call(ws.port, "/api/session", { headers: { cookie: s2.cookie } })).status, 401);
});

test("로그인: 토큰은 한 번만 - 첫 번째는 303 + HttpOnly·SameSite=Strict 쿠키, 두 번째는 401", async () => {
  const { app, owner, ws } = await world();
  const t = mintLoginToken(app, owner.id);
  const first = await call(ws.port, `/login?t=${t}`);
  assert.equal(first.status, 303);
  assert.equal(first.headers.location, "/");
  const c = String((first.headers["set-cookie"] ?? [])[0]);
  assert.match(c, new RegExp(`^orbit_sid_${ws.port}=[A-Za-z0-9_-]{20,};`));
  assert.match(c, /; HttpOnly/);
  assert.match(c, /; SameSite=Strict/);
  assert.match(c, /; Path=\//);
  const second = await call(ws.port, `/login?t=${t}`);
  assert.equal(second.status, 401);
  assert.equal(second.headers["set-cookie"], undefined);
  // 토큰 자체는 DB 에 남지 않는다(해시만).
  const rows = all<{ token_hash: string }>(app.db, "SELECT token_hash FROM web_tokens");
  assert.ok(rows.every((r) => r.token_hash !== t && !r.token_hash.includes(t)), "로그인 토큰 원문이 DB 에 남았다");
});

test("로그인: 기한(10분)이 지난 토큰은 401, 기한 안이면 303 - 시계는 app.now 를 따른다", async () => {
  const c = clock(new Date("2026-10-13T00:00:00.000Z"));
  const { app, owner, ws } = await world(c.now);
  const late = mintLoginToken(app, owner.id);
  const early = mintLoginToken(app, owner.id);
  c.advance(599_000);
  assert.equal((await call(ws.port, `/login?t=${early}`)).status, 303, "기한 안 토큰이 거절됐다");
  c.advance(2_000);
  const r = await call(ws.port, `/login?t=${late}`);
  assert.equal(r.status, 401, "기한이 지난 토큰으로 세션이 열렸다");
  assert.equal(r.headers["set-cookie"], undefined);
});

test("세션: 12시간 무활동이면 끝나 401 이고, 그 안에 쓰면 이어진다 - 시계는 app.now 를 따른다", async () => {
  const c = clock(new Date("2026-10-13T00:00:00.000Z"));
  const { app, owner, ws } = await world(c.now);
  const busy = client(ws, await login(app, ws, owner.id));
  const idle = client(ws, await login(app, ws, owner.id));
  c.advance(11 * 3600_000);
  assert.equal((await busy.get("/api/session")).status, 200, "12시간 안에 쓴 세션이 끊겼다");
  c.advance(1 * 3600_000 + 1_000);
  assert.equal((await busy.get("/api/session")).status, 200, "마지막 사용 뒤 1시간 만에 끊겼다 - 무활동은 마지막 사용부터 잰다");
  assert.equal((await idle.get("/api/session")).status, 401, "12시간 넘게 쓰지 않은 세션이 살아 있다");
  assert.equal((await idle.get("/api/session")).status, 401, "끝난 세션이 다시 살아났다");
  c.advance(12 * 3600_000 + 1_000);
  assert.equal((await busy.post("/api/projects", { name: "late" })).status, 401, "무활동 세션으로 변경 요청이 통과했다");
  assert.equal(listProjects(app).some((p) => p.name === "late"), false);
  // 시계가 거꾸로 가면 무활동을 잴 수 없다 - 세션을 끝낸다(다시 로그인)
  const back = client(ws, await login(app, ws, owner.id));
  c.advance(-24 * 3600_000);
  assert.equal((await back.get("/api/session")).status, 401, "시계가 거꾸로 갔는데 세션이 이어졌다");
});

test("로그인: 모양이 틀린 토큰(짧음·김·경로 글자·빈 값·없음)은 401", async () => {
  const { app, owner, ws } = await world();
  mintLoginToken(app, owner.id);
  for (const q of ["?t=short", `?t=${"a".repeat(65)}`, "?t=..%2F..%2Fetc%2Fpasswd", "?t=", "", `?t=${"a".repeat(30)}%00`, "?t=%27%20OR%201%3D1--aaaaaaaaaaaaaaa"]) {
    const r = await call(ws.port, `/login${q}`);
    assert.equal(r.status, 401, `/login${q} 가 막히지 않았다`);
    assert.equal(r.headers["set-cookie"], undefined);
  }
});

test("CSRF: 변경 요청에 CSRF 토큰이 없거나 틀리거나 다른 세션 것이면 403 이고 아무것도 바뀌지 않는다", async () => {
  const { app, owner, other, ws } = await world();
  const s = await login(app, ws, owner.id);
  const s2 = await login(app, ws, other.id);
  const base = { cookie: s.cookie, "content-type": "application/json" };
  const cases: [string, Record<string, string>][] = [
    ["없음", base],
    ["틀림", { ...base, "x-orbit-csrf": "x".repeat(s.csrf.length) }],
    ["길이 다름", { ...base, "x-orbit-csrf": `${s.csrf}x` }],
    ["다른 세션 것", { ...base, "x-orbit-csrf": s2.csrf }],
  ];
  for (const [what, headers] of cases) {
    const r = await call(ws.port, "/api/projects", { method: "POST", headers, body: { name: `csrf-${what}` } });
    assert.equal(r.status, 403, `CSRF ${what} 가 막히지 않았다`);
  }
  assert.equal(listProjects(app).length, 0, "막힌 요청이 프로젝트를 만들었다");
  const ok = await client(ws, s).post("/api/projects", { name: "통과" });
  assert.equal(ok.status, 200, ok.text);
});

test("Origin·Sec-Fetch-Site: 다른 출처(다른 이름·https·null·다른 포트)와 교차 사이트 요청은 CSRF 가 맞아도 403", async () => {
  const { app, owner, ws } = await world();
  const s = await login(app, ws, owner.id);
  const h = { cookie: s.cookie, "x-orbit-csrf": s.csrf, "content-type": "application/json" };
  for (const origin of ["http://evil.example", `https://127.0.0.1:${ws.port}`, "null", `http://127.0.0.1:${ws.port + 1}`, `http://localhost.evil.example:${ws.port}`]) {
    const r = await call(ws.port, "/api/projects", { method: "POST", headers: { ...h, origin }, body: { name: `o-${origin}` } });
    assert.equal(r.status, 403, `Origin ${origin} 가 막히지 않았다`);
  }
  for (const site of ["cross-site", "same-site"]) {
    const r = await call(ws.port, "/api/projects", { method: "POST", headers: { ...h, "sec-fetch-site": site }, body: { name: `s-${site}` } });
    assert.equal(r.status, 403, `Sec-Fetch-Site ${site} 가 막히지 않았다`);
  }
  assert.equal(listProjects(app).length, 0);
  const same = await call(ws.port, "/api/projects", { method: "POST", headers: { ...h, origin: `http://127.0.0.1:${ws.port}`, "sec-fetch-site": "same-origin" }, body: { name: "같은 출처" } });
  assert.equal(same.status, 200, same.text);
  const typed = await call(ws.port, "/api/projects", { method: "POST", headers: { ...h, "sec-fetch-site": "none" }, body: { name: "주소창" } });
  assert.equal(typed.status, 200, typed.text);
});

test("본문: Content-Type 이 JSON 이 아니면 415(text/plain·form·없음)", async () => {
  const { app, owner, ws } = await world();
  const s = await login(app, ws, owner.id);
  for (const ct of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", undefined]) {
    const headers: Record<string, string> = { cookie: s.cookie, "x-orbit-csrf": s.csrf, ...(ct === undefined ? {} : { "content-type": ct }) };
    const r = await call(ws.port, "/api/projects", { method: "POST", headers, raw: JSON.stringify({ name: `ct-${ct ?? "none"}` }) });
    assert.equal(r.status, 415, `Content-Type ${ct ?? "(없음)"} 가 막히지 않았다`);
  }
  assert.equal(listProjects(app).length, 0);
});

test("본문: JSON 배열·null·숫자·깨진 JSON 은 400 이고 아무것도 만들지 않는다", async () => {
  const { app, owner, ws } = await world();
  const s = await login(app, ws, owner.id);
  const h = { cookie: s.cookie, "x-orbit-csrf": s.csrf, "content-type": "application/json" };
  for (const raw of ['[{"name":"배열"}]', "null", "42", '"글"', '{"name":"깨짐"']) {
    const r = await call(ws.port, "/api/projects", { method: "POST", headers: h, raw });
    assert.equal(r.status, 400, `본문 ${raw} 가 거절되지 않았다`);
    assert.equal((r.json as { error: { code: string } }).error.code, "BAD_INPUT");
  }
  assert.equal(listProjects(app).length, 0);
});

test("본문: 1MB 를 넘는 본문은 400(BAD_INPUT) 응답으로 거절된다", async () => {
  const { app, owner, ws } = await world();
  const s = await login(app, ws, owner.id);
  const h = { cookie: s.cookie, "x-orbit-csrf": s.csrf, "content-type": "application/json" };
  const big = JSON.stringify({ name: "큰 본문", pad: "x".repeat(1024 * 1024) });
  const r = await call(ws.port, "/api/projects", { method: "POST", headers: h, raw: big });
  assert.equal(listProjects(app).length, 0, "큰 본문이 처리됐다");
  assert.equal(r.status, 400, `400 응답 대신 ${r.status === 0 ? `연결이 끊겼다(${r.error})` : r.status}`);
});

test("라우터: 깨진 퍼센트 인코딩 경로는 500 이 아니라 400·404 로 거절한다", async () => {
  const { app, owner, ws } = await world();
  const s = await login(app, ws, owner.id);
  for (const path of ["/api/projects/%ZZ", "/api/%E0%A4%A", "/api/work/%"]) {
    const r = await client(ws, s).get(path);
    assert.ok(r.status === 400 || r.status === 404, `${path} → ${r.status}(400·404 여야 한다)`);
  }
});

test("reject: 정적 파일은 임시 정적 루트 안의 링크(junction)를 따라 밖 파일을 내주지 않는다(로그인 없이도 안 됨)", async () => {
  const fixture = tmp("orbit-web-junction-");
  const webDir = join(fixture, "web");
  const outside = join(fixture, "outside");
  mkdirSync(webDir);
  mkdirSync(outside);
  writeFileSync(join(webDir, "index.html"), "<main>정적 시험 화면</main>");
  writeFileSync(join(webDir, "fixture.txt"), "web 안의 파일");
  writeFileSync(join(outside, "secret.txt"), "web 밖 비밀");
  const ws = await startWeb(memApp(), { port: 0, webDir });
  const link = join(webDir, "outside-link");
  let linked = false;
  try {
    symlinkSync(outside, link, "junction");
    linked = true;
    const inside = await call(ws.port, "/fixture.txt");
    assert.equal(inside.status, 200);
    assert.equal(inside.text, "web 안의 파일");
    const r = await call(ws.port, "/outside-link/secret.txt");
    assert.equal(r.status, 404, `링크 너머 파일 → ${r.status}`);
    assert.doesNotMatch(r.text, /web 밖 비밀/);
  } finally {
    await ws.close();
    if (linked) unlinkSync(link);
  }
});

test("정적 파일: 경로 탈출(%2e%2e·..%2f·역슬래시)·숨김 파일(.env)은 404 이고 web/ 밖 파일 내용이 새지 않는다", async () => {
  const { ws } = await world();
  const paths = [
    "/%2e%2e/package.json",
    "/%2E%2E/%2e%2e/package.json",
    "/..%2fpackage.json",
    "/..%2Fpackage.json",
    "/%2e%2e%2fpackage.json",
    "/pages/..%2f..%2fpackage.json",
    "/..%5cpackage.json",
    "/..\\package.json",
    "/../src/version.ts",
    "/.env",
    "/pages/.env",
    "/.git/config",
  ];
  for (const p of paths) {
    const r = await call(ws.port, p);
    assert.equal(r.status, 404, `${p} → ${r.status}`);
    assert.doesNotMatch(r.text, /devDependencies|VERSION =|\[core\]/, `${p} 가 web/ 밖 내용을 보였다`);
  }
  const index = await call(ws.port, "/");
  assert.equal(index.status, 200);
  assert.match(String(index.headers["content-type"]), /text\/html/);
  const spa = await call(ws.port, "/projects/abc");
  assert.equal(spa.status, 200, "SPA 길은 index.html 이어야 한다");
  assert.equal(spa.text, index.text);
  // 풀지 않은 %2e 는 점이 아니다 - 확장자 없는 길은 SPA 로 index.html 을 줄 뿐 다른 파일을 내주지 않는다.
  for (const p of ["/%2egit/config", "/%2eenv", "/%2e%2e%2f%2e%2e%2fWindows%2fwin"]) {
    const r = await call(ws.port, p);
    assert.ok(r.status === 404 || (r.status === 200 && r.text === index.text), `${p} → ${r.status} 가 index.html 이 아닌 내용을 냈다`);
  }
  assert.equal((await call(ws.port, "/nope.js")).status, 404);
  assert.equal((await call(ws.port, "/", { method: "POST", headers: { "content-type": "application/json" }, raw: "{}" })).status, 405);
});

test("보안 머리: 정적·API·401·421·404·로그인·healthz 모든 응답에 CSP(frame-ancestors 'none')·X-Frame-Options DENY·nosniff", async () => {
  const { app, owner, ws } = await world();
  const s = await login(app, ws, owner.id);
  const t = mintLoginToken(app, owner.id);
  const responses: [string, Promise<Awaited<ReturnType<typeof call>>>][] = [
    ["index", call(ws.port, "/")],
    ["css", call(ws.port, "/styles.css")],
    ["404 static", call(ws.port, "/.env")],
    ["421", call(ws.port, "/", { host: "evil.example" })],
    ["401", call(ws.port, "/api/session")],
    ["healthz", call(ws.port, "/healthz")],
    ["login 303", call(ws.port, `/login?t=${t}`)],
    ["login 401", call(ws.port, "/login?t=bad")],
    ["api 200", client(ws, s).get("/api/session")],
    ["api 404", client(ws, s).get("/api/nope")],
    ["api 403", call(ws.port, "/api/projects", { method: "POST", headers: { cookie: s.cookie, "content-type": "application/json" }, raw: "{}" })],
  ];
  const missing: string[] = [];
  for (const [what, p] of responses) missing.push(...assertSecHeaders(await p, what));
  assert.deepEqual(missing, []);
});

test("reject: CSP 검사는 지시문 단위로 정확히 맞춘다 - 낯선 지시문·덧붙인 값·중복·빠짐·여러 정책·unsafe 를 통과시키지 않는다(Codex r10)", () => {
  const good =
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'; require-trusted-types-for 'script'; trusted-types 'none'";
  const res = (csp: string | string[] | undefined): Res => ({
    status: 200,
    headers: { ...(csp === undefined ? {} : { "content-security-policy": csp as string }), "x-frame-options": "DENY", "x-content-type-options": "nosniff" },
    text: "",
    json: null,
  });
  assert.deepEqual(assertSecHeaders(res(good), "ok"), []);
  const bad: (string | string[] | undefined)[] = [
    `${good}; script-src-elem *`,
    good.replace("trusted-types 'none'", "trusted-types 'none' default"),
    `${good}; script-src 'self' 'unsafe-inline'`,
    good.replace("; object-src 'none'", ""),
    good.replace("img-src 'self' data:", "img-src 'self' data: https:"),
    good.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'"),
    `${good}, default-src *`,
    [good, "default-src *"],
    undefined,
    // 비ASCII 공백(브라우저는 이 지시문을 버린다)·물려받은 속성 이름(Codex r11)
    good.replace("require-trusted-types-for 'script'", "require-trusted-types-for\u00A0'script'"),
    good.replace("trusted-types 'none'", "trusted-types\t'none'"),
    `${good}; constructor arbitrary`,
    `${good}; __proto__ arbitrary`,
    `${good}; toString x`,
  ];
  for (const csp of bad) assert.notDeepEqual(assertSecHeaders(res(csp), "bad"), [], String(csp));
});

test("/healthz: 세션 없이 열리지만 ok·bootId 만 준다", async () => {
  const { app, ws } = await world();
  const r = await call(ws.port, "/healthz");
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json as object).sort(), ["bootId", "ok"]);
  assert.deepEqual(r.json, { ok: true, bootId: app.bootId });
  assert.equal(r.headers["set-cookie"], undefined);
});

test("API: 없는 길은 404, 있는 길의 다른 메서드는 405(변경 요청은 CSRF 를 먼저 거친다)", async () => {
  const { app, owner, ws } = await world();
  const s = await login(app, ws, owner.id);
  const c = client(ws, s);
  assert.equal((await c.get("/api/nope")).status, 404);
  assert.equal((await c.del("/api/projects")).status, 405);
  assert.equal((await call(ws.port, "/api/projects", { method: "DELETE", headers: { cookie: s.cookie } })).status, 403, "CSRF 없는 DELETE 가 405 로 먼저 답했다");
});
