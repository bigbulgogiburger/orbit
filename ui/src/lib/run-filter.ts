// 실행 기록 거르기(ORB-297 S71) - 5분마다 쌓이는 관측 정기 읽기에 묻혀 반나절 지난 실패·보류를 못 찾던 것.
// 기본은 관측 정기 읽기 숨기기. 「더 보기」는 같은 조건의 다음 100건을 읽는다.
/** projectId: 프로젝트 화면의 '실행 기록' 링크에서 온 범위(RV3-B4) - 없으면 전체. */
export type RunFilter = { hideObserveReads: boolean; problemsOnly: boolean; limit: number; projectId?: string };
export const RUN_PAGE = 100;
export const RUN_MAX = 1000;
export const DEFAULT_RUN_FILTER: RunFilter = { hideObserveReads: true, problemsOnly: false, limit: RUN_PAGE };
/**
 * 「문제만」(ORB-436): 실패 · 보류에 더해, 위임은 성공했지만 검사가 실패했거나 통과를 확인하지 못한 후보도 문제다.
 * 서버는 실행 상태로만 거르므로 성공 실행까지 받고 화면이 줄 표지와 같은 규칙(run-text 의 PROBLEM_BADGES)으로 남긴다.
 * 그때 성공한 모니터링 정기 읽기는 문제일 수 없어 서버에서 뺀다(observe-read-succeeded).
 */
export function runsQuery(f: RunFilter, before?: string): string {
  const q = new URLSearchParams({ limit: String(Math.min(f.limit, RUN_MAX)) });
  if (f.problemsOnly) q.set("status", "failed,held,succeeded");
  if (f.hideObserveReads) q.set("hide", "observe-read");
  else if (f.problemsOnly) q.set("hide", "observe-read-succeeded");
  if (f.projectId) q.set("projectId", f.projectId);
  if (before !== undefined) q.set("before", before);
  return "/api/runs?" + q.toString();
}
