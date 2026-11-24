import { confirmationChanged, freezeConfirmation, type FrozenConfirmation } from "./confirm.ts";

export type SeenView = Readonly<{ seenViewHash: string }>;
export type OneActStep = "receive" | "apply" | "execute";
export type OneActWriteResult = "ok" | "stale" | "hold" | "failed" | "lost";
export type OneActReadResult = OneActStep | "unreadable";
type Write = (view: SeenView) => Promise<OneActWriteResult>;

export type OneActAction = Readonly<{
  receive: Write | "already-received";
  /** 답의 효력을 확인했을 때 "ok"를 반환한다. */
  apply: Write;
  /** "with-apply"는 기존 배포 경로에 쓴다. 적용과 요청 결과를 둘 다 확인하면 "ok"를 반환한다. */
  execute?: Write | "with-apply";
  /** 같은 카드 버전·답·행동의 기록을 조회한다. "apply"는 효력 확인, "execute"는 실행 결과 확인까지 필요하다. */
  read: (view: SeenView) => Promise<OneActReadResult>;
}>;

export type OneActState = { readonly completed: readonly OneActStep[] } & (
  | { status: "ready" | "lost" | "done" | "unreadable" }
  | { status: "confirming"; changed: boolean }
  | { status: "sending" | "stale" | "hold" | "failed"; step: OneActStep }
  | { status: "partial"; canResume: boolean }
);

type Attempt = {
  frozen: FrozenConfirmation<SeenView>;
  action: OneActAction;
  previous: Extract<OneActState, { status: "partial" }> | null;
};

const STEPS: readonly OneActStep[] = ["receive", "apply", "execute"];

/** 카드마다 하나씩 쓴다. 쓰기는 사람이 누른 뒤에 시작하고, 응답이 끊기면 읽기만 한다. */
export function createOneAct(onChange: (state: OneActState) => void) {
  let state: OneActState = { status: "ready", completed: [] };
  let attempt: Attempt | null = null;
  let interruptedAt: OneActStep | null = null;

  function update(next: OneActState) {
    state = next;
    onChange(next);
  }

  async function recover(current: Attempt, step: OneActStep, completed: readonly OneActStep[]) {
    update({ status: "lost", completed });
    let reached: OneActReadResult;
    try {
      reached = await current.action.read(current.frozen.v);
    } catch {
      reached = "unreadable";
    }
    const count = reached === "unreadable" ? 0 : STEPS.indexOf(reached) + 1;
    if (count === 0 || count < completed.length) {
      update({ status: "unreadable", completed });
      return;
    }
    const required = current.action.execute ? 3 : 2;
    const observed = STEPS.slice(0, Math.min(count, required));
    if (count >= required) {
      update({ status: "done", completed: observed });
      return;
    }
    const applyMayHaveExecuted = step === "apply" && current.action.execute === "with-apply";
    update({ status: "partial", completed: observed, canResume: reached === "receive" && step !== "execute" && !applyMayHaveExecuted });
  }

  async function send(current: Attempt) {
    const { action, frozen, previous } = current;
    const writes: readonly [OneActStep, Write | undefined][] = [
      ["receive", typeof action.receive === "function" && !previous ? action.receive : undefined],
      ["apply", action.apply],
      ["execute", typeof action.execute === "function" ? action.execute : undefined],
    ];
    let completed: readonly OneActStep[] = writes[0]?.[1] ? [] : ["receive"];
    for (const [step, write] of writes) {
      if (!write) continue;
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
      } else if (result === "stale" || result === "hold" || result === "failed") {
        update({ status: result, step, completed });
        return;
      } else {
        interruptedAt = step;
        await recover(current, step, completed);
        return;
      }
    }
    update({ status: "done", completed });
  }

  function cardChanged(viewHash: string | null) {
    if (state.status === "confirming" && !state.changed
      && confirmationChanged(attempt?.frozen ?? null, view => view.seenViewHash !== viewHash)) {
      update({ ...state, changed: true });
    }
  }

  function canResume(viewHash: string | null) {
    return state.status === "partial" && state.canResume && attempt !== null
      && viewHash === attempt.frozen.v.seenViewHash;
  }

  return {
    get state() { return state; },
    cardChanged,
    canResume,
    async press(viewHash: string | null, action: OneActAction, confirm: boolean) {
      if (state.status !== "ready" || !viewHash) return;
      attempt = { frozen: freezeConfirmation(() => Object.freeze({ seenViewHash: viewHash })), action, previous: null };
      if (confirm) update({ status: "confirming", changed: false, completed: [] });
      else await send(attempt);
    },
    async confirm(viewHash: string | null) {
      cardChanged(viewHash);
      if (state.status !== "confirming" || state.changed || attempt === null) return;
      await send(attempt);
    },
    cancel() {
      if (state.status !== "confirming") return;
      update(attempt?.previous ?? { status: "ready", completed: [] });
    },
    async resume(viewHash: string | null, confirm: boolean) {
      if (state.status !== "partial" || attempt === null || !canResume(viewHash)) return;
      attempt = { ...attempt, previous: state };
      if (confirm) update({ status: "confirming", changed: false, completed: state.completed });
      else await send(attempt);
    },
    async readAgain() {
      if ((state.status !== "unreadable" && state.status !== "partial") || attempt === null || interruptedAt === null) return;
      await recover(attempt, interruptedAt, state.completed);
    },
  };
}
