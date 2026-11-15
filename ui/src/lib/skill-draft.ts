// 스킬 만들기 대화의 표지·문구(ORB-264) — 순수 함수.

export type ChatRow = { role: string; text: string; rejected?: boolean; stopped?: boolean };
export type TurnReply = { status: string; reason?: string };

/** ORB-264 전에는 멈춘 턴도 이 글로 '답 거절' 이 됐다 — 옛 줄도 멈춤으로 읽는다. */
const OLD_STOP = "사람 또는 데몬이 중단했다";
export function chatTag(m: ChatRow): string {
  if (m.stopped || (m.rejected && m.text === OLD_STOP)) return " · 멈춤";
  return m.rejected ? " · 답 거절" : "";
}
export function chatText(m: ChatRow): string {
  return m.rejected && m.text === OLD_STOP ? "멈췄어요" : m.text;
}

/** 보내기 뒤 알림 — 멈춘 턴은 경고가 아니고 보낸 글은 입력 칸에 남는다. */
export function turnToast(r: TurnReply): string | { text: string; tone: "info" | "warn" } {
  if (r.status === "done") return "답을 받았어요";
  if (r.status === "cancelled") return { text: "멈췄어요 — 보낸 글은 입력 칸에 남겨 뒀어요", tone: "info" };
  return { text: r.reason ?? "답을 받지 못했어요", tone: "warn" };
}
/** 보낸 글을 비울지 — 멈춘 턴이면 다시 보낼 수 있게 남긴다. */
export const keepMessage = (r: TurnReply): boolean => r.status === "cancelled";

/** '만드는 중' 목록 줄 이름 — 서버가 준 스킬 이름·첫 말, 없으면 아직 말하지 않은 대화. */
export function draftLabel(d: { title?: string | null }): string {
  return d.title?.trim() ? d.title : "아직 말하지 않은 대화";
}

/** 질문 카드에 답한 뒤에도 질문과 고른 답을 기록에 남긴다 — 고른 답은 바로 다음 사람 말. */
export function answeredLabel(chat: readonly ChatRow[], i: number): string | null {
  const next = chat[i + 1];
  return next?.role === "human" ? next.text : null;
}

export const CLOSE_DRAFT = {
  title: "만들기 대화를 닫을까요?",
  body: "닫으면 이 대화로 더 보내거나 시험·제안할 수 없고, 다시 열 수 없어요. 지금까지 대화와 초안 기록은 남아요.",
  label: "닫기",
};
export function busyNote(busy: string | null): string | null {
  if (busy === null) return null;
  return `${busy === "build" ? "대화 중" : "시험 중"}이라 닫을 수 없어요 — 끝나거나 멈춘 뒤 닫아 주세요`;
}
