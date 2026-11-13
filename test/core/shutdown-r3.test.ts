import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { chmodSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import test, { after } from "node:test";
import { fingerprintOf, fingerprintOfAsync } from "../../src/brains/readonly-probe.ts";
import { beginShutdown, cleanupForApp, runForApp, shuttingDown } from "../../src/core/drain.ts";
import { customCheck } from "../../src/heartbeat/routines.ts";
import { pidAlive } from "../../src/org/runs.ts";
import { runCheck } from "../../src/runner/check.ts";
import { readContext } from "../../src/runner/context.ts";
import { git } from "../../src/runner/git.ts";
import { pinPolicy } from "../../src/runner/policy.ts";
import { approveRepo, normalizePath } from "../../src/runner/repos.ts";
import { readContextOff, terminateOffload } from "../../src/web/offload.ts";
import { profile } from "../brains/helpers.ts";
import { cleanupAll, initRepo, policyText, tmp } from "../runner/helpers.ts";
import { cleanup, confirmWorkerStopsOnWindows, memApp } from "../web/helpers.ts";

after(async () => { await terminateOffload(); await cleanup(); cleanupAll(); });
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function until(pred: () => boolean, ms = 15_000, message = "시험 전제 대기 초과"): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) { assert.ok(Date.now() < end, message); await delay(10); }
}
const settled = <T>(p: Promise<T>) => p.then((value) => ({ value, error: null }), (error: unknown) => ({ value: null, error }));
function startedAt(file: string): { cwd: string; pid: number } | undefined {
  try { return JSON.parse(readFileSync(file, "utf8")) as { cwd: string; pid: number }; }
  catch { return undefined; } // 생성과 쓰기 사이의 짧은 틈에는 아직 준비된 것으로 보지 않는다.
}

function world() {
  const home = tmp("orbit-r3-home-");
  const marker = join(home, "started.json");
  const script = `import{writeFileSync}from'node:fs';writeFileSync(${JSON.stringify(marker)},JSON.stringify({cwd:process.cwd(),pid:process.pid}));setInterval(()=>{},1000);`;
  const policy = policyText({ commands: [{ name: "wait", run: "node wait.mjs", report: "tap" }], timeoutSec: 30 });
  const repo = initRepo({ ".orbit/policy.json": policy, "wait.mjs": script });
  const app = memApp({ home });
  const approved = approveRepo({ home, repoDir: repo.dir, now: app.now() });
  pinPolicy(home, approved.rootCommit, policy);
  return { ...repo, home, marker, app, approved };
}
const temp = resolve(tmpdir()), realTemp = realpathSync(temp);
// 정리 뒤 없는 자식 경로도, 존재할 때 확정한 임시 뿌리 기준으로 비교한다.
function tempPath(path: string): string {
  const rel = relative(temp, resolve(path));
  return normalizePath(!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) ? join(realTemp, rel) : path);
}
function left(repo: string, wt: string): { folder: boolean; registrations: number } {
  const target = tempPath(wt);
  const registrations = git(repo, ["worktree", "list", "--porcelain"]).split(/\r?\n/)
    .filter((line) => line.startsWith("worktree ") && tempPath(line.slice(9)) === target).length;
  return { folder: existsSync(dirname(wt)), registrations };
}
function tidy(w: ReturnType<typeof world>, wt: string | undefined): void {
  if (wt === undefined) return;
  const work = tempPath(dirname(wt));
  const rel = relative(normalizePath(realTemp), work);
  assert.ok(rel !== "" && !rel.startsWith("..") && !isAbsolute(rel));
  assert.ok(/^orbit-(?:routine|check)-/.test(basename(work)) && basename(wt) === "w");
  try { cleanupForApp(w.app, () => git(w.dir, ["worktree", "remove", "--force", wt])); } catch { /* 남은 것은 소유한 임시 폴더뿐이다 */ }
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  cleanupForApp(w.app, () => git(w.dir, ["worktree", "prune"]));
}

test("reject: ORB212 D1: 임시 뿌리 밖·틀린 자리 이름은 정리하지 않는다", () => {
  const w = world();
  for (const path of [join(temp, "..", "orbit-check-outside", "w"), join(temp, "unowned", "w"), join(temp, "orbit-check-owned", "other")]) {
    assert.throws(() => tidy(w, path), { name: "AssertionError" });
  }
});

test("r2 재현: 정기 점검 중 종료해도 임시 폴더와 git worktree 등록을 모두 정리한다", async (t) => {
  const w = world();
  const pending = settled(runForApp(w.app, () => customCheck(w.app, { path: w.dir, rootCommit: w.approved.rootCommit }, w.head, "wait")));
  let wt: string | undefined;
  try {
    await until(() => startedAt(w.marker) !== undefined);
    const started = startedAt(w.marker)!;
    wt = started.cwd;
    beginShutdown(w.app);
    const result = await pending;
    const remaining = left(w.dir, wt);
    t.diagnostic(`routine folder=${remaining.folder} registrations=${remaining.registrations}`);
    assert.deepEqual(remaining, { folder: false, registrations: 0 });
    assert.equal(result.error, null);
    assert.equal(result.value?.outcome, "problems");
    assert.equal(pidAlive(started.pid), false);
    await assert.rejects(customCheck(w.app, { path: w.dir, rootCommit: w.approved.rootCommit }, w.head, "wait"), /종료 중/);
  } finally { beginShutdown(w.app); await pending; tidy(w, wt); }
});

test("검사 러너 중 종료해도 임시 폴더와 git worktree 등록을 모두 정리한다", async (t) => {
  const w = world();
  const pending = settled(runForApp(w.app, () => runCheck({ repoDir: w.dir, home: w.home, env: w.app.env })));
  let wt: string | undefined;
  try {
    await until(() => startedAt(w.marker) !== undefined);
    wt = startedAt(w.marker)!.cwd;
    beginShutdown(w.app);
    await pending;
    const remaining = left(w.dir, wt);
    t.diagnostic(`check folder=${remaining.folder} registrations=${remaining.registrations}`);
    assert.deepEqual(remaining, { folder: false, registrations: 0 });
  } finally { beginShutdown(w.app); await pending; tidy(w, wt); }
});

test("종료: 검사 자식이 먼저 죽어도 남은 정리에서 임시 폴더·worktree 등록을 지운다", async () => {
  const w = world();
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let afterEntered = false;
  let wt: string | undefined;
  const pending = settled(runForApp(w.app, () => runCheck({ repoDir: w.dir, home: w.home, env: w.app.env, wrap: async (c) => {
    wt = c.cwd;
    return { cli: process.execPath, args: [join(c.cwd, "wait.mjs")], after: async () => { afterEntered = true; await gate; return null; } };
  } })));
  try {
    await until(() => startedAt(w.marker) !== undefined);
    const pid = startedAt(w.marker)!.pid;
    process.kill(pid, "SIGKILL"); // Windows에서는 강제 종료. 콘솔 신호 전송이라고 주장하지 않는다.
    await until(() => afterEntered);
    assert.equal(pidAlive(pid), false);
    assert.equal(existsSync(wt!), true, "시험 전제: 자식은 끝났고 작업공간 정리는 남았다");
    beginShutdown(w.app);
    release();
    await pending;
    assert.deepEqual(left(w.dir, wt!), { folder: false, registrations: 0 });
  } finally { release(); beginShutdown(w.app); await pending; tidy(w, wt); }
});

test("검사 장소: 실행 직전 종료와 after 예외도 남은 작업공간 정리를 건너뛰지 않는다", async () => {
  const w = world();
  let wt: string | undefined;
  let after = 0;
  try {
    const result = await settled(runForApp(w.app, () => runCheck({ repoDir: w.dir, home: w.home, env: w.app.env, wrap: async (c) => {
      wt = c.cwd;
      beginShutdown(w.app);
      return { cli: process.execPath, args: ["--version"], after: async () => { after++; throw new Error("주입한 after 오류"); } };
    } })));
    assert.equal(after, 1);
    assert.match(String(result.error), /종료 중/);
    assert.deepEqual(left(w.dir, wt!), { folder: false, registrations: 0 });
  } finally { tidy(w, wt); }
});

test("r2 재현: A가 만든 worker의 B 복구는 제출한 B의 ALS 문맥과 정상 결과를 유지한다", async (t) => {
  await terminateOffload();
  // 이 시험은 확인된 정지 뒤의 복구 문맥을 본다. Windows 는 진행 중 git 을 끊으면 모름이라(#176) 정지 확인 답만 흉내 낸다.
  t.after(confirmWorkerStopsOnWindows());
  const a = memApp();
  const b = memApp();
  assert.notEqual(a.home, b.home);
  const { dir } = initRepo({ "README.md": "# r3\n" });
  approveRepo({ home: b.home, repoDir: dir, now: b.now() });
  const expected = (await readContext({ repoDir: dir, home: b.home }));
  assert.equal(expected.ok, true);
  const caller = new AsyncLocalStorage<string>();
  await caller.run("A", () => runForApp(a, () => readContextOff(a, { repoDir: dir, home: a.home })));
  const seen: (string | undefined)[] = [];
  const opts = { get repoDir(): string { seen.push(caller.getStore()); return dir; }, home: b.home };
  const pending = settled(caller.run("B", () => runForApp(b, () => readContextOff(b, opts))));
  seen.length = 0; // postMessage의 직렬화는 이미 끝났다. 여기부터는 실제 inline 복구에서만 읽는다.
  beginShutdown(a);
  await terminateOffload();
  const actual = await pending;
  t.diagnostic(`worker B.ok=${actual.value?.ok} context=${seen.join(",")} B.closing=${shuttingDown(b)}`);
  assert.equal(actual.error, null);
  assert.deepEqual(actual.value, expected);
  assert.ok(seen.length > 0, "worker 실패 복구가 실행되지 않았다");
  assert.ok(seen.every((v) => v === "B"), "생성 앱의 문맥에서 복구했다");
  assert.equal(shuttingDown(b), false);
});

test("공용 버전 확인: A의 중단이 같은 CLI를 확인 중인 B의 약속을 취소하지 않는다", async () => {
  const root = tmp("orbit-r3-version-");
  const marker = join(root, "pids.txt");
  const gate = join(root, "finish");
  const script = join(root, "version.mjs");
  writeFileSync(script, `import{appendFileSync,existsSync}from'node:fs';appendFileSync(${JSON.stringify(marker)},process.pid+'\\n');while(!existsSync(${JSON.stringify(gate)}))await new Promise(r=>setTimeout(r,10));console.log('fixture 1.0');`);
  const cli = join(root, process.platform === "win32" ? "version.cmd" : "version");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  const a = memApp();
  const b = memApp();
  a.env = { ...process.env, USERPROFILE: root, HOME: root };
  b.env = { ...a.env };
  const p = profile({ kind: "claude-code", cli });
  const pids = (): number[] => existsSync(marker) ? readFileSync(marker, "utf8").trim().split(/\s+/).filter(Boolean).map(Number) : [];
  const first = settled(runForApp(a, () => fingerprintOfAsync(a, p, [])));
  let second: ReturnType<typeof settled<string>> | undefined;
  try {
    await until(() => pids().length === 1);
    let bDone = false;
    second = settled(runForApp(b, () => fingerprintOfAsync(b, p, []))).then((r) => { bDone = true; return r; });
    await until(() => pids().length === 2, 15_000, "서로 다른 앱의 버전 확인이 한 약속으로 합쳐졌다");
    beginShutdown(a);
    await delay(30);
    assert.equal(bDone, false, "B가 A의 중단 결과를 함께 받았다");
    writeFileSync(gate, "go");
    const result = await second;
    assert.match(String((await first).error), /종료 중/);
    assert.equal(result.error, null);
    assert.equal(result.value, fingerprintOf(b, p, []));
    assert.equal(shuttingDown(b), false);
  } finally {
    writeFileSync(gate, "go");
    await first;
    await second;
    await until(() => pids().every((pid) => !pidAlive(pid)));
  }
});
