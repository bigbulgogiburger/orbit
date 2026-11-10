import assert from "node:assert/strict";
import { after, test } from "node:test";
import { makeApp } from "../../src/core/app.ts";
import { one, openDb } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { getBrain, runBrain, saveBrain } from "../../src/brains/index.ts";
import { brainKeyPresence, clearBrainKey, deleteBrainWithSecrets, saveBrainWithSecrets, setBrainKey } from "../../src/brains/secrets.ts";
import { listAudit } from "../../src/core/audit.ts";
import { cleanupDirs } from "./helpers.ts";
import { aText, mockApi } from "./mock-api.ts";
import { FAKE_KEY, modelFixture, productionApp, recordingVault } from "./orb195-helpers.ts";

after(cleanupDirs);
function latch() { let resolve!: () => void; const promise = new Promise<void>(r => { resolve = r; }); return { promise, resolve }; }
const input = (extra: Record<string, unknown> = {}) => ({ name: "raced", kind: "claude-code", auth: { mode: "vault-key" }, ...extra });
function world() {
  const vault = recordingVault();
  const a = productionApp({ disk: true, vault });
  const b = makeApp({ home: a.home, db: openDb(a.home), env: a.env, vault });
  const ref = () => one<{ key_ref: string | null }>(a.db, "SELECT key_ref FROM brains WHERE name='raced'")?.key_ref;
  return { a, b, vault, ref, close: () => { b.db.close(); a.db.close(); } };
}

test("ORB-195-race key set: another App changes provider during vault.set; CAS rejects and no Codex child starts", async () => {
  const w = world(); const entered = latch(), release = latch();
  const cli = modelFixture("codex");
  saveBrain(w.a, input(), "test");
  w.a.vault = { ...w.vault, set: async (ref, value) => { entered.resolve(); await release.promise; await w.vault.set(ref, value); } };
  const pending = setBrainKey(w.a, "raced", FAKE_KEY, "test").then(() => null, (e: unknown) => e);
  try {
    await entered.promise;
    await saveBrainWithSecrets(w.b, input({ kind: "codex", cli: cli.cli }), "other");
    release.resolve();
    const error = await pending;
    assert.ok(error instanceof OrbitError && error.code === "CONFLICT", "stale key storage must conflict");
    assert.equal(w.ref(), null);
    assert.deepEqual([...w.vault.items], []);
    const result = await runBrain(w.b, getBrain(w.b, "raced"), { cwd: cli.cwd, prompt: "fixture" });
    assert.equal(result.outcome, "unavailable");
    assert.equal(cli.traces().length, 0);
  } finally { release.resolve(); await pending; w.close(); }
});

test("ORB-195-race profile save: key rotation completes during pre-cleanup; transaction detaches it and post-cleanup removes it", async () => {
  const w = world(); const entered = latch(), release = latch();
  saveBrain(w.a, input(), "test"); await setBrainKey(w.a, "raced", FAKE_KEY, "test");
  let first = true;
  w.a.vault = { ...w.vault, delete: async ref => { await w.vault.delete(ref); if (first) { first = false; entered.resolve(); await release.promise; } } };
  const pending = saveBrainWithSecrets(w.a, input({ kind: "codex" }), "test");
  try {
    await entered.promise;
    await setBrainKey(w.b, "raced", FAKE_KEY, "other");
    release.resolve(); await pending;
    assert.equal(getBrain(w.a, "raced").kind, "codex");
    assert.equal(w.ref(), null);
    assert.deepEqual([...w.vault.items], [], "rotated item must not be left behind silently");
  } finally { release.resolve(); await pending.catch(() => {}); w.close(); }
});

test("ORB-195-race destination: baseUrl and cli edits remove keys; model, label and timeouts preserve keys", async () => {
  const w = world();
  try {
    const base = input({ kind: "orbit", model: "fixture", options: { api: "anthropic", baseUrl: "https://a.example.invalid" } });
    saveBrain(w.a, base, "test"); await setBrainKey(w.a, "raced", FAKE_KEY, "test");
    await saveBrainWithSecrets(w.b, { ...base, model: "other", label: "renamed", timeoutSec: 60 }, "other");
    assert.equal(await brainKeyPresence(w.a, "raced"), true);
    await saveBrainWithSecrets(w.b, { ...base, options: { api: "anthropic", baseUrl: "https://b.example.invalid" } }, "other");
    assert.equal(await brainKeyPresence(w.a, "raced"), false);
    await saveBrainWithSecrets(w.b, input({ cli: modelFixture("claude-code").cli }), "other");
    await setBrainKey(w.a, "raced", FAKE_KEY, "test");
    await saveBrainWithSecrets(w.b, input({ cli: modelFixture("claude-code").cli }), "other");
    assert.equal(await brainKeyPresence(w.a, "raced"), false);
  } finally { w.close(); }
});

test("ORB-195-race stale HTTP profile: delete/recreate at B cannot send B's key to old A; fresh and execution-only copies work", async () => {
  const a = await mockApi(() => ({ json: aText("fixture") }));
  const b = await mockApi(() => ({ json: aText("fixture") }));
  const w = world();
  try {
    const old = saveBrain(w.a, input({ kind: "orbit", model: "fixture", options: { api: "anthropic", baseUrl: a.url } }), "test");
    await setBrainKey(w.a, "raced", FAKE_KEY, "test");
    await deleteBrainWithSecrets(w.b, "raced", "other");
    const fresh = await saveBrainWithSecrets(w.b, input({ kind: "orbit", model: "fixture", options: { api: "anthropic", baseUrl: b.url } }), "other");
    await setBrainKey(w.b, "raced", FAKE_KEY, "other");
    const vault = w.a.vault; let reads = 0;
    w.a.vault = { ...vault, get: async ref => { reads++; return vault.get(ref); } };
    const held = await runBrain(w.a, old, { cwd: w.a.home, prompt: "fixture" });
    assert.equal(held.outcome, "unavailable"); assert.equal(reads, 0);
    assert.equal(a.calls.length, 0); assert.equal(b.calls.length, 0);
    const ready = await runBrain(w.a, { ...fresh, options: { ...fresh.options, noTools: true, diagnosis: true } }, { cwd: w.a.home, prompt: "fixture" });
    assert.equal(ready.outcome, "completed"); assert.equal(a.calls.length, 0); assert.equal(b.calls.length, 1);
  } finally { w.close(); await a.close(); await b.close(); }
});

test("ORB-195-race stale CLI profile: old executable gets neither a vault read nor any child; fresh executable works", async () => {
  const w = world(); const a = modelFixture("claude-code"), b = modelFixture("claude-code");
  try {
    const old = saveBrain(w.a, input({ cli: a.cli }), "test"); await setBrainKey(w.a, "raced", FAKE_KEY, "test");
    await deleteBrainWithSecrets(w.b, "raced", "other");
    const fresh = await saveBrainWithSecrets(w.b, input({ cli: b.cli }), "other"); await setBrainKey(w.b, "raced", FAKE_KEY, "other");
    const vault = w.a.vault; let reads = 0;
    w.a.vault = { ...vault, get: async ref => { reads++; return vault.get(ref); } };
    const held = await runBrain(w.a, old, { cwd: a.cwd, prompt: "fixture" });
    assert.equal(held.outcome, "unavailable"); assert.equal(reads, 0); assert.equal(a.traces().length, 0); assert.equal(b.traces().length, 0);
    assert.equal((await runBrain(w.a, fresh, { cwd: b.cwd, prompt: "fixture" })).outcome, "completed");
    assert.ok(b.traces().length > 0);
  } finally { w.close(); }
});

for (const deleting of [false, true]) test(`ORB-195-race ${deleting ? "delete" : "clear"}: another App rebinds during vault deletion; the new key survives the conflict`, async () => {
  const w = world(); const entered = latch(), release = latch(); const cli = modelFixture("codex");
  saveBrain(w.a, input(), "test"); await setBrainKey(w.a, "raced", FAKE_KEY, "test");
  let first = true;
  w.a.vault = { ...w.vault, delete: async ref => { await w.vault.delete(ref); if (first) { first = false; entered.resolve(); await release.promise; } } };
  const pending = (deleting ? deleteBrainWithSecrets(w.a, "raced", "test") : clearBrainKey(w.a, "raced", "test")).then(() => null, (e: unknown) => e);
  try {
    await entered.promise;
    await saveBrainWithSecrets(w.b, input({ kind: "codex", cli: cli.cli }), "other");
    await setBrainKey(w.b, "raced", FAKE_KEY, "other");
    const freshRef = w.ref();
    release.resolve(); const error = await pending;
    assert.ok(error instanceof OrbitError && error.code === "CONFLICT");
    assert.equal(getBrain(w.b, "raced").kind, "codex");
    assert.equal(w.ref(), freshRef);
    assert.deepEqual([...w.vault.items], [freshRef]);
    assert.equal((await runBrain(w.b, getBrain(w.b, "raced"), { cwd: cli.cwd, prompt: "fixture" })).outcome, "completed");
    assert.ok(cli.traces().some(t => t.keys.includes("CODEX_API_KEY")));
  } finally { release.resolve(); await pending; w.close(); }
});

for (const deleting of [false, true]) test(`ORB-195-race pending set: ${deleting ? "delete" : "clear"} invalidates a delayed writer from another App`, async () => {
  const w = world(); const entered = latch(), release = latch();
  saveBrain(w.a, input(), "test");
  w.a.vault = { ...w.vault, set: async (ref, value) => { entered.resolve(); await release.promise; await w.vault.set(ref, value); } };
  const pending = setBrainKey(w.a, "raced", FAKE_KEY, "test").then(() => null, (e: unknown) => e);
  try {
    await entered.promise;
    if (deleting) await deleteBrainWithSecrets(w.b, "raced", "other");
    else await clearBrainKey(w.b, "raced", "other");
    release.resolve(); const error = await pending;
    assert.ok(error instanceof OrbitError && error.code === "CONFLICT");
    assert.ok(w.ref() == null);
    assert.deepEqual([...w.vault.items], []);
  } finally { release.resolve(); await pending; w.close(); }
});

test("ORB-195-race cleanup failure: a detached reference remains unusable and the orphan is audited", async () => {
  const w = world(); const entered = latch(), release = latch(); const cli = modelFixture("codex");
  saveBrain(w.a, input(), "test"); await setBrainKey(w.a, "raced", FAKE_KEY, "test");
  let calls = 0;
  w.a.vault = { ...w.vault, delete: async ref => {
    if (++calls === 1) { await w.vault.delete(ref); entered.resolve(); await release.promise; }
    else throw new Error(FAKE_KEY);
  } };
  const pending = saveBrainWithSecrets(w.a, input({ kind: "codex", cli: cli.cli }), "test");
  try {
    await entered.promise; await setBrainKey(w.b, "raced", FAKE_KEY, "other"); const orphan = w.ref(); release.resolve(); await pending;
    assert.equal(w.ref(), null);
    assert.ok(orphan); assert.deepEqual([...w.vault.items], [orphan]);
    assert.ok(listAudit(w.a).some(a => a.action === "brain.secret.remaining"));
    assert.ok(!JSON.stringify(listAudit(w.a)).includes(FAKE_KEY));
    assert.equal((await runBrain(w.a, getBrain(w.a, "raced"), { cwd: cli.cwd, prompt: "fixture" })).outcome, "unavailable");
    assert.equal(cli.traces().length, 0);
  } finally { release.resolve(); await pending.catch(() => {}); w.close(); }
});
