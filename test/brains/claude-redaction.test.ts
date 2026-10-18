// Claude finalError 의 subtype·빈 오류 본문 대체·result 도 리뷰와 같은 정리/가림 순서를 따른다.
import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { claudeAdapter } from "../../src/brains/claude.ts";
import { variantsOf } from "../../src/runner/secrets.ts";
import { cleanupDirs, profile, tmpDir } from "./helpers.ts";

after(cleanupDirs);

function fixture(cwd: string, final: Record<string, unknown>): string {
  const script = join(cwd, "fixture.mjs");
  writeFileSync(script, `process.stdin.resume(); process.stdin.on("end", () => console.log(${JSON.stringify(JSON.stringify({ type: "result", ...final }))}));\n`);
  const cli = join(cwd, process.platform === "win32" ? "fixture.cmd" : "fixture");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  return cli;
}

const fields = [
  { name: "subtype", limit: 40, final: (s: string) => ({ subtype: s, is_error: false, result: "" }) },
  { name: "subtype fallback", limit: 40, final: (s: string) => ({ subtype: s, is_error: true, result: "" }) },
  { name: "result", limit: 300, final: (s: string) => ({ subtype: "success", is_error: true, api_error_status: 404, result: s }) },
] as const;
const whitespaceForms = [
  { name: "newline", value: "\n" },
  { name: "tab", value: "\t" },
  { name: "spaces", value: "   " },
] as const;

for (const field of fields) for (const form of whitespaceForms) for (const position of [0, field.limit - 16, field.limit + 8]) {
  test(`reject: ORB91-r3 brain ${field.name} ${form.name} boundary ${position}`, async () => {
    const secret = `orb91_fixture secret_${"z".repeat(field.limit === 40 ? 4 : 60)}`;
    const cwd = tmpDir();
    const text = `${"a".repeat(position)}${secret.replace(" ", form.value)}`;
    const r = await claudeAdapter.run(profile({ cli: fixture(cwd, field.final(text)) }), { prompt: "fixture", cwd }, { ...process.env, ORBIT_REVIEW_FIXTURE_SECRET: secret });
    assert.equal(r.outcome, "failed");
    assert.ok(r.error);
    assert.match(r.error, /^claude/);
    for (let i = 0; i <= secret.length - 8; i++) assert.equal(r.error.includes(secret.slice(i, i + 8)), false, `error: 비밀의 8자 조각 노출: offset ${i}`);
    // r4 결정: 모델이 바꾼 원문 로그의 조각은 한계이며, 정리가 복원한 오류 글은 위에서 계속 검사한다.
    for (const form of variantsOf(secret)) assert.equal(r.log.includes(form), false, "원래 비밀 값이 로그에 남았다");
    assert.doesNotMatch(r.error, /[\p{Cc}\p{Cf}]/u);
    assert.equal(r.error.includes("   "), false);
    assert.ok(r.error.length <= 350);
  });
}

test("reject: ORB91-r3 brain literal subtype is masked before truncation", async () => {
  const secret = `orb91_fixture_secret_${"z".repeat(60)}`;
  const cwd = tmpDir();
  const r = await claudeAdapter.run(profile({ cli: fixture(cwd, { subtype: secret, is_error: false, result: "" }) }), { prompt: "fixture", cwd }, { ...process.env, ORBIT_REVIEW_FIXTURE_SECRET: secret });
  assert.equal(r.outcome, "failed");
  assert.equal(r.error, "claude: ***");
});
