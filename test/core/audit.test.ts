// 감사 기록(core/audit) — 덧붙이기만 된다: 이미 쓴 줄을 고치거나 지우거나 덮어쓰는 SQL 은 DB 트리거가 막아야 한다.
import assert from "node:assert/strict";
import test from "node:test";
import { type App, makeApp } from "../../src/core/app.ts";
import { audit, ensureAudit, listAudit } from "../../src/core/audit.ts";
import { type Db, all, openDb, run, tx } from "../../src/core/db.ts";

const T0 = new Date("2026-10-13T09:00:00.000Z");

function fresh(): { app: App; db: Db } {
  const db = openDb(":memory:");
  const app = makeApp({ home: "(memory)", db, now: () => T0 });
  ensureAudit(app);
  return { app, db };
}

const rowsOf = (db: Db): Record<string, unknown>[] => all(db, "SELECT id, actor, action, subject, detail FROM audit ORDER BY id");

test("audit: 한 줄을 쓰면 시각·주체·행동·대상·내용이 그대로 남는다", () => {
  const { app } = fresh();
  audit(app, "person:alice", "project.create", "prj-1", { name: "p", n: 2 });
  const [e] = listAudit(app);
  assert.ok(e !== undefined);
  assert.equal(e.at, T0.toISOString());
  assert.equal(e.actor, "person:alice");
  assert.equal(e.action, "project.create");
  assert.equal(e.subject, "prj-1");
  assert.deepEqual(e.detail, { name: "p", n: 2 });
});

test("reject: 이미 쓴 감사 기록의 UPDATE 는 트리거가 막고 줄은 그대로다", () => {
  const { app, db } = fresh();
  audit(app, "a", "x.do", "s1");
  const before = rowsOf(db);
  assert.throws(() => run(db, "UPDATE audit SET actor = 'evil' WHERE id = 1"), /append-only/);
  assert.throws(() => run(db, "UPDATE audit SET detail = '{}'"), /append-only/);
  assert.deepEqual(rowsOf(db), before);
});

test("reject: 감사 기록의 DELETE 는 트리거가 막는다(한 줄도, 전부도)", () => {
  const { app, db } = fresh();
  audit(app, "a", "x.do", "s1");
  audit(app, "a", "x.do", "s2");
  assert.throws(() => run(db, "DELETE FROM audit WHERE id = 1"), /append-only/);
  assert.throws(() => run(db, "DELETE FROM audit"), /append-only/);
  assert.equal(rowsOf(db).length, 2);
});

test("reject: UPSERT(ON CONFLICT DO UPDATE)로 기존 줄을 고치는 길도 막힌다", () => {
  const { app, db } = fresh();
  audit(app, "a", "x.do", "s1");
  const before = rowsOf(db);
  assert.throws(
    () => run(db, "INSERT INTO audit (id, at, actor, action, subject, detail) VALUES (1, 'x', 'evil', 'forged', 's1', '{}') ON CONFLICT(id) DO UPDATE SET actor = 'evil'"),
    /append-only/,
  );
  assert.deepEqual(rowsOf(db), before);
});

test("reject: REPLACE(INSERT OR REPLACE)로 같은 id 를 덮어써 기존 기록을 바꿔치기하는 길도 막혀야 한다", () => {
  // SQLite 의 REPLACE 는 부딪힌 줄을 지우고 새로 넣는데, recursive_triggers 가 꺼져 있으면 DELETE 트리거가 돌지 않는다.
  const { app, db } = fresh();
  audit(app, "person:alice", "card.apply", "card-1", { answer: "reject" });
  const before = rowsOf(db);
  for (const sql of [
    "INSERT OR REPLACE INTO audit (id, at, actor, action, subject, detail) VALUES (1, 'x', 'evil', 'forged', 'card-1', '{\"answer\":\"approve\"}')",
    "REPLACE INTO audit (id, at, actor, action, subject, detail) VALUES (1, 'x', 'evil', 'forged', 'card-1', '{}')",
  ]) {
    try {
      run(db, sql);
    } catch {
      /* 막혔으면 좋다 */
    }
    assert.deepEqual(rowsOf(db), before, `덮어쓰기로 감사 기록이 바뀌었다: ${sql}`);
  }
});

test("listAudit: 새 기록이 먼저 오고, subject 로 거르고, 한도를 지킨다", () => {
  const { app } = fresh();
  for (let i = 1; i <= 5; i++) audit(app, "a", "x.do", i % 2 === 0 ? "even" : "odd", { i });
  assert.deepEqual(
    listAudit(app).map((e) => (e.detail as { i: number }).i),
    [5, 4, 3, 2, 1],
  );
  assert.deepEqual(
    listAudit(app, { subject: "even" }).map((e) => (e.detail as { i: number }).i),
    [4, 2],
  );
  assert.deepEqual(
    listAudit(app, { limit: 2 }).map((e) => (e.detail as { i: number }).i),
    [5, 4],
  );
  assert.deepEqual(listAudit(app, { subject: "none" }), []);
});

test("listAudit: 한도는 1~1000 으로 잘린다 - 0·음수는 1줄, 1000 넘게 달라도 1000줄", () => {
  const { app } = fresh();
  tx(app.db, () => {
    for (let i = 0; i < 1005; i++) audit(app, "a", "x.do", "bulk");
  });
  assert.equal(listAudit(app, { limit: 0 }).length, 1);
  assert.equal(listAudit(app, { limit: -5 }).length, 1);
  assert.equal(listAudit(app, { limit: 5000 }).length, 1000);
  assert.equal(listAudit(app).length, 100, "기본 한도는 100");
});

test("reject: subject 에 SQL 조각을 넣어도 값으로만 비교한다(다른 대상의 기록이 새지 않는다)", () => {
  const { app } = fresh();
  audit(app, "a", "x.do", "secret-subject");
  assert.deepEqual(listAudit(app, { subject: "x' OR '1'='1" }), []);
  assert.deepEqual(listAudit(app, { subject: "%" }), []);
});
