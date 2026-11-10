/** 고르지 않았을 때의 기본 프로젝트 — 이전 기본값이 아직 있으면 유지한다(새 프로젝트가 앞에 생겨도 저절로 바뀌지 않게). 순수 함수. */
export function keepDefaultProject(prev: string, ids: readonly string[]): string {
  return ids.includes(prev) ? prev : (ids[0] ?? "");
}
