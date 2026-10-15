// GitLab 페이지 넘김·iid·평문 http 시험(6단 #41) — 문서대로 거르고 정렬하는 모의 GitLab(gitlabFake)으로 "읽는 사이 바뀜"을 재현한다.
// 막아야 하는 것:
//  · 오프셋(page=2…)으로 넘기다 앞쪽 이슈가 갱신돼 뒤로 가면 한 칸씩 밀려 다른 이슈 하나를 영영 건너뛰기
//  · cursor 를 "본 가장 늦은 시각" 그대로 쓰면 늦게 저장된(더 이른 시각의) 이슈를 놓치기
//  · 한 순간에 100개 넘게 바뀐 묶음에서 오프셋으로 넘기다 하나를 건너뛰기
//  · iid 가 없을 때 전역 id 를 번호로 써서 그 숫자로 다른 이슈에 댓글 달기
//  · 이 PC 밖 평문 http 주소로 토큰을 허락 없이 보내기(이미 저장된 것도)
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { listAudit } from "../../src/core/audit.ts";
import { run } from "../../src/core/db.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { listWork } from "../../src/org/work.ts";
import { MAX_PAGES, OVERLAP_MS } from "../../src/tracker/gitlab.ts";
import { addTracker, commentOnWork, getTracker, syncTracker, updateTracker } from "../../src/tracker/tracker.ts";
import { throwsCode } from "../org/helpers.ts";
import { cleanupAll } from "../runner/helpers.ts";
import { type GlRow, type Mock, fakeGh, gitlabFake, minuteAt, outsideUrl, project, trackerApp } from "./helpers.ts";

const mocks: Mock[] = [];
after(async () => {
  for (const m of mocks.splice(0)) await m.close();
  cleanupAll();
});

const BASE = "2026-10-14T00:00:00.000Z";
const TOKEN = "glpat-PagingSecretValue9876543210";

async function fake(rows: GlRow[], onRequest?: (n: number, q: URLSearchParams) => void): Promise<Awaited<ReturnType<typeof gitlabFake>>> {
  const m = await gitlabFake(rows, { onRequest });
  mocks.push(m);
  return m;
}

/** iid 1..n, i 번째는 BASE + i 분에 바뀌고 만들어진 열린 이슈. */
const openRows = (n: number, at: (i: number) => string = (i) => minuteAt(BASE, i)): GlRow[] =>
  Array.from({ length: n }, (_, k) => ({ id: 90_000 + k + 1, iid: k + 1, title: `이슈 ${k + 1}`, state: "opened", updated_at: at(k + 1), created_at: minuteAt(BASE, k + 1) }));

/** 가져온 일감의 iid 들(정렬). 같은 이슈가 두 번 만들어졌는지도 본다. */
function importedIids(app: ReturnType<typeof trackerApp>): number[] {
  const refs = listWork(app, { limit: 2000 }).map((w) => w.externalRef ?? "");
  assert.equal(new Set(refs).size, refs.length, "같은 이슈로 일감이 두 번 만들어졌다");
  return refs.map((r) => Number(r.slice(r.lastIndexOf("#") + 1))).sort((a, b) => a - b);
}
const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);
const qsOf = (m: Mock, i: number): URLSearchParams => new URL(m.seen[i]?.url ?? "", "http://x").searchParams;

test("reject: 읽는 사이 앞쪽 이슈가 갱신돼 뒤로 가도(오프셋이면 한 칸 밀려 하나를 건너뛴다) 하나도 놓치지 않는다 — 다음 요청은 page=1·updated_after", async () => {
  const rows = openRows(150);
  // 첫 묶음(1~100)을 읽은 뒤, 둘째 요청 전에 3번 이슈가 다시 바뀐다(맨 뒤로 간다).
  const m = await fake(rows, (n) => {
    if (n === 2) (rows[2] as GlRow).updated_at = minuteAt(BASE, 10_000);
  });
  const app = trackerApp();
  const t = addTracker(app, { projectId: project(app), kind: "gitlab", baseUrl: m.base, projectPath: "g/p" }, "test");
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.status, "ok", r.message);
  assert.deepEqual(importedIids(app), range(150), "읽는 사이 갱신 때문에 이슈를 건너뛰었다");
  assert.equal(r.truncated, false);
  assert.equal(qsOf(m, 1).get("page"), "1", "둘째 묶음을 오프셋으로 읽었다");
  assert.equal(qsOf(m, 1).get("updated_after"), new Date(Date.parse(minuteAt(BASE, 100)) - 1).toISOString());
});

test("reject: 늦게 저장된(본 가장 늦은 시각보다 이른) 이슈를 다음 가져오기가 겹쳐 읽어 잡는다 — 이미 있는 이슈는 다시 만들지 않는다", async () => {
  const rows = openRows(5);
  const m = await fake(rows);
  const app = trackerApp();
  const t = addTracker(app, { projectId: project(app), kind: "gitlab", baseUrl: m.base, projectPath: "g/p" }, "test");
  assert.equal((await syncTracker(app, t.id, "test")).created, 5);
  // 5번(마지막) 시각보다 30초 이르게 찍혔지만 우리가 읽은 뒤에야 보이게 된 이슈(커밋이 늦음).
  rows.push({ id: 90_100, iid: 6, title: "늦게 보인 이슈", state: "opened", updated_at: new Date(Date.parse(minuteAt(BASE, 5)) - 30_000).toISOString(), created_at: minuteAt(BASE, 4) });
  const r2 = await syncTracker(app, t.id, "test");
  assert.equal(r2.status, "ok", r2.message);
  assert.equal(r2.created, 1, "cursor 그대로 이어 읽어 늦게 보인 이슈를 놓쳤다");
  assert.equal(qsOf(m, 1).get("updated_after"), new Date(Date.parse(minuteAt(BASE, 5)) - OVERLAP_MS).toISOString());
  assert.deepEqual(importedIids(app), range(6));
});

test("상한에 닿아 멈춘 경계에 같은 시각 이슈가 여럿 걸려도 다음 가져오기가 겹침 없이 이어 읽어 하나도 놓치지 않는다(같은 이슈 두 번 없음)", async () => {
  // 1050개 — 980~1010번은 같은 순간(BASE+980분)에 바뀌었다. 한 번에 MAX_PAGES 요청까지만 읽으니 첫 가져오기는 중간에 멈춘다.
  const rows = openRows(1050, (i) => (i >= 980 && i <= 1010 ? minuteAt(BASE, 980) : minuteAt(BASE, i)));
  const m = await fake(rows);
  const app = trackerApp();
  const t = addTracker(app, { projectId: project(app), kind: "gitlab", baseUrl: m.base, projectPath: "g/p" }, "test");
  const r1 = await syncTracker(app, t.id, "test");
  assert.equal(r1.status, "ok", r1.message);
  assert.equal(r1.truncated, true);
  assert.equal(m.seen.length, MAX_PAGES);
  assert.ok(r1.created < 1050);
  const firstRound = m.seen.length;
  const r2 = await syncTracker(app, t.id, "test");
  assert.equal(r2.status, "ok", r2.message);
  // 멈춘 다음 번은 겹침 없이(멈춘 경계에서) 잇는다 — 겹침만 다시 읽다 또 멈추지 않게.
  const resumed = Date.parse(qsOf(m, firstRound).get("updated_after") ?? "");
  assert.ok(resumed > Date.parse(minuteAt(BASE, 900)), "멈춘 경계보다 한참 앞에서 다시 읽었다");
  assert.equal(r2.truncated, false, r2.message);
  assert.deepEqual(importedIids(app), range(1050), "경계의 같은 시각 이슈를 놓쳤다");
});

test("reject: 한 순간에 100개 넘게 바뀐 묶음을 읽는 사이 그중 하나가 또 바뀌어도 놓치지 않는다 — 그 순간만 created_at 으로 keyset(오프셋 아님)", async () => {
  const S = minuteAt(BASE, 500);
  // 1~150번은 모두 S 에 바뀜(만든 시각은 다름), 151~250번은 그 뒤 1분씩.
  const rows = openRows(250, (i) => (i <= 150 ? S : minuteAt(BASE, 500 + i)));
  const m = await fake(rows, (n) => {
    if (n === 3) (rows[4] as GlRow).updated_at = minuteAt(BASE, 99_000); // 둘째 요청까지 읽은 뒤 5번이 다시 바뀐다(오프셋이면 한 칸 밀린다)
  });
  const app = trackerApp();
  const t = addTracker(app, { projectId: project(app), kind: "gitlab", baseUrl: m.base, projectPath: "g/p" }, "test");
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.status, "ok", r.message);
  assert.deepEqual(importedIids(app), range(250), "한 순간에 몰린 묶음에서 이슈를 건너뛰었다");
  const windowed = m.seen.map((_, i) => qsOf(m, i)).filter((q) => q.get("order_by") === "created_at");
  assert.ok(windowed.length >= 2, "같은 순간 묶음을 created_at 창으로 읽지 않았다");
  for (const q of windowed) assert.ok(q.get("updated_before") !== null && q.get("updated_after") !== null, "창의 위아래를 정하지 않았다");
  assert.ok(windowed.slice(1).some((q) => q.get("created_after") !== null && q.get("page") === "1"), "창 안을 오프셋으로 넘겼다");
  assert.doesNotMatch(r.message, /100개를 넘어/, "만든 시각이 모두 다른데 '순서대로 넘김' 한계를 적었다");
});

test("reject: iid 가 없는 줄은 전역 id 로 대신하지 않고 건너뛴다 — 그 숫자로 다른 이슈에 댓글이 달리지 않는다", async () => {
  const rows: GlRow[] = [
    { id: 3, title: "iid 칸이 없는 줄(전역 id 3)", state: "opened", updated_at: minuteAt(BASE, 1), created_at: minuteAt(BASE, 1) },
    { id: 40, iid: 7, title: "진짜 7번", state: "opened", updated_at: minuteAt(BASE, 2), created_at: minuteAt(BASE, 2) },
  ];
  const m = await fake(rows);
  const app = trackerApp({ env: { ...process.env, ORBIT_GL_TOKEN: TOKEN } });
  const t = addTracker(app, { projectId: project(app), kind: "gitlab", baseUrl: m.base, projectPath: "g/p", tokenEnv: "ORBIT_GL_TOKEN" }, "test");
  const r = await syncTracker(app, t.id, "test");
  assert.equal(r.status, "ok", r.message);
  assert.equal(r.created, 1);
  assert.equal(r.skipped, 1, "iid 없는 줄을 건너뛴 것으로 세지 않았다");
  assert.deepEqual(importedIids(app), [7], "iid 없는 줄을 전역 id 번호로 가져왔다");
  const w = listWork(app)[0]!;
  run(app.db, "UPDATE work_items SET status = 'in_review' WHERE id = ?", w.id);
  await commentOnWork(app, w.id, "확인했어요", "person:test");
  assert.deepEqual(m.notes.map((x) => x.path), ["/api/v4/projects/g%2Fp/issues/7/notes"], "댓글이 iid 가 아닌 번호로 갔다");
});

test("reject: 이 PC 밖 평문 http GitLab 주소는 allowPlainHttp 없이 붙지 않고, 이미 저장된 것은 가져오기·댓글을 보내지 않고 이유를 남긴다 — 켜면 경고와 함께 보낸다", async () => {
  const rows = openRows(2);
  const m = await fake(rows);
  const outside = outsideUrl(m.base);
  const app = trackerApp({ env: { ...process.env, ORBIT_GL_TOKEN: TOKEN } });
  const pid = project(app);
  throwsCode(() => addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: outside, projectPath: "g/p" }, "test"), "BAD_INPUT", "허락 없이 평문 http 를 붙였다");
  throwsCode(() => addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: outside, projectPath: "g/p", allowPlainHttp: "yes" }, "test"), "BAD_INPUT", "참·거짓이 아닌 값");
  throwsCode(() => addTracker(app, { projectId: pid, kind: "github", repo: "o/n", allowPlainHttp: true }, "test"), "BAD_INPUT", "GitHub 에 평문 허용");
  // 이 PC 안(127.0.0.1)은 허락 없이도 된다.
  const local = addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: m.base, projectPath: "g/local" }, "test");
  assert.equal(local.plainHttp, "loopback");
  // 명시로 켜면 붙고, 목록·감사에 평문 http 가 보이고, 실제로 보낸다(토큰 머리 포함).
  const t = addTracker(app, { projectId: pid, kind: "gitlab", baseUrl: outside, projectPath: "g/p", tokenEnv: "ORBIT_GL_TOKEN", allowPlainHttp: true }, "test");
  assert.equal(t.plainHttp, "allowed");
  assert.equal((listAudit(app, { subject: t.id }).find((e) => e.action === "tracker.add")?.detail as { plainHttp?: boolean }).plainHttp, true, "감사에 평문 http 가 남지 않았다");
  const before = m.seen.length;
  const ok = await syncTracker(app, t.id, "test");
  assert.equal(ok.status, "ok", ok.message);
  assert.equal(m.seen.length, before + 1);
  // 허용을 끄면(= 이미 저장된 http 항목이 플래그 없는 모양) 보내지 않고 실패 + 이유 + 경고 알림.
  const off = updateTracker(app, t.id, getTracker(app, t.id).version, { allowPlainHttp: false }, "test");
  assert.equal(off.plainHttp, "blocked");
  const sent = m.seen.length;
  const blocked = await syncTracker(app, t.id, "test");
  assert.equal(blocked.status, "failed");
  assert.match(blocked.message, /평문 http/);
  assert.equal(m.seen.length, sent, "허락 없는 평문 http 로 요청을 보냈다");
  assert.ok(listNotifications(app).some((n) => n.kind === "tracker.sync" && n.body.includes("평문 http")), "막힌 이유가 알림으로 보이지 않는다");
  const w = listWork(app).find((x) => x.externalRef?.startsWith(t.sourceKey) === true)!;
  run(app.db, "UPDATE work_items SET status = 'done' WHERE id = ?", w.id);
  await assert.rejects(commentOnWork(app, w.id, "끝", "person:test"), (e: Error & { code?: string }) => e.code === "UNAVAILABLE" && /평문 http/.test(e.message));
  assert.equal(m.notes.length, 0, "허락 없는 평문 http 로 댓글을 보냈다");
});

test("reject: GitHub 트래커는 평문 http 허용을 고칠 수 없다(gh 를 쓴다)", () => {
  const gh = fakeGh();
  const app = trackerApp({ env: gh.env });
  const t = addTracker(app, { projectId: project(app), kind: "github", repo: "o/n" }, "test");
  assert.equal(t.plainHttp, null);
  throwsCode(() => updateTracker(app, t.id, t.version, { allowPlainHttp: true }, "test"), "BAD_INPUT", "GitHub 에 평문 허용");
});

test("reject: 한 순간에 바뀐 이슈가 한 번 가져오기(요청 상한)로 다 못 읽을 만큼 많아도 다음 가져오기가 그 창 안 위치에서 잇는다 — 창 처음부터 다시 읽다 영영 멈추지 않는다", async () => {
  // 1~1200번은 모두 S 에 바뀜(만든 시각은 1분씩 다름), 1201~1250번은 그 뒤. 창(created_at keyset)을 처음부터 다시 읽으면 매번 ~900개에서 상한에 닿아 뒤를 영영 못 읽는다.
  const S = minuteAt(BASE, 5000);
  const rows = openRows(1250, (i) => (i <= 1200 ? S : minuteAt(BASE, 5000 + i)));
  const m = await fake(rows);
  const app = trackerApp();
  const t = addTracker(app, { projectId: project(app), kind: "gitlab", baseUrl: m.base, projectPath: "g/p" }, "test");
  const results = [];
  for (let k = 0; k < 4 && (results.length === 0 || results[results.length - 1]!.truncated); k++) results.push(await syncTracker(app, t.id, "test"));
  for (const r of results) assert.equal(r.status, "ok", r.message);
  assert.equal(results[0]!.truncated, true, "첫 가져오기가 상한에 닿지 않았다(시험 전제)");
  // 둘째 가져오기의 첫 요청은 창 안(created_at·created_after)에서 바로 잇는다 — 창 앞 updated_at 묶음부터 다시 읽지 않는다.
  const resumed = qsOf(m, MAX_PAGES);
  assert.equal(resumed.get("order_by"), "created_at", "멈춘 창 안에서 잇지 않았다");
  assert.ok(resumed.get("created_after") !== null && Date.parse(resumed.get("created_after") ?? "") > Date.parse(minuteAt(BASE, 700)), "창 안 위치(created_after)를 잃었다");
  assert.equal(results[results.length - 1]!.truncated, false, `${results.length}번 가져와도 끝나지 않았다 — 창을 처음부터 다시 읽는다`);
  assert.deepEqual(importedIids(app), range(1250), "한 순간 묶음 뒤의 이슈를 놓쳤다");
});

test("reject: 바뀐 시각·만든 시각까지 같은 이슈가 요청 상한보다 많아도(창 안 오프셋) 다음 가져오기가 그 쪽수에서 잇는다", async () => {
  const S = minuteAt(BASE, 7000);
  const C = minuteAt(BASE, 6000);
  const rows: GlRow[] = Array.from({ length: 1100 }, (_, k) => ({ id: 70_000 + k + 1, iid: k + 1, title: `이슈 ${k + 1}`, state: "opened", updated_at: k < 1050 ? S : minuteAt(BASE, 7001 + k), created_at: k < 1050 ? C : minuteAt(BASE, 6001 + k) }));
  const m = await fake(rows);
  const app = trackerApp();
  const t = addTracker(app, { projectId: project(app), kind: "gitlab", baseUrl: m.base, projectPath: "g/p" }, "test");
  const results = [];
  for (let k = 0; k < 4 && (results.length === 0 || results[results.length - 1]!.truncated); k++) results.push(await syncTracker(app, t.id, "test"));
  assert.equal(results[0]!.truncated, true, "첫 가져오기가 상한에 닿지 않았다(시험 전제)");
  assert.equal(results[results.length - 1]!.truncated, false, `${results.length}번 가져와도 끝나지 않았다 — 창 안 쪽수를 처음부터 다시 읽는다`);
  assert.deepEqual(importedIids(app), range(1100));
  assert.match(results[results.length - 1]!.message + results[0]!.message, /100개를 넘어/, "창 안 오프셋 한계를 결과 글에 적지 않았다");
});

test("reject: 모양이 틀린 창 cursor(손상)는 창 정보를 믿지 않고 처음부터 다시 읽는다 — 더 읽을 뿐 놓치지 않는다", async () => {
  const rows = openRows(3);
  const m = await fake(rows);
  const app = trackerApp();
  const t = addTracker(app, { projectId: project(app), kind: "gitlab", baseUrl: m.base, projectPath: "g/p" }, "test");
  for (const bad of ["2026-10-14T00:00:00.000Z|c=어제|p=1", "2026-10-14T00:00:00.000Z|c=-|p=0", "엉뚱한|c=-|p=3", "3월 3일 쯤"]) {
    run(app.db, "UPDATE trackers SET cursor = ? WHERE id = ?", bad, t.id);
    const before = m.seen.length;
    const r = await syncTracker(app, t.id, "test");
    assert.equal(r.status, "ok", r.message);
    const q = qsOf(m, before);
    assert.equal(q.get("order_by"), "updated_at", `${bad}: 손상된 창 정보를 믿었다`);
    assert.equal(q.get("created_after"), null, bad);
    assert.equal(q.get("updated_after"), null, `${bad}: 손상된 cursor 를 시각으로 읽었다(처음부터 다시 읽어야 한다)`);
  }
  assert.deepEqual(importedIids(app), range(3));
});
