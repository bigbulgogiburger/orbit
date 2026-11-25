// 두뇌 자식 프로세스 실행 - 한 줄씩 JSON 을 읽는다(JSONL). 지시는 인자가 아니라 stdin·파일로 준다.
// 띄우는 길은 둘이다(launchOf): ① 셸 없이 argv 배열로(Windows 밖은 늘, Windows 는 실제 실행 파일이 .exe·.com 일 때) ② Windows 의 .cmd·.bat 래퍼는 cmd.exe 로.
// 셸로 띄울 때 명령줄은 안전 문자 화이트리스트(SAFE_ARG - ASCII)로만 만든다. 셸 없이 띄울 때는 해석할 셸이 없으니 한글 같은 낱자·공백도 받지만(DIRECT_ARG)
// 셸 메타문자·따옴표·제어 문자는 여전히 받지 않는다(.exe 가 받은 인자를 다시 셸에 넘기는 래퍼일 수 있다).
// 끝: 정상 종료 · 시간 초과 · 무활동 · 중단 - 끝낼 때는 프로세스 트리까지 끊고, close 를 받았는지로 "멈춤 확인"을 가린다.
// Windows 는 두뇌를 작업 개체(winjob.ts) 상자에 넣고 띄운다 - 출발대를 먼저 상자에 넣은 뒤에야 진짜 명령을 시작한다(두 길 모두).
import { AsyncLocalStorage } from "node:async_hooks";
import { type ChildProcess, execFile, spawn, spawnSync } from "node:child_process";
import { workSignal } from "../core/drain.ts";
import { existsSync, statSync } from "node:fs";
import { extname, isAbsolute, join } from "node:path";
import { childEnv } from "../runner/secrets.ts";
import { LAUNCHER_ARGS, type LaunchMessage, type WinJob, launcherEnv, openJob } from "./winjob.ts";

export const SAFE_ARG = /^[A-Za-z0-9_@+=:,./\\ -]{1,300}$/;
export const BARE_COMMAND = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/**
 * 셸 없이 띄울 때의 인자 - SAFE_ARG 글자 + 다른 글자의 낱자·숫자·결합 부호(한글 이름·폴더). 셸 메타문자(따옴표 % ^ & | < > ` $ ; ( ) ! 등)·제어 문자·NUL 은 없다.
 * 간격 수식 문자(U+02B0–02FF)·전각/반각 영역(U+FF00–FFEF)은 뺀다 - Windows 의 ANSI '최적 맞춤' 변환이 ʺ·＂ 같은 글자를 " 로 바꿔 인자를 쪼갤 수 있다(WorstFit).
 * 같은 까닭으로 결합 부호 블록(U+0300–036F·1AB0–1AFF·1DC0–1DFF·20D0–20FF·FE20–FE2F - 예: U+030E→" · U+0302→^ · U+0300→`)과
 * 흡착음 글자 U+01C0–01C3(ǀ→| · ǃ→!)도 뺀다(1252 최적 맞춤 표). 한글·한자·가나·키릴·그리스 글자와 인도계 글자의 모음 부호는 그대로 받는다.
 * 두 갈래는 겹치지 않게 한다(둘째 갈래는 ASCII 를 뺀다) - 겹치면 실패하는 긴 경로에서 되돌림이 폭발해 멈춘다(2026-10-15 시험에서 실제로 멈췄다).
 */
export const DIRECT_ARG = /^(?:[A-Za-z0-9_@+=:,./\\ -]|(?![\u0000-\u007F\u01C0-\u01C3\u02B0-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F\uFF00-\uFFEF])[\p{L}\p{N}\p{M}]){1,300}$/u;
/** 셸 없이 띄우는 실행 파일 경로 - 인자 규칙에 괄호만 더한다(Program Files (x86)). 이 경로는 어떤 셸도 읽지 않는다. */
const DIRECT_EXE = /^(?:[A-Za-z0-9_@+=:,./\\ ()-]|(?![\u0000-\u007F\u01C0-\u01C3\u02B0-\u036F\u1AB0-\u1AFF\u1DC0-\u1DFF\u20D0-\u20FF\uFE20-\uFE2F\uFF00-\uFFEF])[\p{L}\p{N}\p{M}]){1,300}$/u;

function assertSafeCli(cli: string): void {
  if (!(BARE_COMMAND.test(cli) || (SAFE_ARG.test(cli) && /^([A-Za-z]:\\|\/)/.test(cli)))) throw new Error(`실행 파일 이름이 안전하지 않아요: ${cli}`);
}

export function assertSafeArgs(cli: string, args: readonly string[]): void {
  assertSafeCli(cli);
  for (const a of args) if (!SAFE_ARG.test(a) || a.endsWith("\\")) throw new Error(`안전하지 않은 인자: ${a.slice(0, 40)}`);
}

/** 셸 없이 띄울 명령 검사 - 실제로 띄울 실행 파일 경로(file)와 인자. */
export function assertDirectArgs(file: string, args: readonly string[]): void {
  if (!DIRECT_EXE.test(file)) throw new Error(`실행 파일 경로가 안전하지 않아요: ${file.slice(0, 80)}`);
  for (const a of args) if (!DIRECT_ARG.test(a) || a.endsWith("\\")) throw new Error(`안전하지 않은 인자: ${a.slice(0, 40)}`);
}

/** 띄우는 길 - direct: 셸 없이 file 을 argv 배열로 · shell: Windows cmd.exe 로(.cmd·.bat 래퍼). */
export type Launch = { mode: "direct"; file: string } | { mode: "shell" };

/** Windows 환경 변수는 이름의 대소문자를 가리지 않는다(Path·PATH). */
const envGet = (env: Record<string, string>, name: string): string | undefined => Object.entries(env).find(([k]) => k.toUpperCase() === name)?.[1];

/**
 * Windows 에서 cmd 처럼 PATH 순서 → PATHEXT 순서로 실행 파일을 찾는다. 현재 폴더(작업공간)는 보지 않는다 - 두뇌가 작업공간에 심은 실행 파일을 고르지 않게.
 * 상대 경로로 적힌 PATH 칸도 건너뛴다. 못 찾으면 null.
 */
export function resolveOnPath(cli: string, env: Record<string, string>): string | null {
  const dirs = (envGet(env, "PATH") ?? "").split(";").map((d) => d.trim().replace(/^"(.*)"$/, "$1")).filter((d) => d !== "" && isAbsolute(d));
  const exts = (envGet(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";").map((e) => e.trim().toLowerCase()).filter((e) => /^\.[a-z0-9]{1,8}$/.test(e));
  const names = exts.includes(extname(cli).toLowerCase()) ? [cli] : exts.map((e) => `${cli}${e}`);
  for (const d of dirs)
    for (const n of names) {
      const p = join(d, n);
      try {
        if (statSync(p).isFile()) return p;
      } catch {
        /* 없다 - 다음 */
      }
    }
  return null;
}

/**
 * 어떻게 띄울지 고른다. Windows 밖은 늘 셸 없이(execve - 이름은 env.PATH 로 찾는다).
 * Windows 는 실제 실행 파일이 .exe·.com 이면 셸 없이 그 절대 경로로, .cmd·.bat·못 찾음·그 밖이면 지금처럼 cmd.exe 로(이름 그대로).
 * 찾은 경로가 셸 없는 경로 규칙을 못 넘으면(예: % & 가 든 폴더) cmd.exe 길로 둔다 - 그 길의 안전 문자 검사를 다시 거친다.
 */
export function launchOf(cli: string, env: Record<string, string>, platform: NodeJS.Platform = process.platform): Launch {
  if (platform !== "win32") return { mode: "direct", file: cli };
  const path = isAbsolute(cli) ? cli : BARE_COMMAND.test(cli) ? resolveOnPath(cli, env) : null;
  if (path === null || !/\.(exe|com)$/i.test(path) || !DIRECT_EXE.test(path)) return { mode: "shell" };
  return { mode: "direct", file: path };
}

/** Windows cmd.exe 명령줄 낱말 - 공백이 있으면 큰따옴표로 감싼다(검사기가 따옴표 글자 자체는 막는다). */
const quote = (a: string): string => (a.includes(" ") ? `"${a}"` : a);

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
  /** 수집된 stdout 원문(줄바꿈·빈 줄 포함). 저장·표시할 때의 가림은 부르는 쪽 몫이다. */
  onOutput?: (text: string) => void;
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
  /** close 이벤트를 받았다(자식 출력 파이프가 닫힘), 또는 시작 전에 취소됐다 - 끊은 뒤에도 못 받으면 멈춤 확인 못 함. */
  closed: boolean;
  /** 뿌리 프로세스가 끝난 뒤 남은 자손(출력을 떼고 뒤에 남은 것)까지 없음을 확인했다. 확인 못 하면 false(Windows 는 작업 개체를 못 만들어도 false). */
  treeStopped: boolean;
  stderr: string;
  /** stderr 수집 끝 경계. Orbit 의 설명은 경계 가림 뒤에 붙이도록 따로 준다. */
  stderrTailTruncated: boolean;
  stderrNotes: string;
  /** stderr 수집·표시 상한 기준의 잘림. 원문이 64Ki 이상이면 거부 증거로 쓰지 않는다. stdout 과 별개다. */
  stderrTruncated: boolean;
  truncated: boolean;
  lines: number;
};

const KILL_GRACE_MS = 3000;

/**
 * 뿌리가 끝난 뒤 남은 자손을 끊고, 정말 없는지 확인한다. 확인하지 못하면 false(→ 공급자 멈춤 "unknown" → HOLD).
 * POSIX 는 프로세스 그룹(detached 로 띄움)으로, Windows 는 작업 개체 상자 안 프로세스 수로 본다 - 상자가 없으면 확인할 길이 없어 false.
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
 * 트리를 끊는다. Windows 는 상자를 통째로 끝내고, 상자가 없거나 실패하면(아직 살아 있을 때만 - pid 재사용 방지) taskkill 로 부모 사슬을 끊는다.
 * 보조 프로세스(taskkill)에는 Orbit 부모 환경이 아니라 허용 목록 환경만 준다(토큰·모델 키가 새지 않게).
 * 끊기(상자 끝내기·taskkill)가 끝나면 풀린다 - 동기로 기다리지 않는다(spawnSync 면 taskkill 이 도는 동안 데몬 스레드 전체가 멈췄다, #59).
 * 부르는 쪽은 유예가 지나도 이것이 풀린 뒤에 돌려준다 - 살아 있는 자식보다 장소 정리가 먼저 돌지 않게(#59 r2).
 */
export function killTree(child: ChildProcess, job?: WinJob | null): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return Promise.resolve();
  if (process.platform === "win32") {
    const taskkill = (): Promise<void> => {
      if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
      const exe = join(process.env.SystemRoot ?? process.env.windir ?? "C:\\Windows", "System32", "taskkill.exe");
      return new Promise((done) => {
        const k = spawn(exe, ["/pid", String(pid), "/T", "/F"], { windowsHide: true, env: childEnv(process.env), timeout: 5000, stdio: "ignore" });
        k.on("error", () => done());
        k.on("close", () => done());
      });
    };
    if (job === null || job === undefined) return taskkill();
    return job.kill().then((ok) => (ok ? undefined : taskkill()));
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
  return Promise.resolve();
}

/**
 * 실행 장소 감싸개(ORB-33) - runBrain 이 두뇌의 location(docker·ssh)에 맞춰 이 범위 안에서 띄우는 명령을 바꿔 끼운다(두뇌 어댑터는 모른다).
 * 바꾼 명령도 안전 문자 검사를 다시 거친다.
 */
export type CommandWrap = (c: { cli: string; args: string[]; cwd: string }) => { cli: string; args: string[]; cwd: string };
export const commandWrapScope = new AsyncLocalStorage<CommandWrap>();

/** 이번 실행이 실행 장소 감싸개(docker·ssh) 안인가 - 그때는 인자가 그 장소로 넘어가므로 늘 안전 문자(ASCII) 규칙이다. */
export const insideCommandWrap = (): boolean => commandWrapScope.getStore() !== undefined;

/** 띄울 명령 - 셸 없이(file·args) 또는 cmd.exe 명령줄(line). */
type Planned = { mode: "direct"; file: string; args: string[] } | { mode: "shell"; line: string };

export function runStream(o: StreamOptions): Promise<StreamResult> {
  o = { ...o, signal: workSignal(o.signal) };
  const cancelled: StreamResult = { started: false, exitCode: null, signal: null, ended: "cancelled", closed: true, treeStopped: true, stderr: "종료 신호로 시작하지 않았어요", stderrTailTruncated: false, stderrNotes: "종료 신호로 시작하지 않았어요", stderrTruncated: false, truncated: false, lines: 0 };
  if (o.signal?.aborted) return Promise.resolve(cancelled);
  assertSafeCli(o.cli);
  const wrap = commandWrapScope.getStore();
  if (wrap !== undefined) {
    assertSafeArgs(o.cli, o.args);
    const w = wrap({ cli: o.cli, args: [...o.args], cwd: o.cwd });
    assertSafeArgs(w.cli, w.args);
    o = { ...o, cli: w.cli, args: w.args, cwd: w.cwd };
  }
  const launch = launchOf(o.cli, o.env);
  let plan: Planned;
  if (launch.mode === "direct") {
    assertDirectArgs(launch.file, o.args);
    plan = { mode: "direct", file: launch.file, args: [...o.args] };
  } else {
    assertSafeArgs(o.cli, o.args);
    plan = { mode: "shell", line: [o.cli, ...o.args].map(quote).join(" ") };
  }
  if (process.platform !== "win32") return runChild(o, plan, null, "");
  // Windows: 상자부터 만든다(PowerShell 시작 + 컴파일 1~3초). 못 만들어도 두뇌는 돌리지만 멈춤 확인은 false 다(→ HOLD).
  return openJob({ shell: o.jobShell }).then(async (j) => {
    if (o.signal?.aborted) {
      if (!("error" in j)) await j.close();
      return cancelled;
    }
    return "error" in j ? runChild(o, plan, null, `작업 개체를 만들지 못했어요(${j.error})`) : runChild(o, plan, j, "");
  });
}

function runChild(o: StreamOptions, plan: Planned, box: WinJob | null, boxProblem: string): Promise<StreamResult> {
  const win = process.platform === "win32";
  const maxBytes = o.maxBytes ?? 32 * 1024 * 1024;
  return new Promise((resolve) => {
    let ended: StreamResult["ended"] = "exit";
    let stderr = "";
    let stderrNotes = "";
    let stderrCut = false;
    let buf = "";
    let total = 0;
    let truncated = false;
    let lines = 0;
    let settled = false;
    let closed = false;
    let stopped = false;
    let treeStopped = false;
    let job = box;
    let inJob = false; // 출발대가 상자에 들어갔는가 - 들기 전의 상자를 끊으면 빈 상자만 끊기고 출발대가 남는다
    let jobNote = boxProblem;
    let child: ChildProcess;
    const note = (): string => (jobNote === "" ? "" : `\n[orbit] ${jobNote} - 자손 프로세스가 멈췄는지 확인할 수 없어요\n`);
    /** 상자를 닫는다(보조 프로세스가 끝나며 상자에 남은 것도 끝난다). */
    const release = (): void => {
      job?.close();
      job = null;
    };
    const flush = (final: boolean): void => {
      const end = final ? buf.length : buf.lastIndexOf("\n") + 1;
      const text = buf.slice(0, end);
      buf = buf.slice(end);
      for (const line of text.split("\n")) {
        const l = line.replace(/\r$/, "");
        if (l.trim() === "") continue;
        lines++;
        try { o.onLine(l); } catch { /* 파서 오류는 그 줄만 버린다 */ }
      }
    };
    // 해석·증거 판정에는 원문만. 잘린 위치는 내보낼 때 경계 조각을 가리는 데 쓴다.
    const diagnostic = () => ({
      // 앞쪽 보존 제한은 출구로 미룬다. 양쪽이 잘리면 남은 가운데 조각만으로 비밀을 알아볼 수 없다.
      stderr: stderr + stderrNotes + note(),
      stderrTailTruncated: stderrCut,
      stderrNotes: stderrNotes + note(),
      stderrTruncated: stderrCut || (stderr + stderrNotes + note()).length >= 64 * 1024,
    });
    const finish = (r: Omit<StreamResult, "stderr" | "stderrTruncated" | "stderrTailTruncated" | "stderrNotes" | "truncated" | "lines" | "ended" | "closed" | "treeStopped">): void => {
      if (settled) return;
      settled = true;
      clearTimeout(hard);
      clearTimeout(idle);
      clearTimeout(grace);
      o.signal?.removeEventListener("abort", onAbort);
      release();
      resolve({ ...r, ended, closed, treeStopped, ...diagnostic(), truncated, lines });
    };
    let grace: NodeJS.Timeout | undefined;
    const stop = (why: StreamResult["ended"]): void => {
      if (settled || closed || ended !== "exit") return;
      stopped = true;
      ended = why;
      const killed = killTree(child, inJob ? job : null);
      grace = setTimeout(() => {
        void killed.then(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish({ started: true, exitCode: null, signal: "SIGKILL" });
        });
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
      // Windows 는 출발대(node)를 먼저 띄운다 - 출발대는 시작 신호를 받기 전에는 아무것도 띄우지 않는다.
      // 그 밖은 셸 없이 바로(detached - 프로세스 그룹으로 자손까지 끊고 확인한다).
      child = win
        ? spawn(process.execPath, [...LAUNCHER_ARGS], { cwd: o.cwd, env: launcherEnv(), windowsHide: true, stdio: ["pipe", "pipe", "pipe", "ipc"] })
        : plan.mode === "direct"
          ? spawn(plan.file, plan.args, { cwd: o.cwd, env: o.env, shell: false, windowsHide: true, detached: true, stdio: ["pipe", "pipe", "pipe"] })
          : spawn(plan.line, { cwd: o.cwd, env: o.env, shell: true, windowsHide: true, detached: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      ended = "spawn-error";
      stderrNotes = String(e);
      clearTimeout(hard);
      clearTimeout(idle);
      release();
      resolve({ started: false, exitCode: null, signal: null, ended, closed: false, treeStopped: false, ...diagnostic(), truncated, lines });
      return;
    }
    if (child.pid !== undefined) {
      // 부르는 쪽 콜백이 던져도 띄운 프로세스(출발대)를 버려 두지 않는다 - 아래 처리기를 다 단 뒤 멈춤 경로로 끊고 결과로 돌려준다.
      try {
        o.onSpawn?.(child.pid);
      } catch (e) {
        // 시작 신호보다 먼저 멈춘다 - 처리기는 같은 틱 안에 아래에서 달리고 이벤트는 그 뒤에 온다.
        // 그다음 무엇을 던졌든(null·글로 못 바꾸는 객체·던지는 getter 포함) 설명을 남긴다 - 설명이 실패해도 멈춤은 이미 걸렸다.
        stop("spawn-error");
        let why: string;
        try {
          why = String((e as { message?: unknown } | null | undefined)?.message ?? e);
        } catch {
          why = "(글로 바꿀 수 없는 값)";
        }
        stderrNotes += `[orbit] onSpawn 콜백이 실패해 실행을 멈춰요: ${why}\n`;
      }
    }
    if (win && child.pid !== undefined) {
      // 출발대를 상자에 넣은 뒤에야 시작 신호(셸 없는 실행 파일·인자 또는 명령줄·셸, 그리고 두뇌 환경)를 보낸다. 못 넣으면 상자를 버리고(→ 멈춤 확인 false) 그래도 돌린다.
      const go = (): void => {
        if (stopped || settled || !child.connected) return;
        const m: LaunchMessage = plan.mode === "direct" ? { file: plan.file, args: plan.args, env: o.env } : { line: plan.line, env: o.env, shell: process.env.ComSpec ?? "cmd.exe" };
        child.send(m, (e) => {
          if (e === null || e === undefined) return;
          stderrNotes += `[orbit] 시작 신호를 보내지 못했어요: ${e.message}\n`;
          void killTree(child, job);
        });
      };
      if (job === null) go();
      else
        void job.assign(child.pid).then((err) => {
          if (err !== null) {
            jobNote = `작업 개체에 넣지 못했어요(${err})`;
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
      o.onOutput?.(d);
      flush(false);
    });
    child.stderr?.setEncoding("utf8").on("data", (d: string) => {
      bump();
      if (stderr.length < 256 * 1024) stderr += d;
      else stderrCut = true;
    });
    child.on("error", (e) => {
      stderrNotes += String(e);
      if (ended === "exit") ended = "spawn-error";
      finish({ started: false, exitCode: null, signal: null });
    });
    child.on("close", (code, sig) => {
      closed = true;
      flush(true);
      clearTimeout(hard);
      clearTimeout(idle);
      // 출력 파이프가 닫혔어도 출력을 떼고 남은 자손이 있을 수 있다 - 찾아 끊고 확인한 뒤에 끝낸다.
      void descendantsStopped(child.pid, inJob ? job : null).then((ok) => {
        treeStopped = ok;
        finish({ started: true, exitCode: code, signal: sig });
      });
    });
  });
}

/**
 * PATH 에서 실행 파일을 찾는다(없으면 null). 경로로 적은 실행 파일은 그 파일이 있는지만 본다(Windows `where` 는 절대 경로를 받지 못한다).
 * Windows 는 띄우는 길(launchOf·cmd)과 같은 규칙(resolveOnPath - PATH 순서 → PATHEXT 순서, 현재 폴더 제외)으로 찾는다. `where` 는 현재 폴더를 먼저 보고
 * 확장자 없는 파일(npm 의 sh 래퍼)을 .cmd 보다 먼저 내놓아, 읽기 전용 증명의 지문이 실제로 띄우는 파일이 아닌 옆 파일에 묶였다.
 */
export function which(cli: string, env: Record<string, string>): string | null {
  workSignal()?.throwIfAborted();
  if (isAbsolute(cli) || /[\\/]/.test(cli)) return existsSync(cli) ? cli : null;
  if (process.platform === "win32") return BARE_COMMAND.test(cli) ? resolveOnPath(cli, env) : null;
  const r = spawnSync("which", [cli], { env, encoding: "utf8", windowsHide: true });
  if (r.status !== 0) return null;
  return (r.stdout ?? "").split(/\r?\n/).find((l) => l.trim() !== "")?.trim() ?? null;
}

/** `<cli> --version` 첫 줄(20초 제한). */
export function versionOf(cli: string, env: Record<string, string>): string | null {
  workSignal()?.throwIfAborted();
  if (!BARE_COMMAND.test(cli) && !SAFE_ARG.test(cli)) return null;
  // 두뇌를 띄우는 길과 같은 길로 부른다 - .exe 는 셸 없이, Windows 의 .cmd 래퍼는 셸로(공백 있는 경로는 큰따옴표로 감싼다 - 검사기가 따옴표 글자 자체는 막는다).
  const launch = launchOf(cli, env);
  const r =
    launch.mode === "direct"
      ? spawnSync(launch.file, ["--version"], { env, encoding: "utf8", timeout: 20_000, windowsHide: true })
      : spawnSync(quote(cli), ["--version"], { env, encoding: "utf8", shell: true, timeout: 20_000, windowsHide: true });
  if (r.status !== 0) return null;
  return firstLine(r.stdout ?? "");
}

const firstLine = (out: string, mask: (s: string) => string = (s) => s): string | null => {
  if (!out.split(/\r?\n/).some((l) => l.trim() !== "")) return null;
  const line = mask(out).split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  return mask(line.trim()).slice(0, 120);
};

/** versionOf 와 같은 길·같은 규칙이지만 이벤트 루프를 막지 않는다 - 웹 요청 안에서 지문을 잴 때(#42 Codex r1: 동기 --version 이 서버 전체를 멈췄다). */
export function versionOfAsync(cli: string, env: Record<string, string>, mask: (s: string) => string = (s) => s): Promise<string | null> {
  const signal = workSignal();
  signal?.throwIfAborted();
  if (!BARE_COMMAND.test(cli) && !SAFE_ARG.test(cli)) return Promise.resolve(null);
  const launch = launchOf(cli, env);
  const [file, shell] = launch.mode === "direct" ? [launch.file, false] : [quote(cli), true];
  return new Promise((res) => {
    execFile(file, ["--version"], { env, signal, encoding: "utf8", shell, timeout: 20_000, windowsHide: true }, (err, stdout) => res(err === null ? firstLine(stdout, mask) : null));
  });
}
