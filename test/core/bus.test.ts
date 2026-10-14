// 이벤트 버스(core/bus) — emit 은 events 표에 남아 다른 Bus·다른 연결(=CLI 같은 다른 프로세스)에서도 보이고,
// 모양이 틀린 주제는 거절하며, 듣는 쪽 오류가 쓰는 쪽을 막지 않는다.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { Bus, type BusEvent } from "../../src/core/bus.ts";
import { type Db, all, one, openDb, tx } from "../../src/core/db.ts";

const homes: string[] = [];
const opened: Db[] = [];

after(() => {
  for (const db of opened.splice(0)) {
    try {
      if (db.isOpen) db.close();
    } catch {
      /* 이미 닫힘 */
    }
  }
  for (const d of homes.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const mem = (): Db => {
  const db = openDb(":memory:");
  opened.push(db);
  return db;
};
const eventCount = (db: Db): number => Number(one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM events")?.n ?? 0);

test("emit: events 표에 주제·대상·프로젝트가 남고, 듣는 쪽은 표의 seq 와 같은 번호를 받는다", () => {
  const db = mem();
  const bus = new Bus(db);
  const got: BusEvent[] = [];
  bus.on((e) => got.push(e));
  bus.emit("work", { id: "work-1", projectId: "prj-1" });
  bus.emit("project");
  const rows = all<Record<string, unknown>>(db, "SELECT seq, topic, ref_id, project_id FROM events ORDER BY seq");
  assert.deepEqual(
    rows.map((r) => [Number(r.seq), r.topic, r.ref_id, r.project_id]),
    [
      [1, "work", "work-1", "prj-1"],
      [2, "project", null, null],
    ],
  );
  assert.deepEqual(
    got.map((e) => [e.seq, e.topic, e.id, e.projectId]),
    [
      [1, "work", "work-1", "prj-1"],
      [2, "project", undefined, undefined],
    ],
  );
});

test("since·lastSeq: 같은 DB 의 다른 Bus 가 쓴 이벤트도 보인다(듣는 쪽 등록 없이)", () => {
  const db = mem();
  const writer = new Bus(db);
  const reader = new Bus(db);
  assert.equal(reader.lastSeq(), 0);
  writer.emit("agent", { id: "agt-1" });
  writer.emit("run", { id: "run-1", projectId: "prj-9" });
  writer.emit("goal");
  assert.equal(reader.lastSeq(), 3);
  assert.deepEqual(
    reader.since(0).map((e) => [e.seq, e.topic, e.id ?? null, e.projectId ?? null]),
    [
      [1, "agent", "agt-1", null],
      [2, "run", "run-1", "prj-9"],
      [3, "goal", null, null],
    ],
  );
  assert.deepEqual(
    reader.since(1).map((e) => e.seq),
    [2, 3],
    "since(seq) 는 seq 다음부터만",
  );
  assert.deepEqual(reader.since(3), []);
  assert.deepEqual(
    reader.since(0, 2).map((e) => e.seq),
    [1, 2],
    "limit 을 지킨다",
  );
  // 비어 있는 칸은 키 자체가 없다(SSE JSON 에 null 이 실리지 않게).
  const goal = reader.since(2)[0];
  assert.ok(goal !== undefined);
  assert.equal("id" in goal, false);
  assert.equal("projectId" in goal, false);
});

test("since·lastSeq: 같은 디스크 DB 를 연 다른 연결(=CLI 프로세스)이 쓴 이벤트도 데몬 쪽 Bus 에 보인다", () => {
  const home = mkdtempSync(join(tmpdir(), "orbit-core-bus-"));
  homes.push(home);
  const daemonDb = openDb(home);
  const cliDb = openDb(home);
  opened.push(daemonDb, cliDb);
  const daemonBus = new Bus(daemonDb);
  const cliBus = new Bus(cliDb);
  const seen = daemonBus.lastSeq();
  cliBus.emit("work", { id: "work-x", projectId: "prj-x" });
  cliBus.emit("work", { id: "work-y", projectId: "prj-x" });
  assert.equal(daemonBus.lastSeq(), seen + 2);
  assert.deepEqual(
    daemonBus.since(seen).map((e) => e.id),
    ["work-x", "work-y"],
  );
  daemonDb.close();
  cliDb.close();
});

test("reject: 모양이 틀린 주제는 던지고 events 표에도 남지 않는다", () => {
  const db = mem();
  const bus = new Bus(db);
  bus.emit("ok");
  const bad = ["", "Work", "WORK", "1work", "-work", ".work", "work item", "work/1", "work\n", "work;drop", "일감", "a".repeat(41), "work\u0000"];
  for (const topic of bad) assert.throws(() => bus.emit(topic), /주제/, `거절해야 할 주제가 통과했다: ${JSON.stringify(topic)}`);
  assert.equal(eventCount(db), 1);
});

test("emit: 경계 안의 주제는 받는다(소문자로 시작, 소문자·숫자·._- 만, 40자까지)", () => {
  const bus = new Bus(mem());
  for (const topic of ["a", "work", "work.created", "x_y-z.1", "a".repeat(40)]) bus.emit(topic);
  assert.equal(bus.lastSeq(), 5);
});

test("on: 듣는 쪽 하나가 던져도 다른 듣는 쪽과 쓰는 쪽은 계속 간다, 끊으면 더 받지 않는다", () => {
  const db = mem();
  const bus = new Bus(db);
  const got: string[] = [];
  bus.on(() => {
    throw new Error("listener broke");
  });
  const off = bus.on((e) => got.push(e.topic));
  assert.equal(bus.size, 2);
  bus.emit("one");
  off();
  assert.equal(bus.size, 1);
  bus.emit("two");
  assert.deepEqual(got, ["one"]);
  assert.equal(eventCount(db), 2);
});

test("Bus(null): 저장소 없는 버스는 이벤트를 남기지 않는다 — since 는 빈 목록, lastSeq 는 0", () => {
  const bus = new Bus();
  const got: BusEvent[] = [];
  bus.on((e) => got.push(e));
  bus.emit("work", { id: "w" });
  assert.equal(got.length, 1);
  assert.equal(got[0]?.seq, 0);
  assert.deepEqual(bus.since(0), []);
  assert.equal(bus.lastSeq(), 0);
  assert.throws(() => bus.emit("Bad"), /주제/);
});

test("emit: 이벤트가 2만 개를 넘게 쌓이면 오래된 것부터 지워 표가 끝없이 자라지 않는다", () => {
  const db = mem();
  const bus = new Bus(db);
  bus.lastSeq(); // 표를 tx 밖에서 먼저 만든다
  tx(db, () => {
    for (let i = 0; i < 20_500; i++) bus.emit("tick");
  });
  assert.equal(bus.lastSeq(), 20_500);
  assert.equal(eventCount(db), 20_000);
  assert.equal(Number(one<{ s: number }>(db, "SELECT MIN(seq) AS s FROM events")?.s), 501);
});

test("emit: 처음 emit 한 tx 가 되돌려져 events 표가 사라져도, 다음 emit 은 표를 다시 만들어 남겨야 한다", () => {
  // 모든 변경 함수가 tx 안에서 emit 한다. 첫 emit 이 든 tx 가 실패하면 표 만들기도 되돌려지는데,
  // "이미 준비됨" 기억이 남으면 그 뒤 모든 emit 이 "no such table: events" 로 던져 모든 변경이 실패한다.
  const db = mem();
  const bus = new Bus(db);
  assert.throws(() =>
    tx(db, () => {
      bus.emit("first");
      throw new Error("caller fails after emit");
    }),
  );
  bus.emit("second");
  assert.deepEqual(
    bus.since(0).map((e) => e.topic),
    ["second"],
  );
});
