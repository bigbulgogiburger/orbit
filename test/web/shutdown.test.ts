// 종료 중인 웹 처리는 연결이 끊겨도 DB 를 쓰는 약속이 끝날 때까지 살아 있다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import http from "node:http";
import type { App } from "../../src/core/app.ts";
import { openDb } from "../../src/core/db.ts";
import { startDaemon } from "../../src/daemon/daemon.ts";
import { registerService } from "../../src/daemon/services.ts";
import { addPerson } from "../../src/org/projects.ts";
import { type Ctx, type Handler, route } from "../../src/web/router.ts";
import { startWeb } from "../../src/web/server.ts";
import { tmp } from "../runner/helpers.ts";
import { call, cleanup, memApp, sse } from "./helpers.ts";

after(cleanup);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

const handlers = new WeakMap<App, Handler>();
route("GET", "/api/orb93-slow", (c) => handlers.get(c.app)!(c));
route("POST", "/api/orb93-slow", (c) => handlers.get(c.app)!(c));

async function world() {
  const d = await startDaemon({ home: tmp("orbit-shutdown-"), port: 0, env: {}, log: () => {} });
  d.app.db.exec("CREATE TABLE orb93_writes (value TEXT NOT NULL)");
  const person = addPerson(d.app, { name: "owner" }, "test");
  const session = d.web.sessions.create(person.id);
  const headers = { cookie: `orbit_sid_${d.web.port}=${session.sid}`, "x-orbit-csrf": session.csrf, "content-type": "application/json" };
  return { d, headers };
}

test("종료: 느린 쓰기 처리가 응답하고 난 뒤에 DB 를 닫는다", async () => {
  const { d, headers } = await world();
  const entered = deferred();
  const release = deferred();
  const errors: string[] = [];
  handlers.set(d.app, async ({ app }: Ctx) => {
    entered.resolve();
    await release.promise;
    try {
      app.db.prepare("INSERT INTO orb93_writes (value) VALUES (?)").run("done");
      return { saved: true };
    } catch (e) {
      errors.push((e as Error).message);
      throw e;
    }
  });
  try {
    const response = call(d.web.port, "/api/orb93-slow", { method: "POST", headers, body: {} });
    await entered.promise;
    const stopping = d.stop("시험");
    await new Promise((r) => setTimeout(r, 30));
    release.resolve();
    const result = await response;
    await stopping;
    assert.deepEqual(errors, [], "DB 를 닫은 뒤 요청이 이어졌다");
    assert.equal(result.status, 200);
    assert.deepEqual(result.json, { saved: true });
    assert.throws(() => d.app.db.prepare("SELECT 1"), /database is not open/);
    const saved = openDb(d.app.home);
    try { assert.deepEqual(saved.prepare("SELECT value FROM orb93_writes").all().map((r) => r.value), ["done"]); }
    finally { saved.close(); }
  } finally {
    release.resolve();
    await d.stop("시험 정리");
  }
});

test("종료: 응답 없는 처리는 짧은 시험 상한 뒤 끊고, 로그에는 개수·경로만 남긴다", async (t) => {
  const { d, headers } = await world();
  const { app, web: ws } = d;
  const entered = deferred();
  const release = deferred();
  handlers.set(app, async () => { entered.resolve(); await release.promise; return { ok: true }; });
  const logs: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: unknown) => { logs.push(String(chunk)); return true; });
  const response = call(ws.port, "/api/orb93-slow?private=orb93-query-marker", { headers });
  try {
    await entered.promise;
    const started = Date.now();
    // 상한을 없앤 사본도 시험 자체를 붙잡지는 않도록 실패용 안전망을 둔다.
    const watchdog = setTimeout(release.resolve, 1000);
    try {
      const closing = ws.close(40);
      assert.equal(ws.close(), closing, "두 번째 close 가 다른 종료 대기를 시작했다");
      await d.stop("시험");
    } finally { clearTimeout(watchdog); }
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 25 && elapsed < 750, `종료 상한이 지켜지지 않았다: ${elapsed}ms`);
    assert.equal((await response).status, 0);
    assert.throws(() => app.db.prepare("SELECT 1"), /database is not open/);
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, /1건.*\/api\/orb93-slow/);
    assert.doesNotMatch(logs[0]!, /private|orb93-query-marker/);
  } finally {
    release.resolve();
    await ws.close();
    await d.stop("시험 정리");
    await response;
  }
});

test("종료: 열린 SSE 는 기다리지 않고 폴링·구독도 끝낸다", async () => {
  const app = memApp();
  const ws = await startWeb(app);
  const owner = addPerson(app, { name: "owner" }, "test");
  const session = ws.sessions.create(owner.id);
  const stream = await sse(ws.port, { cookie: `orbit_sid_${ws.port}=${session.sid}` });
  try {
    assert.equal(stream.status, 200);
    let reads = 0;
    const since = app.bus.since.bind(app.bus);
    app.bus.since = (...args) => { reads++; return since(...args); };
    app.bus.emit("work", { id: "orb93" });
    const started = Date.now();
    await ws.close(40);
    assert.ok(Date.now() - started < 750, "SSE 가 종료 대기를 붙잡았다");
    const atClose = reads;
    await new Promise((r) => setTimeout(r, 1100));
    assert.equal(reads, atClose, "닫힌 SSE 가 DB 를 다시 읽었다");
    assert.equal((await call(ws.port, "/healthz")).status, 0);
  } finally {
    stream.close();
    await ws.close();
  }
});

test("종료: 브라우저가 먼저 끊어도 handler 가 끝나기 전에는 내려가지 않는다", async () => {
  const { d, headers } = await world();
  const entered = deferred();
  const release = deferred();
  handlers.set(d.app, async ({ app }) => {
    entered.resolve();
    await release.promise;
    app.db.prepare("INSERT INTO orb93_writes (value) VALUES ('disconnected')").run();
    return { ok: true };
  });
  const request = http.request({ host: "127.0.0.1", port: d.web.port, path: "/api/orb93-slow", headers, agent: false });
  request.on("error", () => {});
  request.end();
  try {
    await entered.promise;
    request.destroy();
    let stopped = false;
    const stopping = d.stop("시험").then(() => { stopped = true; });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(stopped, false, "연결이 끊겼다고 DB 를 먼저 닫았다");
    release.resolve();
    await stopping;
  } finally {
    release.resolve();
    request.destroy();
    await d.stop("시험 정리");
  }
});

let serviceGate: ReturnType<typeof deferred> | undefined;
let serviceEntered: ReturnType<typeof deferred> | undefined;
registerService({ name: "orb93-slow-stop", start: () => async () => { serviceEntered?.resolve(); await serviceGate?.promise; } });

test("종료: 다른 서비스의 stop 을 기다리는 동안부터 새 웹 요청을 막는다", async () => {
  const { d, headers } = await world();
  const entered = deferred();
  const release = deferred();
  handlers.set(d.app, async () => { entered.resolve(); await release.promise; return { ok: true }; });
  const response = call(d.web.port, "/api/orb93-slow", { headers });
  await entered.promise;
  serviceGate = deferred();
  serviceEntered = deferred();
  try {
    const stopping = d.stop("시험");
    await serviceEntered.promise;
    assert.equal((await call(d.web.port, "/healthz")).status, 503);
    serviceGate.resolve();
    release.resolve();
    await response;
    await stopping;
  } finally {
    serviceGate.resolve();
    release.resolve();
    await response;
    serviceGate = undefined;
    serviceEntered = undefined;
    await d.stop("시험 정리");
  }
});

test("종료: 기다리는 동안 새 요청은 짧은 한국어 503 을 받는다", async () => {
  const { d, headers } = await world();
  const entered = deferred();
  const release = deferred();
  handlers.set(d.app, async () => { entered.resolve(); await release.promise; return { ok: true }; });
  try {
    const first = call(d.web.port, "/api/orb93-slow", { headers });
    await entered.promise;
    const stopping = d.stop("시험");
    const next = await call(d.web.port, "/healthz");
    release.resolve();
    await first;
    await stopping;
    assert.equal(next.status, 503);
    assert.match(next.text, /종료/);
    assert.ok(next.text.length < 100);
  } finally {
    release.resolve();
    await d.stop("시험 정리");
  }
});

test("종료: 큰 응답도 끝까지 전달한 뒤 연결을 닫는다", async () => {
  const { d, headers } = await world();
  const entered = deferred();
  const release = deferred();
  const payload = "x".repeat(4 * 1024 * 1024);
  handlers.set(d.app, async () => { entered.resolve(); await release.promise; return { payload }; });
  try {
    const response = call(d.web.port, "/api/orb93-slow", { headers });
    await entered.promise;
    const stopping = d.stop("시험");
    release.resolve();
    const result = await response;
    await stopping;
    assert.equal(result.status, 200);
    assert.equal((result.json as { payload: string }).payload.length, payload.length);
  } finally {
    release.resolve();
    await d.stop("시험 정리");
  }
});
