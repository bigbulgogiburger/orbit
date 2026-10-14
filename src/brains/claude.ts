// claude-code 두뇌 — `claude -p --output-format stream-json --verbose`, 지시는 stdin 으로.
// 권위는 마지막 `type:"result"` 이벤트다(subtype·is_error·result·usage·total_cost_usd·session_id). 2026-10-13 실측(2.1.296).
// total_cost_usd 는 API 단가로 계산한 값이라 구독 사용자에게는 실제 지출이 아니다 → "estimated" 로 적는다.
import { brainEnv, maskFor } from "./env.ts";
import { runStream, versionOf, which } from "./stream.ts";
import type { BrainAdapter } from "./registry.ts";
import { type BrainEvent, type BrainProbe, type BrainRun, emptyRun } from "./types.ts";

const SESSION = /^[A-Za-z0-9-]{8,80}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,63}$/;
const READ_TOOLS = "Read,Grep,Glob";
const WRITE_TOOLS = "Read,Grep,Glob,Edit,MultiEdit,Write";
const DENY_ALWAYS = "WebFetch,WebSearch,NotebookEdit";

export function claudeArgs(p: { model: string | null; permission: string; options: Record<string, unknown> }, resume: string | null | undefined): string[] {
  const args = ["-p", "--output-format", "stream-json", "--verbose"];
  const maxTurns = typeof p.options.maxTurns === "number" && Number.isInteger(p.options.maxTurns) ? Math.min(Math.max(p.options.maxTurns, 1), 200) : 40;
  args.push("--max-turns", String(maxTurns));
  if (p.permission === "read-only") args.push(`--allowedTools=${READ_TOOLS}`, `--disallowedTools=Bash,Edit,MultiEdit,Write,${DENY_ALWAYS}`, "--permission-mode", "plan");
  else {
    const bash = p.options.allowBash === true;
    args.push(`--allowedTools=${WRITE_TOOLS}${bash ? ",Bash" : ""}`, `--disallowedTools=${bash ? "" : "Bash,"}${DENY_ALWAYS}`, "--permission-mode", "acceptEdits");
  }
  if (p.model !== null && MODEL.test(p.model)) args.push("--model", p.model);
  if (resume !== null && resume !== undefined && SESSION.test(resume)) args.push("--resume", resume);
  return args;
}

type Acc = { session: string | null; model: string | null; final: Record<string, unknown> | null; lastText: string; events: number };

export function parseClaudeLine(line: string, acc: Acc, emit: (e: BrainEvent) => void): void {
  const o = JSON.parse(line) as Record<string, unknown>;
  acc.events++;
  const at = new Date().toISOString();
  if (o.type === "system" && o.subtype === "init") {
    if (typeof o.session_id === "string") acc.session = o.session_id;
    if (typeof o.model === "string") acc.model = o.model;
    emit({ kind: "init", text: `session ${acc.session ?? "?"}`, at });
  } else if (o.type === "assistant") {
    const msg = o.message as { content?: { type: string; text?: string; name?: string }[]; model?: string } | undefined;
    if (typeof msg?.model === "string") acc.model = msg.model;
    for (const c of msg?.content ?? []) {
      if (c.type === "text" && typeof c.text === "string") {
        acc.lastText = c.text;
        emit({ kind: "text", text: c.text.slice(0, 2000), at });
      } else if (c.type === "tool_use") emit({ kind: "tool", text: String(c.name ?? "tool"), at });
    }
  } else if (o.type === "result") {
    acc.final = o;
    if (typeof o.session_id === "string") acc.session = o.session_id;
    emit({ kind: "usage", text: "result", at });
  } else emit({ kind: "other", text: String(o.type ?? "?"), at });
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export const claudeAdapter: BrainAdapter = {
  kind: "claude-code",
  async run(p, task, env): Promise<BrainRun> {
    const cli = p.cli ?? "claude";
    const childEnv = brainEnv(env, p);
    const mask = maskFor(env);
    const acc: Acc = { session: null, model: p.model, final: null, lastText: "", events: 0 };
    let raw = "";
    const r = await runStream({
      cli,
      args: claudeArgs(p, task.resumeSession),
      cwd: task.cwd,
      env: childEnv,
      stdin: task.prompt,
      timeoutSec: p.timeoutSec,
      inactivitySec: p.inactivitySec,
      signal: task.signal,
      onSpawn: task.onSpawn,
      onLine: (l) => {
        if (raw.length < 2_000_000) raw += `${l}\n`;
        parseClaudeLine(l, acc, (e) => task.onEvent?.(e));
      },
    });
    const log = mask(`${raw}\n--- stderr ---\n${r.stderr}`);
    if (!r.started) return emptyRun("unavailable", `claude 를 실행하지 못했다: ${mask(r.stderr).slice(0, 300)}`, log);
    const f = acc.final;
    const u = (f?.usage ?? null) as Record<string, unknown> | null;
    const usage = u === null ? null : { in: num(u.input_tokens), out: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) };
    const ended = r.ended;
    const outcome =
      ended === "timeout" ? "timeout" : ended === "inactivity" ? "inactivity" : ended === "cancelled" ? "cancelled" : r.truncated ? "unparseable"
        : f === null ? (r.exitCode === 0 ? "unparseable" : "crash")
          : f.subtype === "success" && f.is_error !== true && r.exitCode === 0 ? "completed" : "failed"; // 성공 결과여도 비정상 종료면 완료로 치지 않는다
    return {
      outcome,
      exitCode: r.exitCode,
      signal: r.signal,
      finalText: typeof f?.result === "string" ? f.result : acc.lastText,
      events: acc.events,
      usage,
      usageComplete: usage !== null,
      cost: typeof f?.total_cost_usd === "number" ? { usd: f.total_cost_usd, status: "estimated" } : { usd: null, status: "unpriced" },
      providerStopped: r.closed && r.treeStopped ? true : "unknown",
      sessionKey: acc.session,
      model: acc.model,
      error: outcome === "completed" ? null : f !== null && typeof f.subtype === "string" ? `claude: ${f.subtype}` : mask(r.stderr).slice(-500) || `끝남: ${ended}`,
      log,
    };
  },
  probe(p, env): BrainProbe {
    const childEnv = brainEnv(env, p);
    const cli = p.cli ?? "claude";
    const at = new Date().toISOString();
    if (which(cli, childEnv) === null) return { status: "fail", checks: [{ code: "NOT_INSTALLED", level: "error", message: `${cli} 를 PATH 에서 찾지 못했다 (설치: npm i -g @anthropic-ai/claude-code)` }], version: null, at };
    const version = versionOf(cli, childEnv);
    return {
      status: version === null ? "warn" : "pass",
      checks: [
        { code: "INSTALLED", level: "info", message: `${cli} 설치됨${version === null ? "" : ` (${version})`}` },
        { code: "AUTH", level: "info", message: "로그인은 claude 자체 설정(구독 또는 API 키)을 쓴다 — Orbit 은 키를 넘기지 않는다" },
        { code: "NETWORK", level: "warn", message: "이 두뇌는 Anthropic API 로 작업 내용을 보낸다(외부 전송)" },
      ],
      version,
      at,
    };
  },
};
