import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import test, { after } from "node:test";
import { git, gitSpawns, rootCommit, sha256 } from "../../src/runner/git.ts";
import { POLICY_PATH, PolicyError, headChangesPolicy, parsePolicy, pinPath, pinPolicy, resolvePolicy } from "../../src/runner/policy.ts";
import { cleanupAll, commit, initRepo, policyText, tapScript, tmp } from "./helpers.ts";

after(cleanupAll);

const OK = {
  schemaVersion: 0,
  commands: [
    { name: "typecheck", run: "npm run typecheck", report: "none" },
    { name: "test", run: "npm test", report: "tap" },
  ],
  minRun: 1,
  maxSkipped: 0,
};
const text = (o: unknown): string => JSON.stringify(o);
const withKey = (k: string, v: unknown): string => text({ ...OK, [k]: v });
const rejects = (s: string, re: RegExp): void => assert.throws(() => parsePolicy(s), (e: unknown) => e instanceof PolicyError && re.test(e.message));

test("정상 정책을 읽고 생략한 칸의 기본값을 채운다", () => {
  const p = parsePolicy(text(OK));
  assert.equal(p.timeoutSec, 900);
  assert.deepEqual(p.borrow, []);
  assert.equal(p.commands.length, 2);
});

test("제한 시간·연결 폴더를 적을 수 있다", () => {
  const p = parsePolicy(text({ ...OK, timeoutSec: 30, borrow: ["node_modules", ".venv"] }));
  assert.equal(p.timeoutSec, 30);
  assert.deepEqual(p.borrow, ["node_modules", ".venv"]);
});

test("reject: JSON 이 아니다", () => rejects("{ nope", /JSON/));
test("reject: 모르는 키", () => rejects(withKey("score", 10), /모르는 키/));
test("reject: schemaVersion 이 0 이 아니다", () => rejects(withKey("schemaVersion", 1), /schemaVersion/));
test("reject: 명령이 없다", () => rejects(withKey("commands", []), /1~8개/));
test("reject: TAP 보고 명령이 하나도 없다", () => rejects(withKey("commands", [{ name: "a", run: "x", report: "none" }]), /정확히 1개/));
test("reject: TAP 보고 명령이 둘이다", () =>
  rejects(withKey("commands", [{ name: "a", run: "x", report: "tap" }, { name: "b", run: "y", report: "tap" }]), /정확히 1개/));
test("reject: 명령 이름이 겹친다", () =>
  rejects(withKey("commands", [{ name: "a", run: "x", report: "tap" }, { name: "a", run: "y", report: "none" }]), /겹쳐요/));
test("reject: 명령이 여러 줄이다", () => rejects(withKey("commands", [{ name: "a", run: "x\ny", report: "tap" }]), /한 줄/));
test("reject: 최소 실행 수가 0 이다", () => rejects(withKey("minRun", 0), /minRun/));
test("reject: 건너뜀 허용이 음수다", () => rejects(withKey("maxSkipped", -1), /maxSkipped/));
test("reject: 연결 폴더에 경로 구분자가 있다", () => rejects(withKey("borrow", ["a/b"]), /borrow/));
test("reject: 연결 폴더가 .. 이다", () => rejects(withKey("borrow", [".."]), /borrow/));
test("reject: 연결 폴더가 .git 이다", () => rejects(withKey("borrow", [".GIT"]), /borrow/));
test("reject: 명령에 모르는 키가 있다", () => rejects(withKey("commands", [{ name: "a", run: "x", report: "tap", shell: "bash" }]), /모르는 키/));

// ── 정책을 어디서 읽는가 ──

function repoWith(policy: string | null): { dir: string; head: string; root: string; home: string } {
  const files: Record<string, string> = { "tap.mjs": tapScript({ pass: 1 }) };
  if (policy !== null) files[POLICY_PATH] = policy;
  const { dir, head } = initRepo(files);
  return { dir, head, root: rootCommit(dir, head), home: tmp("orbit-home-") };
}

test("ORB-79 R9: base 정책 blob을 기다리는 중 고정본이 생기면 옛 정책으로 진행하지 않는다", async () => {
  const w = repoWith(policyText());
  let changed = false;
  const calls: string[][] = [];
  calls.push = (...items: string[][]): number => {
    if (!changed && items.some(a => a[0] === "cat-file")) { changed = true; pinPolicy(w.home, w.root, policyText({ minRun: 2 })); }
    return Array.prototype.push.apply(calls, items);
  };
  gitSpawns.calls = calls;
  try {
    const result = await resolvePolicy({ repoDir: w.dir, home: w.home, rootCommit: w.root, baseCommit: w.head });
    assert.equal(changed, true);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "BAD_POLICY");
  } finally { gitSpawns.calls = null; }
});

test("base 커밋의 정책을 읽는다(protected-base, 지문 = blob OID)", async () => {
  const r = repoWith(policyText());
  const res = (await resolvePolicy({ repoDir: r.dir, home: r.home, rootCommit: r.root, baseCommit: r.head }));
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.value.contract.source, "protected-base");
  assert.equal(res.value.contract.protection, "tool-path");
  assert.equal(res.value.contract.fingerprint, `blob:${git(r.dir, ["rev-parse", `${r.head}:${POLICY_PATH}`]).trim()}`);
});

test("사용자 고정본이 base 정책보다 우선한다(user-pinned, 지문 = 내용 sha256)", async () => {
  const r = repoWith(policyText());
  const pinned = policyText({ minRun: 7 });
  const fp = pinPolicy(r.home, r.root, pinned);
  const res = (await resolvePolicy({ repoDir: r.dir, home: r.home, rootCommit: r.root, baseCommit: r.head }));
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.value.contract.source, "user-pinned");
  assert.equal(res.value.contract.minRun, 7);
  assert.equal(res.value.contract.fingerprint, fp);
  assert.equal(fp, `sha256:${sha256(readFileSync(pinPath(r.home, r.root)))}`);
});

test("reject: 정책이 둘 다 없으면 검사 기록을 못 만든다(NO_POLICY)", async () => {
  const r = repoWith(null);
  const res = (await resolvePolicy({ repoDir: r.dir, home: r.home, rootCommit: r.root, baseCommit: r.head }));
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, "NO_POLICY");
});

test("reject: base 정책이 틀렸으면 닫힌 채로 실패한다(BAD_POLICY)", async () => {
  const r = repoWith("{ 틀린 정책");
  const res = (await resolvePolicy({ repoDir: r.dir, home: r.home, rootCommit: r.root, baseCommit: r.head }));
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, "BAD_POLICY");
});

test("reject: 고정본이 틀렸으면 base 정책으로 넘어가지 않는다(BAD_POLICY)", async () => {
  const r = repoWith(policyText());
  pinPolicy(r.home, r.root, policyText());
  writeFileSync(pinPath(r.home, r.root), "{ 망가짐"); // 검사 없이 직접 덮어쓴다
  const res = (await resolvePolicy({ repoDir: r.dir, home: r.home, rootCommit: r.root, baseCommit: r.head }));
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.code, "BAD_POLICY");
});

test("head 가 정책 파일을 바꿔도 적용되는 것은 base 의 정책이다", async () => {
  const r = repoWith(policyText({ minRun: 5 }));
  git(r.dir, ["checkout", "-q", "-b", "feature"]);
  const head = commit(r.dir, { [POLICY_PATH]: policyText({ minRun: 1 }) }, "weaken");
  const res = (await resolvePolicy({ repoDir: r.dir, home: r.home, rootCommit: r.root, baseCommit: r.head }));
  assert.equal(res.ok, true);
  if (res.ok) assert.equal(res.value.contract.minRun, 5);
  assert.equal((await headChangesPolicy(r.dir, r.head, head)), true);
  assert.equal((await headChangesPolicy(r.dir, r.head, r.head)), false);
});

test("reject: pinPolicy 는 틀린 정책을 고정하지 않는다", () => {
  const r = repoWith(policyText());
  assert.throws(() => pinPolicy(r.home, r.root, "{ 틀림"), PolicyError);
  assert.equal(existsSync(pinPath(r.home, r.root)), false);
});
