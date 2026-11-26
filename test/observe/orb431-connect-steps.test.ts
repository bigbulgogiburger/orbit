import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import dns from "node:dns/promises";
import { once } from "node:events";
import { chmod, readFile, writeFile, unlink } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createBudget } from "../../src/budget/budget.ts";
import { listAudit } from "../../src/core/audit.ts";
import { all } from "../../src/core/db.ts";
import { getLocation } from "../../src/exec/index.ts";
import { prepareSshPin } from "../../src/exec/ssh-pin.ts";
import { getSource, injectTool } from "../../src/observe/index.ts";
import { incidentFor, saveSource } from "../../src/observe/store.ts";
import { setEstop } from "../../src/heartbeat/index.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, addRepo, createProject, setMember } from "../../src/org/projects.ts";
import { getWork, transitionWork } from "../../src/org/work.ts";
import { git } from "../../src/runner/git.ts";
import { fakeBin } from "../exec/helpers.ts";
import { cleanupAll, commit, initRepo, tmp } from "../runner/helpers.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);
after(cleanupAll);
const key = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const changedKey = key.slice(0, -3) + "BAA";
const fingerprint = "SHA256:" + createHash("sha256").update(Buffer.from(key, "base64")).digest("base64").replace(/=+$/, "");
const marker = "raw-fixture-reply password=private-fixture-value";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture(t: TestContext, host = "127.0.0.1", closed = false, pending = false) {
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const agent = createAgent(app, { name: "monitor", role: "ops", projectId: project.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const tcp = createServer(socket => socket.end());
  tcp.listen(0, "127.0.0.1");
  await once(tcp, "listening");
  const { port } = tcp.address() as { port: number };
  if (closed) await new Promise<void>(resolve => tcp.close(() => resolve()));
  else t.after(() => new Promise<void>(resolve => tcp.close(() => resolve())));
  const keyPath = join(app.home, "probe.pem");
  await writeFile(keyPath, "-----BEGIN OPENSSH PRIVATE KEY-----\nZml4dHVyZQ==\n-----END OPENSSH PRIVATE KEY-----\n");
  const ws = await serve(app);
  const as = async (person: { id: string }) => client(ws, await login(app, ws, person.id));
  const api = await as(owner);
  const saved = await api.post("/api/observe/sources", { projectId: project.id, agentId: agent.id, name: "server",
    ...(pending ? { setupPending: true, metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 } } : {}), connection: {
    kind: "ssh", target: { host, user: "operator", port, auth: { kind: "key-file", path: keyPath, passphrase: false } }, log: { kind: "tail", path: "/var/log/app", lines: 5 },
  } });
  assert.equal(saved.status, 200, saved.text);
  const id = (saved.json as { id: string }).id;
  const path = `/api/observe/sources/${id}`;
  const calls: string[] = [];
  const state = { key, reject: "", beforeScan: async () => {} };
  injectTool(app, async (cli, args, opts) => {
    const stage = cli === "ssh-keyscan" ? "hostkey" : args.at(-1) === "'true'" ? "auth" : "read";
    assert.ok(opts.timeoutSec <= (stage === "hostkey" ? 30 : 20));
    calls.push(stage);
    if (stage === "hostkey") await state.beforeScan();
    const stdout = stage === "hostkey" ? `# ${marker}\nfixture ssh-ed25519 ${state.key}\n` : marker;
    const stderr = state.reject === "auth" ? `operator@fixture: Permission denied (publickey).\n${marker}` : marker;
    return { started: true, exitCode: state.reject === stage ? stage === "auth" ? 255 : 1 : 0, stdout, stderr, timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
  });
  const confirm = async () => {
    for (const r of [await api.post(path + "/scan-host"), await api.post(path + "/confirm-host", { fingerprint })]) {
      assert.equal(r.status, 200, r.text);
      assert.ok(!r.text.includes(key) && !r.text.includes(marker));
    }
    calls.length = 0;
  };
  return { app, owner, project, port, path, id, keyPath, api, as, calls, state, confirm };
}

test("S4 unfinished sources survive reload without regular reads and finish only after a successful log test", async t => {
  const w = await fixture(t, undefined, false, true);
  await w.confirm();
  const status = async () => ((await w.api.get("/api/observe/sources")).json as {
    sources: { setupPending?: boolean; nextReadAt: string | null; lastReadAt: string | null }[];
  }).sources[0]!;
  assert.equal((await status()).setupPending, true);
  assert.equal((await status()).nextReadAt, null);
  assert.equal((await w.api.post(w.path + "/finish-setup")).status, 409);
  assert.equal((await w.api.post(w.path + "/connect", { read: true })).status, 409);
  assert.deepEqual(w.calls, []);
  assert.equal((await w.api.post(w.path + "/probe", { steps: true, read: true })).status, 200);
  assert.equal((await w.api.patch(w.path, { log: { kind: "tail", path: "/var/log/new", lines: 10 } })).status, 200);
  assert.equal((await w.api.post(w.path + "/finish-setup")).status, 409, "editing the log invalidates its trial");
  assert.equal((await w.api.post(w.path + "/probe", { steps: true, read: true })).status, 200);
  const complete = await w.api.post(w.path + "/finish-setup");
  assert.equal(complete.status, 200, complete.text);
  assert.equal((await status()).setupPending, undefined);
  assert.ok((await status()).lastReadAt);
  assert.ok((await status()).nextReadAt);
  const calls = w.calls.length;
  assert.equal((await w.api.post(w.path + "/finish-setup")).status, 200);
  assert.equal(w.calls.length, calls);

  const disposable = await fixture(t, undefined, false, true);
  assert.equal((await disposable.api.del(disposable.path)).status, 200);
  assert.equal(((await disposable.api.get("/api/observe/sources")).json as { sources: unknown[] }).sources.length, 0);
});

test("S4 fix5 pasted and manual confirmation run the same log trial and expose the later metric wait", async t => {
  for (const paste of [true, false]) {
    const w = await fixture(t, undefined, false, true);
    const probe = w.path + "/probe";
    const first = (await w.api.post(probe, { steps: true, read: false, ...(paste ? { expectedFingerprint: fingerprint } : {}) })).json as Reply;
    assert.equal(first.steps[2]?.reason, paste ? "ok" : "host-unconfirmed");
    if (!paste) {
      assert.deepEqual(w.calls, ["hostkey"]);
      assert.equal((await w.api.post(w.path + "/confirm-host", { fingerprint })).status, 200);
      assert.equal((await w.api.post(probe, { steps: true, read: false })).status, 200);
    }
    const metrics = { enabled: true, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 };
    assert.equal((await w.api.patch(w.path, { metrics })).status, 200);
    const trial = (await w.api.post(probe, { steps: true, read: true })).json as Reply;
    assert.equal(trial.steps[4]?.state, "ok");
    assert.equal(getSource(w.app, w.id).lastReadAt, null);

    const letDiskFinish = deferred();
    const logStarted = deferred();
    const letLogFinish = deferred();
    let cpu = 0;
    const commands: string[] = [];
    injectTool(w.app, async (cli, args) => {
      assert.equal(cli, "ssh");
      const command = args.at(-1)!;
      commands.push(command);
      if (command.startsWith("'tail'")) { logStarted.resolve(); await letLogFinish.promise; }
      if (command.startsWith("'df'")) await letDiskFinish.promise;
      const stdout = command.includes("/proc/stat") ? `cpu ${10 + ++cpu} 0 0 ${99 + cpu}\n`
        : command.includes("/proc/meminfo") ? "MemTotal: 100 kB\nMemAvailable: 80 kB\n"
        : command.startsWith("'df'") ? "Filesystem 1024-blocks Used Available Capacity Mounted on\nroot 100 30 70 30% /\n" : marker;
      return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
    });
    const saving = w.api.post(w.path + "/finish-setup");
    try {
      await Promise.race([logStarted.promise, saving]);
      assert.equal(((await w.api.get(probe)).json as { step: string }).step, "save-log");
      letLogFinish.resolve();
      let progress;
      for (let count = 0; count < 30; count++) {
        progress = (await w.api.get(probe)).json as { step: string; ms: number };
        if (progress.step === "save-metrics") break;
        await delay(10);
      }
      assert.equal(progress?.step, "save-metrics");
      assert.equal(getSource(w.app, w.id).setupPending, true, "the draft stays pending while save is in progress");
      assert.equal(getSource(w.app, w.id).lastReadAt, null);
    } finally { letLogFinish.resolve(); letDiskFinish.resolve(); await saving; }
    const response = await saving;
    assert.equal(response.status, 200, response.text);
    const complete = response.json as { lastReadAt?: string; sample?: { cpu: number; memory: number; disk: number } };
    assert.ok(complete.lastReadAt);
    assert.deepEqual(complete.sample && [complete.sample.cpu, complete.sample.memory, complete.sample.disk], [50, 20, 30]);
    assert.equal(getSource(w.app, w.id).setupPending, undefined);
    assert.equal(commands.filter(c => c.includes("/proc/stat")).length, 2);
    assert.deepEqual((await w.api.get(probe)).json, { step: null, ms: 0 });
  }
});

test("S4 fix5 a first log read over the save deadline leaves the draft retryable", async t => {
  const w = await fixture(t, undefined, false, true);
  const probe = await w.api.post(w.path + "/probe", { steps: true, read: true, expectedFingerprint: fingerprint });
  assert.equal((probe.json as Reply).steps[4]?.state, "ok");
  let now = performance.now();
  t.mock.method(performance, "now", () => now);
  let expire = true;
  injectTool(w.app, async (cli, args) => {
    assert.equal(cli, "ssh");
    assert.match(args.at(-1)!, /tail/);
    if (expire) now += 75_000;
    return { started: true, exitCode: 0, stdout: marker, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(marker) };
  });
  const stopped = await w.api.post(w.path + "/finish-setup");
  assert.equal(stopped.status, 409, stopped.text);
  assert.match(stopped.text, /timeout/);
  assert.equal(getSource(w.app, w.id).setupPending, true);
  assert.equal(getSource(w.app, w.id).lastReadAt, null);
  expire = false;
  assert.equal((await w.api.post(w.path + "/finish-setup")).status, 200);
  assert.equal(getSource(w.app, w.id).setupPending, undefined);
});

test("S4 FIN D2-1 a deadline between the log and setup writes leaves no first-read results", async t => {
  const w = await fixture(t, undefined, false, true);
  const trial = await w.api.post(w.path + "/probe", { steps: true, read: true, expectedFingerprint: fingerprint });
  assert.equal((trial.json as Reply).steps[4]?.state, "ok");
  const initial = getSource(w.app, w.id);
  let now = performance.now();
  t.mock.method(performance, "now", () => now);
  const prepare = w.app.db.prepare.bind(w.app.db);
  let jumped = false;
  t.mock.method(w.app.db, "prepare", (sql: string) => {
    const stmt = prepare(sql);
    // Advance the reviewer's clock at the first log issue write, before the later setup check.
    if (!jumped && /^\s*INSERT INTO work_items\b/.test(sql)) {
      jumped = true;
      now += 75_000;
    }
    return stmt;
  });
  const stdout = "ERROR checkout could not load the order record\n";
  injectTool(w.app, async (cli, args) => {
    assert.equal(cli, "ssh");
    assert.match(args.at(-1)!, /tail/);
    return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
  });
  const issues = () => all(w.app.db, "SELECT id FROM work_items WHERE project_id = ?", w.project.id);
  const incidentNotices = () => all(w.app.db, "SELECT id FROM notifications WHERE project_id = ? AND kind = ?", w.project.id, "observe.incident");
  const expired = await w.api.post(w.path + "/finish-setup");
  assert.ok(jumped, "the fake clock advanced while a real log issue was being written");
  assert.equal(expired.status, 409, expired.text);
  assert.equal((expired.json as { error: { detail: { reason: string } } }).error.detail.reason, "timeout");
  const stopped = getSource(w.app, w.id);
  assert.equal(stopped.setupPending, true);
  assert.equal(stopped.lastReadAt, null);
  assert.deepEqual(stopped.cursor, initial.cursor);
  assert.deepEqual(issues(), []);
  assert.deepEqual(incidentNotices(), []);
  const retried = await w.api.post(w.path + "/finish-setup");
  assert.equal(retried.status, 200, retried.text);
  assert.equal((retried.json as { readResult: { created: number } }).readResult.created, 1);
  assert.equal(getSource(w.app, w.id).setupPending, undefined);
  assert.equal(issues().length, 1);
  assert.equal(incidentNotices().length, 1);
});

test("S4 FIN2 D3-4 a changed metric host key reports saved issues and a retry does not create them again", async t => {
  const w = await fixture(t, undefined, false, true);
  const metrics = { enabled: true, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 };
  assert.equal((await w.api.patch(w.path, { metrics })).status, 200);
  const trial = await w.api.post(w.path + "/probe", { steps: true, read: true, expectedFingerprint: fingerprint });
  assert.equal((trial.json as Reply).steps[4]?.state, "ok");
  let failLog = false;
  let failMetric = true;
  let cpu = 10;
  injectTool(w.app, async (cli, args) => {
    assert.equal(cli, "ssh");
    assert.ok(args.includes("StrictHostKeyChecking=yes"));
    const command = args.at(-1)!;
    const changed = (failMetric && command.includes("/proc/meminfo")) || (failLog && command.startsWith("'tail'"));
    const stdout = changed ? "" : command.includes("/proc/stat") ? `cpu ${++cpu} 0 0 ${cpu}\n`
      : command.includes("/proc/meminfo") ? "MemTotal: 100 kB\nMemAvailable: 80 kB\n"
      : command.startsWith("'df'") ? "Filesystem 1024-blocks Used Available Capacity Mounted on\nroot 100 30 70 30% /\n"
      : "ERROR checkout could not load the order record\n";
    const stderr = changed ? "Host key verification failed.\n" : "";
    return { started: true, exitCode: changed ? 255 : 0, stdout, stderr, timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
  });
  const partial = await w.api.post(w.path + "/finish-setup");
  assert.equal(partial.status, 409, partial.text);
  const { error } = partial.json as { error: { message: string; detail: unknown } };
  assert.equal(error.message, "로그는 읽었어요. CPU · 메모리 · 디스크 수치는 읽지 못했어요.");
  const issues = () => all<{ id: string }>(w.app.db, "SELECT id FROM work_items WHERE project_id = ?", w.project.id);
  const incidentNotices = () => all(w.app.db, "SELECT id FROM notifications WHERE project_id = ? AND kind = ?", w.project.id, "observe.incident");
  const [issue] = issues();
  assert.ok(issue);
  assert.deepEqual(error.detail, { reason: "metrics-host-changed", next: "host-changed", created: 1, updated: 0, issueIds: [issue.id] });
  assert.doesNotMatch(partial.text, /Host key verification failed|checkout could not load the order record/);
  assert.ok(!partial.text.includes(key));
  const saved = getSource(w.app, w.id);
  assert.equal(saved.setupPending, true);
  assert.equal(saved.problemNext, "host-changed");
  assert.equal(saved.hostKey?.fingerprint, fingerprint);
  assert.ok(saved.lastReadAt);
  assert.deepEqual(issues(), [issue]);
  assert.equal(incidentNotices().length, 1);
  failLog = true;
  const rejected = await w.api.post(w.path + "/finish-setup");
  assert.equal(rejected.status, 409);
  assert.doesNotMatch(rejected.text, /로그는 읽었어요|metrics-host-changed/);
  assert.equal(getSource(w.app, w.id).setupPending, true);
  failLog = false;
  failMetric = false;
  const retry = await w.api.post(w.path + "/finish-setup");
  assert.equal(retry.status, 200, retry.text);
  assert.deepEqual((retry.json as { readResult: unknown }).readResult, { created: 0, updated: 0, issueIds: [], more: false, lines: 5 });
  assert.equal(getSource(w.app, w.id).setupPending, undefined);
  assert.deepEqual(issues(), [issue]);
  assert.equal(incidentNotices().length, 1);
});

test("S4 FIN3 D4-2 reports the existing issue that a partial save reopens", async t => {
  const w = await fixture(t, undefined, false, true);
  const log = "ERROR checkout could not load the order record\n";
  let failMetric = false;
  injectTool(w.app, async (cli, args) => {
    const command = args.at(-1)!;
    const changed = failMetric && command.includes("/proc/meminfo");
    if (cli === "ssh") assert.ok(args.includes("StrictHostKeyChecking=yes"));
    const stdout = cli === "ssh-keyscan" ? `fixture ssh-ed25519 ${key}\n`
      : command.startsWith("'tail'") ? log : "";
    return { started: true, exitCode: changed ? 255 : 0, stdout, stderr: changed ? "Host key verification failed.\n" : "",
      timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
  });
  const trial = { steps: true, read: true, expectedFingerprint: fingerprint };
  assert.equal(((await w.api.post(w.path + "/probe", trial)).json as Reply).steps[4]?.state, "ok");
  const original = await w.api.post(w.path + "/finish-setup");
  assert.equal(original.status, 200, original.text);
  const { readResult } = original.json as { readResult: { created: number; issueIds: string[] } };
  assert.equal(readResult.created, 1);
  const [issueId] = readResult.issueIds;
  assert.ok(issueId);
  assert.equal(transitionWork(w.app, issueId, "cancelled", w.owner.id).status, "cancelled");
  const notices = () => all<{ ref: string }>(w.app.db, "SELECT ref FROM notifications WHERE project_id = ? AND kind = ?", w.project.id, "observe.incident").map(row => row.ref);
  const issueRef = `#/work/${issueId}`;
  assert.deepEqual(notices(), [issueRef]);

  const source = getSource(w.app, w.id);
  const draft = await w.api.post("/api/observe/sources", { projectId: source.projectId, agentId: source.agentId, name: "follow-up", setupPending: true,
    connection: { ...source.connection, log: { kind: "tail", path: "/var/log/follow-up.log", lines: 5 } }, metrics: { ...source.metrics, enabled: true } });
  assert.equal(draft.status, 200, draft.text);
  const { id } = draft.json as { id: string };
  const path = `/api/observe/sources/${id}`;
  assert.equal(((await w.api.post(path + "/probe", trial)).json as Reply).steps[4]?.state, "ok");
  failMetric = true;
  const partial = await w.api.post(path + "/finish-setup");
  assert.equal(partial.status, 409, partial.text);
  assert.deepEqual((partial.json as { error: { detail: unknown } }).error.detail,
    { reason: "metrics-host-changed", next: "host-changed", created: 0, updated: 1, issueIds: [issueId] });
  assert.doesNotMatch(partial.text, /checkout could not load the order record|follow-up\.log/);
  assert.equal(getSource(w.app, id).setupPending, true);
  assert.equal(getWork(w.app, issueId).status, "todo");
  assert.equal(incidentFor(w.app, issueId)?.count, 2);
  assert.deepEqual(incidentFor(w.app, issueId)?.sourceIds, [w.id, id]);
  assert.deepEqual(notices(), [issueRef, issueRef]);
});

test("S4 fix4 Windows-style keyscan returns its first key in about six seconds", { timeout: 40_000 }, async t => {
  const w = await fixture(t);
  const scanLimits: number[] = [];
  injectTool(w.app, async (cli, args) => {
    assert.equal(cli, "ssh-keyscan");
    const limit = Number(args[args.indexOf("-T") + 1]);
    scanLimits.push(limit);
    await delay(limit * 1000 + 700);
    const stdout = `fixture ssh-ed25519 ${key}\n`;
    return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
  });
  const reply = await w.api.post(w.path + "/probe", { steps: true, read: true });
  const row = (reply.json as Reply).steps[2]!;
  t.diagnostic(`hostkey ${row.ms}ms, -T=${scanLimits.join(",")}`);
  assert.equal(row.reason, "host-unconfirmed");
  assert.ok(row.ms >= 5000 && row.ms < 7500, `host key elapsed ${row.ms}ms`);
  assert.deepEqual(scanLimits, [5]);
});

test("S4 fix4 an eight-second server gets one longer scan without login before confirmation", async t => {
  const w = await fixture(t);
  const path = w.path + "/probe";
  const first = deferred();
  const second = deferred();
  const releaseFirst = deferred();
  const releaseSecond = deferred();
  const clock = performance.now.bind(performance);
  let elapsed = 0;
  t.mock.method(performance, "now", () => clock() + elapsed);
  const scans: { limit: number; cap: number }[] = [];
  injectTool(w.app, async (cli, args, opts) => {
    assert.equal(cli, "ssh-keyscan");
    const limit = Number(args[args.indexOf("-T") + 1]);
    scans.push({ limit, cap: opts.timeoutSec });
    if (scans.length === 1) { first.resolve(); await releaseFirst.promise; }
    else { second.resolve(); await releaseSecond.promise; }
    const hasKey = Math.min(limit, opts.timeoutSec) >= 8;
    elapsed += (hasKey ? 8 : limit) * 1000;
    const stdout = hasKey ? `fixture ssh-ed25519 ${key}\n` : "# fixture banner\n";
    return { started: true, exitCode: hasKey ? 0 : 1, stdout, stderr: marker, timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
  });
  const reply = w.api.post(path, { steps: true, read: true });
  try {
    await Promise.race([first.promise, reply]);
    const progress = await w.api.get(path);
    assert.equal(progress.status, 200, progress.text);
    const initial = progress.json as { step: string; ms: number; retrying?: true };
    assert.equal(initial.step, "hostkey");
    assert.equal(initial.retrying, undefined);
    assert.ok(!progress.text.includes(key) && !progress.text.includes(marker));
    releaseFirst.resolve();
    await Promise.race([second.promise, reply]);
    const retried = (await w.api.get(path)).json as typeof initial;
    assert.equal(retried.step, "hostkey");
    assert.equal(retried.retrying, true);
    assert.ok(retried.ms >= initial.ms + 5000);
    const viewer = await w.as(addPerson(w.app, { name: "viewer", role: "viewer" }, "test"));
    assert.equal((await viewer.get(path)).status, 403);
  } finally { releaseFirst.resolve(); releaseSecond.resolve(); await reply; }
  const slow = (await reply).json as Reply;
  assert.equal(slow.steps[2]?.reason, "host-unconfirmed");
  assert.equal(slow.steps[2]?.hostKey?.fingerprint, fingerprint);
  assert.deepEqual(slow.steps.slice(3).map(s => s.state), ["skipped", "skipped"]);
  assert.equal(getSource(w.app, w.id).hostKey, null);
  assert.equal(getSource(w.app, w.id).pendingHost?.fingerprint, fingerprint);
  assert.equal(scans[0]?.limit, 5);
  assert.ok(scans[1]!.limit >= 16 && scans[1]!.limit <= 20);
  assert.ok(scans.reduce((sum, s) => sum + s.cap, 0) <= 30);
  assert.deepEqual((await w.api.get(path)).json, { step: null, ms: 0 });
});

test("S4 fix4 only an empty timeout gets a second scan and changed sources stop before it", async t => {
  const w = await fixture(t);
  const path = w.path + "/probe";
  for (const scenario of ["silent", "early-error", "partial-key", "changed"]) {
    let scans = 0;
    injectTool(w.app, async cli => {
      assert.equal(cli, "ssh-keyscan");
      scans++;
      if (scenario === "changed") {
        const source = getSource(w.app, w.id);
        assert.ok(source.connection.kind === "ssh" && "host" in source.connection.target);
        source.connection.target.port = source.connection.target.port === 65535 ? 65534 : 65535;
        saveSource(w.app, source);
      }
      const timedOut = scenario !== "early-error";
      const stdout = scenario === "partial-key" ? `fixture ssh-ed25519 ${key}\n` : "";
      return { started: true, exitCode: timedOut ? "unknown" : 1, stdout, stderr: "", timedOut, truncated: false, bytes: Buffer.from(stdout) };
    });
    const { steps } = (await w.api.post(path, { steps: true, read: true })).json as Reply;
    assert.equal(steps[2]?.reason, scenario === "changed" ? "host-changed" : scenario === "early-error" ? "hostkey-unverified" : "hostkey-timeout", scenario);
    assert.deepEqual(steps.slice(3).map(s => s.state), ["skipped", "skipped"], scenario);
    assert.equal(scans, scenario === "silent" ? 2 : 1, scenario);
    assert.equal(getSource(w.app, w.id).hostKey, null);
    assert.equal(getSource(w.app, w.id).pendingHost, null);
  }
});

test("S4 fix4 legacy rescans and execution host checks share the time budget", async t => {
  const w = await fixture(t);
  const scans: { limit: number; cap: number; end: number }[] = [];
  let now = Math.round(performance.now());
  t.mock.method(performance, "now", () => now);
  injectTool(w.app, async (cli, args, opts) => {
    assert.equal(cli, "ssh-keyscan");
    const limit = Number(args[args.indexOf("-T") + 1]);
    scans.push({ limit, cap: opts.timeoutSec, end: performance.now() + opts.timeoutSec * 1000 });
    now += opts.timeoutSec * 1000 + 6000;
    return { started: true, exitCode: "unknown", stdout: "", stderr: "", timedOut: true, truncated: false, bytes: Buffer.alloc(0) };
  });
  const routes = [[w.path + "/scan-host", {}], ["/api/exec-locations/ssh-host", { host: "127.0.0.1", user: "operator", port: w.port, remoteRoot: "/srv/app" }]] as const;
  for (const [path, body] of routes) {
    scans.length = 0;
    const started = performance.now();
    const reply = await w.api.post(path, body);
    assert.equal(reply.status, 409, reply.text);
    assert.match(reply.text, /hostkey-timeout/);
    assert.equal(scans[0]?.limit, 5);
    assert.ok(scans[1]!.limit > 8 && scans[1]!.limit <= 20);
    assert.ok(scans.reduce((sum, s) => sum + s.cap, 0) <= 30);
    assert.ok(scans[1]!.end + 6000 - started <= 30_000);
  }
});

test("S4 fix3 a configured SSH executable selects its sibling keyscan, falling back to PATH if absent", async t => {
  const w = await fixture(t);
  const suffix = process.platform === "win32" ? ".exe" : "";
  const sshPath = join(w.app.home, "ssh" + suffix);
  const sibling = join(w.app.home, "ssh-keyscan" + suffix);
  await writeFile(sshPath, "mock tool");
  await chmod(sshPath, 0o700);
  assert.equal((await w.api.patch(w.path, { sshPath })).status, 200);
  const calls: string[] = [];
  injectTool(w.app, async cli => {
    calls.push(cli);
    const stdout = `fixture ssh-ed25519 ${key}\n`;
    return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
  });
  const input = { steps: true, read: false };
  assert.equal((await w.api.post(w.path + "/probe", input)).status, 200);
  await writeFile(sibling, "mock tool");
  await chmod(sibling, 0o700);
  assert.equal((await w.api.post(w.path + "/probe", input)).status, 200);
  assert.deepEqual(calls, ["ssh-keyscan", sibling]);
});

test("S4 execution direct address gets a public fingerprint without logging in and rejects a changed key before saving", async t => {
  const w = await fixture(t);
  const { port } = w;
  const path = "/api/exec-locations";
  const config = { host: "127.0.0.1", user: "operator", port, remoteRoot: "/srv/app" };
  const viewer = await w.as(addPerson(w.app, { name: "viewer", role: "viewer" }, "test"));
  assert.equal((await viewer.post(path + "/ssh-host", config)).status, 403);
  assert.equal((await w.api.post(path + "/ssh-preview", config)).status, 400);
  assert.equal((await w.api.post(path + "/ssh-preview", { ...config, fingerprint, oid: "a".repeat(40) })).status, 400);
  assert.equal((await w.api.post(path + "/ssh-preview", { sourceId: w.id, projectId: w.project.id, remoteRoot: config.remoteRoot, oid: "a".repeat(40) })).status, 400);
  assert.deepEqual(w.calls, []);
  const scan = await w.api.post(path + "/ssh-host", config);
  assert.equal(scan.status, 200, scan.text);
  assert.deepEqual(scan.json, { algorithm: "ED25519", fingerprint });
  assert.deepEqual(w.calls, ["hostkey"]);
  assert.ok(!scan.text.includes(marker) && !scan.text.includes(key));
  const body = { kind: "ssh", name: "direct-ssh", config: { ...config, fingerprint } };
  w.state.key = changedKey;
  assert.equal((await w.api.post(path, body)).status, 409);
  assert.ok(!((await w.api.get(path)).text.includes("direct-ssh")));
  w.state.key = key;
  const created = await w.api.post(path, body);
  assert.equal(created.status, 200, created.text);
  assert.deepEqual((created.json as { hostKey: unknown }).hostKey, { fingerprint });
  assert.ok(w.calls.every(stage => stage === "hostkey"));
});

test("S4 SSH preview selects the local HEAD from the chosen project's sole repository", async t => {
  const w = await fixture(t);
  await w.confirm();
  const { dir, head } = initRepo({ "app.txt": "initial\n" });
  const remote = tmp("orbit-s4-api-preview-");
  git(remote, ["clone", "-q", dir, join(remote, "app")]);
  const bin = fakeBin(["ssh"], { ssh: { map: [["/srv", remote]] } });
  w.app.env = bin.env(w.app.env);
  addRepo(w.app, { repoDir: dir, projectId: w.project.id, actor: "test" });
  const path = "/api/exec-locations/ssh-preview";
  const common = { projectId: w.project.id, remoteRoot: "/srv/app", fingerprint };
  const direct = { host: "127.0.0.1", user: "operator", port: w.port, ...common };
  for (const config of [direct, { ...common, sourceId: w.id }]) {
    const r = await w.api.post(path, config);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual({ ...(r.json as object), ms: null }, { connected: true, git: true, hasCommit: true, commitShort: head.slice(0, 7), ms: null });
  }

  const second = initRepo({ "other.txt": "second\n" });
  addRepo(w.app, { repoDir: second.dir, projectId: w.project.id, actor: "test" });
  const ambiguous = await w.api.post(path, direct);
  assert.equal(ambiguous.status, 200, ambiguous.text);
  assert.deepEqual({ ...(ambiguous.json as object), ms: null }, { connected: true, git: true, hasCommit: null, commitShort: null, ms: null });
  assert.equal(bin.calls().filter(call => call.argv.includes("cat-file")).length, 2);
});

test("S4 fix3 a saved SSH location shows its verified missing commit without another remote Git call", async t => {
  const w = await fixture(t);
  await w.confirm();
  const { dir } = initRepo({ "app.txt": "initial\n" });
  const remote = tmp("orbit-fix3-preview-");
  git(remote, ["clone", "-q", "--no-hardlinks", dir, join(remote, "app")]);
  commit(dir, { "app.txt": "local-only\n" });
  const bin = fakeBin(["ssh"], { ssh: { map: [["/srv", remote]] } });
  w.app.env = bin.env(w.app.env);
  addRepo(w.app, { repoDir: dir, projectId: w.project.id, actor: "test" });
  const path = "/api/exec-locations";
  const config = { projectId: w.project.id, sourceId: w.id, fingerprint, remoteRoot: "/srv/app" };
  const preview = await w.api.post(path + "/ssh-preview", config);
  assert.equal(preview.status, 200, preview.text);
  assert.equal((preview.json as { hasCommit: boolean }).hasCommit, false);
  const seen = bin.calls().length;
  const other = await w.api.post(path, { kind: "ssh", name: "other-root", config: { ...config, remoteRoot: "/srv/other" } });
  assert.equal(other.status, 200, other.text);
  assert.equal((other.json as { lastDoctor: unknown }).lastDoctor, null);
  const create = await w.api.post(path, { kind: "ssh", name: "waiting-commit", config });
  assert.equal(create.status, 200, create.text);
  const overview = (await w.api.get(path)).json as { locations: { name: string; lastDoctor: { commitMissing?: boolean } | null }[] };
  assert.equal(overview.locations.find(l => l.name === "waiting-commit")?.lastDoctor?.commitMissing, true);
  assert.equal(bin.calls().length, seen);
});

const stepIds = ["resolve", "tcp", "hostkey", "auth", "read"];
type Reply = { steps: { step: string; state: string; reason: string; ms: number; admission?: string; hostKey?: { fingerprint: string } }[] };

test("ORB-453 journal targets are checked before a log probe or read", async t => {
  const w = await fixture(t);
  await w.confirm();
  const service = "fixture@tenant.service";
  assert.equal((await w.api.patch(w.path, { log: { kind: "journalctl", service, since: w.app.now().toISOString() },
    metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 } })).status, 200);
  const checked = "'systemctl' '--no-pager' 'status' '--' 'fixture@tenant.service'";
  const calls: string[] = [];
  const result = { exitCode: 4 as number | "unknown", stderr: `Unit ${service} could not be found.\n`, timedOut: false, truncated: false };
  injectTool(w.app, async (cli, args) => {
    const command = args.at(-1)!;
    if (cli === "ssh") calls.push(command);
    const stdout = cli === "ssh-keyscan" ? `fixture ssh-ed25519 ${key}\n` : "";
    return { started: true, bytes: Buffer.from(stdout), stdout, exitCode: 0, stderr: "", timedOut: false, truncated: false,
      ...(command === checked ? result : {}) };
  });
  const probe = async () => {
    const response = await w.api.post(w.path + "/probe", { steps: true, read: true });
    assert.equal(response.status, 200, response.text);
    return (response.json as Reply).steps[4];
  };
  const cursor = getSource(w.app, w.id).cursor;
  for (const [exitCode, stderr, timedOut, truncated, state, reason] of [
    [4, `Unit ${service} could not be found.\n`, false, false, "blocked", "service-not-found"],
    [1, "Access denied.\n" + marker, false, false, "unknown", "log-target-unverified"],
    [4, "Failed to connect to bus: Permission denied\n", false, false, "unknown", "log-target-unverified"],
    ["unknown", marker, false, false, "unknown", "log-target-unverified"],
    [4, `Unit ${service} could not be found.\n`, true, false, "unknown", "log-target-unverified"],
    [0, "", false, true, "unknown", "log-target-unverified"],
  ] as const) {
    Object.assign(result, { exitCode, stderr, timedOut, truncated });
    calls.length = 0;
    const step = await probe();
    assert.deepEqual([step?.state, step?.reason], [state, reason]);
    assert.deepEqual(calls, ["'true'", checked]);
    const oldProbe = await w.api.post(w.path + "/probe");
    assert.equal((oldProbe.json as { status?: string }).status, "unreadable");
    const read = await w.api.post(w.path + "/connect", { read: true });
    assert.equal((read.json as { status?: string }).status, "unreadable");
    assert.match(read.text, reason === "service-not-found" ? /서비스를 찾지 못했어요.*서비스 이름/ : /서비스가 있는지 확인하지 못했어요/);
    assert.doesNotMatch(read.text + oldProbe.text, /could not be found|Permission denied|private-fixture-value/);
    assert.deepEqual(calls, ["'true'", checked, checked, checked]);
    assert.deepEqual(getSource(w.app, w.id).cursor, cursor);
    assert.equal(getSource(w.app, w.id).lastReadAt, null);
  }
  for (const exitCode of [0, 3]) {
    Object.assign(result, { exitCode, stderr: "", timedOut: false, truncated: false });
    calls.length = 0;
    assert.equal((await probe())?.state, "ok");
    assert.equal(calls[1], checked);
    assert.match(calls[2] ?? "", /^'journalctl' .* '-u' 'fixture@tenant\.service'/);
    assert.equal(((await w.api.post(w.path + "/connect", { read: true })).json as { status?: string }).status, "ok");
  }
});

test("ORB-453 a service removed after its trial blocks the first read and keeps the draft pending", async t => {
  const w = await fixture(t, undefined, false, true);
  await w.confirm();
  const service = "fixture.service";
  assert.equal((await w.api.patch(w.path, { log: { kind: "journalctl", service, since: w.app.now().toISOString() } })).status, 200);
  let missing = false;
  injectTool(w.app, async (cli, args) => {
    const stdout = cli === "ssh-keyscan" ? `fixture ssh-ed25519 ${key}\n` : "";
    const denied = missing && args.at(-1)?.startsWith("'systemctl'");
    return { started: true, exitCode: denied ? 4 : 0, stdout, stderr: denied ? `Unit ${service} could not be found.\n` : "",
      bytes: Buffer.from(stdout), timedOut: false, truncated: false };
  });
  const probe = await w.api.post(w.path + "/probe", { steps: true, read: true });
  assert.equal((probe.json as Reply).steps[4]?.state, "ok");
  missing = true;
  const response = await w.api.post(w.path + "/finish-setup");
  assert.equal(response.status, 409, response.text);
  assert.match(response.text, /서비스를 찾지 못했어요/);
  assert.equal(getSource(w.app, w.id).setupPending, true);
  assert.equal(getSource(w.app, w.id).lastReadAt, null);
});

test("ORB-453 missing Docker and tail targets block with advice for that target", async t => {
  const w = await fixture(t);
  await w.confirm();
  for (const [log, stderr, reason, advice] of [
    [{ kind: "docker-logs", container: "missing", since: w.app.now().toISOString() }, "Error response from daemon: No such container: missing", "container-not-found", /컨테이너 이름/],
    [{ kind: "tail", path: "/var/log/missing", lines: 5 }, "tail: cannot open '/var/log/missing' for reading: No such file or directory", "log-file-not-found", /파일 경로/],
  ] as const) {
    assert.equal((await w.api.patch(w.path, { log })).status, 200);
    injectTool(w.app, async (cli, args) => {
      const stdout = cli === "ssh-keyscan" ? `fixture ssh-ed25519 ${key}\n` : "";
      const reading = cli === "ssh" && args.at(-1) !== "'true'";
      return { started: true, exitCode: reading ? 1 : 0, stdout, stderr: reading ? stderr + "\n" + marker : "",
        bytes: Buffer.from(stdout), timedOut: false, truncated: false };
    });
    const probe = await w.api.post(w.path + "/probe", { steps: true, read: true });
    assert.deepEqual([(probe.json as Reply).steps[4]?.state, (probe.json as Reply).steps[4]?.reason], ["blocked", reason]);
    const read = await w.api.post(w.path + "/connect", { read: true });
    assert.equal((read.json as { status?: string }).status, "unreadable");
    assert.match(read.text, advice);
    assert.doesNotMatch(read.text, /private-fixture-value|No such /);
  }
});

test("ORB-466 OpenSSH key permission rejection has its own sanitized login reason", async t => {
  const w = await fixture(t);
  await w.confirm();
  for (const [exitCode, stderr, state, reason] of [
    [255, "@         WARNING: UNPROTECTED PRIVATE KEY FILE!          @\n" + marker, "blocked", "key-permissions"],
    [255, 'Load key "private fixture path": bad permissions\n' + marker, "blocked", "key-permissions"],
    [255, "operator@fixture: Permission denied (publickey).\n" + marker, "blocked", "auth-rejected"],
    [0, "WARNING: UNPROTECTED PRIVATE KEY FILE!\n", "ok", "ok"],
  ] as const) {
    injectTool(w.app, async (cli, args) => {
      const login = args.at(-1) === "'true'";
      const stdout = cli === "ssh-keyscan" ? `fixture ssh-ed25519 ${key}\n` : "";
      return { started: true, exitCode: login ? exitCode : 0, stdout, stderr: login ? stderr : "",
        bytes: Buffer.from(stdout), timedOut: false, truncated: false };
    });
    const response = await w.api.post(w.path + "/probe", { steps: true, read: false });
    const auth = (response.json as Reply).steps[3];
    assert.deepEqual([auth?.state, auth?.reason], [state, reason]);
    assert.doesNotMatch(response.text, /private fixture path|private-fixture-value/);
  }
});

for (const [scenario, stop, reason, children] of [
  ["address missing", 0, "resolve-failed", []], ["port closed", 1, "tcp-failed", []],
  ["awaiting confirmation", 2, "host-unconfirmed", ["hostkey"]], ["changed fingerprint", 2, "host-changed", ["hostkey"]],
  ["local key missing", 3, "key-missing", ["hostkey"]], ["login refused", 3, "auth-rejected", ["hostkey", "auth"]],
  ["read refused", 4, "read-rejected", ["hostkey", "auth", "read"]], ["success", 5, "ok", ["hostkey", "auth", "read"]],
] as const) {
  test(`SSH steps: ${scenario}`, async t => {
    if (stop === 0) t.mock.method(dns, "lookup", async () => { throw Object.assign(new Error(marker), { code: "ENOTFOUND" }); });
    const w = await fixture(t, stop === 0 ? "fixture.invalid" : undefined, stop === 1);
    if (scenario !== "awaiting confirmation" && stop >= 2) await w.confirm();
    if (scenario === "changed fingerprint") w.state.key = changedKey;
    if (scenario === "local key missing") await unlink(w.keyPath);
    if (scenario === "login refused") w.state.reject = "auth";
    if (scenario === "read refused") w.state.reject = "read";
    const res = await w.api.post(w.path + "/probe", { steps: true });
    assert.equal(res.status, 200, res.text);
    const { steps } = res.json as Reply;
    assert.deepEqual(w.calls, children, "only the stages reached can start children");
    assert.deepEqual(steps.map(s => s.step), stepIds);
    assert.deepEqual(steps.map(s => s.state), stepIds.map((_, i) => i < stop ? "ok" : i === stop ? "blocked" : "skipped"));
    assert.equal(steps[Math.min(stop, 4)]?.reason, reason);
    assert.ok(steps.every(s => Number.isInteger(s.ms) && s.ms >= 0));
    if (scenario === "awaiting confirmation") {
      assert.deepEqual(steps[2]?.hostKey, { algorithm: "ED25519", fingerprint });
      assert.equal(getSource(w.app, w.id).hostKey, null);
      assert.equal(getSource(w.app, w.id).pendingHost?.fingerprint, fingerprint);
    }
    if (scenario === "changed fingerprint") assert.equal(getSource(w.app, w.id).hostKey?.fingerprint, fingerprint);
    const outward = res.text + JSON.stringify(listAudit(w.app, { limit: 100 })) + JSON.stringify(getSource(w.app, w.id).problem);
    for (const raw of ["raw-fixture-reply", "private-fixture-value", key, changedKey]) assert.ok(!outward.includes(raw));
  });
}

test("S4 FIN3 copy reports reaching the budget limit before the SSH test", async t => {
  const w = await fixture(t);
  createBudget(w.app, { scope: "project", scopeId: w.project.id, metric: "runs", window: "day", limit: 0 }, "test");
  const blocked = await w.api.post(w.path + "/probe", { steps: true });
  assert.equal(blocked.status, 200, blocked.text);
  const [first, ...later] = (blocked.json as Reply).steps;
  assert.equal(first?.state, "blocked");
  assert.equal(first?.reason, "admission-blocked");
  assert.equal(first?.admission, "BUDGET_HARD");
  assert.ok(later.every(step => step.state === "skipped"));
  assert.deepEqual(w.calls, []);
});

test("SSH steps: owner-only, one at a time, and stopped before network when ESTOP is on", async t => {
  const w = await fixture(t);
  for (const role of ["viewer", "approver"] as const) {
    const person = addPerson(w.app, { name: role, role }, "test");
    setMember(w.app, w.project.id, person.id, role, "test");
    const api = await w.as(person);
    assert.equal((await api.post(w.path + "/probe", { steps: true })).status, 403);
    assert.equal((await api.post("/api/observe/probe", { host: "fixture.invalid" })).status, 404);
  }
  setEstop(w.app, { on: true, by: "test" });
  const stopped = await w.api.post(w.path + "/probe", { steps: true });
  assert.equal((stopped.json as Reply).steps[0]?.reason, "admission-blocked");
  assert.equal((stopped.json as Reply).steps[0]?.admission, "ESTOP");
  assert.deepEqual(w.calls, []);
  setEstop(w.app, { on: false, by: "test" });
  let entered!: () => void;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const released = new Promise<void>(resolve => { release = resolve; });
  w.state.beforeScan = async () => { entered(); await released; };
  const active = w.api.post(w.path + "/probe", { steps: true });
  try {
    const early = await Promise.race([active, waiting]);
    assert.equal(early, undefined);
    assert.equal((await w.api.post(w.path + "/probe", { steps: true })).status, 409);
  } finally { release(); await active; }
  assert.deepEqual(w.calls, ["hostkey"]);
});

test("SSH steps: connection-only stops after login and keeps log scheduling untouched", async t => {
  const w = await fixture(t);
  await w.confirm();
  const before = getSource(w.app, w.id);
  const res = await w.api.post(w.path + "/probe", { steps: true, read: false });
  assert.equal(res.status, 200, res.text);
  assert.equal((res.json as Reply).steps[4]?.reason, "read-not-requested");
  assert.deepEqual(w.calls, ["hostkey", "auth"]);
  const after = getSource(w.app, w.id);
  assert.deepEqual(after.cursor, before.cursor);
  assert.equal(after.lastReadAt, before.lastReadAt);
  assert.equal(after.lastAttemptAt, before.lastAttemptAt);
});

test("SSH steps: a pasted fingerprint continues only when matched, and never replaces a saved pin", async t => {
  const w = await fixture(t);
  const probe = (expectedFingerprint: string) => w.api.post(w.path + "/probe", { steps: true, read: false, expectedFingerprint });
  const mismatch = await probe("SHA256:" + "A".repeat(43));
  assert.equal((mismatch.json as Reply).steps[2]?.reason, "fingerprint-mismatch");
  assert.deepEqual(w.calls, ["hostkey"]);
  assert.equal(getSource(w.app, w.id).hostKey, null);
  assert.equal(getSource(w.app, w.id).pendingHost, null);
  w.calls.length = 0;
  const match = await probe(fingerprint);
  assert.equal((match.json as Reply).steps[3]?.state, "ok");
  assert.deepEqual(w.calls, ["hostkey", "auth"]);
  assert.equal(getSource(w.app, w.id).hostKey?.fingerprint, fingerprint);
  w.state.key = changedKey;
  w.calls.length = 0;
  const newFingerprint = "SHA256:" + createHash("sha256").update(Buffer.from(changedKey, "base64")).digest("base64").replace(/=+$/, "");
  const changed = await probe(newFingerprint);
  assert.equal((changed.json as Reply).steps[2]?.reason, "host-changed");
  assert.deepEqual(w.calls, ["hostkey"]);
  assert.equal(getSource(w.app, w.id).hostKey?.fingerprint, fingerprint);
});

test("execution SSH copy: compare the confirmed source fingerprint in the same project", async t => {
  const w = await fixture(t);
  const other = createProject(w.app, { name: "other" }, "test");
  const path = "/api/exec-locations";
  const request = { kind: "ssh", name: "from-server", config: { sourceId: w.id, projectId: w.project.id, fingerprint, remoteRoot: "/srv/app" } };
  assert.equal((await w.api.post(path, request)).status, 409);
  await w.confirm();
  assert.equal((await w.api.post(path, { ...request, config: { ...request.config, projectId: other.id } })).status, 403);
  assert.equal((await w.api.post(path, { ...request, config: { ...request.config, fingerprint: "SHA256:" + "A".repeat(43) } })).status, 409);
  const made = await w.api.post(path, { ...request, config: { ...request.config, fingerprint: undefined } });
  assert.equal(made.status, 200, made.text);
  assert.deepEqual((made.json as { config: unknown }).config, { host: "127.0.0.1", user: "operator", port: w.port, remoteRoot: "/srv/app" });
  assert.deepEqual((made.json as { hostKey: unknown }).hostKey, { fingerprint });
  assert.equal((made.json as { isolated: boolean }).isolated, false);
  assert.ok(!made.text.includes(key));
  assert.ok(!(await w.api.get(path)).text.includes(key));
  const loc = getLocation(w.app, (made.json as { id: string }).id);
  assert.equal(loc.kind, "ssh");
  const pin = await prepareSshPin(w.app, loc);
  assert.ok(pin);
  const knownFile = pin.args.find(arg => arg.startsWith("UserKnownHostsFile="))?.split("=")[1];
  assert.ok(knownFile);
  const known = join(tmpdir(), knownFile);
  try {
    assert.equal(await readFile(known, "utf8"), `orbit-exec ssh-ed25519 ${key}\n`);
    assert.ok(pin.args.includes("StrictHostKeyChecking=yes") && pin.args.includes("ControlPath=none"));
    assert.ok(pin.args.includes(w.keyPath));
  } finally { await pin.close(); }
  await assert.rejects(readFile(known), { code: "ENOENT" });
});

test("ORB-453 review: the service check asks for the journal unit name (never a PID), without sudo, and long names still pass", async t => {
  const w = await fixture(t);
  await w.confirm();
  for (const service of ["1", "0x1", "a".repeat(193)]) {
    assert.equal((await w.api.patch(w.path, { sudo: true, log: { kind: "journalctl", service, since: w.app.now().toISOString() },
      metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 } })).status, 200);
    const calls: string[] = [];
    injectTool(w.app, async (cli, args) => {
      const command = args.at(-1)!;
      if (cli === "ssh") calls.push(command);
      const stdout = cli === "ssh-keyscan" ? `fixture ssh-ed25519 ${key}\n` : "";
      // journalctl 만 NOPASSWD 인 서버 - sudo 로 systemctl 을 부르면 거절된다
      const sudoCheck = command.startsWith("'sudo' '-n' 'systemctl'");
      return { started: true, bytes: Buffer.from(stdout), stdout, exitCode: sudoCheck ? 1 : 0,
        stderr: sudoCheck ? "sudo: a password is required\n" : "", timedOut: false, truncated: false };
    });
    const response = await w.api.post(w.path + "/probe", { steps: true, read: true });
    assert.equal(response.status, 200, response.text);
    assert.equal((response.json as Reply).steps[4]?.state, "ok", response.text);
    assert.ok(calls.includes(`'systemctl' '--no-pager' 'status' '--' '${service}.service'`), calls.join("\n"));
    assert.ok(calls.some(c => c.startsWith("'sudo' '-n' 'journalctl' ") && c.includes(` '-u' '${service}'`)), calls.join("\n"));
  }
});
