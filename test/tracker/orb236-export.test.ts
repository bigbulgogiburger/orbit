// ORB-236 - 새 일감(관측 에러·만들기 대화)을 스위치를 켠 트래커에도 이슈로 만든다. 모든 바깥 요청은 127.0.0.1 모의 서버로만.
// 보내는 글은 요약과 Orbit 링크만(로그 조각·비밀 없음), 실패해도 Orbit 일감은 있고 이유가 보이며, 내보낸 이슈는 다시 들여오지 않는다.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { all, run, tx } from "../../src/core/db.ts";
import { exportNewWork } from "../../src/core/hooks.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { collect } from "../../src/observe/group.ts";
import { ensureObserve } from "../../src/observe/store.ts";
import type { Source } from "../../src/observe/types.ts";
import { createWork, listWork } from "../../src/org/work.ts";
import { OFF_REASON, kick, markerOf, recoverExports } from "../../src/tracker/export.ts";
import { setTrackerSecret } from "../../src/tracker/secrets.ts";
import { addTracker, getTracker, removeTracker, syncTracker, trackerInfoOfWork, updateTracker } from "../../src/tracker/tracker.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { mintLoginToken } from "../../src/web/auth.ts";
import { cleanupAll } from "../runner/helpers.ts";
import { type Mock, type Seen, dumpDb, gitlabMock, project, trackerApp } from "./helpers.ts";

const EMAIL = "fake-jira-user@example.test";
const TOKEN = "fakeJiraApiCredential1234567890";
const GL_TOKEN = "fakeGitLabCredential0987654321";
const env = { ORBIT_JIRA_EMAIL: EMAIL, ORBIT_JIRA_TOKEN: TOKEN, ORBIT_GL_TOKEN: GL_TOKEN };
const LOG_SECRET = "hunter2-db-password";
const LOG_PERSON = "kim.customer@corp.example";
const mocks: Mock[] = [];
const apps: ReturnType<typeof trackerApp>[] = [];
const nativeFetch = globalThis.fetch;
let githubBase = "";
/** 이 PC 밖 평문 http 주소로 나간 요청(나가면 안 됨) - 실제로 보내지 않고 적기만 한다. */
const plainSends: string[] = [];
before(() => {
  globalThis.fetch = (input, init) => {
    const url = String(input);
    if (url.startsWith("http://gitlab.example/")) { plainSends.push(url); return Promise.resolve(new Response(JSON.stringify({ iid: 1 }), { status: 201 })); }
    if (url.startsWith("https://api.github.com/") && githubBase) return nativeFetch(url.replace("https://api.github.com", githubBase), init);
    assert.ok(url.startsWith("http://127.0.0.1:"), "실제 호스트 요청 금지");
    return nativeFetch(input, init);
  };
});
after(async () => { globalThis.fetch = nativeFetch; for (const m of mocks) await m.close(); for (const a of apps) a.db.close(); cleanupAll(); });

function appOf() { const a = trackerApp({ env }); a.vault = createMemoryVault(); ensureObserve(a); apps.push(a); return a; }
/** Jira 모의 서버 - 계정·프로젝트 확인·검색(읽기)과 이슈 만들기(쓰기 하나). create 가 상태·본문을 정한다. */
async function jira(create: (s: Seen) => { status: number; body?: unknown } = () => ({ status: 201, body: { id: "10007", key: "EX-7", self: "x" } }), search: unknown[] = []) {
  const m = await gitlabMock((s) => {
    const path = new URL(s.url, "http://127.0.0.1").pathname;
    if (s.method === "POST" && path === "/rest/api/3/issue") return create(s);
    if (s.method !== "GET") return { status: 405 };
    if (path === "/rest/api/3/myself") return { status: 200, body: { accountId: "fake", active: true } };
    if (path === "/rest/api/3/project/EX") return { status: 200, body: { id: "1", key: "EX" } };
    if (path === "/rest/api/3/search/jql") return { status: 200, body: { isLast: true, issues: search } };
    return { status: 404 };
  });
  mocks.push(m);
  return m;
}
const posts = (m: Mock) => m.seen.filter((s) => s.method === "POST");
function jiraTracker(a: ReturnType<typeof appOf>, base: string, on = true) {
  const t = addTracker(a, { projectId: project(a, `모니터링 ${apps.length}-${mocks.length}`), kind: "jira", baseUrl: base, projectKey: "EX", emailEnv: "ORBIT_JIRA_EMAIL", tokenEnv: "ORBIT_JIRA_TOKEN" }, "test");
  return on ? updateTracker(a, t.id, t.version, { exportNew: true }, "test") : t;
}
const source = (projectId: string): Source => ({ id: "src-1", projectId, name: "웹 서버", connection: { kind: "ssh", target: { alias: "web-1" }, log: { kind: "tail", path: "/logs/app", lines: 10 } } }) as unknown as Source;
/** 로그 조각에 비밀·개인정보가 든 관측 에러 하나. */
function incident(a: ReturnType<typeof appOf>, projectId: string, fp = "fp-1") {
  const message = `ERROR db login failed password=${LOG_SECRET} for ${LOG_PERSON}`;
  return collect(a, source(projectId), { fingerprint: fp, eventKey: `${fp}-e`, message, snippet: `${message}\n  at Db.connect` }, a.now().toISOString(), [LOG_SECRET]).incident.workItemId;
}
const description = (s: Seen) => JSON.stringify((JSON.parse(s.body) as { fields: { description: unknown } }).fields.description);

test("ORB-236 스위치를 켠 Jira: 모니터링 에러 이슈가 생기면 Jira 이슈가 하나 생기고 이슈에 키·링크 - 글은 요약·Orbit 링크만, 같은 사건은 다시 안 보냄", async () => {
  const a = appOf();
  const m = await jira();
  const t = jiraTracker(a, m.base);
  writeFileSync(join(a.home, "daemon.json"), JSON.stringify({ pid: 1, port: 4747, url: "http://127.0.0.1:4747", bootId: "b", startedAt: "x", version: "0" }));
  const workId = incident(a, t.projectId);
  await kick(a);
  assert.equal(posts(m).length, 1, "Jira 이슈 만들기 요청이 한 번이어야 한다");
  const p = posts(m)[0]!;
  assert.equal(new URL(p.url, "http://x").pathname, "/rest/api/3/issue");
  const sent = JSON.parse(p.body) as { fields: { project: { key: string }; summary: string; issuetype: { name: string } } };
  assert.equal(sent.fields.project.key, "EX");
  assert.equal(sent.fields.issuetype.name, "Task");
  assert.equal(sent.fields.summary, "Orbit 모니터링 에러 - ssh web-1", "모니터링 에러 제목에 로그 문장이 들어갔다");
  for (const leak of [LOG_SECRET, LOG_PERSON, "ERROR db", "Db.connect", "password", TOKEN, EMAIL]) assert.equal(p.body.includes(leak), false, `보낸 글에 ${leak} 이 있다`);
  // Orbit 링크는 이 PC 의 Orbit 주소까지 붙은 전체 주소이고, Jira 에서 눌러지는 링크(link mark)다(Codex r4).
  const link = `http://127.0.0.1:4747/#/work/${workId}`;
  const linked = JSON.stringify({ type: "text", text: link, marks: [{ type: "link", attrs: { href: link } }] });
  assert.ok(description(p).includes(linked), `Orbit 링크가 눌러지는 전체 주소가 아니다: ${description(p)}`);
  assert.match(description(p), /Orbit 을 띄운 PC 에서만/);
  const info = trackerInfoOfWork(a, workId);
  assert.deepEqual(info.exports.map((e) => [e.status, e.externalKey, e.url, e.reason]), [["created", "EX-7", `${m.base}/browse/EX-7`, null]]);
  // 같은 사건이 다시 나면 같은 일감을 고칠 뿐 - 새 이슈를 만들지 않는다.
  assert.equal(incident(a, t.projectId), workId);
  await kick(a);
  assert.equal(posts(m).length, 1, "같은 사건이 다시 나서 Jira 이슈를 또 만들었다");
  assert.equal(all(a.db, "SELECT 1 FROM audit WHERE action = 'tracker.export'").length, 1);
});

test("ORB-236 내보낸 이슈는 다음 가져오기에서 이슈로 다시 들여오지 않는다(다른 이슈는 그대로 들여옴)", async () => {
  const a = appOf();
  const row = (id: string, key: string) => ({ id, key, fields: { summary: key, description: null, status: { statusCategory: { key: "new" } }, updated: "2026-11-15T00:00:00.000+0000", labels: [], assignee: null } });
  const m = await jira(undefined, [row("10007", "EX-7"), row("10008", "EX-8")]);
  const t = jiraTracker(a, m.base);
  incident(a, t.projectId);
  await kick(a);
  const before = listWork(a, { projectId: t.projectId }).length;
  const r = await syncTracker(a, t.id, "test");
  assert.equal(r.status, "ok", r.message);
  assert.equal(r.created, 1, "Orbit 이 만든 EX-7 을 다시 들여왔다");
  assert.equal(listWork(a, { projectId: t.projectId }).length, before + 1);
});

test("ORB-236 스위치가 꺼져 있거나 트래커가 없으면 지금처럼 Orbit 이슈만 - 바깥 요청 0", async () => {
  const a = appOf();
  const m = await jira();
  const t = jiraTracker(a, m.base, false);
  assert.equal(getTracker(a, t.id).exportNew, false, "기본은 꺼짐이어야 한다");
  const workId = incident(a, t.projectId);
  await kick(a);
  assert.equal(posts(m).length, 0);
  assert.deepEqual(trackerInfoOfWork(a, workId).exports, []);
  const lone = project(a, "트래커 없음");
  const other = incident(a, lone, "fp-lone");
  await kick(a);
  assert.deepEqual(trackerInfoOfWork(a, other).exports, []);
});

test("ORB-236 reject: 트래커 쓰기가 실패해도 Orbit 이슈는 있고 이유·알림이 보인다 - 4xx 는 못 만듦, 5xx·연결 끊김은 모름(다시 안 보냄)", async () => {
  const a = appOf();
  let status = 403;
  const m = await jira(() => ({ status, body: { errorMessages: [`denied ${TOKEN}`] } }));
  const t = jiraTracker(a, m.base);
  const w1 = incident(a, t.projectId, "fp-a");
  await kick(a);
  const e1 = trackerInfoOfWork(a, w1).exports[0]!;
  assert.equal(e1.status, "failed");
  assert.match(e1.reason ?? "", /403/);
  assert.ok(listWork(a, { projectId: t.projectId }).some((w) => w.id === w1), "Orbit 이슈가 없다");
  const n = listNotifications(a, {}).filter((x) => x.kind === "tracker.export");
  assert.equal(n.length, 1);
  assert.equal(n[0]!.ref, `#/work/${w1}`);
  status = 502;
  const w2 = incident(a, t.projectId, "fp-b");
  await kick(a);
  const e2 = trackerInfoOfWork(a, w2).exports[0]!;
  assert.equal(e2.status, "unknown");
  assert.match(e2.reason ?? "", /다시 보내지 않았어요/);
  const sentBefore = posts(m).length;
  await kick(a);
  assert.equal(posts(m).length, sentBefore, "모름인 이슈를 다시 보냈다(중복 이슈 위험)");
  assert.equal(dumpDb(a).includes(TOKEN), false, "Jira 토큰이 DB 어딘가에 남았다");
});

test("ORB-236 만들기 대화 이슈 → GitLab 이슈(사람이 확인한 제목, 본문은 요약만), 제목 속 비밀 값은 가린다", async () => {
  const a = appOf();
  const m = await gitlabMock((s) => s.method === "POST" && new URL(s.url, "http://x").pathname === "/api/v4/projects/grp%2Fapp/issues"
    ? { status: 201, body: { id: 99, iid: 3, web_url: "http://127.0.0.1/grp/app/-/issues/3" } } : { status: 404 });
  mocks.push(m);
  let t = addTracker(a, { projectId: project(a, "채팅"), kind: "gitlab", baseUrl: m.base, projectPath: "grp/app", tokenEnv: "ORBIT_GL_TOKEN" }, "test");
  t = updateTracker(a, t.id, t.version, { exportNew: true }, "test");
  const w = tx(a.db, () => {
    const w = createWork(a, { projectId: t.projectId, title: `결제 오류 고치기 ${GL_TOKEN}`, body: `고객 ${LOG_PERSON} 의 로그: ${LOG_SECRET}`, source: "local" }, "person:x");
    exportNewWork(a, w.id, "chat");
    return w;
  });
  await kick(a);
  const p = m.seen.filter((s) => s.method === "POST");
  assert.equal(p.length, 1);
  assert.equal(p[0]!.headers["private-token"], GL_TOKEN);
  const sent = JSON.parse(p[0]!.body) as { title: string; description: string };
  assert.match(sent.title, /^결제 오류 고치기 /);
  assert.equal(sent.title.includes(GL_TOKEN), false, "제목의 토큰을 가리지 않았다");
  for (const leak of [LOG_PERSON, LOG_SECRET]) assert.equal(sent.description.includes(leak), false, "이슈 본문이 트래커로 나갔다");
  assert.match(sent.description, /Orbit 만들기 대화/);
  assert.deepEqual(trackerInfoOfWork(a, w.id).exports.map((e) => [e.status, e.externalKey]), [["created", "#3"]]);
});

test("ORB-413 tracker export masks current and unregistered Orbit credentials in legacy titles and summaries", async () => {
  const a = appOf();
  const m = await jira();
  const t = jiraTracker(a, m.base);
  const pendingLogin = mintLoginToken(a, "test");
  const cookie = "a".repeat(32);
  const csrf = "b".repeat(32);
  const linkToken = "c".repeat(32);
  const rawTitle = `토큰을 넣어 주세요 ${pendingLogin} /login?t=${linkToken}`;
  const rawLabel = `orbit_sid_4747=${cookie} X-Orbit-CSRF: ${csrf}`;
  tx(a.db, () => {
    const work = createWork(a, { projectId: t.projectId, title: "이슈" }, "test");
    const observation = createWork(a, { projectId: t.projectId, title: "관측" }, "test");
    // A pending export can reference rows written before Orbit could sanitize them on input.
    run(a.db, "UPDATE work_items SET title = ? WHERE id = ?", rawTitle, work.id);
    run(a.db, "UPDATE work_items SET labels = ? WHERE id = ?", JSON.stringify([rawLabel]), observation.id);
    exportNewWork(a, work.id, "chat");
    exportNewWork(a, observation.id, "observe");
  });
  await kick(a);
  const sent = posts(m).map((p) => p.body);
  assert.equal(sent.length, 2);
  for (const value of [pendingLogin, linkToken, cookie, csrf]) {
    assert.equal(sent.some((body) => body.includes(value)), false, "트래커 요청에 Orbit 인증 값이 남았다");
  }
  assert.ok(sent[0]!.includes("토큰을 넣어 주세요 *** /login?t=***"));
  assert.ok(description(posts(m)[1]!).includes("orbit_sid_4747=*** X-Orbit-CSRF: ***"));
});

test("ORB-236 GitHub(시크릿 저장소 토큰): POST repos/<repo>/issues 하나 - 응답 번호·주소를 단다", async () => {
  const a = appOf();
  const m = await gitlabMock((s) => s.method === "POST" && new URL(s.url, "http://x").pathname === "/repos/o/app/issues"
    ? { status: 201, body: { number: 12, html_url: "https://github.com/o/app/issues/12" } } : { status: 404 });
  mocks.push(m);
  githubBase = m.base;
  let t = addTracker(a, { projectId: project(a, "깃허브"), kind: "github", auth: "token", repo: "o/app" }, "test");
  await setTrackerSecret(a, t.id, "token", "fake-gh-token-ABCDEFGHIJ", "test");
  t = getTracker(a, t.id);
  t = updateTracker(a, t.id, t.version, { exportNew: true }, "test");
  const workId = incident(a, t.projectId);
  await kick(a);
  const p = m.seen.filter((s) => s.method === "POST");
  assert.equal(p.length, 1);
  assert.equal(p[0]!.headers.authorization, "Bearer fake-gh-token-ABCDEFGHIJ");
  assert.deepEqual(trackerInfoOfWork(a, workId).exports.map((e) => [e.status, e.externalKey, e.url]), [["created", "#12", "https://github.com/o/app/issues/12"]]);
});

test("ORB-236 reject: JQL 로만 연결한 Jira 는 스위치를 켤 수 없다(어느 프로젝트에 만들지 모름), 값은 true·false 만", async () => {
  const a = appOf();
  const m = await jira();
  const t = addTracker(a, { projectId: project(a, "JQL"), kind: "jira", baseUrl: m.base, jql: "project = EX", emailEnv: "ORBIT_JIRA_EMAIL", tokenEnv: "ORBIT_JIRA_TOKEN" }, "test");
  assert.throws(() => updateTracker(a, t.id, t.version, { exportNew: true }, "test"), /프로젝트 키/);
  const k = jiraTracker(a, m.base, false);
  assert.throws(() => updateTracker(a, k.id, k.version, { exportNew: "yes" }, "test"), /true·false/);
  const on = updateTracker(a, k.id, k.version, { exportNew: true }, "test");
  assert.equal(on.exportNew, true);
  assert.equal(all<{ detail: string }>(a.db, "SELECT detail FROM audit WHERE action = 'tracker.update' AND subject = ?", k.id).some((r) => JSON.parse(r.detail).exportNew === true), true, "스위치 켠 일이 감사에 없다");
});

test("ORB-236 데몬 시작 때: 보내던 도중 멈춘 것은 모름(다시 안 보냄), 아직 안 보낸 것은 이어서 보낸다", async () => {
  const a = appOf();
  const m = await jira();
  const t = jiraTracker(a, m.base);
  const w1 = incident(a, t.projectId, "fp-r1");
  const w2 = incident(a, t.projectId, "fp-r2");
  // 두 줄 모두 아직 보내지 않은 상태로 되돌려, 하나는 "보내던 중"으로 만든다.
  run(a.db, "UPDATE tracker_exports SET status = 'sending' WHERE work_item_id = ?", w1);
  run(a.db, "UPDATE tracker_exports SET status = 'pending' WHERE work_item_id = ?", w2);
  await kick(a); // 앞의 자동 실행이 끝나기를 기다린다
  run(a.db, "UPDATE tracker_exports SET status = 'sending', external_key = NULL WHERE work_item_id = ?", w1);
  run(a.db, "UPDATE tracker_exports SET status = 'pending', external_key = NULL WHERE work_item_id = ?", w2);
  const before = posts(m).length;
  recoverExports(a);
  await kick(a);
  assert.equal(trackerInfoOfWork(a, w1).exports[0]!.status, "unknown");
  assert.equal(trackerInfoOfWork(a, w2).exports[0]!.status, "created");
  assert.equal(posts(m).length, before + 1, "보내던 중이던 것을 다시 보냈거나 남은 것을 안 보냈다");
});

test("ORB-236 reject: 트래커에서 가져온 이슈(source≠local)은 내보내지 않는다 - 이미 트래커에 있다", async () => {
  const a = appOf();
  const m = await jira();
  const t = jiraTracker(a, m.base);
  const w = tx(a.db, () => {
    const w = createWork(a, { projectId: t.projectId, title: "가져온 일", source: "jira", externalRef: "jira:x#EX-1" }, "test");
    exportNewWork(a, w.id, "chat");
    return w;
  });
  await kick(a);
  assert.equal(posts(m).length, 0);
  assert.deepEqual(trackerInfoOfWork(a, w.id).exports, []);
});

test("ORB-236 reject: 스위치를 끄면 아직 안 보낸 이슈는 보내지 않는다 - 끌 때 대기 줄을 멈추고, 보내기 직전에도 다시 본다", async () => {
  const a = appOf();
  const m = await jira();
  let t = jiraTracker(a, m.base);
  const two = () => tx(a.db, () => [1, 2].map((n) => {
    const w = createWork(a, { projectId: t.projectId, title: `일 ${n}`, source: "local" }, "test");
    exportNewWork(a, w.id, "chat");
    return w.id;
  }));
  // ① 첫째는 커밋 즉시 집혀 인증을 읽는 중, 둘째는 대기 - 그 사이 사람이 끈다. 대기 줄은 그 순간 멈추고, 첫째도 바깥 요청 바로 앞에서 멈춘다.
  const [w1, w2] = two();
  t = updateTracker(a, t.id, getTracker(a, t.id).version, { exportNew: false }, "test");
  assert.equal(trackerInfoOfWork(a, w2!).exports[0]!.status, "failed", "끈 순간 대기 줄을 멈추지 않았다");
  await kick(a);
  assert.equal(posts(m).length, 0, "끈 뒤에 보냈다");
  for (const w of [w1!, w2!]) assert.deepEqual([trackerInfoOfWork(a, w).exports[0]!.status, trackerInfoOfWork(a, w).exports[0]!.reason], ["failed", OFF_REASON]);
  // ② 꺼짐이 대기 줄 정리 없이 보이는 경우(직접 꺼짐) - 보내기 직전 확인만으로 둘 다 막는다.
  t = updateTracker(a, t.id, getTracker(a, t.id).version, { exportNew: true }, "test");
  const [w3, w4] = two();
  run(a.db, "UPDATE trackers SET export_new = 0 WHERE id = ?", t.id);
  await kick(a);
  assert.equal(posts(m).length, 0, "보내기 직전 스위치를 다시 보지 않았다");
  for (const w of [w3!, w4!]) assert.equal(trackerInfoOfWork(a, w).exports[0]!.reason, OFF_REASON);
  // ③ 다시 켜면 새 일감은 보낸다(스위치가 길을 막기만 하는 게 아님).
  updateTracker(a, t.id, getTracker(a, t.id).version, { exportNew: true }, "test");
  const [w5] = two();
  await kick(a);
  assert.equal(trackerInfoOfWork(a, w5!).exports[0]!.status, "created");
});

test("ORB-236 reject: 이슈 만들기 응답이 오기 전에 가져오기가 돌아도 그 이슈를 다시 들이지 않는다 - 본문의 이슈 표시로 알아봄(다른 이슈를 가리키는 표시는 그대로 들여옴)", async () => {
  const a = appOf();
  const t0 = jiraTracker(a, "http://127.0.0.1:1");
  const w = tx(a.db, () => createWork(a, { projectId: t0.projectId, title: "보내는 중", source: "local" }, "test"));
  const stranger = tx(a.db, () => createWork(a, { projectId: t0.projectId, title: "안 보낸 일", source: "local" }, "test"));
  const adf = (text: string) => ({ type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
  const row = (id: string, key: string, text: string) => ({ id, key, fields: { summary: key, description: adf(text), status: { statusCategory: { key: "new" } }, updated: "2026-11-15T00:00:00.000+0000", labels: [], assignee: null } });
  const m = await jira(undefined, [row("10009", "EX-9", markerOf(w.id)), row("10010", "EX-10", markerOf(stranger.id))]);
  run(a.db, "UPDATE trackers SET config = json_set(config, '$.baseUrl', ?) WHERE id = ?", m.base, t0.id);
  // 보내던 중(번호는 아직 모름)인 줄 - 응답이 오기 전에 가져오기가 돈다.
  run(a.db, "INSERT INTO tracker_exports (work_item_id, tracker_id, kind, target_key, display, origin, status, at) VALUES (?, ?, 'jira', ?, 'EX', 'chat', 'sending', ?)", w.id, t0.id, `jira:${new URL(m.base).origin}`, a.now().toISOString());
  const before = listWork(a, { projectId: t0.projectId }).length;
  const r = await syncTracker(a, t0.id, "test");
  assert.equal(r.status, "ok", r.message);
  assert.equal(r.created, 1, "보내던 이슈를 다시 들였거나, 내보내지 않은 이슈를 가리키는 이슈까지 막았다");
  assert.equal(listWork(a, { projectId: t0.projectId }).length, before + 1);
});

test("ORB-236 reject: 응답 주소에 비밀이 비치거나 그 트래커가 아닌 곳을 가리키면 주소를 버린다(키는 남음)", async () => {
  const a = appOf();
  let url = "";
  const m = await gitlabMock((s) => s.method === "POST" ? { status: 201, body: { id: 1, iid: 3, web_url: url } } : { status: 404 });
  mocks.push(m);
  let t = addTracker(a, { projectId: project(a, "주소"), kind: "gitlab", baseUrl: m.base, projectPath: "grp/app", tokenEnv: "ORBIT_GL_TOKEN" }, "test");
  t = updateTracker(a, t.id, t.version, { exportNew: true }, "test");
  const make = async (u: string) => {
    url = u;
    const w = tx(a.db, () => { const w = createWork(a, { projectId: t.projectId, title: "주소 시험", source: "local" }, "test"); exportNewWork(a, w.id, "chat"); return w; });
    await kick(a);
    return trackerInfoOfWork(a, w.id).exports[0]!;
  };
  const leaked = await make(`${m.base}/grp/app/-/issues/3?token=${GL_TOKEN}`);
  assert.deepEqual([leaked.status, leaked.externalKey, leaked.url], ["created", "#3", null]);
  assert.equal(dumpDb(a).includes(GL_TOKEN), false, "응답에 비친 토큰이 DB 에 남았다");
  const foreign = await make("https://evil.example/grp/app/-/issues/3");
  assert.equal(foreign.url, null, "다른 출처 주소를 남겼다");
  const ok = await make(`${m.base}/grp/app/-/issues/3`);
  assert.equal(ok.url, `${m.base}/grp/app/-/issues/3`);
});

test("RVP13-5 a post-send credential lookup failure drops only the issue URL", async () => {
  const a = appOf();
  const projectPath = "grp/" + "p".repeat(32);
  let sent = false;
  let failures = 0;
  const m = await gitlabMock((s) => {
    if (s.method !== "POST") return { status: 404 };
    sent = true;
    return { status: 201, body: { id: 70, iid: 7, web_url: `${m.base}/${projectPath}/-/issues/7` } };
  });
  mocks.push(m);
  let t = addTracker(a, { projectId: project(a, "주소 조회 실패"), kind: "gitlab", baseUrl: m.base, projectPath, tokenEnv: "ORBIT_GL_TOKEN" }, "test");
  t = updateTracker(a, t.id, t.version, { exportNew: true }, "test");
  mintLoginToken(a, "test");
  const prepare = a.db.prepare;
  a.db.prepare = function (sql) {
    if (sent && /SELECT token_hash FROM web_tokens/.test(sql)) {
      failures++;
      throw new Error("fixture login hash lookup failure");
    }
    return prepare.call(this, sql);
  };
  const w = createWork(a, { projectId: t.projectId, title: "issue" }, "test");
  try {
    exportNewWork(a, w.id, "chat");
    await kick(a);
    assert.equal(failures, 1);
    const result = trackerInfoOfWork(a, w.id).exports[0];
    assert.deepEqual([result?.status, result?.externalKey, result?.url, result?.reason], ["created", "#7", null, null]);
    recoverExports(a);
    await kick(a);
    assert.equal(posts(m).length, 1);
    assert.equal(trackerInfoOfWork(a, w.id).exports[0]?.status, "created");
  } finally {
    a.db.prepare = prepare;
  }
});

test("ORB-236 reject: 시크릿 저장소에서 인증을 읽는 사이 스위치를 끄면 보내지 않는다(바깥 요청 바로 앞에서 다시 봄)", async () => {
  const a = appOf();
  const m = await gitlabMock((s) => s.method === "POST" ? { status: 201, body: { number: 5, html_url: "https://github.com/o/slow/issues/5" } } : { status: 404 });
  mocks.push(m);
  githubBase = m.base;
  let t = addTracker(a, { projectId: project(a, "시크릿 저장소 느림"), kind: "github", auth: "token", repo: "o/slow" }, "test");
  await setTrackerSecret(a, t.id, "token", "fake-gh-token-SLOWVAULT1", "test");
  t = updateTracker(a, t.id, getTracker(a, t.id).version, { exportNew: true }, "test");
  const vault = a.vault;
  let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
  let reading!: () => void; const inVault = new Promise<void>((r) => { reading = r; });
  a.vault = { ...vault, get: async (ref: string) => { reading(); await gate; return vault.get(ref); } };
  const w = tx(a.db, () => { const w = createWork(a, { projectId: t.projectId, title: "느린 시크릿 저장소", source: "local" }, "test"); exportNewWork(a, w.id, "chat"); return w; });
  await inVault;
  a.vault = vault;
  updateTracker(a, t.id, getTracker(a, t.id).version, { exportNew: false }, "test");
  release();
  await kick(a);
  assert.equal(m.seen.filter((s) => s.method === "POST").length, 0, "시크릿 저장소를 읽는 사이 끈 스위치를 무시하고 보냈다");
  assert.deepEqual([trackerInfoOfWork(a, w.id).exports[0]!.status, trackerInfoOfWork(a, w.id).exports[0]!.reason], ["failed", OFF_REASON]);
});

test("ORB-236 GitLab 이 201(만듦)로 답한 뒤 본문이 끊기면 '못 만듦'이 아니라 '만들었는지 모름' - 다시 보내지 않는다", async () => {
  const a = appOf();
  let posts = 0;
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (req.method !== "POST") { res.writeHead(404); res.end(); return; }
      posts++;
      res.writeHead(201, { "content-type": "application/json", "content-length": "200" });
      res.write('{"iid": 3, "web_');
      setTimeout(() => res.destroy(), 10);
    });
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", () => ok()));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    let t = addTracker(a, { projectId: project(a, "끊김"), kind: "gitlab", baseUrl: base, projectPath: "grp/app", tokenEnv: "ORBIT_GL_TOKEN" }, "test");
    t = updateTracker(a, t.id, t.version, { exportNew: true }, "test");
    const w = tx(a.db, () => { const w = createWork(a, { projectId: t.projectId, title: "끊긴 응답", source: "local" }, "test"); exportNewWork(a, w.id, "chat"); return w; });
    await kick(a);
    await kick(a);
    const e = trackerInfoOfWork(a, w.id).exports[0]!;
    assert.equal(e.status, "unknown", `201 뒤 끊김을 ${e.status} 로 적었다`);
    assert.equal(posts, 1, "모름인데 다시 보냈다");
  } finally { srv.closeAllConnections(); await new Promise<void>((ok) => srv.close(() => ok())); }
});

test("ORB-236 reject: 시크릿 저장소를 읽는 사이 평문 http 허용을 끄면 옛 설정으로 보내지 않는다 - 새 설정으로 다시 읽고 막힘", async () => {
  const a = appOf();
  let t = addTracker(a, { projectId: project(a, "평문"), kind: "gitlab", auth: "token", baseUrl: "http://gitlab.example", projectPath: "grp/app", allowPlainHttp: true }, "test");
  await setTrackerSecret(a, t.id, "token", "fake-gl-token-PLAINHTTP1", "test");
  t = updateTracker(a, t.id, getTracker(a, t.id).version, { exportNew: true }, "test");
  const vault = a.vault;
  let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
  let reading!: () => void; const inVault = new Promise<void>((r) => { reading = r; });
  let first = true;
  a.vault = { ...vault, get: async (ref: string) => { if (first) { first = false; reading(); await gate; } return vault.get(ref); } };
  const w = tx(a.db, () => { const w = createWork(a, { projectId: t.projectId, title: "평문", source: "local" }, "test"); exportNewWork(a, w.id, "chat"); return w; });
  await inVault;
  updateTracker(a, t.id, getTracker(a, t.id).version, { allowPlainHttp: false }, "test");
  release();
  await kick(a);
  a.vault = vault;
  assert.deepEqual(plainSends, [], "평문 http 허용을 끈 뒤 옛 설정으로 토큰을 보냈다");
  const e = trackerInfoOfWork(a, w.id).exports[0]!;
  assert.equal(e.status, "failed");
  assert.match(e.reason ?? "", /평문|http/);
});

test("ORB-236 reject: 트래커를 뗐다가 같은 대상에 다시 붙여도 내보낸 이슈를 다시 들이지 않는다(같은 프로젝트·같은 대상으로 알아봄)", async () => {
  const a = appOf();
  const row = (id: string, key: string) => ({ id, key, fields: { summary: key, description: null, status: { statusCategory: { key: "new" } }, updated: "2026-11-15T00:00:00.000+0000", labels: [], assignee: null } });
  const m = await jira(undefined, [row("10007", "EX-7")]);
  const t1 = jiraTracker(a, m.base);
  incident(a, t1.projectId);
  await kick(a);
  await removeTracker(a, t1.id, "test");
  const t2 = addTracker(a, { projectId: t1.projectId, kind: "jira", baseUrl: m.base, projectKey: "EX", emailEnv: "ORBIT_JIRA_EMAIL", tokenEnv: "ORBIT_JIRA_TOKEN" }, "test");
  assert.notEqual(t2.id, t1.id);
  const r = await syncTracker(a, t2.id, "test");
  assert.equal(r.status, "ok", r.message);
  assert.equal(r.created, 0, "다시 붙인 트래커가 내보낸 이슈를 중복 이슈로 들였다");
  // 다른 프로젝트에 같은 Jira 를 붙이면 그 프로젝트는 그대로 들여온다(그 프로젝트가 내보낸 이슈가 아니다).
  const other = addTracker(a, { projectId: project(a, "다른 프로젝트"), kind: "jira", baseUrl: m.base, projectKey: "EX", emailEnv: "ORBIT_JIRA_EMAIL", tokenEnv: "ORBIT_JIRA_TOKEN" }, "test");
  assert.equal((await syncTracker(a, other.id, "test")).created, 1);
});

test("ORB-236 reject: 같은 Jira 사이트를 프로젝트 키와 JQL 로 함께 붙여도 내보낸 이슈를 JQL 연결이 다시 들이지 않는다(이슈 id 는 사이트 안에서 하나)", async () => {
  const a = appOf();
  const row = (id: string, key: string) => ({ id, key, fields: { summary: key, description: null, status: { statusCategory: { key: "new" } }, updated: "2026-11-15T00:00:00.000+0000", labels: [], assignee: null } });
  const m = await jira(undefined, [row("10007", "EX-7"), row("10008", "EX-8")]);
  const t = jiraTracker(a, m.base);
  incident(a, t.projectId);
  await kick(a);
  const q = addTracker(a, { projectId: t.projectId, kind: "jira", baseUrl: m.base, jql: "project = EX AND labels = orbit", emailEnv: "ORBIT_JIRA_EMAIL", tokenEnv: "ORBIT_JIRA_TOKEN" }, "test");
  assert.notEqual(q.sourceKey, t.sourceKey);
  const r = await syncTracker(a, q.id, "test");
  assert.equal(r.status, "ok", r.message);
  assert.equal(r.created, 1, "JQL 연결이 Orbit 이 만든 EX-7 을 중복 이슈로 들였다(또는 EX-8 까지 막았다)");
});

test("ORB-236 Orbit 주소를 모르면(데몬 파일 없음·이 PC 밖 주소) 링크를 지어내지 않는다 - 이슈 표시는 그대로", async () => {
  const a = appOf();
  const m = await jira();
  const t = jiraTracker(a, m.base);
  const send = async () => { const w = tx(a.db, () => { const w = createWork(a, { projectId: t.projectId, title: "주소 모름", source: "local" }, "test"); exportNewWork(a, w.id, "chat"); return w; }); await kick(a); return [w.id, posts(m).at(-1)!] as const; };
  const [w1, p1] = await send();
  assert.ok(description(p1).includes(markerOf(w1)));
  assert.equal(/https?:\/\//.test(description(p1)), false, "Orbit 주소를 모르는데 링크를 지어냈다");
  writeFileSync(join(a.home, "daemon.json"), JSON.stringify({ url: "http://orbit.corp.example:4747" }));
  const [, p2] = await send();
  assert.equal(description(p2).includes("orbit.corp.example"), false, "이 PC 밖 주소를 Orbit 링크로 보냈다");
});

test("ORB-236 reject: 보내기 줄이 끝나는 순간 들어온 이슈도 보낸다(대기 줄에 남겨 두지 않음)", async () => {
  const a = appOf();
  const m = await jira();
  const t = jiraTracker(a, m.base);
  let w = "";
  const p = kick(a); // 빈 줄로 한 바퀴 - 끝나는 순간에 새 일감이 들어온다
  queueMicrotask(() => { w = tx(a.db, () => { const x = createWork(a, { projectId: t.projectId, title: "끝나는 순간", source: "local" }, "test"); exportNewWork(a, x.id, "chat"); return x.id; }); });
  await p;
  for (let i = 0; i < 100 && ["pending", "sending"].includes(trackerInfoOfWork(a, w).exports[0]!.status); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(trackerInfoOfWork(a, w).exports[0]!.status, "created", "끝나는 순간 들어온 이슈가 대기 줄에 남았다");
  assert.equal(posts(m).length, 1);
});
