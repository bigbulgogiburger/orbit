// 인증 상태만 읽는다. 원문·이메일·조직·계정 번호는 반환하거나 기록하지 않는다.
import { tmpdir } from "node:os";
import { brainEnv } from "./env.ts";
import { runStream } from "./stream.ts";
import type { BrainProbe, BrainProfile } from "./types.ts";

export async function loginStatus(p: BrainProfile, parent: NodeJS.ProcessEnv): Promise<NonNullable<BrainProbe["login"]>> {
  const unknown = { status: "unknown", authMethod: null } as const;
  if (p.kind !== "claude-code" && p.kind !== "codex") return unknown;
  let stdout = "";
  try {
    const r = await runStream({ cli: p.cli ?? (p.kind === "codex" ? "codex" : "claude"), args: p.kind === "codex" ? ["login", "status"] : ["auth", "status"], cwd: tmpdir(), env: brainEnv(parent, { ...p, envAllow: [], auth: { mode: "cli-login" } }), stdin: "", timeoutSec: 3, inactivitySec: 3, maxBytes: 32_768, onLine: () => {}, onOutput: (s) => { stdout += s; } });
    if (!r.started || r.ended !== "exit" || r.truncated || r.stderrTruncated) return unknown;
    if (p.kind === "claude-code") {
      const v: unknown = JSON.parse(stdout);
      if (typeof v !== "object" || v === null || Array.isArray(v)) return unknown;
      const row = v as Record<string, unknown>;
      if (row.loggedIn === false) return { status: "logged-out", authMethod: null };
      if (r.exitCode !== 0 || row.loggedIn !== true || !["claude.ai", "api_key", "api-key", "apiKey", "oauth"].includes(String(row.authMethod))) return unknown;
      return { status: "logged-in", authMethod: row.authMethod === "claude.ai" || row.authMethod === "oauth" ? "claude.ai" : "api-key" };
    }
    const text = `${stdout}\n${r.stderr}`.trim();
    if (r.exitCode === 0 && text === "Logged in using ChatGPT") return { status: "logged-in", authMethod: "chatgpt" };
    if (r.exitCode !== 0 && text === "Not logged in") return { status: "logged-out", authMethod: null };
    return unknown;
  } catch { return unknown; }
}
