import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { beginShutdown, cleanupForApp, finishShutdown, runForApp, runForAppTask, shutdownSignal, workSignal } from "../../src/core/drain.ts";
import { runArgv } from "../../src/runner/proc.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { pidAlive } from "../../src/org/runs.ts";
import { postJson } from "../../src/gateway/http.ts";
import { cardStateOff, terminateOffload } from "../../src/web/offload.ts";
import { checkNow, reviewAsRun } from "../../src/web/gitcards.ts";
import { commentOnWork, probeTracker, syncTracker } from "../../src/tracker/tracker.ts";
import { doctorLocation, doctorTool } from "../../src/exec/doctor.ts";
import { cleanup, memApp } from "../web/helpers.ts";
import { closeMocks, json, mockServer } from "../gateway/helpers.ts";

after(async () => { await terminateOffload(); await closeMocks(); await cleanup(); });
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

test("종료 신호: 앱마다 하나이며 비동기 호출 사슬 밖·다른 앱으로 새지 않는다", async () => {
  const app = memApp();
  const other = memApp();
  assert.equal(shutdownSignal(app), shutdownSignal(app));
  await runForApp(app, async () => { await Promise.resolve(); assert.equal(workSignal(), shutdownSignal(app)); });
  assert.equal(workSignal(), undefined);
  beginShutdown(app);
  assert.equal(shutdownSignal(app).aborted, true);
  assert.equal(shutdownSignal(other).aborted, false);
  assert.throws(() => runForApp(app, () => "success"), /종료 중/);
  assert.equal(runForApp(other, () => "other"), "other");
});

test("ORB79-R2 종료 신호: 독립 읽기는 별도 증거 범위이고 앱 종료는 모두에게 전파된다", async () => {
  const app = memApp(), signals: AbortSignal[] = [];
  const read = () => runForAppTask(app, async signal => {
    signals.push(signal);
    await Promise.resolve();
    assert.equal(workSignal(), signal);
  });
  await Promise.all([read(), read()]);
  assert.notEqual(signals[0], signals[1], "서로 다른 읽기가 종료 증거 범위를 공유한다");
  assert.notEqual(signals[0], shutdownSignal(app));
  beginShutdown(app);
  assert.ok(signals.every(signal => signal.aborted));
  assert.throws(() => runForAppTask(app, () => "new work"), /종료 중/);
});

test("종료 신호: 이미 돌던 자식은 끊고 후속 명령은 시작하지 않는다", async () => {
  const app = memApp();
  const started = join(app.home, "started");
  const late = join(app.home, "late");
  const script = join(app.home, "slow.mjs");
  writeFileSync(script, `import{writeFileSync}from'node:fs';writeFileSync(${JSON.stringify(started)},String(process.pid));setTimeout(()=>writeFileSync(${JSON.stringify(late)},'bad'),5000);setInterval(()=>{},1000);`);
  const running = runForApp(app, () => runArgv(process.execPath, [script], { cwd: app.home, env: childEnv(process.env), timeoutSec: 10, maxBytes: 4096 }));
  const until = Date.now() + 5000;
  while (!existsSync(started)) { assert.ok(Date.now() < until); await delay(10); }
  beginShutdown(app);
  const result = await running;
  assert.notEqual(result.exitCode, 0);
  assert.equal(pidAlive(Number(readFileSync(started, "utf8"))), false, "실제 자식 프로세스가 남았다");
  assert.equal(existsSync(late), false, "중단한 자식이 계속 실행됐다");
});

test("종료 신호: await 뒤 시작하려던 HTTP·자식도 실제 시작 전에 거절한다", async () => {
  const app = memApp();
  const receiver = await mockServer((_hit, res) => json(res, 200, {}));
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const http = runForApp(app, async () => { await gate; return postJson(receiver.url, "{}", {}); });
  const child = runForApp(app, async () => { await gate; return runArgv(process.execPath, ["--version"], { cwd: app.home, env: childEnv(process.env), timeoutSec: 10, maxBytes: 4096 }); });
  beginShutdown(app);
  release();
  assert.deepEqual((await http).ok, false);
  await assert.rejects(child, /종료 중/);
  assert.equal(receiver.hits.length, 0);
});

test("종료 신호: worker를 끊은 계산을 inline으로 다시 시작하지 않는다", async () => {
  const app = memApp();
  const pending = cardStateOff(app, app.home);
  beginShutdown(app);
  // Windows 는 진행 중이던 git 읽기를 끊으면 트리 종료를 확인하지 못해 모름(WORKER_STOP_UNCONFIRMED)으로 끝난다(#176).
  // 확인된 정지면 종료 중으로 끝난다. 둘 다 inline 으로 다시 계산하지 않았다는 뜻이다. POSIX 는 늘 확인한다.
  await assert.rejects(pending, process.platform === "win32" ? /종료 중|WORKER_STOP_UNCONFIRMED/ : /종료 중/);
});

test("종료 신호: 검사·리뷰·동기화·댓글·헬스 체크 진입은 닫힌 DB를 읽기 전에 거절한다", async () => {
  const app = memApp();
  beginShutdown(app);
  app.db.close();
  for (const pending of [
    checkNow(app, "missing", "test"),
    reviewAsRun(app, "missing", "test", { trigger: "human", projectId: "missing" }),
    syncTracker(app, "missing", "test"),
    probeTracker(app, "missing", "test"),
    commentOnWork(app, "missing", "text", "test"),
    doctorTool(app, "ssh", "test"),
    doctorLocation(app, "missing", "test"),
  ]) await assert.rejects(pending, /종료 중/);
});

test("종료 신호: 멈춤에 필요한 정리도 DB 종료 경계 뒤에는 새 자식을 띄우지 않는다", async () => {
  const app = memApp();
  beginShutdown(app);
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const pending = cleanupForApp(app, async () => { await gate; return runArgv(process.execPath, ["--version"], { cwd: app.home, env: childEnv(process.env), timeoutSec: 10, maxBytes: 4096 }); });
  finishShutdown(app);
  release();
  await assert.rejects(pending, /종료 중/);
  assert.throws(() => cleanupForApp(app, () => "success"), /종료가 끝나/);
});
