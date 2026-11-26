// #469~#473 웹 API - 이슈 만들기·고치기에 저장소·앞 이슈·상위 이슈·약속 메모, 하위 이슈 목록(?parentId=), 상세의 waitingOn,
// 저장소 기본 브랜치 PATCH(프로젝트 관리 권한)와 프로젝트 응답의 baseBranch·branchMissing.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { type Project, addPerson, createProject, linkRepo, setMember, setRepoBranchMissing } from "../../src/org/projects.ts";
import type { WorkItem } from "../../src/org/work.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

const ROOT_A = "a".repeat(40);
const ROOT_B = "b".repeat(40);
const repo = (rootCommit: string, localName: string) => ({ rootCommit, localName, path: `/nonexistent/orb469-web/${localName}`, hostUrl: null, approvedAt: "2026-11-26T00:00:00Z" });
type Detail = WorkItem & { waitingOn: { id: string; title: string; status: string }[] };

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const approver = addPerson(app, { name: "승인자", role: "approver" }, "test");
  const p = createProject(app, { name: "두 저장소" }, "test");
  linkRepo(app, p.id, repo(ROOT_A, "front"), "test");
  linkRepo(app, p.id, repo(ROOT_B, "back"), "test");
  setMember(app, p.id, approver.id, "approver", "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const a = client(ws, await login(app, ws, approver.id));
  return { app, p, o, a };
}

test("#469 #471 #472 #473 POST /api/work 가 저장소·앞 이슈·상위 이슈·약속 메모를 받고, 상세가 waitingOn 까지 준다", async () => {
  const { p, o } = await world();
  const top = (await o.post("/api/work", { projectId: p.id, title: "큰 일" })).json as WorkItem;
  const first = (await o.post("/api/work", { projectId: p.id, title: "API 바꾸기", parentId: top.id, repoRoot: ROOT_B, promiseNote: "GET /v2/items 로 옮김" })).json as WorkItem;
  const r = await o.post("/api/work", { projectId: p.id, title: "화면 맞추기", parentId: top.id, repoRoot: ROOT_A, dependsOn: [first.id] });
  assert.equal(r.status, 200, r.text);
  const second = r.json as WorkItem;
  assert.deepEqual([second.parentId, second.repoRoot, second.dependsOn, second.promiseNote], [top.id, ROOT_A, [first.id], ""]);
  const d = (await o.get(`/api/work/${second.id}`)).json as Detail;
  assert.deepEqual([d.repoRoot, d.promiseNote, d.dependsOn], [ROOT_A, "", [first.id]]);
  assert.deepEqual(d.waitingOn, [{ id: first.id, title: "API 바꾸기", status: "todo" }]);
  const f = (await o.get(`/api/work/${first.id}`)).json as Detail;
  assert.deepEqual([f.repoRoot, f.promiseNote, f.dependsOn, f.waitingOn], [ROOT_B, "GET /v2/items 로 옮김", [], []]);
  // 거절: 남의 저장소 · 고리 · 다른 프로젝트 앞 이슈
  const bad = await o.post("/api/work", { projectId: p.id, title: "x", repoRoot: "c".repeat(40) });
  assert.equal(bad.status, 400);
  assert.match(bad.text, /이 프로젝트에 붙은 저장소가 아니에요/);
  const cyc = await o.patch(`/api/work/${first.id}`, { version: first.version, dependsOn: [second.id] });
  assert.equal(cyc.status, 400);
  assert.match(cyc.text, /먼저 끝나야 할 이슈가 서로 기다려요/);
});

test("#469 #471 #473 PATCH /api/work/:id 로 저장소·앞 이슈·약속 메모를 바꾸고 비운다 - version 검사 그대로", async () => {
  const { p, o } = await world();
  const a = (await o.post("/api/work", { projectId: p.id, title: "A" })).json as WorkItem;
  const w = (await o.post("/api/work", { projectId: p.id, title: "W" })).json as WorkItem;
  const u = await o.patch(`/api/work/${w.id}`, { version: w.version, repoRoot: ROOT_A, dependsOn: [a.id], promiseNote: "약속" });
  assert.equal(u.status, 200, u.text);
  const uw = u.json as WorkItem;
  assert.deepEqual([uw.repoRoot, uw.dependsOn, uw.promiseNote], [ROOT_A, [a.id], "약속"]);
  assert.equal((await o.patch(`/api/work/${w.id}`, { version: w.version, repoRoot: null })).status, 409, "낡은 version 으로 고쳐졌다");
  const c = (await o.patch(`/api/work/${w.id}`, { version: uw.version, repoRoot: null, dependsOn: [], promiseNote: "" })).json as WorkItem;
  assert.deepEqual([c.repoRoot, c.dependsOn, c.promiseNote], [null, [], ""]);
});

test("#472 GET /api/work?parentId= 는 바로 아래 이슈만, 모양이 아닌 id 는 400", async () => {
  const { p, o } = await world();
  const top = (await o.post("/api/work", { projectId: p.id, title: "큰 일" })).json as WorkItem;
  const s1 = (await o.post("/api/work", { projectId: p.id, title: "하위 1", parentId: top.id })).json as WorkItem;
  const s2 = (await o.post("/api/work", { projectId: p.id, title: "하위 2", parentId: top.id, dependsOn: [s1.id] })).json as WorkItem;
  await o.post("/api/work", { projectId: p.id, title: "손자", parentId: s1.id });
  const r = await o.get(`/api/work?parentId=${top.id}`);
  assert.equal(r.status, 200, r.text);
  const items = (r.json as { items: WorkItem[] }).items;
  assert.deepEqual(items.map((x) => x.id).sort(), [s1.id, s2.id].sort());
  assert.deepEqual(items.find((x) => x.id === s2.id)?.dependsOn, [s1.id], "목록에 앞 이슈가 빠졌다");
  assert.equal((await o.get("/api/work?parentId=../x")).status, 400);
  assert.deepEqual(((await o.get("/api/work?parentId=work-zzzzzz-00000000")).json as { items: WorkItem[] }).items, []);
});

test("#470 PATCH /api/projects/:id/repos/:root - 프로젝트 관리자만, baseBranch 칸이 없으면 400, 프로젝트 응답에 baseBranch·branchMissing", async () => {
  const { app, p, o, a } = await world();
  const before = (await o.get(`/api/projects/${p.id}`)).json as { project: Project };
  assert.deepEqual(before.project.repos.map((r) => [r.rootCommit, r.baseBranch, r.branchMissing]), [[ROOT_A, null, false], [ROOT_B, null, false]]);
  // 결정 권한(approver)만 있는 사람은 프로젝트 설정을 못 바꾼다
  assert.equal((await a.patch(`/api/projects/${p.id}/repos/${ROOT_B}`, { baseBranch: "develop" })).status, 403);
  assert.equal((await o.patch(`/api/projects/${p.id}/repos/${ROOT_B}`, {})).status, 400, "칸 없는 본문을 비우기로 읽었다");
  assert.equal((await o.patch(`/api/projects/${p.id}/repos/${ROOT_B}`, { baseBranch: 3 })).status, 400);
  assert.equal((await o.patch(`/api/projects/${p.id}/repos/${ROOT_B}`, { baseBranch: "a..b" })).status, 400);
  assert.equal((await o.patch(`/api/projects/${p.id}/repos/${"c".repeat(40)}`, { baseBranch: "main" })).status, 404);
  const listAfterRejects = (await o.get("/api/projects")).json as { projects: Project[] };
  assert.equal(listAfterRejects.projects.find((x) => x.id === p.id)?.repos[1]?.baseBranch, null, "거절된 요청이 브랜치를 바꿨다");
  const ok = await o.patch(`/api/projects/${p.id}/repos/${ROOT_B}`, { baseBranch: "develop" });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual((ok.json as Project).repos.map((r) => r.baseBranch), [null, "develop"]);
  setRepoBranchMissing(app, ROOT_B, true);
  const list = (await o.get("/api/projects")).json as { projects: Project[] };
  assert.deepEqual(list.projects.find((x) => x.id === p.id)?.repos.map((r) => [r.baseBranch, r.branchMissing]), [[null, false], ["develop", true]]);
  const cleared = (await o.patch(`/api/projects/${p.id}/repos/${ROOT_B}`, { baseBranch: null })).json as Project;
  assert.equal(cleared.repos[1]?.baseBranch, null);
});
