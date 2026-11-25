// 원격 push 리뷰 1차(ORB-199 R1) - "사람이 본 것과 정확히 같은 것만 나가거나, 아무것도 안 나간다".
// 자식 git 은 검증한 push 주소 하나만 가진 일회용 원격으로만 원격을 읽고(ls-remote) 올린다(push). 조회 뒤 브랜치·주소가 바뀌면 push 하지 않는다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test, { after, afterEach } from "node:test";
import { audit } from "../../src/core/audit.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { previewPush, pushNow, pushSpawns } from "../../src/merge/push.ts";
import { git } from "../../src/runner/git.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { decide, gateOf, mergeWorld, moveMain, throwsCode, type World, web } from "./helpers.ts";

after(cleanup);
afterEach(() => {
  pushSpawns.calls = null;
  pushSpawns.beforePush = null;
});

function bare(): string {
  const d = join(tmp("orbit-push-remote-"), "r.git");
  git(tmp("orbit-push-cwd-"), ["init", "--bare", "-q", d]);
  return d;
}
const tipOf = (remote: string, branch = "main"): string => git(remote, ["for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`]).trim();
const req = (w: World) => ({ projectId: w.projectId, path: w.path, person: w.owner, via: web });
const pushes = (): string[][] => (pushSpawns.calls ?? []).filter((a) => a[0] === "push");

async function mergedWorld(): Promise<{ w: World; newOid: string }> {
  const w = await mergeWorld();
  await decide(w);
  const g = await gateOf(w);
  assert.equal(g.verdict, "PASS", JSON.stringify(g.explain));
  const r = await mergeNow(w.app, { projectId: w.projectId, path: w.path, head: g.head as string, base: g.base as string, targetRef: g.targetRef, person: w.owner, seenGateHash: g.gateHash, via: web });
  return { w, newOid: r.newOid };
}

test("ORB-199-R1 F2: 원격 끝은 push 주소에서 읽는다 - fetch 주소에 이미 있어도 push 대상이 비었으면 ready, push 대상이 앞서 있으면 REMOTE_AHEAD", async () => {
  const { w, newOid } = await mergedWorld();
  const fetchSide = bare();
  const pushSide = bare();
  git(w.path, ["push", "-q", fetchSide, `${newOid}:refs/heads/main`]); // fetch 쪽에는 이미 그 commit
  git(w.path, ["remote", "add", "origin", fetchSide]);
  git(w.path, ["config", "remote.origin.pushurl", pushSide]);
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "ready", `fetch 주소를 읽어 '이미 올라가 있어요' 로 봤다: ${v.reason ?? ""}`);
  assert.equal(v.remoteOid, null);
  assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
  assert.equal(tipOf(pushSide), newOid);

  // 반대: fetch 쪽은 비었고 push 쪽이 앞서 있다 → 거절
  const m = await mergedWorld();
  const f2 = bare();
  const p2 = bare();
  git(m.w.path, ["push", "-q", p2, `${m.w.s.base}:refs/heads/main`]);
  const other = join(tmp("orbit-push-other-"), "c");
  git(tmp("orbit-push-cwd-"), ["clone", "-q", "-b", "main", p2, other]);
  git(other, ["commit", "-q", "--allow-empty", "-m", "ahead"], { configs: ["user.name=T", "user.email=t@example.invalid", "commit.gpgsign=false"] });
  git(other, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
  git(m.w.path, ["remote", "add", "origin", f2]);
  git(m.w.path, ["config", "remote.origin.pushurl", p2]);
  const v2 = await previewPush(m.w.app, req(m.w));
  assert.equal(v2.code, "REMOTE_AHEAD", v2.reason ?? "");
});

test("ORB-199-R1 push 주소 둘 이상 → 미리 보기에서 거절, insteadOf 가 한 번 더 걸리는 주소도 거절", async () => {
  const { w } = await mergedWorld();
  git(w.path, ["remote", "add", "origin", bare()]);
  git(w.path, ["config", "--add", "remote.origin.pushurl", bare()]);
  git(w.path, ["config", "--add", "remote.origin.pushurl", bare()]);
  pushSpawns.calls = [];
  const v = await previewPush(w.app, req(w));
  assert.deepEqual([v.state, v.code], ["refused", "PUSH_URL_UNCLEAR"]);
  assert.equal(pushSpawns.calls.length, 0, "주소가 둘인데 원격을 읽었다");

  const m = await mergedWorld();
  // 원격 주소 X 는 insteadOf 로 b 로 풀린다(git 은 한 번만 바꾼다). 그런데 b 에도 다른 규칙이 걸려 있다 - 풀린 b 를 일회용 원격에 다시 넣으면
  // 그 규칙이 한 번 더 걸려 사람이 본 b 가 아닌 곳으로 갈 수 있으니 거절해야 한다.
  // (R2) 저장소 범위의 insteadOf 는 그 자체로 거절한다(REPO_CONFIG_UNSAFE) - 원격을 읽기 전에. 전역 규칙의 연쇄는 push-r2 의 전역 시험이 PUSH_URL_UNCLEAR 로 본다.
  const b = bare();
  git(m.w.path, ["remote", "add", "origin", "https://a.invalid/r.git"]);
  git(m.w.path, ["config", `url.${b}.insteadOf`, "https://a.invalid/r.git"]);
  git(m.w.path, ["config", "url.https://elsewhere.invalid/x.git.insteadOf", b]);
  pushSpawns.calls = [];
  const v2 = await previewPush(m.w.app, req(m.w));
  assert.deepEqual([v2.state, v2.code], ["refused", "REPO_CONFIG_UNSAFE"]);
  assert.match(v2.reason ?? "", /url\.\*\.insteadof/);
  assert.equal(pushSpawns.calls.length, 0, "거절할 설정인데 원격을 읽었다");
});

test("ORB-199-R1 F1: 일회용 원격 이름만 argv 에 있고 주소 문자열은 없다 · 저장소 .git/config 가 push 전후 바이트 동일", async () => {
  const { w, newOid } = await mergedWorld();
  const b = bare();
  git(w.path, ["remote", "add", "origin", b]);
  const cfg = join(git(w.path, ["rev-parse", "--git-common-dir"]).trim().replace(/^(?![A-Za-z]:|\/)/, `${w.path}/`), "config");
  const before = readFileSync(cfg);
  pushSpawns.calls = [];
  const v = await previewPush(w.app, req(w));
  assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
  assert.equal(tipOf(b), newOid);
  assert.deepEqual(readFileSync(cfg), before, "Orbit 이 저장소 설정 파일을 바꿨다");
  const flat = pushSpawns.calls.flat();
  const norm = (x: string) => x.replace(/\\/g, "/").toLowerCase();
  assert.ok(!flat.some((a) => norm(a).includes(norm(b)) || norm(a).includes("r.git")), `주소가 argv 에 나왔다: ${JSON.stringify(pushSpawns.calls)}`);
  for (const args of pushSpawns.calls) assert.ok(args.some((a) => /^orbit-push-[0-9a-f]{12}$/.test(a)), JSON.stringify(args));
  assert.ok(!flat.includes("origin"), "저장소 원격 이름으로 불렀다");
});

test("ORB-199-R1 F3: 원격 끝을 읽은 뒤 push 직전에 브랜치가 움직이거나 push 주소가 바뀌면 push 하지 않고, fetch 주소만 바뀌면(fetch≠push) 검증한 push 주소로만 간다", async () => {
  // ① 브랜치 이동
  {
    const { w } = await mergedWorld();
    const b = bare();
    git(w.path, ["remote", "add", "origin", b]);
    const v = await previewPush(w.app, req(w));
    pushSpawns.calls = [];
    pushSpawns.beforePush = () => { moveMain(w.path); };
    await throwsCode(() => pushNow(w.app, { ...req(w), viewHash: v.viewHash }), "CONFLICT", /BRANCH_MOVED/);
    assert.equal(pushes().length, 0);
    assert.equal(tipOf(b), "");
  }
  // ② pushurl 이 다른 곳으로
  {
    const { w } = await mergedWorld();
    const b = bare();
    const evil = bare();
    git(w.path, ["remote", "add", "origin", b]);
    const v = await previewPush(w.app, req(w));
    pushSpawns.calls = [];
    pushSpawns.beforePush = () => { git(w.path, ["config", "remote.origin.pushurl", evil]); };
    await throwsCode(() => pushNow(w.app, { ...req(w), viewHash: v.viewHash }), "CONFLICT", /VIEW_CHANGED/);
    assert.equal(pushes().length, 0);
    assert.deepEqual([tipOf(b), tipOf(evil)], ["", ""]);
  }
  // ③ 그 사이 fetch 주소가 다른 곳으로 바뀌어 fetch≠push 가 됨(push 주소는 그대로) - 검증한 push 주소로만 가고 fetch 쪽은 건드리지 않는다
  {
    const { w, newOid } = await mergedWorld();
    const b = bare();
    const other = bare();
    git(w.path, ["remote", "add", "origin", b]);
    const v = await previewPush(w.app, req(w));
    pushSpawns.calls = [];
    pushSpawns.beforePush = () => { git(w.path, ["config", "remote.origin.pushurl", b]); git(w.path, ["remote", "set-url", "origin", other]); };
    assert.equal((await pushNow(w.app, { ...req(w), viewHash: v.viewHash })).state, "pushed");
    assert.deepEqual([tipOf(b), tipOf(other)], [newOid, ""]);
  }
});

test("ORB-199-R1 F4: merge 뒤 같은 저장소 감사가 1500건 쌓여도 게이트 통과 근거를 찾는다(ready)", async () => {
  const { w } = await mergedWorld();
  git(w.path, ["remote", "add", "origin", bare()]);
  const root = w.project.repos[0]?.rootCommit as string;
  for (let i = 0; i < 1500; i++) audit(w.app, `person:${w.owner.id}`, "merge.push.refused", `repo:${root}`, { projectId: w.projectId, code: "REMOTE_UNREADABLE", channel: "web" });
  const v = await previewPush(w.app, req(w));
  assert.equal(v.state, "ready", v.reason ?? "");
  // (R2) "다른 commit 의 merge.run 은 근거가 아니다"는 올바른 기록이 없는 상태에서 봐야 조건 누락을 잡는다 - push-r2 의 F3 시험(조건마다 하나씩 틀린 기록만 → GATE_NOT_PASSED)으로 옮겼다.
});
