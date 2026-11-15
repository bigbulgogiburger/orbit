// 일반 webhook 창구 — 사용자가 적은 http(s) 주소로 알림 JSON 을 POST 한다. 답은 받지 않는다.
// 이 PC 밖 평문 http 주소는 창구 설정 allowPlainHttp 가 있어야 보낸다(postJson 이 막는다 — core/url.ts).
// 선택 서명: secretEnv 가 있으면 본문 바이트의 HMAC-SHA256 을 `X-Orbit-Signature: sha256=<hex>` 로 붙인다(비밀 값은 환경변수에서만).
import { createHmac } from "node:crypto";
import type { App } from "../core/app.ts";
import { assertActive, shutdownSignal } from "../core/drain.ts";
import { type SendResult, classifyStatus, postJson } from "./http.ts";
import { type Channel, secretOf } from "./store.ts";

/** 바깥으로 나가는 알림 한 통(비밀을 가린 뒤). */
export type Outgoing = { id: string; kind: string; severity: string; title: string; body: string; ref: string | null; at: string };

export const webhookBody = (o: Outgoing): string => JSON.stringify({ id: o.id, kind: o.kind, severity: o.severity, title: o.title, body: o.body, ref: o.ref, at: o.at });

export const signatureOf = (secret: string, body: string): string => `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;

export async function sendWebhook(app: App, ch: Channel, o: Outgoing, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<SendResult> {
  assertActive(app);
  opts = { ...opts, signal: opts.signal === undefined ? shutdownSignal(app) : AbortSignal.any([shutdownSignal(app), opts.signal]) };
  if (typeof ch.config.url !== "string") return { status: "failed", detail: "webhook 주소가 없어요" };
  let secret: string | null = null;
  if (ch.secretEnv !== null) {
    secret = secretOf(app, ch);
    if (secret === null) return { status: "failed", detail: `비밀 환경변수 없음(${ch.secretEnv})` };
  }
  const body = webhookBody(o);
  const r = await postJson(ch.config.url, body, secret === null ? {} : { "x-orbit-signature": signatureOf(secret, body) }, { ...opts, allowPlainHttp: ch.config.allowPlainHttp === true });
  return r.ok ? classifyStatus(r.status) : r.result;
}
