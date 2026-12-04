import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Notice, Why } from "@/components/common";
import { OrbitTrack, type OrbitTrackProps } from "@/components/orbit-track";
import { createOneAct, HUMAN_REVIEW_SCOPE_MAX, humanReviewWhy, type HumanReview, type OneActAction, type OneActState, type OneActStep } from "@/lib/one-act";
import type { ConfirmText } from "@/lib/confirm";
import { SESSION_CHANGED_REASON } from "@/lib/session-change";
import { sessionChangeStore, useStore } from "@/lib/store";

type PlanLine = { step: OneActStep; text: ReactNode };
type Plan = readonly [PlanLine] | readonly [PlanLine, PlanLine] | readonly [PlanLine, PlanLine, PlanLine];
export type OneActChoice = {
  label: string;
  plan: Plan;
  action: OneActAction;
  busyLabel?: string;
  disabledReason?: string | null;
  done?: ResultCopy;
  disconnectedOnReceipt?: () => boolean;
  executeOnly?: { label: string; confirm: ConfirmText };
};
type ResultStatus = Exclude<OneActState["status"], "ready" | "confirming" | "sending">;
type ResultCopy = { title: string; detail?: string; tone?: "ok" | "warn" };
type ChoiceSlot = "primary" | "defer" | "reject" | "applyOnly";
export type ConfirmationEvidence = { scope: string; checks: string; review: string };
type ConfirmationView = { viewHash: string | null; id?: string; gateHash?: string; evidence?: ConfirmationEvidence };

type OneActProps = {
  viewHash: string | null;
  primary: OneActChoice & { confirm?: ConfirmText };
  defer?: OneActChoice;
  reject?: OneActChoice;
  applyOnly?: OneActChoice;
  hideReady?: boolean;
  confirmationId?: string;
  confirmationGateHash?: string;
  confirmationEvidence?: ConfirmationEvidence;
  confirmationPending?: boolean;
  checkConfirmation?: () => Promise<ConfirmationView>;
  onReviewChange?: () => void;
  canReleaseStop?: boolean;
  onStateChange?: (state: OneActState) => void;
  disabledReason?: string | null;
  disabledReasonId?: string;
  recommendation?: { label: string; reason: string };
  resultCopy?: Partial<Record<ResultStatus, ResultCopy>>;
  resultDetails?: ReactNode;
  resultActions?: (state: OneActState) => ReactNode;
  onResultShown?: (state: OneActState) => void;
};

const RESULT_COPY: Record<ResultStatus, ResultCopy> = {
  done: { title: "선택한 일을 마쳤어요." },
  stale: { title: "카드가 바뀌어서 멈췄어요.", detail: "바뀐 내용을 보고 다시 정해 주세요." },
  hold: { title: "여기서 멈췄어요.", detail: "막힌 이유를 확인해 주세요." },
  partial: { title: "답만 기록됐어요.", detail: "바뀐 게 없는지 다시 확인한 뒤 적용할 수 있어요." },
  lost: { title: "응답이 끊겼어요.", detail: "어디까지 됐는지 다시 읽고 있어요." },
  unreadable: { title: "어디까지 됐는지 확인하지 못했어요.", detail: "다시 읽기로 확인해 주세요." },
  failed: { title: "선택한 일을 마치지 못했어요.", detail: "다시 읽어 지금 할 수 있는지 확인해 주세요." },
};
const NOT_RECORDED_COPY: ResultCopy = { title: "기록되지 않았어요. 카드를 확인하고 다시 눌러 주세요." };
const NOT_RECORDED_NETWORK_COPY: ResultCopy = { title: "연결이 끊겨 기록되지 않았어요. 다시 연결되면 한 번 더 눌러 주세요." };
const CAN_EXECUTE_COPY = { title: "답을 적용했어요.", detail: "실행 전이에요. 확인한 뒤 실행할 수 있어요." };
const APPLIED_PARTIAL_COPY = { title: "답을 적용했어요.", detail: "그다음 일의 결과는 아직 확인하지 못했어요." };
const APPLIED_CHANGED_COPY = { title: "답을 적용했어요.", detail: "카드가 바뀌었어요. 바뀐 내용을 확인해 주세요." };
const CHANGED_PARTIAL_COPY = { title: "답만 기록됐어요.", detail: "카드가 바뀌었어요. 바뀐 내용을 보고 다시 정해 주세요." };
const UNCERTAIN_PARTIAL_COPY = { title: "답이 기록됐어요.", detail: "그다음 일의 결과는 아직 확인하지 못했어요." };
const EMPTY_REVIEW: HumanReview = { read: false, scope: "" };

function viewChanged(before: ConfirmationView | undefined, after: ConfirmationView): boolean {
  return (after.viewHash !== null && before?.viewHash !== after.viewHash) ||
    (after.id !== undefined && before?.id !== after.id) ||
    (after.gateHash !== undefined && before?.gateHash !== after.gateHash);
}

function evidenceChange(before: ConfirmationView | undefined, after: ConfirmationView): string {
  if (before?.evidence && after.evidence) {
    const { scope, checks, review } = before.evidence;
    if (scope !== after.evidence.scope) return "변경 범위가 바뀌었어요.";
    const checked = checks !== after.evidence.checks;
    const reviewed = review !== after.evidence.review;
    if (checked && reviewed) return "검사와 리뷰 기록이 바뀌었어요.";
    if (checked) return "검사 기록이나 정책이 바뀌었어요.";
    if (reviewed) return "AI 리뷰나 사람 검토 기록이 바뀌었어요.";
  }
  if (after.id !== undefined && before?.id !== after.id) return "카드의 버전이나 merge 대상이 바뀌었어요.";
  if (after.gateHash !== undefined && before?.gateHash !== after.gateHash) return "merge 판정이 바뀌었어요.";
  return "카드에 담긴 근거가 바뀌었어요.";
}

function PlanList({ plan, state }: { plan: readonly PlanLine[]; state?: OneActState }) {
  return (
    <ol className="space-y-1.5">
      {plan.map(({ step, text }, index) => {
        const complete = state?.completed.includes(step);
        const current = state?.status === "sending" && state.step === step;
        const failed = (state?.status === "stale" || state?.status === "hold" || state?.status === "failed") && state.step === step;
        return (
          <li key={index} aria-current={current ? "step" : undefined} className="flex items-start gap-2 text-[13px] leading-[18px]">
            <span aria-hidden="true" className={cn("flex size-[18px] shrink-0 items-center justify-center rounded-full border border-current text-xs text-muted-foreground",
              complete && "text-ok", current && "bg-live-soft text-live", failed && "text-bad")}>
              {complete ? "✓" : failed ? "×" : index + 1}
            </span>
            <span className="sr-only">{complete ? "마쳤어요. " : failed ? "멈췄어요. " : ""}</span>
            <span className="min-w-0 wrap-break-word">{text}</span>
          </li>
        );
      })}
    </ol>
  );
}

/** 같은 카드의 내용을 다시 읽는 동안 이 부품을 유지한다. 새 카드에는 새 부품을 쓴다. */
export function OneAct({
  viewHash, primary, defer, reject, applyOnly, disabledReason, disabledReasonId, recommendation, resultCopy, resultDetails, resultActions,
  onResultShown, hideReady, confirmationId, confirmationGateHash, confirmationEvidence, confirmationPending = false, checkConfirmation, onReviewChange,
  canReleaseStop, onStateChange,
}: OneActProps) {
  const [state, setState] = useState<OneActState>({ status: "ready", completed: [] });
  const [machine] = useState(() => createOneAct(next => { setState(next); onStateChange?.(next); }));
  const [selection, setSelection] = useState<{ slot: ChoiceSlot; choice: OneActChoice; confirm?: ConfirmText; seen: ConfirmationView } | null>(null);
  const [checkedView, setCheckedView] = useState<ConfirmationView>();
  const [readingStale, setReadingStale] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [humanReview, setHumanReview] = useState(EMPTY_REVIEW);
  const localReasonId = useId();
  const reviewId = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const resumeButton = useRef<HTMLButtonElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const viewChangeClicked = useRef(false);
  const checkLatest = useRef(checkConfirmation);
  checkLatest.current = checkConfirmation;
  const sessionChanged = useStore(sessionChangeStore) !== null;
  const sharedReasonId = !sessionChanged && disabledReason ? disabledReasonId : undefined;
  const reasonId = sharedReasonId ?? localReasonId;
  const reason = sessionChanged ? SESSION_CHANGED_REASON : disabledReason ?? (!viewHash ? "카드를 다시 읽어 주세요." : null);
  const ready = state.status === "ready";
  const asking = state.status === "confirming";
  const sending = state.status === "sending";
  const status = state.status;
  const refusal = status === "stale" || status === "hold" || status === "failed" ? state : null;
  const checking = refusal?.checking === true;
  const busy = sending || status === "lost" || checking;
  const choice = ready ? primary : selection?.choice ?? primary;
  const confirm = selection?.confirm;
  const primaryReason = reason ?? primary.disabledReason;
  const selectedChoice = selection && { primary, defer, reject, applyOnly }[selection.slot];
  const activeReason = ready ? primaryReason : reason ?? (selectedChoice ?? choice).disabledReason;
  const currentView: ConfirmationView = { viewHash, id: confirmationId, gateHash: confirmationGateHash, evidence: confirmationEvidence };
  const seen = selection?.seen;
  const reviewView = asking && checkedView ? checkedView : currentView;
  const changed = asking && (state.changed || viewChanged(seen, reviewView));
  const staleAwaitingRead = status === "stale" && confirm !== undefined && !readingStale;
  const confirmHash = asking ? changed ? null : seen?.viewHash ?? null : staleAwaitingRead ? null : viewHash;
  const refreshedIdentity = readingStale && viewChanged(seen, currentView);
  const needsReview = choice.action.requiresHumanReview === true;
  const reviewReason = needsReview ? humanReviewWhy(humanReview) : null;
  const confirmBlocked = changed || !viewHash || Boolean(activeReason || reviewReason);
  const canResume = machine.canResume(viewHash);
  const resumeChanged = state.status === "partial" && state.canResume && !canResume;
  const canExecute = machine.canExecute(viewHash);
  const execution = canExecute ? choice.executeOnly : undefined;
  let partialCopy: ResultCopy | undefined;
  if (state.status === "partial") {
    if (execution) partialCopy = CAN_EXECUTE_COPY;
    else if (state.canExecute && !canExecute) partialCopy = APPLIED_CHANGED_COPY;
    else if (state.completed.includes("apply")) partialCopy = APPLIED_PARTIAL_COPY;
    else if (resumeChanged) partialCopy = CHANGED_PARTIAL_COPY;
    else if (!state.canResume) partialCopy = UNCERTAIN_PARTIAL_COPY;
  }
  const notRecorded = selection?.choice.disconnectedOnReceipt?.() ? NOT_RECORDED_NETWORK_COPY : NOT_RECORDED_COPY;
  const copy: ResultCopy | undefined = status === "ready" ? state.notice === "not-recorded" ? notRecorded : undefined
    : status === "confirming" || status === "sending" ? undefined
      : status === "unreadable" && state.feedback ? { title: state.feedback.text } :
        (status === "done" ? choice.done : undefined) ?? resultCopy?.[status] ?? partialCopy ?? RESULT_COPY[status];

  useLayoutEffect(() => machine.cardChanged(confirmHash, refreshedIdentity), [machine, confirmHash, refreshedIdentity, status]);
  useEffect(() => {
    if (!asking || changed || !confirmationPending || !checkLatest.current) return;
    let open = true;
    void checkLatest.current().then(next => {
      if (open && next.viewHash && viewChanged(seen, next)) setCheckedView(next);
    }, () => {});
    return () => { open = false; };
  }, [asking, changed, confirmationPending, seen]);
  useLayoutEffect(() => {
    if (!copy || !resultRef.current) return;
    if (document.activeElement === document.body || document.activeElement === opener.current) {
      resultRef.current.focus();
    }
  }, [copy]);
  useLayoutEffect(() => {
    if (copy && resultRef.current) onResultShown?.(state);
  }, [copy, state, onResultShown]);
  useEffect(() => {
    setElapsed(0);
    if (!sending) return;
    const start = Date.now();
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [sending]);

  function press(next: OneActChoice, slot: ChoiceSlot, button: HTMLButtonElement, config?: ConfirmText) {
    if (reason || next.disabledReason || machine.state.status !== "ready") return;
    opener.current = button;
    setCheckedView(undefined);
    setReadingStale(false);
    setHumanReview(EMPTY_REVIEW);
    setSelection({ slot, choice: next, confirm: config, seen: currentView });
    void machine.press(viewHash, next.action, config !== undefined);
  }

  const completed = new Set(state.completed);
  const remaining = choice.plan.filter(line => !completed.has(line.step));
  if (hideReady && ready && !copy) return null;
  return (
    <div className="min-w-0 space-y-2">
      {(ready || asking) && recommendation && (
        <div className="space-y-1 pb-1.5">
          <p className="text-sm font-semibold">추천 {recommendation.label}</p>
          {/* 추천 이유가 아래 「누르면 이렇게 돼요」 단계 글과 같으면 한 번만 보여요(#528). 다른 답을 고르면 계획이 바뀌어 다시 보여요 */}
          {recommendation.reason && !choice.plan.some((line) => line.text === recommendation.reason) // GUARD:orb528-rec
            && <p className="text-[13px] leading-[18px] text-muted-foreground">{recommendation.reason}</p>}
        </div>
      )}
      {state.status !== "done" && <div className="space-y-1.5 rounded-lg bg-muted px-3 py-2.5">
        <p className="text-xs text-muted-foreground">누르면 이렇게 돼요</p>
        <PlanList plan={choice.plan} state={state} />
      </div>}
      {(ready || asking || sending) && (
        <Button type="button" size="lg" className="h-10 w-full whitespace-normal aria-disabled:opacity-50"
          disabled={Boolean(primaryReason)} aria-disabled={sending || undefined} aria-busy={sending || undefined}
          aria-describedby={primaryReason ? reasonId : undefined} aria-haspopup={primary.confirm ? "dialog" : undefined}
          onClick={e => press(primary, "primary", e.currentTarget, primary.confirm)}>
          {sending ? choice.busyLabel ?? "보내는 중…" : primary.label}
          {sending && elapsed >= 2 && <span aria-hidden="true" className="tnum inline-block w-[5ch] shrink-0 text-right">{elapsed}초</span>}
        </Button>
      )}
      {!sharedReasonId && <Why id={reasonId} why={activeReason} className="text-sm text-foreground" />}
      {activeReason && canReleaseStop && <a href="#/heartbeat" className="text-sm font-medium text-primary underline">하트비트에서 풀기</a>}
      {sending && <p role="status" className="text-xs text-muted-foreground">보냈어요. 이제는 멈출 수 없어서 결과를 기다려요.</p>}
      {ready && (defer || reject) && (
        <div className="flex gap-2">
          {[defer, reject].map((item, index) => item && <div key={item.label} className="min-w-0 flex-1">
            <Button type="button" variant="outline" className="w-full whitespace-normal"
              disabled={Boolean(reason ?? item.disabledReason)} aria-describedby={reason ? reasonId : item.disabledReason ? reasonId + index : undefined}
              onClick={e => press(item, index === 0 ? "defer" : "reject", e.currentTarget)}>{item.label}</Button>
            {!reason && <Why id={reasonId + index} why={item.disabledReason}/>}
          </div>)}
        </div>
      )}
      {ready && applyOnly && (
        <Button type="button" variant="link" className="h-auto min-h-6 min-w-6 p-0 text-left text-xs whitespace-normal"
          disabled={Boolean(reason ?? applyOnly.disabledReason)} aria-describedby={reason ? reasonId : applyOnly.disabledReason ? reasonId + "-apply" : undefined}
          onClick={e => press(applyOnly, "applyOnly", e.currentTarget)}>{applyOnly.label}</Button>
      )}
      {ready && !reason && applyOnly && <Why id={reasonId + "-apply"} why={applyOnly.disabledReason}/>}
      {ready && (defer || reject) && <p className="text-xs text-muted-foreground">보류 · 거절은 바로 기록돼요. 되돌리려면 새 카드로 다시 정해요.</p>}
      {copy && (
        <div ref={resultRef} tabIndex={-1} className={cn("space-y-2 rounded-lg p-3 text-sm",
          state.status === "done" && copy.tone !== "warn" ? "bg-ok-soft" : state.status === "failed" ? "bg-bad-soft" : state.status === "lost" ? "bg-muted" : "bg-warn-soft")}>
          <div role={state.status === "stale" || state.status === "failed" ? "alert" : "status"}>
            <p className="font-semibold">{copy.title}</p>
            {refusal
              ? <Why why={refusal.feedback?.text ?? copy.detail} />
              : copy.detail && <p className="text-muted-foreground">{copy.detail}</p>}
          </div>
          {refusal?.feedback?.steps?.map(step => <a key={step.href} href={step.href} className="mr-2 underline">{step.text}</a>)}
          {canResume && (
            <Button ref={resumeButton} type="button" size="sm" disabled={Boolean(activeReason)} aria-describedby={activeReason ? reasonId : undefined}
              aria-haspopup={confirm ? "dialog" : undefined}
              onClick={e => {
                if (activeReason) return;
                opener.current = e.currentTarget;
                setCheckedView(undefined);
                setHumanReview(EMPTY_REVIEW);
                setSelection({ slot: selection?.slot ?? "primary", choice, confirm, seen: currentView });
                void machine.resume(viewHash, confirm !== undefined);
              }}>이어서 적용</Button>
          )}
          {execution && (
            <Button ref={resumeButton} type="button" size="lg" className="w-full whitespace-normal"
              disabled={Boolean(activeReason)} aria-describedby={activeReason ? reasonId : undefined} aria-haspopup="dialog"
              onClick={e => {
                if (activeReason || !machine.canExecute(viewHash)) return;
                opener.current = e.currentTarget;
                setCheckedView(undefined);
                setHumanReview(EMPTY_REVIEW);
                setSelection({ slot: selection?.slot ?? "primary", choice, confirm: execution.confirm, seen: currentView });
                machine.continueExecution(viewHash);
              }}>{execution.label}</Button>
          )}
          {!sessionChanged && (refusal || state.status === "partial" || state.status === "unreadable") && (
            <Button type="button" variant="outline" size="sm" disabled={checking} aria-busy={checking || undefined}
              onClick={() => {
                if (state.status === "stale") setReadingStale(true);
                void machine.readAgain();
              }}>
              {checking ? "읽는 중…" : state.status === "stale" ? "바뀐 내용 보기" : "다시 읽기"}
            </Button>
          )}
          {resultDetails}
          {!busy && (refusal || status === "done" || canResume || execution) && resultActions?.(state)}
        </div>
      )}
      {confirm && (
        <AlertDialog open={asking} onOpenChange={open => { if (!open) machine.cancel(); }}>
          <AlertDialogContent className="w-[calc(100%-2rem)] gap-3 rounded-[10px] p-4 data-[size=default]:max-w-[440px] min-[480px]:p-5 data-[size=default]:sm:max-w-[440px]"
            onCloseAutoFocus={e => {
              e.preventDefault();
              if (viewChangeClicked.current) {
                viewChangeClicked.current = false;
                return;
              }
              const canceled = machine.state.status === "ready" || machine.state.status === "partial";
              const previous = opener.current?.isConnected ? opener.current : resumeButton.current;
              const target = canceled ? previous ?? resultRef.current : resultRef.current;
              target?.focus();
            }}>
            <AlertDialogHeader className="gap-2 text-left">
              <AlertDialogTitle>{confirm.title}</AlertDialogTitle>
              <AlertDialogDescription className="text-pretty">{confirm.body}</AlertDialogDescription>
            </AlertDialogHeader>
            <div className="rounded-lg bg-muted px-3 py-2.5"><PlanList plan={remaining} /></div>
            {needsReview && !changed && <div className="space-y-2 text-sm">
              <label htmlFor={reviewId + "-read"} className="flex min-h-8 items-center gap-2">
                <Checkbox id={reviewId + "-read"} checked={humanReview.read}
                  onCheckedChange={read => setHumanReview(previous => ({ ...previous, read: read === true }))} />
                변경을 직접 읽었어요
              </label>
              <label htmlFor={reviewId + "-scope"} className="block">읽은 범위</label>
              <Input id={reviewId + "-scope"} value={humanReview.scope} maxLength={HUMAN_REVIEW_SCOPE_MAX}
                onChange={e => {
                  const scope = e.target.value;
                  setHumanReview(previous => ({ ...previous, scope }));
                }} />
            </div>}
            {changed && <Notice tone="warn">
              <b>카드가 바뀌어서 멈췄어요.</b>
              <p>{evidenceChange(seen, reviewView)}</p>
            </Notice>}
            {!changed && <Why id={reviewId + "-reason"} why={activeReason ?? reviewReason} />}
            <AlertDialogFooter className="grid grid-cols-2 min-[480px]:flex min-[480px]:justify-end">
              <AlertDialogCancel onClick={changed && onReviewChange ? () => {
                viewChangeClicked.current = true;
                onReviewChange();
              } : undefined}>{changed ? "바뀐 내용 보기" : "취소"}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" disabled={!asking || confirmBlocked}
                aria-describedby={!changed && (activeReason || reviewReason) ? reviewId + "-reason" : undefined}
                onClick={e => {
                  if (confirmBlocked || machine.state.status !== "confirming" || machine.state.changed) {
                    e.preventDefault();
                    return;
                  }
                  machine.cardChanged(confirmHash);
                  if (machine.state.changed) e.preventDefault();
                  else void machine.confirm(confirmHash, needsReview ? humanReview : undefined);
                }}>{confirm.label}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

export function DecidePanel({ path, ...action }: OneActProps & { path?: OrbitTrackProps["steps"] }) {
  return (
    <section aria-label="결정" className="surface min-w-0 space-y-3.5 rounded-[10px] p-4 empty:hidden min-[960px]:sticky min-[960px]:top-[72px] min-[960px]:w-[340px]">
      {path && (
        <div className="space-y-1.5 border-b pb-2">
          <p className="text-xs text-muted-foreground">이 변경이 지나는 길</p>
          <OrbitTrack steps={path} variant="labels" />
        </div>
      )}
      <OneAct {...action} />
    </section>
  );
}
