// 예산 화면의 순수 판단(ORB-268) — React 없는 값·함수라 시험이 직접 import 한다.

/** 원장 줄의 '보류' 표지(S005) — 두뇌를 부르기 전에 멈춘 run. 서버(listCosts)가 run 끝 상태로 estop·blocked 를 정한다. */
export const HELD_LABEL: Record<"estop" | "blocked", string> = { estop: "모두 멈춤으로 보류", blocked: "시작 전에 보류" };

type PolicyKey = { id: string; scope: string; scopeId: string | null; metric: string; window: string };

/**
 * 같은 범위·지표·창의 정책이 이미 있으면 그 id(S015) — 서버도 거절하지만 확인창까지 간 뒤에야 빨간 글이 뜨던 것을 만들기 전에 알린다.
 * 프로젝트·에이전트 범위인데 대상을 아직 안 골랐으면 비교하지 않는다(null).
 */
export function samePolicy(policies: readonly PolicyKey[], d: { scope: string; scopeId: string; metric: string; window: string }): string | null {
  const scopeId = d.scope === "global" ? null : d.scopeId || null;
  if (d.scope !== "global" && scopeId === null) return null;
  return policies.find((p) => p.scope === d.scope && (p.scopeId ?? null) === scopeId && p.metric === d.metric && p.window === d.window)?.id ?? null;
}
