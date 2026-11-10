import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { saveBrain } from "../../src/brains/index.ts";
import { brainKeyPresence, clearBrainKey, setBrainKey } from "../../src/brains/secrets.ts";
import { listAudit } from "../../src/core/audit.ts";
import { one } from "../../src/core/db.ts";
import { createVault, VAULT_FAIL_HOLD_MS, type VaultRun } from "../../src/vault/index.ts";
import { cleanupDirs } from "../brains/helpers.ts";
import { FAKE_KEY, productionApp } from "../brains/orb195-helpers.ts";

after(cleanupDirs);
test("ORB-195-FIX3 actual DPAPI failed set retains its ref through hold, then replacement and clear leave zero old files", { skip: process.platform !== "win32" }, async () => {
  const app = productionApp(); let clock = 1000000; let failOnce = true; let written = false; let ref = "";
  const ops: string[] = [];
  const runner: VaultRun = async (file, args, env, stdin, cwd) => {
    const { op } = JSON.parse(stdin) as { op: string }; ops.push(op);
    const result = await new Promise<{ code: number; stdout: string; stderr: string }>(done => {
      const child = execFile(file, args, { cwd, env, encoding: "utf8", windowsHide: true, timeout: 15000, maxBuffer: 262144 }, (error, stdout, stderr) => done({ code: error === null ? 0 : typeof error.code === "number" ? error.code : -1, stdout, stderr }));
      child.stdin?.on("error", () => {}); child.stdin?.end(stdin);
    });
    if (op === "set" && failOnce) { failOnce = false; written = result.code === 0; return { ...result, code: 1 }; }
    return result;
  };
  const vault = createVault({ home: app.home, env: app.env, now: () => clock, run: runner });
  app.vault = { ...vault, set: (r, value) => { ref = r; return vault.set(r, value); } };
  saveBrain(app, { name: "dpapi-fixture", kind: "claude-code", auth: { mode: "vault-key" } }, "test");
  const rowRef = () => one<{ key_ref: string | null }>(app.db, "SELECT key_ref FROM brains WHERE name='dpapi-fixture'")?.key_ref;
  try {
    await assert.rejects(() => setBrainKey(app, "dpapi-fixture", FAKE_KEY, "test"));
    assert.equal(written, true); assert.deepEqual(ops, ["status", "set"]);
    assert.equal(rowRef(), ref); assert.equal(readdirSync(join(app.home, "vault")).length, 1);
    assert.equal(await brainKeyPresence(app, "dpapi-fixture"), null, "held vault reports unknown, never an invented absence");
    assert.ok(listAudit(app).some(a => a.action === "brain.secret.remaining"));
    clock += VAULT_FAIL_HOLD_MS + 1;
    assert.equal(await brainKeyPresence(app, "dpapi-fixture"), true);
    const old = ref; await setBrainKey(app, "dpapi-fixture", FAKE_KEY, "test");
    assert.notEqual(ref, old); assert.equal(rowRef(), ref); assert.equal(await vault.get(old), null);
    assert.equal(readdirSync(join(app.home, "vault")).length, 1);
    await clearBrainKey(app, "dpapi-fixture", "test");
    assert.equal(rowRef(), null); assert.equal(await brainKeyPresence(app, "dpapi-fixture"), false);
    assert.deepEqual(readdirSync(join(app.home, "vault")), []);
  } finally {
    clock += VAULT_FAIL_HOLD_MS + 1;
    if (ref) await vault.delete(ref).catch(() => {});
    app.db.close();
  }
});
