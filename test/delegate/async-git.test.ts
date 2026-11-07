// 위임 실행 경로의 비동기 git(#55) — 후보 작업공간 꺼내기·담기·커밋·ref·지우기와 그 뒤 검사·리뷰·카드 발급이 무거운 git 을 동기로 부르지 않는다.
// 카드 발급의 증거 읽기(맥락·화면 — patch-id·diff)는 일꾼 스레드에서 한다(issueGitCardOff). 효력(답 접수·적용)은 그때 이 스레드에서 화면을 새로 만들어 대조한다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { delegate } from "../../src/delegate/index.ts";
import { gitSpawns } from "../../src/runner/git.ts";
import { claudeOut, writeStructuredAgent } from "../runner/helpers.ts";
import { cleanup, leftoverWorktrees, runOf, stubAdmissions, world } from "./helpers.ts";

stubAdmissions();
after(cleanup);

const HEAVY = new Set(["worktree", "status", "diff", "patch-id", "add", "commit", "update-ref"]);

test("위임 실행 경로는 작업공간·담기·커밋·ref·검사의 무거운 git 을 동기로 부르지 않는다 — 후보·영수증·리뷰·카드는 그대로", async () => {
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
  assert.deepEqual(leftoverWorktrees(w), [], "작업공간이 남았다");
});
