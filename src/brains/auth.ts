import { AsyncLocalStorage } from "node:async_hooks";
import { MODEL_KEY_NAMES, secretValues } from "../runner/secrets.ts";
import type { BrainAuth, BrainProfile } from "./types.ts";

export function authOf(p: Pick<BrainProfile, "kind" | "envAllow" | "auth">): BrainAuth {
  if (p.auth !== undefined) return p.auth;
  return { mode: p.envAllow.some((n) => MODEL_KEY_NAMES.has(n.toUpperCase())) ? "env" : p.kind === "claude-code" || p.kind === "codex" ? "cli-login" : "env" };
}
export function keyEnvOf(p: Pick<BrainProfile, "kind" | "options">): string | null {
  return p.kind === "claude-code" ? "ANTHROPIC_API_KEY" : p.kind === "codex" ? "CODEX_API_KEY" : p.kind === "orbit" ? p.options.api === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY" : null;
}
/** 키를 넣을 때 고른 받는 곳. 모델·표시·실행용 도구 제한은 목적지를 바꾸지 않는다. */
export const keyDestination = (p: BrainProfile): string => JSON.stringify([p.kind, authOf(p).mode, keyEnvOf(p), p.cli, p.location, p.kind === "orbit" ? p.options.api ?? "anthropic" : null, p.kind === "orbit" ? p.options.baseUrl ?? null : null]);
// 부모 환경에 값을 섞지 않고 그 프로필의 본 실행에만 묶는다.
const keys = new AsyncLocalStorage<{ profile: BrainProfile; value: string }>();
export const withBrainKey = <T>(profile: BrainProfile, value: string, fn: () => T): T => keys.run({ profile, value }, fn);
export function brainKey(p: BrainProfile): string | null {
  const k = keys.getStore();
  return k?.profile === p ? k.value : null;
}
export const brainSecretValues = (env: NodeJS.ProcessEnv, p: BrainProfile): string[] => {
  const value = brainKey(p);
  return [...secretValues(env), ...(value === null ? [] : [value])];
};
export const MODEL_SUGGESTIONS = {
  "claude-code": ["claude-fable-5-2", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"], codex: [], orbit: [], fake: [],
} as const;
