// Jira CLI·로컬 웹 API 와 기존 DB 의 CHECK 확장. 진짜 Jira·사용자 설정은 쓰지 않는다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { main } from "../../src/cli/main.ts";
import { makeApp } from "../../src/core/app.ts";
import { all, openDb, run } from "../../src/core/db.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { createWork, listWork } from "../../src/org/work.ts";
import { addTracker, ensureTracker, getTracker, type Tracker } from "../../src/tracker/tracker.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";
import { type Mock, dumpDb, gitlabMock } from "./helpers.ts";

const EMAIL = "fake-surface-user@example.test";
const TOKEN = "fakeSurfaceCredential0123456789";
const env = { ORBIT_JIRA_EMAIL: EMAIL, ORBIT_JIRA_TOKEN: TOKEN };
const mocks: Mock[] = [];
after(async () => { for (const m of mocks) { assert.ok(m.seen.every((s) => s.method === "GET")); await m.close(); } await cleanup(); cleanupAll(); });
async function mock() {
  const m = await gitlabMock((s) => {
    if (s.method !== "GET") return { status: 405 };
    if (s.url === "/rest/api/3/myself") return { status: 200, body: { accountId: "fake", active: true, emailAddress: EMAIL } };
    if (s.url === "/rest/api/3/serverInfo") return { status: 200, body: { deploymentType: "Cloud", version: "1001.0.0" } };
    if (s.url === "/rest/api/3/project/EX") return { status: 200, body: { id: "10000", key: "EX" } };
    return { status: 200, body: { isLast: true, issues: [{ id: "1001", key: "EX-1", fields: { summary: "화면 이슈", description: null, labels: [], assignee: null, updated: "2026-10-19T00:00:00Z", status: { statusCategory: { key: "new" } } } }] } };
  });
  mocks.push(m);
  return m;
}
const input = (projectId: string, baseUrl: string) => ({ projectId, kind: "jira", baseUrl, projectKey: "EX", emailEnv: "ORBIT_JIRA_EMAIL", tokenEnv: "ORBIT_JIRA_TOKEN" });
function noSecrets(s: string) { for (const v of [EMAIL, TOKEN, Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64")]) assert.equal(s.includes(v), false); }

test("Jira API: 전체 owner 설정·프로젝트 승인자 probe/sync·viewer 거절·댓글 금지·비밀 없는 응답", async () => {
  const m = await mock();
  const a = memApp();
  a.env = env;
  const owner = addPerson(a, { name: "전체주인" }, "test");
  const pid = createProject(a, { name: "Jira 시험" }, "test").id;
  const manager = addPerson(a, { name: "프로젝트주인", role: "approver" }, "test");
  setMember(a, pid, manager.id, "owner", "test");
  const viewer = addPerson(a, { name: "보는이", role: "viewer" }, "test");
  const ws = await serve(a);
  const o = client(ws, await login(a, ws, owner.id));
  const p = client(ws, await login(a, ws, manager.id));
  const v = client(ws, await login(a, ws, viewer.id));
  assert.equal((await p.post("/api/trackers", input(pid, m.base))).status, 403);
  const add = await o.post("/api/trackers", input(pid, m.base));
  assert.equal(add.status, 200, add.text);
  const t = add.json as Tracker;
  assert.equal(t.kind, "jira");
  assert.equal(t.emailEnv, "ORBIT_JIRA_EMAIL");
  assert.equal((await p.patch(`/api/trackers/${t.id}`, { version: t.version, emailEnv: "ORBIT_OTHER_EMAIL" })).status, 403);
  assert.equal((await p.patch(`/api/trackers/${t.id}`, { version: t.version, tokenEnv: "ORBIT_OTHER_TOKEN" })).status, 403);
  assert.equal((await v.post(`/api/trackers/${t.id}/probe`)).status, 403);
  assert.equal((await v.post(`/api/trackers/${t.id}/sync`)).status, 403);
  const probe = await p.post(`/api/trackers/${t.id}/probe`);
  assert.equal(probe.status, 200, probe.text);
  assert.equal((probe.json as { ok: boolean }).ok, true);
  const sync = await p.post(`/api/trackers/${t.id}/sync`);
  assert.equal(sync.status, 200, sync.text);
  const w = listWork(a)[0]!;
  assert.equal(w.source, "jira");
  run(a.db, "UPDATE work_items SET status = 'in_review' WHERE id = ?", w.id);
  const before = m.seen.length;
  assert.equal((await p.post(`/api/work/${w.id}/tracker/comment`, { body: "차단" })).status, 403);
  assert.equal((await p.post(`/api/trackers/${t.id}/changes`, { ref: "1" })).status, 400);
  assert.equal(m.seen.length, before);
  const read = await o.get(`/api/work/${w.id}/tracker`);
  assert.equal((read.json as { commentable: boolean }).commentable, false);
  for (const r of [add, probe, sync, read, await o.get("/api/trackers"), await o.get("/api/work")]) noSecrets(r.text);
  noSecrets(dumpDb(a));
});

test("Jira CLI: add(JQL)·list·probe·sync·comment 거절·remove, 값 대신 이름만 출력", async () => {
  const m = await mock();
  const home = tmp("orbit-jira-cli-");
  const e = { ...env, ORBIT_HOME: home };
  const orbit = async (...args: string[]) => {
    const out: string[] = [], err: string[] = [];
    const code = await main(args, { cwd: home, env: e, out: (s) => out.push(s), err: (s) => err.push(s) });
    const r = { code, out: out.join(""), err: err.join("") };
    noSecrets(JSON.stringify(r));
    return r;
  };
  const p = JSON.parse((await orbit("project", "add", "CLI Jira", "--json")).out) as { project: { id: string } };
  const add = await orbit("tracker", "add", "jira", "--project", p.project.id, "--base-url", m.base, "--jql", "project = EX", "--email-env", "ORBIT_JIRA_EMAIL", "--token-env", "ORBIT_JIRA_TOKEN", "--json");
  assert.equal(add.code, 0, add.err);
  const t = (JSON.parse(add.out) as { tracker: Tracker }).tracker;
  assert.equal(t.config.jql, "project = EX");
  assert.match((await orbit("tracker", "list")).out, /\[jira\]/);
  assert.equal((await orbit("tracker", "probe", t.id)).code, 0);
  assert.equal((await orbit("tracker", "sync", t.id, "--json")).code, 0);
  assert.equal(new URL(m.seen.at(-1)!.url, "http://127.0.0.1").searchParams.get("jql"), "project = EX");
  const info = await orbit("work", "list", "--project", p.project.id);
  assert.match(info.out, /화면 이슈/);
  const db = openDb(home);
  const w = all<{ id: string }>(db, "SELECT id FROM work_items WHERE source='jira'")[0]!;
  run(db, "UPDATE work_items SET status='in_review' WHERE id=?", w.id);
  db.close();
  const before = m.seen.length;
  assert.equal((await orbit("tracker", "comment", w.id, "--text", "차단")).code, 1);
  assert.equal(m.seen.length, before);
  assert.equal((await orbit("tracker", "remove", t.id)).code, 0);
  assert.match((await orbit("tracker", "list")).out, /붙은 트래커가 없다/);
});

test("Jira migration: 4단계 기존 디스크 DB 의 행·자기 참조·외래 키·인덱스 보존, 재시작 뒤 Jira 추가", () => {
  const home = tmp("orbit-jira-migration-");
  let a = makeApp({ home, env, db: openDb(home) });
  ensureTracker(a);
  const pid = createProject(a, { name: "기존 자료" }, "test").id;
  const t = addTracker(a, { projectId: pid, kind: "gitlab", baseUrl: "http://127.0.0.1:1", projectPath: "g/p" }, "test");
  const parent = createWork(a, { projectId: pid, title: "부모" }, "test");
  const w = createWork(a, { projectId: pid, title: "기존 이슈", parentId: parent.id, source: "gitlab", externalRef: `${t.sourceKey}#1` }, "test");
  run(a.db, "INSERT INTO tracker_items (work_item_id, tracker_id, number, external_state, synced_at) VALUES (?, ?, 1, 'open', ?)", w.id, t.id, a.now().toISOString());
  run(a.db, "INSERT INTO tracker_probes (tracker_id, at, result) VALUES (?, ?, '{}')", t.id, a.now().toISOString());
  const oldWork = all(a.db, "SELECT * FROM work_items ORDER BY id");
  // 시험 사본만 4단계 스키마로 되돌린 뒤 닫고 연다. 실행 코드와 같은 연결 캐시를 빌려 통과하지 않게 한다.
  // 되돌리기도 writable_schema 라 안전 모드(Node 24 기본)를 이 연결에서만 끈다 — 다시 연 연결은 openDb 가 켠다.
  a.db.enableDefensive?.(false);
  a.db.exec(`PRAGMA writable_schema=ON;
    UPDATE sqlite_schema SET sql=replace(sql, '''github'',''gitlab'',''jira''', '''github'',''gitlab''') WHERE name IN ('trackers','work_items');
    PRAGMA writable_schema=RESET;
    ALTER TABLE trackers DROP COLUMN email_env;
    ALTER TABLE tracker_items DROP COLUMN external_key;
    ALTER TABLE tracker_items DROP COLUMN external_assignee;
    DELETE FROM schema_steps WHERE module='tracker' AND step=5;`);
  a.db.close();
  a = makeApp({ home, env, db: openDb(home) });
  try {
    ensureTracker(a);
    assert.deepEqual(all(a.db, "SELECT * FROM work_items ORDER BY id"), oldWork);
    assert.equal(getTracker(a, t.id).sourceKey, t.sourceKey);
    assert.equal(all(a.db, "SELECT * FROM tracker_items").length, 1);
    assert.equal(all(a.db, "SELECT * FROM tracker_probes").length, 1);
    assert.deepEqual(all(a.db, "PRAGMA foreign_key_check"), []);
    assert.equal((all<{ integrity_check: string }>(a.db, "PRAGMA integrity_check"))[0]?.integrity_check, "ok");
    assert.equal(all(a.db, "SELECT name FROM sqlite_schema WHERE type='index' AND name IN ('work_external','work_project_status','tracker_items_tracker')").length, 3);
    const jira = addTracker(a, input(pid, "https://example.atlassian.net"), "test");
    assert.equal(jira.kind, "jira");
    assert.equal(createWork(a, { projectId: pid, title: "새 Jira 이슈", source: "jira", externalRef: "jira:test#EX-1" }, "test").source, "jira");
    assert.throws(() => run(a.db, "UPDATE work_items SET source='unknown' WHERE id=?", w.id));
    assert.throws(() => run(a.db, "UPDATE trackers SET kind='unknown' WHERE id=?", t.id));
  } finally { a.db.close(); }
});
