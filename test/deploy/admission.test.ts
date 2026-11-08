import assert from "node:assert/strict";
import test, { after } from "node:test";
import { admit, type AdmissionRequest } from "../../src/core/hooks.ts";
import { budgetAdmission, createBudget } from "../../src/budget/budget.ts";
import { setEstop } from "../../src/heartbeat/index.ts";
import { createProject } from "../../src/org/projects.ts";
import { cleanup, memApp } from "../web/helpers.ts";
import { startRun, endRun } from "../../src/org/runs.ts";
after(cleanup);
const request = (projectId: string, trigger: "human" | "auto" = "human") => ({ kind: "deploy", projectId, agentId: null, trigger } as AdmissionRequest);
test("deploy checks the real budget function for human and auto; unset is closed", () => {
  const app = memApp(); const p = createProject(app, { name: "deploy" }, "test");
  for (const trigger of ["human", "auto"] as const) {
    const r = budgetAdmission(app, request(p.id, trigger));
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.code, "BUDGET_UNSET");
  }
});
test("deploy zero, unsettled and unpriced are closed; own reservation is excluded", () => {
  for (const kind of ["zero", "unsettled", "unpriced"] as const) {
    const app = memApp(); const p = createProject(app, { name: kind }, "test");
    createBudget(app, { scope: "global", metric: "runs", window: "day", ...(kind === "zero" ? { limit: 0 } : { unlimited: true }) }, "test");
    let id: string | undefined;
    if (kind !== "zero") {
      id = startRun(app, { kind: "manual", projectId: p.id, refs: { deploy: true } }).id;
      if (kind === "unsettled") assert.deepEqual(budgetAdmission(app, { ...request(p.id), runId: id }), { ok: true });
      else endRun(app, id, { status: "failed", outcome: "fixture", usage: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, costUsd: null, costStatus: "unpriced" });
    }
    const r = budgetAdmission(app, request(p.id)); assert.equal(r.ok, false, kind);
    if (!r.ok) assert.equal(r.code, kind === "zero" ? "BUDGET_HARD" : kind === "unpriced" ? "BUDGET_UNPRICED" : "BUDGET_UNSETTLED");
  }
});
test("deploy admission is supported, budget zero blocks, ESTOP blocks the human button", () => {
  const app = memApp(); const p = createProject(app, { name: "deploy" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  assert.deepEqual(admit(app, request(p.id)), { ok: true });
  setEstop(app, { on: true, by: "test" });
  const r = admit(app, request(p.id)); assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.code, "ESTOP");
});
test("deploy hard run limit includes settled manual deployment runs", () => {
 const app=memApp(),p=createProject(app,{name:"hard"},"test");
 createBudget(app,{scope:"global",metric:"runs",window:"day",limit:1},"test");
 const r=startRun(app,{kind:"manual",projectId:p.id,refs:{deploy:true}});
 endRun(app,r.id,{status:"succeeded",outcome:"fixture",usage:{in:0,out:0,cacheRead:0,cacheWrite:0},costUsd:0,costStatus:"reported"});
 const result=budgetAdmission(app,request(p.id));assert.equal(result.ok,false);
 if(!result.ok)assert.equal(result.code,"BUDGET_HARD");
});

