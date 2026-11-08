import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gitCommand, isGitWrite, scanGitCalls, WRITE_FILES } from "./git-callscan.ts";

test("ORB79-R3 구조: 쓰기 Git 목록은 동기 호출이고 merge-tree는 비동기 읽기다", () => {
  const calls = WRITE_FILES.flatMap(scanGitCalls), writes = calls.filter(isGitWrite);
  assert.ok(writes.length >= 19, "명명된 쓰기 경로를 전부 검사하지 못했다");
  assert.deepEqual(writes.filter(c => c.async || c.awaited), [], "쓰기 Git을 비동기로 실행하거나 쓰기 뒤 await를 두었다");
  assert.ok(calls.some(c => c.async && gitCommand(c) === "merge-tree"), "merge-tree 읽기가 비동기에서 빠졌다");
});

test("ORB79-R3 구조: 후보 브랜치 쓰기부터 run의 commit/tree/branch 기록까지 await가 없다", () => {
  const source = readFileSync("src/delegate/delegate.ts", "utf8");
  const start = source.indexOf("const ref = tryGitSync("), end = source.indexOf("touchRun(app, c.runId, { refs: { commit, tree", start);
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(source.slice(start, end), /\bawait\b/, "후보 ref와 DB 기록 사이에 종료가 끼어들 수 있다");
});
