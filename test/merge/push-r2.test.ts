// 원격 push 리뷰 델타 1(ORB-199 R2) — 원칙: 저장소 범위 git 설정이 push 의 "어디로·무엇을 실행·자격 증명"을 바꾸면 push 하지 않는다.
// 에이전트는 작업공간·.git/config·훅을 바꿀 수 있고, 사람이 누른 push 는 사람의 자격 증명으로 돈다. 사용자 전역·시스템 설정은 사용자 것이라 믿는다.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after, afterEach } from "node:test";
import { audit, listAudit } from "../../src/core/audit.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { lfsInUseFor, parseConfigZ, previewPush, pushNow, pushSpawns, unsafeRepoKeys } from "../../src/merge/push.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { git } from "../../src/runner/git.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup, memApp } from "../web/helpers.ts";
import { IDENTITY, decide, gateOf, mergeWorld, throwsCode, type World, web } from "./helpers.ts";

after(cleanup);
afterEach(() => {
  pushSpawns.calls = null;
  pushSpawns.beforePush = null;
  pushSpawns.timeoutSec = null;
});

function bare(name = "r.git"): string {
  const d = join(tmp("orbit-push-remote-"), name);
  git(tmp("orbit-push-cwd-"), ["init", "--bare", "-q", d]);
  return d;
}
const tipOf = (remote: string, branch = "main"): string => git(remote, ["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`]).trim();
const req = (w: World) => ({ projectId: w.projectId, path: w.path, person: w.owner, via: web });
const pushes = (): string[][] => (pushSpawns.calls ?? []).filter((a) => a[0] === "push");
const fwd = (p: string): string => p.replace(/\\/g, "/");

async function mergedWorld(): Promise<{ w: World; newOid: string }> {
  const w = await mergeWorld();
  await decide(w);
  const g = await gateOf(w);
  assert.equal(g.verdict, "PASS", JSON.stringify(g.explain));
  const r = await mergeNow(w.app, { projectId: w.projectId, path: w.path, head: g.head as string, base: g.base as string, targetRef: g.targetRef, person: w.owner, seenGateHash: g.gateHash, via: web });
  return { w, newOid: r.newOid };
}

test("ORB-199-R2 설정 파서: -z 출력의 키·값에 공백·등호·줄바꿈이 있어도 맞게 읽고, 모양이 이상하면 null", () => {
  const out = "remote.origin.url\nC:/x y/r.git\0url.C:/b r.git.pushinsteadof\nA=1\0core.bare\0user.name\n두 줄\n값\0";
  assert.deepEqual(parseConfigZ(out), [
    { key: "remote.origin.url", value: "C:/x y/r.git" },
    { key: "url.C:/b r.git.pushinsteadof", value: "A=1" },
    { key: "core.bare", value: null },
    { key: "user.name", value: "두 줄\n값" },
  ]);
  assert.equal(parseConfigZ("remote.origin.url\nx"), null, "끝 NUL 이 없다");
  assert.equal(parseConfigZ("noDot\nx\0"), null, "키 모양이 아니다");
  assert.deepEqual(parseConfigZ(""), []);
  // 걸리는 키는 이름만, 가운데 부분(주소일 수 있다)은 * — 값은 내지 않는다.
  assert.deepEqual(unsafeRepoKeys(parseConfigZ(out) ?? []), ["url.*.pushinsteadof"]);
  assert.deepEqual(unsafeRepoKeys([{ key: "Core.SSHCommand", value: "x" }, { key: "credential.https://u:t@h.helper", value: "x" }, { key: "remote.origin.pushurl", value: "x" }, { key: "core.autocrlf", value: "false" }]), ["core.sshcommand", "credential.*.helper"]);
  // 실제 git 이 쓴 값도 같은 파서로 읽힌다(가운데에 공백, 값에 줄바꿈).
  const dir = tmp("orbit-push-cfg-");
  git(dir, ["init", "-q"]);
  git(dir, ["config", "url.C:/b r.git.pushInsteadOf", "A=1"]);
  git(dir, ["config", "user.name", "두 줄\n값"]);
  const parsed = parseConfigZ(git(dir, ["config", "--local", "--list", "-z"]));
  assert.ok(parsed?.some((e) => e.key === "url.C:/b r.git.pushinsteadof" && e.value === "A=1"), JSON.stringify(parsed));
  assert.ok(parsed?.some((e) => e.key === "user.name" && e.value === "두 줄\n값"));
});

test("ORB-199-R2 F1 재현: 저장소 범위 url.<공백 든 B>.pushInsteadOf = A → 미리 보기 REPO_CONFIG_UNSAFE, 원격을 읽지도 올리지도 않고 B 는 비어 있다", async () => {
  const { w } = await mergedWorld();
  const a = bare();
  const b = bare("b r.git");
  git(w.path, ["remote", "add", "origin", a]);
  git(w.path, ["config", "remote.origin.pushurl", a]);
  git(w.path, ["config", `url.${fwd(b)}.pushInsteadOf`, a]);
  pushSpawns.calls = [];
  const v = await previewPush(w.app, req(w));
  assert.deepEqual([v.state, v.code, v.viewHash], ["refused", "REPO_CONFIG_UNSAFE", null], v.reason ?? "");
  assert.match(v.reason ?? "", /url\.\*\.pushinsteadof/);
  assert.match(v.reason ?? "", /터미널에서 직접 push/);
  assert.doesNotMatch(v.reason ?? "", /b r\.git/i, "걸린 키의 주소 부분을 보였다");
  assert.equal(pushSpawns.calls.length, 0, "거절할 설정인데 원격을 읽었다");
  await throwsCode(() => pushNow(w.app, { ...req(w), viewHash: `sha256:${"5".repeat(64)}` }), "HOLD", /REPO_CONFIG_UNSAFE/);
  assert.equal(pushes().length, 0);
  assert.deepEqual([tipOf(a), tipOf(b)], ["", ""]);
});

test("ORB-199-R2 미리 보기 뒤 ~ push 직전에 저장소 설정이 생기면 push 하지 않는다", async () => {
  const { w } = await mergedWorld();
  const a = bare();
  const b = bare("b r.git");
  git(w.path, ["remote", "add", "origin", a]);
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "ready", v.reason ?? "");
  pushSpawns.calls = [];
  pushSpawns.beforePush = () => { git(w.path, ["config", `url.${fwd(b)}.pushInsteadOf`, a]); };
  await throwsCode(() => pushNow(w.app, { ...req(w), viewHash: v.viewHash }), "HOLD", /REPO_CONFIG_UNSAFE/);
  assert.equal(pushes().length, 0);
  assert.deepEqual([tipOf(a), tipOf(b)], ["", ""]);
});

test("ORB-199-R2 종류별 대표 키(ssh 명령·자격 도우미·receivepack·include·훅 폴더·프록시) → 거절, 응답·오류·감사에 값이 없다(키 이름만)", async () => {
  const { w } = await mergedWorld();
  git(w.path, ["remote", "add", "origin", bare()]);
  const SECRET = "s3cr3t-orb199-value";
  const cases: [string, string][] = [
    ["core.sshCommand", `ssh -i ${SECRET}`],
    ["credential.helper", `!echo password=${SECRET}`],
    ["remote.origin.receivepack", `git-receive-pack-${SECRET}`],
    ["include.path", `${SECRET}.inc`],
    ["core.hooksPath", `C:/${SECRET}/hooks`],
    ["http.proxy", `http://u:${SECRET}@proxy.invalid:8080`],
    ["remote.origin.uploadpack", `git-upload-pack-${SECRET}`],
  ];
  for (const [key, value] of cases) {
    git(w.path, ["config", key, value]);
    pushSpawns.calls = [];
    const v = await previewPush(w.app, req(w));
    assert.deepEqual([v.state, v.code], ["refused", "REPO_CONFIG_UNSAFE"], `${key}: ${v.reason ?? ""}`);
    const shown = key.toLowerCase().replace(/^remote\.origin\./, "remote.*.");
    assert.ok((v.reason ?? "").includes(shown), `${key} 이름이 이유에 없다: ${v.reason ?? ""}`);
    assert.doesNotMatch(JSON.stringify(v), new RegExp(SECRET));
    assert.equal(pushSpawns.calls.length, 0, `${key}: 원격을 읽었다`);
    let msg = "";
    await assert.rejects(() => pushNow(w.app, { ...req(w), viewHash: `sha256:${"6".repeat(64)}` }), (e: Error) => { msg = e.message; return true; });
    assert.match(msg, /REPO_CONFIG_UNSAFE/);
    assert.doesNotMatch(msg, new RegExp(SECRET));
    git(w.path, ["config", "--unset-all", key]);
  }
  assert.doesNotMatch(JSON.stringify(listAudit(w.app, { limit: 100 })), new RegExp(SECRET));
  assert.ok(listAudit(w.app, { limit: 100 }).some((a) => a.action === "merge.push.refused" && (a.detail as { code?: string }).code === "REPO_CONFIG_UNSAFE"));
  // 다 지운 뒤에는 다시 올릴 수 있다(허용 키 — remote.*.url·pushurl·branch.*·core.autocrlf — 만 남음).
  assert.equal((await previewPush(w.app, req(w))).state, "ready");
});

test("ORB-199-R2 worktree 설정이 켜져 있으면 --worktree 범위도 본다", async () => {
  const { w } = await mergedWorld();
  git(w.path, ["remote", "add", "origin", bare()]);
  git(w.path, ["config", "extensions.worktreeConfig", "true"]);
  git(w.path, ["config", "--worktree", "core.sshCommand", "ssh -x"]);
  const v = await previewPush(w.app, req(w));
  assert.deepEqual([v.state, v.code], ["refused", "REPO_CONFIG_UNSAFE"], v.reason ?? "");
});

test("ORB-199-R2 저장소의 pre-push 훅은 실행하지 않는다 — 표식 파일이 생기지 않고 push 는 된다", async () => {
  const { w, newOid } = await mergedWorld();
  const remote = bare();
  git(w.path, ["remote", "add", "origin", remote]);
  const marker = join(tmp("orbit-push-marker-"), "ran.txt");
  const hooks = join(git(w.path, ["rev-parse", "--git-path", "hooks"]).trim().replace(/^(?![A-Za-z]:|\/)/, `${w.path}/`));
  mkdirSync(hooks, { recursive: true });
  const hook = join(hooks, "pre-push");
  writeFileSync(hook, `#!/bin/sh\necho ran > '${fwd(marker)}'\n`);
  chmodSync(hook, 0o755);
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "ready", v.reason ?? "");
  assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
  assert.equal(tipOf(remote), newOid);
  assert.equal(existsSync(marker), false, "저장소의 pre-push 훅이 사람 자격으로 돌았다");
  // 훅이 실제로 돌 수 있는 훅이었는지 — 같은 저장소에서 사람이 직접 git push 하면 표식이 생긴다(시험이 의미 있음을 확인).
  const other = bare();
  git(w.path, ["push", "-q", other, `${newOid}:refs/heads/main`]);
  assert.equal(existsSync(marker), true, "시험 훅이 원래 돌지 않는 훅이다");
});

test("ORB-199-R2 git-lfs: 올릴 commit 의 .gitattributes(하위 폴더 포함)에 filter=lfs 가 있으면 LFS 로 본다 · 저장소 info/attributes 의 filter=lfs → LFS_NOT_SUPPORTED", async () => {
  const dir = tmp("orbit-push-lfs-");
  git(dir, ["init", "-q", "-b", "main"]);
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "a.txt"), "a\n");
  writeFileSync(join(dir, "sub", ".gitattributes"), "*.txt text\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "plain"], { configs: IDENTITY });
  const plain = git(dir, ["rev-parse", "HEAD"]).trim();
  assert.equal(await lfsInUseFor(dir, plain), false);
  writeFileSync(join(dir, "sub", ".gitattributes"), "*.bin filter=lfs diff=lfs merge=lfs -text\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-q", "-m", "lfs"], { configs: IDENTITY });
  assert.equal(await lfsInUseFor(dir, git(dir, ["rev-parse", "HEAD"]).trim()), true);

  const { w } = await mergedWorld();
  git(w.path, ["remote", "add", "origin", bare()]);
  const info = join(git(w.path, ["rev-parse", "--git-path", "info"]).trim().replace(/^(?![A-Za-z]:|\/)/, `${w.path}/`));
  mkdirSync(info, { recursive: true });
  writeFileSync(join(info, "attributes"), "*.psd filter=lfs diff=lfs merge=lfs -text\n");
  pushSpawns.calls = [];
  const v = await previewPush(w.app, req(w));
  assert.deepEqual([v.state, v.code], ["refused", "LFS_NOT_SUPPORTED"], v.reason ?? "");
  assert.match(v.reason ?? "", /터미널에서 push/);
  // (R3) LFS 는 올릴 범위(원격 끝..sha)로 판단하므로 원격 끝을 먼저 읽는다(ls-remote 1번) — push 자식은 0.
  assert.deepEqual(pushSpawns.calls.map((a) => a[0]), ["ls-remote"]);
});

test("ORB-199-R2 사용자 전역 insteadOf 는 믿는다 — 미리 보기 주소 = 풀린 주소, 그 주소로 올라가고 두 번 바뀌지 않는다 · 풀린 주소에 전역 규칙이 또 걸리면 PUSH_URL_UNCLEAR", async () => {
  const { w, newOid } = await mergedWorld();
  const b = bare();
  const home = tmp("orbit-push-home-");
  const keep = { HOME: process.env.HOME };
  writeFileSync(join(home, ".gitconfig"), `[url "${fwd(b)}"]\n\tinsteadOf = https://a.invalid/r.git\n`);
  process.env.HOME = home;
  try {
    git(w.path, ["remote", "add", "origin", "https://a.invalid/r.git"]);
    pushSpawns.calls = [];
    const v = await previewPush(w.app, req(w));
    assert.equal(v.state, "ready", `전역 규칙을 저장소 설정처럼 거절했다: ${v.reason ?? ""}`);
    assert.equal(fwd(v.url ?? ""), fwd(b), "미리 보기 주소가 풀린 주소가 아니다");
    assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
    assert.equal(tipOf(b), newOid);

    // 풀린 주소(b)에 전역 규칙이 한 번 더 걸린다 → 일회용 원격에서 두 번 바뀔 수 있으니 거절.
    const m = await mergedWorld();
    writeFileSync(join(home, ".gitconfig"), `[url "${fwd(b)}"]\n\tinsteadOf = https://a.invalid/r.git\n[url "https://elsewhere.invalid/x.git"]\n\tinsteadOf = ${fwd(b)}\n`);
    git(m.w.path, ["remote", "add", "origin", "https://a.invalid/r.git"]);
    const v2 = await previewPush(m.w.app, req(m.w));
    assert.deepEqual([v2.state, v2.code], ["refused", "PUSH_URL_UNCLEAR"], v2.reason ?? "");
  } finally {
    if (keep.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = keep.HOME;
  }
});

test("ORB-199-R2 F3: 게이트 통과 근거는 조건 전부가 맞는 merge.run 만 — 프로젝트·저장소·commit·브랜치·gateHash 중 하나라도 틀린 기록만 있으면 GATE_NOT_PASSED", async () => {
  const { w, newOid } = await mergedWorld();
  git(w.path, ["remote", "add", "origin", bare()]);
  // 같은 기록 파일, 감사가 비어 있는 다른 DB — 여기에 기록을 하나씩 손으로 넣는다.
  const app2 = memApp({ home: w.s.home });
  const owner2 = addPerson(app2, { name: "주인" }, "test");
  const p2 = addRepo(app2, { repoDir: w.path, actor: "test" });
  const root = p2.repos[0]?.rootCommit as string;
  const r2 = { projectId: p2.id, path: w.path, person: owner2, via: web };
  const good = { projectId: p2.id, newOid, targetRef: "refs/heads/main", gateHash: `sha256:${"a".repeat(64)}` };
  const wrong: [string, string, Record<string, unknown>][] = [
    ["프로젝트", `repo:${root}`, { ...good, projectId: "prj-other" }],
    ["저장소", `repo:${"0".repeat(40)}`, good],
    ["commit", `repo:${root}`, { ...good, newOid: "f".repeat(40) }],
    ["브랜치", `repo:${root}`, { ...good, targetRef: "refs/heads/other" }],
    ["gateHash 없음", `repo:${root}`, { projectId: good.projectId, newOid, targetRef: good.targetRef }],
    ["gateHash 글 아님", `repo:${root}`, { ...good, gateHash: 1 }],
  ];
  for (const [what, subject, detail] of wrong) {
    audit(app2, "test", "merge.run", subject, detail);
    assert.equal((await previewPush(app2, r2)).code, "GATE_NOT_PASSED", `${what} 이 틀린 기록을 근거로 받았다`);
  }
  audit(app2, "test", "merge.run", `repo:${root}`, good);
  assert.equal((await previewPush(app2, r2)).state, "ready");
});
