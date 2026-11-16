// Windows 작업 개체(winjob.ts)와 runStream 의 멈춤 확인 — Codex 리뷰 r2 재현: 첫 스냅샷 전에 성공 종료한 두뇌가
// detached·stdio ignore 로 띄운 자식(중간 부모가 먼저 죽은 손주 포함)을 놓치고 treeStopped=true 라고 하면 안 된다.
// 기대: 자식은 끝나서 늦게 쓰려던 파일이 생기지 않고, treeStopped 는 true(끊고 확인함) — 확인 못 했으면 false. "살아 있는데 true" 는 절대 안 된다.
// Windows 전용(POSIX 는 프로세스 그룹으로 본다).
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { codexAdapter } from "../../src/brains/codex.ts";
import { brainEnv } from "../../src/brains/env.ts";
import { launchOf, runStream } from "../../src/brains/stream.ts";
import { mustHold } from "../../src/brains/types.ts";
import { openJob, type WinJob } from "../../src/brains/winjob.ts";
import { FAKE_SECRETS, profile } from "./helpers.ts";

const skip = process.platform !== "win32" ? "Windows 전용" : false;

// 이 파일이 만든 프로세스·폴더만 적어 두고 끝에 정리한다.
const mine = new Set<number>();
const dirs: string[] = [];
function tmpDir(): string {
  const d = mkdtempSync(join(tmpdir(), "orbit-winjob-"));
  dirs.push(d);
  return d;
}
after(async () => {
  for (const pid of mine) {
    try {
      process.kill(pid);
    } catch {
      /* 이미 끝났다 */
    }
  }
  await until(() => [...mine].every((p) => !alive(p)), 5000);
  // 방금 끝난 프로세스의 폴더를 Windows 가 놓기까지 잠깐 걸린다(EBUSY) — 조금씩 기다리며 다시 지운다.
  for (const d of dirs.splice(0)) {
    for (let i = 0; ; i++) {
      try {
        rmSync(d, { recursive: true, force: true });
        break;
      } catch (e) {
        if (i >= 30) throw e;
        await later(200);
      }
    }
  }
});

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const later = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean, ms: number): Promise<boolean> {
  for (const t = Date.now() + ms; Date.now() < t; await later(25)) if (f()) return true;
  return f();
}

// 늦게 쓰는 자식: <out>.pid 를 바로 쓰고, delay 뒤에 <out> 을 쓴다. 안전 장치로 20초 뒤 스스로 끝난다.
const LATE = `
const fs = require("fs");
const [, , out, delay] = process.argv;
fs.writeFileSync(out + ".pid", String(process.pid));
setTimeout(() => fs.writeFileSync(out, "late"), Number(delay));
setTimeout(() => process.exit(0), 20000);
`;
// 중간 부모: 손주(LATE)를 detached·stdio ignore 로 띄우고 자기 pid 를 적은 뒤 곧바로 끝난다.
const MID = `
const { spawn } = require("child_process");
const fs = require("fs");
const [, , late, out, delay] = process.argv;
spawn(process.execPath, [late, out, delay], { detached: true, stdio: "ignore" }).unref();
fs.writeFileSync(out + ".mid", String(process.pid));
`;
// 가짜 두뇌(codex 줄 모양). stdin 의 MODE= 로 행동을 고른다. 결과 줄을 내고 곧바로 성공 종료한다.
const BRAIN = `
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const dir = process.cwd();
const out = path.join(dir, "late.txt");
const later = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (f) => { for (let i = 0; i < 400 && !f(); i++) await later(20); };
const line = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
const done = () => {
  line({ type: "thread.started", thread_id: "t-1" });
  line({ type: "turn.started" });
  line({ type: "item.completed", item: { type: "agent_message", text: "ok" } });
  line({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } });
};
// codex 어댑터가 먼저 부르는 격리 목록(#41: mcp list --json · features list) — MCP 서버는 빈 목록, 기능은 실제 codex 모양 한 줄
// (#42: 기능 줄을 하나도 못 읽으면 HOLD 라 빈 답이면 두뇌가 돌지 않는다).
const argv = process.argv.slice(2);
if (!argv.includes("exec") && argv.includes("list")) {
  process.stdout.write(argv.includes("mcp") ? "[]" : "apps                                     stable             true\\n");
  process.exit(0);
}
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", async () => {
  const mode = /MODE=([a-z-]+)/.exec(input)?.[1] ?? "plain";
  fs.writeFileSync(path.join(dir, "env.json"), JSON.stringify(Object.keys(process.env)));
  if (mode === "orphan") {
    spawn(process.execPath, [path.join(dir, "late.cjs"), out, "1500"], { detached: true, stdio: "ignore" }).unref();
    await until(() => fs.existsSync(out + ".pid"));
  } else if (mode === "chain") {
    spawn(process.execPath, [path.join(dir, "mid.cjs"), path.join(dir, "late.cjs"), out, "1500"], { detached: true, stdio: "ignore" }).unref();
    await until(() => fs.existsSync(out + ".pid") && fs.existsSync(out + ".mid"));
    const mid = Number(fs.readFileSync(out + ".mid", "utf8"));
    await until(() => !alive(mid));
  } else if (mode === "hang") {
    spawn(process.execPath, [path.join(dir, "late.cjs"), out, "1500"], { detached: true, stdio: "ignore" }).unref();
    await until(() => fs.existsSync(out + ".pid"));
    line({ type: "thread.started", thread_id: "t-1" });
    await later(30000);
    return;
  }
  done();
});
`;

/** 가짜 두뇌 폴더를 만들고 .cmd 래퍼 경로를 돌려준다(실제 claude·codex 설치 모양처럼 셸로 부른다). */
function brainDir(): { dir: string; cli: string; out: string } {
  const dir = tmpDir();
  writeFileSync(join(dir, "late.cjs"), LATE);
  writeFileSync(join(dir, "mid.cjs"), MID);
  writeFileSync(join(dir, "brain.cjs"), BRAIN);
  const cli = join(dir, "brain.cmd");
  writeFileSync(cli, `@"${process.execPath}" "${join(dir, "brain.cjs")}" %*\r\n`);
  return { dir, cli, out: join(dir, "late.txt") };
}

const pidIn = (file: string): number => {
  const pid = Number(readFileSync(file, "utf8"));
  mine.add(pid);
  return pid;
};

async function openOk(): Promise<WinJob> {
  const j = await openJob();
  assert.ok(!("error" in j), "error" in j ? j.error : "");
  return j;
}

function exited(c: ChildProcess, ms: number): Promise<boolean> {
  if (c.exitCode !== null || c.signalCode !== null) return Promise.resolve(true);
  return new Promise((res) => {
    const t = setTimeout(() => res(false), ms);
    c.once("exit", () => {
      clearTimeout(t);
      res(true);
    });
  });
}

// ── Codex 재현(runStream·어댑터) ─────────────────────────
test("Codex 재현: 두뇌가 detached·stdio ignore 자식을 띄우고 곧바로 성공 종료해도 자식을 끝내고 확인한다 — 늦은 파일이 생기지 않는다", { skip }, async () => {
  const { dir, cli, out } = brainDir();
  const r = await runStream({ cli, args: [], cwd: dir, env: brainEnv(process.env, profile()), stdin: "MODE=orphan", timeoutSec: 60, inactivitySec: 60, onLine: () => {} });
  const child = pidIn(`${out}.pid`);
  const stillAlive = alive(child);
  assert.equal(r.exitCode, 0);
  assert.equal(r.closed, true);
  assert.ok(!(r.treeStopped && stillAlive), "자식이 살아 있는데 treeStopped=true 다");
  assert.equal(stillAlive, false, "뿌리가 끝난 뒤 detached 자식이 아직 살아 있다");
  assert.equal(r.treeStopped, true, r.stderr);
  await later(2500);
  assert.equal(existsSync(out), false, "끝났어야 할 자식이 늦게 파일을 썼다");
});

test("Codex 재현(어댑터): 같은 상황에서 codex 어댑터는 completed 이고 공급자 멈춤이 확인돼야 HOLD 가 아니다 — 자식은 실제로 끝났다", { skip }, async () => {
  const { dir, cli, out } = brainDir();
  const r = await codexAdapter.run(profile({ kind: "codex", cli, timeoutSec: 60, inactivitySec: 60 }), { prompt: "MODE=orphan", cwd: dir }, process.env);
  const child = pidIn(`${out}.pid`);
  assert.equal(r.outcome, "completed", r.error ?? "");
  assert.equal(alive(child), false, "providerStopped 를 말하기 전에 자식이 끝나 있어야 한다");
  assert.equal(r.providerStopped, true);
  assert.equal(mustHold(r), false);
  await later(2500);
  assert.equal(existsSync(out), false, "끝났어야 할 자식이 늦게 파일을 썼다");
});

test("중간 부모 사슬: 뿌리 → 중간(detached, 바로 종료) → 손주(detached, 늦게 씀) — 부모 pid 사슬이 끊겨도 손주를 끝낸다", { skip }, async () => {
  const { dir, cli, out } = brainDir();
  const r = await runStream({ cli, args: [], cwd: dir, env: brainEnv(process.env, profile()), stdin: "MODE=chain", timeoutSec: 60, inactivitySec: 60, onLine: () => {} });
  const mid = pidIn(`${out}.mid`);
  const grandchild = pidIn(`${out}.pid`);
  const stillAlive = alive(grandchild);
  assert.equal(r.exitCode, 0);
  assert.equal(alive(mid), false, "시험 전제: 중간 부모는 먼저 끝났어야 한다");
  assert.ok(!(r.treeStopped && stillAlive), "손주가 살아 있는데 treeStopped=true 다");
  assert.equal(stillAlive, false, "중간 부모가 죽은 손주가 아직 살아 있다");
  assert.equal(r.treeStopped, true, r.stderr);
  await later(2500);
  assert.equal(existsSync(out), false, "끝났어야 할 손주가 늦게 파일을 썼다");
});

test("중단: 두뇌가 남긴 detached 자식까지 상자째 끊고 cancelled · treeStopped", { skip }, async () => {
  const { dir, cli, out } = brainDir();
  const ac = new AbortController();
  const got: string[] = [];
  const r = await runStream({
    cli,
    args: [],
    cwd: dir,
    env: brainEnv(process.env, profile()),
    stdin: "MODE=hang",
    timeoutSec: 60,
    inactivitySec: 60,
    signal: ac.signal,
    onLine: (l) => {
      got.push(l);
      ac.abort(); // 첫 줄이 오면(자식이 떠 있다) 중단한다
    },
  });
  const child = pidIn(`${out}.pid`);
  assert.equal(r.ended, "cancelled");
  assert.ok(got.length >= 1);
  assert.equal(alive(child), false, "중단 뒤에도 자식이 살아 있다");
  assert.equal(r.treeStopped, true, r.stderr);
  await later(2000);
  assert.equal(existsSync(out), false);
});

test("reject: 작업 개체 보조 프로세스를 못 띄우면 두뇌는 돌지만 treeStopped=false(→ HOLD) 이고 이유를 stderr 에 남긴다", { skip }, async () => {
  const { dir, cli } = brainDir();
  const got: string[] = [];
  const r = await runStream({
    cli,
    args: [],
    cwd: dir,
    env: brainEnv(process.env, profile()),
    stdin: "MODE=plain",
    timeoutSec: 60,
    inactivitySec: 60,
    onLine: (l) => got.push(l),
    jobShell: join(dir, "no-such-powershell.exe"),
  });
  assert.equal(r.exitCode, 0);
  assert.equal(r.closed, true);
  assert.equal(got.length, 4, "두뇌는 그래도 돌아야 한다");
  assert.equal(r.treeStopped, false);
  assert.match(r.stderr, /작업 개체를 만들지 못했어요/);
});

test("정상: 자손 없이 끝난 두뇌는 상자가 비어 treeStopped=true", { skip }, async () => {
  const { dir, cli } = brainDir();
  const r = await runStream({ cli, args: [], cwd: dir, env: brainEnv(process.env, profile()), stdin: "MODE=plain", timeoutSec: 60, inactivitySec: 60, onLine: () => {} });
  assert.equal(r.exitCode, 0);
  assert.equal(r.treeStopped, true, r.stderr);
  assert.doesNotMatch(r.stderr, /작업 개체/);
});

test("보조 프로세스 환경: 출발대는 Orbit 부모 환경(토큰·NODE_OPTIONS)을 물려받지 않고, 두뇌는 runStream 이 받은 env 를 그대로 받는다", { skip }, async () => {
  const { dir, cli } = brainDir();
  // 덫: 부모 환경을 그대로 물려받은 node 는 NODE_OPTIONS 의 --require 로 이 파일을 먼저 실행해 자기 환경 이름을 남긴다.
  const trap = join(dir, "trap.cjs");
  assert.ok(!trap.includes(" "), "시험 전제: 경로에 공백이 없다");
  writeFileSync(trap, `require("fs").writeFileSync(${JSON.stringify(join(dir, "dump-"))} + process.pid, JSON.stringify(Object.keys(process.env)));`);
  const dumps = (): string[] => readdirSync(dir).filter((f) => f.startsWith("dump-"));
  const saved = { NODE_OPTIONS: process.env.NODE_OPTIONS, GITHUB_TOKEN: process.env.GITHUB_TOKEN, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
  process.env.NODE_OPTIONS = `--require ${trap}`;
  process.env.GITHUB_TOKEN = FAKE_SECRETS.GITHUB_TOKEN;
  process.env.ANTHROPIC_API_KEY = FAKE_SECRETS.ANTHROPIC_API_KEY;
  try {
    // 대조: 환경을 물려받은 node 는 덫에 걸리고 토큰 이름도 본다 — 덫이 실제로 작동한다.
    const ctl = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
    assert.ok(await exited(ctl, 10_000));
    assert.equal(dumps().length, 1, "시험 전제: 대조 프로세스가 덫에 걸려야 한다");
    assert.ok((JSON.parse(readFileSync(join(dir, dumps()[0] as string), "utf8")) as string[]).includes("GITHUB_TOKEN"));

    const env = brainEnv(process.env, profile({ envAllow: ["ANTHROPIC_API_KEY"] }));
    const r = await runStream({ cli, args: [], cwd: dir, env, stdin: "MODE=plain", timeoutSec: 60, inactivitySec: 60, onLine: () => {} });
    assert.equal(r.exitCode, 0, r.stderr);
    assert.equal(r.treeStopped, true, r.stderr);
    assert.equal(dumps().length, 1, "출발대(또는 두뇌)가 Orbit 부모 환경의 NODE_OPTIONS 를 물려받았다");
    const brainKeys = JSON.parse(readFileSync(join(dir, "env.json"), "utf8")) as string[];
    assert.ok(brainKeys.includes("ORBIT_BRAIN"), "두뇌는 runStream 이 받은 env(brainEnv 로 거른 것)를 받아야 한다");
    assert.ok(brainKeys.includes("ANTHROPIC_API_KEY"), "프로필이 이름으로 허락한 모델 키는 두뇌에 간다");
    assert.equal(brainKeys.includes("GITHUB_TOKEN"), false);
    assert.equal(brainKeys.includes("NODE_OPTIONS"), false);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

// ── 작업 개체 보조 프로세스 ───────────────────────────────
// 부모: stdin 에 줄이 오면(상자에 넣은 뒤) 손주를 detached·stdio ignore 로 띄우고 pid 를 찍은 뒤 끝난다.
const PARENT = `process.stdin.once("data", () => { const c = require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { detached: true, stdio: "ignore" }); c.unref(); process.stdout.write(c.pid + "\\n"); process.exit(0); });`;

test("상자: 넣은 프로세스가 detached 로 띄운 손주까지 세고, settle 이 끊은 뒤 0 을 확인한다", { skip }, async () => {
  const j = await openOk();
  try {
    const parent = spawn(process.execPath, ["-e", PARENT], { stdio: ["pipe", "pipe", "ignore"] });
    assert.ok(parent.pid !== undefined);
    assert.equal(await j.assign(parent.pid), null);
    let outText = "";
    parent.stdout?.setEncoding("utf8").on("data", (d: string) => (outText += d));
    parent.stdin?.write("go\n");
    assert.ok(await exited(parent, 10_000));
    const grandchild = Number(outText.trim());
    mine.add(grandchild);
    assert.ok(grandchild > 0);
    assert.equal(alive(grandchild), true, "시험 전제: 부모가 끝난 뒤에도 손주는 살아 있다");
    const n = await j.count();
    assert.ok(n !== null && n >= 1, `상자 안 프로세스 수: ${n}`);
    assert.equal(await j.settle(), true);
    assert.equal(alive(grandchild), false);
    assert.equal(await j.count(), 0);
  } finally {
    j.close();
  }
});

test("상자 닫힘: 상자를 닫으면(핸들이 닫힘) 상자 안 프로세스도 끝난다 — 데몬이 죽은 경우는 아래 강제 종료 시험", { skip }, async () => {
  const j = await openOk();
  const p = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], { stdio: "ignore" });
  assert.ok(p.pid !== undefined);
  mine.add(p.pid);
  assert.equal(await j.assign(p.pid), null);
  j.close();
  assert.equal(await exited(p, 10_000), true, "상자를 닫았는데 안의 프로세스가 살아 있다");
  assert.equal(await j.count(), null, "닫은 상자는 셀 수 없다(확인 불가)");
  assert.equal(await j.settle(), false, "닫은 상자로는 멈춤을 확인했다고 하지 않는다");
});

test("reject: 보조 프로세스를 못 띄우거나·제때 준비되지 않으면 이유를 돌려준다", { skip }, async () => {
  const missing = await openJob({ shell: "C:\\orbit-no-such-dir\\powershell.exe" });
  assert.ok("error" in missing);
  assert.match(missing.error, /보조 프로세스/);
  const slow = await openJob({ readyMs: 1 });
  assert.ok("error" in slow);
  assert.match(slow.error, /준비되지 않았어요/);
});

test("reject: 넣을 수 없는 pid 는 이유를 돌려준다", { skip }, async () => {
  const j = await openOk();
  try {
    assert.match((await j.assign(0)) ?? "", /^err pid/);
    assert.match((await j.assign(2_147_483_000)) ?? "", /^err open/);
    assert.equal(await j.count(), 0);
  } finally {
    j.close();
  }
});

// ORB-48: 보조를 띄울 때마다 하는 C# 컴파일은 PC 전체에서 줄을 선다(12개 동시면 마지막이 15초+) — 실행마다 보조를 띄우던 때는 몰리면
// 준비 상한을 넘겨 멈춤을 확인하지 못했다(전량 시험 간헐 실패). 지금은 보조 하나가 상자 여럿을 쥔다.
const long = (): ChildProcess => {
  const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "ignore" });
  c.unref();
  assert.ok(c.pid !== undefined);
  mine.add(c.pid);
  return c;
};

test("보조 하나가 상자 여럿: 12개를 한꺼번에 열어도 준비 상한(15초) 안에 모두 열리고, 한 상자를 닫으면 그 상자 것만 끝난다", { skip }, async () => {
  const opened = await Promise.all(Array.from({ length: 12 }, () => openJob({ readyMs: 15_000 })));
  const bad = opened.flatMap((j) => ("error" in j ? [j.error] : []));
  assert.deepEqual(bad, [], "몰려서 연 상자가 준비되지 못했다");
  const jobs = opened as WinJob[];
  try {
    const [a, b] = [long(), long()];
    assert.equal(await jobs[0]?.assign(a.pid as number), null);
    assert.equal(await jobs[1]?.assign(b.pid as number), null);
    assert.equal(await jobs[0]?.count(), 1);
    assert.equal(await jobs[1]?.count(), 1);
    assert.equal(await jobs[2]?.count(), 0, "다른 상자에 넣은 프로세스가 이 상자에 세어졌다");
    jobs[0]?.close();
    assert.ok(await until(() => !alive(a.pid as number), 10_000), "닫은 상자 안의 프로세스가 살아 있다");
    assert.equal(alive(b.pid as number), true, "다른 상자를 닫았는데 이 상자의 프로세스가 끝났다");
    assert.equal(await jobs[1]?.count(), 1);
    assert.equal(await jobs[1]?.settle(), true);
    assert.equal(alive(b.pid as number), false);
  } finally {
    for (const j of jobs) j.close();
  }
});

test("데몬이 강제로 죽으면(보조의 stdin 이 닫힘) 보조가 쥔 모든 상자의 프로세스가 끝난다 — 상자를 닫지 못하고 죽어도 고아가 남지 않는다", { skip }, async () => {
  const dir = tmpDir();
  const holder = join(dir, "holder.mjs");
  // 상자 두 개에 30초짜리 detached 프로세스를 하나씩 넣고 pid 를 알린 뒤 그대로 기다린다(닫지 않는다).
  writeFileSync(
    holder,
    [
      'import { spawn } from "node:child_process";',
      "const { openJob } = await import(process.argv[2]);",
      "const pids = [];",
      "for (const j of [await openJob(), await openJob()]) {",
      '  if ("error" in j) { console.log("ERR " + j.error); process.exit(1); }',
      '  const c = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "ignore" });',
      "  c.unref();",
      "  const e = await j.assign(c.pid);",
      '  if (e !== null) { console.log("ERR " + e); process.exit(1); }',
      "  pids.push(c.pid);",
      "}",
      'console.log("PIDS " + pids.join(","));',
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"),
  );
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const winjob = new URL("../../src/brains/winjob.ts", import.meta.url).href;
  const h = spawn(process.execPath, ["--import", "tsx", holder, winjob], { cwd: root, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  assert.ok(h.pid !== undefined);
  mine.add(h.pid);
  let out = "";
  h.stdout?.setEncoding("utf8").on("data", (d: string) => (out += d));
  h.stderr?.setEncoding("utf8").on("data", (d: string) => (out += d));
  assert.ok(await until(() => /PIDS \d+,\d+|ERR/.test(out), 60_000), `보조가 상자를 열지 못했다: ${out}`);
  const m = /PIDS (\d+),(\d+)/.exec(out);
  assert.ok(m !== null, out);
  const kids = [Number(m[1]), Number(m[2])];
  for (const p of kids) mine.add(p);
  assert.ok(kids.every(alive), "시험 전제: 상자 안 프로세스가 살아 있다");
  process.kill(h.pid); // 데몬 강제 종료와 같다 — 그 프로세스 하나만(트리째가 아니다) 끝낸다
  assert.ok(await exited(h, 10_000));
  assert.ok(await until(() => kids.every((p) => !alive(p)), 15_000), "데몬이 죽었는데 상자 안 프로세스가 남았다");
});

test("reject: onSpawn 콜백이 던져도 runStream 은 거절(reject)되지 않고 spawn-error 로 끝나며, 띄운 출발대를 남기지 않는다", { skip }, async () => {
  const { dir, cli } = brainDir();
  let pid = 0;
  const r = await runStream({
    cli,
    args: [],
    cwd: dir,
    env: brainEnv(process.env, profile()),
    stdin: "MODE=plain",
    timeoutSec: 60,
    inactivitySec: 60,
    onLine: () => {},
    onSpawn: (p) => {
      pid = p;
      mine.add(p);
      throw new Error("부르는 쪽 오류");
    },
  });
  assert.equal(r.ended, "spawn-error");
  assert.match(r.stderr, /onSpawn/);
  assert.ok(pid > 0);
  assert.ok(await until(() => !alive(pid), 5000), "출발대가 살아 남았다");
});

/** 실행되면 표식 파일을 남기는 두뇌 — "시작 신호가 나갔는가"를 눈으로 본다. */
function markerBrain(): { dir: string; cli: string; marker: string } {
  const dir = tmpDir();
  const marker = join(dir, "ran.txt");
  const cli = join(dir, "mark.cmd");
  writeFileSync(cli, `@echo ran> "${marker}"\r\n`);
  return { dir, cli, marker };
}

// Codex r4: onSpawn 이 null 을 던지면 catch 안의 (e as Error).message 가 다시 던져 멈춤 예약을 건너뛰었다 / 상자가 없을 때 시작 신호가 멈춤보다 먼저 나갔다.
// Codex r5: 글로 바꿀 수 없는 값(Object.create(null))·message getter 가 던지는 객체도 멈춤을 건너뛰지 않는다.
const throwingGetter = Object.defineProperty({}, "message", {
  get() {
    throw new Error("getter");
  },
});
const CASES: [string, unknown, string][] = [
  ["null", null, "null"],
  ["undefined", undefined, "undefined"],
  ["Error", new Error("r4"), "r4"],
  ["글로 못 바꾸는 객체", Object.create(null), "\\(글로 바꿀 수 없는 값\\)"],
  ["던지는 getter", throwingGetter, "\\(글로 바꿀 수 없는 값\\)"],
];
for (const [name, thrown, said] of CASES) {
  for (const jobShell of [undefined, "no-such-powershell.exe"]) {
    test(`reject: onSpawn 이 ${name} 를 던지면(상자 ${jobShell === undefined ? "있음" : "없음"}) 거절되지 않고 spawn-error, 출발대가 끝나며 실제 명령은 시작되지 않는다`, { skip }, async () => {
      const { dir, cli, marker } = markerBrain();
      let pid = 0;
      const r = await runStream({
        cli,
        args: [],
        cwd: dir,
        env: brainEnv(process.env, profile()),
        timeoutSec: 60,
        inactivitySec: 60,
        onLine: () => {},
        jobShell: jobShell === undefined ? undefined : join(dir, jobShell),
        onSpawn: (p) => {
          pid = p;
          mine.add(p);
          throw thrown;
        },
      });
      assert.equal(r.ended, "spawn-error");
      assert.match(r.stderr, new RegExp(`onSpawn 콜백이 실패해 실행을 멈춰요: ${said}`));
      assert.ok(pid > 0);
      assert.ok(await until(() => !alive(pid), 5000), "출발대가 살아 남았다");
      await later(1500); // 신호가 나갔다면 명령이 표식을 남길 시간
      assert.equal(existsSync(marker), false, "멈춘 뒤에 실제 명령이 시작됐다");
    });
  }
}

// ── 셸 없는 길(.exe — node.exe 를 argv 배열로) — 상자·멈춤 확인·중단·시간 초과·환경이 셸 길(.cmd)과 똑같아야 한다 ─────────
/** 같은 가짜 두뇌를 셸 없이 띄운다: 실행 파일은 node.exe, 인자는 brain.cjs 경로(한글·공백 폴더 안). */
function directBrain(): { dir: string; cli: string; args: string[]; out: string } {
  const base = tmpDir();
  const dir = join(base, "두뇌 폴더");
  mkdirSync(dir);
  writeFileSync(join(dir, "late.cjs"), LATE);
  writeFileSync(join(dir, "mid.cjs"), MID);
  writeFileSync(join(dir, "brain.cjs"), BRAIN);
  return { dir, cli: process.execPath, args: [join(dir, "brain.cjs")], out: join(dir, "late.txt") };
}
const denv = (): Record<string, string> => brainEnv(process.env, profile());

test("셸 없는 길: 고른 길이 정말 셸 없음(node.exe)이다", { skip }, () => {
  assert.equal(launchOf(process.execPath, denv()).mode, "direct");
});

test("셸 없는 길: 두뇌가 detached·stdio ignore 자식을 띄우고 곧바로 성공 종료해도 상자째 끝내고 확인한다 — 늦은 파일이 생기지 않는다", { skip }, async () => {
  const { dir, cli, args, out } = directBrain();
  const r = await runStream({ cli, args, cwd: dir, env: denv(), stdin: "MODE=orphan", timeoutSec: 60, inactivitySec: 60, onLine: () => {} });
  const child = pidIn(`${out}.pid`);
  const stillAlive = alive(child);
  assert.equal(r.exitCode, 0, r.stderr);
  assert.ok(!(r.treeStopped && stillAlive), "자식이 살아 있는데 treeStopped=true 다");
  assert.equal(stillAlive, false);
  assert.equal(r.treeStopped, true, r.stderr);
  await later(2500);
  assert.equal(existsSync(out), false, "끝났어야 할 자식이 늦게 파일을 썼다");
});

test("셸 없는 길: 중간 부모 사슬 — 부모 pid 사슬이 끊겨도 손주를 끝낸다", { skip }, async () => {
  const { dir, cli, args, out } = directBrain();
  const r = await runStream({ cli, args, cwd: dir, env: denv(), stdin: "MODE=chain", timeoutSec: 60, inactivitySec: 60, onLine: () => {} });
  const mid = pidIn(`${out}.mid`);
  const grandchild = pidIn(`${out}.pid`);
  assert.equal(r.exitCode, 0, r.stderr);
  assert.equal(alive(mid), false, "시험 전제: 중간 부모는 먼저 끝났어야 한다");
  assert.equal(alive(grandchild), false, "중간 부모가 죽은 손주가 아직 살아 있다");
  assert.equal(r.treeStopped, true, r.stderr);
  await later(2500);
  assert.equal(existsSync(out), false);
});

test("셸 없는 길: 중단·시간 초과 — 남긴 detached 자식까지 상자째 끊고 cancelled·timeout · treeStopped", { skip }, async () => {
  for (const how of ["cancel", "timeout"] as const) {
    const { dir, cli, args, out } = directBrain();
    const ac = new AbortController();
    const r = await runStream({
      cli,
      args,
      cwd: dir,
      env: denv(),
      stdin: "MODE=hang",
      timeoutSec: how === "timeout" ? 3 : 60,
      inactivitySec: 60,
      signal: ac.signal,
      onLine: () => {
        if (how === "cancel") ac.abort();
      },
    });
    const child = pidIn(`${out}.pid`);
    assert.equal(r.ended, how === "cancel" ? "cancelled" : "timeout", how);
    // 자식은 그냥 두면 20초 동안 산다 — 지금 없으면 상자째 끊긴 것이다.
    assert.equal(alive(child), false, `${how}: 끊은 뒤에도 자식이 살아 있다`);
    assert.equal(r.treeStopped, true, r.stderr);
    if (how === "cancel") {
      // 첫 줄에서 바로 끊었으니 1.5초 뒤에 쓰려던 파일은 생기면 안 된다(시간 초과는 3초라 그 전에 이미 썼을 수 있다).
      await later(2000);
      assert.equal(existsSync(out), false, how);
    }
  }
});

test("reject: 셸 없는 길도 작업 개체를 못 만들면 두뇌는 돌지만 treeStopped=false(→ HOLD)", { skip }, async () => {
  const { dir, cli, args } = directBrain();
  const got: string[] = [];
  const r = await runStream({ cli, args, cwd: dir, env: denv(), stdin: "MODE=plain", timeoutSec: 60, inactivitySec: 60, onLine: (l) => got.push(l), jobShell: join(dir, "no-such-powershell.exe") });
  assert.equal(r.exitCode, 0);
  assert.equal(got.length, 4, "두뇌는 그래도 돌아야 한다");
  assert.equal(r.treeStopped, false);
  assert.match(r.stderr, /작업 개체를 만들지 못했어요/);
});

test("셸 없는 길 환경: 출발대는 Orbit 부모 환경(토큰·NODE_OPTIONS)을 물려받지 않고, 두뇌는 runStream 이 받은 env 를 그대로 받는다", { skip }, async () => {
  const { dir, cli, args } = directBrain();
  const trapDir = tmpDir(); // 덫 경로는 공백 없는 곳(NODE_OPTIONS 의 --require 인자)
  const trap = join(trapDir, "trap.cjs");
  writeFileSync(trap, `require("fs").writeFileSync(${JSON.stringify(join(trapDir, "dump-"))} + process.pid, "x");`);
  const dumps = (): string[] => readdirSync(trapDir).filter((f) => f.startsWith("dump-"));
  const saved = { NODE_OPTIONS: process.env.NODE_OPTIONS, GITHUB_TOKEN: process.env.GITHUB_TOKEN };
  process.env.NODE_OPTIONS = `--require ${trap}`;
  process.env.GITHUB_TOKEN = FAKE_SECRETS.GITHUB_TOKEN;
  try {
    const r = await runStream({ cli, args, cwd: dir, env: brainEnv(process.env, profile()), stdin: "MODE=plain", timeoutSec: 60, inactivitySec: 60, onLine: () => {} });
    assert.equal(r.exitCode, 0, r.stderr);
    assert.equal(dumps().length, 0, "출발대나 두뇌가 Orbit 부모 환경의 NODE_OPTIONS 를 물려받았다");
    const brainKeys = JSON.parse(readFileSync(join(dir, "env.json"), "utf8")) as string[];
    assert.ok(brainKeys.includes("ORBIT_BRAIN"));
    assert.equal(brainKeys.includes("GITHUB_TOKEN"), false);
    assert.equal(brainKeys.includes("NODE_OPTIONS"), false);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("reject: 셸 없는 길에서 onSpawn 이 던지면 거절되지 않고 spawn-error, 출발대가 끝나며 실제 명령은 시작되지 않는다", { skip }, async () => {
  for (const jobShell of [undefined, "no-such-powershell.exe"]) {
    const dir = join(tmpDir(), "표식 폴더");
    mkdirSync(dir);
    const marker = join(dir, "ran.txt");
    writeFileSync(join(dir, "mark.cjs"), `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");`);
    let pid = 0;
    const r = await runStream({
      cli: process.execPath,
      args: [join(dir, "mark.cjs")],
      cwd: dir,
      env: denv(),
      timeoutSec: 60,
      inactivitySec: 60,
      onLine: () => {},
      jobShell: jobShell === undefined ? undefined : join(dir, jobShell),
      onSpawn: (p) => {
        pid = p;
        mine.add(p);
        throw new Error("부르는 쪽 오류");
      },
    });
    assert.equal(r.ended, "spawn-error");
    assert.ok(await until(() => !alive(pid), 5000), "출발대가 살아 남았다");
    await later(1500);
    assert.equal(existsSync(marker), false, "멈춘 뒤에 실제 명령이 시작됐다");
  }
});

test("보조가 준비 전에 죽으면(실행 파일 없음) 준비 상한 타이머도 거둔다 — 그 node 가 상한(20초)까지 붙잡혀 있지 않다", { skip }, async () => {
  const dir = tmpDir();
  const script = join(dir, "open.mjs");
  const url = new URL("../../src/brains/winjob.ts", import.meta.url).href;
  writeFileSync(script, `const { openJob } = await import(${JSON.stringify(url)});\nconst r = await openJob({ shell: ${JSON.stringify(join(dir, "no-such-powershell.exe"))}, readyMs: 20000 });\nconsole.log("error" in r ? "ERR" : "OK");\n`);
  const t0 = Date.now();
  const c = spawn(process.execPath, ["--import", "tsx", script], { cwd: fileURLToPath(new URL("../../", import.meta.url)), stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  let out = "";
  c.stdout?.on("data", (d: Buffer) => (out += d.toString()));
  assert.ok(await exited(c, 30_000), "node 가 끝나지 않았다");
  assert.equal(out.trim(), "ERR");
  assert.ok(Date.now() - t0 < 12_000, `보조가 없는데 node 가 ${Date.now() - t0}ms 붙잡혀 있었다(준비 상한 타이머가 남음)`);
});
