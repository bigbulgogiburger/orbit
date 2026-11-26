import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, test } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { all, openDb, run } from "../../src/core/db.ts";
import { makeApp } from "../../src/core/app.ts";
import { memoryFile } from "../../src/memory/memory.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { addSource, getSource, incidentFor, listSources, removeSource, saveSource } from "../../src/observe/store.ts";
import { observeTick, readSource } from "../../src/observe/index.ts";
import { injectTool } from "../../src/observe/transport.ts";
import { call, cleanup, client, login, memApp, serve, trackDb } from "../web/helpers.ts";
import { tmp } from "../runner/helpers.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { endRun, listRuns, startRun } from "../../src/org/runs.ts";
import { getWork } from "../../src/org/work.ts";
import { runKindLabel } from "../../ui/src/lib/run-text.ts";

after(cleanup);
async function world() {
  let time = Date.now();
  const app = memApp({ now: () => new Date(time), vault: createMemoryVault() });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "isolated tick" }, "test");
  const agent = createAgent(app, { name: "ops", role: "ops", projectId: project.id, heartbeatSec: 60 }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const sources = [];
  for (const name of ["first", "second", "third"]) {
    time += 1000;
    const s = await addSource(app, { projectId: project.id, agentId: agent.id, name,
      connection: { kind: "ssh", target: { alias: name }, log: { kind: "tail", path: "/logs/app", lines: 20 } },
      metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 } }, owner.id);
    s.hostKey = { key: "ssh-ed25519 AAAAtest", fingerprint: "test" }; saveSource(app, s); sources.push(s);
  }
  const calls: string[] = [];
  const reply = async (_tool: string, args: string[]) => {
    calls.push(args.find(a => ["first", "second", "third"].includes(a))!);
    return { started: true, exitCode: 0, stdout: "INFO fine\n", stderr: "", bytes: Buffer.from("INFO fine\n"), timedOut: false, truncated: false };
  };
  injectTool(app, reply);
  return { app, owner, sources, calls, reply, advance: (ms: number) => { time += ms; } };
}

test("ORB-455 ten scheduled reads retain their run and incident records without adding project memories", async () => {
  const w = await world();
  const [source, ...extra] = w.sources;
  assert.ok(source);
  for (const s of extra) await removeSource(w.app, s.id, w.owner.id);
  let reads = 0;
  injectTool(w.app, async (tool, args) => {
    const reply = await w.reply(tool, args);
    const stdout = reads++ === 0 ? "ERROR scheduled fixture failed to load\n" : "INFO no new errors\n";
    return { ...reply, stdout, bytes: Buffer.from(stdout) };
  });
  const previous = startRun(w.app, { kind: "manual", projectId: source.projectId, leaseSec: 120 });
  endRun(w.app, previous.id, { status: "succeeded", outcome: "ok", summary: "ordinary run" });
  const memoryRefs = () => all<{ ref: string }>(w.app.db, "SELECT ref FROM memories WHERE project_id = ? ORDER BY seq", source.projectId).map(row => row.ref);
  assert.deepEqual(memoryRefs(), [previous.id]);
  const originalMemory = await readFile(memoryFile(w.app, source.projectId), "utf8");
  for (let i = 0; i < 10; i++) {
    w.advance(60_000);
    const [result] = await observeTick(w.app);
    assert.equal(result?.status, "ok");
  }
  assert.equal(reads, 10);
  assert.deepEqual(memoryRefs(), [previous.id]);
  assert.equal(await readFile(memoryFile(w.app, source.projectId), "utf8"), originalMemory);
  const scheduled = listRuns(w.app, { projectId: source.projectId }).filter(r => r.refs.observe === true);
  assert.equal(scheduled.length, 10);
  assert.ok(scheduled.every(r => r.kind === "routine" && runKindLabel(r) === "정기 점검" && r.status === "succeeded"));
  const issueIds = scheduled.flatMap(r => r.refs.issueIds as string[]);
  assert.equal(issueIds.length, 1);
  assert.equal(incidentFor(w.app, issueIds[0]!)?.count, 1);
  assert.match(getWork(w.app, issueIds[0]!).body, /ERROR scheduled fixture failed to load/);
});

test("ORB-346 queued source deletion cannot prevent the next source from being read", async () => {
  const w = await world();
  let enter!: () => void; let release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  injectTool(w.app, async (tool, args) => {
    if (args.includes("first")) { enter(); await wait; }
    return w.reply(tool, args);
  });
  const ticking = observeTick(w.app);
  try { await entered; await removeSource(w.app, w.sources[1]!.id, w.owner.id); }
  finally { release(); }
  const result = await ticking;
  assert.deepEqual(w.calls, ["first", "third"], JSON.stringify(result.map(s => ({ id: s.id, status: s.status, problem: s.problem }))));
  assert.deepEqual(result.map(s => s.id), [w.sources[0]!.id, w.sources[2]!.id]);
  assert.equal(getSource(w.app, w.sources[2]!.id).status, "ok");
});

test("ORB-346 an invalid source is isolated before parsing and never exposes its raw failure", async () => {
  const w = await world();
  run(w.app.db, "UPDATE observe_sources SET data = json_set(data, '$.connection.kind', ?) WHERE id = ?", "private-invalid-source", w.sources[1]!.id);
  const result = await observeTick(w.app);
  assert.deepEqual(w.calls, ["first", "third"]);
  assert.equal(result.length, 2);
  const errors = all<{ detail: string }>(w.app.db, "SELECT detail FROM audit WHERE action = 'observe.tick-failed' AND subject = ?", w.sources[1]!.id);
  assert.equal(errors.length, 1);
  assert.doesNotMatch(JSON.stringify([errors, all(w.app.db, "SELECT title, body FROM notifications")]), /private-invalid-source/);
});

test("ORB-346 a missing agent in one source cannot stop unrelated sources", async () => {
  const w = await world();
  const broken = getSource(w.app, w.sources[1]!.id); broken.agentId = "missing-agent"; saveSource(w.app, broken);
  const result = await observeTick(w.app);
  assert.deepEqual(w.calls, ["first", "third"]);
  assert.equal(result.length, 2);
  assert.equal(all(w.app.db, "SELECT 1 FROM audit WHERE action = 'observe.tick-failed' AND subject = ?", broken.id).length, 1);
});

test("ORB-346 ticks enumerate identities beyond the bounded source listing", async () => {
  const w = await world();
  for (let i = 0; i < 500; i++) {
    const source = { ...w.sources[0]!, id: `0-unconfirmed-${i}`, hostKey: null };
    run(w.app.db, "INSERT INTO observe_sources (id, project_id, data) VALUES (?, ?, ?)", source.id, source.projectId, JSON.stringify(source));
  }
  assert.equal(listSources(w.app).length, 500, "the existing bounded listing contract is unchanged");
  const result = await observeTick(w.app);
  assert.deepEqual(w.calls, ["first", "second", "third"]);
  assert.equal(result.length, 3);
});

test("tick failure events only record transitions and notify again after recovery", async () => {
  const w = await world();
  const second = w.sources[1]!;
  run(w.app.db, "UPDATE observe_sources SET data = json_set(data, '$.connection.kind', 'invalid') WHERE id = ?", second.id);
  for (let i = 0; i < 3; i++) await observeTick(w.app);
  const events = () => all(w.app.db, "SELECT * FROM audit WHERE action = 'observe.tick-failed' AND subject = ?", second.id);
  const notes = () => all(w.app.db, "SELECT * FROM notifications WHERE dedupe_key LIKE ?", `observe-tick:${second.id}:%`);
  assert.equal(events().length, 1);
  assert.equal(notes().length, 1);
  saveSource(w.app, second);
  await observeTick(w.app);
  run(w.app.db, "UPDATE observe_sources SET data = json_set(data, '$.connection.kind', 'invalid') WHERE id = ?", second.id);
  await observeTick(w.app);
  assert.equal(events().length, 2);
  assert.equal(notes().length, 2);
  const missing = { ...second, agentId: "missing-agent" }; saveSource(w.app, missing);
  await observeTick(w.app);
  assert.equal(events().length, 3, "a changed error kind is a new transition");
  assert.equal(notes().length, 3);
});

test("tick error state persistence failure cannot stop later sources", async () => {
  const w = await world();
  run(w.app.db, "UPDATE observe_sources SET data = json_set(data, '$.connection.kind', 'invalid') WHERE id = ?", w.sources[0]!.id);
  const prepare = w.app.db.prepare;
  let failed = false;
  w.app.db.prepare = function(sql: string) {
    if (!failed && sql.startsWith("UPDATE observe_sources SET tick_error =")) {
      failed = true;
      throw new Error("fixture state write failure");
    }
    return prepare.call(this, sql);
  };
  let result;
  try { result = await observeTick(w.app); }
  finally { w.app.db.prepare = prepare; }
  assert.equal(failed, true);
  assert.deepEqual(w.calls, ["second", "third"]);
  assert.deepEqual(result.map(s => s.id), w.sources.slice(1).map(s => s.id));
});

test("sources before their next read do not begin write transactions or clear tick errors", async () => {
  const w = await world();
  await observeTick(w.app);
  run(w.app.db, "UPDATE observe_sources SET tick_error = 'HOLD'");
  const exec = w.app.db.exec;
  const prepare = w.app.db.prepare;
  const writes: string[] = [];
  w.app.db.exec = function(sql: string) {
    if (/BEGIN IMMEDIATE/i.test(sql)) writes.push(sql);
    return exec.call(this, sql);
  };
  w.app.db.prepare = function(sql: string) {
    if (/^\s*(UPDATE|INSERT|DELETE)\b/i.test(sql)) writes.push(sql);
    return prepare.call(this, sql);
  };
  try { assert.deepEqual(await observeTick(w.app), []); }
  finally { w.app.db.exec = exec; w.app.db.prepare = prepare; }
  assert.deepEqual(writes, []);
  assert.deepEqual(w.calls, ["first", "second", "third"]);
  assert.ok(all<{ tick_error: string }>(w.app.db, "SELECT tick_error FROM observe_sources").every(s => s.tick_error === "HOLD"));
});

test("source removal initializes observe tables before looking up a missing source", async () => {
  const app = makeApp({ home: tmp("orbit-observe-init-"), db: trackDb(openDb(":memory:")), vault: createMemoryVault() });
  const owner = addPerson(app, { name: "owner" }, "test");
  assert.equal(all(app.db, "SELECT name FROM sqlite_master WHERE name = 'observe_sources'").length, 0);
  await assert.rejects(removeSource(app, "missing", owner.id), (e: unknown) => (e as { code?: string }).code === "NOT_FOUND");
  assert.equal(all(app.db, "SELECT name FROM sqlite_master WHERE name = 'observe_sources'").length, 1);
});

test("unreadable source deletion retains owner, request protection, busy guard and secret cleanup", async () => {
  const w = await world();
  const bad = w.sources[1]!;
  await w.app.vault.set(`observe/${bad.id}/password`, "fixture-private-value");
  run(w.app.db, "UPDATE observe_sources SET data = json_set(data, '$.connection.kind', 'invalid-private-kind') WHERE id = ?", bad.id);
  const ws = await serve(w.app); const c = client(ws, await login(w.app, ws, w.owner.id));
  const viewer = addPerson(w.app, { name: "viewer", role: "viewer" }, "test");
  assert.equal(viewer.role, "viewer");
  const v = client(ws, await login(w.app, ws, viewer.id));
  assert.equal((await v.del(`/api/observe/sources/${bad.id}`)).status, 403);
  assert.equal((await call(ws.port, `/api/observe/sources/${bad.id}`, { method: "DELETE", headers: { cookie: (await login(w.app, ws, w.owner.id)).cookie } })).status, 403);
  const busy = startRun(w.app, { kind: "manual", agentId: bad.agentId });
  run(w.app.db, "UPDATE observe_sources SET busy_run = ? WHERE id = ?", busy.id, bad.id);
  assert.equal((await c.del(`/api/observe/sources/${bad.id}`)).status, 409);
  endRun(w.app, busy.id, { status: "cancelled", outcome: "fixture-complete" });
  run(w.app.db, "UPDATE observe_sources SET busy_run = NULL WHERE id = ?", bad.id);
  assert.equal((await c.del(`/api/observe/sources/${bad.id}`)).status, 200);
  assert.equal(await w.app.vault.get(`observe/${bad.id}/password`), null);
  assert.equal(((await c.get("/api/observe/sources")).json as { sources: unknown[] }).sources.length, 2);
});

test("ORB-352 source listing skips corrupt JSON, unknown connections and missing agents without leaking settings", async () => {
  const w = await world();
  w.sources[0]!.errorPattern = "a\nb"; // A valid RegExp accepted by addSource must remain listable.
  saveSource(w.app, w.sources[0]!);
  for (const data of ["{private-broken-json", JSON.stringify({ ...w.sources[1], connection: { kind: "private-unknown" } }), JSON.stringify({ ...w.sources[1], agentId: "private-missing-agent" }),
    ...[{ name: { private: "private-name" } }, { connection: null }, { projectId: 123 }, { projectId: w.sources[1]!.projectId + "-other" },
      { status: {} }, { problem: {} }, { hostKey: { fingerprint: {} } }, { errorPattern: {} }, { errorPattern: "[" }].map(patch => JSON.stringify({ ...w.sources[1], ...patch })),
  ]) {
    run(w.app.db, "UPDATE observe_sources SET data = ? WHERE id = ?", data, w.sources[1]!.id);
    const ws = await serve(w.app); const c = client(ws, await login(w.app, ws, w.owner.id));
    const response = await c.get("/api/observe/sources");
    assert.equal(response.status, 200);
    const body = response.json as { sources: { id: string; connection: { kind: string } }[]; skipped: number };
    assert.deepEqual(body.sources.map(s => s.id), [w.sources[0]!.id, w.sources[2]!.id]);
    assert.equal(body.skipped, 1);
    assert.ok(body.sources.every(s => s.connection.kind === "ssh"));
    assert.doesNotMatch(JSON.stringify(body), /private-|configError/);
  }
});

test("ORB-360 source listing copies only the fields the screens read - leftover fields of a stored row that passes the shape check stay out", async () => {
  const w = await world();
  const s = getSource(w.app, w.sources[1]!.id);
  saveSource(w.app, { ...s, cursor: null, privateExtra: "private-extra-field", metrics: { ...s.metrics!, enabled: true },
    metricState: { last: { cpu: "private-invalid-value" }, private: "private-metric-state" }, problemCode: { private: "private-problem-code" },
    hostKey: { key: "ssh-ed25519 private-host-key", fingerprint: "SHA256:fixture", extra: "private-host-extra" } } as never);
  // 정상 SSH 의 확인 대기 지문은 화면이 대조·확정 안내에 쓴다 - 지문만 남는다(RVO)
  saveSource(w.app, { ...getSource(w.app, w.sources[0]!.id), pendingHost: { key: "ssh-ed25519 private-pending-key", fingerprint: "SHA256:pending" } });
  // SSH 가 아닌 소스에 남은 수치 감시 값·지문(옮기기·복원 잔여)
  const cloud = getSource(w.app, w.sources[2]!.id);
  const at = "2026-11-26T01:04:00.000Z";
  const start = "2026-11-26T01:00:00.000Z";
  const metricState = { last: { cpu: 99, memory: 98, disk: 97, at, private: "private-sample" },
    aboveSince: { cpu: start, memory: "private-invalid-date", disk: "2026-11-26T02:00:00Z", extra: "private-metric-key" },
    extra: "private-metric-field" };
  saveSource(w.app, { ...cloud, connection: { kind: "cloudwatch", region: "ap-northeast-2", group: "/fixture", pattern: "", auth: { kind: "default" } },
    metrics: { enabled: true, cpuPercent: 1, memoryPercent: 1, diskPercent: 1, durationMinutes: 1, note: "private-metrics-residue" },
    metricState, pendingHost: { key: "ssh-ed25519 AAAA", fingerprint: "SHA256:left-over" } } as never);
  const ws = await serve(w.app); const c = client(ws, await login(w.app, ws, w.owner.id));
  const body = (await c.get("/api/observe/sources")).json as { sources: Record<string, unknown>[]; skipped: number };
  assert.equal(body.skipped, 0, "모양 검사를 통과한 행은 건너뛰지 않는다");
  const listed = body.sources.find(x => x.id === s.id);
  assert.ok(listed);
  assert.doesNotMatch(JSON.stringify(body), /private-/, "저장 행의 남은 필드가 목록 응답에 실렸다");
  for (const key of ["cursor", "errorPattern", "lastAttemptAt", "metricState", "privateExtra"]) assert.equal(key in listed, false, key);
  assert.deepEqual(listed.hostKey, { fingerprint: "SHA256:fixture" }, "서버 키는 지문만");
  assert.equal(listed.problemCode, null, "모르는 문제 코드는 null");
  // 화면(모니터링 · 배포 칸 · 명령 템플릿)이 읽는 필드는 그대로 있다.
  for (const key of ["id", "projectId", "name", "agentId", "autoDiagnose", "connection", "status", "problem", "problemNext", "lastReadAt", "lastProbeAt", "hostKey", "pendingHost",
    "metrics", "secretPresent", "secretProblems", "cli", "nextReadAt", "readPaused", "reading", "assignment", "diagnosisReady", "issues"]) assert.ok(key in listed, key);
  const cw = body.sources.find(x => x.id === cloud.id)!;
  assert.equal("metrics" in cw, false, "SSH 가 아닌 소스의 수치 감시 잔여 값을 보냈다");
  assert.equal("metricState" in cw, false, "SSH 가 아닌 소스의 측정 잔여 값을 보냈다");
  assert.deepEqual([cw.pendingHost, cw.hostKey], [null, null], "SSH 가 아닌 소스의 지문이 SSH 확인 안내를 켠다");
  const healthy = body.sources.find(x => x.id === w.sources[0]!.id)!;
  assert.deepEqual(healthy.pendingHost, { fingerprint: "SHA256:pending" }, "SSH 의 확인 대기 지문이 목록에서 사라졌다");
  assert.deepEqual((healthy.connection as { kind: string; target: unknown }).target, { alias: "first" });
  assert.deepEqual(healthy.metrics, { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 });

  const ssh = getSource(w.app, w.sources[0]!.id);
  saveSource(w.app, { ...ssh, metrics: { ...ssh.metrics!, enabled: true }, metricState });
  const updated = (await c.get("/api/observe/sources")).json as typeof body;
  assert.doesNotMatch(JSON.stringify(updated), /private-/);
  assert.deepEqual(updated.sources.find(x => x.id === ssh.id)!.metricState,
    { last: { cpu: 99, memory: 98, disk: 97, at }, aboveSince: { cpu: start } });
});

test("ORB-352 deletion during vault lookup removes even already collected sources from the response", async () => {
  const w = await world();
  const first = w.sources[0]!;
  const second = w.sources[1]!;
  // Only the second source needs vault access. The first is already collected when it is deleted.
  second.connection = { kind: "cloudwatch", region: "ap-northeast-2", group: "/fixture", pattern: "", auth: { kind: "keys" } };
  saveSource(w.app, second);
  const vaultGet = w.app.vault.get;
  let removed = false;
  w.app.vault.get = async ref => {
    if (!removed) {
      removed = true;
      run(w.app.db, "DELETE FROM observe_sources WHERE id IN (?, ?)", first.id, second.id);
    }
    return vaultGet(ref);
  };
  const ws = await serve(w.app); const c = client(ws, await login(w.app, ws, w.owner.id));
  const response = await c.get("/api/observe/sources");
  assert.equal(response.status, 200);
  assert.equal(removed, true);
  assert.deepEqual((response.json as { sources: { id: string }[] }).sources.map(s => s.id), [w.sources[2]!.id]);
});

test("ORB-352 empty projectId is rejected and a specified project never lists another project", async () => {
  const w = await world();
  const ws = await serve(w.app); const c = client(ws, await login(w.app, ws, w.owner.id));
  assert.equal((await c.get("/api/observe/sources?projectId=")).status, 400);
  const response = await c.get("/api/observe/sources?projectId=missing-project");
  assert.equal(response.status, 200);
  assert.deepEqual((response.json as { sources: unknown[] }).sources, []);
});

test("ORB-455 review: a read a person started still leaves one project memory line", async () => {
  const w = await world();
  const [source, ...extra] = w.sources;
  assert.ok(source);
  for (const s of extra) await removeSource(w.app, s.id, w.owner.id);
  const memoryRefs = () => all<{ ref: string }>(w.app.db, "SELECT ref FROM memories WHERE project_id = ? ORDER BY seq", source.projectId).map(row => row.ref);
  await readSource(w.app, source.id, false, "human");
  const human = listRuns(w.app, { projectId: source.projectId }).filter(r => r.refs.observe === true);
  assert.equal(human.length, 1);
  assert.equal(human[0]!.refs.trigger, "human");
  assert.deepEqual(memoryRefs(), [human[0]!.id]);
});
