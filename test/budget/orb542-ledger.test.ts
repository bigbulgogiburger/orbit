// ORB-542 후보 1 · 2 - 원장(costOf) 단위 규칙.
// 1) 위임이 '모델을 부르지 않음' 표지(refs.brainNotCalled)를 남긴 run 만 쓴 것 없음(none) - 표지 없이 취소 · 사용량 모름이면 지금처럼 모름(회수 run 도 none 이 기본값이라 그것만으로 가르지 않는다).
// 2) 기본 구독 + 리뷰는 위임이 run 금액에 리뷰 몫만 남긴다(delegate.ts) - 원장은 그 금액을 그대로 센다(이 파일은 그 계약을 고정한다).
import assert from "node:assert/strict";
import { test } from "node:test";
import { settleRun } from "../../src/budget/budget.ts";
import { costOfRun } from "../../src/budget/ledger.ts";
import { saveBrain } from "../../src/brains/registry.ts";
import { createAgent } from "../../src/org/agents.ts";
import { createProject } from "../../src/org/projects.ts";
import { type RunStatus, endRun, startRun } from "../../src/org/runs.ts";
import { clock, orgApp } from "../org/helpers.ts";

function world() {
  const c = clock("2026-12-05T09:00:00.000Z");
  const app = orgApp({ now: c.now });
  const p = createProject(app, { name: "원장-프로젝트" }, "test");
  const a = createAgent(app, { name: "lead-542", projectId: p.id }, "test");
  saveBrain(app, { name: "cc-login", kind: "claude-code", permission: "read-only", model: "opus" }, "test");
  saveBrain(app, { name: "cc-key", kind: "claude-code", permission: "read-only", model: "opus", auth: { mode: "vault-key" } }, "test");
  saveBrain(app, { name: "cc-sub-set", kind: "claude-code", permission: "read-only", model: "opus", options: { pricing: "subscription_included" } }, "test");
  const done = (brain: string, o: { status?: Exclude<RunStatus, "running">; outcome?: string; usage?: { in: number; out: number; cacheRead: number; cacheWrite: number } | null; costUsd?: number | null; costStatus?: "estimated" | "reported" | "unpriced" | "none"; refs?: Record<string, unknown> }) => {
    const id = startRun(app, { kind: "delegate", agentId: a.id, projectId: p.id, brain }).id;
    c.advance(10);
    endRun(app, id, {
      status: o.status ?? "succeeded",
      outcome: o.outcome ?? "completed",
      usage: o.usage === undefined ? { in: 10, out: 5, cacheRead: 0, cacheWrite: 0 } : o.usage,
      costUsd: o.costUsd ?? null,
      costStatus: o.costStatus ?? "unpriced",
      refs: o.refs ?? {},
    });
    settleRun(app, id);
    return costOfRun(app, id);
  };
  return { app, done };
}

test("ORB-542 후보 1: '모델을 부르지 않음' 표지가 있는 취소 run 만 쓴 것 없음 - 표지 없는 취소 · 사용량 모름은 모름", () => {
  const w = world();
  const cancelled = { status: "cancelled" as const, outcome: "cancelled", usage: null, costStatus: "none" as const };
  assert.equal(w.done("cc-key", { ...cancelled, refs: { brainNotCalled: true, brainAuth: "vault-key" } })?.status, "none", "모델을 띄우기 전에 멈춘 run 이 가격 모름이다");
  assert.equal(w.done("cc-key", { ...cancelled, refs: { brainAuth: "vault-key" } })?.status, "unpriced", "표지 없는 취소(회수 등)를 쓴 것 없음으로 셌다");
  // 사용량이 있으면 표지가 있어도 쓴 것 없음이 아니다(모델이 돌았다)
  assert.equal(w.done("cc-key", { ...cancelled, usage: { in: 3, out: 1, cacheRead: 0, cacheWrite: 0 }, refs: { brainNotCalled: true, brainAuth: "vault-key" } })?.status, "unpriced");
});

test("ORB-542 후보 2 (원장 계약): 기본 구독 + 리뷰 run 은 run 이 남긴 금액(위임이 리뷰 몫만 남김)대로 추정 · 금액 없으면 가격 모름 · 정해 둔 구독 · 쓴 만큼은 예전 판정", () => {
  const w = world();
  const sub = w.done("cc-login", { costUsd: 0.07, costStatus: "estimated", refs: { brainAuth: "cli-login", reviewSpend: true } });
  assert.deepEqual([sub?.status, sub?.usd], ["estimated", 0.07], "리뷰가 붙은 기본 구독 run 의 금액을 금액 예산에서 뺐다");
  assert.equal(w.done("cc-login", { costUsd: null, costStatus: "unpriced", refs: { brainAuth: "cli-login", reviewSpend: true } })?.status, "unpriced", "리뷰 금액을 모르는데 값을 지어냈다");
  // 옛 줄(ORB-539 r1 시험과 같은 꼴): 합친 금액이 reported 로 남는다
  assert.equal(w.done("cc-login", { costUsd: 0.25, costStatus: "reported", refs: { brainAuth: "cli-login", reviewSpend: true } })?.status, "reported");
  // 쓴 만큼(API 키) 본 실행 금액을 모르면 가격 모름
  const keyed = w.done("cc-key", { costUsd: null, refs: { brainAuth: "vault-key", reviewSpend: true } });
  assert.deepEqual([keyed?.status, keyed?.usd], ["unpriced", null]);
  // 사람이 정해 둔 구독은 그대로 구독
  assert.equal(w.done("cc-sub-set", { costUsd: 0.07, costStatus: "estimated", refs: { reviewSpend: true } })?.status, "subscription");
});

test("ORB-542 후보 2 (Codex r1): 위임이 리뷰 몫만 남긴 run(reviewOnlySpend)은 정산 때 모델 가격 글이 구독으로 바뀌어 있어도 구독으로 빼지 않는다", () => {
  const w = world();
  // 시작 때는 기본 구독(cc-login)이었는데 정산 전에 사람이 '구독' 글을 정해 둔 모델(cc-sub-set)과 같은 상태
  const ev = w.done("cc-sub-set", { costUsd: 0.07, costStatus: "estimated", refs: { brainAuth: "cli-login", reviewSpend: true, reviewOnlySpend: true } });
  assert.deepEqual([ev?.status, ev?.usd], ["estimated", 0.07], "리뷰 금액이 구독으로 분류돼 금액 예산에서 빠졌다");
});
