// 창구 화면 글(ORB-329) — React 없는 순수 함수, 시험이 직접 부른다.

/** 모름(ambiguous) 표지가 이미 '다시 안 보냄'이라 서버 글 끝 '(다시 보내지 않아요)'는 떼고 보인다(ORB-329 9). 원문은 풍선(title)에. */
export function deliveryDetail(status: string, detail: string): string {
  return status === "ambiguous" ? detail.replace(/\s*\(다시 보내지 않아요\)\s*$/, "") : detail; // GUARD:orb329-ambiguous-once
}

/** 같은 이름 거절은 이름 칸 아래 빨간 한 줄로(ORB-329 16) — 그 밖의 거절은 null(지금처럼 알림). */
export function channelNameTaken(err: unknown): { field: string; text: string } | null {
  const msg = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  return /같은 이름의 (?:창구가|알림 채널이) 있어요/.test(msg) ? { field: "name", text: "같은 이름의 알림 채널이 이미 있어요 - 다른 이름을 써 주세요." } : null;
}
