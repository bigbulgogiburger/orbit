import assert from "node:assert/strict";
import test, { type TestContext, after } from "node:test";
import { setImmediate } from "node:timers/promises";
import { inspect } from "node:util";
import { beginShutdown, runForApp } from "../../src/core/drain.ts";
import { githubRequest } from "../../src/tracker/github-rest.ts";
import { importHostChange, listHostChanges } from "../../src/tracker/hostchange.ts";
import { request as gitlabRequest } from "../../src/tracker/gitlab.ts";
import { retryTrackerRead } from "../../src/tracker/http.ts";
import { jiraRequest } from "../../src/tracker/jira.ts";
import { setTrackerSecret } from "../../src/tracker/secrets.ts";
import { addTracker, probeGithubTracker } from "../../src/tracker/tracker.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanupAll } from "../runner/helpers.ts";
import { dumpDb, gitlabMock, project, trackerApp } from "./helpers.ts";

after(cleanupAll);
const TOKEN = "fake-retry-token-0123456789ABC";
const URL_SECRET = "fake-private-cursor-ABC";
const REPO = "repos/o/n";
const READ = `${REPO}/issues?cursor=${URL_SECRET}`;
const nativeFetch = globalThis.fetch;

function githubToLoopback(t: TestContext, base: string) {
  const attempts: { method: string | undefined; signal: AbortSignal | null | undefined }[] = [];
  const failures: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    assert.ok(input.startsWith("https://api.github.com/"));
    attempts.push({ method: init?.method, signal: init?.signal });
    try {
      return await nativeFetch(input.replace("https://api.github.com", base), init);
    } catch (e) {
      failures.push((e as { cause?: { code?: unknown } }).cause?.code);
      throw e;
    }
  });
  return { attempts, failures };
}

test("ORB-380 GitHub GET: 기본 keep-alive 를 넘겨 닫힌 소켓을 만난 뒤 한 번 다시 읽는다", async (t) => {
  let dropOnArrival = false;
  const server = await gitlabMock((req) => {
    // Node 가 닫힌 유휴 연결을 미리 버린 경우에도 실제 소켓 종료를 시험한다.
    if (req.url === `/${READ}` && failures.length === 0) {
      dropOnArrival = true;
      return null;
    }
    return { status: 200, body: { id: 1 } };
  });
  const { attempts, failures } = githubToLoopback(t, server.base);
  t.after(server.close);
  assert.deepEqual(await githubRequest(REPO, TOKEN), { ok: true, v: { id: 1 } });
  await setImmediate();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6_500);
  const r = await githubRequest(READ, TOKEN);
  assert.deepEqual(r, { ok: true, v: { id: 1 } });
  assert.equal(failures.length, 1);
  assert.ok(failures[0] === "UND_ERR_SOCKET" || failures[0] === "ECONNRESET", "첫 요청은 실제로 끊긴 소켓 오류여야 한다");
  assert.deepEqual(attempts.map(x => x.method), ["GET", "GET", "GET"]);
  assert.equal(attempts[1]?.signal, attempts[2]?.signal, "재시도가 시간 상한을 새로 시작했다");
  assert.equal(server.seen.filter(x => x.url === `/${READ}`).length, dropOnArrival ? 2 : 1);
  assert.ok(server.seen.every(x => x.headers.authorization === `Bearer ${TOKEN}`), "같은 읽기 인증이 전달되지 않았다");
  t.diagnostic(dropOnArrival ? "클라이언트가 유휴 소켓을 버려 모의 서버에서 첫 읽기 소켓을 끊었다" : "첫 읽기는 만료된 소켓에서 서버 도착 전에 끊겼다");
});

test("ORB-380 GitHub POST: 동기 지연 뒤 서버가 응답 없이 끊겨도 쓰기는 한 번만 받는다", async (t) => {
  const server = await gitlabMock((req) => req.method === "POST" ? null : { status: 200, body: { id: 1 } });
  t.after(server.close);
  const { attempts } = githubToLoopback(t, server.base);
  assert.ok((await githubRequest(REPO, TOKEN)).ok);
  await setImmediate();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 6_500);
  // 유휴 소켓 종료를 먼저 처리해, 쓰기가 서버에 도착한 뒤 응답을 놓치는 길을 확인한다.
  await setImmediate();
  const r = await githubRequest(`${REPO}/issues`, TOKEN, { title: "fixture" });
  assert.deepEqual(r, { ok: false, message: "GitHub 연결·응답을 읽지 못했어요" });
  assert.deepEqual(attempts.map(x => x.method), ["GET", "POST"]);
  assert.equal(server.seen.filter(x => x.method === "POST").length, 1);
});

test("ORB-380 GitHub 읽기 두 번 모두 연결 종료: 바깥 변경은 UNAVAILABLE 이고 빈 행을 만들지 않는다", async (t) => {
  const server = await gitlabMock(() => null);
  t.after(server.close);
  const { attempts } = githubToLoopback(t, server.base);
  const app = trackerApp();
  t.after(() => app.db.close());
  app.vault = createMemoryVault();
  const tracker = addTracker(app, { projectId: project(app), kind: "github", repo: "o/n", auth: "token" }, "test");
  await setTrackerSecret(app, tracker.id, "token", TOKEN, "test");
  await assert.rejects(importHostChange(app, tracker.id, 2, "test"), { code: "UNAVAILABLE", message: "PR #2 을 읽지 못했어요 - GitHub 연결·응답을 읽지 못했어요" });
  assert.deepEqual(attempts.map(x => x.method), ["GET", "GET"]);
  assert.equal(server.seen.length, 2);
  assert.deepEqual(listHostChanges(app), []);
  assert.equal(dumpDb(app).includes(TOKEN), false);
});

for (const adapter of ["gitlab", "jira"] as const) {
  test(`ORB-380 ${adapter} GET: 서버가 첫 요청의 소켓을 끊으면 한 번 다시 읽는다`, async (t) => {
    let received = 0;
    const server = await gitlabMock(() => ++received === 1 ? null : { status: 200, body: { id: 1 } });
    t.after(server.close);
    const r = adapter === "gitlab" ? await gitlabRequest(`${server.base}/api/v4/version`, TOKEN)
      : await jiraRequest(server.base, "/rest/api/3/myself", { email: "fixture@example.test", token: TOKEN });
    assert.ok(r.ok);
    assert.deepEqual(server.seen.map(x => x.method), ["GET", "GET"]);
  });
}

test("ORB-380 HTTP 오류 응답은 요청 한 번으로 끝난다", async (t) => {
  const server = await gitlabMock((req) => ({ status: req.url.includes("500") ? 500 : 401, body: TOKEN }));
  t.after(server.close);
  const { attempts } = githubToLoopback(t, server.base);
  for (const status of [401, 500]) {
    const r = await githubRequest(`${REPO}/issues/${status}`, TOKEN);
    assert.ok(!r.ok);
    assert.equal(r.status, status);
    assert.equal(r.message.includes(TOKEN), false);
  }
  assert.equal(attempts.length, 2);
  assert.equal(server.seen.length, 2);
});

test("ORB-380 중첩된 연결 오류만 다시 읽고 실패 상세는 응답·로그·감사에 남기지 않는다", async (t) => {
  const log = t.mock.method(console, "error", () => {});
  const warn = t.mock.method(console, "warn", () => {});
  const info = t.mock.method(console, "log", () => {});
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    const error = Object.assign(new Error(`Authorization: Bearer ${TOKEN} https://api.github.com/${READ}`), { code: "EPIPE" });
    throw new TypeError("fetch failed", { cause: new Error("transport", { cause: error }) });
  });
  const app = trackerApp();
  t.after(() => app.db.close());
  app.vault = createMemoryVault();
  const tracker = addTracker(app, { projectId: project(app), kind: "github", repo: "o/n", auth: "token" }, "test");
  await setTrackerSecret(app, tracker.id, "token", TOKEN, "test");
  const r = await probeGithubTracker(app, tracker.id, "test");
  assert.equal(r.ok, false);
  assert.equal(r.cause, "network");
  assert.equal(calls, 2);
  const raw = await githubRequest(READ, TOKEN);
  const logs = [log, warn, info].flatMap(m => m.mock.calls.map(c => c.arguments));
  const output = inspect(logs, { depth: 10 }) + JSON.stringify({ r, raw }) + dumpDb(app);
  for (const s of [TOKEN, URL_SECRET, "Authorization: Bearer"]) assert.equal(output.includes(s), false, "연결 오류의 상세 값이 나갔다");
});

test("ORB-380 제한 시간·취소·다른 오류는 다시 보내지 않는다", async (t) => {
  let calls = 0;
  const socketError = Object.assign(new Error("closed"), { code: "ECONNRESET" });
  let failure: unknown;
  let shutdown: (() => void) | undefined;
  t.mock.method(globalThis, "fetch", async () => { calls++; shutdown?.(); throw failure; });
  for (const cause of [
    new DOMException("deadline", "TimeoutError"),
    Object.assign(new Error("deadline"), { code: "UND_ERR_HEADERS_TIMEOUT" }),
    Object.assign(new Error("closed", { cause: new DOMException("deadline", "TimeoutError") }), { code: "ECONNRESET" }),
    Object.assign(new Error("bad DNS"), { code: "ENOTFOUND" }),
    new Error("ECONNRESET in text only"),
  ]) {
    failure = new TypeError("fetch failed", { cause });
    calls = 0;
    assert.ok(!(await githubRequest(READ, TOKEN)).ok);
    assert.equal(calls, 1);
  }
  const app = trackerApp();
  t.after(() => app.db.close());
  shutdown = () => beginShutdown(app);
  failure = new TypeError("fetch failed", { cause: socketError });
  calls = 0;
  assert.ok(!(await runForApp(app, () => githubRequest(READ, TOKEN))).ok);
  assert.equal(calls, 1);
});

test("ORB-380 공용 요청에서 HEAD 는 한 번 더 보내고 변경 메서드는 소켓 오류를 돌려준다", async (t) => {
  const error = Object.assign(new Error("closed"), { code: "ECONNRESET" });
  let calls = 0;
  const mock = t.mock.method(globalThis, "fetch", async () => {
    if (++calls === 1) throw error;
    return new Response(null, { status: 204 });
  });
  const send = (init: RequestInit) => fetch("http://127.0.0.1", init);
  assert.equal((await retryTrackerRead(send, { method: "HEAD" })).status, 204);
  assert.equal(mock.mock.callCount(), 2);
  for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
    calls = 0;
    await assert.rejects(retryTrackerRead(send, { method }), (e) => e === error);
    assert.equal(calls, 1);
  }
});
