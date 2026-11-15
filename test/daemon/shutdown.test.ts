import assert from "node:assert/strict";
import test, { after } from "node:test";
import type { App } from "../../src/core/app.ts";
import { openDb } from "../../src/core/db.ts";
import { beginShutdown, drainBackground, trackBackground } from "../../src/core/drain.ts";
import { runTickTasks } from "../../src/core/hooks.ts";
import { startDaemon } from "../../src/daemon/daemon.ts";
import { setGatewaySending } from "../../src/gateway/deliver.ts";
import { createChannel, enqueueDigest, updateChannel } from "../../src/gateway/store.ts";
import { tick } from "../../src/heartbeat/loop.ts";
import { notify, registerDeliverer } from "../../src/notify/notify.ts";
import { addPerson } from "../../src/org/projects.ts";
import { requestSkillProposal, startQueued } from "../../src/skills/summary.ts";
import { closeMocks, mockServer } from "../gateway/helpers.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(async () => { await closeMocks(); await cleanup(); });

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

const deliveries = new WeakMap<App, () => Promise<void>>();
registerDeliverer("orb93-delay", async (app) => {
  const send = deliveries.get(app);
  if (send === undefined) return null;
  await send();
  return { status: "sent" };
});

test("종료: 틱에서 분리된 알림·묶음 배송도 응답과 DB 기록을 마친다", async (t) => {
  let response: { gate: Promise<void>; received: () => void; signal?: AbortSignal | null } | undefined;
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], opts: Parameters<typeof fetch>[1]) => {
    const slot = response;
    const res = await fetch(input, opts);
    if (slot !== undefined) {
      slot.signal = opts?.signal;
      slot.received();
      await slot.gate;
    }
    return res;
  });
  for (const kind of ["unsent", "digest"]) {
    const entered = deferred();
    const release = deferred();
    const received = deferred();
    response = { gate: release.promise, received: received.resolve };
    const receiver = await mockServer(async (_hit, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.flushHeaders(); // 기존 sent 단언: 상대가 이미 받았음이 확실한 경우를 고정한다.
      entered.resolve();
      await release.promise;
      res.end("{}");
    });
    const d = await startDaemon({ home: tmp("orbit-gateway-stop-"), port: 0, env: {}, log: () => {} });
    try {
      const owner = addPerson(d.app, { name: "owner" }, "test");
      const actor = `person:${owner.id}`;
      const channel = createChannel(d.app, { kind: "webhook", name: "종료 시험", config: { url: receiver.url } }, actor);
      updateChannel(d.app, channel.id, { enabled: true }, actor);
      setGatewaySending(false);
      const n = notify(d.app, { kind: "test.gateway", title: "배송" }).notification;
      if (kind === "digest") enqueueDigest(d.app, channel.id, n.id);
      setGatewaySending(true);
      await runTickTasks(d.app, d.app.now());
      await entered.promise;
      await received.promise;
      let stopped = false;
      const stopping = d.stop("시험").then(() => { stopped = true; });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(stopped, false, `${kind} 배송 전에 DB 를 닫았다`);
      assert.equal(response.signal?.aborted, true, "배송에 앱 종료 신호가 전달되지 않았다");
      release.resolve();
      await stopping;
      const db = openDb(d.app.home);
      try {
        assert.equal(db.prepare("SELECT status FROM notification_deliveries WHERE notification_id = ? AND channel = ?").get(n.id, channel.id)?.status, "sent", kind);
      } finally { db.close(); }
    } finally {
      release.resolve();
      await d.stop("시험 정리");
      await receiver.close();
    }
  }
});

test("종료: 이미 멈춘 서비스 뒤에 새 틱·스킬 요약을 시작하지 않는다", async () => {
  const app = memApp();
  beginShutdown(app);
  app.db.close();
  assert.deepEqual(await tick(app), { ok: false, busy: true, reason: "데몬이 종료 중이에요" });
  assert.equal(startQueued(app), null);
  await assert.rejects(requestSkillProposal(app, "missing", "test"), /종료 중/);
});

test("종료: 분리된 알림 배송의 DB 끝 기록까지 기다리고 새 배송은 시작하지 않는다", async () => {
  const d = await startDaemon({ home: tmp("orbit-notify-stop-"), port: 0, env: {}, log: () => {} });
  const release = deferred();
  let called = 0;
  deliveries.set(d.app, async () => { called++; await release.promise; });
  const n = notify(d.app, { kind: "test.stop", title: "배송 중" }).notification;
  try {
    let stopped = false;
    const stopping = d.stop("시험").then(() => { stopped = true; });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(stopped, false, "배송이 끝나기 전에 DB 를 닫았다");
    notify(d.app, { kind: "test.stop", title: "종료 중 저장만" });
    assert.equal(called, 1, "종료 중 새 배송을 시작했다");
    release.resolve();
    await stopping;
    const db = openDb(d.app.home);
    try {
      assert.equal(db.prepare("SELECT status FROM notification_deliveries WHERE notification_id = ? AND channel = 'orb93-delay'").get(n.id)?.status, "sent");
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE kind = 'test.stop'").get()?.n, 2);
    } finally { db.close(); }
  } finally {
    release.resolve();
    await d.stop("시험 정리");
  }
});

test("종료: 배경 대기도 상한이 있고 다른 앱의 작업을 기다리지 않는다", async (t) => {
  const app = memApp();
  const other = memApp();
  const release = deferred();
  const otherRelease = deferred();
  trackBackground(app, "notify/test", release.promise);
  trackBackground(other, "delegate", otherRelease.promise);
  beginShutdown(app);
  const logs: string[] = [];
  t.mock.method(process.stderr, "write", (chunk: unknown) => { logs.push(String(chunk)); return true; });
  try {
    const started = Date.now();
    const watchdog = setTimeout(release.resolve, 1000);
    try { await drainBackground(app, 40); } finally { clearTimeout(watchdog); }
    assert.ok(Date.now() - started >= 25 && Date.now() - started < 750);
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, /1건.*notify\/test/);
    assert.doesNotMatch(logs[0]!, /delegate/);
    release.resolve();
    await release.promise;
    await drainBackground(app, 40);
    assert.equal(logs.length, 1, "끝난 일 또는 다른 앱을 기다렸다");
  } finally {
    release.resolve();
    otherRelease.resolve();
  }
});
