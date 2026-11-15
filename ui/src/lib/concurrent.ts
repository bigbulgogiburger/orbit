// 같은 것을 두 탭(또는 두 사람)이 볼 때(ORB-256) — React 없는 순수 함수, 시험이 직접 부른다.
// 1) 버전 충돌(409)에는 늘 「새로 읽기」 2) 다른 곳에서 먼저 답한 승인 카드는 말없이 닫히지 않게 알림 3) 고르던 배포 대상이 꺼지면 한 줄.
import { josa } from "./plain.ts";

export const RELOAD_LABEL = "새로 읽기";

/** 서버가 지금 상태와 부딪힌다고 거절했는가(409·CONFLICT) — 그 알림에는 「새로 읽기」를 붙인다. */
export function isConflictError(e: unknown): boolean {
  if (e === null || typeof e !== "object") return false;
  const x = e as { status?: unknown; code?: unknown };
  return x.status === 409 || x.code === "CONFLICT";
}

/** 편집 칸 충돌 띠 — 무엇을 누르면 어떻게 되는지까지. */
export const CONFLICT_NOTICE = "다른 곳에서 바뀌었어요 — 「새로 읽기」를 누르면 새 값을 받아요(지금 고친 것은 사라져요).";

/** 열려 있던 같은 카드·같은 판이 답으로 닫혔는가(만료·대체는 답이 아니다). */
export type ApprovalMark = { id: string; version: number; status: string };
export function answeredNow(prev: ApprovalMark | null, now: ApprovalMark): boolean {
  return prev !== null && prev.id === now.id && prev.version === now.version && prev.status === "open" && (now.status === "answered" || now.status === "applied");
}

/**
 * 다른 곳(다른 탭·사람)에서 먼저 답했음을 알릴지 — 작은 상태 기계(Codex r1~r3).
 * 내 답이 가는 중(sending — 보낸 카드·판)에 그 카드가 '답으로 닫힘'을 보면 내 답인지 아직 모르니 붙들어 두고(held), 내 요청이 실패하면 그때 알린다.
 * 내 요청이 성공하면 그 닫힘은 내 답이었다 — 알리지 않고, 뒤이어 다시 읽은 닫힘도 내 답으로 본다. 다른 카드로 옮겨 갔으면 그 카드는 건드리지 않는다.
 */
export type AnswerWatch = { last: ApprovalMark | null; sending: ApprovalMark | null; held: boolean };
export const WATCH0: AnswerWatch = { last: null, sending: null, held: false };
const same = (a: ApprovalMark | null, b: ApprovalMark | null): boolean => a !== null && b !== null && a.id === b.id && a.version === b.version;
export function watchMark(s: AnswerWatch, mark: ApprovalMark): { state: AnswerWatch; notify: boolean } {
  const closed = answeredNow(s.last, mark);
  if (closed && same(s.sending, mark)) return { state: { ...s, last: mark, held: true }, notify: false };
  return { state: { ...s, last: mark }, notify: closed };
}
export function watchSent(s: AnswerWatch, card: ApprovalMark): AnswerWatch {
  return { ...s, sending: card, held: false };
}
export function watchDone(s: AnswerWatch, ok: boolean): { state: AnswerWatch; notify: boolean } {
  const last = ok && same(s.sending, s.last) && s.last?.status === "open" ? { ...s.last, status: "answered" } : s.last;
  return { state: { ...s, last, sending: null, held: false }, notify: !ok && s.held };
}

export const ANSWERED_ELSEWHERE = "다른 곳에서 먼저 답했어요 — 카드를 새로 읽었어요";

/**
 * 고르던 배포 대상이 다시 읽은 목록에서 쓸 수 없게 됐으면(꺼짐·보관·지우는 중) 그 이름. 아니면 null.
 * 사람이 고른 것(selected)이 없으면 화면이 마지막으로 보여 준 대상(lastShown — 기본 대상 등)으로 본다(Codex r1):
 * 그 대상이 사라졌을 때 다른 대상으로 말없이 바꾸지 않게.
 */
export function lostTargetName(all: readonly { id: string; name: string }[], usable: readonly { id: string }[], selected: string | null, lastShown: string | null = null): string | null {
  const id = selected !== null && selected !== "" ? selected : lastShown;
  if (id === null || id === "" || usable.some((t) => t.id === id)) return null;
  return all.find((t) => t.id === id)?.name ?? "고르던 대상";
}
export const lostTargetText = (name: string): string => `고르던 배포 대상 '${name}'${josa(name, "을", "를")} 지금은 쓸 수 없어요(다른 곳에서 꺼졌거나 다시 확인이 필요해요) — 다른 대상을 고르거나 설정에서 확인해 주세요.`;
