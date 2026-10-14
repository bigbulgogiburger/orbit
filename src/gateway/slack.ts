// Slack 창구 — incoming webhook 으로 알림만 보낸다(답 받기 없음). webhook 주소 자체가 비밀이라 환경변수(secretEnv)에서만 읽는다.
import type { App } from "../core/app.ts";
import { type SendResult, classifyStatus, postJson } from "./http.ts";
import { type Channel, secretOf } from "./store.ts";

/**
 * Slack 은 글 안의 `<!channel>`·`<@U…>`·`<주소|글자>` 를 전체 호출·사람 호출·숨은 링크로 읽는다. 알림 글은 자료라
 * (트래커 제목·두뇌 출력이 섞일 수 있다) Slack 이 시키는 대로 `&`·`<`·`>` 세 글자를 바꿔 그대로 글자로 보이게 한다.
 */
export const slackEscape = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export async function sendSlack(app: App, ch: Channel, text: string, opts: { timeoutMs?: number } = {}): Promise<SendResult> {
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
  if (!ok) return { status: "failed", detail: `비밀 환경변수(${ch.secretEnv ?? "?"}) 값이 http(s) 주소가 아니다` };
  const r = await postJson(url, JSON.stringify({ text: slackEscape(text) }), {}, opts);
  return r.ok ? classifyStatus(r.status) : r.result;
}
