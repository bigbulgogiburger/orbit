// 리뷰 run 의 사용량(#41) — 리뷰 에이전트가 구조화 출력(claude-json·codex-jsonl)이면 리뷰 run 의 원장 줄이 usage_known=1 이 되어
// 토큰 예산이 그 창 내내 막히지 않는다. 막혀야 하는 것(reject:): 평문 프로파일의 리뷰는 여전히 사용량 모름(0 이 아님) → 토큰 예산은 BUDGET_UNKNOWN_USAGE.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { createBudget } from "../../src/budget/budget.ts";
import { costOfRun } from "../../src/budget/ledger.ts";
import { REQUIRED_ADMISSIONS, admit, hasAdmission, registerAdmission } from "../../src/core/hooks.ts";
import { addPerson, addRepo } from "../../src/org/projects.ts";
import { getRun } from "../../src/org/runs.ts";
import { reviewAsRun } from "../../src/web/gitcards.ts";
import { CLAUDE_SAMPLE, CODEX_SAMPLE, commit, initRepo, writeAgents, writeStructuredAgent } from "../runner/helpers.ts";
import { cleanup, memApp } from "../web/helpers.ts";

for (const n of new Set(Object.values(REQUIRED_ADMISSIONS).flat())) if (!hasAdmission(n)) registerAdmission(n, () => ({ ok: true }));
after(cleanup);

function world() {
  const { dir, head: base } = initRepo({ "a.txt": "one\n" });
  const head = commit(dir, { "a.txt": "two\n" }, "change");
  const app = memApp();
  addPerson(app, { name: "주인" }, "test");
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  createBudget(app, { scope: "global", metric: "runs", window: "day", unlimited: true }, "test");
  const review = () => reviewAsRun(app, dir, "person:test", { trigger: "human", projectId: project.id, base, head });
  const tokenBudget = () => createBudget(app, { scope: "global", metric: "tokens", window: "day", limit: 1_000_000 }, "test");
  const admitReview = () => admit(app, { kind: "review", trigger: "human", agentId: null, projectId: project.id });
  return { app, dir, project, review, tokenBudget, admitReview };
}

test("claude-json 리뷰: 리뷰 run 에 토큰·추정 금액이 남고 원장 줄은 usage_known=1 — 토큰 예산이 막지 않는다", async () => {
  const w = world();
  writeStructuredAgent(w.app.home, "claude-json", readFileSync(CLAUDE_SAMPLE, "utf8"));
  const r = await w.review();
  assert.equal(r.outcome, "review", r.message ?? "");
  assert.ok(r.runId !== undefined);
  const run = getRun(w.app, r.runId);
  assert.equal(run.kind, "review");
  assert.equal(run.status, "succeeded");
  assert.deepEqual(run.usage, { in: 4, out: 992, cacheRead: 52505, cacheWrite: 31796 }, "두뇌 위임 run 과 같은 칸에 남긴다");
  assert.equal(run.costUsd, 0.28472499999999995);
  assert.equal(run.costStatus, "estimated");
  assert.equal(run.refs.usageComplete, true);
  const ev = costOfRun(w.app, r.runId);
  assert.ok(ev !== null, "리뷰 run 이 원장에 잡혔다");
  assert.equal(ev.usageKnown, true);
  assert.deepEqual([ev.inTok, ev.outTok, ev.cacheRead, ev.cacheWrite], [4, 992, 52505, 31796]);
  assert.equal(ev.status, "estimated");
  assert.equal(ev.usd, 0.28472499999999995);

  w.tokenBudget();
  const adm = w.admitReview();
  assert.equal(adm.ok, true, adm.ok ? "" : `${adm.code}: ${adm.reason}`);
});

test("codex-jsonl 리뷰: 토큰은 알고 금액은 unpriced — 토큰 예산은 통과", async () => {
  const w = world();
  writeStructuredAgent(w.app.home, "codex-jsonl", readFileSync(CODEX_SAMPLE, "utf8"));
  const r = await w.review();
  assert.ok(r.runId !== undefined, r.message ?? "");
  const ev = costOfRun(w.app, r.runId);
  assert.ok(ev !== null);
  assert.equal(ev.usageKnown, true);
  assert.deepEqual([ev.inTok, ev.outTok, ev.cacheRead, ev.cacheWrite], [16765, 207, 41088, 0]);
  assert.equal(ev.status, "unpriced", "금액을 모르면 0 원이 아니라 가격 모름");
  w.tokenBudget();
  assert.equal(w.admitReview().ok, true);
});

test("reject: 평문(text) 리뷰 에이전트는 여전히 사용량 모름 — 원장 usage_known=0, 토큰 예산은 BUDGET_UNKNOWN_USAGE 로 막는다", async () => {
  const w = world();
  writeAgents(w.app.home, "clean");
  const r = await w.review();
  assert.ok(r.runId !== undefined, r.message ?? "");
  const run = getRun(w.app, r.runId);
  assert.equal(run.usage, null);
  assert.equal(run.refs.usageComplete, false);
  const ev = costOfRun(w.app, r.runId);
  assert.ok(ev !== null);
  assert.equal(ev.usageKnown, false, "모르는 사용량을 0 으로 적었다");
  assert.equal(ev.inTok, null);
  w.tokenBudget();
  const adm = w.admitReview();
  assert.equal(adm.ok, false);
  assert.equal(adm.ok ? "" : adm.code, "BUDGET_UNKNOWN_USAGE");
});

test("reject: 구조화 출력이 깨진 리뷰(claude-json 인데 평문)는 failed 이고 사용량 모름 — 지적 없음으로 기록되지 않는다", async () => {
  const w = world();
  writeAgents(w.app.home, "clean", { output: "claude-json" });
  const r = await w.review();
  assert.ok(r.runId !== undefined, r.message ?? "");
  assert.equal(r.state, "FAILED", "읽지 못한 답이 지적 없음이 됐다");
  assert.equal(getRun(w.app, r.runId).outcome, "FAILED");
  assert.equal(costOfRun(w.app, r.runId)?.usageKnown, false);
});

test("에이전트를 부르지 않은 리뷰(not-run)는 지금처럼 '쓴 것 없음'(none) — 사용량 칸을 지어내지 않는다", async () => {
  const w = world();
  writeAgents(w.app.home, "clean", { cli: process.platform === "win32" ? "C:\\nope\\no-such-agent.exe" : "/nope/no-such-agent", output: "codex-jsonl" });
  const r = await w.review();
  assert.ok(r.runId !== undefined, r.message ?? "");
  assert.equal(getRun(w.app, r.runId).status, "held");
  const ev = costOfRun(w.app, r.runId);
  assert.equal(ev?.status, "none");
  assert.equal(ev?.usageKnown, true);
  assert.equal(ev?.inTok, 0);
});
