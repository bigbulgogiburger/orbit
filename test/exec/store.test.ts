// 실행 장소 표·감싸기 시험 — local 은 늘 있고(격리 아님), docker 는 격리 1·ssh 는 0(종류로 정함, DB CHECK 도 막음),
// 격리 판정은 하트비트와 같은 규칙(모르는 이름·깨진 줄은 격리 아님), 감싼 명령은 안전 문자 규칙을 통과해야 하고 ssh 는 BatchMode 를 늘 켠다.
// 막혀야 하는 것: 셸 메타문자·옵션 끼워 넣기(-로 시작)·네트워크 켜기·모르는 칸, 쓰는 중인 장소 지우기, 없는 장소 이름 고르기(400).
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import test, { after } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertSafeArgs } from "../../src/brains/stream.ts";
import { run } from "../../src/core/db.ts";
import { checkWrapperFor, locationProblem } from "../../src/core/hooks.ts";
import {
  type ExecLocation,
  createLocation,
  deleteLocation,
  dockerCheckWrap,
  ensureExec,
  findLocation,
  isolatedLocationOf,
  listLocations,
  remoteWords,
  sealBroken,
  sealGit,
  setProjectLocation,
  sshBase,
  wrapCommand,
} from "../../src/exec/index.ts";
import { createProject, updateProject } from "../../src/org/projects.ts";
import { git } from "../../src/runner/git.ts";
import { cleanupAll, initRepo, tmp } from "../runner/helpers.ts";
import { orgApp, rejectsCode, throwsCode } from "../org/helpers.ts";

after(cleanupAll);

const docker = (app: ReturnType<typeof orgApp>, name = "box", image = "node:22-bookworm") => createLocation(app, { kind: "docker", name, config: { image } }, "test");
const ssh = (app: ReturnType<typeof orgApp>, name = "far") => createLocation(app, { kind: "ssh", name, config: { host: "build.example.invalid", user: "dev", port: 2222, remoteRoot: "/srv/repo" } }, "test");

/** 저장소 + 그 worktree(맨 위 .git 이 저장소 밖을 가리키는 파일) — 임시 책상·후보 작업공간과 같은 모양. */
function desk(name = "w", files: Record<string, string> = { "a.txt": "a\n" }): { repo: string; desk: string } {
  const { dir } = initRepo(files);
  const d = join(tmp("orbit-exec-desk-"), name);
  git(dir, ["worktree", "add", "--detach", "--quiet", d, "HEAD"]);
  return { repo: dir, desk: d };
}

test("local 은 표에 줄이 없어도 늘 있고 격리가 아니다 - docker 는 격리 1, ssh 는 격리 0(사람이 고르는 칸이 아니다)", () => {
  const app = orgApp();
  const locs = listLocations(app);
  assert.deepEqual(locs.map((l) => [l.name, l.kind, l.isolated]), [["local", "local", false]]);
  assert.equal(findLocation(app, "local")?.kind, "local");
  const d = docker(app);
  const s = ssh(app);
  // 두뇌 네트워크는 기본 none, context 는 기본 없음(= default 엔진) — #41.
  assert.deepEqual([d.kind, d.isolated, d.config], ["docker", true, { image: "node:22-bookworm", network: "none", brainNetwork: "none", context: null }]);
  assert.deepEqual([s.kind, s.isolated], ["ssh", false]);
  assert.deepEqual(listLocations(app).map((l) => l.name), ["local", "box", "far"]);
  // 사람이 격리 칸을 보내도 받지 않는다(모르는 칸).
  throwsCode(() => createLocation(app, { kind: "ssh", name: "liar", config: { host: "h", remoteRoot: "/r" }, isolated: true }, "t"), "BAD_INPUT", "격리 칸 받음");
  throwsCode(() => createLocation(app, { kind: "local", name: "another", config: {} }, "t"), "BAD_INPUT", "local 을 만들었다");
});

test("reject: DB 를 손으로 고쳐도 ssh 를 격리 1 로, docker 를 격리 0 으로 만들 수 없다(CHECK)", () => {
  const app = orgApp();
  ensureExec(app);
  assert.throws(() => run(app.db, "INSERT INTO exec_locations (id, kind, name, config, isolated, created_at) VALUES ('exl-a-00000000', 'ssh', 'x', '{}', 1, 'now')"));
  assert.throws(() => run(app.db, "INSERT INTO exec_locations (id, kind, name, config, isolated, created_at) VALUES ('exl-b-00000000', 'docker', 'y', '{}', 0, 'now')"));
  assert.throws(() => run(app.db, "INSERT INTO exec_locations (id, kind, name, config, isolated, created_at) VALUES ('exl-c-00000000', 'local', 'z', '{}', 1, 'now')"));
});

test("reject: 안전하지 않은 이름·이미지·호스트·경로·네트워크·모르는 칸은 통째로 거절한다", () => {
  const app = orgApp();
  const bad: [string, unknown][] = [
    ["이름 대문자", { kind: "docker", name: "Box", config: { image: "node" } }],
    ["이름 local", { kind: "docker", name: "local", config: { image: "node" } }],
    ["이름 id 모양", { kind: "docker", name: "exl-mabc123-1a2b3c4d", config: { image: "node" } }],
    ["이미지 셸 메타", { kind: "docker", name: "b1", config: { image: "node;rm -rf /" } }],
    ["이미지 옵션 끼우기", { kind: "docker", name: "b2", config: { image: "--privileged" } }],
    ["이미지 $()", { kind: "docker", name: "b3", config: { image: "node$(id)" } }],
    ["네트워크 켜기", { kind: "docker", name: "b4", config: { image: "node", network: "host" } }],
    ["docker 모르는 칸", { kind: "docker", name: "b5", config: { image: "node", privileged: true } }],
    ["호스트 옵션 끼우기", { kind: "ssh", name: "s1", config: { host: "-oProxyCommand=calc", remoteRoot: "/r" } }],
    ["호스트 공백", { kind: "ssh", name: "s2", config: { host: "a b", remoteRoot: "/r" } }],
    ["사용자 메타", { kind: "ssh", name: "s3", config: { host: "h", user: "a;b", remoteRoot: "/r" } }],
    ["포트 범위", { kind: "ssh", name: "s4", config: { host: "h", port: 70000, remoteRoot: "/r" } }],
    ["경로 상대", { kind: "ssh", name: "s5", config: { host: "h", remoteRoot: "srv/repo" } }],
    ["경로 ..", { kind: "ssh", name: "s6", config: { host: "h", remoteRoot: "/srv/../etc" } }],
    ["경로 공백", { kind: "ssh", name: "s7", config: { host: "h", remoteRoot: "/srv/my repo" } }],
    ["경로 $", { kind: "ssh", name: "s8", config: { host: "h", remoteRoot: "/srv/$HOME" } }],
    ["ssh 옵션 칸", { kind: "ssh", name: "s9", config: { host: "h", remoteRoot: "/r", options: ["-oBatchMode=no"] } }],
  ];
  for (const [label, input] of bad) throwsCode(() => createLocation(app, input, "t"), "BAD_INPUT", label);
  assert.deepEqual(listLocations(app).map((l) => l.name), ["local"], "거절한 것이 남았다");
  docker(app);
  throwsCode(() => docker(app), "CONFLICT", "같은 이름");
});

test("격리 판정(하트비트와 같은 규칙): docker 장소 프로젝트만 참 - local·ssh·모르는 이름·깨진 줄은 거짓", () => {
  const app = orgApp();
  const d = docker(app);
  const s = ssh(app);
  const p = createProject(app, { name: "격리 시험" }, "t");
  assert.equal(isolatedLocationOf(app, p.id), false, "local 이 격리로 읽혔다");
  setProjectLocation(app, p.id, "box", "t");
  assert.equal(isolatedLocationOf(app, p.id), true);
  setProjectLocation(app, p.id, d.id, "t");
  assert.equal(isolatedLocationOf(app, p.id), true, "id 로 고른 docker");
  setProjectLocation(app, p.id, s.name, "t");
  assert.equal(isolatedLocationOf(app, p.id), false, "ssh 가 격리로 읽혔다");
  // reject: 표에 없는 이름은 프로젝트에 고를 수 없고(400), 손으로 넣어도 격리가 아니다.
  throwsCode(() => setProjectLocation(app, p.id, "ghost", "t"), "BAD_INPUT", "없는 장소");
  throwsCode(() => updateProject(app, p.id, { execLocation: "ghost" }, "t"), "BAD_INPUT", "PATCH 로 없는 장소");
  assert.equal(locationProblem(app, "ghost") !== null, true);
  assert.equal(locationProblem(app, "local"), null);
  run(app.db, "UPDATE projects SET exec_location = 'ghost' WHERE id = ?", p.id);
  assert.equal(isolatedLocationOf(app, p.id), false, "모르는 이름이 격리로 읽혔다");
  // reject: docker 줄의 설정이 깨지면(손으로 고친 DB) 격리로 읽지 않는다.
  setProjectLocation(app, p.id, "box", "t");
  run(app.db, "UPDATE exec_locations SET config = '{\"image\":\"x;y\"}' WHERE id = ?", d.id);
  assert.equal(isolatedLocationOf(app, p.id), false, "깨진 docker 줄이 격리로 읽혔다");
  assert.equal(findLocation(app, "box"), null);
});

test("지우기: local 은 못 지우고, 프로젝트가 쓰는 장소는 거절(CONFLICT) - 장소를 바꾼 뒤에는 지워진다", () => {
  const app = orgApp();
  docker(app);
  const p = createProject(app, { name: "쓰는 중" }, "t");
  setProjectLocation(app, p.id, "box", "t");
  throwsCode(() => deleteLocation(app, "local", "t"), "BAD_INPUT", "local 지움");
  throwsCode(() => deleteLocation(app, "box", "t"), "CONFLICT", "쓰는 중인 장소를 지웠다");
  setProjectLocation(app, p.id, "local", "t");
  deleteLocation(app, "box", "t");
  assert.equal(findLocation(app, "box"), null);
  throwsCode(() => deleteLocation(app, "box", "t"), "NOT_FOUND", "두 번 지움");
});

test("wrapCommand: local 그대로 · docker 는 --network none·마운트·이미지 뒤에 명령 · ssh 는 BatchMode 를 늘 켜고 env -C 로 원격 폴더에서", () => {
  const app = orgApp();
  const cwd = `${tmpdir()}${tmpdir().includes("\\") ? "\\" : "/"}run-1`;
  const c = { cli: "claude", args: ["-p", "--output-format", "stream-json"], cwd };
  assert.deepEqual(wrapCommand(findLocation(app, "local") as ExecLocation, c), c);
  const d = wrapCommand(docker(app), c, { name: "orbit-t1" });
  assert.equal(d.cli, "docker");
  assert.deepEqual(d.args, ["--context", "default", "run", "--rm", "-i", "--name", "orbit-t1", "--network", "none", "-v", `${cwd}:/w`, "-v", `${join(cwd, ".git")}:/w/.git:ro`, "-w", "/w", "node:22-bookworm", "claude", "-p", "--output-format", "stream-json"]);
  assert.match(wrapCommand(docker(app, "box2"), c).args[6] as string, /^orbit-[0-9a-f]{16}$/, "컨테이너에 지울 이름을 붙이지 않았다");
  assert.equal(d.cwd, tmpdir(), "docker 를 작업 폴더(저장소)에서 찾을 수 있다");
  assertSafeArgs(d.cli, d.args);
  const s = ssh(app);
  const w = wrapCommand(s, c);
  assert.equal(w.cli, "ssh");
  assert.deepEqual(w.args, ["-o", "BatchMode=yes", "-T", "-o", "ForwardAgent=no", "-o", "ForwardX11=no", "-o", "ClearAllForwardings=yes", "-p", "2222", "dev@build.example.invalid", "--", "env", "-C", "/srv/repo/.orbit-wt/run-1", "claude", "-p", "--output-format", "stream-json"]);
  assert.deepEqual(sshBase({ host: "h", user: null, port: null, remoteRoot: "/r" }).slice(0, 2), ["-o", "BatchMode=yes"]);
  // reject: 원격 두뇌가 이 PC 의 ssh-agent·되돌린 포트로 거꾸로 닿는 길은 사용자 ssh 설정과 무관하게 늘 끈다(명령줄 -o 가 설정 파일보다 먼저, #41).
  const head = sshBase({ host: "h", user: null, port: null, remoteRoot: "/r" }).join(" ");
  for (const o of ["-o ForwardAgent=no", "-o ForwardX11=no", "-o ClearAllForwardings=yes"]) assert.ok(head.includes(o), `ssh 앞머리에 ${o} 가 없다`);
  assert.ok(head.indexOf("ClearAllForwardings") < head.indexOf(" h"), "옵션이 호스트 뒤(원격 명령 쪽)에 붙었다");
  assert.deepEqual(wrapCommand(s, c, { remoteDir: "/srv/repo/.orbit-wt/other" }).args.slice(-6, -4), ["-C", "/srv/repo/.orbit-wt/other"]);
});

test("reject: 감쌀 명령에 셸 메타문자가 있으면 장소와 무관하게 던진다 - ssh 는 공백·역슬래시까지(원격 셸이 쪼개거나 읽는다)", () => {
  const app = orgApp();
  const cwd = `${tmpdir()}${tmpdir().includes("\\") ? "\\" : "/"}run-1`;
  const locs = [findLocation(app, "local") as ExecLocation, docker(app), ssh(app)];
  for (const arg of ["a;b", "a&&b", "$(id)", "`id`", "a|b", "a>b", "'q'", '"q"', "a\nb", "*"]) {
    for (const l of locs) assert.throws(() => wrapCommand(l, { cli: "claude", args: ["-p", arg], cwd }), `${l.kind} 가 ${JSON.stringify(arg)} 를 받았다`);
  }
  assert.throws(() => wrapCommand(locs[0] as ExecLocation, { cli: "rm -rf", args: [], cwd }), "실행 파일 메타");
  for (const arg of ["two words", "C:\\x", "~/x"]) assert.throws(() => wrapCommand(locs[2] as ExecLocation, { cli: "claude", args: [arg], cwd }), `ssh 가 ${arg} 를 받았다`);
  assert.throws(() => remoteWords(["cd", "/x", "&&", "id"]), "원격 && 를 받았다");
  assert.throws(() => remoteWords(["C:\\evil.exe"]), "원격 실행 파일 모양");
  assert.deepEqual(remoteWords(["git", "-C", "/srv/repo", "cat-file", "-t", "a".repeat(40)]), ["git", "-C", "/srv/repo", "cat-file", "-t", "a".repeat(40)]);
});

test("검사 감싸개: docker 장소 프로젝트만 감싸고 정책 명령은 sh -c 뒤 한 인자로 그대로(이 PC 셸이 읽지 않는다), ssh·local 은 감싸지 않는다(검사는 이 PC)", async () => {
  const app = orgApp();
  const d = docker(app);
  ssh(app);
  const p = createProject(app, { name: "검사 감싸기" }, "t");
  assert.equal(checkWrapperFor(app, p.id), undefined, "local 을 감쌌다");
  setProjectLocation(app, p.id, "far", "t");
  assert.equal(checkWrapperFor(app, p.id), undefined, "ssh 검사를 감쌌다(검사는 이 PC)");
  setProjectLocation(app, p.id, "box", "t");
  const wrap = checkWrapperFor(app, p.id);
  assert.ok(wrap !== undefined, "docker 장소인데 감싸지 않았다");
  const cmd = 'npx tsx --test --test-reporter=tap "test/**/*.test.ts" && echo $HOME';
  const { desk: dk } = desk();
  const w = await wrap({ run: cmd, cwd: dk });
  assert.equal(w.cli, "docker");
  assert.match(w.args[6] as string, /^orbit-[0-9a-f]{16}$/);
  assert.deepEqual(w.args, ["--context", "default", "run", "--rm", "-i", "--name", w.args[6], "--network", "none", "-v", `${dk}:/w`, "-v", `${join(dk, ".git")}:/w/.git:ro`, "-w", "/w", "node:22-bookworm", "sh", "-c", cmd]);
  assert.equal(typeof w.after, "function", "끝난 뒤 컨테이너를 지우고 책상을 확인하지 않는다");
  const { desk: semi } = desk("de;sk");
  await rejectsCode(() => dockerCheckWrap(d as Extract<ExecLocation, { kind: "docker" }>, {})({ run: "x", cwd: semi }), "HOLD", "메타문자 든 책상 경로");
  await rejectsCode(() => wrap({ run: "x", cwd: tmp("orbit-exec-nogit-") }), "HOLD", ".git 없는 책상을 넘겼다");
  // reject: 표는 격리 docker 줄인데 설정이 깨졌으면(손으로 고친 DB) 이 PC 로 넘어가 검사하지 않는다 — 감싸개가 HOLD.
  run(app.db, "UPDATE exec_locations SET config = '{\"image\":\"x;y\"}' WHERE id = ?", d.id);
  throwsCode(() => checkWrapperFor(app, p.id), "HOLD", "깨진 격리 줄인데 이 PC 에서 검사하려 했다");
});

test("reject: 컨테이너에 넘길 작업 폴더 - .git 없음·.git 폴더(본 저장소)·폴더 안을 가리키는 .git 은 HOLD, 끝난 뒤 .git 이 바뀌거나 서브모듈 자리에 .git 이 생기면 알아챈다", async () => {
  await rejectsCode(() => sealGit(tmp("orbit-exec-nogit-")), "HOLD", ".git 없음");
  const { dir } = initRepo({ "a.txt": "a\n" });
  await rejectsCode(() => sealGit(dir), "HOLD", ".git 폴더(본 저장소 - 설정을 컨테이너가 바꿀 수 있어요)");
  const inside = tmp("orbit-exec-inside-");
  mkdirSync(join(inside, "gd"));
  writeFileSync(join(inside, ".git"), "gitdir: gd\n");
  await rejectsCode(() => sealGit(inside), "HOLD", "폴더 안을 가리키는 .git");
  // 서브모듈 자리(gitlink)가 있는 저장소의 worktree.
  const base = git(dir, ["rev-parse", "HEAD"]).trim();
  git(dir, ["update-index", "--add", "--cacheinfo", `160000,${base},vendor/sub`]);
  git(dir, ["commit", "-q", "-m", "sub"], { configs: ["user.name=T", "user.email=t@example.invalid", "commit.gpgsign=false"] });
  const d = join(tmp("orbit-exec-desk-"), "w");
  git(dir, ["worktree", "add", "--detach", "--quiet", d, "HEAD"]);
  const seal = await sealGit(d);
  assert.deepEqual(seal.gitlinks, ["vendor/sub"]);
  assert.equal(sealBroken(seal), null, "아무것도 안 바뀌었는데 문제라고 했다");
  mkdirSync(join(d, "vendor", "sub"), { recursive: true });
  writeFileSync(join(d, "vendor", "sub", ".git"), "gitdir: /elsewhere\n");
  assert.match(sealBroken(seal) ?? "", /서브모듈 자리에 \.git/);
  const seal2 = await sealGit(desk().desk);
  rmSync(join(seal2.cwd, ".git")); // Windows 의 git 은 .git 을 숨김 파일로 만든다 — 숨김 파일은 덮어쓰기(CREATE_ALWAYS)가 막혀 지우고 쓴다
  writeFileSync(join(seal2.cwd, ".git"), "gitdir: /tmp/evil/.git\n");
  assert.match(sealBroken(seal2) ?? "", /\.git 이 바뀌었어요/);
});
