// 두뇌 자식 프로세스 실행 — 한 줄씩 JSON 을 읽는다(JSONL). 지시는 인자가 아니라 stdin·파일로 준다.
// 명령줄은 안전 문자 화이트리스트로만 만든다(Windows 의 .cmd 설치 때문에 셸을 쓰지만 메타문자가 끼어들 수 없다).
// 끝: 정상 종료 · 시간 초과 · 무활동 · 중단 — 끝낼 때는 프로세스 트리까지 끊고, close 를 받았는지로 "멈춤 확인"을 가린다.
// Windows 는 두뇌를 작업 개체(winjob.ts) 상자에 넣고 띄운다 — 출발대를 먼저 상자에 넣은 뒤에야 진짜 명령을 시작한다.
import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { childEnv } from "../runner/secrets.ts";
import { LAUNCHER_ARGS, type LaunchMessage, type WinJob, launcherEnv, openJob } from "./winjob.ts";

export const SAFE_ARG = /^[A-Za-z0-9_@+=:,./\\ -]{1,300}$/;
export const BARE_COMMAND = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function assertSafeArgs(cli: string, args: readonly string[]): void {
  if (!(BARE_COMMAND.test(cli) || (SAFE_ARG.test(cli) && /^([A-Za-z]:\\|\/)/.test(cli)))) throw new Error(`실행 파일 이름이 안전하지 않다: ${cli}`);
  for (const a of args) if (!SAFE_ARG.test(a) || a.endsWith("\\")) throw new Error(`안전하지 않은 인자: ${a.slice(0, 40)}`);
}

const quote = (a: string, win: boolean): string => (win ? (a.includes(" ") ? `"${a}"` : a) : `'${a}'`);

export type StreamOptions = {
  cli: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin?: string;
  timeoutSec: number;
  inactivitySec: number;
  signal?: AbortSignal;
  onLine: (line: string) => void;
  onSpawn?: (pid: number) => void;
  maxBytes?: number;
  /** 시험용: Windows 작업 개체 보조 프로세스 실행 파일(기본 System32 의 powershell.exe). */
  jobShell?: string;
};

export type StreamResult = {
  started: boolean;
  exitCode: number | null;
  signal: string | null;
  ended: "exit" | "timeout" | "inactivity" | "cancelled" | "spawn-error";
  /** close 이벤트를 받았다(자식 출력 파이프가 닫힘) — 트리를 끊은 뒤에도 못 받으면 멈춤을 확인 못 한 것. */
  closed: boolean;
  /** 뿌리 프로세스가 끝난 뒤 남은 자손(출력을 떼고 뒤에 남은 것)까지 없음을 확인했다. 확인 못 하면 false(Windows 는 작업 개체를 못 만들어도 false). */
  treeStopped: boolean;
  stderr: string;
  truncated: boolean;
  lines: number;
};

const KILL_GRACE_MS = 3000;

/**
 * 뿌리가 끝난 뒤 남은 자손을 끊고, 정말 없는지 확인한다. 확인하지 못하면 false(→ 공급자 멈춤 "unknown" → HOLD).
 * POSIX 는 프로세스 그룹(detached 로 띄움)으로, Windows 는 작업 개체 상자 안 프로세스 수로 본다 — 상자가 없으면 확인할 길이 없어 false.
 * (부모 pid 사슬을 따라가는 스냅샷은 중간 부모가 먼저 죽으면 손주를 놓치므로 "없음"의 근거로 쓰지 않는다.)
 */
export async function descendantsStopped(pid: number | undefined, job?: WinJob | null): Promise<boolean> {
  if (pid === undefined) return false;
  if (process.platform !== "win32") {
    const alive = (): boolean => {
      try {
        process.kill(-pid, 0);
        return true;
      } catch (e) {
        return (e as NodeJS.ErrnoException).code === "EPERM";
      }
    };
    if (!alive()) return true;
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      /* 그 사이 끝났다 */
    }
    await new Promise((r) => setTimeout(r, 300));
    return !alive();
  }
  return job === null || job === undefined ? false : job.settle();
}

/**
 * 트리를 끊는다. Windows 는 상자를 통째로 끝내고, 상자가 없거나 실패하면(아직 살아 있을 때만 — pid 재사용 방지) taskkill 로 부모 사슬을 끊는다.
 * 보조 프로세스(taskkill)에는 Orbit 부모 환경이 아니라 허용 목록 환경만 준다(토큰·모델 키가 새지 않게).
 */
export function killTree(child: ChildProcess, job?: WinJob | null): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    const taskkill = (): void => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exe = join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "System32", "taskkill.exe");
      spawnSync(exe, ["/pid", String(pid), "/T", "/F"], { windowsHide: true, env: childEnv(process.env) });
    };
    if (job === null || job === undefined) taskkill();
    else
      void job.kill().then((ok) => {
        if (!ok) taskkill();
      });
  } else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
  }
}

/**
 * 실행 장소 감싸개(ORB-33) — runBrain 이 두뇌의 location(docker·ssh)에 맞춰 이 범위 안에서 띄우는 명령을 바꿔 끼운다(두뇌 어댑터는 모른다).
 * 바꾼 명령도 안전 문자 검사를 다시 거친다.
 */
export type CommandWrap = (c: { cli: string; args: string[]; cwd: string }) => { cli: string; args: string[]; cwd: string };
export const commandWrapScope = new AsyncLocalStorage<CommandWrap>();

export function runStream(o: StreamOptions): Promise<StreamResult> {
  assertSafeArgs(o.cli, o.args);
  const wrap = commandWrapScope.getStore();
  if (wrap !== undefined) {
    const w = wrap({ cli: o.cli, args: [...o.args], cwd: o.cwd });
    assertSafeArgs(w.cli, w.args);
    o = { ...o, cli: w.cli, args: w.args, cwd: w.cwd };
  }
  const win = process.platform === "win32";
  const line = [o.cli, ...o.args].map((a) => quote(a, win)).join(" ");
  if (!win) return runChild(o, line, null, "");
  // Windows: 상자부터 만든다(PowerShell 시작 + 컴파일 1~3초). 못 만들어도 두뇌는 돌리지만 멈춤 확인은 false 다(→ HOLD).
  return openJob({ shell: o.jobShell }).then((j) => ("error" in j ? runChild(o, line, null, `작업 개체를 만들지 못했다(${j.error})`) : runChild(o, line, j, "")));
}

function runChild(o: StreamOptions, line: string, box: WinJob | null, boxProblem: string): Promise<StreamResult> {
  const win = process.platform === "win32";
  const maxBytes = o.maxBytes ?? 32 * 1024 * 1024;
  return new Promise((resolve) => {
    let ended: StreamResult["ended"] = "exit";
    let stderr = "";
    let buf = "";
    let total = 0;
    let truncated = false;
    let lines = 0;
    let settled = false;
    let closed = false;
    let stopped = false;
    let treeStopped = false;
    let job = box;
    let inJob = false; // 출발대가 상자에 들어갔는가 — 들기 전의 상자를 끊으면 빈 상자만 끊기고 출발대가 남는다
    let jobNote = boxProblem;
    let child: ChildProcess;
    const note = (): string => (jobNote === "" ? "" : `\n[orbit] ${jobNote} — 자손 프로세스가 멈췄는지 확인할 수 없다\n`);
    /** 상자를 닫는다(보조 프로세스가 끝나며 상자에 남은 것도 끝난다). */
    const release = (): void => {
      job?.close();
      job = null;
    };
    const finish = (r: Omit<StreamResult, "stderr" | "truncated" | "lines" | "ended" | "closed" | "treeStopped">): void => {
      if (settled) return;
      settled = true;
      clearTimeout(hard);
      clearTimeout(idle);
      clearTimeout(grace);
      o.signal?.removeEventListener("abort", onAbort);
      release();
      resolve({ ...r, ended, closed, treeStopped, stderr: (stderr + note()).slice(-64 * 1024), truncated, lines });
    };
    let grace: NodeJS.Timeout | undefined;
    const stop = (why: StreamResult["ended"]): void => {
      if (settled || closed || ended !== "exit") return;
      stopped = true;
      ended = why;
      killTree(child, inJob ? job : null);
      grace = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish({ started: true, exitCode: null, signal: "SIGKILL" });
      }, KILL_GRACE_MS);
    };
    const onAbort = (): void => stop("cancelled");
    const hard = setTimeout(() => stop("timeout"), o.timeoutSec * 1000);
    let idle = setTimeout(() => stop("inactivity"), o.inactivitySec * 1000);
    const bump = (): void => {
      clearTimeout(idle);
      idle = setTimeout(() => stop("inactivity"), o.inactivitySec * 1000);
    };
    try {
      // Windows 는 출발대(node)를 먼저 띄운다 — 출발대는 시작 신호를 받기 전에는 아무것도 띄우지 않는다.
      child = win
        ? spawn(process.execPath, [...LAUNCHER_ARGS], { cwd: o.cwd, env: launcherEnv(), windowsHide: true, stdio: ["pipe", "pipe", "pipe", "ipc"] })
        : spawn(line, { cwd: o.cwd, env: o.env, shell: true, windowsHide: true, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      ended = "spawn-error";
      stderr = String(e);
      clearTimeout(hard);
      clearTimeout(idle);
      release();
      resolve({ started: false, exitCode: null, signal: null, ended, closed: false, treeStopped: false, stderr: stderr + note(), truncated, lines });
      return;
    }
    if (child.pid !== undefined) {
      // 부르는 쪽 콜백이 던져도 띄운 프로세스(출발대)를 버려 두지 않는다 — 아래 처리기를 다 단 뒤 멈춤 경로로 끊고 결과로 돌려준다.
      try {
        o.onSpawn?.(child.pid);
      } catch (e) {
        // 시작 신호보다 먼저 멈춘다 — 처리기는 같은 틱 안에 아래에서 달리고 이벤트는 그 뒤에 온다.
        // 그다음 무엇을 던졌든(null·글로 못 바꾸는 객체·던지는 getter 포함) 설명을 남긴다 — 설명이 실패해도 멈춤은 이미 걸렸다.
        stop("spawn-error");
        let why: string;
        try {
          why = String((e as { message?: unknown } | null | undefined)?.message ?? e);
        } catch {
          why = "(글로 바꿀 수 없는 값)";
        }
        stderr += `[orbit] onSpawn 콜백이 실패해 실행을 멈춘다: ${why}\n`;
      }
    }
    if (win && child.pid !== undefined) {
      // 출발대를 상자에 넣은 뒤에야 시작 신호(명령줄·두뇌 환경·셸)를 보낸다. 못 넣으면 상자를 버리고(→ 멈춤 확인 false) 그래도 돌린다.
      const go = (): void => {
        if (stopped || settled || !child.connected) return;
        const m: LaunchMessage = { line, env: o.env, shell: process.env.ComSpec ?? "cmd.exe" };
        child.send(m, (e) => {
          if (e === null || e === undefined) return;
          stderr += `[orbit] 시작 신호를 보내지 못했다: ${e.message}\n`;
          killTree(child, job);
        });
      };
      if (job === null) go();
      else
        void job.assign(child.pid).then((err) => {
          if (err !== null) {
            jobNote = `작업 개체에 넣지 못했다(${err})`;
            release();
          } else inJob = true;
          go();
        });
    }
    if (o.signal?.aborted === true) stop("cancelled");
    o.signal?.addEventListener("abort", onAbort);
    child.stdin?.on("error", () => {
      /* 자식이 stdin 을 다 읽기 전에 끝나도 부모가 죽지 않게 */
    });
    child.stdin?.end(o.stdin ?? "");
    child.stdout?.setEncoding("utf8").on("data", (d: string) => {
      bump();
      total += d.length;
      if (total > maxBytes) {
        truncated = true;
        stop("exit");
        return;
      }
      buf += d;
      let i: number;
      while ((i = buf.indexOf("\n")) !== -1) {
        const l = buf.slice(0, i).replace(/\r$/, "");
        buf = buf.slice(i + 1);
        if (l.trim() === "") continue;
        lines++;
        try {
          o.onLine(l);
        } catch {
          /* 파서 오류는 그 줄만 버린다 — 결과 판정은 최종 이벤트 유무로 한다 */
        }
      }
    });
    child.stderr?.setEncoding("utf8").on("data", (d: string) => {
      bump();
      if (stderr.length < 256 * 1024) stderr += d;
    });
    child.on("error", (e) => {
      stderr += String(e);
      if (ended === "exit") ended = "spawn-error";
      finish({ started: false, exitCode: null, signal: null });
    });
    child.on("close", (code, sig) => {
      closed = true;
      if (buf.trim() !== "") {
        lines++;
        try {
          o.onLine(buf.replace(/\r$/, ""));
        } catch {
          /* 위와 같음 */
        }
        buf = "";
      }
      clearTimeout(hard);
      clearTimeout(idle);
      // 출력 파이프가 닫혔어도 출력을 떼고 남은 자손이 있을 수 있다 — 찾아 끊고 확인한 뒤에 끝낸다.
      void descendantsStopped(child.pid, inJob ? job : null).then((ok) => {
        treeStopped = ok;
        finish({ started: true, exitCode: code, signal: sig });
      });
    });
  });
}

/** PATH 에서 실행 파일을 찾는다(없으면 null). 경로로 적은 실행 파일은 그 파일이 있는지만 본다(Windows `where` 는 절대 경로를 받지 못한다). */
export function which(cli: string, env: Record<string, string>): string | null {
  if (isAbsolute(cli) || /[\\/]/.test(cli)) return existsSync(cli) ? cli : null;
  const r = spawnSync(process.platform === "win32" ? "where" : "which", [cli], { env, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) return null;
  return (r.stdout ?? "").split(/\r?\n/).find((l) => l.trim() !== "")?.trim() ?? null;
}

/** `<cli> --version` 첫 줄(20초 제한). */
export function versionOf(cli: string, env: Record<string, string>): string | null {
  if (!BARE_COMMAND.test(cli) && !SAFE_ARG.test(cli)) return null;
  // Windows 는 셸로 부른다(.cmd 래퍼) — 공백 있는 경로는 큰따옴표로 감싼다(검사기가 따옴표 글자 자체는 막는다).
  const win = process.platform === "win32";
  const r = spawnSync(win && cli.includes(" ") ? `"${cli}"` : cli, ["--version"], { env, encoding: "utf8", shell: win, timeout: 20_000, windowsHide: true });
  if (r.status !== 0) return null;
  return (r.stdout ?? "").split(/\r?\n/).find((l) => l.trim() !== "")?.trim().slice(0, 120) ?? null;
}
