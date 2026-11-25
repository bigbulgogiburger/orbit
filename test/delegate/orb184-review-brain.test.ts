// ORB-184 - 에이전트에 고른 리뷰 두뇌가 위임까지 이어지는가: 고르면 run 에 리뷰 id 가 남고 머지 게이트 이유에 NO_REVIEW 가 없다, 안 고르면 지금처럼 NO_REVIEW 로 막힌다.
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { delegate } from "../../src/delegate/index.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { mergeGate } from "../../src/merge/gate.ts";
import { getAgent, updateAgent } from "../../src/org/agents.ts";
import { claudeOut, writeStructuredAgent } from "../runner/helpers.ts";
import { cleanup, runOf, stubAdmissions, world } from "./helpers.ts";

stubAdmissions();
after(cleanup);

const human = (workItemId: string) => ({ workItemId, actor: "person:test", trigger: "human" as const });

async function delegated(w: ReturnType<typeof world>) {
  const r = await delegate(w.app, human(w.work.id));
  assert.equal(r.status, "succeeded", `${r.outcome} ${r.hold ?? ""}`);
  const run = runOf(w.app, r.runId);
  const gate = await mergeGate(w.app, { projectId: w.project.id, path: w.dir, head: String(run.refs.commit), base: w.base, targetRef: "refs/heads/main" });
  return { run, gate };
}

test("ORB-184 에이전트에 리뷰 모델을 고르면 위임 run 에 리뷰 id 가 남고 머지 게이트에 NO_REVIEW 가 없다", async () => {
  const w = world({ reviewBrain: null, reviewProfile: (home) => writeStructuredAgent(home, "claude-json", claudeOut({ result: '{"findings":[]}' })) });
  const saved = updateAgent(w.app, w.agent.id, getAgent(w.app, w.agent.id).version, { reviewBrain: "fake" }, `person:${w.owner.id}`);
  assert.equal(saved.reviewBrain, "fake");
  const { run, gate } = await delegated(w);
  assert.equal((run.refs.reviewIds as string[] | undefined)?.length, 1, "고른 리뷰 모델이 돌지 않았다");
  assert.equal(gate.reasons.includes("NO_REVIEW"), false, gate.reasons.join(","));
});

test("ORB-184 안 고르면 AI 리뷰 없이 돌고 머지 게이트는 NO_REVIEW 로 막는다 - 자동 기본값 없음", async () => {
  const w = world({ reviewBrain: null });
  const { run, gate } = await delegated(w);
  assert.equal(run.refs.reviewIds, undefined, "고르지 않았는데 리뷰가 돌았다");
  assert.equal(gate.verdict, "HOLD");
  assert.ok(gate.reasons.includes("NO_REVIEW"), gate.reasons.join(","));
});

test("ORB-184 reject: 없는 리뷰 프로필 이름은 저장되지 않는다 - 에이전트가 그대로다", () => {
  const w = world({ reviewBrain: null });
  const before = getAgent(w.app, w.agent.id);
  assert.throws(() => updateAgent(w.app, w.agent.id, before.version, { reviewBrain: "no-such-profile" }, "test"), (e) => e instanceof OrbitError && e.code === "BAD_INPUT");
  assert.deepEqual([getAgent(w.app, w.agent.id).reviewBrain, getAgent(w.app, w.agent.id).version], [null, before.version]);
});
