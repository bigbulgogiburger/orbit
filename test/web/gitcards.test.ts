// git 결정 카드 API 시험(HTTP) - 정책·검사·가짜 AI 리뷰가 갖춰진 실제 임시 저장소를 프로젝트에 붙이고
// GET card → issue → answer(본 화면 해시) → apply 한 바퀴. 막혀야 하는 것: 틀린 화면 해시(409), 권한 없는 답(403),
// 새 커밋 뒤 옛 답의 효력(이 변경 카드에 없음), 안전하지 않은 리비전(-x·a..b·셸 메타 → 400), 다른 프로젝트의 저장소(404).
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { type Person, type Project, addPerson, addRepo, createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { createWork } from "../../src/org/work.ts";
import { readContext } from "../../src/runner/context.ts";
import { gitSpawns } from "../../src/runner/git.ts";
import { saveResolution } from "../../src/runner/resolutions.ts";
import { loadReviews } from "../../src/runner/store.ts";
import type { CardState } from "../../src/web/gitcards.ts";
import { cardScenario, commit } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

async function world(opts: Parameters<typeof cardScenario>[0] = { check: "pass", review: "clean" }) {
  const s = await cardScenario(opts);
  const app = memApp({ home: s.home });
  const owner = addPerson(app, { name: "주인" }, "test");
  // 리뷰 버튼은 리뷰 에이전트를 부르는 일이라 예산 입장 검사를 거친다(미설정은 통과가 아니다) - "무제한" 을 명시한 전체 예산 위에서 시작한다.
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const project = addRepo(app, { repoDir: s.dir, actor: "test" });
  const root = (project.repos[0] as Project["repos"][number]).rootCommit;
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const base = `/api/projects/${project.id}/repos/${root}`;
  return { s, app, owner, project, root, ws, o, base };
}

test("웹 카드 발급은 증거 읽기(맥락·화면 - patch-id·diff)를 일꾼에서 한다 - 데몬 스레드에서 동기로 부르지 않고, 결과는 같다(#55)", async () => {
  const { o, base } = await world();
  const calls: string[][] = [];
  gitSpawns.sync = calls;
  let iss;
  try {
    iss = await o.post(`${base}/card/issue`);
  } finally {
    gitSpawns.sync = null;
  }
  assert.equal(iss.status, 200, iss.text);
  assert.equal((iss.json as { kind: string }).kind, "issued");
  assert.deepEqual(calls.filter((a) => a[0] === "diff" || a[0] === "patch-id").map((a) => a.join(" ")), [], "카드 발급이 데몬 스레드에서 diff 를 동기로 불렀다");
});

test("git 카드: GET → issue → 틀린 해시 409 → 답(접수, 적용 전) → apply(적용됨) 한 바퀴, 두 번째 답은 409", async () => {
  const { o, base } = await world();
  const g0 = await o.get(`${base}/card`);
  assert.equal(g0.status, 200, g0.text);
  const c0 = g0.json as CardState;
  assert.equal(c0.available, true, c0.reason ?? "");
  assert.deepEqual([c0.latest, c0.versions], [0, []]);
  assert.match(c0.viewHash ?? "", /^sha256:[0-9a-f]{64}$/);
  assert.equal(c0.view?.recommend.answer, "approve");
  assert.deepEqual(c0.view?.gaps, []);

  assert.equal((await o.post(`${base}/card/answer`, { answer: "approve", seenViewHash: c0.viewHash, cardId: c0.cardId })).status, 404, "발급 전 카드에 답이 접수됐다");

  const iss = await o.post(`${base}/card/issue`);
  assert.equal(iss.status, 200, iss.text);
  const issued = iss.json as { kind: string; version: number; cardId: string };
  assert.deepEqual([issued.kind, issued.version, issued.cardId], ["issued", 1, c0.cardId]);
  assert.equal(((await o.post(`${base}/card/issue`)).json as { kind: string }).kind, "same", "같은 화면인데 새 버전이 나왔다");

  const bad = await o.post(`${base}/card/answer`, { answer: "approve", seenViewHash: `sha256:${"0".repeat(64)}`, cardId: c0.cardId });
  assert.equal(bad.status, 409, bad.text);
  assert.match((bad.json as { error: { message: string } }).error.message, /VIEW_CHANGED/);
  assert.equal((await o.post(`${base}/card/answer`, { answer: "merge-it", seenViewHash: c0.viewHash, cardId: c0.cardId })).status, 400);
  assert.equal((await o.post(`${base}/card/answer`, { answer: "approve", cardId: c0.cardId })).status, 400, "화면 해시 없는 답이 접수됐다");
  // Codex r9: 화면에서 본 카드 id 가 없거나 다르면 답·적용 모두 거절(다른 변경의 카드를 보고 누른 것이 지금 카드에 붙지 않게).
  assert.equal((await o.post(`${base}/card/answer`, { answer: "approve", seenViewHash: c0.viewHash })).status, 400, "카드 id 없는 답이 접수됐다");
  const otherCard = await o.post(`${base}/card/answer`, { answer: "approve", seenViewHash: c0.viewHash, cardId: "card-not-this-one" });
  assert.equal(otherCard.status, 409, otherCard.text);
  assert.match((otherCard.json as { error: { message: string } }).error.message, /STALE_CARD/);
  assert.equal((await o.post(`${base}/card/apply`)).status, 400, "카드 id·버전 없는 적용이 지금 최신으로 넘겨짚었다");
  assert.equal((await o.post(`${base}/card/apply`, { cardId: c0.cardId })).status, 400, "버전 없는 적용이 넘어갔다");
  assert.equal((await o.post(`${base}/card/apply`, { version: 1 })).status, 400, "카드 id 없는 적용이 넘어갔다");
  assert.equal((await o.post(`${base}/card/apply`, { cardId: c0.cardId, version: 1 })).status, 409, "답 없이 적용됐다");

  const ans = await o.post(`${base}/card/answer`, { answer: "approve", seenViewHash: c0.viewHash, cardId: c0.cardId });
  assert.equal(ans.status, 200, ans.text);
  assert.deepEqual(ans.json, { cardId: c0.cardId, version: 1, answer: "approve" });
  const c1 = (await o.get(`${base}/card`)).json as CardState;
  assert.deepEqual(c1.versions?.map((v) => [v.version, v.state, v.answer, v.answeredBy, v.applied]), [[1, "ANSWERED", "approve", "주인", false]]);
  assert.equal((await o.post(`${base}/card/answer`, { answer: "reject", seenViewHash: c0.viewHash, cardId: c0.cardId })).status, 409, "두 번째 답이 접수됐다");

  assert.equal((await o.post(`${base}/card/apply`, { cardId: "card-not-this-one", version: 1 })).status, 409, "다른 카드 id 로 적용됐다");
  const ap = await o.post(`${base}/card/apply`, { cardId: c0.cardId, version: 1 });
  assert.equal(ap.status, 200, ap.text);
  assert.deepEqual(ap.json, { cardId: c0.cardId, version: 1, already: false });
  const c2 = (await o.get(`${base}/card`)).json as CardState;
  assert.deepEqual(c2.versions?.map((v) => [v.state, v.applied, v.fresh]), [["APPLIED", true, true]]);
  assert.equal(((await o.post(`${base}/card/apply`, { cardId: c0.cardId, version: 1 })).json as { already: boolean }).already, true);
});

test("git 카드: 권한 없는 사람(viewer·구성원 아닌 approver)의 답은 403 이고 기록이 남지 않는다", async () => {
  const { app, ws, o, base } = await world();
  const c0 = (await o.get(`${base}/card`)).json as CardState;
  await o.post(`${base}/card/issue`);
  for (const role of ["viewer", "approver"] as const) {
    const p = (await o.post("/api/people", { name: `남-${role}`, role })).json as Person;
    const c = client(ws, await login(app, ws, p.id));
    const r = await c.post(`${base}/card/answer`, { answer: "approve", seenViewHash: c0.viewHash, cardId: c0.cardId });
    assert.equal(r.status, 403, `${role} 의 답이 접수됐다`);
  }
  const after1 = (await o.get(`${base}/card`)).json as CardState;
  assert.deepEqual(after1.versions?.map((v) => v.state), ["OPEN"]);
});

test("git 카드: 새 커밋 뒤에는 새 변경의 카드라 옛 답은 이 카드에 없고(다른 변경 목록에만), 옛 화면 해시로는 새 카드에 답할 수 없다", async () => {
  const { s, o, base } = await world();
  const c0 = (await o.get(`${base}/card`)).json as CardState;
  await o.post(`${base}/card/issue`);
  assert.equal((await o.post(`${base}/card/answer`, { answer: "approve", seenViewHash: c0.viewHash, cardId: c0.cardId })).status, 200);
  assert.equal((await o.post(`${base}/card/apply`, { cardId: c0.cardId, version: 1 })).status, 200);

  commit(s.dir, { "more.txt": "새 변경\n" }, "more");
  const c1 = (await o.get(`${base}/card`)).json as CardState;
  assert.equal(c1.available, true, c1.reason ?? "");
  assert.notEqual(c1.cardId, c0.cardId, "새 커밋인데 같은 카드다");
  assert.deepEqual([c1.latest, c1.versions], [0, []], "옛 답이 새 변경의 카드에 붙었다");
  assert.notEqual(c1.viewHash, c0.viewHash);
  assert.ok((c1.view?.gaps.length ?? 0) > 0, "새 tree 의 검사 기록이 없는데 미확인 항목이 없다");
  assert.notEqual(c1.view?.recommend.answer, "approve");
  const old = c1.others?.find((x) => x.cardId === c0.cardId);
  assert.deepEqual([old?.state, old?.answer], ["APPLIED", "approve"], "옛 카드가 다른 변경 목록에 없다");

  // 옛 카드를 보고 누른 답은 카드 id 가 달라 거절(STALE_CARD), 새 카드를 보고 눌러도 아직 발급 전이면 404.
  assert.equal((await o.post(`${base}/card/answer`, { answer: "approve", seenViewHash: c0.viewHash, cardId: c0.cardId })).status, 409, "옛 카드를 보고 누른 답이 새 변경에 붙었다");
  assert.equal((await o.post(`${base}/card/answer`, { answer: "approve", seenViewHash: c1.viewHash, cardId: c1.cardId })).status, 404, "발급 안 된 새 카드에 답이 들어갔다");
  const iss = (await o.post(`${base}/card/issue`)).json as { cardId: string; version: number };
  assert.deepEqual([iss.cardId, iss.version], [c1.cardId, 1]);
  const stale = await o.post(`${base}/card/answer`, { answer: "approve", seenViewHash: c0.viewHash, cardId: c1.cardId });
  assert.equal(stale.status, 409, "옛 화면 해시로 새 카드에 답했다");
  const c2 = (await o.get(`${base}/card`)).json as CardState;
  assert.deepEqual(c2.versions?.map((v) => [v.state, v.answer]), [["OPEN", null]]);

  // 옛 head·base 를 짚으면 옛 카드는 그대로 적용됨이다(다른 가지의 카드를 이 화면이 만료시키지 않는다).
  const back = (await o.get(`${base}/card?head=${s.head}&base=${s.base}`)).json as CardState;
  assert.equal(back.cardId, c0.cardId);
  assert.deepEqual(back.versions?.map((v) => [v.state, v.applied, v.fresh]), [["APPLIED", true, true]]);
});

test("reject: 카드를 낸 뒤 근거가 바뀌면(사람이 필수 지적을 처리) 옛 화면 해시로 웹에서 답할 수 없다 - CLI 처럼 지금 화면과 비교한다(VIEW_CHANGED, 기록 없음)", async () => {
  const { s, o, base } = await world({ check: "pass", review: "required-only" });
  const c0 = (await o.get(`${base}/card`)).json as CardState;
  assert.equal(c0.view?.recommend.answer, "reject");
  await o.post(`${base}/card/issue`);
  const read = (await readContext({ repoDir: s.dir, home: s.home, base: s.base, head: s.head }));
  assert.ok(read.ok);
  if (!read.ok) throw new Error("unreachable");
  const rv = loadReviews(read.ctx.store).reviews[0];
  assert.ok(rv !== undefined);
  saveResolution(read.ctx.store, { schemaVersion: 0, reviewId: rv.id, findingId: "f1", resolution: { kind: "accepted", reason: "의도한 동작" }, by: { name: "주인", identityVerified: true }, at: new Date().toISOString() });
  const c1 = (await o.get(`${base}/card`)).json as CardState;
  assert.notEqual(c1.viewHash, c0.viewHash, "처리 전후 카드 화면이 같다");
  assert.notEqual(c1.view?.recommend.answer, "reject", "처리했는데 거절을 추천한다");
  const old = await o.post(`${base}/card/answer`, { answer: "approve", seenViewHash: c0.viewHash, cardId: c0.cardId });
  assert.equal(old.status, 409, `옛 화면을 보고 누른 답이 접수됐다: ${old.text}`);
  assert.match(old.text, /VIEW_CHANGED/);
  assert.deepEqual(((await o.get(`${base}/card`)).json as CardState).versions?.map((v) => [v.state, v.answer]), [["OPEN", null]], "409 인데 답이 남았다");
  // 새 화면으로 새 카드 버전을 받으면 답할 수 있다
  const iss = (await o.post(`${base}/card/issue`)).json as { version: number };
  assert.equal(iss.version, 2);
  assert.equal((await o.post(`${base}/card/answer`, { answer: "approve", seenViewHash: c1.viewHash, cardId: c1.cardId })).status, 200);
});

test("ORB-351: AI 리뷰 뒤 자동 발급 API는 v2에서 다시 답을 받고 v1 승인을 막는다 - 같은 근거 재요청은 사람 답을 보존한다", async () => {
  const { o, base } = await world({ check: "pass", review: "none" });
  const before = (await o.get(`${base}/card`)).json as CardState;
  assert.equal((await o.post(`${base}/card/issue`, { renew: false })).status, 200);
  const review = await o.post(`${base}/review`);
  assert.equal(review.status, 200, review.text);
  assert.equal((review.json as { outcome: string }).outcome, "review", review.text);
  const changed = (await o.get(`${base}/card`)).json as CardState;
  assert.notEqual(changed.viewHash, before.viewHash);
  const body = { answer: "approve", seenViewHash: changed.viewHash, cardId: changed.cardId, version: 1 };
  const stale = await o.post(`${base}/card/answer`, body);
  assert.equal(stale.status, 409, stale.text);
  assert.match(stale.text, /VIEW_CHANGED/);
  const issued = await o.post(`${base}/card/issue`, { renew: false });
  assert.equal(issued.status, 200, issued.text);
  assert.equal((issued.json as { version: number }).version, 2);
  const fresh = (await o.get(`${base}/card`)).json as CardState;
  assert.deepEqual(fresh.versions?.map((v) => [v.version, v.answer, v.applied]), [[1, null, false], [2, null, false]], "자동 발급이 답이나 적용을 만들었다");
  assert.equal((await o.post(`${base}/card/answer`, body)).status, 409, "새 버전 뒤 v1에 답이 들어갔다");
  assert.equal((await o.post(`${base}/card/answer`, { ...body, version: 2, seenViewHash: fresh.viewHash })).status, 200);
  const same = await o.post(`${base}/card/issue`, { renew: false });
  assert.equal(same.status, 200, same.text);
  assert.equal((same.json as { kind: string }).kind, "same");
  assert.equal((same.json as { version: number }).version, 2);
  const answered = (await o.get(`${base}/card`)).json as CardState;
  assert.equal(answered.versions?.[1]?.answer, "approve");
  assert.equal(answered.versions?.[1]?.applied, false, "접수된 답을 자동으로 적용했다");
});

// 아래 거절 시험들은 아무것도 만들지 않으므로 저장소 하나를 같이 쓴다(만들었다면 마지막 시험이 잡는다).
let shared: ReturnType<typeof world> | undefined;
const sharedWorld = (): ReturnType<typeof world> => (shared ??= world());

test("safeRev: -x·a..b·셸 메타·공백·너무 긴 리비전은 400 이고 git 까지 가지 않는다(GET·POST 모두)", async () => {
  const { s, o, base } = await sharedWorld();
  const bad = ["-x", "--output=/tmp/pwn", "main..feat", "a...b", "main;rm -rf /", "$(id)", "`id`", "feat|cat", "a b", "x&y", "HEAD~1>out", "a".repeat(101), "main\nfeat", "@{-1}"];
  for (const rev of bad) {
    for (const which of ["head", "base"]) {
      const g = await o.get(`${base}/card?${which}=${encodeURIComponent(rev)}`);
      assert.equal(g.status, 400, `GET ${which}=${JSON.stringify(rev)} → ${g.status}`);
    }
    for (const path of ["card/issue", "card/answer", "card/apply", "check", "review"]) {
      const r = await o.post(`${base}/${path}`, { head: rev, answer: "approve", seenViewHash: "x" });
      assert.equal(r.status, 400, `POST ${path} head=${JSON.stringify(rev)} → ${r.status}`);
    }
  }
  const good = await o.get(`${base}/card?head=${s.head}&base=main`);
  assert.equal(good.status, 200, good.text);
  assert.equal((good.json as CardState).available, true);
  assert.equal((await o.get(`${base}/card?head=feat&base=main`)).status, 200);
});

test("safeRev: 본문의 리비전이 글이 아니면(숫자·배열·참) 500 이 아니라 400 으로 거절한다", async () => {
  const { o, base } = await sharedWorld();
  for (const head of [5, ["-x"], true]) {
    const r = await o.post(`${base}/card/issue`, { head });
    assert.equal(r.status, 400, `head=${JSON.stringify(head)} → ${r.status}`);
  }
});

test("저장소 범위: 다른 프로젝트의 rootCommit·없는 프로젝트·없는 루트는 404 이고 카드를 만들지 않는다", async () => {
  const { app, o, base, root, project } = await sharedWorld();
  const other = createProject(app, { name: "남의 프로젝트" }, "test");
  for (const path of [`/api/projects/${other.id}/repos/${root}/card`, `/api/projects/prj-zzzzzz-00000000/repos/${root}/card`, `/api/projects/${project.id}/repos/${"0".repeat(40)}/card`]) {
    assert.equal((await o.get(path)).status, 404, path);
  }
  for (const action of ["card/issue", "card/answer", "card/apply", "check", "review"]) {
    const r = await o.post(`/api/projects/${other.id}/repos/${root}/${action}`, { answer: "approve", seenViewHash: "x" });
    assert.equal(r.status, 404, `다른 프로젝트로 ${action} 가 통했다: ${r.status}`);
  }
  const c = (await o.get(`${base}/card`)).json as CardState;
  assert.deepEqual(c.versions, [], "거절된 요청(400·404)이 카드를 만들었다");
});

test("검사·리뷰 버튼: 사람이 누른 검사는 검사 기록(PASS), 리뷰는 기록을 남기고 감사 기록에 남는다", async () => {
  const { o, base } = await world({ check: "none", review: "none" });
  const before = (await o.get(`${base}/card`)).json as CardState;
  assert.notEqual(before.view?.checks.state, "PASS");
  // 웹 검사·리뷰의 무거운 읽기(patch-id·diff)는 비동기, 작업 폴더 쓰기는 동기다(#79 R3).
  const sync: string[][] = [];
  gitSpawns.sync = sync;
  let chk;
  let rv;
  try {
    chk = await o.post(`${base}/check`);
    rv = await o.post(`${base}/review`, { agent: "fake" });
  } finally {
    gitSpawns.sync = null;
  }
  assert.deepEqual(sync.filter((a) => ["status", "diff", "patch-id"].includes(a[0] ?? "")).map((a) => a.slice(0, 3).join(" ")), [], "웹 검사·리뷰가 무거운 읽기를 동기로 불렀다");
  assert.ok(sync.some(a => a[0] === "worktree" && a[1] === "add"), "웹 검사의 worktree 쓰기가 동기가 아니다");
  assert.equal(chk.status, 200, chk.text);
  assert.deepEqual([(chk.json as { outcome: string }).outcome, (chk.json as { status: string }).status], ["receipt", "PASS"]);
  assert.equal(rv.status, 200, rv.text);
  assert.equal((rv.json as { outcome: string }).outcome, "review");
  const after1 = (await o.get(`${base}/card`)).json as CardState;
  assert.equal(after1.view?.checks.state, "PASS");
  const audit = (await o.get("/api/audit")).json as { entries: { action: string; actor: string }[] };
  assert.ok(audit.entries.some((e) => e.action === "check.run" && e.actor.startsWith("person:")));
  assert.ok(audit.entries.some((e) => e.action === "review.run"));
});

test("승인 안 된 저장소·정책 없는 저장소의 카드는 available=false 로 이유를 알린다", async () => {
  const { o, base } = await world({ policy: false });
  const c = (await o.get(`${base}/card`)).json as CardState;
  assert.equal(c.available, false);
  assert.equal(c.code, "NO_POLICY");
  assert.equal((await o.post(`${base}/card/issue`)).status, 409, "정책 없는 저장소에 카드가 발급됐다");
});

test("카드 응답의 이슈 이름(work): 위임 후보의 범위에서만 - 다른 저장소·다른 커밋·후보가 아닌 실행에서는 지어내지 않는다", async () => {
  type WithWork = CardState & { work?: { id: string; title: string } | null };
  const { app, o, base, project, root } = await world();
  const c0 = (await o.get(`${base}/card`)).json as WithWork;
  assert.equal(c0.available, true);
  assert.equal(c0.work, null, "위임 후보가 아닌 범위에 이슈 이름을 지어냈다");
  const w = createWork(app, { projectId: project.id, title: "배송비 계산 추가" }, "test");
  const run = (refs: Record<string, unknown>, end: Record<string, unknown>, outcome = "candidate") => {
    const r = startRun(app, { kind: "delegate", projectId: project.id, workItemId: w.id, refs });
    endRun(app, r.id, { status: "succeeded", outcome, refs: end });
  };
  // 후보가 아닌 실행 · 다른 저장소 · 다른 커밋은 세지 않는다
  run({ repoRoot: root }, { commit: c0.head, base: c0.base }, "no-change");
  run({ repoRoot: "f".repeat(40) }, { commit: c0.head, base: c0.base });
  run({ repoRoot: root }, { commit: "e".repeat(40), base: c0.base });
  assert.equal(((await o.get(`${base}/card`)).json as WithWork).work, null);
  run({ repoRoot: root }, { commit: c0.head, base: c0.base });
  const c1 = (await o.get(`${base}/card`)).json as WithWork;
  assert.deepEqual(c1.work, { id: w.id, title: "배송비 계산 추가" });
  // 카드 판 자체는 그대로다(이름만 덧붙는다)
  assert.equal(c1.viewHash, c0.viewHash);
  assert.equal(c1.head, c0.head);
  // 다른 프로젝트의 것은 내지 않는다 - 같은 저장소·같은 커밋의 후보 실행이라도(새 세상에서: 위의 맞는 실행이 섞이지 않게)
  const b = await world();
  const cb = (await b.o.get(`${b.base}/card`)).json as WithWork;
  const other = createProject(b.app, { name: "다른 프로젝트" }, "test");
  const candidate = (projectId: string, workItemId: string) => {
    const r = startRun(b.app, { kind: "delegate", projectId, workItemId, refs: { repoRoot: b.root } });
    endRun(b.app, r.id, { status: "succeeded", outcome: "candidate", refs: { commit: cb.head, base: cb.base } });
  };
  // (1) 다른 프로젝트에 적힌 실행은 찾지 않는다(이 프로젝트의 실행만 본다) - 그 실행이 이 프로젝트의 이슈를 가리켜도
  const mine = createWork(b.app, { projectId: b.project.id, title: "이 프로젝트 이슈" }, "test");
  candidate(other.id, mine.id);
  assert.equal(((await b.o.get(`${b.base}/card`)).json as WithWork).work, null, "다른 프로젝트에 적힌 실행으로 이름을 냈다");
  // (2) 이 프로젝트의 실행이 다른 프로젝트의 이슈를 가리키면 그 제목을 내지 않는다
  const foreign = createWork(b.app, { projectId: other.id, title: "남의 프로젝트 이슈" }, "test");
  candidate(b.project.id, foreign.id);
  assert.equal(((await b.o.get(`${b.base}/card`)).json as WithWork).work, null, "다른 프로젝트의 이슈 제목이 샜다");
});
