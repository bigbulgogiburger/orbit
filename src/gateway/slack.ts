// Slack 창구 — incoming webhook 으로 알림만 보낸다(답 받기 없음). webhook 주소 자체가 비밀이라 환경변수(secretEnv)에서만 읽는다.
// 근거(2026-10-15 대조, docs/research/gateway-api-check-2026-10-15.md): 본문은 {"text": …} JSON POST, 성공은 200 + 글 "ok",
// 오류는 400·403·404·410 등 + 글 오류 이름. 같은 채널에 초당 1통(짧은 몰림 허용), 넘으면 429 + Retry-After(초).
// text 는 4,000자 이하를 권하고 40,000자를 넘으면 Slack 이 자른다. link_names 를 보내지 않으니 글 속 "@here" 는 호출이 되지 않는다.
import type { App } from "../core/app.ts";
import { assertActive, shutdownSignal } from "../core/drain.ts";
import { type SendResult, classifyStatus, postJsonRetry429, tooOften } from "./http.ts";
import { type Channel, secretOf } from "./store.ts";

/** Slack 이 권하는 text 길이 상한. */
export const SLACK_MAX_TEXT = 4000;

/**
 * Slack 은 글 안의 `<!channel>`·`<@U…>`·`<주소|글자>` 를 전체 호출·사람 호출·숨은 링크로 읽는다. 알림 글은 자료라
 * (트래커 제목·두뇌 출력이 섞일 수 있다) Slack 이 시키는 대로 `&`·`<`·`>` 세 글자를 바꿔 그대로 글자로 보이게 한다.
 */
export const slackEscape = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 바꾼 뒤 길이가 상한(SLACK_MAX_TEXT) 안이 되게 글자 단위로 자른다 — 바꾼 글(&amp; 등)이나 대리 문자 쌍을 중간에서 쪼개지 않는다. */
export function slackText(raw: string, max = SLACK_MAX_TEXT): string {
  const all = slackEscape(raw);
  if (all.length <= max) return all;
  let out = "";
  for (const ch of raw) {
    const e = slackEscape(ch);
    if (out.length + e.length > max - 1) break;
    out += e;
  }
  return `${out}…`;
}

export async function sendSlack(app: App, ch: Channel, text: string, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<SendResult> {
  assertActive(app);
  opts = { ...opts, signal: opts.signal === undefined ? shutdownSignal(app) : AbortSignal.any([shutdownSignal(app), opts.signal]) };
  const url = secretOf(app, ch);
  if (url === null) return { status: "failed", detail: `비밀 환경변수 없음(${ch.secretEnv ?? "?"})` };
  let ok = false;
  try {
    const u = new URL(url);
    ok = (u.protocol === "https:" || u.protocol === "http:") && u.username === "" && u.password === "";
  } catch {
    ok = false;
  }
  // 값을 오류 글에 넣지 않는다 — 주소가 곧 비밀이다.
  if (!ok) return { status: "failed", detail: `비밀 환경변수(${ch.secretEnv ?? "?"}) 값이 http(s) 주소가 아니에요` };
  // 평문 http(이 PC 밖)는 창구 설정 allowPlainHttp 가 있어야 보낸다(postJson 이 막고 이유를 돌려준다).
  const r = await postJsonRetry429(url, JSON.stringify({ text: slackText(text) }), {}, { ...opts, allowPlainHttp: ch.config.allowPlainHttp === true });
  if (!r.ok) return r.result;
  if (r.status === 429) return { status: "failed", detail: tooOften(r.retryAfterSec) };
  const res = classifyStatus(r.status);
  // 오류 이름(invalid_payload·channel_not_found 등)은 Slack 이 정한 짧은 글 — 주소(비밀)는 들어 있지 않다.
  if (res.status !== "sent") {
    const why = /^[a-z_]{2,60}$/.test(r.text.trim()) ? `: ${r.text.trim()}` : "";
    return { status: res.status, detail: `${res.detail}${why}` };
  }
  return res;
}
