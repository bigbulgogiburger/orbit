import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveExecutable } from "../../src/runner/proc.ts";
import { withoutPath } from "./env.ts";

test("ORB-171: PATH의 모든 혼합 키를 지우고 입력·다른 환경 항목을 보존한다", () => {
  const env = Object.freeze({ Path: "first", path: "second", PaTh: "third", PATH: "last", PATHEXT: ".EXE;.COM", KEEP: "unchanged", UNSET: undefined });
  const before = { ...env };
  const result = withoutPath(env);
  assert.deepEqual(result, { PATH: "", PATHEXT: ".EXE;.COM", KEEP: "unchanged", UNSET: undefined });
  assert.notEqual(result, env);
  assert.deepEqual(env, before);
});

test("ORB-171: PATH가 없거나 이미 비어 있어도 새 환경에 빈 PATH 하나를 둔다", () => {
  for (const env of [{}, { PATH: "" }, { PATH: "old" }]) {
    const result = withoutPath(env);
    assert.deepEqual(result, { PATH: "" });
    assert.notEqual(result, env);
  }
});

test("ORB-171: Path의 가짜 CLI를 제거한다(Windows 회귀; POSIX도 resolver 자체는 대소문자 무시)", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "orbit-without-path-"));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const exe = join(dir, process.platform === "win32" ? "fakecli.exe" : "fakecli");
  writeFileSync(exe, "", { mode: 0o755 });
  const env = { Path: dir };
  // 파일 탐색만 한다. POSIX 환경변수 이름의 동등성이나 실행 성공을 주장하지 않는다.
  assert.equal(resolveExecutable("fakecli", env), exe, "양성 대조: 같은 환경에서 가짜 파일을 찾는다");
  assert.equal(resolveExecutable("fakecli", withoutPath(env)), null, "Path의 가짜 실행 파일이 새어 나왔다");
});
