// 예산 API·CLI — 화면 묶음·정책 만들기/고치기/지우기·비용 원장·사건 카드, 그리고 권한(viewer·구성원 아닌 approver)·비대화형 CLI 거절.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import type { Approval } from "../../src/approvals/approvals.ts";
import type { Budget, BudgetView } from "../../src/budget/budget.ts";
import type { CostEvent, UsageSum } from "../../src/budget/ledger.ts";
import { main } from "../../src/cli/main.ts";
import { hasAdmission, registerAdmission } from "../../src/core/hooks.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

for (const n of ["estop", "unattended"]) if (!hasAdmission(n)) registerAdmission(n, () => ({ ok: true }));

after(cleanup);

type Overview = { policies: BudgetView[]; unset: { global: boolean; projects: { id: string; name: string }[] }; incidents: { id: string; level: string; approvalId: string | null }[]; totals: { month: UsageSum } };

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const approver = addPerson(app, { name: "승인자", role: "approver" }, "test");
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "test");
  const project = createProject(app, { name: "가-프로젝트" }, "test");
  const agent = createAgent(app, { name: "lead-a", projectId: project.id }, "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const ap = client(ws, await login(app, ws, approver.id));
  const v = client(ws, await login(app, ws, viewer.id));
  const finish = () => {
    const r = startRun(app, { kind: "delegate", agentId: agent.id, projectId: project.id, brain: "fake" });
    endRun(app, r.id, { status: "succeeded", outcome: "completed", usage: { in: 10, out: 5, cacheRead: 0, cacheWrite: 0 }, costUsd: null, costStatus: "unpriced" });
    return r.id;
  };
  return { app, owner, approver, project, agent, o, ap, v, finish };
}

test("API: 미설정 → 무제한으로 두기 → 정책 고치기(version)·지우기, 잘못된 한도·옛 version 은 거절", async () => {
  const w = await world();
  let r = await w.o.get("/api/budget");
  assert.equal(r.status, 200, r.text);
  assert.equal((r.json as Overview).unset.global, true);
  assert.deepEqual((r.json as Overview).unset.projects.map((p) => p.name), ["가-프로젝트"]);
  for (const limit of [-1, "abc", null]) {
    const bad = await w.o.post("/api/budgets", { scope: "global", metric: "runs", window: "day", limit });
    assert.equal(bad.status, 400, `한도 ${String(limit)}: ${bad.text}`);
  }
  r = await w.o.post("/api/budgets", { scope: "global", metric: "runs", window: "month", unlimited: true });
  assert.equal(r.status, 200, r.text);
  const un = r.json as Budget;
  assert.equal(un.unlimited, true);
  assert.equal(((await w.o.get("/api/budget")).json as Overview).unset.global, false);
  r = await w.o.post("/api/budgets", { scope: "project", scopeId: w.project.id, metric: "tokens", window: "day", limit: 1000 });
  assert.equal(r.status, 200, r.text);
  const b = r.json as Budget;
  r = await w.o.patch(`/api/budgets/${b.id}`, { version: 1, limit: 2000 });
  assert.equal(r.status, 200, r.text);
  assert.equal((r.json as Budget).limit, 2000);
  assert.equal((await w.o.patch(`/api/budgets/${b.id}`, { version: 1, limit: 3000 })).status, 409, "옛 version 으로 고쳤다");
  assert.equal((await w.o.patch(`/api/budgets/${b.id}`, { version: 2, scope: "global" })).status, 400, "바꿀 수 없는 칸");
  assert.equal((await w.o.del(`/api/budgets/${b.id}`)).status, 200);
  assert.equal(((await w.o.get("/api/budget")).json as Overview).policies.length, 1);
});

test("API 권한: 예산 정책은 그 프로젝트 owner·전체 owner 만 — viewer·구성원 아닌 approver·프로젝트 approver 는 403, 전체 예산은 전체 owner 만", async () => {
  const w = await world();
  const body = { scope: "project", scopeId: w.project.id, metric: "runs", window: "day", limit: 5 };
  assert.equal((await w.v.post("/api/budgets", { scope: "global", metric: "runs", window: "day", unlimited: true })).status, 403, "viewer 가 예산을 만들었다");
  assert.equal((await w.ap.post("/api/budgets", body)).status, 403, "구성원 아닌 approver 가 프로젝트 예산을 만들었다");
  assert.equal((await w.ap.post("/api/budgets", { scope: "agent", scopeId: w.agent.id, metric: "runs", window: "day", limit: 5 })).status, 403, "에이전트 예산은 그 프로젝트 결정");
  // 전체 예산(PC 전체의 실행을 여는 설정)은 전체 owner 만(2026-10-14 권한 규칙) — 전체 approver 도 403.
  assert.equal((await w.ap.post("/api/budgets", { scope: "global", metric: "runs", window: "day", limit: 5 })).status, 403, "전체 approver 가 전체 예산을 만들었다");
  // 프로젝트 approver(구성원)는 결정은 하지만 한도는 못 바꾼다 — 프로젝트 owner 만.
  assert.equal((await w.o.put(`/api/projects/${w.project.id}/members/${w.approver.id}`, { role: "approver" })).status, 200);
  assert.equal((await w.ap.post("/api/budgets", body)).status, 403, "프로젝트 approver 가 프로젝트 예산을 만들었다");
  assert.equal((await w.o.put(`/api/projects/${w.project.id}/members/${w.approver.id}`, { role: "owner" })).status, 200);
  const mine = await w.ap.post("/api/budgets", { ...body, metric: "tokens", limit: 1000 });
  assert.equal(mine.status, 200, "프로젝트 owner 가 자기 프로젝트 예산을 못 만들었다");
  assert.equal((await w.o.put(`/api/projects/${w.project.id}/members/${w.approver.id}`, { role: "approver" })).status, 200);
  const r = await w.o.post("/api/budgets", body);
  assert.equal(r.status, 200);
  assert.equal((await w.ap.patch(`/api/budgets/${(r.json as Budget).id}`, { version: 1, limit: 50 })).status, 403);
  assert.equal((await w.ap.del(`/api/budgets/${(r.json as Budget).id}`)).status, 403);
});

test("API: 비용 원장(기간·필터) · 사건의 한도 올리기 카드(사람이 정한 새 한도)", async () => {
  const w = await world();
  await w.o.post("/api/budgets", { scope: "global", metric: "runs", window: "day", limit: 1 });
  const runId = w.finish();
  let r = await w.o.get(`/api/costs?projectId=${w.project.id}`);
  assert.equal(r.status, 200, r.text);
  const c = r.json as { events: CostEvent[]; totals: UsageSum; from: string; to: string };
  assert.equal(c.events.length, 1);
  assert.equal(c.events[0]?.runId, runId);
  assert.equal(c.events[0]?.status, "unpriced");
  assert.equal(c.totals.unpriced, 1);
  assert.equal(((await w.o.get("/api/costs?from=2000-01-01&to=2000-01-02")).json as { events: unknown[] }).events.length, 0);
  for (const q of ["from=yesterday", "from=2026-10-13&to=2026-10-01", "projectId=../x", "limit=0"]) assert.equal((await w.o.get(`/api/costs?${q}`)).status, 400, q);
  r = await w.o.get("/api/budget");
  const o = r.json as Overview;
  const inc = o.incidents.find((i) => i.level === "hard");
  assert.ok(inc !== undefined, "한도에 닿았는데 사건이 없다");
  assert.equal(o.policies[0]?.state, "hard");
  assert.equal((await w.o.post(`/api/budget/incidents/${inc.id}/raise`, { newLimit: 1 })).status, 400, "사용량보다 크지 않은 새 한도");
  r = await w.o.post(`/api/budget/incidents/${inc.id}/raise`, { newLimit: 10 });
  assert.equal(r.status, 200, r.text);
  const card = r.json as Approval;
  assert.equal(card.kind, "budget-raise");
  assert.equal(card.payload.newLimit, 10);
  assert.equal(card.status, "open");
  assert.equal((await w.v.post(`/api/budget/incidents/${inc.id}/raise`, { newLimit: 20 })).status, 403);
});

test("CLI: budget list 는 누구나, set·rm 은 사람이 터미널에서 직접 칠 때만(비대화형이면 거절하고 아무것도 바꾸지 않는다)", async () => {
  const home = tmp("orbit-budget-cli-");
  const orbit = async (interactive: boolean, ...args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s), cwd: home, env: { ...process.env, ORBIT_HOME: home }, interactive });
    return { code, out: out.join(""), err: err.join("") };
  };
  const refused = await orbit(false, "budget", "set", "--scope", "global", "--metric", "runs", "--window", "day", "--unlimited");
  assert.equal(refused.code, 2, refused.err);
  assert.match(refused.err, /터미널에서 직접/);
  let l = await orbit(false, "budget", "list", "--json");
  assert.equal(l.code, 0, l.err);
  assert.equal((JSON.parse(l.out) as Overview).policies.length, 0, "비대화형 set 이 정책을 만들었다");
  const ok = await orbit(true, "budget", "set", "--scope", "global", "--metric", "runs", "--window", "day", "--limit", "3");
  assert.equal(ok.code, 0, ok.err);
  const again = await orbit(true, "budget", "set", "--scope", "global", "--metric", "runs", "--window", "day", "--limit", "5", "--soft", "50");
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /고쳤다/);
  l = await orbit(false, "budget", "list", "--json");
  const p = (JSON.parse(l.out) as Overview).policies;
  assert.equal(p.length, 1);
  assert.equal(p[0]?.limit, 5);
  assert.equal(p[0]?.softPct, 50);
  assert.equal((await orbit(true, "budget", "set", "--scope", "global", "--metric", "runs", "--window", "day", "--limit", "-1")).code, 2, "음수 한도");
  assert.equal((await orbit(true, "budget", "set", "--scope", "global", "--metric", "runs", "--window", "day")).code, 64, "한도·무제한 둘 다 없음");
  assert.equal((await orbit(false, "budget", "rm", p[0]?.id ?? "")).code, 2);
  assert.equal((await orbit(true, "budget", "rm", p[0]?.id ?? "")).code, 0);
  assert.equal((await orbit(false, "budget", "costs")).code, 0);
});
