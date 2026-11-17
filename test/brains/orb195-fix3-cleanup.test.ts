import assert from "node:assert/strict";
import { after, test } from "node:test";
import { listAudit } from "../../src/core/audit.ts";
import { one } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { saveBrain } from "../../src/brains/index.ts";
import { brainKeyPresence, clearBrainKey, setBrainKey } from "../../src/brains/secrets.ts";
import { cleanupDirs } from "./helpers.ts";
import { FAKE_KEY, productionApp, recordingVault } from "./orb195-helpers.ts";

after(cleanupDirs);
for (const recover of ["replace", "clear"] as const) test(`ORB-195-FIX3 failed write and refused delete retain the exact ref for ${recover} recovery`, async () => {
  const vault = recordingVault(); const app = productionApp({ vault });
  saveBrain(app, { name: "retained", kind: "claude-code", auth: { mode: "vault-key" } }, "test");
  let ref = "";
  app.vault = { ...vault, set: async (r, value) => { ref = r; await vault.set(r, value); throw new Error(FAKE_KEY); }, delete: async () => { throw new Error(FAKE_KEY); } };
  try {
    await assert.rejects(() => setBrainKey(app, "retained", FAKE_KEY, "test"), (e: unknown) => e instanceof OrbitError && e.code === "UNAVAILABLE" && /저장을 확인하지 못했어요/.test(e.message) && /시크릿 저장소에 남았을 수/.test(e.message) && !e.message.includes(FAKE_KEY));
    assert.equal(one<{ key_ref: string }>(app.db, "SELECT key_ref FROM brains WHERE name='retained'")?.key_ref, ref);
    assert.deepEqual([...vault.items], [ref]); assert.equal(await brainKeyPresence(app, "retained"), true);
    assert.ok(listAudit(app).some(a => a.action === "brain.secret.remaining" && (a.detail as { ref?: string }).ref === ref));
    assert.ok(!JSON.stringify(listAudit(app)).includes(FAKE_KEY));
    app.vault = vault;
    if (recover === "replace") { await setBrainKey(app, "retained", FAKE_KEY, "test"); assert.equal(vault.items.size, 1); assert.ok(!vault.items.has(ref)); }
    else { await clearBrainKey(app, "retained", "test"); assert.equal(vault.items.size, 0); assert.equal(await brainKeyPresence(app, "retained"), false); }
  } finally { app.db.close(); }
});

test("ORB-195-FIX3 failed write detaches only after its cleanup deletion succeeds", async () => {
  const vault = recordingVault(); const app = productionApp({ vault });
  saveBrain(app, { name: "retained", kind: "claude-code", auth: { mode: "vault-key" } }, "test");
  let ref = "";
  app.vault = { ...vault, set: async (r, value) => { ref = r; await vault.set(r, value); throw new Error(FAKE_KEY); } };
  const stop = vault.stopNext("delete");
  const pending = setBrainKey(app, "retained", FAKE_KEY, "test").then(() => null, (e: unknown) => e);
  try {
    await stop.entered;
    assert.equal(one<{ key_ref: string }>(app.db, "SELECT key_ref FROM brains WHERE name='retained'")?.key_ref, ref);
    assert.deepEqual([...vault.items], [ref]);
    stop.release(); const error = await pending;
    assert.ok(error instanceof OrbitError && error.code === "UNAVAILABLE" && /키를 다시 넣어/.test(error.message));
    assert.equal(one<{ key_ref: string | null }>(app.db, "SELECT key_ref FROM brains WHERE name='retained'")?.key_ref, null);
    assert.equal(vault.items.size, 0);
  } finally { stop.release(); await pending; app.db.close(); }
});
