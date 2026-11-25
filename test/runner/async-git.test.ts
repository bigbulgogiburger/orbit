// 비동기 읽기 git(#55) - 쓰기는 종료·기록과의 경합을 막기 위해 동기 실행한다(#79 R3).
// 통과해야 하는 것: 비동기 git 도 동기 git 과 같은 환경 규칙(부모 비밀 안 넘김·fsmonitor 끔)·같은 결과(성공·실패·입력·없는 폴더)이고,
// 도는 동안 이 스레드의 타이머가 먼저 돈다. 검사·리뷰의 상태 훑기·diff 는 비동기이며 결과(영수증·리뷰)는 그대로다.
import assert from "node:assert/strict";
import { existsSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { runCheck } from "../../src/runner/check.ts";
import { type ContextOptions, readContext } from "../../src/runner/context.ts";
import { git, gitSpawns, tryGit, tryGitAsync } from "../../src/runner/git.ts";
import { removeLinks, snapshotDir } from "../../src/runner/links.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { runReview } from "../../src/runner/review.ts";
import { cleanupAll, commit, initRepo, policyText, projectFiles, tapScript, tmp, write, writeAgents } from "./helpers.ts";

after(cleanupAll);

const repo = (): { dir: string; head: string } => initRepo(projectFiles(tapScript({ pass: 1 })));

test("비동기 git 도 같은 환경 규칙: 부모의 비밀 환경을 넘기지 않고, 저장소 설정의 fsmonitor 는 늘 꺼진다", async () => {
  const { dir } = repo();
  process.env.MY_PASSWORD_X = "parent-secret-value";
  try {
    const r = await tryGitAsync(dir, ["probe"], { configs: ['alias.probe=!echo "${MY_PASSWORD_X:-none}"'] });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), "none", "비동기 git 이 부모 비밀 환경을 그대로 받았다");
  } finally {
    delete process.env.MY_PASSWORD_X;
  }
  git(dir, ["config", "core.fsmonitor", "node -e 0"]);
  assert.equal((await tryGitAsync(dir, ["config", "--get", "core.fsmonitor"])).stdout.trim(), "false");
});

test("비동기 git = 동기 git: 같은 인자면 같은 종료 코드·출력(성공·실패·표준 입력), 없는 폴더는 둘 다 띄우지 못함", async () => {
  const { dir } = repo();
  const cases: [string[], { input?: string }][] = [
    [["rev-parse", "HEAD"], {}],
    [["status", "--porcelain=v1", "-z", "--untracked-files=all"], {}],
    [["hash-object", "--stdin"], { input: "hello 비동기\n" }],
    [["rev-parse", "--verify", "--quiet", "no-such-ref"], {}],
    [["cat-file", "-p", "0000000000000000000000000000000000000001"], {}],
  ];
  write(dir, { "untracked.txt": "u" });
  for (const [args, o] of cases) {
    const a = tryGit(dir, args, o);
    const b = await tryGitAsync(dir, args, o);
    assert.deepEqual({ status: b.status, stdout: b.stdout }, { status: a.status, stdout: a.stdout }, args.join(" "));
    assert.equal(b.stderr !== "", a.stderr !== "", `오류 글 유무가 다르다: ${args.join(" ")}`);
  }
  const gone = join(tmp(), "no-such-dir");
  const a = tryGit(gone, ["status"]);
  const b = await tryGitAsync(gone, ["status"]);
  assert.equal(a.status, null);
  assert.equal(b.status, null);
  assert.notEqual(b.stderr, "", "띄우지 못한 이유가 비었다");
});

test("비동기 git 은 이벤트 루프를 붙잡지 않는다 - 도는 동안 이 스레드의 타이머가 먼저 돈다", async () => {
  const { dir } = repo();
  const order: string[] = [];
  const p = tryGitAsync(dir, ["rev-parse", "HEAD"]).then(() => order.push("done"));
  setTimeout(() => order.push("tick"), 0);
  await p;
  // 안에서 동기로 돌고 결과만 약속에 담았다면 then 이 타이머보다 먼저다.
  assert.deepEqual(order, ["tick", "done"], "git 이 이 스레드를 붙잡았다");
});

test("연결 끊기·연결 폴더 지문은 이벤트 루프를 붙잡지 않는다 - 폴더를 훑는 동안 이 스레드의 타이머가 먼저 돈다, 결과는 그대로", async () => {
  const root = tmp("orbit-links-");
  for (let i = 0; i < 20; i++) write(root, { [`d${i}/e/f.txt`]: `${i}`, [`d${i}/g.txt`]: "g" });
  const target = tmp("orbit-links-target-");
  symlinkSync(target, join(root, "d0", "link"), "junction");
  for (const [name, work] of [
    ["snapshotDir", () => snapshotDir(root)],
    ["removeLinks", () => removeLinks(root)],
  ] as const) {
    const order: string[] = [];
    const p = (work() as Promise<unknown>).then((v) => (order.push("done"), v));
    setTimeout(() => order.push("tick"), 0);
    const v = await p;
    assert.deepEqual(order, ["tick", "done"], `${name} 가 이 스레드를 붙잡았다`);
    if (name === "snapshotDir") assert.equal((v as Map<string, string>).get("d3/e/f.txt")?.startsWith("F:1:"), true);
    else assert.deepEqual(v, { removed: [join(root, "d0", "link")], failed: [] });
  }
  assert.equal(existsSync(target), true, "연결 너머 원본이 지워졌다");
});

/** 실행 경로의 무거운 읽기는 계속 비동기다. */
const HEAVY = new Set(["status", "diff"]);

test("검사·리뷰의 무거운 읽기는 비동기, worktree 쓰기는 동기(연결 폴더가 있어도) - 검사 기록·리뷰는 그대로", async () => {
  const { dir } = initRepo(projectFiles(tapScript({ pass: 1 }), policyText({ borrow: ["node_modules"] }), { ".gitignore": "node_modules/\n" }));
  write(dir, { "node_modules/a/marker.txt": "m", "node_modules/b/c.txt": "c" });
  const base = git(dir, ["rev-parse", "HEAD"]).trim();
  commit(dir, { "x.mjs": "export const x = 1;\n" }, "change");
  const home = tmp("orbit-home-");
  approveRepo({ home, repoDir: dir, now: new Date() });
  writeAgents(home, "clean");
  // 저장소 맥락 읽기는 데몬이 일꾼 스레드에서 돌린다(readContextOff - 시험은 test/web/offload-context) - 여기서는 그 몫을 기록에서 뺀다.
  const offThread = async (o: ContextOptions) => {
    const saved = gitSpawns.sync;
    gitSpawns.sync = null;
    try {
      return (await readContext(o));
    } finally {
      gitSpawns.sync = saved;
    }
  };
  const calls: string[][] = [];
  gitSpawns.sync = calls;
  let c;
  let r;
  try {
    c = await runCheck({ repoDir: dir, home, env: { ...process.env }, base, readContext: offThread });
    r = await runReview({ repoDir: dir, home, env: { ...process.env }, base, readContext: offThread });
  } finally {
    gitSpawns.sync = null;
  }
  assert.equal(c.kind, "receipt", c.kind === "refused" ? `${c.code}: ${c.message}` : "");
  assert.equal(c.kind === "receipt" && c.receipt.result, "passed");
  assert.equal(c.kind === "receipt" && c.receipt.scope.includes("borrow:node_modules"), true, "연결 폴더 경로를 거치지 않았다");
  assert.equal(r.kind, "review");
  assert.equal(r.kind === "review" && r.review.status, "succeeded");
  const heavy = calls.filter((a) => HEAVY.has(a[0] ?? "")).map((a) => a.slice(0, 3).join(" "));
  assert.deepEqual(heavy, [], "실행 경로가 무거운 git 을 동기로 불렀다");
  for (const verb of ["add", "remove", "prune"]) assert.ok(calls.some(a => a[0] === "worktree" && a[1] === verb), `worktree ${verb} 쓰기가 동기가 아니다`);
  assert.equal(git(dir, ["worktree", "list", "--porcelain"]).split("\n").filter((l) => l.startsWith("worktree ")).length, 1, "임시 작업 폴더가 남았다");
});
