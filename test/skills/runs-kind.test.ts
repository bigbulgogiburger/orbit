// run 종류 skill-summary(ORB-30) - 1단계 표(옛 CHECK)만 있는 DB 도 2단계가 표를 새로 만들어 옮기고, 옛 run 은 그대로 남는다.
import assert from "node:assert/strict";
import test from "node:test";
import { makeApp } from "../../src/core/app.ts";
import { all, openDb, run } from "../../src/core/db.ts";
import { ensureRuns, getRun, startRun } from "../../src/org/runs.ts";
import { NO_HOME } from "../org/helpers.ts";

const OLD_STEP1 = `CREATE TABLE runs (
       id TEXT PRIMARY KEY, agent_id TEXT, project_id TEXT, work_item_id TEXT,
       kind TEXT NOT NULL CHECK (kind IN ('watch','delegate','routine','alert','manual')), brain TEXT,
       status TEXT NOT NULL CHECK (status IN ('running','succeeded','failed','cancelled','held')),
       outcome TEXT, summary TEXT NOT NULL DEFAULT '', error TEXT,
       lease_until TEXT, boot_id TEXT, pid INTEGER,
       usage TEXT, cost_usd REAL, cost_status TEXT NOT NULL DEFAULT 'none', session_key TEXT,
       refs TEXT NOT NULL DEFAULT '{}', log_path TEXT, started_at TEXT NOT NULL, ended_at TEXT);
     CREATE INDEX runs_project ON runs(project_id, started_at);
     CREATE INDEX runs_status ON runs(status);`;

test("옛 runs 표(1단계만)도 skill-summary 를 받게 고쳐지고 옛 run·색인은 그대로", () => {
  const db = openDb(":memory:");
  try {
    db.exec(OLD_STEP1);
    run(db, "INSERT INTO schema_steps (module, step, at) VALUES ('runs', 1, 't')");
    run(db, "INSERT INTO runs (id, kind, status, summary, refs, started_at) VALUES ('run-old-00000000', 'delegate', 'succeeded', '옛 run', '{\"receiptIds\":[\"r1\"]}', '2026-10-01T00:00:00.000Z')");
    assert.throws(() => run(db, "INSERT INTO runs (id, kind, status, started_at) VALUES ('x', 'skill-summary', 'running', 't')"), /CHECK/);
    const app = makeApp({ home: NO_HOME, db });
    ensureRuns(app);
    const old = getRun(app, "run-old-00000000");
    assert.equal(old.summary, "옛 run");
    assert.deepEqual(old.refs.receiptIds, ["r1"]);
    const s = startRun(app, { kind: "skill-summary", brain: "fake" });
    assert.equal(getRun(app, s.id).kind, "skill-summary");
    const idx = all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'runs'").map((r) => r.name);
    assert.ok(idx.includes("runs_project") && idx.includes("runs_status"), `색인: ${idx.join(",")}`);
    const workIndex = all<{ name: string }>(db, "PRAGMA index_info('runs_work_kind_started')").map((r) => r.name);
    assert.deepEqual(workIndex, ["work_item_id", "kind", "started_at"]);
    assert.throws(() => run(db, "INSERT INTO runs (id, kind, status, started_at) VALUES ('y', 'bogus', 'running', 't')"), /CHECK/, "reject: 모르는 종류는 여전히 막힌다");
  } finally {
    db.close();
  }
});

test("reject: 2단계를 review 없이 이미 마친 runs 표(레인 빌드)도 3단계가 review 를 받게 고친다 - 옛 run 은 그대로(Codex r2)", () => {
  const db = openDb(":memory:");
  try {
    db.exec(OLD_STEP1.replace("'alert','manual')", "'alert','manual','skill-summary')"));
    run(db, "INSERT INTO schema_steps (module, step, at) VALUES ('runs', 1, 't'), ('runs', 2, 't')");
    run(db, "INSERT INTO runs (id, kind, status, summary, refs, started_at) VALUES ('run-old-00000001', 'skill-summary', 'succeeded', '옛 요약', '{}', '2026-10-01T00:00:00.000Z')");
    assert.throws(() => run(db, "INSERT INTO runs (id, kind, status, started_at) VALUES ('x', 'review', 'running', 't')"), /CHECK/);
    const app = makeApp({ home: NO_HOME, db });
    ensureRuns(app);
    assert.equal(getRun(app, "run-old-00000001").summary, "옛 요약");
    const s = startRun(app, { kind: "review" });
    assert.equal(getRun(app, s.id).kind, "review", "2단계를 마친 DB 가 review run 을 받지 못한다");
  } finally {
    db.close();
  }
});

test("ORB-133: 3단계를 마친 runs 표도 skill-build/test/grade를 받고 옛 run·색인·안전 모드를 보존", () => {
  const db = openDb(":memory:");
  try {
    db.exec(OLD_STEP1.replace("'alert','manual')", "'alert','manual','skill-summary','review')"));
    run(db, "INSERT INTO schema_steps (module, step, at) VALUES ('runs', 1, 't'), ('runs', 2, 't'), ('runs', 3, 't')");
    run(db, "INSERT INTO runs (id, kind, status, summary, refs, started_at) VALUES ('run-old-00000002', 'review', 'succeeded', '보존할 리뷰', '{\"tree\":\"old-tree\"}', 't')");
    assert.throws(() => run(db, "INSERT INTO runs (id, kind, status, started_at) VALUES ('bad', 'skill-build', 'running', 't')"), /CHECK/);
    const app = makeApp({ home: NO_HOME, db }); ensureRuns(app);
    for (const kind of ["skill-build", "skill-test", "skill-grade"] as const) assert.equal(startRun(app, { kind }).kind, kind);
    assert.equal(getRun(app, "run-old-00000002").summary, "보존할 리뷰");
    assert.equal(getRun(app, "run-old-00000002").refs.tree, "old-tree");
    assert.ok(all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'runs'").some((r) => r.name === "runs_project"));
    assert.throws(() => run(db, "INSERT INTO runs (id, kind, status, started_at) VALUES ('bad2', 'unknown-build', 'running', 't')"), /CHECK/);
  } finally { db.close(); }
});
