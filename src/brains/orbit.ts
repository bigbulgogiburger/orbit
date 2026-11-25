// Orbit 자체 최소 두뇌 - Anthropic Messages(`/v1/messages`) 또는 OpenAI 호환(`/v1/chat/completions`) API 를 node `fetch` 로 부르는 작은 도구 루프.
// 도구는 작업공간 안 read_file·list_dir·grep·write_file·edit_file 과 허용 명령만 띄우는 run(orbit-tools.ts). 모델 이름은 프로필에 사람이 적는다(하드코딩 없음).
// 키는 허락한 환경변수 또는 이 실행의 금고 스냅샷에서 읽어 HTTP 인증 머리로만 보내고, 로그·이벤트·오류 어디에도 남기지 않는다.
// 판정: 도구 호출 없이 최종 텍스트가 오면 completed. 둘 다 없거나 길이 상한에서 잘리면 unparseable. 같은 도구·같은 인자 3번 연속·maxTurns 넘김은 failed.
// API 오류 4xx → failed(auth·bad_request), 5xx·429·연결 오류 → failed(transient). 중단(AbortSignal) → cancelled - 우리 프로세스 안이라 멈춤을 확인할 수 있다.
// 주소: https 기본. 이 PC 밖 평문 http 는 options.allowPlainHttp: true 가 있어야 부른다(core/url.ts - 키·작업 내용이 암호화 없이 나간다). 프로필은 전체 owner 만 저장한다.
import { PLAIN_HTTP_WARNING, type PlainHttp, isLoopbackHost, plainHttpOf } from "../core/url.ts";
import { MODEL_KEY_NAMES, SUBSCRIPTION_TOKEN_NAMES, maskSecrets, outputMasker, secretValues } from "../runner/secrets.ts";
import { brainEnv } from "./env.ts";
import { hasModelAddressSecrets, modelAddress, MODEL_ADDRESS_FORMAT, MODEL_ADDRESS_SECRET } from "./address.ts";
import { authOf, brainKey, brainSecretValues } from "./auth.ts";
import { type ToolContext, type ToolSpec, callTool, toolSpecs } from "./orbit-tools.ts";
import { denialTally } from "./denials.ts";
import { type ActivityTool, activityTool } from "./activity.ts";
import type { BrainAdapter } from "./registry.ts";
import { cutEvidence, publicBrainProbe } from "./output.ts";
import { BARE_COMMAND } from "./stream.ts";
import type { BrainEvent, BrainProbe, BrainProfile, BrainRun } from "./types.ts";
import type { CostStatus, Usage } from "../org/runs.ts";

const MODEL = /^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,127}$/;

export type Rates = { inPerM: number; outPerM: number; cacheReadPerM?: number; cacheWritePerM?: number };
export type OrbitConfig = {
  api: "anthropic" | "openai";
  url: string;
  host: string;
  local: boolean;
  /** 주소의 평문 http 상태 - blocked 는 설정 오류로 돌려주니 여기에는 오지 않는다. */
  plainHttp: PlainHttp;
  model: string;
  keyEnv: string;
  maxTurns: number;
  maxTokens: number;
  /** 응답 길이 상한 칸 이름 - OpenAI 공식 API 는 max_completion_tokens 만 받는다(추론 모델은 max_tokens 를 거절, 2026-10-15 실측 gpt-6-luna). 호환 서버는 max_tokens. */
  tokenField: "max_tokens" | "max_completion_tokens";
  /** OpenAI 의 reasoning_effort - 적지 않으면 보내지 않는다(모델 기본값). 도구와 함께 쓸 수 없다고 공급자가 거절하면 그 run 은 "none" 으로 한 번 다시 보낸다(openaiConv). */
  reasoningEffort: string | null;
  allowCommands: string[];
  rates: Rates | null;
  runTimeoutSec: number;
};

const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh"];
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const isRate = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** 프로필을 엄격히 읽는다. 모르는 모양이면 오류(돌리지 않는다). code 는 검진에 보일 이유 갈래(PLAIN_HTTP 등). */
export function orbitConfig(p: Pick<BrainProfile, "model" | "envAllow" | "options" | "auth">): OrbitConfig | { error: string; code?: string } {
  const o = p.options;
  const api = o.api ?? "anthropic";
  if (api !== "anthropic" && api !== "openai") return { error: "api 는 anthropic·openai 중 하나" };
  const baseUrl = o.baseUrl ?? (api === "anthropic" ? "https://api.anthropic.com" : "https://api.openai.com");
  const u = typeof baseUrl === "string" ? modelAddress(baseUrl) : null;
  if (typeof baseUrl !== "string" || u === null) return { error: MODEL_ADDRESS_FORMAT };
  if (hasModelAddressSecrets(baseUrl, u)) return { error: MODEL_ADDRESS_SECRET };
  if (o.allowPlainHttp !== undefined && typeof o.allowPlainHttp !== "boolean") return { error: "allowPlainHttp 는 참·거짓" };
  const plainHttp = plainHttpOf(u, o.allowPlainHttp === true) ?? "blocked";
  if (plainHttp === "blocked")
    return { code: "PLAIN_HTTP", error: "baseUrl 이 이 PC 밖 평문 http 다 - 키와 작업 내용이 암호화 없이 나가요. https 로 바꾸거나, 꼭 필요할 때만 options.allowPlainHttp: true 를 둬요(전체 owner)" };
  const prefix = u.pathname.replace(/\/+$/, "");
  const url = `${u.origin}${prefix.endsWith("/v1") ? prefix : `${prefix}/v1`}${api === "anthropic" ? "/messages" : "/chat/completions"}`;
  const model = o.model ?? p.model;
  if (typeof model !== "string" || !MODEL.test(model)) return { error: "모델 이름이 없어요 - 프로필 model(또는 options.model)에 사람이 적어요" };
  const keyEnv = p.auth?.mode === "vault-key" ? (api === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY") : o.keyEnv ?? (api === "anthropic" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY");
  if (typeof keyEnv !== "string" || !MODEL_KEY_NAMES.has(keyEnv) || SUBSCRIPTION_TOKEN_NAMES.has(keyEnv)) return { error: "keyEnv 는 구독 토큰을 제외한 모델 제공자 키 이름(예: ANTHROPIC_API_KEY)이어야 해요" };
  if (p.auth?.mode !== "vault-key" && !p.envAllow.includes(keyEnv)) return { error: `keyEnv ${keyEnv} 가 envAllow 에 없어요 - 이 모델에게 그 키를 허락하세요` };
  if (o.maxTurns !== undefined && !isInt(o.maxTurns, 1, 200)) return { error: "maxTurns 는 1~200 정수" };
  if (o.maxTokens !== undefined && !isInt(o.maxTokens, 1, 128_000)) return { error: "maxTokens 는 1~128000 정수" };
  if (o.runTimeoutSec !== undefined && !isInt(o.runTimeoutSec, 1, 600)) return { error: "runTimeoutSec 는 1~600 정수" };
  if (o.reasoningEffort !== undefined && (api !== "openai" || typeof o.reasoningEffort !== "string" || !REASONING_EFFORTS.includes(o.reasoningEffort))) return { error: `reasoningEffort 는 api openai 에서만, ${REASONING_EFFORTS.join("·")} 중 하나` };
  const allow = o.allowCommands ?? [];
  if (!Array.isArray(allow) || allow.length > 20 || !allow.every((c) => typeof c === "string" && BARE_COMMAND.test(c))) return { error: "allowCommands 는 명령 이름(경로 없이) 20개 이하 목록" };
  // pricing: 단가 객체면 금액을 추정한다. 글(metered·subscription_included·unknown - 예산의 값 매기는 방식)이거나 없으면 단가가 없다(unpriced).
  let rates: Rates | null = null;
  const pr = o.pricing;
  if (typeof pr === "object" && pr !== null) {
    const r = pr as Record<string, unknown>;
    if (!isRate(r.inPerM) || !isRate(r.outPerM) || (r.cacheReadPerM !== undefined && !isRate(r.cacheReadPerM)) || (r.cacheWritePerM !== undefined && !isRate(r.cacheWritePerM))) {
      return { error: "pricing 단가(inPerM·outPerM·cacheReadPerM·cacheWritePerM)는 0 이상 숫자" };
    }
    rates = { inPerM: r.inPerM, outPerM: r.outPerM, ...(r.cacheReadPerM === undefined ? {} : { cacheReadPerM: r.cacheReadPerM as number }), ...(r.cacheWritePerM === undefined ? {} : { cacheWritePerM: r.cacheWritePerM as number }) };
  } else if (pr !== undefined && typeof pr !== "string") return { error: "pricing 은 단가 객체 또는 값 매기는 방식 글" };
  // OpenAI 공식 주소면 max_completion_tokens(추론 토큰이 상한에 들어가므로 기본 상한도 넉넉히), 그 밖(호환 서버·Anthropic)은 예전 그대로.
  const openaiOfficial = api === "openai" && u.hostname.toLowerCase() === "api.openai.com";
  return {
    api,
    url,
    host: u.host,
    local: isLoopbackHost(u.hostname),
    plainHttp,
    model,
    keyEnv,
    maxTurns: (o.maxTurns as number | undefined) ?? 20,
    maxTokens: (o.maxTokens as number | undefined) ?? (openaiOfficial ? 16_384 : 4096),
    tokenField: openaiOfficial ? "max_completion_tokens" : "max_tokens",
    reasoningEffort: (o.reasoningEffort as string | undefined) ?? null,
    allowCommands: allow as string[],
    rates,
    runTimeoutSec: (o.runTimeoutSec as number | undefined) ?? 120,
  };
}

/** 금액 추정 - 단가가 있고 사용량을 다 알 때만. 모르는 칸이 있으면 unpriced(0 원이 아니다). */
export function priceOf(u: Usage | null, complete: boolean, rates: Rates | null): { usd: number | null; status: CostStatus } {
  if (u === null || !complete || rates === null) return { usd: null, status: "unpriced" };
  if ((u.cacheRead > 0 && rates.cacheReadPerM === undefined) || (u.cacheWrite > 0 && rates.cacheWritePerM === undefined)) return { usd: null, status: "unpriced" };
  const usd = (u.in * rates.inPerM + u.out * rates.outPerM + u.cacheRead * (rates.cacheReadPerM ?? 0) + u.cacheWrite * (rates.cacheWritePerM ?? 0)) / 1_000_000;
  return { usd, status: "estimated" };
}

const SYSTEM = [
  "너는 Orbit 의 작업 두뇌다. 주어진 작업공간 폴더 안에서만 일한다.",
  "도구: read_file·list_dir·grep 으로 읽고, write_file·edit_file 로 고친다(허용되면 run 으로 명령 실행). 경로는 작업공간 기준 상대 경로다.",
  "작업공간 밖 경로·.git·비밀 값은 다루지 않는다. git 명령은 쓰지 않는다.",
  "끝나면 도구를 더 부르지 말고, 무엇을 했는지 짧게 글로 답한다.",
].join("\n");

type Call = { id: string; name: string; input: unknown };
type Reply = { calls: Call[]; text: string; cut: boolean; usage: Usage | null; model: string | null };
type Conv = {
  body: () => unknown;
  parse: (data: unknown) => Reply | null;
  addResults: (data: unknown, results: { id: string; output: string; ok: boolean }[]) => void;
  /** 거절 응답(4xx)을 보고 요청을 고쳐 같은 턴을 한 번 더 보낼지 - 고쳤으면 그 이유 글, 아니면 null. */
  retryRejected?: (raw: string) => string | null;
};

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0;
/** 있어도 되고 없어도 되는 사용량 칸 - 없으면(undefined·null) 0, 있는데 셀 수 없는 값이면 NaN(→ 사용량 모름). */
const optCount = (v: unknown): number => (v === undefined || v === null ? 0 : isCount(v) ? v : Number.NaN);
/** 사용량 네 칸이 모두 셀 수 있는 값일 때만 - 하나라도 모르면 null(0 토큰·0원으로 치지 않는다, 4단 리뷰 r1). */
const usageOrNull = (u: Usage): Usage | null => ([u.in, u.out, u.cacheRead, u.cacheWrite].every((n) => Number.isFinite(n)) ? u : null);
/** 아는 종료 이유(Anthropic stop_reason) - 모르는 이유는 읽지 못한 답으로 본다. */
const ANTHROPIC_STOPS = new Set(["end_turn", "stop_sequence", "tool_use", "max_tokens"]);
/** 아는 종료 이유(OpenAI finish_reason). content_filter·옛 function_call 등 그 밖의 이유·없는 이유는 읽지 못한 답이다. */
const OPENAI_STOPS = new Set(["stop", "tool_calls", "length"]);
/** 두 API 가 도구 이름에 허용하는 모양 - 벗어난 이름은 이벤트·오류에 그대로 쓰지 않는다(이름에 넣은 거부 낱말이 증거로 읽히지 않게, 4단 리뷰 r2). */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const shownName = (name: string): string => (TOOL_NAME.test(name) ? name : "(이름이 잘못된 도구)");
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function anthropicConv(c: OrbitConfig, prompt: string, tools: ToolSpec[]): Conv {
  const messages: unknown[] = [{ role: "user", content: prompt }];
  return {
    body: () => ({ model: c.model, max_tokens: c.maxTokens, system: SYSTEM, messages, ...(tools.length === 0 ? {} : { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema })) }) }),
    parse(d) {
      if (!isObj(d) || !Array.isArray(d.content)) return null;
      const calls: Call[] = [];
      let text = "";
      for (const b of d.content as unknown[]) {
        if (!isObj(b)) continue;
        if (b.type === "text" && typeof b.text === "string") text += b.text;
        else if (b.type === "tool_use") {
          // 모양이 깨진 도구 호출을 조용히 버리면 "도구 호출 없음 → 완료"로 잘못 갈 수 있다 - 읽지 못한 답으로 본다.
          if (typeof b.id !== "string" || typeof b.name !== "string") return null;
          calls.push({ id: b.id, name: b.name, input: b.input });
        }
      }
      // 종료 이유를 모르거나(없음·새 이유) 호출과 어긋나면 읽지 못한 답이다 - 최종 글만 보고 "완료"로 가지 않는다.
      if (typeof d.stop_reason !== "string" || !ANTHROPIC_STOPS.has(d.stop_reason)) return null;
      if (d.stop_reason === "tool_use" && calls.length === 0) return null;
      if (calls.length > 0 && d.stop_reason !== "tool_use" && d.stop_reason !== "max_tokens") return null;
      const u = d.usage;
      const usage =
        isObj(u) && isCount(u.input_tokens) && isCount(u.output_tokens)
          ? usageOrNull({ in: u.input_tokens, out: u.output_tokens, cacheRead: optCount(u.cache_read_input_tokens), cacheWrite: optCount(u.cache_creation_input_tokens) })
          : null;
      return { calls, text, cut: d.stop_reason === "max_tokens", usage, model: typeof d.model === "string" ? d.model : null };
    },
    addResults(d, results) {
      messages.push({ role: "assistant", content: (d as { content: unknown }).content });
      messages.push({ role: "user", content: results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: r.output, is_error: !r.ok })) });
    },
  };
}

function openaiConv(c: OrbitConfig, prompt: string, tools: ToolSpec[]): Conv {
  const messages: unknown[] = [
    { role: "system", content: SYSTEM },
    { role: "user", content: prompt },
  ];
  let effort = c.reasoningEffort;
  return {
    body: () => ({ model: c.model, [c.tokenField]: c.maxTokens, ...(effort === null ? {} : { reasoning_effort: effort }), messages, ...(tools.length === 0 ? {} : { tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.schema } })) }) }),
    // 추론 모델의 기본 reasoning_effort 로는 chat/completions 에서 도구를 못 쓴다고 거절하는 판이 있다(2026-10-15 실측 gpt-6-luna:
    // "Function tools with reasoning_effort are not supported … set reasoning_effort to 'none'", param reasoning_effort).
    // 사람이 값을 적지 않았을 때만, 공급자가 그 칸을 짚어 거절하면 "none" 으로 한 번 다시 보낸다 - 적은 값은 바꾸지 않는다.
    retryRejected(raw) {
      if (effort !== null) return null;
      let param: unknown;
      try {
        const e = (JSON.parse(raw) as { error?: { param?: unknown } }).error;
        param = isObj(e) ? e.param : undefined;
      } catch {
        return null;
      }
      if (param !== "reasoning_effort") return null;
      effort = "none";
      return "API 가 기본 reasoning_effort 로는 도구를 쓸 수 없다고 거절해 reasoning_effort=none 으로 다시 보내요";
    },
    parse(d) {
      if (!isObj(d) || !Array.isArray(d.choices)) return null;
      const ch = d.choices[0];
      if (!isObj(ch) || !isObj(ch.message)) return null;
      const m = ch.message;
      // tool_calls 가 있는데 목록이 아니면 깨진 답이다 - 호출 없음으로 바꾸면 "완료"로 잘못 간다.
      if (m.tool_calls !== undefined && m.tool_calls !== null && !Array.isArray(m.tool_calls)) return null;
      // 옛 모양(function_call)의 호출은 읽지 않는다 - 버리면 "호출 없음 → 완료"로 잘못 간다.
      if (m.function_call !== undefined && m.function_call !== null) return null;
      const calls: Call[] = [];
      for (const tc of Array.isArray(m.tool_calls) ? (m.tool_calls as unknown[]) : []) {
        if (!isObj(tc) || typeof tc.id !== "string" || !isObj(tc.function) || typeof tc.function.name !== "string") return null; // 깨진 도구 호출은 읽지 못한 답
        let input: unknown = { __bad_json: String(tc.function.arguments ?? "").slice(0, 200) };
        try {
          input = JSON.parse(typeof tc.function.arguments === "string" ? tc.function.arguments : "{}");
        } catch {
          /* 인자 JSON 이 깨졌다 - 도구가 오류로 답한다 */
        }
        calls.push({ id: tc.id, name: tc.function.name, input });
      }
      const u = d.usage;
      // 선택 칸 prompt_tokens_details 는 없으면(undefined·null) 캐시 0, 있는데 객체가 아니면 셀 수 없는 값(→ 사용량 모름).
      const det = isObj(u) ? u.prompt_tokens_details : undefined;
      const cached = det === undefined || det === null ? 0 : isObj(det) ? optCount(det.cached_tokens) : Number.NaN;
      // OpenAI 의 prompt_tokens 는 캐시분을 포함한다 - Usage 의미(in = 캐시 아닌 입력)에 맞춰 뺀다. 필수 칸이 셀 수 없으면 사용량 모름(null).
      const usage =
        isObj(u) && isCount(u.prompt_tokens) && isCount(u.completion_tokens)
          ? usageOrNull({ in: Math.max(0, u.prompt_tokens - cached), out: u.completion_tokens, cacheRead: cached, cacheWrite: 0 })
          : null;
      if (typeof ch.finish_reason !== "string" || !OPENAI_STOPS.has(ch.finish_reason)) return null;
      // 호출과 종료 이유가 맞아야 한다 - 호출이 있으면 "tool_calls", 없으면 그 밖의 이유.
      if ((ch.finish_reason === "tool_calls") !== (calls.length > 0)) return null;
      return { calls, text: typeof m.content === "string" ? m.content : "", cut: ch.finish_reason === "length", usage, model: typeof d.model === "string" ? d.model : null };
    },
    addResults(d, results) {
      const m = ((d as { choices: { message: Record<string, unknown> }[] }).choices[0] as { message: Record<string, unknown> }).message;
      messages.push({ role: "assistant", content: m.content ?? null, tool_calls: m.tool_calls });
      for (const r of results) messages.push({ role: "tool", tool_call_id: r.id, content: r.ok ? r.output : `오류: ${r.output}` });
    },
  };
}

/** 키 순서와 상관없는 같은 모양 판별(반복 가드용). */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

const summary = (name: string, input: unknown): string => {
  if (!isObj(input)) return name;
  const target = typeof input.path === "string" ? input.path : Array.isArray(input.argv) ? input.argv.join(" ") : typeof input.pattern === "string" ? input.pattern : "";
  return `${name} ${target}`;
};

/** 모델 API 응답 본문 상한 - 넘으면 읽기를 멈추고 실패로 본다(반만 읽은 답을 쓰지 않는다). */
export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;

/** 본문을 상한까지만 읽는다. 넘으면 연결을 끊고 null. */
async function readCapped(res: Response, max = MAX_RESPONSE_BYTES): Promise<string | null> {
  if (res.body === null) return "";
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const family = (status: number): "auth" | "bad_request" | "transient" => (status === 401 || status === 403 ? "auth" : status === 408 || status === 429 || status >= 500 ? "transient" : "bad_request");

export const orbitAdapter: BrainAdapter = {
  kind: "orbit",
  async run(p, task, env): Promise<BrainRun> {
    const started = Date.now();
    const evs: string[] = [];
    let evLen = 0; // 로그 길이 상한(2MB)용
    let events = 0;
    let model: string | null = null;
    let usage: Usage | null = null;
    let usageComplete = true;
    let orphan = false;
    // ORB-200: 읽기 전용이라 Orbit 도구가 거부한 호출({denied:true})만 센다 - 도구 이름은 모델이 고른 글자라 고정 목록 밖이면 "기타".
    const tally = denialTally();
    const c = orbitConfig(p);
    const key = "error" in c ? undefined : authOf(p).mode === "vault-key" ? brainKey(p) ?? undefined : env[c.keyEnv];
    // 키 이름이 비밀 모양이 아니어도(예: 목록의 HF_TOKEN 은 걸리지만 다른 이름이 들어와도) 그 값은 늘 가린다.
    const values = [...brainSecretValues(env, p), ...(key === undefined || key.length < 4 ? [] : [key])];
    const mask = (s: string): string => maskSecrets(s, values);
    const publish = outputMasker(values);
    const emit = (kind: BrainEvent["kind"], text: string, max = Infinity, raw = cutEvidence(text, max), tool?: ActivityTool): void => {
      task.onEvidence?.({ kind, ...raw });
      events++;
      const t = cutEvidence(mask(text).trim(), max).rawText;
      if (evLen < 2_000_000) {
        evs.push(cutEvidence(mask(`[${kind}] ${text}`), max + kind.length + 3).rawText);
        evLen += t.length + 12;
      }
      task.onEvent?.({ kind, text: publish(t), at: new Date().toISOString(), ...(tool === undefined ? {} : { activityTool: tool }) });
    };
    const end = (outcome: BrainRun["outcome"], error: string | null, o: { finalText?: string; errorFamily?: BrainRun["errorFamily"] } = {}): BrainRun => ({
      outcome,
      exitCode: null,
      signal: null,
      finalText: publish(o.finalText ?? ""),
      events,
      usage,
      usageComplete: usage !== null && usageComplete,
      cost: priceOf(usage, usage !== null && usageComplete, "error" in c ? null : c.rates),
      providerStopped: orphan ? "unknown" : true,
      sessionKey: null,
      model: model === null && "error" in c ? null : publish(model ?? ("error" in c ? "" : c.model)),
      error: error === null ? null : publish(error),
      ...(o.errorFamily === undefined ? {} : { errorFamily: o.errorFamily }),
      log: publish(`${evs.join("\n")}\n`),
      ...(p.permission === "read-only" && tally.list().length > 0 ? { denials: tally.list() } : {}),
    });
    if ("error" in c) return end("unavailable", `orbit 모델 설정이 틀렸어요: ${c.error}`);
    if (key === undefined || key === "") return end("unavailable", `${c.keyEnv} 환경변수가 비어 있어요 - 데몬을 띄우는 셸에 키를 두세요`);
    const deadline = started + p.timeoutSec * 1000;
    // 도구 없는 대화(noTools - 진단·오브 꾸미기·틀 제안)에는 도구를 아예 보내지 않는다(ORB-234). 빈 목록은 칸째 뺀다(공급자가 빈 tools 를 거절하는 판이 있다).
    const tools = p.options.noTools === true ? [] : toolSpecs(c.allowCommands.length > 0);
    const conv = c.api === "anthropic" ? anthropicConv(c, task.prompt, tools) : openaiConv(c, task.prompt, tools);
    const headers: Record<string, string> =
      c.api === "anthropic" ? { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" } : { "content-type": "application/json", authorization: `Bearer ${key}` };
    const containsVaultKey = (s: string): boolean => authOf(p).mode === "vault-key" && (s.includes(key) || s.includes(JSON.stringify(key).slice(1, -1)));
    const ctx: ToolContext = {
      cwd: task.cwd,
      readOnly: p.permission === "read-only",
      allowCommands: c.allowCommands,
      env: brainEnv(env, { ...p, envAllow: [] }), // run 으로 띄우는 명령에는 모델 키도 넘기지 않는다
      signal: task.signal,
      runTimeoutSec: c.runTimeoutSec,
    };
    emit("init", `orbit ${c.api} ${c.model} @ ${c.host}`);
    const aborted = (): boolean => task.signal?.aborted === true; // 기다리는 동안 바뀐다(좁히기 없이 매번 읽는다)
    let lastKey = "";
    let streak = 0;
    let retried = false;
    for (let turn = 1; ; turn++) {
      if (aborted()) return end("cancelled", "중단됨");
      if (turn > c.maxTurns) return end("failed", `maxTurns(${c.maxTurns}) 를 넘었어요`);
      const left = deadline - Date.now();
      if (left <= 0) return end("timeout", `제한 시간(${p.timeoutSec}초)을 넘었어요`);
      const wait = Math.min(left, p.inactivitySec * 1000);
      const timer = AbortSignal.timeout(wait);
      const signal = task.signal === undefined ? timer : AbortSignal.any([task.signal, timer]);
      let status: number;
      let raw: string;
      // 요청을 보낸 뒤 이 턴의 사용량을 읽기 전에 끝나면(연결 오류·시간 초과·중단·너무 큰·깨진 응답) 이 턴의 토큰은 모른다 -
      // 앞 턴 사용량만으로 "다 앎"이 되어 예산을 통과시키지 않게(#42 Codex r1). 공급자가 거절한 응답(4xx·5xx)은 이 턴을 처리하지 않은 것으로 본다.
      const completeBefore: boolean = usageComplete;
      usageComplete = false;
      const requestBody = JSON.stringify(conv.body());
      if (containsVaultKey(requestBody)) return end("unavailable", "모델 API 키가 요청 내용에 들어 있어 실행을 멈췄어요");
      try {
        const res = await fetch(c.url, { method: "POST", headers, body: requestBody, signal, redirect: "error" });
        status = res.status;
        if (status >= 400) usageComplete = completeBefore; // 거절한 턴 - 본문이 너무 커서 아래에서 끝나도 앞 턴 상태 그대로
        const body = await readCapped(res);
        if (body === null) return end("failed", `API 응답이 너무 커요(${MAX_RESPONSE_BYTES / 1024 / 1024}MB 넘음) - 읽기를 멈췄어요`, { errorFamily: "bad_request" });
        raw = body;
      } catch (e) {
        if (aborted()) return end("cancelled", "중단됨");
        if (timer.aborted) return wait >= left ? end("timeout", `제한 시간(${p.timeoutSec}초)을 넘었어요`) : end("inactivity", `API 가 ${p.inactivitySec}초 동안 답하지 않았어요`);
        const cause = (e as { cause?: { message?: string; code?: string } }).cause;
        return end("failed", `연결 오류: ${cause?.code ?? ""} ${cause?.message ?? (e as Error).message}`.trim(), { errorFamily: "transient" });
      }
      if (status >= 400) {
        // 거절한 턴은 처리 안 된 것(사용량은 위에서 앞 상태로 되돌림) - 요청을 고칠 수 있는 거절이면 같은 턴을 한 run 에 한 번만 다시 보낸다.
        const fix = status < 500 && !retried ? (conv.retryRejected?.(raw) ?? null) : null;
        if (fix !== null) {
          retried = true;
          emit("other", fix);
          turn--;
          continue;
        }
        emit("error", `API ${status}`);
        return end("failed", mask(`API 오류 ${status}: ${raw}`).slice(0, 320), { errorFamily: family(status) });
      }
      let data: unknown;
      try {
        data = JSON.parse(raw);
      } catch {
        return end("unparseable", "API 응답이 JSON 이 아니에요");
      }
      const reply = conv.parse(data);
      if (reply === null) return end("unparseable", "API 응답 모양을 읽지 못했어요");
      if (reply.model !== null) model = reply.model;
      usageComplete = completeBefore;
      if (reply.usage === null) usageComplete = false;
      else usage = usage === null ? { ...reply.usage } : { in: usage.in + reply.usage.in, out: usage.out + reply.usage.out, cacheRead: usage.cacheRead + reply.usage.cacheRead, cacheWrite: usage.cacheWrite + reply.usage.cacheWrite };
      emit("usage", `turn ${turn}`);
      if (reply.text.trim() !== "") emit("text", reply.text, 2000);
      // 길이 상한에서 잘린 응답의 도구 호출은 인자가 덜 왔을 수 있다(예: 반만 온 write_file 내용) - 실행하지 않는다.
      if (reply.cut) return end("unparseable", reply.calls.length === 0 ? "응답이 길이 상한(maxTokens)에서 잘렸어요" : "응답이 길이 상한(maxTokens)에서 잘려 도구 호출이 온전하지 않을 수 있어요 - 실행하지 않았어요");
      if (reply.calls.length === 0) {
        if (reply.text.trim() === "") return end("unparseable", "응답에 도구 호출도 최종 답도 없어요");
        task.onFinalText?.(reply.text);
        return end("completed", null, { finalText: reply.text });
      }
      // 도구를 보내지 않은 대화(noTools)인데 공급자가 도구 호출을 돌려주면 실행하지 않고 멈춘다 - 파일을 읽어 그 결과를 다음 요청으로 내보내기 전에(ORB-234 Codex 리뷰).
      if (p.options.noTools === true) {
        for (const call of reply.calls) emit("tool", shownName(call.name));
        return end("failed", "도구 없는 대화인데 모델이 도구를 불렀어요 - 실행하지 않았어요");
      }
      const results: { id: string; output: string; ok: boolean }[] = [];
      for (const call of reply.calls) {
        if (containsVaultKey(JSON.stringify(call.input))) return end("failed", "모델 API 키가 도구 입력에 들어 있어 실행을 멈췄어요");
        const k = `${call.name}\0${stable(call.input)}`;
        streak = k === lastKey ? streak + 1 : 1;
        lastKey = k;
        if (streak >= 3) return end("failed", `반복: 같은 도구(${shownName(call.name)})를 같은 인자로 3번 연속 불렀어요`);
        const name = shownName(call.name);
        const path = isObj(call.input) ? call.input.path : undefined;
        emit("tool", summary(name, call.input), 200, undefined, activityTool(name, path, publish));
        const r = await callTool(ctx, call.name, call.input);
        if (r.orphan === true) orphan = true;
        if (r.denied === true) tally.add(call.name);
        if (!r.ok) {
          const raw = cutEvidence(r.output, 300);
          emit("error", `${shownName(call.name)}: ${r.output}`, shownName(call.name).length + 302, { ...raw, rawText: `${shownName(call.name)}: ${raw.rawText}` });
        }
        results.push({ id: call.id, output: mask(r.output), ok: r.ok });
        if (aborted()) return end("cancelled", "중단됨");
      }
      conv.addResults(data, results);
    }
  },
  probe: publicBrainProbe((p, env): BrainProbe => {
    const at = new Date().toISOString();
    const c = orbitConfig(p);
    if ("error" in c) return { status: "fail", checks: [{ code: c.code ?? "CONFIG", level: "error", message: `orbit 모델 설정이 틀렸어요: ${c.error}` }], version: null, at };
    const key = env[c.keyEnv];
    if (authOf(p).mode !== "vault-key" && (key === undefined || key === "")) return { status: "fail", checks: [{ code: "NO_KEY", level: "error", message: `${c.keyEnv} 환경변수가 비어 있어요 - 데몬을 띄우는 셸에 키를 두세요` }], version: null, at };
    const checks: BrainProbe["checks"] = [
      { code: "CONFIG", level: "info", message: `${c.api === "anthropic" ? "Anthropic Messages" : "OpenAI 호환"} · 모델 ${c.model} · 최대 ${c.maxTurns}턴` },
      { code: "KEY", level: "info", message: authOf(p).mode === "vault-key" ? "키는 실행할 때 OS 자격 증명 저장소에서 읽어 HTTP 인증 머리로만 보내요" : `키는 ${c.keyEnv} 에서 읽어요(값은 저장·기록하지 않아요)` },
      c.local
        ? { code: "NETWORK", level: "info", message: `이 PC 안 서버(${c.host})로 보내요` }
        : { code: "NETWORK", level: "warn", message: `이 모델은 ${c.host} 로 작업 내용을 보내요(외부 전송)` },
      { code: "TOOLS", level: "info", message: `도구: read_file·list_dir·grep·write_file·edit_file${c.allowCommands.length > 0 ? ` · run(${c.allowCommands.join(", ")})` : " (run 없음)"}${p.permission === "read-only" ? " - 읽기 전용이라 쓰기·run 은 거부돼요" : ""}` },
      { code: "COST", level: "info", message: c.rates === null ? "단가가 없어요 - 비용은 unpriced(토큰 수만)" : "프로필 단가로 비용을 추정해요(estimated)" },
    ];
    if (c.plainHttp === "allowed") checks.push({ code: "PLAIN_HTTP", level: "warn", message: `${PLAIN_HTTP_WARNING} - 키와 작업 내용이 그대로 보여요` });
    // 평문 http 를 명시로 허용했으면 검진 결과도 warn(돌리기는 된다 - pass·warn 은 통과) - 켜진 것이 늘 보이게.
    return { status: c.plainHttp === "allowed" ? "warn" : "pass", checks, version: "orbit-1", at };
  }),
};
