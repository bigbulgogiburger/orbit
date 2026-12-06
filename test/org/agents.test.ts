// 담당 에이전트·조직도(org/agents) - 프로젝트당 lead 하나(두 번째는 CONFLICT, DB 색인도 막음), lead 는 프로젝트 필수, 이름 규칙,
// 보고 라인 순환 거절, version 맞춤(낡은 version 거절), 멈춤 사유 집합(hold/release)과 canWork, 조직도 트리.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { makeApp } from "../helpers/app.ts";
import { openDb, run } from "../../src/core/db.ts";
import { ensureOrg } from "../../src/org/schema.ts";
import { type Agent, canWork, createAgent, getAgent, holdAgent, leadOf, listAgents, orgChart, releaseAgent, setAgentStatus, updateAgent } from "../../src/org/agents.ts";
import { createProject, getProject } from "../../src/org/projects.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { actionsOf, orgApp, throwsCode } from "./helpers.ts";

const setup = () => {
  const app = orgApp();
  const P = createProject(app, { name: "P" }, "x").id;
  const Q = createProject(app, { name: "Q" }, "x").id;
  return { app, P, Q };
};

// ── lead ───────────────────────────────────────────────

test("createAgent: 역할을 안 주면 lead 이고, lead 는 프로젝트가 있어야 한다", () => {
  const { app, P } = setup();
  throwsCode(() => createAgent(app, { name: "nolead" }, "x"), "BAD_INPUT", "프로젝트 없는 기본(lead)");
  throwsCode(() => createAgent(app, { name: "nolead", role: "lead", projectId: null }, "x"), "BAD_INPUT", "projectId null");
  const lead = createAgent(app, { name: "lead-p", projectId: P }, "x");
  assert.equal(lead.role, "lead");
  assert.equal(leadOf(app, P)?.id, lead.id);
  assert.equal(createAgent(app, { name: "floater", role: "builder" }, "x").projectId, null, "lead 가 아니면 프로젝트 없이도 된다");
});

test("reject: 한 프로젝트의 두 번째 lead 는 CONFLICT - 멈춘(paused) lead 도 자리를 차지한다", () => {
  const { app, P, Q } = setup();
  const first = createAgent(app, { name: "lead-a", projectId: P }, "x");
  throwsCode(() => createAgent(app, { name: "lead-b", projectId: P }, "x"), "CONFLICT", "두 번째 lead");
  setAgentStatus(app, first.id, "paused", "x");
  throwsCode(() => createAgent(app, { name: "lead-b", projectId: P }, "x"), "CONFLICT", "paused lead 가 있는데 새 lead");
  assert.equal(createAgent(app, { name: "lead-q", projectId: Q }, "x").projectId, Q, "다른 프로젝트 lead 는 된다");
  assert.equal(createAgent(app, { name: "builder-p", role: "builder", projectId: P }, "x").role, "builder", "lead 가 아닌 역할은 여럿 된다");
  assert.equal(listAgents(app, { projectId: P }).filter((a) => a.role === "lead").length, 1);
});

test("lead 가 은퇴하면 그 자리에 새 lead 를 둘 수 있다", () => {
  const { app, P } = setup();
  const old = createAgent(app, { name: "lead-old", projectId: P }, "x");
  setAgentStatus(app, old.id, "retired", "x");
  const neo = createAgent(app, { name: "lead-new", projectId: P }, "x");
  assert.equal(leadOf(app, P)?.id, neo.id);
});

test("reject: 함수를 거치지 않고 DB 에 두 번째 lead 를 바로 넣어도 고유 색인이 막는다", () => {
  const { app, P } = setup();
  createAgent(app, { name: "lead-a", projectId: P }, "x");
  const at = new Date().toISOString();
  assert.throws(
    () => run(app.db, "INSERT INTO agents (id, name, role, project_id, created_at, updated_at) VALUES ('agt-x-00000000', 'sneaky', 'lead', ?, ?, ?)", P, at, at),
    /UNIQUE/,
  );
  // 이미 있는 builder 를 lead 로 바꾸는 우회도 막힌다.
  createAgent(app, { name: "builder-p", role: "builder", projectId: P }, "x");
  assert.throws(() => run(app.db, "UPDATE agents SET role = 'lead' WHERE name = 'builder-p'"), /UNIQUE/);
  assert.equal(listAgents(app, { projectId: P }).filter((a) => a.role === "lead").length, 1);
});

test("reject: 없는 프로젝트(NOT_FOUND)·모양이 틀린 프로젝트 id(BAD_INPUT)의 lead 는 만들지 않는다", () => {
  const { app } = setup();
  throwsCode(() => createAgent(app, { name: "lead-x", projectId: "prj-zz-00000000" }, "x"), "NOT_FOUND");
  throwsCode(() => createAgent(app, { name: "lead-x", projectId: "P" }, "x"), "BAD_INPUT");
  assert.equal(listAgents(app).length, 0);
});

// ── 이름·입력 규칙 ────────────────────────────────────

test("reject: 에이전트 이름은 영어 소문자로 시작하는 소문자·숫자·- 2~40자 - 그 밖은 막는다", () => {
  const { app } = setup();
  const bad = ["a", "Ab", "AB", "1ab", "-ab", "a_b", "a b", "a.b", "a/b", "에이전트", "a".repeat(41), "", "a\u0000b", "a\tb"];
  for (const name of bad) throwsCode(() => createAgent(app, { name, role: "builder" }, "x"), "BAD_INPUT", JSON.stringify(name));
  assert.equal(listAgents(app).length, 0);
  for (const name of ["ab", "a-1", "z9", `a${"b".repeat(39)}`]) assert.equal(createAgent(app, { name, role: "builder" }, "x").name, name);
});

test("reject: 같은 이름의 에이전트는 CONFLICT(은퇴한 이름도 다시 못 쓴다)", () => {
  const { app } = setup();
  const a = createAgent(app, { name: "dup", role: "builder" }, "x");
  throwsCode(() => createAgent(app, { name: "dup", role: "qa" }, "x"), "CONFLICT");
  setAgentStatus(app, a.id, "retired", "x");
  throwsCode(() => createAgent(app, { name: "dup", role: "qa" }, "x"), "CONFLICT", "은퇴한 이름");
});

test("reject: 모델 이름 모양·깨우는 간격(10~86400초)·없는 역할을 막는다", () => {
  const { app } = setup();
  throwsCode(() => createAgent(app, { name: "b1", role: "builder", brain: "Codex" }, "x"), "BAD_INPUT", "대문자 모델");
  throwsCode(() => createAgent(app, { name: "b1", role: "builder", brain: "../bin/sh" }, "x"), "BAD_INPUT", "경로 모델");
  throwsCode(() => createAgent(app, { name: "b1", role: "builder", heartbeatSec: 9 }, "x"), "BAD_INPUT", "9초");
  throwsCode(() => createAgent(app, { name: "b1", role: "builder", heartbeatSec: 86_401 }, "x"), "BAD_INPUT", "86401초");
  throwsCode(() => createAgent(app, { name: "b1", role: "boss" }, "x"), "BAD_INPUT", "없는 역할");
  assert.equal(createAgent(app, { name: "b1", role: "builder", heartbeatSec: 10 }, "x").heartbeatSec, 10);
  assert.equal(createAgent(app, { name: "b2", role: "builder", heartbeatSec: "86400" }, "x").heartbeatSec, 86_400);
});

// ── 보고 라인 ─────────────────────────────────────────

test("reject: 보고 라인 순환 - 자기 자신, 두 단계, 세 단계 고리를 막고 아무것도 바뀌지 않는다", () => {
  const { app, P } = setup();
  const a = createAgent(app, { name: "a-lead", projectId: P }, "x");
  const b = createAgent(app, { name: "b-builder", role: "builder", projectId: P, reportsTo: a.id }, "x");
  const c = createAgent(app, { name: "c-qa", role: "qa", projectId: P, reportsTo: b.id }, "x");
  throwsCode(() => updateAgent(app, a.id, a.version, { reportsTo: a.id }, "x"), "CONFLICT", "자기 자신");
  throwsCode(() => updateAgent(app, a.id, a.version, { reportsTo: b.id }, "x"), "CONFLICT", "a→b→a");
  throwsCode(() => updateAgent(app, a.id, a.version, { reportsTo: c.id }, "x"), "CONFLICT", "a→c→b→a");
  const now = getAgent(app, a.id);
  assert.equal(now.reportsTo, null);
  assert.equal(now.version, a.version, "거절된 고치기가 version 을 올렸다");
  // 고리가 아닌 바꾸기는 된다.
  assert.equal(updateAgent(app, c.id, c.version, { reportsTo: a.id }, "x").reportsTo, a.id);
});

test("reject: 보고 사슬이 100단계를 넘어 순환을 끝까지 확인할 수 없으면 통과가 아니라 거절한다", () => {
  const { app, P } = setup();
  const first = createAgent(app, { name: "a-000", projectId: P }, "x");
  let prev = first;
  let made = 1;
  // 사슬을 계속 늘리면 어느 깊이에서 "너무 길다"로 막혀야 한다 - 끝까지 확인할 수 없는 사슬은 만들지 않는다.
  for (let i = 1; i <= 110; i++) {
    try {
      prev = createAgent(app, { name: `a-${String(i).padStart(3, "0")}`, role: "builder", projectId: P, reportsTo: prev.id }, "x");
      made++;
    } catch (e) {
      assert.ok(e instanceof OrbitError && e.code === "CONFLICT", String(e));
      break;
    }
  }
  assert.ok(made <= 101, `보고 사슬이 ${made} 단계까지 만들어졌다`);
  throwsCode(() => updateAgent(app, first.id, first.version, { reportsTo: prev.id }, "x"), "CONFLICT", "가장 긴 사슬 끝을 맨 위로 잇는 고리");
  assert.equal(getAgent(app, first.id).reportsTo, null);
  assert.ok(orgChart(app).length > 0, "조직도가 비었다(순환이 들어갔다)");
});

test("reject: 없는 보고 대상은 NOT_FOUND, 모양이 틀리면 BAD_INPUT", () => {
  const { app } = setup();
  throwsCode(() => createAgent(app, { name: "b1", role: "builder", reportsTo: "agt-zz-00000000" }, "x"), "NOT_FOUND");
  throwsCode(() => createAgent(app, { name: "b1", role: "builder", reportsTo: "boss" }, "x"), "BAD_INPUT");
  const b = createAgent(app, { name: "b1", role: "builder" }, "x");
  throwsCode(() => updateAgent(app, b.id, b.version, { reportsTo: "agt-zz-00000000" }, "x"), "NOT_FOUND");
});

// ── version 맞춤 ──────────────────────────────────────

test("autoStart: 기본은 끔(집은 일도 착수 카드를 거친다) - 참(true)일 때만 켜지고, 집기(autoPickup)와 따로 바뀐다", () => {
  const { app } = setup();
  const a = createAgent(app, { name: "w1", role: "builder", autoPickup: true }, "x");
  assert.equal(a.autoPickup, true);
  assert.equal(a.autoStart, false, "집기를 켰다고 착수까지 켜지면 안 된다");
  assert.equal(createAgent(app, { name: "w2", role: "builder", autoStart: "true" }, "x").autoStart, false, "글자 'true' 는 켬이 아니다");
  const b = updateAgent(app, a.id, a.version, { autoStart: true }, "x");
  assert.equal(b.autoStart, true);
  assert.equal(b.autoPickup, true);
  const c = updateAgent(app, b.id, b.version, { title: "제목만" }, "x");
  assert.equal(c.autoStart, true, "다른 칸을 고쳐도 autoStart 는 그대로");
  const d = updateAgent(app, c.id, c.version, { autoPickup: false }, "x");
  assert.equal(d.autoStart, true);
  assert.equal(d.autoPickup, false);
});

test("reject: updateAgent 는 version 이 맞을 때만 고친다 - 낡은 version 은 CONFLICT, 지금 version 을 알려 주고 덮어쓰지 않는다", () => {
  const { app } = setup();
  const a = createAgent(app, { name: "b1", role: "builder", title: "처음" }, "x");
  const b = updateAgent(app, a.id, a.version, { title: "화면 A" }, "x");
  assert.equal(b.version, a.version + 1);
  try {
    updateAgent(app, a.id, a.version, { title: "화면 B(낡음)" }, "x");
    assert.fail("낡은 version 이 통과했다");
  } catch (e) {
    assert.ok(e instanceof OrbitError);
    assert.equal(e.code, "CONFLICT");
    assert.equal(e.detail.version, b.version);
  }
  assert.equal(getAgent(app, a.id).title, "화면 A");
});

test("reject: 멈춤(hold)·상태 바꾸기도 version 을 올려, 그 전에 읽은 화면의 고치기는 CONFLICT", () => {
  const { app } = setup();
  const a = createAgent(app, { name: "b1", role: "builder" }, "x");
  holdAgent(app, a.id, "budget", "system");
  throwsCode(() => updateAgent(app, a.id, a.version, { title: "늦은 고치기" }, "x"), "CONFLICT", "hold 뒤 낡은 version");
  const held = getAgent(app, a.id);
  setAgentStatus(app, a.id, "paused", "x");
  throwsCode(() => updateAgent(app, a.id, held.version, { title: "늦은 고치기" }, "x"), "CONFLICT", "상태 바꾼 뒤 낡은 version");
});

test("reject: 은퇴한 에이전트는 고치지 않고, 은퇴에서 되돌아오지 않는다", () => {
  const { app } = setup();
  const a = createAgent(app, { name: "b1", role: "builder" }, "x");
  const r = setAgentStatus(app, a.id, "retired", "x");
  throwsCode(() => updateAgent(app, a.id, r.version, { title: "x" }, "x"), "CONFLICT", "은퇴 뒤 고치기");
  throwsCode(() => setAgentStatus(app, a.id, "active", "x"), "CONFLICT", "은퇴 → active");
  throwsCode(() => setAgentStatus(app, a.id, "paused", "x"), "CONFLICT", "은퇴 → paused");
  throwsCode(() => setAgentStatus(app, a.id, "sleeping", "x"), "BAD_INPUT", "없는 상태");
  assert.equal(getAgent(app, a.id).status, "retired");
});

// ── 멈춤 사유와 canWork ──────────────────────────────

test("hold/release: 멈춤 사유는 집합이다 - 하나라도 남으면 일을 시작하지 않고, 모두 풀어야 다시 일한다", () => {
  const { app } = setup();
  const a = createAgent(app, { name: "b1", role: "builder" }, "x");
  assert.equal(canWork(a), true);
  holdAgent(app, a.id, "human", "x");
  const h2 = holdAgent(app, a.id, "budget", "x");
  assert.deepEqual(h2.holds, ["budget", "human"]);
  assert.equal(canWork(h2), false);
  const again = holdAgent(app, a.id, "budget", "x");
  assert.equal(again.version, h2.version, "같은 사유를 다시 걸면 아무것도 바뀌지 않아야 한다");
  assert.deepEqual(again.holds, ["budget", "human"]);
  const r1 = releaseAgent(app, a.id, "budget", "x");
  assert.deepEqual(r1.holds, ["human"]);
  assert.equal(canWork(r1), false, "사유 하나를 풀었다고 다시 돌면 안 된다");
  assert.equal(releaseAgent(app, a.id, "never-held", "x").version, r1.version, "없는 사유 풀기는 아무것도 안 바꾼다");
  const r2 = releaseAgent(app, a.id, "human", "x");
  assert.deepEqual(r2.holds, []);
  assert.equal(canWork(r2), true);
  assert.deepEqual(
    actionsOf(app, a.id).filter((x) => x !== "agent.create"),
    ["agent.release", "agent.release", "agent.hold", "agent.hold"],
  );
});

test("reject: 멈춤 사유 모양(소문자로 시작, 80자 이하, 공백·대문자·제어 문자 없음)을 지킨다", () => {
  const { app } = setup();
  const a = createAgent(app, { name: "b1", role: "builder" }, "x");
  for (const reason of ["", "Budget", "1budget", "budget limit", "budget\n", "a".repeat(81), "예산", "budget;rm"]) throwsCode(() => holdAgent(app, a.id, reason, "x"), "BAD_INPUT", JSON.stringify(reason));
  assert.deepEqual(getAgent(app, a.id).holds, []);
  assert.deepEqual(holdAgent(app, a.id, "error:brain.timeout", "x").holds, ["error:brain.timeout"]);
});

test("canWork: active 이고 멈춤 사유가 없을 때만 - paused·retired 는 사유가 없어도 일하지 않는다", () => {
  const { app } = setup();
  const a = createAgent(app, { name: "b1", role: "builder" }, "x");
  const paused = setAgentStatus(app, a.id, "paused", "x");
  assert.equal(canWork(paused), false);
  const back = setAgentStatus(app, a.id, "active", "x");
  assert.equal(canWork(back), true);
  assert.equal(canWork({ ...back, status: "retired" } as Agent), false);
});

// ── 조직도 ─────────────────────────────────────────────

test("orgChart: reportsTo 로 트리를 만들고, 은퇴한 에이전트는 빠지며 그 아래는 뿌리로 올라온다", () => {
  const { app, P, Q } = setup();
  const lead = createAgent(app, { name: "lead-p", projectId: P }, "x");
  const b = createAgent(app, { name: "builder-p", role: "builder", projectId: P, reportsTo: lead.id }, "x");
  createAgent(app, { name: "qa-p", role: "qa", projectId: P, reportsTo: b.id }, "x");
  createAgent(app, { name: "rev-p", role: "reviewer", projectId: P, reportsTo: lead.id }, "x");
  createAgent(app, { name: "lead-q", projectId: Q }, "x");

  type Shape = { name: string; reports: Shape[] };
  const shape = (ns: ReturnType<typeof orgChart>): Shape[] => ns.map((n) => ({ name: n.name, reports: shape(n.reports) })).sort((x, y) => x.name.localeCompare(y.name));
  assert.deepEqual(shape(orgChart(app)), [
    {
      name: "lead-p",
      reports: [
        { name: "builder-p", reports: [{ name: "qa-p", reports: [] }] },
        { name: "rev-p", reports: [] },
      ],
    },
    { name: "lead-q", reports: [] },
  ]);

  setAgentStatus(app, b.id, "retired", "x");
  assert.deepEqual(shape(orgChart(app)), [
    { name: "lead-p", reports: [{ name: "rev-p", reports: [] }] },
    { name: "lead-q", reports: [] },
    { name: "qa-p", reports: [] },
  ]);
});

test("이행: 1단계만 있는 옛 DB(auto_start·unattended_rev·look 열 없음)도 다시 열면 새 단계가 열을 더한다", () => {
  const dir = mkdtempSync(join(tmpdir(), "orbit-mig-"));
  try {
    const db1 = openDb(dir);
    const app1 = makeApp({ home: dir, db: db1, env: {} });
    ensureOrg(app1);
    // 1단계 뒤에 더해진 것(2·3단계 열, 4단계 #469 열·표)을 모두 걷어 진짜 1단계 DB 로 만든다
    db1.exec("ALTER TABLE agents DROP COLUMN auto_start; ALTER TABLE projects DROP COLUMN unattended_rev; ALTER TABLE agents DROP COLUMN look; DROP TABLE work_deps; ALTER TABLE work_items DROP COLUMN repo_root; ALTER TABLE work_items DROP COLUMN promise_note; ALTER TABLE project_repos DROP COLUMN base_branch; ALTER TABLE project_repos DROP COLUMN branch_missing; ALTER TABLE project_repos DROP COLUMN agent_id; ALTER TABLE work_items DROP COLUMN recount_rev; DELETE FROM schema_steps WHERE module = 'org' AND step > 1;"); // 5단계 #476 · 6단계 #529 칸도
    db1.close();
    const app2 = makeApp({ home: dir, db: openDb(dir), env: {} });
    const P = createProject(app2, { name: "옛DB" }, "x").id;
    const a = createAgent(app2, { name: "old-db-w", role: "builder", autoStart: true }, "x");
    assert.equal(a.autoStart, true);
    assert.equal(a.look, null);
    assert.equal(getProject(app2, P).unattendedRev, 0);
    app2.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
