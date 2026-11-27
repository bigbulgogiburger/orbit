// 변경 API 의 권한 범위 - "viewer 는 못 바꾼다" 만으로는 부족하다. 어느 프로젝트의 권한인지 본다.
// 프로젝트 설정·저장소 승인·에이전트 = 그 프로젝트 owner(또는 전체 owner), 일감 = 그 프로젝트 owner·approver,
// 목표 = 전체 owner·approver, 두뇌(실행할 CLI 정의) = 전체 owner. 거절은 403 이고 아무것도 바뀌지 않는다.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import type { Approval } from "../../src/approvals/approvals.ts";
import { brainFingerprint, getBrain, saveBrain } from "../../src/brains/index.ts";
import { one } from "../../src/core/db.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import type { Agent } from "../../src/org/agents.ts";
import { type Project, addPerson, attachRepo, createProject, getProject, listProjects, setMember } from "../../src/org/projects.ts";
import { commit, initRepo } from "../runner/helpers.ts";
import { pushSpawns } from "../../src/merge/push.ts";
import { mergeWorld } from "../merge/helpers.ts";
import type { WorkItem } from "../../src/org/work.ts";
import { call, cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

test("DR changes 읽기는 세션이 필요하고 다른 저장소·미등록 저장소는 404", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "DR 주인" }, "test");
  const project = createProject(app, { name: "DR 권한" }, "test");
  const ws = await serve(app);
  const own = client(ws, await login(app, ws, owner.id));
  const base = `/api/projects/${project.id}/repos/${"a".repeat(40)}/changes`;
  for (const path of [base, `${base}/patch`]) {
    assert.equal((await call(ws.port, path)).status, 401);
    assert.equal((await own.get(path)).status, 404);
  }
  // 다른 프로젝트에 붙은 실제 저장소 root - 제 프로젝트로는 읽히고(양성 대조), 이 프로젝트 길로는 전체 owner 도 404
  const other = createProject(app, { name: "DR 다른" }, "test");
  const repo = initRepo({ "a.txt": "a\n" });
  attachRepo(app, { repoDir: repo.dir, projectId: other.id, actor: "test" });
  const head = commit(repo.dir, { "a.txt": "b\n" });
  const root = getProject(app, other.id).repos[0]!.rootCommit;
  const q = `?base=${repo.head}&head=${head}&path=a.txt`;
  for (const suffix of ["changes", "changes/patch"]) {
    const own200 = await own.get(`/api/projects/${other.id}/repos/${root}/${suffix}${q}`);
    assert.equal(own200.status, 200, own200.text);
    assert.equal((await own.get(`/api/projects/${project.id}/repos/${root}/${suffix}${q}`)).status, 404, `다른 프로젝트의 저장소를 ${suffix} 로 읽었다`);
  }
});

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

test("reject: 프로젝트 설정(PATCH)은 그 프로젝트 owner·전체 owner 만 - 다른 프로젝트 owner·approver·구성원 아닌 사람은 403, 이름이 그대로다", async () => {
  const { app, o, a, c, b, alpha, beta } = await world();
  assert.equal((await a.patch(`/api/projects/${beta.id}`, { name: "빼앗김" })).status, 403, "알파 owner 가 베타 설정을 바꿨다");
  assert.equal((await c.patch(`/api/projects/${alpha.id}`, { name: "빼앗김" })).status, 403, "approver 가 프로젝트 설정을 바꿨다");
  assert.equal((await b.patch(`/api/projects/${alpha.id}`, { name: "빼앗김" })).status, 403, "구성원 아닌 사람이 프로젝트 설정을 바꿨다");
  assert.equal(listProjects(app).some((p) => p.name === "빼앗김"), false);
  assert.equal((await a.patch(`/api/projects/${alpha.id}`, { name: "알파2" })).status, 200, "프로젝트 owner 가 자기 프로젝트를 못 바꿨다");
  assert.equal((await o.patch(`/api/projects/${beta.id}`, { name: "베타2" })).status, 200, "전체 owner 가 못 바꿨다");
});

test("reject: 저장소 승인(POST /api/repos)은 붙일 프로젝트의 관리자만, 프로젝트를 안 정하면 전체 owner 만 - 거절되면 프로젝트가 생기지 않는다", async () => {
  const { app, a, c, b, alpha, beta } = await world();
  const dir = mkdtempSync(join(tmpdir(), "orbit-authz-repo-"));
  const before = listProjects(app).length;
  assert.equal((await b.post("/api/repos", { path: dir })).status, 403, "프로젝트 없이 전체 owner 아닌 사람이 저장소를 승인했다");
  assert.equal((await a.post("/api/repos", { path: dir })).status, 403, "프로젝트 owner 가 프로젝트 없이 저장소를 승인했다");
  assert.equal((await a.post("/api/repos", { path: dir, projectId: beta.id })).status, 403, "남의 프로젝트에 저장소를 붙였다");
  assert.equal((await c.post("/api/repos", { path: dir, projectId: alpha.id })).status, 403, "approver 가 저장소를 승인했다");
  assert.equal(listProjects(app).length, before);
});

test("reject: 에이전트 만들기·고치기·상태·멈춤 풀기는 그 프로젝트 관리자만 - 남은 403, 에이전트가 그대로다", async () => {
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

test("reject: 이슈는 그 프로젝트의 owner·approver 만 만들고 고친다 - 구성원 아닌 사람은 403", async () => {
  const { a, c, b, alpha } = await world();
  assert.equal((await b.post("/api/work", { projectId: alpha.id, title: "남의 일" })).status, 403);
  const w = (await c.post("/api/work", { projectId: alpha.id, title: "알파 일" })).json as WorkItem;
  assert.equal(w.title, "알파 일", "approver 가 이슈를 못 만들었다");
  assert.equal((await b.patch(`/api/work/${w.id}`, { version: w.version, title: "빼앗김" })).status, 403);
  assert.equal((await b.post(`/api/work/${w.id}/transition`, { status: "cancelled" })).status, 403);
  const cur = (await a.get(`/api/work/${w.id}`)).json as WorkItem;
  assert.equal(cur.title, "알파 일");
  assert.equal(cur.status, w.status);
});

test("reject: 모델 설정(실행할 CLI 정의)은 전체 owner 만 - approver 가 저장·삭제하면 403", async () => {
  const { o, a, b } = await world();
  assert.equal((await b.post("/api/brains", { name: "mine", kind: "fake", label: "남의 모델" })).status, 403);
  assert.equal((await a.post("/api/brains", { name: "mine", kind: "fake", label: "남의 모델" })).status, 403, "프로젝트 owner 가 모델을 저장했다");
  assert.equal((await o.post("/api/brains", { name: "mine", kind: "fake", label: "내 모델" })).status, 200);
  assert.equal((await b.del("/api/brains/mine")).status, 403);
  assert.equal(((await o.get("/api/brains")).json as { brains: { name: string }[] }).brains.some((x) => x.name === "mine"), true, "approver 가 모델을 지웠다");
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

test("ORB-196-authz: 모델 찾기(GET /api/brains/detect)는 전체 owner 만 - 프로젝트 owner·viewer 는 403, 로그인 없으면 401", async () => {
  const { app, a } = await world();
  const viewer = addPerson(app, { name: "찾기 보기만", role: "viewer" }, "test");
  const ws = await serve(app);
  const v = client(ws, await login(app, ws, viewer.id));
  for (const c of [a, v]) assert.equal((await c.get("/api/brains/detect")).status, 403);
  assert.equal((await call(ws.port, "/api/brains/detect")).status, 401);
});

test("reject: 이 PC 무인 실행 허용 카드는 그 프로젝트 owner 만 내고 답한다 - approver 가 내거나 답하면 403, 무인 허용은 그대로(Codex r1)", async () => {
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

test("ORB-200-authz: 권한 넓히기 승인 요청(brain-permission)의 접수·적용은 전체 owner 만 - 프로젝트 owner·approver·구성원 아닌 사람은 403, 모델 권한은 그대로", async () => {
  const { app, o, a, c, b, alpha } = await world();
  saveBrain(app, { name: "ro200", kind: "fake", permission: "read-only", options: { scenario: "deny" } }, "test");
  const r = startRun(app, { kind: "delegate", projectId: alpha.id, brain: "ro200" });
  endRun(app, r.id, { status: "held", outcome: "no-change", refs: { brainFingerprint: brainFingerprint(getBrain(app, "ro200")), permissionDenials: [{ tool: "write", count: 1 }] } });
  const listed = (await o.get("/api/approvals?kind=brain-permission")).json as { approvals: (Approval & { canAnswer: boolean })[] };
  assert.equal(listed.approvals.length, 1);
  const card = listed.approvals[0]!;
  assert.equal(card.projectId, null);
  const perm = (): string => JSON.parse(one<{ profile: string }>(app.db, "SELECT profile FROM brains WHERE name = 'ro200'")!.profile).permission;
  for (const [who, x] of [["프로젝트 owner", a], ["프로젝트 approver", c], ["구성원 아닌 approver", b]] as const) {
    assert.equal((await x.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash })).status, 403, `${who} 가 권한 넓히기에 답했다`);
  }
  assert.equal((await o.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash })).status, 200);
  for (const [who, x] of [["프로젝트 owner", a], ["프로젝트 approver", c], ["구성원 아닌 approver", b]] as const) {
    assert.equal((await x.post(`/api/approvals/${card.id}/apply`, {})).status, 403, `${who} 가 권한 넓히기를 적용했다`);
    assert.equal(perm(), "read-only");
  }
  assert.equal((await o.post(`/api/approvals/${card.id}/apply`, {})).status, 200);
  assert.equal(perm(), "workspace-write");
});

test("ORB-197-authz: 에이전트 만들기 대화(/api/clarify)는 그 프로젝트 관리자(프로젝트 owner·전체 owner)만 - viewer·approver·다른 프로젝트 owner 는 모든 길에서 403, CSRF 없으면 403", async () => {
  const { app, o, a, c, b, alpha, beta } = await world();
  const { saveBrain } = await import("../../src/brains/index.ts");
  const { createBudget } = await import("../../src/budget/budget.ts");
  saveBrain(app, { name: "builder", kind: "fake", options: { scenario: "ok", reply: JSON.stringify({ ask: { text: "무엇을 위임할까요?", options: [{ label: "가", description: "가" }, { label: "나", description: "나" }], recommended: 0 } }) } }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const viewer = addPerson(app, { name: "대화 보기만", role: "viewer" }, "test");
  const ws = await serve(app);
  const v = client(ws, await login(app, ws, viewer.id));
  const mine = await a.post("/api/clarify", { purpose: "agent", projectId: alpha.id, brain: "builder", text: "알파 담당" });
  assert.equal(mine.status, 200, mine.text);
  const id = (mine.json as { session: { id: string } }).session.id;
  const betaS = ((await o.post("/api/clarify", { purpose: "agent", projectId: beta.id, brain: "builder", text: "베타 담당" })).json as { session: { id: string } }).session.id;
  const agentId = ((await a.post("/api/agents", { name: "alpha-made", projectId: alpha.id })).json as Agent).id;
  for (const [who, cl] of [["viewer", v], ["approver", c], ["구성원 아님", b]] as const) {
    assert.equal((await cl.post("/api/clarify", { purpose: "agent", projectId: alpha.id, brain: "builder", text: "x" })).status, 403, `${who} 대화 시작`);
    assert.equal((await cl.post("/api/clarify", { purpose: "agent", brain: "builder", text: "x" })).status, 403, `${who} 프로젝트 없는 대화 시작`);
    assert.equal((await cl.get(`/api/clarify?projectId=${alpha.id}`)).status, 403, `${who} 목록`);
    assert.equal((await cl.get(`/api/clarify/${id}`)).status, 403, `${who} 보기`);
    assert.equal((await cl.post(`/api/clarify/${id}/turn`, { text: "x" })).status, 403, `${who} 턴`);
    assert.equal((await cl.post(`/api/clarify/${id}/draft`, {})).status, 403, `${who} 초안`);
    assert.equal((await cl.post(`/api/clarify/${id}/close`, {})).status, 403, `${who} 닫기`);
    assert.equal((await cl.put(`/api/clarify/${id}/saved`, { agentId })).status, 403, `${who} 저장 연결`);
  }
  // 다른 프로젝트 owner(알파 owner → 베타 대화)
  assert.equal((await a.get(`/api/clarify/${betaS}`)).status, 403);
  assert.equal((await a.post(`/api/clarify/${betaS}/turn`, { text: "x" })).status, 403);
  assert.equal((await a.post("/api/clarify", { purpose: "agent", projectId: beta.id, brain: "builder", text: "x" })).status, 403);
  // CSRF 없는 변경
  const { listPeople } = await import("../../src/org/projects.ts");
  const alice = listPeople(app).find((x) => x.name === "앨리스")!;
  const login2 = await login(app, ws, alice.id);
  assert.equal((await call(ws.port, `/api/clarify/${id}/close`, { method: "POST", headers: { cookie: login2.cookie, "content-type": "application/json" }, body: {} })).status, 403);
  assert.equal((await a.get(`/api/clarify/${id}`)).json && ((await a.get(`/api/clarify/${id}`)).json as { status: string }).status, "open", "거절된 요청이 대화를 바꿨다");
  assert.equal((await a.post(`/api/clarify/${id}/close`, {})).status, 200, "프로젝트 owner 가 자기 대화를 닫지 못했다");
});

test("ORB-198-authz: 이슈 대화(/api/clarify purpose work)는 그 프로젝트의 결정 권한(전체 owner·프로젝트 owner·approver)만 시작·턴·초안·닫기·위임 - viewer·구성원 아닌 approver 는 403, viewer 는 읽기만, CSRF 없으면 403", async () => {
  const { app, o, a, c, b, alpha } = await world();
  const { saveBrain } = await import("../../src/brains/index.ts");
  const { createBudget } = await import("../../src/budget/budget.ts");
  saveBrain(app, { name: "builder", kind: "fake", options: { scenario: "ok", reply: JSON.stringify({ fill: { goal: "목표", done: "끝" }, draft: { title: "알파 이슈" }, notes: "초안" }) } }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const viewer = addPerson(app, { name: "이슈 대화 보기만", role: "viewer" }, "test");
  const ws = await serve(app);
  const v = client(ws, await login(app, ws, viewer.id));
  const agentId = ((await a.post("/api/agents", { name: "alpha-chat", projectId: alpha.id, brain: "builder" })).json as Agent).id;
  for (const [who, cl] of [["viewer", v], ["구성원 아님", b]] as const) {
    assert.equal((await cl.post("/api/clarify", { purpose: "work", agentId, text: "x" })).status, 403, `${who} 대화 시작`);
  }
  // approver(캐럴)는 시작할 수 있다 - 일감 만들기·맡기기와 같은 권한
  const started = await c.post("/api/clarify", { purpose: "work", agentId, text: "알파 일" });
  assert.equal(started.status, 200, started.text);
  const id = (started.json as { session: { id: string; status: string } }).session.id;
  for (const [who, cl] of [["viewer", v], ["구성원 아님", b]] as const) {
    assert.equal((await cl.get(`/api/clarify/${id}`)).status, 200, `${who} 보기(읽기는 된다)`);
    assert.equal((await cl.get(`/api/clarify?purpose=work&agentId=${agentId}`)).status, 200, `${who} 목록(읽기는 된다)`);
    assert.equal((await cl.post(`/api/clarify/${id}/turn`, { text: "x" })).status, 403, `${who} 턴`);
    assert.equal((await cl.post(`/api/clarify/${id}/draft`, {})).status, 403, `${who} 초안`);
    assert.equal((await cl.post(`/api/clarify/${id}/close`, {})).status, 403, `${who} 닫기`);
    assert.equal((await cl.post(`/api/clarify/${id}/commit`, { title: "t" })).status, 403, `${who} 위임`);
  }
  const { listPeople } = await import("../../src/org/projects.ts");
  const carol = listPeople(app).find((x) => x.name === "캐럴")!;
  const s2 = await login(app, ws, carol.id);
  assert.equal((await call(ws.port, `/api/clarify/${id}/commit`, { method: "POST", headers: { cookie: s2.cookie, "content-type": "application/json" }, body: { title: "t" } })).status, 403, "CSRF 없는 위임");
  const { all } = await import("../../src/core/db.ts");
  assert.equal(all(app.db, "SELECT 1 FROM work_items").length, 0, "거절된 요청이 이슈를 만들었다");
  const ok = await c.post(`/api/clarify/${id}/commit`, { title: "알파 이슈" });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(all(app.db, "SELECT 1 FROM work_items").length, 1);
  void o;
});

test("ORB-199-authz: 원격 push 미리 보기·push 는 merge 버튼과 같은 사람만 - 프로젝트 approver 는 통과, viewer·구성원 아닌 approver·다른 프로젝트 owner 는 403 이고 원격을 읽지 않는다", async () => {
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

test("#476-authz: 서비스 지도 · 소스의 서비스 · 저장소 담당 - 서비스 바꾸기는 전체 owner 만, 저장소 담당은 그 프로젝트 관리자만, 서비스 지도는 로그인만, 거절되면 그대로다", async () => {
  const { app, o, a, c, b, alpha } = await world();
  const repo = initRepo({ "a.txt": "a\n" });
  attachRepo(app, { repoDir: repo.dir, projectId: alpha.id, actor: "test" });
  const root = getProject(app, alpha.id).repos[0]!.rootCommit;
  const ag = (await o.post("/api/agents", { name: "alpha-ops", role: "ops", projectId: alpha.id })).json as Agent;
  const created = await o.post("/api/observe/sources", { projectId: alpha.id, agentId: ag.id, name: "알파 로그",
    connection: { kind: "cloudwatch", region: "ap-northeast-2", group: "/authz/app", pattern: "", auth: { kind: "default" } } });
  assert.ok(created.status < 300, created.text);
  const sourceId = (created.json as { id: string }).id;
  const service = `/api/observe/sources/${sourceId}/service`;
  // PUT 소스의 서비스 - 연결 설정 바꾸기와 같은 전체 owner 만(프로젝트 owner · approver · 구성원 아닌 사람 403)
  for (const p of [a, c, b]) assert.equal((await p.put(service, { repoRoot: root })).status, 403, "전체 owner 아닌 사람이 소스의 서비스를 바꿨다");
  assert.equal(((await o.get(`/api/observe/sources?projectId=${alpha.id}`)).json as { sources: { id: string; repoRoot?: string }[] }).sources.find((s) => s.id === sourceId)?.repoRoot, undefined);
  assert.equal((await o.put(service, { repoRoot: root })).status, 200, "전체 owner 가 못 바꿨다");
  // PATCH 저장소 담당 - 기본 branch 와 같은 그 프로젝트 관리자만(approver · 구성원 아닌 사람 403)
  const repoPath = `/api/projects/${alpha.id}/repos/${root}`;
  for (const p of [c, b]) assert.equal((await p.patch(repoPath, { agentId: ag.id })).status, 403, "프로젝트 관리자 아닌 사람이 저장소 담당을 정했다");
  assert.equal(Object.hasOwn(getProject(app, alpha.id).repos[0]!, "agentId"), false);
  assert.equal((await a.patch(repoPath, { agentId: ag.id })).status, 200, "프로젝트 owner 가 저장소 담당을 못 정했다");
  assert.equal((await o.patch(repoPath, { agentId: null })).status, 200, "전체 owner 가 저장소 담당을 못 비웠다");
  // GET 서비스 지도 - 프로젝트 읽기와 같이 로그인만(로그인 없으면 401)
  assert.equal((await call((await serve(app)).port, `/api/projects/${alpha.id}/services`)).status, 401);
  for (const p of [o, a, c, b]) assert.equal((await p.get(`/api/projects/${alpha.id}/services`)).status, 200);
});
