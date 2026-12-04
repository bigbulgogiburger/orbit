// ORB-538 R5 - 감사 기록을 서버가 종류(동작 앞부분)로 거르고, before 커서로 끝까지 빠짐 · 겹침 없이 이어 읽는다.
// 되돌리면 빨개지는 곳: listAudit 의 prefixes 조건 · before 조건 · auditPage 의 next · /api/audit 의 prefix · before · prefixes.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type App, makeApp } from "../../src/core/app.ts";
import { audit, auditPage, auditPrefixes, ensureAudit, listAudit } from "../../src/core/audit.ts";
import { openDb } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { addPerson } from "../../src/org/projects.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);

const T0 = new Date("2026-12-04T09:00:00.000Z");

function fresh(): App {
  const app = makeApp({ home: "(memory)", db: openDb(":memory:"), now: () => T0 });
  ensureAudit(app);
  return app;
}

/** 줄 240개 - work · approval · brain · 비슷한 이름(workx · work_item) · 점 없는 동작을 섞는다. */
function seed(app: App): { work: number[]; approval: number[]; all: number } {
  const work: number[] = [];
  const approval: number[] = [];
  let id = 0;
  const kinds = ["work.create", "approval.receive", "brain.save", "workx.create", "work_item.x", "work", "work.update", "memory.add"];
  for (let i = 0; i < 240; i++) {
    const action = kinds[i % kinds.length]!;
    audit(app, "person:t", action, i % 3 === 0 ? "work-a" : "work-b", { n: i });
    id++;
    if (action === "work.create" || action === "work.update" || action === "work") work.push(id);
    if (action === "approval.receive") approval.push(id);
  }
  return { work, approval, all: id };
}

/** before 로 끝까지 읽는다 - 쪽마다 새것부터, 마지막 next 는 null. */
function readAll(app: App, q: { prefixes?: string[]; subject?: string }, limit: number): { ids: number[]; pages: number; lastNext: number | null } {
  const ids: number[] = [];
  let before: number | undefined;
  let pages = 0;
  for (;;) {
    const p = auditPage(app, { ...q, limit, ...(before === undefined ? {} : { before }) });
    pages++;
    ids.push(...p.entries.map((e) => e.id));
    if (p.next === null) return { ids, pages, lastNext: p.next };
    assert.equal(p.next, p.entries.at(-1)!.id, "next 는 이 쪽 마지막 id 다");
    before = p.next;
    assert.ok(pages < 100, "끝나지 않는다");
  }
}

test("ORB-538 prefix 거르기 + before 커서: 빠짐 · 겹침 없이 끝까지, 마지막 next 는 null", () => {
  const app = fresh();
  const s = seed(app);
  const r = readAll(app, { prefixes: ["work"] }, 7);
  assert.deepEqual(r.ids, [...s.work].reverse(), "work 종류만, 새것부터, 빠짐 · 겹침 없이");
  assert.equal(new Set(r.ids).size, r.ids.length);
  assert.ok(r.pages > 3, "여러 쪽에 걸쳐 읽었다");
  assert.equal(r.lastNext, null);
  // 비슷한 이름(workx · work_item)은 work 에 들지 않는다
  for (const id of r.ids) assert.match(listAudit(app, { before: id + 1, limit: 1 })[0]!.action, /^work(\.|$)/);
});

test("ORB-538 거르지 않으면 모든 줄을 끝까지 - 하루 전 줄도 닿는다(최근 80건 창에 갇히지 않음)", () => {
  const app = fresh();
  const s = seed(app);
  const r = readAll(app, {}, 80);
  assert.equal(r.ids.length, s.all);
  assert.deepEqual(r.ids, Array.from({ length: s.all }, (_, i) => s.all - i));
  assert.equal(r.lastNext, null);
  // 딱 맞게 찬 마지막 쪽도 next 는 null(빈 쪽을 한 번 더 읽게 하지 않는다)
  const exact = auditPage(app, { limit: s.all });
  assert.equal(exact.entries.length, s.all);
  assert.equal(exact.next, null);
});

test("ORB-538 여러 접두를 함께 · subject 와 함께", () => {
  const app = fresh();
  const s = seed(app);
  const both = readAll(app, { prefixes: ["work", "approval"] }, 9).ids;
  assert.deepEqual(both, [...s.work, ...s.approval].sort((a, b) => b - a));
  const withSubject = readAll(app, { prefixes: ["approval"], subject: "work-a" }, 4).ids;
  const expect = s.approval.filter((id) => (id - 1) % 3 === 0).reverse();
  assert.ok(expect.length > 4);
  assert.deepEqual(withSubject, expect);
  for (const e of listAudit(app, { prefixes: ["approval"], subject: "work-a", limit: 1000 })) assert.equal(e.subject, "work-a");
});

test("ORB-538 전체 감사의 접두 목록은 첫 쪽과 상관없이 전부(DISTINCT)", () => {
  const app = fresh();
  seed(app);
  assert.deepEqual(auditPrefixes(app), ["approval", "brain", "memory", "work", "work_item", "workx"]);
});

test("ORB-538 나쁜 prefix · before 는 SQL 에 닿기 전에 거절", () => {
  const app = fresh();
  seed(app);
  for (const bad of ["work' OR 1=1 --", "work%", "Work", "a.b", "", "1work", "x".repeat(42), "work) OR (1=1"]) {
    assert.throws(() => listAudit(app, { prefixes: [bad] }), (e) => e instanceof OrbitError && e.code === "BAD_INPUT", bad);
  }
  assert.throws(() => listAudit(app, { prefixes: [] }), (e) => e instanceof OrbitError && e.code === "BAD_INPUT");
  for (const bad of [0, -1, 1.5, Number.NaN]) assert.throws(() => listAudit(app, { before: bad }), (e) => e instanceof OrbitError && e.code === "BAD_INPUT", String(bad));
});

test("ORB-538 /api/audit: prefix(쉼표 여럿) · before → {entries, next, prefixes}, prefixes 는 첫 쪽에만, 나쁜 값은 400", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인", role: "owner" }, "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const call = (_: App, _m: string, path: string) => o.get(path).then((r) => ({ status: r.status, body: r.json }));
  for (let i = 0; i < 30; i++) audit(app, "person:t", i % 2 === 0 ? "work.create" : "approval.receive", `work-${i}`);
  audit(app, "person:t", "brain.save", "b");
  const first = await call(app, "GET", "/api/audit?limit=6&prefix=work");
  assert.equal(first.status, 200);
  const body = first.body as { entries: { id: number; action: string }[]; next: number | null; prefixes?: string[] };
  assert.equal(body.entries.length, 6);
  assert.ok(body.entries.every((e) => e.action === "work.create"));
  assert.equal(body.next, body.entries.at(-1)!.id);
  assert.ok(body.prefixes?.includes("approval") && body.prefixes.includes("brain") && body.prefixes.includes("work"));
  const seen = body.entries.map((e) => e.id);
  let next: number | null = body.next;
  while (next !== null) {
    const r = await call(app, "GET", `/api/audit?limit=6&prefix=work&before=${next}`);
    assert.equal(r.status, 200);
    const b = r.body as { entries: { id: number; action: string }[]; next: number | null; prefixes?: string[] };
    assert.equal(b.prefixes, undefined, "다음 쪽에는 접두 목록을 다시 싣지 않는다");
    seen.push(...b.entries.map((e) => e.id));
    next = b.next;
  }
  assert.equal(seen.length, 15);
  assert.equal(new Set(seen).size, 15);
  const two = await call(app, "GET", "/api/audit?limit=100&prefix=work,brain");
  // 데몬 준비(bootstrap)가 남긴 brain.* 줄이 있을 수 있어 DB 에서 직접 센 수와 맞춘다 - 적어도 work 15 + brain 1
  const twoIds = (two.body as { entries: { id: number }[] }).entries.map((e) => e.id);
  assert.deepEqual(twoIds, listAudit(app, { prefixes: ["work", "brain"], limit: 1000 }).map((e) => e.id));
  assert.ok(twoIds.length >= 16);
  // 옛 호출처(저장소 화면 ?subject=)는 그대로 entries 를 받는다
  const bySubject = await call(app, "GET", "/api/audit?subject=work-3");
  assert.equal((bySubject.body as { entries: unknown[] }).entries.length, 1);
  for (const bad of ["prefix=work%27%20OR%201%3D1", "prefix=work,", "prefix=a.b", "before=0", "before=-3", "before=1.5", "before=abc"]) {
    const r = await call(app, "GET", `/api/audit?${bad}`);
    assert.equal(r.status, 400, bad);
  }
});
