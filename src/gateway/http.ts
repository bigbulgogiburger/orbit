// 창구 HTTP — 바깥으로 한 번 보내고 결과를 넷으로 나눈다. 다시 보내지 않는다(재시도는 부르는 쪽도 하지 않는다).
//  · sent: 2xx — 상대가 받았다
//  · refused: 4xx — 상대가 거부했다(토큰 틀림·주소 없음·형식 틀림)
//  · ambiguous: 시간 초과·연결 끊김 — 상대가 받았는지 모른다. 중복이 나지 않게 다시 보내지 않는다
//  · failed: 그 밖(연결 거부·이름 못 찾음·5xx·다른 주소로 가라는 응답·429 너무 자주·평문 http 막힘)
// 예외 하나: 429(너무 자주)는 상대가 "처리하지 않았다"고 확실히 말한 것이라 다시 보내도 중복이 아니다 — 기다릴 시간이 짧으면
// 한 번만 기다렸다 다시 보낸다(Telegram parameters.retry_after · Slack Retry-After, docs/research/gateway-api-check-2026-10-15.md).
// 오류 글에는 주소를 넣지 않는다(토큰이 경로·주소에 들어 있을 수 있다). 부르는 쪽이 한 번 더 비밀을 가린다.
import { sendBlockReason } from "../core/url.ts";
import { workSignal } from "../core/drain.ts";
import type { DeliveryStatus } from "../notify/notify.ts";

export const SEND_TIMEOUT_MS = 10_000;
const MAX_RESPONSE = 64 * 1024;
/** 429 뒤 한 번 다시 보내기 전에 기다려도 되는 가장 긴 시간(초) — 넘으면 기다리지 않고 failed 로 남긴다. */
export const MAX_429_WAIT_SEC = 10;

export type SendResult = { status: DeliveryStatus; detail: string; retryOnRestart?: true };
/** retryAfterSec: 응답 머리 Retry-After(초, 숫자일 때만). */
export type HttpOk = { ok: true; status: number; text: string; retryAfterSec: number | null };
export type HttpOutcome = HttpOk | { ok: false; result: SendResult };
export type PostOpts = { timeoutMs?: number; signal?: AbortSignal; allowPlainHttp?: boolean };

/** 연결이 처음부터 안 된 경우 — 상대가 받지 않은 것이 확실하다(failed). */
const NOT_SENT = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "EADDRNOTAVAIL", "ERR_INVALID_URL", "UND_ERR_INVALID_ARG"]);

function causeCode(e: unknown): string {
  const c = (e as { cause?: { code?: unknown; name?: unknown } })?.cause;
  return typeof c?.code === "string" ? c.code : "";
}

/** 응답 본문을 상한까지만 읽는다(큰 응답으로 메모리를 채우지 못하게). */
async function readLimited(r: Response): Promise<string> {
  if (r.body === null) return "";
  const reader = r.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
      if (size >= MAX_RESPONSE) {
        await reader.cancel();
        break;
      }
    }
  } catch {
    /* 본문 읽기가 끊겨도 상태 코드는 이미 받았다 */
  }
  return Buffer.concat(chunks).toString("utf8").slice(0, MAX_RESPONSE);
}

export function classifyError(e: unknown): SendResult {
  const name = (e as { name?: unknown })?.name;
  if (name === "TimeoutError") return { status: "ambiguous", detail: "시간 초과 — 상대가 받았는지 몰라요(다시 보내지 않아요)" };
  if (name === "AbortError") return { status: "ambiguous", detail: "보내는 중에 멈췄어요 — 상대가 받았는지 몰라요(다시 보내지 않아요)" };
  const code = causeCode(e);
  if (NOT_SENT.has(code) || /^(?:CERT_|ERR_TLS|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_)/.test(code)) return { status: "failed", detail: `연결하지 못했어요(${code})` };
  return { status: "ambiguous", detail: `연결이 끊겼어요${code === "" ? "" : `(${code})`} — 상대가 받았는지 몰라요(다시 보내지 않아요)` };
}

/** 응답 상태 → 결과(2xx 는 부르는 쪽이 본문까지 보고 정한다). 429 는 "처리하지 않았다"가 확실해 거부(refused)가 아니라 failed. */
export function classifyStatus(status: number): SendResult {
  if (status >= 200 && status < 300) return { status: "sent", detail: `${status}` };
  if (status === 429) return { status: "failed", detail: "너무 자주 보냈어요(429) — 상대가 처리하지 않았어요" };
  if (status >= 400 && status < 500) return { status: "refused", detail: `상대가 거부했어요(${status})` };
  if (status >= 300 && status < 400) return { status: "failed", detail: `다른 주소로 가라는 응답(${status}) — 따라가지 않아요` };
  return { status: "failed", detail: `상대 서버 오류(${status})` };
}

/** Retry-After 머리(초 숫자만 — 날짜 모양은 읽지 않는다). */
function retryAfterOf(r: Response): number | null {
  const v = r.headers.get("retry-after");
  if (v === null || !/^\d{1,6}$/.test(v.trim())) return null;
  return Number(v.trim());
}

/** JSON 을 한 번 POST 한다. 다른 주소로 가라는 응답은 따라가지 않는다. 평문 http(이 PC 밖·허용 안 함)는 보내지 않는다(failed). */
export async function postJson(url: string, body: string, headers: Record<string, string>, o: PostOpts = {}): Promise<HttpOutcome> {
  const stop = workSignal(o.signal);
  if (stop?.aborted) return { ok: false, result: { status: "failed", detail: "종료 중이라 보내지 않았어요", retryOnRestart: true } };
  const blocked = sendBlockReason(url, o.allowPlainHttp === true);
  if (blocked !== null) return { ok: false, result: { status: "failed", detail: blocked } };
  const timeout = AbortSignal.timeout(o.timeoutMs ?? SEND_TIMEOUT_MS);
  const signal = stop === undefined ? timeout : AbortSignal.any([timeout, stop]);
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json; charset=utf-8", "user-agent": "orbit-gateway", ...headers }, body, redirect: "manual", signal });
    const text = await readLimited(r);
    return { ok: true, status: r.status, text, retryAfterSec: retryAfterOf(r) };
  } catch (e) {
    return { ok: false, result: classifyError(e) };
  }
}

/**
 * postJson + 429 한 번 다시. 기다릴 시간(waitOf — 없으면 Retry-After 머리)이 MAX_429_WAIT_SEC 이하일 때만 그만큼 기다렸다 한 번 더 보낸다.
 * 두 번째도 429 이거나 더 오래 기다리라 하면 그 응답을 그대로 돌려준다(부르는 쪽이 failed 로 남긴다 — 다시 보내지 않는다).
 */
export async function postJsonRetry429(url: string, body: string, headers: Record<string, string>, o: PostOpts & { waitOf?: (r: HttpOk) => number | null } = {}): Promise<HttpOutcome> {
  o = { ...o, signal: workSignal(o.signal) };
  const r = await postJson(url, body, headers, o);
  if (!r.ok || r.status !== 429) return r;
  const wait = o.waitOf?.(r) ?? r.retryAfterSec;
  const aborted = (): boolean => o.signal?.aborted === true; // 기다리는 사이 바뀐다(좁히기 없이 매번 읽는다)
  const deferred = (): HttpOutcome => ({ ok: false, result: { status: "failed", detail: "429 뒤 종료 신호로 재시도하지 않았어요 — 미배송으로 남겨요", retryOnRestart: true } });
  if (aborted()) return deferred();
  if (wait === null || wait < 0 || wait > MAX_429_WAIT_SEC) return r;
  await new Promise<void>((done) => {
    const t = setTimeout(finish, wait * 1000);
    function finish(): void {
      clearTimeout(t);
      o.signal?.removeEventListener("abort", finish);
      done();
    }
    o.signal?.addEventListener("abort", finish, { once: true });
  });
  if (aborted()) return deferred();
  return postJson(url, body, headers, o);
}

/** 기다리라는 시간이 남은 429 결과 글. */
export const tooOften = (sec: number | null): string => `너무 자주 보냈어요(429)${sec === null ? "" : ` — ${sec}초 뒤에야 받는다고 했어요`}. 상대가 처리하지 않았고 다시 보내지 않아요`;

/** UTF-16 길이 max 안에서 자른다 — 대리 문자 쌍을 쪼개지 않는다(쪼개면 상대가 깨진 UTF-8 로 거절한다). 잘랐으면 끝에 …. */
export function clipUnits(s: string, max: number): string {
  if (s.length <= max) return s;
  let out = "";
  for (const ch of s) {
    if (out.length + ch.length > max - 1) break;
    out += ch;
  }
  return `${out}…`;
}
