// 머지 게이트 화면 규칙 — React 없는 순수 함수(test/merge 가 직접 읽는다).
// 1) 병합·사람 검토는 확인창을 여는 순간 본 판정(해시 + head·base·대상)을 얼려 그것으로만 보낸다. 열린 사이 판정이 바뀌면 막는다.
// 2) 병합 버튼은 판정이 통과이고, 합칠 범위를 다 알고, 대상 가지를 체크아웃한 폴더가 더럽지 않을 때만 켠다(서버가 다시 판정한다).

export type MergeGate = {
  verdict: "PASS" | "HOLD";
  reasons: string[];
  blockers: { code: string; message: string }[];
  explain: { code: string; text: string }[];
  notes: string[];
  gateHash: string;
  projectId: string;
  targetRef: string;
  targetOid: string | null;
  head: string | null;
  base: string | null;
  headTree: string | null;
  resultTree: string | null;
  changeId: string | null;
  policy: { source: string; fingerprint: string } | null;
  requiredScopes: string[];
  evidence: {
    check: { state: string; label: string; receiptId: string | null };
    ai: { state: string; label: string; reviewId: string | null; reason: string | null };
    openFindings: { reviewId: string; findingId: string; text: string }[];
    humanReviews: { id: string; verdict: string; reviewer: string; selfReview: boolean; identityVerified: boolean; fresh: boolean; at: string }[];
    /** answer: 가장 늦은 적용된 답(오래됐을 수 있다). effective: 서버가 지금 승인으로 쓰는 적용된 카드 승인이 있는가 — 효력 표시는 이것만 본다. */
    decision: { cardId: string; answer: string | null; effective: boolean };
  } | null;
  checkedOut: { path: string; clean: boolean } | null;
  branches: string[];
  recentMerges: { targetRef: string; oldOid: string; newOid: string; mergedTree: string; at: string }[];
  /** 서버가 찾은 "이 head 를 이 가지에 합친 기록". 없거나 모르면 null. */
  mergedRecord?: MergedRecord | null;
};

export type MergedRecord = { targetRef: string; newOid: string; at: string };

export type MergeResult = { targetRef: string; oldOid: string; newOid: string; mergedTree: string; head: string; base: string; syncedWorktree: string | null; gateHash: string };

/** 확인창을 여는 순간 본 판정. 범위(head·base)를 모르면 null — 보낼 것이 없다. */
export type SeenGate = { gateHash: string; head: string; base: string; target: string };

export function seenGateOf(g: MergeGate | null | undefined): SeenGate | null {
  if (g === null || g === undefined) return null;
  if (typeof g.gateHash !== "string" || g.gateHash === "" || typeof g.head !== "string" || typeof g.base !== "string" || typeof g.targetRef !== "string") return null;
  return { gateHash: g.gateHash, head: g.head, base: g.base, target: g.targetRef };
}

/** 병합 요청 본문 — 얼린 판정에서만 만든다(서버는 해시가 지금 판정과 다르면 409). */
export function mergeBody(seen: SeenGate): { head: string; base: string; target: string; seenGateHash: string } {
  return { head: seen.head, base: seen.base, target: seen.target, seenGateHash: seen.gateHash };
}

/** 사람 검토 기록 본문 — 역시 얼린 판정에서만. */
export function humanReviewBody(seen: SeenGate, verdict: "approve" | "reject", checkedScope: string) {
  return { ...mergeBody(seen), verdict, checkedScope };
}

/** 병합 버튼을 켤까. 통과 + 범위·결과 tree 를 앎 + 체크아웃 폴더가 깨끗(없으면 상관없음). */
export function canMerge(g: MergeGate | null | undefined): boolean {
  if (g === null || g === undefined || g.verdict !== "PASS") return false;
  if (g.blockers.length > 0 || g.targetOid === null || g.head === null || g.base === null || g.resultTree === null) return false;
  return g.checkedOut === null || g.checkedOut.clean === true;
}

/**
 * 맨 위에 "합쳤어요"를 보일 병합 기록 — 서버가 준 이 head 의 기록과 ALREADY_MERGED 판정이 함께 있을 때만.
 * 화면이 추측하지 않는다: 하나라도 없거나 어긋나면 null(지금처럼 보류로 보인다). 판정 값은 바꾸지 않는다.
 */
export function mergedStateOf(g: MergeGate | null | undefined): MergedRecord | null {
  if (g === null || g === undefined || g.verdict === "PASS" || !g.blockers.some((b) => b.code === "ALREADY_MERGED")) return null;
  const r = g.mergedRecord;
  return r !== null && r !== undefined && r.targetRef === g.targetRef ? r : null;
}

/** 다른 범위의 기록이나 오류 뒤 남은 데이터로 카드 머리를 바꾸지 않는다. */
export function mergedCardState(g: MergeGate | null | undefined, card: { head: string; base: string }, error = false): MergedRecord | null {
  if (error || !g || g.head !== card.head || g.base !== card.base) return null;
  const r = mergedStateOf(g);
  return r && typeof r.newOid === "string" && r.newOid !== "" && typeof r.at === "string" && r.at !== "" ? r : null;
}

/** "refs/heads/main" → "main". */
export const branchName = (ref: string): string => (ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref);

/**
 * 사람 검토 기록이 판정을 바꿀 수 있는 보류인가 — 리뷰가 없거나 AI 리뷰가 실패했을 때만.
 * 사람 검토 기록은 리뷰를 대신할 뿐 승인이 아니다(승인은 적용된 결정 카드 답만) — 승인이 없다는 이유로는 이 칸을 열지 않는다.
 */
export function needsHuman(g: MergeGate | null | undefined): boolean {
  if (g === null || g === undefined || g.evidence === null) return false;
  return g.reasons.some((r) => r === "NO_REVIEW" || r === "AI_REVIEW_FAILED");
}

/** 결정 카드 뱃지 — 효력은 서버의 effective 만 보고 정한다(적용됐어도 오래된 승인은 '효력 없음'). */
export function decisionBadge(d: { answer: string | null; effective: boolean }): { tone: "ok" | "bad" | "muted" | "warn"; text: string } {
  const name = d.answer === "approve" ? "승인" : d.answer === "reject" ? "거절" : d.answer === "hold" ? "보류" : null;
  if (d.effective) return { tone: "ok", text: "카드 승인 · 효력 있음" };
  if (name === null) return { tone: "muted", text: "적용된 카드 답 없음" };
  if (d.answer === "reject") return { tone: "bad", text: "카드 거절 · 막음" };
  return { tone: "warn", text: `적용된 카드 답 ${name} · 효력 없음` };
}

// ── 병합 뒤 원격 push(ORB-199) ──
// 3) 원격 push 버튼은 병합을 끝낸 상태(서버가 준 병합 기록 또는 방금 받은 병합 결과)에서만 그린다. 원격·브랜치는 서버가 정하고,
//    보내는 본문은 사람이 본 미리 보기의 viewHash 하나뿐이다. 결과는 서버 응답으로만 판단한다(낙관적 표시 없음).

/** GET …/push 응답 사본(src/merge/push.ts PushPreview). */
export type PushPreview = {
  ok: boolean;
  state: "ready" | "up-to-date" | "refused";
  code: string | null;
  reason: string | null;
  remote: string | null;
  url: string | null;
  branch: string | null;
  localBranch: string | null;
  sha: string | null;
  remoteOid: string | null;
  viewHash: string | null;
};

export type PushResult = { state: "pushed" | "up-to-date"; remote: string; url: string; branch: string; sha: string; viewHash: string };

/** "원격으로 push" 버튼을 그릴까 — 병합을 끝낸 상태일 때만(병합 전·게이트 보류에는 그리지 않는다). */
export function canShowPush(g: MergeGate | null | undefined, last: MergeResult | null): boolean {
  return last !== null || mergedStateOf(g) !== null;
}

/** 확인창의 [push] 를 켤까 — 서버 미리 보기가 ready 이고 보일 것을 다 알 때만. */
export function canPush(p: PushPreview | null | undefined): boolean {
  return p !== null && p !== undefined && p.ok === true && p.state === "ready" && typeof p.viewHash === "string" && p.viewHash !== "" && p.remote !== null && p.branch !== null && p.sha !== null;
}

/** push 요청 본문 — 미리 보기 지문 하나만(원격·브랜치·강제 옵션은 보내지 않는다). 보낼 수 없으면 null. */
export function pushBody(p: PushPreview | null | undefined): { viewHash: string } | null {
  return canPush(p) ? { viewHash: (p as PushPreview).viewHash as string } : null;
}

/** 서버 결과 → 보일 글. */
export function pushResultText(r: PushResult): string {
  return r.state === "pushed" ? `push 했어요 — ${r.remote} ${branchName(r.branch)} ← ${r.sha.slice(0, 7)}` : `이미 올라가 있어요 — ${r.remote} ${branchName(r.branch)} = ${r.sha.slice(0, 7)}`;
}
