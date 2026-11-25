// 원격 push 리뷰 델타 2(ORB-199 R3) - 목록이 아니라 구조로 막는다: 네트워크 git(ls-remote·push)은 Orbit 이 만든 깨끗한 임시 bare 저장소에서
// 돌고(객체는 alternates 로 빌림), 실제 저장소의 .git/config·worktree 설정·훅·info 를 읽지 않는다. 실제 저장소에서는 네트워크 없는 읽기만.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import test, { after, afterEach } from "node:test";
import { mergeNow } from "../../src/merge/merge.ts";
import { lfsInUseFor, parseScopedConfigZ, previewPush, pushNow, pushSpawns } from "../../src/merge/push.ts";
import { addRepo } from "../../src/org/projects.ts";
import { git } from "../../src/runner/git.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { IDENTITY, decide, gateOf, mergeWorld, throwsCode, type World, web } from "./helpers.ts";

after(cleanup);
afterEach(() => {
  pushSpawns.calls = null;
  pushSpawns.beforePush = null;
  pushSpawns.timeoutSec = null;
  pushSpawns.envNames = null;
  pushSpawns.cleanDirs = null;
  pushSpawns.netCwds = null;
  pushSpawns.skipAdvisory = false;
  pushSpawns.inClean = null;
});

function bare(name = "r.git"): string {
  const d = join(tmp("orbit-push-remote-"), name);
  git(tmp("orbit-push-cwd-"), ["init", "--bare", "-q", d]);
  return d;
}
const tipOf = (remote: string, branch = "main"): string => git(remote, ["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`]).trim();
const req = (w: World, path = w.path) => ({ projectId: w.projectId, path, person: w.owner, via: web });
const fwd = (p: string): string => p.replace(/\\/g, "/");
const abs = (w: World, p: string): string => p.trim().replace(/^(?![A-Za-z]:|\/)/, `${w.path}/`);
/** 표식 파일을 만드는 실행 파일(sh) - 저장소 설정이 이것을 부르면 표식이 생긴다. */
function marker(name: string): { script: string; mark: string } {
  const d = tmp(`orbit-push-mark-${name}-`);
  const mark = join(d, "ran.txt");
  const script = join(d, name);
  writeFileSync(script, `#!/bin/sh\necho ran >> '${fwd(mark)}'\nexit 1\n`);
  chmodSync(script, 0o755);
  return { script: fwd(script), mark };
}

async function mergedWorld(): Promise<{ w: World; newOid: string }> {
  const w = await mergeWorld();
  await decide(w);
  const g = await gateOf(w);
  assert.equal(g.verdict, "PASS", JSON.stringify(g.explain));
  const r = await mergeNow(w.app, { projectId: w.projectId, path: w.path, head: g.head as string, base: g.base as string, targetRef: g.targetRef, person: w.owner, seenGateHash: g.gateHash, via: web });
  return { w, newOid: r.newOid };
}

/** 객체를 뺀 .git 폴더 전체(설정·훅·refs·info·worktrees …)의 경로 → 내용 해시. */
function gitSnapshot(w: World): Record<string, string> {
  const root = abs(w, git(w.path, ["rev-parse", "--git-common-dir"]));
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      const rel = fwd(relative(root, p));
      if (rel === "objects") continue;
      if (statSync(p).isDirectory()) walk(p);
      else out[rel] = createHash("sha256").update(readFileSync(p)).digest("hex");
    }
  };
  walk(root);
  return out;
}

test("ORB-199-R3 리뷰 F1 재현: 저장소의 push.gpgSign + gpg.program(표식) - 서명 push 를 받는 원격에도 표식이 생기지 않고 서명 없이 정상 push 된다", async () => {
  const { w, newOid } = await mergedWorld();
  const remote = bare();
  git(remote, ["config", "receive.certNonceSeed", "orbit-r3-seed"]); // 서명 push(push cert)를 받는 원격
  git(w.path, ["remote", "add", "origin", remote]);
  const gpg = marker("fake-gpg");
  git(w.path, ["config", "push.gpgSign", "true"]);
  git(w.path, ["config", "gpg.program", gpg.script]);
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "ready", v.reason ?? "");
  assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
  assert.equal(tipOf(remote), newOid);
  assert.equal(existsSync(gpg.mark), false, "저장소가 정한 서명 프로그램이 사람 자격으로 돌았다");
  // 시험이 의미 있는가 - 같은 저장소에서 사람이 직접 push 하면 그 프로그램이 돈다(서명 실패로 push 는 안 됨).
  const other = bare();
  git(other, ["config", "receive.certNonceSeed", "orbit-r3-seed"]);
  assert.throws(() => git(w.path, ["push", "-q", other, `${newOid}:refs/heads/main`]));
  assert.equal(existsSync(gpg.mark), true, "시험용 서명 프로그램이 원래 불리지 않는다 - 시험이 의미 없다");
});

test("ORB-199-R3 구조가 막는다: 안내용 사전 거절을 끈 채(시험 주입) 저장소 core.sshCommand(표식)·ssh 원격 - 네트워크 git 이 그 명령을 실행하지 않는다 · 임시 저장소 안에서는 저장소의 sshCommand·credential.helper 가 보이지 않는다", async () => {
  const { w } = await mergedWorld();
  const ssh = marker("fake-ssh");
  const cred = marker("fake-cred");
  git(w.path, ["remote", "add", "origin", "ssh://git@orbit-r3.invalid/r.git"]);
  git(w.path, ["config", "core.sshCommand", ssh.script]);
  git(w.path, ["config", "credential.helper", `!${cred.script}`]);
  // 사전 안내는 키 이름으로 거절한다(기본).
  const v0 = await previewPush(w.app, req(w));
  assert.deepEqual([v0.state, v0.code], ["refused", "REPO_CONFIG_UNSAFE"], v0.reason ?? "");
  // 안내를 끄면 원격 읽기까지 간다 - 그래도 저장소의 ssh 명령은 돌지 않는다(기본 ssh 로 없는 호스트 → 원격 읽기 실패).
  pushSpawns.skipAdvisory = true;
  pushSpawns.timeoutSec = 30;
  pushSpawns.calls = [];
  const seen: string[] = [];
  pushSpawns.inClean = (dir) => { seen.push(git(dir, ["config", "--list", "-z", "--show-scope"])); };
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "refused");
  assert.ok(v.code === "REMOTE_UNREADABLE" || v.code === "AUTH_FAILED", `${v.code}: ${v.reason ?? ""}`);
  assert.deepEqual(pushSpawns.calls.map((a) => a[0]), ["ls-remote"], "원격 읽기까지 가지 않았다 - 구조 시험이 아니다");
  assert.equal(existsSync(ssh.mark), false, "저장소의 core.sshCommand 가 네트워크 git 에서 돌았다");
  assert.equal(existsSync(cred.mark), false);
  assert.equal(seen.length, 1);
  const inClean = parseScopedConfigZ(seen[0] as string) ?? [];
  assert.ok(inClean.length > 0, "임시 저장소 설정을 읽지 못했다");
  for (const e of inClean) {
    assert.ok(!(e.value ?? "").includes("fake-ssh") && !(e.value ?? "").includes("fake-cred"), `임시 저장소에서 실제 저장소 설정이 보인다: ${e.scope} ${e.key}`);
  }
  // 실제 저장소에서는 그 설정이 보인다(시험이 의미 있음).
  assert.match(git(w.path, ["config", "--get", "core.sshCommand"]), /fake-ssh/);
});

test("ORB-199-R3 리뷰 F2: extensions.worktreeConfig=2(git 이 참으로 봄) + worktree 범위 core.sshCommand → 사전 거절 · 안내를 꺼도 실행되지 않는다", async () => {
  const { w } = await mergedWorld();
  const ssh = marker("fake-ssh-wt");
  git(w.path, ["remote", "add", "origin", "ssh://git@orbit-r3.invalid/r.git"]);
  git(w.path, ["config", "extensions.worktreeConfig", "2"]);
  git(w.path, ["config", "--worktree", "core.sshCommand", ssh.script]);
  assert.match(git(w.path, ["config", "--get", "core.sshCommand"]), /fake-ssh-wt/, "git 이 worktree 설정을 읽지 않는다 - 재현이 아니다");
  const v = await previewPush(w.app, req(w));
  assert.deepEqual([v.state, v.code], ["refused", "REPO_CONFIG_UNSAFE"], v.reason ?? "");
  assert.match(v.reason ?? "", /core\.sshcommand/);
  pushSpawns.skipAdvisory = true;
  pushSpawns.timeoutSec = 30;
  const v2 = await previewPush(w.app, req(w));
  assert.equal(v2.state, "refused", v2.reason ?? "");
  assert.equal(existsSync(ssh.mark), false, "worktree 범위 ssh 명령이 돌았다");
});

test("ORB-199-R3 실제 저장소 .git(객체 제외)이 push 전후 같고, 임시 저장소는 성공·실패·시간 초과 모두 남지 않는다 · 네트워크 git 은 늘 임시 저장소에서, 부모의 GIT_DIR 류 환경은 새지 않는다", async () => {
  const keep: Record<string, string | undefined> = {};
  const leak = { GIT_DIR: "C:/leak/.git", GIT_OBJECT_DIRECTORY: "C:/leak/objects", GIT_ALTERNATE_OBJECT_DIRECTORIES: "C:/leak/alt", GIT_CONFIG_PARAMETERS: "'core.sshcommand=leak'", GIT_CONFIG_GLOBAL: "C:/leak/gitconfig", GIT_CONFIG_COUNT: "9" };
  // ① 성공
  const { w, newOid } = await mergedWorld();
  const remote = bare();
  git(w.path, ["remote", "add", "origin", remote]);
  const before = gitSnapshot(w);
  for (const [k, v] of Object.entries(leak)) { keep[k] = process.env[k]; process.env[k] = v; }
  try {
    pushSpawns.cleanDirs = [];
    pushSpawns.netCwds = [];
    pushSpawns.envNames = [];
    const v = await previewPush(w.app, req(w));
    assert.equal(v.state, "ready", v.reason ?? "");
    assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
    for (const names of pushSpawns.envNames) {
      for (const bad of ["GIT_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_GLOBAL"]) assert.ok(!names.includes(bad), `${bad} 가 네트워크 git 에 샜다`);
    }
  } finally {
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  assert.equal(tipOf(remote), newOid);
  // 실제 저장소에서 바뀌는 것은 git push 처럼 원격 추적 가지(와 그 기록) 하나뿐이고, 그 값은 올린 commit 이다(ORB-242).
  const after = gitSnapshot(w);
  const TRACK = ["refs/remotes/origin/main", "logs/refs/remotes/origin/main"];
  assert.deepEqual(Object.keys(after).filter((k) => after[k] !== before[k] || !(k in before)).sort(), [...TRACK].sort(), "push 가 원격 추적 branch 밖의 .git 을 바꿨다");
  assert.deepEqual(Object.keys(before).filter((k) => !(k in after)), [], "push 가 실제 저장소 .git 의 파일을 지웠다");
  assert.equal(git(w.path, ["rev-parse", "refs/remotes/origin/main"]).trim(), newOid);
  assert.equal(pushSpawns.netCwds.length, 3, "미리 보기 ls-remote · push 때 ls-remote · push - 셋 다 임시 저장소에서");
  for (const c of pushSpawns.netCwds) assert.ok(!fwd(c).toLowerCase().startsWith(fwd(w.path).toLowerCase()), `네트워크 git 이 실제 저장소에서 돌았다: ${c}`);
  assert.equal(pushSpawns.cleanDirs.length, 3);
  for (const d of pushSpawns.cleanDirs) assert.equal(existsSync(d), false, `임시 저장소가 남았다: ${d}`);

  // ② 실패(원격이 받기를 거부) ③ 시간 초과 - 둘 다 임시 저장소가 남지 않는다.
  for (const kind of ["fail", "timeout"] as const) {
    const m = await mergedWorld();
    const r = bare();
    git(m.w.path, ["remote", "add", "origin", r]);
    const hook = join(r, "hooks", "pre-receive");
    writeFileSync(hook, kind === "fail" ? "#!/bin/sh\nexit 1\n" : "#!/bin/sh\nsleep 30\n");
    chmodSync(hook, 0o755);
    const v = await previewPush(m.w.app, req(m.w));
    pushSpawns.cleanDirs = [];
    if (kind === "timeout") pushSpawns.timeoutSec = 2;
    if (kind === "timeout") await throwsCode(() => pushNow(m.w.app, { ...req(m.w), viewHash: v.viewHash }), "HOLD", /PUSH_TIMEOUT/);
    else await assert.rejects(() => pushNow(m.w.app, { ...req(m.w), viewHash: v.viewHash })); // 원격이 거부 - 성공으로 치지 않는다(코드는 porcelain 해석 몫)
    pushSpawns.timeoutSec = null;
    assert.ok(pushSpawns.cleanDirs.length >= 1);
    for (const d of pushSpawns.cleanDirs) assert.equal(existsSync(d), false, `${kind}: 임시 저장소가 남았다`);
    assert.equal(tipOf(r), "");
    assert.equal(git(m.w.path, ["for-each-ref", "refs/remotes"]).trim(), "", `${kind}: 올라가지 않았는데 원격 추적 branch 를 만들었다`);
  }
});

test("ORB-199-R3 얕은 복제 저장소 → REPO_SHAPE_UNSUPPORTED(원격을 읽지 않음)", async () => {
  const { w } = await mergedWorld();
  git(w.path, ["remote", "add", "origin", bare()]);
  const shallow = abs(w, git(w.path, ["rev-parse", "--git-path", "shallow"]));
  writeFileSync(shallow, `${w.s.base}\n`);
  assert.equal(git(w.path, ["rev-parse", "--is-shallow-repository"]).trim(), "true");
  pushSpawns.calls = [];
  const v = await previewPush(w.app, req(w));
  assert.deepEqual([v.state, v.code], ["refused", "REPO_SHAPE_UNSUPPORTED"], v.reason ?? "");
  assert.match(v.reason ?? "", /터미널에서 push/);
  assert.equal(pushSpawns.calls.length, 0);
});

test("ORB-199-R3 linked worktree(git worktree add)에서 미리 보기·push 해도 공용 객체를 찾아 올린다", async () => {
  const { w, newOid } = await mergedWorld();
  const remote = bare();
  git(w.path, ["remote", "add", "origin", remote]);
  const wt = join(tmp("orbit-push-wt-"), "wt");
  git(w.path, ["worktree", "add", "--detach", "-q", wt, newOid]);
  addRepo(w.app, { repoDir: wt, actor: "test" }); // linked worktree 도 사람이 승인해야 한다(기존 규칙 - 승인 없으면 FORBIDDEN)
  const v = await previewPush(w.app, req(w, wt));
  assert.equal(v.state, "ready", v.reason ?? "");
  assert.equal((await pushNow(w.app, { ...req(w, wt), viewHash: v.viewHash })).state, "pushed");
  assert.equal(tipOf(remote), newOid);
});

test("ORB-199-R3 리뷰 F3 재현: lfs.storage 바깥 + LFS 파일 commit → 다음 commit 에서 파일·.gitattributes 삭제 → 올릴 범위에 있으면 LFS(새 브랜치도), 원격에 이미 있는 옛 이력에만 있으면 허용", async () => {
  const dir = tmp("orbit-push-lfs3-");
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "lfs.storage", fwd(tmp("orbit-push-lfs-store-"))]);
  const commit = (msg: string): string => { git(dir, ["add", "-A"]); git(dir, ["commit", "-q", "--allow-empty", "-m", msg], { configs: IDENTITY }); return git(dir, ["rev-parse", "HEAD"]).trim(); };
  writeFileSync(join(dir, "a.txt"), "a\n");
  const c0 = commit("c0");
  writeFileSync(join(dir, ".gitattributes"), "*.bin filter=lfs diff=lfs merge=lfs -text\n");
  writeFileSync(join(dir, "big.bin"), "version https://git-lfs.github.com/spec/v1\noid sha256:" + "a".repeat(64) + "\nsize 12\n");
  const c1 = commit("c1 lfs");
  git(dir, ["rm", "-q", ".gitattributes", "big.bin"]);
  const c2 = commit("c2 지움");
  writeFileSync(join(dir, "b.txt"), "b\n");
  const c3 = commit("c3");
  assert.ok(!existsSync(join(dir, ".git", "lfs")), ".git/lfs 가 없어야 리뷰 재현이다");
  assert.equal(await lfsInUseFor(dir, c2, c0), true, "범위 안에서 지운 LFS 를 놓쳤다(원격 끝 c0)");
  assert.equal(await lfsInUseFor(dir, c2, null), true, "새 브랜치(원격 끝 없음)에서 놓쳤다");
  assert.equal(await lfsInUseFor(dir, c3, c0), true);
  assert.equal(await lfsInUseFor(dir, c3, c2), false, "원격에 이미 있는 옛 이력의 LFS 로 거절했다");
  assert.equal(await lfsInUseFor(dir, c3, c1), true, "범위 시작점(원격 끝)의 tree 가 LFS 를 표시하면 거절해야 한다");
  // 하위 폴더의 .gitattributes 도 범위 검사에 든다.
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", ".gitattributes"), "*.psd filter=lfs\n");
  const c4 = commit("c4 sub lfs");
  git(dir, ["rm", "-q", "sub/.gitattributes"]);
  const c5 = commit("c5 sub 지움");
  assert.equal(await lfsInUseFor(dir, c5, c3), true);
  assert.ok(c4 !== c5);
});
