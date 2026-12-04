// ORB-539 D7 모델 화면의 「값 매기는 방식」 - pricingFor(서버·화면 공용 순수 함수)와 brainBody(보낼 본문)를 직접 부른다.
// 기본이면 options.pricing 을 보내지 않고(저장된 글은 지운다), 고르면 모든 로그인 방식 갈래에서 그 글이 살아남고, API 직접의 단가 객체는 덮지 않는다.
// 되돌리면 빨개지는 곳: brainBody 끝의 pricing 갈래를 지우면 '고른 값 유지'·'기본이면 지움' 이, pricingChip 을 지우면 표지 시험이 깨진다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PRICINGS, pricingFor } from "../../src/brains/pricing.ts";
import { PRICINGS as LEDGER_PRICINGS } from "../../src/budget/ledger.ts";
import { parseProfile } from "../../src/brains/registry.ts";
import * as brains from "../../ui/src/lib/brains.ts";
import type { Brain } from "../../ui/src/lib/types.ts";

const brain = (o: Partial<Brain> = {}): Brain => ({ name: "m", kind: "claude-code", label: "m", model: null, permission: "read-only", timeoutSec: 600, auth: { mode: "cli-login" }, envAllow: [], options: {}, ...o });
const draft = (o: Partial<brains.BrainDraft> = {}): brains.BrainDraft => ({
  name: "m", kind: "claude-code", label: "", model: null, permission: "read-only", mode: "cli-login", env: "", keyEnv: "ANTHROPIC_API_KEY", timeout: "", api: "anthropic", baseUrl: "", ...o,
});
const optionsOf = (body: Record<string, unknown>): Record<string, unknown> | undefined => body.options as Record<string, unknown> | undefined;

test("ORB-539 pricingFor: 정해 둔 글이 이기고, 없거나 단가 객체·모르는 글이면 로그인 방식에서 따라온다", () => {
  assert.equal(LEDGER_PRICINGS, PRICINGS, "원장은 pricing.ts 의 목록을 다시 내보낸다");
  assert.deepEqual(pricingFor(undefined, "cli-login"), { pricing: "subscription_included", source: "default" });
  assert.deepEqual(pricingFor(undefined, "vault-key"), { pricing: "metered", source: "default" });
  assert.deepEqual(pricingFor(undefined, "env"), { pricing: "metered", source: "default" });
  assert.deepEqual(pricingFor(undefined, null), { pricing: "unknown", source: "default" });
  assert.deepEqual(pricingFor("metered", "cli-login"), { pricing: "metered", source: "set" });
  assert.deepEqual(pricingFor("unknown", "cli-login"), { pricing: "unknown", source: "set" });
  assert.deepEqual(pricingFor("subscription_included", "vault-key"), { pricing: "subscription_included", source: "set" });
  assert.deepEqual(pricingFor({ inPerM: 3, outPerM: 15 }, "vault-key"), { pricing: "metered", source: "default" }, "단가 객체는 글이 아니다");
  assert.deepEqual(pricingFor("free", "cli-login"), { pricing: "subscription_included", source: "default" }, "모르는 글은 정한 값으로 치지 않는다");
});

test("ORB-539 brainBody: '기본' 이면 pricing 을 보내지 않고, 저장된 글이 있었으면 지운다", () => {
  const fresh = brains.brainBody(null, draft({ pricing: "" }));
  assert.equal("options" in fresh, false, "새 모델 기본에 빈 options 를 보냈다");
  const stored = brain({ options: { pricing: "metered", keep: 1 } });
  const cleared = brains.brainBody(stored, draft({ pricing: "" }));
  assert.deepEqual(optionsOf(cleared), { keep: 1 }, "기본으로 돌렸는데 저장된 글이 남았다");
  assert.deepEqual(stored.options, { pricing: "metered", keep: 1 }, "저장된 프로필 객체를 고쳤다");
  // 칸을 모르는 옛 호출(pricing 없음)은 저장된 값을 건드리지 않는다
  assert.deepEqual(optionsOf(brains.brainBody(stored, draft())), { pricing: "metered", keep: 1 });
});

test("ORB-539 brainBody: 고른 값은 모든 로그인 방식 갈래에서 저장 본문에 살아남는다", () => {
  for (const pick of ["subscription_included", "metered", "unknown"] as const) {
    // claude-code: 새로 만들기(cli-login · vault-key · env)와 고치기(저장된 options 가 있는 갈래)
    for (const mode of ["cli-login", "vault-key", "env"] as const) {
      const body = brains.brainBody(null, draft({ mode, pricing: pick }));
      assert.equal(optionsOf(body)?.pricing, pick, `새 claude-code ${mode} 에서 ${pick} 를 잃었다`);
      assert.equal(parseProfile(body).options.pricing, pick, "서버 검사가 pricing 글을 받지 않는다");
      const stored = brain({ auth: { mode: mode === "env" ? "vault-key" : "env" }, envAllow: ["OTHER_KEY"], options: { keyEnv: "X", other: true } });
      const edited = brains.brainBody(stored, draft({ mode, pricing: pick }));
      assert.equal(optionsOf(edited)?.pricing, pick, `고치기 claude-code ${mode} 에서 ${pick} 를 잃었다`);
      assert.equal(optionsOf(edited)?.other, true, "다른 options 칸을 잃었다");
    }
    // orbit: options 를 다시 짓는 갈래(env 는 keyEnv 를 넣고, 그 밖은 뺀다)
    for (const mode of ["vault-key", "env"] as const) {
      const stored = brain({ kind: "orbit", model: "x", auth: { mode: "vault-key" }, options: { api: "anthropic", baseUrl: "https://api.example.com" } });
      const body = brains.brainBody(stored, draft({ kind: "orbit", model: "x", mode, pricing: pick, baseUrl: "https://api.example.com" }));
      assert.equal(optionsOf(body)?.pricing, pick, `orbit ${mode} 에서 ${pick} 를 잃었다`);
      assert.equal(optionsOf(body)?.baseUrl, "https://api.example.com");
      assert.equal(optionsOf(brains.brainBody(null, draft({ kind: "orbit", model: "x", mode, pricing: pick })))?.pricing, pick);
    }
  }
});

test("ORB-539 brainBody: API 직접의 단가 객체는 어떤 값을 골라도 덮지 않는다 - 칸은 '단가로 계산' 으로 잠긴다", () => {
  const rates = { inPerM: 3, outPerM: 15 };
  const stored = brain({ kind: "orbit", model: "x", auth: { mode: "vault-key" }, options: { api: "anthropic", pricing: rates } });
  assert.equal(brains.pricingRates(stored), true);
  for (const pick of ["", "metered", "subscription_included", "unknown"] as const) {
    for (const mode of ["vault-key", "env"] as const) {
      assert.deepEqual(optionsOf(brains.brainBody(stored, draft({ kind: "orbit", model: "x", mode, pricing: pick })))?.pricing, rates, `${mode}/${pick || "기본"} 이 단가 객체를 덮었다`);
    }
  }
  assert.deepEqual(brains.pricingChip(stored), { sym: "$", text: brains.PRICING_RATES_TEXT, tone: "muted" });
  const dialog = readFileSync(new URL("../../ui/src/components/brain-dialog.tsx", import.meta.url), "utf8");
  assert.match(dialog, /rates \? \(\s*<Input[^>]*PRICING_RATES_TEXT[^>]*readOnly disabled/, "단가 객체인데 칸을 고칠 수 있다");
});

test("ORB-539 화면: 칸의 처음 값 · 목록 표지 · 창이 고른 값을 본문에 싣는다", () => {
  assert.equal(brains.pricingPickOf(brain()), "");
  assert.equal(brains.pricingPickOf(brain({ options: { pricing: "metered" } })), "metered");
  assert.equal(brains.pricingPickOf(brain({ options: { pricing: { inPerM: 1 } } })), "");
  assert.deepEqual(brains.PRICING_OPTIONS.map(([v]) => v), ["", "subscription_included", "metered", "unknown"]);
  assert.match(brains.PRICING_OPTIONS[0]![1], /^기본\(로그인 방식 따라/);

  assert.equal(brains.pricingChip(brain()).text, "구독(기본)", "이 PC 로그인 기본 표지");
  assert.equal(brains.pricingChip(brain({ auth: { mode: "vault-key" } })).text, "쓴 만큼(기본)");
  assert.equal(brains.pricingChip(brain({ auth: { mode: "vault-key" }, options: { pricing: "subscription_included" } })).text, "구독", "정해 둔 값에 '(기본)' 을 붙였다");
  assert.equal(brains.pricingChip(brain({ options: { pricing: "unknown" } })).tone, "warn");
  assert.equal(brains.pricingChip(brain({ auth: undefined })).text, "값 모름(기본)", "로그인 방식을 모르면 모름");
  // 환경변수로 구독 토큰만 넘기면 구독, API 키가 있으면 쓴 만큼(Codex d1)
  assert.equal(brains.pricingChip(brain({ auth: { mode: "env", env: "CLAUDE_CODE_OAUTH_TOKEN" }, envAllow: ["CLAUDE_CODE_OAUTH_TOKEN"] })).text, "구독(기본)");
  assert.equal(brains.pricingChip(brain({ auth: { mode: "env" }, envAllow: ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"] })).text, "쓴 만큼(기본)");

  const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");
  assert.match(ui("components/brain-dialog.tsx"), /brainBody\(stored, \{[^}]*\bpricing \}\)/, "창이 고른 값을 본문에 싣지 않는다");
  assert.match(ui("components/brain-dialog.tsx"), /PRICING_OPTIONS\.map/);
  assert.match(ui("pages/brains.tsx"), /pricingChip\(b\)/, "모델 목록에 값 매기는 방식 표지가 없다");
  for (const p of ["components/brain-dialog.tsx", "pages/brains.tsx", "lib/brains.ts"]) assert.doesNotMatch(ui(p), /—/, `${p} 에 긴 줄표`);
});
