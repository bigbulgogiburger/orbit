// git 답 기억 시험 - 객체 id(내용 주소)로만 묻고 커밋 그래프를 따라가지 않는 질문(트리·경로의 blob·blob 내용)만 다시 git 을 띄우지 않는다.
// ref·이름 리비전·그래프 질문(루트 커밋·merge-base - shallow 경계·graft 로 바뀜)은 매번 다시 본다. Orbit 의 git 은 replace refs 를 따르지 않아
// 같은 커밋 id 는 늘 실제 트리다(Codex r9: replace 로 바꿔치기한 트리와 기억한 트리가 어긋나 낡은 승인이 적용되던 길).
// (카드 화면이 git 을 열네 번 띄워 바쁜 PC 에서 수 초 걸리던 것을 줄인 것 - 바뀔 수 있는 답을 기억해 옛 상태를 보이면 안 된다.)
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { spawnSync } from "node:child_process";
import { blobOid, blobText, defaultBase, gitSpawns, resolveCommit, rootCommit, treeOf } from "../../src/runner/git.ts";
import { cleanupAll, commit, initRepo } from "./helpers.ts";

after(cleanupAll);

const spawnsOf = (f: () => unknown): number => {
  const n = gitSpawns.n;
  f();
  return gitSpawns.n - n;
};

/** Orbit 이 아닌 보통 git(replace refs 를 따른다). */
const rawGit = (dir: string, args: string[]): string => {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

test("객체 id 질문(트리·경로의 blob·blob 내용)은 두 번째부터 git 을 띄우지 않고 같은 답을 준다", () => {
  const { dir, head } = initRepo({ "a.txt": "1\n", ".orbit/policy.json": "{}\n" });
  const tree = treeOf(dir, head);
  assert.equal(spawnsOf(() => assert.equal(treeOf(dir, head), tree)), 0);
  const blob = blobOid(dir, head, ".orbit/policy.json") as string;
  assert.match(blob, /^[0-9a-f]{40}$/);
  assert.equal(spawnsOf(() => assert.equal(blobOid(dir, head, ".orbit/policy.json"), blob)), 0);
  assert.equal(blobText(dir, blob), "{}\n");
  assert.equal(spawnsOf(() => assert.equal(blobText(dir, blob), "{}\n")), 0);
});

test("reject: 그래프 질문(루트 커밋·merge-base)은 기억하지 않는다 - shallow 경계·graft 로 답이 바뀔 수 있다", () => {
  const { dir, head } = initRepo({ "a.txt": "1\n" });
  const second = commit(dir, { "b.txt": "2\n" });
  assert.equal(rootCommit(dir, second), head);
  assert.ok(spawnsOf(() => rootCommit(dir, second)) > 0, "루트 커밋을 기억했다");
  assert.equal(defaultBase(dir, second), second);
  const first = spawnsOf(() => defaultBase(dir, second));
  assert.equal(spawnsOf(() => defaultBase(dir, second)), first, "merge-base 를 기억했다(두 번째가 덜 띄웠다)");
});

test("reject: ref·이름으로 묻는 질문은 기억하지 않는다 - 새 커밋 뒤 HEAD·main 은 새 커밋, 이름 리비전의 트리도 새 트리", () => {
  const { dir, head } = initRepo({ "a.txt": "1\n" });
  assert.equal(resolveCommit(dir, "HEAD"), head);
  const t1 = treeOf(dir, "HEAD");
  const next = commit(dir, { "a.txt": "2\n" });
  assert.equal(resolveCommit(dir, "HEAD"), next, "HEAD 를 기억해 옛 커밋을 줬다");
  assert.equal(resolveCommit(dir, "refs/heads/main"), next);
  assert.notEqual(treeOf(dir, "HEAD"), t1, "이름(HEAD)으로 물은 트리를 기억해 옛 트리를 줬다");
  assert.ok(spawnsOf(() => treeOf(dir, "HEAD")) > 0);
});

test("reject: 없는 경로(null)는 기억하지 않고, 커밋마다 따로 답한다", () => {
  const { dir, head } = initRepo({ "a.txt": "1\n" });
  assert.equal(blobOid(dir, head, ".orbit/policy.json"), null);
  assert.ok(spawnsOf(() => blobOid(dir, head, ".orbit/policy.json")) > 0, "없음을 기억했다");
  const next = commit(dir, { ".orbit/policy.json": "{\"v\":1}\n" });
  assert.match(blobOid(dir, next, ".orbit/policy.json") ?? "", /^[0-9a-f]{40}$/);
  assert.equal(blobOid(dir, head, ".orbit/policy.json"), null, "다른 커밋의 답을 섞었다");
  assert.notEqual(treeOf(dir, next), treeOf(dir, head));
});

test("reject: replace refs 로 커밋을 바꿔치기해도 Orbit 은 실제 트리를 본다 - 메모리 전·후·새 프로세스 모두 같은 답(Codex r9)", () => {
  const { dir, head } = initRepo({ "a.txt": "진짜\n" });
  const real = treeOf(dir, head); // 기억됨
  // 다른 내용의 대체 커밋을 만들어 head 를 바꿔치기한다.
  rawGit(dir, ["checkout", "-q", "--orphan", "fake"]);
  commit(dir, { "a.txt": "가짜 내용\n" }, "가짜");
  const fakeHead = rawGit(dir, ["rev-parse", "HEAD"]);
  const fakeTree = rawGit(dir, ["rev-parse", `${fakeHead}^{tree}`]);
  assert.notEqual(fakeTree, real);
  rawGit(dir, ["replace", head, fakeHead]);
  assert.equal(rawGit(dir, ["rev-parse", `${head}^{tree}`]), fakeTree, "시험 전제: 보통 git 은 replace 를 따른다");
  // 기억한 답도, 기억이 없는 새 질문(blob 경로)도 실제 커밋 기준이다.
  assert.equal(treeOf(dir, head), real, "replace 를 따라 바꿔치기한 트리를 봤다(또는 메모리와 실제가 어긋났다)");
  assert.equal(blobText(dir, blobOid(dir, head, "a.txt") as string), "진짜\n");
  assert.equal(resolveCommit(dir, `${head}`), head);
});

test("reject: 큰 답(바이트 기준 256KB 초과 - 한글 40만 자 = 1.2MB)은 기억하지 않는다", () => {
  const { dir, head } = initRepo({ "big.txt": "한".repeat(400_000) });
  const oid = blobOid(dir, head, "big.txt") as string;
  assert.equal(blobText(dir, oid).length, 400_000);
  assert.ok(spawnsOf(() => blobText(dir, oid)) > 0, "글자 수로 재서 1.2MB 답을 기억했다");
  const { dir: d2, head: h2 } = initRepo({ "mid.txt": "a".repeat(300 * 1024) });
  const mid = blobOid(d2, h2, "mid.txt") as string;
  blobText(d2, mid);
  assert.ok(spawnsOf(() => blobText(d2, mid)) > 0, "256KB 넘는 답을 기억했다");
});
