import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { all, one, run, openDb } from "../../src/core/db.ts";
import { makeApp } from "../../src/core/app.ts";
import { addPerson, addRepo, setMember } from "../../src/org/projects.ts";
import { main } from "../../src/cli/main.ts";
import { trackerSecretCommand } from "../../src/cli/tracker.ts";
import { createMemoryVault, type Vault } from "../../src/vault/index.ts";
import { clearTrackerSecret, secretRef, setTrackerSecret, trackerSecretPresence } from "../../src/tracker/secrets.ts";
import { addTracker, commentOnWork, ensureTracker, getTracker, listTrackers, probeGithubTracker, probeJiraTracker, probeTracker, removeTracker, syncTracker } from "../../src/tracker/tracker.ts";
import { call, cleanup, client, login, memApp, serve } from "../web/helpers.ts";
import { type Mock, dumpDb, fakeGh, gitlabMock, project, trackerApp } from "./helpers.ts";
import { cleanupAll, tmp, initRepo } from "../runner/helpers.ts";
import { githubRequest, githubView } from "../../src/tracker/github-rest.ts";
import { importHostChange } from "../../src/tracker/hostchange.ts";

const TOKEN = "fake-vault-credential-ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const TOKEN2 = "other-vault-credential-zyxwvutsrqponmlkjihgfedcba";
const EMAIL = "fake-vault-user@example.test";
const values = [TOKEN, TOKEN2, EMAIL, Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64")];
const mocks: Mock[] = [];
const apps: ReturnType<typeof trackerApp>[] = [];
const nativeFetch = globalThis.fetch;
let githubBase = "";
before(() => {
  globalThis.fetch = (input, init) => {
    const url = String(input);
    if (url.startsWith("https://api.github.com/") && githubBase) {
      // 동기 git 이 모의 서버와 fetch 의 이벤트 루프를 같이 막는다. 닫히는 소켓을 다시 쓰지 않는다.
      const headers = new Headers(init?.headers);
      headers.set("connection", "close");
      return nativeFetch(url.replace("https://api.github.com", githubBase), { ...init, headers });
    }
    assert.ok(url.startsWith("http://127.0.0.1:"), "실제 호스트 요청 금지");
    return nativeFetch(input, init);
  };
});
after(async () => { globalThis.fetch = nativeFetch; for (const m of mocks) await m.close(); for (const a of apps) a.db.close(); await cleanup(); cleanupAll(); });
const noSecrets = (s: string): void => { for (const v of values) assert.equal(s.includes(v), false, "인증 값이 출구에 남았다"); };
async function server() {
  const m = await gitlabMock((s) => {
    const url = new URL(s.url, "http://127.0.0.1");
    const echo = url.pathname.startsWith("/rest/") ? `${TOKEN} ${EMAIL} ${Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64")}` : TOKEN;
    if (s.method === "POST") return { status: 201, body: { id: 1 } };
    if (url.pathname.startsWith("/repos/")) {
      if (/\/pulls\/2$/.test(url.pathname)) return { status: 200, body: { number: 2, title: TOKEN, user: { login: TOKEN }, state: "open", head: { sha: "a".repeat(40), repo: { full_name: "o/n1" } }, base: { sha: "b".repeat(40), ref: "main", repo: { full_name: "o/n1" } } } };
      if (/\/check-runs$/.test(url.pathname)) return { status: 200, body: { total_count: 1, check_runs: [{ id: 1, head_sha: "a".repeat(40), name: TOKEN, status: "completed", conclusion: "success" }] } };
      if (/\/status$/.test(url.pathname)) return { status: 200, body: { total_count: 0, statuses: [] } };
      if (/\/issues$/.test(url.pathname)) return { status: 200, body: [{ number: 1, title: `제목 ${echo}`, body: echo, labels: [{ name: echo }], html_url: `${m.base}/issue/1`, updated_at: "2026-10-20T00:00:00Z", state: "open" }, { number: 9, pull_request: {}, title: "PR 제외" }] };
      if (/\/issues\/1$/.test(url.pathname)) return { status: 200, body: { number: 1, title: "닫힘", state: "closed" } };
      return { status: 200, body: { id: 1 } };
    }
    if (url.pathname === "/rest/api/3/myself") return { status: 200, body: { accountId: "fake", active: true } };
    if (url.pathname === "/rest/api/3/project/EX") return { status: 200, body: { key: "EX", id: "1" } };
    if (url.pathname === "/rest/api/3/serverInfo") return { status: 200, body: { deploymentType: "Cloud", version: echo } };
    if (url.pathname === "/rest/api/3/search/jql") return { status: 200, body: { isLast: true, issues: [{ id: "1", key: "EX-1", fields: { summary: echo, description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: echo }] }] }, labels: [echo], assignee: { displayName: echo }, updated: "2026-10-20T00:00:00Z", status: { statusCategory: { key: "new" } } } }] } };
    if (/\/version$/.test(url.pathname)) return { status: 200, body: { version: "16.1.0" } };
    if (/\/issues$/.test(url.pathname)) return { status: 200, body: [{ id: 99, iid: 1, title: echo, description: echo, labels: [echo], state: "opened", created_at: "2026-10-19T00:00:00Z", updated_at: "2026-10-20T00:00:00Z", web_url: `${m.base}/issue/1` }] };
    if (/\/projects\/[^/]+$/.test(url.pathname)) return { status: 200, body: { id: 1, path_with_namespace: "g/p", default_branch: "main" } };
    return { status: 200, body: [] };
  });
  mocks.push(m);
  return m;
}

for (const kind of ["github", "gitlab", "jira"] as const) test(`${kind}: 시크릿 저장소 인증 probe·sync, 같은 종류 둘의 인증 분리, DB 전체·응답·감사·알림 비밀 0`, async () => {
  const m = await server();
  if (kind === "github") githubBase = m.base;
  const gh = fakeGh();
  const app = trackerApp({ env: gh.env }); apps.push(app); app.vault = createMemoryVault();
  const p = project(app);
  const add = (n: number) => addTracker(app, { projectId: p, kind, auth: "token", repo: `o/n${n}`, baseUrl: m.base, projectPath: `g/p${n}`, projectKey: `EX${n === 1 ? "" : "2"}` }, "test");
  const a = add(1), b = add(2);
  await setTrackerSecret(app, a.id, "token", TOKEN, "test");
  await setTrackerSecret(app, b.id, "token", TOKEN2, "test");
  if (kind === "jira") { await setTrackerSecret(app, a.id, "email", EMAIL, "test"); await setTrackerSecret(app, b.id, "email", "other@example.test", "test"); }
  const probe = kind === "github" ? await probeGithubTracker(app, a.id, "test") : kind === "jira" ? await probeJiraTracker(app, a.id, "test") : await probeTracker(app, a.id, "test");
  assert.ok(kind === "gitlab" ? "project" in probe && probe.project.state === "available" : "ok" in probe && probe.ok);
  noSecrets(JSON.stringify(probe));
  const synced = await syncTracker(app, a.id, "test");
  assert.equal(synced.status, "ok", synced.message);
  assert.equal(synced.created, 1);
  const start = m.seen.length;
  // 두 번째 Jira 프로젝트는 인증 분리만 본다. 프로젝트 응답은 첫 프로젝트의 대역이다.
  await (kind === "github" ? probeGithubTracker(app, b.id, "test") : kind === "jira" ? probeJiraTracker(app, b.id, "test") : probeTracker(app, b.id, "test"));
  const firstAuth = kind === "jira" ? `Basic ${Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64")}` : kind === "github" ? `Bearer ${TOKEN}` : TOKEN;
  const secondAuth = kind === "jira" ? `Basic ${Buffer.from(`other@example.test:${TOKEN2}`).toString("base64")}` : kind === "github" ? `Bearer ${TOKEN2}` : TOKEN2;
  assert.ok(m.seen.slice(0, start).some((s) => (s.headers.authorization ?? s.headers["private-token"]) === firstAuth));
  assert.ok(m.seen.slice(start).every((s) => (s.headers.authorization ?? s.headers["private-token"]) === secondAuth));
  for (const s of m.seen) noSecrets(s.url + s.body);
  noSecrets(dumpDb(app) + JSON.stringify(listTrackers(app)) + JSON.stringify(synced));
  assert.equal(gh.calls().length, 0, "토큰 인증에서 gh 자식이 실행됐다");
  if (kind !== "jira") {
    const w = one<{ id: string }>(app.db, "SELECT id FROM work_items WHERE project_id = ?", p)!;
    run(app.db, "UPDATE work_items SET status = 'in_review' WHERE id = ?", w.id);
    await commentOnWork(app, w.id, "사람이 누른 댓글", "test");
  }
  if (kind === "github") {
    const viewed = await githubView("o/n1", 1, TOKEN);
    assert.ok(viewed.ok && viewed.issue.state === "closed");
    const repo = initRepo({ "sample.txt": "fake fixture" });
    addRepo(app, { projectId: p, repoDir: repo.dir, actor: "test" });
    const pr = await importHostChange(app, a.id, 2, "test");
    noSecrets(JSON.stringify(pr) + dumpDb(app));
    assert.equal(gh.calls().length, 0, "토큰 PR 읽기에서 gh 가 실행됐다");
  }
  await clearTrackerSecret(app, a.id, "token", "test");
  assert.equal(getTracker(app, a.id).tokenPresent, false);
  assert.equal((await syncTracker(app, a.id, "test")).status, "failed");
  await removeTracker(app, b.id, "test");
  assert.equal(await app.vault.get(secretRef(b.id, "token")), null);
});

for (const [kind, auth] of [["github", "gh"], ["gitlab", "none"], ["gitlab", "env"], ["jira", "env"]] as const)
test(`기존 ${kind}/${auth}: probe·sync 유지, 인증은 HTTP 머리 또는 gh 자체 로그인`, async () => {
  const m = await server();
  const gh = fakeGh({ ORBIT_GL_TOKEN: TOKEN, ORBIT_JIRA_TOKEN: TOKEN, ORBIT_JIRA_EMAIL: EMAIL });
  gh.setIssues("o/n", [{ number: 1, title: "기존 이슈", body: "본문", state: "OPEN", labels: [], updatedAt: "2026-10-20T00:00:00Z", url: "https://github.com/o/n/issues/1" }]);
  const app = trackerApp({ env: gh.env }); apps.push(app); app.vault = createMemoryVault();
  const t = addTracker(app, { projectId: project(app), kind, auth, repo: "o/n", baseUrl: m.base, projectPath: "g/p", projectKey: "EX", ...(auth === "env" ? { tokenEnv: kind === "jira" ? "ORBIT_JIRA_TOKEN" : "ORBIT_GL_TOKEN", ...(kind === "jira" ? { emailEnv: "ORBIT_JIRA_EMAIL" } : {}) } : {}) }, "test");
  const probe = kind === "github" ? await probeGithubTracker(app, t.id, "test") : kind === "jira" ? await probeJiraTracker(app, t.id, "test") : await probeTracker(app, t.id, "test");
  assert.ok(kind === "gitlab" ? "project" in probe && probe.project.state === "available" : "ok" in probe && probe.ok);
  noSecrets(JSON.stringify(probe));
  assert.equal((await syncTracker(app, t.id, "test")).status, "ok");
  noSecrets(dumpDb(app));
  if (auth === "none") assert.ok(m.seen.every((s) => s.headers["private-token"] === undefined));
  if (auth === "gh") assert.ok(gh.calls().length >= 2);
});

test("GitHub REST: 넘김·서버 오류·깨진 JSON 은 고정 진단으로 닫으며 토큰을 재전송하지 않는다", async () => {
  for (const status of [302, 401, 500, 200]) {
    const m = await gitlabMock(() => ({ status, body: TOKEN, ...(status === 302 ? { headers: { location: "https://other.example.test" } } : {}) }));
    mocks.push(m); githubBase = m.base;
    const r = await githubRequest("repos/o/n", TOKEN);
    assert.equal(r.ok, false);
    noSecrets(JSON.stringify(r));
    assert.equal(m.seen.length, 1);
  }
});

test("Jira probe 중 인증 교체: 요청에 쓴 옛 인증도 응답·DB 에 가린다", async () => {
  const app = trackerApp(); apps.push(app); app.vault = createMemoryVault();
  let id = "";
  const m = await gitlabMock((s) => {
    if (s.url === "/rest/api/3/myself") return { status: 200, body: { accountId: "fake", active: true } };
    if (s.url === "/rest/api/3/project/EX") return { status: 200, body: { key: "EX" } };
    // 네트워크를 기다리는 동안 다른 요청이 토큰을 바꾼 상황이다. ref 는 그대로다.
    void app.vault.set(secretRef(id, "token"), TOKEN2);
    return { status: 200, body: { deploymentType: "Cloud", version: `${TOKEN} ${EMAIL} ${Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64")}` } };
  });
  mocks.push(m);
  const t = addTracker(app, { projectId: project(app), kind: "jira", auth: "token", baseUrl: m.base, projectKey: "EX" }, "test"); id = t.id;
  await setTrackerSecret(app, id, "token", TOKEN, "test"); await setTrackerSecret(app, id, "email", EMAIL, "test");
  const result = await probeJiraTracker(app, id, "test");
  assert.equal(await app.vault.get(secretRef(id, "token")), TOKEN2);
  noSecrets(JSON.stringify(result) + dumpDb(app));
  const exits = JSON.stringify(result) + dumpDb(app);
  for (let i = 0; i <= TOKEN.length - 12; i++) assert.equal(exits.includes(TOKEN.slice(i, i + 12)), false, "교체 전 토큰의 12자 조각이 남았다");
});

test("웹 비밀: 전체 owner 만 set·clear, CSRF·Origin·Host·본문 크기, 실패 닫힘·삭제 경고", async () => {
  const app = memApp(); app.vault = createMemoryVault();
  const p = project(app);
  const owner = addPerson(app, { name: "전체 주인" }, "test");
  const po = addPerson(app, { name: "프로젝트 주인", role: "approver" }, "test");
  const viewer = addPerson(app, { name: "보는 이", role: "viewer" }, "test");
  setMember(app, p, po.id, "owner", "test");
  const ws = await serve(app), session = await login(app, ws, owner.id), o = client(ws, session);
  const t = addTracker(app, { projectId: p, kind: "github", auth: "token", repo: "o/n" }, "test");
  const path = `/api/trackers/${t.id}/secret`;
  for (const who of [po, viewer]) {
    const c = client(ws, await login(app, ws, who.id));
    assert.equal((await c.put(path, { field: "token", value: TOKEN })).status, 403);
    assert.equal((await c.del(`${path}?field=token`)).status, 403);
    assert.equal((await c.post("/api/trackers", { projectId: p, kind: "github", auth: "token", repo: "o/other" })).status, 403);
  }
  const body = { field: "token", value: TOKEN };
  assert.equal((await call(ws.port, path, { method: "PUT", headers: { cookie: session.cookie, "content-type": "application/json" }, body })).status, 403);
  assert.equal((await call(ws.port, path, { method: "PUT", headers: { cookie: session.cookie, "content-type": "application/json", "x-orbit-csrf": session.csrf, origin: "https://evil.test" }, body })).status, 403);
  assert.equal((await call(ws.port, path, { method: "PUT", host: "evil.test", headers: { cookie: session.cookie }, body })).status, 421);
  assert.equal((await o.put(path, { field: "token", value: "x".repeat(25 * 1024) })).status, 400);
  const r = await o.put(path, body); assert.equal(r.status, 200, r.text); assert.deepEqual(r.json, { field: "token", present: true });
  assert.equal((await o.get(`/api/trackers/${t.id}`)).text.includes(TOKEN), false);
  noSecrets(dumpDb(app) + r.text);
  const working = app.vault;
  app.vault = { status: async () => ({ ok: false, reason: "없음" }), set: async () => { throw Error(TOKEN); }, get: async () => { throw Error(TOKEN); }, delete: async () => { throw Error(TOKEN); } };
  const refused = await o.put(path, body); assert.equal(refused.status, 503); noSecrets(refused.text);
  assert.equal((await o.del(`${path}?field=token`)).status, 503);
  const removed = await o.del(`/api/trackers/${t.id}`); assert.equal(removed.status, 200); assert.match(removed.text, /시크릿 저장소 항목이 남았어요/); noSecrets(dumpDb(app) + removed.text);
  app.vault = working;
});

test("fail-closed: status false 이면 성공하는 set 구현이어도 ref·감사·있음 표시를 만들지 않는다", async () => {
  const app = trackerApp(); apps.push(app);
  const t = addTracker(app, { projectId: project(app), kind: "github", repo: "o/n", auth: "token" }, "test");
  let writes = 0;
  const vault: Vault = { ...createMemoryVault(), status: async () => ({ ok: false, reason: "없음" }), set: async () => { writes++; } };
  app.vault = vault;
  await assert.rejects(setTrackerSecret(app, t.id, "token", TOKEN, "test"));
  assert.equal(writes, 0);
  assert.equal(getTracker(app, t.id).tokenPresent, false);
  noSecrets(dumpDb(app));
});

test("시크릿 저장소 조회 실패는 '없음'이 아니라 '확인 불가'(null) - 칸마다 따로, 응답에 값·예외 원문 없음", async () => {
  const app = memApp(); app.vault = createMemoryVault();
  const p = project(app);
  const owner = addPerson(app, { name: "전체 주인" }, "test");
  const ws = await serve(app), session = await login(app, ws, owner.id), c = client(ws, session);
  const t = addTracker(app, { projectId: p, kind: "jira", auth: "token", baseUrl: "http://127.0.0.1:1", projectKey: "EX" }, "test");
  await setTrackerSecret(app, t.id, "token", TOKEN, "test");
  await setTrackerSecret(app, t.id, "email", EMAIL, "test");
  const working = app.vault;
  app.vault = { ...working, get: async (ref) => { if (ref === secretRef(t.id, "email")) throw Error(`${EMAIL} C:/private/vault/path`); return working.get(ref); } };
  const partial = await trackerSecretPresence(app, getTracker(app, t.id));
  assert.equal(partial.tokenPresent, true);
  assert.equal(partial.emailPresent, null);
  app.vault = { ...working, get: async () => { throw Error(`${TOKEN} C:/private/vault/path`); } };
  const r = await c.get(`/api/trackers/${t.id}`);
  assert.equal(r.status, 200, r.text);
  const got = r.json as { tokenPresent: unknown; emailPresent: unknown };
  assert.equal(got.tokenPresent, null);
  assert.equal(got.emailPresent, null);
  const list = await c.get(`/api/trackers?projectId=${p}`);
  assert.equal((list.json as { trackers: { id: string; tokenPresent: unknown }[] }).trackers.find((x) => x.id === t.id)?.tokenPresent, null);
  noSecrets(r.text + list.text);
  assert.equal((r.text + list.text).includes("private/vault"), false);
  app.vault = working;
});

test("CLI: 비밀 값 argv 거절에서 원문을 되찍지 않고 --auth token 이 별도 인증을 만든다", async () => {
  const app = trackerApp(); apps.push(app);
  const out: string[] = [], err: string[] = [];
  const io = { env: {}, cwd: app.home, out: (s: string) => out.push(s), err: (s: string) => err.push(s) };
  assert.equal(await main(["tracker", "secret", "set", "trk-test", TOKEN], io), 64);
  noSecrets(out.join("") + err.join(""));
  const t = addTracker(app, { projectId: project(app), kind: "jira", auth: "token", baseUrl: "http://127.0.0.1:1", projectKey: "EX" }, "test");
  app.vault = createMemoryVault();
  assert.equal(await trackerSecretCommand(app, "set", t.id, "token", io, async () => TOKEN), 0);
  assert.equal(await trackerSecretCommand(app, "set", t.id, "email", io, async () => EMAIL), 0);
  assert.equal(await app.vault.get(secretRef(t.id, "token")), TOKEN);
  assert.equal(await app.vault.get(secretRef(t.id, "email")), EMAIL);
  assert.equal(await trackerSecretCommand(app, "clear", t.id, "token", io), 0);
  assert.equal(getTracker(app, t.id).tokenPresent, false);
  noSecrets(out.join("") + err.join("") + dumpDb(app));
  const home = tmp("orbit-credential-cli-");
  const disk = makeApp({ home, db: openDb(home), env: {} });
  try {
    ensureTracker(disk);
    const p = project(disk);
    const cliOut: string[] = [];
    const code = await main(["tracker", "add", "github", "--project", p, "--repo", "o/cli", "--auth", "token", "--json"], { ...io, env: { ORBIT_HOME: home }, out: (s) => cliOut.push(s) });
    assert.equal(code, 0, err.join(""));
    assert.equal(JSON.parse(cliOut.join("")).tracker.auth, "token");
  } finally { disk.db.close(); }
});

test("기존 5단계 DB 이주: GitHub gh·GitLab env/none·Jira env, 행과 참조 보존", () => {
  const home = tmp("orbit-cred-migration-");
  let app = makeApp({ home, db: openDb(home), env: {} });
  ensureTracker(app);
  const p = project(app);
  const rows = [
    addTracker(app, { projectId: p, kind: "github", repo: "o/n" }, "test"),
    addTracker(app, { projectId: p, kind: "gitlab", baseUrl: "http://127.0.0.1:1", projectPath: "g/public" }, "test"),
    addTracker(app, { projectId: p, kind: "gitlab", baseUrl: "http://127.0.0.1:1", projectPath: "g/private", tokenEnv: "ORBIT_GL_TOKEN" }, "test"),
    addTracker(app, { projectId: p, kind: "jira", baseUrl: "http://127.0.0.1:1", projectKey: "EX", emailEnv: "ORBIT_JIRA_EMAIL", tokenEnv: "ORBIT_JIRA_TOKEN" }, "test"),
  ];
  app.db.exec("ALTER TABLE trackers DROP COLUMN auth; ALTER TABLE trackers DROP COLUMN token_ref; ALTER TABLE trackers DROP COLUMN email_ref; DELETE FROM schema_steps WHERE module = 'tracker' AND step = 6");
  const before = all(app.db, "SELECT id, source_key, token_env, email_env, config FROM trackers ORDER BY id");
  app.db.close();
  app = makeApp({ home, db: openDb(home), env: {} });
  try {
    ensureTracker(app);
    assert.deepEqual(rows.map((t) => getTracker(app, t.id).auth), ["gh", "none", "env", "env"]);
    assert.deepEqual(all(app.db, "SELECT id, source_key, token_env, email_env, config FROM trackers ORDER BY id"), before);
    assert.deepEqual(all(app.db, "PRAGMA foreign_key_check"), []);
  } finally { app.db.close(); }
});
