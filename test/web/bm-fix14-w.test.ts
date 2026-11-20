import assert from "node:assert/strict";
import test, { after } from "node:test";
import { audit } from "../../src/core/audit.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { checkoutWork, createWork, finishCheckout, transitionWork, updateWork, type WorkItem } from "../../src/org/work.ts";
import { cleanup, client, clock, login, memApp, serve } from "./helpers.ts";

after(cleanup);

async function world() {
  const time = clock(new Date("2026-11-20T03:00:00Z"));
  const app = memApp({ now: time.now });
  const owner = addPerson(app, { name: "주인" }, "test");
  const actor = `person:${owner.id}`;
  const project = createProject(app, { name: "프로젝트" }, actor);
  const agent = createAgent(app, { name: "builder", role: "builder", projectId: project.id }, actor);
  const work = createWork(app, { projectId: project.id, title: "원래 제목" }, actor);
  const web = await serve(app);
  const own = client(web, await login(app, web, owner.id));

  const blockByRun = () => {
    const run = startRun(app, { kind: "delegate", workItemId: work.id, agentId: agent.id, projectId: project.id });
    assert.ok(checkoutWork(app, work.id, run.id, agent.id));
    const blocked = finishCheckout(app, work.id, run.id, "blocked", `agent:${agent.id}`);
    assert.ok(endRun(app, run.id, { status: "held", outcome: "admission:BUDGET_UNSET" }));
    return { blocked, runId: run.id };
  };
  const detail = async () => {
    const response = await own.get(`/api/work/${work.id}`);
    assert.equal(response.status, 200, response.text);
    return response.json as WorkItem & { blockedBy: unknown };
  };
  return { app, actor, work, time, blockByRun, detail };
}

test("실제 위임으로 막힌 뒤 제목을 바꾸고 감사 기록이 쌓여도 같은 실행을 가리킨다", async () => {
  const { app, actor, work, time, blockByRun, detail } = await world();
  const { blocked, runId } = blockByRun();
  time.advance(1000);
  const edited = updateWork(app, work.id, blocked.version, { title: "바꾼 제목" }, actor);
  assert.notEqual(edited.updatedAt, blocked.updatedAt);
  for (let i = 0; i < 1000; i++) audit(app, actor, "work.update", work.id, { fields: ["title"] });

  const result = await detail();
  assert.equal(result.status, "blocked");
  assert.equal(result.title, "바꾼 제목");
  assert.deepEqual(result.blockedBy, { kind: "run", runId });
});

test("과거 위임으로 막혔어도 마지막에 사람이 막으면 수동 막힘을 가리킨다", async () => {
  const { app, actor, work, blockByRun, detail } = await world();
  blockByRun();
  transitionWork(app, work.id, "todo", actor);
  transitionWork(app, work.id, "blocked", actor);
  assert.deepEqual((await detail()).blockedBy, { kind: "manual" });
});

test("할 일로 되돌리면 원인을 비우고 다시 위임으로 막히면 새 실행을 가리킨다", async () => {
  const { app, actor, work, blockByRun, detail } = await world();
  const first = blockByRun();
  transitionWork(app, work.id, "todo", actor);
  const restored = await detail();
  assert.equal(restored.status, "todo");
  assert.equal(restored.blockedBy, null);
  const second = blockByRun();
  assert.notEqual(first.runId, second.runId);
  assert.deepEqual((await detail()).blockedBy, { kind: "run", runId: second.runId });
});

