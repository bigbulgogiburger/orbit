import assert from "node:assert/strict";
import test, { after } from "node:test";
import { run } from "../../src/core/db.ts";
import { execute } from "../../src/deploy/operations.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { startRun } from "../../src/org/runs.ts";
import type { ActivityResponse, ActivityRun } from "../../src/core/activity-types.ts";
import { world } from "../deploy/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

// ORB-530 (R10): 배포 run 은 에이전트가 없는 manual 이라 홈 줄이 「이름 모름 · 사람이 시작」으로 보였다.
// 활동 응답이 배포 줄에만 deploy { target, build, by } 를 싣고, 못 읽은 칸은 null 로 둔다(지어내지 않음).
type World = Awaited<ReturnType<typeof world>>;
const seen = (a: { version: number; viewHash: string }) => ({ version: a.version, seenViewHash: a.viewHash });

async function deployOnce(w: World) {
  const card = await w.card();
  w.answer(card);
  return execute(w.app, card.id, w.owner.id, seen(card), () => {}, w.transport);
}

async function activity(w: Pick<World, "app" | "owner">): Promise<{ runs: ActivityRun[]; text: string }> {
  const web = await serve(w.app);
  const response = await client(web, await login(w.app, web, w.owner.id)).get("/api/activity");
  assert.equal(response.status, 200, response.text);
  return { runs: (response.json as ActivityResponse).runs, text: response.text };
}

test("a finished deploy run carries the target name, build number and the person who applied the card", async () => {
  const w = await world();
  try {
    const d = await deployOnce(w);
    assert.equal(d.status, "succeeded");
    assert.equal(d.buildNumber, 42);
    const { runs } = await activity(w);
    const row = runs.find(r => r.id === d.runId);
    assert.ok(row, "deploy run is in the recent activity");
    assert.equal(row.kind, "manual");
    assert.equal(row.agent, null);
    assert.deepEqual(row.deploy, { target: w.target.name, build: 42, by: "owner" });
  } finally { await w.close(); }
});

test("a deploy whose build number is not known yet sends build null instead of a made-up number", async () => {
  const w = await world();
  try {
    w.state.drop = true; // Jenkins 응답이 사라짐 → 결과 모름(HOLD), 빌드 번호 없음
    const d = await deployOnce(w);
    assert.equal(d.status, "unknown");
    assert.equal(d.buildNumber, null);
    const row = (await activity(w)).runs.find(r => r.id === d.runId);
    assert.deepEqual(row?.deploy, { target: w.target.name, build: null, by: "owner" });
  } finally { await w.close(); }
});

test("unreadable parts stay null: removed target, missing person, missing deployment record", async () => {
  const w = await world();
  try {
    const d = await deployOnce(w);
    run(w.app.db, "DELETE FROM deploy_targets WHERE id = ?", w.target.id);
    const orphan = startRun(w.app, { kind: "manual", projectId: w.project.id, refs: { deploy: true, deploymentId: "dpl-missing" } });
    const stranger = startRun(w.app, { kind: "manual", projectId: w.project.id, refs: { deploy: true, deploymentId: "dpl-stranger" } });
    run(w.app.db, "INSERT INTO deployments VALUES (?,?,?,?,?,0,?)", "dpl-stranger", "apr-stranger", "card-stranger", 1, "tgt-gone",
      JSON.stringify({ ...structuredClone(d), id: "dpl-stranger", approvalId: "apr-stranger", runId: stranger.id, targetId: "tgt-gone", actor: "person:psn-deleted", buildNumber: 7 }));
    const { runs } = await activity(w);
    assert.deepEqual(runs.find(r => r.id === d.runId)?.deploy, { target: null, build: 42, by: "owner" });
    assert.deepEqual(runs.find(r => r.id === stranger.id)?.deploy, { target: null, build: 7, by: null });
    assert.deepEqual(runs.find(r => r.id === orphan.id)?.deploy, { target: null, build: null, by: null });
  } finally { await w.close(); }
});

test("rows that are not deploys keep deploy null", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "project" }, "test");
  const delegate = startRun(app, { kind: "delegate", projectId: project.id });
  const observe = startRun(app, { kind: "manual", projectId: project.id, refs: { observe: true, operation: "read" } });
  const plain = startRun(app, { kind: "manual", projectId: project.id });
  const notDeploy = startRun(app, { kind: "manual", projectId: project.id, refs: { deploy: "yes", deploymentId: "dpl-x" } });
  const { runs } = await activity({ app, owner });
  for (const id of [delegate.id, observe.id, plain.id, notDeploy.id]) {
    const row = runs.find(r => r.id === id);
    assert.ok(row, id);
    assert.equal(row.deploy, null, id);
  }
});

test("target and person names pass through the same Orbit login masking as other activity names", async () => {
  const w = await world();
  try {
    const token = "AbCd1234EfGh5678IjKl";
    const d = await deployOnce(w);
    run(w.app.db, "UPDATE people SET name = ? WHERE id = ?", `ops /login?t=${token}`, w.owner.id);
    const stored = w.app.db.prepare("SELECT data FROM deploy_targets WHERE id = ?").get(w.target.id) as { data: string };
    run(w.app.db, "UPDATE deploy_targets SET data = ? WHERE id = ?", JSON.stringify({ ...JSON.parse(stored.data), name: `api /login?t=${token}` }), w.target.id);
    const { runs, text } = await activity(w);
    assert.deepEqual(runs.find(r => r.id === d.runId)?.deploy, { target: "api /login?t=***", build: 42, by: "ops /login?t=***" });
    assert.ok(!text.includes(token), "raw login token never leaves the server");
  } finally { await w.close(); }
});
