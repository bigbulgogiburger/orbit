// ORB-300 Z-05 — 리드 스스로 집기가 리드 직속 담당(관측 일감의 ops 등)의 할 일도 집는다. 담당은 바꾸지 않고, 착수 카드는 그 담당이 일하는 카드로
// 나가며 카드 본문에 집은 리드·일할 담당을 적는다. 직속이 아니거나 집기가 꺼졌으면 일감 화면에 이유(pickupStatus.why)를 보인다.
// 2·3 — 프로젝트 화면 무인 실행 안내(unattendedView)는 입장 규칙(unattendedAdmission)을 그대로 불러 만든다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { listApprovals } from "../../src/approvals/approvals.ts";
import { awaitPending, workerOf } from "../../src/core/hooks.ts";
import { createLocation, setProjectLocation } from "../../src/exec/store.ts";
import { listWakes, reconcile, tick } from "../../src/heartbeat/index.ts";
import { listRuns } from "../../src/org/runs.ts";
import { unattendedView } from "../../src/heartbeat/gates.ts";
import { pickupStatus } from "../../src/heartbeat/pickup-scope.ts";
import { saveBrain } from "../../src/brains/index.ts";
import { createAgent, getAgent } from "../../src/org/agents.ts";
import { createWork, getWork } from "../../src/org/work.ts";
import { cleanup } from "../web/helpers.ts";
import { unattendedCard, world } from "./helpers.ts";

after(cleanup);

test("ORB-300 Z-05 실제 하트비트: 담당이 리드 직속(ops)인 할 일을 리드가 스스로 집어 착수 카드까지 - 카드는 ops 가 일하는 카드, 본문에 집은 리드·일할 담당, 담당은 그대로", async () => {
  assert.notEqual(workerOf("delegate"), undefined, "통합본에 위임 일꾼이 없다");
  const w = world({ agent: { autoPickup: true, brain: "fake" } });
  const ops = createAgent(w.app, { name: "ops-watch", projectId: w.project.id, role: "ops", reportsTo: w.lead.id, brain: "fake" }, "test");
  const item = createWork(w.app, { projectId: w.project.id, title: "모니터링: 500 에러", assigneeAgentId: ops.id }, "observe");
  assert.deepEqual(pickupStatus(w.app, getWork(w.app, item.id)), { by: w.lead.id, why: null }, "이슈 화면이 '리드가 집음'을 말하지 않는다");

  const r = await reconcile(w.app);
  assert.deepEqual(r.results.map((x) => [x.work, x.status]), [["pickup", "done"]], JSON.stringify(r));
  assert.equal(listWakes(w.app)[0]?.target.workItemId, item.id);
  assert.equal(listWakes(w.app)[0]?.outcome, "proposed");
  const cards = listApprovals(w.app, { kind: "delegate-start", status: ["open"] });
  assert.equal(cards.length, 1, "직속 담당의 이슈인데 착수 카드가 생기지 않았다");
  const card = cards[0]!;
  assert.equal((card.payload as { agentId?: string }).agentId, ops.id, "카드가 담당(ops) 대신 다른 에이전트로 나갔다");
  assert.match(card.body, new RegExp(`집은 리드: ${w.lead.name} · 일할 담당: ops-watch - 담당은 바꾸지 않았어요`));
  assert.equal(card.createdBy, `agent:${w.lead.id}`, "카드를 낸 쪽이 집은 리드가 아니다(화면 '집음:'이 담당을 가리킨다)");
  const after = getWork(w.app, item.id);
  assert.deepEqual([after.status, after.assigneeAgentId], ["todo", ops.id], "카드 적용 전인데 이슈 상태·담당이 바뀌었다");
});

test("ORB-300 Codex r1: 직속 담당이 자동 착수(autoStart)하면 그 담당의 run 이 끝날 때 리드의 집기(wake)도 닫힌다 - 프로젝트가 'claimed' 로 막혀 있지 않다", async () => {
  const w = world({ agent: { autoPickup: true, brain: "fake" } });
  saveBrain(w.app, { name: "ops-edit", kind: "fake", permission: "workspace-write", options: { scenario: "edit" } }, "test");
  unattendedCard(w);
  const ops = createAgent(w.app, { name: "ops-auto", projectId: w.project.id, role: "ops", reportsTo: w.lead.id, brain: "ops-edit", autoStart: true }, "test");
  const item = createWork(w.app, { projectId: w.project.id, title: "사람이 만든 일", assigneeAgentId: ops.id }, `person:${w.owner.id}`);
  await tick(w.app);
  await awaitPending();
  const [run] = listRuns(w.app, { projectId: w.project.id, kind: "delegate" });
  assert.equal(run?.agentId, ops.id, "직속 담당이 아닌 에이전트로 일했다");
  assert.deepEqual([run?.status, run?.outcome], ["succeeded", "candidate"]);
  assert.equal(getWork(w.app, item.id).status, "in_review");
  const wake = listWakes(w.app, { projectId: w.project.id }).find((x) => x.work === "pickup");
  assert.equal(wake?.agentId, w.lead.id);
  assert.equal(wake?.status, "done", "담당의 run 이 끝났는데 리드의 집기가 claimed 로 남았다");

  // Codex d1: run 을 wake 에 잇기 전에 데몬이 죽었던 것처럼 되돌리면 — 다음 틱의 복구가 wakeId 로 담당의 run 을 찾아 같은 집기를 닫는다.
  w.app.db.prepare("UPDATE wakes SET status = 'claimed', outcome = NULL, ended_at = NULL, run_id = NULL, lease_until = ? WHERE id = ?").run(new Date(Date.now() + 3_600_000).toISOString(), wake!.id);
  await reconcile(w.app);
  const recovered = listWakes(w.app, { projectId: w.project.id }).find((x) => x.id === wake!.id);
  assert.deepEqual([recovered?.status, recovered?.runId], ["done", run!.id], "재시작 복구가 직속 담당의 run 을 찾지 못해 집기를 닫지 않았다");
});

test("ORB-300 Z-05 reject: 리드 직속이 아닌 담당(손자·다른 리드 아래)의 이슈는 집지 않고, 이슈 화면에 이유를 말한다", async () => {
  const w = world({ agent: { autoPickup: true, brain: "fake" } });
  const ops = createAgent(w.app, { name: "ops", projectId: w.project.id, role: "ops", reportsTo: w.lead.id, brain: "fake" }, "test");
  const grand = createAgent(w.app, { name: "grandchild", projectId: w.project.id, role: "builder", reportsTo: ops.id, brain: "fake" }, "test");
  const item = createWork(w.app, { projectId: w.project.id, title: "손자 담당 일", assigneeAgentId: grand.id }, "test");
  const r = await reconcile(w.app);
  assert.deepEqual(r.results.filter((x) => x.work === "pickup"), [], "직속이 아닌 담당의 이슈를 집었다");
  assert.equal(listApprovals(w.app, { kind: "delegate-start", status: ["open"] }).length, 0);
  const s = pickupStatus(w.app, getWork(w.app, item.id));
  assert.equal(s?.by, null);
  assert.match(s?.why ?? "", /배정된 에이전트가 프로젝트 담당 에이전트 .+ 의 직속이 아니에요/);
});

test("ORB-300 pickupStatus: 집기가 꺼진 리드는 이유를 말하고, 할 일이 아니면(진행 중 등) 아무 말도 하지 않는다", () => {
  const w = world({ agent: { brain: "fake" } });
  const item = createWork(w.app, { projectId: w.project.id, title: "할 일" }, "test");
  const s = pickupStatus(w.app, getWork(w.app, item.id));
  assert.deepEqual(s, { by: null, why: `이 프로젝트의 담당 에이전트 ${getAgent(w.app, w.lead.id).name} 의 '새 이슈 스스로 가져오기'가 꺼져 있어요` });
  assert.equal(pickupStatus(w.app, { ...getWork(w.app, item.id), status: "in_progress", checkoutRunId: "run-x" }), null, "진행 중 이슈에 집기 이유를 말했다");
  assert.equal(pickupStatus(w.app, { ...getWork(w.app, item.id), status: "done" }), null);
});

test("ORB-300 2·3 unattendedView: docker 격리 실행 환경 프로젝트는 '격리 있음' · 자동 검사 열림 · 무인 위임·진단은 모델 실행 환경 때문에 닫힘(입장 규칙과 같은 이유)", () => {
  const w = world({ agent: { brain: "fake" } });
  const none = unattendedView(w.app, w.project.id, "fake");
  assert.deepEqual([none.isolated, none.allowLocal, none.checks.ok, none.delegate.ok], [false, false, false, false]);

  createLocation(w.app, { kind: "docker", name: "box", config: { image: "node:22" } }, "test");
  setProjectLocation(w.app, w.project.id, "box", "test");
  const boxed = unattendedView(w.app, w.project.id, "fake");
  assert.equal(boxed.isolated, true, "docker 격리 실행 환경이 있는데 없다고 말한다");
  assert.equal(boxed.checks.ok, true);
  assert.match(boxed.checks.reason, /격리 실행 환경이 검사를 감싸/);
  assert.equal(boxed.delegate.ok, false, "모델이 이 PC 에서 도는데 무인 위임이 열린다고 말한다");
  assert.match(boxed.delegate.reason, /모델이 이 PC 에서 돌아요/);

  saveBrain(w.app, { name: "boxed", kind: "fake", location: "box" }, "test");
  assert.equal(unattendedView(w.app, w.project.id, "boxed").delegate.ok, true, "모델도 격리 실행 환경인데 막혔다고 말한다");

  unattendedCard(w);
  const allowed = unattendedView(w.app, w.project.id, "fake");
  assert.deepEqual([allowed.allowLocal, allowed.checks.ok, allowed.delegate.ok], [true, true, true]);
  assert.match(allowed.delegate.reason, /이 PC 무인 실행 허용 카드/);
});
