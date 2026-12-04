import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import test, { type TestContext } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { addSource, finishSshSource, getSource, injectTool, probeSshSource, readSource, scanHost } from "../../src/observe/index.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { listWork } from "../../src/org/work.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanup, memApp } from "../web/helpers.ts";

test.after(cleanup);
const key = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const fingerprint = "SHA256:" + createHash("sha256").update(Buffer.from(key, "base64")).digest("base64").replace(/=+$/, "");
const warning = "Warning: some journal files were not opened due to insufficient permissions.";
const serviceCommand = "'systemctl' '--no-pager' 'status' '--' 'app.service'";
const permissionReason = "log-permission-denied";
const permissionText = "못 읽음 - SSH 계정에 시스템 로그를 읽을 권한이 없어요. 서버에서 SSH 계정을 systemd-journal 그룹에 추가하거나 연결 설정에서 sudo로 읽기를 켜 주세요.";

async function fixture(t: TestContext, { sudo = false, setupPending = false } = {}) {
  const app = memApp({ vault: createMemoryVault(), now: () => new Date("2026-12-02T16:01:00Z") });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const agent = createAgent(app, { name: "monitor", role: "ops", projectId: project.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const tcp = createServer(socket => socket.end()).listen(0, "127.0.0.1");
  await once(tcp, "listening");
  t.after(() => new Promise<void>(resolve => tcp.close(() => resolve())));
  const { port } = tcp.address() as { port: number };
  const source = await addSource(app, {
    projectId: project.id, agentId: agent.id, name: "app", ...(setupPending ? { setupPending: true } : {}),
    metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 },
    connection: {
      kind: "ssh", sudo, log: { kind: "journalctl", service: "app", since: app.now().toISOString() },
      target: { host: "127.0.0.1", port, user: "operator", auth: { kind: "agent" } },
    },
  }, owner.id);
  const serviceReply = { exitCode: 0, stdout: "", stderr: "" };
  const calls: string[] = [];
  injectTool(app, async (cli, args) => {
    const reply = (stdout = "", stderr = "", exitCode = 0) => ({
      started: true, timedOut: false, truncated: false, exitCode, stdout, stderr, bytes: Buffer.from(stdout),
    });
    if (cli === "ssh-keyscan") return reply(`127.0.0.1 ssh-ed25519 ${key}\n`);
    assert.equal(cli, "ssh");
    assert.ok(args.includes("StrictHostKeyChecking=yes"));
    const command = args.at(-1)!;
    calls.push(command);
    if (command === "'true'") return reply();
    if (command === serviceCommand) return reply(serviceReply.stdout, serviceReply.stderr, serviceReply.exitCode);
    assert.match(command, sudo ? /^'sudo' '-n' 'journalctl' / : /^'journalctl' /);
    return reply(); // The observed journalctl exit was 0 with both streams empty.
  });
  await scanHost(app, source.id, owner.id, fingerprint);
  const probe = async () => (await probeSshSource(app, source.id, owner.id, { steps: true, read: true })).steps
    .find(step => step.step === "read");
  return { app, source, owner, serviceReply, calls, probe };
}

for (const { name, ...reply } of [
  { name: "stdout at exit 0", stdout: `● app.service\n${warning}\n` },
  { name: "stdout at exit 3", exitCode: 3, stdout: `Active: inactive (dead)\n${warning}\n` },
  { name: "stderr with an SSH notice and CRLF", stderr: `** WARNING: connection is not using a post-quantum key exchange algorithm.\r\n${warning.slice(0, -1)}\r\n` },
]) {
  test(`ORB-521 wizard read blocks on the service warning in ${name}`, async t => {
    const { probe, calls, serviceReply } = await fixture(t);
    Object.assign(serviceReply, reply);
    const read = await probe();
    assert.deepEqual([read?.state, read?.reason, read?.problemNext], ["blocked", permissionReason, "settings"]);
    assert.deepEqual(calls, ["'true'", serviceCommand]);
  });
}

test("ORB-521 regular read stores the permission reason without advancing the cursor or creating issues", async t => {
  const { app, source, calls, serviceReply } = await fixture(t);
  serviceReply.stdout = warning + "\n";
  const read = await readSource(app, source.id, false, "auto");
  assert.deepEqual([read.status, read.problemNext, read.problemReason, read.problem], ["unreadable", "settings", permissionReason, permissionText]);
  assert.equal(read.readResult, undefined);
  const stored = getSource(app, source.id);
  assert.deepEqual([stored.status, stored.problemNext, stored.problemReason], ["unreadable", "settings", permissionReason]);
  assert.equal(stored.lastReadAt, null);
  assert.deepEqual(stored.cursor, source.cursor);
  assert.deepEqual(listWork(app), []);
  assert.deepEqual(calls, [serviceCommand]);
});

test("ORB-521 first saved read stays pending if the service warning appears after the wizard probe", async t => {
  const { app, source, owner, calls, probe, serviceReply } = await fixture(t, { setupPending: true });
  assert.equal((await probe())?.state, "ok");
  calls.length = 0;
  serviceReply.stdout = warning + "\n";
  await assert.rejects(finishSshSource(app, source.id, owner.id), {
    code: "HOLD", message: permissionText, detail: { reason: permissionReason, next: "settings" },
  });
  const stored = getSource(app, source.id);
  assert.deepEqual([stored.setupPending, stored.status, stored.problemReason, stored.lastReadAt], [true, "unreadable", permissionReason, null]);
  assert.deepEqual(stored.cursor, source.cursor);
  assert.deepEqual(listWork(app), []);
  assert.deepEqual(calls, [serviceCommand]);
});

for (const scenario of [
  { name: "sudo enabled", sudo: true, stdout: warning + "\n" },
  { name: "no warning", sudo: false, stdout: "Active: active (running)\n" },
  { name: "the warning text inside a service log line", sudo: false, stdout: `Dec 04 10:15:00 fixture app[1]: ${warning}\n` },
]) {
  test(`ORB-521 reads the journal with ${scenario.name}`, async t => {
    const { app, source, probe, calls, serviceReply } = await fixture(t, scenario);
    serviceReply.stdout = scenario.stdout;
    const wizard = await probe();
    assert.deepEqual([wizard?.state, wizard?.reason], ["ok", "ok"]);
    const regular = await readSource(app, source.id, false, "auto");
    assert.equal(regular.status, "ok");
    assert.deepEqual(regular.readResult?.issueIds, []);
    const logCommand = scenario.sudo ? /^'sudo' '-n' 'journalctl' / : /^'journalctl' /;
    assert.equal(calls.length, 5);
    assert.deepEqual([calls[0], calls[1], calls[3]], ["'true'", serviceCommand, serviceCommand]);
    assert.match(calls[2]!, logCommand);
    assert.match(calls[4]!, logCommand);
  });
}

test("ORB-521 a missing service keeps its own reason even if the warning is present", async t => {
  const { probe, calls, serviceReply } = await fixture(t);
  Object.assign(serviceReply, { exitCode: 4, stdout: warning + "\n", stderr: "Unit app.service could not be found.\n" });
  const read = await probe();
  assert.deepEqual([read?.state, read?.reason, read?.problemNext], ["blocked", "service-not-found", "settings"]);
  assert.deepEqual(calls, ["'true'", serviceCommand]);
});
