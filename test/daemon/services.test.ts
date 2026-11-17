// 데몬 서비스 시험 — registerService 로 더한 서비스의 start 가 데몬 시작 때 app 과 함께 불리고, 내려갈 때 stop 이 거꾸로 불리는지,
// 켜다 실패한 서비스가 데몬을 막지 않는지(그리고 stop 도 부르지 않는지), stop 이 던져도 나머지가 끝까지 내려가는지, 같은 이름은 거절하는지.
// 서비스 목록은 프로세스 전역이라 이 파일에서만 쓰는 고유한 이름을 쓴다.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { DAEMON_FILE, startDaemon } from "../../src/daemon/daemon.ts";
import { registerService, services } from "../../src/daemon/services.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

after(cleanupAll);

const tag = randomBytes(4).toString("hex");
const calls: string[] = [];
let seenBootId: string | null = null;

registerService({
  name: `test-a-${tag}`,
  start: (app) => {
    seenBootId = app.bootId;
    calls.push("start a");
    return () => void calls.push("stop a");
  },
});
registerService({
  name: `test-broken-${tag}`,
  start: () => {
    calls.push("start broken");
    throw new Error("켜지 못함");
  },
});
registerService({
  name: `test-b-${tag}`,
  start: async () => {
    calls.push("start b");
    return async () => {
      calls.push("stop b");
      throw new Error("끄다 실패");
    };
  },
});

test("registerService: 같은 이름은 두 번 추가할 수 없고, 목록 사본을 고쳐도 등록이 바뀌지 않는다", () => {
  assert.throws(() => registerService({ name: `test-a-${tag}`, start: () => () => {} }), /같은 이름/);
  const list = services() as unknown as unknown[];
  const n = list.length;
  list.length = 0;
  assert.equal(services().length, n);
});

test("데몬: 서비스를 등록 순서로 켜고(실패한 것은 건너뛰고 로그) 내려갈 때 거꾸로 끄며, stop 이 던져도 끝까지 내려간다", async () => {
  const home = tmp("orbit-svc-");
  const logs: string[] = [];
  const d = await startDaemon({ home, port: 0, log: (s) => logs.push(s) });
  try {
    const mine = calls.filter((c) => c.startsWith("start"));
    assert.deepEqual(mine, ["start a", "start broken", "start b"]);
    assert.equal(seenBootId, d.app.bootId, "서비스가 데몬의 app 을 받지 못했다");
    assert.ok(logs.some((l) => l.includes(`test-broken-${tag}`) && l.includes("켜지 못했어요")), logs.join("\n"));
  } finally {
    await d.stop("시험");
  }
  assert.deepEqual(calls.filter((c) => c.startsWith("stop")), ["stop b", "stop a"], "끄는 순서가 거꾸로가 아니거나 실패한 서비스를 껐다");
  assert.ok(logs.some((l) => l.includes(`test-b-${tag}`) && l.includes("끄다 오류")), logs.join("\n"));
  assert.equal(existsSync(join(home, DAEMON_FILE)), false, "서비스 stop 이 던졌다고 daemon.json 이 남았다");
  // 두 번 내려도 서비스를 두 번 끄지 않는다.
  await d.stop("다시");
  assert.equal(calls.filter((c) => c.startsWith("stop")).length, 2);
});
