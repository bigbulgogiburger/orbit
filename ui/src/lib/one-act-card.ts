import { ApiError, enc, get, post } from "./api.ts";
import { policyBlocks } from "./budget-view.ts";
import { approvalExpiryText, endedCardView } from "./card-text.ts";
import { humanApproveWhy } from "./check-help.ts";
import { errorNext, isStaleConflict } from "./concurrent.ts";
import { cardStatusOf, gitAnswerBody, isEffective, rangeUrl, repoRangeOf, type RepoRange } from "./decision.ts";
import { deployNextSteps } from "./deploy-text.ts";
import { actionResultBody } from "./labels.ts";
import { canSubmitMerge, gateForCard, gateReasonText, humanReviewBody, mergeBody, mergedStateOf, needsHuman, seenGateOf, type MergeGate, type MergeResult, type SeenGate } from "./merge-gate.ts";
import { humanReviewWhy, type OneActAction, type OneActReadResult, type OneActWriteResult, type SeenView } from "./one-act.ts";
import { errorView } from "./plain.ts";
import type { Approval, CardState, Deployment, ObserveExecution } from "./types.ts";

export type DecisionIo = { get: typeof get; post: typeof post };
const transport: DecisionIo = { get, post };
const changed: OneActWriteResult = { status: "stale", feedback: { text: "카드의 답이나 확인한 내용이 바뀌었어요." } };
const forbidden: OneActWriteResult = { status: "failed", feedback: { text: "지금 이 카드를 적용할 권한을 확인하지 못했어요." } };
const gateChanged: OneActWriteResult = { status: "stale", feedback: { text: "합칠 대상이나 변경 내용이 바뀌었어요. merge 게이트에서 확인해 주세요." } };
const alreadyMerged = "이 변경은 이미 대상 branch 에 들어가 있어요.";
const mergeUnconfirmed = { text: `${alreadyMerged} 이 카드로 한 일인지는 확인하지 못했어요.` };
const blockedBy = (text: string | null | undefined): OneActWriteResult | null => text ? { status: "failed", feedback: { text } } : null;
export const ESTOP_DECISION_REASON = "모두 멈춤 중이에요. 풀린 뒤 다시 눌러 주세요.";

function refused(error: unknown, merge = false, deployment?: Approval): OneActWriteResult {
  if (!(error instanceof ApiError) || error.status >= 500) return "lost";
  const view = errorView(error);
  const follow = errorNext(error);
  const { detail } = error;
  const deploySteps = deployment ? deployNextSteps(error.hint, {
    projectId: deployment.projectId ?? undefined,
    repoRoot: typeof deployment.payload?.root === "string" ? deployment.payload.root : undefined,
    merged: detail,
  }) : [];
  const steps = deploySteps.length > 0 ? deploySteps : follow?.kind === "go" ? [{ text: follow.label, href: follow.href }] : view.steps;
  const expired = detail !== null && typeof detail === "object" && "expired" in detail && detail.expired === true;
  const status = isStaleConflict(error) || expired ? "stale" : merge && error.code === "HOLD" ? "hold" : "failed";
  const kind = expired && "kind" in detail && typeof detail.kind === "string" ? detail.kind : undefined;
  return { status, feedback: { text: approvalExpiryText(kind, view.text), steps } };
}

type ApprovalMode = "deploy" | "observe";
type ApprovalConditions = { now: number; viewer?: boolean; estop?: boolean; executionBlock?: string | null; roleBlock?: string | null; applyOnly?: boolean };

export type ObserveBudgetPolicy = Parameters<typeof policyBlocks>[0] & {
  scope: string; scopeId: string | null; metric: string; used: number; limit: number; unsettledRuns: number;
};

export function observeBudgetBlock(policies: readonly ObserveBudgetPolicy[], project: string, agent: string): string | null {
  const relevant = policies.filter(p => p.scope === "global" || p.scope === "project" && p.scopeId === project || p.scope === "agent" && p.scopeId === agent);
  if (!relevant.length) return "예산에서 이 실행의 한도를 정해 주세요.";
  if (relevant.some(policyBlocks)) return "예산에서 멈췄어요. 한도와 사용량을 확인해 주세요.";
  if (relevant.some(p => p.hardStop && !p.unlimited && p.metric === "runs" && p.used + p.unsettledRuns + 1 > p.limit)) {
    return "실행 중인 작업까지 세면 예산 한도가 차요. 예산에서 확인해 주세요.";
  }
  return null;
}

export function approvalDecisionWhy(card: Approval, answer: string, conditions: ApprovalConditions): string | null {
  if (conditions.viewer) return "보기만 할 수 있어요.";
  const deadlineReason = "카드 기한이 지났어요. 새 카드를 받아 주세요.";
  const ended = endedCardView(card);
  if (ended !== null) return ended.text;
  if (card.expiresAt) {
    const expires = Date.parse(card.expiresAt);
    if (!(expires > conditions.now)) {
      return expires <= conditions.now ? deadlineReason : "카드 기한을 확인하지 못했어요. 카드를 다시 읽어 주세요.";
    }
  }
  if (!card.viewHash) return "카드가 바뀌었어요. 새 카드에서 답해 주세요.";
  if (conditions.roleBlock) return conditions.roleBlock;
  if (card.canApply !== true || (card.status === "open" && card.canAnswer !== true)) return "이 카드를 결정할 권한이 없어요.";
  if (card.status === "open" && card.blockedAnswers?.[answer]) return card.blockedAnswers[answer]!;
  if (answer === "approve" && !conditions.applyOnly && (card.kind === "observe-action" || card.kind === "deploy")) {
    if (conditions.estop === true) return ESTOP_DECISION_REASON;
    if (card.kind === "observe-action" && conditions.executionBlock) return conditions.executionBlock;
  }
  return null;
}

type DecisionRefusal = Extract<OneActWriteResult, { feedback: unknown }>;

export function approvalAction({ card, answer, mode, current, why, onReceipt, onCard, onDeployment, onDeployRefusal, refresh }: {
  card: Approval;
  answer: string;
  mode?: ApprovalMode;
  current: () => Approval | undefined;
  why?: (card: Approval) => string | null;
  onReceipt?: (sending: boolean, ok?: boolean) => void;
  onCard?: (card: Approval) => void;
  onDeployment?: (deployment: Deployment) => void;
  onDeployRefusal?: (error: ApiError, result: DecisionRefusal) => void;
  refresh?: () => void;
}, io: DecisionIo = transport): OneActAction {
  const path = "/api/approvals/" + enc(card.id);
  const executionPath = "/api/observe/actions/" + enc(card.id);
  const same = (a: Approval | undefined, seen: SeenView) => a?.id === card.id && a.version === card.version
    && a.cardId === card.cardId && a.viewHash === seen.seenViewHash && a.status !== "expired" && a.status !== "superseded";
  const blocked = (a: Approval): OneActWriteResult | null => {
    const text = why?.(a);
    return blockedBy(text) ?? (a.canApply !== true ? forbidden : null);
  };
  const fresh = async (seen: SeenView) => {
    const a = await io.get<Approval>(path);
    if (same(a, seen)) onCard?.(a);
    else refresh?.();
    return a;
  };
  const deploymentObserved = (d: Deployment | undefined) => d?.approvalId === card.id &&
    (d.status === "succeeded" || (d.queueId != null && (d.status === "queued" || d.status === "running")));
  const result = async (seen: SeenView): Promise<OneActReadResult> => {
    const a = await fresh(seen);
    if (!same(a, seen)) return "unreadable";
    const canRetry = blocked(a) === null;
    if (a.status === "open" && a.answer === null) return { reached: "none", canRetry };
    if (a.answer !== answer || (a.status !== "answered" && a.status !== "applied")) return "unreadable";
    if (mode === "deploy" && a.projectId) {
      const list = await io.get<{ deployments: Deployment[] }>("/api/deploy/deployments?projectId=" + enc(a.projectId)).catch(() => undefined);
      const d = list?.deployments.find(d => d.approvalId === a.id);
      if (d) onDeployment?.(d);
      if (deploymentObserved(d)) return "execute";
    }
    if (a.status === "answered") return { reached: "receive", canRetry };
    if (mode === "observe") {
      const { execution } = await io.get<{ execution: ObserveExecution | null }>(executionPath + "/execution");
      if (execution === null) return { reached: "execute-not-started", canRetry };
      if (execution?.approvalId === card.id && execution.status === "succeeded") return "execute";
    }
    return { reached: "apply", canRetry };
  };

  return {
    receive: card.status === "answered" || card.status === "applied" ? "already-received" : async seen => {
      const now = current();
      if (!same(now, seen) || now?.status !== "open") return changed;
      const reason = blocked(now);
      if (reason) return reason;
      onReceipt?.(true);
      let ok = false;
      try {
        const a = await io.post<Approval>(path + "/answer", { answer, ...seen });
        ok = same(a, seen) && a.answer === answer && (a.status === "answered" || a.status === "applied");
        if (ok) onCard?.(a);
        return ok ? "ok" : "lost";
      } catch (e) { return refused(e); }
      finally { onReceipt?.(false, ok); }
    },
    apply: async seen => {
      try {
        if (!same(current(), seen)) return changed;
        const a = await fresh(seen);
        if (!same(current(), seen) || !same(a, seen) || a.answer !== answer || (a.status !== "answered" && a.status !== "applied")) return changed;
        const reason = blocked(a);
        if (reason) return reason;
        if (mode === "deploy") {
          const d = await io.post<Deployment>("/api/deploy/cards/" + enc(card.id) + "/apply", { version: card.version, ...seen });
          if (d?.approvalId === card.id) onDeployment?.(d);
          refresh?.();
          return deploymentObserved(d) ? "ok" : "lost";
        }
        if (a.status === "applied") return "ok";
        const applied = await io.post<Approval>(path + "/apply", seen);
        if (!same(applied, seen) || applied.status !== "applied" || applied.answer !== answer) return "lost";
        onCard?.(applied);
        refresh?.();
        return "ok";
      } catch (e) {
        const failure = refused(e, false, mode === "deploy" ? card : undefined);
        if (mode === "deploy" && e instanceof ApiError && typeof failure === "object" && failure.status === "failed") onDeployRefusal?.(e, failure);
        return failure;
      }
    },
    execute: mode === "deploy" ? "with-apply" : mode === "observe" ? async seen => {
      try {
        if (!same(current(), seen)) return changed;
        const { execution } = await io.get<{ execution: ObserveExecution | null }>(executionPath + "/execution");
        const now = current();
        if (!now || !same(now, seen)) return changed;
        const reason = blocked(now);
        if (reason) return reason;
        if (execution !== null) return execution?.approvalId === card.id && execution.status === "succeeded" ? "ok" : "lost";
        const r = await io.post<{ status: string; result: string }>(executionPath + "/execute");
        refresh?.();
        if (r?.status === "succeeded") return "ok";
        if (r?.status === "failed" || r?.status === "not-run") return { status: "failed", feedback: { text: actionResultBody(r.status, r.result) } };
        return "lost";
      } catch (e) { return refused(e); }
    } : undefined,
    read: result,
  };
}

export const latestVersion = (card: CardState | undefined) => card?.versions?.find(v => v.version === card.latest);

const reviewBasis = (g: MergeGate, ownReview?: string) => JSON.stringify([
  g.targetOid, g.policy?.fingerprint, g.evidence?.check.receiptId, g.evidence?.ai.reviewId,
  g.evidence?.openFindings,
  g.evidence?.humanReviews.filter(review => review.id !== ownReview),
]);

export function repoAction({ base, card, range, answer, current, merge, currentTarget, why, withMerge, onMerge, onReceipt, onApplied, refresh }: {
  base: string;
  card: CardState;
  range: RepoRange;
  answer: string;
  current: () => CardState | undefined;
  merge?: MergeGate;
  currentTarget?: () => string | undefined;
  why?: () => string | null;
  withMerge?: (seen: SeenGate, run: () => Promise<MergeResult>) => Promise<MergeResult>;
  onMerge?: (merged: MergeResult) => void;
  onReceipt?: (ok: boolean | null) => void;
  onApplied?: () => void;
  refresh?: () => void;
}, io: DecisionIo = transport): OneActAction {
  const cardPath = rangeUrl(base + "/card", range);
  const frozenCardPath = card.view ? rangeUrl(base + "/card", repoRangeOf(card.view.head, card.view.base)) : cardPath;
  const requiresHumanReview = needsHuman(merge) && humanApproveWhy(merge?.evidence?.check) === null;
  const gatePath = merge && rangeUrl(base + "/merge-gate?target=" + enc(merge.targetRef), { head: merge.head ?? undefined, base: merge.base ?? undefined });
  let mergeUncertain = false;
  const sameCard = (c: CardState | undefined) => !!c?.available && c.cardId === card.cardId && c.latest === card.latest
    && c.view?.head === card.view?.head && c.view?.base === card.view?.base && c.view?.tree === card.view?.tree;
  const same = (c: CardState | undefined, seen: SeenView) => sameCard(c) && c?.viewHash === seen.seenViewHash;
  const targetStillShown = () => !currentTarget || currentTarget() === merge?.targetRef;
  const readGate = async () => {
    if (!gatePath || !merge) return undefined;
    const g = gateForCard(await io.get<MergeGate>(gatePath), card.view);
    return g?.targetRef === merge.targetRef ? g : undefined;
  };
  const gateOf = async () => {
    if (!targetStillShown()) return undefined;
    const g = await readGate();
    return targetStillShown() ? g : undefined;
  };
  let checkedInitialGate = false;
  const checkInitialGate = async (): Promise<OneActWriteResult | null> => {
    if (!merge || checkedInitialGate) return null;
    try {
      if ((await gateOf())?.gateHash !== merge.gateHash) { refresh?.(); return gateChanged; }
      checkedInitialGate = true;
      return null;
    } catch {
      return blockedBy("merge 판정을 읽지 못했어요. 다시 읽어 주세요.");
    }
  };
  const fresh = async () => await io.get<CardState>(cardPath);
  return {
    ...(requiresHumanReview ? { requiresHumanReview: true } : {}),
    receive: latestVersion(card)?.answer === answer ? "already-received" : async seen => {
      if (merge) {
        const gateBlock = await checkInitialGate();
        if (gateBlock) return gateBlock;
      }
      if (!same(current(), seen) || cardStatusOf(latestVersion(current()), seen.seenViewHash).kind !== "open") return changed;
      const reason = blockedBy(why?.());
      if (reason) return reason;
      onReceipt?.(null);
      let ok = false;
      try {
        const r = await io.post<{ cardId: string; version: number; answer: string }>(base + "/card/answer", {
          ...gitAnswerBody(answer, { cardId: card.cardId!, version: card.latest!, viewHash: seen.seenViewHash }), ...range,
        });
        ok = r?.cardId === card.cardId && r?.version === card.latest && r?.answer === answer;
        return ok ? "ok" : "lost";
      } catch (e) { return refused(e); }
      finally { onReceipt?.(ok); }
    },
    apply: async seen => {
      try {
        if (!same(current(), seen)) { refresh?.(); return changed; }
        const c = await fresh();
        const v = latestVersion(c);
        if (merge && !checkedInitialGate) {
          const gateBlock = await checkInitialGate();
          if (gateBlock) return gateBlock;
        }
        if (!same(current(), seen) || !same(c, seen) || v?.answer !== answer || v.fresh !== true) { refresh?.(); return changed; }
        const reason = blockedBy(why?.());
        if (reason) return reason;
        if (v.applied) return "ok";
        if (v.state !== "ANSWERED") return changed;
        const r = await io.post<{ cardId: string; version: number }>(base + "/card/apply", {
          cardId: card.cardId, version: card.latest, ...seen, ...range,
        });
        if (r?.cardId !== card.cardId || r?.version !== card.latest) return "lost";
        onApplied?.();
        if (!merge) refresh?.();
        return "ok";
      } catch (e) { return refused(e); }
    },
    execute: merge ? async (seen, review) => {
      try {
        let g = await gateOf();
        if (!same(current(), seen)) { refresh?.(); return changed; }
        const reason = blockedBy(why?.());
        if (reason) return reason;
        if (mergedStateOf(g)) { refresh?.(); return { status: "hold", feedback: { text: alreadyMerged } }; }
        if (!g || reviewBasis(merge) !== reviewBasis(g) || (currentTarget && currentTarget() !== merge.targetRef)) { refresh?.(); return gateChanged; }
        if (requiresHumanReview && needsHuman(g) && humanApproveWhy(g.evidence?.check) === null) {
          const reviewBlock = blockedBy(humanReviewWhy(review));
          if (reviewBlock) return reviewBlock;
          const receipt = await io.post<{ id: string }>(base + "/human-review", humanReviewBody(seenGateOf(g)!, "approve", review!.scope));
          const after = await gateOf();
          if (!receipt?.id || !after || !after.evidence?.humanReviews.some(r =>
            r.id === receipt.id && r.fresh && r.identityVerified && r.verdict === "approve")) return "lost";
          if (!sameCard(current()) || reviewBasis(g) !== reviewBasis(after, receipt.id)) { refresh?.(); return gateChanged; }
          const reasonAfterReview = blockedBy(why?.());
          if (reasonAfterReview) return reasonAfterReview;
          g = after;
        }
        if (!canSubmitMerge(g, false, false)) {
          refresh?.();
          return { status: "hold", feedback: { text: g.explain[0] ? gateReasonText(g.explain[0]) : "merge 게이트의 보류 이유를 확인해 주세요." } }; // 서버 글은 보류 이유 표를 지나요(ORB-436 가 1)
        }
        const gate = seenGateOf(g)!;
        mergeUncertain = true;
        const run = () => io.post<MergeResult>(base + "/merge", mergeBody(gate));
        const r = await (withMerge ? withMerge(gate, run) : run());
        if (r?.targetRef !== gate.target || r?.head !== gate.head || r?.base !== gate.base || r?.gateHash !== gate.gateHash || !r.newOid) return "lost";
        onMerge?.(r);
        refresh?.();
        return "ok";
      } catch (e) {
        const failure = refused(e, true);
        if (failure !== "lost" && !(e instanceof ApiError && e.hint === "MERGE_IN_PROGRESS")) mergeUncertain = false;
        refresh?.();
        return failure;
      }
    } : undefined,
    read: async seen => {
      const g = merge ? await readGate().catch(() => undefined) : undefined;
      if (mergedStateOf(g)) {
        // Moving the target branch can change the page's default base. Read the range that was actually approved.
        const pinned = await io.get<CardState>(frozenCardPath).catch(() => undefined);
        refresh?.();
        const applied = latestVersion(pinned);
        return same(pinned, seen) && applied?.answer === answer && isEffective(applied)
          ? "execute" : { reached: "unreadable", feedback: mergeUnconfirmed };
      }
      const c = await fresh();
      refresh?.();
      const v = latestVersion(c);
      const currentMatches = same(c, seen);
      if (currentMatches && v?.fresh) {
        if (v.state === "OPEN" && v.answer === null) return { reached: "none", canRetry: !why?.() };
        if (v.state === "ANSWERED" && v.answer === answer && !v.applied) return { reached: "receive", canRetry: !why?.() };
      }
      if (!currentMatches || v?.answer !== answer || !v.fresh || !v.applied) return "unreadable";
      if (!merge) return "apply";
      if (!isEffective(v) || !g || mergeUncertain) return "apply";
      const canRetry = targetStillShown() && !why?.() && reviewBasis(g) === reviewBasis(merge) && canSubmitMerge(g, false, false);
      return { reached: "execute-not-started", canRetry };
    },
  };
}
