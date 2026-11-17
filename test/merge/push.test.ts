// 병합 뒤 원격 push(ORB-199) — 실제 git + 임시 bare 원격. 사람이 미리 보기(viewHash)를 본 뒤에만, Orbit 병합 기록의 결과 commit 을,
// upstream 또는 하나뿐인 원격으로, 강제 없이 올린다. 못 하면 git push 자식을 띄우지 않고 이유를 보인다.
import assert from "node:assert/strict";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after, afterEach } from "node:test";
import { listAudit } from "../../src/core/audit.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { credentialsOf, previewPush, pushNow, pushSpawns, stripUrlCredentials } from "../../src/merge/push.ts";
import { gitSnapshot } from "../../src/deploy/card.ts";
import { addPerson, addRepo, getProject } from "../../src/org/projects.ts";
import { git, invocation } from "../../src/runner/git.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup, memApp } from "../web/helpers.ts";
import { IDENTITY, decide, gateOf, mergeWorld, moveMain, oidOf, throwsCode, type World, web } from "./helpers.ts";

after(cleanup);
afterEach(() => {
  pushSpawns.calls = null;
  pushSpawns.timeoutSec = null;
  pushSpawns.envNames = null;
  pushSpawns.beforePush = null;
});

const FORBIDDEN_ARGS = /^(?:--force.*|-f|--mirror|--delete|-d|--tags|--all|--prune|--set-upstream|-u)$/;

function bare(): string {
  const d = join(tmp("orbit-push-remote-"), "r.git");
  git(tmp("orbit-push-cwd-"), ["init", "--bare", "-q", d]);
  return d;
}
const remoteTip = (remote: string, branch = "main"): string | null => {
  const r = git(remote, ["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`]).trim();
  return r === "" ? null : r;
};

/** 머지 게이트를 실제로 통과시켜 병합한 세계. */
async function mergedWorld(): Promise<{ w: World; newOid: string }> {
  const w = await mergeWorld();
  await decide(w);
  const g = await gateOf(w);
  assert.equal(g.verdict, "PASS", JSON.stringify(g.explain));
  const r = await mergeNow(w.app, { projectId: w.projectId, path: w.path, head: g.head as string, base: g.base as string, targetRef: g.targetRef, person: w.owner, seenGateHash: g.gateHash, via: web });
  return { w, newOid: r.newOid };
}
const req = (w: World) => ({ projectId: w.projectId, path: w.path, person: w.owner, via: web });
const pushes = (): string[][] => (pushSpawns.calls ?? []).filter((a) => a[0] === "push");

test("ORB-199-push 성공: 실제 merge 길로 merge → bare 원격(base 가 있음)으로 빨리 감기 push → 원격 main = merge commit, 감사 merge.push, argv 에 강제·삭제·태그 없음", async () => {
  const { w, newOid } = await mergedWorld();
  const remote = bare();
  git(w.path, ["push", "-q", remote, `${w.s.base}:refs/heads/main`]);
  git(w.path, ["remote", "add", "origin", remote]);
  pushSpawns.calls = [];
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "ready", v.reason ?? "");
  assert.deepEqual([v.remote, v.branch, v.sha, v.remoteOid, v.localBranch], ["origin", "refs/heads/main", newOid, w.s.base, "refs/heads/main"]);
  assert.match(v.viewHash ?? "", /^sha256:[0-9a-f]{64}$/);
  assert.equal(pushes().length, 0, "미리 보기가 push 했다");
  const r = await pushNow(w.app, { ...req(w), viewHash: v.viewHash });
  assert.equal(r.state, "pushed");
  assert.equal(remoteTip(remote), newOid);
  const argv = pushes();
  assert.equal(argv.length, 1);
  // 원격 자리는 검증한 주소 하나만 가진 일회용 이름(R1) — 저장소 설정의 원격 이름을 다시 읽지 않는다.
  assert.deepEqual(argv[0]?.slice(0, 4), ["push", "--porcelain", "--no-follow-tags", "--recurse-submodules=no"]);
  assert.match(argv[0]?.[4] ?? "", /^orbit-push-[0-9a-f]{12}$/);
  assert.equal(argv[0]?.[5], `${newOid}:refs/heads/main`);
  assert.equal(argv[0]?.length, 6);
  for (const a of argv[0] as string[]) assert.doesNotMatch(a, FORBIDDEN_ARGS);
  assert.ok(!(argv[0] as string[]).some((a) => a.startsWith("+")), "+ refspec");
  const row = listAudit(w.app, { limit: 20 }).find((a) => a.action === "merge.push");
  assert.ok(row !== undefined);
  assert.equal((row.detail as { sha: string }).sha, newOid);
  assert.equal(row.actor, `person:${w.owner.id}`);

  // 다시 보면 이미 올라가 있음 — push 자식을 띄우지 않는다.
  const v2 = await previewPush(w.app, req(w));
  assert.equal(v2.state, "up-to-date");
  const r2 = await pushNow(w.app, { ...req(w), viewHash: v2.viewHash });
  assert.equal(r2.state, "up-to-date");
  assert.equal(pushes().length, 1, "이미 같은데 push 를 또 띄웠다");
});

test("ORB-199-빈 원격: 원격에 브랜치가 없으면 새로 만든다(인수조건 ① git 만 있는 원격)", async () => {
  const { w, newOid } = await mergedWorld();
  const remote = bare();
  git(w.path, ["remote", "add", "only", remote]);
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "ready", v.reason ?? "");
  assert.equal(v.remoteOid, null);
  assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
  assert.equal(remoteTip(remote), newOid);
});

test("ORB-199-원격 앞섬: 다른 clone 이 원격에 commit 을 올렸으면 미리 보기·push 모두 거절, 원격 끝 그대로, push 자식 0", async () => {
  const { w } = await mergedWorld();
  const remote = bare();
  git(w.path, ["push", "-q", remote, `${w.s.base}:refs/heads/main`]);
  git(w.path, ["remote", "add", "origin", remote]);
  const other = join(tmp("orbit-push-other-"), "c");
  git(tmp("orbit-push-cwd-"), ["clone", "-q", "-b", "main", remote, other]);
  writeFileSync(join(other, "x.txt"), "other\n");
  git(other, ["add", "x.txt"]);
  git(other, ["commit", "-q", "-m", "other"], { configs: IDENTITY });
  git(other, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
  const ahead = remoteTip(remote);
  pushSpawns.calls = [];
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "refused");
  assert.equal(v.code, "REMOTE_AHEAD");
  assert.match(v.reason ?? "", /pull/);
  await throwsCode(() => pushNow(w.app, { ...req(w), viewHash: `sha256:${"0".repeat(64)}` }), "CONFLICT", /REMOTE_AHEAD/);
  assert.equal(remoteTip(remote), ahead);
  assert.equal(pushes().length, 0);
  assert.ok(listAudit(w.app, { limit: 20 }).some((a) => a.action === "merge.push.refused" && (a.detail as { code: string }).code === "REMOTE_AHEAD"));
});

test("ORB-199-미리 보기 뒤 원격이 바뀜·viewHash 불일치·주소 바뀜 → push 안 함", async () => {
  const { w } = await mergedWorld();
  const remote = bare();
  git(w.path, ["push", "-q", remote, `${w.s.base}:refs/heads/main`]);
  git(w.path, ["remote", "add", "origin", remote]);
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "ready", v.reason ?? "");
  pushSpawns.calls = [];
  await throwsCode(() => pushNow(w.app, { ...req(w), viewHash: `sha256:${"1".repeat(64)}` }), "CONFLICT", /VIEW_CHANGED/);
  await throwsCode(() => pushNow(w.app, { ...req(w), viewHash: undefined }), "BAD_INPUT");
  // 주소가 바뀌면(다른 bare) 본 지문이 맞지 않는다.
  const remote2 = bare();
  git(w.path, ["push", "-q", remote2, `${w.s.base}:refs/heads/main`]);
  git(w.path, ["remote", "set-url", "origin", remote2]);
  await throwsCode(() => pushNow(w.app, { ...req(w), viewHash: v.viewHash }), "CONFLICT", /VIEW_CHANGED/);
  git(w.path, ["remote", "set-url", "origin", remote]);
  // 미리 보기 뒤 원격이 앞으로 감 → 거절
  const other = join(tmp("orbit-push-other-"), "c");
  git(tmp("orbit-push-cwd-"), ["clone", "-q", "-b", "main", remote, other]);
  writeFileSync(join(other, "y.txt"), "y\n");
  git(other, ["add", "y.txt"]);
  git(other, ["commit", "-q", "-m", "y"], { configs: IDENTITY });
  git(other, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
  const ahead = remoteTip(remote);
  await throwsCode(() => pushNow(w.app, { ...req(w), viewHash: v.viewHash }), "CONFLICT", /REMOTE_AHEAD/);
  assert.equal(remoteTip(remote), ahead);
  assert.equal(pushes().length, 0);
});

test("ORB-199-merge 기록 없음·게이트 보류·merge 뒤 브랜치 움직임·감사 없는 기록 → 거절, push 자식 0 (인수조건 ③)", async () => {
  // 게이트 보류: 승인 없이 병합 시도 → 보류, 기록 없음
  const w = await mergeWorld();
  const g = await gateOf(w);
  assert.equal(g.verdict, "HOLD");
  await throwsCode(() => mergeNow(w.app, { projectId: w.projectId, path: w.path, head: g.head as string, base: g.base as string, targetRef: g.targetRef, person: w.owner, seenGateHash: g.gateHash, via: web }), "HOLD");
  const remote = bare();
  git(w.path, ["remote", "add", "origin", remote]);
  pushSpawns.calls = [];
  const v = await previewPush(w.app, req(w));
  assert.deepEqual([v.state, v.code, v.viewHash], ["refused", "NO_MERGE_RECORD", null]);
  await throwsCode(() => pushNow(w.app, { ...req(w), viewHash: `sha256:${"2".repeat(64)}` }), "HOLD", /NO_MERGE_RECORD/);

  // 병합 뒤 브랜치가 움직임
  const m = await mergedWorld();
  git(m.w.path, ["remote", "add", "origin", bare()]);
  moveMain(m.w.path);
  const v2 = await previewPush(m.w.app, req(m.w));
  assert.equal(v2.code, "BRANCH_MOVED");
  await throwsCode(() => pushNow(m.w.app, { ...req(m.w), viewHash: `sha256:${"3".repeat(64)}` }), "CONFLICT", /BRANCH_MOVED/);

  // 기록 파일은 있지만 이 Orbit 이 게이트를 통과시켜 병합했다는 감사가 없다(다른 DB) → 거절
  const m2 = await mergedWorld();
  git(m2.w.path, ["remote", "add", "origin", bare()]);
  const app2 = memApp({ home: m2.w.s.home });
  const owner2 = addPerson(app2, { name: "주인" }, "test");
  const p2 = addRepo(app2, { repoDir: m2.w.path, actor: "test" });
  const v3 = await previewPush(app2, { projectId: p2.id, path: m2.w.path, person: owner2, via: web });
  assert.equal(v3.code, "GATE_NOT_PASSED");
  assert.equal(pushes().length, 0);
  assert.equal((pushSpawns.calls ?? []).length, 0, "거절 단계에서 원격을 읽었다");
});

test("ORB-199-어디로: upstream 없음 + 원격 2개 → 거절과 안내, 원격 없음 → 거절, upstream 있으면 그 원격·그 브랜치로", async () => {
  const { w, newOid } = await mergedWorld();
  const none = await previewPush(w.app, req(w));
  assert.equal(none.code, "NO_REMOTE");
  const a = bare();
  const b = bare();
  git(w.path, ["remote", "add", "a", a]);
  git(w.path, ["remote", "add", "b", b]);
  const two = await previewPush(w.app, req(w));
  assert.equal(two.code, "NO_UPSTREAM");
  assert.match(two.reason ?? "", /git push -u <원격> main/);
  git(w.path, ["config", "branch.main.remote", "b"]);
  git(w.path, ["config", "branch.main.merge", "refs/heads/release"]);
  const v = await previewPush(w.app, req(w));
  assert.deepEqual([v.state, v.remote, v.branch], ["ready", "b", "refs/heads/release"]);
  assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
  assert.equal(remoteTip(b, "release"), newOid);
  assert.equal(remoteTip(a), null);
  assert.equal(git(w.path, ["config", "--get", "branch.main.remote"]).trim(), "b", "Orbit 이 git 설정을 바꿨다");
  git(w.path, ["config", "branch.main.remote", "."]);
  assert.equal((await previewPush(w.app, req(w))).code, "BAD_UPSTREAM");
});

test("ORB-199-마스킹: https://user:secret@… 원격 - 응답·오류·감사 어디에도 secret 이 없다", async () => {
  assert.equal(stripUrlCredentials("https://user:secret@host/x.git"), "https://host/x.git");
  assert.equal(stripUrlCredentials("git@host:x.git"), "git@host:x.git");
  const { w } = await mergedWorld();
  git(w.path, ["remote", "add", "origin", "https://user:s3cr3tvalue@127.0.0.1:1/x.git"]);
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "refused");
  assert.equal(v.code, "REMOTE_UNREADABLE", v.reason ?? "");
  assert.doesNotMatch(JSON.stringify(v), /s3cr3tvalue/);
  let msg = "";
  await assert.rejects(() => pushNow(w.app, { ...req(w), viewHash: `sha256:${"4".repeat(64)}` }), (e: Error) => { msg = e.message; return true; });
  assert.doesNotMatch(msg, /s3cr3tvalue/);
  assert.doesNotMatch(JSON.stringify(listAudit(w.app, { limit: 50 })), /s3cr3tvalue/);
  // (R1) 원격 끝은 push 주소에서 읽는다 — 자격 정보가 든 push 주소의 실제 git 오류 글에도 비밀이 없고, 주소(호스트·경로)는 읽을 수 있게 남는다.
  const remote = bare();
  git(w.path, ["remote", "set-url", "origin", remote]);
  git(w.path, ["config", "--add", "remote.origin.pushurl", "https://user:s3cr3tvalue@example.invalid/push.git"]);
  const v2 = await previewPush(w.app, req(w));
  assert.deepEqual([v2.state, v2.code], ["refused", "REMOTE_UNREADABLE"], v2.reason ?? "");
  assert.match(v2.reason ?? "", /example\.invalid\/push\.git/, "가린 뒤 주소를 읽을 수 없다");
  assert.doesNotMatch(JSON.stringify(v2), /s3cr3tvalue/);
  // ssh 사용자 이름(git@)은 비밀이 아니다 — 가리면 주소의 같은 글자(github·.git)까지 가려져 사람이 본 주소를 읽을 수 없다.
  assert.deepEqual(credentialsOf("ssh://git@github.example/org/repo.git"), []);
  assert.deepEqual(credentialsOf("https://user:s3cr3t@h/x.git"), ["s3cr3t"]);
  assert.deepEqual(credentialsOf("https://ghp_tokenvalue1234@h/x.git"), ["ghp_tokenvalue1234"]);
});

test("ORB-199-ssh 에이전트: push·ls-remote 자식 환경에만 SSH_AUTH_SOCK 을 더하고, ASKPASS·GIT_SSH_COMMAND·모델 키·구독 토큰 이름은 없다 - 다른 git 호출에는 SSH_AUTH_SOCK 이 없다", async () => {
  const keep: Record<string, string | undefined> = {};
  const set = { SSH_AUTH_SOCK: "/tmp/orbit-test-agent.sock", GIT_ASKPASS: "askpass-x", SSH_ASKPASS: "askpass-y", GIT_SSH_COMMAND: "ssh -x", ANTHROPIC_API_KEY: "sk-ant-orb199-test-only-000000", CLAUDE_CODE_OAUTH_TOKEN: "oauth-orb199-test-only-000000" };
  for (const [k, v] of Object.entries(set)) { keep[k] = process.env[k]; process.env[k] = v; }
  try {
    const { w, newOid } = await mergedWorld();
    const remote = bare();
    git(w.path, ["remote", "add", "origin", remote]);
    pushSpawns.envNames = [];
    pushSpawns.calls = [];
    const v = await previewPush(w.app, req(w));
    assert.equal(v.state, "ready", v.reason ?? "");
    assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
    assert.equal(remoteTip(remote), newOid);
    assert.deepEqual(pushSpawns.calls.map((a) => a[0]), ["ls-remote", "ls-remote", "push"]);
    assert.equal(pushSpawns.envNames.length, 3);
    for (const names of pushSpawns.envNames) {
      assert.ok(names.includes("SSH_AUTH_SOCK"), JSON.stringify(names));
      for (const bad of ["GIT_ASKPASS", "SSH_ASKPASS", "GIT_SSH_COMMAND", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]) assert.ok(!names.includes(bad), `${bad} 가 push 자식에 넘어갔다`);
    }
    // 병합 등 다른 git 호출이 쓰는 환경(invocation)에는 없다 — 허용 목록을 넓히지 않았다.
    const other = Object.keys(invocation(["status"]).env);
    for (const bad of ["SSH_AUTH_SOCK", "GIT_ASKPASS", "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]) assert.ok(!other.includes(bad), bad);
    // 값은 감사·응답에 쓰지 않는다.
    assert.doesNotMatch(JSON.stringify(listAudit(w.app, { limit: 50 })) + JSON.stringify(v), /orbit-test-agent\.sock/);
  } finally {
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test("ORB-199-동시 실행: 같은 저장소의 두 번째 push 는 CONFLICT(PUSH_IN_PROGRESS)", async () => {
  const { w } = await mergedWorld();
  const remote = bare();
  git(w.path, ["remote", "add", "origin", remote]);
  const v = await previewPush(w.app, req(w));
  const rs = await Promise.allSettled([pushNow(w.app, { ...req(w), viewHash: v.viewHash }), pushNow(w.app, { ...req(w), viewHash: v.viewHash })]);
  const bad = rs.filter((r) => r.status === "rejected");
  assert.equal(bad.length, 1, JSON.stringify(rs.map((r) => r.status)));
  assert.match(String((bad[0] as PromiseRejectedResult).reason?.message), /PUSH_IN_PROGRESS/);
});

test("ORB-199-시간 초과: push 가 상한을 넘으면 트리를 끊고 성공으로 치지 않는다", async () => {
  const { w } = await mergedWorld();
  const remote = bare();
  git(w.path, ["remote", "add", "origin", remote]);
  // push 만 오래 걸리게 — **받는 쪽**(원격 bare) pre-receive 훅이 잠든다. Orbit 이 끄는 것은 보내는 쪽 저장소의 훅이다. ls-remote 는 훅을 부르지 않는다.
  // (R1 전에는 remote.origin.receivepack, R2 전에는 보내는 쪽 pre-push 훅을 썼다 — 이제 저장소 범위 receivepack 은 거절, 보내는 쪽 훅은 끈다.)
  const hook = join(remote, "hooks", "pre-receive");
  writeFileSync(hook, "#!/bin/sh\nsleep 30\n");
  chmodSync(hook, 0o755);
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "ready", v.reason ?? "");
  pushSpawns.timeoutSec = 2;
  await throwsCode(() => pushNow(w.app, { ...req(w), viewHash: v.viewHash }), "HOLD", /PUSH_TIMEOUT: 시간이 초과됐어요, 올라갔는지는 원격에서 확인하세요/);
  assert.equal(remoteTip(remote), null);
  assert.ok(!listAudit(w.app, { limit: 20 }).some((a) => a.action === "merge.push"), "시간 초과를 성공으로 남겼다");
});

test("ORB-199-사람만: 비대화형 CLI·사람 없음은 미리 보기·push 모두 거절, 원격을 읽지 않는다", async () => {
  const { w } = await mergedWorld();
  git(w.path, ["remote", "add", "origin", bare()]);
  pushSpawns.calls = [];
  await throwsCode(() => previewPush(w.app, { ...req(w), via: { channel: "cli", interactive: false } }), "FORBIDDEN", /NOT_INTERACTIVE/);
  await throwsCode(() => pushNow(w.app, { ...req(w), via: { channel: "cli", interactive: false }, viewHash: `sha256:${"5".repeat(64)}` }), "FORBIDDEN", /NOT_INTERACTIVE/);
  await throwsCode(() => pushNow(w.app, { ...req(w), person: undefined as never, viewHash: `sha256:${"5".repeat(64)}` }), "FORBIDDEN");
  assert.equal((pushSpawns.calls ?? []).length, 0);
  assert.equal(oidOf(w.path, "refs/heads/main") !== w.s.base, true);
});

// ── ORB-242 원격 추적 가지 ──

test("ORB-242 Orbit 으로 push 한 직후 원격 추적 branch 가 올린 commit 이고, 배포 쪽 원격 확인(COMMIT_NOT_ON_REMOTE)에 걸리지 않는다 - 감사 tracking", async () => {
  const { w, newOid } = await mergedWorld();
  const remote = bare();
  git(w.path, ["push", "-q", remote, `${w.s.base}:refs/heads/main`]);
  git(w.path, ["remote", "add", "origin", remote]);
  git(w.path, ["fetch", "-q", "origin"]);
  assert.equal(git(w.path, ["rev-parse", "refs/remotes/origin/main"]).trim(), w.s.base);
  const root = getProject(w.app, w.projectId).repos[0]?.rootCommit as string;
  await assert.rejects(gitSnapshot(w.app, { projectId: w.projectId, root, branch: "main", remote: "origin" }), (e: unknown) => e instanceof Error && /^COMMIT_NOT_ON_REMOTE: .*터미널에서 `git fetch origin` 한 뒤 다시 해 주세요$/.test(e.message));
  const v = await previewPush(w.app, req(w));
  const r = await pushNow(w.app, { ...req(w), viewHash: v.viewHash });
  assert.equal(r.state, "pushed");
  assert.equal(git(w.path, ["rev-parse", "refs/remotes/origin/main"]).trim(), newOid, "원격 추적 branch 가 그대로다");
  assert.equal((await gitSnapshot(w.app, { projectId: w.projectId, root, branch: "main", remote: "origin" })).commit, newOid);
  const row = listAudit(w.app, { limit: 20 }).find((a) => a.action === "merge.push");
  assert.equal((row?.detail as { tracking?: string }).tracking, "updated");
});

test("ORB-242 push 하는 동안 사람이 원격 추적 branch 를 바꿨으면 덮지 않는다(moved) · 이미 같으면 unchanged · fetch 규칙이 기본 꼴이 아니면 건드리지 않는다", async () => {
  const { w, newOid } = await mergedWorld();
  const remote = bare();
  git(w.path, ["push", "-q", remote, `${w.s.base}:refs/heads/main`]);
  git(w.path, ["remote", "add", "origin", remote]);
  git(w.path, ["fetch", "-q", "origin"]);
  // 원격의 pre-receive 훅이 push 도중 사용자 저장소의 원격 추적 가지를 다른 commit 으로 옮긴다(사람이 그 사이 fetch 한 것처럼).
  const other = git(w.path, ["commit-tree", "-m", "other", `${w.s.base}^{tree}`, "-p", w.s.base], { configs: IDENTITY }).trim();
  const hook = join(remote, "hooks", "pre-receive");
  writeFileSync(hook, `#!/bin/sh\nunset GIT_DIR GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES\ngit -C "${w.path}" update-ref refs/remotes/origin/main ${other}\ncat >/dev/null\nexit 0\n`);
  chmodSync(hook, 0o755);
  const v = await previewPush(w.app, req(w));
  assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
  assert.equal(git(w.path, ["rev-parse", "refs/remotes/origin/main"]).trim(), other, "사람이 바꾼 값을 덮었다");
  const tracking = () => (listAudit(w.app, { limit: 50 }).find((a) => a.action === "merge.push")?.detail as { tracking?: string }).tracking;
  assert.equal(tracking(), "moved");
  // 다시 보면 이미 올라가 있음 — 원격 끝이 newOid 임을 방금 읽었으니 git push 처럼 그 값으로 맞춘다
  const v2 = await previewPush(w.app, req(w));
  assert.equal((await pushNow(w.app, { ...req(w), viewHash: v2.viewHash })).state, "up-to-date");
  assert.equal(git(w.path, ["rev-parse", "refs/remotes/origin/main"]).trim(), newOid);
  assert.equal(tracking(), "updated");
  const v3 = await previewPush(w.app, req(w));
  await pushNow(w.app, { ...req(w), viewHash: v3.viewHash });
  assert.equal(tracking(), "unchanged");
  // fetch 규칙을 바꾸면 git push 도 그 ref 를 갱신하지 않는다 — Orbit 도 건드리지 않는다
  git(w.path, ["update-ref", "refs/remotes/origin/main", w.s.base]);
  git(w.path, ["config", "--replace-all", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/only-main"]);
  const v4 = await previewPush(w.app, req(w));
  await pushNow(w.app, { ...req(w), viewHash: v4.viewHash });
  assert.equal(tracking(), "skipped:fetch-refspec");
  assert.equal(git(w.path, ["rev-parse", "refs/remotes/origin/main"]).trim(), w.s.base);
});

test("ORB-242 push 하는 동안 원격 추적 branch 가 심볼릭 ref 로 바뀌면 덮지 않는다(moved, 묶음 리뷰)", async () => {
  const { w } = await mergedWorld();
  const remote = bare();
  git(w.path, ["push", "-q", remote, `${w.s.base}:refs/heads/main`]);
  git(w.path, ["remote", "add", "origin", remote]);
  git(w.path, ["fetch", "-q", "origin"]);
  git(w.path, ["branch", "victim", w.s.base]);
  // 옛값과 같은 commit 을 가리키는 로컬 가지로 심볼릭 — 옛값 비교만으로는 통과한다
  const hook = join(remote, "hooks", "pre-receive");
  writeFileSync(hook, `#!/bin/sh\nunset GIT_DIR GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES\ngit -C "${w.path}" symbolic-ref refs/remotes/origin/main refs/heads/victim\ncat >/dev/null\nexit 0\n`);
  chmodSync(hook, 0o755);
  const v = await previewPush(w.app, req(w));
  assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
  assert.equal(git(w.path, ["symbolic-ref", "refs/remotes/origin/main"]).trim(), "refs/heads/victim", "사람이 바꾼 심볼릭 ref 를 덮었다");
  assert.equal(git(w.path, ["rev-parse", "refs/heads/victim"]).trim(), w.s.base);
  assert.equal((listAudit(w.app, { limit: 50 }).find((a) => a.action === "merge.push")?.detail as { tracking?: string }).tracking, "moved");
});

test("ORB-242 원격 추적 branch 를 쓸 때 저장소의 reference-transaction 훅이 돌지 않는다 · 심볼릭 ref 면 가리키는 로컬 branch 를 바꾸지 않는다(Codex 리뷰)", async () => {
  const { w, newOid } = await mergedWorld();
  const remote = bare();
  git(w.path, ["push", "-q", remote, `${w.s.base}:refs/heads/main`]);
  git(w.path, ["remote", "add", "origin", remote]);
  git(w.path, ["fetch", "-q", "origin"]);
  const mark = join(tmp("orbit-push-hookmark-"), "ran");
  const hook = join(git(w.path, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).trim(), "hooks", "reference-transaction");
  writeFileSync(hook, `#!/bin/sh\necho ran >> "${mark}"\ncat >/dev/null\nexit 0\n`);
  chmodSync(hook, 0o755);
  const v = await previewPush(w.app, req(w));
  assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
  assert.equal(git(w.path, ["rev-parse", "refs/remotes/origin/main"]).trim(), newOid);
  assert.equal(existsSync(mark), false, "저장소 훅이 Orbit 권한으로 돌았다");

  // 원격 추적 가지를 로컬 가지(victim)를 가리키는 심볼릭 ref 로 — 따라가 쓰면 victim 이 push commit 으로 바뀐다
  const m = await mergedWorld();
  const r2 = bare();
  git(m.w.path, ["push", "-q", r2, `${m.w.s.base}:refs/heads/main`]);
  git(m.w.path, ["remote", "add", "origin", r2]);
  git(m.w.path, ["branch", "victim", m.w.s.base]);
  git(m.w.path, ["symbolic-ref", "refs/remotes/origin/main", "refs/heads/victim"]);
  const v2 = await previewPush(m.w.app, req(m.w));
  assert.equal((await pushNow(m.w.app, { ...req(m.w), viewHash: v2.viewHash })).state, "pushed");
  assert.equal(git(m.w.path, ["rev-parse", "refs/heads/victim"]).trim(), m.w.s.base, "심볼릭을 따라가 로컬 branch 를 바꿨다");
  assert.equal(git(m.w.path, ["symbolic-ref", "refs/remotes/origin/main"]).trim(), "refs/heads/victim");
  assert.equal((listAudit(m.w.app, { limit: 20 }).find((a) => a.action === "merge.push")?.detail as { tracking?: string }).tracking, "skipped:symbolic");
  assert.notEqual(m.newOid, m.w.s.base);
});
