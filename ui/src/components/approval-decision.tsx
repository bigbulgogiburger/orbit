import { useEffect, useRef, useState } from "react";
import { When } from "@/components/common";
import { DecidePanel, type OneActChoice } from "@/components/one-act";
import { useApi, useNow } from "@/hooks/use-api";
import { enc, get, NETWORK_ERROR_TEXT, post, ApiError } from "@/lib/api";
import { effectText, reasonText, timeConfirmText } from "@/lib/card-text";
import { deployRequestBody } from "@/lib/deploy-text";
import { applyRoleBlock } from "@/lib/decision";
import { ANSWER, recommendLine } from "@/lib/labels";
import { approvalAction, approvalDecisionWhy, ESTOP_DECISION_REASON, observeBudgetBlock, type ObserveBudgetPolicy } from "@/lib/one-act-card";
import type { OneActState, OneActWriteResult } from "@/lib/one-act";
import { answererText, applierText } from "@/lib/permissions";
import { sessionStore, showFail, useStore } from "@/lib/store";
import type { Approval, Deployment } from "@/lib/types";

export function DecisionTimes({ received, applied, observed }: { received?: string | null; applied?: string | null; observed?: boolean }) {
  if (!received && !applied) return null;
  return <p className="tnum flex flex-wrap gap-x-2 text-xs text-muted-foreground">
    {observed && <span>화면에서 확인한 때</span>}
    {received && <When iso={received} prefix="접수 " />}
    {applied && <When iso={applied} prefix="적용 " />}
  </p>;
}

export function useObserveExecutionBlock(card: Approval, enabled: boolean) {
  const needsBudget = enabled && !!card.projectId;
  const budget = useApi<{ policies: ObserveBudgetPolicy[] }>(needsBudget ? "/api/budget" : null);
  const sources = useApi<{ sources: { id: string; agentId: string }[] }>(needsBudget ? "/api/observe/sources?projectId=" + enc(card.projectId!) : null);
  const agent = sources.data?.sources.find(s => s.id === card.payload?.sourceId)?.agentId;
  if (!enabled) return { reason: null };
  if (!needsBudget) return { reason: "명령을 실행할 프로젝트를 확인하지 못했어요." };
  if (budget.error || sources.error) return {
    reason: "서버 명령의 예산을 읽지 못했어요. 다시 읽어 주세요.",
    retry: () => { budget.reload(); sources.reload(); },
  };
  if (!budget.data || !sources.data) return { reason: "서버 명령의 예산을 확인하고 있어요." };
  return { reason: !agent ? "명령을 실행할 서버를 확인하지 못했어요." : observeBudgetBlock(budget.data.policies, card.projectId!, agent) };
}

export function ApprovalDecision({ card, estop, refresh, targetName, endedReasonId, onReceipt, onDeployment, onStateChange }: {
  card: Approval;
  estop?: boolean;
  refresh: () => void;
  targetName?: string;
  /** 끝난(만료·대체) 카드의 이유를 화면이 띠에 이미 보였으면 그 글의 id - 버튼은 그 글을 가리키고 이유를 다시 쓰지 않아요(#528). */
  endedReasonId?: string;
  onReceipt?: (sending: boolean, ok?: boolean) => void;
  onDeployment?: (deployment: Deployment) => void;
  onStateChange?: (state: OneActState) => void;
}) {
  const session = useStore(sessionStore);
  const now = useNow();
  const [observed, setObserved] = useState<Approval>();
  const pendingRefusal = useRef<{ error: ApiError; feedback: Extract<OneActWriteResult, { feedback: unknown }>["feedback"] } | undefined>(undefined);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const pending = pendingRefusal.current;
      pendingRefusal.current = undefined;
      if (pending) showFail(pending.error);
    };
  }, []);
  const answer = card.answer ?? (card.options.some(o => o.answer === "approve") ? "approve" : card.recommend ?? card.options[0]?.answer ?? "");
  const deploy = card.kind === "deploy" && answer === "approve";
  const observe = card.kind === "observe-action" && answer === "approve";
  const skill = card.kind === "skill-activate" && answer === "approve";
  const timeConfirm = card.kind === "time-confirm" && answer === "approve";
  const { reason: executionBlock, retry } = useObserveExecutionBlock(card, observe && card.canApply === true && session?.person.role !== "viewer");
  const live = useRef({ card, estop, executionBlock, role: session?.person.role });
  live.current = { card, estop, executionBlock, role: session?.person.role };
  const deployTitleSuffix = ": Jenkins 배포 요청";
  const target = targetName ?? (card.title?.endsWith(deployTitleSuffix) ? card.title.slice(0, -deployTitleSuffix.length) : "선택한 대상");
  const followUp = deploy ? {
    label: "배포 요청", title: `${target}에 배포를 요청할까요?`, body: deployRequestBody(card),
  } : observe ? {
    label: "한 번 실행", title: "지금 서버에서 한 번 실행할까요?", body: "서버 명령 실행은 되돌릴 수 없어요.",
  } : timeConfirm ? {
    label: "확정", title: "공수 기록을 확정할까요?", body: `${timeConfirmText(card.payload, card.status === "answered" ? card.answeredBy : session?.person.id, session?.person.id)}확정한 공수 기록은 고칠 수 없어요.`,
  } : undefined;
  const execLabel = observe ? "지금 한 번 실행" : "";
  const primaryLabel = card.status === "answered" ? "이어서 적용"
    : deploy ? `승인하고 ${target}에 배포 요청` : observe ? "승인하고 지금 한 번 실행"
      : skill ? "켜기" : answer === "approve" ? "승인하고 적용" : ANSWER[answer] ?? "답 적용";
  const reasonFor = (a: Approval, value: string, applyOnly: boolean, time: number) => {
    const reason = approvalDecisionWhy(a, value, {
      now: time, viewer: live.current.role === "viewer", roleBlock: applyRoleBlock(a.kind, live.current.role),
      estop: live.current.estop, executionBlock: live.current.executionBlock, applyOnly,
    });
    if (reason === null) return null;
    if (a.canApply !== true || live.current.role === "viewer") return `${reason} ${applierText(a.kind, a.projectId)}에게 부탁해 주세요.`;
    if (a.status === "open" && a.canAnswer !== true) return `${reason} ${answererText(a.answerBy, a.projectId)}에게 부탁해 주세요.`;
    return reason;
  };
  const choice = (value: string, label: string, applyOnly: boolean): OneActChoice => {
    let disconnected = false;
    const mode = applyOnly || value !== "approve" ? undefined : deploy ? "deploy" : observe ? "observe" : undefined;
    const record = { step: "receive", text: value === "approve" ? "승인을 기록해요" : "답을 기록해요" } as const;
    const selectedEffect = card.options.find(option => option.answer === value)?.effect;
    const apply = { step: "apply", text: mode === "deploy" ? "커밋과 배포 설정을 다시 확인해요"
      : skill && value === "approve" ? "꾸러미가 그대로면 스킬을 켜요"
        : timeConfirm && value === "approve" ? "이 카드에서 승인한 사람의 기록을 뺀 뒤 남은 기록을 확정해요."
        : mode === undefined && selectedEffect ? effectText(selectedEffect) : "조건이 그대로면 답을 적용해요" } as const;
    const effect = { step: "execute", text: mode === "deploy" ? "Jenkins에 한 번 요청해요" : "서버 명령을 한 번 실행해요" } as const;
    return {
      label,
      plan: mode ? (card.status === "answered" ? [apply, effect] : [record, apply, effect]) : (card.status === "answered" ? [apply] : [record, apply]),
      disabledReason: !value ? "답을 읽지 못했어요." : reasonFor(card, value, applyOnly, now),
      done: value !== "approve" ? { title: value === "hold" ? "보류를 기록했어요." : "선택한 답을 기록했어요.", tone: "warn" } : undefined,
      executeOnly: mode === "observe" && followUp ? { label: execLabel, confirm: followUp } : undefined,
      disconnectedOnReceipt: () => disconnected,
      action: approvalAction({
        card, answer: value, mode, current: () => live.current.card,
        why: a => reasonFor(a, value, applyOnly, Date.now()), onReceipt, onCard: setObserved, onDeployment, refresh,
        onDeployRefusal: (error, { feedback }) => {
          if (mounted.current) pendingRefusal.current = { error, feedback };
          else showFail(error);
        },
      }, {
        get,
        post: async <T,>(path: string, body?: unknown) => {
          try {
            return await post<T>(path, body);
          } catch (error) {
            if (path.endsWith("/answer") && error instanceof Error && !(error instanceof ApiError) && error.message === NETWORK_ERROR_TEXT) {
              disconnected = true;
            }
            throw error;
          }
        },
      }),
    };
  };
  const defer = card.status === "open" && answer !== "hold" && card.options.some(o => o.answer === "hold") ? choice("hold", "보류", true) : undefined;
  const reject = card.status === "open" && answer !== "reject" && card.options.some(o => o.answer === "reject") ? choice("reject", "거절", true) : undefined;
  const primary = choice(answer, primaryLabel, false);
  const record = observed?.id === card.id && observed.version === card.version && !card.appliedAt ? observed : card;
  const endedWhyId = card.status === "expired" || card.status === "superseded" ? endedReasonId : undefined;
  return <section id="answer-card" tabIndex={-1} aria-label="답하기">
    <DecidePanel viewHash={card.viewHash} confirmationId={JSON.stringify([card.id, card.cardId, card.version])} hideReady={card.status === "applied"}
      primary={{ ...primary, confirm: followUp }} disabledReason={session?.person.role === "viewer" || endedWhyId ? primary.disabledReason : undefined} disabledReasonId={endedWhyId}
      canReleaseStop={session?.person.role === "owner" && primary.disabledReason === ESTOP_DECISION_REASON}
      defer={defer} reject={reject}
      applyOnly={observe && card.status === "open" ? choice("approve", "승인만 해 두기 · 실행은 나중에", true) : undefined}
      recommendation={card.status === "open" && card.recommend
        ? { label: recommendLine(ANSWER[card.recommend] ?? card.recommend), reason: reasonText(effectText(card.options.find(option => option.answer === card.recommend)?.effect ?? "")) } : undefined}
      resultCopy={{ done: { title: deploy ? "배포 요청을 보냈어요." : observe ? "선택한 일을 마쳤어요." : "답을 적용했어요." } }}
      onStateChange={onStateChange}
      onResultShown={state => {
        if (state.status === "failed" && pendingRefusal.current?.feedback === state.feedback) pendingRefusal.current = undefined;
      }}
      resultDetails={<DecisionTimes received={record.answeredAt} applied={record.appliedAt} />}
    />
    {retry && <button type="button" className="mt-2 text-xs text-primary underline" onClick={retry}>예산 다시 읽기</button>}
  </section>;
}
