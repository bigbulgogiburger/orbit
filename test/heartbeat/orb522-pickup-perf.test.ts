import assert from "node:assert/strict";
import test, { after } from "node:test";
import { audit } from "../../src/core/audit.ts";
import { heartbeatOverview } from "../../src/heartbeat/index.ts";
import { pickupStatus } from "../../src/heartbeat/pickup-scope.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { getWork } from "../../src/org/work.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(cleanup);

function pickupFixture() {
  const app = memApp();
  const owner = addPerson(app, { name: "시험 주인" }, "test");
  const project = createProject(app, { name: "하트비트 조회 시험" }, "test");
  const lead = createAgent(app, { name: "lead", role: "lead", projectId: project.id, autoPickup: true }, "test");
  const at = app.now().toISOString();
  app.db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1000)
    INSERT INTO work_items (id, project_id, title, created_at, updated_at)
    SELECT 'todo-'||i, ?, '이슈 '||i, ?, ? FROM n`).run(project.id, at, at);
  app.db.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
    INSERT INTO runs (id, project_id, work_item_id, kind, status, started_at)
    SELECT 'run-'||i, ?, 'historical-'||i, 'delegate', 'succeeded', ? FROM n`).run(project.id, at);
  return { app, owner, project, lead };
}

test("ORB-521-fix1: 할 일 1,000건과 위임 이력 10,000건을 묶어서 조회해요", () => {
  const { app, owner, project } = pickupFixture();
  app.db.exec(`UPDATE runs SET
    work_item_id = CASE WHEN id = 'run-1' THEN 'todo-1' ELSE 'todo-2' END,
    status = CASE WHEN id = 'run-3' THEN 'succeeded' ELSE 'cancelled' END
    WHERE id IN ('run-1', 'run-2', 'run-3')`);
  for (const runId of ["run-1", "run-2"]) audit(app, `person:${owner.id}`, "delegate.cancel", runId);

  const queries: string[] = [];
  const prepare = app.db.prepare;
  app.db.prepare = function (this: typeof app.db, sql: string) {
    if (/\bFROM\s+(?:runs|audit)\b/i.test(sql)) queries.push(sql);
    return prepare.call(this, sql);
  };
  try {
    const overview = heartbeatOverview(app);
    assert.deepEqual(overview.projects.find((row) => row.id === project.id)?.stoppedPickup, {
      count: 1, first: { id: "todo-1", title: "이슈 1" },
    });
    assert.equal(queries.length, 2, "현재 실행 조회 1회와 프로젝트 단위 실행·감사 조회 1회");
  } finally {
    app.db.prepare = prepare;
  }
});

test("ORB-521-fix2: 마지막 할 일의 자동 집기 상태 조회는 이슈별 위임 색인을 사용해요", (t) => {
  const { app, project, lead } = pickupFixture();
  const work = getWork(app, "todo-1000");
  const queries = new Set<string>();
  const prepare = app.db.prepare;
  app.db.prepare = function (this: typeof app.db, sql: string) {
    if (/SELECT id, status FROM runs\b/i.test(sql)) queries.add(sql);
    return prepare.call(this, sql);
  };
  const start = performance.now();
  let status: ReturnType<typeof pickupStatus>;
  try {
    status = pickupStatus(app, work);
  } finally {
    app.db.prepare = prepare;
  }
  t.diagnostic(`pickupStatus: ${Math.round(performance.now() - start)}ms`);
  assert.deepEqual(status, { by: lead.id, why: null, after: { id: "todo-1", title: "이슈 1", ahead: 999 } });
  const [lookup] = queries;
  assert.equal(queries.size, 1);
  assert.ok(lookup);
  const plan = app.db.prepare(`EXPLAIN QUERY PLAN ${lookup}`).all(project.id, work.id)
    .map((row) => String(row.detail)).join("\n");
  t.diagnostic(plan);
  assert.match(plan, /SEARCH runs USING INDEX runs_work_kind_started \(work_item_id=\? AND kind=\?\)/i);
});
