import { confirmationChanged, freezeConfirmation, type FrozenConfirmation } from "./confirm.ts";
import type { NextStep } from "./plain.ts";

export type SeenView = Readonly<{ seenViewHash: string }>;
export type HumanReview = Readonly<{ read: boolean; scope: string }>;
export const HUMAN_REVIEW_SCOPE_MAX = 200;

export function humanReviewWhy(review: HumanReview | undefined): string | null {
  if (review?.read !== true) return "변경을 직접 읽었는지 확인해 주세요.";
  if (review.scope.trim() === "") return "읽은 범위를 적어 주세요.";
  if (review.scope.length > HUMAN_REVIEW_SCOPE_MAX) return "읽은 범위를 200자 안으로 적어 주세요.";
  return null;
}

export type OneActStep = "receive" | "apply" | "execute";
type Refusal = "stale" | "hold" | "failed";
type Feedback = { text: string; steps?: readonly NextStep[] };
export type OneActWriteResult = "ok" | "lost" | Refusal | { status: Refusal; feedback: Feedback };
type Observation = OneActStep | "none" | "execute-not-started" | "unreadable";
type Read = { reached: Observation; canRetry?: boolean; feedback?: Feedback };
export type OneActReadResult = Observation | Read;
type Write = (view: SeenView) => Promise<OneActWriteResult>;

export type OneActAction = Readonly<{
  receive: Write | "already-received";
  /** 답의 효력을 확인했을 때 "ok"를 반환한다. */
  apply: Write;
  /** "with-apply"는 기존 배포 경로에 쓴다. 적용과 요청 결과를 둘 다 확인하면 "ok"를 반환한다. */
  execute?: ((view: SeenView, review?: HumanReview) => Promise<OneActWriteResult>) | "with-apply";
  requiresHumanReview?: true;
  /**
   * 같은 카드 버전·답·행동의 기록을 조회한다. "none"은 답의 기록이 없음을 확인한 결과다.
   * "apply"는 효력 확인까지, "execute-not-started"는 대기·진행 중 실행도 없다는 근거까지 필요하다.
   * canRetry는 현재 권한·기한·게이트 등 막힌 조건이 풀렸는지 확인한 값이다.
   */
  read: (view: SeenView) => Promise<OneActReadResult>;
}>;

export type OneActState = { readonly completed: readonly OneActStep[] } & (
  | { status: "ready"; notice?: "not-recorded" }
  | { status: "lost" | "done" }
  | { status: "unreadable"; feedback?: Feedback }
  | { status: "confirming"; changed: boolean }
  | { status: "sending"; step: OneActStep }
  | { status: Refusal; step: OneActStep; feedback?: Feedback; checking?: true }
  | { status: "partial"; canResume: boolean; canExecute?: true }
);

type Attempt = {
  frozen: FrozenConfirmation<SeenView>;
  action: OneActAction;
  previous: Extract<OneActState, { status: "ready" | "partial" }>;
  review?: HumanReview;
  interruptedAt?: OneActStep;
};

const STEPS: readonly OneActStep[] = ["receive", "apply", "execute"];

/** 카드마다 하나씩 쓴다. 쓰기는 사람이 누른 뒤에 시작하고, 응답이 끊기면 읽기만 한다. */
export function createOneAct(onChange: (state: OneActState) => void) {
  let state: OneActState = { status: "ready", completed: [] };
  let attempt: Attempt | null = null;

  function update(next: OneActState) {
    state = next;
    onChange(next);
  }

  function ready(notice?: "not-recorded") {
    attempt = null;
    update(notice ? { status: "ready", completed: [], notice } : { status: "ready", completed: [] });
  }

  async function read(current: Attempt): Promise<Read> {
    try {
      const result = await current.action.read(current.frozen.v);
      return typeof result === "string" ? { reached: result } : result;
    } catch {
      return { reached: "unreadable" };
    }
  }

  function readState(current: Attempt, step: OneActStep, completed: readonly OneActStep[], { reached, canRetry, feedback }: Read): OneActState {
    if (reached === "none" && completed.length === 0) return { status: "ready", completed: [], notice: "not-recorded" };
    const count = reached === "none" || reached === "unreadable" ? 0
      : reached === "execute-not-started" ? 2 : STEPS.indexOf(reached) + 1;
    if (count === 0 || count < completed.length) {
      return { status: "unreadable", completed, ...(feedback ? { feedback } : {}) };
    }
    const required = current.action.execute ? 3 : 2;
    const observed = STEPS.slice(0, Math.min(count, required));
    if (count >= required) {
      return { status: "done", completed: observed };
    }
    const applyMayHaveExecuted = step === "apply" && current.action.execute === "with-apply";
    const canResume = reached === "receive" && step !== "execute" && !applyMayHaveExecuted && canRetry !== false;
    const canExecute = reached === "execute-not-started" && typeof current.action.execute === "function" && canRetry !== false;
    return { status: "partial", completed: observed, canResume, ...(canExecute ? { canExecute: true } : {}) };
  }

  async function recover(current: Attempt, step: OneActStep, completed: readonly OneActStep[]) {
    update({ status: "lost", completed });
    const next = readState(current, step, completed, await read(current));
    if (next.status === "ready") ready(next.notice);
    else update(next);
  }

  async function send(current: Attempt) {
    const { action, frozen, previous } = current;
    const { execute } = action;
    const writes: readonly [OneActStep, Write | undefined][] = [
      ["receive", typeof action.receive === "function" ? action.receive : undefined],
      ["apply", action.apply],
      ["execute", typeof execute === "function" ? view => execute(view, current.review) : undefined],
    ];
    let completed: readonly OneActStep[] = action.receive === "already-received" && previous.completed.length === 0
      ? ["receive"] : previous.completed;
    for (const [step, write] of writes) {
      if (!write || completed.includes(step)) continue;
      update({ status: "sending", step, completed });
      let result: OneActWriteResult;
      try {
        result = await write(frozen.v);
      } catch {
        // 예외가 오기 전에 서버가 이미 썼을 수 있다. 거절을 확인했을 때만 호출부가 실패로 분류한다.
        result = "lost";
      }
      if (result === "ok") {
        completed = [...completed, step];
        if (step === "apply" && action.execute === "with-apply") completed = [...completed, "execute"];
        continue;
      }
      current.interruptedAt = step;
      if (typeof result === "object" && result !== null) {
        update({ status: result.status, feedback: result.feedback, step, completed });
      } else if (result === "stale" || result === "hold" || result === "failed") {
        update({ status: result, step, completed });
      } else {
        await recover(current, step, completed);
      }
      return;
    }
    update({ status: "done", completed });
  }

  function cardChanged(viewHash: string | null, identityChanged = false) {
    if (state.status === "stale" && viewHash && attempt && (identityChanged || viewHash !== attempt.frozen.v.seenViewHash)) {
      ready();
      return;
    }
    if (state.status === "confirming" && !state.changed
      && confirmationChanged(attempt?.frozen ?? null, view => view.seenViewHash !== viewHash)) {
      update({ ...state, changed: true });
    }
  }

  function canResume(viewHash: string | null) {
    return state.status === "partial" && state.canResume && attempt !== null
      && viewHash === attempt.frozen.v.seenViewHash;
  }

  function canExecute(viewHash: string | null) {
    return state.status === "partial" && state.canExecute === true && viewHash === attempt?.frozen.v.seenViewHash;
  }

  return {
    get state() { return state; },
    cardChanged,
    canResume,
    canExecute,
    async press(viewHash: string | null, action: OneActAction, confirm: boolean) {
      if (state.status !== "ready" || !viewHash) return;
      attempt = { frozen: freezeConfirmation(() => Object.freeze({ seenViewHash: viewHash })), action, previous: state };
      if (confirm || action.requiresHumanReview) update({ status: "confirming", changed: false, completed: [] });
      else await send(attempt);
    },
    async confirm(viewHash: string | null, review?: HumanReview) {
      cardChanged(viewHash);
      if (state.status !== "confirming" || state.changed || attempt === null) return;
      if (attempt.action.requiresHumanReview && humanReviewWhy(review) !== null) return;
      attempt.review = review && Object.freeze({ ...review });
      await send(attempt);
    },
    cancel() {
      if (state.status === "confirming" && attempt) update(attempt.previous);
    },
    async resume(viewHash: string | null, confirm: boolean) {
      if (state.status !== "partial" || attempt === null || !canResume(viewHash)) return;
      attempt = { ...attempt, previous: state };
      if (confirm || attempt.action.requiresHumanReview) update({ status: "confirming", changed: false, completed: state.completed });
      else await send(attempt);
    },
    continueExecution(viewHash: string | null) {
      if (state.status !== "partial" || attempt === null || !canExecute(viewHash)) return;
      attempt = { ...attempt, previous: state };
      update({ status: "confirming", changed: false, completed: state.completed });
    },
    async readAgain() {
      const current = attempt;
      const before = state;
      const step = current?.interruptedAt;
      if (!current || !step) return;
      if (before.status === "unreadable" || before.status === "partial") {
        await recover(current, step, before.completed);
        return;
      }
      if ((before.status !== "stale" && before.status !== "failed" && before.status !== "hold") || before.checking) return;
      update({ ...before, checking: true });
      const observation = await read(current);
      if (attempt !== current) return;
      if (before.status === "stale" || observation.canRetry !== true
        || (before.status === "hold" && observation.reached !== "execute-not-started" && observation.reached !== "execute")) {
        update(before);
        return;
      }
      const next = readState(current, step, before.completed, observation);
      if (next.status === "ready") ready();
      else update(next.status === "unreadable" ? before : next);
    },
  };
}
