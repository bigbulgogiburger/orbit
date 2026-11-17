import type { App } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, one, run, tx } from "../core/db.ts";

/** 살아 있는 설정의 이름만 이관한다. 리뷰 프로필·실행 이력은 다른 이름 공간·기록이다. */
export function migrateLegacyBrains(app: App): void {
  tx(app.db, () => {
    if (one(app.db, "SELECT 1 FROM brain_migrations WHERE id = 'profiles-v1'")) return;
    const exists = (table: string): boolean => !!one(app.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", table);
    const used = new Set<string>();
    const add = (table: string, expr: string, where: string): void => {
      if (exists(table)) for (const row of all<{ name: string }>(app.db, `SELECT ${expr} AS name FROM ${table} WHERE ${where}`)) used.add(row.name);
    };
    add("agents", "brain", "status <> 'retired'");
    add("skill_drafts", "brain", "status <> 'closed'");
    add("observe_template_drafts", "json_extract(data, '$.brain')", "json_valid(data) AND json_extract(data, '$.status') = 'open'");
    const migrated: string[] = [];
    const at = app.now().toISOString();
    for (const name of ["claude-code", "claude-review", "codex", "codex-review", "orbit"]) {
      if (!used.has(name) || one(app.db, "SELECT 1 FROM brains WHERE name = ?", name)) continue;
      const review = name.endsWith("-review");
      const kind = name === "claude-review" ? "claude-code" : name === "codex-review" ? "codex" : name;
      const label = name === "claude-code" ? "Claude Code (읽기·편집, Bash 없음)" : name === "claude-review" ? "Claude Code (읽기 전용)" : name === "codex" ? "Codex (작업공간 쓰기)" : name === "codex-review" ? "Codex (읽기 전용)" : "Orbit 자체 최소 모델(API 키 필요)";
      const profile = { name, kind, label, model: null, cli: null, envAllow: kind === "orbit" ? ["ANTHROPIC_API_KEY"] : [], permission: review ? "read-only" : "workspace-write", timeoutSec: review ? 900 : 1800, inactivitySec: 300, location: "local", options: kind === "orbit" ? { api: "anthropic" } : {} };
      run(app.db, "INSERT INTO brains (name, profile, created_at, updated_at) VALUES (?, ?, ?, ?)", name, JSON.stringify(profile), at, at);
      migrated.push(name);
    }
    run(app.db, "INSERT INTO brain_migrations (id) VALUES ('profiles-v1')");
    audit(app, "orbit", "brain.migrate", "profiles-v1", { names: migrated });
  });
}
