// #433 판정 읽기 길(mergeGate)의 git 줄이기 - 이미 고정한 top · head · base OID 를 다시 묻지 않고, 화면용 Git(판정 값에 안 들어감)을 함께 띄운다.
// 지키는 것: 값과 판정 해시는 쓰기 길(merge.ts 의 judgeGate)과 같다 · 쓰기 길의 질문 · 순서는 그대로다 · 두 읽기 사이에 ref 가 움직여도 읽기 길이 더 느슨하지 않다.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { judgeGate, mergeGate } from "../../src/merge/gate.ts";
import { mergeNow } from "../../src/merge/merge.ts";
import { readContext } from "../../src/runner/context.ts";
import { git, gitSpawns } from "../../src/runner/git.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { IDENTITY, type World, decide, mergeWorld, moveMain, web } from "./helpers.ts";

after(cleanup);

/**
 * 이 몸에서 띄운 git 의 인자들. beforeSpawn 은 git 이 뜨기 직전(앞 질문들은 끝난 뒤)에 불린다 - 거기서 시험이 띄운 git 은 적지 않는다.
 */
async function recorded<T>(fn: () => Promise<T>, beforeSpawn?: (args: readonly string[], earlier: readonly string[][]) => void): Promise<{ value: T; calls: string[][] }> {
  const calls: string[][] = [];
  let inside = false;
  calls.push = (...items: string[][]): number => {
    if (inside) return calls.length;
    for (const a of items) {
      if (beforeSpawn !== undefined) {
        inside = true;
        try { beforeSpawn(a, calls); } finally { inside = false; }
      }
      Array.prototype.push.call(calls, a);
    }
    return calls.length;
  };
  gitSpawns.calls = calls;
  try {
    return { value: await fn(), calls: [...calls] };
  } finally { gitSpawns.calls = null; }
}

const req = (w: World, extra: { head?: string; base?: string; path?: string } = {}) => ({ projectId: w.projectId, path: extra.path ?? w.path, ...(extra.head === undefined ? {} : { head: extra.head }), ...(extra.base === undefined ? {} : { base: extra.base }) });
const isToplevel = (a: readonly string[]) => a[0] === "rev-parse" && a[1] === "--show-toplevel";
const isResolve = (a: readonly string[], rev: string) => a[0] === "rev-parse" && a[1] === "--verify" && a[3] === `${rev}^{commit}`;
const argv = (calls: readonly string[][]) => calls.map((a) => a.join(" "));

test("#433 읽기 길과 쓰기 길은 같은 값 · 같은 판정 해시를 낸다 - PASS · HOLD · head+base 지정 · 하위 폴더 · 대상 이동 · 체크아웃된 대상(깨끗 · 더러움)", async () => {
  const pass = await mergeWorld();
  await decide(pass);
  const hold = await mergeWorld(); // 결정 없음
  const moved = await mergeWorld();
  await decide(moved);
  moveMain(moved.path);
  const checkedOut = await mergeWorld();
  await decide(checkedOut);
  const wt = join(tmp("orbit-433wt-"), "m");
  git(checkedOut.path, ["worktree", "add", "-q", wt, "main"]);
  const cases: [string, World, ReturnType<typeof req>][] = [
    ["PASS", pass, req(pass)],
    ["HOLD(결정 없음)", hold, req(hold)],
    ["head · base 지정", pass, req(pass, { head: pass.s.head, base: pass.s.base })],
    ["하위 폴더에서", pass, req(pass, { path: join(pass.path, ".orbit") })],
    ["대상이 움직임", moved, req(moved)],
    ["체크아웃된 대상(깨끗)", checkedOut, req(checkedOut)],
  ];
  const same = async (what: string, w: World, r: ReturnType<typeof req>): Promise<void> => {
    const write = await judgeGate(w.app, r);
    assert.deepEqual(await judgeGate(w.app, r, true), write, `${what}: 읽기 길의 값이 쓰기 길과 달라요`);
    assert.deepEqual(await mergeGate(w.app, r), write.gate, `${what}: mergeGate 가 쓰기 길과 달라요`);
  };
  for (const [what, w, r] of cases) await same(what, w, r);
  assert.equal((await mergeGate(pass.app, req(pass))).verdict, "PASS");
  assert.equal((await mergeGate(hold.app, req(hold))).verdict, "HOLD");
  assert.equal((await mergeGate(checkedOut.app, req(checkedOut))).checkedOut?.clean, true);
  writeFileSync(join(wt, ".orbit", "policy.json"), "더러움\n");
  await same("체크아웃된 대상(더러움)", checkedOut, req(checkedOut));
  assert.equal((await mergeGate(checkedOut.app, req(checkedOut))).checkedOut?.clean, false);
  // 저장소 문맥 하나만 두고도: 고정한 답을 넘겨 읽은 문맥이 처음부터 읽은 문맥과 같다(승인 확인에 쓰는 top 포함, 하위 폴더에서 시작)
  const full = await readContext({ repoDir: join(pass.path, ".orbit"), home: pass.s.home, head: pass.s.head, base: pass.s.base, includeDiff: true });
  assert.equal(full.ok, true);
  if (!full.ok) return;
  const fixed = await readContext({ repoDir: full.ctx.top, home: pass.s.home, head: full.ctx.headCommit, base: full.ctx.baseCommit, includeDiff: true, fixed: { top: full.ctx.top, head: full.ctx.headCommit, base: full.ctx.baseCommit } });
  assert.deepEqual(fixed, full);
});

test("#433 읽기 길은 top · head · base 를 한 번씩만 묻고, 쓰기 직전 판정(mergeNow)은 지금과 같은 질문을 같은 순서로 한다", async () => {
  const w = await mergeWorld();
  await decide(w);
  await mergeGate(w.app, req(w)); // 객체 id 로 묻는 tree · blob 답을 데워 둔다(두 길이 같은 조건에서 띄우게)
  const write = await recorded(() => judgeGate(w.app, req(w)));
  const read = await recorded(() => mergeGate(w.app, req(w)));
  const head = write.value.gate.head!, base = write.value.gate.base!;
  // 쓰기 길: toplevel 두 번(범위 · 문맥), 고정한 head · base OID 를 문맥에서 다시 해석
  assert.equal(write.calls.filter(isToplevel).length, 2);
  assert.equal(write.calls.filter((a) => isResolve(a, head)).length, 1);
  assert.equal(write.calls.filter((a) => isResolve(a, base)).length, 1);
  // 읽기 길: 그 셋을 다시 묻지 않는다 - 나머지 질문은 그대로(대상 가지는 두 번 읽는 그대로)
  assert.equal(read.calls.filter(isToplevel).length, 1);
  assert.equal(read.calls.filter((a) => isResolve(a, head) || isResolve(a, base)).length, 0);
  assert.equal(read.calls.filter((a) => isResolve(a, "refs/heads/main")).length, 2);
  const dropped = [...write.calls];
  dropped.splice(dropped.findLastIndex(isToplevel), 1);
  for (const rev of [head, base]) dropped.splice(dropped.findIndex((a) => isResolve(a, rev)), 1);
  assert.deepEqual([...argv(read.calls)].sort(), [...argv(dropped)].sort(), "읽기 길에서 빠진 질문이 top · head · base 말고도 있어요");
  assert.equal(read.calls.length, write.calls.length - 3);
  // 쓰기 직전 판정: 실제 merge 의 앞부분이 쓰기 길 판정과 글자까지 같은 질문 · 순서다(읽기 길의 줄이기가 새어 들지 않았다)
  const merged = await recorded(() => mergeNow(w.app, { ...req(w), person: w.owner, seenGateHash: read.value.gateHash, via: web }));
  assert.deepEqual(argv(merged.calls.slice(0, write.calls.length)), argv(write.calls), "merge 직전 판정의 질문이 바뀌었어요");
});

test("#433 화면용 Git: 읽기 길은 worktree list 와 for-each-ref 를 함께 띄우고, 쓰기 길은 worktree list → status → for-each-ref 차례 그대로", async () => {
  const w = await mergeWorld();
  await decide(w);
  git(w.path, ["worktree", "add", "-q", join(tmp("orbit-433wt-"), "m"), "main"]);
  await mergeGate(w.app, req(w));
  const display = (calls: readonly string[][]) => calls.filter((a) => (a[0] === "worktree" && a[1] === "list") || a[0] === "status" || a[0] === "for-each-ref").map((a) => a[0]);
  assert.deepEqual(display((await recorded(() => judgeGate(w.app, req(w)))).calls), ["worktree", "status", "for-each-ref"]);
  // for-each-ref 가 worktree list 의 답(→ status)보다 먼저 떴다 = 둘이 함께 돌았다
  assert.deepEqual(display((await recorded(() => mergeGate(w.app, req(w)))).calls), ["worktree", "for-each-ref", "status"]);
});

/**
 * 두 읽기 사이에 ref 가 움직이는 경우: 판정의 질문마다, 그 질문이 처음 뜬 뒤 다음 git 이 뜨기 직전(그 질문은 끝난 뒤)에 head 가지와 대상 가지를 한 커밋씩 옮긴다.
 * 같은 순간에 옮긴 두 길을 견줘, 읽기 길이 PASS 인데 쓰기 길은 아닌 경우(더 느슨함)가 없어야 한다. 같은 순간이니 판정 · 이유 · 막힘도 같아야 한다.
 */
test("#433 두 읽기 사이에 head · 대상 ref 가 움직여도 읽기 길은 쓰기 길보다 느슨하지 않다(질문마다 그 뒤에 옮겨 본다)", async () => {
  const triggers: [string, (a: readonly string[]) => boolean][] = [
    ["toplevel", isToplevel],
    ["대상 가지 고르기(main 이 있나)", (a) => isResolve(a, "refs/heads/main")],
    ["head", (a) => isResolve(a, "HEAD")],
    ["base(merge-base)", (a) => a[0] === "merge-base" && a[1] !== "--is-ancestor"],
    ["첫 커밋", (a) => a[0] === "log" && a[1] === "--max-parents=0"],
    ["patch-id", (a) => a[0] === "patch-id"],
    ["조상 확인", (a) => a[0] === "merge-base" && a[1] === "--is-ancestor"],
    ["worktree list", (a) => a[0] === "worktree"],
  ];
  for (const [what, pred] of triggers) {
    const got: Record<string, { verdict: string; reasons: string[]; blockers: string[]; moved: boolean }> = {};
    for (const path of ["write", "read"] as const) {
      const w = await mergeWorld();
      await decide(w);
      await mergeGate(w.app, req(w));
      let moved = false;
      const { value } = await recorded(() => judgeGate(w.app, req(w), path === "read"), (_a, earlier) => {
        if (moved || !earlier.some(pred)) return;
        moved = true;
        git(w.path, ["commit", "-q", "--allow-empty", "-m", "moved-head"], { configs: IDENTITY });
        moveMain(w.path);
      });
      got[path] = { verdict: value.gate.verdict, reasons: [...value.gate.reasons].sort(), blockers: value.gate.blockers.map((b) => b.code).sort(), moved };
    }
    const read = got.read!, write = got.write!;
    assert.ok(write.moved && read.moved, `${what}: 옮기는 순간이 오지 않았어요`);
    assert.ok(!(read.verdict === "PASS" && write.verdict !== "PASS"), `${what} 뒤에 옮김: 읽기 길이 PASS 인데 쓰기 길은 ${write.verdict}(${write.reasons.join(",")} ${write.blockers.join(",")})`);
    assert.deepEqual(read, write, `${what} 뒤에 옮김: 두 길의 판정이 달라요`);
  }
});
