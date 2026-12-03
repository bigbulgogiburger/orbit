import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import test, { type TestContext } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { addSource, finishSshSource, getSource, injectTool, probeSshSource, readSource, scanHost } from "../../src/observe/index.ts";
import type { Connection } from "../../src/observe/types.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { listRuns } from "../../src/org/runs.ts";
import { listWork } from "../../src/org/work.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanup, memApp } from "../web/helpers.ts";

test.after(cleanup);
const key = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const fingerprint = "SHA256:" + createHash("sha256").update(Buffer.from(key, "base64")).digest("base64").replace(/=+$/, "");
const hint = "Hint: You are currently not seeing messages from other users and the system.\n";
const denied = "No journal files were opened due to insufficient permissions.\n";
const partial = '{"MESSAGE":"ERROR only part of the journal is visible","__REALTIME_TIMESTAMP":"1796227200000000"}\n';

async function fixture(t: TestContext, { kind = "journalctl", sudo = false, setupPending = false }: {
  kind?: "journalctl" | "tail" | "docker-logs"; sudo?: boolean; setupPending?: boolean;
}) {
  const app = memApp({ vault: createMemoryVault(), now: () => new Date("2026-12-02T16:01:00Z") });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const agent = createAgent(app, { name: "monitor", role: "ops", projectId: project.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const tcp = createServer(socket => socket.end()).listen(0, "127.0.0.1");
  await once(tcp, "listening");
  t.after(() => new Promise<void>(resolve => tcp.close(() => resolve())));
  const { port } = tcp.address() as { port: number };
  const since = app.now().toISOString();
  const log: Extract<Connection, { kind: "ssh" }>["log"] = kind === "journalctl" ? { kind, service: "app", since }
    : kind === "docker-logs" ? { kind, container: "app", since } : { kind, path: "/var/log/app", lines: 5 };
  const source = await addSource(app, {
    projectId: project.id, agentId: agent.id, name: "app", ...(setupPending ? { setupPending: true } : {}),
    metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 },
    connection: { kind: "ssh", sudo, log,
      target: { host: "127.0.0.1", port, user: "operator", auth: { kind: "agent" } } },
  }, owner.id);
  const reply = { exitCode: 0, stdout: "", stderr: "" };
  const logCalls: string[] = [];
  const remoteLog = kind === "docker-logs" ? "'docker' 'logs'" : `'${kind}'`;
  injectTool(app, async (cli, args) => {
    const command = args.at(-1)!;
    const base = { started: true, timedOut: false, truncated: false };
    if (cli === "ssh-keyscan") {
      const stdout = `127.0.0.1 ssh-ed25519 ${key}\n`;
      return { ...base, exitCode: 0, stdout, stderr: "", bytes: Buffer.from(stdout) };
    }
    assert.equal(cli, "ssh");
    assert.ok(args.includes("StrictHostKeyChecking=yes"));
    if (command === "'true'" || command.startsWith("'systemctl'")) {
      return { ...base, exitCode: 0, stdout: "", stderr: "", bytes: Buffer.alloc(0) };
    }
    assert.ok(command.startsWith(sudo ? `'sudo' '-n' ${remoteLog}` : remoteLog), command);
    logCalls.push(command);
    return { ...base, ...reply, bytes: Buffer.from(reply.stdout) };
  });
  await scanHost(app, source.id, owner.id, fingerprint);
  return { app, source, owner, reply, logCalls };
}

const cases: readonly {
  name: string; stderr?: string; stdout?: string; exitCode?: number; blocked?: boolean;
  kind?: "tail" | "docker-logs"; sudo?: boolean;
}[] = [
  { name: "exit 0 with the journal visibility Hint", stderr: hint, blocked: true },
  { name: "exit 0 with no journal files opened", stderr: denied, blocked: true },
  { name: "exit 1 with no journal files opened", stderr: denied, exitCode: 1, blocked: true },
  { name: "exit 0 with no Hint or output" },
  { name: "sudo journal read with exit 0 and no Hint", sudo: true, stdout: partial },
  { name: "partial journal output with a Hint", stdout: partial, stderr: hint, blocked: true },
  { name: "permission wording in journal stdout", stdout: hint + denied },
  { name: "permission wording in tail stderr", kind: "tail", stderr: hint + denied },
  { name: "permission wording in Docker stderr", kind: "docker-logs", stderr: hint + denied },
];

for (const scenario of cases) {
  test(`ORB-506 wizard and regular read handle ${scenario.name}`, async t => {
    const { app, source, owner, reply, logCalls } = await fixture(t, scenario);
    reply.exitCode = scenario.exitCode ?? 0;
    reply.stdout = scenario.stdout ?? "";
    reply.stderr = scenario.stderr ?? "";
    const { steps } = await probeSshSource(app, source.id, owner.id, { steps: true, read: true });
    const log = steps.find(step => step.step === "read");
    const regular = await readSource(app, source.id, false, "auto");
    assert.equal(logCalls.length, 2, "both paths actually ran the log command");
    if (scenario.blocked) {
      assert.deepEqual([log?.state, log?.reason, log?.problemNext], ["blocked", "log-permission-denied", "settings"]);
      assert.equal(regular.status, "unreadable");
      assert.equal(regular.problemNext, "settings");
      assert.match(regular.problem ?? "", /systemd-journal.*sudo/);
      assert.equal(regular.readResult, undefined);
      const stored = getSource(app, source.id);
      assert.equal(stored.lastReadAt, null);
      assert.deepEqual(stored.cursor, source.cursor);
      assert.equal(stored.problemReason, "log-permission-denied");
      assert.deepEqual(listWork(app), []);
      assert.deepEqual(listRuns(app).map(r => r.outcome), ["unreadable", "unreadable"]);
    } else {
      assert.deepEqual([log?.state, log?.reason], ["ok", "ok"]);
      assert.equal(regular.status, "ok");
      assert.ok(regular.readResult);
      assert.ok(getSource(app, source.id).lastReadAt);
      if (scenario.sudo) assert.equal(regular.readResult.created, 1);
    }
  });
}

test("ORB-506 a permission change before the first saved read returns HOLD with the same recovery reason", async t => {
  const { app, source, owner, reply } = await fixture(t, { setupPending: true });
  assert.equal((await probeSshSource(app, source.id, owner.id, { read: true })).steps.at(-1)?.state, "ok");
  reply.stderr = hint;
  await assert.rejects(finishSshSource(app, source.id, owner.id), {
    code: "HOLD", detail: { reason: "log-permission-denied", next: "settings" },
  });
  const stored = getSource(app, source.id);
  assert.equal(stored.status, "unreadable");
  assert.equal(stored.setupPending, true);
  assert.equal(stored.lastReadAt, null);
});
