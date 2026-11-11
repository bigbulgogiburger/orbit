// ORB-196 첫 세팅 — 빈 앱에서 첫 세팅 카드가 부르는 API 그대로(두뇌 → 예산 → 저장소 → 에이전트) 간 뒤 일감을 맡기면 막힘 없이 시작한다.
// 막혀야 하는 것: 예산을 건너뛰고 맡기면 통과가 아니라 BUDGET_UNSET 보류이고, 그 이유와 예산 화면으로 가는 길(#/budget)이 보인다. 정책은 저절로 생기지 않는다.
// 앱은 진짜 makeApp(시험용 두뇌를 미리 넣지 않음) + 데몬 bootstrap(실제 입장 검사 — 예산·ESTOP·무인)으로 만든다. 두뇌는 개발 모드의 fake.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { makeApp } from "../../src/core/app.ts";
import { type Db, openDb } from "../../src/core/db.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { delegationDone } from "../../src/delegate/index.ts";
import { addPerson } from "../../src/org/projects.ts";
import { budgetBody, showFirstSetup } from "../../ui/src/lib/setup.ts";
import { initRepo, projectFiles, tapScript, tmp } from "../runner/helpers.ts";
import { cleanup, client, login, serve } from "./helpers.ts";

const dbs: Db[] = [];
after(async () => {
  await cleanup();
  for (const d of dbs.splice(0)) try { d.close(); } catch { /* 닫힘 */ }
});

async function emptyWorld() {
  const db = openDb(":memory:");
  dbs.push(db);
  const app = makeApp({ home: tmp("orbit-196-home-"), db, env: { ...process.env, ORBIT_DEV: "1" } });
  bootstrap(app);
  const owner = addPerson(app, { name: "주인" }, "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  return { app, o };
}

type Json = Record<string, any>;

/** 첫 세팅 카드의 ①③④ 와 그 뒤 일감 만들기까지(예산 ② 는 시험마다). 맡기기 직전의 일감을 돌려준다. */
async function setupWithout(o: Awaited<ReturnType<typeof emptyWorld>>["o"], withBudget: boolean) {
  const agents0 = (await o.get("/api/agents?all=1")).json as { agents: unknown[] };
  assert.equal(showFirstSetup({ ready: true, agents: agents0.agents }), true, "빈 앱에서는 첫 세팅이 뜬다");
  // 개발 모드는 저장 없는 시험용 fake 를 늘 보여 준다(ORB-195) — 그 밖에 저장된 두뇌는 없어야 한다.
  const listed = ((await o.get("/api/brains")).json as Json).brains as Json[];
  assert.deepEqual(listed.filter((b) => !(b.name === "fake" && b.kind === "fake")).map((b) => b.name), [], "빈 앱에 두뇌가 미리 있다");
  assert.equal(((await o.get("/api/budget")).json as Json).unset.global, true);

  // ① 두뇌 — 만들고 연결 확인
  const brain = await o.post("/api/brains", { name: "first", kind: "fake", permission: "workspace-write", timeoutSec: 10, inactivitySec: 10, options: { scenario: "ok" } });
  assert.equal(brain.status, 200, brain.text);
  const probe = await o.post("/api/brains/first/probe");
  assert.equal(probe.status, 200, probe.text);
  assert.notEqual((probe.json as Json).status, "fail", probe.text);
  // ② 예산 — 사람이 "정하기"를 누를 때만
  if (withBudget) {
    const b = await o.post("/api/budgets", budgetBody("30", false));
    assert.equal(b.status, 200, b.text);
  }
  // ③ 저장소(새 프로젝트로)
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 })));
  const repo = await o.post("/api/repos", { path: dir });
  assert.equal(repo.status, 200, repo.text);
  const project = repo.json as Json;
  // ④ 에이전트 — 기존 만들기 양식과 같은 본문(프로젝트 담당)
  const agent = await o.post("/api/agents", { name: "first-lead", role: "lead", projectId: project.id, brain: "first" });
  assert.equal(agent.status, 200, agent.text);
  const agents1 = (await o.get("/api/agents?all=1")).json as { agents: unknown[] };
  assert.equal(showFirstSetup({ ready: true, agents: agents1.agents }), false, "에이전트가 생기면 첫 세팅은 사라진다");
  // 그다음: 일감 만들기 → 맡기기
  const work = await o.post("/api/work", { projectId: project.id, title: "README 에 한 줄 더하기" });
  assert.equal(work.status, 200, work.text);
  return work.json as Json;
}

test("ORB-196-first-run: 빈 앱 → 두뇌·예산(하루 30번)·저장소·에이전트 → 일감 맡기기가 막힘 없이 시작한다(running)", async () => {
  const { o } = await emptyWorld();
  const work = await setupWithout(o, true);
  const policies = ((await o.get("/api/budget")).json as Json).policies as Json[];
  assert.equal(policies.length, 1);
  assert.deepEqual([policies[0]!.scope, policies[0]!.metric, policies[0]!.window, policies[0]!.limit, policies[0]!.unlimited], ["global", "runs", "day", 30, false]);
  const r = await o.post(`/api/work/${work.id}/delegate`, { version: work.version });
  assert.equal(r.status, 200, r.text);
  const started = r.json as Json;
  assert.equal(started.status, "running", `맡기기가 막혔다: ${String(started.hold)}`);
  assert.equal(started.hold, null);
  const done = delegationDone(started.runId as string);
  if (done !== null) await done;
});

test("ORB-196-first-run: 예산을 건너뛰고 맡기면 BUDGET_UNSET 보류 — 정책은 생기지 않고, 홈의 그 항목은 이유와 #/budget 으로 간다", async () => {
  const { o } = await emptyWorld();
  const work = await setupWithout(o, false);
  const r = await o.post(`/api/work/${work.id}/delegate`, { version: work.version });
  assert.equal(r.status, 200, r.text);
  const held = r.json as Json;
  assert.equal(held.status, "held");
  assert.match(String(held.hold), /^BUDGET_UNSET: 예산 미설정/);
  assert.deepEqual(((await o.get("/api/budget")).json as Json).policies, [], "사람이 누르지 않았는데 정책이 생겼다");
  const runs = ((await o.get(`/api/work/${work.id}/runs`)).json as Json).runs as Json[];
  assert.equal(runs[0]?.status, "held");
  assert.equal(runs[0]?.outcome, "admission:BUDGET_UNSET");
  const att = (await o.get("/api/attention")).json as { items: Json[] };
  const item = att.items.find((i) => i.href === "#/budget");
  assert.ok(item, `예산 화면으로 가는 항목이 없다: ${JSON.stringify(att.items.map((i) => [i.title, i.href]))}`);
  assert.match(String(item.why), /예산 미설정/);
  assert.match(String(item.why), /지금 정하세요/);
  // 다른 보류(예산 아님)는 그대로 에이전트 화면으로 — 이 갈래만 바뀌었다
  assert.ok(!att.items.some((i) => i.href === "#/budget" && !/예산/.test(String(i.why))));
});
