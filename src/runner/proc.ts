// 셸 명령 실행 — 제한 시간·출력 상한·프로세스 트리 종료. 검사 러너(check.ts)와 AI 리뷰(review.ts)가 같이 쓴다.
// runArgv 는 셸 없이 실행 파일 + 인자 배열로 띄운다(실행 장소 docker·ssh — 정책 명령을 이 PC 셸이 해석하지 않게, ORB-33).
import { type ChildProcess, spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { LAUNCHER_ARGS, type LaunchMessage, launcherEnv, openJob, type WinJob } from "../brains/winjob.ts";
import { childEnv } from "./secrets.ts";
import { workSignal } from "../core/drain.ts";

/** note: 프로세스 상자(Windows 작업 개체) 알림 — 상자를 못 만들었거나 남은 프로세스를 끝냈는지 확인하지 못했을 때만. */
export type CommandResult = { started: boolean; exitCode: number | "unknown"; stdout: string; stderr: string; timedOut: boolean; truncated: boolean; note?: string };
/** jobShell: 시험용 — Windows 작업 개체 보조 프로세스 실행 파일(기본 System32 의 powershell.exe). openBox: 시험용 — 상자 만들기를 바꿔 끼운다(기본 openJob). beforeLaunch: 준비 뒤 명령 실행 직전 재확인(던지면 중단·정리). */
export type CommandOptions = { jobShell?: string; openBox?: typeof openJob; beforeLaunch?: () => void; onStart?: () => void };

export const DEFAULT_MAX_OUTPUT = 16 * 1024 * 1024;
/** 제한 시간이 지나 프로세스 트리를 끊은 뒤, close 를 기다려 주는 시간. */
export const KILL_GRACE_MS = 2000;
/** taskkill 자체가 멈춰도 그 보조를 끝내는 상한 — 유예 타이머는 그 전에 이미 걸려 있다. */
const TASKKILL_TIMEOUT_MS = 5000;
/** 끊기가 끝난 뒤 자식의 exit 알림을 더 기다려 주는 시간 — 알림이 끊기 보조의 끝보다 조금 늦게 와도 "못 끊음"으로 보지 않게. */
const EXIT_CONFIRM_MS = 1000;
/** runArgv 가 시간 초과로 끊었는데 자식(docker·ssh 클라이언트 등)이 끝났음을 확인하지 못했을 때의 note(#59 r3). */
export const UNCONFIRMED_KILL_NOTE = "시간 초과로 끊었지만 프로세스가 끝났는지 확인하지 못했어요(끊기 보조가 실패했거나 상한에 걸렸어요)";

/**
 * 트리를 끊는다 — 끊는 보조(taskkill)가 끝나면(상한 5초) 풀린다. 종료 보조 프로세스도 부모 환경(토큰·키)을 물려받지 않게 거른 환경으로 띄운다.
 * 동기로 기다리지 않는다 — spawnSync 로 부르면 taskkill 이 도는 동안 이 스레드(데몬이면 다른 요청·SSE·하트비트 전체)가 멈췄다(#59, 이 PC 0.6~0.8초).
 * 부르는 쪽은 유예가 지나도 이것이 풀린 뒤에 돌려준다 — 아직 살아 있는 자식(docker 클라이언트 등)보다 장소 정리가 먼저 돌지 않게(#59 r2).
 */
export function killTree(child: ChildProcess, onResult?: (confirmed: boolean) => void): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) { onResult?.(true); return Promise.resolve(); }
  if (process.platform === "win32")
    return new Promise((done) => {
      let settled = false;
      const finish = (confirmed: boolean): void => { if (settled) return; settled = true; onResult?.(confirmed); done(); };
      const k = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, env: childEnv(process.env), timeout: TASKKILL_TIMEOUT_MS, stdio: "ignore" });
      k.on("error", () => finish(false));
      k.on("close", (code) => finish(code === 0));
    });
  try {
    process.kill(-pid, "SIGKILL");
    onResult?.(true);
  } catch {
    // 그룹 종료를 확인하지 못했으면 루트만 끊어도 트리 종료라고 부르지 않는다.
    try { child.kill("SIGKILL"); } catch { /* 이미 끝났을 수 있다 */ }
    onResult?.(false);
  }
  return Promise.resolve();
}

/**
 * 정책의 명령을 셸로 실행한다(npm 이 Windows 에서 .cmd 라서). 명령은 head 가 아니라 base·고정본 정책에서만 온다.
 * 제한 시간이 지나면 프로세스 트리를 끊는다.
 * Windows 는 명령을 프로세스 상자(작업 개체, brains/winjob.ts)에 넣고 돌린다(ORB-48): Orbit 이 강제로 끝나도(데몬 taskkill·orbit down 의 강제 종료)
 * 상자가 닫혀 검사 명령과 그 손주까지 끝나고, 명령이 끝나면 남긴 백그라운드 프로세스도 상자째 끝낸다(상자 안 것만 — PID 재사용 걱정이 없다).
 * 상자를 못 만들면 상자 없이 돌리고 note 로 알린다(검사 증거·판정은 바뀌지 않는다). 그 밖(POSIX)은 프로세스 그룹으로 시간 초과 때만 끊는다.
 * 명령이 끝난 뒤 상자가 비었음을 확인하지 못하면(보조가 도중에 죽었거나 답하지 않음 — 그때 상자 안 명령은 종료 코드 0 으로 끝난다)
 * 종료 코드를 믿지 않고 unknown 으로 돌려준다(fail-closed). 남았을지 모를 프로세스는 보조를 끝내 상자째 끝낸다.
 */
export async function runCommand(cmd: string, cwd: string, env: Record<string, string>, timeoutSec: number, maxBytes: number, o: CommandOptions = {}): Promise<CommandResult> {
  workSignal()?.throwIfAborted();
  if (process.platform !== "win32") return runShell(cmd, cwd, env, timeoutSec, maxBytes, null, o);
  const box = await (o.openBox ?? openJob)({ shell: o.jobShell });
  if ("error" in box) {
    const r = await runShell(cmd, cwd, env, timeoutSec, maxBytes, null, o);
    return { ...r, note: `작업 개체를 만들지 못했어요(${box.error}) - Orbit 이 강제로 끝나면 이 명령의 자식 프로세스가 남을 수 있어요` };
  }
  try {
    const r = await runShell(cmd, cwd, env, timeoutSec, maxBytes, box, o);
    if (await box.settle()) return r;
    await box.abandon();
    return { ...r, exitCode: "unknown", note: "명령이 끝난 뒤 작업 개체가 비었음을 확인하지 못했어요(보조 프로세스가 답하지 않거나 도중에 끝났어요) - 종료 코드를 믿지 않아요. 보조를 끝내 상자째 정리했어요" };
  } finally {
    await box.close();
  }
}

function runShell(cmd: string, cwd: string, env: Record<string, string>, timeoutSec: number, maxBytes: number, job: WinJob | null, { beforeLaunch, onStart }: CommandOptions): Promise<CommandResult> {
  const signal = workSignal();
  signal?.throwIfAborted();
  beforeLaunch?.();
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let truncated = false;
    let settled = false;
    let note: string | undefined;
    let blocked: { error: unknown } | undefined;
    let off = (): void => {};
    const finish = (r: Omit<CommandResult, "truncated">): void => {
      if (settled) return;
      settled = true;
      off();
      if (blocked !== undefined) reject(blocked.error);
      else resolve({ ...r, truncated, ...(note === undefined ? {} : { note }) });
    };
    // 상자가 있으면 출발대(node)를 먼저 띄워 상자에 넣은 뒤에야 셸 명령을 시작시킨다 — 상자에 들기 전에 손주를 만들 틈이 없다(두뇌와 같은 길, stream.ts).
    // 출발대 자신은 최소 환경만 받고, 거른 env 는 시작 메시지로만 간다. 종료 코드는 출발대가 그대로 돌려준다.
    const child =
      job === null
        ? spawn(cmd, { cwd, env, shell: true, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] })
        : spawn(process.execPath, [...LAUNCHER_ARGS], { cwd, env: launcherEnv(), windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    let inJob = false;
    if (job !== null && child.pid !== undefined) {
      void job.assign(child.pid).then((err) => {
        if (err === null) inJob = true;
        else note = `작업 개체에 넣지 못했어요(${err}) - Orbit 이 강제로 끝나면 이 명령의 자식 프로세스가 남을 수 있어요`;
        if (settled || timedOut || !child.connected) return;
        // 상자에 넣는 비동기 준비 중에도 조건이 바뀔 수 있다. 출발대에 실제 명령을 보내기 직전에 다시 묻는다.
        try { beforeLaunch?.(); }
        catch (e) { blocked = { error: e }; stop(); return; }
        const m: LaunchMessage = { line: cmd, env, shell: process.env.ComSpec ?? "cmd.exe", reportStarted: onStart !== undefined };
        child.send(m, (e) => {
          if (e === null || e === undefined) return;
          stderr += `[orbit] 시작 신호를 보내지 못했어요: ${e.message}\n`;
          void killTree(child);
        });
      });
    }
    let grace: NodeJS.Timeout | undefined;
    const stop = (): void => {
      if (settled || timedOut) return;
      timedOut = true;
      // 부모는 이미 끝났는데 남은 자식이 파이프를 쥐고 있으면 close 가 오지 않는다 — 짧은 유예 뒤 파이프를 끊고 돌려준다.
      // 유예를 먼저 건다: taskkill 을 띄우는 순간이 오래 걸려도(부하·멈춤) 유예가 늦게 시작되지 않게(Codex ORB-27 r14).
      // 유예가 지나도 끊기(상자·taskkill)가 끝난 뒤에 돌려준다(#59 r2).
      let killed: Promise<void> = Promise.resolve();
      grace = setTimeout(() => {
        void killed.then(() => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish({ started: true, exitCode: "unknown", stdout, stderr, timedOut: true });
        });
      }, KILL_GRACE_MS);
      killed = job !== null && inJob ? job.kill().then((ok) => (ok ? undefined : killTree(child))) : killTree(child);
    };
    const timer = setTimeout(stop, timeoutSec * 1000);
    if (onStart) {
      const started = (): void => {
        if (settled || timedOut) return;
        try { onStart(); } catch (e) { blocked = { error: e }; stop(); }
      };
      if (job === null) child.once("spawn", started);
      else child.once("message", (m) => { if (m === "started") started(); });
    }
    signal?.addEventListener("abort", stop, { once: true });
    off = () => signal?.removeEventListener("abort", stop);
    if (signal?.aborted) stop();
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
export type ArgvOptions = { cwd: string; env: Record<string, string>; timeoutSec: number; maxBytes: number; input?: Buffer | string;
  /** Accepts each stdout chunk, including bytes beyond the capture limit. */
  onStdout?: (chunk: Buffer) => void;
};
/** bytes = stdout 원래 바이트(같은 상한) — 패치처럼 글자로 바꾸면 깨지는 출력을 받을 때. */
export type ArgvResult = CommandResult & { bytes: Buffer };

/**
 * 셸 없이 실행 파일 + 인자 배열로 띄운다 — 인자는 이 PC 셸을 거치지 않고 그대로 간다(컨테이너 안 `sh -c <정책 명령>` 처럼).
 * 실행 파일은 resolveExecutable 로 PATH 에서만 찾는다. 시간 초과·출력 상한·프로세스 트리 끊기는 runCommand 와 같고,
 * 환경은 부르는 쪽이 childEnv 로 거른 것을 그대로 쓴다(토큰을 넘기지 않는다). stdin 은 닫는다.
 */
export function runArgv(cli: string, args: readonly string[], o: ArgvOptions): Promise<ArgvResult> {
  const signal = workSignal();
  signal?.throwIfAborted();
  return new Promise((resolve) => {
    const exe = resolveExecutable(cli, o.env);
    if (exe === null) {
      resolve({ started: false, exitCode: "unknown", stdout: "", stderr: `실행 파일을 PATH 에서 찾지 못했어요(셸 없이 띄울 수 있는 것만): ${cli}`, timedOut: false, truncated: false, bytes: Buffer.alloc(0) });
      return;
    }
    const out: Buffer[] = [];
    let outLen = 0;
    let stderr = "";
    let timedOut = false;
    let truncated = false;
    let settled = false;
    let off = (): void => {};
    const finish = (r: Omit<CommandResult, "truncated" | "stdout">): void => {
      if (settled) return;
      settled = true;
      off();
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
    let exited = false;
    const exitedSoon = (): Promise<boolean> =>
      exited
        ? Promise.resolve(true)
        : new Promise((done) => {
            const t = setTimeout(() => done(false), EXIT_CONFIRM_MS);
            child.once("exit", () => {
              clearTimeout(t);
              done(true);
            });
          });
    let grace: NodeJS.Timeout | undefined;
    const stop = (): void => {
      if (settled || timedOut) return;
      timedOut = true;
      // 유예를 먼저 건다 — taskkill 을 띄우는 순간이 오래 걸려도 유예가 늦게 시작되지 않게. 유예가 지나도 taskkill 이 끝난 뒤에 돌려준다 —
      // 살아 있는 docker 클라이언트보다 컨테이너 정리(after)가 먼저 돌면 뒤늦게 생긴 컨테이너를 놓친다(#59 r2).
      // 끊기 보조가 실패·상한으로 끝나 자식이 아직 살아 있을 수 있으면 note 로 알린다 — 부르는 쪽이 정리를 믿지 않게(#59 r3).
      let killed: Promise<void> = Promise.resolve();
      grace = setTimeout(() => {
        void killed.then(exitedSoon).then((ok) => {
          child.stdout?.destroy();
          child.stderr?.destroy();
          finish({ started: true, exitCode: "unknown", stderr, timedOut: true, ...(ok ? {} : { note: UNCONFIRMED_KILL_NOTE }) });
        });
      }, KILL_GRACE_MS);
      killed = killTree(child);
    };
    const timer = setTimeout(stop, o.timeoutSec * 1000);
    signal?.addEventListener("abort", stop, { once: true });
    off = () => signal?.removeEventListener("abort", stop);
    if (signal?.aborted) stop();
    child.stdout?.on("data", (d: Buffer) => {
      if (!timedOut) o.onStdout?.(d);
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
    child.on("exit", () => {
      exited = true;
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
