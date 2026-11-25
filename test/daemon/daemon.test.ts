// 데몬 시험 - startDaemon 이 daemon.json(pid·port·bootId)을 쓰고, daemon.stop 파일을 보면 스스로 내려가 daemon.json 을 지우는지,
// runningDaemon 이 pid·healthz bootId 로만 "떠 있음"을 인정하는지(위조·죽은 pid·깨진 파일은 아님), bootstrap 이 모든 표를 만드는지,
// 시작할 때 남은 daemon.stop 에 바로 죽지 않는지, 주인이 사라진 run 을 거두는지.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { makeApp } from "../../src/core/app.ts";
import { all, openDb, run } from "../../src/core/db.ts";
import { runningDaemon } from "../../src/daemon/client.ts";
import { DAEMON_FILE, type Daemon, type DaemonInfo, STOP_FILE, bootstrap, openApp, readDaemonFile, SEAT_FILE, startDaemon } from "../../src/daemon/daemon.ts";
import { getRun, pidAlive, startRun } from "../../src/org/runs.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

const live: Daemon[] = [];
after(async () => {
  for (const d of live.splice(0)) await d.stop("시험 정리");
  cleanupAll();
});

async function up(home = tmp("orbit-dmn-")): Promise<{ home: string; d: Daemon; logs: string[] }> {
  const logs: string[] = [];
  const d = await startDaemon({ home, port: 0, log: (s) => logs.push(s) });
  live.push(d);
  return { home, d, logs };
}

async function down(d: Daemon): Promise<void> {
  await d.stop("시험");
  live.splice(live.indexOf(d), 1);
}

/** ms 안에 끝나면 true. */
const within = (p: Promise<unknown>, ms: number): Promise<boolean> =>
  Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms).unref())]);

async function healthz(port: number): Promise<{ ok: boolean; bootId?: string }> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(2000) });
    return { ok: r.ok, ...((await r.json()) as { bootId: string }) };
  } catch {
    return { ok: false };
  }
}

/** 이미 끝난 프로세스의 pid. */
function deadPid(): number {
  const r = spawnSync(process.execPath, ["-e", ""]);
  assert.ok(r.pid !== undefined && r.pid > 0);
  assert.equal(pidAlive(r.pid), false);
  return r.pid;
}

test("reject: 같은 설정 폴더에 데몬을 두 번 띄우지 않는다(동시에 불러도 하나만), 내린 뒤에는 다시 뜬다", async () => {
  const home = tmp("orbit-dmn-");
  const tries = await Promise.allSettled([startDaemon({ home, port: 0, log: () => {} }), startDaemon({ home, port: 0, log: () => {} })]);
  const ok = tries.filter((t): t is PromiseFulfilledResult<Daemon> => t.status === "fulfilled").map((t) => t.value);
  for (const d of ok) live.push(d);
  assert.equal(ok.length, 1, "같은 home 에 데몬이 둘 떴다");
  const bad = tries.find((t) => t.status === "rejected") as PromiseRejectedResult;
  assert.match(String(bad.reason), /이미 다른 Orbit 데몬/);
  await down(ok[0] as Daemon);
  const again = await up(home);
  await down(again.d);
});

test("reject: 다른 프로세스의 데몬이 자리를 쥐고 있으면 거절하고, 그 프로세스가 강제로 죽으면 OS 가 자리를 거둬 바로 뜬다(잠금 파일·pid 판정 없음)", async () => {
  const home = tmp("orbit-dmn-");
  const bin = fileURLToPath(new URL("../../bin/orbit.mjs", import.meta.url));
  const child = spawn(process.execPath, [bin, "up", "--port", "0"], { env: { ...process.env, ORBIT_HOME: home }, stdio: "ignore", windowsHide: true });
  try {
    const end = Date.now() + 60_000;
    let info: DaemonInfo | null = null;
    while (Date.now() < end && (info === null || (await runningDaemon(home)) === null)) {
      await new Promise((r) => setTimeout(r, 200));
      info = readDaemonFile(home);
    }
    assert.ok(info !== null && (await runningDaemon(home)) !== null, "다른 프로세스의 데몬이 뜨지 않았다");
    await assert.rejects(startDaemon({ home, port: 0, log: () => {} }), /이미 다른 Orbit 데몬/);
    process.kill(info.pid, "SIGKILL"); // 정리 기회 없이 죽인다(전원 꺼짐·작업 관리자 강제 종료와 같음)
    const gone = Date.now() + 10_000;
    while (Date.now() < gone && pidAlive(info.pid)) await new Promise((r) => setTimeout(r, 100));
    assert.equal(pidAlive(info.pid), false);
    const b = await up(home); // 남은 daemon.json·자리 없이 바로 뜬다
    await down(b.d);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
});

/** 같은 폴더를 가리키는 다른 경로들 - 링크(Windows 는 junction)·대소문자(Windows)·8.3 짧은 이름(Windows, 꺼져 있으면 빠짐). */
function aliasesOf(home: string): string[] {
  const out: string[] = [];
  const link = `${home}-link`;
  symlinkSync(home, link, process.platform === "win32" ? "junction" : "dir");
  out.push(link);
  if (process.platform === "win32") {
    out.push(home.toUpperCase());
    const r = spawnSync("powershell", ["-NoProfile", "-Command", `(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${home}').ShortPath`], { encoding: "utf8", windowsHide: true });
    const short = (r.stdout ?? "").trim();
    if (short !== "" && short.toLowerCase() !== home.toLowerCase()) out.push(short);
  }
  return out;
}

test("reject: 같은 설정 폴더를 다른 경로(링크·대소문자·8.3 짧은 이름)로 불러도 두 번째 데몬은 거절된다 - 자리는 경로가 아니라 파일 잠금", async () => {
  const home = tmp("orbit-dmn-");
  const { d } = await up(home);
  const aliases = aliasesOf(home);
  try {
    for (const alias of aliases) {
      await assert.rejects(startDaemon({ home: alias, port: 0, log: () => {} }), /이미 다른 Orbit 데몬/, `${alias} 로 두 번째 데몬이 떴다`);
    }
  } finally {
    rmSync(aliases[0] as string, { force: true, recursive: false });
  }
  await down(d);
});

test("자리: 링크로 띄운 뒤 링크가 다른 폴더를 가리키게 바뀌어도, 잠근 폴더(실제 경로)를 계속 지키고 새 대상 폴더는 별개로 뜬다 - Codex r5", async () => {
  const a = tmp("orbit-dmn-");
  const b = tmp("orbit-dmn-");
  const link = `${a}-moving-link`;
  const kind = process.platform === "win32" ? "junction" : "dir";
  symlinkSync(a, link, kind);
  try {
    const first = await up(link);
    rmSync(link, { force: true, recursive: false }); // 링크만 지운다(대상 폴더는 그대로)
    symlinkSync(b, link, kind);
    await assert.rejects(startDaemon({ home: a, port: 0, log: () => {} }), /이미 다른 Orbit 데몬/, "링크가 바뀐 뒤 원래 폴더에 두 번째 데몬이 떴다");
    const second = await up(link); // 지금 링크는 b - 다른 설정 폴더이므로 뜬다
    assert.equal(await within(first.d.stopped, 1600), false, "링크가 바뀌었다고 원래 데몬이 자리를 잃은 것으로 봤다");
    await down(second.d);
    await down(first.d);
  } finally {
    rmSync(link, { force: true, recursive: false });
  }
});

/** 다른 프로세스에서 startDaemon 을 바로 불러 본다(CLI 의 "이미 떠 있다" 앞 검사를 건너뛰고 자리 잡기만 시험). */
function startInOtherProcess(home: string): string {
  const dir = tmp("orbit-dmn-child-");
  const script = join(dir, "start.mjs");
  const mod = new URL("../../src/daemon/daemon.ts", import.meta.url).href;
  writeFileSync(
    script,
    `import { startDaemon } from ${JSON.stringify(mod)};\n` +
      `try { const d = await startDaemon({ home: ${JSON.stringify(home)}, port: 0, log: () => {} }); console.log("STARTED"); await d.stop("시험"); }\n` +
      `catch (e) { console.log("REJECTED " + e.message); }\n` +
      `process.exit(0);\n`,
  );
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", script], { encoding: "utf8", timeout: 60_000, windowsHide: true });
  return `${r.stdout ?? ""}${r.stderr ?? ""}`;
}

test("reject: 같은 프로세스의 두 번째 기동이 거절된 뒤에도 먼저 뜬 데몬의 잠금이 그대로라 다른 프로세스의 기동도 거절된다 - Codex r6(유닉스는 fd 를 닫으면 그 프로세스의 잠금이 풀린다)", async () => {
  const home = tmp("orbit-dmn-");
  const a = await up(home);
  await assert.rejects(startDaemon({ home, port: 0, log: () => {} }), /이미 다른 Orbit 데몬/);
  await assert.rejects(startDaemon({ home, port: 0, log: () => {} }), /이미 다른 Orbit 데몬/);
  const out = startInOtherProcess(home);
  assert.match(out, /REJECTED 이미 다른 Orbit 데몬/, out);
  await down(a.d);
  assert.match(startInOtherProcess(home), /STARTED/, "먼저 뜬 데몬이 내려간 뒤에는 다른 프로세스가 떠야 한다");
});

test("권한(유닉스): 새로 만든 설정 폴더는 0700, 자리 파일은 0600 - 예전에 넓게 생긴 자리 파일도 좁힌다(다른 사용자의 읽기 잠금 차단)", { skip: process.platform === "win32" }, async () => {
  const home = join(tmp("orbit-dmn-"), "fresh-home");
  const a = await up(home);
  assert.equal(statSync(home).mode & 0o777, 0o700);
  assert.equal(statSync(join(home, SEAT_FILE)).mode & 0o777, 0o600);
  await down(a.d);
  chmodSync(join(home, SEAT_FILE), 0o644);
  chmodSync(home, 0o755); // 예전 판이 넓게 만든 설정 폴더
  const b = await up(home);
  assert.equal(statSync(join(home, SEAT_FILE)).mode & 0o777, 0o600);
  assert.equal(statSync(home).mode & 0o777, 0o700, "다른 사용자에게 열린 설정 폴더를 좁히지 않았다");
  await down(b.d);
});

test("자리 파일: 내려갈 때 지우지 않고(남의 자리를 지울 일이 없게), 남은 daemon.seat 로 바로 다시 뜬다", async () => {
  const home = tmp("orbit-dmn-");
  const a = await up(home);
  const seat = join(home, SEAT_FILE);
  const ino = statSync(seat).ino;
  await down(a.d);
  assert.ok(existsSync(seat), "내려가며 자리 파일을 지웠다");
  assert.equal(statSync(seat).ino, ino);
  const b = await up(home);
  await down(b.d);
});

test("자리 파일: 떠 있는 동안 지워지면(유닉스) 스스로 내려간다 - 지울 수 없으면(Windows, 열린 파일) 계속 떠 있다", async () => {
  const { home, d, logs } = await up();
  let removed = true;
  try {
    rmSync(join(home, SEAT_FILE));
  } catch {
    removed = false;
  }
  if (removed) {
    assert.equal(await within(d.stopped, 5000), true, "자리 파일이 지워졌는데 내려가지 않았다");
    live.splice(live.indexOf(d), 1);
    assert.ok(logs.some((l) => /daemon\.seat/.test(l)), logs.join("\n"));
  } else {
    assert.equal(process.platform, "win32", "유닉스에서 열린 자리 파일을 지우지 못했다");
    assert.equal(await within(d.stopped, 1600), false);
    await down(d);
  }
});

test("reject: 웹을 띄우기 전 준비(설정 읽기)가 실패해도 잠금·DB 를 남기지 않아, 고친 뒤 같은 프로세스에서 다시 뜬다", async () => {
  const home = tmp("orbit-dmn-");
  writeFileSync(join(home, "config.json"), "{깨진 설정");
  await assert.rejects(startDaemon({ home, port: 0, log: () => {} }));
  rmSync(join(home, "config.json"));
  const b = await up(home);
  await down(b.d);
});

test("bootstrap: 모든 모듈의 표를 만들고 두 번 불러도 괜찮다", () => {
  const db = openDb(":memory:");
  try {
    const app = makeApp({ home: tmp(), db });
    bootstrap(app);
    bootstrap(app);
    const tables = all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
    for (const t of ["audit", "people", "projects", "project_repos", "project_members", "agents", "goals", "work_items", "runs", "approvals", "brains"]) {
      assert.ok(tables.includes(t), `표가 없다: ${t}`);
    }
    const modules = all<{ module: string }>(db, "SELECT DISTINCT module FROM schema_steps ORDER BY module").map((r) => r.module);
    for (const m of ["approvals", "audit", "brains", "org", "runs"]) assert.ok(modules.includes(m), `표 만들기 단계가 없다: ${m}`);
    const steps = all<{ n: number }>(db, "SELECT COUNT(*) AS n FROM schema_steps")[0]?.n;
    bootstrap(app);
    assert.equal(all<{ n: number }>(db, "SELECT COUNT(*) AS n FROM schema_steps")[0]?.n, steps, "두 번째 bootstrap 이 단계를 다시 적용했다");
    // 감사 기록은 덧붙이기만 - 고치거나 지울 수 없다.
    run(db, "INSERT INTO audit (at, actor, action, subject) VALUES ('t', 'a', 'x', 's')");
    assert.throws(() => run(db, "UPDATE audit SET actor = 'b'"), /append-only/);
    assert.throws(() => run(db, "DELETE FROM audit"), /append-only/);
  } finally {
    db.close();
  }
});

test("startDaemon: daemon.json 에 pid·port·bootId 를 쓰고, healthz 가 같은 bootId 로 답하며, runningDaemon 이 같은 정보를 돌려준다", async () => {
  const { home, d } = await up();
  const info = readDaemonFile(home);
  assert.ok(info !== null);
  assert.equal(info.pid, process.pid);
  assert.equal(info.port, d.web.port);
  assert.notEqual(info.port, 0);
  assert.equal(info.bootId, d.app.bootId);
  assert.equal(info.url, `http://127.0.0.1:${d.web.port}`);
  assert.deepEqual(await healthz(info.port), { ok: true, bootId: d.app.bootId });
  assert.deepEqual(await runningDaemon(home), info);
  assert.ok(existsSync(join(home, "orbit.db")));
  await down(d);
  assert.equal(existsSync(join(home, DAEMON_FILE)), false, "내려간 뒤에도 daemon.json 이 남았다");
  assert.equal(await runningDaemon(home), null);
  assert.equal((await healthz(info.port)).ok, false, "내려간 뒤에도 웹이 답한다");
});

test("daemon.stop: home 에 daemon.stop 을 만들면 수 초 안에 스스로 내려가 daemon.json·daemon.stop 을 지운다", async () => {
  const { home, d, logs } = await up();
  const port = d.web.port;
  writeFileSync(join(home, STOP_FILE), d.info.bootId);
  assert.equal(await within(d.stopped, 5000), true, "daemon.stop 을 보고도 5초 안에 내려가지 않았다");
  live.splice(live.indexOf(d), 1);
  assert.equal(existsSync(join(home, DAEMON_FILE)), false);
  assert.equal(existsSync(join(home, STOP_FILE)), false);
  assert.equal((await healthz(port)).ok, false);
  assert.ok(logs.some((l) => /daemon\.stop/.test(l)), logs.join("\n"));
  // 내려간 기록이 감사에 남는다.
  const db = openDb(home);
  try {
    const actions = all<{ action: string }>(db, "SELECT action FROM audit WHERE subject = ? ORDER BY id", d.app.bootId).map((r) => r.action);
    assert.deepEqual(actions, ["daemon.up", "daemon.down"]);
  } finally {
    db.close();
  }
});

test("daemon.stop: 시작 전에 남아 있던 daemon.stop 은 지우고 시작한다(새 데몬이 옛 표식에 바로 죽지 않는다)", async () => {
  const home = tmp("orbit-dmn-");
  writeFileSync(join(home, STOP_FILE), "boot-old");
  const { d } = await up(home);
  assert.equal(existsSync(join(home, STOP_FILE)), false);
  assert.equal(await within(d.stopped, 1600), false, "옛 daemon.stop 때문에 바로 내려갔다");
  assert.notEqual(await runningDaemon(home), null);
  await down(d);
});

test("runningDaemon: bootId 가 다른(위조·다른 실행) daemon.json·죽은 pid·깨진 파일·파일 없음은 떠 있음으로 치지 않는다", async () => {
  const { home, d } = await up();
  const real = readDaemonFile(home) as DaemonInfo;
  const file = join(home, DAEMON_FILE);
  writeFileSync(file, JSON.stringify({ ...real, bootId: "boot-forged" }));
  assert.equal(await runningDaemon(home), null, "bootId 가 다른데 떠 있다고 했다");
  writeFileSync(file, JSON.stringify({ ...real, pid: deadPid() }));
  assert.equal(await runningDaemon(home), null, "죽은 pid 인데 떠 있다고 했다");
  writeFileSync(file, "{ 깨진");
  assert.equal(readDaemonFile(home), null);
  assert.equal(await runningDaemon(home), null);
  writeFileSync(file, JSON.stringify({ pid: "1", port: real.port, bootId: real.bootId }));
  assert.equal(readDaemonFile(home), null, "모양이 틀린 daemon.json 을 받아들였다");
  // 남의 daemon.json(다른 bootId)은 내려갈 때 지우지 않는다.
  writeFileSync(file, JSON.stringify({ ...real, bootId: "boot-someone-else" }));
  await down(d);
  assert.equal(existsSync(file), true, "다른 실행의 daemon.json 을 지웠다");
  assert.equal(JSON.parse(readFileSync(file, "utf8")).bootId, "boot-someone-else");
  assert.equal(await runningDaemon(tmp("orbit-empty-")), null);
});

test("startDaemon: 지난 실행에서 주인이 사라진 run 은 시작할 때 실패(orphaned)로 거둔다", async () => {
  const home = tmp("orbit-dmn-");
  const before = openApp(home);
  const r = startRun(before, { kind: "manual" });
  run(before.db, "UPDATE runs SET pid = ? WHERE id = ?", deadPid(), r.id);
  before.db.close();
  const { d, logs } = await up(home);
  const after1 = getRun(d.app, r.id);
  assert.deepEqual([after1.status, after1.outcome], ["failed", "orphaned"]);
  assert.ok(logs.some((l) => /실행 기록 1건을 정리했어요/.test(l)), logs.join("\n"));
  await down(d);
});

// 실패한 시작이 DB 를 열어 둔 채 남으면 Windows 에서 폴더가 잠긴다 - 그래서 자식 프로세스에서 확인한다(자식이 끝나면 잠금도 풀린다).
// WAL 모드에서 마지막 연결이 닫히면 -wal·-shm 파일이 지워지므로, 실패 직후 그 파일이 남았는지로 "열어 둠"을 본다.
test("startDaemon: 이미 쓰이는 포트를 직접 주면 빈 포트로 몰래 바꾸지 않고 실패하며, daemon.json 을 남기지 않고 DB 를 닫는다", async () => {
  const { d } = await up();
  const home = tmp("orbit-dmn-");
  const daemonUrl = new URL("../../src/daemon/daemon.ts", import.meta.url).href;
  const code = `
    import { existsSync, readdirSync } from "node:fs";
    import { join } from "node:path";
    const { startDaemon } = await import(${JSON.stringify(daemonUrl)});
    const [home, port] = [process.argv[1], Number(process.argv[2])];
    let err = null;
    try { await startDaemon({ home, port, log: () => {} }); } catch (e) { err = e.code ?? String(e); }
    console.log(JSON.stringify({ err, daemonJson: existsSync(join(home, "daemon.json")), files: readdirSync(home).sort() }));
    process.exit(0);`;
  const r = spawnSync(process.execPath, ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "--input-type=module", "-e", code, home, String(d.web.port)], { encoding: "utf8", timeout: 60_000 });
  await down(d);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split(/\r?\n/).pop() as string) as { err: string; daemonJson: boolean; files: string[] };
  assert.equal(out.err, "EADDRINUSE");
  assert.equal(out.daemonJson, false, "실패했는데 daemon.json 을 남겼다");
  assert.deepEqual(out.files.filter((f) => /-wal$|-shm$/.test(f)), [], `시작에 실패했는데 DB 연결을 열어 둔 채 남겼다: ${out.files.join(", ")}`);
});
