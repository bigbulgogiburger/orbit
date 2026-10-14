// 셸 명령 실행 — 제한 시간·출력 상한·프로세스 트리 종료. 검사 러너(check.ts)와 AI 리뷰(review.ts)가 같이 쓴다.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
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
