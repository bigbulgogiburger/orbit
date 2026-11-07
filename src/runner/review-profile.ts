// 카드·머지 게이트가 이 변경의 리뷰와 지금 설정으로 같은 프로필을 고른다.
import { freshnessOf, sameRepo } from "../contract/freshness.ts";
import type { AiReview, Current } from "../contract/types.ts";
import type { AgentProfile, Agents } from "./agents.ts";
import { instructionsFingerprint } from "./review-parse.ts";
import { newestFirst } from "./review-status.ts";

export type ReviewProfileChoice = { profile: AgentProfile | undefined; name: string; how: "named" | "matched" | "default" };

function matchedProfileName(agents: Agents, changeReviews: readonly AiReview[]): string | undefined {
  const names = new Map<string, string[]>();
  for (const [name, profile] of agents.byName) {
    const fingerprint = instructionsFingerprint(profile);
    names.set(fingerprint, [...(names.get(fingerprint) ?? []), name]);
  }
  const ordered = [...changeReviews].sort(newestFirst);
  // 나중의 실패·미실행이 앞선 성공 프로필을 가리지 않는다(reviewStatusOf 와 같은 원칙).
  for (const r of [...ordered.filter((r) => r.status === "succeeded"), ...ordered.filter((r) => r.status !== "succeeded")]) {
    const matching = names.get(r.subject.instructionsFingerprint);
    if (matching?.length === 1) return matching[0];
  }
  return undefined;
}

/** 이름이 있으면 그것만, 없으면 이 변경의 리뷰와 지금 지문이 맞는 프로필, 없으면 기본. */
export function chooseReviewProfile(agents: Agents, name: string | undefined, changeReviews: readonly AiReview[]): ReviewProfileChoice {
  const matched = name === undefined ? matchedProfileName(agents, changeReviews) : undefined; // GUARD:orb149-pick
  const chosen = name ?? matched ?? agents.defaultName; // GUARD:orb149-named
  return { profile: agents.byName.get(chosen), name: chosen, how: name !== undefined ? "named" : matched !== undefined ? "matched" : "default" };
}

/** reviews 에 사람의 처리를 먼저 겹친다. 다른 설정 프로필의 최신 리뷰에 열린 필수 지적도 숨기지 않는다. */
export function otherProfileOpenFindings(agents: Agents, chosenName: string, changeReviews: readonly AiReview[], current: Current):
  { profile: string; reviewId: string; findingId: string; text: string }[] {
  const open: ReturnType<typeof otherProfileOpenFindings> = [];
  const seen = new Set<string>();
  for (const [name, profile] of agents.byName) {
    if (name === chosenName) continue;
    const cur = { ...current, instructionsFingerprint: instructionsFingerprint(profile) };
    for (const r of [...changeReviews].sort(newestFirst)) {
      if (!sameRepo(r.subject.repo, cur.repo) || !freshnessOf(r, cur).fresh) continue;
      for (const f of r.findings) {
        const key = `${r.id}\u0000${f.id}`;
        if (!f.required || f.resolution !== null || seen.has(key)) continue;
        seen.add(key);
        open.push({ profile: name, reviewId: r.id, findingId: f.id, text: f.text });
      }
    }
  }
  return open;
}
