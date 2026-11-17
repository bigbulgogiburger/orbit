// ORB-184·185 서버 API — 고를 리뷰 프로필 이름, 프로젝트 구성원(목록·추가·역할·빼기와 권한), 구성원 추가로 생기는 결정 권한, 관측 일감 끝내기, docker 엔진 검진 값.
// 막혀야 하는 것(reject:): 권한 없는 구성원 변경, 구성원 아닌 사람의 결정 답, 조회 권한뿐인 사람의 전이, 일반 일감의 todo→done, 리뷰 프로필 응답의 argv·env.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { type Approval, issueApproval, registerApprovalKind } from "../../src/approvals/approvals.ts";
import { listAudit } from "../../src/core/audit.ts";
import { run } from "../../src/core/db.ts";
import { ensureExec } from "../../src/exec/store.ts";
import type { HeartbeatOverview } from "../../src/heartbeat/index.ts";
import { type Project, addPerson } from "../../src/org/projects.ts";
import type { WorkItem } from "../../src/org/work.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

const PROFILE_JSON = JSON.stringify({ schemaVersion: 0, agents: { mine: { cli: "custom-review-cli", argv: ["secret-arg"], env: ["OPENAI_API_KEY"] } } });

registerApprovalKind("t-orb184", { label: "시험 결정", apply: () => "적용" });

type Detail = { members: { personId: string; name: string; role: string }[]; canManageMembers: boolean };

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const alice = addPerson(app, { name: "앨리스", role: "approver" }, "test"); // 알파의 프로젝트 owner
  const carol = addPerson(app, { name: "캐럴", role: "approver" }, "test"); // 알파의 approver
  const bob = addPerson(app, { name: "밥", role: "approver" }, "test"); // 구성원 아님
  const vic = addPerson(app, { name: "빅", role: "viewer" }, "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const a = client(ws, await login(app, ws, alice.id));
  const c = client(ws, await login(app, ws, carol.id));
  const b = client(ws, await login(app, ws, bob.id));
  const v = client(ws, await login(app, ws, vic.id));
  const alpha = (await o.post("/api/projects", { name: "알파" })).json as Project;
  assert.equal((await o.put(`/api/projects/${alpha.id}/members/${alice.id}`, { role: "owner" })).status, 200);
  assert.equal((await o.put(`/api/projects/${alpha.id}/members/${carol.id}`, { role: "approver" })).status, 200);
  const members = `/api/projects/${alpha.id}/members`;
  const detail = async (who = o) => (await who.get(`/api/projects/${alpha.id}`)).json as Detail;
  const card = (key: string): Approval => issueApproval(app, { kind: "t-orb184", subjectKey: key, projectId: alpha.id, title: "결정", body: "결정해 주세요", createdBy: "test" });
  return { app, o, a, c, b, v, owner, alice, carol, bob, vic, alpha, members, detail, card };
}

test("ORB-184 GET /api/brains: 내장 리뷰 프로필 이름을 준다 - agents.json 에 적은 이름도 함께", async () => {
  const w = await world();
  const before = (await w.o.get("/api/brains")).json as { reviewProfiles: string[]; reviewProfilesError?: boolean };
  assert.ok(before.reviewProfiles.includes("codex") && before.reviewProfiles.includes("claude"), before.reviewProfiles.join(","));
  assert.equal(before.reviewProfilesError, undefined);
  writeFileSync(join(w.app.home, "agents.json"), PROFILE_JSON);
  const after2 = await w.o.get("/api/brains");
  assert.ok((after2.json as { reviewProfiles: string[] }).reviewProfiles.includes("mine"), after2.text);
});

test("ORB-184 reject: GET /api/brains 의 리뷰 프로필은 이름만 - argv·env 값이 응답에 없다", async () => {
  const w = await world();
  writeFileSync(join(w.app.home, "agents.json"), PROFILE_JSON);
  const r = await w.o.get("/api/brains");
  const names = (r.json as { reviewProfiles: unknown[] }).reviewProfiles;
  assert.ok(names.includes("mine"), "설정을 읽지 못해 빈 시험이 됐다");
  assert.ok(names.every((n) => typeof n === "string"));
  for (const leak of ["custom-review-cli", "secret-arg", "OPENAI_API_KEY"]) assert.equal(r.text.includes(leak), false, `${leak} 가 나갔다`);
});

test("ORB-184 GET /api/brains: agents.json 을 못 읽으면 빈 목록 + 표시만, 파서 원문은 없다", async () => {
  const w = await world();
  writeFileSync(join(w.app.home, "agents.json"), "{깨진-파일-표시");
  const r = await w.o.get("/api/brains");
  assert.equal(r.status, 200, r.text);
  const v = r.json as { reviewProfiles: string[]; reviewProfilesError?: boolean };
  assert.deepEqual([v.reviewProfiles, v.reviewProfilesError], [[], true]);
  assert.equal(r.text.includes("깨진-파일-표시"), false);
  assert.doesNotMatch(r.text, /Unexpected token|in JSON/);
});

test("ORB-184 GET 프로젝트: 구성원 이름·역할과 canManageMembers - 전체 owner·프로젝트 owner 만 true", async () => {
  const w = await world();
  const d = await w.detail();
  assert.deepEqual(d.members.map((m) => [m.personId, m.name, m.role]).sort(), [[w.alice.id, "앨리스", "owner"], [w.carol.id, "캐럴", "approver"]].sort());
  assert.equal(d.canManageMembers, true);
  assert.equal((await w.detail(w.a)).canManageMembers, true);
  assert.equal((await w.detail(w.c)).canManageMembers, false);
  assert.equal((await w.detail(w.b)).canManageMembers, false);
});

test("ORB-184 구성원 추가·역할 변경·빼기: 프로젝트 owner 가 하고 감사에 남는다", async () => {
  const w = await world();
  assert.equal((await w.a.put(`${w.members}/${w.bob.id}`, { role: "viewer" })).status, 200);
  assert.equal((await w.detail()).members.find((m) => m.personId === w.bob.id)?.role, "viewer");
  assert.equal((await w.a.put(`${w.members}/${w.bob.id}`, { role: "approver" })).status, 200);
  assert.equal((await w.detail()).members.find((m) => m.personId === w.bob.id)?.role, "approver");
  const del = await w.a.del(`${w.members}/${w.bob.id}`);
  assert.equal(del.status, 200, del.text);
  assert.equal((await w.detail()).members.some((m) => m.personId === w.bob.id), false);
  const entry = listAudit(w.app, { subject: w.alpha.id }).find((e) => e.action === "project.member.remove");
  assert.deepEqual([entry?.actor, entry?.detail], [`person:${w.alice.id}`, { personId: w.bob.id }]);
});

test("ORB-184 approver 로 넣은 사람은 그 프로젝트 결정에 답하고, 넣기 전·뺀 뒤에는 403", async () => {
  const w = await world();
  const first = w.card("one");
  const answer = (a: Approval) => w.b.post(`/api/approvals/${a.id}/answer`, { answer: "approve", seenViewHash: a.viewHash });
  assert.equal((await answer(first)).status, 403, "넣기 전에 답했다");
  assert.equal((await w.o.put(`${w.members}/${w.bob.id}`, { role: "approver" })).status, 200);
  const ok = await answer(first);
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await w.o.del(`${w.members}/${w.bob.id}`)).status, 200);
  assert.equal((await answer(w.card("two"))).status, 403, "뺀 뒤에 답했다");
});

test("ORB-184 reject: 구성원이 아닌 사람은 결정에 답하지 못한다 - 답이 접수되지 않는다", async () => {
  const w = await world();
  const a = w.card("nope");
  assert.equal((await w.b.post(`/api/approvals/${a.id}/answer`, { answer: "approve", seenViewHash: a.viewHash })).status, 403);
  assert.equal(((await w.o.get(`/api/approvals/${a.id}`)).json as Approval).status, "open");
});

test("ORB-184 reject: 구성원 추가·역할 변경은 전체 owner·프로젝트 owner 만 - approver·구성원 아닌 사람·viewer 는 403, 그대로다", async () => {
  const w = await world();
  for (const who of [w.c, w.b, w.v]) assert.equal((await who.put(`${w.members}/${w.vic.id}`, { role: "owner" })).status, 403);
  assert.equal((await w.detail()).members.some((m) => m.personId === w.vic.id), false);
});

test("ORB-184 reject: 구성원 빼기는 전체 owner·프로젝트 owner 만 - approver·구성원 아닌 사람은 403, 남아 있다", async () => {
  const w = await world();
  for (const who of [w.c, w.b]) assert.equal((await who.del(`${w.members}/${w.alice.id}`)).status, 403);
  assert.equal((await w.detail()).members.some((m) => m.personId === w.alice.id), true);
  assert.equal(listAudit(w.app, { subject: w.alpha.id }).some((e) => e.action === "project.member.remove"), false);
});

test("ORB-184 reject: 구성원이 아닌 사람 빼기는 404, 감사가 남지 않는다", async () => {
  const w = await world();
  assert.equal((await w.o.del(`${w.members}/${w.bob.id}`)).status, 404);
  assert.equal(listAudit(w.app, { subject: w.alpha.id }).some((e) => e.action === "project.member.remove"), false);
});

test("ORB-184 POST 전이: 사람이 todo 인 incident 를 done 으로 옮긴다", async () => {
  const w = await world();
  const item = (await w.c.post("/api/work", { projectId: w.alpha.id, title: "오류 났다", kind: "incident" })).json as WorkItem;
  const r = await w.c.post(`/api/work/${item.id}/transition`, { status: "done" });
  assert.equal(r.status, 200, r.text);
  assert.equal((r.json as WorkItem).status, "done");
});

test("ORB-184 reject: 일반 이슈(task)의 todo→done 은 API 에서도 409", async () => {
  const w = await world();
  const item = (await w.c.post("/api/work", { projectId: w.alpha.id, title: "할 일" })).json as WorkItem;
  assert.equal((await w.c.post(`/api/work/${item.id}/transition`, { status: "done" })).status, 409);
});

test("ORB-184 reject: viewer·구성원 아닌 사람은 incident 를 끝내지 못한다 - 그대로 todo", async () => {
  const w = await world();
  const item = (await w.c.post("/api/work", { projectId: w.alpha.id, title: "오류 났다", kind: "incident" })).json as WorkItem;
  for (const who of [w.v, w.b]) assert.equal((await who.post(`/api/work/${item.id}/transition`, { status: "done" })).status, 403);
  assert.equal(((await w.o.get(`/api/work/${item.id}`)).json as WorkItem).status, "todo");
});

const engine = async (w: Awaited<ReturnType<typeof world>>): Promise<(boolean | null | undefined)[]> => ((await w.o.get("/api/heartbeat")).json as HeartbeatOverview).projects.map((p) => p.dockerEngine);
const setDocker = (w: Awaited<ReturnType<typeof world>>, ok: 0 | 1): void => {
  ensureExec(w.app);
  run(w.app.db, "INSERT INTO exec_doctor (tool, ok, version, reason, at) VALUES ('docker', ?, NULL, NULL, ?) ON CONFLICT(tool) DO UPDATE SET ok = excluded.ok", ok, w.app.now().toISOString());
};

test("ORB-185 GET /api/heartbeat: docker 엔진 헬스 체크가 되면 true, 안 되면 false", async () => {
  const w = await world();
  setDocker(w, 1);
  assert.deepEqual(await engine(w), [true]);
  setDocker(w, 0);
  assert.deepEqual(await engine(w), [false]);
});

test("ORB-185 reject: 프로젝트가 docker context 장소면 기본 엔진 헬스 체크가 돼도 null - 고른 엔진을 말해 주지 못한다", async () => {
  const w = await world();
  setDocker(w, 1);
  run(w.app.db, "INSERT INTO exec_locations (id, kind, name, config, isolated, created_at) VALUES ('ctx1', 'docker', 'ctx-box', ?, 1, ?)", JSON.stringify({ image: "node:22", context: "other" }), w.app.now().toISOString());
  run(w.app.db, "UPDATE projects SET exec_location = 'ctx-box'");
  assert.deepEqual(await engine(w), [null]);
});

test("ORB-185 reject: docker 엔진을 헬스 체크하기 전이면 null - 된 것으로 치지 않는다", async () => {
  const w = await world();
  assert.deepEqual(await engine(w), [null]);
});

test("ORB-185 reject: 헬스 체크 표를 읽지 못하면 null - 화면 전체가 죽지 않는다", async () => {
  const w = await world();
  ensureExec(w.app);
  w.app.db.exec("DROP TABLE exec_doctor");
  assert.deepEqual(await engine(w), [null]);
});

test("ORB-184 reject: 전체 viewer 는 프로젝트 approver·owner 로 못 넣고(400) viewer 로는 넣는다", async () => {
  const w = await world();
  for (const role of ["approver", "owner"]) assert.equal((await w.o.put(`/api/projects/${w.alpha.id}/members/${w.vic.id}`, { role })).status, 400);
  assert.equal((await w.o.put(`/api/projects/${w.alpha.id}/members/${w.vic.id}`, { role: "viewer" })).status, 200);
});
