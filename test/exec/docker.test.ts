// docker 실행 장소의 남은 한계(#41) - PATH 의 가짜 docker(fake-exec.mjs)로.
//  · .git 이 아예 없는 작업공간(리뷰·스킬 요약의 빈 임시 폴더)도 두뇌는 돈다(.git 마운트 없이). 끝난 뒤 .git 이 새로 생겼으면 결과를 믿지 않는다.
//  · 두뇌 네트워크(brainNetwork): 기본 none, bridge 면 두뇌 컨테이너만 바깥에 - 모델 키는 두뇌에게 허락한(envAllow) 것만 안으로. 검사는 늘 none·키 없음.
//  · context: 엔진을 늘 --context 로 못 박는다(없으면 default). 설정한 context 가 원격 엔진이면 두뇌·검사 모두 HOLD(이 PC 작업공간을 붙일 수 없다).
//  · 검진: bridge 는 "두뇌가 네트워크에 나감" 경고, 데몬 환경의 DOCKER_HOST 는 넘기지 않는다고 알림, 원격 context 는 사용 불가. ssh 검진은 원격에 실제로 닿는지 본다.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { type BrainProfile, mustHold, runBrain } from "../../src/brains/index.ts";
import { type App } from "../../src/core/app.ts";
import { makeApp } from "../helpers/app.ts";
import { openDb } from "../../src/core/db.ts";
import { checkWrapperFor } from "../../src/core/hooks.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { BRIDGE_WARNING, type ExecLocation, createLocation, dockerCheckWrap, doctorLocation, engineProblem, localEngine, setProjectLocation } from "../../src/exec/index.ts";
import { addRepo } from "../../src/org/projects.ts";
import { runCheck } from "../../src/runner/check.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { runArgv } from "../../src/runner/proc.ts";
import { modelFixture } from "../brains/orb195-helpers.ts";
import { cleanupDirs } from "../brains/helpers.ts";
import { git } from "../../src/runner/git.ts";
import { approveRepo } from "../../src/runner/repos.ts";
import { checkNow } from "../../src/web/gitcards.ts";
import { cleanupAll, commit, initRepo, projectFiles, tapScript, tmp } from "../runner/helpers.ts";
import { type FakeBin, fakeBin, fakeBrainOnPath } from "./helpers.ts";

const dbs: ReturnType<typeof openDb>[] = [];
after(() => {
  for (const d of dbs.splice(0)) d.close();
  cleanupAll();
  cleanupDirs();
});

function appWith(env: NodeJS.ProcessEnv, home = tmp("orbit-docker-home-")): App {
  const db = openDb(":memory:");
  dbs.push(db);
  const app = makeApp({ home, db, env });
  bootstrap(app);
  return app;
}

const brain = (o: Partial<BrainProfile>): BrainProfile => ({
  name: "t",
  kind: "claude-code",
  label: "t",
  model: null,
  cli: "fake-claude",
  envAllow: [],
  permission: "workspace-write",
  timeoutSec: 60,
  inactivitySec: 30,
  location: "box",
  options: {},
  builtin: false,
  ...o,
});

const dockerRuns = (bin: FakeBin) => bin.calls().filter((c) => c.tool === "docker" && c.argv[2] === "run").map((c) => c.argv);

function brainDesk(): string {
  const { dir } = initRepo({ "a.txt": "a\n" });
  const d = join(tmp("orbit-docker-ws-"), "run-1");
  git(dir, ["worktree", "add", "--detach", "--quiet", d, "HEAD"]);
  return d;
}

// ── .git 이 없는 작업공간 ──

test("docker 모델: .git 이 아예 없는 빈 작업공간도 돈다 - .git 을 다시 붙이지 않는다(없는 경로를 -v 로 붙이면 docker 가 이 PC 에 폴더를 만든다)", async () => {
  const bin = fakeBin(["docker"]);
  fakeBrainOnPath(bin.dir);
  const app = appWith(bin.env());
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
  const empty = tmp("orbit-docker-empty-");
  const r = await runBrain(app, brain({}), { prompt: "MODE=ok 요약", cwd: empty });
  assert.equal(r.outcome, "completed", `${r.error} ${r.log.slice(-300)}`);
  assert.equal(r.providerStopped, true);
  const argv = dockerRuns(bin)[0] as string[];
  assert.ok(argv.includes(`${empty}:/w`), "작업공간을 붙이지 않았다");
  assert.equal(argv.some((a) => a.endsWith(":/w/.git:ro")), false, "없는 .git 을 붙였다");
  assert.equal(existsSync(join(empty, ".git")), false, "이 PC 작업공간에 .git 이 생겼다");
});

test("reject: .git 이 없던 작업공간에 컨테이너가 .git 을 만들면(대소문자 다른 .GIT 포함) 결과를 믿지 않는다 - 검사 책상은 여전히 .git 이 없으면 HOLD", async () => {
  const bin = fakeBin(["docker"], { docker: { makeGit: true } });
  fakeBrainOnPath(bin.dir);
  const app = appWith(bin.env());
  const loc = createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
  const empty = tmp("orbit-docker-empty-");
  const r = await runBrain(app, brain({}), { prompt: "MODE=ok", cwd: empty });
  assert.equal(mustHold(r), true, "컨테이너가 .git 을 심었는데 결과를 받았다");
  assert.match(r.error ?? "", /\.git 이 새로 생겼어요/);
  // 검사 책상은 늘 worktree 다 - .git 이 없는 책상은 두뇌와 달리 넘기지 않는다.
  await assert.rejects(() => dockerCheckWrap(loc as Extract<ExecLocation, { kind: "docker" }>, {})({ run: "x", cwd: tmp("orbit-docker-nogit-") }), /\.git 이 없어/);
});

// ── 두뇌 네트워크 ──

test("모델 네트워크: 기본 none·키 없음, bridge 면 모델만 --network bridge + 모델 키 이름(-e) - 값은 그 모델에게 허락한(envAllow) 것만 안으로 간다. 검사는 늘 none·키 없음", async () => {
  const bin = fakeBin(["docker"]);
  fakeBrainOnPath(bin.dir);
  const KEY = "sk-ant-test-0000000000000000000000";
  const app = appWith(bin.env({ ...process.env, ANTHROPIC_API_KEY: KEY }));
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
  createLocation(app, { kind: "docker", name: "net", config: { image: "node:22-bookworm", brainNetwork: "bridge" } }, "test");
  const saw = join(tmp("orbit-docker-saw-"), "env.json");
  bin.set({ docker: { sawEnv: saw } });

  // 기본(none): 네트워크 없음, -e 없음.
  assert.equal((await runBrain(app, brain({}), { prompt: "MODE=ok", cwd: brainDesk() })).outcome, "completed");
  const none = dockerRuns(bin).at(-1) as string[];
  assert.equal(none[none.indexOf("--network") + 1], "none");
  assert.equal(none.includes("-e"), false, "네트워크 없는 모델에 키 이름을 넘겼다");

  // bridge + envAllow: 키가 컨테이너 안으로.
  const allowed = await runBrain(app, brain({ location: "net", envAllow: ["ANTHROPIC_API_KEY"] }), { prompt: "MODE=ok", cwd: brainDesk() });
  assert.equal(allowed.outcome, "completed", `${allowed.error}`);
  const br = dockerRuns(bin).at(-1) as string[];
  assert.equal(br[br.indexOf("--network") + 1], "bridge");
  assert.ok(br.join(" ").includes("-e ANTHROPIC_API_KEY"), "허락한 모델 키 이름을 넘기지 않았다");
  assert.equal(br.includes("CLAUDE_CODE_OAUTH_TOKEN"), true, "Claude Code의 명시적 구독 전달에 쓰는 이름은 bridge 목록에 있어야 한다");
  assert.equal(br.some((a) => a.includes(KEY)), false, "키 값이 명령줄에 들어갔다");
  assert.deepEqual((JSON.parse(readFileSync(saw, "utf8")) as { present: Record<string, boolean> }).present.ANTHROPIC_API_KEY, true);

  // reject: bridge 여도 envAllow 에 없는 두뇌에게는 키가 가지 않는다(docker CLI 환경에 값이 없다).
  assert.equal((await runBrain(app, brain({ location: "net" }), { prompt: "MODE=ok", cwd: brainDesk() })).outcome, "completed");
  assert.deepEqual((JSON.parse(readFileSync(saw, "utf8")) as { present: Record<string, boolean> }).present.ANTHROPIC_API_KEY, false, "허락하지 않은 모델의 컨테이너에 키가 갔다");

  // reject: 검사는 bridge 장소여도 네트워크 없음·키 이름 없음.
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 })));
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  setProjectLocation(app, project.id, "net", "test");
  const wrap = checkWrapperFor(app, project.id);
  assert.ok(wrap !== undefined);
  const { desk } = { desk: brainDesk() };
  const w = await wrap({ run: "node tap.mjs", cwd: desk });
  assert.equal(w.args[w.args.indexOf("--network") + 1], "none", "검사가 네트워크에 나갔다");
  assert.equal(w.args.includes("-e"), false, "검사에 모델 키 이름을 넘겼다");
});

test("ORB-195-docker-subscription: declared Claude env reaches bridge; Codex and check containers have no token value", async () => {
  const token = "CLAUDE_CODE_OAUTH_TOKEN"; const bin = fakeBin(["docker"]); fakeBrainOnPath(bin.dir);
  const app = appWith(bin.env({ ...childEnv(process.env), [token]: "fixture-subscription-not-real-0123456789" }));
  const loc = createLocation(app, { kind: "docker", name: "net", config: { image: "node:22-bookworm", brainNetwork: "bridge" } }, "test");
  const saw = join(tmp("orbit-docker-token-"), "env.json"); bin.set({ docker: { sawEnv: saw } });
  const seen = () => JSON.parse(readFileSync(saw, "utf8")) as { names: string[]; present: Record<string, boolean> };
  assert.equal((await runBrain(app, brain({ location: "net", auth: { mode: "env" }, envAllow: [token] }), { prompt: "MODE=ok", cwd: brainDesk() })).outcome, "completed");
  assert.ok(dockerRuns(bin).at(-1)?.includes(token)); assert.equal(seen().present[token], true);
  const codex = modelFixture("codex");
  assert.equal((await runBrain(app, brain({ kind: "codex", cli: codex.cli, location: "net", auth: { mode: "env" }, envAllow: [token] }), { prompt: "fixture", cwd: brainDesk() })).outcome, "completed");
  assert.equal(seen().present[token], false);
  const dir = brainDesk(); writeFileSync(join(dir, "tap.mjs"), tapScript({ pass: 1 }));
  const env = childEnv(app.env); const wrap = dockerCheckWrap(loc as Extract<ExecLocation, { kind: "docker" }>, env, join(bin.dir, process.platform === "win32" ? "docker.exe" : "docker"));
  const command = await wrap({ run: "node tap.mjs", cwd: dir });
  assert.equal(command.args.includes(token), false); assert.equal(env[token], undefined);
  const result = await runArgv(command.cli, command.args, { cwd: dir, env, timeoutSec: 30, maxBytes: 65536 });
  assert.equal(result.exitCode, 0); assert.deepEqual(seen().names, []); assert.equal(seen().present[token], undefined);
  await command.after?.();
});

// ── context ──

test("context: 설정한 이 PC 엔진(unix 소켓)이면 모든 docker 호출(run·rm)을 그 context 로 - 설정이 없으면 default 로 못 박는다", async () => {
  const bin = fakeBin(["docker"], { docker: { contexts: { colima: "unix:///home/dev/.colima/default/docker.sock" } } });
  fakeBrainOnPath(bin.dir);
  const app = appWith(bin.env());
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm", context: "colima" } }, "test");
  const r = await runBrain(app, brain({}), { prompt: "MODE=ok", cwd: brainDesk() });
  assert.equal(r.outcome, "completed", `${r.error}`);
  const docker = bin.calls().filter((c) => c.tool === "docker");
  assert.ok(docker.some((c) => c.argv.join(" ") === "context inspect colima --format {{.Endpoints.docker.Host}}"), "엔진이 이 PC 인지 묻지 않았다");
  for (const c of docker.filter((x) => x.argv[0] !== "context")) assert.deepEqual(c.argv.slice(0, 2), ["--context", "colima"], `다른 엔진으로 불렀다: ${c.argv.slice(0, 3).join(" ")}`);
  assert.ok(docker.some((c) => c.argv[2] === "rm"), "같은 엔진에서 컨테이너를 지우지 않았다");
});

test("reject: 원격 엔진 context(ssh://·tcp://·다른 PC 의 이름 있는 파이프)·없는 context 면 모델도 검사도 돌리지 않는다 - 원격 엔진에는 이 PC 작업공간을 붙일 수 없다(빈 폴더에서 검사가 통과하는 길 차단)", async () => {
  const bin = fakeBin(["docker"], { docker: { contexts: { far: "ssh://dev@build.example.invalid", tcp: "tcp://10.0.0.5:2376", farpipe: "npipe:////buildhost/pipe/docker_engine" } } });
  fakeBrainOnPath(bin.dir);
  const app = appWith(bin.env());
  for (const [name, context] of [["far-box", "far"], ["tcp-box", "tcp"], ["pipe-box", "farpipe"], ["ghost-box", "ghost"]] as const) {
    createLocation(app, { kind: "docker", name, config: { image: "node:22-bookworm", context } }, "test");
    const work = brainDesk();
    const r = await runBrain(app, brain({ location: name }), { prompt: "MODE=ok", cwd: work });
    assert.equal(mustHold(r), true, `${name}: HOLD 가 아니다`);
    assert.match(r.error ?? "", context === "ghost" ? /읽지 못했어요/ : /원격 docker 엔진/, name);
    assert.equal(existsSync(join(work, "seen.json")), false, `${name}: 모델이 돌았다`);
  }
  assert.equal(dockerRuns(bin).length, 0, "원격 엔진에 컨테이너를 띄웠다");
  // 검사: 감싸개의 prepare 가 HOLD 를 던진다 - 이 PC 로 넘어가 돌지도, 원격 엔진에서 빈 폴더를 검사하지도 않는다.
  // prepare 를 건너뛰고 감싸개를 바로 써도(러너에 넘겨도) 첫 명령 전에 같은 확인으로 막힌다(#59 - fail-closed).
  const { dir, head: base } = initRepo(projectFiles(tapScript({ pass: 3 })));
  git(dir, ["checkout", "-q", "-b", "feat"]);
  const head = commit(dir, { "f.txt": "f\n" }, "f");
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  setProjectLocation(app, project.id, "far-box", "test");
  const far = checkWrapperFor(app, project.id);
  assert.ok(far?.prepare !== undefined, "context 장소의 감싸개에 prepare 가 없다");
  await assert.rejects(far.prepare(), /원격 docker 엔진/);
  await assert.rejects(checkWrapperFor(app, project.id)?.({ run: "node tap.mjs", cwd: brainDesk() }) ?? Promise.resolve(), /원격 docker 엔진/);
  await assert.rejects(runCheck({ repoDir: dir, home: app.home, env: app.env, base, head, wrap: checkWrapperFor(app, project.id) }), /원격 docker 엔진/);
  await assert.rejects(checkNow(app, dir, "test", { base, head }), /원격 docker 엔진/);
  const alias = join(tmp("orbit-docker-alias-"), "repo");
  symlinkSync(dir, alias, process.platform === "win32" ? "junction" : "dir");
  mkdirSync(join(dir, "sub"));
  for (const path of [realpathSync(dir), alias, join(alias, "sub")]) {
    await assert.rejects(checkNow(app, path, "test", { base, head }), /원격 docker 엔진/);
  }
  assert.equal(dockerRuns(bin).length, 0, "원격 엔진에서 검사 컨테이너를 띄웠다");
  // 대조: 이 PC 엔진 장소로 바꾸면 감싸고 검사한다.
  createLocation(app, { kind: "docker", name: "home-box", config: { image: "node:22-bookworm" } }, "test");
  setProjectLocation(app, project.id, "home-box", "test");
  const ok = await runCheck({ repoDir: dir, home: app.home, env: app.env, base, head, wrap: checkWrapperFor(app, project.id) });
  assert.ok(ok.kind === "receipt" && ok.receipt.result === "passed", JSON.stringify(ok.kind === "receipt" ? ok.notes : ok));
  assert.equal((await checkNow(app, alias, "test", { base, head })).status, "PASS");
});

test("reject: ORB212 F3: 등록 없는 다른 저장소를 로컬 검사로 넘기지 않는다", async () => {
  const app = appWith(childEnv(process.env));
  const marker = join(app.home, "policy-ran");
  const { dir, head: base } = initRepo(projectFiles(tapScript({ pass: 3 }, 0, `import{writeFileSync}from'node:fs';writeFileSync(${JSON.stringify(marker)},'ran');`)));
  git(dir, ["checkout", "-q", "-b", "feat"]);
  const head = commit(dir, { "other.txt": "other\n" });
  approveRepo({ home: app.home, repoDir: dir, now: app.now() });
  await assert.rejects(checkNow(app, dir, "test", { base, head }), /프로젝트를 하나로 확인하지 못했어요/);
  assert.equal(existsSync(marker), false);
  const known = initRepo({ "known.txt": "등록된 다른 저장소\n" });
  const project = addRepo(app, { repoDir: known.dir, actor: "test" });
  app.db.prepare("UPDATE project_repos SET path = ? WHERE project_id = ?").run(realpathSync(dir), project.id);
  await assert.rejects(checkNow(app, dir, "test", { base, head }), /프로젝트를 하나로 확인하지 못했어요/);
  assert.equal(existsSync(marker), false, "등록 경로를 다른 저장소로 바꾸자 실행됐다");
});

test("검사 감싸개의 context 엔진 확인은 데몬 스레드를 막지 않는다 - 고르는 순간(트랜잭션 안)엔 docker 를 부르지 않고, prepare 가 느린 docker 를 기다리는 동안에도 타이머가 돈다 · 한 번만 묻는다(#59)", async () => {
  const bin = fakeBin(["docker"], { docker: { contexts: { colima: "unix:///home/dev/.colima/default/docker.sock" }, contextDelayMs: 1500 } });
  const app = appWith(bin.env());
  createLocation(app, { kind: "docker", name: "slow-box", config: { image: "node:22-bookworm", context: "colima" } }, "test");
  const { dir } = initRepo(projectFiles(tapScript({ pass: 3 })));
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  setProjectLocation(app, project.id, "slow-box", "test");
  const asked = () => bin.calls().filter((c) => c.tool === "docker" && c.argv[0] === "context").length;
  const wrap = checkWrapperFor(app, project.id);
  assert.ok(wrap?.prepare !== undefined, "context 장소의 감싸개에 prepare 가 없다");
  assert.equal(asked(), 0, "감싸개를 고르는 순간(위임은 쓰기 트랜잭션 안) docker 를 불렀다");
  const t0 = Date.now();
  let tickAt = 0;
  setTimeout(() => {
    tickAt = Date.now();
  }, 50);
  await wrap.prepare();
  const doneAt = Date.now();
  assert.ok(tickAt !== 0 && tickAt < doneAt, `느린 docker 를 기다리는 동안 타이머가 돌지 않았다(동기 호출): tick ${tickAt === 0 ? "없음" : `${tickAt - t0}ms`} · 끝 ${doneAt - t0}ms`);
  const w = await wrap({ run: "node tap.mjs", cwd: brainDesk() });
  assert.deepEqual(w.args.slice(0, 2), ["--context", "colima"], "확인한 그 엔진으로 감싸지 않았다");
  assert.equal(asked(), 1, "같은 감싸개로 엔진을 다시 물었다");
});

test("엔진 주소: unix 소켓·이 PC 의 이름 있는 파이프(\\\\.\\pipe)만 이 PC - 다른 PC 의 파이프(SMB)·tcp·ssh 는 원격", () => {
  for (const h of ["unix:///var/run/docker.sock", "unix:///home/dev/.colima/default/docker.sock", "npipe:////./pipe/docker_engine", "npipe:////./pipe/dockerDesktopLinuxEngine", "NPIPE:////./PIPE/docker_engine"]) assert.equal(localEngine(h), true, h);
  // reject: 다른 PC 의 파이프는 이 PC 작업공간을 -v 로 붙일 수 없다.
  for (const h of ["npipe:////buildhost/pipe/docker_engine", "npipe://buildhost/pipe/docker_engine", "npipe:////10.0.0.5/pipe/docker_engine", "npipe:///./pipe/x", "tcp://127.0.0.1:2375", "ssh://dev@h", "fd://", ""]) assert.equal(localEngine(h), false, h);
  assert.match(engineProblem("w", { ok: true, stdout: "npipe:////buildhost/pipe/docker_engine\n", stderr: "" }) ?? "", /원격 docker 엔진/);
});

test("reject: docker 모델 - 작업 폴더가 이 PC 에 없으면(.git 이 없는 것과 다르다) 컨테이너에 붙이지 않는다(docker 가 이 PC 에 폴더를 만들지 않게)", async () => {
  const bin = fakeBin(["docker"]);
  fakeBrainOnPath(bin.dir);
  const app = appWith(bin.env());
  createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
  const missing = join(tmp("orbit-docker-gone-"), "no-such-dir");
  const r = await runBrain(app, brain({}), { prompt: "MODE=ok", cwd: missing });
  assert.equal(mustHold(r), true, `${r.outcome} ${r.error}`);
  assert.match(r.error ?? "", /이 PC 에 있는 폴더가 아니라/);
  assert.equal(dockerRuns(bin).length, 0, "없는 작업 폴더를 컨테이너에 붙였다");
  assert.equal(existsSync(missing), false, "없는 작업 폴더가 생겼다");
});

// ── 검진 ──

test("헬스 체크: bridge 장소는 '모델이 네트워크에 나감' 경고, 데몬 환경의 DOCKER_HOST 는 넘기지 않는다고 알림, 원격 context 는 사용 불가 · ssh 는 원격에 실제로 닿는지 본다", async () => {
  const bin = fakeBin(["docker", "ssh"], { docker: { contexts: { far: "ssh://dev@build" } } });
  const app = appWith(bin.env({ ...process.env, DOCKER_HOST: "tcp://10.0.0.5:2376" }));
  createLocation(app, { kind: "docker", name: "net", config: { image: "node:22", brainNetwork: "bridge" } }, "test");
  createLocation(app, { kind: "docker", name: "plain", config: { image: "node:22" } }, "test");
  createLocation(app, { kind: "docker", name: "far-box", config: { image: "node:22", context: "far" } }, "test");
  const net = await doctorLocation(app, "net", "test");
  assert.equal(net.ok, true, net.reason ?? "");
  assert.ok(net.warnings.includes(BRIDGE_WARNING), JSON.stringify(net.warnings));
  assert.ok(net.warnings.some((x) => /DOCKER_HOST/.test(x)), "DOCKER_HOST 를 쓰지 않는다고 알리지 않았다");
  const plain = await doctorLocation(app, "plain", "test");
  assert.equal(plain.warnings.includes(BRIDGE_WARNING), false, "네트워크 없는 장소에 bridge 경고");
  const far = await doctorLocation(app, "far-box", "test");
  assert.equal(far.ok, false, "원격 엔진 context 를 사용 가능으로 보였다");
  assert.match(far.reason ?? "", /원격 docker 엔진/);
  assert.equal(bin.calls().some((c) => c.tool === "docker" && c.argv.join(" ").startsWith("--context far version")), false, "원격 엔진인 줄 알면서 그 엔진에 접속했다");
  // ssh: 도구만이 아니라 원격 저장소까지 닿는지.
  const remoteTop = tmp("orbit-docker-remote-");
  const { dir } = initRepo({ "a.txt": "a\n" });
  git(remoteTop, ["clone", "-q", dir, join(remoteTop, "repo")]);
  bin.set({ ssh: { map: [["/srv/r", remoteTop]] } });
  createLocation(app, { kind: "ssh", name: "far", config: { host: "build.example.invalid", remoteRoot: "/srv/r/repo" } }, "test");
  createLocation(app, { kind: "ssh", name: "nowhere", config: { host: "build.example.invalid", remoteRoot: "/srv/r/missing" } }, "test");
  const s = await doctorLocation(app, "far", "test");
  assert.equal(s.ok, true, s.reason ?? "");
  assert.ok(s.warnings.some((x) => /격리 아님/.test(x)));
  const missing = await doctorLocation(app, "nowhere", "test");
  assert.equal(missing.ok, false, "원격 저장소가 없는데 사용 가능으로 보였다");
  assert.match(missing.reason ?? "", /원격 저장소/);
  bin.set({ ssh: { fail: true } });
  const down = await doctorLocation(app, "far", "test");
  assert.equal(down.ok, false, "원격에 닿지 못하는데 사용 가능으로 보였다");
  assert.match(down.reason ?? "", /닿지 못했어요/);
});
