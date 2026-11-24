import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import dns from "node:dns/promises";
import { once } from "node:events";
import { readFile, writeFile, unlink } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, type TestContext } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { listAudit } from "../../src/core/audit.ts";
import { getLocation } from "../../src/exec/index.ts";
import { prepareSshPin } from "../../src/exec/ssh-pin.ts";
import { getSource, injectTool } from "../../src/observe/index.ts";
import { setEstop } from "../../src/heartbeat/index.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject, setMember } from "../../src/org/projects.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);
const key = "AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const changedKey = key.slice(0, -3) + "BAA";
const fingerprint = "SHA256:" + createHash("sha256").update(Buffer.from(key, "base64")).digest("base64").replace(/=+$/, "");
const marker = "raw-fixture-reply password=private-fixture-value";

async function fixture(t: TestContext, host = "127.0.0.1", closed = false) {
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
  const saved = await api.post("/api/observe/sources", { projectId: project.id, agentId: agent.id, name: "server", connection: {
    kind: "ssh", target: { host, user: "operator", port, auth: { kind: "key-file", path: keyPath, passphrase: false } }, log: { kind: "tail", path: "/var/log/app", lines: 5 },
  } });
  assert.equal(saved.status, 200, saved.text);
  const id = (saved.json as { id: string }).id;
  const path = `/api/observe/sources/${id}`;
  const calls: string[] = [];
  const state = { key, reject: "", beforeScan: async () => {} };
  injectTool(app, async (cli, args, opts) => {
    assert.ok(opts.timeoutSec <= 20);
    const stage = cli === "ssh-keyscan" ? "hostkey" : args.at(-1) === "'true'" ? "auth" : "read";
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

const stepIds = ["resolve", "tcp", "hostkey", "auth", "read"];
type Reply = { steps: { step: string; state: string; reason: string; ms: number; hostKey?: { fingerprint: string } }[] };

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
