// 창구 HTTP — 바깥으로 한 번 보내고 결과를 넷으로 나눈다. 다시 보내지 않는다(재시도는 부르는 쪽도 하지 않는다).
//  · sent: 2xx — 상대가 받았다
//  · refused: 4xx — 상대가 거부했다(토큰 틀림·주소 없음·형식 틀림)
//  · ambiguous: 시간 초과·연결 끊김 — 상대가 받았는지 모른다. 중복이 나지 않게 다시 보내지 않는다
//  · failed: 그 밖(연결 거부·이름 못 찾음·5xx·다른 주소로 가라는 응답)
// 오류 글에는 주소를 넣지 않는다(토큰이 경로·주소에 들어 있을 수 있다). 부르는 쪽이 한 번 더 비밀을 가린다.
import type { DeliveryStatus } from "../notify/notify.ts";

export const SEND_TIMEOUT_MS = 10_000;
const MAX_RESPONSE = 64 * 1024;

export type SendResult = { status: DeliveryStatus; detail: string };
export type HttpOk = { ok: true; status: number; text: string };
export type HttpOutcome = HttpOk | { ok: false; result: SendResult };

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
  if (name === "TimeoutError") return { status: "ambiguous", detail: "시간 초과 — 상대가 받았는지 모른다(다시 보내지 않는다)" };
  if (name === "AbortError") return { status: "ambiguous", detail: "보내는 중에 멈췄다 — 상대가 받았는지 모른다(다시 보내지 않는다)" };
  const code = causeCode(e);
  if (NOT_SENT.has(code) || /^(?:CERT_|ERR_TLS|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_)/.test(code)) return { status: "failed", detail: `연결하지 못했다(${code})` };
  return { status: "ambiguous", detail: `연결이 끊겼다${code === "" ? "" : `(${code})`} — 상대가 받았는지 모른다(다시 보내지 않는다)` };
}

/** 응답 상태 → 결과(2xx 는 부르는 쪽이 본문까지 보고 정한다). */
export function classifyStatus(status: number): SendResult {
  if (status >= 200 && status < 300) return { status: "sent", detail: `${status}` };
  if (status >= 400 && status < 500) return { status: "refused", detail: `상대가 거부했다(${status})` };
  if (status >= 300 && status < 400) return { status: "failed", detail: `다른 주소로 가라는 응답(${status}) — 따라가지 않는다` };
  return { status: "failed", detail: `상대 서버 오류(${status})` };
}

/** JSON 을 한 번 POST 한다. 다른 주소로 가라는 응답은 따라가지 않는다. */
export async function postJson(url: string, body: string, headers: Record<string, string>, o: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<HttpOutcome> {
  const timeout = AbortSignal.timeout(o.timeoutMs ?? SEND_TIMEOUT_MS);
  const signal = o.signal === undefined ? timeout : AbortSignal.any([timeout, o.signal]);
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json; charset=utf-8", "user-agent": "orbit-gateway", ...headers }, body, redirect: "manual", signal });
    const text = await readLimited(r);
    return { ok: true, status: r.status, text };
  } catch (e) {
    return { ok: false, result: classifyError(e) };
  }
}
