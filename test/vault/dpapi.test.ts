import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { createVault } from "../../src/vault/index.ts";
import { powershellEnv } from "../../src/runner/powershell.ts";
import { tmp, cleanupAll } from "../runner/helpers.ts";
after(cleanupAll);

test("Windows 실제 CurrentUser DPAPI: orbit-test ref 쓰기→읽기→지우기, 디스크 평문 0·사용자 전용 ACL", { skip: process.platform !== "win32" }, async () => {
  const home = tmp("orbit-dpapi-test-");
  const ref = `orbit-test-${Date.now()}`;
  const value = "fake-only-실제-DPAPI-roundtrip\n" + "PEM-test-line-1234567890\n".repeat(180);
  const vault = createVault({ home });
  try {
    assert.deepEqual(await vault.status(), { ok: true, backend: "dpapi" });
    await vault.set(ref, value);
    const dir = join(home, "vault");
    const files = readdirSync(dir);
    assert.equal(files.length, 1);
    assert.equal(readFileSync(join(dir, files[0]!)).includes(Buffer.from(value)), false);
    assert.equal(await vault.get(ref), value);
    const script = "$q=[Console]::In.ReadToEnd(); $acl=Get-Acl -LiteralPath $q; $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; if (!$acl.AreAccessRulesProtected) {exit 1}; foreach($r in $acl.Access) {if($r.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -ne $sid) {exit 2}}; [Console]::Out.Write('current-user-only')";
    const result = await new Promise<string>((done, fail) => {
      const p = execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { cwd: home, env: powershellEnv(process.env, home), windowsHide: true, encoding: "utf8", timeout: 20_000 }, (e, out) => e ? fail(e) : done(out));
      p.stdin?.end(dir);
    });
    assert.equal(result, "current-user-only");
    await vault.delete(ref);
    assert.equal(await vault.get(ref), null);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    await vault.delete(ref);
  }
});
