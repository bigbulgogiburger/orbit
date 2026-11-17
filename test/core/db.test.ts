// 제어면 DB(core/db) — 단계 적용(migrate)이 같은 단계를 다시 돌지 않는지, 덧붙인 단계만 도는지, tx 가 중첩·예외에서 전부 되돌리는지.
// 디스크 DB 를 다시 여는 시험은 임시 ORBIT_HOME 을 만들고 끝나면 연결을 닫은 뒤 지운다.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { type Db, all, jsonCol, migrate, one, openDb, run, tx } from "../../src/core/db.ts";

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

const home = (): string => {
  const d = mkdtempSync(join(tmpdir(), "orbit-core-db-"));
  homes.push(d);
  return d;
};
const open = (path: string): Db => {
  const db = openDb(path);
  opened.push(db);
  return db;
};
const count = (db: Db, table: string): number => Number(one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`)?.n);
const logOf = (db: Db): string[] => all<{ step: string }>(db, "SELECT step FROM log ORDER BY rowid").map((r) => String(r.step));
const colOf = (db: Db, sql: string, col: string): unknown[] => all<Record<string, unknown>>(db, sql).map((r) => r[col]);
const stepsOf = (db: Db, module: string): number[] => all<{ step: number }>(db, "SELECT step FROM schema_steps WHERE module = ? ORDER BY step", module).map((r) => Number(r.step));

// 단계마다 log 표에 자기 이름을 한 줄 남긴다 — 같은 단계가 두 번 돌면 줄이 두 개가 된다.
const S1 = "CREATE TABLE log (step TEXT NOT NULL); CREATE TABLE t (x INTEGER); INSERT INTO log VALUES ('s1');";
const S2 = "ALTER TABLE t ADD COLUMN y TEXT; INSERT INTO log VALUES ('s2');";
const S3 = "CREATE TABLE u (z INTEGER); INSERT INTO log VALUES ('s3');";

test("migrate: 같은 연결에서 두 번 불러도 같은 단계는 한 번만 돈다", () => {
  const db = open(":memory:");
  migrate(db, "m", [S1]);
  migrate(db, "m", [S1]);
  assert.deepEqual(logOf(db), ["s1"]);
  assert.deepEqual(stepsOf(db, "m"), [1]);
});

test("migrate: DB 를 다시 열어 같은 단계를 주어도 다시 돌지 않는다(표를 또 만들다 실패하지 않는다)", () => {
  const h = home();
  const a = open(h);
  migrate(a, "m", [S1]);
  run(a, "INSERT INTO t (x) VALUES (7)");
  a.close();

  const b = open(h);
  migrate(b, "m", [S1]);
  assert.deepEqual(logOf(b), ["s1"], "다시 연 뒤 s1 이 또 돌았다");
  assert.deepEqual(colOf(b, "SELECT x FROM t", "x"), [7], "이미 있던 데이터가 사라졌다");
  b.close();
});

test("migrate: 단계를 덧붙이면 새 단계만 적용하고 앞 단계는 건드리지 않는다", () => {
  const h = home();
  const a = open(h);
  migrate(a, "m", [S1]);
  a.close();

  const b = open(h);
  migrate(b, "m", [S1, S2, S3]);
  assert.deepEqual(logOf(b), ["s1", "s2", "s3"]);
  assert.deepEqual(stepsOf(b, "m"), [1, 2, 3]);
  run(b, "INSERT INTO t (x, y) VALUES (1, 'new')");
  assert.equal(count(b, "u"), 0);
  b.close();
});

test("migrate: 단계 번호는 모듈마다 따로 센다 — 다른 모듈의 1단계가 내 1단계를 막지 않는다", () => {
  const db = open(":memory:");
  migrate(db, "alpha", ["CREATE TABLE a1 (x INTEGER)"]);
  migrate(db, "beta", ["CREATE TABLE b1 (x INTEGER)"]);
  assert.deepEqual(stepsOf(db, "alpha"), [1]);
  assert.deepEqual(stepsOf(db, "beta"), [1]);
  assert.equal(count(db, "a1"), 0);
  assert.equal(count(db, "b1"), 0);
});

test("migrate: 한 단계가 실패하면 같은 호출의 앞 단계·기록도 남지 않고, 고친 뒤 다시 부르면 처음부터 적용된다", () => {
  const db = open(":memory:");
  assert.throws(() => migrate(db, "m", [S1, "THIS IS NOT SQL"]));
  assert.equal(one(db, "SELECT 1 FROM sqlite_master WHERE name = 't'"), undefined, "실패한 호출의 앞 단계 표가 남았다");
  assert.deepEqual(stepsOf(db, "m"), [], "실패한 호출의 단계 기록이 남았다");
  migrate(db, "m", [S1]);
  assert.deepEqual(stepsOf(db, "m"), [1]);
  assert.deepEqual(logOf(db), ["s1"]);
});

test("tx: 성공하면 값을 돌려주고 커밋한다", () => {
  const db = open(":memory:");
  db.exec("CREATE TABLE k (v INTEGER)");
  const out = tx(db, () => {
    run(db, "INSERT INTO k VALUES (1)");
    return "ok";
  });
  assert.equal(out, "ok");
  assert.equal(count(db, "k"), 1);
  assert.equal(db.isTransaction, false);
});

test("tx: 안에서 예외가 나면 그 안에서 쓴 것이 모두 되돌려지고 예외는 그대로 나온다", () => {
  const db = open(":memory:");
  db.exec("CREATE TABLE k (v INTEGER)");
  const boom = new Error("boom");
  assert.throws(
    () =>
      tx(db, () => {
        run(db, "INSERT INTO k VALUES (1)");
        run(db, "INSERT INTO k VALUES (2)");
        throw boom;
      }),
    (e: unknown) => e === boom,
  );
  assert.equal(count(db, "k"), 0);
  assert.equal(db.isTransaction, false, "실패 뒤 덩어리가 열린 채 남았다");
});

test("tx: 중첩된 안쪽 tx 는 바깥에 합쳐진다 - 안쪽이 끝난 뒤 바깥이 실패하면 안쪽에서 쓴 것도 사라진다", () => {
  const db = open(":memory:");
  db.exec("CREATE TABLE k (v INTEGER)");
  assert.throws(() =>
    tx(db, () => {
      run(db, "INSERT INTO k VALUES (1)");
      tx(db, () => run(db, "INSERT INTO k VALUES (2)"));
      assert.equal(db.isTransaction, true, "안쪽 tx 가 바깥 덩어리를 먼저 커밋했다");
      throw new Error("outer fails");
    }),
  );
  assert.equal(count(db, "k"), 0, "안쪽 tx 가 따로 커밋돼 바깥 실패 뒤에도 남았다");
});

test("tx: 안쪽에서 던진 예외가 바깥까지 오면 전체가 되돌려지고, 그 뒤 새 tx 는 정상으로 커밋된다", () => {
  const db = open(":memory:");
  db.exec("CREATE TABLE k (v INTEGER)");
  assert.throws(() =>
    tx(db, () => {
      run(db, "INSERT INTO k VALUES (1)");
      tx(db, () => {
        run(db, "INSERT INTO k VALUES (2)");
        throw new Error("inner fails");
      });
    }),
  );
  assert.equal(count(db, "k"), 0);
  // 깊이 기록이 0 으로 돌아왔어야 새 tx 가 BEGIN 부터 다시 연다(안 그러면 커밋 없이 끝난다).
  tx(db, () => run(db, "INSERT INTO k VALUES (3)"));
  assert.equal(db.isTransaction, false);
  assert.deepEqual(colOf(db, "SELECT v FROM k", "v"), [3]);
});

test("tx: DB 마다 깊이를 따로 센다 - 한 DB 의 tx 안에서 다른 DB 의 tx 는 따로 커밋된다", () => {
  const a = open(":memory:");
  const b = open(":memory:");
  a.exec("CREATE TABLE k (v INTEGER)");
  b.exec("CREATE TABLE k (v INTEGER)");
  assert.throws(() =>
    tx(a, () => {
      run(a, "INSERT INTO k VALUES (1)");
      tx(b, () => run(b, "INSERT INTO k VALUES (1)"));
      throw new Error("a fails");
    }),
  );
  assert.equal(count(a, "k"), 0);
  assert.equal(count(b, "k"), 1, "다른 DB 의 tx 가 a 의 덩어리에 섞였다");
});

test("tx + migrate: 바깥 tx 가 되돌려져 표가 사라졌으면, 다음 migrate 는 그 단계를 다시 적용해야 한다", () => {
  // 모듈의 첫 ensure*() 가 실패하는 tx 안에서 불리면 표 만들기도 함께 되돌려진다.
  // 그런데 "이 모듈은 끝났다" 기억이 남으면 이 연결에서는 다시는 표를 만들지 않아 이후 모든 조회가 "no such table" 로 죽는다.
  const db = open(":memory:");
  assert.throws(() =>
    tx(db, () => {
      migrate(db, "m", ["CREATE TABLE t (x INTEGER)"]);
      throw new Error("caller fails");
    }),
  );
  assert.deepEqual(stepsOf(db, "m"), [], "되돌려진 단계 기록이 남았다");
  migrate(db, "m", ["CREATE TABLE t (x INTEGER)"]);
  assert.equal(count(db, "t"), 0);
  assert.deepEqual(stepsOf(db, "m"), [1]);
});

test("openDb: 외래 키가 켜져 있다 - 없는 부모를 가리키는 행은 DB 가 막는다", () => {
  const db = open(":memory:");
  db.exec("CREATE TABLE parent (id TEXT PRIMARY KEY); CREATE TABLE child (pid TEXT REFERENCES parent(id))");
  assert.throws(() => run(db, "INSERT INTO child VALUES ('nope')"), /FOREIGN KEY/);
  assert.equal(count(db, "child"), 0);
});

test("openDb: 디스크 DB 는 ORBIT_HOME/orbit.db 를 WAL 로 연다(다른 프로세스와 동시에 읽고 쓴다)", () => {
  const h = home();
  const db = open(h);
  assert.equal(one<{ journal_mode: string }>(db, "PRAGMA journal_mode")?.journal_mode, "wal");
  assert.equal(Number(one<{ foreign_keys: number }>(db, "PRAGMA foreign_keys")?.foreign_keys), 1);
  db.close();
  const again = open(h);
  assert.equal(count(again, "schema_steps"), 0);
  again.close();
});

// 표 정의를 고치는 단계(tracker 5단계와 같은 꼴) — 안전 모드(defensive, Node 24 기본)가 켜진 연결에서도 돌아야 한다(ORB-130).
const CHECK_A = "CREATE TABLE k (v TEXT CHECK (v IN ('a')));";
const WIDEN = `PRAGMA writable_schema = ON;
  UPDATE sqlite_schema SET sql = replace(sql, 'v IN (''a'')', 'v IN (''a'',''b'')') WHERE type = 'table' AND name = 'k';
  PRAGMA writable_schema = RESET;`;
// 안전 모드가 켜져 있으면 표 정의 쓰기가 "may not be modified" 로 막힌다.
const schemaWriteBlocked = (db: Db): boolean => {
  try {
    db.exec("PRAGMA writable_schema = ON; UPDATE sqlite_schema SET sql = sql WHERE name = 'k'; PRAGMA writable_schema = RESET;");
    return false;
  } catch (e) {
    if (/may not be modified/.test(String(e))) return true;
    throw e;
  }
};

test("migrate: 안전 모드로 연 DB 에서도 writable_schema 단계가 돌고, 끝나면 안전 모드가 다시 켜진다", () => {
  const db = open(":memory:");
  const guarded = db.enableDefensive !== undefined;
  assert.equal(schemaWriteBlocked(db), guarded, "openDb 가 고를 수 있는 Node 에서 안전 모드를 켜지 않았다");
  migrate(db, "m", [CHECK_A, WIDEN]);
  run(db, "INSERT INTO k VALUES ('b')");
  assert.deepEqual(stepsOf(db, "m"), [1, 2]);
  assert.equal(one<{ integrity_check: string }>(db, "PRAGMA integrity_check")?.integrity_check, "ok");
  assert.equal(schemaWriteBlocked(db), guarded, "단계가 끝난 뒤 안전 모드가 돌아오지 않았다");
});

test("migrate: writable_schema 단계가 실패해도 안전 모드는 다시 켜지고 단계 기록은 남지 않는다", () => {
  const db = open(":memory:");
  assert.throws(() => migrate(db, "m", [CHECK_A, `${WIDEN} SELECT * FROM nope;`]), /no such table/);
  assert.deepEqual(stepsOf(db, "m"), []);
  assert.equal(schemaWriteBlocked(db), db.enableDefensive !== undefined, "실패한 단계 뒤 안전 모드가 꺼진 채 남았다");
});

test("jsonCol: 깨진 JSON·글이 아닌 값은 기본값으로 읽는다(칸 하나가 화면 전체를 죽이지 않게)", () => {
  assert.deepEqual(jsonCol('["a"]', []), ["a"]);
  assert.deepEqual(jsonCol("{broken", ["fb"]), ["fb"]);
  assert.deepEqual(jsonCol(null, ["fb"]), ["fb"]);
  assert.deepEqual(jsonCol(42, ["fb"]), ["fb"]);
  assert.deepEqual(jsonCol(undefined, { a: 1 }), { a: 1 });
});
