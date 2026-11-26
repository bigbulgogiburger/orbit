import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { all } from "../../src/core/db.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { createAgent } from "../../src/org/agents.ts";
import { listWork } from "../../src/org/work.ts";
import { addSource, incidentFor, injectTool, readSource, saveSource } from "../../src/observe/index.ts";
import { SOURCE_STATE, sourceState } from "../../ui/src/lib/observe.ts";
import { errorsIn, hash, logPrefix } from "../../src/observe/group.ts";
import { safeLog, type Tool } from "../../src/observe/transport.ts";
import { cleanup, memApp } from "../web/helpers.ts";

after(cleanup);
// runArgv retains stdout bytes but decoded stderr characters, with one truncation flag.
function toolPage(stdout: string, stderr: string, maxBytes: number) {
  const full = Buffer.from(stdout);
  const bytes = full.subarray(0, maxBytes);
  return { started: true, exitCode: 0, stdout: bytes.toString("utf8"), stderr: stderr.slice(0, maxBytes), bytes,
    timedOut: false, truncated: full.length > maxBytes || stderr.length > maxBytes };
}
test("ORB-357 mixed-stream cutoff never skips a capped stream or stalls behind a completed stream", () => {
  const since = "2026-11-18T00:00:00.000Z";
  const a = "2026-11-18T00:00:01Z ERROR first\n";
  const b = "2026-11-18T00:00:02Z ERROR second\n";
  const c = "2026-11-18T00:00:03Z ERROR third\n";
  assert.deepEqual(logPrefix([{ text: a + b + "partial", capped: true }, { text: c + "partial", capped: true }], "docker-logs", since),
    { text: a + b, since: "2026-11-18T00:00:02.000Z" });
  assert.deepEqual(logPrefix([{ text: a, capped: false }, { text: b + c + "partial", capped: true }], "docker-logs", since),
    { text: a + b + c, since: "2026-11-18T00:00:03.000Z" });
  assert.deepEqual(logPrefix([{ text: a + "incomplete", capped: false }, { text: b + "partial", capped: true }], "docker-logs", since),
    { text: a, since: "2026-11-18T00:00:01.000Z" });
  assert.throws(() => logPrefix([{ text: a, capped: true }], "docker-logs", "2026-11-18T00:00:01.000Z"), /나아가지/);
});

test("RG merged UTF-8 streams share one byte bound and only a complete line advances the cursor", () => {
  const since = "2026-11-18T00:00:00.000Z";
  const records = Array.from({ length: 1400 }, (_, i) => `${new Date(Date.parse(since) + i + 1).toISOString()} INFO ${"한".repeat(145)}\n`);
  const streams = [0, 1].map(side => ({ text: records.filter((_, i) => i % 2 === side).join(""), capped: false }));
  assert.ok(streams.every(s => Buffer.byteLength(s.text) < 512 * 1024));
  assert.ok(Buffer.byteLength(streams.map(s => s.text).join("")) > 512 * 1024);
  const prefix = logPrefix(streams, "docker-logs", since);
  assert.ok(Buffer.byteLength(prefix.text) <= 512 * 1024);
  const count = prefix.text.split("\n").length - 1;
  assert.ok(count > 0 && count < records.length);
  assert.equal(prefix.text, records.slice(0, count).join(""));
  assert.equal(prefix.since, records[count - 1]!.split(" ")[0]);
  assert.ok(Buffer.byteLength(prefix.text + records[count]!) > 512 * 1024);
  assert.throws(() => logPrefix([{ text: "한".repeat(200000) + "\n", capped: false }], "docker-logs", since), /나아가지/); // 한 줄이 한 페이지보다 크면 읽지 않고 HOLD
});
test("RH2 a malformed record past the page bound does not block the records before it", () => {
  const since = "2026-11-18T00:00:00.000Z";
  const micros = (i: number) => String((Date.parse(since) + i + 1) * 1000);
  const records = Array.from({ length: 1200 }, (_, i) => JSON.stringify({ __REALTIME_TIMESTAMP: micros(i), MESSAGE: `ERROR ${i} ${"x".repeat(480)}` }) + "\n");
  const bad = JSON.stringify({ __REALTIME_TIMESTAMP: micros(1200), MESSAGE: null }) + "\n";
  const text = records.join("") + bad;
  assert.ok(Buffer.byteLength(records.join("")) > 512 * 1024);
  const prefix = logPrefix([{ text, capped: false }], "journalctl", since);
  const count = prefix.text.split("\n").length - 1;
  assert.ok(count > 0 && count < records.length);
  assert.equal(prefix.text, records.slice(0, count).join(""));
  assert.equal(prefix.since, new Date(Date.parse(since) + count).toISOString());
  // Inside the page a malformed record still fails closed.
  assert.throws(() => logPrefix([{ text: records.slice(0, 3).join("") + bad, capped: false }], "journalctl", since), /MESSAGE/);
});
async function world(kind: "journalctl" | "docker-logs" | "tail") {
  const start = Date.now() - 120_000;
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "backlog" }, "test");
  const agent = createAgent(app, { name: "ops", role: "ops", projectId: project.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const log = kind === "journalctl" ? { kind, service: "app", since: new Date(start).toISOString() }
    : kind === "docker-logs" ? { kind, container: "app", since: new Date(start).toISOString() }
    : { kind, path: "/logs/app", lines: 1000 };
  const source = await addSource(app, { projectId: project.id, agentId: agent.id, name: "source",
    connection: { kind: "ssh", target: { alias: "fixture" }, log },
    metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 } }, owner.id);
  source.hostKey = { key: "ssh-ed25519 AAAAtest", fingerprint: "test" };
  source.cursor.since = new Date(start).toISOString(); saveSource(app, source);
  const injectLogTool = (tool: Tool) => injectTool(app, async (cli, args, options) =>
    kind === "journalctl" && args.at(-1) === "'systemctl' '--no-pager' 'status' '--' 'app.service'"
      ? toolPage("", "", options.maxBytes) : tool(cli, args, options));
  return { app, source, start, injectLogTool };
}

for (const kind of ["journalctl", "docker-logs"] as const) {
  test(`RF1 ${kind}: 10000 short lines catch up and every error is counted once`, async () => {
    const w = await world(kind);
    const records = Array.from({ length: 10000 }, (_, i) => {
      const at = w.start + i;
      const error = Math.floor(i / 311);
      const message = i % 311 === 0 ? `ERROR short failure ${String.fromCharCode(65 + Math.floor(error / 26), 65 + error % 26)}` : "i";
      return { at, line: kind === "journalctl" ? JSON.stringify({ MESSAGE: message, __REALTIME_TIMESTAMP: String(at * 1000) })
        : `${new Date(at).toISOString()} ${message}` };
    });
    let reads = 0;
    w.injectLogTool(async (_cli, args, o) => {
      reads++;
      const stamp = /'--since' '([^']+)'/.exec(args.at(-1)!)![1]!;
      const since = Date.parse(stamp.replace(" UTC", "Z").replace(" ", "T"));
      const bytes = Buffer.from(records.filter(r => r.at >= since).map(r => r.line).join("\n") + "\n");
      const page = bytes.subarray(0, o.maxBytes);
      return { started: true, exitCode: 0, stdout: page.toString(), stderr: "", bytes: page, timedOut: false, truncated: bytes.length > page.length };
    });
    let result = await readSource(w.app, w.source.id);
    assert.equal(result.status, "ok", result.problem ?? "");
    assert.equal(result.catchingUp, true);
    let cursor = result.cursor.since;
    while (result.catchingUp && reads < 10) {
      result = await readSource(w.app, w.source.id);
      assert.equal(result.status, "ok", result.problem ?? "");
      assert.ok(Date.parse(result.cursor.since) > Date.parse(cursor));
      cursor = result.cursor.since;
    }
    assert.equal(result.catchingUp, false);
    assert.ok(reads > 1 && reads < 10, `reads=${reads}`);
    const count = () => listWork(w.app).reduce((sum, item) => sum + incidentFor(w.app, item.id)!.count, 0);
    assert.equal(count(), records.filter((_, i) => i % 311 === 0).length);
    assert.equal(listWork(w.app).length, records.filter((_, i) => i % 311 === 0).length);
    assert.ok(listWork(w.app).every(item => incidentFor(w.app, item.id)!.count === 1));
    await readSource(w.app, w.source.id);
    assert.equal(count(), records.filter((_, i) => i % 311 === 0).length);
    assert.ok(listWork(w.app).every(item => incidentFor(w.app, item.id)!.count === 1));
  });

  test(`ORB-357 ${kind}: 1.5MB backlog catches up across bounded reads and counts boundary errors once`, async () => {
    const w = await world(kind);
    const records = Array.from({ length: 2600 }, (_, i) => {
      const at = w.start + Math.floor(i / 5) * 100; // shared timestamps cross page boundaries
      const message = `${i % 71 === 0 ? "ERROR" : "INFO"} request ${i} ${"x".repeat(550)}`;
      return { at, line: kind === "journalctl" ? JSON.stringify({ MESSAGE: message, __REALTIME_TIMESTAMP: String(at * 1000 + i % 5) })
        : `${new Date(at).toISOString()} ${message}` };
    });
    assert.ok(Buffer.byteLength(records.map(r => r.line).join("\n")) > 1_500_000);
    let reads = 0;
    w.injectLogTool(async (_cli, args, o) => {
      reads++;
      const command = args.at(-1)!;
      const stamp = /'--since' '([^']+)'/.exec(command)![1]!;
      const since = Date.parse(stamp.replace(" UTC", "Z").replace(" ", "T"));
      const bytes = Buffer.from(records.filter(r => r.at >= since).map(r => r.line).join("\n") + "\n");
      const page = bytes.subarray(0, o.maxBytes);
      return { started: true, exitCode: 0, stdout: page.toString(), stderr: "", bytes: page, timedOut: false, truncated: bytes.length > page.length };
    });
    let result = await readSource(w.app, w.source.id);
    assert.equal(result.status, "ok");
    assert.equal(SOURCE_STATE[sourceState(result)]?.text, "밀린 로그 따라잡는 중");
    while ((result as typeof result & { catchingUp?: boolean }).catchingUp && reads < 20) result = await readSource(w.app, w.source.id);
    assert.equal(result.status, "ok");
    assert.ok(reads > 5 && reads < 20, `reads=${reads}`);
    const expected = records.filter((_, i) => i % 71 === 0).length;
    const count = () => listWork(w.app).reduce((sum, item) => sum + incidentFor(w.app, item.id)!.count, 0);
    assert.equal(count(), expected);
    await readSource(w.app, w.source.id);
    assert.equal(count(), expected);
  });
}

test("RF1 parsing accepts many short lines but enforces the UTF-8 byte bound", async () => {
  const w = await world("docker-logs");
  const raw = "2026-11-18T00:00:00Z i\n".repeat(10000) + "2026-11-18T00:00:01Z ERROR final\n";
  assert.equal((await errorsIn(raw, w.source)).length, 1);
  const multiByte = ("한".repeat(2000) + "\n").repeat(100);
  assert.ok(multiByte.length < 256 * 1024);
  assert.ok(Buffer.byteLength(multiByte) > 512 * 1024);
  await assert.rejects(errorsIn(multiByte, w.source), /바이트 상한/);
});

for (const stream of ["stdout", "stderr"] as const) {
  test(`RG Docker ${stream}: UTF-8 backlog catches up with runArgv stream caps`, async () => {
    const w = await world("docker-logs");
    const records = Array.from({ length: 1400 }, (_, i) => ({
      at: w.start + i + 1,
      line: `${new Date(w.start + i + 1).toISOString()} ${i % 71 === 0 ? "ERROR" : "INFO"} request ${i} ${"한".repeat(130)}`,
    }));
    const raw = records.map(r => r.line).join("\n") + "\n";
    assert.ok(raw.length < 256 * 1024);
    assert.ok(Buffer.byteLength(raw) > 512 * 1024);
    let reads = 0;
    injectTool(w.app, async (_cli, args, o) => {
      reads++;
      const since = Date.parse(/'--since' '([^']+)'/.exec(args.at(-1)!)![1]!);
      const page = records.filter(r => r.at >= since).map(r => r.line).join("\n") + "\n";
      return toolPage(stream === "stdout" ? page : "", stream === "stderr" ? page : "", o.maxBytes);
    });
    let result = await readSource(w.app, w.source.id);
    assert.equal(result.status, "ok", result.problem ?? "");
    assert.equal(result.catchingUp, true);
    assert.ok(Date.parse(result.cursor.since) > w.start);
    assert.ok(Date.parse(result.cursor.since) < records.at(-1)!.at, "바이트 상한 뒤의 줄을 건너뛰지 않는다");
    while (result.catchingUp && reads < 10) {
      const since = result.cursor.since;
      result = await readSource(w.app, w.source.id);
      assert.equal(result.status, "ok", result.problem ?? "");
      assert.ok(Date.parse(result.cursor.since) > Date.parse(since));
    }
    assert.equal(result.catchingUp, false);
    assert.ok(reads > 1 && reads < 10);
    const expected = records.filter((_, i) => i % 71 === 0).length;
    const count = () => listWork(w.app).reduce((sum, work) => sum + incidentFor(w.app, work.id)!.count, 0);
    assert.equal(count(), expected);
    await readSource(w.app, w.source.id);
    assert.equal(count(), expected);
  });
}

for (const [masked, length] of [[false, 1400], [true, 1400], [true, 1180]] as const) test(`RH Docker short stdout and ${length === 1400 ? "600KB" : "bounded"} stderr catch up${masked ? " after masking grows the page" : ""}`, async () => {
  const w = await world("docker-logs");
  const stdout = `${new Date(w.start + 1).toISOString()} INFO ${"x".repeat(17)}\n`;
  assert.equal(Buffer.byteLength(stdout), 48);
  const records = Array.from({ length }, (_, i) => ({
    at: w.start + i + 2,
    line: `${new Date(w.start + i + 2).toISOString()} ${i % 71 === 0 ? "ERROR" : "INFO"} request ${i} ${"한".repeat(130)}${masked ? " token=x" : ""}\n`,
  }));
  const stderr = records.map(r => r.line).join("");
  const capped = Buffer.byteLength(stdout + stderr) > 512 * 1024;
  assert.equal(capped, length === 1400);
  if (capped) assert.ok(Buffer.byteLength(stderr) > 600_000);
  assert.ok(stderr.length < 256 * 1024);
  const first = toolPage(stdout, stderr, 256 * 1024);
  assert.equal(first.truncated, false, "stderr characters fit the executor cap");
  if (masked) {
    const prefix = logPrefix([{ text: stdout, capped: false }, { text: stderr, capped: false }], "docker-logs", w.source.cursor.since);
    assert.ok(Buffer.byteLength(prefix.text) <= 512 * 1024);
    assert.ok(Buffer.byteLength(safeLog(prefix.text, [])) > 512 * 1024);
  }
  let reads = 0;
  injectTool(w.app, async (_cli, args, o) => {
    reads++;
    const since = Date.parse(/'--since' '([^']+)'/.exec(args.at(-1)!)![1]!);
    return toolPage(since <= w.start + 1 ? stdout : "", records.filter(r => r.at >= since).map(r => r.line).join(""), o.maxBytes);
  });
  let result = await readSource(w.app, w.source.id);
  assert.equal(result.status, "ok", result.problem ?? "");
  assert.equal(Boolean(result.catchingUp), capped);
  assert.ok(Date.parse(result.cursor.since) > w.start + 1);
  if (capped) assert.ok(Date.parse(result.cursor.since) < records.at(-1)!.at);
  while (result.catchingUp && reads < 10) {
    const since = result.cursor.since;
    result = await readSource(w.app, w.source.id);
    assert.equal(result.status, "ok", result.problem ?? "");
    assert.ok(Date.parse(result.cursor.since) > Date.parse(since));
  }
  assert.equal(result.catchingUp, false);
  assert.ok(reads >= (capped ? 2 : 1) && reads < 10);
  const expected = records.filter((_, i) => i % 71 === 0).length;
  const count = () => listWork(w.app).reduce((sum, work) => sum + incidentFor(w.app, work.id)!.count, 0);
  assert.equal(count(), expected);
  await readSource(w.app, w.source.id);
  assert.equal(count(), expected);
  if (masked) {
    for (const table of ["work_items", "observe_incidents", "observe_sources", "runs", "audit", "events"]) {
      assert.doesNotMatch(JSON.stringify(all(w.app.db, `SELECT * FROM ${table}`)), /token=x/, table);
    }
    assert.ok(listWork(w.app).every(work => incidentFor(w.app, work.id)!.snippet.length <= 8000));
  }
});

test("ORB-357 a truncated final error line is not processed or used as the cursor", async () => {
  const w = await world("journalctl");
  const at = w.start + 1000;
  const line = JSON.stringify({ MESSAGE: "INFO complete", __REALTIME_TIMESTAMP: String(at * 1000) });
  const stdout = line + '\n{"MESSAGE":"ERROR unfinished';
  w.injectLogTool(async () => ({ started: true, exitCode: 0, stdout, stderr: "", bytes: Buffer.from(stdout), timedOut: false, truncated: true }));
  const result = await readSource(w.app, w.source.id);
  assert.equal(result.status, "ok");
  assert.equal(result.cursor.since, new Date(at).toISOString());
  assert.equal(listWork(w.app).length, 0);
});

test("ORB-357 completing a stack on the next page does not count its boundary error twice", async () => {
  const w = await world("journalctl");
  const line = JSON.stringify({ MESSAGE: "ERROR boundary failure", __REALTIME_TIMESTAMP: String((w.start + 1000) * 1000) });
  const frame = JSON.stringify({ MESSAGE: " at service.js:10", __REALTIME_TIMESTAMP: String((w.start + 2000) * 1000) });
  let reads = 0;
  w.injectLogTool(async () => {
    const truncated = ++reads === 1;
    const stdout = line + "\n" + (truncated ? frame.slice(0, 20) : frame + "\n");
    return { started: true, exitCode: 0, stdout, stderr: "", bytes: Buffer.from(stdout), timedOut: false, truncated };
  });
  assert.equal((await readSource(w.app, w.source.id)).status, "ok");
  assert.equal((await readSource(w.app, w.source.id)).status, "ok");
  assert.equal(listWork(w.app).reduce((sum, work) => sum + incidentFor(w.app, work.id)!.count, 0), 1);
});

test("ORB-357 existing seen/seenTimes identities remain effective after the cursor identity upgrade", async () => {
  const w = await world("docker-logs");
  const at = new Date(w.start + 1000).toISOString();
  const stdout = `${at} ERROR previously counted\n`;
  const piece = (await errorsIn(stdout, w.source))[0]!;
  const legacy = hash(`${piece.eventKey}:1`);
  w.source.cursor.seen = [legacy];
  w.source.cursor.seenTimes = { [legacy]: Date.parse(at) };
  saveSource(w.app, w.source);
  injectTool(w.app, async () => ({ started: true, exitCode: 0, stdout, stderr: "", bytes: Buffer.from(stdout), timedOut: false, truncated: false }));
  assert.equal((await readSource(w.app, w.source.id)).status, "ok");
  assert.equal(listWork(w.app).length, 0);
});

test("ORB-357 Docker stdout and stderr catch up together without losing or duplicating errors", async () => {
  const w = await world("docker-logs");
  let reads = 0;
  const streams = [0, 1].map(stream => Array.from({ length: 1400 }, (_, i) => ({
    at: w.start + i * 10 + stream,
    line: `${new Date(w.start + i * 10 + stream).toISOString()} ${i % 71 === 0 ? "ERROR" : "INFO"} stream ${stream} entry ${i} ${"x".repeat(560)}`,
  })));
  injectTool(w.app, async (_cli, args, o) => {
    reads++;
    const since = Date.parse(/'--since' '([^']+)'/.exec(args.at(-1)!)![1]!);
    const full = streams.map(stream => Buffer.from(stream.filter(r => r.at >= since).map(r => r.line).join("\n") + "\n"));
    return toolPage(full[0]!.toString(), full[1]!.toString(), o.maxBytes);
  });
  let result = await readSource(w.app, w.source.id);
  assert.equal(result.status, "ok");
  while (result.catchingUp && reads < 20) result = await readSource(w.app, w.source.id);
  assert.equal(result.status, "ok");
  assert.ok(reads > 3 && reads < 20);
  const expected = streams.reduce((sum, stream) => sum + stream.filter((_, i) => i % 71 === 0).length, 0);
  assert.equal(listWork(w.app).reduce((sum, work) => sum + incidentFor(w.app, work.id)!.count, 0), expected);
});

for (const [name, kind, stdout, extra] of [
  ["no line boundary", "journalctl", "ERROR unfinished", {}],
  ["malformed complete record", "journalctl", "{broken}\nrest", {}],
  ["missing timestamp", "journalctl", '{"MESSAGE":"ERROR invalid"}\nrest', {}],
  ["out of order", "docker-logs", "2099-01-01T00:00:01Z INFO first\n2099-01-01T00:00:00Z ERROR second\nrest", {}],
  ["tail has no resume position", "tail", "INFO complete\nrest", {}],
  ["unknown exit", "journalctl", "{}\nrest", { exitCode: "unknown" }],
  ["timeout", "journalctl", "{}\nrest", { timedOut: true }],
  ["unconfirmed end", "journalctl", "{}\nrest", { note: "fixture" }],
] as const) test(`ORB-357 ${name} stays HOLD with unchanged cursor`, async () => {
  const w = await world(kind);
  w.injectLogTool(async () => ({ started: true, exitCode: 0, stdout, stderr: "", bytes: Buffer.from(stdout), timedOut: false, truncated: true, ...extra }));
  const result = await readSource(w.app, w.source.id);
  assert.equal(result.status, "unreadable");
  assert.deepEqual(result.cursor, w.source.cursor);
  assert.equal(listWork(w.app).length, 0);
});
