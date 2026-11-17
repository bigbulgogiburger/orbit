// API 한 바퀴 시험(HTTP) — 프로젝트·사람(owner 만 추가)·에이전트·목표·일감(전이)·두뇌·승인 카드(무인 실행 요청 → 답(본 화면 해시) → 적용 → 플래그).
// 막혀야 하는 것: viewer 의 사람 추가·답, 틀린 화면 해시, 표 밖 전이, 결정 카드를 건너뛴 플래그 켜기, 역할 셀프 승격, 숫자 아닌 limit.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import type { Approval } from "../../src/approvals/approvals.ts";
import type { AuditEntry } from "../../src/core/audit.ts";
import type { Agent, OrgNode } from "../../src/org/agents.ts";
import type { GoalProgress } from "../../src/org/goals.ts";
import { type Person, type Project, addPerson, getProject } from "../../src/org/projects.ts";
import type { WorkItem } from "../../src/org/work.ts";
import type { BrainProfile } from "../../src/brains/index.ts";
import { cleanup, client, login, memApp, serve } from "./helpers.ts";

after(cleanup);

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const ws = await serve(app);
  const o = client(ws, await login(app, ws, owner.id));
  return { app, owner, ws, o };
}

test("세션: /api/session 은 로그인한 사람·CSRF·버전·bootId 를 준다", async () => {
  const { app, owner, o } = await world();
  const r = await o.get("/api/session");
  assert.equal(r.status, 200);
  const j = r.json as { person: Person; csrf: string; version: string; bootId: string; now: string };
  assert.equal(j.person.id, owner.id);
  assert.equal(j.person.role, "owner");
  assert.match(j.csrf, /^[A-Za-z0-9_-]{20,}$/);
  assert.equal(j.bootId, app.bootId);
});

test("사람: owner 만 사람을 더한다 - viewer·approver 가 더하면 403 이고 아무도 생기지 않는다", async () => {
  const { app, ws, o } = await world();
  const v = await o.post("/api/people", { name: "보는이", role: "viewer" });
  assert.equal(v.status, 200, v.text);
  const viewer = v.json as Person;
  assert.equal(viewer.role, "viewer");
  const a = await o.post("/api/people", { name: "승인자", role: "approver" });
  const approver = a.json as Person;
  assert.equal(approver.role, "approver");
  assert.equal((await o.post("/api/people", { name: "보는이" })).status, 409, "같은 이름이 두 번 들어갔다");
  assert.equal((await o.post("/api/people", { name: "이상", role: "god" })).status, 400);
  for (const p of [viewer, approver]) {
    const c = client(ws, await login(app, ws, p.id));
    const r = await c.post("/api/people", { name: `${p.name}-가-만든-사람`, role: "owner" });
    assert.equal(r.status, 403, `${p.role} 가 사람을 더했다`);
  }
  const people = (await o.get("/api/people")).json as { people: Person[] };
  assert.deepEqual(people.people.map((p) => p.name).sort(), ["보는이", "승인자", "주인"].sort());
});

test("프로젝트·에이전트·목표·이슈·모델: HTTP 로 만들고 읽고, 표 밖 전이·버전 불일치·같은 이름은 거절한다", async () => {
  const { owner, o } = await world();
  const pr = await o.post("/api/projects", { name: "알파", mode: "si" });
  assert.equal(pr.status, 200, pr.text);
  const p = pr.json as Project;
  assert.equal(p.mode, "si");
  assert.equal(p.allowUnattendedLocal, false);
  assert.equal((await o.post("/api/projects", { name: "알파" })).status, 409);
  assert.equal((await o.post("/api/projects", { name: "" })).status, 400);
  assert.equal((await o.post("/api/projects", { name: "베타", mode: "chaos" })).status, 400);
  assert.ok(((await o.get("/api/projects")).json as { projects: Project[] }).projects.some((x) => x.id === p.id));
  assert.equal((await o.get("/api/projects/prj-zzzzzz-00000000")).status, 404);

  // 에이전트
  const ar = await o.post("/api/agents", { name: "alpha-lead", projectId: p.id, role: "lead", title: "담당" });
  assert.equal(ar.status, 200, ar.text);
  const ag = ar.json as Agent;
  assert.equal((await o.post("/api/agents", { name: "alpha-lead-2", projectId: p.id, role: "lead" })).status, 409, "담당이 둘이 됐다");
  assert.equal((await o.post("/api/agents", { name: "Bad Name", projectId: p.id, role: "builder" })).status, 400);
  const builder = (await o.post("/api/agents", { name: "alpha-builder", projectId: p.id, role: "builder", reportsTo: ag.id })).json as Agent;
  assert.equal(builder.reportsTo, ag.id);
  const listed = (await o.get(`/api/agents?projectId=${p.id}`)).json as { agents: Agent[] };
  assert.deepEqual(listed.agents.map((a) => a.name), ["alpha-builder", "alpha-lead"]);
  const org = (await o.get("/api/org")).json as { roots: OrgNode[] };
  assert.deepEqual(org.roots.map((r) => [r.name, r.reports.map((x) => x.name)]), [["alpha-lead", ["alpha-builder"]]]);
  const paused = await o.post(`/api/agents/${ag.id}/status`, { status: "paused" });
  assert.equal((paused.json as Agent).status, "paused");
  assert.equal((await o.patch(`/api/agents/${ag.id}`, { version: 1, title: "낡은 버전" })).status, 409, "낡은 version 으로 고쳐졌다");
  assert.equal((await o.patch(`/api/agents/${ag.id}`, { version: (paused.json as Agent).version, title: "새 직함" })).status, 200);
  assert.equal((await o.post(`/api/agents/${ag.id}/status`, { status: "retired" })).status, 200);
  assert.equal((await o.post(`/api/agents/${ag.id}/status`, { status: "active" })).status, 409, "은퇴한 에이전트가 되살아났다");

  // 목표·일감
  const g = (await o.post("/api/goals", { title: "출시" })).json as GoalProgress;
  const wr = await o.post("/api/work", { projectId: p.id, title: "로그인 고치기", goalId: g.id, priority: "P1" });
  assert.equal(wr.status, 200, wr.text);
  const w = wr.json as WorkItem;
  assert.equal(w.status, "todo");
  assert.equal((await o.post("/api/work", { projectId: "prj-zzzzzz-00000000", title: "없는 프로젝트" })).status, 404);
  assert.equal((await o.post("/api/work", { projectId: p.id, title: "바로 진행", status: "in_progress" })).status, 400, "체크아웃 없이 진행 중으로 만들어졌다");
  assert.equal((await o.post(`/api/work/${w.id}/transition`, { status: "done" })).status, 409, "todo 에서 done 으로 건너뛰었다");
  assert.equal((await o.post(`/api/work/${w.id}/transition`, { status: "in_progress" })).status, 409, "전이로 진행 중에 들어갔다");
  assert.equal((await o.post(`/api/work/${w.id}/transition`, { status: "nope" })).status, 400);
  const blocked = await o.post(`/api/work/${w.id}/transition`, { status: "blocked" });
  assert.equal((blocked.json as WorkItem).status, "blocked");
  const onlyBlocked = (await o.get(`/api/work?status=blocked&projectId=${p.id}`)).json as { items: WorkItem[] };
  assert.deepEqual(onlyBlocked.items.map((x) => x.id), [w.id]);
  assert.deepEqual(((await o.get("/api/work?status=todo")).json as { items: WorkItem[] }).items, []);
  const detail = (await o.get(`/api/work/${w.id}`)).json as WorkItem & { projectName: string; createdByName: string };
  assert.equal(detail.projectName, "알파");
  assert.equal(detail.createdByName, owner.name, "만든 사람 이름이 person:<id> 그대로다");
  assert.equal((await o.get("/api/work/not-an-id")).status, 400);
  assert.equal((await o.patch(`/api/work/${w.id}`, { version: 1, title: "낡은 버전" })).status, 409);
  const goals = (await o.get("/api/goals")).json as { roots: GoalProgress[] };
  assert.deepEqual(goals.roots.map((x) => [x.title, x.total, x.done, x.blocked]), [["출시", 1, 0, 1]]);
  const full = (await o.get(`/api/projects/${p.id}`)).json as { project: Project; agents: Agent[]; work: WorkItem[] };
  assert.equal(full.project.name, "알파");
  assert.deepEqual(full.work.map((x) => x.id), [w.id]);

  // 두뇌
  const brains = ((await o.get("/api/brains")).json as { brains: BrainProfile[] }).brains.map((b) => b.name);
  for (const n of ["claude-code", "codex", "fake"]) assert.ok(brains.includes(n), `모델 목록에 ${n} 이 없다`);
  assert.equal((await o.post("/api/brains", { name: "mine", kind: "fake", cli: "rm -rf /" })).status, 400, "명령줄이 섞인 cli 가 저장됐다");
  assert.equal((await o.post("/api/brains", { name: "mine", kind: "fake", extra: 1 })).status, 400, "모르는 키가 저장됐다");
  assert.equal((await o.del("/api/brains/fake")).status, 404, "내장 모델이 지워졌다");
  assert.equal((await o.post("/api/brains", { name: "mine", kind: "fake", label: "내 모델" })).status, 200);
  assert.equal((await o.del("/api/brains/mine")).status, 200);
  assert.equal((await o.del("/api/brains/mine")).status, 404);
});

test("승인 카드: 무인 실행 요청 → 틀린 화면 해시 409·viewer 403 → owner 답(접수, 효력 없음) → 적용 → 프로젝트 플래그가 켜진다", async () => {
  const { app, ws, o } = await world();
  const p = (await o.post("/api/projects", { name: "무인" })).json as Project;
  // 결정 카드를 건너뛰고 플래그를 켤 수 없다.
  assert.equal((await o.patch(`/api/projects/${p.id}`, { allowUnattendedLocal: true })).status, 403);
  assert.equal(getProject(app, p.id).allowUnattendedLocal, false);

  const ir = await o.post(`/api/projects/${p.id}/unattended`, { allow: true });
  assert.equal(ir.status, 200, ir.text);
  const card = ir.json as Approval;
  assert.equal(card.status, "open");
  assert.equal(card.recommend, "hold");
  assert.match(card.viewHash, /^sha256:[0-9a-f]{64}$/);
  const again = (await o.post(`/api/projects/${p.id}/unattended`, { allow: true })).json as Approval;
  assert.deepEqual([again.id, again.version], [card.id, 1], "같은 화면인데 새 카드가 나왔다");
  const open = (await o.get("/api/approvals?status=open")).json as { approvals: Approval[] };
  assert.deepEqual(open.approvals.map((a) => a.id), [card.id]);

  const viewer = (await o.post("/api/people", { name: "보는이", role: "viewer" })).json as Person;
  const vc = client(ws, await login(app, ws, viewer.id));
  const vr = await vc.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash });
  assert.equal(vr.status, 403, "viewer 의 답이 접수됐다");

  assert.equal((await o.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: `sha256:${"0".repeat(64)}` })).status, 409, "다른 화면을 본 답이 접수됐다");
  assert.equal((await o.post(`/api/approvals/${card.id}/answer`, { answer: "approve" })).status, 400, "화면 해시 없는 답이 접수됐다");
  assert.equal((await o.post(`/api/approvals/${card.id}/answer`, { answer: "yolo", seenViewHash: card.viewHash })).status, 400);
  assert.equal((await o.post(`/api/approvals/${card.id}/apply`)).status, 409, "답 없이 적용됐다");

  const ans = await o.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash });
  assert.equal(ans.status, 200, ans.text);
  const answered = ans.json as Approval;
  assert.deepEqual([answered.status, answered.answer, answered.channel, answered.identityVerified], ["answered", "approve", "web", true]);
  assert.equal(getProject(app, p.id).allowUnattendedLocal, false, "접수만으로 효력이 생겼다");
  assert.equal((await o.post(`/api/approvals/${card.id}/answer`, { answer: "reject", seenViewHash: card.viewHash })).status, 409, "두 번째 답이 접수됐다");

  const ap = await o.post(`/api/approvals/${card.id}/apply`);
  assert.equal(ap.status, 200, ap.text);
  assert.equal((ap.json as Approval).status, "applied");
  const proj = (await o.get(`/api/projects/${p.id}`)).json as { project: Project; approvals: Approval[] };
  assert.equal(proj.project.allowUnattendedLocal, true);
  assert.deepEqual(proj.approvals, [], "적용된 카드가 열린 목록에 남았다");
  assert.equal((await o.post(`/api/approvals/${card.id}/apply`)).status, 200, "두 번 적용이 실패했다(한 번만 적용되고 같은 결과여야)");

  const audit = (await o.get(`/api/audit?subject=${card.id}`)).json as { entries: AuditEntry[] };
  assert.deepEqual(audit.entries.map((e) => e.action).reverse(), ["approval.issue", "approval.receive", "approval.apply"]);
  assert.equal(audit.entries.find((e) => e.action === "approval.receive")?.actor.startsWith("person:"), true);
  assert.equal((await o.get("/api/approvals/apr-zzzzzz-00000000")).status, 404);
});

test("권한: viewer·구성원이 아닌 approver 는 자기를 프로젝트 approver·owner 로 올려 그 프로젝트 승인 카드에 답하는 길을 열 수 없다", async () => {
  const { app, ws, o } = await world();
  const p = (await o.post("/api/projects", { name: "승격" })).json as Project;
  const card = (await o.post(`/api/projects/${p.id}/unattended`, { allow: true })).json as Approval;
  for (const role of ["viewer", "approver"] as const) {
    const who = (await o.post("/api/people", { name: `남-${role}`, role })).json as Person;
    const c = client(ws, await login(app, ws, who.id));
    assert.equal((await c.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash })).status, 403, `구성원이 아닌 ${role} 의 답이 접수됐다`);
    const up = await c.put(`/api/projects/${p.id}/members/${who.id}`, { role: "owner" });
    const ans = await c.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash });
    assert.equal(ans.status, 403, `${role} 가 스스로 구성원 역할을 올리고(PUT ${up.status}) 승인 카드에 답했다`);
    assert.equal(up.status, 403, `${role} 가 자기 프로젝트 구성원 역할을 바꿨다(owner 만 해야 한다)`);
  }
  // owner 가 정한 구성원은 답할 수 있다(위 거절이 길 자체를 막은 것이 아님을 확인). 무인 실행 카드는 설정 카드라 그 프로젝트 owner 구성원이어야 한다.
  const member = (await o.post("/api/people", { name: "구성원", role: "approver" })).json as Person;
  assert.equal((await o.put(`/api/projects/${p.id}/members/${member.id}`, { role: "owner" })).status, 200);
  const mc = client(ws, await login(app, ws, member.id));
  assert.equal((await mc.post(`/api/approvals/${card.id}/answer`, { answer: "hold", seenViewHash: card.viewHash })).status, 200);
});

test("권한: viewer 는 읽기만 - 모든 변경 요청(만들기·고치기·전이·모델·저장소·답·적용)은 403 이고 아무것도 바뀌지 않는다", async () => {
  const { app, ws, o } = await world();
  const p = (await o.post("/api/projects", { name: "읽기전용" })).json as Project;
  const w = (await o.post("/api/work", { projectId: p.id, title: "일" })).json as WorkItem;
  const card = (await o.post(`/api/projects/${p.id}/unattended`, { allow: true })).json as Approval;
  await o.post(`/api/approvals/${card.id}/answer`, { answer: "approve", seenViewHash: card.viewHash });
  const viewer = (await o.post("/api/people", { name: "보는이", role: "viewer" })).json as Person;
  const v = client(ws, await login(app, ws, viewer.id));
  const attempts: [string, Promise<Awaited<ReturnType<typeof v.get>>>][] = [
    ["프로젝트 만들기", v.post("/api/projects", { name: "몰래" })],
    ["프로젝트 고치기", v.patch(`/api/projects/${p.id}`, { name: "바뀜" })],
    ["저장소 승인", v.post("/api/repos", { path: app.home })],
    ["에이전트 만들기", v.post("/api/agents", { name: "sneaky", projectId: p.id, role: "builder" })],
    ["이슈 만들기", v.post("/api/work", { projectId: p.id, title: "몰래" })],
    ["이슈 전이", v.post(`/api/work/${w.id}/transition`, { status: "cancelled" })],
    ["목표 만들기", v.post("/api/goals", { title: "몰래" })],
    ["모델 저장", v.post("/api/brains", { name: "sneaky", kind: "fake" })],
    ["무인 실행 요청", v.post(`/api/projects/${p.id}/unattended`, { allow: false })],
    ["승인 적용", v.post(`/api/approvals/${card.id}/apply`)],
  ];
  for (const [what, r] of attempts) assert.equal((await r).status, 403, `viewer 의 ${what} 가 막히지 않았다`);
  const now = (await o.get(`/api/projects/${p.id}`)).json as { project: Project; work: WorkItem[]; agents: Agent[]; approvals: Approval[] };
  assert.equal(now.project.name, "읽기전용");
  assert.equal(now.project.allowUnattendedLocal, false, "viewer 의 적용이 효과를 냈다");
  assert.deepEqual(now.work.map((x) => [x.title, x.status]), [["일", "todo"]]);
  assert.deepEqual(now.agents, []);
  assert.deepEqual(now.approvals.map((a) => a.status), ["answered"]);
  // 읽기는 된다.
  for (const path of ["/api/projects", "/api/attention", "/api/work", "/api/goals", "/api/brains", `/api/approvals/${card.id}`]) assert.equal((await v.get(path)).status, 200, path);
});

test("목록: limit 이 숫자가 아니면 500 이 아니라 400 으로 거절한다(audit·runs·notifications)", async () => {
  const { o } = await world();
  for (const path of ["/api/audit?limit=abc", "/api/runs?limit=abc", "/api/notifications?limit=abc"]) {
    const r = await o.get(path);
    assert.equal(r.status, 400, `${path} → ${r.status}`);
  }
  assert.equal((await o.get("/api/audit?limit=5")).status, 200);
  assert.equal((await o.get("/api/runs?limit=5")).status, 200);
});
