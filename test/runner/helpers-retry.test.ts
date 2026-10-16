// 시험 준비 도우미의 git 일시 오류 재시도(ORB-48) — 준비만 다시 하고, 다른 오류·끝까지 막힌 경우는 숨기지 않는다.
import assert from "node:assert/strict";
import test from "node:test";
import { GitError } from "../../src/runner/git.ts";
import { retryTransient } from "./helpers.ts";

const transient = (): GitError => new GitError(["add", "-A"], "error: insufficient permission for adding an object to repository database .git/objects\nerror: x: failed to insert into database\n");
const quiet = { sleep: () => {}, log: () => {} };

test("일시 오류(개체 쓰기 거부)는 다시 시도해 성공하고, 다시 할 때마다 한 줄 남긴다", () => {
  let calls = 0;
  const logs: string[] = [];
  const r = retryTransient(
    () => {
      calls++;
      if (calls < 3) throw transient();
      return "ok";
    },
    { sleep: () => {}, log: (s) => logs.push(s) },
  );
  assert.equal(r, "ok");
  assert.equal(calls, 3);
  assert.equal(logs.length, 2);
  assert.match(logs[0] ?? "", /insufficient permission/);
});

test("reject: 끝까지 일시 오류면 상한(3번) 뒤 원래 오류를 던진다", () => {
  let calls = 0;
  const e = transient();
  assert.throws(
    () =>
      retryTransient(() => {
        calls++;
        throw e;
      }, quiet),
    (x) => x === e,
  );
  assert.equal(calls, 3);
});

test("reject: 일시 오류가 아닌 git 오류·git 오류가 아닌 예외는 다시 하지 않고 바로 던진다", () => {
  for (const err of [new GitError(["commit"], "fatal: not a git repository"), new Error("insufficient permission for adding an object")]) {
    let calls = 0;
    assert.throws(
      () =>
        retryTransient(() => {
          calls++;
          throw err;
        }, quiet),
      (x) => x === err,
    );
    assert.equal(calls, 1, err.message);
  }
});
