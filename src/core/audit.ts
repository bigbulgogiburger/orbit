// 감사 기록 - 누가 언제 무엇을 바꿨는지 덧붙이기만 한다(고치거나 지우는 함수가 없다).
// detail 에는 비밀 값을 넣지 않는다 - 부르는 쪽이 이름·id 만 넣는다.
import type { App } from "./app.ts";
import { all, migrate, run } from "./db.ts";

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

export function listAudit(app: App, o: { subject?: string; limit?: number } = {}): AuditEntry[] {
  ensureAudit(app);
  const limit = Math.min(Math.max(o.limit ?? 100, 1), 1000);
  const rows =
    o.subject === undefined
      ? all<Record<string, unknown>>(app.db, "SELECT * FROM audit ORDER BY id DESC LIMIT ?", limit)
      : all<Record<string, unknown>>(app.db, "SELECT * FROM audit WHERE subject = ? ORDER BY id DESC LIMIT ?", o.subject, limit);
  return rows.map((r) => ({ id: Number(r.id), at: String(r.at), actor: String(r.actor), action: String(r.action), subject: String(r.subject), detail: JSON.parse(String(r.detail)) as unknown }));
}
