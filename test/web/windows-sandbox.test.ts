import assert from "node:assert/strict";
import { after, test } from "node:test";
import { adapterOf, registerAdapter, saveBrain, type BrainAdapter } from "../../src/brains/index.ts";
import { listAudit } from "../../src/core/audit.ts";
import { admit } from "../../src/core/hooks.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { delegationDone } from "../../src/delegate/index.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, addRepo, createProject, getProject, setMember } from "../../src/org/projects.ts";
import { createWork } from "../../src/org/work.ts";
import type { Run } from "../../src/org/runs.ts";
import { initRepo, projectFiles, tapScript } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

test("ORB89: 기존 저장 API 만 사용 — viewer·다른 프로젝트 owner 는 403, 불량 값은 400, 감사·목록은 선택을 보존", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "test");
  const other = addPerson(app, { name: "남의주인", role: "approver" }, "test");
  const project = createProject(app, { name: "다른 프로젝트" }, "test");
  setMember(app, project.id, other.id, "owner", "test");
  const ws = await serve(app);
  const input = { name: "test-codex", kind: "codex", windowsSandbox: "unelevated" };
  const before = listAudit(app).filter((a) => a.action === "brain.save").length;
  for (const p of [viewer, other]) {
    const c = client(ws, await login(app, ws, p.id));
    assert.equal((await c.post("/api/brains", input)).status, 403);
  }
  assert.equal(listAudit(app).filter((a) => a.action === "brain.save").length, before);
  const c = client(ws, await login(app, ws, owner.id));
  for (const change of [{ windowsSandbox: "elevated" }, { kind: "fake" }, { windowsSandbox: null }]) {
    assert.equal((await c.post("/api/brains", { ...input, ...change })).status, 400);
  }
  assert.equal((await c.post("/api/brains", input)).status, 200);
  const list = (await c.get("/api/brains")).json as { brains: { name: string; windowsSandbox?: string }[] };
  assert.equal(list.brains.find((b) => b.name === input.name)?.windowsSandbox, "unelevated");
  assert.deepEqual((listAudit(app, { subject: input.name })[0]?.detail as Record<string, unknown>).windowsSandbox, { before: null, after: "unelevated" });
});

test("ORB89: unelevated 는 무인 입장 허용이 아니며 실행 당시 경고는 run 상세·목록 API 에 남는다", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "month", limit: 4 }, "test");
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 })));
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  const input = { name: "win-codex", kind: "codex", windowsSandbox: "unelevated", permission: "workspace-write", options: { scenario: "ok" } };
  saveBrain(app, input, "test");
  const agent = createAgent(app, { name: "lead", role: "lead", projectId: project.id, brain: input.name }, "test");
  const work = createWork(app, { projectId: project.id, title: "run 경고 기록", assigneeAgentId: agent.id }, `person:${owner.id}`);
  const adm = admit(app, { kind: "delegate", trigger: "auto", agentId: agent.id, projectId: project.id, brain: input.name });
  assert.equal(adm.ok === false && adm.code, "no_isolated_executor");
  assert.equal(getProject(app, project.id).allowUnattendedLocal, false);
  const ws = await serve(app);
  const c = client(ws, await login(app, ws, owner.id));
  const real = adapterOf("codex") as BrainAdapter;
  // run 연결 시험만 대역. 실제 Codex 실행은 별도 묶음 UAT 에서 확인한다.
  registerAdapter({ ...(adapterOf("fake") as BrainAdapter), kind: "codex" });
  try {
    const started = await c.post(`/api/work/${work.id}/delegate`, {});
    assert.equal(started.status, 200, started.text);
    const id = (started.json as { runId: string }).runId;
    await delegationDone(id);
    saveBrain(app, { ...input, windowsSandbox: "user" }, "test");
    const detail = (await c.get(`/api/runs/${id}`)).json as { run: Run };
    const rows = (await c.get("/api/runs")).json as { runs: Run[] };
    const workRows = (await c.get(`/api/work/${work.id}/runs`)).json as { runs: Run[] };
    for (const r of [detail.run, rows.runs.find((r) => r.id === id), workRows.runs.find((r) => r.id === id)]) {
      assert.equal(r?.refs.brainWindowsSandbox, "unelevated");
      assert.match(String(r?.refs.brainIsolationWarning), /격리 약함\(관리자 설정 없는 codex Windows 샌드박스\)/);
      assert.equal(r?.refs.notSandbox, true);
    }
  } finally { registerAdapter(real); }
});
