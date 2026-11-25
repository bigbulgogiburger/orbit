// 두뇌 자식 프로세스 환경 - 기본 허용 목록(PATH 등) + 프로필이 이름으로 허락한 변수만. 값은 어디에도 기록하지 않는다.
import { childEnv, forwardBlockReason, MODEL_KEY_NAMES, outputMasker, secretValues, subscriptionTokenAllowed } from "../runner/secrets.ts";
import { authOf, brainKey, keyEnvOf } from "./auth.ts";
import type { BrainProfile } from "./types.ts";

export function brainEnv(parent: NodeJS.ProcessEnv, p: BrainProfile): Record<string, string> {
  const env = childEnv(parent);
  delete env.ORBIT_CHECK;
  env.ORBIT_BRAIN = "1";
  for (const name of p.envAllow) {
    if (authOf(p).mode !== "env" && MODEL_KEY_NAMES.has(name.toUpperCase())) continue;
    if (forwardBlockReason(name) !== null && !subscriptionTokenAllowed(name, { kind: p.kind, mode: authOf(p).mode })) continue; // 옛 행도 받는 쪽을 검사한다
    const v = parent[name];
    if (v !== undefined) env[name] = v;
  }
  return env;
}

/** 모델 CLI 본 실행 전용. 금고 키 문맥이 없으면 null - CLI 를 띄우면 안 된다. 보조 자식에는 brainEnv 를 쓴다. */
export function modelEnv(parent: NodeJS.ProcessEnv, p: BrainProfile): Record<string, string> | null {
  const env = brainEnv(parent, p);
  const value = brainKey(p);
  const name = keyEnvOf(p);
  if (authOf(p).mode === "vault-key") {
    if (name === null || value === null) return null;
    env[name] = value;
  }
  return env;
}

/** 로그에 남기기 전에 부모 환경의 비밀 값을 가린다. */
export function maskFor(parent: NodeJS.ProcessEnv): (s: string) => string {
  const values = secretValues(parent);
  return outputMasker(values);
}
