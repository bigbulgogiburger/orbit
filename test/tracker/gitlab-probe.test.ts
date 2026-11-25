// GitLab 기능 확인(ORB-16) - 버전·API(v3/v4)·기능별(이슈·MR·MR 댓글·커밋 상태·파이프라인) 사용 가능 여부를 읽기 요청으로만 본다.
// 기능마다 available·unavailable·unknown 과 이유. 모르는 것(인증 실패·연결 실패·모양이 다른 응답·앞 단계 실패)은 unknown - 통과로 치지 않는다.
// 쓰기 권한은 써 보지 않는다(흔적이 남는다) - 모든 요청이 GET 이고 write 는 늘 unknown. 버전이 8.11 미만이거나 v3 인데 버전을 모르면 git 범위 경로만.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { listAudit } from "../../src/core/audit.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { main } from "../../src/cli/main.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { type GitLabProbe, gitRangeOnlyOf, probeGitLab } from "../../src/tracker/gitlab-probe.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { addTracker, getTracker, listTrackers, probeTracker, removeTracker, syncTracker, type Tracker } from "../../src/tracker/tracker.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";
import { type Mock, type Seen, dumpDb, gitlabMock, project, trackerApp } from "./helpers.ts";

const mocks: Mock[] = [];
after(async () => {
  for (const m of mocks) await m.close();
  cleanup();
  cleanupAll();
});

const SHA = "0123456789abcdef0123456789abcdef01234567";
const TOKEN = "glpat-probe-fake-0123456789";

type Profile = {
  /** 서버에 있는 API 판 - v4 는 9.0 부터, v3 는 9.x 까지. */
  apis: ("v3" | "v4")[];
  /** /version 이 돌려줄 버전(null 이면 그 경로가 없다 - 8.13 전). */
  version: string | null;
  path?: string;
  mrs?: { id: number; iid: number }[];
  defaultBranch?: string | null;
  pipelines?: boolean;
  /** `v4/...` 꼴 경로에 맞으면 그 상태로 답한다(권한·오류 흉내). */
  override?: [RegExp, number][];
  /** 모든 요청에 200 HTML(프록시 첫 화면 흉내). */
  html?: boolean;
  /** 목록 경로가 오류를 배열로 감싸 200 으로 돌려준다(프록시 흉내) - [{ message, iid }]. 정규식이면 그 경로만. */
  junkRows?: boolean | RegExp;
};

/** GitLab 모의 서버 - 판(v3/v4)·버전·MR·기본 가지·파이프라인 유무를 정한다. MR 댓글 경로의 번호는 v4 = iid, v3 = 전역 id. */
async function glServer(p: Profile): Promise<Mock> {
  const path = p.path ?? "g/p";
  const mrs = p.mrs ?? [{ id: 9001, iid: 3 }];
  const branch = p.defaultBranch === undefined ? "main" : p.defaultBranch;
  const m = await gitlabMock((req: Seen) => {
    if (p.html) return { status: 200, body: "<html>sign in</html>", headers: { "content-type": "text/html" } };
    const u = new URL(req.url, "http://x");
    const hit = /^\/api\/(v3|v4)(\/.*)$/.exec(u.pathname);
    if (hit === null) return { status: 404, body: { message: "404 Not Found" } };
    const v = hit[1] as "v3" | "v4";
    const rest = hit[2] as string;
    for (const [re, st] of p.override ?? []) if (re.test(`${v}${rest}`)) return { status: st, body: { message: String(st) } };
    if (!p.apis.includes(v)) return { status: 404, body: { message: "404 Not Found" } };
    if (rest === "/version") return p.version === null ? { status: 404, body: { message: "404 Not Found" } } : { status: 200, body: { version: p.version, revision: "abc1234" } };
    const pp = `/projects/${encodeURIComponent(path)}`;
    if (!rest.startsWith(pp)) return { status: 404, body: { message: "404 Project Not Found" } };
    const r = rest.slice(pp.length);
    if (p.junkRows !== undefined && p.junkRows !== false && r !== "" && !r.startsWith("/repository/branches/") && (p.junkRows === true || p.junkRows.test(r))) return { status: 200, body: [{ message: "upstream error", iid: 3 }] };
    if (r === "") return { status: 200, body: { id: 7, path_with_namespace: path, default_branch: branch } };
    if (r === "/issues") return { status: 200, body: [] };
    if (r === "/merge_requests") return { status: 200, body: mrs.map((x) => ({ ...x, title: "mr" })) };
    const note = /^\/merge_requests\/(\d+)\/notes$/.exec(r);
    if (note !== null) return mrs.some((x) => (v === "v4" ? x.iid : x.id) === Number(note[1])) ? { status: 200, body: [] } : { status: 404, body: { message: "404 Not found" } };
    if (branch !== null && r === `/repository/branches/${encodeURIComponent(branch)}`) return { status: 200, body: { name: branch, commit: { id: SHA } } };
    if (r === `/repository/commits/${SHA}/statuses`) return { status: 200, body: [] };
    if (r === "/pipelines") return p.pipelines === false ? { status: 404, body: { message: "404 Not Found" } } : { status: 200, body: [] };
    return { status: 404, body: { message: "404 Not Found" } };
  });
  mocks.push(m);
  return m;
}

const probeOf = (m: Mock, o: { path?: string; token?: string | null } = {}): Promise<GitLabProbe> =>
  probeGitLab({ baseUrl: m.base, projectPath: o.path ?? "g/p", token: o.token === undefined ? TOKEN : o.token });
const states = (p: GitLabProbe): Record<string, string> => Object.fromEntries(Object.entries(p.caps).map(([k, v]) => [k, v.state]));
const ALL = (s: string) => ({ issues: s, mergeRequests: s, mrNotes: s, commitStatus: s, pipelines: s });

test("v4 최신 서버: API v4·버전·프로젝트·다섯 기능 모두 available, git 범위 전용 아님 · 모든 요청이 GET 이고 토큰은 PRIVATE-TOKEN 머리로만 · 쓰기는 unknown", async () => {
  const m = await glServer({ apis: ["v4"], version: "16.11.2-ee" });
  const p = await probeOf(m);
  assert.equal(p.apiVersion, "v4");
  assert.equal(p.serverVersion, "16.11.2-ee");
  assert.equal(p.gitRangeOnly, false);
  assert.equal(p.project.state, "available");
  assert.deepEqual(states(p), ALL("available"));
  assert.equal(p.write, "unknown");
  assert.ok(m.seen.length >= 7, "시험 전제: 기능마다 물었다");
  assert.deepEqual([...new Set(m.seen.map((s) => s.method))], ["GET"], "확인이 쓰기 요청을 보냈다");
  assert.ok(m.seen.every((s) => s.headers["private-token"] === TOKEN && !s.url.includes(TOKEN)), "토큰이 머리가 아닌 곳에 실렸다");
  assert.ok(!m.seen.some((s) => s.url.startsWith("/api/v3")), "v4 가 되는데 v3 를 찔렀다");
  assert.ok(m.seen.some((s) => s.url.startsWith("/api/v4/projects/g%2Fp/merge_requests/3/notes")), "v4 MR 댓글은 프로젝트 안 번호(iid)로 묻는다");
  assert.ok(m.seen.some((s) => s.url.startsWith(`/api/v4/projects/g%2Fp/repository/commits/${SHA}/statuses`)), "커밋 상태는 기본 branch 머리 커밋으로 묻는다");
});

test("v3 서버(8.16, v4 없음): API v3·버전 8.16.4 · MR 댓글은 전역 id 로 · 이 Orbit 의 이슈 가져오기는 v4 만 부른다는 메모", async () => {
  const m = await glServer({ apis: ["v3"], version: "8.16.4", mrs: [{ id: 9001, iid: 3 }] });
  const p = await probeOf(m);
  assert.equal(p.apiVersion, "v3");
  assert.equal(p.serverVersion, "8.16.4");
  assert.equal(p.gitRangeOnly, false);
  assert.deepEqual(states(p), ALL("available"));
  assert.ok(m.seen.some((s) => s.url.startsWith("/api/v3/projects/g%2Fp/merge_requests/9001/notes")), "v3 MR 댓글은 전역 id 로 묻는다");
  assert.ok(p.notes.some((n) => /v4 경로만/.test(n)), JSON.stringify(p.notes));
});

test("v3 옛 서버(/version 없음·파이프라인 없음 - 8.11 전 흉내): 프로젝트 경로로 v3 판별, 버전 unknown → git 범위 경로만 · 파이프라인 unavailable(404)", async () => {
  const m = await glServer({ apis: ["v3"], version: null, pipelines: false });
  const p = await probeOf(m);
  assert.equal(p.apiVersion, "v3");
  assert.equal(p.serverVersion, null);
  assert.equal(p.gitRangeOnly, true);
  assert.equal(p.caps.pipelines.state, "unavailable");
  assert.match(p.caps.pipelines.reason, /404/);
  assert.equal(p.caps.mergeRequests.state, "available");
  assert.ok(p.notes.some((n) => /git 범위 경로/.test(n)), JSON.stringify(p.notes));
});

test("git 범위 경로만 판정: 8.11 미만·v3 인데 버전 모름 → true, 8.11 이상·v4 → false, API 모름 → null", () => {
  assert.equal(gitRangeOnlyOf("v3", "8.10.7"), true);
  assert.equal(gitRangeOnlyOf("v3", "7.14.0"), true);
  assert.equal(gitRangeOnlyOf("v3", "8.11.0"), false);
  assert.equal(gitRangeOnlyOf("v3", "8.16.4"), false);
  assert.equal(gitRangeOnlyOf("v3", null), true, "v3 인데 버전을 모르면 8.11 미만일 수 있다");
  assert.equal(gitRangeOnlyOf("v4", null), false, "v4 는 9.0 부터다");
  assert.equal(gitRangeOnlyOf("v4", "17.0.1"), false);
  assert.equal(gitRangeOnlyOf("unknown", "16.0.0"), null);
  assert.equal(gitRangeOnlyOf("unknown", null), null);
});

test("API 가 하나도 없는 서버(모든 경로 404): API·프로젝트·다섯 기능 모두 unknown(없다고 단정하지 않는다) - git 범위 경로 전용 여부도 모름", async () => {
  const m = await glServer({ apis: [], version: null });
  const p = await probeOf(m);
  assert.equal(p.apiVersion, "unknown");
  assert.equal(p.serverVersion, null);
  assert.equal(p.gitRangeOnly, null);
  assert.equal(p.project.state, "unknown");
  assert.deepEqual(states(p), ALL("unknown"));
  assert.ok(Object.values(p.caps).every((c) => c.reason !== ""), "unknown 에 이유가 없다");
});

test("기능별 결손: 파이프라인 403 → unavailable(권한) · 커밋 상태 500 → unknown · 이슈 200 인데 목록이 아님 → unknown · MR 이 하나도 없으면 MR 댓글 unknown · 기본 branch 없으면 커밋 상태 unknown", async () => {
  const m = await glServer({ apis: ["v4"], version: "15.0.0", mrs: [], override: [[/^v4\/projects\/[^/]+\/pipelines$/, 403], [/statuses$/, 500], [/^v4\/projects\/[^/]+\/issues$/, 200]] });
  const p = await probeOf(m);
  assert.equal(p.caps.pipelines.state, "unavailable");
  assert.match(p.caps.pipelines.reason, /403/);
  assert.equal(p.caps.commitStatus.state, "unknown");
  assert.match(p.caps.commitStatus.reason, /500/);
  assert.equal(p.caps.issues.state, "unknown", "200 이어도 목록 모양이 아니면 GitLab 이 답한 것으로 보지 않는다");
  assert.match(p.caps.issues.reason, /모양/);
  assert.equal(p.caps.mergeRequests.state, "available");
  assert.equal(p.caps.mrNotes.state, "unknown");
  assert.match(p.caps.mrNotes.reason, /MR 이 하나도 없/);
  const empty = await glServer({ apis: ["v4"], version: "15.0.0", defaultBranch: null });
  const q = await probeOf(empty);
  assert.equal(q.caps.commitStatus.state, "unknown");
  assert.match(q.caps.commitStatus.reason, /기본 branch/);
});

test("reject: 토큰이 틀리면(모든 곳 401) unknown 과 인증 이유 · 200 HTML(프록시 첫 화면)은 GitLab 응답으로 보지 않아 unknown", async () => {
  const m = await glServer({ apis: ["v4"], version: "16.0.0", override: [[/.*/, 401]] });
  const p = await probeOf(m);
  assert.equal(p.apiVersion, "unknown");
  assert.deepEqual(states(p), ALL("unknown"));
  assert.match(p.project.reason, /401/);
  const h = await glServer({ apis: ["v4"], version: "16.0.0", html: true });
  const q = await probeOf(h);
  assert.equal(q.apiVersion, "unknown");
  assert.equal(q.serverVersion, null);
  assert.deepEqual(states(q), ALL("unknown"));
});

test("reject: 목록이 배열이어도 줄이 그 기능의 GitLab 모양이 아니면(오류를 배열로 감싼 프록시) 가능으로 치지 않고 모름", async () => {
  const m = await glServer({ apis: ["v4"], version: "16.0.0", junkRows: true });
  const p = await probeOf(m);
  assert.equal(p.apiVersion, "v4");
  assert.equal(p.project.state, "available");
  assert.deepEqual(states(p), ALL("unknown"));
  for (const k of ["issues", "mergeRequests", "commitStatus", "pipelines"] as const) assert.match(p.caps[k].reason, /모양/, k);
  const n = await glServer({ apis: ["v4"], version: "16.0.0", junkRows: /\/notes$/ });
  const q = await probeOf(n);
  assert.deepEqual(states(q), { ...ALL("available"), mrNotes: "unknown" });
  assert.match(q.caps.mrNotes.reason, /모양/);
});

test("reject: v4 만 있는 서버에 토큰이 틀리면(v4 는 401, v3 는 그 판이 없어 404) 이유는 인증 실패 - 뒤 판의 404 가 덮지 않는다", async () => {
  const m = await glServer({ apis: ["v4"], version: "16.0.0", override: [[/^v4\//, 401]] });
  const p = await probeOf(m);
  assert.equal(p.apiVersion, "unknown");
  assert.deepEqual(states(p), ALL("unknown"));
  assert.match(p.project.reason, /401/);
  assert.match(p.caps.issues.reason, /401/);
  assert.ok(m.seen.some((s) => s.url.startsWith("/api/v3/")), "시험 전제: v3 도 물었다");
});

test("reject: 다른 주소로 넘기면(302) 따라가지 않아 토큰이 그쪽으로 가지 않는다 · 이 PC 밖 평문 http 는 묻지도 않는다", async () => {
  const other = await glServer({ apis: ["v4"], version: "16.0.0" });
  const jump = await gitlabMock(() => ({ status: 302, headers: { location: `${other.base}/api/v4/version` } }));
  mocks.push(jump);
  const p = await probeOf(jump);
  assert.equal(p.apiVersion, "unknown");
  assert.equal(other.seen.length, 0, "넘김을 따라가 다른 서버에 토큰을 보냈다");
  const plain = await probeGitLab({ baseUrl: "http://gitlab.closed.test", projectPath: "g/p", token: TOKEN });
  assert.equal(plain.apiVersion, "unknown");
  assert.match(plain.project.reason, /평문 http/);
});

test("트래커: probeTracker 가 마지막 결과를 남겨 getTracker·listTrackers 에 lastProbe 로 · 감사 tracker.probe · 토큰 값은 DB 어디에도 없음 · 떼면 결과도 지운다", async () => {
  const m = await glServer({ apis: ["v4"], version: "16.11.2" });
  const app = trackerApp({ env: { ...process.env, ORBIT_GL_PROBE: TOKEN } });
  const pid = project(app);
  const t = addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: m.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_PROBE" }, "test");
  assert.equal(t.lastProbe, null);
  const p = await probeTracker(app, t.id, "test");
  assert.equal(p.apiVersion, "v4");
  assert.deepEqual(getTracker(app, t.id).lastProbe, p);
  assert.deepEqual(listTrackers(app)[0]?.lastProbe, p);
  assert.ok(listAudit(app).some((a) => a.action === "tracker.probe" && a.subject === t.id));
  assert.equal(dumpDb(app).includes(TOKEN), false, "토큰 값이 DB 에 남았다");
  removeTracker(app, t.id, "test");
  assert.equal(dumpDb(app).includes('"apiVersion"'), false, "뗀 트래커의 확인 결과가 남았다");
});

test("reject: 서버가 /version 글자에 토큰을 되돌려 줘도(버전 모양 통과) 결과·lastProbe·DB·감사에 토큰 값이 없다", async () => {
  const m = await glServer({ apis: ["v4"], version: `16.0.${TOKEN}` });
  const app = trackerApp({ env: { ...process.env, ORBIT_GL_ECHO: TOKEN } });
  const t = addTracker(app, { projectId: project(app), kind: "gitlab", baseUrl: m.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_ECHO" }, "test");
  const p = await probeTracker(app, t.id, "test");
  assert.equal(p.apiVersion, "v4", "시험 전제: 버전 모양을 통과했다");
  assert.equal(JSON.stringify(p).includes(TOKEN), false, "결과에 토큰");
  assert.equal(JSON.stringify(getTracker(app, t.id).lastProbe).includes(TOKEN), false, "lastProbe 에 토큰");
  assert.equal(JSON.stringify(listAudit(app)).includes(TOKEN), false, "감사에 토큰");
  assert.equal(dumpDb(app).includes(TOKEN), false, "DB 에 토큰");
  assert.match(String(p.serverVersion), /^16\.0\./);
});

test("가져오기: 마지막 확인이 v3 판이면 서버에 묻지 않고 '사용 불가'와 바른 이유(v4 전용 · git 범위 경로는 그대로) · 알림은 그 확인 결과 하나당 한 번 · v4 판은 그대로 가져온다", async () => {
  const m = await glServer({ apis: ["v3"], version: "8.16.4" });
  const app = trackerApp({ env: { ...process.env, ORBIT_GL_V3: TOKEN } });
  const t = addTracker(app, { projectId: project(app), kind: "gitlab", baseUrl: m.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_V3" }, "test");
  await probeTracker(app, t.id, "test");
  const asked = m.seen.length;
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.status, "unavailable");
  assert.match(r.message, /v3/);
  assert.match(r.message, /git 범위 경로/);
  assert.doesNotMatch(r.message, /경로·권한을 확인/);
  assert.equal(m.seen.length, asked, "v3 라고 확인한 서버에 가져오기가 물었다");
  await syncTracker(app, t.id, "test");
  const warns = listNotifications(app).filter((n) => n.kind === "tracker.sync");
  assert.equal(warns.length, 1, "같은 확인 결과로 알림이 두 번 쌓였다");
  // 확인하기 전(판을 모름)에는 여느 때처럼 묻는다 - 판을 모르는데 막지 않는다
  const fresh = addTracker(app, { projectId: project(app, "베타"), kind: "gitlab", baseUrl: m.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_V3" }, "test");
  const before = m.seen.length;
  await syncTracker(app, fresh.id, "test");
  assert.ok(m.seen.length > before, "확인 전 트래커는 서버에 물어야 한다");
  // v4 판은 확인한 뒤에도 그대로 가져온다
  const m4 = await glServer({ apis: ["v4"], version: "16.0.0" });
  const t4 = addTracker(app, { projectId: project(app, "감마"), kind: "gitlab", baseUrl: m4.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_V3" }, "test");
  await probeTracker(app, t4.id, "test");
  assert.equal((await syncTracker(app, t4.id, "test")).status, "ok");
});

test("reject: GitHub 트래커는 확인 대상이 아니다(BAD_INPUT) · 토큰 환경변수가 비면 UNAVAILABLE(묻지 않는다)", async () => {
  const m = await glServer({ apis: ["v4"], version: "16.0.0" });
  const app = trackerApp({ env: { ...process.env } });
  delete app.env.ORBIT_GL_MISSING;
  const pid = project(app);
  const gh = addTracker(app, { projectId: pid, kind: "github", repo: "o/n" }, "test");
  await assert.rejects(probeTracker(app, gh.id, "test"), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT");
  const gl = addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: m.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_MISSING" }, "test");
  await assert.rejects(probeTracker(app, gl.id, "test"), (e: unknown) => e instanceof OrbitError && e.code === "UNAVAILABLE" && /ORBIT_GL_MISSING/.test(e.message));
  assert.equal(m.seen.length, 0, "토큰이 없는데 서버에 물었다");
  assert.equal(getTracker(app, gl.id).lastProbe, null);
});

type Run = { code: number; out: string; err: string };
async function orbit(env: NodeJS.ProcessEnv, ...args: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s), cwd: String(env.ORBIT_HOME), env });
  return { code, out: out.join(""), err: err.join("") };
}

test("CLI: orbit tracker probe <id> - 판·버전·기능별 표시(✓ 가능 · ✕ 불가 · ? 모름)와 git 범위 메모, --json 은 같은 값 · 목록에 마지막 확인 · 없는 id 는 2", async () => {
  const m = await glServer({ apis: ["v3"], version: null, pipelines: false });
  const home = tmp("orbit-tracker-probe-cli-");
  const env = { ...process.env, ORBIT_HOME: home, ORBIT_GL_CLI: TOKEN };
  const p = JSON.parse((await orbit(env, "project", "add", "알파", "--json")).out) as { project: { id: string } };
  const add = await orbit(env, "tracker", "add", "gitlab", "--project", p.project.id, "--base-url", m.base, "--path", "g/p", "--token-env", "ORBIT_GL_CLI", "--json");
  assert.equal(add.code, 0, add.err);
  const t = (JSON.parse(add.out) as { tracker: Tracker }).tracker;
  const r = await orbit(env, "tracker", "probe", t.id);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /API v3/);
  assert.match(r.out, /✓ MR/);
  assert.match(r.out, /✕ 파이프라인/);
  assert.match(r.out, /git 범위 경로/);
  assert.equal(r.out.includes(TOKEN), false);
  // 이유 칸이 터미널에서 같은 열에서 시작한다(한글 칸 이름은 두 칸씩)
  const cells = (s: string): number => [...s].reduce((n, c) => n + (/[\uac00-\ud7a3]/.test(c) ? 2 : 1), 0);
  const cols = r.out.split("\n").filter((l) => /^ {2}[✓✕?] /.test(l)).map((l) => cells(/^ {2}[✓✕?] [^ ]+(?: [^ ]+)? +/.exec(l)?.[0] ?? ""));
  assert.equal(cols.length, 7, r.out);
  assert.deepEqual([...new Set(cols)], [cols[0]], `이유 칸이 어긋남: ${cols.join(",")}\n${r.out}`);
  const j = await orbit(env, "tracker", "probe", t.id, "--json");
  assert.equal(j.code, 0, j.err);
  const probe = (JSON.parse(j.out) as { probe: GitLabProbe }).probe;
  assert.equal(probe.apiVersion, "v3");
  assert.equal(probe.caps.pipelines.state, "unavailable");
  assert.match((await orbit(env, "tracker", "list")).out, /확인 v3/);
  assert.equal((await orbit(env, "tracker", "probe", "trk-none")).code, 2);
  assert.equal((await orbit(env, "tracker", "probe")).code, 64);
});

test("API: POST /api/trackers/:id/probe - 그 프로젝트 결정 권한(canApprove)이 있어야 하고, 보는이·다른 프로젝트 승인자는 403 이며 결과가 바뀌지 않는다", async () => {
  const m = await glServer({ apis: ["v4"], version: "16.0.0" });
  const app = memApp();
  app.env = { ...process.env, ORBIT_GL_API: TOKEN };
  const owner = addPerson(app, { name: "주인" }, "test");
  const a = createProject(app, { name: "알파" }, "test");
  const b = createProject(app, { name: "베타" }, "test");
  const outsider = addPerson(app, { name: "바깥승인", role: "approver" }, "test");
  setMember(app, b.id, outsider.id, "approver", "test");
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "test");
  const t = addTracker(app, { projectId: a.id, kind: "gitlab", baseUrl: m.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_API" }, "test");
  const ws = await serve(app);
  const as = async (id: string) => client(ws, await login(app, ws, id));
  for (const who of [await as(viewer.id), await as(outsider.id)]) {
    const r = await who.post(`/api/trackers/${t.id}/probe`);
    assert.equal(r.status, 403, r.text);
  }
  assert.equal(m.seen.length, 0, "권한 없는 요청에 서버를 찔렀다");
  assert.equal(getTracker(app, t.id).lastProbe, null);
  const o = await as(owner.id);
  const ok = await o.post(`/api/trackers/${t.id}/probe`);
  assert.equal(ok.status, 200, ok.text);
  assert.equal((ok.json as GitLabProbe).apiVersion, "v4");
  assert.equal(((await o.get(`/api/trackers/${t.id}`)).json as Tracker).lastProbe?.apiVersion, "v4");
  assert.equal(ok.text.includes(TOKEN), false);
});
