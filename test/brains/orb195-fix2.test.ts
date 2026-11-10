import assert from "node:assert/strict";
import { after, mock, test } from "node:test";
import { makeApp } from "../../src/core/app.ts";
import { one, openDb, run } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { getBrain, parseProfile, runBrain, saveBrain } from "../../src/brains/index.ts";
import { orbitConfig } from "../../src/brains/orbit.ts";
import { nextBrainTimestamp } from "../../src/brains/registry.ts";
import { brainKeyPresence, isBrainKeyRef, newBrainKeyRef, saveBrainWithSecrets, setBrainKey, storedBrainKey } from "../../src/brains/secrets.ts";
import { validateRef } from "../../src/vault/index.ts";
import { brainBody, envNameOf } from "../../ui/src/lib/brains.ts";
import type { Brain } from "../../ui/src/lib/types.ts";
import { cleanupDirs } from "./helpers.ts";
import { aText, mockApi } from "./mock-api.ts";
import { FAKE_KEY, latch, productionApp, recordingVault } from "./orb195-helpers.ts";

after(cleanupDirs);
const Y_KEY = "different-destination-fixture-key-y-9876543210";
const input = (url: string) => ({ name: "raced", kind: "orbit", model: "fixture", auth: { mode: "vault-key" }, options: { api: "anthropic", baseUrl: url } });
function world() {
  const vault = recordingVault(); const a = productionApp({ disk: true, vault });
  const b = makeApp({ home: a.home, db: openDb(a.home), env: a.env, vault });
  const row = () => one<{ profile: string; key_ref: string | null; updated_at: string }>(a.db, "SELECT profile,key_ref,updated_at FROM brains WHERE name='raced'")!;
  const assertItems = () => assert.deepEqual([...vault.items].sort(), row().key_ref ? [row().key_ref] : []);
  return { a, b, vault, row, assertItems, close: () => { b.db.close(); a.db.close(); } };
}
const conflict = (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT";

test("ORB-195-FIX2 late X writer cannot overwrite or erase the successful Y key", async () => {
  const api = await mockApi(() => ({ json: aText("fixture") })); const w = world();
  saveBrain(w.a, input("https://x.example.invalid"), "test");
  const stop = w.vault.stopNext("set", "after");
  const pending = setBrainKey(w.a, "raced", FAKE_KEY, "test").then(() => null, (e: unknown) => e);
  try {
    await stop.entered;
    const y = await saveBrainWithSecrets(w.b, input(api.url), "other");
    await setBrainKey(w.b, "raced", Y_KEY, "other");
    const yRef = w.row().key_ref;
    stop.release(); assert.ok(conflict(await pending));
    assert.equal(w.row().key_ref, yRef, "losing writer must not detach the winner");
    w.assertItems();
    const result = await runBrain(w.b, y, { cwd: w.a.home, prompt: "fixture" });
    assert.equal(result.outcome, "completed");
    assert.ok(api.calls.length === 1 && api.calls[0]?.headers["x-api-key"] === Y_KEY, "only Y's key may reach Y");
  } finally { stop.release(); await pending; w.close(); await api.close(); }
});

test("ORB-195-FIX2 paused X write arrives after Y succeeds; Y never receives X's key", async () => {
  const api = await mockApi(() => ({ json: aText("fixture") })); const w = world();
  saveBrain(w.a, input("https://x.example.invalid"), "test");
  const stop = w.vault.stopNext("set"); const arrived = w.vault.stopNext("set", "after");
  const pending = setBrainKey(w.a, "raced", FAKE_KEY, "test").then(() => null, (e: unknown) => e);
  try {
    await stop.entered; const y = await saveBrainWithSecrets(w.b, input(api.url), "other");
    await setBrainKey(w.b, "raced", Y_KEY, "other");
    stop.release(); await arrived.entered;
    const result = await runBrain(w.b, y, { cwd: w.a.home, prompt: "fixture" });
    assert.equal(result.outcome, "completed");
    assert.ok(api.calls.filter(call => call.headers["x-api-key"] === Y_KEY).length >= 1);
    assert.equal(api.calls.filter(call => call.headers["x-api-key"] === FAKE_KEY).length, 0);
    arrived.release(); assert.ok(conflict(await pending));
    w.assertItems();
  } finally { stop.release(); arrived.release(); await pending; w.close(); await api.close(); }
});

test("ORB-195-FIX2 snapshot authorizes its own profile, never a stale getBrain result", async () => {
  const api = await mockApi(() => ({ json: aText("fixture") })); const w = world();
  try {
    const x = saveBrain(w.a, input(api.url), "test"); await setBrainKey(w.a, "raced", FAKE_KEY, "test");
    const oldRaw = w.row().profile;
    await saveBrainWithSecrets(w.b, input("https://y.example.invalid"), "other"); await setBrainKey(w.b, "raced", Y_KEY, "other");
    // FIX1의 목적지 검사에만 옛 읽기 결과를 주고, snapshot/after는 현재 Y를 읽게 한다.
    const prepare = w.a.db.prepare.bind(w.a.db);
    const trap = mock.method(w.a.db, "prepare", (sql: string) => {
      const statement = prepare(sql);
      if (sql === "SELECT name, profile FROM brains ORDER BY name") mock.method(statement, "all", () => [{ name: "raced", profile: oldRaw }]);
      return statement;
    });
    try {
      const result = await runBrain(w.a, x, { cwd: w.a.home, prompt: "fixture" });
      assert.equal(result.outcome, "unavailable"); assert.equal(api.calls.length, 0);
    } finally { trap.mock.restore(); }
  } finally { w.close(); await api.close(); }
});

test("ORB-195-FIX2 vault read paused while destination changes holds X before any HTTP request", async () => {
  const api = await mockApi(() => ({ json: aText("fixture") })); const w = world();
  const x = saveBrain(w.a, input(api.url), "test"); await setBrainKey(w.a, "raced", FAKE_KEY, "test");
  const stop = w.vault.stopNext("get"); const pending = runBrain(w.a, x, { cwd: w.a.home, prompt: "fixture" });
  try {
    await stop.entered; await saveBrainWithSecrets(w.b, input("https://y.example.invalid"), "other"); await setBrainKey(w.b, "raced", Y_KEY, "other");
    stop.release(); assert.equal((await pending).outcome, "unavailable"); assert.equal(api.calls.length, 0); w.assertItems();
  } finally { stop.release(); await pending; w.close(); await api.close(); }
});

test("ORB-195-FIX2 detached ref cleanup cannot delete a newly committed key", async () => {
  const api = await mockApi(() => ({ json: aText("fixture") })); const w = world();
  saveBrain(w.a, input("https://x.example.invalid"), "test"); await setBrainKey(w.a, "raced", FAKE_KEY, "test");
  const pre = w.vault.stopNext("delete", "after"); let post: ReturnType<typeof w.vault.stopNext> | undefined;
  const pending = saveBrainWithSecrets(w.a, input(api.url), "test");
  try {
    await pre.entered; await setBrainKey(w.b, "raced", FAKE_KEY, "other"); post = w.vault.stopNext("delete"); pre.release();
    await post.entered;
    assert.equal(w.row().key_ref, null);
    await setBrainKey(w.b, "raced", Y_KEY, "other"); const yRef = w.row().key_ref;
    post.release(); await pending;
    assert.equal(w.row().key_ref, yRef); w.assertItems();
    const result = await runBrain(w.b, getBrain(w.b, "raced"), { cwd: w.a.home, prompt: "fixture" });
    assert.equal(result.outcome, "completed"); assert.ok(api.calls[0]?.headers["x-api-key"] === Y_KEY);
  } finally { pre.release(); post?.release(); await pending.catch(() => {}); w.close(); await api.close(); }
});

test("ORB-195-FIX2 failed set after reservation leaves NULL reference and no vault items", async () => {
  const w = world(); saveBrain(w.a, input("https://x.example.invalid"), "test");
  try {
    await setBrainKey(w.a, "raced", FAKE_KEY, "test");
    w.a.vault = { ...w.vault, set: async (ref, value) => { await w.vault.set(ref, value); throw new Error(FAKE_KEY); } };
    await assert.rejects(() => setBrainKey(w.a, "raced", Y_KEY, "test"), (e: unknown) => e instanceof OrbitError && e.code === "UNAVAILABLE" && /키를 다시 넣어/.test(e.message));
    assert.equal(w.row().key_ref, null); w.assertItems();
  } finally { w.close(); }
});

test("ORB-195-FIX2 stop after old deletion and before reservation leaves a missing value and execution unavailable", async () => {
  const w = world(); saveBrain(w.a, input("https://x.example.invalid"), "test");
  try {
    await setBrainKey(w.a, "raced", FAKE_KEY, "test"); const ref = w.row().key_ref;
    w.a.vault = { ...w.vault, delete: async ref => { await w.vault.delete(ref); throw new Error(FAKE_KEY); } };
    await assert.rejects(() => setBrainKey(w.a, "raced", Y_KEY, "test"));
    assert.equal(w.row().key_ref, ref); assert.equal(w.vault.items.size, 0);
    assert.equal(await brainKeyPresence(w.a, "raced"), false);
    assert.equal((await runBrain(w.a, getBrain(w.a, "raced"), { cwd: w.a.home, prompt: "fixture" })).outcome, "unavailable");
  } finally { w.close(); }
});

test("ORB-195-FIX2 timestamps distinguish the same millisecond and a backwards clock", () => {
  let clock = new Date("2026-11-10T00:00:00Z"); const app = productionApp({ now: () => clock });
  try {
    const first = nextBrainTimestamp(app); const second = nextBrainTimestamp(app, first);
    assert.equal(Date.parse(second), Date.parse(first) + 1);
    clock = new Date("2020-01-01T00:00:00Z"); assert.equal(Date.parse(nextBrainTimestamp(app, second)), Date.parse(second) + 1);
  } finally { app.db.close(); }
});

test("ORB-195-FIX2 old orbit env profile keeps its actual default key on a label-only UI save", () => {
  const stored = { name: "old-env", kind: "orbit", auth: { mode: "env" }, envAllow: ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"], options: { api: "anthropic" }, label: "fixture", model: "fixture", permission: "read-only", timeoutSec: 900 } as Brain;
  const env = envNameOf(stored);
  const body = brainBody(stored, { name: stored.name, kind: stored.kind, mode: "env", env, keyEnv: "ANTHROPIC_API_KEY", api: "anthropic", baseUrl: "", label: "new label", model: "fixture", permission: "read-only", timeout: "900" });
  assert.equal(env, "ANTHROPIC_API_KEY"); assert.equal((body.options as { keyEnv: string }).keyEnv, "ANTHROPIC_API_KEY");
  const config = orbitConfig(parseProfile(body)); assert.ok(!("error" in config));
  if (!("error" in config)) assert.equal(config.keyEnv, "ANTHROPIC_API_KEY");
});

test("ORB-195-FIX2 immutable references are fresh, exact, bounded and reject legacy or foreign refs before reading", async () => {
  const w = world();
  try {
    const name = "a".repeat(40); const ref = newBrainKeyRef(name);
    assert.notEqual(newBrainKeyRef(name), ref); assert.equal(isBrainKeyRef(name, ref), true); assert.doesNotThrow(() => validateRef(ref));
    for (const invalid of [`brain/${name}/api-key`, ref + "a", ref.slice(0, -1), newBrainKeyRef("another"), `brain/${name}/api-key/${"A".repeat(24)}`]) {
      assert.equal(isBrainKeyRef(name, invalid), false);
      await assert.rejects(() => storedBrainKey(w.a, name, invalid), (e: unknown) => e instanceof OrbitError && e.code === "UNAVAILABLE" && /참조가 두뇌와 맞지/.test(e.message));
    }
    assert.equal(w.vault.calls.filter(c => c.op === "get").length, 0);
  } finally { w.close(); }
});

test("ORB-195-FIX2 a lost reservation CAS never detaches another writer's successful key", async () => {
  const w = world(); saveBrain(w.a, input("https://x.example.invalid"), "test");
  const entered = latch(), release = latch();
  w.a.vault = { ...w.vault, status: async () => { entered.resolve(); await release.promise; return w.vault.status(); } };
  const pending = setBrainKey(w.a, "raced", FAKE_KEY, "test").then(() => null, (e: unknown) => e);
  try {
    await entered.promise; await saveBrainWithSecrets(w.b, input("https://y.example.invalid"), "other"); await setBrainKey(w.b, "raced", Y_KEY, "other");
    const ref = w.row().key_ref; release.resolve(); assert.ok(conflict(await pending)); assert.equal(w.row().key_ref, ref); w.assertItems();
    assert.equal(w.vault.calls.filter(c => c.op === "set").length, 1);
  } finally { release.resolve(); await pending; w.close(); }
});

test("ORB-195-FIX2 failure before vault writing clears the reservation without leaving an orphan", async () => {
  const w = world(); saveBrain(w.a, input("https://x.example.invalid"), "test");
  try {
    let reserved = false;
    w.a.vault = { ...w.vault, set: async () => { reserved = w.row().key_ref !== null; throw new Error(FAKE_KEY); } };
    await assert.rejects(() => setBrainKey(w.a, "raced", FAKE_KEY, "test"));
    assert.equal(reserved, true); assert.equal(w.row().key_ref, null); w.assertItems();
  } finally { w.close(); }
});

test("ORB-195-FIX2 post-write confirmation error removes only its own value and leaves a missing reference closed", async () => {
  const w = world(); saveBrain(w.a, input("https://x.example.invalid"), "test");
  const prepare = w.a.db.prepare.bind(w.a.db);
  const trap = mock.method(w.a.db, "prepare", (sql: string) => {
    if (sql === "SELECT key_ref FROM brains WHERE name = ?") throw new Error(FAKE_KEY);
    return prepare(sql);
  });
  try {
    try {
      await assert.rejects(() => setBrainKey(w.a, "raced", FAKE_KEY, "test"), (e: unknown) => e instanceof OrbitError && e.code === "UNAVAILABLE" && !e.message.includes(FAKE_KEY));
      assert.ok(w.row().key_ref); assert.equal(w.vault.items.size, 0);
    } finally { trap.mock.restore(); }
    assert.equal(await brainKeyPresence(w.a, "raced"), false);
  } finally { w.close(); }
});

test("ORB-195-FIX2 orbit env key validation rejects invalid new settings and keeps old rows readable", () => {
  const w = world();
  try {
    for (const keyEnv of ["MY_UNKNOWN_KEY", "OPENAI_API_KEY", 42]) {
      const body = { name: "raced", kind: "orbit", model: "fixture", auth: { mode: "env" }, envAllow: ["ANTHROPIC_API_KEY"], options: { keyEnv } };
      assert.throws(() => parseProfile(body), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT");
      run(w.a.db, "INSERT OR REPLACE INTO brains(name,profile,created_at,updated_at) VALUES('raced',?,'fixture','fixture')", JSON.stringify(body));
      const p = getBrain(w.a, "raced"); assert.equal(p.options.keyEnv, undefined);
      const config = orbitConfig(p); assert.ok(!("error" in config));
    }
    assert.equal(parseProfile({ name: "valid", kind: "orbit", auth: { mode: "env" }, envAllow: ["DEEPSEEK_API_KEY"], options: { keyEnv: "DEEPSEEK_API_KEY" } }).options.keyEnv, "DEEPSEEK_API_KEY");
  } finally { w.close(); }
});

test("ORB-195-FIX2 default Anthropic normalization preserves a vault ref on UI label save", async () => {
  const w = world();
  try {
    const p = saveBrain(w.a, { name: "raced", kind: "orbit", model: "fixture", auth: { mode: "vault-key" } }, "test");
    await setBrainKey(w.a, "raced", FAKE_KEY, "test"); const before = w.row().key_ref;
    const body = brainBody(p as Brain, { name: p.name, kind: p.kind, mode: "vault-key", env: "", keyEnv: "ANTHROPIC_API_KEY", api: "anthropic", baseUrl: "", label: "new label", model: p.model, permission: p.permission, timeout: "" });
    await saveBrainWithSecrets(w.a, body, "test"); assert.equal(w.row().key_ref, before); w.assertItems();
  } finally { w.close(); }
});
