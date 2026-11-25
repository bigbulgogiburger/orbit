// ORB-223 - 두뇌를 부르지 않는 관측 run 은 두뇌 예산을 먹지 않고, SSH 읽기는 실패해도 "가격 모름"이 아니다.
// 클라우드 읽기의 요금 모름·진짜 두뇌 run 의 가격 모름은 지금처럼 배포를 막는다(D-025 - 모름을 통과로 만들지 않는다).
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { budgetAdmission, createBudget } from "../../src/budget/budget.ts";
import { costOfRun, repairLedger, usageSum, windowRange } from "../../src/budget/ledger.ts";
import { listAudit } from "../../src/core/audit.ts";
import { all, run } from "../../src/core/db.ts";
import { admit, type AdmissionRequest } from "../../src/core/hooks.ts";
import { addSource, ensureObserve, readSource } from "../../src/observe/index.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { type CostStatus, endRun, startRun } from "../../src/org/runs.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanup, diskApp, memApp } from "../web/helpers.ts";

after(cleanup);

const deployReq = (projectId: string): AdmissionRequest => ({ kind: "deploy", trigger: "human", projectId, agentId: null });
const zero = { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 };
const today = (app: ReturnType<typeof memApp>) => windowRange("day", app.now());
const used = (app: ReturnType<typeof memApp>) => { const w = today(app); return usageSum(app, { scope: "global", scopeId: null }, w.start, w.end); };

function world() {
  const app = memApp({ vault: createMemoryVault() });
  const owner = addPerson(app, { name: "주인" }, "test");
  const project = createProject(app, { name: "운영" }, "test");
  const watcher = createAgent(app, { name: "watch", role: "ops", projectId: project.id }, "test");
  return { app, owner, project, watcher };
}

/** 관측 쓰는 쪽과 같은 모양의 두뇌 없는 run 하나(고정 읽기·probe). */
function observeRun(app: ReturnType<typeof memApp>, w: ReturnType<typeof world>, o: { status: "succeeded" | "failed"; cost: CostStatus; operation?: string; sourceId?: string; connection?: string | null; reaped?: boolean }) {
  const connection = o.connection === undefined ? "ssh" : o.connection;
  const r = startRun(app, { kind: "manual", agentId: w.watcher.id, projectId: w.project.id, refs: { observe: true, sourceId: o.sourceId ?? "src-x", operation: o.operation ?? "read", ...(connection === null ? {} : { connection }) }, leaseSec: 120 });
  // 회수(reapRuns)는 비용 상태를 넘기지 않는다 - endRun 기본값 none.
  if (o.reaped) endRun(app, r.id, { status: "failed", outcome: "lease-expired" });
  else endRun(app, r.id, { status: o.status, outcome: o.status === "succeeded" ? "observed" : "unreadable", usage: zero, costStatus: o.cost });
  return r.id;
}

test("ORB-223 ① 서버 지문 확인 전 probe 가 실패해도 원장은 '쓴 것 없음'이고 배포 입장이 막히지 않는다", async () => {
  const w = world();
  createBudget(w.app, { scope: "global", metric: "runs", window: "day", limit: 30 }, "test");
  const s = await addSource(w.app, { projectId: w.project.id, name: "시범 서버", agentId: w.watcher.id, connection: { kind: "ssh", target: { host: "example.internal", port: 22, user: "operator", auth: { kind: "agent" } }, log: { kind: "docker-logs", container: "app", since: "2026-10-20T00:00:00.000Z" } } }, w.owner.id);
  const after = await readSource(w.app, s.id, true);
  assert.equal(after.status, "unreadable");
  assert.match(after.problem ?? "", /서버 지문을 먼저 확인/);
  const rows = all<{ status: string; counts_run: number; usd: number | null }>(w.app.db, "SELECT status, counts_run, usd FROM cost_events");
  assert.deepEqual(rows.map((r) => [r.status, r.counts_run]), [["none", 0]], "probe 실패가 가격 모름·실행 1번으로 들어갔다");
  assert.equal(used(w.app).unpriced, 0);
  assert.equal(used(w.app).runs, 0);
  assert.deepEqual(budgetAdmission(w.app, deployReq(w.project.id)), { ok: true });
  assert.deepEqual(admit(w.app, deployReq(w.project.id)), { ok: true });
});

test("ORB-223 ② 모니터링 정기 읽기 100번 뒤에도 실행 횟수 사용량은 늘지 않는다 - 사전 검사는 그대로 받는다", () => {
  const w = world();
  createBudget(w.app, { scope: "global", metric: "runs", window: "day", limit: 1 }, "test");
  for (let i = 0; i < 100; i++) observeRun(w.app, w, { status: i % 10 === 0 ? "failed" : "succeeded", cost: "none" });
  const u = used(w.app);
  assert.equal(u.events, 100);
  assert.equal(u.runs, 0, "모니터링 읽기가 모델 실행 횟수를 먹었다");
  assert.equal(u.unpriced, 0);
  const req: AdmissionRequest = { kind: "observe", trigger: "auto", projectId: w.project.id, agentId: w.watcher.id };
  assert.deepEqual(budgetAdmission(w.app, req), { ok: true }, "읽기 100번 뒤 다음 읽기가 막혔다");
  // 입장 검사는 그대로: 한도 0 이면 관측도 막힌다(D-028).
  const z = world();
  createBudget(z.app, { scope: "global", metric: "runs", window: "day", limit: 0 }, "test");
  const zr = budgetAdmission(z.app, { ...req, projectId: z.project.id, agentId: z.watcher.id });
  assert.equal(zr.ok, false);
  if (!zr.ok) assert.equal(zr.code, "BUDGET_HARD");
});

test("ORB-223 ③ 위반 주입 - 진짜 모델 run·진단·클라우드 읽기의 가격 모름은 0 이 되지 않고 금액 예산의 모델 입장을 막는다(배포는 ORB-235 로 예산 밖)", () => {
  const cases: { name: string; make: (w: ReturnType<typeof world>) => string; counts: number }[] = [
    { name: "모델 run", counts: 1, make: (w) => { const r = startRun(w.app, { kind: "manual", agentId: w.watcher.id, projectId: w.project.id, brain: "fake-unknown" }); endRun(w.app, r.id, { status: "succeeded", outcome: "completed", usage: { in: 10, out: 5, cacheRead: 0, cacheWrite: 0 }, costStatus: "unpriced" }); return r.id; } },
    { name: "모델 이름 없는 위임", counts: 1, make: (w) => { const r = startRun(w.app, { kind: "delegate", agentId: w.watcher.id, projectId: w.project.id, refs: { observe: true } }); endRun(w.app, r.id, { status: "failed", outcome: "failed", usage: zero, costStatus: "unpriced" }); return r.id; } },
    { name: "모델 이름 없는 진단", counts: 1, make: (w) => observeRun(w.app, w, { status: "failed", cost: "unpriced", operation: "diagnosis" }) },
    { name: "클라우드 읽기(요금 모름)", counts: 0, make: (w) => observeRun(w.app, w, { status: "succeeded", cost: "unpriced", connection: "cloudwatch" }) },
    { name: "회수된 클라우드 읽기(끝낸 쪽 비용 상태 기본값 none)", counts: 0, make: (w) => observeRun(w.app, w, { status: "failed", cost: "none", connection: "cli-template", reaped: true }) },
    { name: "연결 종류를 모르는 모니터링 run", counts: 0, make: (w) => observeRun(w.app, w, { status: "succeeded", cost: "none", connection: null }) },
  ];
  for (const c of cases) {
    const w = world();
    createBudget(w.app, { scope: "global", metric: "usd", window: "day", limit: 100 }, "test");
    const id = c.make(w);
    const ev = costOfRun(w.app, id);
    assert.equal(ev?.status, "unpriced", `${c.name}: 가격 모름이 사라졌다`);
    assert.equal(ev?.countsRun, c.counts === 1, `${c.name}: 실행 횟수`);
    const r = budgetAdmission(w.app, { kind: "delegate", trigger: "human", projectId: w.project.id, agentId: null });
    assert.equal(r.ok, false, `${c.name}: 가격 모름을 통과시켰다`);
    if (!r.ok) assert.equal(r.code, "BUDGET_UNPRICED", c.name);
    // 배포는 두뇌 예산을 받지 않는다(ORB-235·#229) - 같은 가격 모름이 배포를 막지 않는다.
    assert.deepEqual(budgetAdmission(w.app, deployReq(w.project.id)), { ok: true }, `${c.name}: 가격 모름이 배포를 막았다`);
  }
});

test("ORB-223 ④ 이미 잘못 들어간 원장 줄은 덧붙이는 보정으로 바로잡힌다 - 원장 줄은 그대로·감사·되돌리기·다시 불러도 같음", () => {
  const home = mkdtempSync(join(tmpdir(), "orb223-"));
  const a = diskApp(home);
  const owner = addPerson(a, { name: "주인" }, "test");
  const project = createProject(a, { name: "운영" }, "test");
  const watcher = createAgent(a, { name: "watch", role: "ops", projectId: project.id }, "test");
  createBudget(a, { scope: "global", metric: "runs", window: "day", limit: 30 }, "test");
  ensureObserve(a);
  run(a.db, "INSERT INTO observe_sources (id, project_id, data) VALUES ('src-ssh', ?, ?), ('src-cw', ?, ?)", project.id, JSON.stringify({ connection: { kind: "ssh" } }), project.id, JSON.stringify({ connection: { kind: "cloudwatch" } }));
  // 옛 코드가 남긴 줄 흉내 - run 이 끝나기 전에 옛 모양의 원장 줄을 직접 넣는다(같은 run 은 한 줄이라 새 규칙이 덮지 못한다).
  const legacy = (refs: Record<string, unknown>, row: { status: string; usd: number | null }, brain: string | null = null): string => {
    const r = startRun(a, { kind: "manual", agentId: watcher.id, projectId: project.id, brain, refs, leaseSec: 120 });
    run(a.db, "INSERT INTO cost_events (run_id, agent_id, project_id, brain, model, in_tok, out_tok, cache_read, cache_write, wall_ms, usd, status, usage_known, counts_run, idempotency_key, at) VALUES (?, ?, ?, ?, NULL, 0, 0, 0, 0, 5, ?, ?, 1, 1, ?, ?)", r.id, watcher.id, project.id, brain, row.usd, row.status, `run:${r.id}`, a.now().toISOString());
    endRun(a, r.id, { status: "failed", outcome: "fixture", usage: zero, costStatus: row.status as CostStatus });
    return r.id;
  };
  const probe = legacy({ observe: true, sourceId: "src-ssh", operation: "probe" }, { status: "unpriced", usd: null });
  const read = legacy({ observe: true, sourceId: "src-ssh", operation: "read" }, { status: "reported", usd: 0 });
  const cloud = legacy({ observe: true, sourceId: "src-cw", operation: "read" }, { status: "unpriced", usd: null });
  const brainRun = legacy({}, { status: "unpriced", usd: null }, "fake-unknown");
  const before = used(a);
  assert.equal(before.unpriced, 3);
  assert.equal(before.runs, 4);

  // 새 프로세스(다른 연결)가 예산 모듈을 처음 쓸 때 저절로 바로잡는다.
  const b = diskApp(home);
  const fixed = used(b);
  assert.equal(fixed.runs, 1, "모델 run 하나만 실행 횟수에 남아야 한다");
  assert.equal(fixed.unpriced, 2, "클라우드 읽기·모델 run 의 가격 모름은 남아야 한다");
  assert.equal(costOfRun(b, probe)?.status, "none");
  assert.equal(costOfRun(b, read)?.status, "none");
  assert.equal(costOfRun(b, cloud)?.status, "unpriced");
  assert.equal(costOfRun(b, cloud)?.countsRun, false);
  assert.equal(costOfRun(b, brainRun)?.status, "unpriced");
  assert.equal(costOfRun(b, brainRun)?.countsRun, true);
  // 원장 줄은 그대로다(덧붙이기만).
  const raw = all<{ run_id: string; status: string; counts_run: number }>(b.db, "SELECT run_id, status, counts_run FROM cost_events ORDER BY id");
  assert.deepEqual(raw.map((r) => [r.status, r.counts_run]), [["unpriced", 1], ["reported", 1], ["unpriced", 1], ["unpriced", 1]]);
  const audits = listAudit(b, { subject: "cost_events" }).filter((x) => x.action === "budget.ledger.fix");
  assert.equal(audits.length, 1);
  assert.equal((audits[0]!.detail as { fixed: number }).fixed, 3);
  assert.equal((audits[0]!.detail as { toNone: number }).toNone, 2);
  // 다시 불러도 같다 - 새로 바로잡을 줄이 없고 감사도 늘지 않는다.
  assert.equal(repairLedger(b), 0);
  assert.equal(listAudit(b, { subject: "cost_events" }).filter((x) => x.action === "budget.ledger.fix").length, 1);
  // 되돌리기: 보정 줄을 지우면 원래 값으로 읽힌다.
  run(b.db, "DELETE FROM cost_event_fixes");
  assert.equal(used(b).unpriced, 3);
  assert.equal(used(b).runs, 4);
});

/** 옛 코드가 남긴 원장 줄 흉내(같은 run 은 한 줄이라 새 규칙이 덮지 못한다). */
function legacyRow(app: ReturnType<typeof memApp>, agentId: string, projectId: string, refs: Record<string, unknown>, status: string, usd: number | null): string {
  const r = startRun(app, { kind: "manual", agentId, projectId, refs, leaseSec: 120 });
  run(app.db, "INSERT INTO cost_events (run_id, agent_id, project_id, brain, model, in_tok, out_tok, cache_read, cache_write, wall_ms, usd, status, usage_known, counts_run, idempotency_key, at) VALUES (?, ?, ?, NULL, NULL, 0, 0, 0, 0, 5, ?, ?, 1, 1, ?, ?)", r.id, agentId, projectId, usd, status, `run:${r.id}`, app.now().toISOString());
  endRun(app, r.id, { status: "succeeded", outcome: "fixture", usage: zero, costStatus: status as CostStatus });
  return r.id;
}

test("ORB-223 ⑤ 잘못 센 모니터링 줄로 열린 hard 사건은 보정 뒤 풀린다 - 사람이 '계속 멈춤'으로 정한 사건·진짜 사용량으로 닿은 사건은 그대로", () => {
  const home = mkdtempSync(join(tmpdir(), "orb223-hard-"));
  const a = diskApp(home);
  const project = createProject(a, { name: "운영" }, "test");
  const watcher = createAgent(a, { name: "watch", role: "ops", projectId: project.id }, "test");
  const other = createProject(a, { name: "다른" }, "test");
  const busy = createAgent(a, { name: "busy", role: "ops", projectId: other.id }, "test");
  createBudget(a, { scope: "project", scopeId: project.id, metric: "runs", window: "day", limit: 2 }, "test");
  createBudget(a, { scope: "project", scopeId: other.id, metric: "runs", window: "day", limit: 1 }, "test");
  createBudget(a, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  for (let i = 0; i < 2; i++) legacyRow(a, watcher.id, project.id, { observe: true, sourceId: "src-x", operation: "read" }, "reported", 0);
  // 다른 프로젝트는 진짜 두뇌 run 으로 한도에 닿았다 - 보정이 풀면 안 된다.
  const br = startRun(a, { kind: "manual", agentId: busy.id, projectId: other.id, brain: "fake-unknown" });
  endRun(a, br.id, { status: "succeeded", outcome: "completed", usage: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.01, costStatus: "estimated" });
  const req = (p: string, ag: string): AdmissionRequest => ({ kind: "delegate", trigger: "human", projectId: p, agentId: ag });
  const before = budgetAdmission(a, req(project.id, watcher.id));
  assert.equal(before.ok ? "OK" : before.code, "BUDGET_HARD", "준비: 잘못 센 모니터링 줄로 hard 사건이 열려야 한다");
  const otherBefore = budgetAdmission(a, req(other.id, busy.id));
  assert.equal(otherBefore.ok ? "OK" : otherBefore.code, "BUDGET_HARD");
  assert.equal(all(a.db, "SELECT 1 FROM budget_incidents WHERE level = 'hard' AND resolved_at IS NULL").length, 2);

  const b = diskApp(home);
  assert.deepEqual(budgetAdmission(b, req(project.id, watcher.id)), { ok: true }, "보정 뒤에도 잘못 열린 사건이 막는다");
  const still = budgetAdmission(b, req(other.id, busy.id));
  assert.equal(still.ok ? "OK" : still.code, "BUDGET_HARD", "진짜 사용량으로 닿은 사건까지 풀었다");
  const resolutionOf = (projectId: string) => all<{ resolution: string | null }>(b.db, "SELECT i.resolution FROM budget_incidents i JOIN budgets g ON g.id = i.budget_id WHERE i.level = 'hard' AND g.scope_id = ?", projectId).map((r) => r.resolution);
  assert.deepEqual(resolutionOf(project.id), ["ledger-fix"]);
  assert.deepEqual(resolutionOf(other.id), [null]);
  assert.equal(listAudit(b, {}).filter((x) => x.action === "budget.resolve" && (x.detail as { why?: string }).why === "ledger-fix").length, 1);
});

test("ORB-223 ⑤-reject 사람이 카드로 '계속 멈춤'을 적용한 사건은 보정해도 풀지 않는다", async () => {
  const { issueRaiseCard } = await import("../../src/budget/budget.ts");
  const { applyApproval, receiveApproval } = await import("../../src/approvals/approvals.ts");
  const home = mkdtempSync(join(tmpdir(), "orb223-kept-"));
  const a = diskApp(home);
  const owner = addPerson(a, { name: "주인" }, "test");
  const project = createProject(a, { name: "운영" }, "test");
  const watcher = createAgent(a, { name: "watch", role: "ops", projectId: project.id }, "test");
  createBudget(a, { scope: "global", metric: "runs", window: "day", limit: 1 }, "test");
  legacyRow(a, watcher.id, project.id, { observe: true, sourceId: "src-x", operation: "read" }, "reported", 0);
  const r0 = budgetAdmission(a, { kind: "delegate", trigger: "human", projectId: project.id, agentId: watcher.id });
  assert.equal(r0.ok ? "OK" : r0.code, "BUDGET_HARD");
  const inc = all<{ id: string }>(a.db, "SELECT id FROM budget_incidents WHERE level = 'hard'")[0]!;
  const card = issueRaiseCard(a, inc.id, "test");
  receiveApproval(a, { id: card.id, answer: "reject", personId: owner.id, seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  applyApproval(a, card.id, "test");
  const b = diskApp(home);
  const r1 = budgetAdmission(b, { kind: "delegate", trigger: "human", projectId: project.id, agentId: watcher.id });
  assert.equal(r1.ok ? "OK" : r1.code, "BUDGET_HARD", "사람의 계속 멈춤 결정을 보정이 덮었다");
  assert.equal(used(b).runs, 0, "보정 자체는 됐다");
});

test("ORB-223 ⑥ 옛 줄이 1만 건을 넘어도 한 번에 다 바로잡는다", () => {
  const home = mkdtempSync(join(tmpdir(), "orb223-many-"));
  const a = diskApp(home);
  const project = createProject(a, { name: "운영" }, "test");
  createBudget(a, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const at = a.now().toISOString();
  const n = 10_050;
  run(a.db, `WITH RECURSIVE k(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM k WHERE i < ${n})
    INSERT INTO runs (id, project_id, kind, status, outcome, refs, started_at, ended_at, cost_status) SELECT 'old-' || i, ?, 'manual', 'succeeded', 'observed', '{"observe":true,"operation":"read","sourceId":"s"}', ?, ?, 'reported' FROM k`, project.id, at, at);
  run(a.db, `INSERT INTO cost_events (run_id, project_id, wall_ms, usd, status, usage_known, counts_run, idempotency_key, at) SELECT id, project_id, 0, 0, 'reported', 1, 1, 'run:' || id, ? FROM runs WHERE id LIKE 'old-%'`, at);
  assert.equal(used(a).runs, n);
  const b = diskApp(home);
  assert.equal(used(b).runs, 0, "남은 옛 줄이 실행 횟수를 먹는다");
  assert.equal(all(b.db, "SELECT 1 FROM cost_event_fixes").length, n);
  assert.equal(repairLedger(b), 0);
});

test("ORB-223 ⑦ 회수된 SSH 읽기는 none(모델·요금 없음) - 옛 SSH 줄의 사용량 모름도 보정되어 토큰 예산을 막지 않는다", () => {
  const w = world();
  createBudget(w.app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const reaped = observeRun(w.app, w, { status: "failed", cost: "none", reaped: true });
  assert.equal(costOfRun(w.app, reaped)?.status, "none");
  assert.equal(costOfRun(w.app, reaped)?.usageKnown, true);

  const home = mkdtempSync(join(tmpdir(), "orb223-usage-"));
  const a = diskApp(home);
  const project = createProject(a, { name: "운영" }, "test");
  const watcher = createAgent(a, { name: "watch", role: "ops", projectId: project.id }, "test");
  createBudget(a, { scope: "global", metric: "tokens", window: "day", limit: 100 }, "test");
  ensureObserve(a);
  run(a.db, "INSERT INTO observe_sources (id, project_id, data) VALUES ('src-ssh', ?, ?)", project.id, JSON.stringify({ connection: { kind: "ssh" } }));
  // 옛 코드: 회수된 SSH 읽기 → 사용량 모름(usage_known 0, 토큰 NULL)·가격 모름.
  const r = startRun(a, { kind: "manual", agentId: watcher.id, projectId: project.id, refs: { observe: true, sourceId: "src-ssh", operation: "read" }, leaseSec: 120 });
  run(a.db, "INSERT INTO cost_events (run_id, agent_id, project_id, wall_ms, usd, status, usage_known, counts_run, idempotency_key, at) VALUES (?, ?, ?, 0, NULL, 'unpriced', 0, 1, ?, ?)", r.id, watcher.id, project.id, `run:${r.id}`, a.now().toISOString());
  endRun(a, r.id, { status: "failed", outcome: "lease-expired" });
  const req: AdmissionRequest = { kind: "delegate", trigger: "human", projectId: project.id, agentId: watcher.id };
  const before = budgetAdmission(a, req);
  assert.equal(before.ok ? "OK" : before.code, "BUDGET_UNKNOWN_USAGE", "준비: 옛 줄이 토큰 예산을 막아야 한다");
  const b = diskApp(home);
  assert.deepEqual(budgetAdmission(b, req), { ok: true }, "보정 뒤에도 사용량 모름이 남았다");
  const ev = costOfRun(b, r.id);
  assert.deepEqual([ev?.status, ev?.usageKnown, ev?.inTok, ev?.countsRun], ["none", true, 0, false]);
  assert.equal(all<{ usage_known: number }>(b.db, "SELECT usage_known FROM cost_events WHERE run_id = ?", r.id)[0]?.usage_known, 0, "원장 줄은 그대로");
});
