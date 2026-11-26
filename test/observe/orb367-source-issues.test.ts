// ORB-367 모니터링: 에러에서 이슈까지 가는 길 - 서버 쪽(사람에게 보이는 제목 · 읽기 결과 수 · 못 읽음의 다음 길 · 소스가 만든 열린 이슈).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { one, run } from "../../src/core/db.ts";
import { createAgent } from "../../src/org/agents.ts";
import { listRuns } from "../../src/org/runs.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { createWork, listWork } from "../../src/org/work.ts";
import { addSource, confirmHost, getSource, injectTool, observeTick, openIssuesBySource, readSource, scanHost, type Connection } from "../../src/observe/index.ts";
import { errorsIn, normalize, titleText } from "../../src/observe/group.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import "../../src/web/routes.ts";
import { call, cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);

type Fail = { exitCode?: number | "unknown"; timedOut?: boolean };
/** 가짜 ssh 하나로 읽는 세계 - raw 는 tail 로그 본문, fail 이면 ssh 가 그 모양으로 실패한다. */
async function world() {
  const app = memApp({ vault: createMemoryVault() });
  const owner = addPerson(app, { name: "주인" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const state: { raw: string; fail: Fail | null } = { raw: "", fail: null };
  injectTool(app, async (cli) => {
    if (cli !== "ssh-keyscan" && state.fail) {
      return { started: true, exitCode: state.fail.exitCode ?? 0, stdout: "", stderr: "", bytes: Buffer.alloc(0), timedOut: state.fail.timedOut === true, truncated: false };
    }
    const stdout = cli === "ssh-keyscan" ? "example.internal ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n" : state.raw;
    return { started: true, exitCode: 0, stdout, stderr: "", bytes: Buffer.from(stdout), timedOut: false, truncated: false };
  });
  const connection: Connection = { kind: "ssh", target: { host: "example.internal", port: 22, user: "operator", auth: { kind: "agent" } }, log: { kind: "tail", path: "/var/log/app.log", lines: 100 } };
  let made = 0;
  const source = async (name: string, confirm = true, projectId = createProject(app, { name: `${name} 프로젝트` }, "test").id) => {
    const agent = createAgent(app, { name: `ops-${++made}`, role: "ops", projectId }, "test");
    const s = await addSource(app, { name, projectId, agentId: agent.id, connection, metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 } }, owner.id);
    if (confirm) {
      await scanHost(app, s.id, owner.id);
      confirmHost(app, s.id, getSource(app, s.id).pendingHost!.fingerprint, owner.id);
    }
    return s;
  };
  return { app, owner, state, source };
}

test("ORB-367 제목: 맨 앞 시각은 빼고 나머지 자리표시는 … - 묶음 지문(normalize)은 그대로", async () => {
  assert.equal(titleText("<time> ERROR OrderService failed to charge card: gateway timeout orderId=<n>"),
    "ERROR OrderService failed to charge card: gateway timeout orderId=…");
  assert.equal(titleText("[<time>] WARN from <ip> id=<id> h=<hex> took <n>"), "WARN from … id=… h=… took …");
  assert.equal(titleText("ERROR at <time> retry"), "ERROR at … retry");
  // 화면용 <U+…> 표시(보이지 않는 글자)는 자리표시가 아니다 - 그대로.
  assert.equal(titleText("ERROR <U+200B> x"), "ERROR <U+200B> x");
  // normalize 는 그대로다(묶는 규칙이 바뀌면 안 된다).
  assert.equal(normalize("2026-11-19T01:02:03Z ERROR orderId=12345 took 15ms"), "<time> ERROR orderId=<n> took <n>");

  const w = await world();
  const s = await w.source("주문");
  w.state.raw = "2026-11-19T01:02:03Z ERROR OrderService failed to charge card: gateway timeout orderId=12345\n" +
    "2026-11-19T01:02:09Z ERROR OrderService failed to charge card: gateway timeout orderId=67890\n";
  const read = await readSource(w.app, s.id);
  assert.equal(read.status, "ok", read.problem ?? "");
  const items = listWork(w.app);
  assert.equal(items.length, 1, "숫자·시각만 다른 두 줄은 같은 지문 - 이슈 하나");
  assert.equal(items[0]!.title, "모니터링: ERROR OrderService failed to charge card: gateway timeout orderId=…");
  assert.doesNotMatch(items[0]!.title, /<(?:time|id|ip|hex|n)>/);
  // 지문은 옛 규칙 그대로 - 같은 줄의 지문을 errorsIn 으로 다시 내도 같은 값이다.
  const [piece] = await errorsIn("2026-11-19T01:02:03Z ERROR OrderService failed to charge card: gateway timeout orderId=1", getSource(w.app, s.id));
  assert.equal(items[0]!.externalRef, `observe:${piece!.fingerprint}`);
});

test("ORB-373 지금 읽기 결과 수와 ID: 새로 만든 이슈 · 횟수를 더한 이슈 · 새 에러 없음 - 실패한 회차에는 수가 없다", async () => {
  const w = await world();
  const s = await w.source("결제");
  w.state.raw = "ERROR pay gateway down 1\nERROR stock sync failed 2\n";
  const first = await readSource(w.app, s.id);
  const [pay, stock] = listWork(w.app);
  assert.match(pay!.title, /pay gateway/);
  assert.match(stock!.title, /stock sync/);
  assert.deepEqual(first.readResult, { created: 2, updated: 0, more: false, lines: 100, issueIds: [pay!.id, stock!.id] });
  w.state.raw += "ERROR pay gateway down 3\nERROR pay gateway down 4\n";
  const second = await readSource(w.app, s.id);
  assert.deepEqual(second.readResult, { created: 0, updated: 1, more: false, lines: 100, issueIds: [pay!.id] }, "같은 이슈에 두 번 더해도 이슈 수는 하나");
  const reads = listRuns(w.app, { projectId: s.projectId });
  assert.deepEqual(reads[0]?.refs.issueIds, [pay!.id]);
  assert.deepEqual(reads[1]?.refs.issueIds, [pay!.id, stock!.id]);
  const third = await readSource(w.app, s.id);
  assert.deepEqual(third.readResult, { created: 0, updated: 0, more: false, lines: 100, issueIds: [] });
  // 확인(probe)은 에러를 모으지 않는다 - 수를 말하지 않는다.
  assert.equal((await readSource(w.app, s.id, true)).readResult, undefined);
  // 못 읽은 회차는 수가 없다(0 으로 말하지 않는다).
  w.state.fail = { exitCode: 255 };
  const failed = await readSource(w.app, s.id);
  assert.equal(failed.status, "unreadable");
  assert.equal(failed.readResult, undefined);
});

test("ORB-367 못 읽음의 다음 길: 던진 곳이 아는 사실로만 - 시간 상한은 다시, 255 는 연결, 서버 거절은 설정, 지문 전은 지문", async () => {
  const w = await world();
  const s = await w.source("다음 길");
  w.state.fail = { timedOut: true };
  assert.equal((await readSource(w.app, s.id)).problemNext, "retry");
  w.state.fail = { exitCode: 255 };
  assert.equal((await readSource(w.app, s.id)).problemNext, "connection");
  w.state.fail = { exitCode: 1 };
  const refused = await readSource(w.app, s.id);
  assert.equal(refused.problemNext, "settings");
  assert.match(refused.problem ?? "", /^못 읽음 - 연결·권한·명령·출력 상한을 확인하세요/, "저장되는 이유 글은 그대로");
  // 다시 읽어 풀리면 다음 길도 지운다.
  w.state.fail = null; w.state.raw = "";
  const ok = await readSource(w.app, s.id);
  assert.equal(ok.status, "ok");
  assert.equal(ok.problemNext, null);
  const unconfirmed = await w.source("지문 전", false);
  assert.equal((await readSource(w.app, unconfirmed.id)).problemNext, "host");
});

test("ORB-367 O1-1 SSH 가 아닌 소스(CloudWatch)의 실패에는 연결 설정 길을 붙이지 않는다 - 0 아닌 종료는 글 그대로 + 다시 읽기, 시간 상한만 retry", async () => {
  const w = await world();
  const project = createProject(w.app, { name: "클라우드 프로젝트" }, "test");
  const agent = createAgent(w.app, { name: "ops-cloud", role: "ops", projectId: project.id }, "test");
  const s = await addSource(w.app, { name: "CloudWatch", projectId: project.id, agentId: agent.id, connection: { kind: "cloudwatch", region: "ap-northeast-2", group: "/fake/app", pattern: "", auth: { kind: "default" } } }, w.owner.id);
  for (const exitCode of [255, 254, 1]) {
    w.state.fail = { exitCode };
    const r = await readSource(w.app, s.id);
    assert.equal(r.status, "unreadable", r.problem ?? "");
    assert.equal(r.problemNext, null, `aws 종료 ${exitCode} 에 SSH 연결 설정 길(connection·settings)을 붙였다`);
    assert.equal(r.problem, `못 읽음 - 연결·권한·명령·출력 상한을 확인하세요 (종료 코드 ${exitCode})`, "저장되는 이유 글은 그대로");
  }
  w.state.fail = { timedOut: true };
  assert.equal((await readSource(w.app, s.id)).problemNext, "retry", "다시 하면 풀릴 수 있는 실패는 CLI 와 상관없이 retry");
});

test("ORB-367 소스 목록: 이 소스가 만든 열린 이슈 수와 가장 최근 한 건 - 다른 프로젝트 것은 세지 않고, 손상 행은 모름(null)", async () => {
  const w = await world();
  const a = await w.source("가 소스");
  const b = await w.source("나 소스");
  w.state.raw = "ERROR first failure 1\n";
  await readSource(w.app, a.id);
  w.state.raw = "ERROR first failure 1\nERROR second failure 2\n";
  await readSource(w.app, a.id);
  const ws = await serve(w.app);
  const api = client(ws, await login(w.app, ws, w.owner.id));
  type Listed = { sources: { id: string; issues: { open: number; latest: { id: string; title: string } | null } | null }[] };
  const list = async () => ((await api.get("/api/observe/sources")).json as Listed).sources;
  let sources = await list();
  const issuesA = sources.find((x) => x.id === a.id)!.issues!;
  assert.equal(issuesA.open, 2);
  assert.equal(issuesA.latest!.title, "모니터링: ERROR second failure …");
  assert.deepEqual(Object.keys(issuesA).sort(), ["latest", "open"], "허용한 필드만(#360)");
  assert.deepEqual(Object.keys(issuesA.latest!).sort(), ["id", "title"]);
  assert.deepEqual(sources.find((x) => x.id === b.id)!.issues, { open: 0, latest: null }, "다른 프로젝트의 이슈는 세지 않는다");

  // 끝낸 이슈는 열린 수에서 빠진다.
  run(w.app.db, "UPDATE work_items SET status = 'done' WHERE id = ?", issuesA.latest!.id);
  assert.equal((await list()).find((x) => x.id === a.id)!.issues!.open, 1);

  // 다른 프로젝트로 옮겨진 이슈(프로젝트가 다른 행)는 세지 않는다.
  const other = listWork(w.app).find((x) => x.status !== "done")!;
  run(w.app.db, "UPDATE work_items SET project_id = ? WHERE id = ?", b.projectId, other.id);
  assert.equal((await list()).find((x) => x.id === a.id)!.issues!.open, 0);
  run(w.app.db, "UPDATE work_items SET project_id = ? WHERE id = ?", a.projectId, other.id);

  // 손상 행 하나 - 그 프로젝트의 수는 모름(null), 목록·다른 프로젝트는 그대로.
  run(w.app.db, "UPDATE observe_incidents SET data = '{broken' WHERE work_item_id = ?", other.id);
  assert.equal(openIssuesBySource(w.app, a.projectId), null);
  sources = await list();
  assert.equal(sources.find((x) => x.id === a.id)!.issues, null);
  assert.deepEqual(sources.find((x) => x.id === b.id)!.issues, { open: 0, latest: null });

  // 로그인하지 않은 사람에게는 목록이 없다.
  assert.equal((await call(ws.port, "/api/observe/sources")).status, 401);
});

test("FX14a-6 redacts Orbit authentication in a legacy monitoring issue title", async () => {
  const w = await world();
  const s = await w.source("legacy");
  w.state.raw = "ERROR legacy report\n";
  await readSource(w.app, s.id);
  const [issue] = listWork(w.app);
  assert.ok(issue);
  const markers = ["a1".repeat(16), "b2".repeat(16), "c3".repeat(16)];
  const title = `Legacy http://127.0.0.1:4747/login?t=${markers[0]} orbit_sid_4747=${markers[1]} X-Orbit-CSRF: ${markers[2]}`;
  run(w.app.db, "UPDATE work_items SET title = ? WHERE id = ?", title, issue.id);
  const ws = await serve(w.app);
  const listed = await client(ws, await login(w.app, ws, w.owner.id)).get("/api/observe/sources");
  assert.equal(listed.status, 200);
  assert.deepEqual((listed.json as { sources: { issues: unknown }[] }).sources[0]!.issues, {
    open: 1, latest: { id: issue.id, title: "Legacy http://127.0.0.1:4747/login?t=*** orbit_sid_4747=*** X-Orbit-CSRF: ***" },
  });
  for (const marker of markers) assert.ok(!listed.text.includes(marker));
  assert.equal(one<{ title: string }>(w.app.db, "SELECT title FROM work_items WHERE id = ?", issue.id)?.title, title);
});

test("ORB-373 지금 읽기 API 응답에 읽기 결과 수와 ID가 실린다", async () => {
  const w = await world();
  const s = await w.source("응답");
  const ws = await serve(w.app);
  const api = client(ws, await login(w.app, ws, w.owner.id));
  w.state.raw = "ERROR api broken 1\n";
  const r = await api.post(`/api/observe/sources/${s.id}/connect`, { read: true });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual((r.json as { readResult: unknown }).readResult, { created: 1, updated: 0, more: false, lines: 100, issueIds: [listWork(w.app)[0]!.id] });
  const probe = await api.post(`/api/observe/sources/${s.id}/connect`, {});
  assert.equal((probe.json as { readResult?: unknown }).readResult, undefined, "연결 시험(probe)은 수를 말하지 않는다");
});

test("ORB-373 소스 목록에서 여는 이슈는 같은 프로젝트의 해당 소스 열린 이슈뿐이다", async () => {
  const w = await world();
  const a = await w.source("가 소스");
  const b = await w.source("같은 프로젝트 나 소스", true, a.projectId);
  const other = await w.source("다른 프로젝트 소스");
  w.state.raw = "ERROR one from A\nERROR two from A\n";
  await readSource(w.app, a.id);
  const closed = listWork(w.app, { projectId: a.projectId })[0]!;
  run(w.app.db, "UPDATE work_items SET status = 'done' WHERE id = ?", closed.id);
  w.state.raw = "ERROR only from B\n";
  await readSource(w.app, b.id);
  w.state.raw = "ERROR other project\n";
  await readSource(w.app, other.id);
  const viewer = addPerson(w.app, { name: "읽는 사람", role: "viewer" }, w.owner.id);
  const ws = await serve(w.app);
  const api = client(ws, await login(w.app, ws, viewer.id));
  const path = `/api/work?projectId=${a.projectId}&monitoring=1&sourceId=${a.id}`;
  assert.equal((await call(ws.port, path)).status, 401);
  const filtered = await api.get(path);
  assert.equal(filtered.status, 200);
  assert.deepEqual((filtered.json as { items: { title: string }[] }).items.map((i) => i.title), ["모니터링: ERROR two from A"]);
  const mismatch = await api.get(`/api/work?projectId=${other.projectId}&monitoring=1&sourceId=${a.id}`);
  assert.equal(mismatch.status, 404);
  run(w.app.db, "UPDATE observe_incidents SET data = '{broken' WHERE work_item_id = ?", listWork(w.app, { projectId: a.projectId }).find((i) => /two from A/.test(i.title))!.id);
  assert.equal((await api.get(path)).status, 503);
});

test("RVB 실제 정기 틱과 지금 읽기 API는 실행에 다른 시작 이유를 기록한다", async () => {
  const w = await world();
  const s = await w.source("실행 시작");
  assert.equal((await observeTick(w.app))[0]?.status, "ok");
  const periodic = listRuns(w.app, { projectId: s.projectId })[0];
  const ws = await serve(w.app);
  const api = client(ws, await login(w.app, ws, w.owner.id));
  const r = await api.post(`/api/observe/sources/${s.id}/connect`, { read: true });
  assert.equal(r.status, 200, r.text);
  const manual = listRuns(w.app, { projectId: s.projectId })[0];
  assert.equal(periodic?.refs.trigger, "auto");
  assert.equal(manual?.refs.trigger, "human");
  assert.equal(manual?.refs.operation, "read");
  assert.notEqual(manual?.id, periodic?.id);
  const visible = await api.get(`/api/runs?projectId=${s.projectId}&hide=observe-read-succeeded`);
  assert.deepEqual((visible.json as { runs: { id: string }[] }).runs.map((run) => run.id), [manual?.id]);
});

test("#472 리뷰: 소스의 열린 이슈 목록에 parentId 를 함께 주면 그 상위 이슈 아래 것만 - 상위 거르기를 버리지 않는다", async () => {
  const w = await world();
  const a = await w.source("상위 거르기");
  w.state.raw = "ERROR one under parent\nERROR two elsewhere\n";
  await readSource(w.app, a.id);
  const top = createWork(w.app, { projectId: a.projectId, title: "큰 일" }, "test");
  const issues = listWork(w.app, { projectId: a.projectId }).filter((i) => i.id !== top.id);
  assert.equal(issues.length, 2, "시험 전제: 소스 이슈가 둘이어야 한다");
  const child = issues.find((i) => /one under parent/.test(i.title))!;
  run(w.app.db, "UPDATE work_items SET parent_id = ? WHERE id = ?", top.id, child.id);
  const ws = await serve(w.app);
  const api = client(ws, await login(w.app, ws, w.owner.id));
  const both = await api.get(`/api/work?projectId=${a.projectId}&monitoring=1&sourceId=${a.id}&parentId=${top.id}`);
  assert.equal(both.status, 200, both.text);
  assert.deepEqual((both.json as { items: { id: string }[] }).items.map((i) => i.id), [child.id], "parentId 를 버리고 소스의 다른 이슈까지 돌려줬다");
  const sourceOnly = await api.get(`/api/work?projectId=${a.projectId}&monitoring=1&sourceId=${a.id}`);
  assert.equal((sourceOnly.json as { items: unknown[] }).items.length, 2);
});
