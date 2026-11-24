// 실행 장소 API·CLI 시험(HTTP) — 만들기·지우기·검진은 이 PC 전체 설정이라 전체 owner 만, 프로젝트에 장소 고르기는 그 프로젝트의 관리자만.
// 막혀야 하는 것(403, 아무것도 바뀌지 않음): approver·viewer 의 만들기·지우기·검진, 다른 프로젝트 owner·구성원 approver·viewer 의 장소 고르기.
// 없는 장소 이름 고르기는 400(PATCH 길도 같다). CLI 의 바꾸는 명령(add·rm·use)은 사람이 터미널에서 칠 때만.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { main } from "../../src/cli/main.ts";
import { listAudit } from "../../src/core/audit.ts";
import { type ExecLocation, createLocation, findLocation, listLocations } from "../../src/exec/index.ts";
import { prepareSshPin } from "../../src/exec/ssh-pin.ts";
import { type Person, addPerson, createProject, getProject, setMember } from "../../src/org/projects.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);

async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "주인" }, "test");
  const approver = addPerson(app, { name: "승인자", role: "approver" }, "test");
  const viewer = addPerson(app, { name: "보는이", role: "viewer" }, "test");
  const lead = addPerson(app, { name: "프로젝트주인", role: "approver" }, "test");
  const otherLead = addPerson(app, { name: "남의주인", role: "approver" }, "test");
  const p = createProject(app, { name: "가" }, "test");
  const q = createProject(app, { name: "나" }, "test");
  setMember(app, p.id, lead.id, "owner", "test");
  setMember(app, p.id, approver.id, "approver", "test");
  setMember(app, p.id, viewer.id, "viewer", "test");
  setMember(app, q.id, otherLead.id, "owner", "test");
  const ws = await serve(app);
  const as = async (who: Person) => client(ws, await login(app, ws, who.id));
  return { app, owner, approver, viewer, lead, otherLead, p, q, ws, as };
}

type Overview = { locations: (ExecLocation & { usedBy: { id: string; name: string }[] })[]; doctor: Record<string, unknown>; projects: { id: string; execLocation: string; kind: string | null; isolated: boolean; known: boolean }[] };

test("RF2 a damaged SSH pin leaves the locations list and owner deletion usable, but execution still holds", async () => {
  const { app, owner, viewer, as } = await world();
  const config = { host: "fixture.invalid", remoteRoot: "/srv/repo" };
  const broken = createLocation(app, { name: "broken-pin", kind: "ssh", config }, owner.id);
  const legacy = createLocation(app, { name: "legacy-ssh", kind: "ssh", config }, owner.id);
  assert.equal(broken.kind, "ssh");
  app.db.prepare("UPDATE exec_locations SET ssh_pin = ? WHERE id = ?").run('{"key":"damaged fixture"}', broken.id);
  const api = await as(owner);
  const list = await api.get("/api/exec-locations");
  assert.equal(list.status, 200);
  const locations = (list.json as { locations: { id: string; hostKeyUnreadable?: boolean; hostKey?: unknown }[] }).locations;
  const row = locations.find(l => l.id === broken.id);
  assert.equal(row?.hostKeyUnreadable, true);
  assert.equal(row?.hostKey, undefined);
  assert.ok(locations.some(l => l.id === legacy.id && l.hostKeyUnreadable === undefined));
  assert.doesNotMatch(list.text, /damaged fixture/);
  await assert.rejects(prepareSshPin(app, broken), { code: "HOLD" });
  assert.equal((await (await as(viewer)).del(`/api/exec-locations/${broken.id}`)).status, 403);
  assert.equal((await api.del(`/api/exec-locations/${broken.id}`)).status, 200);
  assert.equal(findLocation(app, broken.id), null);
});

test("owner: 만들기(docker 격리·ssh 격리 아님) → 목록 → 프로젝트에 고르기 → 쓰는 중이면 지우기 409 → 바꾼 뒤 지우기", async () => {
  const { app, owner, p, as } = await world();
  const o = await as(owner);
  const d = await o.post("/api/exec-locations", { kind: "docker", name: "box", config: { image: "node:22-bookworm" } });
  assert.equal(d.status, 200, d.text);
  assert.deepEqual([(d.json as ExecLocation).isolated, (d.json as ExecLocation).kind], [true, "docker"]);
  const s = await o.post("/api/exec-locations", { kind: "ssh", name: "far", config: { host: "build.example.invalid", remoteRoot: "/srv/repo" } });
  assert.equal(s.status, 200, s.text);
  assert.equal((s.json as ExecLocation).isolated, false);
  assert.equal((await o.post("/api/exec-locations", { kind: "docker", name: "box2", config: { image: "node", network: "bridge" } })).status, 400, "네트워크를 켰다");
  assert.equal((await o.post("/api/exec-locations", { kind: "ssh", name: "liar", config: { host: "h", remoteRoot: "/r" }, isolated: 1 })).status, 400, "격리 칸을 받았다");

  const use = await o.post(`/api/projects/${p.id}/exec-location`, { location: "box" });
  assert.equal(use.status, 200, use.text);
  assert.equal((use.json as { isolated: boolean }).isolated, true);
  const g = await o.get("/api/exec-locations");
  assert.equal(g.status, 200);
  const ov = g.json as Overview;
  assert.deepEqual(ov.locations.map((l) => l.name), ["local", "box", "far"]);
  assert.deepEqual(ov.locations.find((l) => l.name === "box")?.usedBy.map((u) => u.id), [p.id]);
  assert.deepEqual(ov.projects.find((x) => x.id === p.id), { id: p.id, name: "가", execLocation: "box", kind: "docker", isolated: true, known: true } as never);
  assert.deepEqual(ov.doctor, { docker: null, ssh: null }, "헬스 체크 전인데 결과가 있다");

  assert.equal((await o.post(`/api/projects/${p.id}/exec-location`, { location: "ghost" })).status, 400, "없는 장소를 골랐다");
  assert.equal((await o.patch(`/api/projects/${p.id}`, { execLocation: "ghost" })).status, 400, "PATCH 로 없는 장소를 골랐다");
  assert.equal(getProject(app, p.id).execLocation, "box");
  assert.equal((await o.del("/api/exec-locations/box")).status, 409, "쓰는 중인 장소를 지웠다");
  assert.equal((await o.del("/api/exec-locations/local")).status, 400);
  assert.equal((await o.post(`/api/projects/${p.id}/exec-location`, { location: "local" })).status, 200);
  assert.equal((await o.del("/api/exec-locations/box")).status, 200);
  assert.equal(findLocation(app, "box"), null);
  assert.ok(listAudit(app, { limit: 100 }).some((e) => e.action === "exec.create"));
});

test("reject: approver·viewer 는 실행 환경을 만들지도 지우지도 헬스 체크하지도 못한다(403, 아무것도 바뀌지 않음)", async () => {
  const { app, owner, approver, viewer, lead, as } = await world();
  const o = await as(owner);
  assert.equal((await o.post("/api/exec-locations", { kind: "docker", name: "box", config: { image: "node" } })).status, 200);
  for (const who of [approver, viewer, lead]) {
    const c = await as(who);
    assert.equal((await c.post("/api/exec-locations", { kind: "docker", name: `x-${who.name.length}`, config: { image: "node" } })).status, 403, `${who.name} 가 만들었다`);
    assert.equal((await c.del("/api/exec-locations/box")).status, 403, `${who.name} 가 지웠다`);
    assert.equal((await c.post("/api/exec-locations/box/doctor", {})).status, 403, `${who.name} 가 헬스 체크했다`);
    assert.equal((await c.get("/api/exec-locations")).status, 200, "읽기는 로그인한 사람");
  }
  assert.deepEqual(listLocations(app).map((l) => l.name), ["local", "box"]);
});

test("reject: 프로젝트에 장소 고르기는 그 프로젝트 관리자만 - 다른 프로젝트 owner·구성원 approver·viewer·전체 approver 는 403", async () => {
  const { app, owner, approver, viewer, lead, otherLead, p, as } = await world();
  const o = await as(owner);
  assert.equal((await o.post("/api/exec-locations", { kind: "docker", name: "box", config: { image: "node" } })).status, 200);
  for (const who of [otherLead, approver, viewer]) {
    const c = await as(who);
    const r = await c.post(`/api/projects/${p.id}/exec-location`, { location: "box" });
    assert.equal(r.status, 403, `${who.name} 가 장소를 골랐다(무인 실행이 열린다)`);
    // 같은 칸을 고치는 다른 길(PATCH /api/projects/:id)도 같은 권한이다 — 옆문으로 무인 실행을 열지 못하게.
    const viaPatch = await c.patch(`/api/projects/${p.id}`, { execLocation: "box" });
    assert.equal(viaPatch.status, 403, `${who.name} 가 PATCH 로 장소를 골랐다(무인 실행이 열린다)`);
    assert.equal((await c.patch(`/api/projects/${p.id}`, { name: "바뀜" })).status, 403, `${who.name} 가 남의 프로젝트 설정을 고쳤다`);
  }
  assert.equal(getProject(app, p.id).execLocation, "local", "403 인데 바뀌었다");
  assert.equal(getProject(app, p.id).name, "가", "403 인데 이름이 바뀌었다");
  const l = await as(lead);
  assert.equal((await l.post(`/api/projects/${p.id}/exec-location`, { location: "box" })).status, 200, "프로젝트 owner 가 못 골랐다");
  assert.equal(getProject(app, p.id).execLocation, "box");
  assert.equal((await l.patch(`/api/projects/${p.id}`, { execLocation: "local" })).status, 200, "프로젝트 owner 가 PATCH 로 못 바꿨다");
  assert.equal(getProject(app, p.id).execLocation, "local");
});

test("헬스 체크 API: owner 가 누르면 도구가 없는 PC 에서는 '사용 불가'(가능으로 보이지 않는다)", async () => {
  const { app, owner, as } = await world();
  app.env = { PATH: tmp("orbit-exec-empty-"), SystemRoot: process.env.SystemRoot ?? "" };
  const o = await as(owner);
  assert.equal((await o.post("/api/exec-locations", { kind: "docker", name: "box", config: { image: "node" } })).status, 200);
  const r = await o.post("/api/exec-locations/box/doctor", {});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([(r.json as { ok: boolean }).ok, (r.json as { kind: string }).kind], [false, "docker"]);
  assert.equal(((await o.get("/api/exec-locations")).json as Overview).doctor.docker !== null, true);
  assert.equal((await o.post("/api/exec-locations/ghost/doctor", {})).status, 404);
});

test("CLI: list 는 누구나, add·rm·use 는 사람이 터미널에서 칠 때만(파이프·에이전트는 거절)", async () => {
  const home = tmp("orbit-exec-cli-");
  const run = async (interactive: boolean, ...args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s), cwd: home, env: { ...process.env, ORBIT_HOME: home }, interactive });
    return { code, out: out.join(""), err: err.join("") };
  };
  const refused = await run(false, "exec", "add", "docker", "box", "--image", "node:22");
  assert.equal(refused.code, 2, refused.err);
  assert.match(refused.err, /터미널에서 직접/);
  const ok = await run(true, "exec", "add", "docker", "box", "--image", "node:22");
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /격리/);
  const list = await run(false, "exec", "list", "--json");
  assert.equal(list.code, 0, list.err);
  assert.deepEqual((JSON.parse(list.out) as { locations: ExecLocation[] }).locations.map((l) => l.name), ["local", "box"]);
  assert.equal((await run(false, "exec", "rm", "box")).code, 2, "파이프가 지웠다");
  assert.equal((await run(true, "exec", "add", "ssh", "far", "--host", "-oProxyCommand=x", "--root", "/srv")).code, 2, "옵션 끼우는 호스트를 받았다");
});

test("모델 네트워크(bridge)·context(#41): 만들기는 전체 owner, 프로젝트에 고르기는 그 프로젝트 관리자만 - 감사에 brainNetwork 가 남는다 · 모르는 값·옵션 끼우는 context 는 400", async () => {
  const { app, owner, approver, viewer, lead, otherLead, p, as } = await world();
  const o = await as(owner);
  const made = await o.post("/api/exec-locations", { kind: "docker", name: "net", config: { image: "node:22", brainNetwork: "bridge", context: "colima" } });
  assert.equal(made.status, 200, made.text);
  assert.deepEqual((made.json as ExecLocation).config, { image: "node:22", network: "none", brainNetwork: "bridge", context: "colima" });
  assert.equal((made.json as ExecLocation).isolated, true, "격리 판정은 파일 격리 기준 - bridge 여도 그대로");
  const created = listAudit(app, { limit: 50 }).find((e) => e.action === "exec.create" && (e.detail as { name?: string }).name === "net");
  assert.deepEqual([(created?.detail as { brainNetwork?: string }).brainNetwork, (created?.detail as { context?: string }).context], ["bridge", "colima"], "감사에 모델 네트워크가 남지 않았다");
  for (const [label, config] of [
    ["모르는 모델 네트워크", { image: "node", brainNetwork: "host" }],
    ["검사 네트워크 켜기", { image: "node", network: "bridge" }],
    ["옵션 끼우는 context", { image: "node", context: "-Htcp://x" }],
    ["공백 context", { image: "node", context: "a b" }],
  ] as const) assert.equal((await o.post("/api/exec-locations", { kind: "docker", name: "bad-one", config })).status, 400, label);
  // 전체 owner 가 아니면 bridge 장소를 만들지 못한다.
  for (const who of [lead, approver]) assert.equal((await (await as(who)).post("/api/exec-locations", { kind: "docker", name: "net2", config: { image: "node", brainNetwork: "bridge" } })).status, 403, `${who.name} 가 bridge 장소를 만들었다`);
  // 프로젝트에 고르기(= 이 프로젝트의 두뇌 컨테이너가 바깥에 나갈 수 있게 켜기)는 그 프로젝트의 관리자만.
  for (const who of [otherLead, approver, viewer]) assert.equal((await (await as(who)).post(`/api/projects/${p.id}/exec-location`, { location: "net" })).status, 403, `${who.name} 가 bridge 장소를 골랐다`);
  assert.equal(getProject(app, p.id).execLocation, "local", "403 인데 바뀌었다");
  assert.equal((await (await as(lead)).post(`/api/projects/${p.id}/exec-location`, { location: "net" })).status, 200);
  const used = listAudit(app, { subject: p.id, limit: 20 }).find((e) => e.action === "exec.use");
  assert.equal((used?.detail as { brainNetwork?: string }).brainNetwork, "bridge", "프로젝트가 bridge 장소를 고른 것이 감사에 남지 않았다");
  const ov = (await o.get("/api/exec-locations")).json as Overview;
  assert.equal((ov.locations.find((l) => l.name === "net") as Extract<ExecLocation, { kind: "docker" }>).config.brainNetwork, "bridge", "목록에 모델 네트워크가 보이지 않는다");
});

test("CLI: exec add docker --brain-network bridge --context <c> - 목록에 모델 네트워크 나감이 보이고, 모르는 값은 거절", async () => {
  const home = tmp("orbit-exec-cli-");
  const run = async (interactive: boolean, ...args: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s), cwd: home, env: { ...process.env, ORBIT_HOME: home }, interactive });
    return { code, out: out.join(""), err: err.join("") };
  };
  const ok = await run(true, "exec", "add", "docker", "net", "--image", "node:22", "--brain-network", "bridge", "--context", "colima");
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /모델 네트워크 나감/);
  assert.match(ok.out, /context colima/);
  const list = await run(false, "exec", "list");
  assert.match(list.out, /net .*모델 네트워크 나감\(bridge\)/);
  assert.equal((await run(true, "exec", "add", "docker", "bad", "--image", "node:22", "--brain-network", "host")).code, 2, "모르는 모델 네트워크를 받았다");
  assert.equal((await run(true, "exec", "add", "docker", "bad", "--image", "node:22", "--context=-Hx")).code, 2, "옵션 끼우는 context 를 받았다");
});
