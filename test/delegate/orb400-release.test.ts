import assert from "node:assert/strict";
import test, { after } from "node:test";
import { all } from "../../src/core/db.ts";
import { runTickTasks } from "../../src/core/hooks.ts";
import { delegate } from "../../src/delegate/index.ts";
import { endRun, getRun, reapRuns, startRun } from "../../src/org/runs.ts";
import { checkoutWork, createWork, getWork } from "../../src/org/work.ts";
import { cleanup, stubAdmissions, world } from "./helpers.ts";

stubAdmissions();
after(cleanup);

test("ORB-400: a failed checkout finish rolls back, and the next healthy tick releases only ended runs", async () => {
  const { app, project, agent, work, owner } = world({ brain: "fake-orb400" });
  const activeWork = createWork(app, { projectId: project.id, title: "Still working" }, "test");
  const activeRun = startRun(app, { projectId: project.id, agentId: agent.id, workItemId: activeWork.id, kind: "delegate" });
  assert.ok(checkoutWork(app, activeWork.id, activeRun.id, agent.id));
  app.db.exec(`CREATE TEMP TRIGGER fail_work_finish BEFORE INSERT ON audit
    WHEN NEW.action IN ('work.finish', 'work.release')
    BEGIN SELECT RAISE(ABORT, 'fixture: audit write unavailable'); END;`);
  const result = await delegate(app, { workItemId: work.id, actor: `person:${owner.id}`, trigger: "human" });
  assert.equal(result.status, "held");
  const ended = getRun(app, result.runId);
  assert.ok(ended.endedAt);
  assert.match(String(ended.refs.releaseError), /audit write unavailable/);
  const stuck = getWork(app, work.id);
  assert.equal(stuck.status, "in_progress");
  assert.equal(stuck.checkoutRunId, result.runId);
  const workAudit = () => all<{ action: string; detail: string }>(app.db,
    "SELECT action, detail FROM audit WHERE subject = ? AND action IN ('work.finish', 'work.release')", work.id);
  assert.deepEqual(workAudit(), []);

  await runTickTasks(app, app.now());
  assert.deepEqual(getWork(app, work.id), stuck, "a failed recovery audit must roll back the state update");
  assert.deepEqual(workAudit(), []);
  app.db.exec("DROP TRIGGER fail_work_finish");

  const beforeRecovery = app.bus.lastSeq();
  assert.deepEqual(await runTickTasks(app, app.now()), []);
  const released = getWork(app, work.id);
  assert.equal(released.status, "todo");
  assert.equal(released.checkoutRunId, null);
  assert.equal(released.version, stuck.version + 1);
  assert.deepEqual(getRun(app, result.runId), ended);
  assert.equal(getWork(app, activeWork.id).checkoutRunId, activeRun.id);
  assert.equal(getRun(app, activeRun.id).status, "running");
  assert.deepEqual(await runTickTasks(app, app.now()), []);
  const [entry, ...duplicates] = workAudit();
  assert.deepEqual(duplicates, []);
  assert.equal(entry?.action, "work.release");
  assert.equal(JSON.parse(entry.detail).runId, result.runId);
  assert.equal(app.bus.since(beforeRecovery).filter(e => e.topic === "work" && e.id === work.id).length, 1);

  const priorRun = startRun(app, { projectId: project.id, agentId: agent.id, workItemId: work.id, kind: "delegate" });
  assert.ok(checkoutWork(app, work.id, priorRun.id, agent.id));
  assert.equal(endRun(app, priorRun.id, { status: "succeeded", outcome: "candidate" }), true);
  assert.deepEqual(reapRuns(app), []);
  assert.equal(getWork(app, work.id).status, "todo", "startup must recover already-ended runs too");
  assert.equal(getRun(app, priorRun.id).outcome, "candidate");
});
