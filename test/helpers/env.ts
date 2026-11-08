/** PATH가 없는 PC를 흉내 낸 새 환경. 입력과 나머지 환경 항목은 보존한다. */
export function withoutPath(env: Record<string, string>): Record<string, string>;
export function withoutPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
export function withoutPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const key of Object.keys(out)) if (key.toUpperCase() === "PATH") delete out[key]; // GUARD:without-path-case
  out.PATH = "";
  return out;
}
