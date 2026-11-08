import assert from "node:assert/strict";
import cp from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test, { after } from "node:test";
import { beginShutdown, runForApp, shutdownSignal } from "../../src/core/drain.ts";
import { gitStopConfirmed, tryGit as tryGitSync, tryGitAsync } from "../../src/runner/git.ts";
import { cleanup, memApp } from "../web/helpers.ts";
import { initRepo, tmp } from "./helpers.ts";

after(cleanup);
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function until(fn: () => boolean): Promise<void> {
  const end = Date.now() + 25_000;
  while (!fn()) { assert.ok(Date.now() < end, "가짜 Git 준비/정리 상한"); await delay(20); }
}

function replaceGit(script: string): () => void {
  const original = cp.spawn;
  cp.spawn = ((file: string, args: string[], opts: cp.SpawnOptions) => {
    const child = file === "git" ? original(process.execPath, [script], opts) : original(file, args, opts);
    if (file !== "git" && child.send !== undefined) {
      const send = child.send.bind(child);
      child.send = ((message: cp.Serializable, ...rest: unknown[]) => {
        const next = typeof message === "object" && message !== null && "file" in message && message.file === "git" ? { ...message, file: process.execPath, args: [script] } : message;
        return Reflect.apply(send, child, [next, ...rest]) as boolean;
      }) as typeof child.send;
    }
    return child;
  }) as typeof cp.spawn;
  syncBuiltinESMExports();
  return () => { cp.spawn = original; syncBuiltinESMExports(); };
}

test("ORB79-R2 Git: 취소 직후 부모가 자연 종료해도 분리된 손주를 끝내고 트리 전체를 확인한다", async () => {
  const dir = tmp("orbit-r2-tree-"), marker = join(dir, "pids"), ready = join(dir, "ready"), exit = join(dir, "exit");
  const script = join(dir, "git.mjs");
  const grand = `require('node:fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setTimeout(()=>{},120000);`;
  // Windows는 detached 자손도 작업 개체에 남는다. POSIX는 기존 종료 경계인 같은 프로세스 그룹에서 stdio를 분리한다.
  writeFileSync(script, `import{spawn}from'node:child_process';import{existsSync,writeFileSync}from'node:fs';const c=spawn(process.execPath,['-e',${JSON.stringify(grand)}],{stdio:'ignore',detached:${process.platform === "win32"},windowsHide:true});c.unref();writeFileSync(${JSON.stringify(marker)},JSON.stringify([process.pid,c.pid]));while(!existsSync(${JSON.stringify(exit)}))await new Promise(r=>setTimeout(r,5));`);
  const original = cp.spawn, restore = replaceGit(script);
  const app = memApp();
  const pending = runForApp(app, () => tryGitAsync(dir, ["rev-parse", "--show-toplevel"]));
  const pids = (): number[] => existsSync(marker) ? JSON.parse(readFileSync(marker, "utf8")) as number[] : [];
  try {
    await until(() => pids().length === 2 && existsSync(ready));
    assert.ok(pids().every(alive));
    beginShutdown(app);
    assert.equal(gitStopConfirmed(shutdownSignal(app)), false, "트리 정리가 진행 중인데 종료 확인을 먼저 내줬다");
    writeFileSync(exit, "exit parent");
    await pending;
    const live = pids().filter(alive);
    assert.ok(live.length === 0 || !gitStopConfirmed(shutdownSignal(app)), "분리된 자식이 살아 있는데 부모 close를 트리 종료로 인정했다");
    assert.deepEqual(live, [], "취소된 Git의 분리된 자식이 남았다");
    assert.equal(gitStopConfirmed(shutdownSignal(app)), true, "트리 전체 종료를 확인하지 못했다");
  } finally {
    restore();
    writeFileSync(exit, "cleanup");
    beginShutdown(app);
    await pending;
    for (const pid of pids()) if (alive(pid)) {
      if (process.platform === "win32") await new Promise<void>(done => { const k = original("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }); k.on("error", () => done()); k.on("close", () => done()); });
      else { try { process.kill(pid, "SIGKILL"); } catch { /* 이미 끝남 */ } }
    }
    await until(() => pids().every(pid => !alive(pid)));
  }
});

test("ORB79-R3 Git: 동기 ref 쓰기와 기록이 대기 중인 종료보다 먼저 끝난다", async () => {
  const { dir, head } = initRepo({ "x.txt": "fixture\n" }), app = memApp(), events: string[] = [];
  const original = cp.spawnSync;
  cp.spawnSync = ((file: string, args: string[], opts: cp.SpawnSyncOptions) => {
    if (file !== "git" || !args.includes("update-ref")) return original(file, args, opts);
    queueMicrotask(() => { beginShutdown(app); events.push("shutdown"); });
    const result = original(file, args, opts); events.push("write"); return result;
  }) as typeof cp.spawnSync;
  syncBuiltinESMExports();
  try {
    const result = runForApp(app, () => { const r = tryGitSync(dir, ["update-ref", "refs/heads/fixture", head]); events.push("record"); return r; });
    assert.equal(result.status, 0);
    assert.deepEqual(events, ["write", "record"]);
    assert.equal(tryGitSync(dir, ["rev-parse", "refs/heads/fixture"]).stdout.trim(), head);
    await Promise.resolve();
    assert.deepEqual(events, ["write", "record", "shutdown"]);
  } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
});

test("ORB79-R3 Git: 취소되지 않은 POSIX 정상 종료는 종료 코드대로이고 unknown이 아니다", async () => {
  const { dir, head } = initRepo({ "x.txt": "fixture\n" }), app = memApp();
  const descriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
  try {
    Object.defineProperty(process, "platform", { value: "linux" });
    for (const [args, code] of [[["rev-parse", "HEAD"], 0], [["rev-parse", "--verify", "--quiet", "missing-ref"], 1]] as const) {
      const result = await runForApp(app, () => tryGitAsync(dir, [...args]));
      assert.equal(result.status, code);
      if (code === 0) assert.equal(result.stdout.trim(), head);
      assert.equal(gitStopConfirmed(shutdownSignal(app)), true);
    }
  } finally { Object.defineProperty(process, "platform", descriptor); }
});
