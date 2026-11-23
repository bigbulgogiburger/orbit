// 모든 바깥 요청은 로컬 모의 Jira 로만. 저장소 전체·반환값·이벤트에서 가짜 인증 값이 새지 않는지 본다.
import assert from "node:assert/strict";
import test, { after, afterEach } from "node:test";
import { doctorReport, doctorText } from "../../src/cli/doctor.ts";
import { all, run } from "../../src/core/db.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { getWork, listWork } from "../../src/org/work.ts";
import { childEnv, forwardBlockReason } from "../../src/runner/secrets.ts";
import { importHostChange } from "../../src/tracker/hostchange.ts";
import { MAX_PAGES, adfText, jiraRequest, normalizeJiraUrl } from "../../src/tracker/jira.ts";
import { addTracker, commentOnWork, getTracker, probeJiraTracker, removeTracker, syncTracker, trackerInfoOfWork, updateTracker } from "../../src/tracker/tracker.ts";
import { mintLoginToken } from "../../src/web/auth.ts";
import { cleanupAll } from "../runner/helpers.ts";
import { type Mock, type Seen, dumpDb, gitlabMock, project, trackerApp } from "./helpers.ts";

const EMAIL = "fake-jira-user@example.test";
const TOKEN = "fakeJiraApiCredential1234567890";
const BASIC = Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64");
const env = { ORBIT_JIRA_EMAIL: EMAIL, ORBIT_JIRA_TOKEN: TOKEN };
const mocks: Mock[] = [];
const apps: ReturnType<typeof trackerApp>[] = [];
afterEach(() => { for (const m of mocks) assert.deepEqual(m.seen.filter((s) => s.method !== "GET"), [], "Jira 로 쓰기 요청이 나갔다"); });
after(async () => {
  for (const m of mocks) await m.close();
  for (const a of apps) a.db.close();
  cleanupAll();
});
const appOf = (e: NodeJS.ProcessEnv = env) => { const a = trackerApp({ env: e }); apps.push(a); return a; };
const doc = (s: string) => ({ type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: s }] }] });
function row(n = 1, fields: Record<string, unknown> = {}) {
  return { id: String(1000 + n), key: `EX-${n}`, fields: { summary: `이슈 ${n}`, description: doc(`본문 ${n}`), status: { statusCategory: { key: "new" } }, updated: "2026-10-19T00:00:00.000+0000", labels: ["bug"], assignee: { displayName: "담당자" }, ...fields } };
}
const page = (rows: unknown[] = [], extra: Record<string, unknown> = {}) => ({ isLast: true, issues: rows, ...extra });
// 동기화는 검색 전에 계정(myself)·프로젝트(project/EX)를 확인한다 — 기본은 둘 다 정상으로 답하고, access:false 면 reply 가 직접 답한다.
async function mock(reply: (s: Seen) => { status: number; body?: unknown; headers?: Record<string, string> }, o: { access?: boolean } = {}) {
  const access = o.access ?? true;
  const m = await gitlabMock((s) => {
    if (s.method !== "GET") return { status: 405, body: { error: "writes forbidden" } };
    const path = new URL(s.url, "http://127.0.0.1").pathname;
    if (access && path === "/rest/api/3/myself") return { status: 200, body: { accountId: "fake-account", active: true } };
    if (access && path === "/rest/api/3/project/EX") return { status: 200, body: { id: "10000", key: "EX" } };
    return reply(s);
  });
  mocks.push(m);
  return m;
}
const searches = (m: Mock) => m.seen.filter((s) => s.url.startsWith("/rest/api/3/search/jql"));
let projectSeq = 0;
function attach(a: ReturnType<typeof appOf>, base: string, extra: Record<string, unknown> = {}) {
  return addTracker(a, { projectId: project(a, `Jira 시험 ${++projectSeq}`), kind: "jira", baseUrl: base, projectKey: "EX", emailEnv: "ORBIT_JIRA_EMAIL", tokenEnv: "ORBIT_JIRA_TOKEN", ...extra }, "test");
}
function noSecrets(value: unknown) {
  const s = typeof value === "string" ? value : JSON.stringify(value);
  for (const secret of [EMAIL, TOKEN, BASIC, encodeURIComponent(EMAIL), TOKEN.slice(5, 21)]) assert.equal(s.includes(secret), false, "인증 값이 저장·반환 출구에 남았다");
}
function snapshot(a: ReturnType<typeof appOf>) {
  return JSON.stringify({ work: all(a.db, "SELECT * FROM work_items ORDER BY id"), links: all(a.db, "SELECT * FROM tracker_items ORDER BY work_item_id"), cursor: all(a.db, "SELECT cursor, last_sync_at FROM trackers ORDER BY id") });
}

test("Jira 설정: Cloud 루트만·프로젝트 키 또는 JQL 하나·인증은 ORBIT_ 이름 두 개", () => {
  assert.equal(normalizeJiraUrl("https://example.atlassian.net/"), "https://example.atlassian.net");
  for (const s of ["https://example.atlassian.net.evil.test", "https://example.atlassian.net/path", "https://u:p@example.atlassian.net", "https://example.atlassian.net?", "https://example.atlassian.net#", "http://example.atlassian.net", "https://example.atlassian.net:8443", "file:///tmp"]) assert.equal(normalizeJiraUrl(s), null, s);
  const a = appOf();
  const pid = project(a);
  const input = { projectId: pid, kind: "jira", baseUrl: "https://example.atlassian.net", projectKey: "EX", ...{ emailEnv: "ORBIT_JIRA_EMAIL", tokenEnv: "ORBIT_JIRA_TOKEN" } };
  for (const change of [{ emailEnv: EMAIL }, { tokenEnv: TOKEN }, { tokenEnv: "JIRA_TOKEN" }, { emailEnv: undefined }, { emailEnv: "ORBIT_JIRA_TOKEN" }, { projectKey: undefined }, { jql: "project = EX" }, { projectKey: 'EX" OR 1=1' }, { allowPlainHttp: true }]) assert.throws(() => addTracker(a, { ...input, ...change }, "test"));
  const t = addTracker(a, input, "test");
  assert.equal(t.emailPresent, true);
  assert.equal(t.tokenPresent, true);
  assert.equal(t.sourceKey, "jira:example.atlassian.net/EX");
  const q = addTracker(a, { ...input, projectKey: undefined, jql: "project = EX AND labels = bug" }, "test");
  assert.match(q.sourceKey, /\/jql-[0-9a-f]{64}$/);
  assert.equal(q.config.jql, "project = EX AND labels = bug");
  assert.throws(() => updateTracker(a, t.id, t.version, { emailEnv: EMAIL }, "test"));
  assert.throws(() => updateTracker(a, t.id, t.version, { tokenEnv: null }, "test"));
  noSecrets(dumpDb(a));
});

test("Jira probe: Basic 머리로 myself·serverInfo·project GET, 인증 계정 본문은 버림·가린 서버 판만 마지막 결과", async () => {
  const m = await mock((s) => s.url === "/rest/api/3/myself" ? { status: 200, body: { accountId: "fake-account", active: true, emailAddress: EMAIL, displayName: TOKEN } }
    : s.url === "/rest/api/3/project/EX" ? { status: 200, body: { id: "10000", key: "EX", name: TOKEN } }
    : { status: 200, body: { deploymentType: "Cloud", version: `1001.${EMAIL}.${TOKEN}.${BASIC}` } }, { access: false });
  const a = appOf();
  const t = attach(a, m.base);
  const p = await probeJiraTracker(a, t.id, "test");
  assert.equal(p.ok, true, p.message);
  assert.equal(p.readOnly, true);
  assert.deepEqual(m.seen.map((s) => s.url), ["/rest/api/3/myself", "/rest/api/3/serverInfo", "/rest/api/3/project/EX"]);
  for (const s of m.seen) { assert.equal(s.headers.authorization, `Basic ${BASIC}`); assert.equal(s.body, ""); noSecrets(s.url); }
  assert.deepEqual(getTracker(a, t.id).lastJiraProbe, p);
  noSecrets(p);
  noSecrets(getTracker(a, t.id));
  noSecrets(dumpDb(a));
});

for (const [status, reason] of [[401, /인증 실패/], [403, /권한 없음/], [404, /사이트/], [429, /속도 제한.*Retry-After 17초/], [500, /서버 오류/], [503, /서버 오류/], [302, /넘기려/]] as const) test(`Jira probe ${status}: 원인 기록·오류 본문 비밀 0·GET 외 요청 0`, async () => {
  const m = await mock(() => ({ status, body: { error: `${EMAIL} ${TOKEN}` }, headers: { "retry-after": "17", location: "http://127.0.0.1:1/stolen" } }), { access: false });
  const a = appOf();
  const p = await probeJiraTracker(a, attach(a, m.base).id, "test");
  assert.equal(p.ok, false);
  assert.match(p.message, reason);
  assert.equal(m.seen.length, 1);
  noSecrets(p);
  noSecrets(dumpDb(a));
});

test("Jira probe: 이메일·토큰 없음 또는 잘못된 값은 요청 0, 연결 실패·깨진 JSON·필드 누락은 실패", async () => {
  const m = await mock(() => ({ status: 200, body: { accountId: "a", active: true } }), { access: false });
  for (const e of [{},{ ORBIT_JIRA_EMAIL: EMAIL }, { ORBIT_JIRA_TOKEN: TOKEN }, { ...env, ORBIT_JIRA_EMAIL: "wrong" }, { ...env, ORBIT_JIRA_TOKEN: "x" }]) {
    const a = appOf(e);
    const t = attach(a, m.base);
    const p = await probeJiraTracker(a, t.id, "test");
    assert.equal(p.ok, false);
    assert.equal((await syncTracker(a, t.id, "test")).status, "failed");
    noSecrets(dumpDb(a));
  }
  assert.equal(m.seen.length, 0);
  const a = appOf();
  const p = await probeJiraTracker(a, attach(a, "http://127.0.0.1:1").id, "test");
  assert.equal(p.ok, false);
  assert.match(p.message, /연결/);
  for (const body of ["{not-json", {}, { active: true }, { accountId: "a", active: false }]) {
    const b = await mock(() => ({ status: 200, body }), { access: false });
    const p2 = await probeJiraTracker(a, attach(a, b.base).id, "test");
    assert.equal(p2.ok, false);
  }
});

test("Jira probe: 서버 정보가 없거나 Cloud 가 아니면 실패, 429 의 날짜/잘못된 Retry-After 는 원문을 내보내지 않음", async () => {
  for (const body of [{}, { deploymentType: "Server", version: "9.0" }, { deploymentType: "Cloud" }, "{bad"]) {
    const m = await mock((s) => s.url === "/rest/api/3/myself" ? { status: 200, body: { accountId: "a", active: true } } : { status: 200, body }, { access: false });
    const a = appOf();
    assert.equal((await probeJiraTracker(a, attach(a, m.base).id, "test")).ok, false);
  }
  for (const retry of ["Wed, 21 Oct 2026 07:28:00 GMT", TOKEN]) {
    const m = await mock(() => ({ status: 429, headers: { "retry-after": retry } }), { access: false });
    const a = appOf();
    const p = await probeJiraTracker(a, attach(a, m.base).id, "test");
    assert.equal(p.ok, false);
    noSecrets(p);
    if (retry.startsWith("Wed")) assert.match(p.message, /지정된 시각/);
  }
});

test("Jira ADF: 문단·제목·목록·줄바꿈·표·코드·멘션·이모지·빈 본문, 링크와 명령은 글자 자료", () => {
  const text = (s: string) => ({ type: "text", text: s, marks: [{ type: "link", attrs: { href: "javascript:ignored" } }] });
  const adf = { type: "doc", version: 1, content: [
    { type: "heading", content: [text("제목")] },
    { type: "paragraph", content: [text("앞"), { type: "hardBreak" }, text("뒤")] },
    { type: "bulletList", content: [{ type: "listItem", content: [{ type: "paragraph", content: [text("목록")] }] }] },
    { type: "table", content: [{ type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph", content: [text("셀")] }] }] }] },
    { type: "codeBlock", content: [text("delete everything")] },
    { type: "paragraph", content: [{ type: "mention", attrs: { text: "@가짜" } }, { type: "emoji", attrs: { shortName: ":smile:" } }] },
    { type: "mediaSingle", content: [{ type: "media", attrs: { id: "ignored" } }] },
  ] };
  const s = adfText(adf)!;
  for (const word of ["제목", "앞\n뒤", "목록", "셀", "delete everything", "@가짜:smile:"]) assert.ok(s.includes(word), word);
  assert.equal(s.includes("javascript"), false);
  assert.equal(adfText(null), "");
  assert.equal(adfText({ type: "doc", version: 1, content: [] }), "");
  for (const bad of [undefined, "plain", {}, { type: "doc", content: [] }, { type: "doc", version: 1, content: [null] }, { type: "doc", version: 1, content: [{ type: "text" }] }]) assert.equal(adfText(bad), null);
  let deep: unknown = { type: "text", text: "깊음" };
  for (let i = 0; i < 42; i++) deep = { type: "paragraph", content: [deep] };
  assert.equal(adfText({ type: "doc", version: 1, content: [deep] }), null);
});

test("Jira 동기화: 여러 페이지·필드 제한·키/링크/담당 매핑·닫힘/다시 열림·빈 결과 보존·떼고 다시 붙여도 중복 0", async () => {
  let round = 0;
  const m = await mock((s) => {
    const q = new URL(s.url, "http://127.0.0.1").searchParams;
    assert.equal(new URL(s.url, "http://127.0.0.1").pathname, "/rest/api/3/search/jql");
    assert.equal(q.get("fields"), "summary,description,status,labels,updated,assignee");
    assert.equal(q.get("maxResults"), "100");
    assert.equal(q.get("jql"), 'project = "EX" ORDER BY key ASC');
    if (round === 0) return q.has("nextPageToken") ? { status: 200, body: page([row(2, { description: null, assignee: null })]) } : { status: 200, body: page([row()], { isLast: false, nextPageToken: "fake-next" }) };
    if (round === 1) return { status: 200, body: page([row(1, { summary: "바뀜", status: { statusCategory: { key: "done" } } }), row(3, { status: { statusCategory: { key: "done" } } })]) };
    if (round === 2) return { status: 200, body: page([row(1, { status: { statusCategory: { key: "indeterminate" } } })]) };
    return { status: 200, body: page() };
  });
  const a = appOf();
  let t = attach(a, m.base);
  assert.equal((await syncTracker(a, t.id, "test")).created, 2);
  const w = listWork(a).find((w) => w.externalRef === `${t.sourceKey}#EX-1`)!;
  assert.equal(w.source, "jira");
  assert.equal(w.body, "본문 1");
  assert.equal(w.assigneeAgentId, null);
  assert.equal(trackerInfoOfWork(a, w.id).url, `${m.base}/browse/EX-1`);
  assert.equal(trackerInfoOfWork(a, w.id).externalAssignee, "담당자");
  assert.equal(trackerInfoOfWork(a, w.id).externalKey, "EX-1");
  round = 1;
  assert.equal((await syncTracker(a, t.id, "test")).closed, 1);
  assert.equal(getWork(a, w.id).status, "todo");
  assert.equal(listWork(a).length, 2, "닫힌 새 이슈를 가져왔다");
  assert.equal(listNotifications(a).filter((n) => n.kind === "tracker.closed").length, 1);
  round = 2;
  assert.equal((await syncTracker(a, t.id, "test")).reopened, 1);
  removeTracker(a, t.id, "test");
  t = addTracker(a, { projectId: w.projectId, kind: "jira", baseUrl: m.base, projectKey: "EX", emailEnv: "ORBIT_JIRA_EMAIL", tokenEnv: "ORBIT_JIRA_TOKEN" }, "test");
  assert.equal((await syncTracker(a, t.id, "test")).created, 0);
  round = 3;
  const before = snapshot(a);
  assert.equal((await syncTracker(a, t.id, "test")).status, "ok");
  assert.equal(listWork(a).length, 2);
  const after = JSON.parse(snapshot(a)) as { work: unknown; links: unknown };
  const previous = JSON.parse(before) as { work: unknown; links: unknown };
  assert.deepEqual(after.work, previous.work);
  assert.deepEqual(after.links, previous.links);
});

// UAT35-02: 진짜 Jira Cloud 는 틀린 토큰을 익명으로 보고 myself 는 401, 검색은 200 빈 결과를 준다.
// UAT35-01: 없는(또는 볼 수 없는) 프로젝트의 검색도 200 빈 결과다. 둘 다 "가져올 것 없음" 성공이 아니라 실패여야 한다.
for (const [name, myself, project, reason] of [
  ["틀린 인증(익명 검색 200)", { status: 401 }, { status: 200, body: { key: "EX" } }, /인증 실패/],
  ["비활성 계정", { status: 200, body: { accountId: "a", active: false } }, { status: 200, body: { key: "EX" } }, /계정 정보/],
  ["없는 프로젝트", { status: 200, body: { accountId: "a", active: true } }, { status: 404 }, /프로젝트 EX 를 찾지 못했거나/],
  ["다른 프로젝트 응답", { status: 200, body: { accountId: "a", active: true } }, { status: 200, body: { key: "OTHER" } }, /프로젝트 EX 확인 응답/],
] as const) test(`Jira 동기화·probe ${name}: 빈 검색 결과를 성공으로 치지 않고 검색 전에 멈춘다(UAT35)`, async () => {
  let broken = false;
  const m = await mock((s) => {
    const path = new URL(s.url, "http://127.0.0.1").pathname;
    if (path === "/rest/api/3/myself") return broken ? myself : { status: 200, body: { accountId: "a", active: true } };
    if (path === "/rest/api/3/project/EX") return broken ? project : { status: 200, body: { key: "EX" } };
    if (path === "/rest/api/3/serverInfo") return { status: 200, body: { deploymentType: "Cloud", version: "1001.0.0" } };
    return { status: 200, body: page(broken ? [] : [row()]) };
  }, { access: false });
  const a = appOf();
  const t = attach(a, m.base);
  assert.equal((await syncTracker(a, t.id, "test")).created, 1);
  const before = snapshot(a);
  broken = true;
  const searched = searches(m).length;
  const r = await syncTracker(a, t.id, "test");
  assert.equal(r.status, "failed", r.message);
  assert.match(r.message, reason);
  assert.equal(searches(m).length, searched, "계정·프로젝트 확인에 실패했는데 검색했다");
  assert.equal(snapshot(a), before, "실패가 이슈·cursor·마지막 성공 시각을 바꿨다");
  const p = await probeJiraTracker(a, t.id, "test");
  assert.equal(p.ok, false, "연결 확인이 성공으로 보였다");
  assert.match(p.message, reason);
  noSecrets(dumpDb(a));
});

test("Jira JQL 방식: 프로젝트 확인 요청 없이 계정만 확인하고 검색한다", async () => {
  const m = await mock(() => ({ status: 200, body: page([row()]) }));
  const a = appOf();
  const t = attach(a, m.base, { projectKey: undefined, jql: "project = EX AND labels = bug" });
  assert.equal((await syncTracker(a, t.id, "test")).created, 1);
  assert.deepEqual(m.seen.map((s) => new URL(s.url, "http://127.0.0.1").pathname), ["/rest/api/3/myself", "/rest/api/3/search/jql"]);
});

test("Jira GET 전용: 댓글·바깥 변경·HTTP 쓰기 메서드를 네트워크 전에 차단", async () => {
  const m = await mock(() => ({ status: 200, body: page([row()]) }));
  const a = appOf();
  const t = attach(a, m.base);
  await syncTracker(a, t.id, "test");
  const w = listWork(a)[0]!;
  run(a.db, "UPDATE work_items SET status = 'in_review' WHERE id = ?", w.id);
  assert.equal(trackerInfoOfWork(a, w.id).commentable, false);
  const before = m.seen.length;
  await assert.rejects(() => commentOnWork(a, w.id, "쓰면 안 됨", "test"), /읽기만/);
  await assert.rejects(() => importHostChange(a, t.id, "1", "test"), /이슈만/);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const r = await jiraRequest(m.base, "/rest/api/3/myself", { email: EMAIL, token: TOKEN }, { method });
    assert.equal(r.ok, false);
    if (!r.ok) assert.equal(r.code, "READ_ONLY");
  }
  // 프로젝트 확인 경로는 project/<키> 하나만 — 하위 경로·질의·소문자·다른 API 는 네트워크 전에 거절
  for (const path of ["/rest/api/3/project/EX/role", "/rest/api/3/project/EX?expand=lead", "/rest/api/3/project/ex", "/rest/api/3/project/", "/rest/api/3/issue/EX-1/comment", "/rest/api/3/project/EX/../../issue"]) {
    const r = await jiraRequest(m.base, path, { email: EMAIL, token: TOKEN });
    assert.equal(r.ok ? "ok" : r.code, "READ_ONLY", path);
  }
  assert.equal(m.seen.length, before);
});

test("Jira 비밀: 제목·ADF·라벨·담당·알림·DB·응답·doctor·자식 환경에 이메일/토큰/Basic/잘린 조각 0", async () => {
  let closed = false;
  const secret = `${EMAIL} ${TOKEN} ${BASIC} ${encodeURIComponent(EMAIL)} ${TOKEN.slice(5, 21)}`;
  const m = await mock(() => ({ status: 200, body: page([row(1, { summary: secret, description: doc(`${secret}\n\n${TOKEN.slice(0, 9)}\u200b${TOKEN.slice(9)}\n${"한".repeat(30_000)}`), labels: [secret], assignee: { displayName: secret }, status: { statusCategory: { key: closed ? "done" : "new" } } })]) }));
  const a = appOf();
  const t = attach(a, m.base);
  noSecrets(await syncTracker(a, t.id, "test"));
  const w = listWork(a)[0]!;
  assert.ok(Buffer.byteLength(w.body) <= 64 * 1024);
  assert.match(w.body, /여기서 잘랐어요/);
  closed = true;
  noSecrets(await syncTracker(a, t.id, "test"));
  noSecrets(listWork(a));
  noSecrets(trackerInfoOfWork(a, w.id));
  noSecrets(dumpDb(a));
  const report = await doctorReport(a, a.home, env);
  const out = `${doctorText(report)}\n${JSON.stringify(report)}`;
  noSecrets(out);
  assert.match(out, /ORBIT_JIRA_EMAIL/);
  assert.ok(report.egress.some((e) => e.to === new URL(m.base).host && /읽기만/.test(e.when)));
  noSecrets(childEnv(env));
  for (const name of ["ORBIT_JIRA_EMAIL", "ORBIT_JIRA_TOKEN", "JIRA_TOKEN", "ATLASSIAN_TOKEN"]) assert.ok(forwardBlockReason(name) !== null);
});

test("RVP13-2 tracker import masks Orbit credentials before inserting or updating a multiline body", async () => {
  const a = appOf();
  const token = mintLoginToken(a, "test");
  const shaped = "J".repeat(32);
  let revision = 1;
  const m = await mock(() => ({ status: 200, body: page([row(1, {
    summary: `Issue ${token}`,
    description: doc(`Line ${revision}: ${token}\nhttp://127.0.0.1:4747/login?t=${shaped}\nLast line`),
  })]) }));
  const t = attach(a, m.base);
  for (const key of ["created", "updated"] as const) {
    const sync = await syncTracker(a, t.id, "test");
    assert.equal(sync[key], 1);
    const stored = all<{ title: string; body: string }>(a.db, "SELECT title, body FROM work_items");
    assert.equal(stored.length, 1);
    assert.equal(stored[0]?.title, "Issue ***");
    assert.equal(stored[0]?.body.includes(token) || stored[0]?.body.includes(shaped), false);
    assert.equal(stored[0]?.body, `Line ${revision}: ***\nhttp://127.0.0.1:4747/login?t=***\nLast line`);
    revision++;
  }
});

const failures: [string, (s: Seen) => { status: number; body?: unknown; headers?: Record<string, string> }][] = [
  ["429", () => ({ status: 429, headers: { "retry-after": "31" }, body: TOKEN })],
  ["5xx", () => ({ status: 503, body: EMAIL })],
  ["JSON", () => ({ status: 200, body: "{bad-json" })],
  ["목록 누락", () => ({ status: 200, body: { isLast: true } })],
  ["종료 표시 누락", () => ({ status: 200, body: { issues: [] } })],
  ["다음 표시 누락", () => ({ status: 200, body: page([row(2)], { isLast: false }) })],
  ["페이지 토큰 반복", () => ({ status: 200, body: page([], { isLast: false, nextPageToken: "same" }) })],
  ["페이지 상한", (s) => ({ status: 200, body: page([], { isLast: false, nextPageToken: `${new URL(s.url, "http://127.0.0.1").searchParams.get("nextPageToken") ?? ""}x` }) })],
  ["둘째 페이지 실패", (s) => new URL(s.url, "http://127.0.0.1").searchParams.has("nextPageToken") ? { status: 500 } : { status: 200, body: page([row(2)], { isLast: false, nextPageToken: "second" }) }],
  ["중복 id", () => ({ status: 200, body: page([row(2), row(2)]) })],
  ["모르는 상태", () => ({ status: 200, body: page([row(2), row(1, { status: { statusCategory: { key: "mystery" } } })]) })],
  // 글자로 바꾸면 허용 목록과 같아 보이는 꼴(["done"]·{toString}) — 글자가 아니면 모르는 상태다(Codex r1)
  ["상태 범주가 배열", () => ({ status: 200, body: page([row(2), row(1, { status: { statusCategory: { key: ["done"] } } })]) })],
  ["상태 범주가 숫자", () => ({ status: 200, body: page([row(2), row(1, { status: { statusCategory: { key: 2 } } })]) })],
  ["잘못된 ADF", () => ({ status: 200, body: page([row(2), row(1, { description: { type: "doc", version: 1, content: [null] } })]) })],
];
for (const key of ["summary", "description", "status", "labels", "updated", "assignee"]) failures.push([`필드 ${key} 누락`, () => {
  const bad = row(); delete (bad.fields as Record<string, unknown>)[key];
  return { status: 200, body: page([row(2), bad]) };
}]);
for (const key of ["id", "key"]) failures.push([`이슈 ${key} 누락`, () => {
  const bad: Record<string, unknown> = row(); delete bad[key];
  return { status: 200, body: page([row(2), bad]) };
}]);
for (const [name, reply] of failures) test(`Jira fail-closed ${name}: 일부 이슈도 만들거나 고치거나 지우지 않음`, async () => {
  let fail = false;
  const m = await mock((s) => fail ? reply(s) : { status: 200, body: page([row()]) });
  const a = appOf();
  const t = attach(a, m.base);
  assert.equal((await syncTracker(a, t.id, "test")).status, "ok");
  const before = snapshot(a);
  fail = true;
  const r = await syncTracker(a, t.id, "test");
  assert.equal(r.status, "failed", r.message);
  assert.equal(r.created, 0);
  assert.equal(snapshot(a), before, "실패 응답이 이슈·연결·마지막 성공 시각·cursor 를 바꿨다");
  assert.equal(getTracker(a, t.id).lastResult?.status, "failed");
  assert.ok(listNotifications(a).some((n) => n.kind === "tracker.sync"));
  if (name === "429") assert.match(r.message, /Retry-After 31초/);
  if (name === "페이지 상한") assert.equal(searches(m).length, MAX_PAGES + 1);
  noSecrets(r);
  noSecrets(dumpDb(a));
});
