// 인증 상태만 읽는다. 원문·이메일·조직·계정 번호는 반환하거나 기록하지 않는다.
import { tmpdir } from "node:os";
import { brainEnv } from "./env.ts";
import { runStream } from "./stream.ts";
import type { BrainProbe, BrainProfile } from "./types.ts";

type Login = NonNullable<BrainProbe["login"]>;

/**
 * 로그인 확인의 상한(#377). 바쁜 PC 에서 `claude auth status` 1.9~5.5초 · `codex login status` 2.1~3.4초를 쟀다(2026-11-23).
 * 예전 3초 상한은 로그인된 CLI 를 '확인하지 못했어요'로 만들었다. 다시 해 보기 대신 넉넉한 한 번(실행 타이머의 상한 -
 * Windows 작업 개체 준비·정리 시간은 이 밖이라 전체 기다림은 조금 더 길 수 있다).
 */
export const LOGIN_LIMITS = { timeoutSec: 10 };

/** slow = 상한 안에 답하지 않았다. 모름은 그대로 모름(주의)이고, 안내 글만 다르게 고른다. */
export async function loginCheck(p: BrainProfile, parent: NodeJS.ProcessEnv): Promise<{ login: Login; slow: boolean }> {
  const unknown = { login: { status: "unknown", authMethod: null }, slow: false } as const;
  if (p.kind !== "claude-code" && p.kind !== "codex") return unknown;
  let stdout = "";
  try {
    const r = await runStream({ cli: p.cli ?? (p.kind === "codex" ? "codex" : "claude"), args: p.kind === "codex" ? ["login", "status"] : ["auth", "status"], cwd: tmpdir(), env: brainEnv(parent, { ...p, envAllow: [], auth: { mode: "cli-login" } }), stdin: "", timeoutSec: LOGIN_LIMITS.timeoutSec, inactivitySec: LOGIN_LIMITS.timeoutSec, maxBytes: 32_768, onLine: () => {}, onOutput: (s) => { stdout += s; } });
    if (!r.started || r.truncated || r.stderrTruncated) return unknown;
    if (r.ended === "timeout" || r.ended === "inactivity") return { ...unknown, slow: true };
    if (r.ended !== "exit") return unknown;
    if (p.kind === "claude-code") {
      const v: unknown = JSON.parse(stdout);
      if (typeof v !== "object" || v === null || Array.isArray(v)) return unknown;
      const row = v as Record<string, unknown>;
      if (row.loggedIn === false) return { login: { status: "logged-out", authMethod: null }, slow: false };
      if (r.exitCode !== 0 || row.loggedIn !== true || !["claude.ai", "api_key", "api-key", "apiKey", "oauth"].includes(String(row.authMethod))) return unknown;
      return { login: { status: "logged-in", authMethod: row.authMethod === "claude.ai" || row.authMethod === "oauth" ? "claude.ai" : "api-key" }, slow: false };
    }
    const text = `${stdout}\n${r.stderr}`.trim();
    if (r.exitCode === 0 && text === "Logged in using ChatGPT") return { login: { status: "logged-in", authMethod: "chatgpt" }, slow: false };
    if (r.exitCode !== 0 && text === "Not logged in") return { login: { status: "logged-out", authMethod: null }, slow: false };
    return unknown;
  } catch { return unknown; }
}

export async function loginStatus(p: BrainProfile, parent: NodeJS.ProcessEnv): Promise<Login> {
  return (await loginCheck(p, parent)).login;
}
