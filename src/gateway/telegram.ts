// Telegram 창구 - Bot API sendMessage 로 알림을 보내고, getUpdates long polling 으로 버튼 답을 받는다.
// 메신저로는 알림과 "보류"만(D-027·G9): 승인 카드 알림에 붙는 버튼은 "보류" 하나뿐이고, 승인·거절은 로컬 웹에서만 한다.
// 버튼 답은 신원 미확인 접수다 - 본 화면 증거가 없으니 viewHash 를 쓰지 않고(명세 §5.8), 카드 id(=그 버전의 카드 줄)와
// 한 번 쓰는 불투명 토큰(nonce)으로만 대상을 묶는다. 접수만 하고 적용은 하지 않는다. 메시지 본문은 명령으로 해석하지 않는다.
// 세션 안 FIFO(먼저 기다린 것부터 풀기)를 쓰지 않는다 - 버튼마다 자기 토큰이 자기 카드만 가리킨다.
import { randomBytes } from "node:crypto";
import { type Approval, getApproval, receiveApproval } from "../approvals/approvals.ts";
import type { App } from "../core/app.ts";
import { assertActive, shutdownSignal, shuttingDown } from "../core/drain.ts";
import { audit } from "../core/audit.ts";
import { one, run, tx } from "../core/db.ts";
import { type HttpOk, type SendResult, classifyError, classifyStatus, clipUnits, postJson, postJsonRetry429, tooOften } from "./http.ts";
import { type Channel, ensureGateway, getChannel, pollOffsetFor, secretOf, setPollState } from "./store.ts";

/** 메시지 길이 상한 - Bot API sendMessage text 는 "1-4096 characters"(parse_mode 를 안 쓰니 글 그대로). UTF-16 4000 으로 자르면 어느 셈법으로도 안에 든다. */
const MAX_TEXT = 4000;
/** answerCallbackQuery text 는 "0-200 characters". */
const MAX_ANSWER = 190;
/** 버튼 토큰 기한 - 카드 기한과 24시간 중 이른 쪽. */
const NONCE_TTL_MS = 24 * 3600 * 1000;
export const POLL_TIMEOUT_SEC = 25;

const apiUrl = (ch: Channel, token: string, method: string): string => `${ch.config.apiBase ?? "https://api.telegram.org"}/bot${token}/${method}`;

// ── 보류 버튼 토큰 ──

/** 이 창구로 보낼 카드 버전에 묶인 한 번 쓰는 토큰(16바이트 hex). 버튼 콜백은 "h:" + 토큰(64바이트 이하). */
export function mintHoldNonce(app: App, ch: Channel, a: Approval): string {
  ensureGateway(app);
  const nonce = randomBytes(16).toString("hex");
  const now = app.now();
  const cap = now.getTime() + NONCE_TTL_MS;
  const cardEnd = a.expiresAt === null ? cap : new Date(a.expiresAt).getTime();
  const expiresAt = new Date(Math.min(cap, cardEnd)).toISOString();
  // 기한이 하루 넘게 지난 토큰은 치운다(쓴 것·안 쓴 것 모두 - 표가 끝없이 자라지 않게).
  run(app.db, "DELETE FROM channel_nonces WHERE expires_at < ?", new Date(now.getTime() - NONCE_TTL_MS).toISOString());
  run(
    app.db,
    "INSERT INTO channel_nonces (nonce, channel_id, approval_id, card_version, answer, created_at, expires_at) VALUES (?, ?, ?, ?, 'hold', ?, ?)",
    nonce, ch.id, a.id, a.version, now.toISOString(), expiresAt,
  );
  return nonce;
}

type NonceRow = { nonce: string; channel_id: string; approval_id: string; card_version: number; expires_at: string; used_at: string | null };

/** 토큰을 쓴다 - 이 창구 것·안 쓴 것·기한 안일 때만, 그리고 **쓴 것으로 먼저 적는다**(같은 버튼 두 번째 탭은 여기서 막힌다). */
export function consumeNonce(app: App, ch: Channel, nonce: string): { ok: true; row: NonceRow } | { ok: false; reason: string } {
  ensureGateway(app);
  return tx(app.db, () => {
    const row = one<NonceRow>(app.db, "SELECT * FROM channel_nonces WHERE nonce = ?", nonce);
    if (row === undefined || row.channel_id !== ch.id) return { ok: false, reason: "모르는 버튼이에요. 다른 알림 채널의 버튼이거나 이미 지워졌어요" };
    if (row.used_at !== null) return { ok: false, reason: "이미 쓴 버튼이에요" };
    const now = app.now().toISOString();
    if (row.expires_at <= now) return { ok: false, reason: "기한이 지난 버튼이에요" };
    const n = run(app.db, "UPDATE channel_nonces SET used_at = ? WHERE nonce = ? AND used_at IS NULL", now, nonce);
    if (n !== 1) return { ok: false, reason: "이미 쓴 버튼이에요" };
    return { ok: true, row };
  });
}

// ── 보내기 ──

export async function sendTelegram(app: App, ch: Channel, text: string, hold: Approval | null, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<SendResult> {
  assertActive(app);
  opts = { ...opts, signal: opts.signal === undefined ? shutdownSignal(app) : AbortSignal.any([shutdownSignal(app), opts.signal]) };
  const token = secretOf(app, ch);
  if (token === null) return { status: "failed", detail: `비밀 환경변수 없음(${ch.secretEnv ?? "?"})` };
  if (typeof ch.config.chatId !== "string") return { status: "failed", detail: "대화방 id 가 없어요" };
  // 미리보기 끄기는 Bot API 7.0 부터 link_preview_options 다(옛 disable_web_page_preview 는 문서에서 빠졌다 - 2026-10-15 대조).
  const payload: Record<string, unknown> = { chat_id: ch.config.chatId, text: clipUnits(text, MAX_TEXT), link_preview_options: { is_disabled: true } };
  // 버튼은 "보류" 하나뿐. 승인·거절 버튼도, 로컬 주소를 여는 URL 버튼도 두지 않는다(메신저에서 로컬 웹은 열리지 않는다).
  if (hold !== null) payload.reply_markup = { inline_keyboard: [[{ text: "보류", callback_data: `h:${mintHoldNonce(app, ch, hold)}` }]] };
  // 429(flood control)는 처리하지 않았다는 뜻 - parameters.retry_after 가 짧으면 한 번만 기다렸다 다시 보낸다(중복 아님).
  const r = await postJsonRetry429(apiUrl(ch, token, "sendMessage"), JSON.stringify(payload), {}, { ...opts, allowPlainHttp: ch.config.allowPlainHttp === true, waitOf: retryAfterOf });
  if (!r.ok) return r.result;
  if (r.status === 429) return { status: "failed", detail: tooOften(retryAfterOf(r)) };
  const res = classifyStatus(r.status);
  if (res.status !== "sent") return { status: res.status, detail: `${res.detail}${describe(r.text)}${migrated(r.text)}` };
  const ok = okOf(r.text);
  // 2xx 인데 본문을 못 읽으면(잘림·중간 장비의 HTML) 받았는지 모른다 - "실패"로 적으면 사람이 다시 보내 중복이 난다.
  if (ok === null) return { status: "ambiguous", detail: `${r.status} 응답을 읽지 못했어요 - 상대가 받았는지 몰라요(다시 보내지 않아요)` };
  return ok ? res : { status: "failed", detail: `응답이 ok 가 아니에요${describe(r.text)}` };
}

/** 응답의 ok 칸 - 읽지 못하면 null(모름). */
function okOf(text: string): boolean | null {
  try {
    const j = JSON.parse(text) as unknown;
    if (typeof j !== "object" || j === null || typeof (j as { ok?: unknown }).ok !== "boolean") return null;
    return (j as { ok: boolean }).ok;
  } catch {
    return null;
  }
}

/** 오류 응답의 parameters(ResponseParameters) - 없거나 모양이 틀리면 빈 객체. */
function paramsOf(text: string): { retry_after?: unknown; migrate_to_chat_id?: unknown } {
  try {
    const p = (JSON.parse(text) as { parameters?: unknown }).parameters;
    return typeof p === "object" && p !== null ? (p as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 429 에 기다릴 초 - 본문 parameters.retry_after(정수) 를 먼저, 없으면 Retry-After 머리. */
function retryAfterOf(r: HttpOk): number | null {
  const v = paramsOf(r.text).retry_after;
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : r.retryAfterSec;
}

/** 그룹이 supergroup 으로 옮겨 대화방 id 가 바뀌었으면 새 id 를 알려 준다(설정은 사람이 고친다 - 자동으로 바꾸지 않는다). */
function migrated(text: string): string {
  const v = paramsOf(text).migrate_to_chat_id;
  return typeof v === "number" && Number.isSafeInteger(v) ? ` - 그룹이 supergroup 으로 옮겨졌어요: 대화방 id 를 ${v} 로 고치세요` : "";
}

/** 상대가 준 설명(있으면) - 짧게. 부르는 쪽이 비밀을 가린다. */
function describe(text: string): string {
  try {
    const d = (JSON.parse(text) as { description?: unknown }).description;
    return typeof d === "string" ? `: ${d.replace(/[\u0000-\u001f\u007f]+/g, " ").slice(0, 160)}` : "";
  } catch {
    return "";
  }
}

// ── 받기(long polling) ──

type TgUser = { id?: unknown };
type TgCallback = { id?: unknown; from?: TgUser; data?: unknown };
type TgUpdate = { update_id?: unknown; callback_query?: TgCallback; message?: unknown };

/** 승인·거절을 뜻하는 버튼 모양 - 이 창구는 그런 버튼을 만든 적이 없으니 위조다. */
const FORGED = /^(?:a|r|y|n|ok|approve|approved|reject|rejected|yes|no|승인|거절)(?::|$)/i;
const HOLD = /^h:([0-9a-f]{32})$/;

export type CallbackOutcome = { ok: boolean; text: string; reason: string };

/**
 * 버튼 하나를 처리한다. 순서: ① 허용 목록 사용자인가(매번 다시 본다) ② 보류 버튼 모양인가(승인·거절 모양은 위조로 감사)
 * ③ 토큰: 이 창구 것·안 씀·기한 안 → 쓴 것으로 먼저 적기 ④ 카드가 그 버전 그대로 열려 있을 때만 보류 접수(신원 미확인, 화면 해시 없음).
 * 적용은 하지 않는다 - 효력은 웹에서 적용한 답만.
 */
export function handleCallback(app: App, ch: Channel, cq: TgCallback): CallbackOutcome {
  const from = typeof cq.from?.id === "number" || typeof cq.from?.id === "string" ? String(cq.from.id) : "";
  const data = typeof cq.data === "string" ? cq.data.slice(0, 64) : "";
  const refuse = (reason: string, kind: string, extra: Record<string, unknown> = {}): CallbackOutcome => {
    audit(app, `messenger:${ch.id}`, "gateway.callback.refused", ch.id, { why: kind, from, ...extra });
    return { ok: false, text: reason, reason: kind };
  };
  const entry = ch.allowList.find((e) => e.telegramUserId === from);
  if (entry === undefined) return refuse("허용되지 않은 사용자", "not-allowed");
  if (FORGED.test(data)) return refuse("메신저로는 승인·거절을 받지 않아요 - 보류만 돼요. 승인·거절은 Orbit 웹에서", "forged");
  const m = HOLD.exec(data);
  if (m === null) return refuse("모르는 버튼이에요", "unknown-data");
  const used = consumeNonce(app, ch, m[1] as string);
  if (!used.ok) return refuse(used.reason, "nonce");
  const row = used.row;
  let a: Approval;
  try {
    a = getApproval(app, row.approval_id);
  } catch {
    return refuse("카드를 찾지 못했어요", "no-card", { approvalId: row.approval_id });
  }
  if (a.version !== row.card_version) return refuse("카드가 새 버전으로 바뀌었어요 - Orbit 웹에서 다시 보세요", "version", { approvalId: a.id });
  if (a.status === "superseded") return refuse("카드가 새 버전으로 바뀌었어요 - Orbit 웹에서 다시 보세요", "superseded", { approvalId: a.id });
  if (a.status !== "open") return refuse(`이미 열린 카드가 아니에요(${a.status})`, "not-open", { approvalId: a.id });
  try {
    // 메신저 보류: 신원 미확인 · 본 화면 증거 없음(seenViewHash null) - 대상은 카드 id(이 버전의 줄)로만 묶는다.
    receiveApproval(app, { id: a.id, answer: "hold", personId: entry.personId, seenViewHash: null, channel: "messenger", identityVerified: false });
  } catch (e) {
    return refuse(`접수하지 못했어요: ${(e as Error).message}`.slice(0, 180), "receive", { approvalId: a.id });
  }
  audit(app, `messenger:${ch.id}`, "gateway.callback.hold", a.id, { channelId: ch.id, from, personId: entry.personId, version: a.version });
  return { ok: true, text: "보류로 접수됨 - 적용은 Orbit 웹에서 해요", reason: "held" };
}

async function answerCallback(ch: Channel, token: string, id: string, text: string, opts: { timeoutMs?: number; signal?: AbortSignal }): Promise<void> {
  await postJson(apiUrl(ch, token, "answerCallbackQuery"), JSON.stringify({ callback_query_id: id, text: clipUnits(text, MAX_ANSWER) }), {}, { ...opts, allowPlainHttp: ch.config.allowPlainHttp === true });
}

/** retryAfterSec: 429 로 기다리라는 초(받기 고리가 그만큼은 쉰다). */
export type PollResult = { ok: true; handled: number } | { ok: false; error: string; retryAfterSec?: number };

/** 멈추라는 신호가 왔나 - 함수로 읽어 처리 고리 안에서 매번 지금 값을 본다(await 사이에 바뀐다). */
const stopped = (s: AbortSignal | undefined): boolean => s?.aborted === true;

/**
 * getUpdates 를 한 번 부르고(long polling) 온 것을 처리한다. offset 은 처리할 때마다 저장한다(같은 업데이트를 두 번 처리하지 않게).
 * 메시지(글)는 명령으로 해석하지 않고 넘긴다. 꺼졌거나 없는 창구면 아무것도 하지 않는다.
 */
export async function pollTelegramOnce(app: App, channelId: string, o: { signal?: AbortSignal; timeoutSec?: number; mask?: (s: string) => string } = {}): Promise<PollResult> {
  assertActive(app);
  o = { ...o, signal: o.signal === undefined ? shutdownSignal(app) : AbortSignal.any([shutdownSignal(app), o.signal]) };
  const mask = o.mask ?? ((s: string) => s);
  let ch: Channel;
  try {
    ch = getChannel(app, channelId);
  } catch {
    return { ok: true, handled: 0 };
  }
  if (!ch.enabled || ch.kind !== "telegram") return { ok: true, handled: 0 };
  const token = secretOf(app, ch);
  if (token === null) {
    setPollState(app, ch.id, { error: `비밀 환경변수 없음(${ch.secretEnv ?? "?"})` });
    return { ok: false, error: "비밀 환경변수 없음" };
  }
  const timeoutSec = o.timeoutSec ?? POLL_TIMEOUT_SEC;
  // offset 은 봇마다 따로다 - 토큰이 다른 봇 것으로 바뀌면 0 부터(봇 번호 = 토큰 ":" 앞 숫자, 공개 값).
  const startOffset = pollOffsetFor(app, ch.id, /^(\d{1,20}):/.exec(token)?.[1] ?? "");
  const r = await postJson(apiUrl(ch, token, "getUpdates"), JSON.stringify({ offset: startOffset, timeout: timeoutSec, allowed_updates: ["callback_query", "message"] }), {}, { timeoutMs: timeoutSec * 1000 + 10_000, signal: o.signal, allowPlainHttp: ch.config.allowPlainHttp === true });
  if (o.signal?.aborted === true) return { ok: true, handled: 0 };
  if (!r.ok) {
    const err = mask(r.result.detail);
    setPollState(app, ch.id, { error: err });
    return { ok: false, error: err };
  }
  if (r.status < 200 || r.status >= 300) {
    const wait = r.status === 429 ? retryAfterOf(r) : null;
    const err = mask(`${classifyStatus(r.status).detail}${describe(r.text)}${wait === null ? "" : ` - ${wait}초 쉬어요`}`);
    setPollState(app, ch.id, { error: err });
    return wait === null ? { ok: false, error: err } : { ok: false, error: err, retryAfterSec: wait };
  }
  let updates: TgUpdate[];
  try {
    const j = JSON.parse(r.text) as { ok?: unknown; result?: unknown };
    if (j.ok !== true || !Array.isArray(j.result)) throw new Error("모양");
    updates = j.result as TgUpdate[];
  } catch {
    setPollState(app, ch.id, { error: "응답을 읽지 못했어요" });
    return { ok: false, error: "응답을 읽지 못했어요" };
  }
  let handled = 0;
  let offset = startOffset;
  for (const u of [...updates].sort((x, y) => Number(x.update_id) - Number(y.update_id))) {
    // 멈추라는 신호(창구 끔·데몬 끝)가 오면 남은 것은 처리하지 않는다 - 새 받기 고리가 같은 묶음을 받아 겹쳐 처리하지 않게.
    if (stopped(o.signal)) break;
    if (typeof u.update_id !== "number" || !Number.isSafeInteger(u.update_id) || u.update_id < offset) continue;
    offset = u.update_id + 1;
    // 처리 전에 다음 offset 을 적는다 - 처리 중에 죽어도 같은 버튼을 두 번 처리하지 않는다(토큰도 한 번 쓰기라 이중 안전).
    setPollState(app, ch.id, { offset, error: null });
    const cq = u.callback_query;
    if (cq === undefined || cq === null || typeof cq !== "object") continue; // 글 메시지는 명령이 아니다 - 읽지 않고 넘긴다
    // 허용 목록은 콜백마다 다시 읽는다(그 사이 바뀌었을 수 있다).
    let cur: Channel;
    try {
      cur = getChannel(app, ch.id);
    } catch {
      break;
    }
    // 응답을 기다리는 사이 창구를 껐으면 받지 않는다 - 끄기가 끝난 뒤에 버튼 답이 접수되지 않게(4단 리뷰 r1). offset 은 위에서 이미 넘겼다.
    if (!cur.enabled) break;
    const out = handleCallback(app, cur, cq);
    handled++;
    if (typeof cq.id === "string") {
      try {
        await answerCallback(cur, token, cq.id, mask(out.text), { signal: o.signal });
      } catch {
        /* 답 표시 실패는 접수 결과를 바꾸지 않는다 */
      }
    }
  }
  if (updates.length === 0) setPollState(app, ch.id, { error: null });
  return { ok: true, handled };
}

/** 데몬 서비스 - 켜진 telegram 창구마다 받기 고리를 하나 돌린다(켜진 것이 없으면 아무 데도 연결하지 않는다). */
export function startTelegramPoll(app: App, o: { timeoutSec?: number; syncMs?: number; mask?: (s: string) => string; enabledIds: () => string[] }): () => Promise<void> {
  const loops = new Map<string, { ctl: AbortController; done: Promise<void> }>();
  const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
    new Promise((ok) => {
      if (signal.aborted) return ok();
      const t = setTimeout(done, ms);
      function done(): void {
        clearTimeout(t);
        signal.removeEventListener("abort", done);
        ok();
      }
      signal.addEventListener("abort", done, { once: true });
    });
  const loop = async (id: string, signal: AbortSignal): Promise<void> => {
    let backoff = 0;
    while (!signal.aborted) {
      const t0 = Date.now();
      let r: PollResult;
      try {
        r = await pollTelegramOnce(app, id, { signal, timeoutSec: o.timeoutSec, mask: o.mask });
      } catch (e) {
        r = { ok: false, error: classifyError(e).detail };
      }
      if (signal.aborted) break;
      if (!r.ok) {
        backoff = Math.min(60_000, backoff === 0 ? 2_000 : backoff * 2);
        // 429 면 상대가 말한 시간만큼은 쉰다(retry_after - 다시 두드리면 더 길게 막힌다). 상한 10분.
        await sleep(Math.max(backoff, Math.min(600, r.retryAfterSec ?? 0) * 1000), signal);
        continue;
      }
      backoff = 0;
      // 상대가 기다리지 않고 바로 빈 답을 주면 1초 쉰다(헛도는 고리 방지).
      if (r.handled === 0 && Date.now() - t0 < 1000) await sleep(1000, signal);
    }
  };
  const sync = (): void => {
    if (shuttingDown(app)) return;
    let want: Set<string>;
    try {
      want = new Set(o.enabledIds());
    } catch {
      return; // DB 가 닫히는 중
    }
    for (const id of want) {
      if (loops.has(id)) continue;
      const ctl = new AbortController();
      loops.set(id, { ctl, done: loop(id, ctl.signal).catch(() => {}) });
    }
    for (const [id, l] of loops) {
      if (want.has(id)) continue;
      l.ctl.abort();
      loops.delete(id);
    }
  };
  sync();
  const timer = setInterval(sync, o.syncMs ?? 5000);
  timer.unref();
  return async () => {
    clearInterval(timer);
    const all = [...loops.values()];
    loops.clear();
    for (const l of all) l.ctl.abort();
    await Promise.all(all.map((l) => l.done));
  };
}
