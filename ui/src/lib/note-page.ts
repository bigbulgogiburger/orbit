// 홈 피드 알림 「더 보기」(ORB-318 T063) — 처음 30건, 누를 때마다 30건씩 더(서버 상한 500, src/notify/notify.ts listNotifications).
// 실행 기록(ORB-297 run-filter)과 같이 limit 을 늘려 다시 읽는다 — 조금 전 알림이 30건 밖으로 밀려 닿을 길이 없던 것.
export const NOTE_PAGE = 30;
export const NOTE_MAX = 500;
export const notesQuery = (limit: number): string => `/api/notifications?limit=${Math.min(limit, NOTE_MAX)}`;
/** 받은 알림이 요청한 만큼 꽉 찼고 상한 전이면 더 있을 수 있다. */
export const canLoadMoreNotes = (got: number, limit: number): boolean => got >= limit && limit < NOTE_MAX;
