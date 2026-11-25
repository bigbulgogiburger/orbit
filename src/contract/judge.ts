// 도장 규칙 - 초록 승격 금지 9종 + 게이트 이유. 순수 함수.
// 판정 기본값은 "HOLD" 이고, 모든 조건이 명시적으로 참일 때만 "PASS" 다. "unknown" 은 늘 걸린 것으로 친다.
import { freshnessOf, sameRepo } from "./freshness.ts";
import type { CheckReceipt, Current, DecisionEvent, DecisionTarget, HoldReason, MergeGateInput, Verdict } from "./types.ts";

// 이유 출력 순서(결정적) - types.ts 의 HoldReason 순서.
const REASON_ORDER: readonly HoldReason[] = [
  "NO_EVIDENCE",
  "OTHER_TREE",
  "POLICY_UNPROTECTED",
  "IDENTITY_UNVERIFIED",
  "NO_REPORT_OR_ZERO_RUN",
  "MASKED_FAILURE",
  "AI_NOT_APPROVAL",
  "DIRTY_WORKTREE",
  "STALE",
  "AI_REVIEW_FAILED",
  "REQUIRED_FINDING_OPEN",
  "REJECTED",
  "RECHECK_REQUIRED",
  "TARGET_MOVED",
  "NO_REVIEW",
  "NO_APPROVAL",
];

function verdictOf(found: ReadonlySet<HoldReason>): Verdict {
  let verdict: Verdict["verdict"] = "HOLD";
  if (found.size === 0) verdict = "PASS";
  return { verdict, reasons: REASON_ORDER.filter((r) => found.has(r)) };
}

/** 검사 기록 하나에 걸리는 이유들(① ~ ⑥, ⑧, ⑨). */
function receiptReasons(r: CheckReceipt, current: Current): Set<HoldReason> {
  const out = new Set<HoldReason>();
  // ⑦ AI 기록은 검사 증거가 아니다(타입 밖 입력 방어).
  if ((r as { provenance: string }).provenance === "ai-suggested") return out.add("AI_NOT_APPROVAL");
  // ①
  if (r.result !== "passed") out.add("NO_EVIDENCE");
  // ②
  if (r.subject.tree === "unknown" || r.subject.tree !== current.resultTree) out.add("OTHER_TREE");
  // ③
  if (!(r.policy.source === "protected-base" || r.policy.source === "user-pinned")) out.add("POLICY_UNPROTECTED");
  // ④
  if (r.runner.identityVerified !== true) out.add("IDENTITY_UNVERIFIED");
  // ⑤ 보고 형식·실행 명령이 없거나, 개수가 서로 안 맞거나, 건너뛰지 않고 실제로 돈 검사가 모자라면 실행 근거가 없는 것이다.
  const c = r.report.counts;
  if (
    !(r.report.format === "tap" || r.report.format === "junit") ||
    r.report.parsed !== true ||
    r.commands.length === 0 ||
    c === "unknown" ||
    c.passed + c.failed + c.skipped !== c.run ||
    c.run - c.skipped === 0 ||
    c.run - c.skipped < r.policy.minRun ||
    c.skipped > r.policy.maxSkipped
  ) {
    out.add("NO_REPORT_OR_ZERO_RUN");
  }
  // ⑥ 통과라면서 실패 흔적이 있으면 가려진 실패다.
  if (
    r.maskedFailures === "unknown" ||
    r.maskedFailures >= 1 ||
    (r.result === "passed" && r.commands.some((x) => x.exitCode !== 0)) ||
    (r.result === "passed" && c !== "unknown" && c.failed > 0)
  ) {
    out.add("MASKED_FAILURE");
  }
  // ⑧
  if (r.worktree.clean !== true || r.worktree.strayPaths.length > 0) out.add("DIRTY_WORKTREE");
  // ⑨ tree 는 ② 가 보므로 tree 를 맞춘 사본으로 나머지(저장소·정책)만 본다.
  const rest = freshnessOf({ ...r, subject: { ...r.subject, tree: current.resultTree } }, current);
  if (!rest.fresh) out.add("STALE");
  return out;
}

/**
 * 검사 기록 하나만 본다. 여기서 PASS 여도 "이 검사는 믿을 만하다" 일 뿐,
 * 리뷰·승인을 보지 않으므로 머지 게이트 승인과는 무관하다(게이트는 judgeMergeGate).
 * AI 기록을 넣는 경로는 타입상 없고, 넣더라도 AI_NOT_APPROVAL 로 HOLD 다.
 */
export function judgeEvidence(receipt: CheckReceipt, current: Current): Verdict {
  return verdictOf(receiptReasons(receipt, current));
}

function sameTarget(a: DecisionTarget, b: DecisionTarget): boolean {
  return (
    sameRepo(a.repo, b.repo) &&
    a.baseCommit === b.baseCommit &&
    a.headCommit === b.headCommit &&
    a.tree === b.tree &&
    a.patchId === b.patchId &&
    a.policyFingerprint === b.policyFingerprint
  );
}

type Answer = Extract<DecisionEvent, { type: "answer-received" }>;

export function judgeMergeGate(input: MergeGateInput): Verdict {
  const { change, current } = input;
  const found = new Set<HoldReason>();
  const fresh = (rec: Parameters<typeof freshnessOf>[0]) => freshnessOf(rec, current).fresh;

  if (input.expectedTargetOid !== current.baseCommit) found.add("TARGET_MOVED");
  if (!sameRepo(change.repo, current.repo)) found.add("STALE");
  // 머지할 변경과 판정에 쓴 현재 값이 같은 head·patch-id 여야 한다 - 다른 변경의 기록으로 도장을 찍지 않는다.
  if (
    change.head.tree !== current.headTree ||
    change.head.commits[change.head.commits.length - 1] !== current.headCommits[current.headCommits.length - 1] ||
    change.patchId === "unknown" ||
    change.patchId !== current.patchId
  ) {
    found.add("STALE");
  }

  const checks = input.checks.filter((x) => x.changeId === change.id);
  const aiReviews = input.aiReviews.filter((x) => x.changeId === change.id);
  const humans = input.humanReviews.filter((x) => x.changeId === change.id);

  // ── 승인: fresh 한 사람 approve 또는 fresh 한 answer-received(발급된 최신 카드 버전, 만료 안 됨) ──
  // 카드 최신 버전은 발급 이벤트로만 정한다 - 답이 스스로 버전을 올릴 수 없다.
  const latestCard = new Map<string, number>();
  const issued = new Map<string, DecisionTarget>();
  const expired = new Set<string>();
  for (const e of input.decisions) {
    if (e.type === "card-issued") {
      latestCard.set(e.cardId, Math.max(latestCard.get(e.cardId) ?? e.cardVersion, e.cardVersion));
      issued.set(`${e.cardId}#${e.cardVersion}`, e.target);
    }
    if (e.type === "expired") expired.add(`${e.cardId}#${e.cardVersion}`);
  }
  // 답 문구 중 게이트가 아는 것은 "approve"·"reject" 뿐이다. 그 밖의 답은 승인이 아니다.
  // 답은 발급된 그 버전의 카드에, 같은 대상으로 달려야 한다.
  const validAnswer = (a: Answer) => {
    const key = `${a.cardId}#${a.cardVersion}`;
    const t = issued.get(key);
    return (
      t !== undefined &&
      sameTarget(t, a.target) &&
      !expired.has(key) &&
      freshnessOf(a, current, { latestCardVersion: latestCard.get(a.cardId) }).fresh
    );
  };
  const answers = input.decisions.filter((e): e is Answer => e.type === "answer-received").filter(validAnswer);
  // 승인으로 쓰는 답은 카드마다 가장 늦게 받은 유효한 답 하나뿐이다.
  const lastAnswer = new Map<string, Answer>();
  for (const a of answers) {
    const prev = lastAnswer.get(a.cardId);
    if (prev === undefined || Date.parse(a.at) >= Date.parse(prev.at)) lastAnswer.set(a.cardId, a);
  }
  const freshHumans = humans.filter(fresh);
  // 사람 검토는 이 변경의 검사 기록을 가리킬 때만 리뷰·승인으로 쓴다(거절은 가리키지 않아도 막는다).
  const checkIds = new Set(checks.map((x) => x.id));
  const reviewHumans = freshHumans.filter(
    (h) => h.checkReceiptIds.length > 0 && h.checkReceiptIds.every((id) => checkIds.has(id)),
  );
  const approvals = [
    ...reviewHumans.filter((h) => h.verdict === "approve").map((h) => h.reviewer.identityVerified),
    ...[...lastAnswer.values()].filter((a) => a.answer === "approve").map((a) => a.by.identityVerified),
  ];
  const hasApproval = approvals.length > 0;
  const aiOk = aiReviews.some((a) => a.status === "succeeded" && fresh(a));
  const approves = humans.filter((h) => h.verdict === "approve");
  // 유효하지 않게 된(만료·다른 버전·다른 대상) 승인 답이 있으면 "승인 만료" 로 알린다.
  const anyApproveAnswer = input.decisions.some((e) => e.type === "answer-received" && e.answer === "approve" && !validAnswer(e));

  // 유효한 거절은 같은 사람의 더 늦은, 신원 확인된 유효 승인만 뒤집을 수 있다.
  const overturned = (name: string, at: string) =>
    reviewHumans.some(
      (h) => h.verdict === "approve" && h.reviewer.name === name && h.reviewer.identityVerified === true && Date.parse(h.at) > Date.parse(at),
    ) ||
    [...lastAnswer.values()].some((a) => a.answer === "approve" && a.by.name === name && a.by.identityVerified === true && Date.parse(a.at) > Date.parse(at));
  const rejections = [
    ...freshHumans.filter((h) => h.verdict === "reject").map((h) => [h.reviewer.name, h.at] as const),
    ...answers.filter((a) => a.answer === "reject").map((a) => [a.by.name, a.at] as const),
  ];
  if (rejections.some(([name, at]) => !overturned(name, at))) found.add("REJECTED");
  if (!hasApproval) {
    if (approves.some((h) => !fresh(h)) || anyApproveAnswer) found.add("STALE");
    else if (aiOk) found.add("AI_NOT_APPROVAL");
    else found.add("NO_APPROVAL");
  } else if (!approvals.some((v) => v === true)) {
    found.add("IDENTITY_UNVERIFIED");
  }

  // ── 리뷰: 성공한 fresh AI 리뷰 또는 fresh 한 사람 검토 기록 ──
  if (!aiOk && reviewHumans.length === 0) {
    if (aiReviews.some((a) => a.status === "failed" || a.status === "aborted")) found.add("AI_REVIEW_FAILED");
    else if (aiReviews.some((a) => a.status === "succeeded") || humans.some((h) => !fresh(h))) found.add("STALE");
    else found.add("NO_REVIEW");
  } else if (!aiOk && !reviewHumans.some((h) => h.reviewer.identityVerified === true)) {
    found.add("IDENTITY_UNVERIFIED");
  }
  for (const a of aiReviews) {
    if (fresh(a) && a.findings.some((f) => f.required && f.resolution === null)) found.add("REQUIRED_FINDING_OPEN");
  }

  // ── 검사: 필수 scope 마다 모든 조건을 통과한 기록이 하나 있어야 한다 ──
  if (input.requiredScopes.length === 0) found.add("NO_EVIDENCE");
  for (const scope of input.requiredScopes) {
    const candidates = checks
      .filter((x) => x.scope.includes(scope))
      .map((x) => ({ receipt: x, reasons: receiptReasons(x, current) }));
    if (candidates.length === 0) {
      found.add("NO_EVIDENCE");
      continue;
    }
    if (candidates.some((x) => x.reasons.size === 0)) continue;
    // 가장 가까운(이유가 가장 적은) 기록의 이유를 보여 준다.
    const closest = candidates.reduce((a, b) => (b.reasons.size < a.reasons.size ? b : a));
    for (const r of closest.reasons) found.add(r);
    // 승인은 살아 있는데 합친 결과 tree 가 달라졌다 - 승인 만료가 아니라 재검사 필요(결정 5).
    if (closest.receipt.subject.tree !== current.resultTree && hasApproval) found.add("RECHECK_REQUIRED");
  }

  return verdictOf(found);
}
