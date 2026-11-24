import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { saveBrain } from "../../src/brains/index.ts";
import { delegationDone } from "../../src/delegate/index.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, addRepo, createProject, removeMember, setMember } from "../../src/org/projects.ts";
import { endRun, reapRuns, startRun, touchRun } from "../../src/org/runs.ts";
import { checkoutWork, createWork, finishCheckout, transitionWork } from "../../src/org/work.ts";
import { ACTIVITY_TOPIC, type ActivityResponse } from "../../ui/src/lib/activity.ts";
import { stubAdmissions } from "../delegate/helpers.ts";
import { initRepo, projectFiles, tapScript, tmp } from "../runner/helpers.ts";
import { call, cleanup, client, clock, diskApp, login, memApp, serve, sse } from "./helpers.ts";

stubAdmissions();
after(cleanup);

async function read(api: ReturnType<typeof client>) {
  const response = await api.get("/api/activity");
  assert.equal(response.status, 200, response.text);
  return (response.json as ActivityResponse).runs;
}

test("running delegation publishes real fake-model steps and project, issue and agent in one read", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 })));
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  saveBrain(app, { name: "activity-steps", kind: "fake", permission: "workspace-write", timeoutSec: 10,
    inactivitySec: 10, options: { scenario: "steps", intervalMs: 250, steps: 30 } }, "test");
  const agent = createAgent(app, { name: "activity-lead", projectId: project.id, role: "lead", brain: "activity-steps" }, "test");
  const issue = createWork(app, { projectId: project.id, title: "위임 활동 시험" }, `person:${owner.id}`);
  const web = await serve(app);
  const session = await login(app, web, owner.id);
  const api = client(web, session);
  const stream = await sse(web.port, { cookie: session.cookie });
  const start = await api.post(`/api/work/${issue.id}/delegate`);
  assert.equal(start.status, 200, start.text);
  const { runId, status } = start.json as { runId: string; status: string };
  try {
    assert.equal(status, "running");
    await read(api);
    await stream.waitFor(events => events.some(e => e.data.topic === "activity" && e.data.id === runId));
    const row = (await read(api)).find(r => r.id === runId)!;
    assert.equal(row.status, "running");
    assert.equal(row.kind, "delegate");
    assert.equal(row.stage, "brain");
    assert.deepEqual(row.agent, { id: agent.id, name: agent.name, role: agent.role, look: agent.look });
    assert.deepEqual(row.project, { id: project.id, name: project.name });
    assert.deepEqual(row.issue, { id: issue.id, title: issue.title });
    assert.ok(row.stageStartedAt! >= row.startedAt!);
    assert.ok(row.lastProgressAt! > row.stageStartedAt!);
    assert.ok(row.activities.some(e => e.kind === "read" && e.target === "README.md" && e.at > row.stageStartedAt!));
    assert.equal(row.waitingForHuman, false);
    assert.deepEqual(stream.events.find(e => e.data.topic === ACTIVITY_TOPIC)?.data,
      { topic: "activity", id: runId, projectId: project.id });
  } finally {
    await api.post(`/api/runs/${runId}/cancel`);
    await delegationDone(runId);
    stream.close();
  }
});

test("no model events keeps the run or known stage start as progress and completed rows expire after two minutes", async () => {
  const time = clock();
  const app = memApp({ now: time.now });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "project" }, "test");
  const web = await serve(app);
  const api = client(web, await login(app, web, owner.id));
  const run = startRun(app, { kind: "delegate", projectId: project.id });
  const current = async () => (await read(api)).find(row => row.id === run.id);
  time.advance(2000);
  const silent = (await current())!;
  assert.equal(silent.lastProgressAt, run.startedAt);
  assert.equal(silent.stage, null);
  assert.equal(silent.stageStartedAt, null);
  assert.deepEqual(silent.activities, []);
  assert.equal(silent.agent, null);
  assert.equal(silent.issue, null);

  touchRun(app, run.id, { refs: { stage: "check" } });
  const checkStart = time.now().toISOString();
  time.advance(2000);
  touchRun(app, run.id, { refs: { stage: "check", receiptIds: ["receipt"] } });
  assert.equal((await current())?.stageStartedAt, checkStart);
  assert.equal((await current())?.lastProgressAt, checkStart);

  endRun(app, run.id, { status: "failed", outcome: "fixture" });
  const ended = (await current())!;
  assert.equal(ended.status, "failed");
  assert.equal(ended.stage, "done");
  assert.equal(ended.endedAt, time.now().toISOString());
  time.advance(120_000);
  assert.equal(await current(), undefined);
});

test("activity read and its SSE topic require project membership for non-owners and follow revocation", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  const viewer = addPerson(app, { name: "viewer", role: "viewer" }, "test");
  const visible = createProject(app, { name: "visible" }, "test");
  const hidden = createProject(app, { name: "hidden" }, "test");
  setMember(app, visible.id, viewer.id, "viewer", "test");
  const a = startRun(app, { kind: "delegate", projectId: visible.id });
  const b = startRun(app, { kind: "delegate", projectId: hidden.id });
  const global = startRun(app, { kind: "review" });
  const web = await serve(app);
  const viewerSession = await login(app, web, viewer.id);
  const api = client(web, viewerSession);
  const stream = await sse(web.port, { cookie: viewerSession.cookie });
  const seq = app.bus.lastSeq();
  assert.equal((await call(web.port, "/api/activity")).status, 401);
  assert.deepEqual((await read(api)).map(row => row.id), [a.id]);
  assert.deepEqual(new Set((await read(client(web, await login(app, web, owner.id)))).map(row => row.id)), new Set([a.id, b.id, global.id]));
  app.bus.emit("activity", { id: b.id, projectId: hidden.id });
  app.bus.emit("activity", { id: global.id });
  app.bus.emit("activity", { id: a.id, projectId: visible.id });
  await stream.waitFor(events => events.some(e => e.data.id === a.id));
  assert.deepEqual(stream.events.filter(e => e.data.topic === "activity").map(e => e.data.id), [a.id]);

  removeMember(app, visible.id, viewer.id, "test");
  app.bus.emit("activity", { id: a.id, projectId: visible.id });
  app.bus.emit("run", { id: "sentinel" });
  await stream.waitFor(events => events.some(e => e.data.id === "sentinel"));
  assert.deepEqual(stream.events.filter(e => e.data.topic === "activity").map(e => e.data.id), [a.id]);
  assert.deepEqual(await read(api), []);
  const replay = await sse(web.port, { cookie: viewerSession.cookie, "last-event-id": String(seq) });
  await replay.waitFor(events => events.some(e => e.data.id === "sentinel"));
  assert.deepEqual(replay.events.filter(e => e.data.topic === "activity"), []);
  replay.close();
  stream.close();
});

test("restart recovery follows reapRuns and never reports the interrupted run as active", async () => {
  const home = tmp("orbit-activity-restart-");
  const first = diskApp(home);
  const owner = addPerson(first, { name: "owner" }, "test");
  const project = createProject(first, { name: "project" }, "test");
  const run = startRun(first, { kind: "delegate", projectId: project.id });
  touchRun(first, run.id, { refs: { stage: "brain" } });
  first.db.close();
  const restarted = diskApp(home);
  assert.deepEqual(reapRuns(restarted).map(row => row.id), [run.id]);
  const web = await serve(restarted);
  const rows = await read(client(web, await login(restarted, web, owner.id)));
  assert.deepEqual(rows.map(row => [row.id, row.status, row.stage, row.activities]), [[run.id, "failed", "done", []]]);
});

test("a global agent on a project is visible and a candidate waits only while its issue is in review", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "project" }, "test");
  const agent = createAgent(app, { name: "shared-agent", role: "builder", brain: "fake" }, "test");
  const issue = createWork(app, { projectId: project.id, title: "결정 대기" }, `person:${owner.id}`);
  const run = startRun(app, { kind: "delegate", projectId: project.id, agentId: agent.id, workItemId: issue.id });
  const web = await serve(app);
  const session = await login(app, web, owner.id);
  const api = client(web, session);
  const row = async () => (await read(api)).find(r => r.id === run.id)!;
  assert.equal((await row()).agent?.id, agent.id);
  assert.equal((await row()).waitingForHuman, false);

  assert.ok(checkoutWork(app, issue.id, run.id, agent.id));
  const stream = await sse(web.port, { cookie: session.cookie });
  finishCheckout(app, issue.id, run.id, "in_review", "test");
  endRun(app, run.id, { status: "succeeded", outcome: "candidate" });
  const notified = (topic: string, id: string) => stream.events.some(e => e.data.topic === topic && e.data.id === id);
  await stream.waitFor(() => notified("work", issue.id) && notified("run", run.id));
  assert.equal((await row()).waitingForHuman, true);
  transitionWork(app, issue.id, "done", `person:${owner.id}`);
  assert.equal((await row()).waitingForHuman, false);
});

test("an open stream stops before sending activity to an expired session", async () => {
  const time = clock();
  const app = memApp({ now: time.now });
  const owner = addPerson(app, { name: "owner" }, "test");
  const web = await serve(app);
  const session = await login(app, web, owner.id);
  const stream = await sse(web.port, { cookie: session.cookie });
  time.advance(12 * 60 * 60 * 1000 + 1);
  app.bus.emit("activity", { id: "private-activity" });
  await stream.waitFor(() => stream.ended());
  assert.deepEqual(stream.events, []);
});
