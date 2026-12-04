import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { makeApp } from "../../src/core/app.ts";
import { audit, listAudit } from "../../src/core/audit.ts";
import { beginShutdown } from "../../src/core/drain.ts";
import { beginDelegate, cancelDelegate, delegationDone, isLive } from "../../src/delegate/index.ts";
import { type HeartbeatOverview, heartbeatOverview, listWakes, streakOf, tick } from "../../src/heartbeat/index.ts";
import { nextPickup, pickupAhead, pickupBlocked, pickupStatus } from "../../src/heartbeat/pickup-scope.ts";
import { createAgent } from "../../src/org/agents.ts";
import { endRun, getRun, listRuns, startRun } from "../../src/org/runs.ts";
import { createWork, getWork, updateWork } from "../../src/org/work.ts";
import { fakeBrain, waitFor } from "../delegate/helpers.ts";
import { activityRender } from "../helpers/activity-render.ts";
import { cleanup, client, clock, login, serve } from "../web/helpers.ts";
import { type World, unattendedCard, world } from "./helpers.ts";

after(cleanup);

const stoppedWhy = "사람이 멈춰서 자동으로 다시 시작하지 않아요. 다시 하려면 「담당에게 위임」을 눌러 주세요";

function setup(autoStart = false) {
  const time = clock();
  const w = world({ now: time.now, agent: { autoPickup: true, autoStart, brain: "orb522-hang" } });
  fakeBrain(w.app, w.lead.brain, "hang");
  unattendedCard(w);
  const item = createWork(w.app, { projectId: w.project.id, title: "사람이 멈출 이슈", priority: "P1" }, person(w));
  return { w, item, time };
}

const person = (w: World) => `person:${w.owner.id}`;
const begin = (w: World, id: string) => beginDelegate(w.app, { workItemId: id, actor: person(w), trigger: "human" });
const runs = (w: World, id: string) => listRuns(w.app, { workItemId: id }).filter((r) => r.kind === "delegate");
const pickupWakes = (w: World) => listWakes(w.app).filter((wake) => wake.work === "pickup");

async function stop(w: World, id: string): Promise<string> {
  const s = await begin(w, id);
  try {
    assert.equal(s.status, "running", s.hold ?? "");
    await waitFor(() => getRun(w.app, s.runId).refs.stage === "brain", 20_000, "모델 단계");
    const cancelled = await cancelDelegate(w.app, s.runId, person(w));
    assert.deepEqual([cancelled.settled, cancelled.run.status, cancelled.run.outcome], [true, "cancelled", "cancelled"]);
    assert.ok(listAudit(w.app, { subject: s.runId }).some((e) => e.action === "delegate.cancel" && e.actor === person(w)));
    assert.deepEqual([getWork(w.app, id).status, getWork(w.app, id).checkoutRunId], ["todo", null]);
    return s.runId;
  } finally {
    if (isLive(s.runId)) await cancelDelegate(w.app, s.runId, "system");
    await s.done;
  }
}

test("ORB-522 K2: 실제 위임을 사람이 멈춘 뒤 두 틱 동안 새 위임과 깨움이 없고 하트비트 응답에 이슈를 남긴다", async () => {
  const { w, item, time } = setup(true);
  const first = await stop(w, item.id);
  const ws = await serve(w.app);
  const api = client(ws, await login(w.app, ws, w.owner.id));
  try {
    for (let i = 0; i < 2; i++) {
      time.advance(60_000);
      assert.equal((await tick(w.app)).ok, true);
    }
    assert.deepEqual(runs(w, item.id).map((r) => r.id), [first], "사람이 멈춘 이슈를 다시 위임했다");
    assert.deepEqual(pickupWakes(w), [], "사람이 멈춘 이슈의 새 깨움이 생겼다");
    assert.equal(streakOf(w.app, w.project.id).strikes, 0);
    const detail = await api.get(`/api/work/${item.id}`);
    assert.equal(detail.status, 200, detail.text);
    assert.deepEqual((detail.json as { pickup: unknown }).pickup, { by: null, why: stoppedWhy });
    const overview = await api.get("/api/heartbeat");
    assert.equal(overview.status, 200, overview.text);
    assert.deepEqual((overview.json as HeartbeatOverview).projects.find((p) => p.id === w.project.id)?.stoppedPickup,
      { count: 1, first: { id: item.id, title: item.title } });
    const restarted = await api.post(`/api/work/${item.id}/delegate`, { version: getWork(w.app, item.id).version });
    assert.equal(restarted.status, 200, restarted.text);
    const resumed = restarted.json as { runId: string; status: string };
    assert.equal(resumed.status, "running");
    assert.notEqual(resumed.runId, first);
    assert.equal(getWork(w.app, item.id).checkoutRunId, resumed.runId);
  } finally {
    for (const r of runs(w, item.id)) if (isLive(r.id)) await cancelDelegate(w.app, r.id, "system");
  }
});

test("ORB-522: 멈춘 이슈를 고쳐도 자동 후보와 앞 차례에서 빠지고 뒤 이슈부터 가져간다", async () => {
  const { w, item } = setup();
  await stop(w, item.id);
  const ops = createAgent(w.app, { name: "new-assignee", projectId: w.project.id, role: "ops", reportsTo: w.lead.id, brain: w.lead.brain }, "test");
  const edited = updateWork(w.app, item.id, getWork(w.app, item.id).version, { title: "고친 이슈", body: "고친 본문", assigneeAgentId: ops.id }, person(w));
  const next = createWork(w.app, { projectId: w.project.id, title: "다음 이슈", priority: "P2" }, "test");
  assert.deepEqual(pickupBlocked(w.app, edited, w.project.repos), { code: "stopped_by_person", why: stoppedWhy });
  assert.equal(pickupAhead(w.app, w.project.id, w.lead, edited.id), null);
  assert.equal(pickupAhead(w.app, w.project.id, w.lead, next.id), 0);
  assert.equal(nextPickup(w.app, w.project.id, w.lead)?.work.id, next.id);
  assert.equal((await tick(w.app)).ok, true);
  assert.deepEqual(pickupWakes(w).map((wake) => wake.target.workItemId), [next.id]);
  assert.equal(runs(w, item.id).length, 1);
});

test("ORB-522: 데몬 종료와 같은 취소 기록은 사람 감사가 없으면 가져간다", async () => {
  const { w, item } = setup();
  const cancelled = startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: item.id, agentId: w.lead.id });
  assert.equal(endRun(w.app, cancelled.id, { status: "cancelled", outcome: "cancelled" }), true);
  assert.equal(listAudit(w.app, { subject: cancelled.id }).some((e) => e.action === "delegate.cancel"), false);
  assert.equal(nextPickup(w.app, w.project.id, w.lead)?.work.id, item.id);
  audit(w.app, "system", "delegate.cancel", cancelled.id);
  assert.equal((await tick(w.app)).ok, true);
  assert.deepEqual(pickupWakes(w).map((wake) => [wake.target.workItemId, wake.outcome]), [[item.id, "proposed"]]);
  assert.equal(heartbeatOverview(w.app).projects[0]?.stoppedPickup, null);
});

test("ORB-522: 사람이 재위임하면 새 run이 생기고 같은 시각의 옛 중단 기록은 더 이상 막지 않는다", async () => {
  const { w, item } = setup();
  const before = await stop(w, item.id);
  const resumed = await begin(w, item.id);
  try {
    assert.equal(resumed.status, "running", resumed.hold ?? "");
    assert.notEqual(resumed.runId, before);
    assert.equal(getRun(w.app, resumed.runId).startedAt, getRun(w.app, before).startedAt);
    assert.equal(getWork(w.app, item.id).checkoutRunId, resumed.runId);
  } finally {
    // 정리할 때도 사람 중단을 기록하면 이전 중단의 효력이 풀렸는지 가릴 수 없다.
    if (isLive(resumed.runId)) await cancelDelegate(w.app, resumed.runId, "system");
    await resumed.done;
  }
  assert.equal(runs(w, item.id).length, 2);
  assert.equal(pickupStatus(w.app, getWork(w.app, item.id))?.by, w.lead.id);
  assert.deepEqual(heartbeatOverview(w.app).projects[0]?.stoppedPickup, null);
  assert.equal((await tick(w.app)).ok, true);
  assert.deepEqual(pickupWakes(w).map((wake) => wake.target.workItemId), [item.id]);
});

test("ORB-521-fix2: 시계가 뒤로 가도 나중에 기록한 재위임을 선택해요", () => {
  const { w, item, time } = setup();
  const input = { kind: "delegate" as const, projectId: w.project.id, workItemId: item.id, agentId: w.lead.id };
  const cancelled = startRun(w.app, input);
  audit(w.app, person(w), "delegate.cancel", cancelled.id);
  assert.equal(endRun(w.app, cancelled.id, { status: "cancelled", outcome: "cancelled" }), true);
  assert.deepEqual(pickupStatus(w.app, getWork(w.app, item.id)), { by: null, why: stoppedWhy });
  assert.equal(heartbeatOverview(w.app).projects[0]?.stoppedPickup?.count, 1);

  time.advance(-60_000);
  const resumed = startRun(w.app, input);
  assert.ok(resumed.startedAt < cancelled.startedAt);
  assert.equal(endRun(w.app, resumed.id, { status: "succeeded", outcome: "no-change" }), true);
  assert.deepEqual({
    detail: pickupStatus(w.app, getWork(w.app, item.id)),
    overview: heartbeatOverview(w.app).projects[0]?.stoppedPickup,
    next: nextPickup(w.app, w.project.id, w.lead)?.work.id ?? null,
  }, {
    detail: { by: w.lead.id, why: null }, overview: null, next: item.id,
  });
});

test("ORB-522: 감사 조회가 실패하면 자동으로 가져오지 않는다", () => {
  const { w, item } = setup();
  const cancelled = startRun(w.app, { kind: "delegate", projectId: w.project.id, workItemId: item.id, agentId: w.lead.id });
  assert.equal(endRun(w.app, cancelled.id, { status: "cancelled", outcome: "cancelled" }), true);
  w.app.db.exec("ALTER TABLE audit RENAME TO audit_unavailable");
  assert.equal(nextPickup(w.app, w.project.id, w.lead), null);
  assert.deepEqual(pickupStatus(w.app, getWork(w.app, item.id)), { by: null, why: stoppedWhy });
});

for (const byPerson of [false, true]) {
  test(`ORB-521-fix1: 자동 집기 깨움을 ${byPerson ? "사람이 멈추면 다음 이슈를 집어요" : "데몬이 멈추면 재시작 뒤 다시 집어요"}`, async () => {
    const { w, item, time } = setup(true);
    const later = createWork(w.app, { projectId: w.project.id, title: "다음 이슈", priority: "P2" }, person(w));
    let daemon = w;
    try {
      assert.equal((await tick(daemon.app)).ok, true);
      const wake = pickupWakes(daemon).find((entry) => entry.target.workItemId === item.id);
      assert.ok(wake?.runId);
      const runId = wake.runId;
      await waitFor(() => getRun(daemon.app, runId).refs.stage === "brain", 20_000, "모델 단계");
      const done = delegationDone(runId);
      assert.ok(done);
      if (byPerson) await cancelDelegate(daemon.app, runId, person(w));
      else beginShutdown(daemon.app);
      await done;
      assert.deepEqual([getRun(daemon.app, runId).status, getWork(daemon.app, item.id).status], ["cancelled", "todo"]);
      assert.equal(listAudit(daemon.app, { subject: runId }).some((row) => row.action === "delegate.cancel" && row.actor === person(w)), byPerson);
      assert.equal(pickupWakes(daemon).find((entry) => entry.id === wake.id)?.skipReason, "cancelled");

      const app = makeApp({ db: w.app.db, home: w.home, now: time.now, env: w.app.env, vault: w.app.vault });
      daemon = { ...w, app };
      assert.notEqual(app.bootId, w.app.bootId);
      for (let i = 0; i < 2; i++) {
        time.advance(60_000);
        assert.equal((await tick(app)).ok, true);
      }

      const resumed = byPerson ? later : item;
      const newWake = pickupWakes(daemon).find((entry) => entry.id !== wake.id && entry.target.workItemId === resumed.id);
      assert.ok(newWake?.runId, "새 데몬에서 자동 위임이 시작돼야 해요");
      assert.notEqual(newWake.stateKey, wake.stateKey);
      assert.equal(runs(daemon, item.id).length, byPerson ? 1 : 2);
      assert.equal(runs(daemon, later.id).length, byPerson ? 1 : 0);
      assert.equal(streakOf(app, w.project.id).strikes, 0);
    } finally {
      for (const run of listRuns(daemon.app)) if (isLive(run.id)) await cancelDelegate(daemon.app, run.id, "system");
    }
  });
}

const ui = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");
const heartbeatPage = ui("pages/heartbeat.tsx");

test("ORB-522 K2: 하트비트 프로젝트 줄에 중단 건수와 첫 이슈 링크를 그린다", () => {
  const render = activityRender(0, {
    source: heartbeatPage + '\nexport { ControlRow };\nexport { TooltipProvider } from "@/components/ui/tooltip";',
    wrapper: "TooltipProvider",
    mocks: {
      "@/hooks/use-api": { useNow: () => 0 },
      "@/hooks/use-permit": { usePermit: () => ({ why: () => null }) },
      "@/lib/store": { useStore: () => ({ person: { role: "owner" } }) },
    },
  });
  const project = {
    id: "p", name: "프로젝트", lead: null, repos: 0, watchBranches: [],
    currentRun: null, strikes: 0, cooldownUntil: null, lastWakeAt: null, dockerEngine: true,
    unattended: { ok: true, isolated: true, allowLocal: false, reason: "" },
  };
  const html = render("ControlRow", { c: { ...project, stoppedPickup: { count: 2, first: { id: "issue-1", title: "첫 이슈" } } } });
  assert.match(html, /사람이 멈춘 이슈 2건은 자동으로 다시 시작하지 않아요 - 다시 위임하면 시작해요/);
  assert.match(html, /<a href="#\/work\/issue-1"[^>]*>첫 이슈<\/a>/);
  assert.doesNotMatch(render("ControlRow", { c: { ...project, stoppedPickup: null } }), /사람이 멈춘 이슈/);
});

test("ORB-522: 두 확인 창과 이미 접수된 깨움의 건너뜀 글을 맞춘다", () => {
  const copy = "멈추면 이슈는 할 일로 돌아가고, 다시 위임할 때까지 자동으로 시작하지 않아요.";
  for (const path of ["pages/work.tsx", "components/live-strip.tsx"]) {
    assert.ok(ui(path).split("\n").some((line) => line.includes('confirm=') && line.includes(copy)), path);
  }
  assert.match(heartbeatPage, /stopped_by_person: "사람이 멈춰서 자동으로 다시 시작하지 않아요"/);
});
