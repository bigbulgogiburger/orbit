import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { applyApproval, receiveApproval } from "../../src/approvals/approvals.ts";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { listWork } from "../../src/org/work.ts";
import { addSource, configureSsh, connectSource, getSource, injectTool, saveSource, scanHost } from "../../src/observe/index.ts";
import { call, cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);
const KEY = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const FP = `SHA256:${createHash("sha256").update(Buffer.from(KEY, "base64")).digest("base64").replace(/=+$/, "")}`;
async function world() {
  const app = memApp();
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "connect" }, "test");
  const agent = createAgent(app, { name: "monitor", role: "ops", projectId: project.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const connection = { kind: "ssh", target: { host: "example.internal", port: 22, user: "operator", auth: { kind: "agent" } },
    log: { kind: "journalctl", service: "app", since: "2026-10-20T00:00:00Z" } };
  const input = { projectId: project.id, agentId: agent.id, name: "source", connection };
  const source = await addSource(app, input, owner.id);
  const calls: string[] = [];
  let cpuReads = 0;
  const output = (args: string[]): string => {
    const command = args.at(-1)!;
    if (command.includes("/proc/stat")) return `cpu ${++cpuReads * 20} 0 0 ${cpuReads * 80} 0 0 0 0\n`;
    if (command.includes("/proc/meminfo")) return "MemTotal: 1000 kB\nMemAvailable: 500 kB\n";
    if (command.includes("'df'")) return "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/test 100 20 80 20% /\n";
    return "ERROR example\n";
  };
  injectTool(app, async (cli, args) => {
    calls.push(cli);
    const stdout = cli === "ssh-keyscan" ? `example.internal ssh-ed25519 ${KEY}\n` : output(args);
    return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
  });
  return { app, owner, source, input, calls, output };
}
test("ORB-341 connect waits for human fingerprint then confirms and reads in one action", async () => {
  const w = await world();
  const pending = await connectSource(w.app, w.source.id, w.owner.id, {});
  assert.equal(pending.hostKey, null);
  assert.equal(pending.pendingHost?.fingerprint, FP);
  assert.deepEqual(w.calls, ["ssh-keyscan"]);
  await assert.rejects(connectSource(w.app, w.source.id, w.owner.id, { fingerprint: "wrong" }));
  assert.equal(w.calls.length, 1);
  const read = await connectSource(w.app, w.source.id, w.owner.id, { fingerprint: FP, read: true });
  assert.equal(read.status, "ok");
  assert.ok(read.lastReadAt);
  assert.equal(listWork(w.app).length, 1);
  assert.deepEqual(w.calls, ["ssh-keyscan", "ssh", "ssh", "ssh", "ssh", "ssh", "ssh"]);
  const sample = getSource(w.app, w.source.id).metricState!.last;
  assert.deepEqual(sample, { cpu: 20, memory: 50, disk: 20, at: sample.at });
  assert.ok(Date.parse(sample.at) >= Date.parse(read.lastReadAt!));
});
test("ORB-341 expected fingerprint matches and probes immediately; mismatch never reads", async () => {
  const w = await world();
  await assert.rejects(connectSource(w.app, w.source.id, w.owner.id, { expectedFingerprint: `SHA256:${"B".repeat(43)}` }));
  assert.equal(w.calls.includes("ssh"), false);
  assert.equal(getSource(w.app, w.source.id).hostKey, null);
  const probe = await connectSource(w.app, w.source.id, w.owner.id, { expectedFingerprint: FP });
  assert.equal(probe.status, "ok");
  assert.ok(probe.lastProbeAt);
  assert.equal(probe.lastReadAt, null);
  assert.equal(listWork(w.app).length, 0);
});
test("ORB-341 save rejects key and nonexistent executable paths; accepts an executable ssh file", async () => {
  const w = await world();
  for (const path of [join(w.app.home, "key.pem"), join(w.app.home, "ssh.exe")]) {
    await assert.rejects(addSource(w.app, { ...w.input, connection: { ...w.input.connection, sshPath: path } }, w.owner.id), /SSH 실행 파일/);
    await assert.rejects(configureSsh(w.app, w.source.id, { sshPath: path }, w.owner.id), /SSH 실행 파일/);
  }
  const exe = join(w.app.home, process.platform === "win32" ? "ssh.exe" : "ssh");
  writeFileSync(exe, "fixture"); chmodSync(exe, 0o700);
  assert.equal((await configureSsh(w.app, w.source.id, { sshPath: exe }, w.owner.id)).connection.kind, "ssh");
});
test("ORB-341 editing authentication and log keeps host trust; changing host clears trust", async () => {
  const w = await world();
  await scanHost(w.app, w.source.id, w.owner.id, FP);
  const changed = await configureSsh(w.app, w.source.id, { target: { ...w.input.connection.target, user: "other" },
    log: { kind: "tail", path: "/var/log/app.log", lines: 20 } }, w.owner.id);
  assert.equal(changed.hostKey?.fingerprint, FP);
  const moved = await configureSsh(w.app, w.source.id, { target: { ...w.input.connection.target, host: "other.internal" } }, w.owner.id);
  assert.equal(moved.hostKey, null);
  assert.equal(moved.pendingHost, null);
});
test("ORB-341 changing only the SSH user resets log cursors while preserving host trust", async () => {
  const w = await world();
  await scanHost(w.app, w.source.id, w.owner.id, FP);
  const source = getSource(w.app, w.source.id);
  const oldCursor = { since: "2026-01-01T00:00:00Z", seen: ["old-event"], seenTimes: { "old-event": 1 } };
  source.cursor = oldCursor;
  saveSource(w.app, source);
  const unchanged = await configureSsh(w.app, source.id, { target: w.input.connection.target }, w.owner.id);
  assert.deepEqual(unchanged.cursor, oldCursor);
  const before = w.app.now().getTime();
  const changed = await configureSsh(w.app, source.id, { target: { ...w.input.connection.target, user: "other" } }, w.owner.id);
  assert.deepEqual(changed.cursor, { since: changed.cursor.since, seen: [] });
  assert.ok(Date.parse(changed.cursor.since) >= before - 300_000);
  assert.ok(Date.parse(changed.cursor.since) <= w.app.now().getTime() - 300_000);
  assert.deepEqual(changed.hostKey, source.hostKey);
  assert.deepEqual(changed.pendingHost, source.pendingHost);
});

test("ORB-341 web connect is authorized, strict and returns reading state and next schedule", async () => {
  const w = await world(); const ws = await serve(w.app); const session = await login(w.app, ws, w.owner.id);
  const headers = { cookie: session.cookie, origin: ws.url, "x-orbit-csrf": session.csrf, "content-type": "application/json" };
  const path = `/api/observe/sources/${w.source.id}/connect`;
  assert.equal((await call(ws.port, path, { method: "POST", headers, body: { read: "yes" } })).status, 400);
  const r = await call(ws.port, path, { method: "POST", headers, body: { expectedFingerprint: FP } });
  assert.equal(r.status, 200);
  assert.equal((r.json as { reading: boolean }).reading, false);
  assert.ok((r.json as { nextReadAt: string }).nextReadAt);
  const viewer = addPerson(w.app, { name: "viewer", role: "viewer" }, "test");
  const v = await login(w.app, ws, viewer.id);
  assert.equal((await call(ws.port, path, { method: "POST", headers: { ...headers, cookie: v.cookie, "x-orbit-csrf": v.csrf }, body: {} })).status, 403);
});
test("ORB-341 UI defaults, advanced SSH path, diagnosis prerequisite and manual collection are visible", () => {
  const ui = readFileSync(new URL("../../ui/src/pages/observe.tsx", import.meta.url), "utf8");
  const wizard = readFileSync(new URL("../../ui/src/pages/observe-wizard.tsx", import.meta.url), "utf8");
  assert.match(wizard, /auth: t\?\.auth\?\.kind \?\? "key-file"/);
  assert.match(wizard, /log: log\?\.kind \?\? "journalctl"/);
  assert.match(wizard, /<summary[^>]*>SSH 실행 파일 정하기<\/summary>[\s\S]*?input\("sshPath"/);
  assert.match(wizard, /f\.auto === "on" && ready\.data\?\.ok !== true[\s\S]*무인 실행 조건을 확인해 주세요/);
  assert.doesNotMatch(ui + wizard, /"리드가 진단 시작"/);
  assert.match(ui, /지금 읽기/); assert.match(ui, /읽는 중…/);
  // The actual icacls command, path and clipboard are verified by orb507-key-command-list.
  assert.match(ui, /reason === "key-permissions" && keyPath\s*\? keyPermissionCommand\(/);
  assert.match(ui, /<KeyCommand key=\{command\} command=\{command\} \/>/);
  assert.match(ui, /diagnosisReady/);
});
test("ORB-341 reading state prevents duplicate remote reads and rejects connection edits until completion", async () => {
  const w = await world();
  await scanHost(w.app, w.source.id, w.owner.id, FP);
  let finish!: () => void; let entered!: () => void;
  const enteredRead = new Promise<void>(resolve => { entered = resolve; });
  const release = new Promise<void>(resolve => { finish = resolve; });
  let calls = 0;
  let serviceChecks = 0;
  injectTool(w.app, async (_cli, args) => {
    if (args.at(-1) === "'systemctl' '--no-pager' 'status' '--' 'app.service'") {
      serviceChecks++;
      return { started: true, exitCode: 0, stdout: "", stderr: "", timedOut: false, truncated: false, bytes: Buffer.alloc(0) };
    }
    // #420: 지표가 켜진 읽기는 첫 묶음(로그 · 첫 cpu · 메모리 · 디스크) 4개를 함께 띄운다 - 묶음이 다 들어온 뒤에 겹친 요청을 본다.
    calls++; if (calls === 4) entered(); await release;
    const stdout = w.output(args);
    return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false,
      truncated: false, bytes: Buffer.from(stdout) };
  });
  const ws = await serve(w.app); const c = client(ws, await login(w.app, ws, w.owner.id));
  const path = `/api/observe/sources/${w.source.id}/connect`;
  const first = c.post(path, { read: true });
  try {
    await enteredRead;
    const list = (await c.get("/api/observe/sources")).json as { sources: { reading: boolean }[] };
    assert.equal(list.sources[0]!.reading, true);
    const second = await c.post(path, { read: true });
    assert.equal(second.status, 200);
    assert.equal((second.json as { reading: boolean }).reading, true);
    await new Promise(resolve => setTimeout(resolve, 50)); // 겹친 요청이 원격 읽기를 띄웠다면 여기서 보인다
    assert.equal(calls, 4); // 겹친 요청은 원격 읽기를 더 띄우지 않는다(첫 묶음 그대로)
    await assert.rejects(configureSsh(w.app, w.source.id, { sudo: true }, w.owner.id), /읽는 중/);
  } finally { finish(); }
  assert.equal((await first).status, 200);
  assert.equal(calls, 5);
  assert.equal(serviceChecks, 1);
  assert.ok(getSource(w.app, w.source.id).metricState);
  const list = (await c.get("/api/observe/sources")).json as { sources: { reading: boolean }[] };
  assert.equal(list.sources[0]!.reading, false);
});
test("ORB-341 diagnosis readiness opens only for applied unattended permission", async () => {
  const w = await world(); const ws = await serve(w.app);
  const c = client(ws, await login(w.app, ws, w.owner.id));
  const path = `/api/observe/readiness/${w.source.agentId}`;
  assert.equal(((await c.get(path)).json as { ok: boolean }).ok, false);
  const card = requestUnattendedLocal(w.app, w.source.projectId, true, "test");
  receiveApproval(w.app, { id: card.id, answer: "approve", personId: w.owner.id,
    seenViewHash: card.viewHash, channel: "web", identityVerified: true });
  assert.equal(((await c.get(path)).json as { ok: boolean }).ok, false);
  applyApproval(w.app, card.id, "test");
  assert.equal(((await c.get(path)).json as { ok: boolean }).ok, true);
});
test("ORB-341 changing host during a fingerprint scan never trusts the previous host", async () => {
  const w = await world();
  injectTool(w.app, async () => {
    await configureSsh(w.app, w.source.id, { target: { ...w.input.connection.target, host: "other.internal" } }, w.owner.id);
    const stdout = `example.internal ssh-ed25519 ${KEY}\n`;
    return { started: true, exitCode: 0, stdout, stderr: "", timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
  });
  await assert.rejects(scanHost(w.app, w.source.id, w.owner.id, FP), /서버 주소가 바뀌었어요/);
  assert.equal(getSource(w.app, w.source.id).hostKey, null);
  assert.equal(getSource(w.app, w.source.id).pendingHost, null);
});
