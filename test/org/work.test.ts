// 일감(org/work) — 전이 표(사람은 in_progress 로 못 감, done 은 검토 대기에서만), 원자적 체크아웃(todo 에서만, 두 번째는 null),
// finishCheckout 은 쥔 run 만, 위임 깊이 3, DB CHECK(in_progress ⇔ checkout_run_id)는 SQL 로 바로 고쳐도 우회되지 않는다.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { type App } from "../../src/core/app.ts";
import { makeApp } from "../helpers/app.ts";
import { type Db, inTx, one, openDb, run } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { createAgent } from "../../src/org/agents.ts";
import { createProject } from "../../src/org/projects.ts";
import { ensureOrg } from "../../src/org/schema.ts";
import { MAX_DELEGATION_DEPTH, TRANSITIONS, type WorkStatus, checkoutWork, createWork, finishCheckout, getWork, listWork, transitionWork, updateWork } from "../../src/org/work.ts";
import { mintLoginToken } from "../../src/web/auth.ts";
import { actionsOf, orgApp, throwsCode } from "./helpers.ts";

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

const STATUSES = Object.keys(TRANSITIONS) as WorkStatus[];
const RUN_A = "run-a-00000001";
const RUN_B = "run-b-00000002";

function setup(app: App = orgApp()): { app: App; P: string; Q: string; agent: string; agent2: string } {
  const P = createProject(app, { name: "P" }, "x").id;
  const Q = createProject(app, { name: "Q" }, "x").id;
  const agent = createAgent(app, { name: "builder-a", role: "builder", projectId: P }, "x").id;
  const agent2 = createAgent(app, { name: "builder-b", role: "builder", projectId: P }, "x").id;
  return { app, P, Q, agent, agent2 };
}

/** 일감을 원하는 상태로 데려간다(정해진 길로만). */
function bring(app: App, id: string, to: WorkStatus, agent: string): void {
  const paths: Record<WorkStatus, () => void> = {
    todo: () => undefined,
    backlog: () => transitionWork(app, id, "backlog", "x"),
    blocked: () => transitionWork(app, id, "blocked", "x"),
    cancelled: () => transitionWork(app, id, "cancelled", "x"),
    in_progress: () => assert.ok(checkoutWork(app, id, RUN_A, agent)),
    in_review: () => {
      assert.ok(checkoutWork(app, id, RUN_A, agent));
      finishCheckout(app, id, RUN_A, "in_review", "x");
    },
    done: () => {
      assert.ok(checkoutWork(app, id, RUN_A, agent));
      finishCheckout(app, id, RUN_A, "in_review", "x");
      transitionWork(app, id, "done", "x");
    },
  };
  paths[to]();
  assert.equal(getWork(app, id).status, to);
}

// ── 전이 표 ───────────────────────────────────────────

test("TRANSITIONS: 어떤 상태에서도 사람이 고르는 길로 in_progress 에 들어가지 못하고, in_progress 에서 나가는 길도 없다", () => {
  for (const s of STATUSES) assert.equal(TRANSITIONS[s].includes("in_progress"), false, `${s} → in_progress 가 열려 있다`);
  assert.deepEqual(TRANSITIONS.in_progress, []);
});

test("TRANSITIONS: 완료(done)는 검토 대기(in_review)에서만, 검토 대기는 체크아웃을 끝내야만 들어간다", () => {
  for (const s of STATUSES) {
    if (s !== "in_review") assert.equal(TRANSITIONS[s].includes("done"), false, `${s} → done 이 열려 있다`);
    assert.equal(TRANSITIONS[s].includes("in_review"), false, `${s} → in_review 가 열려 있다`);
  }
});

test("reject: 모든 상태에서 transitionWork(→ in_progress)는 CONFLICT 이고 체크아웃 없이 진행 중이 되지 않는다", () => {
  const { app, P, agent } = setup();
  for (const s of STATUSES.filter((x) => x !== "in_progress")) {
    const w = createWork(app, { projectId: P, title: `from-${s}` }, "x");
    bring(app, w.id, s, agent);
    throwsCode(() => transitionWork(app, w.id, "in_progress", "person:alice"), "CONFLICT", `${s} → in_progress`);
    const now = getWork(app, w.id);
    assert.equal(now.status, s);
    assert.equal(now.checkoutRunId, null);
  }
});

test("reject: 사람이 todo·blocked·backlog 에서 바로 done 으로 못 간다(검토 대기를 건너뛰지 못한다)", () => {
  const { app, P, agent } = setup();
  for (const s of ["todo", "blocked", "backlog"] as const) {
    const w = createWork(app, { projectId: P, title: s }, "x");
    bring(app, w.id, s, agent);
    throwsCode(() => transitionWork(app, w.id, "done", "x"), "CONFLICT", `${s} → done`);
  }
});

test("reject: 진행 중(in_progress) 이슈는 transitionWork 로 todo·done·cancelled 어디로도 빼낼 수 없다", () => {
  const { app, P, agent } = setup();
  const w = createWork(app, { projectId: P, title: "w" }, "x");
  bring(app, w.id, "in_progress", agent);
  for (const to of ["todo", "done", "cancelled", "blocked", "backlog", "in_review"]) throwsCode(() => transitionWork(app, w.id, to, "x"), "CONFLICT", `in_progress → ${to}`);
  assert.equal(getWork(app, w.id).checkoutRunId, RUN_A);
});

test("reject: 새 이슈는 backlog·todo 로만 시작한다 - in_progress·done 으로 만들 수 없다", () => {
  const { app, P } = setup();
  for (const status of ["in_progress", "done", "in_review", "blocked", "nope"]) throwsCode(() => createWork(app, { projectId: P, title: "w", status }, "x"), "BAD_INPUT", status);
  assert.equal(createWork(app, { projectId: P, title: "w", status: "backlog" }, "x").status, "backlog");
});

test("transitionWork: 전이 표 안의 길은 된다 - 완료는 해결 시각을 찍고, 다시 열면 지운다", () => {
  const { app, P, agent } = setup();
  const w = createWork(app, { projectId: P, title: "w" }, "x");
  bring(app, w.id, "done", agent);
  assert.ok(getWork(app, w.id).resolvedAt !== null);
  const reopened = transitionWork(app, w.id, "todo", "x");
  assert.equal(reopened.resolvedAt, null);
  throwsCode(() => transitionWork(app, w.id, "finished", "x"), "BAD_INPUT", "없는 상태");
});

test("transitionWork: 취소도 해결 시각을 찍는다(완료·취소면 해결 시각) - 다시 backlog 로 살리면 지운다", () => {
  const { app, P } = setup();
  const w = createWork(app, { projectId: P, title: "w" }, "x");
  const c = transitionWork(app, w.id, "cancelled", "x");
  assert.equal(c.status, "cancelled");
  assert.ok(c.resolvedAt !== null, "취소했는데 해결 시각(resolvedAt)이 비어 있다");
  assert.equal(transitionWork(app, w.id, "backlog", "x").resolvedAt, null);
});

// ── 체크아웃 ─────────────────────────────────────────

test("checkoutWork: todo 이고 아무도 안 집었을 때만 - 두 번째 체크아웃은 null 이고 첫 run 이 그대로 쥔다", () => {
  const { app, P, agent, agent2 } = setup();
  const w = createWork(app, { projectId: P, title: "w" }, "x");
  const got = checkoutWork(app, w.id, RUN_A, agent);
  assert.ok(got !== null);
  assert.equal(got.status, "in_progress");
  assert.equal(got.checkoutRunId, RUN_A);
  assert.equal(got.assigneeAgentId, agent, "담당이 없으면 집은 에이전트가 담당이 된다");
  assert.ok(got.respondedAt !== null);
  assert.equal(checkoutWork(app, w.id, RUN_B, agent2), null);
  assert.equal(checkoutWork(app, w.id, RUN_A, agent), null, "같은 run 이 두 번 집어도 null");
  const now = getWork(app, w.id);
  assert.equal(now.checkoutRunId, RUN_A);
  assert.equal(now.version, got.version);
});

test("reject: checkoutWork 는 todo 가 아닌 이슈(backlog·blocked·in_review·done·cancelled)·없는 이슈에 null", () => {
  const { app, P, agent } = setup();
  for (const s of ["backlog", "blocked", "in_review", "done", "cancelled"] as const) {
    const w = createWork(app, { projectId: P, title: s }, "x");
    bring(app, w.id, s, agent);
    assert.equal(checkoutWork(app, w.id, RUN_B, agent), null, `${s} 를 집었다`);
    assert.equal(getWork(app, w.id).status, s);
  }
  assert.equal(checkoutWork(app, "work-zz-00000000", RUN_B, agent), null);
});

test("checkoutWork: 이미 담당이 정해진 이슈는 담당을 바꾸지 않는다", () => {
  const { app, P, agent, agent2 } = setup();
  const w = createWork(app, { projectId: P, title: "w", assigneeAgentId: agent2 }, "x");
  const got = checkoutWork(app, w.id, RUN_A, agent2);
  assert.equal(got?.assigneeAgentId, agent2);
  const w2 = createWork(app, { projectId: P, title: "w2", assigneeAgentId: agent }, "x");
  assert.equal(checkoutWork(app, w2.id, RUN_B, agent)?.assigneeAgentId, agent);
});

test("checkoutWork 경합: 같은 디스크 DB 를 연 두 실행(연결)이 같은 이슈를 집으면 하나만 성공한다", () => {
  const home = mkdtempSync(join(tmpdir(), "orbit-org-work-"));
  homes.push(home);
  const dbA = openDb(home);
  const dbB = openDb(home);
  opened.push(dbA, dbB);
  const appA = orgApp({ db: dbA });
  const { P, agent, agent2 } = setup(appA);
  const appB = makeApp({ home, db: dbB });
  ensureOrg(appB);
  const w = createWork(appA, { projectId: P, title: "w" }, "x");
  const a = checkoutWork(appA, w.id, RUN_A, agent);
  const b = checkoutWork(appB, w.id, RUN_B, agent2);
  assert.ok(a !== null);
  assert.equal(b, null, "두 번째 실행도 같은 이슈를 집었다");
  assert.equal(getWork(appB, w.id).checkoutRunId, RUN_A);
  dbA.close();
  dbB.close();
});

test("reject: finishCheckout 은 쥔 run 만 - 다른 run 은 CONFLICT 이고 이슈는 그대로 진행 중", () => {
  const { app, P, agent } = setup();
  const w = createWork(app, { projectId: P, title: "w" }, "x");
  bring(app, w.id, "in_progress", agent);
  throwsCode(() => finishCheckout(app, w.id, RUN_B, "in_review", "x"), "CONFLICT", "다른 run");
  const still = getWork(app, w.id);
  assert.equal(still.status, "in_progress");
  assert.equal(still.checkoutRunId, RUN_A);
  const done = finishCheckout(app, w.id, RUN_A, "blocked", "x");
  assert.equal(done.status, "blocked");
  assert.equal(done.checkoutRunId, null);
  throwsCode(() => finishCheckout(app, w.id, RUN_A, "in_review", "x"), "CONFLICT", "이미 내려놓은 뒤 두 번째 finish");
  assert.equal(getWork(app, w.id).status, "blocked");
});

test("reject: 체크아웃한 적 없는 이슈는 finishCheckout 할 수 없다(아무 run 이름으로도)", () => {
  const { app, P } = setup();
  const w = createWork(app, { projectId: P, title: "w" }, "x");
  throwsCode(() => finishCheckout(app, w.id, RUN_A, "in_review", "x"), "CONFLICT");
  assert.equal(getWork(app, w.id).status, "todo");
});

// ── 위임 깊이 ─────────────────────────────────────────

test("createWork: 이슈 나누기는 3단계까지 - 4단계째는 CONFLICT 이고 남지 않는다", () => {
  const { app, P } = setup();
  assert.equal(MAX_DELEGATION_DEPTH, 3);
  const w1 = createWork(app, { projectId: P, title: "1" }, "x");
  const w2 = createWork(app, { projectId: P, title: "2", parentId: w1.id }, "x");
  const w3 = createWork(app, { projectId: P, title: "3", parentId: w2.id }, "x");
  assert.equal(w3.parentId, w2.id);
  throwsCode(() => createWork(app, { projectId: P, title: "4", parentId: w3.id }, "x"), "CONFLICT", "4단계");
  assert.equal(listWork(app, { projectId: P }).length, 3);
  assert.equal(createWork(app, { projectId: P, title: "2'", parentId: w1.id }, "x").parentId, w1.id, "형제는 된다");
});

test("reject: 상위 이슈는 같은 프로젝트여야 하고(BAD_INPUT), 없는 상위·프로젝트·목표·담당은 NOT_FOUND", () => {
  const { app, P, Q } = setup();
  const inQ = createWork(app, { projectId: Q, title: "q" }, "x");
  throwsCode(() => createWork(app, { projectId: P, title: "p", parentId: inQ.id }, "x"), "BAD_INPUT", "다른 프로젝트 상위");
  throwsCode(() => createWork(app, { projectId: P, title: "p", parentId: "work-zz-00000000" }, "x"), "NOT_FOUND", "없는 상위");
  throwsCode(() => createWork(app, { projectId: "prj-zz-00000000", title: "p" }, "x"), "NOT_FOUND", "없는 프로젝트");
  throwsCode(() => createWork(app, { projectId: P, title: "p", goalId: "goal-zz-00000000" }, "x"), "NOT_FOUND", "없는 목표");
  throwsCode(() => createWork(app, { projectId: P, title: "p", assigneeAgentId: "agt-zz-00000000" }, "x"), "NOT_FOUND", "없는 담당");
  assert.equal(listWork(app, { projectId: P }).length, 0);
});

test("reject: 같은 외부 이슈(프로젝트·출처·참조)을 두 번 가져오지 않는다", () => {
  const { app, P, Q } = setup();
  createWork(app, { projectId: P, title: "issue 1", source: "gitlab", externalRef: "group/repo#1" }, "x");
  throwsCode(() => createWork(app, { projectId: P, title: "again", source: "gitlab", externalRef: "group/repo#1" }, "x"), "CONFLICT");
  assert.equal(createWork(app, { projectId: Q, title: "다른 프로젝트", source: "gitlab", externalRef: "group/repo#1" }, "x").projectId, Q);
  assert.equal(createWork(app, { projectId: P, title: "다른 출처", source: "github", externalRef: "group/repo#1" }, "x").source, "github");
});

// ── DB CHECK ──────────────────────────────────────────

test("reject: SQL 로 바로 고쳐도 in_progress ⇔ checkout_run_id 규칙(DB CHECK)은 우회되지 않는다", () => {
  const { app, P, agent } = setup();
  const w = createWork(app, { projectId: P, title: "w" }, "x");
  assert.throws(() => run(app.db, "UPDATE work_items SET status = 'in_progress' WHERE id = ?", w.id), /CHECK/, "run 없이 진행 중");
  assert.throws(() => run(app.db, "UPDATE work_items SET checkout_run_id = 'run-x' WHERE id = ?", w.id), /CHECK/, "todo 인데 run 이 쥠");
  const at = new Date().toISOString();
  assert.throws(
    () => run(app.db, "INSERT INTO work_items (id, project_id, title, status, created_at, updated_at) VALUES ('work-x-00000000', ?, 't', 'in_progress', ?, ?)", P, at, at),
    /CHECK/,
    "run 없는 진행 중 이슈 넣기",
  );
  bring(app, w.id, "in_progress", agent);
  assert.throws(() => run(app.db, "UPDATE work_items SET checkout_run_id = NULL WHERE id = ?", w.id), /CHECK/, "진행 중인데 run 지우기");
  assert.throws(() => run(app.db, "UPDATE work_items SET status = 'done' WHERE id = ?", w.id), /CHECK/, "run 을 쥔 채 완료");
  assert.throws(() => run(app.db, "UPDATE work_items SET status = 'shipped', checkout_run_id = NULL WHERE id = ?", w.id), /CHECK/, "없는 상태");
  const now = one<{ status: string; checkout_run_id: string }>(app.db, "SELECT status, checkout_run_id FROM work_items WHERE id = ?", w.id);
  assert.equal(now?.status, "in_progress");
  assert.equal(now?.checkout_run_id, RUN_A);
});

// ── version 맞춤 ──────────────────────────────────────

test("reject: updateWork 는 낡은 version 을 CONFLICT 로 막고 지금 version 을 알려 준다 - 체크아웃도 version 을 올린다", () => {
  const { app, P, agent } = setup();
  const w = createWork(app, { projectId: P, title: "처음" }, "x");
  const u = updateWork(app, w.id, w.version, { title: "화면 A", priority: "P1" }, "x");
  assert.equal(u.version, w.version + 1);
  throwsCode(() => updateWork(app, w.id, w.version, { title: "화면 B(낡음)" }, "x"), "CONFLICT");
  bring(app, w.id, "in_progress", agent);
  try {
    updateWork(app, w.id, u.version, { title: "체크아웃 전에 읽은 화면" }, "x");
    assert.fail("체크아웃 뒤 낡은 version 이 통과했다");
  } catch (e) {
    assert.ok(e instanceof OrbitError);
    assert.equal(e.code, "CONFLICT");
    assert.equal(e.detail.version, getWork(app, w.id).version);
  }
  assert.equal(getWork(app, w.id).title, "화면 A");
});

for (const mode of ["long run", "exact token", "concurrent edit"] as const) {
  test(`RVP13-8 updateWork redaction handles ${mode} without holding the write lock`, () => {
    const { app, P } = setup();
    const w = createWork(app, { projectId: P, title: "Issue" }, "test");
    const token = mintLoginToken(app, "test");
    const long = "x".repeat(9984) + token + "x".repeat(9984);
    const prepare = app.db.prepare;
    const lookups: boolean[] = [];
    app.db.prepare = function (sql) {
      if (sql.includes("SELECT token_hash FROM web_tokens")) {
        lookups.push(inTx(app.db));
        if (mode === "concurrent edit") {
          prepare.call(this, "UPDATE work_items SET title = 'Concurrent', version = version + 1 WHERE id = ?").run(w.id);
        }
      }
      return prepare.call(this, sql);
    };
    try {
      if (mode === "long run") {
        const updated = updateWork(app, w.id, w.version, { body: long }, "test");
        assert.deepEqual(lookups, []);
        assert.equal(updated.body === long, true);
      } else if (mode === "exact token") {
        const updated = updateWork(app, w.id, w.version, { body: `Standalone: (${token})` }, "test");
        assert.deepEqual(lookups, [false]);
        assert.equal(updated.body, "Standalone: (***)");
      } else {
        assert.throws(() => updateWork(app, w.id, w.version, { body: token }, "test"),
          (e) => e instanceof OrbitError && e.code === "CONFLICT" && e.detail.version === w.version + 1);
        assert.deepEqual(lookups, [false]);
        const current = getWork(app, w.id);
        assert.deepEqual([current.title, current.body, current.version], ["Concurrent", "", w.version + 1]);
      }
    } finally {
      app.db.prepare = prepare;
    }
  });
}

test("listWork: 우선순위 순(P1 먼저)으로, 상태·프로젝트로 거른다", () => {
  const { app, P, Q, agent } = setup();
  createWork(app, { projectId: P, title: "p3", priority: "P3" }, "x");
  const p1 = createWork(app, { projectId: P, title: "p1", priority: "P1" }, "x");
  createWork(app, { projectId: P, title: "p4", priority: "P4" }, "x");
  createWork(app, { projectId: Q, title: "q2", priority: "P2" }, "x");
  bring(app, p1.id, "blocked", agent);
  assert.deepEqual(
    listWork(app, { projectId: P }).map((w) => w.title),
    ["p1", "p3", "p4"],
  );
  assert.deepEqual(
    listWork(app, { status: "blocked" }).map((w) => w.title),
    ["p1"],
  );
  assert.deepEqual(
    listWork(app, { status: ["todo"] }).map((w) => w.title),
    ["q2", "p3", "p4"],
  );
  assert.equal(listWork(app, { limit: 1 }).length, 1);
});

function incidentWorld() {
  const app = orgApp();
  const p = createProject(app, { name: "모니터링" }, "test");
  const make = (kind: "incident" | "task", status: "todo" | "backlog" = "todo") => createWork(app, { projectId: p.id, title: `${kind} 이슈`, kind, status }, "observe");
  return { app, make };
}

test("ORB-184 사람이 todo 인 incident 를 done 으로 옮기면 해결 시각이 찍히고 감사에 남는다", () => {
  const { app, make } = incidentWorld();
  const w = make("incident");
  const done = transitionWork(app, w.id, "done", "person:psn-1");
  assert.equal(done.status, "done");
  assert.notEqual(done.resolvedAt, null);
  assert.ok(actionsOf(app, w.id).includes("work.transition"));
});

test("ORB-184 전이 표는 그대로다 - 예외는 표가 아니라 그 한 줄에만 있다", () => {
  assert.deepEqual(TRANSITIONS.todo, ["backlog", "blocked", "cancelled"]);
});

test("ORB-184 reject: 일반 이슈(task)은 사람이 불러도 todo→done 이 안 된다", () => {
  const { app, make } = incidentWorld();
  const w = make("task");
  throwsCode(() => transitionWork(app, w.id, "done", "person:psn-1"), "CONFLICT");
  assert.equal(getWork(app, w.id).status, "todo");
});

test("ORB-184 reject: 사람 아닌 행위자(observe·agent·cli·system)는 incident 를 끝내지 못한다", () => {
  const { app, make } = incidentWorld();
  const w = make("incident");
  for (const actor of ["observe", "agent:ag-1", "cli:me", "system"]) throwsCode(() => transitionWork(app, w.id, "done", actor), "CONFLICT", actor);
  assert.equal(getWork(app, w.id).status, "todo");
});

test("ORB-184 reject: incident 라도 todo 가 아니면 done 으로 바로 못 간다", () => {
  const { app, make } = incidentWorld();
  const backlog = make("incident", "backlog");
  throwsCode(() => transitionWork(app, backlog.id, "done", "person:psn-1"), "CONFLICT", "backlog");
  const blocked = make("incident");
  transitionWork(app, blocked.id, "blocked", "person:psn-1");
  throwsCode(() => transitionWork(app, blocked.id, "done", "person:psn-1"), "CONFLICT", "blocked");
});
