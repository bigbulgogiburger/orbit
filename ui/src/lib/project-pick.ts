/** 고르지 않았을 때의 기본 프로젝트 - 이전 기본값이 아직 있으면 유지한다(새 프로젝트가 앞에 생겨도 저절로 바뀌지 않게). 순수 함수. */
export function keepDefaultProject(prev: string, ids: readonly string[]): string {
  return ids.includes(prev) ? prev : (ids[0] ?? "");
}

/**
 * 스킬 제안 범위 칸의 지금 값(ORB-312 6) - 고른 값이 있으면 그것, 없으면 기본 프로젝트, 프로젝트가 없으면 owner 는 '전체'(global).
 * 칸에 보이는 값과 「제안하기」가 보는 값이 늘 같다. 고를 수 있는 것이 없으면 빈 글자(칸은 '고를 수 있는 범위가 없어요'를 보인다).
 */
export function skillScopeValue(target: string, defaultProject: string, isOwner: boolean): string {
  if (target !== "") return target;
  if (defaultProject !== "") return defaultProject;
  return isOwner ? "global" : "";
}
