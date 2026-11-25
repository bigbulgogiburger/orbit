// ORB-276 옛 탭 입력 보존 - 띠가 뜨기 전에 온 다른 사람 응답이 작성 중인 폼을 지우지 않게.
// 서버는 응답마다 누구 기준으로 만들었는지(X-Orbit-Person)를 싣고, 화면은 이 탭 사람 것이 아니면 그 자리에서 띠를 먼저 띄우고 결과를 버린다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { ApiError, get, readSession, setReaderBlock } from "../../ui/src/lib/api.ts";
import { type SessionChange, foreignReader, showForeignReader } from "../../ui/src/lib/session-change.ts";
import { call, cleanup, login, memApp, serve } from "./helpers.ts";

after(cleanup);

const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");

test("ORB-276 서버: 로그인한 응답은 성공·거절 모두 누구 기준인지(X-Orbit-Person) 싣고, 로그인 전 401 은 싣지 않는다 - 사람 id 만", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const viewer = addPerson(app, { name: "보는 이", role: "viewer" }, "test");
  createProject(app, { name: "알파" }, "test");
  const ws = await serve(app);
  const o = await login(app, ws, owner.id);
  const v = await login(app, ws, viewer.id);
  for (const [s, who] of [[o, owner.id], [v, viewer.id]] as const) {
    for (const path of ["/api/projects", "/api/session", "/api/no-such-path"]) {
      const r = await call(ws.port, path, { headers: { cookie: s.cookie } });
      assert.equal(r.headers["x-orbit-person"], encodeURIComponent(who), `${path} ${r.status}`);
    }
  }
  // 보는 이의 바꾸기 거절(403)에도 - 옛 탭이 이 거절로 폼을 닫지 않게
  const denied = await call(ws.port, "/api/projects", { method: "POST", headers: { cookie: v.cookie, "x-orbit-csrf": v.csrf, "content-type": "application/json" }, body: { name: "x" } });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers["x-orbit-person"], encodeURIComponent(viewer.id));
  const anon = await call(ws.port, "/api/projects");
  assert.equal(anon.status, 401);
  assert.equal(anon.headers["x-orbit-person"], undefined);
  for (const secret of [o.csrf, o.cookie.split("=")[1]!]) assert.notEqual(String(denied.headers["x-orbit-person"]).includes(secret), true);
});

test("ORB-276 판정: 이 탭 사람과 응답 주인이 다르면 다른 사람 응답 - 이 탭 사람을 모르거나 주인 머리말이 없으면 판단하지 않는다", () => {
  assert.equal(foreignReader("psn_a", encodeURIComponent("psn_a")), false);
  assert.equal(foreignReader("psn_a", "psn_b"), true);
  assert.equal(foreignReader("한글 id", encodeURIComponent("한글 id")), false, "사람 id 는 머리말에서 encodeURIComponent 로 온다");
  assert.equal(foreignReader(null, "psn_b"), false, "첫 세션 읽기 전");
  assert.equal(foreignReader("psn_a", null), false, "로그인 확인 전에 끝난 응답(401·종료 중)");
});

/** main.tsx 와 같은 연결 - 이 탭 사람(me)과 띠 저장소를 흉내 낸다. */
function wire(me: string, latest: { person: { id: string; name: string }; csrf: string }) {
  const band: { value: SessionChange | null } = { value: null };
  const current = { person: { id: me, name: "옛 사람" }, csrf: "옛값" };
  const deps = { read: async () => latest, current: () => current, shown: () => band.value !== null, set: (c: SessionChange) => void (band.value = c) };
  setReaderBlock((reader) => {
    if (!foreignReader(me, reader)) return null;
    showForeignReader(deps);
    return "다른 탭에서 로그인이 바뀌었어요 - 새로 고침해 주세요";
  });
  return band;
}

test("ORB-276 화면 api: 다른 사람 응답이면 띠를 먼저 띄우고 결과를 버린다 - 권한 값이 바뀌지 않고 적던 폼이 남는다(재현: 탭 B 재로그인 뒤 탭 A 의 SSE 다시 읽기)", async () => {
  const realFetch = globalThis.fetch;
  const band = wire("psn_owner", { person: { id: "psn_viewer", name: "보는 이" }, csrf: "새값" });
  const reply = (status: number, body: unknown, person: string | null) =>
    (async () => new Response(JSON.stringify(body), { status, headers: person === null ? {} : { "X-Orbit-Person": person } })) as typeof fetch;
  // 탭 A 화면 흉내: 읽은 권한 값으로 '연결 설정 바꾸기' 폼을 보인다. 응답이 오면 권한 값을 바꾼다(띠가 떴으면 useApi 처럼 넣지 않는다).
  const screen = { canConfigure: true, draft: "적던 Jenkins 주소" };
  const reread = async () => {
    try {
      const v = await get<{ canConfigure: boolean }>("/api/projects/p/deploy");
      if (band.value === null) screen.canConfigure = v.canConfigure;
    } catch (e) {
      if (band.value === null) screen.canConfigure = false; // 403 이면 폼을 닫던 길
      throw e;
    }
  };
  try {
    globalThis.fetch = reply(200, { canConfigure: true }, "psn_owner");
    await reread();
    assert.equal(screen.canConfigure, true, "시험 전제: 이 탭 사람 응답은 그대로 받는다");
    assert.equal(band.value, null);
    // 탭 B 가 보는 이로 다시 로그인 → 탭 A 의 다시 읽기가 새 쿠키(보는 이)로 나가 canConfigure:false 가 온다
    globalThis.fetch = reply(200, { canConfigure: false }, "psn_viewer");
    await assert.rejects(reread(), (e: unknown) => e instanceof ApiError && e.code === "SESSION_CHANGED" && /새로 고침/.test(e.message));
    assert.equal(screen.canConfigure, true, "다른 사람 응답으로 권한 값이 바뀌어 폼이 사라졌다");
    assert.equal(screen.draft, "적던 Jenkins 주소");
    assert.notEqual(band.value, null, "띠가 뜨지 않았다");
    await new Promise((r) => setTimeout(r, 0)); // 세션을 다시 읽어 이름을 채운다
    assert.deepEqual(band.value, { name: "보는 이", samePerson: false });
    // 다른 사람의 403 도 같다(폼을 닫는 길로 가지 않는다)
    band.value = null;
    globalThis.fetch = reply(403, { error: { code: "FORBIDDEN", message: "보기만 할 수 있는 계정이에요" } }, "psn_viewer");
    await assert.rejects(reread(), (e: unknown) => e instanceof ApiError && e.code === "SESSION_CHANGED");
    assert.equal(screen.canConfigure, true, "다른 사람의 403 으로 폼을 닫았다");
    // 세션 다시 읽기는 주인 검사를 건너뛴다(그것으로 바뀐 사람을 알아낸다)
    band.value = null;
    globalThis.fetch = reply(200, { person: { id: "psn_viewer", name: "보는 이" }, csrf: "새값" }, "psn_viewer");
    assert.equal(((await readSession<{ person: { id: string } }>()) as { person: { id: string } }).person.id, "psn_viewer");
    assert.equal(band.value, null);
    // 주인 머리말이 없는 401 은 로그인 화면 길 그대로
    globalThis.fetch = reply(401, { error: { code: "UNAUTHENTICATED", message: "로그인이 필요해요" } }, null);
    await assert.rejects(get("/api/projects"), (e: unknown) => e instanceof ApiError && e.status === 401);
    assert.equal(band.value, null);
  } finally {
    globalThis.fetch = realFetch;
    setReaderBlock(() => null);
  }
});

test("RF1 MC: 기한이 지난 배포 대상 응답은 본문을 읽다가 끊겨도 성공으로 돌려주지 않아요", async () => {
  const original = globalThis.fetch;
  const controller = new AbortController();
  let forwarded: AbortSignal | null | undefined;
  let bodyStarted!: () => void;
  const readingBody = new Promise<void>(resolve => { bodyStarted = resolve; });
  try {
    globalThis.fetch = async (_path, init) => {
      forwarded = init?.signal;
      return {
        ok: true, headers: new Headers(),
        json: () => new Promise((_resolve, reject) => {
          controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
          bodyStarted();
        }),
      } as Response;
    };
    const request = get("/api/deploy/targets?projectId=p", controller.signal);
    await readingBody;
    controller.abort();
    await assert.rejects(request, { name: "AbortError" });
    assert.equal(forwarded, controller.signal);
  } finally {
    globalThis.fetch = original;
  }
});

test("ORB-276 연결: main.tsx 가 응답 주인 검사를 걸고, 세션 다시 읽기는 readSession 으로 - 읽기 훅은 띠가 뜬 뒤 결과를 넣지 않는다", () => {
  const main = ui("main.tsx");
  assert.match(main, /setReaderBlock\(blockForeignReader\);/);
  assert.match(main, /const blockForeignReader = \(reader: string \| null\): string \| null => \{\n\s*if \(!foreignReader\(sessionStore\.get\(\)\?\.person\.id \?\? null, reader\)\) return null;\n\s*showForeignReader\(sessionDeps\);/);
  assert.match(main, /read: \(\) => readSession<Session>\(\)/);
  assert.match(ui("lib/api.ts"), /const foreign = opts\?\.anyReader === true \? null : readerBlock\(r\.headers\.get\("X-Orbit-Person"\)\);\n\s*if \(foreign !== null\) throw new ApiError\(403, \{ code: "SESSION_CHANGED", message: foreign \}\);/);
  assert.match(ui("hooks/use-api.ts"), /sessionChangeStore\.get\(\) !== null\) return false;/);
});
