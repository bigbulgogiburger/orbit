// 위임 API 시험(HTTP) — POST /api/work/:id/delegate · POST /api/runs/:id/cancel · GET /api/runs/:id · GET /api/work/:id/runs.
// 막혀야 하는 것(reject:): viewer·결정 권한 없는 사람의 맡기기·멈추기(403, run 없음), 이상한 입력(400), 본 뒤 바뀐 일감(409), 끝난 run 멈추기(409).
// 실제 입장 검사(예산 — 미설정은 통과가 아니다, D-025)가 붙어 있으므로 세계마다 "무제한" 을 명시한 전체 예산을 깐다. 사람이 시킨 일이라 ESTOP·무인 조건은 걸리지 않는다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { type Run, getRun, listRuns, startRun } from "../../src/org/runs.ts";
import { addPerson, addRepo, createProject, setMember } from "../../src/org/projects.ts";
import { createAgent } from "../../src/org/agents.ts";
import { createWork, getWork } from "../../src/org/work.ts";
import { saveBrain } from "../../src/brains/index.ts";
import { delegationDone } from "../../src/delegate/index.ts";
import { initRepo, projectFiles, tapScript } from "../runner/helpers.ts";
import { call, cleanup, client, login, memApp, serve } from "../web/helpers.ts";
import { stubAdmissions, waitFor } from "./helpers.ts";

stubAdmissions();
after(cleanup);

async function world(scenario = "ok") {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 })));
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  saveBrain(app, { name: "fake-t", kind: "fake", permission: "workspace-write", timeoutSec: 10, inactivitySec: 10, options: { scenario } }, "test");
  const agent = createAgent(app, { name: "web-lead", projectId: project.id, role: "lead", brain: "fake-t" }, "test");
  const work = createWork(app, { projectId: project.id, title: "웹에서 맡길 일" }, `person:${owner.id}`);
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  return { app, owner, project, agent, work, ws, o };
}

const settle = async (runId: string): Promise<void> => {
  const d = delegationDone(runId);
  if (d !== null) await d;
};

test("reject: viewer·구성원 아닌 approver 는 맡길 수 없다(403) — run 이 생기지 않는다", async () => {
  const { app, ws, work } = await world();
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "test");
  const approver = addPerson(app, { name: "남의승인자", role: "approver" }, "test");
  for (const p of [viewer, approver]) {
    const c = client(ws, await login(app, ws, p.id));
    const r = await c.post(`/api/work/${work.id}/delegate`, {});
    assert.equal(r.status, 403, `${p.role}: ${r.text}`);
  }
  const runs = (await client(ws, await login(app, ws, viewer.id)).get(`/api/work/${work.id}/runs`)).json as { runs: Run[] };
  assert.deepEqual(runs.runs, []);
  assert.equal(getWork(app, work.id).status, "todo");
});

test("reject: 이상한 agentId·repoRoot 는 400, 본 version 이 다르면 409, 없는 일감 404", async () => {
  const { o, work } = await world();
  assert.equal((await o.post(`/api/work/${work.id}/delegate`, { agentId: "../x" })).status, 400);
  assert.equal((await o.post(`/api/work/${work.id}/delegate`, { repoRoot: "main" })).status, 400);
  assert.equal((await o.post(`/api/work/${work.id}/delegate`, { version: "x" })).status, 400);
  assert.equal((await o.post(`/api/work/${work.id}/delegate`, { version: work.version + 1 })).status, 409);
  assert.equal((await o.post("/api/work/work-zzzzzz-00000000/delegate", {})).status, 404);
  assert.equal(((await o.get(`/api/work/${work.id}/runs`)).json as { runs: Run[] }).runs.length, 0);
});

test("맡기기 → run(refs: 저장소·base·보안 샌드박스 아님) · 일감의 위임 기록 · 끝난 run 멈추기는 409", async () => {
  const { o, work, project } = await world("ok");
  const r = await o.post(`/api/work/${work.id}/delegate`, { version: work.version });
  assert.equal(r.status, 200, r.text);
  const j = r.json as { runId: string; status: string; hold: string | null; note: string };
  assert.match(j.note, /보안 샌드박스가 아니에요/);
  assert.equal(j.status, "running", String(j.hold));
  await settle(j.runId);
  const one = (await o.get(`/api/runs/${j.runId}`)).json as { run: Run & { refs: Record<string, unknown> }; live: boolean };
  assert.equal(one.run.kind, "delegate");
  assert.equal(one.run.workItemId, work.id);
  assert.equal(one.run.refs.repoRoot, project.repos[0]?.rootCommit);
  assert.match(String(one.run.refs.base), /^[0-9a-f]{40}$/);
  assert.equal(one.run.refs.notSandbox, true);
  assert.equal(one.live, false);
  assert.equal(one.run.outcome, "no-change", "바뀐 것이 없으면 보류");
  const list = (await o.get(`/api/work/${work.id}/runs`)).json as { runs: Run[]; startCards: unknown[]; queue: unknown[] };
  assert.deepEqual(list.runs.map((x) => x.id), [j.runId]);
  assert.equal((await o.post(`/api/runs/${j.runId}/cancel`, {})).status, 409, "끝난 run 은 멈출 수 없다");
  assert.equal((await o.get("/api/runs/run-zzzzzz-00000000")).status, 404);
});

test("멈추기: 도는 위임을 웹에서 멈추면 취소로 끝나고 일감은 할 일 · viewer 는 403", async () => {
  const { app, ws, o, work } = await world("hang");
  const r = (await o.post(`/api/work/${work.id}/delegate`, {})).json as { runId: string; status: string };
  assert.equal(r.status, "running");
  await waitFor(() => ((app.db.prepare("SELECT refs FROM runs WHERE id = ?").get(r.runId) as { refs: string }).refs.includes('"stage":"brain"')), 20_000, "두뇌 단계");
  const viewer = addPerson(app, { name: "보는이2", role: "viewer" }, "test");
  assert.equal((await client(ws, await login(app, ws, viewer.id)).post(`/api/runs/${r.runId}/cancel`, {})).status, 403);
  const c = await o.post(`/api/runs/${r.runId}/cancel`, {});
  assert.equal(c.status, 200, c.text);
  const cj = c.json as { run: Run; settled: boolean };
  assert.equal(cj.settled, true);
  assert.equal(cj.run.status, "cancelled");
  assert.equal(getWork(app, work.id).status, "todo");
});

test("reject: 다른 프로젝트의 owner·구성원 아닌 approver 는 맡기기·멈추기 모두 403 — run·일감이 바뀌지 않는다", async () => {
  const { app, ws, work, project } = await world();
  // 다른 프로젝트의 owner(전체 역할은 approver, 그 프로젝트 구성원 역할은 owner)
  const otherOwner = addPerson(app, { name: "남의주인", role: "approver" }, "test");
  const otherProject = createProject(app, { name: "다른 프로젝트" }, "test");
  setMember(app, otherProject.id, otherOwner.id, "owner", "test");
  const outsider = addPerson(app, { name: "구성원아닌승인자", role: "approver" }, "test");
  // 멈추기 대상 — 이 프로젝트의 도는 run(이 데몬 것이 아니어도 권한 검사가 먼저다)
  const running = startRun(app, { kind: "delegate", projectId: project.id, workItemId: work.id });
  for (const p of [otherOwner, outsider]) {
    const c = client(ws, await login(app, ws, p.id));
    const d = await c.post(`/api/work/${work.id}/delegate`, {});
    assert.equal(d.status, 403, `${p.name} 맡기기: ${d.text}`);
    const k = await c.post(`/api/runs/${running.id}/cancel`, {});
    assert.equal(k.status, 403, `${p.name} 멈추기: ${k.text}`);
  }
  assert.equal(getRun(app, running.id).status, "running", "403 인데 run 이 바뀌었다");
  assert.equal(getWork(app, work.id).status, "todo");
  assert.deepEqual(listRuns(app).filter((r) => r.kind === "delegate").map((r) => r.id), [running.id], "403 인데 run 이 생겼다");
});

test("reject: CSRF 머리가 없거나 틀리면 맡기기·멈추기는 403 — run 이 생기지 않는다", async () => {
  const { app, ws, work, owner, project } = await world();
  const s = await login(app, ws, owner.id);
  const running = startRun(app, { kind: "delegate", projectId: project.id, workItemId: work.id });
  for (const csrf of [undefined, "틀린토큰"]) {
    const headers: Record<string, string> = { cookie: s.cookie, "content-type": "application/json", ...(csrf === undefined ? {} : { "x-orbit-csrf": encodeURIComponent(csrf) }) };
    const d = await call(ws.port, `/api/work/${work.id}/delegate`, { method: "POST", headers, body: {} });
    assert.equal(d.status, 403, d.text);
    const k = await call(ws.port, `/api/runs/${running.id}/cancel`, { method: "POST", headers, body: {} });
    assert.equal(k.status, 403, k.text);
  }
  assert.equal(listRuns(app).filter((r) => r.kind === "delegate").length, 1, "CSRF 없이 run 이 생겼다");
  assert.equal(getWork(app, work.id).status, "todo");
});
