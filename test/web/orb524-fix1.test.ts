import assert from "node:assert/strict";
import test, { after } from "node:test";
import { addSource } from "../../src/observe/index.ts";
import { secretRef } from "../../src/observe/secrets.ts";
import { ensureObserve, saveSource } from "../../src/observe/store.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import type { ActivityRun } from "../../ui/src/lib/activity.ts";
import { needsSourceHint } from "../../ui/src/lib/observe.ts";
import type { Run } from "../../ui/src/lib/types.ts";
import { activityRender } from "../helpers/activity-render.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

test("fix1 소스 목록 API는 표시할 행이 상한보다 적어도 잘림 가능성을 알려요", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "시험 owner", role: "owner" }, "test");
  const project = createProject(app, { name: "시험 프로젝트", mode: "sm" }, owner.id);
  ensureObserve(app);
  const server = await serve(app);
  const api = client(server, await login(app, server, owner.id));
  const insert = app.db.prepare("INSERT INTO observe_sources (id, project_id, data) VALUES (?, ?, ?)");
  const list = async () => {
    const response = await api.get("/api/observe/sources?projectId=" + project.id);
    assert.equal(response.status, 200);
    return response.json as { sources: unknown[]; skipped: number; truncated?: boolean };
  };

  for (let i = 0; i < 499; i++) insert.run("broken-" + i, project.id, i === 0 ? "{" : "{}");
  const short = await list();
  assert.equal(short.skipped, 499);
  assert.notEqual(short.truncated, true);

  insert.run("broken-499", project.id, "{}");
  insert.run("broken-500", project.id, "{}");
  const capped = await list();
  assert.equal(capped.skipped, 500);
  assert.deepEqual(capped.sources, []);
  assert.equal(capped.truncated, true);
});

async function sourceListFixture(onVaultRead?: (ref: string) => void) {
  const memory = createMemoryVault();
  const app = memApp({ vault: { ...memory, get: async (ref) => {
    onVaultRead?.(ref);
    return memory.get(ref);
  } } });
  const owner = addPerson(app, { name: "시험 owner", role: "owner" }, "test");
  const project = createProject(app, { name: "시험 프로젝트", mode: "sm" }, owner.id);
  const lead = createAgent(app, { name: "lead", role: "lead", projectId: project.id }, owner.id);
  const ops = (name: string) => createAgent(app, { name, role: "ops", projectId: project.id, reportsTo: lead.id }, owner.id);
  const other = ops("other-ops");
  const agent = ops("target-ops");
  const source = await addSource(app, {
    projectId: project.id, name: "서버 로그", agentId: other.id,
    connection: { kind: "cloudwatch", region: "ap-northeast-2", group: "/fake/app", pattern: "", auth: { kind: onVaultRead ? "keys" : "default" } },
  }, owner.id);
  const server = await serve(app);
  const api = client(server, await login(app, server, owner.id));
  const insert = app.db.prepare("INSERT INTO observe_sources (id, project_id, data) VALUES (?, ?, ?)");
  return {
    source, agent,
    add(id: string, agentId = source.agentId) {
      insert.run(id, project.id, JSON.stringify({ ...source, id, agentId }));
    },
    reassign(agentId: string) {
      saveSource(app, { ...source, agentId });
    },
    async list() {
      const response = await api.get("/api/observe/sources?projectId=" + project.id);
      assert.equal(response.status, 200);
      return response.json as { sources: { id: string; agentId: string }[]; skipped: number; truncated: boolean };
    },
  };
}

test("fix3 소스를 읽는 동안 새 담당 소스가 생기면 목록이 완전한지 몰라요", async () => {
  let addDuringRead: (() => void) | undefined;
  const fixture = await sourceListFixture(() => {
    const add = addDuringRead;
    addDuringRead = undefined;
    add?.();
  });
  const addedId = fixture.source.id + "-added";
  addDuringRead = () => fixture.add(addedId, fixture.agent.id);

  const first = await fixture.list();
  assert.equal(addDuringRead, undefined, "목록 순회 중 금고를 읽을 때 소스를 추가했어요");
  assert.deepEqual(first.sources.map(s => s.id), [fixture.source.id]);
  assert.equal(first.skipped, 0);
  assert.equal(first.truncated, true);
  assert.equal(needsSourceHint({ data: first }, fixture.agent.id), false);

  const second = await fixture.list();
  assert.deepEqual(second.sources.map(s => s.id), [fixture.source.id, addedId]);
  assert.equal(second.sources.find(s => s.id === addedId)?.agentId, fixture.agent.id);
  assert.equal(second.truncated, false);
  assert.equal(needsSourceHint({ data: second }, fixture.agent.id), false);
});

test("fix4 뒤 소스를 읽는 동안 앞 소스의 담당이 바뀌면 목록이 완전한지 몰라요", async () => {
  let vaultRef: string | undefined;
  let reassignDuringRead: (() => void) | undefined;
  const fixture = await sourceListFixture(ref => {
    if (ref !== vaultRef) return;
    const reassign = reassignDuringRead;
    reassignDuringRead = undefined;
    reassign?.();
  });
  const laterId = fixture.source.id + "-later";
  fixture.add(laterId);
  vaultRef = secretRef(laterId, "access-id");
  reassignDuringRead = () => fixture.reassign(fixture.agent.id);

  const first = await fixture.list();
  assert.equal(reassignDuringRead, undefined, "뒤 소스의 금고를 읽는 동안 앞 소스의 담당을 바꿨어요");
  assert.deepEqual(first.sources.map(s => [s.id, s.agentId]), [
    [fixture.source.id, fixture.source.agentId], [laterId, fixture.source.agentId],
  ]);
  assert.equal(first.skipped, 0);
  assert.equal(first.truncated, true);
  assert.equal(needsSourceHint({ data: first }, fixture.agent.id), false);

  const second = await fixture.list();
  assert.deepEqual(second.sources.map(s => [s.id, s.agentId]), [
    [fixture.source.id, fixture.agent.id], [laterId, fixture.source.agentId],
  ]);
  assert.equal(second.skipped, 0);
  assert.equal(second.truncated, false);
  assert.equal(needsSourceHint({ data: second }, fixture.agent.id), false);
});

test("fix3 목록 상한 500개는 완전하고 501번째 소스부터 잘려요", async () => {
  const fixture = await sourceListFixture();
  for (let i = 1; i < 500; i++) fixture.add(fixture.source.id + "-" + String(i).padStart(3, "0"));

  const full = await fixture.list();
  assert.equal(full.sources.length, 500);
  assert.equal(full.skipped, 0);
  assert.equal(full.truncated, false);
  assert.equal(needsSourceHint({ data: full }, fixture.agent.id), true);

  fixture.add(fixture.source.id + "-500", fixture.agent.id);
  const capped = await fixture.list();
  assert.deepEqual(capped.sources.map(s => s.id), full.sources.map(s => s.id));
  assert.equal(capped.skipped, 0);
  assert.equal(capped.truncated, true);
  assert.equal(needsSourceHint({ data: capped }, fixture.agent.id), false);
});

const now = Date.parse("2026-12-04T00:00:00Z");
const at = new Date(now).toISOString();
const raw = "모니터링: ERROR … … path=/orders";
const folded = "모니터링: ERROR … path=/orders";
const activity: ActivityRun = {
  id: "run-test", agent: null, project: null, issue: { id: "work-test", title: raw },
  kind: "delegate", status: "running", stage: "brain", startedAt: at, stageStartedAt: at,
  endedAt: null, lastProgressAt: at, waitingForHuman: null, activities: [],
};
const render = activityRender(now, {
  source: 'export { RunLine } from "./src/components/run-line.tsx"; export { RunRows } from "./src/pages/runs.tsx"; export { TooltipProvider } from "./src/components/ui/tooltip.tsx";',
  wrapper: "TooltipProvider",
  mocks: { "@/hooks/use-api": { useNow: () => now }, "@/lib/store": { useStore: () => null } },
});

test("fix1 실행 줄의 모니터링 제목과 툴팁은 자리표를 한 번만 보여요", () => {
  for (const variant of ["band", "hero"] as const) {
    const html = render("RunLine", { run: activity, variant, connected: true });
    assert.ok(html.includes('title="' + folded + '">' + folded + "</span>"), variant);
    assert.ok(!html.includes(raw), variant);
  }
});

test("fix1 실행 기록의 모니터링 제목과 툴팁은 자리표를 한 번만 보여요", () => {
  const run: Run = {
    id: activity.id, agentId: null, projectId: null, workItemId: "work-test", kind: "delegate",
    brain: null, refs: {}, status: "running", outcome: null, summary: "실행 중", error: null, usage: null,
    costUsd: null, costStatus: "unknown", startedAt: at, endedAt: null,
  };
  const html = render("RunRows", { runs: [run], activities: new Map([[run.id, activity]]), connected: true });
  assert.ok(html.includes('title="' + folded + '">' + folded + "</span>"));
  assert.ok(!html.includes(raw));
});
