// #476 모니터링 소스와 서비스(저장소) 연결 (D8 · R13 · R14 · R21 · R23 · R24)
// 소스 repoRoot → 새 사고 이슈의 저장소 · 담당 순서(소스 담당 → 저장소 담당 → 리드 규칙) · 표시 셋이 같은 에이전트 ·
// 다시 난 사고의 빈 저장소 칸 채우기 · 이미 있는 소스의 서비스 바꾸기 · 저장소 담당 칸(PATCH repos) · 옛 데이터 그대로.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import "../../src/heartbeat/gates.ts"; // 진단 wake 점유를 등록한다(diagnose 가 담당을 고른 뒤 모델 검사까지 가게)
import { OrbitError } from "../../src/core/errors.ts";
import { registerOpsBrain, operationsBrain } from "../../src/core/hooks.ts";
import { run } from "../../src/core/db.ts";
import { startRun } from "../../src/org/runs.ts";
import { createAgent, holdAgent, setAgentStatus, updateAgent } from "../../src/org/agents.ts";
import { addPerson, createProject, getProject, linkRepo, setMember, setRepoAgent } from "../../src/org/projects.ts";
import { saveBrain } from "../../src/brains/registry.ts";
import { createLocation, setProjectLocation } from "../../src/exec/store.ts";
import { getWork, transitionWork, updateWork } from "../../src/org/work.ts";
import { addSource, getSource, setSourceService } from "../../src/observe/store.ts";
import { DETACHED_REPO_REASON, collect, routeAgent, routeForSource } from "../../src/observe/group.ts";
import { diagnose } from "../../src/observe/operations.ts";
import { repoRootArg } from "../../src/cli/observe.ts";
import type { Source } from "../../src/observe/types.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);

const ROOT_PAY = "a".repeat(40);
const ROOT_ORDER = "b".repeat(40);
const ROOT_OTHER = "c".repeat(40);
const repo = (rootCommit: string, localName: string) => ({ rootCommit, localName, path: `/nonexistent/orb476/${localName}`, hostUrl: null, approvedAt: "2026-11-27T00:00:00Z" });
const SSH = { kind: "ssh", target: { alias: "server" }, log: { kind: "tail", path: "/var/log/app.log", lines: 10 } };
const CLOUD = { kind: "cloudwatch", region: "ap-northeast-2", group: "/orb476/app", pattern: "", auth: { kind: "default" } };
let seq = 0;
const piece = (fingerprint: string) => ({ fingerprint, eventKey: `e${++seq}`, message: "ERROR pay failed", snippet: "ERROR pay failed" });

/** 저장소 둘(결제 · 주문)인 프로젝트 + 리드 + 직속 ops + 소스 담당(monitor) + 저장소 담당 후보(payer). 다른 프로젝트에 저장소 하나. */
function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const approver = addPerson(app, { name: "승인자", role: "approver" }, "test");
  const p = createProject(app, { name: "msa" }, "test");
  linkRepo(app, p.id, repo(ROOT_PAY, "pay"), "test");
  linkRepo(app, p.id, repo(ROOT_ORDER, "order"), "test");
  setMember(app, p.id, approver.id, "approver", "test");
  const other = createProject(app, { name: "other" }, "test");
  linkRepo(app, other.id, repo(ROOT_OTHER, "elsewhere"), "test");
  const lead = createAgent(app, { name: "lead", role: "lead", projectId: p.id }, "test");
  const ops = createAgent(app, { name: "ops", role: "ops", projectId: p.id, reportsTo: lead.id }, "test");
  const monitor = createAgent(app, { name: "monitor", role: "ops", projectId: p.id }, "test");
  const payer = createAgent(app, { name: "payer", role: "builder", projectId: p.id }, "test");
  const foreign = createAgent(app, { name: "foreign", role: "ops", projectId: other.id }, "test");
  return { app, owner, approver, p, other, lead, ops, monitor, payer, foreign };
}
type World = ReturnType<typeof world>;
const source = (w: World, extra: Record<string, unknown> = {}, connection: unknown = SSH) =>
  addSource(w.app, { projectId: w.p.id, agentId: w.monitor.id, name: `source-${++seq}`, connection, ...extra }, w.owner.id);
const LEAD_RULE = "리드 lead: 활성 직속 ops 우선, 다음 builder, id 순으로 ops 선택(규칙 기반)";

test("D8 소스 만들기: 프로젝트 저장소만 받고, 칸 없는 옛 소스는 repoRoot 칸 자체가 없다", async () => {
  const w = world();
  const old = await source(w);
  assert.equal(Object.hasOwn(old, "repoRoot"), false, "고르지 않은 소스에 칸을 만들었다");
  assert.equal(Object.hasOwn(getSource(w.app, old.id), "repoRoot"), false);
  const pay = await source(w, { repoRoot: ROOT_PAY });
  assert.equal(getSource(w.app, pay.id).repoRoot, ROOT_PAY);
  const none = await source(w, { repoRoot: null });
  assert.equal(Object.hasOwn(getSource(w.app, none.id), "repoRoot"), false, "null 을 칸으로 남겼다");
  for (const bad of [ROOT_OTHER, "d".repeat(40), 3]) {
    await assert.rejects(source(w, { repoRoot: bad }), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT" && !e.message.includes(String(bad)), `프로젝트 밖 저장소를 받았다: ${bad}`);
  }
});

test("D8 R13 서비스를 고른 소스의 새 사고 이슈에 그 저장소가 붙고, 옛 소스의 이슈는 지금처럼 저장소가 비어 있다", async () => {
  const w = world();
  const pay = await source(w, { repoRoot: ROOT_ORDER });
  const old = await source(w);
  const a = collect(w.app, pay, piece("f-pay"), w.app.now().toISOString());
  const b = collect(w.app, old, piece("f-old"), w.app.now().toISOString());
  assert.equal(a.created, true);
  assert.equal(getWork(w.app, a.incident.workItemId).repoRoot, ROOT_ORDER);
  assert.equal(getWork(w.app, b.incident.workItemId).repoRoot, null);
  // 저장소 담당을 정하지 않았으니 둘 다 소스 담당(monitor)에게 - 지금과 같은 글
  assert.deepEqual([a.incident.routeReason, b.incident.routeReason], ["소스 담당 monitor에게 배정했어요", "소스 담당 monitor에게 배정했어요"]);
});

test("D8 R14 담당 순서: 저장소 담당 → 소스 담당 → 리드 규칙(2026-11-27 사용자 결정), 저장소 담당 없는 옛 데이터는 결과와 이유 글이 지금과 글자까지 같다", async () => {
  const w = world();
  const s = await source(w, { repoRoot: ROOT_PAY });
  const old = await source(w);
  const order = await source(w, { repoRoot: ROOT_ORDER });
  // 저장소 담당이 없을 때(옛 데이터): repoRoot 가 있어도 없어도 지금 규칙 그대로 - 소스 담당, 그다음 리드 규칙
  for (const x of [s, old, order]) assert.deepEqual(routeForSource(w.app, x), { id: w.monitor.id, reason: "소스 담당 monitor에게 배정했어요" });
  holdAgent(w.app, w.monitor.id, "manual", "test");
  for (const x of [s, old, order]) assert.deepEqual(routeForSource(w.app, x), { id: w.ops.id, reason: LEAD_RULE });
  assert.deepEqual(routeAgent(w.app, w.p.id, w.monitor.id), { id: w.ops.id, reason: LEAD_RULE });
  run(w.app.db, "UPDATE agents SET holds = '[]' WHERE id = ?", w.monitor.id);
  // 저장소 담당을 두면 소스 담당이 일할 수 있어도 저장소 담당이 먼저
  setRepoAgent(w.app, w.p.id, ROOT_PAY, w.payer.id, "test");
  assert.deepEqual(routeForSource(w.app, s), { id: w.payer.id, reason: "저장소 pay 담당 payer에게 배정했어요" });
  const inc = collect(w.app, s, piece("f-route"), w.app.now().toISOString()).incident;
  assert.deepEqual([getWork(w.app, inc.workItemId).assigneeAgentId, inc.routeReason], [w.payer.id, "저장소 pay 담당 payer에게 배정했어요"]);
  // 다른 저장소의 소스 · 저장소를 고르지 않은 소스(저장소 둘)는 지금처럼 소스 담당
  for (const x of [order, old]) assert.deepEqual(routeForSource(w.app, x), { id: w.monitor.id, reason: "소스 담당 monitor에게 배정했어요" });
  // 저장소 담당이 멈췄으면 소스 담당
  setAgentStatus(w.app, w.payer.id, "paused", "test");
  assert.deepEqual(routeForSource(w.app, s), { id: w.monitor.id, reason: "소스 담당 monitor에게 배정했어요" });
  // 둘 다 일할 수 없으면 지금 규칙
  holdAgent(w.app, w.monitor.id, "manual", "test");
  assert.deepEqual(routeForSource(w.app, s), { id: w.ops.id, reason: LEAD_RULE });
  // 다른 프로젝트 에이전트가 저장소 담당 칸에 들어 있어도(직접 DB) 고르지 않는다
  setAgentStatus(w.app, w.payer.id, "active", "test");
  run(w.app.db, "UPDATE project_repos SET agent_id = ? WHERE root_commit = ?", w.foreign.id, ROOT_PAY);
  assert.deepEqual(routeForSource(w.app, s), { id: w.ops.id, reason: LEAD_RULE });
});

test("D8 R14 저장소가 하나뿐인 프로젝트는 소스에 저장소를 고르지 않아도 그 저장소 담당에게 간다(새 이슈의 저장소 칸은 지금처럼 비움)", async () => {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const p = createProject(app, { name: "single" }, "test");
  linkRepo(app, p.id, repo(ROOT_PAY, "only"), "test");
  const monitor = createAgent(app, { name: "monitor", role: "ops", projectId: p.id }, "test");
  const keeper = createAgent(app, { name: "keeper", role: "ops", projectId: p.id }, "test");
  const s = await addSource(app, { projectId: p.id, agentId: monitor.id, name: "single", connection: SSH }, owner.id);
  holdAgent(app, monitor.id, "manual", "test");
  assert.deepEqual(routeForSource(app, s), { id: null, reason: "활성 리드가 없어 담당 선택을 기다려요" }, "저장소 담당이 없는데 옛 결과가 바뀌었다");
  setRepoAgent(app, p.id, ROOT_PAY, keeper.id, "test");
  run(app.db, "UPDATE agents SET holds = '[]' WHERE id = ?", monitor.id); // 소스 담당이 일할 수 있어도 저장소 담당이 먼저
  const inc = collect(app, s, piece("f-single"), app.now().toISOString()).incident;
  const work = getWork(app, inc.workItemId);
  assert.deepEqual([work.assigneeAgentId, work.repoRoot], [keeper.id, null]);
});

test("D8 R23 소스 목록의 배정 표시 · 진단의 담당 · 실제 새 사고 이슈 담당이 같은 에이전트다", async () => {
  const w = world();
  const s = await source(w, { repoRoot: ROOT_PAY });
  setRepoAgent(w.app, w.p.id, ROOT_PAY, w.payer.id, "test"); // 소스 담당(monitor)도 일할 수 있다 - 셋 다 저장소 담당이어야 한다
  const inc = collect(w.app, s, piece("f-same"), w.app.now().toISOString()).incident;
  const actual = getWork(w.app, inc.workItemId).assigneeAgentId;
  const ws = await serve(w.app);
  const o = client(ws, await login(w.app, ws, w.owner.id));
  const listed = ((await o.get(`/api/observe/sources?projectId=${w.p.id}`)).json as { sources: { id: string; assignment: { id: string | null } }[] }).sources.find((x) => x.id === s.id);
  // 진단은 이슈에 담당이 없을 때 소스 규칙으로 고른다 - 담당을 비운 뒤, 모델 검사에 들어온 에이전트를 본다
  const cur = getWork(w.app, inc.workItemId);
  updateWork(w.app, cur.id, cur.version, { assigneeAgentId: null }, "test");
  const seen: string[] = [];
  const stop = (_app: unknown, agentId: string) => { seen.push(agentId); throw new OrbitError("HOLD", "시험 - 여기서 멈춰요"); };
  const brain = operationsBrain();
  const original = brain?.check;
  if (brain) brain.check = stop;
  else registerOpsBrain({ check: stop, run: async () => { throw new Error("부르지 않아요"); } });
  try {
    const d = await diagnose(w.app, inc.workItemId, s.id, "human");
    assert.equal(d.status, "skipped");
  } finally {
    if (brain && original) brain.check = original;
  }
  assert.deepEqual([actual, listed?.assignment.id, seen[0]], [w.payer.id, w.payer.id, w.payer.id]);
});

test("D8 F6 소스 목록의 진단 준비 상태는 저장소 담당 모델의 실행 환경을 따라요", async () => {
  const w = world();
  createLocation(w.app, { kind: "docker", name: "box", config: { image: "node:22" } }, "test");
  setProjectLocation(w.app, w.p.id, "box", "test");
  saveBrain(w.app, { name: "boxed", kind: "codex", location: "box" }, "test");
  updateAgent(w.app, w.payer.id, w.payer.version, { brain: "boxed" }, "test");
  const s = await source(w, { repoRoot: ROOT_PAY, autoDiagnose: true });
  setRepoAgent(w.app, w.p.id, ROOT_PAY, w.payer.id, "test");
  const ws = await serve(w.app);
  const c = client(ws, await login(w.app, ws, w.owner.id));
  const ready = async (id: string) => (await c.get(`/api/observe/readiness/${id}`)).json as { ok: boolean };
  assert.deepEqual([(await ready(w.payer.id)).ok, (await ready(w.monitor.id)).ok], [true, false]);
  const listed = async () => {
    const r = await c.get(`/api/observe/sources?projectId=${w.p.id}`);
    assert.equal(r.status, 200);
    return (r.json as { sources: { id: string; assignment: { id: string | null }; diagnosisReady: { ok: boolean } }[] }).sources.find(x => x.id === s.id)!;
  };
  const assigned = await listed();
  assert.equal(assigned.assignment.id, w.payer.id);
  assert.equal(assigned.diagnosisReady.ok, true);
  holdAgent(w.app, w.payer.id, "manual", "test");
  const fallback = await listed();
  assert.equal(fallback.assignment.id, w.monitor.id);
  assert.equal(fallback.diagnosisReady.ok, false);
  holdAgent(w.app, w.monitor.id, "manual", "test");
  holdAgent(w.app, w.ops.id, "manual", "test");
  const nobody = await listed();
  assert.equal(nobody.assignment.id, null);
  assert.equal(nobody.diagnosisReady.ok, false);
});

test("D8 R24 다시 난 사고: 열린 이슈의 빈 저장소 칸이 채워지고(담당이 없으면 정함), 이미 있는 저장소 · 담당 · 끝난 이슈는 그대로", async () => {
  const w = world();
  holdAgent(w.app, w.monitor.id, "manual", "test");
  setAgentStatus(w.app, w.ops.id, "paused", "test");
  setRepoAgent(w.app, w.p.id, ROOT_PAY, w.payer.id, "test");
  const s = await source(w); // 서비스를 아직 고르지 않은 소스
  const open = collect(w.app, s, piece("f-open"), w.app.now().toISOString()).incident;
  const done = collect(w.app, s, piece("f-done"), w.app.now().toISOString()).incident;
  assert.deepEqual([getWork(w.app, open.workItemId).repoRoot, getWork(w.app, open.workItemId).assigneeAgentId], [null, null]);
  // 다른 소스가 이미 주문 저장소를 붙인 이슈
  const pinned = collect(w.app, await source(w, { repoRoot: ROOT_ORDER }), piece("f-pinned"), w.app.now().toISOString()).incident;
  transitionWork(w.app, done.workItemId, "done", `person:${w.owner.id}`);
  // 서비스를 나중에 고른다
  const later = setSourceService(w.app, s.id, { repoRoot: ROOT_PAY }, w.owner.id);
  const again = (fp: string) => collect(w.app, later, piece(fp), w.app.now().toISOString());
  const r1 = again("f-open");
  assert.equal(r1.created, false);
  const opened = getWork(w.app, open.workItemId);
  assert.deepEqual([opened.repoRoot, opened.assigneeAgentId], [ROOT_PAY, w.payer.id], "열린 이슈에 저장소 · 담당이 붙지 않았다");
  assert.equal(r1.incident.routeReason, "저장소 pay 담당 payer에게 배정했어요");
  assert.match(opened.body, /저장소 pay 담당 payer에게 배정했어요/);
  // 이미 저장소가 있는 이슈 · 끝난 이슈는 그대로(끝난 이슈는 지금처럼 다시 열리기만 한다)
  const laterPinned = setSourceService(w.app, (await source(w, { repoRoot: ROOT_ORDER })).id, { repoRoot: ROOT_PAY }, w.owner.id);
  collect(w.app, laterPinned, piece("f-pinned"), w.app.now().toISOString());
  assert.equal(getWork(w.app, pinned.workItemId).repoRoot, ROOT_ORDER, "이미 정해진 저장소를 바꿨다");
  const r2 = again("f-done");
  assert.equal(r2.reopened, true);
  const reopened = getWork(w.app, done.workItemId);
  assert.deepEqual([reopened.status, reopened.repoRoot, reopened.assigneeAgentId], ["todo", null, null], "끝난 이슈에 저장소 · 담당을 붙였다");
  // 이미 담당이 있는 열린 이슈는 저장소만 붙고 담당은 그대로
  const s2 = await source(w);
  setAgentStatus(w.app, w.ops.id, "active", "test");
  const assigned = collect(w.app, s2, piece("f-assigned"), w.app.now().toISOString()).incident;
  assert.equal(getWork(w.app, assigned.workItemId).assigneeAgentId, w.ops.id);
  collect(w.app, setSourceService(w.app, s2.id, { repoRoot: ROOT_PAY }, w.owner.id), piece("f-assigned"), w.app.now().toISOString());
  assert.deepEqual([getWork(w.app, assigned.workItemId).repoRoot, getWork(w.app, assigned.workItemId).assigneeAgentId], [ROOT_PAY, w.ops.id]);
});

test("D8 저장소가 프로젝트에서 떨어진 소스도 사고 이슈는 만들어진다 - 저장소 없이, 이유 한 줄", async () => {
  const w = world();
  const s = await source(w, { repoRoot: ROOT_ORDER });
  run(w.app.db, "UPDATE project_repos SET project_id = ? WHERE root_commit = ?", w.other.id, ROOT_ORDER); // 그 사이 저장소가 다른 프로젝트로 옮겨졌다
  const c = collect(w.app, s, piece("f-detached"), w.app.now().toISOString());
  assert.equal(c.created, true, "사고 이슈를 잃었다");
  const work = getWork(w.app, c.incident.workItemId);
  assert.equal(work.repoRoot, null);
  assert.equal(c.incident.routeReason, `소스 담당 monitor에게 배정했어요 · ${DETACHED_REPO_REASON}`);
  assert.match(work.body, new RegExp(DETACHED_REPO_REASON));
  // 목록: repoRoot 는 그대로 두고 저장소 이름 칸만 없다(화면이 「빠진 저장소」로 말한다 - null 을 싣지 않는다)
  const ws = await serve(w.app);
  const o = client(ws, await login(w.app, ws, w.owner.id));
  const listed = ((await o.get(`/api/observe/sources?projectId=${w.p.id}`)).json as { sources: object[] }).sources.find((x) => (x as { id: string }).id === s.id) as { repoRoot?: string };
  assert.equal(listed.repoRoot, ROOT_ORDER);
  assert.equal(Object.hasOwn(listed, "repoName"), false, "떨어진 저장소에 이름 칸(null 포함)을 실었다");
});

test("D8 R21 설정이 끝난 ssh · cloudwatch · 설정 중인 소스의 서비스를 바꾸고 비운다 - 전체 owner 만, 프로젝트 밖 저장소 · 모르는 칸 · 빈 본문 · 읽는 중은 거절", async () => {
  const w = world();
  const ssh = await source(w);
  const cloud = await source(w, {}, CLOUD);
  const pending = await source(w, { setupPending: true, connection: { ...SSH, target: { host: "10.0.0.5", port: 22, user: "app", auth: { kind: "agent" } } } });
  const ws = await serve(w.app);
  const o = client(ws, await login(w.app, ws, w.owner.id));
  const a = client(ws, await login(w.app, ws, w.approver.id));
  for (const s of [ssh, cloud, pending]) {
    const set = await o.put(`/api/observe/sources/${s.id}/service`, { repoRoot: ROOT_PAY });
    assert.equal(set.status, 200, set.text);
    assert.equal((set.json as { repoRoot?: string }).repoRoot, ROOT_PAY);
    assert.equal(getSource(w.app, s.id).repoRoot, ROOT_PAY);
    const listed = ((await o.get(`/api/observe/sources?projectId=${w.p.id}`)).json as { sources: (Source & { repoRoot?: string; repoName?: string })[] }).sources.find((x) => x.id === s.id);
    assert.deepEqual([listed?.repoRoot, listed?.repoName], [ROOT_PAY, "pay"], "목록 응답에 서비스 칸 · 저장소 이름이 없다");
    for (const empty of [null, ""]) {
      await o.put(`/api/observe/sources/${s.id}/service`, { repoRoot: ROOT_ORDER });
      const cleared = await o.put(`/api/observe/sources/${s.id}/service`, { repoRoot: empty });
      assert.equal(cleared.status, 200, cleared.text);
      assert.equal(Object.hasOwn(getSource(w.app, s.id), "repoRoot"), false, "비우기가 칸을 남겼다");
      assert.equal(Object.hasOwn(cleared.json as object, "repoRoot"), false);
      const unset = ((await o.get(`/api/observe/sources?projectId=${w.p.id}`)).json as { sources: object[] }).sources.find((x) => (x as { id: string }).id === s.id)!;
      assert.deepEqual([Object.hasOwn(unset, "repoRoot"), Object.hasOwn(unset, "repoName")], [false, false], "서비스를 정하지 않은 소스에 칸이 생겼다");
    }
  }
  assert.equal(getSource(w.app, pending.id).setupPending, true, "설정 상태를 바꿨다");
  assert.equal((await a.put(`/api/observe/sources/${ssh.id}/service`, { repoRoot: ROOT_PAY })).status, 403);
  assert.equal((await o.put(`/api/observe/sources/${ssh.id}/service`, { repoRoot: ROOT_OTHER })).status, 400);
  assert.equal((await o.put(`/api/observe/sources/${ssh.id}/service`, {})).status, 400);
  assert.equal((await o.put(`/api/observe/sources/${ssh.id}/service`, { repoRoot: ROOT_PAY, name: "x" })).status, 400);
  assert.equal((await o.put(`/api/observe/sources/obs-none/service`, { repoRoot: ROOT_PAY })).status, 404);
  assert.equal(Object.hasOwn(getSource(w.app, ssh.id), "repoRoot"), false, "거절된 요청이 서비스를 바꿨다");
  // 읽는 중이면 거절 - 읽기 길이 앞서 잡은 사본으로 바꾼 값을 되돌리지 않게
  const runId = startRun(w.app, { kind: "manual", projectId: w.p.id }).id;
  run(w.app.db, "UPDATE observe_sources SET busy_run = ? WHERE id = ?", runId, ssh.id);
  assert.equal((await o.put(`/api/observe/sources/${ssh.id}/service`, { repoRoot: ROOT_PAY })).status, 409);
  assert.equal(Object.hasOwn(getSource(w.app, ssh.id), "repoRoot"), false);
});

test("D8 R14 저장소 담당 칸: PATCH repos 의 agentId - 같은 프로젝트 에이전트만, 비우기, 관리 권한, 빈 본문은 여전히 400, 옛 응답 모양 그대로", async () => {
  const w = world();
  const ws = await serve(w.app);
  const o = client(ws, await login(w.app, ws, w.owner.id));
  const a = client(ws, await login(w.app, ws, w.approver.id));
  const before = (await o.get(`/api/projects/${w.p.id}`)).json as { project: { repos: Record<string, unknown>[] } };
  assert.deepEqual(before.project.repos.map((r) => Object.hasOwn(r, "agentId")), [false, false], "정하지 않은 저장소에 칸이 생겼다");
  const path = `/api/projects/${w.p.id}/repos/${ROOT_PAY}`;
  assert.equal((await a.patch(path, { agentId: w.payer.id })).status, 403);
  assert.equal((await o.patch(path, {})).status, 400, "칸 없는 본문을 비우기로 읽었다");
  assert.equal((await o.patch(path, { agentId: w.foreign.id })).status, 400, "다른 프로젝트 에이전트를 받았다");
  assert.equal((await o.patch(path, { agentId: 5 })).status, 400);
  assert.equal((await o.patch(path, { agentId: "agt-none" })).status, 404);
  setAgentStatus(w.app, w.lead.id, "retired", "test");
  assert.equal((await o.patch(path, { agentId: w.lead.id })).status, 404, "은퇴한 에이전트를 받았다");
  // 담당이 거절되면 같이 온 브랜치도 바꾸지 않는다
  assert.equal((await o.patch(path, { agentId: w.foreign.id, baseBranch: "develop" })).status, 400);
  assert.equal(getProject(w.app, w.p.id).repos[0]!.baseBranch, null, "담당이 거절된 요청이 브랜치를 바꿨다");
  assert.equal((await o.patch(`/api/projects/${w.p.id}/repos/${ROOT_OTHER}`, { agentId: w.payer.id })).status, 404);
  const ok = await o.patch(path, { agentId: w.payer.id });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual((ok.json as { repos: { agentId?: string }[] }).repos.map((r) => r.agentId ?? null), [w.payer.id, null]);
  assert.equal(getProject(w.app, w.p.id).repos[0]!.baseBranch, null, "담당만 바꾸는 요청이 브랜치를 건드렸다");
  const cleared = await o.patch(path, { agentId: null });
  assert.equal(Object.hasOwn((cleared.json as { repos: Record<string, unknown>[] }).repos[0]!, "agentId"), false);
});

test("D8 CLI source add --repo: 저장소 이름 또는 루트 commit 으로 고르고, 없거나 겹치면 고를 수 있는 이름을 알려 준다", () => {
  const w = world();
  assert.equal(repoRootArg(w.app, w.p.id, "pay"), ROOT_PAY);
  assert.equal(repoRootArg(w.app, w.p.id, ROOT_ORDER), ROOT_ORDER);
  assert.throws(() => repoRootArg(w.app, w.p.id, "elsewhere"), /pay, order/);
  assert.throws(() => repoRootArg(w.app, undefined, "pay"), /projectId/);
});
