// 위임 실행 경로(#79 R3) - 무거운 읽기는 비동기, 후보 작업공간·담기·커밋·ref 쓰기는 동기다.
// 카드 발급의 증거 읽기(맥락·화면 - patch-id·diff)는 일꾼 스레드에서 한다(issueGitCardOff). 효력(답 접수·적용)은 그때 이 스레드에서 화면을 새로 만들어 대조한다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { delegate } from "../../src/delegate/index.ts";
import { gitSpawns } from "../../src/runner/git.ts";
import { claudeOut, writeStructuredAgent } from "../runner/helpers.ts";
import { cleanup, leftoverWorktrees, runOf, stubAdmissions, world } from "./helpers.ts";

stubAdmissions();
after(cleanup);

const HEAVY = new Set(["status", "diff", "patch-id"]);

test("위임의 무거운 읽기는 비동기, 작업공간·담기·커밋·ref 쓰기는 동기 - 후보·검사 기록·리뷰·카드는 그대로", async () => {
  const w = world({ reviewBrain: "fake", reviewProfile: (home) => writeStructuredAgent(home, "claude-json", claudeOut({ result: '{"findings":[]}' })) });
  const calls: string[][] = [];
  gitSpawns.sync = calls;
  let r;
  try {
    r = await delegate(w.app, { workItemId: w.work.id, actor: "person:test", trigger: "human" });
  } finally {
    gitSpawns.sync = null;
  }
  assert.equal(r.status, "succeeded", `${r.outcome} ${r.hold ?? ""}`);
  const run = runOf(w.app, r.runId);
  assert.match(String(run.refs.commit), /^[0-9a-f]{40}$/);
  assert.equal(run.refs.checkState, "PASS");
  assert.equal((run.refs.reviewIds as string[] | undefined)?.length, 1);
  assert.equal((run.refs.cardIds as string[] | undefined)?.length, 1);
  const heavy = calls.filter((a) => HEAVY.has(a[0] ?? "")).map((a) => a.slice(0, 3).join(" "));
  assert.deepEqual(heavy, [], "위임 실행 경로가 무거운 git 을 동기로 불렀다");
  for (const command of ["add", "commit", "update-ref"]) assert.ok(calls.some(a => a[0] === command), `${command} 쓰기가 동기가 아니다`);
  for (const verb of ["add", "prune"]) assert.ok(calls.some(a => a[0] === "worktree" && a[1] === verb), `worktree ${verb} 쓰기가 동기가 아니다`);
  assert.deepEqual(leftoverWorktrees(w), [], "작업공간이 남았다");
});
