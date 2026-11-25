// 트래커(GitHub Issues) 시험 - PATH 앞에 둔 가짜 gh(.cmd/.sh, JSON 출력)로 가져오기·멱등·갱신·외부 닫힘·gh 없음·외부 본문·원본 규칙·댓글·틱.
// 막혀야 하는 것: 확인 못 한 이슈를 닫힘으로 적기, Orbit 에서 트래커 사본 고치기, 셸 메타문자 저장소 이름, gh 자식에게 토큰, 검토 전 댓글.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { runTickTasks } from "../../src/core/hooks.ts";
import { all, run } from "../../src/core/db.ts";
import { listAudit } from "../../src/core/audit.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { createWork, getWork, listWork, updateWork } from "../../src/org/work.ts";
import { BODY_MAX_BYTES, VIEW_LIMIT, addTracker, cleanBody, cleanTitle, commentOnWork, getTracker, removeTracker, syncTracker, tickTracker, trackerInfoOfWork } from "../../src/tracker/tracker.ts";
import { throwsCode } from "../org/helpers.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";
import { fakeGh, ghIssue, project, trackerApp, withPath } from "./helpers.ts";

after(cleanupAll);

test("ORB212 F2: 가짜 gh list/view/api는 64KiB 넘는 UTF-8 JSON을 전부 내보낸다", async () => {
  const gh = fakeGh();
  const issue = ghIssue(1, "큰 본문", { body: "가".repeat(30_000) });
  gh.setIssues("o/n", [issue]);
  gh.setApi("repos/o/n/issues/1", issue);
  const fields = "number,title,body";
  const selected = { number: issue.number, title: issue.title, body: issue.body };
  const cases: [string[], unknown][] = [
    [["issue", "list", "--repo", "o/n", "--json", fields], [selected]],
    [["issue", "view", "1", "--repo", "o/n", "--json", fields], selected],
    [["api", "--method", "GET", "repos/o/n/issues/1"], issue],
  ];
  for (const [args, expected] of cases) {
    const child = spawn(process.execPath, [fileURLToPath(new URL("./fake-gh.mjs", import.meta.url)), gh.dir, ...args], { env: childEnv(process.env), stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (b: Buffer) => chunks.push(b));
    const code = await new Promise<number | null>((resolve, reject) => { child.once("error", reject); child.once("close", resolve); });
    assert.equal(code, 0);
    const body = Buffer.concat(chunks);
    assert.equal(body.length, Buffer.byteLength(JSON.stringify(expected)));
    assert.deepEqual(JSON.parse(body.toString("utf8")), expected);
  }
});

function world(extraEnv: Record<string, string> = {}) {
  const gh = fakeGh(extraEnv);
  const app = trackerApp({ env: gh.env });
  const pid = project(app);
  const t = addTracker(app, { projectId: pid, kind: "github", repo: "o/n" }, "person:test");
  return { gh, app, pid, t };
}

const byRef = (app: ReturnType<typeof trackerApp>, ref: string) => listWork(app).find((w) => w.externalRef === ref);

test("가져오기: 가짜 gh 의 열린 이슈 → 이슈(todo·출처 github·외부 참조 github:o/n#12·만든 이 트래커), 두 번째 가져오기는 아무것도 바꾸지 않는다", async () => {
  const { gh, app, pid, t } = world();
  gh.setIssues("o/n", [ghIssue(12, "로그인 버그", { body: "재현 방법", labels: [{ name: "bug" }] }), ghIssue(13, "문서")]);
  const r = await syncTracker(app, t.id, "person:test");
  assert.equal(r.status, "ok", r.message);
  assert.deepEqual([r.created, r.updated, r.closed, r.unchanged], [2, 0, 0, 0]);
  const w = byRef(app, "github:o/n#12");
  assert.ok(w !== undefined, "이슈가 생기지 않았다");
  assert.equal(w.projectId, pid);
  assert.equal(w.source, "github");
  assert.equal(w.status, "todo");
  assert.equal(w.title, "로그인 버그");
  assert.equal(w.body, "재현 방법");
  assert.deepEqual(w.labels, ["bug"]);
  assert.equal(w.createdBy, "tracker:github:o/n", "트래커 이슈가 사람이 만든 것으로 보인다(autoStart 출처 제한)");
  const info = trackerInfoOfWork(app, w.id);
  assert.equal(info.externalState, "open");
  assert.equal(info.url, "https://github.com/o/n/issues/12");
  assert.equal(info.tracker?.id, t.id);
  const listCall = gh.calls().find((c) => c.args[0] === "issue" && c.args[1] === "list");
  assert.deepEqual(listCall?.args, ["issue", "list", "--repo", "o/n", "--state", "open", "--json", "number,title,body,labels,updatedAt,url", "--limit", "100"]);

  const v1 = w.version;
  const again = await syncTracker(app, t.id, "person:test");
  assert.deepEqual([again.created, again.updated, again.closed, again.unchanged], [0, 0, 0, 2]);
  assert.equal(listWork(app).length, 2, "같은 이슈가 두 번 들어왔다");
  assert.equal(getWork(app, w.id).version, v1, "바뀐 것이 없는데 version 이 올랐다");
  assert.equal(getTracker(app, t.id).lastResult?.status, "ok");
  assert.deepEqual(getTracker(app, t.id).counts, { open: 2, closed: 0 });
});

test("갱신: 트래커에서 제목·본문이 바뀌면 사본을 덮어쓰고 version 이 오른다 - Orbit 상태·담당·우선순위는 그대로", async () => {
  const { gh, app, t } = world();
  gh.setIssues("o/n", [ghIssue(1, "옛 제목", { body: "옛 본문" })]);
  await syncTracker(app, t.id, "test");
  const w0 = byRef(app, "github:o/n#1")!;
  // Orbit 실행 칸(우선순위·상태)은 Orbit 것이다
  updateWork(app, w0.id, w0.version, { priority: "P1" }, "person:test");
  run(app.db, "UPDATE work_items SET status = 'blocked' WHERE id = ?", w0.id);
  gh.setIssues("o/n", [ghIssue(1, "새 제목", { body: "새 본문" })]);
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.updated, 1);
  const w1 = getWork(app, w0.id);
  assert.equal(w1.title, "새 제목");
  assert.equal(w1.body, "새 본문");
  assert.equal(w1.version, w0.version + 2, "덮어쓸 때 version 이 오르지 않았다(옛 착수 카드가 낡음이 되지 않는다)");
  assert.equal(w1.priority, "P1");
  assert.equal(w1.status, "blocked", "트래커 가져오기가 Orbit 상태를 바꿨다");
  assert.ok(listAudit(app, { subject: w0.id }).some((e) => e.action === "tracker.update"));
});

test("외부 닫힘: 목록에서 사라진 이슈를 하나씩 열어 CLOSED 면 '트래커에서 닫힘' + 알림, Orbit 상태는 그대로 - 다시 열리면 열림", async () => {
  const { gh, app, t } = world();
  gh.setIssues("o/n", [ghIssue(5, "닫힐 일"), ghIssue(6, "남는 일")]);
  await syncTracker(app, t.id, "test");
  const w = byRef(app, "github:o/n#5")!;
  gh.setIssues("o/n", [ghIssue(5, "닫힐 일", { state: "CLOSED", updatedAt: "2026-10-14T01:00:00Z" }), ghIssue(6, "남는 일")]);
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.closed, 1, r.message);
  assert.ok(gh.calls().some((c) => c.args[0] === "issue" && c.args[1] === "view" && c.args[2] === "5"), "닫힘을 확인하지 않고 적었다");
  const info = trackerInfoOfWork(app, w.id);
  assert.equal(info.externalState, "closed");
  assert.notEqual(info.closedAt, null);
  assert.equal(getWork(app, w.id).status, "todo", "외부가 닫혔다고 Orbit 상태를 자동으로 바꿨다");
  const ns = listNotifications(app).filter((n) => n.kind === "tracker.closed");
  assert.equal(ns.length, 1);
  assert.equal(ns[0]?.ref, `#/work/${w.id}`);
  assert.equal(ns[0]?.severity, "warn", "진행할 수 있는 이슈가 닫혔는데 경고가 아니다");
  // 한 번 더 가져와도 알림은 하나(이미 닫힘)
  await syncTracker(app, t.id, "test");
  assert.equal(listNotifications(app).filter((n) => n.kind === "tracker.closed").length, 1);
  // 다시 열림
  gh.setIssues("o/n", [ghIssue(5, "닫힐 일", { updatedAt: "2026-10-14T02:00:00Z" }), ghIssue(6, "남는 일")]);
  const r2 = await syncTracker(app, t.id, "test");
  assert.equal(r2.reopened, 1);
  assert.equal(trackerInfoOfWork(app, w.id).externalState, "open");
  assert.equal(trackerInfoOfWork(app, w.id).closedAt, null);
});

test("reject: 목록에서 사라졌지만 열어 볼 수 없는 이슈(지워짐·옮겨짐)는 닫힘으로 적지 않고 그대로 둔다", async () => {
  const { gh, app, t } = world();
  gh.setIssues("o/n", [ghIssue(7, "사라질 일")]);
  await syncTracker(app, t.id, "test");
  const w = byRef(app, "github:o/n#7")!;
  gh.setIssues("o/n", []);
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.status, "ok");
  assert.equal(r.closed, 0, "확인 못 한 이슈를 닫힘으로 적었다");
  assert.match(r.message, /확인하지 못한 이슈 1개/);
  assert.equal(trackerInfoOfWork(app, w.id).externalState, "open");
  assert.equal(getWork(app, w.id).title, "사라질 일", "확인 못 한 이슈의 사본이 지워졌다");
});

test("gh 없음 → 사용 불가(unavailable)·경고 알림(하루 한 번)·이슈는 그대로", async () => {
  const { gh, app, t } = world();
  gh.setIssues("o/n", [ghIssue(1, "있는 일")]);
  await syncTracker(app, t.id, "test");
  app.env = withPath(process.env, [tmp("orbit-no-gh-")], false);
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.status, "unavailable");
  assert.match(r.message, /gh\(GitHub CLI\)가 이 PC 에 없어요/);
  const t1 = getTracker(app, t.id);
  assert.equal(t1.lastResult?.status, "unavailable");
  assert.equal(listWork(app).length, 1, "실패가 이슈를 지웠다");
  await syncTracker(app, t.id, "test");
  const warns = listNotifications(app).filter((n) => n.kind === "tracker.sync");
  assert.equal(warns.length, 1, "같은 날 같은 실패 알림이 두 번 남았다");
  assert.equal(warns[0]?.severity, "warn");
});

test("gh 실패(로그인 안 됨, 종료 코드 1) → failed·이유에 gh 의 말·이슈 그대로", async () => {
  const { gh, app, t } = world();
  gh.setFail(1, "\u001b[31mTo get started with GitHub CLI, please run:\u001b[0m  gh auth login");
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.status, "failed");
  assert.match(r.message, /gh 가 종료 코드 1 로 실패했어요.*gh auth login/);
  assert.ok(!r.message.includes("\u001b"), "바깥 도구의 색 코드(제어 문자)를 그대로 남겼다");
  assert.ok(listNotifications(app).some((n) => n.kind === "tracker.sync"), "제어 문자가 섞인 실패가 알림으로 남지 않았다");
  assert.equal(getTracker(app, t.id).lastSyncAt, null, "실패를 성공한 가져오기로 적었다");
  assert.equal(listWork(app).length, 0);
});

test("gh 자식 환경: 부모의 GH_TOKEN·GITHUB_TOKEN·ORBIT_ 토큰·모델 키는 넘어가지 않는다(gh 는 자기 로그인을 쓴다)", async () => {
  const { gh, app, t } = world({ GH_TOKEN: "ghp_parentTOKEN1234567890abcdef", GITHUB_TOKEN: "gho_x1234567890abcdefghij", ORBIT_GITLAB_TOKEN: "glpat-abcdefghij123456", ANTHROPIC_API_KEY: "sk-ant-zzzzzzzzzzzzzzzzzzzzzzzz" });
  gh.setIssues("o/n", [ghIssue(1, "일")]);
  await syncTracker(app, t.id, "test");
  const keys = gh.calls()[0]?.envKeys ?? [];
  assert.ok(keys.length > 0);
  for (const bad of ["GH_TOKEN", "GITHUB_TOKEN", "ORBIT_GITLAB_TOKEN", "ANTHROPIC_API_KEY"]) assert.ok(!keys.some((k) => k.toUpperCase() === bad), `${bad} 가 gh 에 넘어갔다`);
  assert.ok(keys.includes("GH_PROMPT_DISABLED"));
});

test("외부 본문은 자료: <script> 는 글자 그대로 저장(실행·변환 없음), 제어·방향 문자는 빠지고, 64KB 를 넘으면 자르고 잘랐다고 적는다", async () => {
  const { gh, app, t } = world();
  const big = "가".repeat(30_000); // 9만 바이트(UTF-8 3바이트)
  gh.setIssues("o/n", [
    ghIssue(1, "제목\n둘째 줄\u202e거꾸로\u0007", { body: "<script>alert(1)</script>\r\n<img src=x onerror=alert(2)>\u200b\u0000끝" }),
    ghIssue(2, "큰 본문", { body: big }),
    ghIssue(3, "x".repeat(500)),
    ghIssue(4, "   "),
  ]);
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.created, 4, r.message);
  const w1 = byRef(app, "github:o/n#1")!;
  assert.equal(w1.body, "<script>alert(1)</script>\n<img src=x onerror=alert(2)>끝", "외부 본문을 바꿔 저장했다(HTML 해석·이스케이프 금지 - 글자 그대로)");
  assert.equal(w1.title, "제목 둘째 줄거꾸로");
  const w2 = byRef(app, "github:o/n#2")!;
  assert.ok(Buffer.byteLength(w2.body) <= BODY_MAX_BYTES, `64KB 를 넘었다: ${Buffer.byteLength(w2.body)}`);
  assert.match(w2.body, /64KB 를 넘어 여기서 잘랐어요/);
  assert.ok(w2.body.startsWith("가가가"));
  assert.equal(byRef(app, "github:o/n#3")!.title.length, 200);
  assert.equal(byRef(app, "github:o/n#4")!.title, "(제목 없음)");
  // 단위: 경계 바로 아래는 그대로, 대리 문자 쌍은 쪼개지 않는다
  const exact = "a".repeat(BODY_MAX_BYTES);
  assert.equal(cleanBody(exact), exact);
  assert.equal(cleanTitle(`${"a".repeat(198)}😀😀`).length <= 200, true);
  assert.ok(!cleanTitle(`${"a".repeat(198)}😀😀`).includes("\ud83d…"), "대리 문자 쌍을 쪼갰다");
});

test("reject: Orbit 에서 트래커 이슈의 제목·본문을 고치면 FORBIDDEN(트래커가 원본) - 우선순위는 고쳐지고, 로컬 이슈의 제목은 그대로 고쳐진다", async () => {
  const { gh, app, pid, t } = world();
  gh.setIssues("o/n", [ghIssue(1, "원본 제목", { body: "원본 본문" })]);
  await syncTracker(app, t.id, "test");
  const w = byRef(app, "github:o/n#1")!;
  throwsCode(() => updateWork(app, w.id, w.version, { title: "몰래 바꾼 제목" }, "person:test"), "FORBIDDEN", "제목");
  throwsCode(() => updateWork(app, w.id, w.version, { body: "몰래 바꾼 본문" }, "person:test"), "FORBIDDEN", "본문");
  assert.equal(getWork(app, w.id).title, "원본 제목");
  const same = updateWork(app, w.id, w.version, { title: "원본 제목", priority: "P2" }, "person:test");
  assert.equal(same.priority, "P2", "같은 제목을 함께 보낸 우선순위 변경이 막혔다");
  const local = createWork(app, { projectId: pid, title: "로컬 일" }, "person:test");
  assert.equal(updateWork(app, local.id, local.version, { title: "로컬 일 고침" }, "person:test").title, "로컬 일 고침");
});

test("reject: 저장소 이름의 셸 메타문자·경로, GitHub 에 토큰 이름, 모르는 종류, 없는 프로젝트는 거절하고 아무것도 남기지 않는다", () => {
  const app = trackerApp();
  const pid = project(app);
  for (const repo of ["o/n;rm -rf x", "o/n && calc", "../etc", "o", "o/n/extra", "-o/n", "o/..", "o/n`x`", "o/$(x)"]) throwsCode(() => addTracker(app, { projectId: pid, kind: "github", repo }, "test"), "BAD_INPUT", repo);
  throwsCode(() => addTracker(app, { projectId: pid, kind: "github", repo: "o/n", tokenEnv: "ORBIT_GH" }, "test"), "BAD_INPUT", "GitHub 토큰 이름");
  throwsCode(() => addTracker(app, { projectId: pid, kind: "jira", repo: "o/n" }, "test"), "BAD_INPUT", "종류");
  throwsCode(() => addTracker(app, { projectId: "prj-zzzz-00000000", kind: "github", repo: "o/n" }, "test"), "NOT_FOUND", "프로젝트");
  assert.deepEqual(all(app.db, "SELECT id FROM trackers"), []);
});

test("같은 프로젝트에 같은 저장소 두 번은 CONFLICT(대소문자 무시) - 떼면 가져온 이슈는 남고, 다시 붙이면 같은 이슈에 이어 붙는다(중복 없음)", async () => {
  const { gh, app, pid, t } = world();
  throwsCode(() => addTracker(app, { projectId: pid, kind: "github", repo: "O/N" }, "test"), "CONFLICT");
  gh.setIssues("o/n", [ghIssue(1, "일")]);
  await syncTracker(app, t.id, "test");
  const w = byRef(app, "github:o/n#1")!;
  removeTracker(app, t.id, "test");
  assert.equal(getWork(app, w.id).title, "일", "트래커를 떼며 이슈를 지웠다");
  assert.equal(trackerInfoOfWork(app, w.id).tracker, null);
  const t2 = addTracker(app, { projectId: pid, kind: "github", repo: "o/n" }, "test");
  const r = await syncTracker(app, t2.id, "test");
  assert.equal(r.created, 0, "다시 붙였더니 같은 이슈가 새 이슈로 들어왔다");
  assert.equal(listWork(app).length, 1);
  assert.equal(trackerInfoOfWork(app, w.id).tracker?.id, t2.id);
});

test("댓글: 검토 중·완료일 때만 사람이 남기고, 본문은 명령줄이 아니라 stdin 으로 gh 에 간다 - todo 면 CONFLICT, 연결 안 된 이슈도 CONFLICT", async () => {
  const { gh, app, pid, t } = world();
  gh.setIssues("o/n", [ghIssue(9, "댓글 받을 일")]);
  await syncTracker(app, t.id, "test");
  const w = byRef(app, "github:o/n#9")!;
  await assert.rejects(commentOnWork(app, w.id, "아직", "person:test"), (e: Error & { code?: string }) => e.code === "CONFLICT");
  assert.equal(gh.comments().length, 0, "검토 전에 댓글이 나갔다");
  run(app.db, "UPDATE work_items SET status = 'in_review' WHERE id = ?", w.id);
  assert.equal(trackerInfoOfWork(app, w.id).commentable, true);
  const body = "Orbit: 검토 중이에요 - 검사 기록 rcp-1; rm -rf / && echo \"x\"";
  const r = await commentOnWork(app, w.id, body, "person:test");
  assert.equal(r.externalRef, "github:o/n#9");
  const c = gh.comments();
  assert.equal(c.length, 1);
  assert.equal(c[0]?.body, body);
  assert.equal(c[0]?.bodyFile, "-", "본문을 파일·인자로 넘겼다");
  const call = gh.calls().find((x) => x.args[1] === "comment");
  assert.ok(call !== undefined && !call.args.some((a) => a.includes("rm -rf")), "댓글 본문이 명령줄에 실렸다");
  assert.ok(listAudit(app, { subject: w.id }).some((e) => e.action === "tracker.comment"));
  const local = createWork(app, { projectId: pid, title: "로컬" }, "person:test");
  await assert.rejects(commentOnWork(app, local.id, "x", "person:test"), (e: Error & { code?: string }) => e.code === "CONFLICT");
});

test("틱: 간격(마지막 시도로부터 15분)이 지난 트래커만 가져오고, 하트비트 틱 작업 'tracker' 로 등록돼 있다", async () => {
  let now = new Date("2026-10-14T09:00:00.000Z");
  const gh = fakeGh();
  const app = trackerApp({ env: gh.env, now: () => now });
  const pid = project(app);
  const t = addTracker(app, { projectId: pid, kind: "github", repo: "o/n" }, "test");
  gh.setIssues("o/n", [ghIssue(1, "일")]);
  assert.equal((await tickTracker(app, now)).length, 1, "처음(시도 없음)인데 가져오지 않았다");
  now = new Date(now.getTime() + 5 * 60_000);
  assert.equal((await tickTracker(app, now)).length, 0, "간격 전에 다시 가져왔다");
  now = new Date(now.getTime() + 11 * 60_000);
  // 하트비트 경로 - 틱 작업은 시작만 하고 돌아온다(네트워크를 기다리며 틱을 붙잡지 않는다)
  const before = getTracker(app, t.id).lastAttemptAt;
  assert.deepEqual(await runTickTasks(app, now), []);
  const until = Date.now() + 15_000;
  while (getTracker(app, t.id).lastAttemptAt === before && Date.now() < until) await new Promise((d) => setTimeout(d, 50));
  assert.equal(getTracker(app, t.id).lastAttemptAt, now.toISOString(), "틱 작업이 가져오지 않았다");
  // 보관한 프로젝트는 건너뛴다
  run(app.db, "UPDATE projects SET archived = 1 WHERE id = ?", pid);
  assert.equal((await tickTracker(app, new Date(now.getTime() + 60 * 60_000))).length, 0);
});

test("reject: 겹친 틱 - 느린 트래커를 기다리는 사이 다음 바퀴가 가져간 트래커를, 앞 바퀴가 같은 간격 안에 다시 가져오지 않는다", async () => {
  let now = new Date("2026-10-14T09:00:00.000Z");
  const gh = fakeGh();
  const app = trackerApp({ env: gh.env, now: () => now });
  const pid = project(app);
  const slow = addTracker(app, { projectId: pid, kind: "github", repo: "o/slow" }, "test");
  const fast = addTracker(app, { projectId: pid, kind: "github", repo: "o/fast" }, "test");
  // 둘 다 간격이 지났고, 느린 것이 먼저 돈다(마지막 시도가 더 오래됨)
  run(app.db, "UPDATE trackers SET last_attempt_at = ? WHERE id = ?", "2026-10-14T07:00:00.000Z", slow.id);
  run(app.db, "UPDATE trackers SET last_attempt_at = ? WHERE id = ?", "2026-10-14T08:00:00.000Z", fast.id);
  gh.setIssues("o/slow", [ghIssue(1, "느린 일")]);
  gh.setIssues("o/fast", [ghIssue(2, "빠른 일")]);
  gh.setDelay("o/slow", 1500);
  const first = tickTracker(app, now); // 앞 바퀴 - 느린 트래커를 붙잡고 있다(틱은 시작만 하고 돌아오므로 다음 바퀴가 겹친다)
  now = new Date(now.getTime() + 60_000);
  const second = await tickTracker(app, now);
  assert.deepEqual(second.map((r) => r.trackerId), [fast.id], "다음 바퀴가 가져오는 중인 트래커를 겹쳐 돌렸거나 빠른 것을 건너뛰었다");
  const firstDone = await first;
  assert.deepEqual(firstDone.map((r) => r.trackerId), [slow.id], "앞 바퀴가 방금 다른 바퀴가 가져간 트래커를 옛 목록대로 또 가져왔다");
  assert.equal(gh.calls().filter((c) => c.args[1] === "list" && c.args.includes("o/fast")).length, 1, "같은 간격에 gh 를 두 번 불렀다");
});

test("reject: 가져온 이슈를 저장하다 오류가 나면 덩어리째 되돌리고 실패로 남긴다(경고 알림·마지막 시도) - 틱이 간격 안에 다시 두드리지 않는다", async () => {
  let now = new Date("2026-10-14T09:00:00.000Z");
  const gh = fakeGh();
  const app = trackerApp({ env: gh.env, now: () => now });
  const pid = project(app);
  const t = addTracker(app, { projectId: pid, kind: "github", repo: "o/n" }, "test");
  app.db.exec("CREATE TRIGGER boom BEFORE INSERT ON work_items WHEN NEW.title = '터지는 일' BEGIN SELECT RAISE(ABORT, 'boom'); END");
  gh.setIssues("o/n", [ghIssue(1, "멀쩡한 일"), ghIssue(2, "터지는 일")]);
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.status, "failed", "저장 오류가 실패 결과로 남지 않았다");
  assert.match(r.message, /저장하지 못해서 바꾼 것을 모두 되돌렸어요/);
  assert.equal(listWork(app).length, 0, "덩어리의 일부만 저장됐다");
  const t1 = getTracker(app, t.id);
  assert.equal(t1.lastAttemptAt, now.toISOString(), "실패한 시도를 적지 않았다(틱이 매번 다시 두드린다)");
  assert.equal(t1.lastSyncAt, null, "실패를 성공한 가져오기로 적었다");
  assert.equal(t1.lastResult?.status, "failed");
  assert.ok(listNotifications(app).some((n) => n.kind === "tracker.sync" && n.severity === "warn"), "저장 실패가 알림으로 남지 않았다");
  const calls = gh.calls().length;
  now = new Date(now.getTime() + 60_000);
  assert.equal((await tickTracker(app, now)).length, 0, "실패한 지 1분 만에 다시 가져왔다");
  assert.equal(gh.calls().length, calls);
  // 원인이 사라지면 다음 간격에 다시 가져온다
  app.db.exec("DROP TRIGGER boom");
  now = new Date(now.getTime() + 15 * 60_000);
  const again = await tickTracker(app, now);
  assert.equal(again[0]?.status, "ok", again[0]?.message ?? "결과 없음");
  assert.equal(again[0]?.created, 2);
});

test("reject: 열어 볼 수 없는 이슈(지워짐)가 확인 칸을 늘 차지하지 않는다 - 다음 가져오기는 아직 안 열어 본 이슈부터 열어 닫힘을 안다", async () => {
  let now = new Date("2026-10-14T09:00:00.000Z");
  const gh = fakeGh();
  const app = trackerApp({ env: gh.env, now: () => now });
  const pid = project(app);
  const t = addTracker(app, { projectId: pid, kind: "github", repo: "o/n" }, "test");
  const last = VIEW_LIMIT + 1;
  gh.setIssues("o/n", Array.from({ length: last }, (_, i) => ghIssue(i + 1, `일 ${i + 1}`)));
  assert.equal((await syncTracker(app, t.id, "test")).created, last);
  // 1~20 은 지워져 열어 볼 수 없고, 마지막 하나는 닫혔다
  gh.setIssues("o/n", [ghIssue(last, `일 ${last}`, { state: "CLOSED", updatedAt: "2026-10-14T10:00:00Z" })]);
  now = new Date(now.getTime() + 60 * 60_000);
  const r1 = await syncTracker(app, t.id, "test");
  assert.equal(r1.closed, 0);
  assert.match(r1.message, new RegExp(`확인하지 못한 이슈 ${VIEW_LIMIT}개`));
  assert.match(r1.message, /1개는 다음에 확인/);
  now = new Date(now.getTime() + 60 * 60_000);
  const r2 = await syncTracker(app, t.id, "test");
  assert.equal(r2.closed, 1, `열어 볼 수 없는 이슈만 다시 열어 보느라 닫힌 이슈를 못 봤다: ${r2.message}`);
  assert.equal(trackerInfoOfWork(app, byRef(app, `github:o/n#${last}`)!.id).externalState, "closed");
  assert.ok(gh.calls().some((c) => c.args[1] === "view" && c.args[2] === String(last)));
});

test("reject: 바깥 이슈의 갱신 시각이 엉뚱한 글(줄바꿈·아주 긴 글)이어도 닫힘 알림·가져오기가 멈추지 않는다 - 시각은 ISO 로 맞추거나 버린다", async () => {
  const { gh, app, t } = world();
  gh.setIssues("o/n", [ghIssue(1, "닫힐 일"), ghIssue(2, "남는 일")]);
  await syncTracker(app, t.id, "test");
  const w = byRef(app, "github:o/n#1")!;
  const weird = `2026-10-14T01:00:00Z\n${"x".repeat(300)}`;
  gh.setIssues("o/n", [ghIssue(1, "닫힐 일", { state: "CLOSED", updatedAt: weird }), ghIssue(2, "남는 일", { updatedAt: "Tue, 14 Oct 2026 03:00:00 GMT" })]);
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.status, "ok", r.message);
  assert.equal(r.closed, 1, "바깥 시각 글 때문에 닫힘을 적지 못했다");
  assert.equal(trackerInfoOfWork(app, w.id).externalState, "closed");
  assert.equal(listNotifications(app).filter((n) => n.kind === "tracker.closed").length, 1, "닫힘 알림이 남지 않았다");
  const stored = all<{ number: number; external_updated_at: string | null }>(app.db, "SELECT number, external_updated_at FROM tracker_items ORDER BY number").map((x) => ({ ...x }));
  assert.deepEqual(stored, [{ number: 1, external_updated_at: null }, { number: 2, external_updated_at: "2026-10-14T03:00:00.000Z" }], "바깥 시각 글을 그대로 저장했다");
});
