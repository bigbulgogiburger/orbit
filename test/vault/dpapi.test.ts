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
    // 있는 항목 덮어쓰기(화면의 '바꾸기') - 새 값이 읽히고 파일은 하나 그대로(UAT38: Replace 가 늘 실패해 금고가 잠김).
    await vault.set(ref, "fake-only-바꾼-값-0987654321");
    assert.equal(await vault.get(ref), "fake-only-바꾼-값-0987654321");
    assert.equal(readdirSync(dir).length, 1);
    assert.deepEqual(await vault.status(), { ok: true, backend: "dpapi" });
    await vault.delete(ref);
    assert.equal(await vault.get(ref), null);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    await vault.delete(ref);
  }
});

test("Windows 실제 DPAPI: 다른 프로세스(시크릿 저장소 둘)가 같은 항목을 동시에 덮어쓰고 읽어도 실패 0·마지막 값", { skip: process.platform !== "win32" }, async () => {
  const home = tmp("orbit-dpapi-race-");
  const ref = `orbit-test-race-${Date.now()}`;
  // 금고 둘 = 줄을 같이 서지 않는 두 프로세스(CLI·데몬)와 같다.
  const a = createVault({ home });
  const b = createVault({ home });
  try {
    await a.set(ref, "fake-race-value-00");
    // b 도 자기 시험을 먼저 끝내 둬야 a 의 쓰기와 b 의 읽기가 실제로 겹친다.
    assert.deepEqual(await b.status(), { ok: true, backend: "dpapi" });
    const r = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => [a.set(ref, `fake-race-value-${String(i + 1).padStart(2, "0")}`), b.get(ref)]).flat());
    assert.deepEqual(r.filter((x) => x.status === "rejected").map((x) => String((x as PromiseRejectedResult).reason)), []);
    for (const x of r) if (x.status === "fulfilled" && typeof x.value === "string") assert.match(x.value, /^fake-race-value-\d\d$/);
    assert.deepEqual(await a.status(), { ok: true, backend: "dpapi" });
    assert.deepEqual(await b.status(), { ok: true, backend: "dpapi" });
    assert.equal(await b.get(ref), "fake-race-value-10");
  } finally {
    await a.delete(ref).catch(() => {});
  }
});
