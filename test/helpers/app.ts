// 기존 시험이 쓰던 프로필은 fixture 로 명시해 만든다. 제품은 이 목록을 읽지 않는다.
import { makeApp as realMakeApp, type App } from "../../src/core/app.ts";
import { ensureBrains } from "../../src/brains/index.ts";
import { one, run } from "../../src/core/db.ts";
import type { BrainProfile } from "../../src/brains/types.ts";

const base = { model: null, cli: null, envAllow: [], timeoutSec: 1800, inactivitySec: 300, location: "local", options: {}, builtin: false };
export const TEST_BRAINS: readonly BrainProfile[] = [
  { ...base, name: "claude-code", kind: "claude-code", label: "Claude Code (읽기·편집, Bash 없음)", permission: "workspace-write" },
  { ...base, name: "claude-review", kind: "claude-code", label: "Claude Code (읽기 전용)", permission: "read-only", timeoutSec: 900 },
  { ...base, name: "codex", kind: "codex", label: "Codex (작업공간 쓰기)", permission: "workspace-write" },
  { ...base, name: "codex-review", kind: "codex", label: "Codex (읽기 전용)", permission: "read-only", timeoutSec: 900 },
  { ...base, name: "orbit", kind: "orbit", label: "Orbit 자체 최소 두뇌(API 키 필요)", permission: "workspace-write", envAllow: ["ANTHROPIC_API_KEY"], options: { api: "anthropic" } },
  { ...base, name: "fake", kind: "fake", label: "시험용 두뇌(실제 모델 아님)", permission: "workspace-write", timeoutSec: 120, inactivitySec: 60, options: { scenario: "edit" } },
];

export function seedBrains(app: App): void {
  ensureBrains(app);
  for (const { builtin: _b, ...p } of TEST_BRAINS) {
    if (p.kind === "fake" || one(app.db, "SELECT 1 FROM brains WHERE name = ?", p.name)) continue;
    const at = app.now().toISOString();
    run(app.db, "INSERT INTO brains (name, profile, created_at, updated_at) VALUES (?, ?, ?, ?)", p.name, JSON.stringify(p), at, at);
  }
}
export function makeApp(o: Parameters<typeof realMakeApp>[0]): App {
  const env = o.env ?? { ...process.env };
  env.ORBIT_DEV ??= "1";
  const app = realMakeApp({ ...o, env });
  seedBrains(app);
  return app;
}
