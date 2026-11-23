import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { one, run } from "../../src/core/db.ts";
import { injectTool, observeTick, sourceReading } from "../../src/observe/index.ts";
import { secretRef } from "../../src/observe/secrets.ts";
import type { Source } from "../../src/observe/types.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { createMemoryVault, type Vault } from "../../src/vault/index.ts";
import { cleanup, client, login, memApp, serve } from "../web/helpers.ts";

after(cleanup);

const password = "Orb412FixturePassword";
const target = { host: "example.invalid", port: 22, user: "operator", auth: { kind: "password" } };

async function world(vault: Vault = createMemoryVault()) {
  const app = memApp({ vault });
  const owner = addPerson(app, { name: "owner" }, "test");
  const project = createProject(app, { name: "fixture" }, "test");
  const agent = createAgent(app, { name: "monitor", role: "ops", projectId: project.id }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const ws = await serve(app);
  const api = client(ws, await login(app, ws, owner.id));
  const create = (user: string, auth = target.auth) => api.post("/api/observe/sources", {
    name: "fixture", projectId: project.id, agentId: agent.id,
    connection: { kind: "ssh", target: { ...target, user, auth }, log: { kind: "journalctl", service: "app", since: new Date().toISOString() } },
  });
  return { app, api, create };
}

test("ORB-412 rejects an SSH username equal to the same source password when editing", async () => {
  const w = await world();
  const created = await w.create(target.user);
  assert.equal(created.status, 200, created.text);
  const path = `/api/observe/sources/${(created.json as Source).id}`;
  assert.equal((await w.api.put(`${path}/secret`, { field: "password", value: password })).status, 200);
  const response = await w.api.patch(path, { target: { ...target, user: password } });
  assert.equal(response.status, 400);
  assert.match(response.text, /시크릿 저장소/);
  assert.ok(!response.text.includes(password));
  const stored = one<{ data: string }>(w.app.db, "SELECT data FROM observe_sources")!.data;
  assert.ok(!stored.includes(password));
  const list = await w.api.get("/api/observe/sources");
  assert.equal(list.status, 200);
  assert.ok(!list.text.includes(password));
  assert.equal((await w.api.patch(path, { target: { ...target, user: "newoperator" } })).status, 200);
});

for (const operation of ["rotate", "clear"] as const) {
  test(`FX14a-3 holds SSH password ${operation} while a legacy username contains it`, async () => {
    const vault = createMemoryVault();
    const w = await world(vault);
    const { id } = (await w.create(target.user)).json as Source;
    const path = `/api/observe/sources/${id}`;
    assert.equal((await w.api.put(`${path}/secret`, { field: "password", value: password })).status, 200);
    run(w.app.db, "UPDATE observe_sources SET data = json_set(data, '$.connection.target.user', ?) WHERE id = ?", password, id);
    const replacement = "ReplacementQ7P9D8Other";
    const change = () => operation === "rotate" ? w.api.put(`${path}/secret`, { field: "password", value: replacement }) : w.api.del(`${path}/secret?field=password`);
    const before = one<{ n: number }>(w.app.db, "SELECT count(*) AS n FROM audit WHERE subject = ?", id);
    const held = await change();
    assert.equal(held.status, 409);
    assert.match(held.text, /사용자.*비밀번호.*사용자 이름을 고쳐/);
    assert.equal((held.json as { error: { detail: { field: string } } }).error.detail.field, "user");
    assert.ok(!held.text.includes(password));
    assert.equal(await vault.get(secretRef(id, "password")), password);
    assert.ok(!(await w.api.get("/api/observe/sources")).text.includes(password));
    assert.deepEqual(one(w.app.db, "SELECT count(*) AS n FROM audit WHERE subject = ?", id), before);
    assert.equal((await w.api.patch(path, { target: { ...target, user: "operator-fixed" } })).status, 200);
    assert.equal((await change()).status, 200);
    assert.equal(await vault.get(secretRef(id, "password")), operation === "clear" ? null : replacement);
    assert.ok(!(await w.api.get("/api/observe/sources")).text.includes(password));
  });
}

test("FX14a-4 edits and lists SSH sources without password refs when the vault is unavailable", async () => {
  const memory = createMemoryVault();
  let available = true;
  let passwordReads = 0;
  const w = await world({ ...memory, get: async ref => {
    if (ref.endsWith("/password")) passwordReads++;
    if (!available) throw new Error("fixture vault unavailable");
    return memory.get(ref);
  } });
  const created = await w.create("password-operator");
  assert.equal(created.status, 200);
  const passwordPath = `/api/observe/sources/${(created.json as Source).id}`;
  assert.equal((await w.api.put(`${passwordPath}/secret`, { field: "password", value: password })).status, 200);
  assert.equal((await w.api.patch(passwordPath, { target: { ...target, user: "password-operator", auth: { kind: "agent" } } })).status, 200);
  available = false;
  passwordReads = 0;
  const agent = await w.create("agent-operator", { kind: "agent" });
  assert.equal(agent.status, 200);
  const { id } = agent.json as Source;
  const saved = await w.api.patch(`/api/observe/sources/${id}`, { target: { ...target, user: "key-operator", auth: { kind: "key-file", path: "/tmp/orbit-key", passphrase: false } } });
  assert.equal(saved.status, 200);
  assert.equal(passwordReads, 0);
  const held = await w.api.patch(passwordPath, { target: { ...target, user: "changed", auth: { kind: "agent" } } });
  assert.equal(held.status, 409);
  const listed = await w.api.get("/api/observe/sources");
  assert.equal(listed.status, 200);
  const sources = (listed.json as { sources: Source[] }).sources;
  const user = (sourceId: string) => {
    const c = sources.find(s => s.id === sourceId)?.connection;
    return c?.kind === "ssh" && "user" in c.target ? c.target.user : null;
  };
  assert.equal(user((created.json as Source).id), "");
  assert.equal(user(id), "key-operator");
});

test("ORB-412 hides a legacy SSH password in source responses and still saves threshold changes", async () => {
  const memory = createMemoryVault();
  const w = await world(memory);
  const { id } = (await w.create(password)).json as Source;
  run(w.app.db, "UPDATE observe_sources SET password_ref = NULL WHERE id = ?", id);
  await memory.set(secretRef(id, "password"), password);
  const path = `/api/observe/sources/${id}`;
  injectTool(w.app, async () => ({
    started: true, exitCode: 0, stdout: "example.invalid ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n",
    stderr: "", timedOut: false, truncated: false, bytes: Buffer.alloc(0),
  }));
  const list = await w.api.get("/api/observe/sources");
  const connected = await w.api.post(`${path}/connect`, {});
  const saved = await w.api.patch(path, { metrics: { enabled: true, cpuPercent: 80, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 } });
  for (const response of [list, connected, saved]) {
    assert.equal(response.status, 200);
    assert.ok(!response.text.includes(password));
  }
  assert.equal((saved.json as Source).metrics?.cpuPercent, 80);
  assert.equal(one<{ user: string }>(w.app.db, "SELECT json_extract(data, '$.connection.target.user') AS user FROM observe_sources")?.user, password);
});

test("ORB-412 holds SSH user and authentication changes when reading the password fails", async () => {
  const memory = createMemoryVault();
  let readable = true;
  const w = await world({ ...memory, get: async ref => {
    if (!readable && ref.endsWith("/password")) throw new Error(password);
    return memory.get(ref);
  } });
  const { id } = (await w.create(target.user)).json as Source;
  const path = `/api/observe/sources/${id}`;
  assert.equal((await w.api.put(`${path}/secret`, { field: "password", value: password })).status, 200);
  const stored = () => one<{ data: string }>(w.app.db, "SELECT data FROM observe_sources")!.data;
  const previous = stored();
  readable = false;
  for (const next of [
    { ...target, auth: { kind: "agent" } },
    { ...target, user: password, auth: { kind: "agent" } },
    { ...target, user: "another-user" },
  ]) {
    const rejected = await w.api.patch(path, { target: next });
    assert.equal(rejected.status, 409);
    assert.match(rejected.text, /OS 자격 증명 저장소/);
    assert.ok(!rejected.text.includes(password));
    assert.equal(stored(), previous);
  }
  const saved = await w.api.patch(path, { metrics: { enabled: false, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 } });
  assert.equal(saved.status, 200);
  assert.equal((saved.json as Source).metrics?.enabled, false);
});

test("ORB-412 rechecks the source after a periodic read starts during a vault lookup", async () => {
  const memory = createMemoryVault();
  let entered!: () => void;
  let release!: (password: null) => void;
  const enteredLookup = new Promise<void>(resolve => { entered = resolve; });
  const releaseLookup = new Promise<null>(resolve => { release = resolve; });
  let wait = false;
  const w = await world({ ...memory, get: ref => {
    if (wait && ref.endsWith("/password")) {
      wait = false;
      entered();
      return releaseLookup;
    }
    return memory.get(ref);
  } });
  const { id } = (await w.create(target.user)).json as Source;
  const path = `/api/observe/sources/${id}`;
  run(w.app.db, "UPDATE observe_sources SET password_ref = NULL WHERE id = ?", id);
  run(w.app.db, "UPDATE observe_sources SET data = json_set(data, '$.hostKey', json(?)) WHERE id = ?",
    JSON.stringify({ key: "test-key", fingerprint: "test-fingerprint" }), id);
  wait = true;
  const save = w.api.patch(path, { target: { ...target, user: "other-user" } });
  let tick: ReturnType<typeof observeTick> | undefined;
  try {
    await Promise.race([enteredLookup, save.then(response => assert.fail(`PATCH completed before vault lookup (${response.status})`))]);
    tick = observeTick(w.app);
    assert.equal(sourceReading(w.app, id), true);
  } finally {
    release(null);
    await tick;
  }
  const response = await save;
  assert.equal(response.status, 409);
  assert.match(response.text, /읽는 중/);
  assert.equal(one<{ user: string }>(w.app.db, "SELECT json_extract(data, '$.connection.target.user') AS user FROM observe_sources")?.user, target.user);
});

test("ORB-412 checks both SSH wizard fields before the source POST", () => {
  const ui = readFileSync(new URL("../../ui/src/pages/observe.tsx", import.meta.url), "utf8");
  const submit = ui.slice(ui.indexOf("const submit = async"), ui.indexOf("created = true"));
  assert.match(submit, /f\.user\?\.trim\(\) === f\.password[\s\S]*?showErrors\(\{ user:[\s\S]*?post<Source>/);
});

test("ORB-412 checks the password ref for the generated source ID before creating", async () => {
  const vault = createMemoryVault();
  let lookedUp: string | undefined;
  const w = await world({ ...vault, get: async ref => { lookedUp = ref; return password; } });
  const response = await w.create(password);
  assert.equal(response.status, 400);
  assert.match(response.text, /시크릿 저장소/);
  assert.ok(!response.text.includes(password));
  assert.match(lookedUp ?? "", /^observe\/obs-[a-z0-9-]+\/password$/);
  assert.equal(one(w.app.db, "SELECT 1 FROM observe_sources"), undefined);
});

test("ORB-412 rejects later SSH password registration with field guidance and keeps the vault unchanged", async () => {
  const vault = createMemoryVault();
  const w = await world(vault);
  const created = await w.create(password);
  assert.equal(created.status, 200, created.text);
  const { id } = created.json as Source;
  const path = `/api/observe/sources/${id}/secret`;
  assert.equal((await w.api.put(path, { field: "password", value: "another-fixture" })).status, 200);
  const response = await w.api.put(path, { field: "password", value: password });
  assert.equal(response.status, 400);
  assert.match(response.text, /사용자 이름.*시크릿 저장소/);
  assert.ok(!response.text.includes(password));
  assert.equal(await vault.get(secretRef(id, "password")), "another-fixture");
});
