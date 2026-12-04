// 배포 입장(ORB-235·#229) - 배포는 두뇌 실행이 아니라 두뇌 예산 입장을 받지 않는다. ESTOP 은 그대로 막는다.
// (D-012·D-025 2026-11-15 변경 - 사용자 "배포를 제한하는것도 필요하진 않아")
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { admit, type AdmissionRequest } from "../../src/core/hooks.ts";
import { budgetAdmission, createBudget } from "../../src/budget/budget.ts";
import { costOfRun, repairLedger, unsettledRuns, usageSum } from "../../src/budget/ledger.ts";
import { saveBrain } from "../../src/brains/registry.ts";
import { setEstop } from "../../src/heartbeat/index.ts";
import { createProject } from "../../src/org/projects.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanup, diskApp, memApp } from "../web/helpers.ts";
import { all } from "../../src/core/db.ts";
import { startRun, endRun } from "../../src/org/runs.ts";
after(cleanup);
const request = (projectId: string, trigger: "human" | "auto" = "human") => ({ kind: "deploy", projectId, agentId: null, trigger } as AdmissionRequest);
const zero = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };

test("deploy goes without a budget: unset, zero, hard-reached, unpriced and unsettled do not block it", () => {
  // 예산 미설정
  {
    const app = memApp(); const p = createProject(app, { name: "unset" }, "test");
    for (const trigger of ["human", "auto"] as const) assert.deepEqual(budgetAdmission(app, request(p.id, trigger)), { ok: true });
    assert.deepEqual(admit(app, request(p.id)), { ok: true });
  }
  for (const kind of ["zero", "hard", "unpriced", "unsettled"] as const) {
    const app = memApp(); const p = createProject(app, { name: kind }, "test");
    createBudget(app, { scope: "global", metric: kind === "unpriced" ? "usd" : kind === "unsettled" ? "tokens" : "runs", window: "day", ...(kind === "zero" ? { limit: 0 } : kind === "hard" ? { limit: 1 } : { limit: 100 }) }, "test");
    if (kind === "hard" || kind === "unpriced") {
      // 가격 모름 줄은 값 매기는 방식을 '모름'으로 정한 모델로 만든다 - 정해 두지 않은 이 PC 로그인 모델은 구독으로 센다(ORB-539)
      if (kind === "unpriced") saveBrain(app, { name: "codex-unknown", kind: "codex", permission: "read-only", options: { pricing: "unknown" } }, "test");
      const r = startRun(app, { kind: "delegate", projectId: p.id, brain: kind === "unpriced" ? "codex-unknown" : "codex" });
      endRun(app, r.id, { status: "failed", outcome: "fixture", usage: zero, costUsd: kind === "unpriced" ? null : 0, costStatus: kind === "unpriced" ? "unpriced" : "reported" });
    }
    if (kind === "unsettled") startRun(app, { kind: "delegate", projectId: p.id, brain: "codex" });
    // 위임은 그 예산으로 막히는데(같은 창·같은 범위) 배포는 통과한다.
    const delegate = budgetAdmission(app, { kind: "delegate", projectId: p.id, agentId: null, trigger: "human" });
    assert.equal(delegate.ok, false, `${kind}: 준비 - 위임은 막혀야 한다`);
    assert.deepEqual(budgetAdmission(app, request(p.id)), { ok: true }, kind);
    assert.deepEqual(admit(app, request(p.id)), { ok: true }, kind);
  }
});

test("deploy is still stopped by ESTOP, human or auto", () => {
  const app = memApp(); const p = createProject(app, { name: "estop" }, "test");
  assert.deepEqual(admit(app, request(p.id)), { ok: true });
  setEstop(app, { on: true, by: "test" });
  for (const trigger of ["human", "auto"] as const) {
    const r = admit(app, request(p.id, trigger)); assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.code, "ESTOP");
  }
});

test("a deploy run is not a brain run: no ledger row, not unsettled, does not use up a run budget", () => {
  const app = memApp(); const p = createProject(app, { name: "ledger" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", limit: 1 }, "test");
  const r = startRun(app, { kind: "manual", projectId: p.id, refs: { deploy: true } });
  assert.deepEqual(unsettledRuns(app, { scope: "global", scopeId: null }), [], "도는 배포가 위임을 '미정산'으로 막았다");
  endRun(app, r.id, { status: "succeeded", outcome: "deploy-succeeded", usage: zero, costUsd: 0, costStatus: "reported" });
  assert.equal(costOfRun(app, r.id), null, "배포 run 이 모델 원장에 들었다");
  // 실행 횟수 한도 1 - 배포를 했어도 위임 1번은 아직 들어간다.
  assert.deepEqual(budgetAdmission(app, { kind: "delegate", projectId: p.id, agentId: null, trigger: "human" }), { ok: true });
});

test("old deploy ledger rows also stop counting wall time once repaired - a wall-time budget no longer blocks brain runs (Codex C1 r1)", () => {
  const app = memApp(); const p = createProject(app, { name: "old-wall" }, "test");
  createBudget(app, { scope: "global", metric: "wall_ms", window: "day", limit: 1000 }, "test");
  const r = startRun(app, { kind: "manual", projectId: p.id, refs: { deploy: true } });
  endRun(app, r.id, { status: "succeeded", outcome: "deploy-succeeded", usage: zero, costUsd: 0, costStatus: "reported" });
  app.db.prepare(`INSERT INTO cost_events (run_id, agent_id, project_id, brain, model, in_tok, out_tok, cache_read, cache_write, wall_ms, usd, status, usage_known, counts_run, idempotency_key, at)
    VALUES (?, NULL, ?, NULL, NULL, 0, 0, 0, 0, 2000, 0, 'reported', 1, 1, ?, ?)`).run(r.id, p.id, "run:" + r.id, app.now().toISOString());
  const scope = { scope: "global" as const, scopeId: null };
  const day = { start: app.now().toISOString().slice(0, 10) + "T00:00:00.000Z", end: "9999-12-31T00:00:00.000Z" };
  assert.equal(usageSum(app, scope, day.start, day.end).wallMs, 2000, "준비: 옛 줄의 걸린 시간이 세어져야 한다");
  assert.equal(repairLedger(app), 1);
  assert.equal(usageSum(app, scope, day.start, day.end).wallMs, 0, "보정한 옛 배포 줄이 아직 걸린 시간을 쓴다");
  assert.deepEqual(budgetAdmission(app, { kind: "delegate", projectId: p.id, agentId: null, trigger: "human" }), { ok: true });
  // 원장 줄은 그대로 - 보정을 지우면 원래 값으로 읽힌다
  assert.equal(all<{ wall_ms: number }>(app.db, "SELECT wall_ms FROM cost_events WHERE run_id = ?", r.id)[0]?.wall_ms, 2000);
});

test("old deploy ledger rows from before ORB-235 are repaired by an appended fix: no longer a brain run, audited, idempotent", () => {
  const app = memApp(); const p = createProject(app, { name: "old" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", limit: 1 }, "test");
  const r = startRun(app, { kind: "manual", projectId: p.id, refs: { deploy: true } });
  endRun(app, r.id, { status: "succeeded", outcome: "deploy-succeeded", usage: zero, costUsd: 0, costStatus: "reported" });
  // 이전 판이 남긴 줄(실행 1번·보고 $0)을 그대로 흉내 낸다.
  app.db.prepare(`INSERT INTO cost_events (run_id, agent_id, project_id, brain, model, in_tok, out_tok, cache_read, cache_write, wall_ms, usd, status, usage_known, counts_run, idempotency_key, at)
    VALUES (?, NULL, ?, NULL, NULL, 0, 0, 0, 0, 1, 0, 'reported', 1, 1, ?, ?)`).run(r.id, p.id, "run:" + r.id, app.now().toISOString());
  const scope = { scope: "global" as const, scopeId: null };
  const day = { start: app.now().toISOString().slice(0, 10) + "T00:00:00.000Z", end: "9999-12-31T00:00:00.000Z" };
  assert.equal(usageSum(app, scope, day.start, day.end).runs, 1, "준비: 옛 줄이 실행 1번으로 세어져야 한다");
  assert.equal(repairLedger(app), 1);
  assert.equal(usageSum(app, scope, day.start, day.end).runs, 0, "옛 배포 줄이 아직 모델 실행 횟수를 쓴다");
  assert.equal(costOfRun(app, r.id)?.status, "none");
  assert.equal(repairLedger(app), 0, "다시 부르면 또 고쳤다");
  assert.ok(all<{ detail: string }>(app.db, "SELECT detail FROM audit WHERE action = 'budget.ledger.fix'").some((a) => a.detail.includes("ORB-235 배포 run")));
  assert.deepEqual(budgetAdmission(app, { kind: "delegate", projectId: p.id, agentId: null, trigger: "human" }), { ok: true });
});

test("a hard incident opened by an already-repaired old deploy row (old view still counted its wall time) is released on the next open (Codex C1 r2)", () => {
  const home = mkdtempSync(join(tmpdir(), "c1-hard-"));
  const a = diskApp(home);
  const p = createProject(a, { name: "old-hard" }, "test");
  const b = createBudget(a, { scope: "global", metric: "wall_ms", window: "day", limit: 1000 }, "test");
  const r = startRun(a, { kind: "manual", projectId: p.id, refs: { deploy: true } });
  endRun(a, r.id, { status: "succeeded", outcome: "deploy-succeeded", usage: zero, costUsd: 0, costStatus: "reported" });
  const now = a.now().toISOString();
  a.db.prepare(`INSERT INTO cost_events (run_id, agent_id, project_id, brain, model, in_tok, out_tok, cache_read, cache_write, wall_ms, usd, status, usage_known, counts_run, idempotency_key, at)
    VALUES (?, NULL, ?, NULL, NULL, 0, 0, 0, 0, 2000, 0, 'reported', 1, 1, ?, ?)`).run(r.id, p.id, "run:" + r.id, now);
  // 이전 판이 이미 보정 줄을 붙였고(그때 보기는 걸린 시간을 그대로 셌다) 그 사용량으로 hard 사건이 열려 있던 DB 를 흉내 낸다.
  const ev = all<{ id: number }>(a.db, "SELECT id FROM cost_events WHERE run_id = ?", r.id)[0]!;
  a.db.prepare("INSERT INTO cost_event_fixes (event_id, status, counts_run, usage_known, reason, at) VALUES (?, 'none', 0, 1, ?, ?)").run(ev.id, "ORB-235 배포 run — 두뇌 실행이 아님, 쓴 것 없음(none)·실행 횟수 아님", now);
  a.db.prepare("INSERT INTO budget_incidents (id, budget_id, window_key, level, opened_at) VALUES (?, ?, ?, 'hard', ?)").run("inc-old-hard", b.id, now.slice(0, 10), now);
  assert.equal(all(a.db, "SELECT 1 FROM budget_incidents WHERE resolved_at IS NULL AND level = 'hard'").length, 1, "준비: 열린 hard 사건");
  const again = diskApp(home); // 다시 열기 - 새로 고칠 줄은 없지만 사건을 다시 본다
  assert.deepEqual(budgetAdmission(again, { kind: "delegate", projectId: p.id, agentId: null, trigger: "human" }), { ok: true }, "보정된 옛 배포 줄로 열린 멈춤이 남아 위임을 막는다");
  assert.deepEqual(all<{ resolution: string }>(again.db, "SELECT resolution FROM budget_incidents WHERE level = 'hard'").map((x) => x.resolution), ["ledger-fix"]);
});
