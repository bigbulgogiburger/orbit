// 트래커 API 시험(HTTP) - 붙이기·지금 가져오기·목록·일감 트래커 정보·댓글, 그리고 권한 반례(403 이고 아무것도 바뀌지 않는다).
// 권한: 붙이기·고치기·떼기 = canManageProject(전체 owner·프로젝트 owner), 지금 가져오기·댓글 = canApprove(그 프로젝트 owner·approver).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { all, run } from "../../src/core/db.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import type { WorkItem } from "../../src/org/work.ts";
import type { SyncResult, Tracker, WorkTrackerInfo } from "../../src/tracker/tracker.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";
import { fakeGh, ghIssue } from "./helpers.ts";

after(cleanup);

test("ORB-402-36: the latest sync failure carries its code with a masked message", async () => {
  const { gh, a, o, app } = await world();
  const secret = "orb402-private-token-fixture";
  app.env.ORBIT_TRACKER_TEST_TOKEN = secret;
  gh.setFail(1, `failed with ${secret}`);
  const t = (await o.post("/api/trackers", { projectId: a.id, kind: "github", repo: "o/n" })).json as Tracker;
  const response = await o.post(`/api/trackers/${t.id}/sync`);
  const latest = ((await o.get("/api/trackers")).json as { trackers: Tracker[] }).trackers[0]?.lastResult;
  assert.equal(response.status, 200, response.text);
  assert.equal(latest?.status, "failed");
  assert.equal(latest?.code, "GH_FAILED");
  assert.deepEqual(response.json, latest);
  assert.ok(!response.text.includes(secret));
});

async function world() {
  const gh = fakeGh();
  const app = memApp();
  app.env = gh.env;
  const owner = addPerson(app, { name: "주인" }, "test");
  const a = createProject(app, { name: "알파" }, "test");
  const b = createProject(app, { name: "베타" }, "test");
  const ownerB = addPerson(app, { name: "베타주인", role: "approver" }, "test");
  setMember(app, b.id, ownerB.id, "owner", "test");
  const memberA = addPerson(app, { name: "알파승인", role: "approver" }, "test");
  setMember(app, a.id, memberA.id, "approver", "test");
  const outsider = addPerson(app, { name: "바깥승인", role: "approver" }, "test");
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "test");
  const ws = await serve(app);
  const as = async (id: string) => client(ws, await login(app, ws, id));
  return { gh, app, a, b, o: await as(owner.id), ob: await as(ownerB.id), ma: await as(memberA.id), out: await as(outsider.id), v: await as(viewer.id) };
}

test("API 한 바퀴: 붙이기 → 지금 가져오기 → 목록(마지막 결과) → 이슈의 트래커 정보 → 제목 고치기 403(트래커가 원본) → 검토 중이면 댓글", async () => {
  const { gh, app, a, o } = await world();
  gh.setIssues("o/n", [ghIssue(3, "API 로 온 일", { body: "<script>x</script>" })]);
  const add = await o.post("/api/trackers", { projectId: a.id, kind: "github", repo: "o/n" });
  assert.equal(add.status, 200, add.text);
  const t = add.json as Tracker;
  const sync = await o.post(`/api/trackers/${t.id}/sync`);
  assert.equal(sync.status, 200, sync.text);
  assert.equal((sync.json as SyncResult).created, 1);
  const list = (await o.get(`/api/trackers?projectId=${a.id}`)).json as { trackers: Tracker[] };
  assert.equal(list.trackers.length, 1);
  assert.equal(list.trackers[0]?.lastResult?.status, "ok");
  assert.deepEqual(list.trackers[0]?.counts, { open: 1, closed: 0 });
  const work = ((await o.get(`/api/work?projectId=${a.id}`)).json as { items: WorkItem[] }).items;
  const w = work[0]!;
  assert.equal(w.body, "<script>x</script>", "API 가 외부 본문을 바꿔 돌려줬다(글자 그대로여야 - 화면이 글자로 그린다)");
  const info = (await o.get(`/api/work/${w.id}/tracker`)).json as WorkTrackerInfo;
  assert.equal(info.externalState, "open");
  assert.equal(info.tracker?.display, "o/n");
  assert.equal(info.commentable, false);
  const patch = await o.patch(`/api/work/${w.id}`, { version: w.version, title: "몰래" });
  assert.equal(patch.status, 403, "트래커 이슈의 제목을 Orbit 에서 고쳤다");
  assert.equal((await o.post(`/api/work/${w.id}/tracker/comment`, { body: "이르다" })).status, 409, "검토 전인데 댓글이 나갔다");
  run(app.db, "UPDATE work_items SET status = 'in_review' WHERE id = ?", w.id);
  const c = await o.post(`/api/work/${w.id}/tracker/comment`, { body: "Orbit: 검토 중" });
  assert.equal(c.status, 200, c.text);
  assert.equal(gh.comments()[0]?.body, "Orbit: 검토 중");
  const del = await o.del(`/api/trackers/${t.id}`);
  assert.equal(del.status, 200, del.text);
  assert.equal(((await o.get("/api/trackers")).json as { trackers: Tracker[] }).trackers.length, 0);
  assert.equal(((await o.get(`/api/work?projectId=${a.id}`)).json as { items: WorkItem[] }).items.length, 1, "트래커를 떼며 이슈를 지웠다");
});

test("권한: 다른 프로젝트 owner·프로젝트 approver 는 붙이기·고치기·떼기 403, 구성원 아닌 approver·viewer 는 가져오기·댓글도 403 - 아무것도 바뀌지 않는다", async () => {
  const { gh, app, a, b, o, ob, ma, out, v } = await world();
  gh.setIssues("o/n", [ghIssue(1, "일")]);
  const t = (await o.post("/api/trackers", { projectId: a.id, kind: "github", repo: "o/n" })).json as Tracker;
  // 다른 프로젝트(B) owner 는 자기 프로젝트에는 붙인다 - 길 자체를 막은 것이 아님을 확인
  assert.equal((await ob.post("/api/trackers", { projectId: b.id, kind: "github", repo: "o/b" })).status, 200);
  const before = all(app.db, "SELECT id, version, token_env, interval_min FROM trackers ORDER BY id");
  const forbidden: [string, ReturnType<typeof o.get>][] = [
    ["B owner 가 A 에 붙이기", ob.post("/api/trackers", { projectId: a.id, kind: "github", repo: "o/x" })],
    ["B owner 가 A 트래커 고치기", ob.patch(`/api/trackers/${t.id}`, { version: t.version, intervalMin: 60 })],
    ["B owner 가 A 트래커 떼기", ob.del(`/api/trackers/${t.id}`)],
    ["B owner 가 A 지금 가져오기", ob.post(`/api/trackers/${t.id}/sync`)],
    ["A approver 가 A 에 붙이기", ma.post("/api/trackers", { projectId: a.id, kind: "github", repo: "o/y" })],
    ["A approver 가 A 트래커 고치기", ma.patch(`/api/trackers/${t.id}`, { version: t.version, intervalMin: 60 })],
    ["A approver 가 A 트래커 떼기", ma.del(`/api/trackers/${t.id}`)],
    ["구성원 아닌 approver 가 붙이기", out.post("/api/trackers", { projectId: a.id, kind: "github", repo: "o/z" })],
    ["구성원 아닌 approver 가 지금 가져오기", out.post(`/api/trackers/${t.id}/sync`)],
    ["구성원 아닌 approver 가 고치기", out.patch(`/api/trackers/${t.id}`, { version: t.version, intervalMin: 60 })],
    ["구성원 아닌 approver 가 떼기", out.del(`/api/trackers/${t.id}`)],
    ["viewer 가 고치기", v.patch(`/api/trackers/${t.id}`, { version: t.version, intervalMin: 60 })],
    ["viewer 가 붙이기", v.post("/api/trackers", { projectId: a.id, kind: "github", repo: "o/w" })],
    ["viewer 가 지금 가져오기", v.post(`/api/trackers/${t.id}/sync`)],
    ["viewer 가 떼기", v.del(`/api/trackers/${t.id}`)],
  ];
  for (const [what, r] of forbidden) assert.equal((await r).status, 403, `${what} 가 막히지 않았다`);
  assert.deepEqual(all(app.db, "SELECT id, version, token_env, interval_min FROM trackers ORDER BY id"), before, "거절된 요청이 트래커를 바꿨다");
  assert.equal(all(app.db, "SELECT id FROM work_items").length, 0, "거절된 가져오기가 이슈를 만들었다");
  assert.equal(gh.calls().length, 0, "거절된 가져오기가 gh 를 불렀다");

  // 프로젝트 approver 는 지금 가져오기·댓글은 된다
  assert.equal((await ma.post(`/api/trackers/${t.id}/sync`)).status, 200);
  const w = (all<{ id: string }>(app.db, "SELECT id FROM work_items WHERE project_id = ?", a.id))[0]!;
  run(app.db, "UPDATE work_items SET status = 'done' WHERE id = ?", w.id);
  for (const [who, c] of [["구성원 아닌 approver", out], ["viewer", v], ["B owner", ob]] as const) {
    assert.equal((await c.post(`/api/work/${w.id}/tracker/comment`, { body: "몰래" })).status, 403, `${who} 의 댓글이 막히지 않았다`);
  }
  assert.equal(gh.comments().length, 0, "거절된 댓글이 나갔다");
  assert.equal((await ma.post(`/api/work/${w.id}/tracker/comment`, { body: "끝" })).status, 200);
  assert.equal(gh.comments().length, 1);
  // 읽기는 로그인한 사람 누구나
  assert.equal((await v.get("/api/trackers")).status, 200);
  assert.equal((await v.get(`/api/work/${w.id}/tracker`)).status, 200);
});

test("reject: 웹 API 로 만드는 이슈는 요청에 source 가 있어도 출처 local - 트래커 이슈인 척 미리 만들어 입양시키지 못한다", async () => {
  const w = await world();
  const r = await w.o.post("/api/work", { projectId: w.a.id, title: "사람이 만든 일", source: "github", externalRef: "acme/app#1" });
  assert.equal(r.status, 200, r.text);
  const item = r.json as WorkItem;
  assert.equal(item.source, "local", "요청 본문의 source 를 그대로 받았다");
  const p = await w.o.patch(`/api/work/${item.id}`, { version: item.version, title: "고친 제목" });
  assert.equal(p.status, 200, "사람이 만든 이슈의 제목을 고치지 못한다");
});

test("reject: 토큰 환경변수 이름은 전체 owner 만 정한다 - 프로젝트 owner 가 다른 비밀 이름을 자기 GitLab 주소에 묶지 못한다(403, 아무것도 안 바뀜)", async () => {
  const w = await world();
  const count = async () => ((await w.o.get("/api/trackers")).json as { trackers: Tracker[] }).trackers.length;
  const before = await count();
  const leak = await w.ob.post("/api/trackers", { projectId: w.b.id, kind: "gitlab", baseUrl: "https://evil.example.test", projectPath: "x/y", tokenEnv: "ORBIT_OTHER_PROJECT_TOKEN" });
  assert.equal(leak.status, 403, `프로젝트 owner 가 토큰 이름을 정했다: ${leak.text}`);
  assert.equal(await count(), before, "403 인데 트래커가 붙었다");
  // 토큰 없이 붙이기는 프로젝트 owner 도 한다(공개 프로젝트) - 그 뒤 토큰 이름을 다는 것은 막힌다, 떼는 것은 된다.
  const plain = await w.ob.post("/api/trackers", { projectId: w.b.id, kind: "gitlab", baseUrl: "https://gitlab.example.test", projectPath: "x/y" });
  assert.equal(plain.status, 200, plain.text);
  const t = plain.json as Tracker;
  assert.equal((await w.ob.patch(`/api/trackers/${t.id}`, { version: t.version, tokenEnv: "ORBIT_OTHER_PROJECT_TOKEN" })).status, 403, "프로젝트 owner 가 토큰 이름을 바꿨다");
  const byOwner = await w.o.patch(`/api/trackers/${t.id}`, { version: t.version, tokenEnv: "ORBIT_GITLAB_TOKEN" });
  assert.equal(byOwner.status, 200, byOwner.text);
  // 전체 owner 가 토큰을 묶은 뒤에도 프로젝트 owner 가 보낼 곳(주소·종류·경로)을 바꿔 그 토큰을 딴 서버로 보내게 하지 못한다 - 토큰 이름은 그대로 두고 보내도
  const bound = byOwner.json as Tracker;
  for (const [what, body] of [
    ["주소", { baseUrl: "https://evil.example.test" }],
    ["경로", { projectPath: "evil/proj" }],
    ["종류", { kind: "github", repo: "evil/repo" }],
  ] as const) {
    const moved = await w.ob.patch(`/api/trackers/${t.id}`, { version: bound.version, tokenEnv: bound.tokenEnv, ...body });
    assert.equal(moved.status, 400, `프로젝트 owner 가 토큰이 묶인 트래커의 ${what}를 바꿨다: ${moved.text}`);
    const now = (await w.o.get(`/api/trackers/${t.id}`)).json as Tracker;
    assert.deepEqual([now.kind, now.config, now.tokenEnv, now.version], [bound.kind, bound.config, bound.tokenEnv, bound.version], `400 인데 ${what}가 바뀌었다`);
  }
  const cleared = await w.ob.patch(`/api/trackers/${t.id}`, { version: (byOwner.json as Tracker).version, tokenEnv: null });
  assert.equal(cleared.status, 200, `토큰 이름 지우기(비밀을 덜 씀)는 프로젝트 owner 도 해야 한다: ${cleared.text}`);
  assert.equal((cleared.json as Tracker).tokenEnv, null);
});

test("reject: 평문 http 허용 - 토큰 없는 트래커는 프로젝트 owner 가 켜고 끈다, 토큰이 걸린 트래커를 켜는 것은 전체 owner 만(403·안 바뀜), 구성원 아닌 approver·다른 프로젝트 owner 는 403", async () => {
  const w = await world();
  const http = { kind: "gitlab", baseUrl: "http://gitlab.closed.test", projectPath: "x/y" };
  const no = await w.ob.post("/api/trackers", { projectId: w.b.id, ...http });
  assert.equal(no.status, 400, `허락 없이 평문 http 트래커가 붙었다: ${no.text}`);
  assert.equal((await w.ma.post("/api/trackers", { projectId: w.a.id, ...http, allowPlainHttp: true })).status, 403, "approver 가 평문 http 트래커를 붙였다");
  assert.equal((await w.ob.post("/api/trackers", { projectId: w.a.id, ...http, allowPlainHttp: true })).status, 403, "다른 프로젝트 owner 가 붙였다");
  const made = await w.ob.post("/api/trackers", { projectId: w.b.id, ...http, allowPlainHttp: true });
  assert.equal(made.status, 200, made.text);
  let t = made.json as Tracker;
  assert.equal(t.plainHttp, "allowed");
  // 끄기는 프로젝트 owner 도 - 끄면 막힘이 목록에 보인다.
  const off = await w.ob.patch(`/api/trackers/${t.id}`, { version: t.version, allowPlainHttp: false });
  assert.equal(off.status, 200, off.text);
  t = off.json as Tracker;
  assert.equal(t.plainHttp, "blocked");
  // 전체 owner 가 토큰을 단다 - 그 뒤 프로젝트 owner 는 평문 http 를 다시 켤 수 없다(토큰이 암호화 없이 나간다).
  const tok = await w.o.patch(`/api/trackers/${t.id}`, { version: t.version, tokenEnv: "ORBIT_GITLAB_TOKEN" });
  assert.equal(tok.status, 200, tok.text);
  t = tok.json as Tracker;
  const denied = await w.ob.patch(`/api/trackers/${t.id}`, { version: t.version, allowPlainHttp: true });
  assert.equal(denied.status, 403, `프로젝트 owner 가 토큰 걸린 트래커의 평문 http 를 켰다: ${denied.text}`);
  assert.equal(((await w.o.get(`/api/trackers/${t.id}`)).json as Tracker).plainHttp, "blocked", "403 인데 켜졌다");
  assert.equal((await w.out.patch(`/api/trackers/${t.id}`, { version: t.version, allowPlainHttp: true })).status, 403);
  const byOwner = await w.o.patch(`/api/trackers/${t.id}`, { version: t.version, allowPlainHttp: true });
  assert.equal(byOwner.status, 200, byOwner.text);
  assert.equal((byOwner.json as Tracker).plainHttp, "allowed");
  // 토큰을 함께 다는 붙이기도 전체 owner 만(토큰 이름 규칙과 같다).
  assert.equal((await w.ob.post("/api/trackers", { projectId: w.b.id, ...http, projectPath: "x/z", tokenEnv: "ORBIT_GITLAB_TOKEN", allowPlainHttp: true })).status, 403);
});

test("ORB-236 reject: '새 이슈를 트래커에도 만들기'는 전체 owner 만 켜고 끈다 - 프로젝트 owner·승인자는 403, 다른 칸 고치기는 그대로", async () => {
  const { b, o, ob } = await world();
  const add = await o.post("/api/trackers", { projectId: b.id, kind: "github", repo: "o/b" });
  assert.equal(add.status, 200, add.text);
  const t = add.json as Tracker;
  assert.equal(t.exportNew, false);
  const denied = await ob.patch(`/api/trackers/${t.id}`, { version: t.version, exportNew: true });
  assert.equal(denied.status, 403, "프로젝트 owner 가 바깥으로 글이 나가는 스위치를 켰다");
  const interval = await ob.patch(`/api/trackers/${t.id}`, { version: t.version, intervalMin: 30 });
  assert.equal(interval.status, 200, interval.text);
  const on = await o.patch(`/api/trackers/${t.id}`, { version: (interval.json as Tracker).version, exportNew: true });
  assert.equal(on.status, 200, on.text);
  assert.equal((on.json as Tracker).exportNew, true);
});
