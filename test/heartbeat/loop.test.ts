// 겹치는 틱 금지 - 앞 틱이 도는 동안 tick() 은 busy(같은 앱·같은 DB 를 쓰는 다른 실행 모두), 간격 루프는 그 차례를 건너뛰고,
// stop 은 진행 중인 틱이 끝날 때까지 기다린다. 틱 간격은 ORBIT_TICK_SEC(기본 30, 최소 5).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { makeApp } from "../../src/core/app.ts";
import { registerTickTask } from "../../src/core/hooks.ts";
import { startLoop, tick, tickInfo, tickRunning } from "../../src/heartbeat/index.ts";
import { tickIntervalSec } from "../../src/heartbeat/service.ts";
import { services } from "../../src/daemon/services.ts";
import { cleanup } from "../web/helpers.ts";
import { world } from "./helpers.ts";

after(cleanup);

let gate: Promise<void> | null = null;
let ticks = 0;
registerTickTask("hb-test-gate", async () => {
  ticks++;
  if (gate !== null) await gate;
});

const until = async (pred: () => boolean, ms = 5000): Promise<void> => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error("기다림 시간 초과");
    await new Promise((r) => setTimeout(r, 10));
  }
};

test("tick: 앞 틱이 도는 동안 두 번째 tick 은 busy - 같은 DB 를 쓰는 다른 실행(bootId 다름)도 busy, 끝나면 다시 돈다", async () => {
  const w = world();
  let open!: () => void;
  gate = new Promise((r) => (open = r));
  const first = tick(w.app);
  await until(() => tickRunning(w.app) && ticks > 0);
  const second = await tick(w.app);
  assert.equal(second.ok, false, "겹치는 틱이 돌았다");
  const other = makeApp({ home: w.home, db: w.app.db });
  const third = await tick(other);
  assert.deepEqual([third.ok, third.ok === false && third.reason], [false, "데몬이나 CLI 의 다른 실행에서 틱이 돌아요"]);
  open();
  gate = null;
  assert.equal((await first).ok, true);
  assert.equal(tickRunning(w.app), false);
  const again = await tick(other);
  assert.equal(again.ok, true, "앞 틱이 끝났는데 잠금이 남았다");
  assert.equal(typeof tickInfo(w.app).last?.at, "string");
});

test("startLoop: 앞 틱이 안 끝났으면 그 차례를 건너뛰고(skipped), stop 은 진행 중 틱이 끝날 때까지 기다린다", async () => {
  const w = world();
  let open!: () => void;
  gate = new Promise((r) => (open = r));
  const loop = startLoop(w.app, 20);
  assert.equal(tickInfo(w.app).intervalSec, 0.02);
  await until(() => tickRunning(w.app));
  await until(() => tickInfo(w.app).skipped >= 2);
  let stopped = false;
  const stopping = loop.stop().then(() => {
    stopped = true;
  });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(stopped, false, "도는 틱을 기다리지 않고 내려갔다");
  open();
  gate = null;
  await stopping;
  assert.equal(tickRunning(w.app), false);
  const n = ticks;
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(ticks, n, "멈춘 뒤에도 틱이 돈다");
  assert.equal(tickInfo(w.app).intervalSec, null);
});

test("틱 간격: ORBIT_TICK_SEC 기본 30초, 5초보다 짧으면 5초, 숫자가 아니면 기본 - 데몬 서비스 heartbeat 로 등록된다", () => {
  assert.equal(tickIntervalSec({}), 30);
  assert.equal(tickIntervalSec({ ORBIT_TICK_SEC: "12" }), 12);
  assert.equal(tickIntervalSec({ ORBIT_TICK_SEC: "3" }), 5);
  for (const bad of ["", "abc", "-1", "0", "Infinity"]) assert.equal(tickIntervalSec({ ORBIT_TICK_SEC: bad }), 30, bad);
  assert.ok(services().some((s) => s.name === "heartbeat"));
});
