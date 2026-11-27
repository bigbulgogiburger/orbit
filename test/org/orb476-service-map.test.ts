// #476 서비스 지도(D7 · R11 · R12 · R15 · R20) - 저장소마다 기본 branch 끝 commit 의 .orbit/service.json 을 git 객체에서 읽는다.
// 작업 사본만 바꾼 파일 · 다른 branch 의 파일은 무시하고, 없음은 빈칸, 깨짐 · 너무 큼 · 모양 틀림은 던지지 않고 problem 줄.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { git } from "../../src/runner/git.ts";
import { addPerson, createProject, linkRepo, setMember, setRepoBranch } from "../../src/org/projects.ts";
import { SERVICE_FILE_MAX, SERVICE_TEXT, parseServiceFile, serviceMap } from "../../src/org/service-map.ts";
import { ensureDeploy } from "../../src/deploy/store.ts";
import { run } from "../../src/core/db.ts";
import { cleanupAll, commit, initRepo } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanupAll);
after(cleanup);

const SERVICE = { name: "결제", provides: ["pay-api"], consumes: ["user-api"], deployTarget: "결제 운영" };
const json = (v: unknown) => JSON.stringify(v, null, 2);

function linked(app: ReturnType<typeof memApp>, projectId: string, dir: string, name: string) {
  const root = git(dir, ["rev-list", "--max-parents=0", "HEAD"]).trim();
  linkRepo(app, projectId, { rootCommit: root, localName: name, path: dir, hostUrl: null, approvedAt: "2026-11-27T00:00:00Z" }, "test");
  return root;
}

test("D7 파일이 없으면 빈칸(service null · problem null), 있으면 기본 branch 끝 commit 에서 읽는다", async () => {
  const app = memApp();
  const p = createProject(app, { name: "msa" }, "test");
  const empty = initRepo({ "README.md": "x" });
  const pay = initRepo({ "README.md": "x", ".orbit/service.json": json(SERVICE) });
  const rootEmpty = linked(app, p.id, empty.dir, "front");
  const rootPay = linked(app, p.id, pay.dir, "pay");
  const rows = await serviceMap(app, p.id);
  assert.deepEqual(rows.map((r) => [r.root, r.repoName, r.branch, r.commit, r.problem]), [
    [rootEmpty, "front", "main", empty.head, null],
    [rootPay, "pay", "main", pay.head, null],
  ]);
  assert.equal(rows[0]!.service, null);
  assert.deepEqual(rows[1]!.service, SERVICE);
});

test("D7 작업 사본만 바꾼 파일 · 아직 commit 안 한 파일은 무시한다(git 객체만 믿는다, R15)", async () => {
  const app = memApp();
  const p = createProject(app, { name: "wc" }, "test");
  const pay = initRepo({ "README.md": "x", ".orbit/service.json": json(SERVICE) });
  const empty = initRepo({ "README.md": "x" });
  linked(app, p.id, pay.dir, "pay");
  linked(app, p.id, empty.dir, "front");
  // 작업 사본에서만 고치고(commit 안 함), 다른 저장소에는 commit 안 한 새 파일을 둔다
  writeFileSync(join(pay.dir, ".orbit", "service.json"), json({ ...SERVICE, name: "작업 사본만" }));
  mkdirSync(join(empty.dir, ".orbit"), { recursive: true });
  writeFileSync(join(empty.dir, ".orbit", "service.json"), json({ name: "commit 안 함", provides: [], consumes: [] }));
  const rows = await serviceMap(app, p.id);
  assert.equal(rows[0]!.service?.name, "결제", "작업 사본만 바꾼 파일을 읽었다");
  assert.equal(rows[1]!.service, null, "commit 하지 않은 파일을 읽었다");
  assert.equal(rows[1]!.problem, null);
});

test("D7 HEAD 가 다른 branch 에 있어도 저장소 기본 branch 의 파일을 읽는다 · 기본 branch 를 바꾸면 그 branch 를 읽는다", async () => {
  const app = memApp();
  const p = createProject(app, { name: "branches" }, "test");
  const r = initRepo({ "README.md": "x", ".orbit/service.json": json(SERVICE) });
  const root = linked(app, p.id, r.dir, "pay");
  git(r.dir, ["checkout", "-q", "-b", "feature"]);
  const feature = commit(r.dir, { ".orbit/service.json": json({ ...SERVICE, name: "기능 branch" }) }, "feature");
  let rows = await serviceMap(app, p.id);
  assert.deepEqual([rows[0]!.commit, rows[0]!.service?.name], [r.head, "결제"]);
  setRepoBranch(app, p.id, root, "feature", "test");
  rows = await serviceMap(app, p.id);
  assert.deepEqual([rows[0]!.branch, rows[0]!.commit, rows[0]!.service?.name], ["feature", feature, "기능 branch"]);
});

test("reject: D7 깨진 JSON · 너무 큰 파일 · 모양 틀림 · 파일 아닌 것은 던지지 않고 problem 줄, 다른 저장소는 그대로 읽는다", async () => {
  const app = memApp();
  const p = createProject(app, { name: "bad" }, "test");
  const broken = initRepo({ ".orbit/service.json": "{ name: " });
  const big = initRepo({ ".orbit/service.json": json({ ...SERVICE, pad: "x".repeat(SERVICE_FILE_MAX) }) });
  const shape = initRepo({ ".orbit/service.json": json({ name: 3, provides: "pay" }) });
  const dirShape = initRepo({ ".orbit/service.json/inner.txt": "x" });
  const ok = initRepo({ ".orbit/service.json": json(SERVICE) });
  for (const [i, r] of [broken, big, shape, dirShape, ok].entries()) linked(app, p.id, r.dir, `r${i}`);
  const rows = await serviceMap(app, p.id);
  assert.deepEqual(rows.map((r) => [r.service === null, r.problem]), [
    [true, SERVICE_TEXT.badJson],
    [true, SERVICE_TEXT.tooBig],
    [true, SERVICE_TEXT.badShape],
    [true, SERVICE_TEXT.notFile],
    [false, null],
  ]);
});

test("reject: D7 branch 를 못 찾거나 저장소 폴더가 없으면 commit null + problem, 던지지 않는다", async () => {
  const app = memApp();
  const p = createProject(app, { name: "missing" }, "test");
  const r = initRepo({ ".orbit/service.json": json(SERVICE) });
  const root = linked(app, p.id, r.dir, "pay");
  setRepoBranch(app, p.id, root, "nope", "test");
  linkRepo(app, p.id, { rootCommit: "e".repeat(40), localName: "gone", path: join(r.dir, "..", "no-such-orb476"), hostUrl: null, approvedAt: "2026-11-27T00:00:00Z" }, "test");
  const rows = await serviceMap(app, p.id);
  assert.deepEqual(rows.map((x) => [x.commit, x.service, x.problem]), [[null, null, SERVICE_TEXT.noBranch], [null, null, SERVICE_TEXT.noBranch]]);
});

test("D7 모양 검사: provides · consumes 는 없으면 빈 목록, deployTarget 은 선택, 다른 칸은 버린다 · 상한을 넘으면 거절", () => {
  assert.deepEqual(parseServiceFile(json({ name: " 주문 ", extra: { a: 1 } })), { name: "주문", provides: [], consumes: [] });
  assert.deepEqual(parseServiceFile("﻿" + json({ name: "a", provides: ["x"], consumes: ["y"], deployTarget: "dev" })), { name: "a", provides: ["x"], consumes: ["y"], deployTarget: "dev" });
  assert.throws(() => parseServiceFile(json({ name: "a", provides: Array.from({ length: 51 }, (_, i) => `p${i}`) })));
  assert.throws(() => parseServiceFile(json({ name: "x".repeat(81) })));
  assert.throws(() => parseServiceFile(json({ name: "a", consumes: ["x".repeat(201)] })));
  assert.throws(() => parseServiceFile(json([SERVICE])));
  assert.throws(() => parseServiceFile(json({ name: "a\u0000b" })));
});

test("R12 R20 GET /api/projects/:id/services - 줄마다 서비스, deployTarget 이름이 같은 켜진 대상 하나면 deployTargetId(공백 · 대소문자 무시), 대상을 못 읽는 사람에게는 싣지 않는다", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const member = addPerson(app, { name: "구성원", role: "approver" }, "test");
  const outsider = addPerson(app, { name: "밖", role: "approver" }, "test");
  const p = createProject(app, { name: "api" }, "test");
  setMember(app, p.id, member.id, "approver", "test");
  const pay = initRepo({ ".orbit/service.json": json({ ...SERVICE, deployTarget: "  PAY prod " }) });
  const order = initRepo({ ".orbit/service.json": json({ name: "주문", provides: [], consumes: ["pay-api"], deployTarget: "주문 운영" }) });
  const front = initRepo({ "README.md": "x" });
  linked(app, p.id, pay.dir, "pay");
  linked(app, p.id, order.dir, "order");
  linked(app, p.id, front.dir, "front");
  ensureDeploy(app);
  const target = (id: string, name: string, extra: Record<string, unknown> = {}) =>
    run(app.db, "INSERT INTO deploy_targets VALUES (?, ?)", id, JSON.stringify({ id, name, projectId: p.id, endpoint: "https://ci.example", job: "j", transport: { kind: "https" }, parameters: [], artifact: null, version: 1, credentialRevision: 0, configHash: null, enabled: true, ...extra }));
  target("dpt-pay", "pay prod");
  target("dpt-order", "주문 운영", { archived: true }); // 꺼진 대상은 잇지 않는다
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const r = await o.get(`/api/projects/${p.id}/services`);
  assert.equal(r.status, 200, r.text);
  const rows = (r.json as { services: { repoName: string; service: { name: string } | null; deployTargetId?: string }[] }).services;
  assert.deepEqual(rows.map((x) => [x.repoName, x.service?.name ?? null, x.deployTargetId ?? null]), [["pay", "결제", "dpt-pay"], ["order", "주문", null], ["front", null, null]]);
  assert.equal(Object.hasOwn(rows[2]!, "deployTargetId"), false, "이을 대상이 없는데 칸을 실었다");
  const m = client(ws, await login(app, ws, member.id));
  assert.equal(((await m.get(`/api/projects/${p.id}/services`)).json as { services: { deployTargetId?: string }[] }).services[0]!.deployTargetId, "dpt-pay");
  const x = client(ws, await login(app, ws, outsider.id));
  const xr = await x.get(`/api/projects/${p.id}/services`);
  assert.equal(xr.status, 200, "프로젝트 읽기와 같은 범위(로그인)여야 한다");
  assert.equal((xr.json as { services: { deployTargetId?: string }[] }).services[0]!.deployTargetId, undefined, "배포 대상을 못 읽는 사람에게 대상 id 를 실었다");
  // 대소문자만 다른 대상이 둘이면 어느 것인지 모르니 잇지 않는다
  target("dpt-pay2", "PAY PROD");
  assert.equal(((await o.get(`/api/projects/${p.id}/services`)).json as { services: { deployTargetId?: string }[] }).services[0]!.deployTargetId, undefined);
  assert.equal((await o.get(`/api/projects/prj-none/services`)).status, 404);
});
