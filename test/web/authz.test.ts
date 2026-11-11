// 변경 API 의 권한 범위 — "viewer 는 못 바꾼다" 만으로는 부족하다. 어느 프로젝트의 권한인지 본다.
// 프로젝트 설정·저장소 승인·에이전트 = 그 프로젝트 owner(또는 전체 owner), 일감 = 그 프로젝트 owner·approver,
// 목표 = 전체 owner·approver, 두뇌(실행할 CLI 정의) = 전체 owner. 거절은 403 이고 아무것도 바뀌지 않는다.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import type { Approval } from "../../src/approvals/approvals.ts";
import type { Agent } from "../../src/org/agents.ts";
import { type Project, addPerson, createProject, getProject, listProjects, setMember } from "../../src/org/projects.ts";
import { pushSpawns } from "../../src/merge/push.ts";
import { mergeWorld } from "../merge/helpers.ts";
import type { WorkItem } from "../../src/org/work.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const alice = addPerson(app, { name: "앨리스", role: "approver" }, "test"); // 알파의 프로젝트 owner
  const carol = addPerson(app, { name: "캐럴", role: "approver" }, "test"); // 알파의 approver
  const bob = addPerson(app, { name: "밥", role: "approver" }, "test"); // 어느 프로젝트 구성원도 아님
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  const a = client(ws, await login(app, ws, alice.id));
  const c = client(ws, await login(app, ws, carol.id));
  const b = client(ws, await login(app, ws, bob.id));
  const alpha = (await o.post("/api/projects", { name: "알파" })).json as Project;
  const beta = (await o.post("/api/projects", { name: "베타" })).json as Project;
  assert.equal((await o.put(`/api/projects/${alpha.id}/members/${alice.id}`, { role: "owner" })).status, 200);
  assert.equal((await o.put(`/api/projects/${alpha.id}/members/${carol.id}`, { role: "approver" })).status, 200);
  return { app, o, a, c, b, alpha, beta };
}

test("reject: 프로젝트 설정(PATCH)은 그 프로젝트 owner·전체 owner 만 — 다른 프로젝트 owner·approver·구성원 아닌 사람은 403, 이름이 그대로다", async () => {
  const { app, o, a, c, b, alpha, beta } = await world();
  assert.equal((await a.patch(`/api/projects/${beta.id}`, { name: "빼앗김" })).status, 403, "알파 owner 가 베타 설정을 바꿨다");
  assert.equal((await c.patch(`/api/projects/${alpha.id}`, { name: "빼앗김" })).status, 403, "approver 가 프로젝트 설정을 바꿨다");
  assert.equal((await b.patch(`/api/projects/${alpha.id}`, { name: "빼앗김" })).status, 403, "구성원 아닌 사람이 프로젝트 설정을 바꿨다");
  assert.equal(listProjects(app).some((p) => p.name === "빼앗김"), false);
  assert.equal((await a.patch(`/api/projects/${alpha.id}`, { name: "알파2" })).status, 200, "프로젝트 owner 가 자기 프로젝트를 못 바꿨다");
  assert.equal((await o.patch(`/api/projects/${beta.id}`, { name: "베타2" })).status, 200, "전체 owner 가 못 바꿨다");
});

test("reject: 저장소 승인(POST /api/repos)은 붙일 프로젝트의 관리자만, 프로젝트를 안 정하면 전체 owner 만 — 거절되면 프로젝트가 생기지 않는다", async () => {
  const { app, a, c, b, alpha, beta } = await world();
  const dir = mkdtempSync(join(tmpdir(), "orbit-authz-repo-"));
  const before = listProjects(app).length;
  assert.equal((await b.post("/api/repos", { path: dir })).status, 403, "프로젝트 없이 전체 owner 아닌 사람이 저장소를 승인했다");
  assert.equal((await a.post("/api/repos", { path: dir })).status, 403, "프로젝트 owner 가 프로젝트 없이 저장소를 승인했다");
  assert.equal((await a.post("/api/repos", { path: dir, projectId: beta.id })).status, 403, "남의 프로젝트에 저장소를 붙였다");
  assert.equal((await c.post("/api/repos", { path: dir, projectId: alpha.id })).status, 403, "approver 가 저장소를 승인했다");
  assert.equal(listProjects(app).length, before);
});

test("reject: 에이전트 만들기·고치기·상태·멈춤 풀기는 그 프로젝트 관리자만 — 남은 403, 에이전트가 그대로다", async () => {
  const { o, a, c, b, alpha, beta } = await world();
  assert.equal((await b.post("/api/agents", { name: "bob-lead", projectId: alpha.id })).status, 403);
  assert.equal((await c.post("/api/agents", { name: "carol-lead", projectId: alpha.id })).status, 403, "approver 가 에이전트를 만들었다");
  assert.equal((await a.post("/api/agents", { name: "alice-beta", projectId: beta.id })).status, 403, "알파 owner 가 베타에 에이전트를 만들었다");
  assert.equal((await a.post("/api/agents", { name: "free-agent", role: "worker" })).status, 403, "프로젝트 없는 에이전트를 전체 owner 아닌 사람이 만들었다");
  const ag = (await a.post("/api/agents", { name: "alpha-lead", projectId: alpha.id })).json as Agent;
  assert.equal(ag.name, "alpha-lead", "프로젝트 owner 가 자기 프로젝트 담당을 못 만들었다");
  for (const p of [b, c]) {
    assert.equal((await p.patch(`/api/agents/${ag.id}`, { version: ag.version, autoStart: true })).status, 403, "autoStart 를 남이 켰다");
    assert.equal((await p.post(`/api/agents/${ag.id}/status`, { status: "paused" })).status, 403);
    assert.equal((await p.post(`/api/agents/${ag.id}/release`, { reason: "budget" })).status, 403);
  }
  const now = (await o.get(`/api/agents/${ag.id}`)).json as { agent: Agent };
  assert.equal(now.agent.version, ag.version);
  assert.equal(now.agent.autoStart, false);
  assert.equal((await a.patch(`/api/agents/${ag.id}`, { version: ag.version, title: "담당" })).status, 200);
});

test("reject: 일감은 그 프로젝트의 owner·approver 만 만들고 고친다 — 구성원 아닌 사람은 403", async () => {
  const { a, c, b, alpha } = await world();
  assert.equal((await b.post("/api/work", { projectId: alpha.id, title: "남의 일" })).status, 403);
  const w = (await c.post("/api/work", { projectId: alpha.id, title: "알파 일" })).json as WorkItem;
  assert.equal(w.title, "알파 일", "approver 가 일감을 못 만들었다");
  assert.equal((await b.patch(`/api/work/${w.id}`, { version: w.version, title: "빼앗김" })).status, 403);
  assert.equal((await b.post(`/api/work/${w.id}/transition`, { status: "cancelled" })).status, 403);
  const cur = (await a.get(`/api/work/${w.id}`)).json as WorkItem;
  assert.equal(cur.title, "알파 일");
  assert.equal(cur.status, w.status);
});

test("reject: 두뇌 설정(실행할 CLI 정의)은 전체 owner 만 — approver 가 저장·삭제하면 403", async () => {
  const { o, a, b } = await world();
  assert.equal((await b.post("/api/brains", { name: "mine", kind: "fake", label: "남의 두뇌" })).status, 403);
  assert.equal((await a.post("/api/brains", { name: "mine", kind: "fake", label: "남의 두뇌" })).status, 403, "프로젝트 owner 가 두뇌를 저장했다");
  assert.equal((await o.post("/api/brains", { name: "mine", kind: "fake", label: "내 두뇌" })).status, 200);
  assert.equal((await b.del("/api/brains/mine")).status, 403);
  assert.equal(((await o.get("/api/brains")).json as { brains: { name: string }[] }).brains.some((x) => x.name === "mine"), true, "approver 가 두뇌를 지웠다");
});

test("목표는 전체 owner·approver 가 만든다(프로젝트에 묶이지 않음)", async () => {
  const { b } = await world();
  assert.equal((await b.post("/api/goals", { title: "올해 목표" })).status, 200);
});

test("ORB-195-authz: model key set/clear and profile edits require global owner; viewer and project owner receive 403", async () => {
  const { app, o, a } = await world();
  const viewer = addPerson(app, { name: "키 보기만", role: "viewer" }, "test");
  const ws = await serve(app);
  const v = client(ws, await login(app, ws, viewer.id));
  const input = { name: "keyed", kind: "claude-code", auth: { mode: "vault-key" } };
  assert.equal((await o.post("/api/brains", input)).status, 200);
  for (const c of [a, v]) {
    assert.equal((await c.post("/api/brains", input)).status, 403);
    assert.equal((await c.put("/api/brains/keyed/key", { value: "sk-test-orb195-authz-only" })).status, 403);
    assert.equal((await c.del("/api/brains/keyed/key")).status, 403);
    assert.equal((await c.del("/api/brains/keyed")).status, 403);
  }
});

test("reject: 무인 로컬 실행 허용 카드는 그 프로젝트 owner 만 내고 답한다 — approver 가 내거나 답하면 403, 무인 허용은 그대로(Codex r1)", async () => {
  const { app, a, c, b, alpha } = await world();
  assert.equal((await c.post(`/api/projects/${alpha.id}/unattended`, {})).status, 403, "프로젝트 approver 가 무인 실행 카드를 냈다");
  assert.equal((await b.post(`/api/projects/${alpha.id}/unattended`, {})).status, 403, "구성원 아닌 사람이 무인 실행 카드를 냈다");
  const card = (await a.post(`/api/projects/${alpha.id}/unattended`, {})).json as Approval;
  assert.equal(card.kind, "unattended-local");
  assert.equal((await c.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash })).status, 403, "프로젝트 approver 가 무인 실행 카드에 답했다");
  assert.equal(getProject(app, alpha.id).allowUnattendedLocal, false);
  assert.equal((await a.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash })).status, 200, "프로젝트 owner 가 답하지 못했다");
  assert.equal((await a.post(`/api/approvals/${card.id}/apply`, {})).status, 200);
  assert.equal(getProject(app, alpha.id).allowUnattendedLocal, true);
});

test("ORB-199-authz: 원격 push 미리 보기·push 는 병합 버튼과 같은 사람만 — 프로젝트 approver 는 통과, viewer·구성원 아닌 approver·다른 프로젝트 owner 는 403 이고 원격을 읽지 않는다", async () => {
  const w = await mergeWorld();
  const ws = await serve(w.app);
  const root = w.project.repos[0]?.rootCommit as string;
  const base = `/api/projects/${w.projectId}/repos/${root}`;
  const viewer = addPerson(w.app, { name: "보는이", role: "viewer" }, "test");
  const stranger = addPerson(w.app, { name: "남", role: "approver" }, "test");
  const otherOwner = addPerson(w.app, { name: "옆집 주인", role: "approver" }, "test");
  const member = addPerson(w.app, { name: "구성원", role: "approver" }, "test");
  setMember(w.app, createProject(w.app, { name: "옆집" }, "test").id, otherOwner.id, "owner", "test");
  setMember(w.app, w.projectId, member.id, "approver", "test");
  pushSpawns.calls = [];
  for (const p of [viewer, stranger, otherOwner]) {
    const c = client(ws, await login(w.app, ws, p.id));
    assert.equal((await c.get(`${base}/push`)).status, 403, `${p.name} 의 미리 보기`);
    assert.equal((await c.post(`${base}/push`, { viewHash: `sha256:${"d".repeat(64)}` })).status, 403, `${p.name} 의 push`);
  }
  assert.equal(pushSpawns.calls.length, 0, "권한 없는 요청이 원격을 읽었다");
  const ok = client(ws, await login(w.app, ws, member.id));
  const v = await ok.get(`${base}/push`);
  assert.equal(v.status, 200, v.text);
  assert.equal((v.json as { code: string }).code, "NO_MERGE_RECORD");
  pushSpawns.calls = null;
});
