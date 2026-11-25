// 결정 카드 - 검사 영수증·AI 리뷰·신선도로 그때그때 만드는 한 장짜리 화면. 같은 정보가 늘 같은 순서로 나온다:
// 해야 할 행동 → 대상·최신성 → 실패·미실행 → AI 지적 → 확인 범위·빈틈 → 결정 효력. 어느 호스트 서비스도 모른다.
import { createHash } from "node:crypto";
import { freshnessOf, sameRepo } from "../contract/freshness.ts";
import type { Current, DecisionTarget, Policy, StaleReason } from "../contract/types.ts";
import { loadAgents } from "./agents.ts";
import { loadHumanReviews } from "./human-reviews.ts";
import { changeOf } from "./change.ts";
import { type RepoContext, buildCurrent, resolvePolicyFor } from "./context.ts";
import { currentForDiff } from "./review.ts";
import { diffOfAsync } from "./git.ts";
import { policyUnchanged } from "./policy.ts";
import { loadResolutions, withResolutions } from "./resolutions.ts";
import { MAX_FINDING_TEXT } from "./review-parse.ts";
import { chooseReviewProfile, otherProfileOpenFindings } from "./review-profile.ts";
import { type ReviewState, liveReviewStatusOf } from "./review-status.ts";
import { type StatusState, statusOf } from "./status.ts";
import { loadReceipts, loadReviews } from "./store.ts";
import { type AnswerEvent, type AppliedEvent, type CardState, CARD_STATE_LABEL, cardIdOf, targetOf } from "./decisions.ts";

export type CardOption = { answer: string; label: string; effect: string };

export type CardView = {
  schemaVersion: 0;
  cardId: string;
  changeId: string;
  question: string;
  repo: string;
  base: string;
  /** 해시에는 넣지 않는다(amend 로 커밋만 바뀌어도 같은 카드). */
  head: string;
  tree: string;
  patchId: string;
  policy: { source: string; fingerprint: string };
  checks: { state: StatusState; label: string; receiptId: string | null; reasons: string[]; staleReason: string | null; counts: string | null };
  ai: { state: ReviewState | "UNKNOWN"; label: string; reviewId: string | null; total: number; requiredOpen: number; staleReason: string | null; reason: string | null; findings: { id: string; required: boolean; text: string }[] };
  /** 이 변경의 지금 값과 맞는 사람 검토 기록(ORB-252) - 있을 때만 싣는다(없으면 칸이 없어 옛 카드 화면 해시가 그대로다). */
  humans?: { verdict: "approve" | "reject"; reviewer: string; checkedScope: string; identityVerified: boolean; at: string }[];
  checkedScope: string[];
  gaps: string[];
  options: CardOption[];
  recommend: { answer: string; reason: string };
};

const OPTIONS: readonly CardOption[] = [
  { answer: "approve", label: "승인", effect: "승인으로 접수하고, 적용할 때 변경이 그대로인지 다시 확인합니다. 이것은 이 tree·정책에 대한 사람의 승인 기록이며 머지를 허용하는 것이 아닙니다(머지해도 되는지는 머지 게이트가 따로 판정합니다)." },
  { answer: "reject", label: "거절", effect: "거절로 접수합니다. 이 tree 는 머지 게이트가 거절로 막습니다. 뒤집으려면 같은 사람이 새 카드 버전에서 승인해야 합니다." },
  { answer: "hold", label: "보류", effect: "보류로만 기록합니다. 승인도 거절도 아니라 효력이 없습니다. 이 카드 버전에는 더 답할 수 없고, 다시 정하려면 새 버전을 받으세요." },
];

// AI 가 쓴 글에 든 제어 문자가 터미널·화면을 흔들지 못하게 한 줄로 만든다.
const clean = (s: string, max = 240): string => s.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, max);
const short = (s: string): string => s.slice(0, 12);

/** 화면 해시 - 사람이 본 화면의 지문. head 커밋은 빼서(amend) 같은 내용이면 같은 해시다. */
export function viewHash(view: CardView): string {
  return `sha256:${createHash("sha256").update(JSON.stringify({ ...view, head: "" })).digest("hex")}`;
}

export type Assessment =
  | { ok: true; view: CardView; hash: string; current: Current; target: DecisionTarget; cardId: string; changeId: string; invalid: string[] }
  | { ok: false; code: string; message: string };

/** 이 변경의 지금 증거로 카드 화면을 만든다. 정책을 못 읽으면 만들지 않는다(검사와 같은 fail-closed). */
export async function assessCard(ctx: RepoContext, home: string, agentName?: string): Promise<Assessment> {
  return (await prepareCardAssessment(ctx, home, agentName))();
}

export async function prepareCardAssessment(ctx: RepoContext, home: string, agentName?: string): Promise<() => Assessment> {
  return (await prepareCardEvidence(ctx, home, agentName)).calculate;
}

/** Git 준비만 비동기로 끝낸다. 반환한 함수는 최신 파일 증거를 동기로 읽으므로 접수·적용과 같은 구간에서 호출할 수 있다. */
export async function prepareCardEvidence(ctx: RepoContext, home: string, agentName?: string): Promise<{ policy: Policy | null; calculate: () => Assessment }> {
  const policy = (await resolvePolicyFor(ctx, home));
  if (!policy.ok) return { policy: null, calculate: () => ({ ok: false, code: policy.code, message: policy.message }) };
  const { contract } = policy.value;
  const changeId = (await changeOf(ctx)).id;
  const diff = ctx.diff === undefined ? await diffOfAsync(ctx.top, ctx.baseCommit, ctx.headCommit) : ctx.diff; // GUARD:orb79-unknown-diff
  return { policy: contract, calculate: () => assessPrepared(ctx, home, contract, changeId, diff, agentName) };
}

function assessPrepared(ctx: RepoContext, home: string, contract: Policy, changeId: string, diff: string | null, agentName?: string): Assessment {
  const current = buildCurrent(ctx, contract.fingerprint);
  const cardId = cardIdOf(changeId);
  if (!policyUnchanged(home, ctx.repo.rootCommit, contract)) return { ok: false, code: "BAD_POLICY", message: "카드를 준비하는 동안 고정 정책이 바뀌었어요 - 다시 확인해 주세요" }; // GUARD:orb79-card-policy

  const receipts = loadReceipts(ctx.store);
  // 머지 게이트와 같은 출처 - 이 변경(changeId)의 영수증만 본다. 저장소의 다른 변경이 같은 tree 를 검사했어도 이 변경의 검사로 치지 않는다(ORB-290 S59·S35).
  const checks = statusOf(receipts.receipts.filter((r) => r.changeId === changeId), current);
  const receipt = checks.receiptId === null ? undefined : receipts.receipts.find((r) => r.id === checks.receiptId);
  const counts = receipt === undefined || receipt.report.counts === "unknown" ? null : `테스트 ${receipt.report.counts.run}개 중 통과 ${receipt.report.counts.passed} · 실패 ${receipt.report.counts.failed} · 건너뜀 ${receipt.report.counts.skipped}`;
  const checkedScope = checks.state === "PASS" && receipt !== undefined ? [...receipt.scope] : [];

  const reviews = loadReviews(ctx.store);
  const changeReviews = reviews.reviews.filter((r) => r.changeId === changeId && sameRepo(r.subject.repo, ctx.repo)); // GUARD:orb149-change
  // 사람이 "고쳤음·수용" 으로 처리한 지적은 머지 게이트처럼 겹쳐 본다 - 게이트는 처리됐다는데 카드는 열려 있다고 하지 않게.
  const resolutions = loadResolutions(ctx.store);
  let aiView: CardView["ai"] = { state: "UNKNOWN", label: "[알 수 없음]", reviewId: null, total: 0, requiredOpen: 0, staleReason: null, reason: "에이전트 설정을 읽지 못해 AI 리뷰 상태를 알 수 없다", findings: [] };
  let otherOpen: ReturnType<typeof otherProfileOpenFindings> = [];
  try {
    const agents = loadAgents(home);
    const choice = chooseReviewProfile(agents, agentName, changeReviews);
    if (choice.profile !== undefined) {
      const cur = currentForDiff(ctx, choice.profile, diff); // GUARD:orb149-cur
      // 머지 게이트·CLI 와 같은 기준 - 맞는 리뷰 전부에 사람의 처리(고쳤음·수용)를 겹쳐 센다. 앞선 필수 지적을 깨끗한 새 리뷰가 가리지 못하고, 처리한 지적을 열림으로 세지 않는다.
      const resolved = withResolutions(changeReviews, resolutions.items);
      otherOpen = otherProfileOpenFindings(agents, choice.name, resolved, cur);
      // 이 변경의 리뷰만 - 다른 변경의 리뷰를 '오래됨'으로 빌려 보이지 않고 머지 게이트처럼 '미실행'(ORB-301 - 카드와 게이트가 엇갈리지 않게).
      const s = liveReviewStatusOf(withResolutions(changeReviews, resolutions.items), cur);
      aiView = {
        state: s.state,
        label: s.label,
        reviewId: s.reviewId,
        total: s.findings.total,
        requiredOpen: s.findings.requiredOpen,
        staleReason: s.staleReason,
        reason: s.reason === null ? null : clean(s.reason),
        // 지적 글은 저장된 원문 상한까지 그대로 - 화면이 세 줄로 접고 「전체 보기」로 펼친다(ORB-248, 240자에서 낱말 중간이 끊기던 문제).
        findings: s.live
          .slice(0, 10)
          .map((f) => ({ id: f.id, required: f.required, text: `${clean(f.text, MAX_FINDING_TEXT)}${f.resolution === null ? "" : ` (사람이 '${f.resolution.kind === "fixed" ? "고쳤음" : "수용"}'으로 처리)`}` })),
      };
    }
  } catch {
    // 위 기본값(알 수 없음)을 그대로 쓴다 - 빈틈으로 보인다.
  }

  // 사람 검토 기록 - 머지 게이트와 같은 기준(계약 judge): 이 변경·같은 저장소·지금 값과 맞는 것만. 승인 검토는 이 변경의 검사 영수증을 가리킬 때만
  // AI 리뷰를 대신하고, 거절 검토는 같은 사람의 더 늦은 신원 확인된 승인 검토가 없으면 막는다. 승인(머지 허용)은 아니다 - 승인은 이 카드의 적용된 답뿐이다.
  const humans = loadHumanReviews(ctx.store);
  const changeCheckIds = new Set(receipts.receipts.filter((r) => r.changeId === changeId).map((r) => r.id));
  const liveHumans = humans.reviews
    .filter((h) => h.changeId === changeId && sameRepo(h.subject.repo, ctx.repo) && freshnessOf(h, current).fresh)
    .sort((a, b) => (a.at < b.at ? 1 : -1));
  // 리뷰를 한 기록: 이 변경의 검사 영수증을 가리키는 검토(승인·거절 모두 - 계약 judge 의 reviewHumans).
  const humanReviewed = liveHumans.filter((h) => h.checkReceiptIds.length > 0 && h.checkReceiptIds.every((id) => changeCheckIds.has(id)));
  // 거절은 같은 사람의 더 늦은 신원 확인 **승인 검토**로만 뒤집힌 것으로 본다. 이 카드 자신의 답은 보지 않는다 -
  // 카드 화면이 제 답에 기대면 새 버전 발급이 화면 해시를 바꿔 방금 받은 카드가 '근거가 바뀌었어요' 가 된다(순환). 이미 답한 카드의 추천은 화면이 숨긴다.
  const overturned = (h: (typeof liveHumans)[number]) =>
    humanReviewed.some((a) => a.verdict === "approve" && a.reviewer.name === h.reviewer.name && a.reviewer.identityVerified === true && Date.parse(a.at) > Date.parse(h.at));
  const humanRejects = liveHumans.filter((h) => h.verdict === "reject" && !overturned(h));
  const humanVerified = humanReviewed.some((h) => h.reviewer.identityVerified === true);

  const invalidFiles = [...receipts.invalid, ...reviews.invalid, ...resolutions.invalid.map((n) => `resolutions/${n}`), ...humans.invalid.map((n) => `human-reviews/${n}`)];
  const gaps: string[] = [];
  switch (checks.state) {
    case "PASS":
      break;
    case "FAILED":
      break; // 실패는 3번 칸에 나오고 추천이 거절이 된다.
    case "HOLD":
      gaps.push(`검사는 통과했지만 보류 이유가 있다: ${checks.reasons.join(", ")}`);
      break;
    case "UNVERIFIED":
      gaps.push(`검사 결과를 믿을 수 없다(미검증): ${checks.reasons.join(", ")}`);
      break;
    case "NOT_RUN":
      gaps.push(checks.receiptId === null ? "검사 영수증이 없다 — 'orbit check run' 이 필요하다" : `검사가 실행되지 못했다: ${checks.reasons.join(", ")}`);
      break;
    case "STALE":
      gaps.push(`검사 영수증이 오래됐다(${checks.staleReason ?? "?"}) — 'orbit check run' 을 다시 해야 한다`);
      break;
  }
  // AI 리뷰 빈틈은 사람 검토 기록(신원 확인됨)이 리뷰를 대신하면 비운다 - 게이트도 그때는 리뷰를 요구하지 않는다.
  if (humanReviewed.length > 0 && !humanVerified && aiView.state !== "NO_FINDINGS" && aiView.state !== "FINDINGS") gaps.push("사람 검토 기록의 신원이 확인되지 않았어요 — 리뷰로 쓸 수 없어요");
  if (!humanVerified) switch (aiView.state) {
    case "NOT_RUN":
      gaps.push("AI 리뷰가 없다 — 머지 게이트는 AI 리뷰나 사람 검토 기록을 요구한다");
      break;
    case "FAILED":
      gaps.push(`AI 리뷰가 실패·중단됐다${aiView.reason === null ? "" : `: ${aiView.reason}`}`);
      break;
    case "STALE":
      gaps.push(`AI 리뷰가 오래됐다(${aiView.staleReason ?? "?"})`);
      break;
    case "UNKNOWN":
      gaps.push(aiView.reason ?? "AI 리뷰 상태를 알 수 없다");
      break;
    default:
      break;
  }
  if (otherOpen.length > 0) gaps.push(`다른 리뷰 프로필(${[...new Set(otherOpen.map((f) => f.profile))].join(", ")})의 최신 리뷰에 열린 필수 지적 ${otherOpen.length}건 — 리뷰어를 바꿔도 가려지지 않는다`); // GUARD:orb149-other-gap
  if (invalidFiles.length > 0) gaps.push(`읽지 못한 기록 ${invalidFiles.length}건: ${invalidFiles.slice(0, 5).join(", ")}`);

  const recommend: CardView["recommend"] =
    checks.state === "FAILED" || aiView.requiredOpen > 0 || humanRejects.length > 0
      ? { answer: "reject", reason: checks.state === "FAILED" ? "검사가 실패했다" : aiView.requiredOpen > 0 ? `열린 필수 지적이 ${aiView.requiredOpen}건 있다` : `${humanRejects[0]!.reviewer.name} 님이 사람 검토에서 거절했어요` }
      : gaps.length > 0
        ? { answer: "hold", reason: `빈틈이 ${gaps.length}개 있다 — 먼저 메우세요` }
        : { answer: "approve", reason: humanVerified && aiView.state !== "NO_FINDINGS" && aiView.state !== "FINDINGS" ? "검사 통과·사람 검토 기록 있음·빈틈 없음. 그래도 내용을 직접 보고 정하세요" : "검사 통과·빈틈 없음. 단 AI 지적 없음은 승인 근거가 아니니 내용을 직접 보고 정하세요" };

  const view: CardView = {
    schemaVersion: 0,
    cardId,
    changeId,
    question: "이 변경을 머지해도 되는지 정해 주세요",
    repo: ctx.repo.localName,
    base: ctx.baseCommit,
    head: ctx.headCommit,
    tree: ctx.headTree,
    patchId: ctx.patchId,
    policy: { source: contract.source, fingerprint: contract.fingerprint },
    checks: { state: checks.state, label: checks.label, receiptId: checks.receiptId, reasons: [...checks.reasons], staleReason: checks.staleReason, counts },
    ai: aiView,
    ...(liveHumans.length > 0 ? { humans: liveHumans.slice(0, 10).map((h) => ({ verdict: h.verdict, reviewer: clean(h.reviewer.name, 80), checkedScope: clean(h.checkedScope, 200), identityVerified: h.reviewer.identityVerified === true, at: h.at })) } : {}),
    checkedScope,
    gaps,
    options: OPTIONS.map((o) => ({ ...o })),
    recommend,
  };
  return { ok: true, view, hash: viewHash(view), current, target: targetOf(current), cardId, changeId, invalid: invalidFiles };
}

export type CardProgress = {
  version: number;
  state: CardState;
  /** 지금 이 카드 대상이 최신인가. */
  fresh: { fresh: true } | { fresh: false; reason: StaleReason };
  answer: AnswerEvent | null;
  applied: AppliedEvent | null;
  expiredReason: StaleReason | null;
};

/** 고정 순서의 카드 글. 색에 기대지 않고 글자로 상태를 말한다. */
export function renderCard(view: CardView, p: CardProgress): string {
  const L: string[] = [];
  const freshLabel = p.fresh.fresh ? "[최신]" : `[오래됨: ${p.fresh.reason}]`;
  L.push(`━━ 결정 카드 ${view.cardId} · 버전 ${p.version} · ${CARD_STATE_LABEL[p.state]} ━━`);
  L.push("1) 해야 할 행동");
  L.push(`   ${view.question}`);
  L.push(`   선택: ${view.options.map((o) => `${o.answer}(${o.label})`).join(" · ")}`);
  L.push(`   추천(규칙 기반): ${view.recommend.answer} - ${view.recommend.reason}`);
  L.push("2) 대상·최신성");
  L.push(`   저장소 ${view.repo} · base ${short(view.base)} → head ${short(view.head)} · tree ${short(view.tree)} · ${freshLabel}`);
  L.push(`   정책 ${view.policy.source === "user-pinned" ? "내가 고정한 정책" : "base 커밋의 정책"} (${view.policy.fingerprint.slice(0, 19)})`);
  L.push("3) 실패·미실행");
  L.push(`   검사 ${view.checks.label}${view.checks.reasons.length > 0 ? ` - ${view.checks.reasons.join(", ")}` : ""}${view.checks.staleReason !== null ? ` - 오래된 이유 ${view.checks.staleReason}` : ""}`);
  if (view.checks.counts !== null) L.push(`   ${view.checks.counts}`);
  L.push("4) AI 지적");
  L.push(`   ${view.ai.label}${view.ai.state === "NO_FINDINGS" ? " - 지적 없음은 승인이나 통과가 아닙니다" : ""}${view.ai.reason !== null ? ` - ${view.ai.reason}` : ""}${view.ai.staleReason !== null ? ` - 오래된 이유 ${view.ai.staleReason}` : ""}`);
  if (view.ai.total > 0) L.push(`   지적 ${view.ai.total}개 (필수 ${view.ai.requiredOpen}개 열림)`);
  for (const f of view.ai.findings) L.push(`   - ${f.id} ${f.required ? "[필수]" : "[제안]"} ${f.text}`);
  for (const h of view.humans ?? []) L.push(`   사람 검토: ${h.verdict === "approve" ? "검토함" : "거절"} · ${h.reviewer}(신원 ${h.identityVerified ? "확인됨" : "확인 안 됨"}) · ${h.checkedScope} · ${h.at}`);
  L.push("5) 확인 범위·빈틈");
  L.push(`   확인한 것: ${view.checkedScope.length > 0 ? view.checkedScope.join(", ") : "없음"}`);
  if (view.gaps.length === 0) L.push("   빈틈: 없음. 그래도 이 카드는 사람이 코드를 읽었는지, 의도에 맞는지는 확인하지 않았어요");
  else {
    L.push("   빈틈:");
    for (const g of view.gaps) L.push(`   - ${g}`);
  }
  L.push("6) 결정 효력");
  for (const o of view.options) L.push(`   ${o.answer} - ${o.effect}`);
  L.push("진행 상황");
  L.push("   접수와 적용은 따로 기록해요");
  L.push(`   접수: ${p.answer === null ? "아직 없음" : `${p.answer.answer} · ${p.answer.by.name}(신원 ${p.answer.by.identityVerified === true ? "확인됨" : "확인 안 됨"}) · ${p.answer.channel} · ${p.answer.at}`}`);
  L.push(`   적용: ${p.applied === null ? "아직 안 됨" : `적용됨 · ${p.applied.at}`}`);
  if (p.expiredReason !== null) L.push(`   만료: ${p.expiredReason} - 새 버전을 발급받아 다시 정하세요`);
  return L.join("\n");
}
