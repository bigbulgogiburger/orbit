// 웹 로그인 - 터미널(orbit up·orbit open)이 한 번 쓰는 토큰을 만들고, 브라우저가 그 토큰으로 세션을 받는다.
// 토큰은 해시로만 저장하고 한 번 쓰면 끝이다(10분 기한). 세션은 데몬 메모리에만 있다(데몬을 다시 띄우면 다시 연다).
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { App } from "../core/app.ts";
import { AUTH_TOKEN_BYTES, loginTokenHash } from "../core/auth-secrets.ts";
import { migrate, one, run } from "../core/db.ts";

export type Session = { sid: string; personId: string; csrf: string; createdAt: number; lastSeen: number };

function ensureTokens(app: App): void {
  migrate(app.db, "web", [`CREATE TABLE web_tokens (token_hash TEXT PRIMARY KEY, person_id TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT)`]);
}

/** 한 번 쓰는 로그인 토큰. 터미널에만 보인다. */
export function mintLoginToken(app: App, personId: string, ttlSec = 600): string {
  ensureTokens(app);
  const token = randomBytes(AUTH_TOKEN_BYTES).toString("base64url");
  run(app.db, "DELETE FROM web_tokens WHERE expires_at < ? OR used_at IS NOT NULL", app.now().toISOString());
  run(app.db, "INSERT INTO web_tokens (token_hash, person_id, expires_at) VALUES (?, ?, ?)", loginTokenHash(token), personId, new Date(app.now().getTime() + ttlSec * 1000).toISOString());
  return token;
}

/** 토큰을 쓴다 - 맞고 기한 안이고 처음 쓰는 것이면 사람 id, 아니면 null. */
export function consumeLoginToken(app: App, token: string): string | null {
  ensureTokens(app);
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const hash = loginTokenHash(token);
  const row = one<{ person_id: string; expires_at: string; used_at: string | null }>(app.db, "SELECT person_id, expires_at, used_at FROM web_tokens WHERE token_hash = ?", hash);
  if (row === undefined || row.used_at !== null || row.expires_at < app.now().toISOString()) return null;
  const n = run(app.db, "UPDATE web_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL", app.now().toISOString(), hash);
  return n === 1 ? row.person_id : null;
}

const IDLE_MS = 12 * 60 * 60 * 1000;
const isLive = (session: Session, now: number): boolean => now >= session.lastSeen && now - session.lastSeen <= IDLE_MS;

export class Sessions {
  private byId = new Map<string, Session>();
  /** 시계 - 웹은 app.now 를 넘긴다(무활동 만료를 시험할 수 있게). */
  private readonly now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }
  create(personId: string): Session {
    const t = this.now();
    const s: Session = { sid: randomBytes(AUTH_TOKEN_BYTES).toString("base64url"), personId, csrf: randomBytes(AUTH_TOKEN_BYTES).toString("base64url"), createdAt: t, lastSeen: t };
    this.byId.set(s.sid, s);
    return s;
  }
  get(sid: string | undefined): Session | null {
    if (sid === undefined) return null;
    const s = this.byId.get(sid);
    if (s === undefined) return null;
    const t = this.now();
    // 시계가 거꾸로 가면 무활동을 잴 수 없다 - 끝낸다(다시 로그인).
    if (!isLive(s, t)) {
      this.byId.delete(sid);
      return null;
    }
    s.lastSeen = t;
    return s;
  }
  /** Stream delivery checks expiry without counting a server push as a visit. */
  isLive(sid: string): boolean {
    const session = this.byId.get(sid);
    return session !== undefined && isLive(session, this.now());
  }
  *secretValues(): IterableIterator<string> {
    const t = this.now();
    for (const s of this.byId.values()) {
      if (isLive(s, t)) {
        yield s.sid;
        yield s.csrf;
      }
    }
  }
  drop(sid: string): void {
    this.byId.delete(sid);
  }
}

/** 시간 차이로 새지 않게 비교한다. */
export function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
