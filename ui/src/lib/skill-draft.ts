// 스킬 만들기 대화의 표지·문구(ORB-264) - 순수 함수.
import { heldToast, splitCode } from "./plain.ts";

export type ChatRow = { role: string; text: string; rejected?: boolean; stopped?: boolean };
export type TurnReply = { status: string; reason?: string };

/** ORB-264 전에는 멈춘 턴도 이 글로 '답 거절' 이 됐다 - 옛 줄도 멈춤으로 읽는다. */
const OLD_STOP = "사람 또는 데몬이 중단했다";
/**
 * 시작 전 확인(모두 멈춤 · 예산 등)에 막혀 보류된 AI 줄(ORB-537-8) - 서버는 `CODE: 이유` 를 거절 줄(rejected)로 저장한다.
 * 모양 거절 · 완료 못함 글에는 코드 접두가 없어 접두로 가른다(옛 줄도 같이). 막힘이 아니면 null.
 */
export function chatHeld(m: ChatRow): { code: string; text: string } | null {
  if (!m.rejected || m.stopped) return null;
  const { code, text } = splitCode(m.text);
  return code === null ? null : { code, text };
}
export function chatTag(m: ChatRow): string {
  if (m.stopped || (m.rejected && m.text === OLD_STOP)) return " · 멈춤";
  if (chatHeld(m) !== null) return " · 막힘"; // ORB-537-8: 모델이 거절한 것이 아니다
  return m.rejected ? " · 답 거절" : "";
}
export function chatText(m: ChatRow): string {
  if (m.rejected && m.text === OLD_STOP) return "멈췄어요";
  return chatHeld(m)?.text ?? m.text; // ORB-537-8: 'ESTOP:' 같은 코드 접두는 문장에 두지 않는다
}

/** 보내기 뒤 알림 - 멈춘 턴은 경고가 아니고 보낸 글은 입력 칸에 남는다. */
export function turnToast(r: TurnReply): string | { text: string; tone: "info" | "warn" } {
  if (r.status === "done") return "답을 받았어요";
  if (r.status === "cancelled") return { text: "멈췄어요 - 보낸 글은 입력 칸에 남겨 뒀어요", tone: "info" };
  return { text: r.reason ?? "답을 받지 못했어요", tone: "warn" };
}
/** 보낸 글을 비울지 - 멈춘 턴이면 다시 보낼 수 있게 남긴다. */
export const keepMessage = (r: TurnReply): boolean => r.status === "cancelled";

/** '만드는 중' 목록 줄 이름 - 서버가 준 스킬 이름·첫 말, 없으면 아직 말하지 않은 대화. */
export function draftLabel(d: { title?: string | null }): string {
  return d.title?.trim() ? d.title : "아직 말하지 않은 대화";
}

/** 질문 카드에 답한 뒤에도 질문과 고른 답을 기록에 남긴다 - 고른 답은 바로 다음 사람 말. */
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
  return `${busy === "build" ? "대화 중" : "시험 중"}이라 닫을 수 없어요 - 끝나거나 멈춘 뒤 닫아 주세요`;
}

type CellLike = { status: string; reason?: string };
/** 시험 칸이 모두 같은 이유로 막혔으면 그 이유 하나(ORB-314 K-49) - 칸마다 되풀이하지 않고 한 번만 보인다. 하나라도 다르면 null. */
export function sharedHeldReason(cells: readonly CellLike[] | null | undefined): string | null {
  const all = cells ?? [];
  const first = all[0]?.reason;
  if (all.length < 2 || !first || !all.every((c) => c.status === "held" && c.reason === first)) return null;
  return first;
}

/** 「시험 돌리기」 뒤 알림 - 모두 같은 이유로 막혔으면 끝났다고 하지 않고 막힘 한 장(코드는 떼고 다음 길), 아니면 끝남. */
export function testToast(r: { cells?: readonly CellLike[] } | null | undefined): string | ReturnType<typeof heldToast> {
  const shared = sharedHeldReason(r?.cells);
  return shared === null ? "시험이 끝났어요 - 각 칸의 상태와 채점을 확인하세요" : heldToast(shared, "시험을 시작하지 못했어요");
}

/** 시험 전 반복 - 시험 칸과 평가 탭이 같은 말 한 줄(ORB-536-9). '채점 못 함' · 분모 안내는 시험 뒤에만. */
export const NOT_TESTED = "아직 시험하지 않았어요";

/** 지난 시험이 모두 멈춤으로 막혔는데 지금은 풀렸을 때의 말 - 지금 일처럼 '중이에요'라고 하지 않는다(ORB-324). */
export const TEST_ESTOP_LIFTED = "그때 모두 멈춤 중이라 시험을 시작하지 않았어요 - 지금은 풀렸으니 다시 시험할 수 있어요.";
/** 만들기 대화 줄이 모두 멈춤으로 막혔는데 지금은 풀렸을 때의 말(ORB-537-8) - 대화 줄은 시험이 아니라 답 만들기다. */
export const CHAT_ESTOP_LIFTED = "그때 모두 멈춤 중이라 답을 만들지 않았어요 - 지금은 풀렸으니 다시 보낼 수 있어요.";
/** heldReasonView 글을 대화 줄 말로 - 지난 모두 멈춤만 대화 말로 바꾸고 그 밖은 그대로(ORB-537-8). */
export const chatHeldText = (text: string): string => (text === TEST_ESTOP_LIFTED ? CHAT_ESTOP_LIFTED : text);
/**
 * 시험 칸의 막힌 이유 → 보일 글·코드·풀러 가는 길을 보일지. 모두 멈춤으로 막힌 지난 시험인데 지금 풀렸으면(estopNow === false) 지난 일로 말하고 길은 없앤다.
 * 지금 상태를 모르면(옛 서버 - undefined) 예전처럼 저장된 이유 그대로.
 */
export function heldReasonView(reason: string, estopNow: boolean | undefined, canLift = true): { code: string | null; text: string; steps: boolean } {
  const { code, text } = splitCode(reason);
  if (code === "ESTOP" && estopNow === false) return { code, text: TEST_ESTOP_LIFTED, steps: false }; // GUARD:orb324-test-estop-lifted
  // 모두 멈춤은 전체 owner 만 푼다 - 풀 수 없는 사람에겐 '풀기' 길을 보이지 않는다. 길을 보이면 문장 끝 '(하트비트에서 풀 수 있어요)'는 같은 말 두 번이라 뗀다(ORB-324 댓글 2)
  if (code === "ESTOP") return canLift ? { code, text: text.replace(/\s*\(하트비트에서 풀 수 있어요\)/, ""), steps: true } : { code, text, steps: false }; // GUARD:orb324-test-estop-once
  return { code, text, steps: true };
}
