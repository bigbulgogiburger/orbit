// ORB-539 D9 - /api/runs 가 run 마다 원장 상태(costLedger)를 싣는다. 화면은 이 칸이 subscription 이면 금액 대신 '구독'을 보인다.
// 되돌리면 빨개지는 곳: src/web/api/core.ts 의 withCostLedger 를 빼면(listRunPage 그대로) costLedger 단언이 깨진다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { settleRun } from "../../src/budget/budget.ts";
import { saveBrain } from "../../src/brains/registry.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

test("ORB-539 D9: /api/runs - 이 PC 로그인 모델 run 은 costLedger subscription, API 키 모델은 estimated, 원장 줄 없는 run 은 칸 없음", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인", role: "owner" }, "test");
  const p = createProject(app, { name: "구독-기록" }, "test");
  const a = createAgent(app, { name: "lead-sub", projectId: p.id }, "test");
  saveBrain(app, { name: "cc-login", kind: "claude-code", permission: "read-only", model: "opus" }, "test");
  saveBrain(app, { name: "cc-key", kind: "claude-code", permission: "read-only", model: "opus", auth: { mode: "vault-key" } }, "test");
  const done = (brain: string) => {
    const id = startRun(app, { kind: "delegate", agentId: a.id, projectId: p.id, brain }).id;
    endRun(app, id, { status: "succeeded", outcome: "completed", usage: { in: 10, out: 5, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.25, costStatus: "estimated" });
    settleRun(app, id);
    return id;
  };
  const sub = done("cc-login");
  const key = done("cc-key");
  const bare = startRun(app, { kind: "manual", agentId: a.id, projectId: p.id }).id;
  endRun(app, bare, { status: "succeeded", outcome: "completed" });

  const ws = await serve(app);
  const c = client(ws, await login(app, ws, owner.id));
  const r = await c.get("/api/runs?limit=50");
  assert.equal(r.status, 200, r.text);
  const runs = (r.json as { runs: { id: string; costLedger?: string; costUsd: number | null }[] }).runs;
  const of = (id: string) => runs.find((x) => x.id === id);
  assert.equal(of(sub)?.costLedger, "subscription");
  assert.equal(of(sub)?.costUsd, 0.25, "run 의 금액 칸은 그대로 두고 표지로만 가른다");
  assert.equal(of(key)?.costLedger, "estimated");
  assert.ok(of(bare) !== undefined && !("costLedger" in of(bare)!), "원장 줄이 없는 run 에 지어낸 상태를 싣지 않는다");
  // 에이전트 상세의 「최근 실행」도 같은 칸을 싣는다(Codex r1)
  const ag = await c.get(`/api/agents/${a.id}`);
  assert.equal(ag.status, 200, ag.text);
  const agRuns = (ag.json as { runs: { id: string; costLedger?: string }[] }).runs;
  assert.equal(agRuns.find((x) => x.id === sub)?.costLedger, "subscription");
  assert.equal(agRuns.find((x) => x.id === key)?.costLedger, "estimated");
});

test("ORB-539 (Codex d1): 링크로 연 run(/api/runs/:id)도 원장 상태를 싣는다", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인", role: "owner" }, "test");
  const p = createProject(app, { name: "구독-상세" }, "test");
  const a = createAgent(app, { name: "lead-one", projectId: p.id }, "test");
  saveBrain(app, { name: "cc-login", kind: "claude-code", permission: "read-only", model: "opus" }, "test");
  const id = startRun(app, { kind: "delegate", agentId: a.id, projectId: p.id, brain: "cc-login" }).id;
  endRun(app, id, { status: "succeeded", outcome: "completed", usage: { in: 10, out: 5, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.25, costStatus: "estimated" });
  settleRun(app, id);
  const ws = await serve(app);
  const c = client(ws, await login(app, ws, owner.id));
  const r = await c.get(`/api/runs/${id}`);
  assert.equal(r.status, 200, r.text);
  assert.equal((r.json as { run: { costLedger?: string } }).run.costLedger, "subscription", "링크로 연 구독 run 이 금액으로 보인다");
});
