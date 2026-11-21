// 실행 기록 거르기(ORB-297 S71) — 5분마다 쌓이는 관측 정기 읽기에 묻혀 반나절 지난 실패·보류를 못 찾던 것.
// 기본은 관측 정기 읽기 숨기기, 결과는 전체·문제만(실패·보류), 「더 보기」는 한 번에 100건씩 더(서버 상한 1000).
/** projectId: 프로젝트 화면의 '실행 기록' 링크에서 온 범위(RV3-B4) - 없으면 전체. */
export type RunFilter = { hideObserveReads: boolean; problemsOnly: boolean; limit: number; projectId?: string };
export const RUN_PAGE = 100;
export const RUN_MAX = 1000;
export const DEFAULT_RUN_FILTER: RunFilter = { hideObserveReads: true, problemsOnly: false, limit: RUN_PAGE };
export function runsQuery(f: RunFilter): string {
  const q = new URLSearchParams({ limit: String(Math.min(f.limit, RUN_MAX)) });
  if (f.problemsOnly) q.set("status", "failed,held");
  if (f.hideObserveReads) q.set("hide", "observe-read");
  if (f.projectId) q.set("projectId", f.projectId);
  return "/api/runs?" + q.toString();
}
/** 받은 줄이 요청한 만큼 꽉 찼고 상한 전이면 더 있을 수 있다. */
export const canLoadMore = (got: number, f: RunFilter): boolean => got >= f.limit && f.limit < RUN_MAX;
