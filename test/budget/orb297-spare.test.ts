// ORB-297 S06 — 자동 스킬 요약은 실행 횟수 한도의 마지막 자리를 쓰지 않는다: 맡기기 한 번 뒤 요약 때문에 한도에 닿아 멈추지 않는다.
// 남길 자리가 없으면 BUDGET_SPARE 로 건너뛰고(멈춤 사건·알림을 열지 않음), 자리가 넉넉하면 요약은 그대로 돈다. 사람이 시작한 일은 그대로.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { budgetAdmission, createBudget } from "../../src/budget/budget.ts";
import { all } from "../../src/core/db.ts";
import { type AdmissionRequest, hasAdmission, registerAdmission } from "../../src/core/hooks.ts";
import { createAgent } from "../../src/org/agents.ts";
import { createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { runLine } from "../../ui/src/lib/run-text.ts";
import { clock, orgApp } from "../org/helpers.ts";

for (const n of ["estop", "unattended"]) if (!hasAdmission(n)) registerAdmission(n, () => ({ ok: true }));

function world(limit: number) {
  const c = clock("2026-11-15T09:00:00.000Z");
  const app = orgApp({ now: c.now });
  const p = createProject(app, { name: "요약" }, "test");
  const a = createAgent(app, { name: "lead", projectId: p.id }, "test");
  createBudget(app, { scope: "agent", scopeId: a.id, metric: "runs", window: "day", limit }, "test");
  const delegated = () => {
    const id = startRun(app, { kind: "delegate", agentId: a.id, projectId: p.id, brain: "fake" }).id;
    c.advance(60);
    endRun(app, id, { status: "succeeded", outcome: "completed", usage: { in: 10, out: 2, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.01, costStatus: "estimated" });
  };
  const req = (o: Partial<AdmissionRequest> = {}): AdmissionRequest => ({ kind: "review", trigger: "auto", agentId: a.id, projectId: p.id, ...o });
  const incidents = () => all(app.db, "SELECT 1 FROM budget_incidents").length;
  return { app, delegated, req, incidents };
}
const codeOf = (x: ReturnType<typeof budgetAdmission>): string => (x.ok ? "OK" : x.code);

test("ORB-297 S06 한도 2 · 맡기기 1번 뒤 자동 요약은 건너뜀(BUDGET_SPARE) — 멈춤 사건을 열지 않고, 다음 맡기기는 그대로 들어간다", () => {
  const w = world(2);
  w.delegated();
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ leaveRuns: 1 }))), "BUDGET_SPARE");
  assert.equal(w.incidents(), 0, "자동 요약이 한도 닿음 사건을 열었다");
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ kind: "delegate", trigger: "human" }))), "OK", "요약 때문에 맡기기가 막혔다");
});

test("ORB-297 S06 한도 1 · 맡기기 1번으로 이미 한도 — 자동 요약이 hard 사건·멈춤 알림을 새로 열지 않는다(남길 자리 검사가 먼저)", () => {
  const w = world(1);
  w.delegated();
  const before = w.incidents(); // 맡기기 자신이 한도에 닿으며 연 사건(있다면)은 그대로 — 요약이 더 열지 않는다
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ leaveRuns: 1 }))), "BUDGET_SPARE");
  assert.equal(w.incidents(), before);
});

test("ORB-297 S06 자리가 넉넉하면(한도 3 · 사용 1) 자동 요약은 그대로 — 남길 자리 없이 부르면(사람 요청) 지금처럼 한도까지 쓴다", () => {
  const w = world(3);
  w.delegated();
  assert.equal(codeOf(budgetAdmission(w.app, w.req({ leaveRuns: 1 }))), "OK");
  const v = world(2);
  v.delegated();
  assert.equal(codeOf(budgetAdmission(v.app, v.req({ trigger: "human" }))), "OK", "사람 요청까지 막았다");
});

test("ORB-297 S06 배선 — 자동 요약(줄의 trigger 가 사람 아님)만 leaveRuns 1 · 화면은 BUDGET_SPARE 를 사람 말로", () => {
  const src = readFileSync(new URL("../../src/skills/summary.ts", import.meta.url), "utf8");
  assert.match(src, /brain: profile\.name, \.\.\.\(rowTrigger === "human" \? \{\} : \{ leaveRuns: 1 \}\) \}\);/);
  const line = runLine({ id: "r", status: "held", outcome: "BUDGET_SPARE", error: "BUDGET_SPARE: 실행 횟수 한도 직전이라", summary: null, refs: {} } as never);
  assert.doesNotMatch(`${line.text} ${line.reason ?? ""}`, /BUDGET_SPARE/);
});
