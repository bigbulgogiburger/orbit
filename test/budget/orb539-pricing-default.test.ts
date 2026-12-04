// ORB-539 값 매기는 방식의 기본 - 정해 두지 않은 모델은 이 PC 로그인이면 구독, API 키면 쓴 만큼으로 원장에 남는다.
// 정해 둔 글이 이기고, API 직접의 단가 객체는 그대로 두며, 읽을 때 정하므로 저장된 프로필·옛 원장 줄은 고치지 않는다.
// 되돌리면 빨개지는 곳: ledger.ts pricingOf 를 옛 "글이 아니면 unknown" 으로 되돌리면 cli-login → subscription, 키 → metered 기대가 깨진다.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settleRun } from "../../src/budget/budget.ts";
import { costOfRun, pricingOf, usageSum, windowRange } from "../../src/budget/ledger.ts";
import { getBrain, saveBrain } from "../../src/brains/registry.ts";
import { brainRunInfo } from "../../src/brains/types.ts";
import { createAgent } from "../../src/org/agents.ts";
import { createProject } from "../../src/org/projects.ts";
import { endRun, startRun } from "../../src/org/runs.ts";
import { clock, orgApp } from "../org/helpers.ts";

function world() {
  const c = clock("2026-12-05T09:00:00.000Z");
  const app = orgApp({ now: c.now });
  const p = createProject(app, { name: "값-프로젝트" }, "test");
  const a = createAgent(app, { name: "lead-price", projectId: p.id }, "test");
  /** 그 모델로 끝난 위임 run 하나 - 원장 줄까지 남긴다. */
  const finish = (brain: string, costUsd: number | null, costStatus: "estimated" | "reported" | "unpriced" = costUsd === null ? "unpriced" : "estimated") => {
    const id = startRun(app, { kind: "delegate", agentId: a.id, projectId: p.id, brain }).id;
    c.advance(30);
    endRun(app, id, { status: "succeeded", outcome: "completed", usage: { in: 10, out: 5, cacheRead: 0, cacheWrite: 0 }, costUsd, costStatus });
    settleRun(app, id);
    return id;
  };
  return { c, app, finish };
}

test("ORB-539 D6: 값을 정하지 않은 claude-code(이 PC 로그인) run 은 구독, 같은 모델을 API 키로 쓰면 구독이 아니다", () => {
  const w = world();
  saveBrain(w.app, { name: "cc-login", kind: "claude-code", permission: "read-only", model: "opus" }, "test");
  saveBrain(w.app, { name: "cc-key", kind: "claude-code", permission: "read-only", model: "opus", auth: { mode: "vault-key" } }, "test");
  saveBrain(w.app, { name: "codex-login", kind: "codex", permission: "read-only" }, "test");

  assert.equal(pricingOf(w.app, "cc-login").pricing, "subscription_included", "이 PC 로그인인데 기본이 구독이 아니다");
  assert.equal(pricingOf(w.app, "codex-login").pricing, "subscription_included");
  assert.equal(pricingOf(w.app, "cc-key").pricing, "metered", "API 키 방식인데 기본이 쓴 만큼이 아니다");
  assert.equal(pricingOf(w.app, "없는-모델").pricing, "unknown", "지워진 모델은 모름");

  const sub = costOfRun(w.app, w.finish("cc-login", 0.3));
  assert.equal(sub?.status, "subscription", "이 PC 로그인 run 이 구독으로 남지 않았다");
  assert.equal(costOfRun(w.app, w.finish("codex-login", null))?.status, "subscription", "금액이 없어도 구독은 가격 모름이 아니다");

  const keyed = costOfRun(w.app, w.finish("cc-key", 0.2));
  assert.equal(keyed?.status, "estimated", "API 키 run 이 구독으로 빠졌다");
  assert.equal(costOfRun(w.app, w.finish("cc-key", 0.1, "reported"))?.status, "reported");
  assert.equal(costOfRun(w.app, w.finish("cc-key", null))?.status, "unpriced", "금액 없는 API 키 run 은 가격 모름");

  // 구독 줄은 금액 합계에 들지 않고 따로 센다
  const m = windowRange("month", w.c.now());
  const sum = usageSum(w.app, { scope: "global", scopeId: null }, m.start, m.end);
  assert.equal(sum.subscription, 2);
  assert.equal(Math.round(sum.usd * 1000) / 1000, 0.3, "구독 금액(0.3)이 금액 합계에 섞였다 - API 키 0.2 + 0.1 만");
  assert.equal(sum.unpriced, 1);
});

test("ORB-539 D6: 정해 둔 글이 로그인 방식을 이긴다 - cli-login 에 metered, API 키에 subscription_included", () => {
  const w = world();
  saveBrain(w.app, { name: "cc-metered", kind: "claude-code", permission: "read-only", options: { pricing: "metered" } }, "test");
  saveBrain(w.app, { name: "cc-unknown", kind: "claude-code", permission: "read-only", options: { pricing: "unknown" } }, "test");
  saveBrain(w.app, { name: "key-sub", kind: "claude-code", permission: "read-only", auth: { mode: "vault-key" }, options: { pricing: "subscription_included" } }, "test");
  saveBrain(w.app, { name: "cc-plain", kind: "claude-code", permission: "read-only" }, "test");
  assert.equal(costOfRun(w.app, w.finish("cc-plain", 0.2))?.status, "subscription", "같은 로그인 방식인데 값을 정하지 않은 모델이 구독이 아니다");
  assert.equal(pricingOf(w.app, "cc-metered").pricing, "metered");
  assert.equal(costOfRun(w.app, w.finish("cc-metered", 0.2))?.status, "estimated", "정해 둔 metered 를 로그인 방식 기본(구독)이 덮었다");
  assert.equal(costOfRun(w.app, w.finish("cc-unknown", null))?.status, "unpriced", "정해 둔 unknown 을 구독으로 덮었다");
  assert.equal(costOfRun(w.app, w.finish("key-sub", 0.2))?.status, "subscription");
});

test("ORB-539 D6: API 직접의 단가 객체는 그대로 - 저장된 프로필을 고치지 않고 금액을 추정 그대로 남긴다", () => {
  const w = world();
  const rates = { inPerM: 3, outPerM: 15 };
  saveBrain(w.app, { name: "api-rates", kind: "orbit", model: "m-1", permission: "read-only", auth: { mode: "vault-key" }, options: { api: "anthropic", pricing: rates } }, "test");
  assert.equal(pricingOf(w.app, "api-rates").pricing, "metered", "단가 객체 + API 키의 기본이 쓴 만큼이 아니다");
  const ev = costOfRun(w.app, w.finish("api-rates", 0.05));
  assert.equal(ev?.status, "estimated", "단가로 낸 금액이 추정으로 남지 않았다");
  assert.equal(ev?.usd, 0.05);
  assert.deepEqual(getBrain(w.app, "api-rates").options.pricing, rates, "단가 객체가 바뀌었다");
});

test("ORB-539 D6: 읽을 때 정한다 - 정해 둔 값을 지우면 새 run 부터 기본이 먹고, 옛 원장 줄은 그대로", () => {
  const w = world();
  saveBrain(w.app, { name: "cc", kind: "claude-code", permission: "read-only", options: { pricing: "metered" } }, "test");
  const old = w.finish("cc", 0.4);
  assert.equal(costOfRun(w.app, old)?.status, "estimated");
  saveBrain(w.app, { name: "cc", kind: "claude-code", permission: "read-only" }, "test");
  assert.equal(getBrain(w.app, "cc").options.pricing, undefined, "기본은 프로필에 글로 적어 두지 않는다");
  assert.equal(costOfRun(w.app, w.finish("cc", 0.4))?.status, "subscription", "기본을 새 run 에 적용하지 않았다");
  assert.equal(costOfRun(w.app, old)?.status, "estimated", "옛 원장 줄이 바뀌었다");
});

test("ORB-539 Codex r1: run 이 남긴 그때의 로그인 방식을 쓰고, 리뷰 비용이 더해진 run 은 기본 구독으로 빼지 않는다", () => {
  const w = world();
  saveBrain(w.app, { name: "cc-login", kind: "claude-code", permission: "read-only", model: "opus" }, "test");
  saveBrain(w.app, { name: "cc-sub-set", kind: "claude-code", permission: "read-only", model: "opus", options: { pricing: "subscription_included" } }, "test");
  const p = w.app.db.prepare("SELECT id FROM projects LIMIT 1").get() as { id: string };
  const a = w.app.db.prepare("SELECT id FROM agents LIMIT 1").get() as { id: string };
  const done = (brain: string, refs: Record<string, unknown>) => {
    const id = startRun(w.app, { kind: "delegate", agentId: a.id, projectId: p.id, brain }).id;
    endRun(w.app, id, { status: "succeeded", outcome: "completed", usage: { in: 10, out: 5, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.25, costStatus: "reported", refs });
    settleRun(w.app, id);
    return costOfRun(w.app, id)?.status;
  };
  // API 키로 시작한 run - 지금 프로필이 이 PC 로그인이어도 그때의 방식(vault-key)으로 센다
  assert.equal(done("cc-login", { brainAuth: "vault-key" }), "reported", "도는 사이 바뀐 프로필 때문에 API 요금이 구독으로 빠졌다");
  assert.equal(done("cc-login", { brainAuth: "cli-login" }), "subscription");
  // 리뷰 비용이 더해진 run 은 기본 구독으로 빼지 않는다(리뷰 모델 요금이 금액 예산에서 빠지지 않게)
  assert.equal(done("cc-login", { brainAuth: "cli-login", reviewSpend: true }), "reported", "리뷰 요금이 구독에 묻혔다");
  // 사람이 정해 둔 구독은 그대로(예전 동작)
  assert.equal(done("cc-sub-set", { reviewSpend: true }), "subscription");
  // 모르는 글은 무시하고 지금 프로필로
  assert.equal(done("cc-login", { brainAuth: "made-up" }), "subscription");
});

test("ORB-539 Codex d1: 환경변수로 구독 토큰만 넘기는 Claude Code 는 구독, API 키가 같이 있으면 쓴 만큼", () => {
  const w = world();
  saveBrain(w.app, { name: "cc-oauth", kind: "claude-code", permission: "read-only", model: "opus", envAllow: ["CLAUDE_CODE_OAUTH_TOKEN"], auth: { mode: "env" } }, "test");
  saveBrain(w.app, { name: "cc-mixed", kind: "claude-code", permission: "read-only", model: "opus", envAllow: ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"], auth: { mode: "env" } }, "test");
  saveBrain(w.app, { name: "cc-envkey", kind: "claude-code", permission: "read-only", model: "opus", envAllow: ["ANTHROPIC_API_KEY"], auth: { mode: "env" } }, "test");
  assert.equal(pricingOf(w.app, "cc-oauth").pricing, "subscription_included", "구독 토큰만 넘기는데 쓴 만큼으로 셌다");
  assert.equal(pricingOf(w.app, "cc-mixed").pricing, "metered", "API 키가 있으면 그쪽이 쓰인다");
  assert.equal(pricingOf(w.app, "cc-envkey").pricing, "metered");
  assert.equal(brainRunInfo(getBrain(w.app, "cc-oauth")).brainAuth, "env-subscription");
});

test("ORB-539 Codex d1: 두뇌 run 은 시작할 때 로그인 방식을 남긴다(되묻기 · 스킬 등 brainRunInfo 를 쓰는 길 모두) - 도는 사이 바꿔도 그때 방식으로", () => {
  const w = world();
  saveBrain(w.app, { name: "cc-swap", kind: "claude-code", permission: "read-only", model: "opus", auth: { mode: "vault-key" } }, "test");
  const p = w.app.db.prepare("SELECT id FROM projects LIMIT 1").get() as { id: string };
  // 되묻기 대화가 run 을 여는 모양 그대로(refs 에 brainRunInfo)
  const id = startRun(w.app, { kind: "manual", projectId: p.id, brain: "cc-swap", refs: { clarify: { id: "clr-x", purpose: "agent", turn: 0 }, ...brainRunInfo(getBrain(w.app, "cc-swap")) } }).id;
  saveBrain(w.app, { name: "cc-swap", kind: "claude-code", permission: "read-only", model: "opus" }, "test"); // 도는 사이 이 PC 로그인으로 바꿈
  endRun(w.app, id, { status: "succeeded", outcome: "completed", usage: { in: 10, out: 5, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.25, costStatus: "reported" });
  settleRun(w.app, id);
  assert.equal(costOfRun(w.app, id)?.status, "reported", "도는 사이 바꾼 로그인 방식 때문에 이미 쓴 API 요금이 구독으로 빠졌다");
});
