import assert from "node:assert/strict";
import cp, { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import workerThreads from "node:worker_threads";
import test, { after } from "node:test";
import { beginShutdown, runForApp } from "../../src/core/drain.ts";
import { readContextOff, terminateOffload } from "../../src/web/offload.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup, memApp } from "./helpers.ts";

after(async () => { await terminateOffload(); await cleanup(); });
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
const alive = (pid: number): boolean => {
  try { process.kill(pid, 0); } catch (e) { return (e as NodeJS.ErrnoException).code !== "ESRCH"; }
  if (process.platform === "win32") return true;
  const r = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  // 조회 실패는 모름. Z만 실행 불가능한 종료 상태로 확인한다.
  return r.status !== 0 || !/^Z\S*$/.test(r.stdout.trim());
};

test("ORB212 D5: 생존 PID는 살아 있고 상태 조회 실패·빈 답은 종료로 치지 않는다", (t) => {
  assert.equal(alive(process.pid), true);
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  let status = 0, stdout = "Z";
  t.mock.method(cp, "spawnSync", () => ({ status, stdout }));
  syncBuiltinESMExports();
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  try {
    assert.equal(alive(process.pid), false, "Z는 실행 불가능한 종료 상태");
    stdout = "S";
    assert.equal(alive(process.pid), true);
    stdout = "";
    assert.equal(alive(process.pid), true);
    status = 1; stdout = "Z";
    assert.equal(alive(process.pid), true, "조회 실패를 종료로 보았다");
  } finally { Object.defineProperty(process, "platform", platform); t.mock.restoreAll(); syncBuiltinESMExports(); }
});
async function until(fn: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) { assert.ok(Date.now() < end, "가짜 Git 장벽/프로세스 정리 시간 초과"); await delay(20); }
}

// 실제 readContextOff 경로의 worker에서만 Git 실행 파일을 바꾼다. 제품 소스를 고치지 않는다.
async function fixture(dropStop = false) {
  await terminateOffload();
  const dir = tmp("orbit-r1-worker-"), marker = join(dir, "pids.json");
  const grandReady = join(dir, "grand-ready");
  const child = join(dir, "long-git.mjs"), preload = join(dir, "preload.mjs");
  const grandCode = `require('node:fs').writeFileSync(${JSON.stringify(grandReady)},String(process.pid));setTimeout(()=>{},120000);`;
  writeFileSync(child, `import{spawn}from'node:child_process';import{writeFileSync}from'node:fs';const grand=spawn(process.execPath,['-e',${JSON.stringify(grandCode)}],{stdio:'ignore',windowsHide:true});writeFileSync(${JSON.stringify(marker)},JSON.stringify([process.pid,grand.pid]));setTimeout(()=>{},120000);`);
  writeFileSync(preload, `import cp from'node:child_process';import{syncBuiltinESMExports}from'node:module';import{isMainThread}from'node:worker_threads';if(!isMainThread){const original=cp.spawn;cp.spawn=(file,args,opts)=>{return file==='git'?original(process.execPath,[${JSON.stringify(child)}],opts):original(file,args,opts)};syncBuiltinESMExports();}`);
  const Original = workerThreads.Worker;
  let spawned = 0;
  workerThreads.Worker = new Proxy(Original, {
    construct(Target, args: ConstructorParameters<typeof Original>) {
      spawned++;
      const w = new Target(args[0], { ...args[1], execArgv: ["--import", "tsx", "--import", pathToFileURL(preload).href] });
      if (dropStop) {
        const post = w.postMessage.bind(w);
        w.postMessage = (value, ...rest) => { if (value?.control !== "stop") post(value, ...rest); };
      }
      return w;
    },
  });
  syncBuiltinESMExports();
  const app = memApp();
  const pending = runForApp(app, () => readContextOff(app, { repoDir: dir, home: app.home }))
    .then(value => ({ value, error: null }), (error: unknown) => ({ value: null, error }));
  const pids = (): number[] => existsSync(marker) ? JSON.parse(readFileSync(marker, "utf8")) as number[] : [];
  const tidy = async () => {
    workerThreads.Worker = Original;
    syncBuiltinESMExports();
    beginShutdown(app);
    await terminateOffload();
    // RED/상한 시험에서 남긴, 이 픽스처가 소유한 PID만 정리한다.
    for (const pid of pids()) if (alive(pid)) {
      if (process.platform === "win32") await new Promise<void>(done => {
        const k = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        k.on("error", () => done()); k.on("close", () => done());
      });
      else { try { process.kill(pid, "SIGKILL"); } catch { /* 이미 끝남 */ } }
    }
    await pending;
    await until(() => pids().every(pid => !alive(pid)));
  };
  try { await until(() => pids().length === 2 && existsSync(grandReady)); }
  catch (e) { await tidy(); const result = await pending; throw new Error(`${String(e)}; workers=${spawned}; result=${JSON.stringify(result)}`); }
  return { app, pending, pids, tidy };
}

test("ORB79-R1 worker: 앱 종료는 Git 자식과 손주의 실제 종료 뒤에 반환한다", async () => {
  const f = await fixture();
  try {
    assert.ok(f.pids().every(alive));
    beginShutdown(f.app);
    const result = await f.pending;
    assert.deepEqual(f.pids().filter(alive), [], "worker만 끝나고 Git 프로세스 트리가 남았다");
    // Windows 는 읽기마다 작업 개체를 두지 않아(#176) 트리를 끊되 전체 종료는 모름으로 남긴다. POSIX 는 확인 뒤 종료 중으로 끝난다.
    assert.match(String(result.error), process.platform === "win32" ? /WORKER_STOP_UNCONFIRMED/ : /종료 중/);
  } finally { await f.tidy(); }
});

test("ORB79-R1 worker: 명시적 종료도 Git 트리를 정리한 뒤에만 대체 계산한다", async () => {
  const f = await fixture();
  try {
    await terminateOffload();
    await f.pending;
    assert.deepEqual(f.pids().filter(alive), [], "종료 확인 전에 대체 계산이 반환됐다");
  } finally { await f.tidy(); }
});

test("ORB79-R3·ORB176 worker: Windows 에서 읽기를 취소하면 트리를 끊되 확인하지 못하므로 모름이다(작업 개체 없음)", { skip: process.platform !== "win32" }, async () => {
  const f = await fixture();
  try {
    const result = await terminateOffload();
    const pending = await f.pending;
    assert.equal(f.pids().length, 2, "취소 대상 프로세스가 시작되지 않았다");
    assert.match(String(pending.error), /WORKER_STOP_UNCONFIRMED/);
    assert.deepEqual(result, { confirmed: false, forced: true });
    assert.equal(pending.value, null);
  } finally { await f.tidy(); }
});

test("ORB79-R1 worker: 종료 확인 응답이 없으면 상한 뒤 강제 종료하고 모름으로 남긴다", async () => {
  const f = await fixture(true);
  try {
    const result: unknown = await terminateOffload();
    const pending = await f.pending;
    assert.match(String(pending.error), /WORKER_STOP_UNCONFIRMED/);
    assert.deepEqual(result, { confirmed: false, forced: true });
    assert.equal(pending.value, null, "종료를 모르는 일을 성공/대체 계산으로 바꿨다");
  } finally { await f.tidy(); }
});
