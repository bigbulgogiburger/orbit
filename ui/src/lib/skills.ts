// 스킬 화면의 표지 판정(ORB-263) — 순수 함수. 거절을 적용한 제안이 '제안'·'✓ 적용됨'(초록)으로만 보이지 않게.
import type { ToneName } from "./labels.ts";

type CardLike = { status: string; answer: string | null; options?: readonly { answer: string; label: string }[] | null } | null;
type SkillLike = { status: "proposed" | "active" | "retired"; activatedAt: string | null; card: CardLike };
export type SkillTab = "active" | "proposed" | "retired";
export type SkillStateKey = SkillTab | "rejected";

/** 거절이 적용된 제안인가 — 지금은 꺼짐으로 닫히고(서버 applyDecline), ORB-263 전에 '제안'으로 남은 옛 줄도 같이 본다. */
export const rejectedSkill = (s: SkillLike): boolean =>
  s.card !== null && s.card.status === "applied" && s.card.answer === "reject" && s.activatedAt === null && s.status !== "active";

export const SKILL_STATE: Record<SkillStateKey, { label: string; sym: string; tone: ToneName }> = {
  active: { label: "켜짐", sym: "●", tone: "ok" },
  proposed: { label: "제안", sym: "◆", tone: "info" },
  retired: { label: "꺼짐", sym: "-", tone: "muted" },
  rejected: { label: "거절됨", sym: "✕", tone: "warn" },
};
export const skillStateOf = (s: SkillLike): SkillStateKey => (rejectedSkill(s) ? "rejected" : s.status);
/** 어느 탭에 둘까 — 거절된 제안은 '꺼짐' 탭(제안 탭에 남지 않는다). */
export const skillTabOf = (s: SkillLike): SkillTab => (rejectedSkill(s) ? "retired" : s.status);
export const REJECTED_NOTE = "거절됐어요 - 다시 켜려면 새로 제안해 주세요.";

/** 카드 표지 — 적용된 카드는 답과 함께(✓ 적용됨 · 승인 / ✕ 적용됨 · 거절 / ◇ 적용됨 · 보류). 그 밖의 상태는 null(공통 표지 그대로). */
export function cardBadge(card: CardLike): { sym: string; text: string; tone: ToneName } | null {
  if (card === null || card.status !== "applied") return null;
  // 카드가 선택지 이름을 주면 그 이름으로(ORB-314 재확인 7 — 예산 카드는 '적용됨 · 한도 올리고 재개'), 끝 괄호 덧말은 뗀다.
  const own = card.options?.find((o) => o.answer === card.answer)?.label.replace(/\s*\([^()]*\)$/, "");
  const name = (fallback: string) => `적용됨 · ${own || fallback}`;
  if (card.answer === "approve") return { sym: "✓", text: name("승인"), tone: "ok" };
  if (card.answer === "reject") return { sym: "✕", text: name("거절"), tone: "warn" };
  return { sym: "◇", text: card.answer === "hold" ? name("보류") : own ? name("") : "적용됨", tone: "warn" };
}
