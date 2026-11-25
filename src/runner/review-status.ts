// AI 리뷰들 + 현재 값 → 지금 이 변경의 AI 리뷰 상태. 어느 칸에도 "통과"·"승인"이 없다 - "지적 없음"은 승인이 아니다(계약: AI_NOT_APPROVAL).
import { freshnessOf, sameRepo } from "../contract/freshness.ts";
import type { AiReview, Current, StaleReason } from "../contract/types.ts";

export type ReviewState = "FINDINGS" | "NO_FINDINGS" | "NOT_RUN" | "FAILED" | "STALE";

export type ReviewStatus = {
  state: ReviewState;
  /** 글자 + 괄호(색에 기대지 않는다). */
  label: string;
  reviewId: string | null;
  staleReason: StaleReason | null;
  /** 미실행·실패·중단의 사유. */
  reason: string | null;
  findings: { total: number; requiredOpen: number };
};

export const REVIEW_LABEL: Readonly<Record<ReviewState, string>> = {
  FINDINGS: "[지적]",
  NO_FINDINGS: "[지적 없음 · 승인 아님]",
  NOT_RUN: "[미실행]",
  FAILED: "[실패·중단]",
  STALE: "[오래됨]",
};

const make = (state: ReviewState, extra: Partial<Omit<ReviewStatus, "state" | "label">> = {}): ReviewStatus => ({
  state,
  label: REVIEW_LABEL[state],
  reviewId: null,
  staleReason: null,
  reason: null,
  findings: { total: 0, requiredOpen: 0 },
  ...extra,
});

export const newestFirst = (a: AiReview, b: AiReview): number => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1);

/**
 * 같은 저장소의 리뷰 중 지금 값과 맞는(오래되지 않은) 것만 현재 근거로 쓴다.
 * 맞는 리뷰가 여럿이면 성공한 것 중 가장 늦은 것을 먼저 본다(계약의 aiOk 와 같은 기준) - 나중의 실패가 앞의 유효한 성공을 가리지 않는다.
 * 맞는 것이 없으면 가장 늦은 옛 리뷰를 "오래됨"으로 보이고, 기록이 아예 없으면 미실행이다.
 */
export function reviewStatusOf(reviews: readonly AiReview[], current: Current): ReviewStatus {
  const mine = reviews.filter((r) => sameRepo(r.subject.repo, current.repo)).sort(newestFirst);
  const fresh = mine.filter((r) => freshnessOf(r, current).fresh);
  const pick = fresh.find((r) => r.status === "succeeded") ?? fresh[0];
  if (pick !== undefined) {
    const findings = { total: pick.findings.length, requiredOpen: pick.findings.filter((f) => f.required && f.resolution === null).length };
    switch (pick.status) {
      case "succeeded":
        return make(findings.total > 0 ? "FINDINGS" : "NO_FINDINGS", { reviewId: pick.id, findings });
      case "failed":
      case "aborted":
        return make("FAILED", { reviewId: pick.id, reason: pick.notRunReason });
      case "not-run":
        return make("NOT_RUN", { reviewId: pick.id, reason: pick.notRunReason });
    }
  }
  const old = mine[0];
  if (old !== undefined) {
    const f = freshnessOf(old, current);
    return make("STALE", { reviewId: old.id, staleReason: f.fresh ? null : f.reason });
  }
  return make("NOT_RUN", { reason: "리뷰 기록이 없어요" });
}

export type LiveFinding = AiReview["findings"][number];

/**
 * 머지 게이트·결정 카드·CLI 가 같은 기준으로 보는 상태 - 지금 값과 맞는 리뷰 전부의 지적을 센다(앞선 열린 필수 지적을 나중의 깨끗한 리뷰가 가리지 못한다).
 * reviews 에는 사람의 처리(고쳤음·수용)를 먼저 겹쳐서 넘긴다(withResolutions). 실패·미실행·오래됨은 reviewStatusOf 그대로이고 live 는 비어 있다.
 */
export function liveReviewStatusOf(reviews: readonly AiReview[], current: Current): ReviewStatus & { live: LiveFinding[] } {
  const s = reviewStatusOf(reviews, current);
  if (s.state !== "FINDINGS" && s.state !== "NO_FINDINGS") return { ...s, live: [] };
  const live = reviews
    .filter((r) => sameRepo(r.subject.repo, current.repo) && freshnessOf(r, current).fresh)
    .sort(newestFirst)
    .flatMap((r) => r.findings);
  const state: ReviewState = live.length > 0 ? "FINDINGS" : "NO_FINDINGS";
  return { ...s, state, label: REVIEW_LABEL[state], findings: { total: live.length, requiredOpen: live.filter((f) => f.required && f.resolution === null).length }, live };
}
