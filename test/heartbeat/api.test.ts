// 하트비트 API·CLI - 한눈에 보기(누가 제어 중·무인 조건·최근 wake), ESTOP 켜고 끄기(감사), 정기 점검 CRUD, 사람이 깨우기 → 틱이 검사,
// 권한(viewer 는 바꾸지 못함·프로젝트 결정 권한 없는 사람은 깨우지 못함), orbit heartbeat 명령.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import test, { after } from "node:test";
import { EXIT, main } from "../../src/cli/main.ts";
import { listAudit } from "../../src/core/audit.ts";
import { estopPath, estopState, getWake, type HeartbeatOverview, listRoutines, listWakes } from "../../src/heartbeat/index.ts";
import type { Person } from "../../src/org/projects.ts";
import { cleanup, client, login, serve } from "../web/helpers.ts";
import { world } from "./helpers.ts";

after(cleanup);

async function web() {
  const w = world();
  const ws = await serve(w.app);
  const o = client(ws, await login(w.app, ws, w.owner.id));
  return { w, ws, o };
}

test("GET /api/heartbeat: ESTOP·틱·프로젝트별 담당 에이전트·무인 조건·최근 wake 를 준다", async () => {
  const { w, o } = await web();
  const r = await o.get("/api/heartbeat");
  assert.equal(r.status, 200, r.text);
  const v = r.json as HeartbeatOverview;
  assert.equal(v.estop.on, false);
  const p = v.projects.find((x) => x.id === w.project.id);
  assert.deepEqual([p?.lead?.name, p?.unattended.ok, p?.currentRun, p?.strikes], [w.lead.name, false, null, 0]);
  // 이유에 다음 길이 있다(ORB-291 - 예전 '검사는 사람이 누르세요' 대신 무엇을 하면 풀리는지)
  assert.match(p?.unattended.reason ?? "", /무인 실행 조건이 없어요\. 실행 환경을 docker 로 정하거나 이 PC 무인 실행을 허용해 주세요/); // ORB-432 F4: 무인 실행 조건 한 문장 + 다음 행동
  assert.deepEqual(v.wakes, []);
});

test("ESTOP API: 켜면 파일이 생기고 끄면 지워진다 - 둘 다 감사 기록, on 이 true·false 가 아니면 400", async () => {
  const { w, o } = await web();
  const on = await o.post("/api/heartbeat/estop", { on: true, reason: "배포 중" });
  assert.equal(on.status, 200, on.text);
  assert.equal(existsSync(estopPath(w.home)), true);
  assert.equal(((await o.get("/api/heartbeat")).json as HeartbeatOverview).estop.reason, "배포 중");
  assert.equal((await o.post("/api/heartbeat/estop", { on: "yes" })).status, 400);
  const seen = ((await o.get("/api/heartbeat")).json as HeartbeatOverview).estop.at;
  // reject: 본 멈춤 시각이 없거나 다르면(그 사이 다시 멈춤) 풀지 않는다 - 파일이 그대로다.
  assert.equal((await o.post("/api/heartbeat/estop", { on: false })).status, 400, "seenAt 없이 풀었다");
  assert.equal((await o.post("/api/heartbeat/estop", { on: false, seenAt: "2000-01-01T00:00:00.000Z" })).status, 409, "다른 멈춤을 풀었다");
  assert.equal(existsSync(estopPath(w.home)), true, "거절된 풀기가 ESTOP 파일을 지웠다");
  const off = await o.post("/api/heartbeat/estop", { on: false, seenAt: seen });
  assert.equal(off.status, 200, off.text);
  assert.equal(existsSync(estopPath(w.home)), false);
  assert.deepEqual(
    listAudit(w.app, { subject: "ESTOP" }).map((e) => [e.action, e.actor]),
    [
      ["heartbeat.estop.off", `person:${w.owner.id}`],
      ["heartbeat.estop.on", `person:${w.owner.id}`],
    ],
  );
});

test("정기 점검 API: 만들기·목록·끄기 - 틀린 cron 은 400", async () => {
  const { w, o } = await web();
  const c = await o.post("/api/routines", { projectId: w.project.id, kind: "docs", schedule: "0 9 * * 1" });
  assert.equal(c.status, 200, c.text);
  const id = (c.json as { id: string }).id;
  assert.equal((await o.post("/api/routines", { projectId: w.project.id, kind: "docs", schedule: "0 9 * *" })).status, 400);
  const l = (await o.get(`/api/routines?projectId=${w.project.id}`)).json as { routines: { id: string; enabled: boolean }[]; kinds: string[]; commands: string[] };
  assert.deepEqual([l.routines.map((r) => r.id), l.kinds, l.commands], [[id], ["deps", "secrets", "docs", "custom"], []]);
  const off = await o.patch(`/api/routines/${id}`, { enabled: false });
  assert.equal(off.status, 200, off.text);
  assert.deepEqual([(off.json as { enabled: boolean; nextAt: string | null }).enabled, (off.json as { nextAt: string | null }).nextAt], [false, null]);
});

test("깨우기 API: 사람이 깨우면 wake(manual·human) 가 생기고 지금 한 바퀴에 검사가 돈다 - viewer·구성원 아닌 사람은 403", async (t) => {
  const { w, ws, o } = await web();
  const r = await o.post(`/api/agents/${w.lead.id}/wake`, { reason: "직접 확인" });
  assert.equal(r.status, 200, r.text);
  const wake = r.json as { id: string; source: string; trigger: string; status: string };
  assert.deepEqual([wake.source, wake.trigger, wake.status], ["manual", "human", "queued"]);
  let off = () => {};
  let limit: ReturnType<typeof setTimeout> | undefined;
  const finished = new Promise<number>((resolve) => {
    off = w.app.bus.on((e) => {
      if (e.topic === "wake" && e.id === wake.id && getWake(w.app, wake.id).status === "done") resolve(performance.now());
    });
  });
  let elapsed: number | null;
  try {
    const tick = await o.post("/api/heartbeat/tick");
    const tickAt = performance.now();
    assert.equal(tick.status, 200, tick.text);
    const deadline = new Promise<null>((resolve) => { limit = setTimeout(() => resolve(null), 20_000); });
    const endedAt = await Promise.race([finished, deadline]);
    elapsed = endedAt === null ? null : Math.max(0, endedAt - tickAt);
  } finally {
    clearTimeout(limit);
    off();
  }
  const seen = ((await o.get("/api/heartbeat")).json as HeartbeatOverview).wakes.find((x) => x.id === wake.id);
  assert.ok(elapsed !== null && elapsed < 20_000, `틱 응답 뒤 20초 안에 완료하지 못했어요. 경과: ${elapsed} ms · ${JSON.stringify(seen)}`);
  t.diagnostic(`틱 응답 뒤 완료까지 ${Math.round(elapsed)} ms`);
  assert.deepEqual([seen?.status, seen?.outcome], ["done", "PASS"], JSON.stringify(seen));

  const viewer = (await o.post("/api/people", { name: "보는이", role: "viewer" })).json as Person;
  const stranger = (await o.post("/api/people", { name: "남", role: "approver" })).json as Person;
  const v = client(ws, await login(w.app, ws, viewer.id));
  const s = client(ws, await login(w.app, ws, stranger.id));
  assert.equal((await v.get("/api/heartbeat")).status, 200, "viewer 가 읽지 못한다");
  for (const [what, res] of [
    ["viewer ESTOP", await v.post("/api/heartbeat/estop", { on: true })],
    ["viewer 틱", await v.post("/api/heartbeat/tick")],
    ["viewer 깨우기", await v.post(`/api/agents/${w.lead.id}/wake`)],
    ["구성원 아닌 사람 깨우기", await s.post(`/api/agents/${w.lead.id}/wake`)],
    ["구성원 아닌 사람 점검 만들기", await s.post("/api/routines", { projectId: w.project.id, kind: "docs", schedule: "0 9 * * 1" })],
  ] as const) assert.equal(res.status, 403, `${what} 가 막히지 않았다: ${res.text}`);
  assert.equal(existsSync(estopPath(w.home)), false);
});

test("reject: 권한 - 정기 점검은 프로젝트 owner 만(구성원 approver·다른 프로젝트 owner 는 403, 아무것도 안 바뀜), 모두 멈춤 풀기는 전체 owner 만, 깨우기는 그 프로젝트 결정 권한", async () => {
  const { w, ws, o } = await web();
  const person = async (name: string): Promise<Person> => (await o.post("/api/people", { name, role: "approver" })).json as Person;
  const member = await person("구성원");
  const otherOwner = await person("다른 곳 주인");
  const projOwner = await person("이 곳 주인");
  const other = (await o.post("/api/projects", { name: "다른 곳" })).json as { id: string };
  for (const [pid, who, role] of [
    [w.project.id, member.id, "approver"],
    [w.project.id, projOwner.id, "owner"],
    [other.id, otherOwner.id, "owner"],
  ] as const) assert.equal((await o.put(`/api/projects/${pid}/members/${who}`, { role })).status, 200);
  const m = client(ws, await login(w.app, ws, member.id));
  const oo = client(ws, await login(w.app, ws, otherOwner.id));
  const po = client(ws, await login(w.app, ws, projOwner.id));
  const body = { projectId: w.project.id, kind: "docs", schedule: "0 9 * * 1" };
  const made = await o.post("/api/routines", body);
  assert.equal(made.status, 200, made.text);
  const id = (made.json as { id: string }).id;
  for (const [what, res] of [
    ["구성원 approver 점검 만들기", await m.post("/api/routines", body)],
    ["다른 프로젝트 owner 점검 만들기", await oo.post("/api/routines", body)],
    ["구성원 approver 점검 끄기", await m.patch(`/api/routines/${id}`, { enabled: false })],
    ["다른 프로젝트 owner 점검 끄기", await oo.patch(`/api/routines/${id}`, { enabled: false })],
    ["다른 프로젝트 owner 깨우기", await oo.post(`/api/agents/${w.lead.id}/wake`)],
  ] as const) assert.equal(res.status, 403, `${what} 가 막히지 않았다: ${res.text}`);
  assert.deepEqual(listRoutines(w.app).map((r) => [r.id, r.enabled]), [[id, true]], "거절된 요청이 점검을 바꿨다");
  assert.deepEqual(listWakes(w.app), [], "거절된 깨우기가 wake 를 남겼다");
  // 그 프로젝트의 owner 는 점검을 만들고 고친다. 구성원 approver 는 (결정 권한으로) 깨울 수 있다.
  assert.equal((await po.post("/api/routines", body)).status, 200);
  assert.equal((await po.patch(`/api/routines/${id}`, { enabled: false })).status, 200);
  assert.equal((await m.post(`/api/agents/${w.lead.id}/wake`)).status, 200);
  // 모두 멈춤: approver 도 켤 수는 있지만(안전한 쪽), 푸는 것은 전체 owner 만 - 거절되면 파일이 그대로다.
  assert.equal((await m.post("/api/heartbeat/estop", { on: true, reason: "잠깐" })).status, 200);
  for (const [what, c] of [["구성원 approver", m], ["다른 프로젝트 owner", oo], ["이 프로젝트 owner", po]] as const) {
    const res = await c.post("/api/heartbeat/estop", { on: false, seenAt: estopState(w.home).at });
    assert.equal(res.status, 403, `${what} 가 모두 멈춤을 풀었다: ${res.text}`);
  }
  assert.equal(existsSync(estopPath(w.home)), true, "거절된 풀기가 ESTOP 파일을 지웠다");
  assert.equal((await o.post("/api/heartbeat/estop", { on: false, seenAt: estopState(w.home).at })).status, 200);
  assert.equal(existsSync(estopPath(w.home)), false);
});

test("orbit heartbeat: estop on|off·status·tick, 모르는 하위 명령은 64", async () => {
  const { w } = await web();
  const outs: string[] = [];
  // 이 시험이 Orbit 검사 안에서 돌아도(ORBIT_CHECK) 기준이 흔들리지 않게 자식 표식을 뺀 환경에서 시작한다.
  const { ORBIT_CHECK: _c, ORBIT_BRAIN: _b, ...base } = process.env;
  const io = { out: (s: string) => void outs.push(s), err: (s: string) => void outs.push(s), cwd: w.dir, env: { ...base, ORBIT_HOME: w.home }, interactive: true };
  assert.equal(await main(["heartbeat", "estop", "on", "--reason", "잠깐"], { ...io, interactive: false }), EXIT.ok, "멈추기는 자동화도 할 수 있다(안전한 쪽)");
  assert.equal(existsSync(estopPath(w.home)), true);
  assert.equal(await main(["heartbeat", "status"], io), EXIT.ok);
  assert.match(outs.join(""), /모두 멈춤\(ESTOP\) 중: 잠깐/);
  assert.equal(await main(["heartbeat", "tick", "--json"], io), EXIT.ok);
  // reject: 풀기는 터미널의 사람만 - 파이프·에이전트(비대화형), 두뇌·검사 자식(PTY 라 TTY 처럼 보여도)은 거절(2)하고 파일이 그대로다(Codex r1).
  assert.equal(await main(["heartbeat", "estop", "off"], { ...io, interactive: false }), EXIT.refused, "비대화형이 모두 멈춤을 풀었다");
  assert.equal(await main(["heartbeat", "estop", "off"], { ...io, env: { ...io.env, ORBIT_CHECK: "1" } }), EXIT.refused, "검사 자식이 모두 멈춤을 풀었다");
  assert.equal(await main(["heartbeat", "estop", "off"], { ...io, env: { ...io.env, ORBIT_BRAIN: "1" } }), EXIT.refused, "모델 자식이 모두 멈춤을 풀었다");
  assert.equal(existsSync(estopPath(w.home)), true, "거절된 풀기가 ESTOP 파일을 지웠다");
  assert.equal(await main(["heartbeat", "estop", "off"], io), EXIT.ok);
  assert.equal(existsSync(estopPath(w.home)), false);
  assert.equal(await main(["heartbeat", "bogus"], io), EXIT.usage);
  assert.equal(await main(["heartbeat", "estop", "maybe"], io), EXIT.usage);
});

const OS_WORDS = /Unexpected|in JSON|EISDIR|EPERM|ENOTEMPTY|EACCES|ENOENT/;

async function brokenEstop(content: string) {
  const s = await web();
  writeFileSync(estopPath(s.w.home), content);
  return s;
}

for (const [label, content] of [["JSON 아님", "{깨진"], ["빈 파일", ""]] as const) {
  test(`ORB-185 깨진 ESTOP(${label}): 전체 owner 가 본 뒤 seenBroken 으로 풀고 감사에 broken 이 남는다`, async () => {
    const { w, o } = await brokenEstop(content);
    const seen = ((await o.get("/api/heartbeat")).json as HeartbeatOverview).estop;
    assert.deepEqual([seen.on, seen.broken, seen.at], [true, true, null]);
    const off = await o.post("/api/heartbeat/estop", { on: false, seenAt: seen.at, seenBroken: true, seenBrokenId: seen.brokenId });
    assert.equal(off.status, 200, off.text);
    assert.equal(existsSync(estopPath(w.home)), false);
    const entry = listAudit(w.app, { subject: "ESTOP" })[0];
    assert.deepEqual([entry?.action, entry?.detail], ["heartbeat.estop.off", { broken: true }]);
  });
}

test("ORB-185 유효한 ESTOP 을 풀면 감사에 broken 이 없다", async () => {
  const { w, o } = await web();
  await o.post("/api/heartbeat/estop", { on: true, reason: "점검" });
  const seen = ((await o.get("/api/heartbeat")).json as HeartbeatOverview).estop.at;
  assert.equal((await o.post("/api/heartbeat/estop", { on: false, seenAt: seen })).status, 200);
  assert.deepEqual(listAudit(w.app, { subject: "ESTOP" })[0]?.detail, {});
});

test("ORB-185 깨진 ESTOP 의 파서 원문은 응답에 없다 - 고정 문구만", async () => {
  const { w, o } = await brokenEstop("{깨진");
  const estop = ((await o.get("/api/heartbeat")).json as HeartbeatOverview).estop;
  assert.equal(estop.problem, "모두 멈춤 표시를 읽지 못해 멈춘 것으로 봐요. owner 가 '다시 돌리기' 를 누르면 풀려요");
  assert.doesNotMatch(JSON.stringify(estop), OS_WORDS);
  assert.equal(JSON.stringify(estop).includes(w.home), false);
});

test("ORB-185 reject: seenBroken 없이 깨진 ESTOP 을 풀면 409 - 파일과 멈춤 판단이 그대로다", async () => {
  const { w, o } = await brokenEstop("{깨진");
  for (const body of [{ on: false, seenAt: null }, { on: false, seenAt: null, seenBroken: false }]) {
    assert.equal((await o.post("/api/heartbeat/estop", body)).status, 409, JSON.stringify(body));
    assert.equal(existsSync(estopPath(w.home)), true);
    assert.deepEqual([estopState(w.home).on, estopState(w.home).broken], [true, true], "거절 뒤 멈춤 판단이 풀렸다");
  }
});

test("ORB-185 reject: 본 깨진 파일과 다른 깨진 파일로 바뀌었으면 409 - 새 파일을 지우지 않는다", async () => {
  const { w, o } = await brokenEstop("{깨진-A");
  const seen = ((await o.get("/api/heartbeat")).json as HeartbeatOverview).estop;
  writeFileSync(estopPath(w.home), "{깨진-B");
  const off = await o.post("/api/heartbeat/estop", { on: false, seenAt: seen.at, seenBroken: true, seenBrokenId: seen.brokenId });
  assert.equal(off.status, 409, off.text);
  assert.equal(existsSync(estopPath(w.home)), true, "새로 깨진 파일을 지웠다");
});

test("ORB-185 reject: 전체 owner 가 아니면 seenBroken 이 있어도 깨진 ESTOP 을 못 푼다", async () => {
  const { w, ws, o } = await brokenEstop("{깨진");
  const p = (await o.post("/api/people", { name: "승인자", role: "approver" })).json as Person;
  const a = client(ws, await login(w.app, ws, p.id));
  assert.equal((await a.post("/api/heartbeat/estop", { on: false, seenAt: null, seenBroken: true })).status, 403);
  assert.equal(existsSync(estopPath(w.home)), true);
});

test("ORB-185 reject: 유효한 ESTOP 에 seenBroken 을 실으면 409 - 본 시각이 같아도", async () => {
  const { w, o } = await web();
  await o.post("/api/heartbeat/estop", { on: true, reason: "점검" });
  const seen = ((await o.get("/api/heartbeat")).json as HeartbeatOverview).estop.at;
  assert.equal((await o.post("/api/heartbeat/estop", { on: false, seenAt: seen, seenBroken: true })).status, 409);
  assert.equal(existsSync(estopPath(w.home)), true);
});

test("ORB-185 reject: seenBroken 이 true·false 가 아니면 400", async () => {
  const { w, o } = await brokenEstop("{깨진");
  assert.equal((await o.post("/api/heartbeat/estop", { on: false, seenAt: null, seenBroken: "yes" })).status, 400);
  assert.equal(existsSync(estopPath(w.home)), true);
});

test("ORB-185 reject: ESTOP 자리가 폴더면 지우지 않고 409 - OS 원문·경로가 없다, 켜기도 마찬가지", async () => {
  const { w, o } = await web();
  const f = estopPath(w.home);
  mkdirSync(f);
  writeFileSync(`${f}/keep.txt`, "x");
  try {
    const off = await o.post("/api/heartbeat/estop", { on: false, seenAt: null, seenBroken: true, seenBrokenId: "unreadable" });
    assert.equal(off.status, 409, off.text);
    assert.match(off.text, /직접 지워 주세요/);
    assert.doesNotMatch(off.text, OS_WORDS);
    assert.equal(off.text.includes(w.home), false, "경로가 나갔다");
    assert.equal(existsSync(`${f}/keep.txt`), true, "폴더를 지웠다");
    const on = await o.post("/api/heartbeat/estop", { on: true, reason: "점검" });
    assert.equal(on.status, 409, on.text);
    assert.doesNotMatch(on.text, OS_WORDS);
    assert.equal(on.text.includes(w.home), false, "경로가 나갔다");
  } finally {
    rmSync(f, { recursive: true, force: true });
  }
});
