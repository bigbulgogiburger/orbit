// 값 매기는 방식(ORB-539) - 모델 프로필의 options.pricing 과 로그인 방식으로 지금 적용되는 방식을 정한다.
// 순수 함수다(node 모듈 import 없음) - 원장(src/budget/ledger.ts)과 화면(ui/src/lib/brains.ts)이 같이 쓴다. 로그인 방식은 부르는 쪽이 넘긴다.
export const PRICINGS = ["metered", "subscription_included", "unknown"] as const;
export type Pricing = (typeof PRICINGS)[number];
/** set = 프로필에 정해 둔 글, default = 정해 두지 않아 로그인 방식에서 따라온 값. */
export type PricingSource = "set" | "default";

export const isPricing = (v: unknown): v is Pricing => typeof v === "string" && (PRICINGS as readonly string[]).includes(v);

/** 값 매기기에 쓰는 로그인 방식 - 저장된 방식에 "환경변수로 넘긴 Claude Code 구독 토큰"(env-subscription)을 더 가른다. */
export const PRICING_AUTHS = ["cli-login", "vault-key", "env", "env-subscription"] as const;
export type PricingAuth = (typeof PRICING_AUTHS)[number];
export const isPricingAuth = (v: unknown): v is PricingAuth => typeof v === "string" && (PRICING_AUTHS as readonly string[]).includes(v);

// 구독 토큰과 그것을 이기는 Anthropic API 인증 이름(src/runner/secrets.ts SUBSCRIPTION_TOKEN_NAMES · MODEL_KEY_NAMES 의 일부 - 이 파일은 import 없이 두려고 옮겨 적는다).
const SUBSCRIPTION_ENV = "CLAUDE_CODE_OAUTH_TOKEN";
const ANTHROPIC_API_ENV = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"];

/**
 * 프로필의 값 매기기용 로그인 방식 - 환경변수 방식 Claude Code 가 구독 토큰만 넘기면 구독(env-subscription), API 인증 이름이 하나라도 있으면
 * 그쪽이 쓰이므로 쓴 만큼(env). 그 밖은 저장된 방식 그대로(모르는 방식은 null).
 */
export function pricingAuthOf(kind: string, mode: unknown, envNames: readonly string[]): PricingAuth | null {
  if (mode !== "cli-login" && mode !== "vault-key" && mode !== "env") return null;
  if (mode !== "env" || kind !== "claude-code") return mode;
  const names = envNames.map((n) => n.toUpperCase());
  return names.includes(SUBSCRIPTION_ENV) && !names.some((n) => ANTHROPIC_API_ENV.includes(n)) ? "env-subscription" : "env";
}

/**
 * 정해 둔 글(metered · subscription_included · unknown)이면 그것이 이긴다.
 * 없거나 단가 객체(API 직접)거나 모르는 글이면 로그인 방식에서 따라온다 - 이 PC 로그인 · 환경변수 구독 토큰은 구독, API 키(시크릿 저장소 · 환경변수)는 쓴 만큼, 모르면 모름.
 */
export function pricingFor(optionsPricing: unknown, authMode: string | null): { pricing: Pricing; source: PricingSource } {
  if (isPricing(optionsPricing)) return { pricing: optionsPricing, source: "set" };
  const pricing: Pricing = authMode === "cli-login" || authMode === "env-subscription" ? "subscription_included" : authMode === "vault-key" || authMode === "env" ? "metered" : "unknown";
  return { pricing, source: "default" };
}
