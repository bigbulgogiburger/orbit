// 트래커(GitLab) 시험 - 로컬 모의 HTTP 서버(포트 0)로 REST v4 가져오기·cursor·외부 닫힘·구버전 응답·401 알림·토큰 비밀·넘김 거절·댓글.
// 막혀야 하는 것: 토큰 값이 DB(감사·알림·결과 포함)에 남기, 토큰 없이 조용히 보내기, 3xx 를 따라가 다른 서버에 토큰 머리 보내기, ORBIT_ 아닌 이름.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { run } from "../../src/core/db.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { getWork, listWork } from "../../src/org/work.ts";
import { addTracker, commentOnWork, getTracker, syncTracker, trackerInfoOfWork, updateTracker } from "../../src/tracker/tracker.ts";
import { throwsCode } from "../org/helpers.ts";
import { cleanupAll } from "../runner/helpers.ts";
import { type GlRow, type Mock, type Seen, dumpDb, gitlabFake, gitlabMock, minuteAt, project, trackerApp } from "./helpers.ts";

const mocks: Mock[] = [];
after(async () => {
  for (const m of mocks.splice(0)) await m.close();
  cleanupAll();
});

const TOKEN = "glpat-TopSecretValue1234567890";

function glIssue(iid: number, title: string, o: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 1000 + iid, iid, title, description: `본문 ${iid}`, state: "opened", labels: ["bug"], updated_at: `2026-10-14T0${iid % 10}:00:00.000Z`, web_url: `https://gl.example/g/p/-/issues/${iid}`, ...o };
}

async function mock(reply: (req: Seen) => { status: number; body?: unknown; headers?: Record<string, string> }): Promise<Mock> {
  const m = await gitlabMock(reply);
  mocks.push(m);
  return m;
}

const qs = (s: Seen): URLSearchParams => new URL(s.url, "http://x").searchParams;

test("GitLab 가져오기: 처음은 열린 것만(state=opened)·PRIVATE-TOKEN 머리, 그다음은 updated_after=cursor−겹침(5분) 으로 상태 무관 - 닫힘을 알고, 닫힌 새 이슈는 가져오지 않는다", async () => {
  let round = 1;
  const m = await mock((req) => {
    if (round === 1) return { status: 200, body: [glIssue(1, "첫 일"), glIssue(2, "둘째 일")] };
    return { status: 200, body: [glIssue(1, "첫 일", { state: "closed", updated_at: "2026-10-14T05:00:00.000Z" }), glIssue(3, "닫힌 채 처음 본 일", { state: "closed", updated_at: "2026-10-14T06:00:00.000Z" })] };
  });
  const app = trackerApp({ env: { ...process.env, ORBIT_GL_TOKEN: TOKEN } });
  const pid = project(app);
  const t = addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: `${m.base}/`, projectPath: "g/p", tokenEnv: "ORBIT_GL_TOKEN" }, "test");
  assert.equal(t.sourceKey, `gitlab:${m.base.slice(7)}/g/p`);
  assert.equal(t.tokenPresent, true);
  const r1 = await syncTracker(app, t.id, "test");
  assert.equal(r1.status, "ok", r1.message);
  assert.equal(r1.created, 2);
  const first = m.seen[0]!;
  assert.equal(new URL(first.url, "http://x").pathname, "/api/v4/projects/g%2Fp/issues");
  assert.equal(qs(first).get("state"), "opened");
  assert.equal(qs(first).get("updated_after"), null);
  assert.equal(first.headers["private-token"], TOKEN, "토큰을 머리로 보내지 않았다");
  assert.ok(!first.url.includes(TOKEN), "토큰이 주소에 실렸다");
  const w1 = listWork(app).find((w) => w.externalRef === `${t.sourceKey}#1`)!;
  assert.equal(w1.source, "gitlab");
  assert.equal(w1.body, "본문 1");

  round = 2;
  const r2 = await syncTracker(app, t.id, "test");
  assert.equal(r2.status, "ok", r2.message);
  const second = m.seen[1]!;
  // cursor(마지막으로 본 updated_at 02:00)보다 겹침(5분) 앞에서 - 늦게 저장된 이슈를 놓치지 않게(6단 #41). 같은 이슈는 iid 로 한 번만 쓴다.
  assert.equal(qs(second).get("updated_after"), "2026-10-14T01:55:00.000Z", "cursor − 겹침으로 이어 읽지 않았다");
  assert.equal(qs(second).get("state"), null, "닫힘을 보려면 상태 무관으로 읽어야 한다");
  assert.equal(r2.closed, 1);
  assert.equal(r2.created, 0, "닫힌 채 처음 본 이슈를 가져왔다");
  assert.equal(trackerInfoOfWork(app, w1.id).externalState, "closed");
  assert.equal(getWork(app, w1.id).status, "todo", "외부 닫힘이 Orbit 상태를 바꿨다");
  assert.equal(listNotifications(app).filter((n) => n.kind === "tracker.closed").length, 1);
});

test("구버전 GitLab 응답: description·labels·web_url·updated_at 이 없어도 기본값으로 읽고(번호는 iid), 모양이 틀린 줄은 건너뛴다", async () => {
  const m = await mock(() => ({ status: 200, body: [{ iid: 77, title: "옛 판 이슈", state: "opened", description: null }, { iid: "x", title: 1 }, "엉뚱한 값"] }));
  const app = trackerApp();
  const pid = project(app);
  const t = addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: m.base, projectPath: "42" }, "test");
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.status, "ok", r.message);
  assert.equal(r.created, 1);
  assert.equal(r.skipped, 2);
  const w = listWork(app)[0]!;
  assert.equal(w.externalRef, `${t.sourceKey}#77`);
  assert.equal(w.body, "");
  assert.deepEqual(w.labels, []);
  assert.equal(trackerInfoOfWork(app, w.id).url, `${m.base}/42/issues/77`);
  assert.equal(m.seen[0]?.headers["private-token"], undefined, "토큰 이름이 없는데 머리를 보냈다");
});

test("401 → failed·경고 알림, 토큰 값은 DB 어디에도(트래커·결과·감사·알림) 없다 - 이슈는 그대로", async () => {
  let deny = false;
  const m = await mock(() => (deny ? { status: 401, body: { message: `401 Unauthorized ${TOKEN}` } } : { status: 200, body: [glIssue(1, "일")] }));
  const app = trackerApp({ env: { ...process.env, ORBIT_GL_TOKEN: TOKEN } });
  const pid = project(app);
  const t = addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: m.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_TOKEN" }, "test");
  await syncTracker(app, t.id, "test");
  deny = true;
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.status, "failed");
  assert.equal(r.message, "GitLab 이 토큰을 받지 않았어요(401). 트래커 화면에서 토큰 환경변수 이름과 토큰 권한을 확인해 주세요.");
  const warn = listNotifications(app).find((n) => n.kind === "tracker.sync");
  assert.ok(warn !== undefined, "401 이 알림으로 남지 않았다");
  assert.equal(warn.severity, "warn");
  assert.equal(listWork(app).length, 1, "실패가 이슈를 지웠다");
  const db = dumpDb(app);
  assert.ok(db.includes("ORBIT_GL_TOKEN"), "토큰 이름은 남아야 한다(값이 아니라)");
  assert.ok(!db.includes(TOKEN), "토큰 값이 DB 에 남았다");
  assert.ok(!db.includes("TopSecretValue"), "토큰 값 일부가 DB 에 남았다");
});

test("reject: 토큰 환경변수가 비어 있으면 요청을 보내지 않고 failed - 이름은 ORBIT_ 로 시작해야 하고, 주소에 자격 정보·다른 스킴·질의는 안 된다", async () => {
  const m = await mock(() => ({ status: 200, body: [] }));
  const app = trackerApp({ env: { ...process.env, ORBIT_GL_TOKEN: "" } });
  const pid = project(app);
  const t = addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: m.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_TOKEN" }, "test");
  assert.equal(t.tokenPresent, false);
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.status, "failed");
  assert.match(r.message, /ORBIT_GL_TOKEN이 비어 있어요/); // ORB-317: 조사 도우미(토큰 - 받침 있음)
  assert.equal(m.seen.length, 0, "토큰 없이 조용히 요청을 보냈다");
  for (const tokenEnv of ["GITLAB_TOKEN", "orbit_x", "ORBIT_", "glpat-abcdefghijklmnop"]) throwsCode(() => addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: m.base, projectPath: "g/q", tokenEnv }, "test"), "BAD_INPUT", tokenEnv);
  for (const baseUrl of ["https://user:pw@gl.example", "ftp://gl.example", "gl.example", "https://gl.example/?x=1", "https://gl.example/#a", "file:///etc"]) throwsCode(() => addTracker(app, { projectId: pid, kind: "gitlab", baseUrl, projectPath: "g/q" }, "test"), "BAD_INPUT", baseUrl);
  for (const projectPath of ["g", "../x", "g/../p", "g/p?x", "g/p;rm", "/g/p"]) throwsCode(() => addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: m.base, projectPath }, "test"), "BAD_INPUT", projectPath);
  throwsCode(() => updateTracker(app, t.id, t.version, { tokenEnv: "GITLAB_TOKEN" }, "test"), "BAD_INPUT", "고칠 때도");
  assert.equal(updateTracker(app, t.id, t.version, { tokenEnv: "ORBIT_GL_OTHER", intervalMin: 30 }, "test").intervalMin, 30);
});

test("reject: 3xx 넘김은 따라가지 않는다 - 넘긴 곳(다른 서버)에 토큰 머리가 가지 않고 failed", async () => {
  const evil = await mock(() => ({ status: 200, body: [] }));
  const m = await mock(() => ({ status: 302, headers: { location: `${evil.base}/steal` } }));
  const app = trackerApp({ env: { ...process.env, ORBIT_GL_TOKEN: TOKEN } });
  const pid = project(app);
  const t = addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: m.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_TOKEN" }, "test");
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.status, "failed");
  assert.match(r.message, /다른 주소로 넘기려 했어요\(302\)/);
  assert.equal(evil.seen.length, 0, "넘김을 따라가 다른 서버에 요청했다(토큰 머리 유출)");
});

test("페이지: 100개씩 updated_at 순(order_by=updated_at·sort=asc)으로 읽고, 다음 묶음은 오프셋(page=2)이 아니라 updated_after=(묶음의 가장 늦은 시각−1ms)·page=1 - 연결이 안 되면 failed, 이슈는 그대로", async () => {
  const base = "2026-10-14T00:00:00.000Z";
  const rows: GlRow[] = Array.from({ length: 101 }, (_, i) => ({ id: 5000 + i, iid: i + 1, title: `일 ${i + 1}`, state: "opened", updated_at: minuteAt(base, i), created_at: minuteAt(base, i) }));
  const m = await gitlabFake(rows);
  mocks.push(m);
  const app = trackerApp();
  const pid = project(app);
  const t = addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: m.base, projectPath: "g/p" }, "test");
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.created, 101, r.message);
  assert.equal(r.truncated, false);
  assert.deepEqual(m.seen.map((s) => qs(s).get("page")), ["1", "1"], "오프셋으로 넘겼다");
  assert.equal(qs(m.seen[1]!).get("updated_after"), new Date(Date.parse(minuteAt(base, 99)) - 1).toISOString());
  assert.equal(qs(m.seen[0]!).get("order_by"), "updated_at");
  assert.equal(qs(m.seen[0]!).get("sort"), "asc");
  await m.close();
  mocks.splice(mocks.indexOf(m), 1);
  const down = await syncTracker(app, t.id, "test");
  assert.equal(down.status, "failed");
  assert.match(down.message, /연결하지 못했어요/);
  assert.equal(listWork(app).length, 101);
  assert.equal(getTracker(app, t.id).lastResult?.status, "failed");
});

test("댓글(GitLab): 검토 중 이슈면 notes API 로 POST(토큰 머리, 본문 JSON), 서버 오류면 UNAVAILABLE 이고 토큰이 오류 문장에 없다", async () => {
  let fail = false;
  const m = await mock((req) => {
    if (req.method === "POST") return fail ? { status: 500, body: { message: TOKEN } } : { status: 201, body: { id: 1 } };
    return { status: 200, body: [glIssue(4, "검토 받을 일")] };
  });
  const app = trackerApp({ env: { ...process.env, ORBIT_GL_TOKEN: TOKEN } });
  const pid = project(app);
  const t = addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: m.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_TOKEN" }, "test");
  await syncTracker(app, t.id, "test");
  const w = listWork(app)[0]!;
  run(app.db, "UPDATE work_items SET status = 'done' WHERE id = ?", w.id);
  await commentOnWork(app, w.id, "Orbit: 끝났어요", "person:test");
  const post = m.seen.find((s) => s.method === "POST")!;
  assert.equal(new URL(post.url, "http://x").pathname, "/api/v4/projects/g%2Fp/issues/4/notes");
  assert.equal(post.headers["private-token"], TOKEN);
  assert.deepEqual(JSON.parse(post.body), { body: "Orbit: 끝났어요" });
  fail = true;
  await assert.rejects(commentOnWork(app, w.id, "다시", "person:test"), (e: Error & { code?: string }) => e.code === "UNAVAILABLE" && !e.message.includes(TOKEN));
  assert.ok(!dumpDb(app).includes(TOKEN));
});

test("GitLab cursor 는 서버가 준 글이 아니라 ISO 시각으로 저장하고 이어 읽는다(시간대 표기가 달라도 - 다음은 그 시각 − 겹침 5분)", async () => {
  let round = 1;
  const m = await mock(() => (round === 1 ? { status: 200, body: [glIssue(1, "일", { updated_at: "2026-10-14T05:00:00.000+09:00" }), glIssue(2, "엉뚱한 시각", { updated_at: "어제쯤\n" })] } : { status: 200, body: [] }));
  const app = trackerApp();
  const pid = project(app);
  const t = addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: m.base, projectPath: "g/p" }, "test");
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.created, 2, r.message);
  round = 2;
  await syncTracker(app, t.id, "test");
  assert.equal(qs(m.seen[1]!).get("updated_after"), "2026-10-13T19:55:00.000Z");
});
