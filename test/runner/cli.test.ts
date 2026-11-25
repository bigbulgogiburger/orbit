import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { after } from "node:test";
import { EXIT, main } from "../../src/cli/main.ts";
import { git } from "../../src/runner/git.ts";
import { VERSION } from "../../src/version.ts";
import { cleanupAll, commit, initRepo, policyText, projectFiles, tapScript, tmp } from "./helpers.ts";

after(cleanupAll);

type Run = { code: number; out: string; err: string };

async function orbit(args: string[], cwd: string, home: string, interactive = false): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, { out: (s) => out.push(s), err: (s) => err.push(s), cwd, env: { ...process.env, ORBIT_HOME: home }, interactive });
  return { code, out: out.join(""), err: err.join("") };
}

function project(tap = tapScript({ pass: 3 })): { dir: string; home: string } {
  return { dir: initRepo(projectFiles(tap)).dir, home: tmp("orbit-home-") };
}

test("도움말은 종료 코드 0 이고 명령 목록을 보인다", async () => {
  const r = await orbit(["help", "all"], tmp(), tmp());
  assert.equal(r.code, EXIT.ok);
  assert.match(r.out, /orbit repo add/);
  assert.match(r.out, /orbit check run/);
});

test("버전(--version·-v·version)은 버전 한 줄·종료 코드 0, 뒤에 다른 인자가 붙으면 사용법 오류(UAT36)", async () => {
  for (const a of ["--version", "-v", "version"]) {
    const r = await orbit([a], tmp(), tmp());
    assert.equal(r.code, EXIT.ok, a);
    assert.equal(r.out, `${VERSION}\n`, a);
    assert.equal(r.err, "", a);
  }
  assert.match((await orbit(["help", "all"], tmp(), tmp())).out, /orbit --version/);
  for (const args of [["--version", "x"], ["--version", "--help"], ["-v", "-h"], ["version", "help"], ["--version", "x", "--help"]]) {
    const r = await orbit(args, tmp(), tmp());
    assert.equal(r.code, EXIT.usage, args.join(" "));
    assert.equal(r.out, "", args.join(" "));
  }
});

test("명령 묶음 도움말(<명령> --help·help·-h)은 0 이고 그 묶음 사용법만 stdout 에 보인다(UAT7 CLI-01)", async () => {
  // 기본 명령·데몬·조직·기능 모듈이 등록한 명령 묶음을 고루.
  const cases: [string[], RegExp, RegExp][] = [
    [["repo", "--help"], /orbit repo add/, /orbit check run/],
    [["policy", "help"], /orbit policy pin/, /orbit repo add/],
    [["check", "-h"], /orbit check status/, /orbit card issue/],
    [["card", "--help"], /orbit card answer[\s\S]*터미널에서 직접[\s\S]*card: 0 = /, /review run: 0/],
    [["review", "run", "--help"], /orbit review run[\s\S]*review status: 0 = /, /orbit card issue/],
    [["up", "--help"], /orbit up \[--port/, /orbit down/],
    [["work", "--help"], /orbit work move[\s\S]*orbit work delegate/, /orbit goal/],
    [["tracker", "add", "--help"], /orbit tracker add gitlab[\s\S]*--allow-plain-http/, /orbit channel/],
    // 등록부의 "<묶음>-<하위>" 별칭(work-delegate)은 사용법에 "work delegate" 로 적혀 있다 - help·-h 가 위임 처리기로 넘어가지 않게(#42 Codex r8).
    [["work-delegate", "--help"], /orbit work delegate/, /orbit work move/],
    [["work-delegate", "help"], /orbit work delegate/, /orbit work move/],
    [["work-delegate", "-h"], /orbit work delegate/, /orbit work move/],
  ];
  for (const [args, has, hasNot] of cases) {
    const r = await orbit(args, tmp(), tmp());
    assert.equal(r.code, EXIT.ok, `${args.join(" ")} → ${r.code} ${r.err}`);
    assert.match(r.out, has, args.join(" "));
    assert.doesNotMatch(r.out, hasNot, `${args.join(" ")} 가 다른 묶음까지 보인다`);
    assert.match(r.out, /종료 코드: /, `${args.join(" ")} 에 종료 코드 설명이 없다`);
    assert.equal(r.err, "");
  }
  const u = await orbit(["frobnicate", "--help"], tmp(), tmp());
  assert.equal(u.code, EXIT.usage, "모르는 명령의 --help 는 여전히 사용법 오류");
  // 하이픈 이름은 등록부에 있는 별칭만 "묶음 하위" 로 읽는다(#42 Codex r9).
  for (const name of ["repo-add", "work-move", "check-run"]) assert.equal((await orbit([name, "--help"], tmp(), tmp())).code, EXIT.usage, `${name} --help`);
});

test("reject: policy pin 에 파일을 빠뜨리면 저장소 밖에서도 먼저 64 와 안내다(UAT7 CLI-03)", async () => {
  const r = await orbit(["policy", "pin"], tmp(), tmp());
  assert.equal(r.code, EXIT.usage, r.err);
  assert.match(r.err, /고정할 정책 파일/);
});

test("ORB-391 필수 인자가 빠지면 64 와 받침에 맞는 안내를 보여 준다", async () => {
  const cwd = tmp(), home = tmp();
  const cases: [string[], string][] = [
    [["work", "add"], "제목을"],
    [["work", "move", "fixture"], "상태를"],
    [["channel", "add", "--kind", "webhook"], "이름을"],
    [["exec", "add", "docker"], "이름을"],
    [["change", "add", "fixture"], "PR·MR 번호나 주소를"],
    [["skill", "add"], "SKILL.md 파일 또는 폴더를"],
    [["sm", "customer", "add"], "고객사 이름을"],
    [["sm", "request"], "--project (프로젝트 id)를"],
    [["tracker", "probe"], "트래커 id를"],
  ];
  for (const [args, label] of cases) {
    const r = await orbit(args, cwd, home, true);
    assert.equal(r.code, EXIT.usage, r.err);
    assert.ok(r.err.includes(`${label} 알려 주세요`), `${args.join(" ")}: ${r.err}`);
  }
});

test("reject: 모르는 명령·옵션은 64 이고 사용법을 보인다", async () => {
  const a = await orbit(["frobnicate"], tmp(), tmp());
  assert.equal(a.code, EXIT.usage);
  assert.match(a.err, /orbit help all/);
  assert.ok(a.err.trimEnd().split("\n").length <= 3);
  const b = await orbit(["check", "run", "--turbo"], tmp(), tmp());
  assert.equal(b.code, EXIT.usage);
  const c = await orbit(["check", "run", "extra-arg"], tmp(), tmp());
  assert.equal(c.code, EXIT.usage);
  const d = await orbit(["repo", "add", "--name"], tmp(), tmp());
  assert.equal(d.code, EXIT.usage);
});

test("reject: 값이 필요한 옵션 뒤에 다른 옵션이 오면 값을 먹지 않고 사용법 오류다", async () => {
  const a = await orbit(["repo", "add", "--name", "--json"], tmp(), tmp());
  assert.equal(a.code, EXIT.usage);
  assert.match(a.err, /--name/);
  const b = await orbit(["check", "status", "--head", "--json"], tmp(), tmp());
  assert.equal(b.code, EXIT.usage);
  const c = await orbit(["repo", "add", "--name=--json", "--json"], tmp(), tmp());
  assert.notEqual(c.code, EXIT.usage, "--name=값 꼴은 값이 -- 로 시작해도 된다");
});

test("reject: 같은 옵션을 두 번 주면 거절한다(정책 기준 base 를 슬쩍 바꾸는 길 차단)", async () => {
  const a = await orbit(["check", "run", "--base", "main", "--base=HEAD"], tmp(), tmp());
  assert.equal(a.code, EXIT.usage);
  assert.match(a.err, /두 번/);
  const b = await orbit(["repo", "list", "--json", "--json"], tmp(), tmp());
  assert.equal(b.code, EXIT.usage);
});

test("repo add → repo list: 승인한 저장소가 보인다(JSON 포함)", async () => {
  const { dir, home } = project();
  const add = await orbit(["repo", "add", "--name", "demo", "--json"], dir, home);
  assert.equal(add.code, EXIT.ok);
  const approved = (JSON.parse(add.out) as { approved: { rootCommit: string; localName: string; hostUrl: string | null } }).approved;
  assert.equal(approved.localName, "demo");
  assert.match(approved.rootCommit, /^[0-9a-f]{40}$/);
  const list = await orbit(["repo", "list", "--json"], dir, home);
  assert.equal(list.code, EXIT.ok);
  assert.equal((JSON.parse(list.out) as { repos: unknown[] }).repos.length, 1);
  assert.match((await orbit(["repo", "list"], dir, home)).out, /demo/);
});

test("ORB-246 repo add 경로가 틀리면 해요체 이유 - 없는 경로·파일·git 아님·커밋 없음, git 원문 없음", async () => {
  const home = tmp("orbit-home-");
  const plain = tmp();
  writeFileSync(join(plain, "a.txt"), "a");
  const empty = tmp();
  git(empty, ["init", "-q", "-b", "main"]);
  const cases: [string, RegExp][] = [
    [join(plain, "nonexistent", "uat43"), /그 경로에 폴더가 없어요/],
    [join(plain, "a.txt"), /폴더가 아니라 파일이에요/],
    [plain, /git 저장소가 아니에요 - 폴더에서 `git init` 하거나/],
    [empty, /커밋이 하나도 없어요 - 첫 커밋 뒤 붙여 주세요/],
  ];
  for (const [dir, want] of cases) {
    const r = await orbit(["repo", "add", dir], tmp(), home);
    assert.equal(r.code, EXIT.refused, dir);
    assert.match(r.err, want);
    assert.doesNotMatch(r.err, /fatal|rev-parse|git 실행 파일/);
  }
});

test("ORB-246 git 이 정말 없을 때만(PATH 비움) 'git 실행 파일을 찾지 못했어요'", async () => {
  const { dir, home } = project();
  const keep = { PATH: process.env.PATH, Path: process.env.Path };
  process.env.PATH = "";
  process.env.Path = "";
  try {
    const r = await orbit(["repo", "add", dir], tmp(), home);
    assert.equal(r.code, EXIT.refused);
    assert.match(r.err, /git 실행 파일을 찾지 못했어요/);
    const missing = await orbit(["repo", "add", join(dir, "nope")], tmp(), home);
    assert.match(missing.err, /그 경로에 폴더가 없어요/, "없는 경로를 git 없음으로 봤다");
  } finally {
    process.env.PATH = keep.PATH;
    if (keep.Path !== undefined) process.env.Path = keep.Path;
  }
});

test("reject: 승인하지 않은 저장소의 check run 은 2 로 거절한다", async () => {
  const { dir, home } = project();
  const r = await orbit(["check", "run"], dir, home);
  assert.equal(r.code, EXIT.refused);
  assert.match(r.err, /NOT_APPROVED/);
});

test("check run → check status → check list: 통과 흐름과 종료 코드 0", async () => {
  const { dir, home } = project();
  await orbit(["repo", "add"], dir, home);
  const run = await orbit(["check", "run", "--json"], dir, home);
  assert.equal(run.code, EXIT.ok, run.err);
  const j = JSON.parse(run.out) as { outcome: string; state: string; result: string; receiptId: string };
  assert.equal(j.outcome, "receipt");
  assert.equal(j.state, "PASS");
  assert.equal(j.result, "passed");
  const st = await orbit(["check", "status"], dir, home);
  assert.equal(st.code, EXIT.ok);
  assert.match(st.out, /\[통과\]/);
  const list = await orbit(["check", "list", "--json"], dir, home);
  const rows = (JSON.parse(list.out) as { receipts: { id: string; fresh: boolean }[] }).receipts;
  assert.equal(rows[0]?.id, j.receiptId);
  assert.equal(rows[0]?.fresh, true);
});

test("가려진 실패(E2)는 check run 이 1 로 끝나고 [실패] 를 보인다", async () => {
  const { dir, home } = project(tapScript({ pass: 1, fail: 2 }, 0));
  await orbit(["repo", "add"], dir, home);
  const run = await orbit(["check", "run"], dir, home);
  assert.equal(run.code, EXIT.notPass);
  assert.match(run.out, /\[실패\]/);
  assert.match(run.out, /MASKED_FAILURE/);
});

test("검사 기록이 없으면 check status 는 [미실행] 이고 1 이다", async () => {
  const { dir, home } = project();
  await orbit(["repo", "add"], dir, home);
  const st = await orbit(["check", "status"], dir, home);
  assert.equal(st.code, EXIT.notPass);
  assert.match(st.out, /\[미실행\]/);
});

test("새 커밋 뒤 check status 는 [오래됨] 이고 이유를 보인다", async () => {
  const { dir, home } = project();
  await orbit(["repo", "add"], dir, home);
  await orbit(["check", "run"], dir, home);
  commit(dir, { "new.txt": "변경" }, "more");
  const st = await orbit(["check", "status", "--json"], dir, home);
  assert.equal(st.code, EXIT.notPass);
  const j = JSON.parse(st.out) as { state: string; staleReason: string };
  assert.equal(j.state, "STALE");
  assert.equal(j.staleReason, "STALE_TREE");
});

test("policy pin → policy show: 고정한 정책이 쓰인다", async () => {
  const { dir, home } = project();
  await orbit(["repo", "add"], dir, home);
  const file = join(tmp(), "mine.json");
  writeFileSync(file, policyText({ minRun: 2 }));
  const pin = await orbit(["policy", "pin", file], dir, home);
  assert.equal(pin.code, EXIT.ok, pin.err);
  assert.match(pin.out, /sha256:/);
  const show = await orbit(["policy", "show", "--json"], dir, home);
  const j = JSON.parse(show.out) as { source: string; policy: { minRun: number } };
  assert.equal(j.source, "user-pinned");
  assert.equal(j.policy.minRun, 2);
});

test("reject: 틀린 정책 파일은 고정되지 않는다(2)", async () => {
  const { dir, home } = project();
  await orbit(["repo", "add"], dir, home);
  const file = join(tmp(), "bad.json");
  writeFileSync(file, "{ 틀림");
  const pin = await orbit(["policy", "pin", file], dir, home);
  assert.equal(pin.code, EXIT.refused);
  assert.match((await orbit(["policy", "show", "--json"], dir, home)).out, /protected-base/);
});

test("reject: 상대 경로 ORBIT_HOME 은 거절한다", async () => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["repo", "list"], { out: (s) => out.push(s), err: (s) => err.push(s), cwd: tmp(), env: { ...process.env, ORBIT_HOME: "relative/path" } });
  assert.equal(code, EXIT.refused);
  assert.match(err.join(""), /ORBIT_HOME/);
});

test("실행 파일(bin/orbit.mjs)이 tsx 없이 실제로 돈다", () => {
  const bin = fileURLToPath(new URL("../../bin/orbit.mjs", import.meta.url));
  const help = spawnSync(process.execPath, [bin, "help", "all"], { encoding: "utf8" });
  assert.equal(help.status, EXIT.ok);
  assert.match(help.stdout, /orbit check run/);
  const bad = spawnSync(process.execPath, [bin, "nope"], { encoding: "utf8" });
  assert.equal(bad.status, EXIT.usage);
  assert.equal(bad.stderr.includes("ExperimentalWarning"), false);
});
