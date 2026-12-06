// #469~#473 서버 데이터 - 이슈의 저장소 칸 · 먼저 끝나야 할 이슈(의존) · 하위 이슈 거르기 · 약속 메모 · 저장소별 기본 브랜치 · 브랜치 못 찾음 표지.
// 옛 데이터(저장소 칸 없는 이슈)는 빈 값으로 읽히고, 앞 이슈는 끝(done)이 아니면 취소여도 기다림이다.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { type App } from "../../src/core/app.ts";
import { all, inTx, one, openDb, run } from "../../src/core/db.ts";
import { createAgent } from "../../src/org/agents.ts";
import { createProject, getProject, linkRepo, repoBranch, setRepoBranch, setRepoBranchMissing, updateProject } from "../../src/org/projects.ts";
import { ensureOrg } from "../../src/org/schema.ts";
import { MAX_DEPENDS_ON, checkoutWork, createWork, finishCheckout, getWork, listWork, transitionWork, updateWork, waitingOn, workTextMasker } from "../../src/org/work.ts";
import { mintLoginToken } from "../../src/web/auth.ts";
import { makeApp } from "../helpers/app.ts";
import { actionsOf, orgApp, throwsCode } from "./helpers.ts";

const ROOT_A = "a".repeat(40);
const ROOT_B = "b".repeat(40);
const ROOT_C = "c".repeat(40);
const repo = (rootCommit: string, localName: string) => ({ rootCommit, localName, path: `/nonexistent/orb469/${localName}`, hostUrl: null, approvedAt: "2026-11-26T00:00:00Z" });

function world(app: App = orgApp()) {
  const P = createProject(app, { name: "P" }, "x").id;
  const Q = createProject(app, { name: "Q" }, "x").id;
  linkRepo(app, P, repo(ROOT_A, "front"), "x");
  linkRepo(app, P, repo(ROOT_B, "back"), "x");
  linkRepo(app, Q, repo(ROOT_C, "other"), "x");
  return { app, P, Q };
}

const errMsg = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error("던지지 않았다");
};

// ── 저장소 칸 (#469) ──

test("#469 저장소 칸: 그 프로젝트에 붙은 저장소만 받고, 다른 프로젝트 저장소·모르는 값·글이 아닌 값은 BAD_INPUT", () => {
  const { app, P } = world();
  const w = createWork(app, { projectId: P, title: "앞 화면", repoRoot: ROOT_A }, "x");
  assert.equal(w.repoRoot, ROOT_A);
  assert.equal(getWork(app, w.id).repoRoot, ROOT_A);
  for (const bad of [ROOT_C, "d".repeat(40), 12]) {
    throwsCode(() => createWork(app, { projectId: P, title: "x", repoRoot: bad }, "x"), "BAD_INPUT", String(bad));
    assert.equal(errMsg(() => createWork(app, { projectId: P, title: "x", repoRoot: bad }, "x")), "이 프로젝트에 붙은 저장소가 아니에요");
  }
  assert.equal(listWork(app, { projectId: P }).length, 1, "거절된 이슈가 남았다");
});

test("#469 저장소 칸 고치기: 바꾸기·null 로 비우기·version 검사, 빠지면 그대로, 감사에는 칸 이름만", () => {
  const { app, P } = world();
  const w = createWork(app, { projectId: P, title: "일" }, "x");
  assert.equal(w.repoRoot, null, "만들 때 저장소를 저절로 채웠다(옛 동작이 바뀜)");
  const a = updateWork(app, w.id, w.version, { repoRoot: ROOT_B }, "x");
  assert.equal(a.repoRoot, ROOT_B);
  assert.equal(a.version, w.version + 1);
  const b = updateWork(app, w.id, a.version, { title: "제목만" }, "x");
  assert.equal(b.repoRoot, ROOT_B, "칸이 빠진 고치기가 저장소를 지웠다");
  throwsCode(() => updateWork(app, w.id, a.version, { repoRoot: ROOT_A }, "x"), "CONFLICT", "낡은 version");
  throwsCode(() => updateWork(app, w.id, b.version, { repoRoot: ROOT_C }, "x"), "BAD_INPUT", "다른 프로젝트 저장소");
  assert.equal(getWork(app, w.id).version, b.version, "거절된 고치기가 version 을 올렸다");
  const c = updateWork(app, w.id, b.version, { repoRoot: null }, "x");
  assert.equal(c.repoRoot, null);
  const updates = all<{ detail: string }>(app.db, "SELECT detail FROM audit WHERE subject = ? AND action = 'work.update' ORDER BY rowid", w.id).map((r) => JSON.parse(r.detail) as { fields: string[] });
  assert.deepEqual(updates[0]?.fields.sort(), ["repoRoot"]);
  assert.equal(JSON.stringify(updates).includes(ROOT_B), false, "감사에 저장소 값이 들어갔다");
});

test("#469 옛 데이터: 새 칸 없이 들어간 이슈는 저장소 null · 약속 메모 '' · 앞 이슈 [] 로 읽힌다", () => {
  const { app, P } = world();
  const at = app.now().toISOString();
  run(app.db, "INSERT INTO work_items (id, project_id, title, created_at, updated_at) VALUES ('work-old-00000001', ?, '옛 이슈', ?, ?)", P, at, at);
  const w = getWork(app, "work-old-00000001");
  assert.equal(w.repoRoot, null);
  assert.equal(w.promiseNote, "");
  assert.deepEqual(w.dependsOn, []);
  assert.deepEqual(waitingOn(app, w), []);
  assert.deepEqual(listWork(app, { projectId: P }).map((x) => [x.id, x.repoRoot, x.promiseNote, x.dependsOn]), [["work-old-00000001", null, "", []]]);
});

test("#469 이행: 3단계까지만 있는 옛 DB 를 다시 열면 4단계가 칸과 표를 더하고, 옛 이슈·저장소 줄은 그대로 읽힌다", () => {
  const dir = mkdtempSync(join(tmpdir(), "orbit-orb469-mig-"));
  try {
    const db1 = openDb(dir);
    const app1 = makeApp({ home: dir, db: db1, env: {} });
    ensureOrg(app1);
    const P = createProject(app1, { name: "옛" }, "x").id;
    linkRepo(app1, P, repo(ROOT_A, "front"), "x");
    const old = createWork(app1, { projectId: P, title: "옛 이슈" }, "x");
    db1.exec(`DROP TABLE work_deps;
      ALTER TABLE work_items DROP COLUMN repo_root; ALTER TABLE work_items DROP COLUMN promise_note;
      ALTER TABLE project_repos DROP COLUMN base_branch; ALTER TABLE project_repos DROP COLUMN branch_missing;
      ALTER TABLE project_repos DROP COLUMN agent_id; ALTER TABLE work_items DROP COLUMN recount_rev;
      DELETE FROM schema_steps WHERE module = 'org' AND step > 3;`); // 5단계 #476 · 6단계 #529 칸도 걷는다
    db1.close();
    const db2 = openDb(dir);
    try {
      const app2 = makeApp({ home: dir, db: db2, env: {} });
      const w = getWork(app2, old.id);
      assert.deepEqual([w.title, w.repoRoot, w.promiseNote, w.dependsOn], ["옛 이슈", null, "", []]);
      const p = getProject(app2, P);
      assert.deepEqual(p.repos.map((r) => [r.rootCommit, r.baseBranch, r.branchMissing]), [[ROOT_A, null, false]]);
      assert.equal(repoBranch(p, p.repos[0]!), "main");
      assert.deepEqual(all<{ step: number }>(db2, "SELECT step FROM schema_steps WHERE module = 'org' ORDER BY step").map((r) => Number(r.step)), [1, 2, 3, 4, 5, 6]);
      const next = createWork(app2, { projectId: P, title: "새 이슈", repoRoot: ROOT_A, dependsOn: [old.id], promiseNote: "약속" }, "x");
      assert.deepEqual([next.repoRoot, next.dependsOn, next.promiseNote], [ROOT_A, [old.id], "약속"]);
    } finally {
      db2.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// ── 먼저 끝나야 할 이슈 (#471) ──

test("#471 앞 이슈: 만든 순서를 지키고 같은 id 는 한 번만, 목록·상세 둘 다 같은 값", () => {
  const { app, P } = world();
  const a = createWork(app, { projectId: P, title: "A" }, "x");
  const b = createWork(app, { projectId: P, title: "B" }, "x");
  const c = createWork(app, { projectId: P, title: "C" }, "x");
  const w = createWork(app, { projectId: P, title: "W", dependsOn: [c.id, a.id, c.id, b.id] }, "x");
  assert.deepEqual(w.dependsOn, [c.id, a.id, b.id]);
  assert.deepEqual(listWork(app, { ids: [w.id] })[0]?.dependsOn, [c.id, a.id, b.id]);
  // 통째 바꾸기 - 시각이 같아도 준 순서 그대로
  const u = updateWork(app, w.id, w.version, { dependsOn: [b.id, c.id] }, "x");
  assert.deepEqual(u.dependsOn, [b.id, c.id]);
  assert.deepEqual(getWork(app, w.id).dependsOn, [b.id, c.id]);
  // 빠지면 그대로, null·[] 이면 비우기
  const t = updateWork(app, w.id, u.version, { title: "W2" }, "x");
  assert.deepEqual(t.dependsOn, [b.id, c.id]);
  const n = updateWork(app, w.id, t.version, { dependsOn: null }, "x");
  assert.deepEqual(n.dependsOn, []);
  assert.equal(one<{ n: number }>(app.db, "SELECT COUNT(*) AS n FROM work_deps WHERE work_id = ?", w.id)?.n, 0);
});

test("#471 앞 이슈 거절: 다른 프로젝트 · 없는 이슈 · 자기 자신 · 20개 넘음 · 목록 아님 - 거절되면 아무것도 안 바뀐다", () => {
  const { app, P, Q } = world();
  const a = createWork(app, { projectId: P, title: "A" }, "x");
  const q = createWork(app, { projectId: Q, title: "Q 일" }, "x");
  throwsCode(() => createWork(app, { projectId: P, title: "x", dependsOn: [q.id] }, "x"), "BAD_INPUT", "다른 프로젝트");
  throwsCode(() => createWork(app, { projectId: P, title: "x", dependsOn: ["work-zzzzzz-00000000"] }, "x"), "NOT_FOUND", "없는 이슈");
  throwsCode(() => createWork(app, { projectId: P, title: "x", dependsOn: "A" }, "x"), "BAD_INPUT", "목록 아님");
  throwsCode(() => createWork(app, { projectId: P, title: "x", dependsOn: ["../etc"] }, "x"), "BAD_INPUT", "id 모양 아님");
  const many = Array.from({ length: MAX_DEPENDS_ON }, (_, i) => createWork(app, { projectId: P, title: `D${i}` }, "x").id);
  assert.equal(createWork(app, { projectId: P, title: "스무 개", dependsOn: many }, "x").dependsOn.length, MAX_DEPENDS_ON);
  throwsCode(() => createWork(app, { projectId: P, title: "x", dependsOn: [...many, a.id] }, "x"), "BAD_INPUT", "21개");
  const before = listWork(app, { projectId: P }).length;
  assert.equal(before, 1 + MAX_DEPENDS_ON + 1, "거절된 만들기가 이슈를 남겼다");
  throwsCode(() => updateWork(app, a.id, a.version, { dependsOn: [a.id] }, "x"), "BAD_INPUT", "자기 자신");
  throwsCode(() => updateWork(app, a.id, a.version, { dependsOn: [q.id] }, "x"), "BAD_INPUT", "다른 프로젝트(고치기)");
  assert.equal(getWork(app, a.id).version, a.version);
  assert.deepEqual(getWork(app, a.id).dependsOn, []);
});

test("#471 고리 금지: A→B 뒤 B→A, A→B→C 뒤 C→A 는 '서로 기다려요' 로 거절, 고리 아닌 갈래(다이아몬드)는 된다", () => {
  const { app, P } = world();
  const a = createWork(app, { projectId: P, title: "A" }, "x");
  const b = createWork(app, { projectId: P, title: "B" }, "x");
  const c = createWork(app, { projectId: P, title: "C" }, "x");
  const d = createWork(app, { projectId: P, title: "D" }, "x");
  const a1 = updateWork(app, a.id, a.version, { dependsOn: [b.id] }, "x");
  throwsCode(() => updateWork(app, b.id, b.version, { dependsOn: [a.id] }, "x"), "BAD_INPUT", "두 칸 고리");
  assert.equal(errMsg(() => updateWork(app, b.id, b.version, { dependsOn: [a.id] }, "x")), "먼저 끝나야 할 이슈가 서로 기다려요");
  const b1 = updateWork(app, b.id, b.version, { dependsOn: [c.id] }, "x");
  throwsCode(() => updateWork(app, c.id, c.version, { dependsOn: [d.id, a.id] }, "x"), "BAD_INPUT", "세 칸 고리");
  assert.deepEqual(getWork(app, c.id).dependsOn, [], "거절된 고리가 남았다");
  // 다이아몬드: D 가 B·C 둘 다를 기다리고 B 도 C 를 기다린다 - 고리가 아니다
  const d1 = updateWork(app, d.id, d.version, { dependsOn: [b.id, c.id] }, "x");
  assert.deepEqual(d1.dependsOn, [b.id, c.id]);
  assert.deepEqual([a1.dependsOn, b1.dependsOn], [[b.id], [c.id]]);
});

test("#471 waitingOn: 끝(done)이 아닌 앞 이슈만 만든 순서로 - 취소도 기다림이고, 다시 열면 다시 기다린다", () => {
  const { app, P } = world();
  const agent = createAgent(app, { name: "builder-w", role: "builder", projectId: P }, "x").id;
  const a = createWork(app, { projectId: P, title: "A" }, "x");
  const b = createWork(app, { projectId: P, title: "B" }, "x");
  const c = createWork(app, { projectId: P, title: "C" }, "x");
  const w = createWork(app, { projectId: P, title: "W", dependsOn: [a.id, b.id, c.id] }, "x");
  assert.deepEqual(waitingOn(app, w).map((x) => [x.title, x.status]), [["A", "todo"], ["B", "todo"], ["C", "todo"]]);
  assert.ok(checkoutWork(app, a.id, "run-a-00000001", agent));
  finishCheckout(app, a.id, "run-a-00000001", "in_review", "x");
  transitionWork(app, a.id, "done", "x");
  transitionWork(app, b.id, "cancelled", "x");
  assert.deepEqual(waitingOn(app, w).map((x) => [x.id, x.status]), [[b.id, "cancelled"], [c.id, "todo"]], "취소를 통과로 봤다");
  transitionWork(app, a.id, "todo", "x");
  assert.deepEqual(waitingOn(app, w).map((x) => x.id), [a.id, b.id, c.id], "다시 연 앞 이슈를 끝으로 봤다");
});

test("#471 waitingOn 은 옛 제목 속 Orbit 로그인 값을 가려서 돌려준다", () => {
  const { app, P } = world();
  const token = mintLoginToken(app, "test");
  const a = createWork(app, { projectId: P, title: "A" }, "x");
  run(app.db, "UPDATE work_items SET title = ? WHERE id = ?", `옛 제목 ${token} 끝`, a.id);
  const w = createWork(app, { projectId: P, title: "W", dependsOn: [a.id] }, "x");
  const t = waitingOn(app, w)[0]?.title ?? "";
  assert.equal(t.includes(token), false, "로그인 값이 그대로 나갔다");
  assert.match(t, /^옛 제목 .+ 끝$/);
});

// ── 하위 이슈 입구 (#472) ──

test("#472 parentId 거르기: 그 이슈의 바로 아래 이슈만, 다른 거르기와 함께", () => {
  const { app, P } = world();
  const top = createWork(app, { projectId: P, title: "큰 일" }, "x");
  const other = createWork(app, { projectId: P, title: "다른 큰 일" }, "x");
  const s1 = createWork(app, { projectId: P, title: "하위 1", parentId: top.id, repoRoot: ROOT_A }, "x");
  const s2 = createWork(app, { projectId: P, title: "하위 2", parentId: top.id, repoRoot: ROOT_B, dependsOn: [s1.id] }, "x");
  const grand = createWork(app, { projectId: P, title: "손자", parentId: s1.id }, "x");
  createWork(app, { projectId: P, title: "남의 하위", parentId: other.id }, "x");
  assert.deepEqual(listWork(app, { parentId: top.id }).map((x) => x.id).sort(), [s1.id, s2.id].sort());
  assert.deepEqual(listWork(app, { parentId: s1.id }).map((x) => x.id), [grand.id]);
  transitionWork(app, s1.id, "blocked", "x");
  assert.deepEqual(listWork(app, { parentId: top.id, status: "todo" }).map((x) => x.id), [s2.id]);
  assert.deepEqual(listWork(app, { parentId: top.id, status: "todo" })[0]?.dependsOn, [s1.id]);
  assert.equal(listWork(app, { projectId: P }).length, 6, "parentId 없으면 전부");
});

// ── 약속 메모 (#473) ──

test("#473 약속 메모: 2000자까지 · 줄바꿈 허용 · 저장 전 로그인 값 가림 · 빈 값은 '' · 고치기·가림 도우미", () => {
  const { app, P } = world();
  const token = mintLoginToken(app, "test");
  const w = createWork(app, { projectId: P, title: "W", promiseNote: `API 는 /v2 로 바꿈\r\n토큰 ${token}` }, "x");
  assert.equal(w.promiseNote.includes(token), false, "로그인 값이 저장됐다");
  assert.match(w.promiseNote, /^API 는 \/v2 로 바꿈\n토큰 /);
  const stored = one<{ promise_note: string }>(app.db, "SELECT promise_note FROM work_items WHERE id = ?", w.id)?.promise_note ?? "";
  assert.equal(stored.includes(token), false, "DB 에 로그인 값이 남았다");
  throwsCode(() => createWork(app, { projectId: P, title: "x", promiseNote: "가".repeat(2001) }, "x"), "BAD_INPUT", "2001자");
  assert.equal(createWork(app, { projectId: P, title: "x", promiseNote: "가".repeat(2000) }, "x").promiseNote.length, 2000);
  assert.equal(createWork(app, { projectId: P, title: "y" }, "x").promiseNote, "");
  const u = updateWork(app, w.id, w.version, { promiseNote: "새 약속" }, "x");
  assert.equal(u.promiseNote, "새 약속");
  const e = updateWork(app, w.id, u.version, { promiseNote: "" }, "x");
  assert.equal(e.promiseNote, "");
  // 옛 메모 속 로그인 값 - 화면·지시문으로 나갈 때 가림 도우미가 가린다
  const token2 = mintLoginToken(app, "test");
  run(app.db, "UPDATE work_items SET promise_note = ? WHERE id = ?", `옛 메모 ${token2}`, w.id);
  assert.equal(workTextMasker(app)(getWork(app, w.id)).promiseNote.includes(token2), false);
});

test("#473 약속 메모 가림은 쓰기 잠금(tx) 밖에서 - 로그인 값 조회가 덩어리 안에서 일어나지 않는다", () => {
  const { app, P } = world();
  const w = createWork(app, { projectId: P, title: "W", promiseNote: "옛 메모" }, "x");
  const token = mintLoginToken(app, "test");
  const prepare = app.db.prepare;
  const lookups: boolean[] = [];
  app.db.prepare = function (sql) {
    if (sql.includes("SELECT token_hash FROM web_tokens")) lookups.push(inTx(app.db));
    return prepare.call(this, sql);
  };
  try {
    const u = updateWork(app, w.id, w.version, { promiseNote: `새 메모 (${token})` }, "x");
    assert.equal(u.promiseNote, "새 메모 (***)");
    assert.ok(lookups.length > 0, "로그인 값 조회를 하지 않았다");
    assert.deepEqual(lookups.filter((x) => x), [], "쓰기 잠금 안에서 로그인 값을 조회했다");
    // 메모 칸을 안 건드린 고치기도 응답의 옛 메모(로그인 값 든)를 잠금 밖에서 가린다
    const token2 = mintLoginToken(app, "test");
    run(app.db, "UPDATE work_items SET promise_note = ? WHERE id = ?", `옛 메모 (${token2})`, w.id);
    lookups.length = 0;
    const t = updateWork(app, w.id, u.version, { title: "제목만" }, "x");
    assert.equal(t.promiseNote, "옛 메모 (***)");
    assert.ok(lookups.length > 0, "옛 메모의 로그인 값 조회를 하지 않았다");
    assert.deepEqual(lookups.filter((x) => x), [], "옛 메모를 쓰기 잠금 안에서 가렸다");
  } finally {
    app.db.prepare = prepare;
  }
});

test("#473 트래커에서 가져온 이슈도 Orbit 칸(저장소·앞 이슈·약속 메모)은 고친다 - 제목·본문은 여전히 트래커가 원본", () => {
  const { app, P } = world();
  const a = createWork(app, { projectId: P, title: "A" }, "x");
  const t = createWork(app, { projectId: P, title: "트래커 일", source: "github", externalRef: "o/r#1" }, "x");
  const u = updateWork(app, t.id, t.version, { repoRoot: ROOT_A, dependsOn: [a.id], promiseNote: "약속" }, "x");
  assert.deepEqual([u.repoRoot, u.dependsOn, u.promiseNote], [ROOT_A, [a.id], "약속"]);
  throwsCode(() => updateWork(app, t.id, u.version, { title: "바꿈" }, "x"), "FORBIDDEN", "트래커 제목");
});

// ── 저장소별 브랜치 (#470) ──

test("#470 repoBranch: 저장소에 정한 브랜치 → 프로젝트 감시 브랜치 첫째 → main", () => {
  const { app, P } = world();
  const p = getProject(app, P);
  assert.equal(repoBranch(p, { baseBranch: "release/1.2" }), "release/1.2");
  assert.equal(repoBranch(p, { baseBranch: null }), "main");
  const q = updateProject(app, P, { watchBranches: ["develop", "main"] }, "x");
  assert.equal(repoBranch(q, { baseBranch: null }), "develop");
  assert.equal(repoBranch({ ...q, watchBranches: [] }, { baseBranch: null }), "main");
});

test("#470 setRepoBranch: 정하기·비우기·감사 한 줄, 다른 저장소는 그대로, 다시 붙여도 남는다", () => {
  const { app, P } = world();
  const p1 = setRepoBranch(app, P, ROOT_B, "develop", "person:x");
  assert.deepEqual(p1.repos.map((r) => [r.rootCommit, r.baseBranch]), [[ROOT_A, null], [ROOT_B, "develop"]]);
  assert.equal(repoBranch(p1, p1.repos[1]!), "develop");
  assert.equal(repoBranch(p1, p1.repos[0]!), "main");
  linkRepo(app, P, repo(ROOT_B, "back-renamed"), "x");
  assert.equal(getProject(app, P).repos[1]?.baseBranch, "develop", "다시 붙이기가 기본 브랜치를 지웠다");
  const p2 = setRepoBranch(app, P, ROOT_B, null, "person:x");
  assert.equal(p2.repos[1]?.baseBranch, null);
  const rows = all<{ actor: string; detail: string }>(app.db, "SELECT actor, detail FROM audit WHERE action = 'project.repo.branch' ORDER BY rowid");
  assert.deepEqual(rows.map((r) => [r.actor, JSON.parse(r.detail)]), [
    ["person:x", { rootCommit: ROOT_B, from: null, to: "develop" }],
    ["person:x", { rootCommit: ROOT_B, from: "develop", to: null }],
  ]);
});

test("#470 setRepoBranch 거절: 안전하지 않은 이름은 BAD_INPUT, 남의 프로젝트 저장소·없는 저장소는 NOT_FOUND - 바뀐 것 없음", () => {
  const { app, P, Q } = world();
  for (const bad of ["", "a..b", "-x", "a b", "a;rm", "x".repeat(201), "refs/heads/x.lock", "가지"]) {
    throwsCode(() => setRepoBranch(app, P, ROOT_A, bad, "x"), "BAD_INPUT", JSON.stringify(bad));
  }
  throwsCode(() => setRepoBranch(app, P, ROOT_A, 7 as unknown as string, "x"), "BAD_INPUT", "숫자");
  assert.equal(setRepoBranch(app, P, ROOT_A, "x".repeat(200), "x").repos[0]?.baseBranch, "x".repeat(200));
  throwsCode(() => setRepoBranch(app, P, ROOT_C, "main", "x"), "NOT_FOUND", "다른 프로젝트 저장소");
  throwsCode(() => setRepoBranch(app, P, "d".repeat(40), "main", "x"), "NOT_FOUND", "없는 저장소");
  throwsCode(() => setRepoBranch(app, "prj-zzzzzz-00000000", ROOT_A, "main", "x"), "NOT_FOUND", "없는 프로젝트");
  assert.equal(getProject(app, Q).repos[0]?.baseBranch, null);
  assert.equal(actionsOf(app).filter((a) => a === "project.repo.branch").length, 1);
});

test("#470 setRepoBranchMissing: 바뀔 때만 쓰고 true(알림 폭주 금지), 저장소 줄의 branchMissing 에 보인다", () => {
  const { app, P } = world();
  assert.deepEqual(getProject(app, P).repos.map((r) => r.branchMissing), [false, false]);
  const topics: string[] = [];
  const off = app.bus.on((e) => topics.push(e.topic));
  assert.equal(setRepoBranchMissing(app, ROOT_A, true), true);
  assert.equal(setRepoBranchMissing(app, ROOT_A, true), false, "같은 값을 바뀜으로 셌다");
  assert.deepEqual(getProject(app, P).repos.map((r) => r.branchMissing), [true, false]);
  assert.deepEqual(topics, ["project"], "바뀌지 않은 값에도 알림이 나갔다");
  assert.equal(setRepoBranchMissing(app, ROOT_A, false), true);
  assert.equal(getProject(app, P).repos[0]?.branchMissing, false);
  assert.equal(setRepoBranchMissing(app, "d".repeat(40), true), false, "없는 저장소");
  off();
});
