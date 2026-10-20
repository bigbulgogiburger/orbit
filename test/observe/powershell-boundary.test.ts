import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import test from "node:test";
import { createVault, type VaultRun } from "../../src/vault/index.ts";

test("R2-C DPAPI child has a private cwd and explicit local cache even without LOCALAPPDATA", async () => {
  const root = resolve(import.meta.dirname, "../..");
  const home = await mkdtemp(join(root, ".orb52-native-test-"));
  const calls: { env: Record<string, string>; cwd: string | undefined }[] = [];
  try {
    const run = (async (_f, _a, env, _input, cwd?: string) => {
      calls.push({ env, cwd }); return { code: 0, stdout: "", stderr: "" };
    }) as VaultRun;
    const vault = createVault({ home, env: {}, platform: "win32", find: () => "fake-powershell", run });
    assert.equal((await vault.status()).ok, true);
    const child = calls[0]!;
    assert.ok(child.cwd && isAbsolute(child.cwd), "DPAPI must not inherit repository cwd");
    assert.ok(child.cwd.startsWith(home));
    assert.equal(child.env.LOCALAPPDATA, child.cwd);
    assert.ok(child.env.PSModuleAnalysisCachePath?.startsWith(child.cwd));
    assert.deepEqual(await readdir(root).then(files => files.filter(f => f === "Microsoft")), []);
  } finally { await rm(home, { recursive: true, force: true }); }
});
