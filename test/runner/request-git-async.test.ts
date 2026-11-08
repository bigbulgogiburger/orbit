// ORB-79: 같은 질문을 실제로 비동기로 읽는다. Promise로 동기 계산을 감싸는 것은 충분하지 않다.
import assert from "node:assert/strict";
import cp from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import test, { after } from "node:test";
import { readContext } from "../../src/runner/context.ts";
import { defaultBase, defaultBaseAsync, gitSpawns } from "../../src/runner/git.ts";
import { runCheck } from "../../src/runner/check.ts";
import { cardState, issueGitCard } from "../../src/web/gitcards.ts";
import { inline } from "../../src/web/offload.ts";
import { cleanup, memApp } from "../web/helpers.ts";
import { cardScenario } from "./helpers.ts";

after(cleanup);

test("ORB-79 R5/R7: cold 카드·정책 계산은 동기 Git 없이 실제 값을 돌려준다", async () => {
  const s = await cardScenario({ check: "none" });
  const app = memApp({ home: s.home });
  const sync: string[][] = [];
  gitSpawns.sync = sync;
  let card;
  try { card = await cardState(app, s.dir); } finally { gitSpawns.sync = null; }
  assert.equal(card.available, true);
  assert.deepEqual(sync, [], "cold 카드/정책 계산에 동기 Git이 남았다");
});

test("ORB-79 R6: 비동기 base 선택은 원래 질문·인자·순서와 답을 유지한다", async () => {
  const s = await cardScenario({ check: "none" });
  const before: string[][] = [];
  gitSpawns.calls = before;
  let expected;
  try { expected = defaultBase(s.dir, s.head); } finally { gitSpawns.calls = null; }
  const after: string[][] = [];
  gitSpawns.calls = after;
  let actual;
  try { actual = await defaultBaseAsync(s.dir, s.head); } finally { gitSpawns.calls = null; }
  assert.equal(actual, expected);
  assert.deepEqual(after, before, "base 질문을 묶거나 후보 순서를 바꿨다");
});

test("ORB-79 R5: 승인 뒤 common-dir와 고정 diff만 실제로 겹쳐 실행한다", async () => {
  const s = await cardScenario({ check: "none" });
  const original = cp.spawn;
  let active = 0;
  let peak = 0;
  cp.spawn = ((...args: Parameters<typeof cp.spawn>) => {
    const child = original(...args);
    if (args[0] === "git") {
      peak = Math.max(peak, ++active);
      child.once("close", () => active--);
    }
    return child;
  }) as typeof cp.spawn;
  syncBuiltinESMExports();
  const calls: string[][] = [];
  gitSpawns.calls = calls;
  try {
    const r = await readContext({ repoDir: s.dir, home: s.home, includeDiff: true });
    assert.ok(r.ok);
    assert.equal(peak, 2, "독립 군이 직렬로 돌아가거나 2개보다 많이 겹쳤다");
    assert.equal(active, 0);
    assert.equal(calls.filter((a) => a.includes("--show-toplevel")).length, 1);
    assert.equal(calls.filter((a) => a.includes("--git-common-dir")).length, 1);
    assert.equal(calls.filter((a) => a[0] === "diff").length, 1);
    assert.ok(calls.every((a) => !(a.includes("--show-toplevel") && a.includes("--git-common-dir"))), "여러 질문을 묶었다");
  } finally {
    gitSpawns.calls = null;
    cp.spawn = original;
    syncBuiltinESMExports();
  }
});

test("ORB-79 R8: 늦게 오는 외부 head 거절을 기다려 검사 명령을 실행하지 않는다", async () => {
  const s = await cardScenario({ check: "none" });
  let answered = false;
  const calls: string[][] = [];
  gitSpawns.calls = calls;
  let result;
  try {
    result = await runCheck({ repoDir: s.dir, home: s.home, env: {}, admit: async () => {
      await new Promise<void>((done) => setTimeout(done, 5));
      answered = true;
      return { code: "EXTERNAL_HEAD", message: "fixture external head" };
    } });
  } finally { gitSpawns.calls = null; }
  assert.equal(answered, true, "외부 head 판별을 기다리지 않았다");
  assert.equal(calls.some((a) => a[0] === "worktree" && a[1] === "add"), false, "외부 코드의 검사 작업공간을 만들었다");
  assert.deepEqual(result, { kind: "refused", code: "EXTERNAL_HEAD", message: "fixture external head" });
});

test("ORB-79 R7: inline 대체 경로도 타이머를 막지 않고 같은 맥락을 돌려준다", async () => {
  const s = await cardScenario({ check: "none" });
  const app = memApp({ home: s.home });
  const opts = { repoDir: s.dir, home: s.home, includeDiff: true };
  const want = await readContext(opts);
  const order: string[] = [];
  const sync: string[][] = [];
  gitSpawns.sync = sync;
  setTimeout(() => order.push("tick"), 0);
  let got;
  try { got = await inline(app, { kind: "context", opts }); order.push("done"); } finally { gitSpawns.sync = null; }
  assert.deepEqual(got, want);
  assert.deepEqual(sync, [], "inline에서 동기 Git으로 되돌아갔다");
  assert.deepEqual(order, ["tick", "done"]);
});

test("ORB-79 R5: warm 실제 발급은 전체 Git 9회 이하이며 동기 Git은 없다", async () => {
  const s = await cardScenario({ check: "none" });
  const app = memApp({ home: s.home });
  await cardState(app, s.dir);
  const sync: string[][] = [];
  const before = gitSpawns.n;
  gitSpawns.sync = sync;
  let issued;
  try { issued = await issueGitCard(app, s.dir, "test"); } finally { gitSpawns.sync = null; }
  assert.equal(issued.kind, "issued");
  assert.ok(gitSpawns.n - before <= 9, `발급 Git ${gitSpawns.n - before}회`);
  assert.deepEqual(sync, [], "발급에서 동기 Git을 불렀다");
});
