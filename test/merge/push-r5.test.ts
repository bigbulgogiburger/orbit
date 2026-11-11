// 원격 push R5 — 가장자리 2건: (F1) git-lfs 가 읽는 비정규 포인터도 포인터로 본다(넉넉하게, 거절 쪽) · (F2) 로컬 경로 판정은 플랫폼에 따라(POSIX 의 c:/x 는 scp 꼴 원격).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { driveRelative, isLfsPointer, isLocalPath, lfsInUseFor, pinLocalPath } from "../../src/merge/push.ts";
import { git } from "../../src/runner/git.ts";
import { tmp } from "../runner/helpers.ts";
import { IDENTITY } from "./helpers.ts";

const OIDLINE = `oid sha256:${"c".repeat(64)}`;
const V1 = "version https://git-lfs.github.com/spec/v1";
/** git-lfs 가 읽는 포인터 변형들 — 정규형과 비정규형. */
const VARIANTS: Record<string, string> = {
  정규형: `${V1}\n${OIDLINE}\nsize 12\n`,
  "앞 빈 줄": `\n${V1}\n${OIDLINE}\nsize 12\n`,
  "앞 공백": `  ${V1}\n  ${OIDLINE}\n  size 12\n`,
  CRLF: `${V1}\r\n${OIDLINE}\r\nsize 12\r\n`,
  "키 순서 바뀜": `${V1}\nsize 12\n${OIDLINE}\n`,
  "확장 줄": `${V1}\next-0-foo sha256:${"d".repeat(64)}\n${OIDLINE}\nsize 12\n`,
  hawser: `version https://hawser.github.com/spec/v1\n${OIDLINE}\nsize 12\n`,
};

function lfsAvailable(): boolean {
  const r = spawnSync("git", ["lfs", "version"], { encoding: "utf8" });
  return r.status === 0;
}

test("ORB-199-R5 F1 비정규 포인터: git-lfs 가 포인터로 읽는 변형(앞 빈 줄·앞 공백·CRLF·키 순서·확장 줄·hawser)을 모두 포인터로 본다 — 이 PC git-lfs 와 대조", () => {
  const lfs = lfsAvailable();
  const accepted: string[] = [];
  for (const [name, body] of Object.entries(VARIANTS)) {
    assert.equal(isLfsPointer(Buffer.from(body)), true, `우리 판정이 ${name} 을 포인터로 보지 않았다`);
    if (lfs) {
      const r = spawnSync("git", ["lfs", "pointer", "--check", "--stdin"], { input: body, encoding: "utf8" });
      if (r.status === 0) accepted.push(name);
    }
  }
  // git-lfs 가 포인터로 읽는 것은 모두 우리도 포인터로 본다(위 단언) — git-lfs 가 이 PC 에 있으면 그 목록이 비지 않아야 대조가 의미 있다.
  if (lfs) assert.ok(accepted.includes("정규형") && accepted.length >= 2, `git-lfs 대조가 의미 없다: ${accepted.join(",")}`);
  // 포인터가 아닌 것
  assert.equal(isLfsPointer(Buffer.from("hello\nworld\n")), false);
  assert.equal(isLfsPointer(Buffer.from(`${V1}\nsize 12\n`)), false, "oid 줄 없음");
  assert.equal(isLfsPointer(Buffer.from(`${OIDLINE}\nsize 12\n`)), false, "규격 줄 없음");
  assert.equal(isLfsPointer(Buffer.from(`${VARIANTS.정규형}${"x".repeat(1100)}`)), false, "1024 초과");
});

test("ORB-199-R5 F1 리뷰 재현: 앞 빈 줄 포인터를 담은 commit 을 올리면 LFS(LFS_NOT_SUPPORTED 길) — 새 브랜치·원격 끝 위 모두", async () => {
  const dir = tmp("orbit-push-r5-");
  git(dir, ["init", "-q", "-b", "main"]);
  const commit = (msg: string): string => { git(dir, ["add", "-A"]); git(dir, ["commit", "-q", "--allow-empty", "-m", msg], { configs: IDENTITY }); return git(dir, ["rev-parse", "HEAD"]).trim(); };
  writeFileSync(join(dir, "a.txt"), "a\n");
  const c0 = commit("c0");
  writeFileSync(join(dir, "big.bin"), VARIANTS["앞 빈 줄"] as string);
  git(dir, ["config", "core.autocrlf", "false"]);
  const c1 = commit("앞 빈 줄 포인터");
  assert.equal(await lfsInUseFor(dir, c1, c0), true, "선행 빈 줄 포인터를 놓쳤다");
  assert.equal(await lfsInUseFor(dir, c1, null), true);
  assert.equal(await lfsInUseFor(dir, c0, null), false);
});

test("ORB-199-R5 F2 플랫폼별 로컬 경로: POSIX 의 C:/x/r.git 은 원격(그대로), Windows 에서는 로컬 · POSIX 의 ./x ../x /abs x 는 로컬(posix resolve) · host:path user@host:path 는 양쪽 원격", () => {
  assert.equal(isLocalPath("C:/x/r.git", "posix"), false, "POSIX 에서 c:/… 는 호스트 c 의 scp 꼴");
  assert.equal(isLocalPath("C:/x/r.git", "win32"), true);
  assert.equal(isLocalPath("C:\\x\\r.git", "win32"), true);
  assert.equal(pinLocalPath("C:/x/r.git", "/srv/repo", "posix"), "C:/x/r.git", "POSIX 에서 원격 주소를 경로로 바꿨다");
  for (const u of ["./x.git", "../x.git", "/abs/x.git", "x.git", "sub/dir:x.git"]) assert.equal(isLocalPath(u, "posix"), true, `posix ${u}`);
  assert.equal(pinLocalPath("./x.git", "/srv/repo", "posix"), "/srv/repo/x.git");
  assert.equal(pinLocalPath("../x.git", "/srv/repo", "posix"), "/srv/x.git");
  assert.equal(pinLocalPath("x.git", "/srv/repo", "posix"), "/srv/repo/x.git");
  assert.equal(pinLocalPath("/abs/x.git", "/srv/repo", "posix"), "/abs/x.git");
  assert.equal(pinLocalPath("../x.git", "C:\\work\\repo", "win32"), "C:\\work\\x.git");
  for (const platform of ["win32", "posix"] as const) {
    for (const u of ["host:path/r.git", "user@host:path/r.git", "ssh://h/r.git"]) {
      assert.equal(isLocalPath(u, platform), false, `${platform} ${u}`);
      assert.equal(pinLocalPath(u, platform === "win32" ? "C:\\w" : "/w", platform), u);
    }
  }
  // \\ 는 Windows 에서만 경로 구분자 — POSIX 에서는 이름 글자라 첫 '/' 앞의 ':' 로 scp 꼴이 된다(git 과 같음).
  assert.equal(isLocalPath("a\\b:c.git", "win32"), true);
  assert.equal(isLocalPath("a\\b:c.git", "posix"), false);
  // 드라이브 상대 경로(C:x)는 Windows 에서만 따로 거절 대상, POSIX 에서는 scp 꼴 원격.
  assert.equal(driveRelative("C:repo.git", "win32"), true);
  assert.equal(driveRelative("C:/repo.git", "win32"), false);
  assert.equal(driveRelative("C:repo.git", "posix"), false);
});
