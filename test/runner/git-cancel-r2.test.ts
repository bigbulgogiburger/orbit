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
  cp.spawn = ((file: string, args: string[], opts: cp.SpawnOptions) => file === "git" ? original(process.execPath, [script], opts) : original(file, args, opts)) as typeof cp.spawn;
  syncBuiltinESMExports();
  return () => { cp.spawn = original; syncBuiltinESMExports(); };
}

/**
 * 가짜 Git 이 분리된 손주를 띄운 채 기다리다가, 취소한 뒤 `parentExitsAfterCancel` 이면 스스로 끝난다.
 * POSIX 는 기존 종료 경계인 같은 프로세스 그룹에서 stdio 를 분리한다. Windows 는 부모 연결을 따라가는 taskkill /T 로 끊는다 -
 * 읽기마다 작업 개체를 두지 않으므로(#176, 카드·게이트가 두 배 느려졌다) 부모가 먼저 끝난 뒤의 손주는 찾을 길이 없고, 그래서 늘 모름으로 남긴다.
 */
async function treeCase(parentExitsAfterCancel: boolean, check: (live: number[], gitPid: number, confirmed: boolean) => void): Promise<void> {
  const dir = tmp("orbit-r2-tree-"), marker = join(dir, "pids"), ready = join(dir, "ready"), exit = join(dir, "exit");
  const script = join(dir, "git.mjs");
  const grand = `require('node:fs').writeFileSync(${JSON.stringify(ready)},String(process.pid));setTimeout(()=>{},120000);`;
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
    if (parentExitsAfterCancel) writeFileSync(exit, "exit parent");
    const result = await pending;
    assert.equal(result.status, null, "취소한 Git 을 성공으로 돌려줬다");
    const live = pids().filter(alive), confirmed = gitStopConfirmed(shutdownSignal(app));
    assert.ok(live.length === 0 || !confirmed, "분리된 자식이 살아 있는데 부모 close를 트리 종료로 인정했다");
    assert.ok(!confirmed || !/GIT_STOP_UNCONFIRMED/.test(result.stderr), "모름이라고 답하고 확인됨으로 남겼다");
    check(live, pids()[0] as number, confirmed);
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
}

test("ORB79-R2 Git: 취소 직후 부모가 자연 종료해도 거짓 확인은 없다 - POSIX 는 분리된 손주까지 끝내고 확인, Windows 는 모름(#176)", async () => {
  await treeCase(true, (live, gitPid, confirmed) => {
    assert.equal(alive(gitPid), false, "취소한 Git 프로세스가 남았다");
    if (process.platform === "win32") {
      assert.equal(confirmed, false, "작업 개체 없이 트리 전체 종료를 확인했다고 했다");
    } else {
      assert.deepEqual(live, [], "취소된 Git의 분리된 자식이 남았다");
      assert.equal(confirmed, true, "트리 전체 종료를 확인하지 못했다");
    }
  });
});

test("ORB176 Git: 부모가 살아 있을 때 취소하면 분리된 손주까지 끝낸다 - Windows 도 끊되 확인은 모름", async () => {
  await treeCase(false, (live, _gitPid, confirmed) => {
    assert.deepEqual(live, [], "살아 있는 부모 아래의 분리된 손주를 끊지 못했다");
    assert.equal(confirmed, process.platform !== "win32", "플랫폼별 종료 확인 규칙과 다르다");
  });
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
