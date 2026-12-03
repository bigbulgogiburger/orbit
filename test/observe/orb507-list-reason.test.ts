import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { one, run } from "../../src/core/db.ts";
import { setEstop } from "../../src/heartbeat/index.ts";
import { injectTool, readSource } from "../../src/observe/index.ts";
import type { Source } from "../../src/observe/types.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { reapRuns } from "../../src/org/runs.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { cleanup, client, clock, login, memApp, serve } from "../web/helpers.ts";

test.after(cleanup);
const key = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const fingerprint = "SHA256:" + createHash("sha256").update(Buffer.from(key, "base64")).digest("base64").replace(/=+$/, "");

test("ORB-507 the source list reason follows the key that was read", async () => {
  const time = clock();
  const app = memApp({ now: time.now, vault: createMemoryVault() });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const agent = createAgent(app, { name: "monitor", role: "ops", projectId: project.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const keyPath = join(app.home, "fixture private key.pem");
  writeFileSync(keyPath, "-----BEGIN OPENSSH PRIVATE KEY-----\nZml4dHVyZQ==\n-----END OPENSSH PRIVATE KEY-----\n");
  let expectedKeyPath = keyPath;
  let rejected = false;
  let logCalls = 0;
  let pauseLog: (() => Promise<void>) | undefined;
  injectTool(app, async (cli, args) => {
    const stdout = cli === "ssh-keyscan" ? `fixture ssh-ed25519 ${key}\n` : "";
    if (cli === "ssh") {
      assert.ok(args.includes("StrictHostKeyChecking=yes"));
      assert.equal(args[args.indexOf("-i") + 1], expectedKeyPath);
      assert.match(args.at(-1)!, /^'tail'/);
      logCalls++;
      await pauseLog?.();
    }
    const denied = cli === "ssh" && rejected;
    return { started: true, exitCode: denied ? 255 : 0, stdout, stderr: denied ? `Load key "${expectedKeyPath}": bad permissions\n` : "",
      timedOut: false, truncated: false, bytes: Buffer.from(stdout) };
  });
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const auth = { kind: "key-file", path: keyPath, passphrase: false } as const;
  const saved = await api.post("/api/observe/sources", { name: "fixture", projectId: project.id, agentId: agent.id,
    metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 },
    connection: { kind: "ssh", target: { host: "fixture.internal", port: 22, user: "operator", auth },
      log: { kind: "tail", path: "/var/log/app", lines: 5 } } });
  assert.equal(saved.status, 200, saved.text);
  const { id } = saved.json as Source;
  const verified = await api.post(`/api/observe/sources/${id}/connect`, { expectedFingerprint: fingerprint });
  assert.equal(verified.status, 200, verified.text);
  assert.equal((verified.json as Source).status, "ok");
  const listed = async () => {
    const list = await api.get("/api/observe/sources");
    assert.equal(list.status, 200, list.text);
    const row = (list.json as { sources: Source[] }).sources.find(s => s.id === id);
    assert.ok(row);
    return row;
  };
  const stored = () => JSON.parse(one<{ data: string }>(app.db, "SELECT data FROM observe_sources WHERE id = ?", id)!.data);

  rejected = true;
  assert.equal((await readSource(app, id, false, "auto")).status, "unreadable");
  const blocked = await listed();
  assert.equal(blocked.status, "unreadable");
  assert.equal(blocked.problemNext, "settings");
  assert.equal(blocked.problemCode, null);
  assert.equal(blocked.problem, "못 읽음 - 다른 계정도 키 파일을 읽을 수 있어서 SSH가 거절했어요. 이 PC의 내 계정만 키 파일을 읽을 수 있게 권한을 바꿔 주세요.");
  assert.ok(blocked.connection.kind === "ssh" && "auth" in blocked.connection.target);
  assert.deepEqual(blocked.connection.target.auth, auth);
  assert.equal(blocked.problemReason, "key-permissions");
  assert.equal(stored().problemReason, "key-permissions");

  rejected = false;
  assert.equal((await readSource(app, id, false, "auto")).status, "ok");
  const recovered = await listed();
  assert.deepEqual([recovered.problem, recovered.problemNext, recovered.problemReason], [null, null, null]);
  assert.equal(stored().problemReason, null);
  assert.equal(logCalls, 3);

  run(app.db, "UPDATE observe_sources SET data = json_remove(data, '$.problemReason') WHERE id = ?", id);
  assert.equal((await listed()).problemReason, null, "old rows have no stored reason");
  run(app.db, "UPDATE observe_sources SET data = json_set(data, '$.problemReason', ?) WHERE id = ?", "unknown fixture value", id);
  assert.equal((await listed()).problemReason, null, "the list only exposes known reasons");

  rejected = true;
  await readSource(app, id, false, "auto");
  assert.equal((await listed()).problemReason, "key-permissions");
  const sourcePath = `/api/observe/sources/${id}`;
  const target = { host: "fixture.internal", port: 22, user: "operator", auth };
  const unchanged = await api.patch(sourcePath, { target });
  assert.equal(unchanged.status, 200, unchanged.text);
  assert.equal((await listed()).problemReason, "key-permissions");

  const replacementPath = join(app.home, "replacement private key.pem");
  writeFileSync(replacementPath, "-----BEGIN OPENSSH PRIVATE KEY-----\ncmVwbGFjZW1lbnQ=\n-----END OPENSSH PRIVATE KEY-----\n");
  const replacementAuth = { ...auth, path: replacementPath };
  assert.equal(typeof stored().lastProbeAt, "string", "the verified connection has a probe time");
  const beforePatch = logCalls;
  const changed = await api.patch(sourcePath, { target: { ...target, auth: replacementAuth } });
  assert.equal(changed.status, 200, changed.text);
  const replaced = await listed();
  assert.ok(replaced.connection.kind === "ssh" && "auth" in replaced.connection.target);
  assert.deepEqual(replaced.connection.target.auth, replacementAuth);
  assert.equal(logCalls, beforePatch, "saving and listing the replacement key did not call SSH");
  assert.equal(replaced.problemReason, null, "the replacement key has not been rejected");
  assert.equal(stored().lastProbeAt, undefined, "a probe of the old connection is not evidence for the new one");
  assert.equal(stored().problemReason, null);
  assert.deepEqual([replaced.status, replaced.problem, replaced.problemNext], [blocked.status, blocked.problem, blocked.problemNext]);

  expectedKeyPath = replacementPath;
  assert.equal((await readSource(app, id, false, "auto")).problemReason, "key-permissions");

  // An expired run no longer blocks edits, even if its SSH result has not arrived.
  let entered!: () => void;
  let release!: () => void;
  const logStarted = new Promise<void>(resolve => { entered = resolve; });
  const logPaused = new Promise<void>(resolve => { release = resolve; });
  pauseLog = () => { entered(); return logPaused; };
  const lateRead = readSource(app, id, false, "auto");
  try {
    await Promise.race([logStarted, lateRead.then(() => assert.fail("read finished before entering SSH"))]);
    time.advance(121_000);
    assert.deepEqual(reapRuns(app).map(r => r.outcome), ["lease-expired"]);
    const restored = await api.patch(sourcePath, { target });
    assert.equal(restored.status, 200, restored.text);
  } finally {
    release();
    await lateRead;
  }
  assert.equal((await listed()).problemReason, null, "a late rejection cannot set a reason for the restored key");
  // 늦은 거절은 자기 키(replacement)를 함께 적어 두므로, 지금 키(원래 키)의 권한 명령으로 이어지지 않는다(ORB-507).
  assert.ok(stored().problemReason === null || stored().problemKeyPath === replacementPath);
  run(app.db, "UPDATE observe_sources SET data = json_set(data, '$.problemReason', 'key-permissions', '$.problemKeyPath', ?) WHERE id = ?", replacementPath, id);
  assert.equal((await listed()).problemReason, null, "a rejection recorded for another key is not listed for the current key");
  run(app.db, "UPDATE observe_sources SET data = json_set(data, '$.problemKeyPath', ?) WHERE id = ?", keyPath, id);
  assert.equal((await listed()).problemReason, "key-permissions", "the same key's rejection is listed");

  pauseLog = undefined;
  expectedKeyPath = keyPath;
  assert.equal((await readSource(app, id, false, "auto")).problemReason, "key-permissions");
  setEstop(app, { on: true, by: "test" });
  assert.equal((await readSource(app, id, false, "auto")).status, "stopped");
  assert.equal((await listed()).problemReason, null);
  assert.equal(stored().problemReason, null);

  run(app.db, "UPDATE observe_sources SET data = json_set(data, '$.status', ?, '$.problem', ?, '$.problemReason', ?) WHERE id = ?",
    "unreadable", "못 읽음 - 서버 지문을 먼저 확인하세요", "key-permissions", id);
  assert.equal((await api.post(`/api/observe/sources/${id}/scan-host`)).status, 200);
  assert.equal((await api.post(`/api/observe/sources/${id}/confirm-host`, { fingerprint })).status, 200);
  const confirmed = await listed();
  assert.deepEqual([confirmed.status, confirmed.problem, confirmed.problemReason], ["new", null, null]);
  assert.equal(stored().problemReason, null);
});
