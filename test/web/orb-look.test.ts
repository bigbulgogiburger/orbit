import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { adapterOf, registerAdapter, saveBrain } from "../../src/brains/registry.ts";
import { brainEnv } from "../../src/brains/env.ts";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { listAudit } from "../../src/core/audit.ts";
import { all, one, run } from "../../src/core/db.ts";
import { setEstop } from "../../src/heartbeat/estop.ts";
import { createAgent, getAgent } from "../../src/org/agents.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { endRun, listRuns, startRun } from "../../src/org/runs.ts";
import { call, cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);
const look = { v: 1, base: "#ffc3a3", deep: "#ff8a66", accent: "#8f72ff", accessory: "crown", eyes: "sleepy", pattern: "stars" };

async function world(budget = true) {
  const app = memApp();
  const owner = addPerson(app, { name: "시험 주인" }, "test");
  const viewer = addPerson(app, { name: "시험 보기", role: "viewer" }, "test");
  const manager = addPerson(app, { name: "시험 관리자", role: "approver" }, "test");
  const other = addPerson(app, { name: "시험 다른 관리자", role: "approver" }, "test");
  const p = createProject(app, { name: "시험 프로젝트" }, "test");
  const p2 = createProject(app, { name: "다른 프로젝트" }, "test");
  setMember(app, p.id, manager.id, "owner", "test");
  setMember(app, p2.id, other.id, "owner", "test");
  const brain = (reply: string, name = "look-fake") => saveBrain(app, { name, kind: "fake", permission: "workspace-write", options: { reply } }, "test");
  brain(JSON.stringify(look));
  const agent = createAgent(app, { name: "look-agent", projectId: p.id, brain: "look-fake" }, "test");
  if (budget) createBudget(app, { scope: "project", scopeId: p.id, metric: "runs", window: "day", unlimited: true }, "test");
  const ws = await serve(app);
  const session = await login(app, ws, owner.id);
  const o = client(ws, session);
  const m = client(ws, await login(app, ws, manager.id));
  const v = client(ws, await login(app, ws, viewer.id));
  const x = client(ws, await login(app, ws, other.id));
  return { app, agent, brain, o, m, v, x, ws, session, base: `/api/agents/${agent.id}/look` };
}

test("오브 제안: 에이전트 모델·선택한 모델, JSON만 반환하고 기존 모양·판·감사는 그대로", async () => {
  const { app, agent, brain, o, m, base } = await world();
  assert.equal((await o.put(base, { look })).status, 200);
  const before = getAgent(app, agent.id);
  const audit = listAudit(app, { subject: agent.id });
  const changed = { ...look, accessory: "bow" };
  brain(JSON.stringify(changed), "look-other");
  for (const body of [{ prompt: "왕관을 씌워 줘" }, { prompt: "리본을 달아 줘", brain: "look-other" }]) {
    const r = await m.post(`${base}/suggest`, body);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { look: body.brain ? changed : look });
    assert.deepEqual(getAgent(app, agent.id), before);
  }
  assert.deepEqual(listAudit(app, { subject: agent.id }), audit);
  const runs = listRuns(app, { agentId: agent.id });
  assert.equal(runs.length, 2);
  assert.ok(runs.every(r => r.status === "succeeded" && r.usage !== null && r.logPath === null));
});

test("오브 제안 거절: JSON 아님·잘못된 모양·긴 답·실패는 저장 0, 오류·감사·run에 답 원문 없음", async () => {
  const { app, agent, brain, o, base } = await world();
  for (const reply of ["FAKE_PRIVATE_REPLY </svg><script>", JSON.stringify({ ...look, extra: "FAKE_PRIVATE_REPLY" }), "x".repeat(3000)]) {
    brain(reply);
    const r = await o.post(`${base}/suggest`, { prompt: "꽃을 달아 줘" });
    assert.equal(r.status, 409, r.text);
    assert.equal(getAgent(app, agent.id).look, null);
    const stored = JSON.stringify({ audit: listAudit(app, { limit: 1000 }), runs: listRuns(app, { agentId: agent.id }) });
    assert.ok(!r.text.includes(reply));
    assert.ok(!stored.includes(reply));
    assert.ok(!stored.includes("FAKE_PRIVATE_REPLY"));
    assert.equal(listAudit(app, { subject: agent.id }).filter(a => a.action.startsWith("agent.look")).length, 0);
  }
});

test("오브 사전 검사: 예산 미설정·ESTOP·모르는 가격은 모델 실행 전 HOLD", async () => {
  const w = await world(false);
  assert.equal((await w.o.post(`${w.base}/suggest`, { prompt: "왕관" })).status, 409);
  assert.equal(listRuns(w.app, { agentId: w.agent.id }).length, 0);
  createBudget(w.app, { scope: "project", scopeId: w.agent.projectId, metric: "runs", window: "day", unlimited: true }, "test");
  setEstop(w.app, { on: true, by: "test" });
  const stopped = await w.o.post(`${w.base}/suggest`, { prompt: "왕관" });
  assert.equal(stopped.status, 409, stopped.text);
  assert.equal(listRuns(w.app, { agentId: w.agent.id }).length, 0);
  setEstop(w.app, { on: false, by: "test" });
  createBudget(w.app, { scope: "project", scopeId: w.agent.projectId, metric: "usd", window: "day", limit: 10 }, "test");
  w.brain(JSON.stringify(look));
  assert.equal((await w.o.post(`${w.base}/suggest`, { prompt: "왕관" })).status, 200);
  const unknown = startRun(w.app, { kind: "manual", brain: "look-fake", agentId: w.agent.id, projectId: w.agent.projectId });
  endRun(w.app, unknown.id, { status: "held", outcome: "unknown", summary: "가짜 가격 모름", costStatus: "unpriced", usage: null });
  assert.equal((await w.o.post(`${w.base}/suggest`, { prompt: "왕관" })).status, 409);
});

test("오브 적용·기본으로: 목록·디렉터리·상세에 look, 감사에는 모양만, DELETE는 SQL NULL", async () => {
  const { app, agent, m, base } = await world();
  assert.equal((await m.put(base, { look })).status, 200);
  assert.deepEqual(getAgent(app, agent.id).look, look);
  assert.deepEqual(((await m.get("/api/agents")).json as { agents: { look: unknown }[] }).agents[0]!.look, look);
  assert.deepEqual(((await m.get("/api/org")).json as { roots: { look: unknown }[] }).roots[0]!.look, look);
  assert.equal(((await m.get(`/api/agents/${agent.id}`)).json as { canManageLook: boolean }).canManageLook, true);
  assert.equal((await m.del(base)).status, 200);
  assert.equal(getAgent(app, agent.id).look, null);
  assert.equal(one<{ look: unknown }>(app.db, "SELECT look FROM agents WHERE id = ?", agent.id)!.look, null);
  const entries = listAudit(app, { subject: agent.id }).filter(a => a.action.startsWith("agent.look"));
  assert.deepEqual(entries.map(e => e.detail), [{ look: null }, { look }]);
  assert.deepEqual(entries.map(e => e.action), ["agent.look.reset", "agent.look.apply"]);
});

test("오브 권한: viewer·다른 프로젝트 owner는 세 경로 모두 403, 관리자만 허용", async () => {
  const { app, agent, v, x, m, base } = await world();
  for (const c of [v, x]) {
    assert.equal((await c.post(`${base}/suggest`, { prompt: "왕관" })).status, 403);
    assert.equal((await c.put(base, { look })).status, 403);
    assert.equal((await c.del(base)).status, 403);
    assert.equal(((await c.get(`/api/agents/${agent.id}`)).json as { canManageLook: boolean }).canManageLook, false);
  }
  assert.equal(listRuns(app, { agentId: agent.id }).length, 0);
  assert.equal(getAgent(app, agent.id).look, null);
  assert.equal((await m.post(`${base}/suggest`, { prompt: "왕관" })).status, 200);
  assert.equal((await m.put(base, { look })).status, 200);
  assert.equal((await m.del(base)).status, 200);
});

test("오브 입력·CSRF·Origin: 잘못된 요청은 거절하고 저장·실행 없음", async () => {
  const { app, agent, o, ws, session, base } = await world();
  for (const prompt of ["", " ", "x".repeat(301), ` ${"x".repeat(300)} `, ["왕관"], "왕관\n꽃", "\n왕관\n", "<svg>", "https://fake.example"]) {
    assert.equal((await o.post(`${base}/suggest`, { prompt })).status, 400);
  }
  assert.equal((await o.put(base, { look: { ...look, base: "url(fake)" } })).status, 400);
  for (const method of ["POST", "PUT", "DELETE"]) {
    const path = method === "POST" ? `${base}/suggest` : base;
    const body = method === "POST" ? { prompt: "왕관" } : { look };
    assert.equal((await call(ws.port, path, { method, headers: { cookie: session.cookie, "content-type": "application/json" }, body })).status, 403);
    assert.equal((await call(ws.port, path, { method, headers: { cookie: session.cookie, "content-type": "application/json", "x-orbit-csrf": session.csrf, origin: "https://fake.example" }, body })).status, 403);
  }
  assert.equal(getAgent(app, agent.id).look, null);
  assert.equal(all(app.db, "SELECT * FROM runs").length, 0);
});

test("오브 모델 경로: 빈 폴더·읽기 전용·도구 차단·envAllow, 출력은 실행하지 않고 임시 폴더 정리", async () => {
  const w = await world();
  w.app.env = { PATH: process.env.PATH, OPENAI_API_KEY: "fake-model-key-only", GITHUB_TOKEN: "fake-host-token-only" };
  const original = adapterOf("fake")!;
  let cwd = "";
  let calls = 0;
  registerAdapter({ ...original, run: async (p, task, env) => {
    cwd = task.cwd;
    calls++;
    assert.deepEqual(readdirSync(cwd), []);
    assert.equal(p.permission, "read-only");
    assert.equal(p.options.allowBash, false);
    assert.equal(p.options.noTools, true);
    assert.equal(p.options.diagnosis, true);
    assert.deepEqual(p.options.toolsets, []);
    const childEnv = brainEnv(env, p);
    assert.equal(childEnv.GITHUB_TOKEN, undefined);
    assert.equal(childEnv.OPENAI_API_KEY, undefined);
    assert.ok(!task.prompt.includes("fake-host-token-only"));
    assert.ok(!task.prompt.includes(w.app.home));
    return original.run(p, task, env);
  } });
  try {
    assert.equal((await w.o.post(`${w.base}/suggest`, { prompt: "꽃" })).status, 200);
    assert.equal(calls, 1);
    assert.equal(existsSync(cwd), false);
    assert.equal(existsSync(join(w.app.home, "ORBIT_FAKE.md")), false);
  } finally { registerAdapter(original); }
});

test("ORB-234 오브 프롬프트는 검사기가 요구하는 일곱 키를 모두 필수로 적는다(Codex 가 '다른 키 금지'를 글자 그대로 읽어 빼먹던 실측)", async () => {
  const w = await world();
  const original = adapterOf("fake")!;
  let prompt = "";
  registerAdapter({ ...original, run: (p, task, env) => { prompt = task.prompt; return original.run(p, task, env); } });
  try {
    assert.equal((await w.o.post(`${w.base}/suggest`, { prompt: "꽃" })).status, 200);
  } finally { registerAdapter(original); }
  const line = prompt.split("\n").find((l) => l.startsWith("필수 키"));
  assert.ok(line, prompt);
  for (const key of Object.keys(look)) assert.ok(line.includes(key), `필수 키 줄에 ${key} 가 있다`);
});

test("오브 공급자 실패·잘린 답·지원 끝난 종류의 모델은 HOLD", async () => {
  const w = await world();
  for (const scenario of ["fail", "truncate"]) {
    saveBrain(w.app, { name: "look-fake", kind: "fake", options: { scenario, reply: JSON.stringify(look) } }, "test");
    assert.equal((await w.o.post(`${w.base}/suggest`, { prompt: "꽃" })).status, 409);
    assert.equal(getAgent(w.app, w.agent.id).look, null);
  }
  const before = listRuns(w.app, { agentId: w.agent.id }).length;
  // ORB-234: Codex·API(orbit) 두뇌는 이제 쓸 수 있다 - 막히는 것은 지원이 끝난 종류(hermes)
  run(w.app.db, "INSERT INTO brains (name, profile, created_at, updated_at) VALUES ('oldie', ?, 't', 't')", JSON.stringify({ kind: "hermes", permission: "read-only" }));
  const refused = await w.o.post(`${w.base}/suggest`, { prompt: "꽃", brain: "oldie" });
  assert.equal(refused.status, 409, refused.text);
  assert.match(refused.text, /지원하지 않는 종류/);
  assert.equal(listRuns(w.app, { agentId: w.agent.id }).length, before);
});
