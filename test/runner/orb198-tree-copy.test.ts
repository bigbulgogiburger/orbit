// ORB-198 tree 사본(src/runner/tree-copy.ts) - 확정 commit 의 추적 파일만 바이트 그대로 풀고, 원본 저장소(.git 포함)는 한 바이트도 바꾸지 않는다.
// 막혀야 하는 것: 추적 안 된 파일(.env)·.git·심볼릭 링크·하위 모듈·위험한 경로(예약 이름·`..`·`.git` 별칭)가 사본에 들어가는 것, 상한을 넘었는데 푸는 것.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { git } from "../../src/runner/git.ts";
import { copyTree, safeTreePath, treeCopyDigest } from "../../src/runner/tree-copy.ts";
import { cleanupAll, initRepo, tmp } from "./helpers.ts";

after(cleanupAll);

function bytesOf(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string, rel: string): void => {
    for (const name of readdirSync(d).sort()) {
      const abs = join(d, name);
      if (statSync(abs).isDirectory()) walk(abs, `${rel}/${name}`);
      else h.update(`${rel}/${name}\0`).update(readFileSync(abs)).update("\0");
    }
  };
  walk(dir, "");
  return h.digest("hex");
}
const list = (dir: string, rel = ""): string[] => readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? list(dir, rel ? `${rel}/${d.name}` : d.name) : [rel ? `${rel}/${d.name}` : d.name]));

/** 파일 시스템에 만들 수 없는 경로·링크·하위 모듈을 색인에만 넣어 커밋한다. */
function commitIndexOnly(dir: string, entries: [mode: string, path: string, content: string][]): string {
  for (const [mode, path, content] of entries) {
    const oid = mode === "160000" ? "0123456789abcdef0123456789abcdef01234567" : git(dir, ["hash-object", "-w", "--stdin"], { input: content }).trim();
    git(dir, ["update-index", "--add", "--cacheinfo", `${mode},${oid},${path}`], { configs: ["core.protectNTFS=false"] }); // Windows git 이 막는 이름도 다른 OS 에서 커밋될 수 있다
  }
  git(dir, ["-c", "user.name=T", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "odd"]);
  return git(dir, ["rev-parse", "HEAD"]).trim();
}

test("ORB-198-tree 추적 파일만 바이트 그대로 - .env·.git 없음, 원본 저장소(작업 폴더·.git) 바이트 동일, digest 는 다시 재도 같다", async () => {
  const { dir, head } = initRepo({ "README.md": "# r\n", "src/a.ts": "export const a = 1;\r\n", "bin/blob.dat": "\u0000\u0001ÿ바이너리" });
  writeFileSync(join(dir, ".env"), "TOKEN=untracked");
  writeFileSync(join(dir, "scratch.txt"), "untracked");
  const before = bytesOf(dir);
  const out = tmp("orb198-copy-");
  const c = await copyTree(dir, head, out);
  assert.equal(c.ok, true, JSON.stringify(c));
  if (!c.ok) return;
  assert.deepEqual(list(out).sort(), ["README.md", "bin/blob.dat", "src/a.ts"]);
  assert.equal(existsSync(join(out, ".git")), false);
  assert.equal(readFileSync(join(out, "src/a.ts"), "utf8"), "export const a = 1;\r\n", "커밋된 바이트가 아니다(줄바꿈 변환)");
  assert.deepEqual(readFileSync(join(out, "bin/blob.dat")), Buffer.from("\u0000\u0001ÿ바이너리"));
  assert.equal(bytesOf(dir), before, "원본 저장소가 바뀌었다");
  assert.equal(await treeCopyDigest(out), c.digest);
  writeFileSync(join(out, "README.md"), "바뀜");
  assert.notEqual(await treeCopyDigest(out), c.digest, "사본 변경을 못 알아챘다");
});

test("ORB-198-tree 심볼릭 링크·하위 모듈·위험한 경로는 풀지 않는다(건너뜀으로 센다)", async () => {
  const { dir } = initRepo({ "ok.txt": "ok\n" });
  const head = commitIndexOnly(dir, [
    ["120000", "link", "../../outside"],
    ["160000", "sub", ""],
    ["100644", "CON.txt", "예약 이름"],
    ["100644", "dir/nul", "예약 이름"],
    ["100644", "trail.", "끝 점"],
    ["100644", "a~1/x.txt", "8.3 별칭"],
    ["100644", "Ok.TXT", "대소문자 충돌"],
  ]);
  const out = tmp("orb198-copy-");
  const c = await copyTree(dir, head, out);
  assert.equal(c.ok, true, JSON.stringify(c));
  if (!c.ok) return;
  assert.deepEqual(list(out).map((x) => x.toLowerCase()), ["ok.txt"], "대소문자만 다른 두 경로 중 하나(tree 순서상 앞)만 풀어야 한다");
  assert.equal(c.skipped, 7);
});

test("ORB-198-tree 파일 수·크기 상한을 넘으면 풀지 않는다(풀기 전에 판정, 폴더는 빈 채)", async () => {
  const { dir, head } = initRepo({ "a.txt": "a".repeat(100), "b.txt": "b".repeat(100), "c.txt": "c" });
  const out1 = tmp("orb198-copy-");
  const many = await copyTree(dir, head, out1, { maxFiles: 2, maxBytes: 10_000 });
  assert.equal(many.ok, false);
  assert.deepEqual(readdirSync(out1), []);
  const out2 = tmp("orb198-copy-");
  const big = await copyTree(dir, head, out2, { maxFiles: 100, maxBytes: 150 });
  assert.equal(big.ok, false);
  assert.deepEqual(readdirSync(out2), []);
});

test("ORB-198-tree safeTreePath - `..`·`.git` 별칭·절대 경로·`:`·백슬래시·예약 이름은 거절", () => {
  for (const p of ["a/b.ts", "src/x.test.ts", ".github/workflows/ci.yml", "README.md"]) assert.equal(safeTreePath(p), true, p);
  for (const p of ["../x", "a/../b", ".git/config", "a/.GIT/x", "/abs", "c:x", "a\\b", "aux", "LPT1.txt", "a./b", "b ", "GIT~1/x", ""]) assert.equal(safeTreePath(p), false, p);
});
