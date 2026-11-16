// 검사 명령의 프로세스 상자 길(proc.ts runCommand, ORB-48) — Windows 전용.
// ① 출발대를 상자에 넣은 뒤에야 명령이 시작된다 ② 출발대는 Orbit 부모 환경(토큰·NODE_OPTIONS)을 물려받지 않는다
// ③ 상자에 못 넣으면 상자 없이 돌리되 알린다 ④ 끝난 뒤 상자가 비었음을 확인하지 못하면 종료 코드를 믿지 않고(unknown) 보조를 끝낸다
// ⑤ 명령 도중 상자를 쥔 보조가 죽으면(상자 안 명령은 종료 코드 0 으로 끝난다) 종료 코드를 믿지 않는다.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { openJob } from "../../src/brains/winjob.ts";
import { runCommand } from "../../src/runner/proc.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { FAKE_SECRETS } from "../brains/helpers.ts";
import { cleanupAll, tmp } from "./helpers.ts";

const skip = process.platform !== "win32" ? "Windows 전용" : false;
after(cleanupAll);

const later = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function until(f: () => boolean, ms: number): Promise<boolean> {
  for (const t = Date.now() + ms; Date.now() < t; await later(50)) if (f()) return true;
  return f();
}
/** 검사 명령이 받는 환경 — 시험이 고른 것만(부모 환경을 물려주지 않는다). */
const cmdEnv = (): Record<string, string> => ({ SystemRoot: process.env.SystemRoot ?? "C:\\Windows", PATH: process.env.PATH ?? "" });
/** node 로 JS 한 줄을 돌리는 셸 명령(경로는 / 로 — 셸·JS 따옴표에 흔들리지 않게). */
const nodeCmd = (js: string): string => `"${process.execPath}" -e "${js}"`;
const slash = (p: string): string => p.replace(/\\/g, "/");

test("① 출발대를 상자에 넣은 뒤에야 명령이 시작된다 — 넣기가 1.5초 늦어도 명령은 그 뒤에 시작", { skip }, async () => {
  const d = tmp("orbit-pj-");
  const mark = slash(join(d, "start.txt"));
  let assigned = 0;
  const r = await runCommand(nodeCmd(`require('fs').writeFileSync('${mark}', String(Date.now()))`), d, cmdEnv(), 60, 1_000_000, {
    openBox: async (o) => {
      const j = await openJob(o);
      if ("error" in j) return j;
      return {
        ...j,
        assign: async (pid) => {
          await later(1500);
          const e = await j.assign(pid);
          assigned = Date.now();
          return e;
        },
      };
    },
  });
  assert.equal(r.exitCode, 0, r.stderr);
  assert.equal(r.note, undefined);
  const started = Number(readFileSync(mark, "utf8"));
  assert.ok(assigned > 0 && started >= assigned, `명령이 상자에 넣기 전에 시작됐다(시작 ${started} · 넣음 ${assigned})`);
});

test("② 출발대는 Orbit 부모 환경(NODE_OPTIONS·토큰)을 물려받지 않는다 — 대조: 부모 환경을 받은 node 는 덫에 걸린다", { skip }, async () => {
  const d = tmp("orbit-pj-");
  assert.ok(!d.includes(" "), "시험 전제: 덫 경로에 공백이 없다(NODE_OPTIONS 의 --require 인자)");
  const trap = join(d, "trap.cjs");
  writeFileSync(trap, `require("fs").writeFileSync(${JSON.stringify(join(d, "dump-"))} + process.pid, JSON.stringify(Object.keys(process.env)));`);
  const dumps = (): string[] => readdirSync(d).filter((f) => f.startsWith("dump-"));
  const saved = { NODE_OPTIONS: process.env.NODE_OPTIONS, GITHUB_TOKEN: process.env.GITHUB_TOKEN };
  process.env.NODE_OPTIONS = `--require ${trap}`;
  process.env.GITHUB_TOKEN = FAKE_SECRETS.GITHUB_TOKEN;
  try {
    const ctl = spawn(process.execPath, ["-e", "0"], { stdio: "ignore" });
    await new Promise((r) => ctl.on("close", r));
    assert.equal(dumps().length, 1, "시험 전제: 대조 프로세스가 덫에 걸려야 한다");
    assert.ok((JSON.parse(readFileSync(join(d, dumps()[0] as string), "utf8")) as string[]).includes("GITHUB_TOKEN"));
    const r = await runCommand(nodeCmd("process.exit(0)"), d, cmdEnv(), 60, 1_000_000);
    assert.equal(r.exitCode, 0, r.stderr);
    assert.equal(dumps().length, 1, "출발대(또는 명령)가 Orbit 부모 환경의 NODE_OPTIONS 를 물려받았다");
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("③ 상자에 못 넣으면 상자 없이 돌리고 그 사실을 note 로 알린다(종료 코드는 그대로)", { skip }, async () => {
  const d = tmp("orbit-pj-");
  const r = await runCommand(nodeCmd("process.exit(0)"), d, cmdEnv(), 60, 1_000_000, {
    openBox: async (o) => {
      const j = await openJob(o);
      return "error" in j ? j : { ...j, assign: async () => "가짜 실패" };
    },
  });
  assert.equal(r.exitCode, 0, r.stderr);
  assert.match(r.note ?? "", /작업 개체에 넣지 못했어요\(가짜 실패\)/);
});

test("④ 끝난 뒤 상자가 비었음을 확인하지 못하면 종료 코드를 믿지 않고(unknown) 보조를 끝낸다", { skip }, async () => {
  const d = tmp("orbit-pj-");
  let abandoned = false;
  const r = await runCommand(nodeCmd("process.exit(0)"), d, cmdEnv(), 60, 1_000_000, {
    openBox: async (o) => {
      const j = await openJob(o);
      if ("error" in j) return j;
      return {
        ...j,
        settle: async () => false,
        abandon: async () => {
          abandoned = true;
          await j.abandon();
        },
      };
    },
  });
  assert.equal(r.exitCode, "unknown", "확인 못 한 상자의 종료 코드 0 을 믿었다");
  assert.match(r.note ?? "", /비었음을 확인하지 못했어요/);
  assert.equal(abandoned, true, "남았을지 모를 프로세스를 끝내지 않았다");
});

/** 이 프로세스가 띄운 작업 개체 보조(powershell) pid. */
function helperPids(): number[] {
  const q = `Get-CimInstance Win32_Process -Filter "ParentProcessId=${process.pid} and Name='powershell.exe'" | ForEach-Object { $_.ProcessId }`;
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", q], { encoding: "utf8", windowsHide: true, timeout: 30_000, env: childEnv(process.env) });
  return r.stdout.split(/\s+/).filter(Boolean).map(Number);
}

test("⑤ 명령 도중 상자를 쥔 보조가 죽으면(명령은 종료 코드 0 으로 끊긴다) 종료 코드를 믿지 않는다 — 15초 뒤 종료 코드 3 일 명령", { skip }, async () => {
  const d = tmp("orbit-pj-");
  const mark = slash(join(d, "up.txt"));
  const t0 = Date.now();
  const p = runCommand(nodeCmd(`require('fs').writeFileSync('${mark}', '1'); setTimeout(() => process.exit(3), 15000)`), d, cmdEnv(), 60, 1_000_000);
  assert.ok(await until(() => existsSync(mark), 30_000), "명령이 시작되지 않았다");
  const hs = helperPids();
  assert.ok(hs.length > 0, "시험 전제: 작업 개체 보조가 이 프로세스의 자식으로 떠 있다");
  for (const h of hs) spawnSync("taskkill", ["/pid", String(h), "/F"], { windowsHide: true, env: childEnv(process.env) });
  const r = await p;
  assert.ok(Date.now() - t0 < 14_000, "보조가 죽었는데 명령이 끝까지 돌았다(시험 전제가 깨짐)");
  assert.equal(r.exitCode, "unknown", `끊긴 명령의 종료 코드를 믿었다: ${String(r.exitCode)}`);
  assert.match(r.note ?? "", /비었음을 확인하지 못했어요/);
  // 다음 명령은 새 보조로 정상 — 죽은 보조를 다시 쓰지 않는다.
  const again = await runCommand(nodeCmd("process.exit(0)"), d, cmdEnv(), 60, 1_000_000);
  assert.equal(again.exitCode, 0, again.stderr);
  assert.equal(again.note, undefined);
});
