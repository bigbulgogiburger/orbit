// 기억 API 시험(ORB-30) - 검색은 늘 한 프로젝트(projectId 필수), 바꾸는 길(메모·재색인·인계 문서)은 그 프로젝트의 owner·approver 만.
// 다른 프로젝트 owner·구성원 아닌 approver·viewer 는 403 이고 아무것도 남지 않는다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { run } from "../../src/core/db.ts";
import { searchMemory } from "../../src/memory/memory.ts";
import { addPerson } from "../../src/org/projects.ts";
import type { Project } from "../../src/org/projects.ts";
import type { WorkItem } from "../../src/org/work.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const alice = addPerson(app, { name: "앨리스", role: "approver" }, "test"); // 알파의 프로젝트 owner
  const carol = addPerson(app, { name: "캐럴", role: "approver" }, "test"); // 알파의 approver
  const bob = addPerson(app, { name: "밥", role: "approver" }, "test"); // 어느 프로젝트 구성원도 아님
  const vera = addPerson(app, { name: "베라", role: "viewer" }, "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const a = client(ws, await login(app, ws, alice.id));
  const c = client(ws, await login(app, ws, carol.id));
  const b = client(ws, await login(app, ws, bob.id));
  const v = client(ws, await login(app, ws, vera.id));
  const alpha = (await o.post("/api/projects", { name: "알파" })).json as Project;
  const beta = (await o.post("/api/projects", { name: "베타" })).json as Project;
  assert.equal((await o.put(`/api/projects/${alpha.id}/members/${alice.id}`, { role: "owner" })).status, 200);
  assert.equal((await o.put(`/api/projects/${alpha.id}/members/${carol.id}`, { role: "approver" })).status, 200);
  return { app, o, a, c, b, v, alpha, beta };
}

test("검색 API - projectId 가 없으면 400, 2글자 질의도 찾고, 결과에 잘림·색인 상태가 함께 온다", async () => {
  const { app, c, alpha, beta } = await world();
  assert.equal((await c.post("/api/memory", { projectId: alpha.id, title: "결제 실패 원인", body: "카드사 응답 시간 초과" })).status, 200);
  assert.equal((await c.get(`/api/memory?q=${encodeURIComponent("결제")}`)).status, 400, "프로젝트 없이 검색했다");
  const r = (await c.get(`/api/memory?projectId=${alpha.id}&q=${encodeURIComponent("결제")}`)).json as { results: { title: string }[]; truncated: boolean; mode: string; index: string };
  assert.deepEqual(r.results.map((x) => x.title), ["결제 실패 원인"]);
  assert.equal(r.mode, "like");
  assert.equal(r.truncated, false);
  assert.equal(r.index, "ok");
  const other = (await c.get(`/api/memory?projectId=${beta.id}&q=${encodeURIComponent("결제")}`)).json as { results: unknown[] };
  assert.equal(other.results.length, 0, "다른 프로젝트 검색에 나왔다");
  assert.equal(searchMemory(app, { projectId: alpha.id, q: "" }).results.length, 1);
});

test("reject: 메모는 그 프로젝트의 owner·approver 만 - 다른 프로젝트 owner·구성원 아닌 approver·viewer 는 403, 아무것도 남지 않는다", async () => {
  const { app, o, a, c, b, v, alpha, beta } = await world();
  assert.equal((await b.post("/api/memory", { projectId: alpha.id, title: "남의 메모" })).status, 403, "구성원 아닌 approver");
  assert.equal((await a.post("/api/memory", { projectId: beta.id, title: "남의 메모" })).status, 403, "다른 프로젝트 owner");
  assert.equal((await v.post("/api/memory", { projectId: alpha.id, title: "남의 메모" })).status, 403, "viewer");
  assert.equal(searchMemory(app, { projectId: alpha.id, q: "" }).results.length, 0);
  assert.equal(searchMemory(app, { projectId: beta.id, q: "" }).results.length, 0);
  assert.equal((await c.post("/api/memory", { projectId: alpha.id, title: "알파 메모", kind: "fact" })).status, 200);
  assert.equal((await a.post("/api/memory", { projectId: alpha.id, title: "알파 owner 메모" })).status, 200);
  assert.equal((await o.post("/api/memory", { projectId: beta.id, title: "전체 owner 메모" })).status, 200);
  assert.equal((await c.post("/api/memory", { projectId: alpha.id, title: "결정인 척", kind: "decision" })).status, 400, "사람이 결정 메모리를 직접 만들었다");
  assert.equal((await b.post("/api/memory/reindex", { projectId: alpha.id })).status, 403);
  assert.equal((await c.post("/api/memory/reindex", { projectId: alpha.id })).status, 200);
});

test("reject: 인계 문서는 대상(프로젝트·이슈)이 속한 프로젝트의 owner·approver 만 새 판을 쓴다 - 남은 403, 판이 늘지 않는다", async () => {
  const { a, c, b, v, alpha, beta } = await world();
  const w = (await c.post("/api/work", { projectId: alpha.id, title: "결제 모듈 교체" })).json as WorkItem;
  assert.equal((await b.put(`/api/handoff/project/${alpha.id}`, { body: "남이 씀" })).status, 403);
  assert.equal((await a.put(`/api/handoff/project/${beta.id}`, { body: "남이 씀" })).status, 403, "다른 프로젝트 owner");
  assert.equal((await b.put(`/api/handoff/work/${w.id}`, { body: "남이 씀" })).status, 403, "남의 이슈 인계 문서");
  assert.equal((await v.put(`/api/handoff/project/${alpha.id}`, { body: "남이 씀" })).status, 403);
  const h0 = (await c.get(`/api/handoff/project/${alpha.id}`)).json as { versions: number; latest: null };
  assert.equal(h0.versions, 0);
  const h1 = (await c.put(`/api/handoff/project/${alpha.id}`, { body: "다음: 대행사 키 교체" })).json as { versions: number; latest: { id: string; body: string } };
  assert.equal(h1.versions, 1);
  const stale = await a.put(`/api/handoff/project/${alpha.id}`, { body: "옛 화면", baseId: "mem-old0-00000000" });
  assert.equal(stale.status, 409, "본 판과 다른데 덮었다");
  const h2 = (await a.put(`/api/handoff/project/${alpha.id}`, { body: "다음: 스테이징 배포", baseId: h1.latest.id })).json as { versions: number; latest: { body: string } };
  assert.equal(h2.versions, 2);
  assert.equal(h2.latest.body, "다음: 스테이징 배포");
  assert.equal((await c.put(`/api/handoff/work/${w.id}`, { body: "이슈 인계" })).status, 200);
  assert.equal((await c.put(`/api/handoff/project/${alpha.id}`, { body: "가".repeat(8193) })).status, 400, "24KB 상한");
});

test("FX14b RVS-2 masks a legacy issue title before storing its handoff", async () => {
  const { app, c, alpha } = await world();
  const created = await c.post("/api/work", { projectId: alpha.id, title: "placeholder" });
  assert.equal(created.status, 200);
  const work = created.json as WorkItem;
  const cookie = "C".repeat(32);
  run(app.db, "UPDATE work_items SET title = ? WHERE id = ?", `legacy work orbit_sid_4747=${cookie}`, work.id);
  const response = await c.put(`/api/handoff/work/${work.id}`, { body: "next action" });
  assert.equal(response.status, 200);
  const { latest } = response.json as { latest: { title: string; body: string } };
  assert.equal(latest.title.includes(cookie), false);
  assert.equal(latest.title, "handoff 문서 - legacy work orbit_sid_4747=***");
  assert.equal(latest.body, "next action");
});

test("reject: 모르는 종류로 거르면 400 - 조용히 버리고 '전부'를 돌려주지 않는다", async () => {
  const { c, alpha } = await world();
  assert.equal((await c.post("/api/memory", { projectId: alpha.id, title: "결제 실패 원인" })).status, 200);
  const bad = await c.get(`/api/memory?projectId=${alpha.id}&kind=bogus`);
  assert.equal(bad.status, 400, "모르는 종류를 거르기 없음으로 받았다");
  const mixed = await c.get(`/api/memory?projectId=${alpha.id}&kind=failure&kind=bogus`);
  assert.equal(mixed.status, 400);
  const ok = (await c.get(`/api/memory?projectId=${alpha.id}&kind=failure`)).json as { results: unknown[] };
  assert.equal(ok.results.length, 0, "메모가 실패 종류로 나왔다");
  const notes = (await c.get(`/api/memory?projectId=${alpha.id}&kind=note`)).json as { results: unknown[] };
  assert.equal(notes.results.length, 1);
});
