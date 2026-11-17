// ORB-230 — 원장 보정(ORB-223) 뒤 soft(경고) 사건도 풀린다: 바로잡은 사용량이 경고 기준 아래면 'ledger-fix'·감사. 진짜 사용량으로 열린 soft 는 그대로.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { budgetAdmission, createBudget } from "../../src/budget/budget.ts";
import { listAudit } from "../../src/core/audit.ts";
import { all, run } from "../../src/core/db.ts";
import { createAgent } from "../../src/org/agents.ts";
import { createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { cleanup, diskApp } from "../web/helpers.ts";

after(cleanup);
const zero = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };

/** 옛 코드가 남긴 원장 줄 흉내 — 두뇌 없는 관측 읽기를 실행 1번으로 센 줄. */
function legacyObserveRow(app: ReturnType<typeof diskApp>, agentId: string, projectId: string): void {
  const r = startRun(app, { kind: "manual", agentId, projectId, refs: { observe: true, sourceId: "src-x", operation: "read" }, leaseSec: 120 });
  run(app.db, "INSERT INTO cost_events (run_id, agent_id, project_id, brain, model, in_tok, out_tok, cache_read, cache_write, wall_ms, usd, status, usage_known, counts_run, idempotency_key, at) VALUES (?, ?, ?, NULL, NULL, 0, 0, 0, 0, 5, 0, 'reported', 1, 1, ?, ?)", r.id, agentId, projectId, `run:${r.id}`, app.now().toISOString());
  endRun(app, r.id, { status: "succeeded", outcome: "fixture", usage: zero, costStatus: "reported" });
}
/** 진짜 두뇌 run — 끝나면 원장에 들고 정책을 다시 본다(여기서 soft 가 열린다). */
function brainRun(app: ReturnType<typeof diskApp>, agentId: string, projectId: string): void {
  const r = startRun(app, { kind: "manual", agentId, projectId, brain: "fake-unknown" });
  endRun(app, r.id, { status: "succeeded", outcome: "completed", usage: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.01, costStatus: "estimated" });
}
const openSoft = (app: ReturnType<typeof diskApp>, projectId: string) =>
  all<{ resolution: string | null; resolved_at: string | null }>(app.db, "SELECT i.resolution, i.resolved_at FROM budget_incidents i JOIN budgets g ON g.id = i.budget_id WHERE i.level = 'soft' AND g.scope_id = ?", projectId);

test("ORB-230 a soft warning opened by miscounted rows is resolved by the ledger fix and audited; a soft from real usage stays", () => {
  const home = mkdtempSync(join(tmpdir(), "orb230-soft-"));
  const a = diskApp(home);
  const wrong = createProject(a, { name: "모니터링" }, "test");
  const real = createProject(a, { name: "진짜" }, "test");
  const watcher = createAgent(a, { name: "watch", role: "ops", projectId: wrong.id }, "test");
  const worker = createAgent(a, { name: "work", role: "builder", projectId: real.id }, "test");
  createBudget(a, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  createBudget(a, { scope: "project", scopeId: wrong.id, metric: "runs", window: "day", limit: 10 }, "test"); // 경고 80% = 8번
  createBudget(a, { scope: "project", scopeId: real.id, metric: "runs", window: "day", limit: 10 }, "test");
  for (let i = 0; i < 7; i++) legacyObserveRow(a, watcher.id, wrong.id);
  brainRun(a, watcher.id, wrong.id); // 7(잘못 셈) + 1(진짜) = 8 → soft
  for (let i = 0; i < 8; i++) brainRun(a, worker.id, real.id); // 진짜 8번 → soft
  assert.deepEqual(openSoft(a, wrong.id).map((r) => r.resolved_at), [null], "준비: 잘못 센 줄로 soft 가 열려야 한다");
  assert.deepEqual(openSoft(a, real.id).map((r) => r.resolved_at), [null], "준비: 진짜 사용량으로 soft 가 열려야 한다");

  const b = diskApp(home); // 다시 열면 옛 줄 보정 → 보정 뒤 사건 다시 보기
  assert.deepEqual(budgetAdmission(b, { kind: "delegate", trigger: "human", projectId: wrong.id, agentId: watcher.id }), { ok: true });
  assert.deepEqual(openSoft(b, wrong.id).map((r) => r.resolution), ["ledger-fix"], "바로잡은 사용량 1번인데 경고가 남았다");
  assert.deepEqual(openSoft(b, real.id).map((r) => r.resolved_at), [null], "진짜 사용량으로 열린 경고까지 풀었다");
  const fixes = listAudit(b, {}).filter((x) => x.action === "budget.resolve" && (x.detail as { why?: string; level?: string }).why === "ledger-fix");
  assert.equal(fixes.length, 1);
  assert.equal((fixes[0]!.detail as { level?: string }).level, "soft");
});

test("ORB-230 a DB whose ledger was already repaired by an older version still clears the leftover soft warning on next open (Codex r1)", () => {
  const home = mkdtempSync(join(tmpdir(), "orb230-already-"));
  const a = diskApp(home);
  const p = createProject(a, { name: "모니터링" }, "test");
  const watcher = createAgent(a, { name: "watch", role: "ops", projectId: p.id }, "test");
  createBudget(a, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  createBudget(a, { scope: "project", scopeId: p.id, metric: "runs", window: "day", limit: 10 }, "test");
  for (let i = 0; i < 7; i++) legacyObserveRow(a, watcher.id, p.id);
  brainRun(a, watcher.id, p.id);
  assert.deepEqual(openSoft(a, p.id).map((r) => r.resolved_at), [null], "준비: soft 가 열려야 한다");
  // 이전 판(#227)이 원장만 바로잡고 soft 는 남겨 둔 상태를 흉내 낸다 — 보정 줄은 있고 soft 는 열린 채.
  run(a.db, "INSERT INTO cost_event_fixes (event_id, status, counts_run, usage_known, reason, at) SELECT c.id, 'none', 0, 1, 'ORB-223 두뇌 없는 관측 run — 쓴 것 없음(none), 실행 횟수 아님', ? FROM cost_events c WHERE c.brain IS NULL AND NOT EXISTS (SELECT 1 FROM cost_event_fixes f WHERE f.event_id = c.id)", a.now().toISOString());
  assert.deepEqual(openSoft(a, p.id).map((r) => r.resolved_at), [null]);
  const b = diskApp(home); // 고칠 줄은 0건 — 그래도 남은 soft 를 다시 본다
  assert.deepEqual(budgetAdmission(b, { kind: "delegate", trigger: "human", projectId: p.id, agentId: watcher.id }), { ok: true });
  assert.deepEqual(openSoft(b, p.id).map((r) => r.resolution), ["ledger-fix"]);
});
