// 셸 명령 실행 — 제한 시간·출력 상한·프로세스 트리 종료. 검사 러너(check.ts)와 AI 리뷰(review.ts)가 같이 쓴다.
// runArgv 는 셸 없이 실행 파일 + 인자 배열로 띄운다(실행 장소 docker·ssh — 정책 명령을 이 PC 셸이 해석하지 않게, ORB-33).
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { childEnv } from "./secrets.ts";

export type CommandResult = { started: boolean; exitCode: number | "unknown"; stdout: string; stderr: string; timedOut: boolean; truncated: boolean };

export const DEFAULT_MAX_OUTPUT = 16 * 1024 * 1024;
/** 제한 시간이 지나 프로세스 트리를 끊은 뒤, close 를 기다려 주는 시간. */
export const KILL_GRACE_MS = 2000;
/** taskkill 자체가 멈춰도 기다리는 상한 — 유예 타이머는 그 전에 이미 걸려 있다. */
const TASKKILL_TIMEOUT_MS = 5000;

function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  // 종료 보조 프로세스도 부모 환경(토큰·키)을 물려받지 않게 거른 환경으로 띄운다.
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, env: childEnv(process.env), timeout: TASKKILL_TIMEOUT_MS });
  else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}

/**
 * 정책의 명령을 셸로 실행한다(npm 이 Windows 에서 .cmd 라서). 명령은 head 가 아니라 base·고정본 정책에서만 온다.
 * 제한 시간이 지나면 프로세스 트리를 끊는다. 정상 종료한 명령이 남긴 자식 프로세스는 정리하지 않는다 —
 * 끝난 뒤 PID 로 죽이면 재사용된 엉뚱한 프로세스를 죽일 수 있다(한계: 정리 실패는 notes 로 알린다).
 */
export function runCommand(cmd: string, cwd: string, env: Record<string, string>, timeoutSec: number, maxBytes: number): Promise<CommandResult> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let truncated = false;
    let settled = false;
    const finish = (r: Omit<CommandResult, "truncated">): void => {
      if (settled) return;
      settled = true;
      resolve({ ...r, truncated });
    };
    const child = spawn(cmd, { cwd, env, shell: true, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let grace: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      // 부모는 이미 끝났는데 남은 자식이 파이프를 쥐고 있으면 close 가 오지 않는다 — 짧은 유예 뒤 파이프를 끊고 돌려준다.
      // 유예를 먼저 건다: 동기 taskkill 이 오래 걸려도(부하·멈춤) 유예가 늦게 시작되지 않게(Codex ORB-27 r14).
      grace = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish({ started: true, exitCode: "unknown", stdout, stderr, timedOut: true });
      }, KILL_GRACE_MS);
      killTree(child);
    }, timeoutSec * 1000);
    const collect = (cur: string, d: string): string => {
      if (cur.length >= maxBytes) {
        truncated = true;
        return cur;
      }
      if (cur.length + d.length > maxBytes) {
        truncated = true;
        return cur + d.slice(0, maxBytes - cur.length);
      }
      return cur + d;
    };
    child.stdout?.setEncoding("utf8").on("data", (d: string) => {
      stdout = collect(stdout, d);
    });
    child.stderr?.setEncoding("utf8").on("data", (d: string) => {
      stderr = collect(stderr, d);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      clearTimeout(grace);
      finish({ started: false, exitCode: "unknown", stdout, stderr: `${stderr}${String(e)}`, timedOut: false });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(grace);
      finish({ started: true, exitCode: timedOut || code === null ? "unknown" : code, stdout, stderr, timedOut });
    });
  });
}

// ── 셸 없이 띄우기(argv) — 실행 장소(ORB-33) ─────────────────────────────

const isFile = (p: string): boolean => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};
const isExecutable = (p: string): boolean => {
  try {
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * 실행 파일을 PATH 에서만 찾아 절대 경로로 돌려준다(없으면 null). 작업 폴더·상대 경로 PATH 항목은 보지 않는다 —
 * 검사 책상(저장소 head)에 심은 docker.exe 같은 것이 걸리지 않게. Windows 는 셸 없이 띄울 수 있는 .exe·.com 만 찾는다(.cmd·.bat 은 셸이 해석하므로 거절).
 */
export function resolveExecutable(cli: string, env: Record<string, string>): string | null {
  const win = process.platform === "win32";
  if (win && /\.(?:cmd|bat)$/i.test(cli)) return null;
  if (isAbsolute(cli)) return isFile(cli) && (win ? /\.(?:exe|com)$/i.test(cli) : isExecutable(cli)) ? cli : null;
  if (/[\\/]/.test(cli) || cli === "" || cli.startsWith("-")) return null;
  const pathVar = Object.entries(env).find(([k]) => k.toUpperCase() === "PATH")?.[1] ?? "";
  const exts = win ? (/\.(?:exe|com)$/i.test(cli) ? [""] : [".exe", ".com"]) : [""];
  for (const dir of pathVar.split(win ? ";" : ":")) {
    if (dir === "" || !isAbsolute(dir)) continue;
    for (const e of exts) {
      const p = join(dir, cli + e);
      if (isFile(p) && (win || isExecutable(p))) return p;
    }
  }
  return null;
}

/** input: 있으면 stdin 으로 이 바이트를 보내고 닫는다(원격에 파일 내용 보내기 — #41). 없으면 stdin 은 닫힌 채로 띄운다. */
export type ArgvOptions = { cwd: string; env: Record<string, string>; timeoutSec: number; maxBytes: number; input?: Buffer | string };
/** bytes = stdout 원래 바이트(같은 상한) — 패치처럼 글자로 바꾸면 깨지는 출력을 받을 때. */
export type ArgvResult = CommandResult & { bytes: Buffer };

/**
 * 셸 없이 실행 파일 + 인자 배열로 띄운다 — 인자는 이 PC 셸을 거치지 않고 그대로 간다(컨테이너 안 `sh -c <정책 명령>` 처럼).
 * 실행 파일은 resolveExecutable 로 PATH 에서만 찾는다. 시간 초과·출력 상한·프로세스 트리 끊기는 runCommand 와 같고,
 * 환경은 부르는 쪽이 childEnv 로 거른 것을 그대로 쓴다(토큰을 넘기지 않는다). stdin 은 닫는다.
 */
export function runArgv(cli: string, args: readonly string[], o: ArgvOptions): Promise<ArgvResult> {
  return new Promise((resolve) => {
    const exe = resolveExecutable(cli, o.env);
    if (exe === null) {
      resolve({ started: false, exitCode: "unknown", stdout: "", stderr: `실행 파일을 PATH 에서 찾지 못했다(셸 없이 띄울 수 있는 것만): ${cli}`, timedOut: false, truncated: false, bytes: Buffer.alloc(0) });
      return;
    }
    const out: Buffer[] = [];
    let outLen = 0;
    let stderr = "";
    let timedOut = false;
    let truncated = false;
    let settled = false;
    const finish = (r: Omit<CommandResult, "truncated" | "stdout">): void => {
      if (settled) return;
      settled = true;
      const bytes = Buffer.concat(out);
      resolve({ ...r, stdout: bytes.toString("utf8"), truncated, bytes });
    };
    let child: ChildProcess;
    try {
      child = spawn(exe, [...args], { cwd: o.cwd, env: o.env, shell: false, windowsHide: true, detached: process.platform !== "win32", stdio: [o.input === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    } catch (e) {
      finish({ started: false, exitCode: "unknown", stderr: String(e), timedOut: false });
      return;
    }
    if (o.input !== undefined && child.stdin !== null) {
      child.stdin.on("error", () => {
        /* 자식이 먼저 끝나 파이프가 닫혀도(EPIPE) 결과는 종료 코드로 본다 */
      });
      child.stdin.end(o.input);
    }
    let grace: NodeJS.Timeout | undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      // 유예를 먼저 건다 — 동기 taskkill 이 오래 걸려도 유예가 늦게 시작되지 않게.
      grace = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish({ started: true, exitCode: "unknown", stderr, timedOut: true });
      }, KILL_GRACE_MS);
      killTree(child);
    }, o.timeoutSec * 1000);
    child.stdout?.on("data", (d: Buffer) => {
      if (outLen >= o.maxBytes) {
        truncated = true;
        return;
      }
      const take = d.length > o.maxBytes - outLen ? d.subarray(0, o.maxBytes - outLen) : d;
      if (take.length < d.length) truncated = true;
      out.push(take);
      outLen += take.length;
    });
    child.stderr?.setEncoding("utf8").on("data", (d: string) => {
      if (stderr.length >= o.maxBytes) {
        truncated = true;
        return;
      }
      if (stderr.length + d.length > o.maxBytes) truncated = true;
      stderr += d.slice(0, o.maxBytes - stderr.length);
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      clearTimeout(grace);
      finish({ started: false, exitCode: "unknown", stderr: `${stderr}${String(e)}`, timedOut: false });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      clearTimeout(grace);
      finish({ started: true, exitCode: timedOut || code === null ? "unknown" : code, stderr, timedOut });
    });
  });
}
