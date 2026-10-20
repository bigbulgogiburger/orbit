import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";
import { makeApp } from "../../src/core/app.ts";
import { openDb } from "../../src/core/db.ts";
import { askpass, privateDirectory, protectKey, removePrivate } from "../../src/observe/credentials.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { createVault } from "../../src/vault/index.ts";

test("R2-C actual ACL/compiler/DPAPI children leave caller and repository without cache files", { skip: process.platform !== "win32" }, async () => {
  const repo = resolve(import.meta.dirname, "../..");
  const caller = await mkdtemp(join(repo, ".orb52-cache-caller-"));
  const home = await mkdtemp(join(repo, ".orb52-cache-home-"));
  const before = (await readdir(repo)).sort();
  const oldCwd = process.cwd();
  const env = { ...childEnv(process.env), HOME: home, USERPROFILE: home,
    APPDATA: home, LOCALAPPDATA: ".", TEMP: home, TMP: home };
  const app = makeApp({ home, db: openDb(":memory:"), env });
  try {
    process.chdir(caller);
    const dir = await privateDirectory(app);
    await writeFile(join(dir, "identity"), "fake-key-for-acl-only");
    await protectKey(app, join(dir, "identity"), dir);
    const helper = await askpass(app, dir, "fake-compiler-only-value");
    await helper.close();
    await removePrivate(app, dir, "unused");
    const vault = createVault({ home, env });
    const ref = `orbit-test-observe-${Date.now()}`;
    assert.deepEqual(await vault.status(), { ok: true, backend: "dpapi" });
    try {
      await vault.set(ref, "fake-cache-boundary-value");
      assert.equal(await vault.get(ref), "fake-cache-boundary-value");
    } finally { await vault.delete(ref); }
    assert.equal(await vault.get(ref), null);
    assert.deepEqual(await readdir(caller), [], "caller acquired native cache files");
    assert.deepEqual((await readdir(repo)).sort(), before, "repository acquired native cache files");
    assert.deepEqual(await readdir(join(home, "observe-tmp")), []);
    assert.deepEqual(await readdir(join(home, "vault-tmp")), []);
    assert.deepEqual(await readdir(join(home, "vault")), []);
  } finally {
    process.chdir(oldCwd);
    app.db.close();
    for (const dir of [caller, home]) {
      assert.ok(dir.startsWith(repo + "\\"));
      await rm(dir, { recursive: true, force: true });
    }
  }
});
