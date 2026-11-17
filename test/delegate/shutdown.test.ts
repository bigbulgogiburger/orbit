import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import test, { after } from "node:test";
import { beginShutdown, drainBackground } from "../../src/core/drain.ts";
import { registerAdapter } from "../../src/brains/index.ts";
import { fakeAdapter } from "../../src/brains/fake.ts";
import { emptyRun } from "../../src/brains/types.ts";
import { getWork } from "../../src/org/work.ts";
import { pidAlive } from "../../src/org/runs.ts";
import { git } from "../../src/runner/git.ts";
import { beginDelegate, cancelDelegate, isLive } from "../../src/delegate/index.ts";
import { cleanup, fakeBrain, leftoverWorktrees, runOf, stubAdmissions, world } from "./helpers.ts";

stubAdmissions();
after(cleanup);

test("종료: 위임의 끝 기록을 기다리고 새 위임은 DB 를 만지기 전에 막는다", async () => {
  const w = world({ brain: "orb93-hang" });
  fakeBrain(w.app, "orb93-hang", "hang");
  let entered!: () => void;
  const startedBrain = new Promise<void>((r) => { entered = r; });
  let release!: () => void;
  const finishing = new Promise<void>((r) => { release = r; });
  let cancelledByShutdown = false;
  registerAdapter({ ...fakeAdapter, run: async (_p, task) => {
    entered();
    await new Promise<void>((r) => {
      const stop = (): void => { cancelledByShutdown = true; r(); };
      if (task.signal?.aborted) stop();
      else task.signal?.addEventListener("abort", stop, { once: true });
    });
    await finishing; // 신호를 받는 것과 끝 기록을 마치는 것은 다른 시점이다.
    return { ...emptyRun("cancelled", "중단됨"), providerStopped: true };
  } });
  const input = { workItemId: w.work.id, actor: "person:test", trigger: "human" as const };
  const first = (await beginDelegate(w.app, input));
  try {
    assert.equal(first.status, "running");
    await startedBrain;
    beginShutdown(w.app);
    await assert.rejects(async () => (await beginDelegate(w.app, input)), /종료 중/);
    let drained = false;
    const waiting = drainBackground(w.app).then(() => { drained = true; });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(drained, false, "도는 위임을 기다리지 않았다");
    assert.equal(cancelledByShutdown, true, "수동 취소 전 앱 종료 신호를 받지 못했다");
    release();
    await cancelDelegate(w.app, first.runId, "test");
    await waiting;
    assert.equal(isLive(first.runId), false);
    assert.notEqual(runOf(w.app, first.runId).status, "running");
    assert.equal(runOf(w.app, first.runId).status, "cancelled");
    assert.equal(getWork(w.app, w.work.id).status, "todo");
    assert.equal(getWork(w.app, w.work.id).checkoutRunId, null);
    w.app.db.close();
    await assert.rejects(async () => (await beginDelegate(w.app, input)), /종료 중/, "닫힌 DB 를 읽은 뒤에야 거절했다");
  } finally {
    release();
    if (isLive(first.runId)) await cancelDelegate(w.app, first.runId, "test");
    await first.done;
    registerAdapter(fakeAdapter);
  }
});

test("종료: 모델 자식이 먼저 죽어도 run의 종료 사유·checkout·작업공간을 마감한다", async () => {
  const w = world({ brain: "orb102-predead" });
  fakeBrain(w.app, "orb102-predead", "hang");
  let child: ChildProcess | undefined;
  let entered!: () => void;
  const started = new Promise<void>((r) => { entered = r; });
  let died!: () => void;
  const dead = new Promise<void>((r) => { died = r; });
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  registerAdapter({ ...fakeAdapter, run: async () => {
    child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { stdio: "ignore", windowsHide: true });
    const closed = new Promise<void>((resolve, reject) => { child!.once("error", reject); child!.once("close", () => resolve()); });
    entered();
    await closed;
    died();
    await gate; // 죽은 두뇌 결과가 돌아오는 동안 데몬의 종료 처리가 시작되는 순서를 고정한다.
    return emptyRun("failed", "시험 모델 프로세스가 먼저 끝났다");
  } });
  const first = (await beginDelegate(w.app, { workItemId: w.work.id, actor: "person:test", trigger: "human" }));
  try {
    await started;
    child!.kill("SIGKILL");
    await dead;
    assert.equal(pidAlive(child!.pid!), false);
    assert.equal(getWork(w.app, w.work.id).checkoutRunId, first.runId);
    beginShutdown(w.app);
    release();
    await drainBackground(w.app);
    await first.done;
    const run = runOf(w.app, first.runId);
    assert.notEqual(run.status, "running");
    assert.ok(run.endedAt);
    assert.match([run.error, run.summary, run.outcome].join(" "), /종료|중단|취소|멈|cancel/);
    assert.equal(getWork(w.app, w.work.id).checkoutRunId, null);
    assert.deepEqual(leftoverWorktrees(w), []);
    assert.equal(git(w.dir, ["worktree", "list", "--porcelain"]).split(/\r?\n/).filter((s) => s.startsWith("worktree ")).length, 1);
  } finally {
    child?.kill("SIGKILL");
    release();
    beginShutdown(w.app);
    await first.done;
    registerAdapter(fakeAdapter);
  }
});
