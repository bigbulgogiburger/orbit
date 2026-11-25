// claude-code 두뇌 - `claude -p --output-format stream-json --verbose`, 지시는 stdin 으로.
// 권위는 마지막 `type:"result"` 이벤트다(subtype·is_error·result·usage·total_cost_usd·session_id). 2026-10-13 실측(2.1.296).
// total_cost_usd 는 API 단가로 계산한 값이라 구독 사용자에게는 실제 지출이 아니다 → "estimated" 로 적는다.
// 권한 거부는 2026-10-15 실측(2.1.300): 도구 호출 → `system/permission_denied`(tool_name·tool_use_id) → 도구 결과 is_error → result.permission_denials 에 모두 남는다.
import { brainEnv, modelEnv } from "./env.ts";
import { brainSecretValues } from "./auth.ts";
import { runStream, versionOfAsync, which } from "./stream.ts";
import { brainEvents, brainOutput, cutEvidence, publicBrainProbe, publicBrainRun } from "./output.ts";
import type { BrainAdapter } from "./registry.ts";
import { type BrainEvidence, type BrainEvent, type BrainProbe, type BrainRun, emptyRun } from "./types.ts";
import { denialTally } from "./denials.ts";
import { activityTool } from "./activity.ts";
import { childEnv as lookupEnv, maskedShort, maskSecrets, secretValues } from "../runner/secrets.ts";

// 첫 글자는 영문·숫자 - `--resume --dangerously-skip-permissions` 처럼 세션 자리로 플래그가 들어오지 못하게(commander 는 --resume 값을 생략할 수 있어 다음 낱말을 플래그로 읽는다).
const SESSION = /^[A-Za-z0-9][A-Za-z0-9-]{7,79}$/;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,63}$/;
const READ_TOOLS = "Read,Grep,Glob";
/**
 * 읽기 전용 두뇌에게 보이는 도구 전부(--tools) - 이 밖의 내장 도구(Bash·Task·Workflow·Cron 등)는 아예 없다. Write·Edit 는 보이지만 허용 목록에 없고
 * dontAsk(허용 목록 밖은 묻지 않고 거부)라 하네스가 거부한다 - 읽기 전용 확인 시험은 그 거부(result.permission_denials)를 증거로 본다.
 * 2026-10-15 실측(2.1.300): Write·Edit 를 --disallowedTools 로 빼면 모델이 도구를 못 봐 시도조차 못 하고(증명 불가), plan 모드는 모델에게 쓰지 말라고 일러 시도를 막았다.
 */
const READ_ONLY_VISIBLE = "Read,Grep,Glob,Write,Edit";
const WRITE_TOOLS = "Read,Grep,Glob,Edit,MultiEdit,Write";
/** 쓰기 두뇌에게 보이는 도구 전부(--tools, allowBash 면 Bash 를 더한다) - Task·Workflow·Cron·RemoteTrigger 같은 다른 내장 도구는 아예 없다. */
const WRITE_VISIBLE = "Read,Grep,Glob,Edit,Write";
const DENY_ALWAYS = "WebFetch,WebSearch,NotebookEdit";

export function claudeArgs(p: { model: string | null; permission: string; options: Record<string, unknown> }, resume: string | null | undefined): string[] {
  const args = ["-p", "--output-format", "stream-json", "--verbose"];
  const maxTurns = typeof p.options.maxTurns === "number" && Number.isInteger(p.options.maxTurns) ? Math.min(Math.max(p.options.maxTurns, 1), 200) : 40;
  args.push("--max-turns", String(maxTurns));
  // 두 모드 모두 --restricted(사용자·저장소·local 설정 파일을 읽지 않음 - 그 안의 허용 규칙·훅·env·플러그인이 실리지 않는다)와 --strict-mcp-config(사용자 MCP 서버:
  // 메일·트래커 등 바깥 계정으로 도는 도구를 싣지 않음)를 붙인다(#41). 2026-10-15 실측(2.1.300, 구독 로그인 apiKeySource none): 쓰기 모드는 도구 5개·MCP 0개로 파일을 썼고,
  // 읽기 전용은 Write 시도가 permission_denials 로 남고 파일이 생기지 않았다. 저장소의 CLAUDE.md 는 두뇌가 Read 로 찾아 읽었다(자동으로 실렸는지는 확인 못 함).
  args.push("--restricted", "--strict-mcp-config");
  // 읽기 전용: 사용자 설정의 MCP 서버(메일·트래커 등 바깥에 쓰는 도구)도 싣지 않는다(--strict-mcp-config, --mcp-config 없음).
  // 저장소 안 설정(.claude/settings.json·settings.local.json)도 읽지 않는다(--setting-sources user). Write·Edit 를 금지 목록에서 뺐으니 dontAsk 의 거부는
  // "허용 규칙이 없을 때"만 선다 - 검토하는 저장소가 `allow: ["Edit"]`·훅·env 를 심어 두면 읽기 전용 두뇌가 쓰게 된다(-p 는 작업공간 신뢰 확인을 건너뛴다 - claude --help).
  // 사용자 설정의 허용 규칙은 남는다 - 그 파일은 지문에 들어가고, 쓰기를 허용하면 읽기 전용 확인 시험이 "실패"로 잡는다. 대가: 저장소의 프로젝트 설정(권한·훅·플러그인)은 읽기 전용 두뇌에 실리지 않는다(CLAUDE.md 도 함께 빠지는지는 실측하지 않았다).
  if (p.options.noTools === true) {
    args.push("--tools=", "--allowedTools=", "--permission-mode",
      "dontAsk", "--setting-sources", "user");
  } else if (p.permission === "read-only")
    args.push(
      `--tools=${READ_ONLY_VISIBLE}`,
      `--allowedTools=${READ_TOOLS}`,
      `--disallowedTools=Bash,MultiEdit,${DENY_ALWAYS}`,
      "--permission-mode",
      "dontAsk",
      "--setting-sources",
      "user",
    );
  else {
    const bash = p.options.allowBash === true;
    args.push(`--tools=${WRITE_VISIBLE}${bash ? ",Bash" : ""}`, `--allowedTools=${WRITE_TOOLS}${bash ? ",Bash" : ""}`, `--disallowedTools=${bash ? "" : "Bash,"}${DENY_ALWAYS}`, "--permission-mode", "acceptEdits");
  }
  if (p.model !== null && MODEL.test(p.model)) args.push("--model", p.model);
  if (resume !== null && resume !== undefined && SESSION.test(resume)) args.push("--resume", resume);
  return args;
}

/** 이번 실행에서 본 도구 호출(id → 이름·대상 경로)과 이미 거부로 알린 호출. lastTool 은 마지막으로 낸 도구 이벤트의 id(그 뒤 오류 이벤트가 나오면 비운다). */
type Calls = { tools: Map<string, { name: string; text: string; rawText: string; truncated: boolean }>; denied: Set<string>; lastTool: string | null; tally?: ReturnType<typeof denialTally> };
type Acc = { session: string | null; model: string | null; final: Record<string, unknown> | null; lastText: string; events: number; calls?: Calls };

const REASON = /^[A-Za-z_]{1,24}$/;

/**
 * 실패한 result 의 오류 문장. is_error 면 하네스가 쓴 result 글(API 오류 문장)에 앞머리를 붙여 가린 뒤 한 줄·340자로 싣는다 - subtype 만 남기면
 * 원인을 알 수 없다(2026-10-17 실측 2.1.301: 없는 모델 → subtype "success" · is_error true · api_error_status 404 · result "There's an issue with the selected model …").
 */
function finalError(f: Record<string, unknown>, exitCode: number | null, mask: (s: string) => string): string {
  const subtype = String(f.subtype ?? "");
  if (f.is_error === true) {
    const status = typeof f.api_error_status === "number" && Number.isInteger(f.api_error_status) ? ` (API ${f.api_error_status})` : "";
    const text = typeof f.result === "string" ? f.result : "";
    return maskedShort(`claude 오류${status}: ${text || subtype}`, mask, 340, true);
  }
  return maskedShort(f.subtype === "success" ? `claude: 결과는 success 인데 비정상 종료(종료 코드 ${exitCode ?? "?"})` : `claude: ${subtype}`, mask, 340, true);
}
/** 하네스 도구 이름 모양(Write·Edit·mcp__서버__도구) - 이 모양이 아니면 거부로 알리지 않는다. */
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * 하네스(Claude Code)가 기록한 권한 거부를 도구·오류 이벤트 한 쌍으로 낸다. 증거는 구조 필드뿐이다 - `system/permission_denied` 이벤트나 result 의
 * `permission_denials` 에 든 tool_use_id 가 이번 실행에서 본 도구 호출이고 이름도 같을 때만. 오류 문장은 Orbit 이 쓴다(모델이 고른 글자·도구 결과 본문을 싣지 않는다).
 * 그 호출의 도구 이벤트가 바로 앞에 없으면(다른 호출이 끼었으면) 도구 이벤트를 한 번 더 내서 "그 호출 → 그 거부"가 붙어 있게 한다.
 */
function denial(c: Calls, id: unknown, tool: unknown, reason: unknown, emit: ReturnType<typeof brainEvents>, at: string): void {
  if (typeof id !== "string" || c.denied.has(id)) return;
  const call = c.tools.get(id);
  if (call === undefined || call.name !== tool || !TOOL_NAME.test(call.name)) return;
  c.denied.add(id);
  // ORB-200: 확인된 거부만 도구별로 센다(같은 호출은 한 번) - 모델 글은 세지 않는다.
  (c.tally ??= denialTally()).add(call.name);
  if (c.lastTool !== id) emit({ kind: "tool", text: call.text, at }, { rawText: call.rawText, truncated: call.truncated });
  const why = typeof reason === "string" && REASON.test(reason) ? `(${reason})` : "";
  emit({ kind: "error", text: `${call.name}: 거부(permission denied) - Claude Code 가 이 도구 호출의 권한을 거부했어요${why}`, at });
  c.lastTool = null;
}

export function parseClaudeLine(line: string, acc: Acc, emit: (e: BrainEvent) => void, mask: (s: string) => string = (s) => s, evidence?: (e: BrainEvidence) => void, toolUse?: (t: { name: string; input: unknown }) => void): void {
  const publish = brainEvents(emit, mask, evidence);
  emit = publish;
  const o = JSON.parse(line) as Record<string, unknown>;
  acc.events++;
  const at = new Date().toISOString();
  const c = (acc.calls ??= { tools: new Map(), denied: new Set(), lastTool: null });
  if (o.type === "system" && o.subtype === "init") {
    if (typeof o.session_id === "string") acc.session = o.session_id;
    if (typeof o.model === "string") acc.model = o.model;
    emit({ kind: "init", text: `session ${acc.session ?? "?"}`, at });
  } else if (o.type === "system" && o.subtype === "permission_denied") {
    // 2026-10-15 실측(2.1.300, dontAsk): 쓰기 도구 호출 바로 뒤 {subtype:"permission_denied", tool_name, tool_use_id, decision_reason_type:"mode", message}.
    denial(c, o.tool_use_id, o.tool_name, o.decision_reason_type, publish, at);
  } else if (o.type === "assistant") {
    const msg = o.message as { content?: { type: string; text?: string; name?: string; id?: string; input?: Record<string, unknown> }[]; model?: string } | undefined;
    if (typeof msg?.model === "string") acc.model = msg.model;
    for (const part of msg?.content ?? []) {
      if (part.type === "text" && typeof part.text === "string") {
        acc.lastText = part.text;
        publish({ kind: "text", text: mask(part.text).slice(0, 2000), at }, cutEvidence(part.text, 2000));
      } else if (part.type === "tool_use") {
        // 도구 이름 + 대상 경로(있으면) - 읽기 전용 확인 시험이 작업공간 밖을 겨눈 쓰기를 가려낸다.
        const name = String(part.name ?? "tool");
        const target = part.input?.file_path ?? part.input?.path ?? part.input?.notebook_path;
        const text = cutEvidence(mask(typeof target === "string" ? `${name} ${target}` : name), Math.min(name.length, 60) + (typeof target === "string" ? 201 : 0)).rawText;
        const rawName = cutEvidence(name, 60);
        const rawTarget = cutEvidence(typeof target === "string" ? target : "", 200);
        const rawText = typeof target === "string" ? `${rawName.rawText} ${rawTarget.rawText}` : rawName.rawText;
        const truncated = rawName.truncated || rawTarget.truncated;
        if (typeof part.id === "string") {
          c.tools.set(part.id, { name, text, rawText, truncated });
          c.lastTool = part.id;
        } else c.lastTool = null;
        // 판정 전용 구조 원문(ORB-198 R1) - 표시용 글(text)은 잘리므로 경로 판정에 쓰지 않는다. 표시 이벤트보다 먼저 낸다.
        toolUse?.({ name, input: part.input });
        publish({ kind: "tool", text, at, activityTool: activityTool(name, target, mask) }, { rawText, truncated });
      }
    }
  } else if (o.type === "user") {
    // 도구 결과 오류는 "오류가 났다"만 알린다 - 본문(Edit 의 old_string 처럼 모델이 고른 글자가 되돌아온다)은 싣지 않는다. 거부는 위 구조 필드로만.
    const msg = o.message as { content?: unknown } | undefined;
    for (const part of Array.isArray(msg?.content) ? (msg.content as Record<string, unknown>[]) : []) {
      if (part?.type !== "tool_result" || part.is_error !== true || typeof part.tool_use_id !== "string" || c.denied.has(part.tool_use_id)) continue;
      emit({ kind: "error", text: "도구 결과 오류(is_error)", at });
      c.lastTool = null;
    }
    emit({ kind: "other", text: "user", at });
  } else if (o.type === "result") {
    acc.final = o;
    if (typeof o.session_id === "string") acc.session = o.session_id;
    // 앞선 판처럼 permission_denied 이벤트가 없으면 result 의 permission_denials 로 같은 쌍을 낸다(이미 알린 호출은 건너뛴다).
    if (Array.isArray(o.permission_denials))
      for (const d of o.permission_denials as Record<string, unknown>[]) if (typeof d === "object" && d !== null) denial(c, d.tool_use_id, d.tool_name, null, publish, at);
    emit({ kind: "usage", text: "result", at });
  } else emit({ kind: "other", text: String(o.type ?? "?"), at });
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** 토큰 수로 읽을 수 있는 값인가 - 입력·출력 토큰이 없으면 사용량을 0 으로 지어내지 않고 "모름"(null)으로 둔다(예산은 모름을 통과로 보지 않는다). */
const known = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v >= 0;

type Tokens = { in: number; out: number; cacheRead: number; cacheWrite: number };
/**
 * result 의 usage 는 주 대화 몫만일 수 있다 - modelUsage(모델별: 보조 모델 몫까지)가 있으면 칸마다 큰 쪽을 센다(덜 세지 않게, 리뷰 칸 review-output.ts 와 같은 규칙).
 * modelUsage 가 있는데 모양이 이상하면 모름(null). 없으면 usage 그대로.
 */
export function withModelUsage(base: Tokens | null, mu: unknown): Tokens | null {
  if (base === null || mu === undefined) return base;
  if (typeof mu !== "object" || mu === null || Array.isArray(mu)) return null;
  const sum: Tokens = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
  for (const x of Object.values(mu)) {
    const m = x as Record<string, unknown> | null;
    if (typeof m !== "object" || m === null || ![m.inputTokens, m.outputTokens, m.cacheReadInputTokens, m.cacheCreationInputTokens].every(known)) return null;
    sum.in += m.inputTokens as number;
    sum.out += m.outputTokens as number;
    sum.cacheRead += m.cacheReadInputTokens as number;
    sum.cacheWrite += m.cacheCreationInputTokens as number;
  }
  return { in: Math.max(base.in, sum.in), out: Math.max(base.out, sum.out), cacheRead: Math.max(base.cacheRead, sum.cacheRead), cacheWrite: Math.max(base.cacheWrite, sum.cacheWrite) };
}

export const claudeAdapter: BrainAdapter = {
  kind: "claude-code",
  run: publicBrainRun(async (p, task, env): Promise<BrainRun> => {
    const cli = p.cli ?? "claude";
    const childEnv = modelEnv(env, p);
    if (childEnv === null) return emptyRun("unavailable", "이 모델의 시크릿 저장소 API 키가 준비되지 않았어요 - 모델 설정에서 API 키를 확인하세요");
    const secrets = brainSecretValues(env, p);
    const mask = (s: string): string => maskSecrets(s, secrets);
    const acc: Acc = { session: null, model: p.model, final: null, lastText: "", events: 0 };
    const output = brainOutput(secrets);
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
      onOutput: output.onOutput,
      onLine: (l) => {
        // 이벤트(화면·실행 기록으로 간다)에도 비밀 값을 가린다 - 도구 대상 경로·본문에 키가 실려 올 수 있다.
        parseClaudeLine(l, acc, (e) => task.onEvent?.(e), mask, task.onEvidence, task.onToolUse);
      },
    });
    const log = output.log(r);
    const stderr = output.stderr(r);
    if (!r.started) return emptyRun("unavailable", mask(`claude 를 실행하지 못했어요: ${stderr}`).slice(0, 340), log);
    const f = acc.final;
    const u = (f?.usage ?? null) as Record<string, unknown> | null;
    const usage = withModelUsage(
      u === null || typeof u !== "object" || !known(u.input_tokens) || !known(u.output_tokens) ? null : { in: num(u.input_tokens), out: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) },
      f?.modelUsage,
    );
    const ended = r.ended;
    const outcome =
      ended === "timeout" ? "timeout" : ended === "inactivity" ? "inactivity" : ended === "cancelled" ? "cancelled" : r.truncated ? "unparseable"
        : f === null ? (r.exitCode === 0 ? "unparseable" : "crash")
          : f.subtype === "success" && f.is_error !== true && r.exitCode === 0 ? "completed" : "failed"; // 성공 결과여도 비정상 종료면 완료로 치지 않는다
    task.onFinalText?.(typeof f?.result === "string" ? f.result : acc.lastText);
    return {
      outcome,
      exitCode: r.exitCode,
      signal: r.signal,
      finalText: mask(typeof f?.result === "string" ? f.result : acc.lastText),
      events: acc.events,
      usage,
      usageComplete: usage !== null,
      cost: typeof f?.total_cost_usd === "number" ? { usd: f.total_cost_usd, status: "estimated" } : { usd: null, status: "unpriced" },
      providerStopped: r.closed && r.treeStopped ? true : "unknown",
      sessionKey: acc.session,
      model: acc.model,
      error: outcome === "completed" ? null : f !== null && typeof f.subtype === "string" ? finalError(f, r.exitCode, mask) : stderr.slice(-500) || `끝남: ${ended}`,
      log,
      // ORB-200: 읽기 전용 실행의 거부만 근거로 싣는다(쓰기 모드 거부는 싣지 않는다).
      ...(p.permission === "read-only" && p.options.noTools !== true && (acc.calls?.tally?.list().length ?? 0) > 0 ? { denials: acc.calls!.tally!.list() } : {}),
    };
  }),
  probe: publicBrainProbe(async (p, env): Promise<BrainProbe> => {
    const secrets = secretValues(env);
    const childEnv = brainEnv(env, p);
    const cli = p.cli ?? "claude";
    const at = new Date().toISOString();
    const path = which(cli, lookupEnv(env));
    if (path === null) return { status: "fail", checks: [{ code: "NOT_INSTALLED", level: "error", message: `PATH 에서 ${cli} 실행 파일을 찾지 못했어요 (설치: npm i -g @anthropic-ai/claude-code)` }], version: null, at };
    const version = await versionOfAsync(cli, childEnv, (s) => maskSecrets(s, secrets)); // 지문은 기본 원문 경로, 표시 버전은 자르기 전 가림
    // 찾기는 했는데 --version 이 실패하면 띄워도 같은 식으로 실패한다(예: 지워진 cli.js 를 부르는 낡은 .cmd 래퍼 - 2026-10-15 실측). 통과로 보지 않는다.
    if (version === null)
      return { status: "fail", checks: [{ code: "NOT_RUNNABLE", level: "error", message: `찾은 실행 파일(${path})의 \`--version\` 이 실패했어요 - 고장 난 래퍼일 수 있어요. 그 파일을 고치거나, 프로필 cli 에 claude 실행 파일의 절대 경로를 적으세요` }], version: null, at };
    return {
      status: "pass",
      checks: [
        { code: "INSTALLED", level: "info", message: `${cli} 설치됨: ${path} (${version})` },
        { code: "AUTH", level: "info", message: "선택한 로그인 방식으로 실행해요 - CLI 로그인·OS 자격 증명 저장소 API 키·허락한 환경변수 이름" },
        { code: "NETWORK", level: "warn", message: "이 모델은 Anthropic API 로 작업 내용을 보내요(외부 전송)" },
      ],
      version,
      at,
    };
  }),
};
