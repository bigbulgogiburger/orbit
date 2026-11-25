// ORB-197 인수 기준 1 - 설명 → 되묻기(시험용 두뇌) → 초안 → 사람이 기존 POST /api/agents 로 저장 → PUT saved → 그 에이전트가 일감을 집어 run 이 running.
// 에이전트를 만드는 길은 화면이 부르는 기존 API 하나뿐이다(대화 API 는 연결만 적는다). 스위치(autoPickup·autoStart)는 사람이 저장 때 직접 켠다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { saveBrain } from "../../src/brains/index.ts";
import { awaitPending } from "../../src/core/hooks.ts";
import { all } from "../../src/core/db.ts";
import { tick } from "../../src/heartbeat/index.ts";
import { type Agent, getAgent, setAgentStatus } from "../../src/org/agents.ts";
import { listRuns } from "../../src/org/runs.ts";
import { createWork } from "../../src/org/work.ts";
import { unattendedCard, world } from "../heartbeat/helpers.ts";
import { cleanup, client, login, serve } from "./helpers.ts";

after(cleanup);

const DRAFT = JSON.stringify({ fill: {}, draft: { name: "shop-lead", title: "가게 담당", role: "lead", does: "주문 문의를 정리한다", doesNot: "환불을 직접 하지 않는다", report: "끝나면 한 줄 요약" }, notes: "초안이에요" });

test("ORB-413 unregistered Orbit credential shapes are masked in builder chat", async () => {
  const w = world();
  saveBrain(w.app, { name: "builder", kind: "fake", options: { scenario: "ok", reply: DRAFT } }, "test");
  const ws = await serve(w.app);
  const o = client(ws, await login(w.app, ws, w.owner.id));
  const values = ["a".repeat(32), "cookie-fixtur3", "csrf-fixtur3"];
  const relative = "r".repeat(32);
  const preview = "/login?t=preview";
  const longExample = `/login?t=${"p".repeat(33)}`;
  const plain = `토큰을 넣어 주세요 demo_sid_4747=${values[1]} x-demo-csrf: ${values[2]}`;
  const text = `${plain}\n${ws.url}/login?t=${values[0]}\n/login?t=${relative}\n${preview}\n${longExample}\nCookie: orbit_sid_4747=${values[1]}\nX-Orbit-CSRF: ${values[2]}`;
  const start = await o.post("/api/clarify", { purpose: "agent", projectId: w.project.id, brain: "builder", text });
  assert.equal(start.status, 200, start.text);
  const dump = JSON.stringify(all(w.app.db, "SELECT data FROM clarify_sessions"));
  for (const surface of [start.text, dump]) {
    assert.ok(surface.includes(plain), "Orbit 인증 이름과 무관한 글이 바뀌었다");
    assert.ok(surface.includes("/login?t=***"), "미등록 로그인 링크가 가려지지 않았다");
    assert.equal(surface.includes(values[0]!), false, "절대 루프백 로그인 주소의 토큰이 남았다");
    assert.equal(surface.includes(relative), false, "상대 Orbit 로그인 링크의 값이 남았다");
    assert.ok(surface.includes(preview), "짧은 상대 로그인 예시가 바뀌었다");
    assert.ok(surface.includes(longExample), "Orbit 토큰 길이보다 긴 상대 로그인 예시가 바뀌었다");
    assert.ok(surface.includes("orbit_sid_4747=***"), "미등록 세션 쿠키가 가려지지 않았다");
    assert.ok(surface.includes("X-Orbit-CSRF: ***"), "미등록 CSRF 헤더가 가려지지 않았다");
  }
});

test("ORB-197-flow 인수 기준 1 - 대화 초안을 사람이 저장하면 그 에이전트가 이슈를 집어 running 에 닿는다", async () => {
  const w = world();
  saveBrain(w.app, { name: "builder", kind: "fake", options: { scenario: "ok", reply: DRAFT } }, "test");
  saveBrain(w.app, { name: "worker", kind: "fake", permission: "workspace-write", options: { scenario: "slow" } }, "test");
  // 일감은 프로젝트 담당(lead)이 집는다 - 시험 도우미가 만든 기본 담당을 은퇴시키고 대화로 만든 에이전트를 담당으로 저장한다.
  setAgentStatus(w.app, w.lead.id, "retired", "test");
  const ws = await serve(w.app);
  const o = client(ws, await login(w.app, ws, w.owner.id));

  const start = await o.post("/api/clarify", { purpose: "agent", projectId: w.project.id, brain: "builder", text: "가게 주문 문의를 정리하는 에이전트" });
  assert.equal(start.status, 200, start.text);
  const s = (start.json as { session: { id: string; status: string; draft: { name: string; title: string; role: string; instructions: string; missing: string[] } } }).session;
  assert.equal(s.status, "drafted");
  assert.deepEqual(s.draft.missing, []);

  // 화면이 하는 일: 초안으로 양식을 채우고, 사람이 두뇌·스위치를 골라 기존 API 로 저장한다.
  const created = await o.post("/api/agents", { name: s.draft.name, title: s.draft.title, role: s.draft.role, instructions: s.draft.instructions, projectId: w.project.id, brain: "worker", autoPickup: true, autoStart: true });
  assert.equal(created.status, 200, created.text);
  const agent = created.json as Agent;
  assert.equal(getAgent(w.app, agent.id).instructions, s.draft.instructions);
  const saved = await o.put(`/api/clarify/${s.id}/saved`, { agentId: agent.id });
  assert.equal(saved.status, 200, saved.text);
  assert.equal((saved.json as { status: string; agentId: string }).status, "saved");
  assert.equal((await o.put(`/api/clarify/${s.id}/saved`, { agentId: agent.id })).status, 409, "두 번 저장 연결");

  unattendedCard(w);
  const item = createWork(w.app, { projectId: w.project.id, title: "주문 문의 정리" }, `person:${w.owner.id}`); // 자동 착수는 사람이 Orbit 에서 만든 일감만(D-007)
  await tick(w.app);
  const run = listRuns(w.app, { projectId: w.project.id, kind: "delegate" }).find((r) => r.agentId === agent.id);
  assert.ok(run, "저장한 에이전트가 이슈를 집지 않았다");
  assert.equal(run.workItemId, item.id);
  assert.equal(run.status, "running");
  await awaitPending();
});

test("ORB-197-flow PUT saved - 없는 에이전트는 404, 다른 프로젝트 에이전트는 400, 요청 본문의 asked·charged_run 은 무시", async () => {
  const w = world();
  saveBrain(w.app, { name: "builder", kind: "fake", options: { scenario: "ok", reply: DRAFT } }, "test");
  const ws = await serve(w.app);
  const o = client(ws, await login(w.app, ws, w.owner.id));
  const start = await o.post("/api/clarify", { purpose: "agent", projectId: w.project.id, brain: "builder", text: "x", asked: 19, charged_run: "run-x", counts_run: 0 });
  const s = (start.json as { session: { id: string; asked: number } }).session;
  assert.equal(s.asked, 0);
  assert.equal(Object.hasOwn(start.json as object, "chargedRun") || Object.hasOwn(s, "chargedRun"), false);
  assert.equal((await o.put(`/api/clarify/${s.id}/saved`, { agentId: "agt-없음" })).status, 404);
  const other = (await o.post("/api/projects", { name: "다른 곳" })).json as { id: string };
  const elsewhere = (await o.post("/api/agents", { name: "else-lead", projectId: other.id })).json as Agent;
  assert.equal((await o.put(`/api/clarify/${s.id}/saved`, { agentId: elsewhere.id })).status, 400);
});
