// 감사 기록 - 누가 언제 무엇을 바꿨는지 덧붙이기만 한다(고치거나 지우는 함수가 없다).
// detail 에는 비밀 값을 넣지 않는다 - 부르는 쪽이 이름·id 만 넣는다.
import type { App } from "./app.ts";
import { all, migrate, run } from "./db.ts";
import { OrbitError } from "./errors.ts";

export type AuditEntry = { id: number; at: string; actor: string; action: string; subject: string; detail: unknown };

export function ensureAudit(app: App): void {
  migrate(app.db, "audit", [
    `CREATE TABLE audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, subject TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '{}');
     CREATE INDEX audit_subject ON audit(subject);
     CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
     CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;`,
    // REPLACE(INSERT OR REPLACE)는 부딪힌 줄을 지울 때 DELETE 트리거를 거치지 않는다 - 같은 id 로 다시 넣는 것 자체를 막는다.
    `CREATE TRIGGER audit_no_replace BEFORE INSERT ON audit WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM audit WHERE id = NEW.id) BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;`,
  ]);
}

export function audit(app: App, actor: string, action: string, subject: string, detail: Record<string, unknown> = {}): void {
  ensureAudit(app);
  run(app.db, "INSERT INTO audit (at, actor, action, subject, detail) VALUES (?, ?, ?, ?, ?)", app.now().toISOString(), actor, action, subject, JSON.stringify(detail));
}

const DETAIL_KEY = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;

/**
 * 조건에 맞는 감사 줄이 하나라도 있는가 - 최근 N건 창이 아니라 SQL 조건으로 직접 찾는다(감사가 아무리 쌓여도 결과가 같다).
 * detail: 그 키의 값이 정확히 이 글이어야 한다. detailString: 그 키가 글 값으로 있어야 한다. 키 이름은 안전한 모양만.
 */
export function hasAudit(app: App, q: { subject: string; action: string; detail: Record<string, string>; detailString?: string }): boolean {
  ensureAudit(app);
  const keys = Object.keys(q.detail);
  if (![...keys, ...(q.detailString === undefined ? [] : [q.detailString])].every((k) => DETAIL_KEY.test(k))) throw new Error("감사 조회 키 모양이 아니에요");
  const where = ["subject = ?", "action = ?", ...keys.map((k) => `json_extract(detail, '$.${k}') = ?`), ...(q.detailString === undefined ? [] : [`json_type(detail, '$.${q.detailString}') = 'text'`])];
  const row = all<{ id: number }>(app.db, `SELECT id FROM audit WHERE ${where.join(" AND ")} LIMIT 1`, q.subject, q.action, ...keys.map((k) => q.detail[k] as string));
  return row.length > 0;
}

/** 감사 동작의 앞부분(첫 '.' 앞) 모양 - 거르기 값은 이 모양만 받는다(ORB-538). */
export const AUDIT_PREFIX = /^[a-z][a-z0-9_-]{0,40}$/;
export type AuditQuery = { subject?: string; limit?: number; prefixes?: readonly string[]; before?: number };

/**
 * 감사 줄 - 새것부터. subject 는 그 대상만, prefixes 는 동작 앞부분이 그 중 하나인 줄만(ORB-538), before 는 그 id 보다 앞 줄만(다음 쪽 커서).
 * 조건 글은 고정 조각만 잇고 값은 모두 바인딩 매개변수로 넘긴다 - 모양이 틀린 prefix 는 SQL 에 닿기 전에 거절한다.
 */
export function listAudit(app: App, o: AuditQuery = {}): AuditEntry[] {
  return queryAudit(app, o, auditLimit(o.limit));
}

const auditLimit = (n: number | undefined): number => Math.min(Math.max(n ?? 100, 1), 1000);

function queryAudit(app: App, o: AuditQuery, limit: number): AuditEntry[] {
  ensureAudit(app);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (o.subject !== undefined) (where.push("subject = ?"), args.push(o.subject));
  if (o.prefixes !== undefined) {
    if (o.prefixes.length === 0 || o.prefixes.length > 50 || !o.prefixes.every((p) => typeof p === "string" && AUDIT_PREFIX.test(p))) throw new OrbitError("BAD_INPUT", "감사 기록 종류 모양이 아니에요");
    // '.' 없는 동작은 통째가 앞부분이다(화면 auditKind 와 같은 규칙).
    where.push(`(${o.prefixes.map(() => "(substr(action, 1, length(?) + 1) = ? || '.' OR action = ?)").join(" OR ")})`);
    for (const p of o.prefixes) args.push(p, p, p);
  }
  if (o.before !== undefined) {
    if (!Number.isSafeInteger(o.before) || o.before < 1) throw new OrbitError("BAD_INPUT", "before 는 1 이상의 정수여야 해요");
    (where.push("id < ?"), args.push(o.before));
  }
  const rows = all<Record<string, unknown>>(app.db, `SELECT * FROM audit${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`, ...args, limit);
  return rows.map((r) => ({ id: Number(r.id), at: String(r.at), actor: String(r.actor), action: String(r.action), subject: String(r.subject), detail: JSON.parse(String(r.detail)) as unknown }));
}

/** 감사 한 쪽 + 다음 쪽 커서 - 뒤에 줄이 더 있으면 이 쪽 마지막 id(다음에 before 로), 끝이면 null(ORB-538). */
export function auditPage(app: App, o: AuditQuery = {}): { entries: AuditEntry[]; next: number | null } {
  const limit = auditLimit(o.limit);
  // 한 줄 더 읽어 뒤에 줄이 있는지 본다(상한 1000 이어도 1001 줄을 읽는다).
  const got = queryAudit(app, o, limit + 1);
  const entries = got.slice(0, limit);
  return { entries, next: got.length > limit ? entries.at(-1)!.id : null };
}

/** 전체 감사에 있는 동작 앞부분 목록(ORB-538) - 화면의 종류 고르기가 첫 쪽이 아니라 이것으로 만든다. 거르기 모양에 맞는 것만. */
export function auditPrefixes(app: App): string[] {
  ensureAudit(app);
  return all<{ p: string }>(app.db, "SELECT DISTINCT CASE WHEN instr(action, '.') > 0 THEN substr(action, 1, instr(action, '.') - 1) ELSE action END AS p FROM audit")
    .map((r) => String(r.p))
    .filter((p) => AUDIT_PREFIX.test(p))
    .sort();
}
