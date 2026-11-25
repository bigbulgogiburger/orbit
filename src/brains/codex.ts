// codex 두뇌 - `codex exec --json -s <sandbox> --skip-git-repo-check -`, 지시는 stdin.
// 이벤트(2026-10-13 실측, 0.162.1): thread.started → turn.started → item.completed(agent_message·error·…) → turn.completed(usage) | turn.failed | error.
// item 의 error 는 설정 경고 같은 비치명 알림이다 - 실패는 turn.failed·최상위 error 로만 본다. 비용 필드가 없어 "unpriced".
// 명령 실행 항목(command_execution)의 실패·출력은 모델이 고른 명령이 만든 글이라 읽기 전용 거부의 증거로 쓰지 않는다(readOnlyPatchDenials 만).
// 사용자 설정의 MCP 서버·앱(ChatGPT 에 연결한 계정)·플러그인·브라우저·컴퓨터 제어는 두뇌에 싣지 않는다(codexIsolation) - 샌드박스 밖에서 사용자 계정으로 돈다(#41).
import { brainEnv, modelEnv } from "./env.ts";
import { brainSecretValues } from "./auth.ts";
import { childEnv as lookupEnv, maskSecrets, secretValues } from "../runner/secrets.ts";
import { runStream, versionOfAsync, which } from "./stream.ts";
import { brainEvents, brainOutput, publicBrainProbe, publicBrainRun } from "./output.ts";
import type { BrainAdapter } from "./registry.ts";
import { type BrainEvent, type BrainProbe, type BrainRun, type WindowsSandbox, emptyRun } from "./types.ts";
import { denialTally } from "./denials.ts";
import { activityTool } from "./activity.ts";

const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,63}$/;

export function codexArgs(p: { model: string | null; permission: string; windowsSandbox?: WindowsSandbox; options?: Record<string, unknown> }): string[] {
  // Windows 전용 설정이며 다른 OS 에서는 쓰이지 않는다. 실행 장소가 원격 Windows 일 수도 있으므로 호스트 OS 로 거르지 않는다.
  // 진단·도구 0개(noTools) 실행은 승인을 묻지 않고(-a never) 읽기 전용으로 잠근다(ORB-219).
  const locked = p.options?.diagnosis === true || p.options?.noTools === true;
  const args = [
    ...(p.windowsSandbox === "unelevated"
      ? ["-c", "windows.sandbox=unelevated"] : []),
    ...(locked ? ["-a", "never"] : []),
    "exec", "--json", "--skip-git-repo-check", "-s",
    locked || p.permission === "read-only"
      ? "read-only" : "workspace-write",
  ];
  if (p.model !== null && MODEL.test(p.model)) args.push("-m", p.model);
  args.push("-");
  return args;
}

/** sandboxFailure: 샌드박스 실패의 가린 진단 - 있으면 끝났다고 해도 실패로 본다. */
type Acc = { session: string | null; lastText: string; completed: boolean; failed: string | null; usage: Record<string, unknown> | null; events: number; sandboxFailure?: string };
const SANDBOX_LAUNCH_FAILED = /^Failed to create unified exec process: CreateProcessWithLogonW failed: (\d{1,10})\s*$/;
const SANDBOX_SETUP_FAILED = /^Failed to create unified exec process: helper_unknown_error: (\S(?:[^\r\n]*\S)?)$/;

/** 두뇌·리뷰가 함께 쓰는 실패 분류. 읽기 전용 증명은 아니다(-1은 Windows 자식 종료 코드일 수도 있다).
 * 부분 일치·trim 없이 Codex의 알려진 모양만 받는다. 이유는 비밀을 먼저 가리고 기존 오류 상한(500자)을 적용한다. */
export function codexSandboxFailure(value: unknown, mask: (s: string) => string, path: "brain" | "review" = "brain"): string | null {
  if (typeof value !== "object" || value === null) return null;
  const item = value as { type?: unknown; status?: unknown; exit_code?: unknown; aggregated_output?: unknown };
  if (item.type !== "command_execution" || item.status !== "failed" || item.exit_code !== -1 || typeof item.aggregated_output !== "string") return null;
  const hint = path === "review"
    ? "리뷰 에이전트 설정 <ORBIT_HOME 또는 %APPDATA%/orbit>/agents.json의 codex argv 맨 앞에 -c, windows.sandbox=unelevated 를 넣으면 될 수 있어요(격리 약함)."
    : "Orbit 모델 설정의 Windows 샌드박스를 unelevated 로 고르면 될 수 있어요(격리 약함).";
  const launch = SANDBOX_LAUNCH_FAILED.exec(item.aggregated_output);
  if (launch !== null)
    return mask(`codex 의 Windows 샌드박스가 명령·파일 쓰기를 띄우지 못했어요(CreateProcessWithLogonW ${launch[1]}) - Orbit 밖(codex 샌드박스 계정의 로그온 권한) 문제예요. ${hint} codex 를 직접 돌려 같은 오류인지 확인하세요`).slice(0, 500);
  const setup = SANDBOX_SETUP_FAILED.exec(item.aggregated_output);
  // $ 는 마지막 줄바꿈 앞에도 맞으므로 일치한 전문도 확인한다.
  if (setup === null || setup[0] !== item.aggregated_output) return null;
  return mask(`codex 의 Windows 샌드박스 준비가 실패해 명령·파일 쓰기를 못 했어요(${setup[1]}) - Orbit 밖 문제예요. ${hint} codex 를 직접 돌려 같은 오류인지, Codex 앱이 같은 런타임을 쓰는지 확인하세요`).slice(0, 500);
}

export function parseCodexLine(line: string, acc: Acc, emit: (e: BrainEvent) => void, mask: (s: string) => string = (s) => s): void {
  const send = emit;
  emit = (e) => send({ ...e, text: mask(e.text) });
  const o = JSON.parse(line) as Record<string, unknown>;
  acc.events++;
  const at = new Date().toISOString();
  switch (o.type) {
    case "thread.started":
      if (typeof o.thread_id === "string") acc.session = o.thread_id;
      emit({ kind: "init", text: `thread ${acc.session ?? "?"}`, at });
      break;
    case "item.completed": {
      const item = o.item as { type?: string; text?: string; message?: string; command?: string; status?: string; exit_code?: unknown; aggregated_output?: unknown; changes?: { path?: unknown }[] } | undefined;
      const sandbox = codexSandboxFailure(item, mask);
      if (sandbox !== null && acc.sandboxFailure === undefined) {
        acc.sandboxFailure = sandbox;
        emit({ kind: "error", text: sandbox, at });
      }
      if (item?.type === "agent_message" && typeof item.text === "string") {
        acc.lastText = item.text;
        emit({ kind: "text", text: mask(item.text).slice(0, 2000), at });
      } else if (item?.type === "error") emit({ kind: "other", text: mask(`경고: ${String(item.message ?? "")}`).slice(0, 304), at });
      // 추론 요약은 행동이 아니다 - 도구로 세면 도구 없이 돌린 대화(되묻기 등)의 정상 답까지 버린다. 본문은 싣지 않는다. 그 밖의 모르는 항목은 계속 도구로 센다.
      else if (item?.type === "reasoning") emit({ kind: "other", text: "생각 중", at });
      else {
        const name = String(item?.type ?? "item");
        const path = name === "file_change" && Array.isArray(item?.changes) && item.changes.length === 1 ? item.changes[0]?.path : undefined;
        emit({ kind: "tool", text: name, at, activityTool: activityTool(name, path, mask) });
      }
      break;
    }
    case "turn.completed":
      acc.completed = true;
      acc.usage = (o.usage ?? null) as Record<string, unknown> | null;
      emit({ kind: "usage", text: "turn.completed", at });
      break;
    case "turn.failed":
      acc.failed = String((o.error as { message?: string } | undefined)?.message ?? "turn.failed");
      emit({ kind: "error", text: mask(acc.failed).slice(0, 500), at });
      break;
    case "error":
      acc.failed = String(o.message ?? "error");
      emit({ kind: "error", text: mask(acc.failed).slice(0, 500), at });
      break;
    default:
      emit({ kind: "other", text: String(o.type ?? "?"), at });
  }
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** 토큰 수로 읽을 수 있는 값인가 - 입력·출력 토큰이 없으면 사용량을 0 으로 지어내지 않고 "모름"(null)으로 둔다(예산은 모름을 통과로 보지 않는다). */
const known = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v >= 0;

/**
 * 읽기 전용 샌드박스가 apply_patch 를 막은 기록 - 2026-10-15 실측(0.162.1, -s read-only): JSONL 에는 그 시도의 항목이 아예 없고, codex 자신의 stderr 로그에만
 * `<시각>Z ERROR codex_core::tools::router: error=patch rejected: writing is blocked by read-only sandbox; rejected by user approval settings` 한 줄이 남는다.
 * 문구는 codex 가 샌드박스 정책으로 정한다(모델이 고른 글자가 아니다 - 패치 경로·내용은 들어가지 않는다). 그래서 줄 전체가 정확히 이 모양일 때만 센다:
 * 줄은 "\n" 으로만 나누고(모델 글에 섞인 \r 로 새 줄을 꾸미지 못하게) 앞뒤에 다른 글자가 붙으면 아니다. 작업공간 쓰기 샌드박스가 밖 쓰기를 막을 때의 문구
 * ("writing outside of the project")는 세지 않는다 - 읽기 전용이 아니어도 나온다. 로그 모양이 바뀐 판이면 0 → 증명 못 함(fail-closed).
 * 여러 줄 메시지가 하나라도 있으면 아무것도 세지 않는다: codex 는 메시지 안 줄바꿈을 그대로 찍고, 패치 검사 실패 메시지는 모델이 쓴 기대 줄을 싣는다
 * (`error=apply_patch verification failed: Failed to find expected lines in <경로>:` 다음 줄부터 패치의 줄 - 모델이 이 거부 줄을 통째로 써 넣을 수 있다).
 * 그래서 시각·수준 머리 없는 줄(앞 메시지가 이어진 줄)이나 ':' 로 끝나 다음 줄로 이어지는 줄이 있으면 0 이다. runStream 이 앞을 잘라 낸(64KB) stderr 도 0 -
 * 잘린 앞쪽에 그런 머리 줄이 있었는지 알 수 없다.
 */
const PATCH_BLOCKED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z ERROR codex_core::tools::router: error=patch rejected: writing is blocked by read-only sandbox; rejected by user approval settings$/;
/** codex 로그 한 줄의 머리(시각·수준) - 이것으로 시작하지 않는 줄은 앞 줄 메시지가 이어진 것이다. */
const LOG_HEAD = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z +(?:TRACE|DEBUG|INFO|WARN|ERROR) \S/;
/** runStream 이 남기는 stderr 상한(뒤쪽 64KB) - 이만큼이면 앞이 잘렸을 수 있다. */
const STDERR_KEEP = 64 * 1024;
export function readOnlyPatchDenials(stderr: string): number {
  if (stderr.length >= STDERR_KEEP) return 0;
  let n = 0;
  for (const raw of stderr.split("\n")) {
    const l = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (l.trim() === "") continue;
    if (!LOG_HEAD.test(l) || /:\s*$/.test(l)) return 0;
    if (PATCH_BLOCKED.test(l)) n++;
  }
  return n;
}

/**
 * 두뇌에 싣지 않을 codex 기능 - 사용자 계정(앱·플러그인: 메일·GitHub 등)이나 브라우저·데스크톱으로 샌드박스 밖에 닿는다.
 * 2026-10-15 실측(0.162.1): 사용자 config.toml 의 plugins(gmail·github·computer-use·chrome …)와 이 기능들이 기본으로 켜져 있었다.
 * 모르는 이름을 --disable 에 주면 codex 가 실행을 거절하므로("Unknown feature flag") 이 판의 `codex features list` 에 있는 이름만 끈다.
 */
export const CODEX_DENY_FEATURES = ["apps", "plugins", "remote_plugin", "browser_use", "browser_use_external", "computer_use", "in_app_browser"] as const;
/**
 * 도구 0개(noTools) 실행에서 더 끄는 명령 실행 기능(ORB-219). 2026-11-14 맥 실측(0.169.0): shell_tool 은 --disable 로 꺼지고,
 * unified_exec 는 --disable 을 받아들이지만 켜진 채 남는다 - 그래도 읽기 전용 샌드박스·-a never·빈 임시 폴더·도구 흔적이면 버림이 막는다.
 */
export const CODEX_EXEC_FEATURES = ["shell_tool", "unified_exec"] as const;
const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
// 기능 줄 = `이름  단계  true|false`(codex-cli 0.162.1 실측 167줄 모두) - 끝에 켜짐 칸이 없는 글(안내문 등)은 기능 줄로 읽지 않는다(#42 Codex r3).
const FEATURE_LINE = /^([a-z0-9_]+)\s+\S.*\s(?:true|false)\s*$/;

/** codex 보조 명령 하나(목록 읽기)를 두뇌와 같은 길(실행 장소 감싸개·작업 개체 상자)로 돌려 stdout 을 받는다. exit 0 이 아니면 null. */
async function codexList(cli: string, args: string[], cwd: string, env: Record<string, string>, signal?: AbortSignal): Promise<string | null> {
  let out = "";
  const r = await runStream({
    cli,
    args,
    cwd,
    env,
    stdin: "",
    timeoutSec: 60,
    inactivitySec: 60,
    signal,
    onLine: (l) => {
      if (out.length < 1_000_000) out += `${l}\n`;
    },
  });
  return r.started && r.ended === "exit" && r.exitCode === 0 && !r.truncated ? out : null;
}

/** `codex mcp list --json` → [{name, enabled}] (모양이 틀리면 null). */
export function parseMcpList(out: string): { name: string; enabled: boolean }[] | null {
  let v: unknown;
  try {
    v = JSON.parse(out);
  } catch {
    return null;
  }
  if (!Array.isArray(v)) return null;
  const rows: { name: string; enabled: boolean }[] = [];
  for (const x of v) {
    const o = x as { name?: unknown; enabled?: unknown } | null;
    if (typeof o !== "object" || o === null || typeof o.name !== "string" || typeof o.enabled !== "boolean") return null;
    rows.push({ name: o.name, enabled: o.enabled });
  }
  return rows;
}

const parseOrNull = (out: string | null): { name: string; enabled: boolean }[] | null => (out === null ? null : parseMcpList(out));

/**
 * 두뇌 실행에 붙일 격리 인자 - 켜진 사용자 MCP 서버를 하나씩 끄고(`-c mcp_servers.<이름>.enabled=false` - `-c mcp_servers={}` 는 합쳐질 뿐 비우지 못한다, 실측)
 * CODEX_DENY_FEATURES 중 이 판에 있는 것을 끈다. 그 인자로 목록을 다시 읽어 모두 꺼졌는지 확인한다. 목록을 못 읽거나·이름이 이상하거나·남은 서버가 있으면 HOLD.
 * (`--ignore-user-config` 는 쓰지 않는다 - 사용자의 Windows 샌드박스 설정(`[windows] sandbox`)까지 버려 샌드박스가 달라진다.)
 */
export async function codexIsolation(cli: string, cwd: string, env: Record<string, string>, signal?: AbortSignal, noTools = false): Promise<{ args: string[] } | { hold: string }> {
  const [mcpOut, featOut] = await Promise.all([codexList(cli, ["mcp", "list", "--json"], cwd, env, signal), codexList(cli, ["features", "list"], cwd, env, signal)]);
  const servers = mcpOut === null ? null : parseMcpList(mcpOut);
  if (servers === null) return { hold: "codex 의 MCP 서버 목록(codex mcp list --json)을 읽지 못해 사용자 MCP 서버를 끌 수 없어요 - 모델을 돌리지 않아요" };
  if (featOut === null) return { hold: "codex 의 기능 목록(codex features list)을 읽지 못해 앱·플러그인·브라우저 기능을 끌 수 없어요 - 모델을 돌리지 않아요" };
  const present = new Set(featOut.split(/\r?\n/).map((l) => FEATURE_LINE.exec(l)?.[1]).filter((x): x is string => x !== undefined));
  // 기능 줄을 하나도 못 읽었으면 모양이 바뀐 것 - 끌 기능이 없다고 보지 않는다(#42 Codex r2).
  if (present.size === 0) return { hold: "codex 기능 목록(codex features list)의 모양을 읽지 못해 앱·플러그인·브라우저 기능을 끌 수 없어요 - 모델을 돌리지 않아요" };
  const off = [...CODEX_DENY_FEATURES, ...(noTools ? CODEX_EXEC_FEATURES : [])].filter((x) => present.has(x)).flatMap((x) => ["--disable", x]);
  // 켜진 서버만 끈다 - 이미 꺼진 서버(설정 파일에 없고 플러그인 등에서 온 것)에 `-c mcp_servers.<이름>.enabled=false` 를 주면 transport 없는 서버 설정이 생겨
  // codex 가 설정을 아예 읽지 못한다(2026-10-15 실측: "invalid transport in `mcp_servers.code-review`" - 플러그인 code-review·codex_app·cua_repl).
  // 기능(플러그인·앱)을 끈 뒤의 목록에서 고른다 - 플러그인을 끄면 사라지는 서버는 건드리지 않는다.
  const mid = off.length === 0 ? servers : parseOrNull(await codexList(cli, [...off, "mcp", "list", "--json"], cwd, env, signal));
  if (mid === null) return { hold: "앱·플러그인 기능을 끈 뒤의 codex MCP 서버 목록을 읽지 못했어요 - 모델을 돌리지 않아요" };
  const on = mid.filter((s) => s.enabled);
  if (on.some((s) => !SERVER_NAME.test(s.name))) return { hold: "codex MCP 서버 이름에 안전하지 않은 글자가 있어 끌 수 없어요 - ~/.codex/config.toml 의 mcp_servers 이름을 영문·숫자·_·- 로 바꾸세요" };
  const args = [...on.flatMap((s) => ["-c", `mcp_servers.${s.name}.enabled=false`]), ...off];
  const after = parseOrNull(await codexList(cli, [...args, "mcp", "list", "--json"], cwd, env, signal));
  if (after === null) return { hold: "끄는 인자를 넣은 codex 가 MCP 서버 목록을 다시 읽지 못했어요(설정을 거절함) - 모델을 돌리지 않아요" };
  if (after.some((s) => s.enabled)) return { hold: "codex MCP 서버를 끄는 설정이 먹지 않았어요(다시 읽은 목록에 켜진 서버가 남음) - 모델을 돌리지 않아요" };
  return { args };
}

export const codexAdapter: BrainAdapter = {
  kind: "codex",
  run: publicBrainRun(async (p, task, env): Promise<BrainRun> => {
    const cli = p.cli ?? "codex";
    const mainEnv = modelEnv(env, p);
    if (mainEnv === null) return emptyRun("unavailable", "이 모델의 시크릿 저장소 API 키가 준비되지 않았어요 - 모델 설정에서 API 키를 확인하세요");
    const secrets = brainSecretValues(env, p);
    const mask = (s: string): string => maskSecrets(s, secrets);
    const childEnv = brainEnv(env, p);
    const iso = await codexIsolation(cli, task.cwd, childEnv, task.signal, p.options?.noTools === true);
    if ("hold" in iso) return { ...emptyRun("unavailable", iso.hold), providerStopped: true };
    const acc: Acc = { session: null, lastText: "", completed: false, failed: null, usage: null, events: 0 };
    const output = brainOutput(secrets);
    const r = await runStream({
      cli,
      args: [...iso.args, ...codexArgs(p)],
      cwd: task.cwd,
      env: mainEnv,
      stdin: task.prompt,
      timeoutSec: p.timeoutSec,
      inactivitySec: p.inactivitySec,
      signal: task.signal,
      onSpawn: task.onSpawn,
      onOutput: output.onOutput,
      onLine: (l) => {
        parseCodexLine(l, acc, (e) => task.onEvent?.(e), mask);
      },
    });
    const log = output.log(r);
    const stderr = output.stderr(r);
    if (!r.started) return emptyRun("unavailable", mask(`codex 를 실행하지 못했어요: ${stderr}`).slice(0, 340), log);
    // 샌드박스가 막은 패치는 JSONL 에 없으니 끝난 뒤 stderr 로그에서 찾아 도구·오류 이벤트 한 쌍씩 낸다(오류 문장은 Orbit 이 쓴다).
    const denied = brainEvents(task.onEvent, mask, task.onEvidence);
    const patchDenials = r.stderrTruncated ? 0 : readOnlyPatchDenials(r.stderr);
    // ORB-200: 읽기 전용 샌드박스가 막은 패치만 근거로 센다(정확한 stderr 줄 - 모델 글·명령 출력은 아니다).
    const tally = denialTally();
    if (p.permission === "read-only") for (let i = 0; i < patchDenials; i++) tally.add("apply_patch");
    for (let i = patchDenials; i > 0; i--) {
      const at = new Date().toISOString();
      denied({ kind: "tool", text: "apply_patch", at });
      denied({ kind: "error", text: "apply_patch: 거부 - codex 읽기 전용 샌드박스가 패치를 막았어요(writing is blocked by read-only sandbox)", at });
    }
    const u = acc.usage;
    // codex 의 input_tokens 는 캐시분을 포함하고 output_tokens 는 추론분을 포함한다 - Usage 의미(in=캐시 아닌 입력, out=추론 포함 출력)에 맞춰 겹치지 않게 센다.
    const usage = u === null || typeof u !== "object" || !known(u.input_tokens) || !known(u.output_tokens) ? null : { in: Math.max(0, num(u.input_tokens) - num(u.cached_input_tokens)), out: num(u.output_tokens), cacheRead: num(u.cached_input_tokens), cacheWrite: num(u.cache_write_input_tokens) };
    const outcome =
      r.ended === "timeout" ? "timeout" : r.ended === "inactivity" ? "inactivity" : r.ended === "cancelled" ? "cancelled" : r.truncated ? "unparseable"
        : acc.failed !== null || acc.sandboxFailure !== undefined ? "failed"
          : acc.completed ? (r.exitCode === 0 ? "completed" : "failed")
            : r.exitCode === 0 ? "unparseable" : "crash";
    task.onFinalText?.(acc.lastText);
    return {
      outcome,
      exitCode: r.exitCode,
      signal: r.signal,
      finalText: mask(acc.lastText),
      events: acc.events,
      usage,
      usageComplete: usage !== null,
      cost: { usd: null, status: "unpriced" },
      providerStopped: r.closed && r.treeStopped ? true : "unknown",
      sessionKey: acc.session,
      model: p.model,
      error: outcome === "completed" ? null : mask(acc.failed ?? acc.sandboxFailure ?? (stderr.slice(-500) || `끝남: ${r.ended}`)).slice(0, 500),
      log,
      ...(tally.list().length > 0 ? { denials: tally.list() } : {}),
    };
  }),
  probe: publicBrainProbe(async (p, env): Promise<BrainProbe> => {
    const secrets = secretValues(env);
    const childEnv = brainEnv(env, p);
    const cli = p.cli ?? "codex";
    const at = new Date().toISOString();
    const path = which(cli, lookupEnv(env));
    if (path === null) return { status: "fail", checks: [{ code: "NOT_INSTALLED", level: "error", message: `PATH 에서 ${cli} 실행 파일을 찾지 못했어요 (설치: npm i -g @openai/codex)` }], version: null, at };
    const version = await versionOfAsync(cli, childEnv, (s) => maskSecrets(s, secrets));
    // 찾기는 했는데 --version 이 실패하면 띄워도 같은 식으로 실패한다(예: 지워진 cli.js 를 부르는 낡은 .cmd 래퍼 - 2026-10-15 실측). 통과로 보지 않는다.
    if (version === null)
      return { status: "fail", checks: [{ code: "NOT_RUNNABLE", level: "error", message: `찾은 실행 파일(${path})의 \`--version\` 이 실패했어요 - 고장 난 래퍼일 수 있어요. 그 파일을 고치거나, 프로필 cli 에 codex 실행 파일의 절대 경로를 적으세요` }], version: null, at };
    return {
      status: "pass",
      checks: [
        { code: "INSTALLED", level: "info", message: `${cli} 설치됨: ${path} (${version})` },
        { code: "AUTH", level: "info", message: "로그인은 codex 자체 설정(ChatGPT 또는 API 키)을 써요" },
        { code: "NETWORK", level: "warn", message: "이 모델은 OpenAI API 로 작업 내용을 보내요(외부 전송)" },
        { code: "COST", level: "info", message: "codex 는 비용을 알려 주지 않아요 - 예산은 토큰·실행 수로 재요" },
      ],
      version,
      at,
    };
  }),
};
