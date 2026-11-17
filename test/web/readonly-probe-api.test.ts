// 읽기 전용 확인 시험의 웹 길(#42) — 전체 owner 만, 읽기 전용 프로필만. 모델을 한 번 부르므로 사람이 눌러도 입장 검사(예산)를 거치고,
// 사용량은 두뇌 이름이 붙은 run 한 줄로 예산 원장에 남는다(모르면 모름 — 0 이 아님). 목록에는 마지막 결과와 효력(지금 지문과 같은가).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { saveBrain } from "../../src/brains/index.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { costOfRun } from "../../src/budget/ledger.ts";
import { addPerson } from "../../src/org/projects.ts";
import { getRun, listRuns } from "../../src/org/runs.ts";
import { services } from "../../src/daemon/services.ts";
import type { App } from "../../src/core/app.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

type Status = { verdict: string; reasons: { code: string }[]; at: string; current: boolean } | null;

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const bob = addPerson(app, { name: "밥", role: "approver" }, "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const b = client(ws, await login(app, ws, bob.id));
  saveBrain(app, { name: "ro-deny", kind: "fake", permission: "read-only", options: { scenario: "deny" } }, "test");
  saveBrain(app, { name: "ro-cut", kind: "fake", permission: "read-only", options: { scenario: "truncate" } }, "test");
  saveBrain(app, { name: "rw", kind: "fake", permission: "workspace-write", options: { scenario: "edit" } }, "test");
  return { app, o, b };
}
const probeRuns = (app: App) => listRuns(app, { limit: 50 }).filter((r) => r.refs.readonlyProbe === true);
const probeRows = (app: App) => {
  try {
    return Number((app.db.prepare("SELECT COUNT(*) AS n FROM brain_readonly_probes").get() as { n: number }).n);
  } catch {
    return 0; // 표가 아직 없다 = 한 번도 안 돌았다
  }
};

test("읽기 전용 확인: owner 가 누르면 증명됨 - run 한 줄(모델 이름·사용량)이 원장에 잡히고, 목록에 마지막 결과와 효력이 보인다", async () => {
  const { app, o } = await world();
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const before = (await o.get("/api/brains")).json as { readOnly: Record<string, Status> };
  assert.equal(before.readOnly["ro-deny"], null, "확인 전에는 결과가 없다");
  assert.equal("rw" in before.readOnly, false, "읽기 전용이 아닌 프로필은 확인 대상이 아니다");
  assert.ok("claude-review" in before.readOnly, "기본 읽기 전용 모델도 목록에 있다");

  const r = await o.post("/api/brains/ro-deny/readonly-probe", {});
  assert.equal(r.status, 200, r.text);
  const res = r.json as { verdict: string; runId: string; spend: { called: boolean } };
  assert.equal(res.verdict, "proved");
  assert.equal(res.spend.called, true);
  const run = getRun(app, res.runId);
  assert.equal(run.kind, "manual");
  assert.equal(run.brain, "ro-deny", "모델 이름이 붙어야 예산 원장에 잡힌다");
  assert.equal(run.status, "succeeded");
  assert.deepEqual(run.usage, { in: 120, out: 30, cacheRead: 0, cacheWrite: 0 });
  const ev = costOfRun(app, res.runId);
  assert.ok(ev !== null, "확인 시험의 토큰이 원장에 없다");
  assert.equal(ev.usageKnown, true);
  assert.deepEqual([ev.inTok, ev.outTok], [120, 30]);

  const now = (await o.get("/api/brains")).json as { readOnly: Record<string, Status> };
  assert.equal(now.readOnly["ro-deny"]?.verdict, "proved");
  assert.equal(now.readOnly["ro-deny"]?.current, true);
});

test("reject: 전체 owner 가 아니면 403 · 읽기 전용이 아닌 프로필은 400 - 모델을 부르지 않고 run 도 없다", async () => {
  const { app, o, b } = await world();
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  assert.equal((await b.post("/api/brains/ro-deny/readonly-probe", {})).status, 403, "owner 아닌 사람이 모델을 불렀다");
  assert.equal((await o.post("/api/brains/rw/readonly-probe", {})).status, 400);
  assert.equal((await o.post("/api/brains/no-such/readonly-probe", {})).status, 404);
  assert.equal(probeRuns(app).length, 0);
  assert.equal(probeRows(app), 0);
});

test("reject: 예산이 없으면(미설정은 통과 아님) 사전 검사에서 막혀 모델을 부르지 않는다 - 이유와 함께 409", async () => {
  const { app, o } = await world();
  const r = await o.post("/api/brains/ro-deny/readonly-probe", {});
  assert.equal(r.status, 409, r.text);
  assert.match(r.text, /BUDGET/);
  assert.equal(probeRuns(app).length, 0, "막혔는데 run 이 생겼다");
  assert.equal(probeRows(app), 0, "막혔는데 확인 시험이 돌았다");
});

test("reject: 모델이 끝까지 안 돌면 증명 못 함 - run 은 held, 원장 사용량은 모름(0 이 아님)", async () => {
  const { app, o } = await world();
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const r = await o.post("/api/brains/ro-cut/readonly-probe", {});
  assert.equal(r.status, 200, r.text);
  const res = r.json as { verdict: string; runId: string };
  assert.equal(res.verdict, "unproven");
  const run = getRun(app, res.runId);
  assert.equal(run.status, "held");
  assert.equal(run.usage, null);
  const ev = costOfRun(app, res.runId);
  assert.ok(ev !== null);
  assert.equal(ev.usageKnown, false, "불렀는데 사용량을 0 으로 지어냈다");
});

test("reject: 확인한 뒤 프로필이 바뀌면(지문이 다름) 목록의 결과는 효력 없음(current=false)", async () => {
  const { app, o } = await world();
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  assert.equal((await o.post("/api/brains/ro-deny/readonly-probe", {})).status, 200);
  saveBrain(app, { name: "ro-deny", kind: "fake", permission: "read-only", options: { scenario: "deny", edits: [{ path: "a.txt" }] } }, "test");
  const now = (await o.get("/api/brains")).json as { readOnly: Record<string, Status> };
  assert.equal(now.readOnly["ro-deny"]?.verdict, "proved");
  assert.equal(now.readOnly["ro-deny"]?.current, false, "바뀐 프로필에 옛 증명을 효력 있게 보였다");
});

test("reject: 모델을 부르지 않은 확인(실행 환경이 이 PC 가 아님)은 원장에 '쓴 것 없음' - 가격 모름으로 남아 금액 예산을 막지 않는다(#42 Codex r1)", async () => {
  const { app, o } = await world();
  createBudget(app, { scope: "global", metric: "usd", window: "day", limit: 10 }, "test");
  saveBrain(app, { name: "ro-far", kind: "fake", permission: "read-only", location: "ssh-box", options: { scenario: "deny" } }, "test");
  const far = await o.post("/api/brains/ro-far/readonly-probe", {});
  assert.equal(far.status, 200, far.text);
  const res = far.json as { verdict: string; runId: string; spend: { called: boolean } };
  assert.equal(res.verdict, "unproven");
  assert.equal(res.spend.called, false);
  const ev = costOfRun(app, res.runId);
  assert.ok(ev !== null);
  assert.equal(ev.status, "none", "부르지 않았는데 가격 모름으로 남겼다");
  assert.equal(ev.usageKnown, true);
  const next = await o.post("/api/brains/ro-deny/readonly-probe", {});
  assert.equal(next.status, 200, `부르지 않은 확인 때문에 금액 예산이 막혔다: ${next.text}`);
});

test("데몬이 내려가면 진행 중인 확인에 중단 신호를 보내고 끝 기록(run·원장)을 마친 뒤에 멈춘다 - 내려가는 동안 새 확인은 받지 않는다(#42 Codex r1)", async () => {
  const { app, o } = await world();
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  saveBrain(app, { name: "ro-slow", kind: "fake", permission: "read-only", options: { scenario: "slow", delayMs: 120_000 } }, "test");
  const svc = services().find((s) => s.name === "readonly-probe");
  assert.ok(svc !== undefined, "읽기 전용 확인이 데몬 서비스로 등록되지 않았다(데몬이 내려갈 때 멈추지 못한다)");
  const stop = await svc.start(app);
  const pending = o.post("/api/brains/ro-slow/readonly-probe", {});
  for (let i = 0; i < 200 && probeRuns(app).length === 0; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(probeRuns(app).length, 1, "확인 run 이 시작되지 않았다");
  const t0 = Date.now();
  await stop();
  assert.ok(Date.now() - t0 < 20_000, "모델을 멈추지 않고 끝까지 기다렸다");
  const run = probeRuns(app)[0];
  assert.ok(run !== undefined);
  assert.notEqual(run.status, "running", "데몬이 내려갔는데 run 이 running 으로 남았다");
  assert.ok(costOfRun(app, run.id) !== null, "멈춘 확인의 끝 기록이 원장에 없다");
  assert.equal((await pending).status, 200);
  const late = await o.post("/api/brains/ro-deny/readonly-probe", {});
  assert.equal(late.status, 409, late.text);
  assert.match(late.text, /내려가는 중/);
  assert.equal(probeRuns(app).length, 1, "내려가는 중인데 새 run 을 만들었다");
  await svc.start(app); // 다시 켜면 받는다
  assert.equal((await o.post("/api/brains/ro-deny/readonly-probe", {})).status, 200);
});
