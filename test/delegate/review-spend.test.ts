// 위임 안의 AI 리뷰 사용량(#41) — 위임 run 은 두뇌와 그 안에서 부른 리뷰 에이전트를 함께 한 원장 줄로 센다.
// 막혀야 하는 것(reject:): 리뷰 에이전트 사용량을 모르면(평문 프로파일) 위임 run 사용량도 모름 — 두뇌 몫만 적어 덜 세지 않는다.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { delegate } from "../../src/delegate/index.ts";
import { commonDir } from "../../src/runner/git.ts";
import { storeFor } from "../../src/runner/store.ts";
import { codexOut, writeAgents, writeStructuredAgent } from "../runner/helpers.ts";
import { cleanup, runOf, stubAdmissions, world } from "./helpers.ts";

stubAdmissions();
after(cleanup);

const human = (workItemId: string) => ({ workItemId, actor: "person:test", trigger: "human" as const });

test("codex-jsonl 리뷰 에이전트: 위임 run 사용량 = 두뇌 + 리뷰, 리뷰 금액을 모르니 합계 금액도 모름(unpriced)", async () => {
  const w = world({ reviewBrain: "fake" });
  writeStructuredAgent(w.home, "codex-jsonl", codexOut({ answer: '{"findings":[]}' }));
  const r = await delegate(w.app, human(w.work.id));
  assert.equal(r.status, "succeeded", `${r.outcome} ${r.hold ?? ""}`);
  const run = runOf(w.app, r.runId);
  assert.equal((run.refs.reviewIds as string[]).length, 1);
  assert.deepEqual(run.usage, { in: 120 + 16765, out: 30 + 207, cacheRead: 41088, cacheWrite: 0 });
  assert.equal(run.costUsd, null);
  assert.equal(run.costStatus, "unpriced");
  assert.equal(run.refs.usageComplete, true);
});

test("reject: 평문 리뷰 에이전트(사용량 모름)를 부른 위임 run 은 사용량 모름 — 두뇌 몫(120·30)만 적지 않는다", async () => {
  const w = world({ reviewBrain: "fake" });
  writeAgents(w.home, "clean");
  const r = await delegate(w.app, human(w.work.id));
  assert.equal(r.status, "succeeded", `${r.outcome} ${r.hold ?? ""}`);
  const run = runOf(w.app, r.runId);
  assert.equal((run.refs.reviewIds as string[]).length, 1, "리뷰는 돌았다");
  assert.equal(run.usage, null, "리뷰 에이전트 토큰을 빼고 두뇌 몫만 적었다");
  assert.equal(run.costUsd, null);
  assert.equal(run.costStatus, "unpriced");
  assert.equal(run.refs.usageComplete, false);
});

test("reject: 리뷰 에이전트를 부른 뒤 리뷰 기록이 실패해 위임이 보류돼도 사용량은 모름 — 리뷰 토큰을 빼고 두뇌 몫만 적지 않는다", async () => {
  const w = world({ reviewBrain: "fake" });
  writeStructuredAgent(w.home, "codex-jsonl", codexOut({ answer: '{"findings":[]}' }));
  // 리뷰 서랍 자리에 보통 파일을 둔다 — 에이전트를 부르고 로그까지 쓴 뒤 리뷰 기록(saveReview)에서 던진다.
  const store = storeFor(commonDir(w.dir));
  mkdirSync(store.dir, { recursive: true });
  writeFileSync(store.reviews, "not a folder");
  const r = await delegate(w.app, human(w.work.id));
  assert.equal(r.status, "held", `${r.outcome} ${r.hold ?? ""}`);
  const run = runOf(w.app, r.runId);
  assert.equal(run.outcome, "error", "리뷰가 던져 위임이 보류됐다");
  // 시험 전제: 에이전트는 실제로 불렸고 토큰을 알았다(로그에 남음).
  const logs = readdirSync(store.logs).map((n) => readFileSync(join(store.logs, n), "utf8"));
  assert.ok(logs.some((l) => /답 모양 codex-jsonl · 사용량 토큰 입력 16765/.test(l)), "리뷰 에이전트가 불리지 않았다");
  assert.equal(run.usage, null, "리뷰 에이전트 토큰을 빼고 두뇌 몫(120·30)만 적었다");
  assert.equal(run.costStatus, "unpriced");
  assert.equal(run.refs.usageComplete, false);
});

test("리뷰 에이전트가 없는 위임은 두뇌 사용량 그대로", async () => {
  const w = world({ reviewBrain: null });
  const r = await delegate(w.app, human(w.work.id));
  assert.equal(r.status, "succeeded", `${r.outcome} ${r.hold ?? ""}`);
  const run = runOf(w.app, r.runId);
  assert.deepEqual(run.usage, { in: 120, out: 30, cacheRead: 0, cacheWrite: 0 });
  assert.equal(run.costStatus, "estimated");
});
