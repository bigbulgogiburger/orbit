// 알림 창구 저장소 - 창구(telegram·slack·webhook) 설정 · 주의력 예산(하루 비긴급 상한) · 묶음 대기열.
// 비밀은 값이 아니라 환경변수 **이름**(secret_env)만 남긴다. 값은 보낼 때 app.env 에서 읽고 DB·감사·화면·로그에 쓰지 않는다.
// 창구는 기본 꺼짐이다(D-027). 켜고 끄기·고치기·지우기는 이 PC 전체 설정이라 전체 owner 만 한다(부르는 쪽 API 가 막는다).
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, jsonCol, migrate, one, run, tx } from "../core/db.ts";
import { OrbitError, intIn, oneOfValue, text } from "../core/errors.ts";
import { type PlainHttp, plainHttpOf, plainHttpOfText } from "../core/url.ts";
import { getPerson } from "../org/projects.ts";
import { readSecret } from "../runner/secrets.ts";

export const CHANNEL_KINDS = ["telegram", "slack", "webhook"] as const;
export type ChannelKind = (typeof CHANNEL_KINDS)[number];

/** 하루(UTC) 비긴급(info·warn) 배송 상한 기본값 - 창구마다 바꿀 수 있다. 긴급은 상한 밖. */
export const DEFAULT_DAILY_CAP = 20;
export const MAX_DAILY_CAP = 1000;
export const DEFAULT_TELEGRAM_API = "https://api.telegram.org";
const MAX_ALLOW = 50;

/** 메신저 사용자 → Orbit 사람. 허용 목록 밖 사용자의 버튼은 받지 않는다. */
export type AllowEntry = { telegramUserId: string; personId: string };
/**
 * 비밀이 아닌 설정만. webhook url · telegram chatId·apiBase · 하루 상한 · 평문 http 허용(allowPlainHttp, 켰을 때만 true).
 * allowPlainHttp 는 이 PC 밖 http 주소로 보내는 것을 명시로 허락한다(폐쇄망 등) - 없으면 그런 주소로는 보내지 않는다(core/url.ts).
 */
export type ChannelConfig = { url?: string; chatId?: string; apiBase?: string; dailyCap: number; allowPlainHttp?: boolean };

export type Channel = {
  id: string;
  kind: ChannelKind;
  name: string;
  config: ChannelConfig;
  /** 비밀이 든 환경변수 이름(값 아님). slack·telegram 은 꼭 있어야 하고 webhook 은 서명할 때만. */
  secretEnv: string | null;
  enabled: boolean;
  allowList: AllowEntry[];
  createdAt: string;
  updatedAt: string;
  pollOffset: number;
  polledAt: string | null;
  pollError: string | null;
  testAt: string | null;
  testStatus: string | null;
  testDetail: string | null;
};

export function ensureGateway(app: App): void {
  migrate(app.db, "gateway", [
    `CREATE TABLE channels (
       id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN (${CHANNEL_KINDS.map((k) => `'${k}'`).join(",")})),
       name TEXT NOT NULL UNIQUE, config TEXT NOT NULL DEFAULT '{}', secret_env TEXT,
       enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)), allow_list TEXT NOT NULL DEFAULT '[]',
       created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
       poll_offset INTEGER NOT NULL DEFAULT 0, polled_at TEXT, poll_error TEXT,
       test_at TEXT, test_status TEXT, test_detail TEXT);
     CREATE TABLE channel_nonces (
       nonce TEXT PRIMARY KEY CHECK (length(nonce) = 32), channel_id TEXT NOT NULL, approval_id TEXT NOT NULL, card_version INTEGER NOT NULL,
       answer TEXT NOT NULL DEFAULT 'hold' CHECK (answer = 'hold'), created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT);
     CREATE INDEX channel_nonces_expires ON channel_nonces(expires_at);
     CREATE TABLE attention (
       channel_id TEXT NOT NULL, date TEXT NOT NULL, non_urgent_sent INTEGER NOT NULL DEFAULT 0, urgent_sent INTEGER NOT NULL DEFAULT 0,
       cap INTEGER NOT NULL, digest_at TEXT, PRIMARY KEY (channel_id, date));
     CREATE TABLE channel_digest (
       channel_id TEXT NOT NULL, notification_id TEXT NOT NULL, queued_at TEXT NOT NULL, PRIMARY KEY (channel_id, notification_id));`,
    // 받기 offset 이 어느 봇 것인지(봇 번호 = 토큰 앞 숫자, 공개 값 - 비밀 부분은 남기지 않는다).
    "ALTER TABLE channels ADD COLUMN poll_bot TEXT",
  ]);
}

const sv = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));

function toChannel(r: Record<string, unknown>): Channel {
  const cfg = jsonCol<Partial<ChannelConfig>>(r.config, {});
  return {
    id: String(r.id),
    kind: String(r.kind) as ChannelKind,
    name: String(r.name),
    config: { ...cfg, dailyCap: typeof cfg.dailyCap === "number" ? cfg.dailyCap : DEFAULT_DAILY_CAP },
    secretEnv: sv(r.secret_env),
    enabled: Number(r.enabled) === 1,
    allowList: jsonCol<AllowEntry[]>(r.allow_list, []),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    pollOffset: Number(r.poll_offset ?? 0),
    polledAt: sv(r.polled_at),
    pollError: sv(r.poll_error),
    testAt: sv(r.test_at),
    testStatus: sv(r.test_status),
    testDetail: sv(r.test_detail),
  };
}

export function getChannel(app: App, id: string): Channel {
  ensureGateway(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM channels WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", "알림 채널이 없어요 - 목록에서 채널을 다시 골라 주세요");
  return toChannel(r);
}

export function listChannels(app: App, o: { enabledOnly?: boolean; kind?: ChannelKind } = {}): Channel[] {
  ensureGateway(app);
  const where: string[] = [];
  const args: string[] = [];
  if (o.enabledOnly === true) where.push("enabled = 1");
  if (o.kind !== undefined) (where.push("kind = ?"), args.push(o.kind));
  return all<Record<string, unknown>>(app.db, `SELECT * FROM channels ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at`, ...args).map(toChannel);
}

// ── 입력 검사 ──

/** 비밀 환경변수 이름 - Orbit 이 읽는 비밀은 ORBIT_ 로 시작하는 대문자 이름뿐이다(runner/secrets.ts readSecret 과 같은 규칙). */
const SECRET_ENV = /^ORBIT_[A-Z0-9_]{1,60}$/;

function secretEnvOf(v: unknown): string | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || !SECRET_ENV.test(v)) throw new OrbitError("BAD_INPUT", "비밀은 값이 아니라 환경변수 이름으로 적어요. 이름은 ORBIT_ 로 시작하는 대문자예요. 예: ORBIT_TELEGRAM_TOKEN");
  return v;
}

/** 사용자가 적은 주소 - http(s) 만, 사용자·비밀번호 칸 없음, 500자 이하. allowPlainHttp 를 주면 평문 http 규칙(core/url.ts)도 본다. */
export function httpUrl(v: unknown, what: string, allowPlainHttp?: boolean): string {
  const s = text(v, what, { max: 500 });
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new OrbitError("BAD_INPUT", `${what}: 주소 모양이 아니에요`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new OrbitError("BAD_INPUT", `${what}: http(s) 주소만 쓸 수 있어요`);
  if (u.username !== "" || u.password !== "") throw new OrbitError("BAD_INPUT", `${what}에 사용자·비밀번호를 넣지 않아요 - 비밀은 환경변수 이름으로 넣어 주세요`);
  if (allowPlainHttp !== undefined && plainHttpOf(u, allowPlainHttp) === "blocked")
    throw new OrbitError("BAD_INPUT", `${what}: 평문 http 주소예요. 토큰·내용이 암호화 없이 나가요. https 로 적어 주세요. 폐쇄망 등 꼭 필요할 때만 '평문 http 허용(allowPlainHttp)'을 함께 켜요`);
  return s;
}

const CHAT_ID = /^(?:-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{4,31})$/;
const CONFIG_KEYS: Readonly<Record<ChannelKind, readonly string[]>> = {
  webhook: ["url", "dailyCap", "allowPlainHttp"],
  slack: ["dailyCap", "allowPlainHttp"],
  telegram: ["chatId", "apiBase", "dailyCap", "allowPlainHttp"],
};

/**
 * 설정을 엄격히 읽는다. 주소(webhook url·telegram apiBase)는 새로 적을 때만 평문 http 규칙으로 막는다 - 고치기에서 주소가 그대로면
 * (예: 상한만 바꿈·허용 끄기) 다시 막지 않고 보낼 때 다시 본다(그때 막히면 failed + 이유, 화면에 "막힘"). prev 는 지금 설정(고치기일 때).
 */
function configOf(kind: ChannelKind, v: unknown, prev?: ChannelConfig): ChannelConfig {
  if (v === undefined || v === null) v = {};
  if (typeof v !== "object" || Array.isArray(v)) throw new OrbitError("BAD_INPUT", "설정은 객체여야 해요");
  const input = v as Record<string, unknown>;
  const unknownField = Object.keys(input).findIndex(k => !CONFIG_KEYS[kind].includes(k));
  if (unknownField !== -1) throw new OrbitError("BAD_INPUT", `${unknownField + 1}번째 설정 칸을 확인해 주세요 - 비밀은 환경변수 이름으로 연결해 주세요`);
  const c: Record<string, unknown> = { ...prev, ...input };
  const out: ChannelConfig = { dailyCap: c.dailyCap === undefined || c.dailyCap === null || c.dailyCap === "" ? DEFAULT_DAILY_CAP : intIn(c.dailyCap, "하루 상한", 0, MAX_DAILY_CAP) };
  if (c.allowPlainHttp !== undefined && c.allowPlainHttp !== null && typeof c.allowPlainHttp !== "boolean") throw new OrbitError("BAD_INPUT", "평문 http 허용(allowPlainHttp)은 참·거짓이어야 해요");
  const plain = c.allowPlainHttp === true;
  if (plain) out.allowPlainHttp = true;
  /** 새로 적은 주소만 평문 규칙을 본다(고치기에서 그대로면 undefined - 보낼 때 본다). */
  const rule = (now: unknown, before: string | undefined): boolean | undefined => (prev !== undefined && now === before ? undefined : plain);
  if (kind === "webhook") out.url = httpUrl(c.url, "webhook 주소", rule(c.url, prev?.url));
  if (kind === "telegram") {
    const chat = typeof c.chatId === "number" ? String(c.chatId) : c.chatId;
    if (typeof chat !== "string" || !CHAT_ID.test(chat)) throw new OrbitError("BAD_INPUT", "대화방 id(chatId)는 숫자나 @채널이름이어야 해요. 그룹 대화방 id 는 - 로 시작해요");
    out.chatId = chat;
    out.apiBase = c.apiBase === undefined || c.apiBase === null || c.apiBase === "" ? DEFAULT_TELEGRAM_API : httpUrl(c.apiBase, "API 기준 주소", rule(c.apiBase, prev?.apiBase)).replace(/\/+$/, "");
  }
  return out;
}

function allowListOf(app: App, kind: ChannelKind, v: unknown): AllowEntry[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_ALLOW) throw new OrbitError("BAD_INPUT", `허용 사용자는 ${MAX_ALLOW}명 이하 목록이어야 해요`);
  if (v.length > 0 && kind !== "telegram") throw new OrbitError("BAD_INPUT", "허용 사용자 매핑은 답을 받는 알림 채널(telegram)에만 둬요");
  const seen = new Set<string>();
  return v.map((e: unknown, i: number) => {
    if (typeof e !== "object" || e === null) throw new OrbitError("BAD_INPUT", "허용 사용자는 {telegramUserId, personId} 모양이어야 해요");
    const x = e as Record<string, unknown>;
    const uid = typeof x.telegramUserId === "number" && Number.isSafeInteger(x.telegramUserId) ? String(x.telegramUserId) : x.telegramUserId;
    if (typeof uid !== "string" || !/^\d{1,20}$/.test(uid)) throw new OrbitError("BAD_INPUT", "메신저 사용자 id 는 숫자여야 해요");
    if (seen.has(uid)) throw new OrbitError("BAD_INPUT", `${i + 1}번째 허용 사용자가 앞에 이미 있어요 - 각 사용자는 한 번만 적어 주세요`);
    seen.add(uid);
    const personId = text(x.personId, "사람", { max: 40 });
    try { return { telegramUserId: uid, personId: getPerson(app, personId).id }; }
    catch (e) {
      if (!(e instanceof OrbitError) || e.code !== "NOT_FOUND") throw e;
      throw new OrbitError("NOT_FOUND", `${i + 1}번째 허용 사용자가 없어요 - Orbit 사용자 목록에서 다시 골라 주세요`);
    }
  });
}

function requireSecret(kind: ChannelKind, secretEnv: string | null): void {
  if (secretEnv === null && kind !== "webhook") throw new OrbitError("BAD_INPUT", `${kind} 알림 채널은 비밀(토큰·주소)이 든 환경변수 이름이 꼭 있어야 해요`);
}

// ── 만들기·고치기·지우기 ──

export type ChannelInput = { kind: unknown; name: unknown; config?: unknown; secretEnv?: unknown; allowList?: unknown };

export function createChannel(app: App, i: ChannelInput, actor: string): Channel {
  ensureGateway(app);
  const kind = oneOfValue(i.kind, CHANNEL_KINDS, "알림 채널 종류");
  const name = text(i.name, "알림 채널 이름", { max: 60 });
  const config = configOf(kind, i.config);
  const secretEnv = secretEnvOf(i.secretEnv);
  requireSecret(kind, secretEnv);
  const allowList = allowListOf(app, kind, i.allowList);
  const id = newId("chn", app.now());
  const at = app.now().toISOString();
  return tx(app.db, () => {
    if (one(app.db, "SELECT 1 FROM channels WHERE name = ?", name) !== undefined) throw new OrbitError("CONFLICT", "같은 이름의 알림 채널이 있어요 - 다른 이름을 써 주세요");
    run(
      app.db,
      "INSERT INTO channels (id, kind, name, config, secret_env, enabled, allow_list, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)",
      id, kind, name, JSON.stringify(config), secretEnv, JSON.stringify(allowList), at, at,
    );
    audit(app, actor, "channel.create", id, { kind, name, secretEnv, ...(config.allowPlainHttp === true ? { plainHttp: true } : {}) });
    app.bus.emit("channel", { id });
    return getChannel(app, id);
  });
}

export type ChannelPatch = { name?: unknown; config?: unknown; secretEnv?: unknown; enabled?: unknown; allowList?: unknown };

/** 고친다. config 는 지금 값 위에 덮어 다시 검사한다. secretEnv 에 null·"" 을 주면 지운다(webhook 만 가능). */
export function updateChannel(app: App, id: string, p: ChannelPatch, actor: string): Channel {
  ensureGateway(app);
  return tx(app.db, () => {
    const cur = getChannel(app, id);
    const name = p.name === undefined ? cur.name : text(p.name, "알림 채널 이름", { max: 60 });
    if (name !== cur.name && one(app.db, "SELECT 1 FROM channels WHERE name = ? AND id <> ?", name, id) !== undefined) throw new OrbitError("CONFLICT", "같은 이름의 알림 채널이 있어요 - 다른 이름을 써 주세요");
    let config = cur.config;
    if (p.config !== undefined) {
      if (typeof p.config !== "object" || p.config === null || Array.isArray(p.config)) throw new OrbitError("BAD_INPUT", "설정은 객체여야 해요");
      config = configOf(cur.kind, p.config, cur.config);
    }
    const secretEnv = p.secretEnv === undefined ? cur.secretEnv : secretEnvOf(p.secretEnv);
    requireSecret(cur.kind, secretEnv);
    if (p.enabled !== undefined && typeof p.enabled !== "boolean") throw new OrbitError("BAD_INPUT", "켜짐은 참·거짓이어야 해요");
    const enabled = p.enabled === undefined ? cur.enabled : p.enabled;
    const allowList = p.allowList === undefined ? cur.allowList : allowListOf(app, cur.kind, p.allowList);
    run(
      app.db,
      "UPDATE channels SET name = ?, config = ?, secret_env = ?, enabled = ?, allow_list = ?, updated_at = ? WHERE id = ?",
      name, JSON.stringify(config), secretEnv, enabled ? 1 : 0, JSON.stringify(allowList), app.now().toISOString(), id,
    );
    // 감사에는 바꾼 칸 이름과 켜짐·허용 사용자 수만 - 설정 값은 남기지 않는다.
    audit(app, actor, "channel.update", id, {
      fields: Object.keys(p).filter((k) => (p as Record<string, unknown>)[k] !== undefined),
      enabled,
      allowCount: allowList.length,
      ...(config.allowPlainHttp === true ? { plainHttp: true } : {}),
    });
    app.bus.emit("channel", { id });
    return getChannel(app, id);
  });
}

export function deleteChannel(app: App, id: string, actor: string): void {
  ensureGateway(app);
  tx(app.db, () => {
    const cur = getChannel(app, id);
    run(app.db, "DELETE FROM channels WHERE id = ?", id);
    run(app.db, "DELETE FROM channel_nonces WHERE channel_id = ?", id);
    run(app.db, "DELETE FROM attention WHERE channel_id = ?", id);
    run(app.db, "DELETE FROM channel_digest WHERE channel_id = ?", id);
    audit(app, actor, "channel.delete", id, { kind: cur.kind, name: cur.name });
    app.bus.emit("channel", { id });
  });
}

/** 비밀 환경변수가 지금 데몬 환경에 있는가(값은 돌려주지 않는다). */
export function secretPresent(app: App, ch: Channel): boolean {
  if (ch.secretEnv === null) return false;
  try {
    return readSecret(ch.secretEnv, app.env) !== null;
  } catch {
    return false;
  }
}

/** 창구 비밀 값을 읽는다. 없으면 null - 부르는 쪽이 failed("비밀 환경변수 없음")로 남긴다. */
export function secretOf(app: App, ch: Pick<Channel, "secretEnv">): string | null {
  if (ch.secretEnv === null) return null;
  try {
    return readSecret(ch.secretEnv, app.env);
  } catch {
    return null;
  }
}

/** Read current channel secrets for redaction, including disabled channels that can appear in older logs. */
export function channelSecretValues(app: App): string[] {
  if (!one(app.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'channels'")) return [];
  const names = all<{ secret_env: string }>(app.db, "SELECT DISTINCT secret_env FROM channels WHERE secret_env IS NOT NULL");
  return names.map(({ secret_env }) => secretOf(app, { secretEnv: secret_env })).filter((v): v is string => v !== null && v.length >= 4);
}

/**
 * 이 창구가 보내는 곳의 평문 http 상태 - 목록·CLI 에 "평문 http(허용됨)"·"막힘(보내지 않음)"을 보인다. 주소 글은 돌려주지 않는다.
 * Slack 은 주소가 비밀이라 값이 있을 때만 스킴을 본다(값은 내보내지 않는다). 모르면 null.
 */
export function channelPlainHttp(app: App, ch: Channel): PlainHttp | null {
  const allow = ch.config.allowPlainHttp === true;
  if (ch.kind === "webhook") return typeof ch.config.url === "string" ? plainHttpOfText(ch.config.url, allow) : null;
  if (ch.kind === "telegram") return plainHttpOfText(ch.config.apiBase ?? DEFAULT_TELEGRAM_API, allow);
  const v = secretOf(app, ch);
  return v === null ? null : plainHttpOfText(v, allow);
}

// ── 주의력 예산(D-019) - 창구마다 UTC 하루 비긴급 상한. 넘으면 묶음 대기열에 쌓고 틱에 한 통으로 요약한다. ──

export const utcDate = (d: Date): string => d.toISOString().slice(0, 10);

export type AttentionToday = { date: string; nonUrgentSent: number; urgentSent: number; cap: number; digestAt: string | null; queued: number };

export function attentionToday(app: App, ch: Channel): AttentionToday {
  ensureGateway(app);
  const date = utcDate(app.now());
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM attention WHERE channel_id = ? AND date = ?", ch.id, date);
  const queued = Number(one<{ n: number }>(app.db, "SELECT COUNT(*) AS n FROM channel_digest WHERE channel_id = ?", ch.id)?.n ?? 0);
  return {
    date,
    nonUrgentSent: Number(r?.non_urgent_sent ?? 0),
    urgentSent: Number(r?.urgent_sent ?? 0),
    cap: ch.config.dailyCap,
    digestAt: sv(r?.digest_at),
    queued,
  };
}

/**
 * 보낼 자리를 하나 잡는다. 긴급은 상한 밖이라 늘 보내고 예외 횟수만 센다. 비긴급은 오늘 상한 안이면 보내고, 넘으면 "queue".
 * 덩어리 하나로 세고 늘린다(동시에 와도 상한을 넘지 않게).
 */
export function takeSlot(app: App, ch: Channel, urgent: boolean): "send" | "queue" {
  ensureGateway(app);
  const date = utcDate(app.now());
  return tx(app.db, () => {
    run(app.db, "INSERT INTO attention (channel_id, date, cap) VALUES (?, ?, ?) ON CONFLICT(channel_id, date) DO UPDATE SET cap = excluded.cap", ch.id, date, ch.config.dailyCap);
    if (urgent) {
      run(app.db, "UPDATE attention SET urgent_sent = urgent_sent + 1 WHERE channel_id = ? AND date = ?", ch.id, date);
      return "send";
    }
    const n = run(app.db, "UPDATE attention SET non_urgent_sent = non_urgent_sent + 1 WHERE channel_id = ? AND date = ? AND non_urgent_sent < ?", ch.id, date, ch.config.dailyCap);
    return n === 1 ? "send" : "queue";
  });
}

export function enqueueDigest(app: App, channelId: string, notificationId: string): void {
  ensureGateway(app);
  run(app.db, "INSERT INTO channel_digest (channel_id, notification_id, queued_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING", channelId, notificationId, app.now().toISOString());
}

export function isQueued(app: App, channelId: string, notificationId: string): boolean {
  ensureGateway(app);
  return one(app.db, "SELECT 1 FROM channel_digest WHERE channel_id = ? AND notification_id = ?", channelId, notificationId) !== undefined;
}

/**
 * 오늘 아직 묶음을 안 보냈으면 대기열을 통째로 가져가고(지운다) 오늘 묶음 보냄으로 적는다 - 한 덩어리라 겹친 틱이 두 번 보내지 않는다.
 * 묶음은 창구마다 하루 한 통이다(D-019 "비긴급 소식은 하루 한 번 묶어"). 그 뒤 넘친 것은 다음 날 첫 틱의 묶음으로 간다.
 */
export function claimDigest(app: App, ch: Channel): string[] {
  ensureGateway(app);
  const date = utcDate(app.now());
  return tx(app.db, () => {
    const r = one<{ digest_at: string | null }>(app.db, "SELECT digest_at FROM attention WHERE channel_id = ? AND date = ?", ch.id, date);
    if (r?.digest_at !== undefined && r.digest_at !== null) return [];
    const ids = all<{ notification_id: string }>(app.db, "SELECT notification_id FROM channel_digest WHERE channel_id = ? ORDER BY queued_at, notification_id", ch.id).map((x) => x.notification_id);
    if (ids.length === 0) return [];
    run(app.db, "DELETE FROM channel_digest WHERE channel_id = ?", ch.id);
    run(
      app.db,
      "INSERT INTO attention (channel_id, date, cap, digest_at) VALUES (?, ?, ?, ?) ON CONFLICT(channel_id, date) DO UPDATE SET digest_at = excluded.digest_at",
      ch.id, date, ch.config.dailyCap, app.now().toISOString(),
    );
    return ids;
  });
}

/** 받기(폴링) 상태를 적는다. 오류 글은 부르는 쪽이 비밀을 가린 뒤 준다. offset 은 뒤로 가지 않는다(늦게 끝난 옛 고리가 되돌려 같은 버튼을 다시 처리하지 않게). */
export function setPollState(app: App, id: string, s: { offset?: number; error: string | null }): void {
  ensureGateway(app);
  if (s.offset !== undefined) run(app.db, "UPDATE channels SET poll_offset = MAX(poll_offset, ?), polled_at = ?, poll_error = ? WHERE id = ?", s.offset, app.now().toISOString(), s.error, id);
  else run(app.db, "UPDATE channels SET polled_at = ?, poll_error = ? WHERE id = ?", app.now().toISOString(), s.error, id);
}

/**
 * 이번 받기에 쓸 offset. 토큰이 다른 봇 것으로 바뀌었으면(봇 번호가 다르면) 0 부터 다시 - 옛 봇의 큰 번호가 새 봇의 버튼을 영영 가리지 않게.
 * 봇 번호는 토큰의 ":" 앞 숫자(봇 사용자 id, 공개 값)뿐이다.
 */
export function pollOffsetFor(app: App, id: string, bot: string): number {
  ensureGateway(app);
  return tx(app.db, () => {
    const r = one<{ poll_offset: number; poll_bot: string | null }>(app.db, "SELECT poll_offset, poll_bot FROM channels WHERE id = ?", id);
    if (r === undefined) return 0;
    if (r.poll_bot === bot) return Number(r.poll_offset);
    run(app.db, "UPDATE channels SET poll_offset = 0, poll_bot = ? WHERE id = ?", bot, id);
    return 0;
  });
}

export function setTestResult(app: App, id: string, status: string, detail: string): void {
  ensureGateway(app);
  run(app.db, "UPDATE channels SET test_at = ?, test_status = ?, test_detail = ? WHERE id = ?", app.now().toISOString(), status, detail.slice(0, 500), id);
}
