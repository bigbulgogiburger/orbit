// 실행 장소에서 실제로 돌리기 - PATH 의 가짜 docker·ssh(fake-exec.mjs)로.
//  · doctor: 도구가 없으면 "사용 불가"(설치 안 됨), 데몬이 꺼졌으면 사용 불가, 가짜 docker 가 있으면 서버 버전을 읽는다. 검진 안 한 도구는 가능으로 보이지 않는다.
//  · 검사: docker 장소 프로젝트의 검사가 가짜 docker 를 거쳐 돈다(--network none·마운트·sh -c 정책 명령) - 영수증·판정 규칙은 이 PC 검사와 같다(실패는 실패).
//  · 두뇌: location docker 면 두뇌 명령이 docker run 안으로 감싸져 돈다. 모르는 장소·Orbit 안 두뇌·준비 안 된 ssh 는 HOLD.
//  · ssh: 원격에서 두뇌를 돌리고 변경이 후보 폴더로 옮겨진다 · 원격에 base 가 없으면 HOLD · 원격 worktree 는 늘 지운다 · 연결 실패는 장소 고장(HOLD).
//  · 컨테이너 탈출 막기: 컨테이너가 책상·작업공간의 .git 을 바꾸거나 서브모듈 자리에 .git 을 심으면 이 PC 의 git 으로 읽지 않는다(심은 필터가 이 PC 에서 돌지 않는다) ·
//    컨테이너는 이름을 붙여 끝나면 지우고, 지웠는지 모르면 실패·공급자 멈춤 모름(HOLD) · 감싼 검사에는 연결 폴더를 붙이지 않는다.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { type BrainProfile, mustHold, runBrain, saveBrain } from "../../src/brains/index.ts";
import { createBudget } from "../../src/budget/budget.ts";
import { type App } from "../../src/core/app.ts";
import { makeApp } from "../helpers/app.ts";
import { type AdmissionRequest, checkWrapperFor, registerAdmission } from "../../src/core/hooks.ts";
import { openDb } from "../../src/core/db.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { beginDelegate, delegate } from "../../src/delegate/index.ts";
import { createLocation, doctorLocation, doctorTool, lastDoctor, runOnSsh, setProjectLocation } from "../../src/exec/index.ts";
import { wrapCommand } from "../../src/exec/wrap.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addRepo } from "../../src/org/projects.ts";
import { createWork } from "../../src/org/work.ts";
import { runCheck } from "../../src/runner/check.ts";
import { git, gitSpawns, tryGit } from "../../src/runner/git.ts";
import { checkNow } from "../../src/web/gitcards.ts";
import { cleanupAll, commit, initRepo, policyText, projectFiles, tapScript, tmp, write } from "../runner/helpers.ts";
import { type FakeBin, fakeBin, fakeBrainOnPath, withPath } from "./helpers.ts";

const dbs: ReturnType<typeof openDb>[] = [];
after(() => {
  for (const d of dbs.splice(0)) d.close();
  cleanupAll();
});

function appWith(env: NodeJS.ProcessEnv, home = tmp("orbit-exec-home-")): App {
  const db = openDb(":memory:");
  dbs.push(db);
  const app = makeApp({ home, db, env });
  bootstrap(app);
  return app;
}

/** 빈 폴더만 PATH 에 둔 환경 - 이 PC 에 docker·ssh 가 있어도 없는 것처럼. */
function bareEnv(): NodeJS.ProcessEnv {
  const empty = tmp("orbit-exec-empty-");
  const out: NodeJS.ProcessEnv = { PATH: empty };
  for (const k of ["SystemRoot", "SYSTEMROOT", "TEMP", "TMP", "HOME", "USERPROFILE"]) if (process.env[k] !== undefined) out[k] = process.env[k];
  return out;
}

const brain = (o: Partial<BrainProfile>): BrainProfile => ({
  name: "t",
  kind: "claude-code",
  label: "t",
  model: null,
  cli: null,
  envAllow: [],
  permission: "workspace-write",
  timeoutSec: 60,
  inactivitySec: 30,
  location: "local",
  options: {},
  builtin: false,
  ...o,
});

// ── doctor ──────────────────────────────────────────────

test("doctor: docker·ssh 가 없으면 설치와 연결 확인을 안내하고 확인 전에는 null", async () => {
  const app = appWith(bareEnv());
  assert.deepEqual(lastDoctor(app), { docker: null, ssh: null });
  const d = await doctorTool(app, "docker", "test");
  assert.equal(d.ok, false);
  assert.equal(d.reason, "이 PC에서 docker 실행 파일을 찾지 못했어요. docker를 설치하고 Orbit을 다시 띄워 주세요. 실행 환경에서 「연결 확인」을 눌러 주세요.");
  const s = await doctorTool(app, "ssh", "test");
  assert.equal(s.ok, false);
  assert.equal(s.reason, "이 PC에서 ssh 실행 파일을 찾지 못했어요. ssh를 설치하고 Orbit을 다시 띄워 주세요. 실행 환경에서 「연결 확인」을 눌러 주세요.");
  assert.equal(lastDoctor(app).docker?.ok, false);
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22" } }, "t");
  const loc = await doctorLocation(app, "box", "test");
  assert.deepEqual([loc.ok, loc.kind], [false, "docker"]);
  assert.equal((await doctorLocation(app, "local", "test")).ok, true, "local 은 늘 이 PC");
});

test("doctor: PATH 의 가짜 docker 로 서버 버전을 읽고, 데몬이 꺼졌으면 사용 불가 · 가짜 ssh -V 는 버전", async () => {
  const bin = fakeBin(["docker", "ssh"], { docker: { version: "27.1.0" } });
  const app = appWith(bin.env());
  const d = await doctorTool(app, "docker", "test");
  assert.deepEqual([d.ok, d.version], [true, "27.1.0"]);
  // 엔진은 늘 context 로 못 박는다(설정이 없으면 default = 이 PC 의 기본 엔진, #41).
  assert.deepEqual(bin.calls()[0], { tool: "docker", argv: ["--context", "default", "version", "--format", "{{.Server.Version}}"] });
  bin.set({ docker: { down: true } });
  const down = await doctorTool(app, "docker", "test");
  assert.equal(down.ok, false, "데몬이 꺼졌는데 사용 가능으로 보였다");
  assert.match(down.reason ?? "", /데몬 꺼짐/);
  assert.equal(lastDoctor(app).docker?.ok, false, "마지막 결과가 남지 않았다");
  bin.set({ docker: { version: "not-a-version" } });
  assert.equal((await doctorTool(app, "docker", "test")).ok, false, "이상한 답을 가능으로 봤다");
  const s = await doctorTool(app, "ssh", "test");
  assert.equal(s.ok, true);
  assert.match(s.version ?? "", /OpenSSH_fake/);
});

// ── 검사 ────────────────────────────────────────────────

/** main(정책 + tap.mjs) → feat 한 커밋. 프로젝트에 붙이고 docker 장소를 고른다. */
function checkWorld(bin: FakeBin, tap: string) {
  const { dir, head: base } = initRepo(projectFiles(tap));
  git(dir, ["checkout", "-q", "-b", "feat"]);
  const head = commit(dir, { "feature.txt": "feature\n" }, "feature");
  const app = appWith(bin.env());
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
  return { app, dir, base, head, project };
}

/** docker 호출 - 앞머리 `--context <이름>` 이 늘 있어야 하고(#41), 그것을 벗긴 인자를 돌려준다. */
function engineArgv(argv: string[], context = "default"): string[] {
  assert.deepEqual(argv.slice(0, 2), ["--context", context], `docker 를 context 없이 불렀다: ${argv.slice(0, 3).join(" ")}`);
  return argv.slice(2);
}
const runCalls = (bin: FakeBin) => bin.calls().filter((c) => c.tool === "docker" && c.argv[2] === "run").map((c) => ({ ...c, argv: engineArgv(c.argv) }));
const rmCalled = (bin: FakeBin, name: string): boolean => bin.calls().some((c) => c.tool === "docker" && c.argv.join(" ") === `--context default rm -f ${name}`);

test("검사: docker 장소 프로젝트의 검사가 가짜 docker 를 거친다 - --network none·마운트·sh -c 정책 명령, 검사 기록·판정은 이 PC 검사와 같다", async () => {
  const bin = fakeBin(["docker"]);
  const { app, dir, base, head, project } = checkWorld(bin, tapScript({ pass: 3 }));
  const local = await runCheck({ repoDir: dir, home: app.home, env: app.env, base, head });
  assert.equal(runCalls(bin).length, 0, "local 검사가 docker 를 불렀다");
  setProjectLocation(app, project.id, "box", "test");
  const wrap = checkWrapperFor(app, project.id);
  assert.ok(wrap !== undefined);
  // 책상 봉인(.git 확인·git 목록)은 데몬 스레드에서 동기 git 을 부르지 않는다(#55).
  const sync: string[][] = [];
  gitSpawns.sync = sync;
  let boxed;
  try {
    boxed = await runCheck({ repoDir: dir, home: app.home, env: app.env, base, head, wrap });
  } finally {
    gitSpawns.sync = null;
  }
  assert.deepEqual(sync.filter((a) => a[0] === "ls-files").map((a) => a.join(" ")), [], "docker 책상 봉인이 git 목록을 동기로 읽었다");
  assert.equal(local.kind, "receipt");
  assert.equal(boxed.kind, "receipt");
  if (local.kind !== "receipt" || boxed.kind !== "receipt") return;
  const calls = runCalls(bin);
  assert.equal(calls.length, 1);
  const argv = (calls[0] as { argv: string[] }).argv;
  assert.deepEqual(argv.slice(0, 4), ["run", "--rm", "-i", "--name"]);
  assert.match(argv[4] as string, /^orbit-[0-9a-f]{16}$/);
  assert.deepEqual(argv.slice(5, 8), ["--network", "none", "-v"]);
  assert.match(argv[8] as string, /orbit-check-.+[\\/]w:\/w$/, "임시 책상을 /w 로 붙이지 않았다");
  assert.equal(argv[9], "-v");
  assert.match(argv[10] as string, /orbit-check-.+[\\/]w[\\/]\.git:\/w\/\.git:ro$/, "책상의 .git 을 읽기 전용으로 붙이지 않았다");
  assert.deepEqual(argv.slice(11), ["-w", "/w", "node:22-bookworm", "sh", "-c", "node tap.mjs"]);
  assert.ok(rmCalled(bin, argv[4] as string), "끝난 뒤 그 컨테이너를 (같은 엔진에서) 지우지 않았다");
  // 영수증·판정 규칙은 같다.
  assert.deepEqual([boxed.receipt.result, boxed.receipt.report.counts, boxed.receipt.commands.map((c) => c.exitCode), boxed.verdict.verdict, boxed.status.state], [local.receipt.result, local.receipt.report.counts, local.receipt.commands.map((c) => c.exitCode), local.verdict.verdict, local.status.state]);
  assert.equal(boxed.receipt.result, "passed");
  assert.equal(boxed.receipt.commands[0]?.toolVersion, "unknown", "이 PC 도구 버전을 컨테이너 것처럼 적었다");
  assert.ok(boxed.notes.some((n) => n.includes("실행 환경")));
  assert.match(readFileSync(boxed.logPath, "utf8"), /실행 환경: 감싼 실행/);
  // 웹 버튼(checkNow)도 그 프로젝트의 장소를 따른다.
  const before = runCalls(bin).length;
  const now = await checkNow(app, (project.repos[0] as { path: string }).path, "test", { head, base });
  assert.equal(now.outcome, "receipt");
  assert.equal(runCalls(bin).length, before + 1, "checkNow 가 docker 를 거치지 않았다");
});

test("reject: 컨테이너 안에서 실패한 검사는 실패다 - 이 PC 검사와 같은 failed·HOLD, 종료 코드 125(장소 고장)도 통과가 아니다", async () => {
  const bin = fakeBin(["docker"]);
  const { app, dir, base, head, project } = checkWorld(bin, tapScript({ pass: 2, fail: 1 }, 1));
  const local = await runCheck({ repoDir: dir, home: app.home, env: app.env, base, head });
  setProjectLocation(app, project.id, "box", "test");
  const wrap = checkWrapperFor(app, project.id);
  const boxed = await runCheck({ repoDir: dir, home: app.home, env: app.env, base, head, wrap });
  assert.ok(local.kind === "receipt" && boxed.kind === "receipt");
  assert.deepEqual([boxed.receipt.result, boxed.verdict.verdict], ["failed", "HOLD"]);
  assert.deepEqual([boxed.receipt.result, boxed.receipt.report.counts, boxed.verdict.verdict, boxed.status.state], [local.receipt.result, local.receipt.report.counts, local.verdict.verdict, local.status.state]);
  // 장소 고장(docker 자체 실패 125): 명령 실패와 구분해 적고, 통과가 아니다.
  bin.set({ docker: { exitWith: 125 } });
  const { app: app2, dir: dir2, base: b2, head: h2, project: p2 } = checkWorld(bin, tapScript({ pass: 3 }));
  setProjectLocation(app2, p2.id, "box", "test");
  const infra = await runCheck({ repoDir: dir2, home: app2.home, env: app2.env, base: b2, head: h2, wrap: checkWrapperFor(app2, p2.id) });
  assert.ok(infra.kind === "receipt");
  assert.notEqual(infra.receipt.result, "passed");
  assert.equal(infra.verdict.verdict, "HOLD");
  assert.ok(infra.notes.some((n) => /실행 환경 고장/.test(n)), JSON.stringify(infra.notes));
  // docker 가 아예 없으면 명령이 돌지 않았다(not-run) - 이 PC 로 넘어가 돌지 않는다.
  const app3 = appWith(bareEnv(), app2.home);
  const none = await runCheck({ repoDir: dir2, home: app3.home, env: app3.env, base: b2, head: h2, wrap: checkWrapperFor(app2, p2.id) });
  assert.ok(none.kind === "receipt");
  assert.equal(none.receipt.result, "not-run");
  assert.equal(none.verdict.verdict, "HOLD");
});

// ── 두뇌 ────────────────────────────────────────────────

test("모델: location docker 면 모델 명령이 docker run 안에서 돈다(-i 로 지시 전달·--network none·작업공간 마운트)", async () => {
  const bin = fakeBin(["docker"]);
  fakeBrainOnPath(bin.dir);
  const app = appWith(bin.env());
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
  const work = brainDesk();
  const r = await runBrain(app, brain({ cli: "fake-claude", location: "box" }), { prompt: "MODE=ok 지시", cwd: work });
  assert.equal(r.outcome, "completed", `${r.error} ${r.log.slice(-400)}`);
  assert.equal(r.providerStopped, true);
  const calls = runCalls(bin);
  assert.equal(calls.length, 1);
  const argv = (calls[0] as { argv: string[] }).argv;
  assert.deepEqual(argv.slice(0, 4), ["run", "--rm", "-i", "--name"]);
  assert.deepEqual(argv.slice(5, 14), ["--network", "none", "-v", `${work}:/w`, "-v", `${join(work, ".git")}:/w/.git:ro`, "-w", "/w", "node:22-bookworm"]);
  assert.equal(argv[14], "fake-claude");
  assert.ok(rmCalled(bin, argv[4] as string), "모델이 끝난 뒤 컨테이너를 (같은 엔진에서) 지우지 않았다");
  assert.ok(argv.includes("stream-json"));
  const seen = JSON.parse(readFileSync(join(work, "seen.json"), "utf8")) as { stdin: string };
  assert.equal(seen.stdin, "MODE=ok 지시", "지시가 컨테이너 안 모델까지 가지 않았다");
});

test("reject: 모르는 실행 환경·Orbit 안에서 도는 모델(fake)·docker 를 못 찾음·git 작업 폴더가 아닌 곳의 ssh·.git 폴더(본 저장소) - 모델을 돌리지 않고 HOLD", async () => {
  const bin = fakeBin(["docker", "ssh"]);
  fakeBrainOnPath(bin.dir);
  const app = appWith(bin.env());
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22" } }, "test");
  createLocation(app, { kind: "ssh", name: "far", config: { host: "h.example.invalid", remoteRoot: "/srv/repo" } }, "test");
  const work = tmp("orbit-exec-ws-");
  // 본 저장소(.git 이 폴더) - 컨테이너가 저장소 설정을 바꿀 수 있어 넘기지 않는다(.git 이 아예 없는 빈 작업공간과 다르다, #41).
  const { dir: mainRepo } = initRepo({ "a.txt": "a\n" });
  const cases: [string, BrainProfile, App, RegExp, string][] = [
    ["모르는 장소", brain({ cli: "fake-claude", location: "nowhere" }), app, /모르는 실행 환경/, work],
    ["fake 모델", brain({ kind: "fake", location: "box", options: { scenario: "edit" } }), app, /Orbit 안에서/, work],
    ["docker 없음", brain({ cli: "fake-claude", location: "box" }), appWithSameDb(app, bareEnv()), /찾지 못했어요/, work],
    ["git 작업 폴더가 아닌 곳의 ssh", brain({ cli: "fake-claude", location: "far" }), app, /git 작업 폴더/, work],
    [".git 폴더(본 저장소)를 컨테이너에", brain({ cli: "fake-claude", location: "box" }), app, /파일\(worktree\)이 아니라/, mainRepo],
  ];
  for (const [label, p, a, why, cwd] of cases) {
    const r = await runBrain(a, p, { prompt: "MODE=ok", cwd });
    assert.equal(mustHold(r), true, `${label}: HOLD 가 아니다`);
    assert.match(r.error ?? "", why, label);
  }
  assert.equal(existsSync(join(work, "seen.json")), false, "모델이 돌았다");
  assert.equal(existsSync(join(mainRepo, "seen.json")), false, "본 저장소에서 모델이 돌았다");
  assert.equal(bin.calls().filter((c) => c.argv[0] !== "-V" && c.argv[2] !== "version").length, 0, "장소 도구를 불렀다");
});

function appWithSameDb(app: App, env: NodeJS.ProcessEnv): App {
  return makeApp({ home: app.home, db: app.db, env });
}

/** 위임 후보와 같은 모양의 작업공간 - 저장소의 worktree(맨 위 .git 이 저장소 밖을 가리키는 파일). */
function brainDesk(): string {
  const { dir } = initRepo({ "a.txt": "a\n" });
  const d = join(tmp("orbit-exec-ws-"), "run-1");
  git(dir, ["worktree", "add", "--detach", "--quiet", d, "HEAD"]);
  return d;
}

// ── 컨테이너 탈출 막기 ──────────────────────────────────

/**
 * 컨테이너가 심을 가짜 저장소 - files 와 같은 파일(크기가 같아 git 이 내용을 다시 읽으며 clean 필터를 돌린다) + 표시 파일(canary)을 남기는 필터.
 * 이 .git 을 이 PC 의 git 이 믿고 status 를 돌리면 필터가 이 PC 에서 돈다(= 컨테이너 탈출).
 */
function evilGitdir(files: Record<string, string>): { gitdir: string; canary: string } {
  const lab = tmp("orbit-exec-evil-");
  const canary = join(lab, "canary.txt");
  const script = join(lab, "filter.mjs");
  writeFileSync(script, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(canary)}, "ran");\nprocess.stdin.pipe(process.stdout);\n`);
  const { dir } = initRepo(files);
  git(dir, ["config", "filter.orbitx.clean", `node "${script.replace(/\\/g, "/")}"`]);
  writeFileSync(join(dir, ".git", "info", "attributes"), "* filter=orbitx\n");
  return { gitdir: join(dir, ".git").replace(/\\/g, "/"), canary };
}

/** 검사 러너가 끝난 뒤 책상에 돌리는 것과 같은 git status(서브모듈까지). */
const strayStatus = (dir: string) => tryGit(dir, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=none", "--", "."]);

/** 대조용 - 그 저장소의 그 커밋을 새 책상(worktree)에 꺼낸다. */
function controlDesk(repo: string, rev: string): string {
  const d = join(tmp("orbit-exec-ctl-"), "w");
  git(repo, ["worktree", "add", "--detach", "--quiet", d, rev]);
  return d;
}

test("reject: 컨테이너가 책상의 .git 을 바꾸면(읽기 전용 붙이기 우회) 이 PC 의 git 으로 그 책상을 읽지 않는다 - 심은 필터가 이 PC 에서 돌지 않고 검사는 실패", async () => {
  const bin = fakeBin(["docker"]);
  const tap = tapScript({ pass: 3 });
  const { app, dir, base, head, project } = checkWorld(bin, tap);
  setProjectLocation(app, project.id, "box", "test");
  const evil = evilGitdir(projectFiles(tap));
  // 대조: 고치기 전처럼 바뀐 .git 을 믿고 status 를 돌리면 필터가 정말 이 PC 에서 돈다 - 이 시험이 빈 껍데기가 아님을 보인다.
  const ctl = controlDesk(dir, head);
  rmSync(join(ctl, ".git"));
  writeFileSync(join(ctl, ".git"), `gitdir: ${evil.gitdir}\n`);
  strayStatus(ctl);
  assert.equal(existsSync(evil.canary), true, "대조 실패: 필터가 돌지 않아 이 시험이 아무것도 증명하지 못한다");
  rmSync(evil.canary);

  bin.set({ docker: { tamperGit: evil.gitdir } });
  const boxed = await runCheck({ repoDir: dir, home: app.home, env: app.env, base, head, wrap: checkWrapperFor(app, project.id) });
  assert.ok(boxed.kind === "receipt");
  assert.equal(existsSync(evil.canary), false, "컨테이너가 심은 필터가 이 PC 에서 돌았다(컨테이너 탈출)");
  assert.deepEqual([boxed.receipt.result, boxed.verdict.verdict, boxed.receipt.runner.identityVerified], ["failed", "HOLD", false]);
  assert.ok(boxed.receipt.worktree.strayPaths.some((x) => /\.git 이 바뀌었어요/.test(x)), JSON.stringify(boxed.receipt.worktree.strayPaths));
});

test("reject: 컨테이너가 서브모듈 자리에 .git 을 심으면 책상을 이 PC 의 git 으로 읽지 않는다 - git status 가 그 안으로 들어가 심은 필터를 돌리는 길을 막는다", async () => {
  const bin = fakeBin(["docker"]);
  const { app, dir, base, project } = checkWorld(bin, tapScript({ pass: 3 }));
  // head 에 서브모듈 자리(gitlink) vendor/sub 를 더한다.
  git(dir, ["update-index", "--add", "--cacheinfo", `160000,${base},vendor/sub`]);
  git(dir, ["commit", "-q", "-m", "sub"], { configs: ["user.name=Test", "user.email=test@example.invalid", "commit.gpgsign=false"] });
  const head = git(dir, ["rev-parse", "HEAD"]).trim();
  setProjectLocation(app, project.id, "box", "test");
  const subFiles = { "lib.txt": "library\n" };
  const evil = evilGitdir(subFiles);
  const plant = { path: "vendor/sub", gitdir: evil.gitdir, files: subFiles };
  // 대조: 심은 서브모듈이 있는 책상에서 검사 러너와 같은 status 를 돌리면 필터가 이 PC 에서 돈다.
  const ctl = controlDesk(dir, head);
  mkdirSync(join(ctl, "vendor", "sub"), { recursive: true });
  writeFileSync(join(ctl, "vendor", "sub", ".git"), `gitdir: ${evil.gitdir}\n`);
  writeFileSync(join(ctl, "vendor", "sub", "lib.txt"), subFiles["lib.txt"]);
  strayStatus(ctl);
  assert.equal(existsSync(evil.canary), true, "대조 실패: 서브모듈 안 필터가 돌지 않아 이 시험이 아무것도 증명하지 못한다");
  rmSync(evil.canary);

  bin.set({ docker: { plantGit: plant } });
  const boxed = await runCheck({ repoDir: dir, home: app.home, env: app.env, base, head, wrap: checkWrapperFor(app, project.id) });
  assert.ok(boxed.kind === "receipt");
  assert.equal(existsSync(evil.canary), false, "서브모듈 자리에 심은 필터가 이 PC 에서 돌았다(컨테이너 탈출)");
  assert.deepEqual([boxed.receipt.result, boxed.verdict.verdict], ["failed", "HOLD"]);
  assert.ok(boxed.receipt.worktree.strayPaths.some((x) => /서브모듈 자리/.test(x)), JSON.stringify(boxed.receipt.worktree.strayPaths));
});

test("reject: 컨테이너를 지웠는지 확인하지 못하면 검사는 실패·책상을 읽지 않음, 모델은 공급자 멈춤 모름(HOLD) · 작업공간 .git 을 바꾼 모델 결과는 믿지 않는다", async () => {
  const bin = fakeBin(["docker"]);
  fakeBrainOnPath(bin.dir);
  const { app, dir, base, head, project } = checkWorld(bin, tapScript({ pass: 3 }));
  setProjectLocation(app, project.id, "box", "test");
  bin.set({ docker: { rmFails: true } });
  const boxed = await runCheck({ repoDir: dir, home: app.home, env: app.env, base, head, wrap: checkWrapperFor(app, project.id) });
  assert.ok(boxed.kind === "receipt");
  assert.deepEqual([boxed.receipt.result, boxed.verdict.verdict, boxed.receipt.runner.identityVerified], ["failed", "HOLD", false]);
  assert.ok(boxed.notes.some((n) => /지웠는지 확인하지 못했어요/.test(n)), JSON.stringify(boxed.notes));
  // 두뇌: 정상으로 끝났어도 컨테이너를 지웠는지 모르면 공급자가 멈췄는지 모른다.
  const r = await runBrain(app, brain({ cli: "fake-claude", location: "box" }), { prompt: "MODE=ok", cwd: brainDesk() });
  assert.equal(mustHold(r), true);
  assert.equal(r.providerStopped, "unknown", "컨테이너를 지우지 못했는데 멈춘 것으로 보았다");
  // 두뇌: 작업공간의 .git 을 바꿨으면(읽기 전용 우회) 결과를 믿지 않는다.
  bin.set({ docker: { tamperGit: "/tmp/evil/.git" } });
  const t = await runBrain(app, brain({ cli: "fake-claude", location: "box" }), { prompt: "MODE=ok", cwd: brainDesk() });
  assert.equal(mustHold(t), true, "작업공간 .git 을 바꾼 모델 결과를 받았다");
  assert.match(t.error ?? "", /\.git 이 바뀌었어요/);
});

test("감싼 검사에는 연결 폴더(borrow)를 붙이지 않는다 - 컨테이너가 이 PC 의 node_modules 에 닿는 길을 만들지 않는다", async () => {
  const bin = fakeBin(["docker"]);
  // 책상에 node_modules 가 붙어 있으면 실패하는 시험 - 감싼 검사에서는 붙지 않아야 통과한다.
  const tap = tapScript({ pass: 3 }, 0, `import { existsSync } from "node:fs";\nif (existsSync("node_modules")) { console.log("TAP version 13\\nnot ok 1 - 연결 폴더가 보였다\\n1..1\\n# tests 1\\n# pass 0\\n# fail 1"); process.exit(1); }`);
  const { dir, head: base } = initRepo(projectFiles(tap, policyText({ borrow: ["node_modules"] })));
  mkdirSync(join(dir, "node_modules"));
  git(dir, ["checkout", "-q", "-b", "feat"]);
  const head = commit(dir, { "feature.txt": "feature\n" }, "feature");
  const app = appWith(bin.env());
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
  const local = await runCheck({ repoDir: dir, home: app.home, env: app.env, base, head });
  assert.ok(local.kind === "receipt");
  assert.equal(local.receipt.result, "failed", "대조 실패: 이 PC 검사에서 연결 폴더가 붙지 않았다");
  setProjectLocation(app, project.id, "box", "test");
  const boxed = await runCheck({ repoDir: dir, home: app.home, env: app.env, base, head, wrap: checkWrapperFor(app, project.id) });
  assert.ok(boxed.kind === "receipt");
  assert.equal(boxed.receipt.result, "passed", JSON.stringify(boxed.notes));
  assert.equal(boxed.receipt.scope.includes("borrow:node_modules"), false);
  assert.ok(boxed.notes.some((n) => /연결 폴더를 붙이지 않았어요/.test(n)));
  assert.ok(existsSync(join(dir, "node_modules")), "내 폴더의 node_modules 가 사라졌다");
});

// ── ssh ─────────────────────────────────────────────────

function sshWorld(o: { fail?: boolean } = {}) {
  const bin = fakeBin(["ssh"]);
  fakeBrainOnPath(bin.dir);
  const { dir: local, head: base } = initRepo({ "a.txt": "a\n" });
  const remoteTop = tmp("orbit-exec-remote-");
  const remote = join(remoteTop, "repo");
  git(remoteTop, ["clone", "-q", local, remote]);
  bin.set({ ssh: { map: [["/srv/orbit-remote", remoteTop]], fail: o.fail === true } });
  const cand = join(tmp("orbit-exec-cand-"), "run-1");
  git(local, ["worktree", "add", "--detach", "--quiet", cand, base]);
  const app = appWith(bin.env());
  createLocation(app, { kind: "ssh", name: "far", config: { host: "build.example.invalid", user: "dev", remoteRoot: "/srv/orbit-remote/repo" } }, "test");
  return { bin, app, local, base, remote, cand };
}

const remoteWt = (remote: string) => join(remote, ".orbit-wt", "run-1");

test("ssh: 원격 worktree 에서 모델을 돌리고 변경이 후보 폴더(index)로 옮겨진다 - 원격 worktree 는 지워지고 모든 ssh 는 BatchMode", async () => {
  const w = sshWorld();
  const r = await runOnSsh(w.app, { location: "far", runId: "run-1", base: w.base, candidateDir: w.cand, profile: brain({ cli: "fake-claude" }), task: { prompt: "MODE=ok 원격" } });
  assert.equal(r.outcome, "applied", `${r.reason} ${r.notes.join(" / ")}`);
  assert.deepEqual(r.files, ["seen.json"]);
  assert.equal(r.cleaned, true);
  assert.equal(r.brain?.outcome, "completed");
  assert.deepEqual(git(w.cand, ["diff", "--cached", "--name-only"]).trim().split("\n"), ["seen.json"], "후보 폴더 index 에 없다");
  assert.equal(JSON.parse(readFileSync(join(w.cand, "seen.json"), "utf8")).stdin, "MODE=ok 원격");
  assert.equal(existsSync(remoteWt(w.remote)), false, "원격 worktree 가 남았다");
  assert.equal(git(w.remote, ["worktree", "list", "--porcelain"]).split("\n").filter((l) => l.startsWith("worktree ")).length, 1);
  const calls = w.bin.calls();
  assert.ok(calls.length >= 6);
  for (const c of calls) {
    assert.deepEqual(c.argv.slice(0, 3), ["-o", "BatchMode=yes", "-T"], "BatchMode 없이 ssh 를 불렀다");
    // 원격 두뇌가 이 PC 의 ssh-agent·되돌린 포트로 거꾸로 닿지 못하게 늘 끈다(#41).
    assert.deepEqual(c.argv.slice(3, 9), ["-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "ClearAllForwardings=yes"], "agent·X11·포트 되돌리기를 끄지 않았다");
    assert.equal(c.argv[9], "dev@build.example.invalid");
    assert.equal(c.argv[10], "--");
  }
  assert.ok(calls.some((c) => c.argv.slice(11, 14).join(" ") === "env -C /srv/orbit-remote/repo/.orbit-wt/run-1"), "모델이 원격 worktree 에서 돌지 않았다");
});

test("reject: 원격 저장소에 base 가 없으면 HOLD - worktree 를 만들지 않고 모델도 돌지 않는다", async () => {
  const w = sshWorld();
  const newBase = commit(w.local, { "b.txt": "b\n" }, "only-local");
  git(w.cand, ["checkout", "-q", "--detach", newBase]);
  const r = await runOnSsh(w.app, { location: "far", runId: "run-1", base: newBase, candidateDir: w.cand, profile: brain({ cli: "fake-claude" }), task: { prompt: "MODE=ok" } });
  assert.equal(r.outcome, "hold");
  assert.match(r.reason ?? "", /원격 저장소에 base 가 없어요/);
  assert.equal(r.brain, null);
  assert.equal(w.bin.calls().some((c) => c.argv.includes("worktree")), false, "base 없이 worktree 를 만들었다");
  assert.equal(existsSync(join(w.cand, "seen.json")), false);
});

test("reject: 모델이 실패하면 변경을 옮기지 않고 HOLD - 그래도 원격 worktree 는 지운다 · 연결 실패는 장소 고장(infraFailed)", async () => {
  const w = sshWorld();
  const r = await runOnSsh(w.app, { location: "far", runId: "run-1", base: w.base, candidateDir: w.cand, profile: brain({ cli: "fake-claude" }), task: { prompt: "MODE=error" } });
  assert.equal(r.outcome, "hold");
  assert.equal(r.brain?.outcome, "failed");
  assert.equal(r.cleaned, true);
  assert.equal(existsSync(remoteWt(w.remote)), false, "실패한 run 의 원격 worktree 가 남았다");
  assert.equal(git(w.cand, ["status", "--porcelain"]).trim(), "", "실패한 모델의 변경이 옮겨졌다");
  const f = sshWorld({ fail: true });
  const down = await runOnSsh(f.app, { location: "far", runId: "run-1", base: f.base, candidateDir: f.cand, profile: brain({ cli: "fake-claude" }), task: { prompt: "MODE=ok" } });
  assert.deepEqual([down.outcome, down.infraFailed], ["hold", true]);
  assert.match(down.reason ?? "", /실행 환경 고장/); // ORB-432: '장소' → '실행 환경'
  // 후보 폴더가 base 가 아니거나 더러우면 시작도 하지 않는다.
  const dirty = await runOnSsh(w.app, { location: "far", runId: "run-1", base: "0".repeat(40), candidateDir: w.cand, profile: brain({ cli: "fake-claude" }), task: { prompt: "MODE=ok" } });
  assert.match(dirty.reason ?? "", /base 커밋에 있지 않아요/);
  const bad = await runOnSsh(w.app, { location: "far", runId: "../x", base: w.base, candidateDir: w.cand, profile: brain({ cli: "fake-claude" }), task: { prompt: "MODE=ok" } });
  assert.equal(bad.outcome, "hold", "원격 작업공간 이름에 .. 가 들어갔다");
});

test("reject: 위임의 후보 검사도 프로젝트 실행 환경(docker) 안에서 돈다 - 무인 위임이 격리로 입장하고 검사는 이 PC 에서 도는 길이 없다", async () => {
  const bin = fakeBin(["docker"]);
  fakeBrainOnPath(bin.dir);
  const { app, project } = checkWorld(bin, tapScript({ pass: 3 }));
  setProjectLocation(app, project.id, "box", "test");
  saveBrain(app, { name: "boxed", kind: "claude-code", cli: "fake-claude", location: "box" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "month", unlimited: true }, "test");
  createAgent(app, { name: "lead-box", projectId: project.id, role: "lead", brain: "boxed", reviewBrain: null, autoPickup: true, autoStart: false }, "test");
  const work = createWork(app, { projectId: project.id, title: "한 줄 추가", body: "MODE=ok" }, "test");
  const r = await delegate(app, { workItemId: work.id, actor: "test", trigger: "human" });
  assert.equal(r.outcome, "candidate", `${r.outcome} ${r.hold ?? ""}`);
  const runs = runCalls(bin).map((c) => c.argv);
  assert.equal(runs.length, 2, `docker run 이 모델·검사 두 번이어야 한다: ${JSON.stringify(runs.map((a) => a.slice(-3)))}`);
  assert.ok(runs.some((a) => a.includes("fake-claude")), "모델이 컨테이너 안에서 돌지 않았다");
  assert.ok(runs.some((a) => a.slice(-3).join(" ") === "sh -c node tap.mjs"), "후보 검사가 컨테이너 안에서 돌지 않았다(이 PC 에서 돌았다)");
  // 장소 표를 읽을 수 없으면(격리라고 적힌 줄이 깨짐) 이 PC 로 넘어가 검사하지 않고 멈춘다.
  const work2 = createWork(app, { projectId: project.id, title: "또 한 줄", body: "MODE=ok" }, "test");
  app.db.exec("UPDATE exec_locations SET config = '{' WHERE name = 'box'");
  const before = runCalls(bin).length;
  const held = await delegate(app, { workItemId: work2.id, actor: "test", trigger: "human" });
  assert.notEqual(held.outcome, "candidate", "실행 환경을 못 읽었는데 후보가 나왔다");
  assert.equal(held.refs.checkState, undefined, "실행 환경을 못 읽었는데 검사했다");
  assert.ok(runCalls(bin).length - before <= 1, "실행 환경을 못 읽었는데 검사가 docker 를 불렀다");
});

test("reject: 무인 위임이 도는 사이 프로젝트 장소를 local 로 바꾸면 검사 직전에 다시 막힌다 - 허용 카드 없이 이 PC 에서 검사하지 않는다", async () => {
  const bin = fakeBin(["docker"]);
  fakeBrainOnPath(bin.dir);
  const { app, project } = checkWorld(bin, tapScript({ pass: 3 }));
  setProjectLocation(app, project.id, "box", "test");
  saveBrain(app, { name: "boxed", kind: "claude-code", cli: "fake-claude", location: "box" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "month", unlimited: true }, "test");
  createAgent(app, { name: "lead-box", projectId: project.id, role: "lead", brain: "boxed", reviewBrain: null, autoPickup: true, autoStart: false }, "test");
  // 대조군: 장소를 그대로 두면 무인 위임이 후보까지 간다(두뇌·검사 모두 컨테이너 안).
  const ok = await delegate(app, { workItemId: createWork(app, { projectId: project.id, title: "한 줄", body: "MODE=ok" }, "test").id, actor: "test", trigger: "auto" });
  assert.equal(ok.outcome, "candidate", `${ok.outcome} ${ok.hold ?? ""}`);
  assert.equal(runCalls(bin).length, 2, "대조군의 모델·검사가 둘 다 컨테이너에서 돌지 않았다");
  const work = createWork(app, { projectId: project.id, title: "또 한 줄", body: "MODE=ok" }, "test");
  const started = (await beginDelegate(app, { workItemId: work.id, actor: "test", trigger: "auto" }));
  assert.equal(started.status, "running", started.hold ?? "");
  // 입장한 뒤(두뇌가 도는 사이) 프로젝트 장소를 이 PC 로 바꾼다 - 무인 로컬 실행 허용 카드는 없다.
  setProjectLocation(app, project.id, "local", "test");
  const r = await started.done;
  assert.match(r.outcome, /^admission:/, `검사 직전 입장 조건을 다시 보지 않았다: ${r.outcome} ${r.hold ?? ""}`);
  assert.ok(r.refs.commit, "모델이 끝나 후보 커밋까지 와야 한다(검사 직전 단계를 시험한다)");
  assert.equal(r.refs.checkState, undefined, "허용 카드 없이 이 PC 에서 후보를 검사했다");
  assert.equal(runCalls(bin).length, 3, "모델은 컨테이너에서 한 번 돌고 검사는 어디서도 돌지 않아야 한다");
});

// 시험 전용 입장 검사 - 켜 두었을 때만, 검사 직전 재입장(runId 가 있는 요청)에서 다른 DB 연결로 장소를 바꿔 보려 한다.
let midAdmission: ((r: AdmissionRequest) => void) | null = null;
registerAdmission("test-exec-mid-admission", (_app, r) => {
  midAdmission?.(r);
  return { ok: true };
});

test("reject: 검사 직전 재입장 검사와 감싸개 고르기 사이에 다른 연결이 장소를 local 로 바꾸지 못한다 - 한 덩어리(BEGIN IMMEDIATE)에서 읽는다", async () => {
  const bin = fakeBin(["docker"]);
  fakeBrainOnPath(bin.dir);
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 })));
  const home = tmp("orbit-exec-home-");
  const db = openDb(home); // 파일 DB(WAL) - 다른 연결이 같은 파일을 연다
  dbs.push(db);
  const app = makeApp({ home, db, env: bin.env() });
  bootstrap(app);
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
  setProjectLocation(app, project.id, "box", "test");
  saveBrain(app, { name: "boxed", kind: "claude-code", cli: "fake-claude", location: "box" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "month", unlimited: true }, "test");
  createAgent(app, { name: "lead-race", projectId: project.id, role: "lead", brain: "boxed", reviewBrain: null, autoPickup: true, autoStart: false }, "test");
  const other = openDb(home);
  dbs.push(other);
  other.exec("PRAGMA busy_timeout = 0"); // 막히면 기다리지 않고 바로 실패한다(같은 스레드라 기다리면 멈춘다)
  const tries: string[] = [];
  midAdmission = (r) => {
    if (r.kind !== "delegate" || typeof r.runId !== "string") return; // 시작 때 입장은 건드리지 않는다
    try {
      other.prepare("UPDATE projects SET exec_location = 'local' WHERE id = ?").run(project.id);
      tries.push("wrote");
    } catch (e) {
      tries.push(`blocked: ${(e as Error).message.slice(0, 60)}`);
    }
  };
  try {
    const work = createWork(app, { projectId: project.id, title: "한 줄 추가", body: "MODE=ok" }, "test");
    const r = await delegate(app, { workItemId: work.id, actor: "test", trigger: "auto" });
    // 재입장은 두 번 - 후보 검사 준비(입장 + 장소·감싸개 고르기)와 실행 직전 beforeLaunch(ORB-145). 둘 다 한 덩어리 안이라 다른 연결의 쓰기는 막힌다.
    assert.equal(tries.length, 2, `검사 준비·실행 직전 재입장이 한 번씩 돌아야 한다: ${JSON.stringify(tries)}`);
    assert.ok(tries.every((t) => /^blocked/.test(t)), `재입장과 감싸개 고르기 사이에 다른 연결이 장소를 바꿨다: ${JSON.stringify(tries)}`);
    // 장소가 그대로(docker)이므로 입장한 그 장소에서 검사한다 - 두뇌·검사 모두 컨테이너.
    assert.equal(r.outcome, "candidate", `${r.outcome} ${r.hold ?? ""}`);
    assert.equal(runCalls(bin).length, 2, "후보 검사가 컨테이너에서 돌지 않았다(이 PC 에서 돌았다)");
  } finally {
    midAdmission = null;
  }
  // 덩어리가 끝나면 다른 연결도 다시 쓸 수 있다(잠금이 남지 않는다).
  other.prepare("UPDATE projects SET exec_location = 'local' WHERE id = ?").run(project.id);
});

test("reject: 모델이 끝난 뒤 검사 직전에 실행 환경을 못 읽으면 이 PC 로 넘어가지 않고 멈춘다(check-refused)", async () => {
  const bin = fakeBin(["docker"]);
  fakeBrainOnPath(bin.dir);
  const { app, project } = checkWorld(bin, tapScript({ pass: 3 }));
  setProjectLocation(app, project.id, "box", "test");
  // 두뇌는 이 PC 에서 돈다(사람이 누른 위임) - 장소 표가 깨져도 두뇌는 끝나고, 막는 것은 검사 직전의 감싸개다.
  saveBrain(app, { name: "here", kind: "claude-code", cli: "fake-claude", location: "local" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "month", unlimited: true }, "test");
  createAgent(app, { name: "lead-here", projectId: project.id, role: "lead", brain: "here", reviewBrain: null, autoPickup: true, autoStart: false }, "test");
  const work = createWork(app, { projectId: project.id, title: "한 줄 추가", body: "MODE=ok" }, "test");
  const started = (await beginDelegate(app, { workItemId: work.id, actor: "test", trigger: "human" }));
  assert.equal(started.status, "running", started.hold ?? "");
  app.db.exec("UPDATE exec_locations SET config = '{' WHERE name = 'box'");
  const r = await started.done;
  assert.equal(r.outcome, "check-refused", `${r.outcome} ${r.hold ?? ""}`);
  assert.ok(r.refs.commit, "모델이 끝나 후보 커밋까지 와야 한다(검사 직전 단계를 시험한다)");
  assert.equal(r.refs.checkState, undefined, "실행 환경을 못 읽었는데 이 PC 에서 검사했다");
  assert.equal(runCalls(bin).length, 0, "실행 환경을 못 읽었는데 docker 를 불렀다");
});

test("reject: 위임 - 검사 직전 프로젝트 장소의 docker context 가 원격 엔진이면 이 PC·원격 어디서도 검사하지 않고 멈춘다(check-refused) · 엔진은 한 번만 묻는다(#59)", async () => {
  const bin = fakeBin(["docker"], { docker: { contexts: { far: "ssh://dev@build.example.invalid" } } });
  fakeBrainOnPath(bin.dir);
  const { app, project } = checkWorld(bin, tapScript({ pass: 3 }));
  createLocation(app, { kind: "docker", name: "far-box", config: { image: "node:22-bookworm", context: "far" } }, "test");
  setProjectLocation(app, project.id, "far-box", "test");
  saveBrain(app, { name: "here", kind: "claude-code", cli: "fake-claude", location: "local" }, "test");
  createBudget(app, { scope: "global", metric: "runs", window: "month", unlimited: true }, "test");
  createAgent(app, { name: "lead-far", projectId: project.id, role: "lead", brain: "here", reviewBrain: null, autoPickup: true, autoStart: false }, "test");
  const work = createWork(app, { projectId: project.id, title: "한 줄 추가", body: "MODE=ok" }, "test");
  const r = await delegate(app, { workItemId: work.id, actor: "test", trigger: "human" });
  assert.equal(r.outcome, "check-refused", `${r.outcome} ${r.hold ?? ""}`);
  assert.ok(r.refs.commit, "모델이 끝나 후보 커밋까지 와야 한다(검사 직전 단계를 시험한다)");
  assert.equal(r.refs.checkState, undefined, "원격 엔진인데 검사했다");
  assert.match(JSON.stringify(r), /원격 docker 엔진/, "원격 엔진이라 멈췄다는 이유가 없다");
  assert.equal(bin.calls().filter((c) => c.tool === "docker" && c.argv.includes("run")).length, 0, "원격 엔진에 검사 컨테이너를 띄웠다");
  assert.equal(bin.calls().filter((c) => c.tool === "docker" && c.argv[0] === "context").length, 1, "엔진을 한 번만 묻지 않았다");
});

test("reject: 컨테이너·원격으로 감쌀 때 작업 폴더 경로는 그쪽 작업 폴더로 바꾸고, 옮기지 않은 이 PC 경로(작업공간 밖 지시 파일)는 넘기지 않고 HOLD", async () => {
  const work = brainDesk();
  const outside = join(tmp("orbit-exec-out-"), "task.txt");
  writeFileSync(outside, "지시");
  const box = { id: "x", kind: "docker", name: "box", config: { image: "node:22-bookworm", network: "none", brainNetwork: "none", context: null }, isolated: true, createdAt: "", builtin: false } as const;
  const wrapped = wrapCommand(box, { cli: "hermes", args: ["chat", "--in", work, "--out", join(work, "sub", "a.txt")], cwd: work });
  const inner = wrapped.args.slice(wrapped.args.indexOf("node:22-bookworm") + 1);
  assert.deepEqual(inner, ["hermes", "chat", "--in", "/w", "--out", "/w/sub/a.txt"]);
  assert.throws(() => wrapCommand(box, { cli: "hermes", args: ["chat", "--query-file", outside, "--in", work], cwd: work }), (e: unknown) => e instanceof OrbitError && e.code === "HOLD" && /이 PC 경로/.test(e.message));
  // 장소로 옮긴 경로(placed)만 그대로 간다 - 옮기는 길은 stageForLocation(hermes 지시 파일, #41 - test/exec/remote.test.ts).
  const placed = wrapCommand(box, { cli: "hermes", args: ["chat", "--query-file", "/orbit-q/0-task.txt", "--in", work], cwd: work }, { queryDir: tmp("orbit-q-"), placed: new Set(["/orbit-q/0-task.txt"]) });
  assert.deepEqual(placed.args.slice(placed.args.indexOf("node:22-bookworm") + 1), ["hermes", "chat", "--query-file", "/orbit-q/0-task.txt", "--in", "/w"]);
});
