// 같은 것을 두 탭(또는 두 사람)이 볼 때(ORB-256) — React 없는 순수 함수, 시험이 직접 부른다.
// 1) 버전 충돌(409)에만 「새로 읽기」 — HOLD·업무 거절 409 는 사유 코드의 다음 길(ORB-292) 2) 다른 곳에서 먼저 답한 승인 카드는 말없이 닫히지 않게 알림 3) 고르던 배포 대상이 꺼지면 한 줄.
import { josa, nextSteps } from "./plain.ts";

export const RELOAD_LABEL = "새로 읽기";

/** 서버가 지금 상태와 부딪힌다고 거절했는가(409·CONFLICT) — 그 알림에는 「새로 읽기」를 붙인다. */
export function isConflictError(e: unknown): boolean {
  if (e === null || typeof e !== "object") return false;
  const x = e as { status?: unknown; code?: unknown };
  return x.status === 409 || x.code === "CONFLICT";
}

/** 버전 충돌을 알리는 거절 코드(서버 "<코드>: <이유>" 의 코드 또는 화면이 다시 던진 오류의 code). */
const STALE_CODES: ReadonlySet<string> = new Set(["GATE_CHANGED", "STALE_CARD", "VIEW_CHANGED"]);
/** 서버의 버전 충돌 글 꼴 — '다른 곳에서 먼저 고쳤어요', '그 사이 … 바뀌었어요 — 새로 읽고 다시 하세요' 등. */
const STALE_TEXT = /바뀌었|먼저 고쳤|먼저 답했|새로 읽|새로 고쳐|새로 보고/;

/**
 * 다른 곳에서 먼저 바뀌어 거절됐는가(ORB-292) — 이때만 「새로 읽기」가 맞는 길이다.
 * 판정 보류(HOLD — 예산 미설정·ESTOP 등)는 다시 읽어도 그대로라 아니다. 업무 거절(쓰는 곳이 있어 못 지움 등)도 아니다.
 */
export function isStaleConflict(e: unknown): boolean {
  if (!isConflictError(e)) return false;
  const x = e as { code?: unknown; hint?: unknown; detail?: unknown; raw?: unknown; message?: unknown };
  if (x.code === "HOLD") return false; // GUARD:orb292-stale-only
  if (expiredKind(e) !== null) return false; // 적용 직전 확인에 걸려 만료된 카드 — 다시 읽어도 만료 그대로(ORB-317 K-53)
  if ((typeof x.code === "string" && STALE_CODES.has(x.code)) || (typeof x.hint === "string" && STALE_CODES.has(x.hint))) return true;
  if (x.detail !== null && typeof x.detail === "object" && "version" in x.detail) return true;
  const raw = typeof x.raw === "string" && x.raw !== "" ? x.raw : typeof x.message === "string" ? x.message : "";
  return STALE_TEXT.test(raw);
}

/** 거절 알림의 버튼 — 버전 충돌이면 「새로 읽기」, 막힘 코드면 그 화면, 다른 프로젝트를 가리키면 그 프로젝트. 없으면 null. */
export type ErrorNext = { kind: "reload" } | { kind: "go"; label: string; href: string };

/** 적용 직전 확인에 걸려 서버가 카드를 만료했는가 — 그 카드 종류(서버 detail.expired·kind). 아니면 null. */
function expiredKind(e: unknown): string | null {
  const d = e !== null && typeof e === "object" ? (e as { detail?: unknown }).detail : null;
  if (d === null || typeof d !== "object" || (d as { expired?: unknown }).expired !== true) return null;
  const k = (d as { kind?: unknown }).kind;
  return typeof k === "string" ? k : "";
}
/** 만료된 카드 종류의 다음 길 — 스킬 켜기 카드는 스킬 화면에서 다시 제안(카드 끝 줄 endedCardView 와 같은 길). */
export const SKILL_AGAIN = { label: "스킬 화면에서 다시 제안", href: "#/skills" } as const;

export function errorNext(e: unknown): ErrorNext | null {
  const expired = expiredKind(e);
  if (expired !== null) return expired === "skill-activate" ? { kind: "go", ...SKILL_AGAIN } : null; // GUARD:orb317-expired-next
  if (isStaleConflict(e)) return { kind: "reload" };
  if (e === null || typeof e !== "object") return null;
  const x = e as { hint?: unknown; detail?: unknown };
  const step = nextSteps(typeof x.hint === "string" ? x.hint : null)[0];
  if (step !== undefined) return { kind: "go", label: step.text, href: step.href };
  const pid = x.detail !== null && typeof x.detail === "object" ? (x.detail as { projectId?: unknown }).projectId : undefined;
  if (isConflictError(e) && typeof pid === "string" && pid !== "") return { kind: "go", label: "그 프로젝트로 가기", href: `#/projects/${encodeURIComponent(pid)}` };
  return null;
}

/** 편집 칸 충돌 띠 — 무엇을 누르면 어떻게 되는지까지. */
export const CONFLICT_NOTICE = "다른 곳에서 바뀌었어요 - 「새로 읽기」를 누르면 새 값을 받아요(지금 고친 것은 사라져요).";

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

export const ANSWERED_ELSEWHERE = "다른 곳에서 먼저 답했어요 - 카드를 새로 읽었어요";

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
export const lostTargetText = (name: string): string => `고르던 배포 대상 '${name}'${josa(name, "을", "를")} 지금은 쓸 수 없어요(다른 곳에서 꺼졌거나 다시 확인이 필요해요) - 다른 대상을 고르거나 설정에서 확인해 주세요.`;

/**
 * 미뤄 둔 배포 거절 알림을 어떻게 할까(ORB-314 Codex d6) — 카드 안 오류 줄이 실제로 그 거절(번호 seq)을 그렸을 때만 버린다.
 * 줄 없음(오류 상자·뼈대·다른 카드) → 띄움 · 같은 번호 → 버림 · 더 옛 번호(새 상태가 아직 안 그려짐) → 다음 커밋까지 기다림 ·
 * 더 새 번호(이 거절은 그려지지 못하고 밀림) → 띄움. 모르면 띄우는 쪽(숨는 것보다 두 번 보이는 게 낫다).
 */
export function pendingFailVerdict(seq: number, lineSeq: number | null): "drop" | "show" | "wait" {
  if (lineSeq === null || !Number.isFinite(lineSeq)) return "show";
  if (lineSeq === seq) return "drop";
  return lineSeq < seq ? "wait" : "show";
}
