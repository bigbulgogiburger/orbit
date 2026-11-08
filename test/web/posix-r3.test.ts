import assert from "node:assert/strict";
import cp from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test, { after } from "node:test";
import workerThreads from "node:worker_threads";
import { beginShutdown, runForApp, shutdownSignal } from "../../src/core/drain.ts";
import { gitStopConfirmed, tryGitAsync } from "../../src/runner/git.ts";
import { mergeGateOff, terminateOffload } from "../../src/web/offload.ts";
import { gateOf, mergeWorld, moveMain } from "../merge/helpers.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup, memApp } from "./helpers.ts";

after(async () => { await terminateOffload(); await cleanup(); });
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));

test("ORB79-R3 POSIX: 정상 merge-tree는 직접 조회와 같은 HOLD와 결과 tree를 반환한다", async () => {
  const w = await mergeWorld({ check: "none", review: "none" });
  moveMain(w.path);
  const direct = await gateOf(w);
  assert.equal(direct.verdict, "HOLD");
  assert.match(direct.resultTree ?? "", /^[0-9a-f]{40}$/);
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
  const Original = workerThreads.Worker;
  try {
    workerThreads.Worker = new Proxy(Original, { construct() { throw new Error("fixture: inline fallback"); } });
    syncBuiltinESMExports();
    Object.defineProperty(process, "platform", { value: "linux" });
    const off = await mergeGateOff(w.app, { projectId: w.projectId, path: w.path }).then(value => ({ value, error: null }), (error: unknown) => ({ value: null, error }));
    assert.equal(off.error, null, String(off.error));
    assert.deepEqual(off.value, direct);
  } finally {
    Object.defineProperty(process, "platform", descriptor);
    workerThreads.Worker = Original;
    syncBuiltinESMExports();
    await terminateOffload();
  }
});

test("ORB79-R3 POSIX: 취소 뒤 프로세스 그룹 부재를 확인하지 못하면 여전히 모름이다", async () => {
  const app = memApp(), dir = tmp("orbit-r3-posix-"), marker = join(dir, "pid"), script = join(dir, "read.mjs");
  writeFileSync(script, `import{writeFileSync}from'node:fs';writeFileSync(${JSON.stringify(marker)},String(process.pid));setTimeout(()=>{},120000);`);
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
  const originalSpawn = cp.spawn, originalKill = process.kill;
  let pending: Promise<unknown> | undefined;
  try {
    cp.spawn = ((file: string, args: string[], opts: cp.SpawnOptions) => file === "git" ? originalSpawn(process.execPath, [script], opts) : originalSpawn(file, args, opts)) as typeof cp.spawn;
    process.kill = ((pid: number, signal?: NodeJS.Signals | number) => {
      if (pid < 0) throw Object.assign(new Error("fixture: group query denied"), { code: "EPERM" });
      return originalKill(pid, signal);
    }) as typeof process.kill;
    syncBuiltinESMExports();
    Object.defineProperty(process, "platform", { value: "linux" });
    pending = runForApp(app, () => tryGitAsync(dir, ["merge-tree", "--write-tree"]));
    const until = Date.now() + 10_000;
    while (!existsSync(marker)) { assert.ok(Date.now() < until); await delay(10); }
    beginShutdown(app);
    const ended = await Promise.race([pending.then(() => true), delay(3000).then(() => false)]);
    assert.ok(ended, "merge-tree 읽기가 취소를 무시했다");
    assert.equal(gitStopConfirmed(shutdownSignal(app)), false);
  } finally {
    Object.defineProperty(process, "platform", descriptor);
    cp.spawn = originalSpawn; process.kill = originalKill; syncBuiltinESMExports();
    beginShutdown(app);
    if (existsSync(marker)) { try { originalKill(Number(readFileSync(marker, "utf8")), "SIGKILL"); } catch { /* 이미 끝남 */ } }
    await pending;
  }
});
