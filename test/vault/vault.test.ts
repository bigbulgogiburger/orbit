import assert from "node:assert/strict";
import test, { after } from "node:test";
import { tmp, cleanupAll } from "../runner/helpers.ts";
after(cleanupAll);
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createMemoryVault, createVault, type VaultRun } from "../../src/vault/index.ts";

test("금고: ref 검증·set/get/delete·없는 backend 는 저장 거절", async () => {
  const vault = createMemoryVault();
  await vault.set("tracker/trk-test/token", "fake-token-value");
  assert.equal(await vault.get("tracker/trk-test/token"), "fake-token-value");
  await vault.delete("tracker/trk-test/token");
  assert.equal(await vault.get("tracker/trk-test/token"), null);
  for (const ref of ["../x", "Tracker/x", "a//b", "a/../b", "a".repeat(161)])
    await assert.rejects(vault.set(ref, "fake"));
  const missing = createVault({ home: tmp("orbit-vault-mock-"), platform: "linux", env: {}, find: () => null });
  assert.equal((await missing.status()).ok, false);
  await assert.rejects(missing.set("orbit-test-missing", "fake"));
});

for (const platform of ["win32", "darwin", "linux"] as const) test(`가짜 ${platform} 도구: 실제 자식 argv·env 비밀 0, stdin 으로만 전달, 실패 진단도 비밀 0`, async () => {
  const secret = 'fake-tool-secret-한글-"-0123456789\nPEM-line';
  const parentSecret = "fake-parent-secret-0123456789";
  const calls: { argv: string[]; env: Record<string, string>; stdin: string }[] = [];
  const runner: VaultRun = async (file, args, env, stdin) => {
    const got = await new Promise<string>((done, fail) => {
      const p = execFile(process.execPath, [fileURLToPath(new URL("tool-shim.mjs", import.meta.url)), file, ...args], { env, encoding: "utf8", windowsHide: true }, (err, out) => err ? fail(err) : done(out));
      p.stdin?.end(stdin);
    });
    calls.push(JSON.parse(got));
    return { code: 0, stdout: "", stderr: "" };
  };
  const v = createVault({ home: tmp("orbit-vault-mock-"), platform, env: { ...process.env, ORBIT_FAKE_TOKEN: parentSecret, GH_TOKEN: parentSecret }, find: () => `fake-${platform}-tool`, run: runner });
  await v.set("orbit-test-tool", secret);
  const actualSet = calls.at(-1)!;
  assert.ok(actualSet.stdin.includes(platform === "win32" ? JSON.stringify(secret).slice(1, -1) : Buffer.from(secret).toString("base64")));
  for (const c of calls) for (const s of [secret, parentSecret, Buffer.from(secret).toString("base64")]) {
    assert.equal(c.argv.join("\0").includes(s), false);
    assert.equal(Object.values(c.env).join("\0").includes(s), false);
  }
  if (platform === "win32") {
    assert.ok(actualSet.argv.includes("-NoProfile") && actualSet.argv.includes("-NonInteractive") && actualSet.argv.includes("-EncodedCommand"));
    assert.ok(!Buffer.from(actualSet.argv.at(-1)!, "base64").toString("utf16le").includes(secret));
  }
  if (platform === "darwin") assert.deepEqual(actualSet.argv.slice(1), ["-i"]);
  const failed = createVault({ home: tmp("orbit-vault-mock-"), platform, env: {}, find: () => "fake-tool", run: async (_f, _a, _e, input) => ({ code: input.includes("fake-failure") || platform !== "win32" ? 1 : 0, stdout: "", stderr: `fake-failure-secret-123456789` }) });
  await assert.rejects(failed.set("orbit-test-failure", "fake-failure-secret-123456789"), (e: Error) => !e.message.includes("fake-failure"));
  assert.equal((await failed.status()).ok, false);
});

test("OS 읽기·지우기·없는 항목·잘못된 암호문을 구분하고 실패를 닫는다", async () => {
  let stored = false;
  const value = "fake-roundtrip-한글\nkey";
  const run: VaultRun = async (_f, _a, _e, stdin) => {
    const q = JSON.parse(stdin) as { op: string };
    if (q.op === "set") stored = true;
    if (q.op === "delete") stored = false;
    return { code: q.op === "get" && !stored ? 3 : 0, stdout: q.op === "get" && stored ? Buffer.from(value).toString("base64") : "", stderr: "" };
  };
  const v = createVault({ home: tmp("orbit-vault-mock-"), platform: "win32", env: {}, find: () => "fake-powershell", run });
  assert.equal(await v.get("orbit-test-roundtrip"), null);
  await v.set("orbit-test-roundtrip", value);
  assert.equal(await v.get("orbit-test-roundtrip"), value);
  await v.delete("orbit-test-roundtrip");
  assert.equal(await v.get("orbit-test-roundtrip"), null);
  const corrupt = createVault({ home: tmp("orbit-vault-mock-"), platform: "win32", env: {}, find: () => "fake-powershell", run: async (_f, _a, _e, stdin) => ({ code: 0, stdout: JSON.parse(stdin).op === "get" ? "not base64!" : "", stderr: "" }) });
  await assert.rejects(corrupt.get("orbit-test-corrupt"));
  assert.equal((await corrupt.status()).ok, false);
});
