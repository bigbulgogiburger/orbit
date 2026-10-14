// codex 두뇌 — `codex exec --json -s <sandbox> --skip-git-repo-check -`, 지시는 stdin.
// 이벤트(2026-10-13 실측, 0.162.1): thread.started → turn.started → item.completed(agent_message·error·…) → turn.completed(usage) | turn.failed | error.
// item 의 error 는 설정 경고 같은 비치명 알림이다 — 실패는 turn.failed·최상위 error 로만 본다. 비용 필드가 없어 "unpriced".
import { brainEnv, maskFor } from "./env.ts";
import { runStream, versionOf, which } from "./stream.ts";
import type { BrainAdapter } from "./registry.ts";
import { type BrainEvent, type BrainProbe, type BrainRun, emptyRun } from "./types.ts";

const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,63}$/;

export function codexArgs(p: { model: string | null; permission: string }): string[] {
  const args = ["exec", "--json", "--skip-git-repo-check", "-s", p.permission === "read-only" ? "read-only" : "workspace-write"];
  if (p.model !== null && MODEL.test(p.model)) args.push("-m", p.model);
  args.push("-");
  return args;
}

type Acc = { session: string | null; lastText: string; completed: boolean; failed: string | null; usage: Record<string, unknown> | null; events: number };

export function parseCodexLine(line: string, acc: Acc, emit: (e: BrainEvent) => void): void {
  const o = JSON.parse(line) as Record<string, unknown>;
  acc.events++;
  const at = new Date().toISOString();
  switch (o.type) {
    case "thread.started":
      if (typeof o.thread_id === "string") acc.session = o.thread_id;
      emit({ kind: "init", text: `thread ${acc.session ?? "?"}`, at });
      break;
    case "item.completed": {
      const item = o.item as { type?: string; text?: string; message?: string; command?: string } | undefined;
      if (item?.type === "agent_message" && typeof item.text === "string") {
        acc.lastText = item.text;
        emit({ kind: "text", text: item.text.slice(0, 2000), at });
      } else if (item?.type === "error") emit({ kind: "other", text: `경고: ${String(item.message ?? "").slice(0, 300)}`, at });
      else emit({ kind: "tool", text: String(item?.type ?? "item"), at });
      break;
    }
    case "turn.completed":
      acc.completed = true;
      acc.usage = (o.usage ?? null) as Record<string, unknown> | null;
      emit({ kind: "usage", text: "turn.completed", at });
      break;
    case "turn.failed":
      acc.failed = String((o.error as { message?: string } | undefined)?.message ?? "turn.failed");
      emit({ kind: "error", text: acc.failed.slice(0, 500), at });
      break;
    case "error":
      acc.failed = String(o.message ?? "error");
      emit({ kind: "error", text: acc.failed.slice(0, 500), at });
      break;
    default:
      emit({ kind: "other", text: String(o.type ?? "?"), at });
  }
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export const codexAdapter: BrainAdapter = {
  kind: "codex",
  async run(p, task, env): Promise<BrainRun> {
    const cli = p.cli ?? "codex";
    const mask = maskFor(env);
    const acc: Acc = { session: null, lastText: "", completed: false, failed: null, usage: null, events: 0 };
    let raw = "";
    const r = await runStream({
      cli,
      args: codexArgs(p),
      cwd: task.cwd,
      env: brainEnv(env, p),
      stdin: task.prompt,
      timeoutSec: p.timeoutSec,
      inactivitySec: p.inactivitySec,
      signal: task.signal,
      onSpawn: task.onSpawn,
      onLine: (l) => {
        if (raw.length < 2_000_000) raw += `${l}\n`;
        parseCodexLine(l, acc, (e) => task.onEvent?.(e));
      },
    });
    const log = mask(`${raw}\n--- stderr ---\n${r.stderr}`);
    if (!r.started) return emptyRun("unavailable", `codex 를 실행하지 못했다: ${mask(r.stderr).slice(0, 300)}`, log);
    const u = acc.usage;
    // codex 의 input_tokens 는 캐시분을 포함하고 output_tokens 는 추론분을 포함한다 — Usage 의미(in=캐시 아닌 입력, out=추론 포함 출력)에 맞춰 겹치지 않게 센다.
    const usage = u === null ? null : { in: Math.max(0, num(u.input_tokens) - num(u.cached_input_tokens)), out: num(u.output_tokens), cacheRead: num(u.cached_input_tokens), cacheWrite: num(u.cache_write_input_tokens) };
    const outcome =
      r.ended === "timeout" ? "timeout" : r.ended === "inactivity" ? "inactivity" : r.ended === "cancelled" ? "cancelled" : r.truncated ? "unparseable"
        : acc.failed !== null ? "failed"
          : acc.completed ? (r.exitCode === 0 ? "completed" : "failed")
            : r.exitCode === 0 ? "unparseable" : "crash";
    return {
      outcome,
      exitCode: r.exitCode,
      signal: r.signal,
      finalText: acc.lastText,
      events: acc.events,
      usage,
      usageComplete: usage !== null,
      cost: { usd: null, status: "unpriced" },
      providerStopped: r.closed && r.treeStopped ? true : "unknown",
      sessionKey: acc.session,
      model: p.model,
      error: outcome === "completed" ? null : (acc.failed ?? (mask(r.stderr).slice(-500) || `끝남: ${r.ended}`)),
      log,
    };
  },
  probe(p, env): BrainProbe {
    const childEnv = brainEnv(env, p);
    const cli = p.cli ?? "codex";
    const at = new Date().toISOString();
    if (which(cli, childEnv) === null) return { status: "fail", checks: [{ code: "NOT_INSTALLED", level: "error", message: `${cli} 를 PATH 에서 찾지 못했다 (설치: npm i -g @openai/codex)` }], version: null, at };
    const version = versionOf(cli, childEnv);
    return {
      status: version === null ? "warn" : "pass",
      checks: [
        { code: "INSTALLED", level: "info", message: `${cli} 설치됨${version === null ? "" : ` (${version})`}` },
        { code: "AUTH", level: "info", message: "로그인은 codex 자체 설정(ChatGPT 또는 API 키)을 쓴다" },
        { code: "NETWORK", level: "warn", message: "이 두뇌는 OpenAI API 로 작업 내용을 보낸다(외부 전송)" },
        { code: "COST", level: "info", message: "codex 는 비용을 알려 주지 않는다 — 예산은 토큰·실행 수로 잰다" },
      ],
      version,
      at,
    };
  },
};
