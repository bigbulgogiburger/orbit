import assert from "node:assert/strict";
import test, { after } from "node:test";
import { beginShutdown, drainBackground } from "../../src/core/drain.ts";
import { registerAdapter } from "../../src/brains/index.ts";
import { fakeAdapter } from "../../src/brains/fake.ts";
import { emptyRun } from "../../src/brains/types.ts";
import { getWork } from "../../src/org/work.ts";
import { beginDelegate, cancelDelegate, isLive } from "../../src/delegate/index.ts";
import { cleanup, fakeBrain, runOf, stubAdmissions, world } from "./helpers.ts";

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
  const first = beginDelegate(w.app, input);
  try {
    assert.equal(first.status, "running");
    await startedBrain;
    beginShutdown(w.app);
    assert.throws(() => beginDelegate(w.app, input), /종료 중/);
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
    assert.throws(() => beginDelegate(w.app, input), /종료 중/, "닫힌 DB 를 읽은 뒤에야 거절했다");
  } finally {
    release();
    if (isLive(first.runId)) await cancelDelegate(w.app, first.runId, "test");
    await first.done;
    registerAdapter(fakeAdapter);
  }
});
