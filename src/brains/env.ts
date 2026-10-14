// 두뇌 자식 프로세스 환경 — 기본 허용 목록(PATH 등) + 프로필이 이름으로 허락한 변수만. 값은 어디에도 기록하지 않는다.
import { childEnv, forwardBlockReason, maskSecrets, secretValues } from "../runner/secrets.ts";
import type { BrainProfile } from "./types.ts";

export function brainEnv(parent: NodeJS.ProcessEnv, p: BrainProfile): Record<string, string> {
  const env = childEnv(parent);
  delete env.ORBIT_CHECK;
  env.ORBIT_BRAIN = "1";
  for (const name of p.envAllow) {
    if (forwardBlockReason(name) !== null) continue; // 저장된 프로필이 옛 규칙으로 들어왔어도 호스트·Orbit 토큰은 넘기지 않는다
    const v = parent[name];
    if (v !== undefined) env[name] = v;
  }
  return env;
}

/** 로그에 남기기 전에 부모 환경의 비밀 값을 가린다. */
export function maskFor(parent: NodeJS.ProcessEnv): (s: string) => string {
  const values = secretValues(parent);
  return (s: string) => maskSecrets(s, values);
}
