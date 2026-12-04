// ORB-534: 모델이 뜨기 전(격리 준비 · 프로세스 시작 전)에 끊긴 위임은 보류가 아니라 멈춤(시작 전)으로 끝난다.
// 사람이 멈추면 자동 집기가 다시 집지 않고, 데몬 종료로 끊기면 사람 감사 줄이 없어 다시 집는다(#522 유지).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { registerAdapter } from "../../src/brains/index.ts";
import { fakeAdapter } from "../../src/brains/fake.ts";
import { emptyRun } from "../../src/brains/types.ts";
import { listAudit } from "../../src/core/audit.ts";
import { beginShutdown } from "../../src/core/drain.ts";
import { beginDelegate, cancelDelegate, isLive } from "../../src/delegate/index.ts";
import { nextPickup, pickupBlocked } from "../../src/heartbeat/pickup-scope.ts";
import { getProject } from "../../src/org/projects.ts";
import { getWork } from "../../src/org/work.ts";
import { cleanup, fakeBrain, runOf, stubAdmissions, type World, world } from "./helpers.ts";

stubAdmissions();
after(() => {
  registerAdapter(fakeAdapter);
  cleanup();
});

/** 어댑터가 준비 단계에서 끊길 때 돌려주는 영어 원문(사람에게 보이면 안 된다). */
const RAW = "Error: failed to prepare sandbox: codex MCP list failed (os error 995)";
const PREP = "orb534-prep";
const RUNNING = "orb534-running";
const PROBING = "orb534-probing";

// 연결 확인(probe) 중에 멈추는 시험용 - probeEntered 가 불린 뒤 releaseProbe 로 실패 결과를 돌려준다.
let probeEntered: () => void = () => {};
let releaseProbe: () => void = () => {};

// 이 시험의 두뇌 이름이면 abort 를 기다렸다가 준비 단계 끊김(unavailable) 또는 실행 중 끊김(cancelled)을 돌려준다.
let entered: () => void = () => {};
registerAdapter({
  ...fakeAdapter,
  async run(p, task, env) {
    if (p.name !== PREP && p.name !== RUNNING) return fakeAdapter.run(p, task, env);
    entered();
    await new Promise<void>((r) => {
      if (task.signal?.aborted) r();
      else task.signal?.addEventListener("abort", () => r(), { once: true });
    });
    if (p.name === PREP) return { ...emptyRun("unavailable", RAW), providerStopped: true };
    return { ...emptyRun("cancelled", "실행을 중단했어요"), providerStopped: true };
  },
  async probe(p, env) {
    if (p.name !== PROBING) return fakeAdapter.probe(p, env);
    const gate = new Promise<void>((r) => { releaseProbe = r; });
    probeEntered();
    await gate;
    return { status: "fail", checks: [{ code: "DOWN", level: "error", message: "연결이 끊겼어요" }], version: null, at: new Date().toISOString() };
  },
});

function setup(brain: string): World {
  const w = world({ brain });
  fakeBrain(w.app, brain, "hang");
  return w;
}

/** 위임을 시작하고 어댑터에 들어간 뒤 stop 으로 끊는다. 끝난 run id 를 돌려준다. */
async function runAndStop(w: World, stop: (runId: string) => Promise<unknown> | void): Promise<string> {
  const inBrain = new Promise<void>((r) => { entered = r; });
  const s = await beginDelegate(w.app, { workItemId: w.work.id, actor: `person:${w.owner.id}`, trigger: "human" });
  try {
    assert.equal(s.status, "running", s.hold ?? "");
    await inBrain;
    await stop(s.runId);
    await s.done;
    return s.runId;
  } finally {
    if (isLive(s.runId)) await cancelDelegate(w.app, s.runId, "system");
    await s.done;
  }
}

const personCancelled = (w: World, runId: string): boolean =>
  listAudit(w.app, { subject: runId }).some((e) => e.action === "delegate.cancel" && e.actor === `person:${w.owner.id}`);

test("ORB-534: 모델이 뜨기 전에 사람이 멈추면 run 은 멈춤(시작 전) · 영어 원문 없음 · 자동 집기가 다시 집지 않는다", async () => {
  const w = setup(PREP);
  const runId = await runAndStop(w, (id) => cancelDelegate(w.app, id, `person:${w.owner.id}`));
  const run = runOf(w.app, runId);
  assert.deepEqual([run.status, run.outcome], ["cancelled", "cancelled"], `${run.outcome} · ${run.summary}`);
  assert.match(run.summary ?? "", /시작 전/);
  for (const text of [run.summary ?? "", run.error ?? ""]) {
    assert.equal(text.includes("codex MCP list failed"), false, `영어 원문이 남았다: ${text}`);
    assert.equal(text.includes(RAW), false);
  }
  assert.equal(personCancelled(w, runId), true);
  const item = getWork(w.app, w.work.id);
  assert.deepEqual([item.status, item.checkoutRunId], ["todo", null]);
  assert.equal(pickupBlocked(w.app, item, getProject(w.app, w.project.id).repos)?.code, "stopped_by_person");
  assert.equal(nextPickup(w.app, w.project.id, w.agent), null, "사람이 멈춘 이슈를 다시 집는다");
});

test("ORB-534: 데몬 종료 신호로 모델이 뜨기 전에 끊기면 사람 감사 줄이 없어 자동 집기가 다시 집는다", async () => {
  const w = setup(PREP);
  const runId = await runAndStop(w, () => beginShutdown(w.app));
  const run = runOf(w.app, runId);
  assert.equal(run.status, "cancelled", `${run.outcome} · ${run.summary}`);
  assert.equal(personCancelled(w, runId), false);
  assert.equal(listAudit(w.app, { subject: runId }).some((e) => e.action === "delegate.cancel"), false);
  const item = getWork(w.app, w.work.id);
  assert.deepEqual([item.status, item.checkoutRunId], ["todo", null]);
  assert.equal(pickupBlocked(w.app, item, getProject(w.app, w.project.id).repos), null);
  assert.equal(nextPickup(w.app, w.project.id, w.agent)?.work.id, item.id, "데몬 종료로 끊긴 이슈를 다시 집지 않는다");
});

test("ORB-534: 모델 실행 중 사람이 멈추면(어댑터가 cancelled) 지금처럼 모델 실행 중 멈춤이다", async () => {
  const w = setup(RUNNING);
  const runId = await runAndStop(w, (id) => cancelDelegate(w.app, id, `person:${w.owner.id}`));
  const run = runOf(w.app, runId);
  assert.deepEqual([run.status, run.outcome], ["cancelled", "cancelled"], `${run.outcome} · ${run.summary}`);
  assert.match(run.summary ?? "", /모델 실행 중/);
  assert.doesNotMatch(run.summary ?? "", /시작 전/);
  assert.equal(personCancelled(w, runId), true);
  // 원장이 그때의 로그인 방식으로 값을 매기도록 run 에 남긴다(ORB-539 Codex r1)
  assert.ok(["cli-login", "vault-key", "env"].includes(String(run.refs.brainAuth)), `brainAuth ${String(run.refs.brainAuth)}`);
});

test("ORB-534 (Codex d1): 모델 연결 확인 중 사람이 멈추면 확인이 실패해도 멈춤(시작 전)이고 자동 집기가 다시 집지 않는다", async () => {
  const w = setup(PROBING);
  const inProbe = new Promise<void>((r) => { probeEntered = r; });
  const s = await beginDelegate(w.app, { workItemId: w.work.id, actor: `person:${w.owner.id}`, trigger: "human" });
  assert.equal(s.status, "running", s.hold ?? "");
  await inProbe;
  const stopping = cancelDelegate(w.app, s.runId, `person:${w.owner.id}`);
  releaseProbe();
  await stopping;
  await s.done;
  const run = runOf(w.app, s.runId);
  assert.deepEqual([run.status, run.outcome], ["cancelled", "cancelled"], `${run.outcome} · ${run.summary}`);
  assert.match(run.summary ?? "", /시작 전/);
  const item = getWork(w.app, w.work.id);
  assert.equal(pickupBlocked(w.app, item, getProject(w.app, w.project.id).repos)?.code, "stopped_by_person");
  assert.equal(nextPickup(w.app, w.project.id, w.agent), null, "연결 확인 중 사람이 멈춘 이슈를 다시 집는다");
});
