// npm이 bin shebang의 CR을 고쳐 묶음과 설치본이 달라지지 않도록, Windows 체크아웃 변환 자체를 확인한다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

test("ORB-150 autocrlf=true 체크아웃에서도 bin/ 파일은 CR 없이 LF로 나온다", () => {
  const files = execFileSync("git", ["ls-tree", "-r", "--name-only", "-z", "HEAD", "--", "bin/"], { cwd: ROOT, encoding: "utf8", windowsHide: true }).split("\0").filter(Boolean);
  assert.ok(files.includes("bin/orbit.mjs"), "시험 전제: 배포 런처를 포함한 bin 파일을 찾았다");
  for (const file of files) {
    // HEAD 블롭에 현재 작업 폴더의 .gitattributes를 적용한다. 이미 LF인 작업 사본만 읽으면 규칙 제거를 놓친다.
    const bytes = execFileSync("git", ["-c", "core.autocrlf=true", "cat-file", "--filters", `HEAD:${file}`], { cwd: ROOT, windowsHide: true });
    assert.equal(bytes.includes(13), false, `${file}: autocrlf=true 체크아웃에 CR이 있다`);
  }
});
