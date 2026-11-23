import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { after, test } from "node:test";
import { all, run } from "../../src/core/db.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { getWork, listWork, transitionWork } from "../../src/org/work.ts";
import { listRuns, startRun } from "../../src/org/runs.ts";
import { listNotifications } from "../../src/notify/notify.ts";
import { setEstop } from "../../src/heartbeat/index.ts";
import { readProposal, readWords } from "../../src/observe/commands.ts";
import { addSource, configureSsh, getSource, incidentFor, saveSource, sourceReading } from "../../src/observe/store.ts";
import { injectTool, type Tool } from "../../src/observe/transport.ts";
import { readSource, observeTick, nextReadAt } from "../../src/observe/index.ts";
import { cpuUsage, memoryUsage, diskUsage, metricConfig, advanceMetrics, metricPiece } from "../../src/observe/metrics.ts";
import { call, cleanup, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);
const config = { enabled: true, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 };
const stat = (busy: number, idle: number) => `cpu ${busy} 0 0 ${idle} 0 0 0 0 0 0\ncpu0 1 0 0 1\n`;

test("ORB-346 fixed reads accept no paths, flags or shell commands", () => {
  assert.deepEqual(readWords({ kind: "cpu-stat" }), ["cat", "/proc/stat"]);
  assert.deepEqual(readWords({ kind: "memory-info" }), ["cat", "/proc/meminfo"]);
  assert.deepEqual(readWords({ kind: "disk-usage" }), ["df", "-P"]);
  for (const kind of ["cpu-stat", "memory-info", "disk-usage"]) {
    assert.throws(() => readWords({ kind, path: "/etc/shadow" }));
    assert.throws(() => readWords({ kind }, true));
    assert.throws(() => readProposal({ kind }), "raw numeric reads belong only to the numeric parser");
  }
});

test("ORB-346 numeric parsing uses CPU deltas, available memory and fullest disk only", () => {
  assert.equal(cpuUsage(stat(100, 900), stat(195, 905)), 95);
  assert.equal(memoryUsage("MemTotal: 1000 kB\nMemFree: 1 kB\nMemAvailable: 80 kB\n"), 92);
  assert.equal(diskUsage("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/a 100 95 5 95% /private/mount\n/dev/b 100 40 60 40% /\n"), 95);
  assert.throws(() => cpuUsage(stat(100, 900), stat(100, 900)));
  assert.throws(() => cpuUsage(stat(100, 900), stat(1, 1)));
  assert.throws(() => memoryUsage("MemTotal: 1000 kB\n"));
  assert.throws(() => diskUsage("unparseable secret-marker"));
  assert.throws(() => diskUsage("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/a 100 200 0 200% /\n"));
});

test("ORB-346 config defaults, strict fields and bounded percentages/minutes", () => {
  assert.deepEqual(metricConfig(undefined), config);
  for (const patch of [{ cpuPercent: 0 }, { diskPercent: 101 }, { memoryPercent: "90" }, { durationMinutes: 0 }, { durationMinutes: 1.5 }, { enabled: "on" }, { command: "id" }]) {
    assert.throws(() => metricConfig({ ...config, ...patch }));
  }
});

test("ORB-346 sustained thresholds reset on recovery/gaps; equality is not over threshold", () => {
  let state;
  const sample = { cpu: 95, memory: 90, disk: 91 };
  const start = Date.parse("2026-11-18T00:00:00Z");
  for (let minute = 0; minute <= 6; minute++) {
    const next = advanceMetrics(config, state, sample, new Date(start + minute * 60000).toISOString(), 60000);
    state = next.state;
    assert.deepEqual(next.exceeded, minute < 5 ? [] : ["cpu", "disk"]);
  }
  state = advanceMetrics(config, state, { cpu: 20, memory: 20, disk: 20 }, new Date(start + 7 * 60000).toISOString(), 60000).state;
  assert.deepEqual(advanceMetrics(config, state, sample, new Date(start + 8 * 60000).toISOString(), 60000).exceeded, []);
  assert.deepEqual(advanceMetrics(config, state, sample, new Date(start + 20 * 60000).toISOString(), 60000).exceeded, []);
});

test("ORB-346 each resource has its own duration and numeric changes keep the incident identity", () => {
  const at = "2026-11-18T00:05:00Z";
  const last = { cpu: 50, memory: 95, disk: 99, at: "2026-11-18T00:04:00Z" };
  const previous = { last, aboveSince: { memory: "2026-11-18T00:00:00Z", disk: "2026-11-18T00:04:00Z" } };
  const sample = { cpu: 95, memory: 96, disk: 99 };
  const result = advanceMetrics(config, previous, sample, at, 60000);
  assert.deepEqual(result.exceeded, ["memory"]);
  assert.equal(result.state.aboveSince.cpu, at);
  const source = { id: "source-a" } as Parameters<typeof metricPiece>[0];
  const first = metricPiece(source, "cpu", sample, config, at);
  assert.equal(first.fingerprint, metricPiece(source, "cpu", { ...sample, cpu: 99 }, config, at).fingerprint);
  assert.notEqual(first.fingerprint, metricPiece(source, "disk", sample, config, at).fingerprint);
  assert.notEqual(first.fingerprint, metricPiece({ ...source, id: "source-b" }, "cpu", sample, config, at).fingerprint);
});

async function world({ heartbeatSec = 3600, cpuPercent = 95 } = {}) {
  let time = Date.now();
  const app = memApp({ now: () => new Date(time) });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "metrics" }, "test");
  const lead = createAgent(app, { name: "lead", role: "lead", projectId: project.id }, "test");
  const agent = createAgent(app, { name: "ops", role: "ops", projectId: project.id, reportsTo: lead.id, heartbeatSec }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const source = await addSource(app, { projectId: project.id, name: "server", agentId: agent.id, connection: { kind: "ssh", target: { alias: "fake" }, log: { kind: "tail", path: "/logs/app", lines: 100 } } }, owner.id);
  source.hostKey = { key: "ssh-ed25519 AAAAfake", fingerprint: "fake" }; saveSource(app, source);
  let counter = 0; let failure = false;
  const calls: string[] = [];
  injectTool(app, async (_tool, args) => {
    const command = args.at(-1)!; calls.push(command);
    let stdout = "";
    if (command.includes("/proc/stat")) stdout = stat(++counter * cpuPercent, counter * (100 - cpuPercent));
    if (command.includes("/proc/meminfo")) stdout = "MemTotal: 1000 kB\nMemAvailable: 500 kB\n";
    if (command.includes("'df'")) stdout = "Filesystem 1024-blocks Used Available Capacity Mounted on\nsecret-device 100 20 80 20% /secret-mount\n";
    if (failure) stdout = "unparseable-secret-marker";
    return { started: true, exitCode: 0, stdout, stderr: "", bytes: Buffer.from(stdout), timedOut: false, truncated: false };
  });
  return { app, owner, project, agent, source, calls, tick: (minutes = 1) => { time += minutes * 60000; }, fail: (value: boolean) => { failure = value; } };
}

test("ORB-346 ticks create and count one incident, route it and reopen it without raw metrics", async () => {
  const w = await world();
  assert.deepEqual(w.source.metrics, config);
  for (let i = 0; i <= 5; i++) { await observeTick(w.app); if (i < 5) assert.equal(listWork(w.app).length, 0); w.tick(); }
  assert.equal(nextReadAt(w.app, getSource(w.app, w.source.id)), w.app.now().toISOString(), "long agent heartbeat must not postpone metric reads");
  const [item] = listWork(w.app); assert.ok(item);
  assert.equal(getWork(w.app, item.id).assigneeAgentId, w.agent.id);
  assert.equal(incidentFor(w.app, item.id)!.count, 1);
  transitionWork(w.app, item.id, "cancelled", "test");
  await observeTick(w.app);
  assert.equal(listWork(w.app).length, 1);
  assert.equal(incidentFor(w.app, item.id)!.count, 2);
  assert.equal(getWork(w.app, item.id).status, "todo");
  assert.ok(listRuns(w.app).every(r => r.status === "succeeded"));
  assert.ok(listRuns(w.app).every(r => /CPU 95%/.test(r.summary ?? "")));
  const stored = JSON.stringify([all(w.app.db, "SELECT data FROM observe_sources"), all(w.app.db, "SELECT data FROM observe_incidents"), listRuns(w.app)]);
  assert.doesNotMatch(stored, /secret-device|secret-mount|MemTotal|cpu0/);
  assert.match(stored, /95/);
});

test("ORB-346 probe does not sample/count; unreadable resets continuity; owner can disable", async () => {
  const w = await world();
  await readSource(w.app, w.source.id, true);
  assert.equal(w.calls.length, 1);
  assert.equal(getSource(w.app, w.source.id).metricState, undefined);
  await readSource(w.app, w.source.id); w.tick();
  w.fail(true);
  assert.equal((await readSource(w.app, w.source.id)).status, "unreadable");
  assert.equal(getSource(w.app, w.source.id).metricState, undefined);
  w.fail(false); w.tick(5);
  await readSource(w.app, w.source.id);
  assert.equal(listWork(w.app).length, 0);
  await configureSsh(w.app, w.source.id, { metrics: { ...config, enabled: false } }, w.owner.id);
  w.calls.length = 0; w.tick();
  assert.equal((await readSource(w.app, w.source.id)).status, "ok");
  assert.equal(w.calls.length, 1);
  const viewer = addPerson(w.app, { name: "viewer", role: "viewer" }, "test");
  await assert.rejects(configureSsh(w.app, w.source.id, { metrics: config }, viewer.id), /owner/);
});

test("ORB-346 10-second heartbeat with 30-second daemon ticks alerts once after ten minutes at 99%", async () => {
  const w = await world({ heartbeatSec: 10, cpuPercent: 99 });
  w.app.env.ORBIT_TICK_SEC = "30";
  await configureSsh(w.app, w.source.id, { metrics: { ...config, durationMinutes: 10 } }, w.owner.id);
  for (let tick = 0; tick <= 20; tick++) {
    await observeTick(w.app);
    if (tick < 20) assert.equal(listWork(w.app).length, 0);
    if (tick < 20) w.tick(0.5);
  }
  const [item] = listWork(w.app);
  assert.ok(item);
  assert.equal(listWork(w.app).length, 1);
  assert.equal(incidentFor(w.app, item.id)!.count, 1);
  assert.equal(getSource(w.app, w.source.id).metricState!.last.cpu, 99);
  assert.equal(listNotifications(w.app).filter(n => n.kind === "observe.incident").length, 1);
  w.tick(1.5);
  await observeTick(w.app);
  assert.equal(incidentFor(w.app, item.id)!.count, 1, "a gap over two daemon ticks resets continuity");
});

test("ORB-346 configured daemon cadence also bounds metric continuity", async () => {
  const w = await world({ heartbeatSec: 10 });
  w.app.env.ORBIT_TICK_SEC = "90";
  await configureSsh(w.app, w.source.id, { metrics: { ...config, durationMinutes: 1 } }, w.owner.id);
  await observeTick(w.app);
  w.tick(1.5);
  await observeTick(w.app);
  assert.equal(listWork(w.app).length, 1);
});

test("ORB-346 ESTOP between scheduled reads breaks continuity before the next read is due", async () => {
  const w = await world();
  const firstAt = w.app.now().toISOString();
  for (let minute = 0; minute <= 4; minute++) {
    await observeTick(w.app);
    if (minute < 4) w.tick();
  }
  assert.equal(getSource(w.app, w.source.id).metricState!.aboveSince.cpu, firstAt);
  const calls = w.calls.length;
  const runs = listRuns(w.app).length;
  w.tick(1 / 6);
  setEstop(w.app, { on: true, by: "test" });
  await observeTick(w.app);
  assert.equal(getSource(w.app, w.source.id).metricState, undefined);
  w.tick(2 / 3);
  await observeTick(w.app);
  assert.equal(w.calls.length, calls);
  assert.equal(listRuns(w.app).length, runs, "not-due ESTOP ticks start no remote read or run");
  setEstop(w.app, { on: false, by: "test" });
  w.tick(1 / 6);
  await observeTick(w.app);
  assert.equal(listWork(w.app).length, 0);
  assert.equal(getSource(w.app, w.source.id).metricState!.aboveSince.cpu, w.app.now().toISOString());
});

test("ORB-346 ESTOP reset preserves a later source edited while an earlier source is reading", async () => {
  const w = await world();
  w.tick();
  const later = await addSource(w.app, { projectId: w.project.id, name: "later", agentId: w.agent.id, connection: w.source.connection }, w.owner.id);
  later.hostKey = w.source.hostKey;
  later.lastAttemptAt = w.app.now().toISOString();
  later.metricState = { last: { cpu: 95, memory: 50, disk: 20, at: later.lastAttemptAt }, aboveSince: { cpu: "2026-11-18T00:00:00.000Z" } };
  saveSource(w.app, later);
  let enter!: () => void; let release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const wait = new Promise<void>(resolve => { release = resolve; });
  let calls = 0; let callsAtStop = 0;
  injectTool(w.app, async () => {
    calls++; enter(); await wait;
    return { started: true, exitCode: 0, stdout: "INFO fine\n", stderr: "", bytes: Buffer.from("INFO fine\n"), timedOut: false, truncated: false };
  });
  const reading = observeTick(w.app);
  let expected;
  try {
    await entered;
    expected = await configureSsh(w.app, later.id, { metrics: { ...config, enabled: false, cpuPercent: 85, durationMinutes: 7 },
      target: { alias: "edited-host" }, log: { kind: "tail", path: "/logs/edited", lines: 25 } }, w.owner.id);
    callsAtStop = calls;
    setEstop(w.app, { on: true, by: "test" });
  } finally { release(); }
  await reading;
  const saved = getSource(w.app, later.id);
  assert.deepEqual(saved.metrics, expected!.metrics);
  assert.deepEqual(saved.connection, expected!.connection);
  assert.deepEqual(saved.cursor, expected!.cursor);
  assert.equal(saved.hostKey, null);
  assert.equal(saved.metricState, undefined);
  assert.ok(callsAtStop >= 1 && callsAtStop <= 4, "only first-wave commands can start before ESTOP");
  assert.equal(calls, callsAtStop, "no additional commands start after ESTOP");
});

test("ORB-346 metric completion preserves source metadata changed during numeric reads", async () => {
  const w = await world();
  const pendingHost = { key: "ssh-ed25519 AAAApending", fingerprint: "pending-during-read" };
  let markPendingSaved!: () => void;
  const pendingSaved = new Promise<void>(resolve => { markPendingSaved = resolve; });
  let cpuReads = 0;
  injectTool(w.app, async (_tool, args) => {
    const command = args.at(-1)!;
    if (command.includes("'tail'")) await pendingSaved;
    let stdout = "";
    if (command.includes("/proc/stat")) {
      if (cpuReads === 0) {
        const latest = getSource(w.app, w.source.id);
        latest.pendingHost = pendingHost;
        saveSource(w.app, latest);
        markPendingSaved();
      }
      stdout = stat(++cpuReads * 95, cpuReads * 5);
    }
    if (command.includes("/proc/meminfo")) stdout = "MemTotal: 1000 kB\nMemAvailable: 500 kB\n";
    if (command.includes("'df'")) stdout = "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/test 100 20 80 20% /\n";
    return { started: true, exitCode: 0, stdout, stderr: "", bytes: Buffer.from(stdout), timedOut: false, truncated: false };
  });
  const result = await readSource(w.app, w.source.id);
  assert.equal(result.status, "ok");
  assert.deepEqual(getSource(w.app, w.source.id).pendingHost, pendingHost);
  assert.deepEqual(result.pendingHost, pendingHost);
  assert.equal(result.metricState!.last.cpu, 95);
});

test("ORB-346/ORB-373 metric command failure retains collected logs, cursor and affected issue IDs", async () => {
  const w = await world();
  await readSource(w.app, w.source.id);
  assert.ok(getSource(w.app, w.source.id).metricState);
  w.tick();
  const calls: string[] = [];
  injectTool(w.app, async (_tool, args) => {
    const command = args.at(-1)!; calls.push(command);
    if (command.includes("/proc/stat")) return toolResult("", 1, "private-metric-error");
    if (command.includes("/proc/meminfo")) return toolResult("MemTotal: 1000 kB\nMemAvailable: 500 kB\n");
    if (command.includes("'df'")) return toolResult("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/a 100 20 80 20% /\n");
    return toolResult("ERROR application unavailable\n");
  });
  const result = await readSource(w.app, w.source.id);
  assert.equal(result.status, "unreadable");
  assert.equal(result.lastReadAt, w.app.now().toISOString());
  assert.equal(result.metricState, undefined);
  assert.ok(result.cursor.seen.length);
  const [item] = listWork(w.app); assert.ok(item);
  assert.equal(incidentFor(w.app, item.id)!.count, 1);
  assert.equal(listNotifications(w.app).filter(n => n.kind === "observe.incident").length, 1);
  const failed = listRuns(w.app).find(r => r.status === "failed");
  assert.ok(failed);
  assert.deepEqual(failed.refs.issueIds, [item.id]);
  assert.equal(result.readResult, undefined);
  assert.match(failed.summary, /로그.*완료.*수치/);
  assert.match(failed.error!, /수치/);
  assert.deepEqual(calls.sort(), ["'cat' '/proc/meminfo'", "'cat' '/proc/stat'", "'df' '-P'", "'tail' '-n' '100' '--' '/logs/app'"].sort());
  assert.doesNotMatch(JSON.stringify([result, listRuns(w.app), listNotifications(w.app)]), /private-metric-error/);
});

function toolResult(stdout: string, exitCode = 0, stderr = ""): Awaited<ReturnType<Tool>> {
  return { started: true, exitCode, stdout, stderr, bytes: Buffer.from(stdout), timedOut: false, truncated: false };
}

test("OB1d RVX-1 retries only the SSH reads rejected by a server that admits one connection", async () => {
  const w = await world();
  let finishFirstWave!: () => void;
  const firstWave = new Promise<void>(resolve => { finishFirstWave = resolve; });
  const timeout = new AbortController();
  const initial = Promise.race([firstWave, setTimeout(8000, undefined, { signal: timeout.signal })]);
  const calls: { command: string; cwd: string; start: number; finish: number; rejected: boolean; active: number }[] = [];
  let active = 0;
  let cpu = 0;
  injectTool(w.app, async (_cli, args, { cwd }) => {
    const command = args.at(-1)!;
    const call = { command, cwd, start: performance.now(), finish: 0, rejected: active > 0, active: ++active };
    calls.push(call);
    if (calls.length === 4) finishFirstWave();
    // Keep the first connection authenticating while the other initial connections arrive.
    if (calls.length <= 4) await initial;
    else {
      assert.ok(calls.slice(0, -1).every(c => !existsSync(c.cwd)), "each prior connection has cleaned up before a serial read");
      await setTimeout(500);
    }
    active--;
    call.finish = performance.now();
    if (call.rejected) return toolResult("", 255, "kex_exchange_identification: read: Connection reset");
    if (command.includes("/proc/stat")) return toolResult(stat(++cpu * 95, cpu * 5));
    if (command.includes("/proc/meminfo")) return toolResult("MemTotal: 1000 kB\nMemAvailable: 500 kB\n");
    if (command.includes("'df'")) return toolResult("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/a 100 20 80 20% /\n");
    return toolResult("ERROR application unavailable\n");
  });
  try {
    const result = await readSource(w.app, w.source.id);
    assert.equal(result.status, "ok");
    assert.deepEqual(result.metricState?.last, { cpu: 95, memory: 50, disk: 20, at: w.app.now().toISOString() });
    const [issue] = listWork(w.app);
    assert.ok(issue);
    assert.equal(listWork(w.app).length, 1);
    assert.equal(incidentFor(w.app, issue.id)!.count, 1);
    assert.deepEqual(result.readResult?.issueIds, [issue.id]);
    assert.equal(result.readResult?.created, 1);
    assert.deepEqual(listRuns(w.app).map(r => r.status), ["succeeded"]);

    const rejected = calls.slice(0, 4).filter(c => c.rejected);
    assert.equal(rejected.length, 3);
    assert.equal(calls.length, 8);
    assert.deepEqual(calls.slice(4, 7).map(c => c.command).sort(), rejected.map(c => c.command).sort());
    assert.ok(calls.slice(4).every(c => c.active === 1 && c.start >= Math.max(...calls.slice(0, 4).map(c => c.finish))));
    const [first, second] = calls.filter(c => c.command.includes("/proc/stat") && !c.rejected);
    assert.ok(first && second);
    assert.ok(second.start - first.finish >= 1000, "wait after the successful first CPU sample, including a retry");
  } finally { timeout.abort(); }
});

test("OB1d RVX-1 does not retry classified SSH failures and bounds unknown failures to one retry", async () => {
  for (const [diagnostic, exitCode, attempts] of [
    ["Host key verification failed.", 255, 1],
    ["operator@example.internal: Permission denied (publickey).", 255, 1],
    ["ssh: Could not resolve hostname example.internal: Name or service not known", 255, 1],
    ["ssh: connect to host example.internal port 22: Connection refused", 255, 1],
    ["ssh: connect to host example.internal port 22: Connection timed out", 255, 1],
    ["Connection closed by example.internal port 22", 1, 1],
    ["Connection closed by example.internal port 22", 255, 2],
  ] as const) {
    const w = await world();
    let cpuCalls = 0;
    injectTool(w.app, async (_cli, args) => {
      if (args.at(-1)!.includes("/proc/stat")) {
        cpuCalls++;
        return toolResult("", exitCode, diagnostic);
      }
      return toolResult("");
    });
    const result = await readSource(w.app, w.source.id);
    assert.equal(result.status, "unreadable");
    assert.equal(result.readResult, undefined);
    assert.equal(result.metricState, undefined);
    assert.equal(cpuCalls, attempts, diagnostic);
  }
});

test("OB1d RVX-1 checks ESTOP before launching a serial retry", async () => {
  const w = await world();
  let finishFirstWave!: () => void;
  const firstWave = new Promise<void>(resolve => { finishFirstWave = resolve; });
  const timeout = new AbortController();
  const initial = Promise.race([firstWave, setTimeout(8000, undefined, { signal: timeout.signal })]);
  let calls = 0;
  injectTool(w.app, async (_cli, args) => {
    if (++calls === 4) {
      setEstop(w.app, { on: true, by: "test" });
      finishFirstWave();
    }
    await initial;
    return args.at(-1)!.includes("/proc/stat") ? toolResult("", 255, "kex_exchange_identification: read: Connection reset") : toolResult("");
  });
  try {
    const result = await readSource(w.app, w.source.id);
    assert.equal(calls, 4, "the retry may prepare locally but must not invoke SSH");
    assert.equal(result.status, "stopped");
    assert.equal(result.readResult, undefined);
    assert.equal(sourceReading(w.app, w.source.id), false);
  } finally { timeout.abort(); }
});

test("OB1d RVX-2 a classified metric SSH failure reaches source, run and notification while retaining logs", async () => {
  for (const [diagnostic, message, next, invalidMemory] of [
    ["Host key verification failed.", /서버 지문이 확인한 값과 달라요.*지문을 다시 받아 대조/, "host-changed", false],
    ["operator@example.internal: Permission denied (publickey).", /서버가 이 인증을 받지 않았어요.*공개 열쇠/, "connection", true],
  ] as const) {
    const w = await world();
    const healthy = await readSource(w.app, w.source.id);
    assert.ok(healthy.metricState);
    w.tick();

    let cpuCalls = 0;
    injectTool(w.app, async (_cli, args) => {
      const command = args.at(-1)!;
      if (command.includes("/proc/stat")) return ++cpuCalls === 1
        ? toolResult(stat(95, 5)) : toolResult("", 255, `${diagnostic}\nprivate-stderr-fixture`);
      if (command.includes("/proc/meminfo")) return toolResult(invalidMemory ? "unparseable" : "MemTotal: 1000 kB\nMemAvailable: 500 kB\n");
      if (command.includes("'df'")) return toolResult("Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/a 100 20 80 20% /\n");
      return toolResult("ERROR application unavailable\n");
    });

    const result = await readSource(w.app, w.source.id);
    assert.equal(cpuCalls, 2);
    assert.equal(result.status, "unreadable");
    assert.equal(result.problemNext, next);
    assert.match(result.problem ?? "", message);
    assert.equal(result.readResult, undefined);
    assert.equal(result.metricState, undefined);
    assert.deepEqual(result.hostKey, w.source.hostKey);
    assert.equal(result.lastReadAt, w.app.now().toISOString());
    assert.equal(result.cursor.seen.length, 1);
    const [issue] = listWork(w.app);
    assert.ok(issue);
    const failed = listRuns(w.app).find(r => r.status === "failed");
    assert.equal(failed?.error, result.problem);
    assert.match(failed?.summary ?? "", /로그 읽기 완료/);
    assert.deepEqual(failed?.refs.issueIds, [issue.id]);
    const alerts = listNotifications(w.app).filter(n => n.kind === "observe.unreadable");
    assert.equal(alerts.length, 1);
    assert.match(alerts[0]!.body, message);
    assert.equal(alerts[0]!.ref, "#/observe");
    assert.doesNotMatch(JSON.stringify([result.problem, failed, alerts]), /private-stderr-fixture|example\.internal|operator/);
  }
});

test("ORB-420 overlaps four SSH commands, then samples CPU again one second after the first", async (t) => {
  const w = await world();
  // Make serial SSH delay dominate the real Windows private-directory setup cost.
  const delayMs = 2000;
  const calls: { command: string; cwd: string; start: number; finish: number }[] = [];
  let cpu = 0;
  injectTool(w.app, async (_cli, args, { cwd }) => {
    const command = args.at(-1)!;
    const call = { command, cwd, start: performance.now(), finish: 0 };
    calls.push(call);
    assert.equal(readFileSync(join(cwd, "known_hosts"), "utf8"), `orbit-${w.source.id} ${w.source.hostKey!.key}\n`);
    assert.ok(args.includes(`UserKnownHostsFile=${join(cwd, "known_hosts")}`));
    const stdout = command.includes("/proc/stat") ? stat(++cpu * 95, cpu * 5)
      : command.includes("/proc/meminfo") ? "MemTotal: 1000 kB\nMemAvailable: 500 kB\n"
      : command.includes("'df'") ? "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/a 100 20 80 20% /\n"
      : "";
    await setTimeout(delayMs);
    assert.ok(existsSync(join(cwd, "known_hosts")), "another connection must not delete this pin");
    call.finish = performance.now();
    return toolResult(stdout);
  });
  const start = performance.now();
  const result = await readSource(w.app, w.source.id);
  const elapsed = performance.now() - start;
  t.diagnostic(`elapsed ${Math.round(elapsed)} ms, sequential SSH delay alone ${5 * delayMs + 1000} ms`);
  assert.equal(result.status, "ok");
  assert.equal(calls.length, 5);
  assert.match(listRuns(w.app)[0]!.summary ?? "", /CPU 95%.*메모리 50%.*디스크 20%/);
  const [first, second] = calls.filter(c => c.command === "'cat' '/proc/stat'");
  assert.ok(first && second);
  assert.deepEqual(calls.slice(0, 4).map(c => c.command).sort(),
    ["'cat' '/proc/meminfo'", "'cat' '/proc/stat'", "'df' '-P'", "'tail' '-n' '100' '--' '/logs/app'"].sort());
  assert.ok(second.start - first.finish >= 1000, "the local wait starts after the first sample");
  assert.ok(elapsed < 5 * delayMs + 1000, "the whole read beats the serial SSH delays");
  assert.equal(new Set(calls.map(c => c.cwd)).size, 5);
  assert.ok(calls.every(c => !existsSync(c.cwd)), "all SSH temporary directories are cleaned up");
});

test("ORB-420 log failure keeps the read leased until in-flight metrics clean up, with ESTOP blocking the next SSH", async () => {
  const w = await world();
  const calls: { command: string; cwd: string }[] = [];
  let entered!: () => void; let release!: () => void;
  const firstWave = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const timeout = new AbortController();
  injectTool(w.app, async (_cli, args, { cwd }) => {
    const command = args.at(-1)!;
    calls.push({ command, cwd });
    if (calls.length === 4) entered();
    if (command.includes("'tail'")) {
      await firstWave;
      return toolResult("", 1);
    }
    if (command.includes("/proc/stat")) return toolResult(stat(95, 5));
    await held;
    return toolResult("");
  });
  const reading = readSource(w.app, w.source.id);
  try {
    // Release the fixture even against a serial implementation so the test has a bounded red run.
    await Promise.race([firstWave, setTimeout(8000, undefined, { signal: timeout.signal })]);
    assert.equal(calls.length, 4, "logs and the first three metrics start independently");
    setEstop(w.app, { on: true, by: "test" });
    await setTimeout(1100);
    const [active] = listRuns(w.app);
    assert.equal(active?.status, "running", "failure must still wait for the remaining SSH jobs");
    assert.equal(Date.parse(active!.leaseUntil!) - Date.parse(active!.startedAt), 600_000);
    assert.equal(sourceReading(w.app, w.source.id), true);
    assert.equal((await readSource(w.app, w.source.id)).readResult, undefined);
    assert.equal(listRuns(w.app).length, 1, "the busy source must not start a second run");
    assert.equal(calls.length, 4, "the second CPU command cannot start after ESTOP");
  } finally {
    timeout.abort();
    entered();
    release();
    await reading;
  }
  assert.equal(calls.length, 4, "ESTOP also blocks a CPU connection whose local setup finishes later");
  assert.ok(calls.every(c => !existsSync(c.cwd)), "failure waits for the remaining private directories");
  const result = await reading;
  assert.equal(result.status, "unreadable", "log failure keeps its original failure path");
  assert.equal(result.readResult, undefined);
  assert.equal(result.metricState, undefined);
  assert.equal(result.lastReadAt, null);
  assert.equal(sourceReading(w.app, w.source.id), false);
  assert.equal(listRuns(w.app)[0]!.status, "failed");
});

test("ORB-346 metric settings API keeps owner/CSRF checks, persists config and rejects busy changes", async () => {
  const w = await world();
  const ws = await serve(w.app);
  const session = await login(w.app, ws, w.owner.id);
  const path = `/api/observe/sources/${w.source.id}`;
  const body = { metrics: { ...config, cpuPercent: 80, durationMinutes: 2 } };
  const baseHeaders = { origin: ws.url, "content-type": "application/json" };
  const headers = { ...baseHeaders, cookie: session.cookie, "x-orbit-csrf": session.csrf };
  assert.equal((await call(ws.port, path, { method: "PATCH", headers: { ...baseHeaders, cookie: session.cookie }, body })).status, 403);
  const viewer = addPerson(w.app, { name: "reader", role: "viewer" }, "test");
  const view = await login(w.app, ws, viewer.id);
  assert.equal((await call(ws.port, path, { method: "PATCH", headers: { ...baseHeaders, cookie: view.cookie, "x-orbit-csrf": view.csrf }, body })).status, 403);
  assert.equal((await call(ws.port, path, { method: "PATCH", headers, body })).status, 200);
  assert.deepEqual(getSource(w.app, w.source.id).metrics, body.metrics);
  assert.equal((await call(ws.port, path, { method: "PATCH", headers, body: { metrics: { ...config, memoryPercent: -1 } } })).status, 400);
  const busy = startRun(w.app, { kind: "manual", agentId: w.agent.id, projectId: w.project.id, refs: { observe: true, sourceId: w.source.id } });
  run(w.app.db, "UPDATE observe_sources SET busy_run = ? WHERE id = ?", busy.id, w.source.id);
  assert.equal((await call(ws.port, path, { method: "PATCH", headers, body })).status, 409);
  assert.deepEqual(getSource(w.app, w.source.id).metrics, body.metrics);
  assert.equal(w.calls.length, 0);
  const connection = { kind: "cloudwatch", region: "ap-northeast-2", group: "/fake/app", pattern: "", auth: { kind: "default" } };
  await assert.rejects(addSource(w.app, { projectId: w.project.id, name: "cloud", agentId: w.agent.id, connection, metrics: config }, w.owner.id));
});
