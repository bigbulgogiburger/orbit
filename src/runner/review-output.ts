// 리뷰 에이전트의 구조화 출력 읽기 - 답 글(지적 JSON 이 든 글)과 사용량(토큰·금액)을 CLI 가 낸 구조에서만 읽는다(자연어에서 긁지 않는다, D-025).
// 2026-10-15 실측(빈 임시 폴더 + prompt.md):
//   Claude Code 2.1.300 `-p --output-format json` → 결과 JSON 한 덩어리 {type:"result", subtype, is_error, result(답 글), usage{input_tokens,
//     output_tokens, cache_read_input_tokens, cache_creation_input_tokens}, total_cost_usd(API 단가로 계산한 값 - 구독이면 실제 지출이 아니라 추정)}
//   codex-cli 0.162.1 `exec --json` → JSONL: thread.started → item.completed(error = 설정 경고 · agent_message · command_execution …)
//     → turn.completed{usage{input_tokens(캐시 포함), cached_input_tokens, cache_write_input_tokens, output_tokens(추론 포함)}} | turn.failed | error
// 모양이 하나라도 어긋나면 답을 못 읽은 것이다(호출하는 쪽이 failed 로 남긴다) - "지적 없음"으로 가는 길이 없다.
// 사용량은 필요한 칸이 모두 0 이상 정수일 때만 안다. 모르면 null(0 이 아니다) - 예산 원장이 usage_known=0 으로 적는다.
// claude 는 usage 와 modelUsage 합 중 큰 쪽(덜 세지 않게), 답 글이 있는데 입력·출력 토큰이 0 이면 CLI 기본값이라 모름.
// 두뇌 칸(src/brains/claude.ts·codex.ts)과 같은 뜻으로 센다(in = 캐시 아닌 입력, out = 추론 포함 출력, 캐시 읽기·쓰기 따로).
import type { AgentOutput } from "./agents.ts";
import { codexSandboxFailure } from "../brains/codex.ts";
import { maskedShort } from "./secrets.ts";
import { hasDuplicateKeys } from "./review-parse.ts";

export type ReviewUsage = { in: number; out: number; cacheRead: number; cacheWrite: number };
/** 에이전트를 부른 리뷰 한 번의 사용량. usd 는 CLI 가 알려 준 값(claude 는 추정)이고, 모르면 null 이며 상태는 unpriced. */
export type ReviewSpend = { usage: ReviewUsage | null; usd: number | null; costStatus: "estimated" | "unpriced" };
export type StructuredRead = { ok: true; text: string; spend: ReviewSpend } | { ok: false; reason: string; spend: ReviewSpend };

/** 에이전트를 불렀지만 사용량을 모르는 리뷰(평문 출력·시간 초과·잘림 등). */
export const UNKNOWN_SPEND: ReviewSpend = Object.freeze({ usage: null, usd: null, costStatus: "unpriced" }) as ReviewSpend;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const tok = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null);

function claudeUsage(u: unknown): ReviewUsage | null {
  if (!isObj(u)) return null;
  // Anthropic 의 input_tokens 는 캐시분을 빼고 센다 - 캐시 칸이 없으면 그만큼을 모르는 것이라 0 으로 채우지 않는다.
  const v = [tok(u.input_tokens), tok(u.output_tokens), tok(u.cache_read_input_tokens), tok(u.cache_creation_input_tokens)];
  if (!v.every((x): x is number => x !== null)) return null;
  return { in: v[0] as number, out: v[1] as number, cacheRead: v[2] as number, cacheWrite: v[3] as number };
}

/**
 * modelUsage(모델별 사용량 - 보조 모델·하위 에이전트 몫까지 든다)의 합. 칸이 없으면 undefined, 있는데 모양이 이상하면 null(모름).
 * usage 는 주 대화 몫만일 수 있어, 둘 중 큰 쪽을 센다(덜 세지 않게).
 */
function claudeModelUsage(m: unknown): ReviewUsage | null | undefined {
  if (m === undefined) return undefined;
  if (!isObj(m)) return null;
  let sum: ReviewUsage = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
  for (const x of Object.values(m)) {
    if (!isObj(x)) return null;
    const v = [tok(x.inputTokens), tok(x.outputTokens), tok(x.cacheReadInputTokens), tok(x.cacheCreationInputTokens)];
    if (!v.every((n): n is number => n !== null)) return null;
    sum = { in: sum.in + (v[0] as number), out: sum.out + (v[1] as number), cacheRead: sum.cacheRead + (v[2] as number), cacheWrite: sum.cacheWrite + (v[3] as number) };
  }
  return sum;
}

/** 모델이 답 글을 냈는데 입력이나 출력 토큰이 0 이면 CLI 가 기본값(0)을 채운 것이다 - 0 으로 믿지 않고 모름. */
const noZeroReply = (u: ReviewUsage | null, replied: boolean): ReviewUsage | null =>
  u !== null && replied && (u.out === 0 || u.in + u.cacheRead + u.cacheWrite === 0) ? null : u;

function codexUsage(u: unknown): ReviewUsage | null {
  if (!isObj(u)) return null;
  const input = tok(u.input_tokens);
  const cached = tok(u.cached_input_tokens);
  const out = tok(u.output_tokens);
  // input_tokens 가 캐시분까지 모두 센 입력이라, 캐시 쓰기 칸이 없는 판에서도 입력이 숨지 않는다 - 없으면 0, 있는데 이상하면 모름.
  const write = u.cache_write_input_tokens === undefined ? 0 : tok(u.cache_write_input_tokens);
  if (input === null || cached === null || out === null || write === null || cached > input) return null;
  return { in: input - cached, out, cacheRead: cached, cacheWrite: write };
}

function readClaude(stdout: string, mask: (s: string) => string): StructuredRead {
  const t = stdout.trim();
  let v: unknown;
  try {
    v = JSON.parse(t);
  } catch {
    return { ok: false, reason: "claude 출력이 결과 JSON 한 덩어리가 아니에요(--output-format json 인지 확인)", spend: UNKNOWN_SPEND };
  }
  if (!isObj(v) || v.type !== "result") return { ok: false, reason: "claude 출력에 결과(type result)가 없어요", spend: UNKNOWN_SPEND };
  if (hasDuplicateKeys(t)) return { ok: false, reason: "claude 결과에 같은 키가 두 번 나와요", spend: UNKNOWN_SPEND };
  const usd = typeof v.total_cost_usd === "number" && Number.isFinite(v.total_cost_usd) && v.total_cost_usd >= 0 ? v.total_cost_usd : null;
  const main = claudeUsage(v.usage);
  const per = claudeModelUsage(v.modelUsage);
  const usage =
    main === null || per === null ? null
      : per === undefined ? main
        : { in: Math.max(main.in, per.in), out: Math.max(main.out, per.out), cacheRead: Math.max(main.cacheRead, per.cacheRead), cacheWrite: Math.max(main.cacheWrite, per.cacheWrite) };
  const replied = typeof v.result === "string" && v.result.trim() !== "";
  const spend: ReviewSpend = { usage: noZeroReply(usage, replied), usd, costStatus: usd === null ? "unpriced" : "estimated" };
  if (v.subtype !== "success" || v.is_error !== false) return { ok: false, reason: `claude 가 성공으로 끝내지 않았어요(${maskedShort(v.subtype, mask, 40)}${v.is_error === true ? ", is_error" : ""})`, spend };
  if (typeof v.result !== "string") return { ok: false, reason: "claude 결과에 답 글(result)이 없어요", spend };
  return { ok: true, text: v.result, spend };
}

function readCodex(stdout: string, mask: (s: string) => string): StructuredRead {
  const lines = stdout.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length === 0) return { ok: false, reason: "codex 출력이 비었어요", spend: UNKNOWN_SPEND };
  let text: string | null = null;
  let failed: string | null = null;
  let open = false;
  let turns = 0;
  let usage: ReviewUsage | null = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
  for (const line of lines) {
    let o: unknown;
    try {
      o = JSON.parse(line);
    } catch {
      return { ok: false, reason: "codex 출력에 JSON 이 아닌 줄이 있어요(exec --json 인지 확인)", spend: UNKNOWN_SPEND };
    }
    if (!isObj(o) || typeof o.type !== "string") return { ok: false, reason: "codex 출력 줄이 이벤트 모양이 아니에요", spend: UNKNOWN_SPEND };
    if (hasDuplicateKeys(line)) return { ok: false, reason: "codex 이벤트에 같은 키가 두 번 나와요", spend: UNKNOWN_SPEND };
    if (o.type === "turn.started") open = true;
    else if (o.type === "turn.completed") {
      open = false;
      turns++;
      // 턴이 여럿이면 더한다(덜 세는 쪽으로 틀리지 않게). 한 턴이라도 모르면 전체를 모름으로.
      const u = codexUsage(o.usage);
      usage = usage === null || u === null ? null : { in: usage.in + u.in, out: usage.out + u.out, cacheRead: usage.cacheRead + u.cacheRead, cacheWrite: usage.cacheWrite + u.cacheWrite };
    } else if (o.type === "turn.failed") {
      open = false;
      failed = maskedShort(isObj(o.error) ? o.error.message : "turn.failed", mask, 300) || "turn.failed";
    } else if (o.type === "error") failed = maskedShort(o.message ?? "error", mask, 300) || "error";
    else if (o.type === "item.completed") {
      const sandbox = codexSandboxFailure(o.item, (s) => maskedShort(s, mask, Infinity), "review");
      if (sandbox !== null) failed = sandbox;
      if (isObj(o.item) && o.item.type === "agent_message" && typeof o.item.text === "string") text = o.item.text;
    }
  }
  // 실패를 알렸거나 턴이 안 끝났으면 그 턴의 사용량은 보고되지 않았다 - 모름.
  const spend: ReviewSpend = { usage: failed === null && !open && turns > 0 ? noZeroReply(usage, text !== null && text.trim() !== "") : null, usd: null, costStatus: "unpriced" };
  if (failed !== null) return { ok: false, reason: `codex 가 실패를 알렸어요: ${maskedShort(failed, mask, 300)}`, spend };
  if (turns === 0 || open) return { ok: false, reason: "codex 턴이 끝나지 않았어요(turn.completed 없음)", spend };
  if (text === null) return { ok: false, reason: "codex 답 글(agent_message)이 없어요", spend };
  return { ok: true, text, spend };
}

/** 구조화 출력에서 답 글과 사용량을 읽는다. 답 글의 지적 JSON 은 호출하는 쪽이 parseReviewOutput 으로 따로 엄격히 읽는다. */
export function readStructuredOutput(kind: Exclude<AgentOutput, "text">, stdout: string, mask: (s: string) => string = (s) => s): StructuredRead {
  return kind === "claude-json" ? readClaude(stdout, mask) : readCodex(stdout, mask);
}

/**
 * 두뇌 run 의 사용량에 그 run 안에서 부른 리뷰의 사용량을 더한다(위임 → 리뷰). 리뷰를 안 불렀으면(null) 그대로.
 * 둘 중 하나라도 모르면 모름 - 아는 쪽만 세어 덜 적지 않는다. 금액도 둘 다 알 때만 더한다.
 */
export function addReviewSpend<S extends string>(
  base: { usage: ReviewUsage | null; usd: number | null; costStatus: S },
  rv: ReviewSpend | null,
): { usage: ReviewUsage | null; usd: number | null; costStatus: S | ReviewSpend["costStatus"] } {
  if (rv === null) return base;
  const a = base.usage;
  const b = rv.usage;
  const usage = a === null || b === null ? null : { in: a.in + b.in, out: a.out + b.out, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite };
  const usd = base.usd === null || rv.usd === null ? null : base.usd + rv.usd;
  // 구독으로 셈하는 두뇌면 그 표시는 그대로 둔다(원장이 금액 합계와 따로 센다). 그 밖에는 금액을 모르면 unpriced, 알면 리뷰 쪽이 추정이라 estimated.
  const costStatus = (base.costStatus as string) === "subscription" ? base.costStatus : usd === null ? "unpriced" : "estimated";
  return { usage, usd, costStatus };
}
