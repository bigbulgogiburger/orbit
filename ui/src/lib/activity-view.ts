import { activityStageText, activityTiming, activityVisible } from "./activity.ts";
import type { ActivityEntry, ActivityKind, ActivityRun, ActivityStage, ActivityState } from "./activity.ts";
import { SHARED_STATUS, STATE, type StateMeta, type ToneName } from "./labels.ts";
import { isCode, outcomeLabel, runBadge, runKindLabel, runLine, statusOnlyText, withoutSandboxNote } from "./run-text.ts";

export type ActivityViewState = ActivityState | "busy" | "waiting" | "ended" | "failed" | "cancelled" | "held";
export type ActivityViewOptions = {
  connected: boolean;
  /** Optional outcome from the same run in the execution record. Only known codes are rendered. */
  outcome?: string | null;
  modelResult?: "failed" | "stop-unknown";
  /**
   * 같은 실행의 기록 표지(실행 기록 줄의 runBadge, ORB-536-1). 없거나 null 이면(기록을 받지 않는 곳 · 아직 못 읽음 · 60건 밖)
   * 기록과 표지가 갈리는 위임 · 리뷰의 끝은 '결과 확인 전' - 모름은 성공이 아니다.
   */
  badge?: string | null;
};

/** 활동 줄이 읽는 실행 기록 칸(/api/runs 한 줄). */
export type ActivityRecord = {
  kind: string; status: string; refs?: Record<string, unknown> | null;
  outcome: string | null; summary: string | null; error?: string | null;
};

/** 같은 실행의 기록에서 활동 줄에 쓸 결과 - 기록이 없으면(null · undefined) 그것도 알린다(ORB-536-1: 기록 없음을 성공으로 읽지 않는다). */
export function activityRunResult(run: ActivityRecord | null | undefined): Omit<ActivityViewOptions, "connected"> {
  if (!run) return { badge: null }; // GUARD:orb536-no-record
  const { outcome } = run;
  const record = { kind: run.kind, status: run.status, refs: run.refs ?? null, outcome, summary: run.summary ?? "", error: run.error ?? null };
  const badge = runBadge(record, runLine(record).text); // 실행 기록 줄(runs.tsx StateBadge)과 같은 판정
  if (!outcome?.startsWith("brain:")) return { outcome, badge };
  const summary = withoutSandboxNote(run.summary ?? "");
  if (summary === "모델이 끝났는지(자식 프로세스가 멈췄는지) 확인하지 못했어요") return { outcome, badge, modelResult: "stop-unknown" };
  const result = outcome.slice("brain:".length);
  if ((summary === "모델이 일을 마치지 못했어요." || summary === `모델이 일을 마치지 못했어요(${result})`) && ["failed", "crash", "timeout", "inactivity", "unparseable"].includes(result)) {
    return { outcome, badge, modelResult: "failed" };
  }
  return { outcome, badge };
}

const stages: Record<ActivityStage, { label: string; text: string }> = {
  brain: { label: "모델", text: "변경을 만드는 중" },
  check: { label: "검사", text: "검사하는 중" },
  review: { label: "AI 리뷰", text: "AI 리뷰 중" },
  card: { label: "결정 카드", text: "결정 카드 만드는 중" },
  diagnosis: { label: "진단", text: "진단하는 중" },
  done: { label: "끝", text: "실행이 끝났어요" },
};
/**
 * 끝난 상태의 이름 · 기호는 실행 기록과 같은 표(labels.ts STATE · SHARED_STATUS)에서 온다(ORB-536-1). 기호는 main 글에 섞지 않고 mark 로 따로 -
 * 이슈 머리 StatusStrip 은 기호를 스스로 붙인다('✕ ✕ 실패' 가 되지 않게).
 */
const terminal: Record<"ended" | "waiting" | "failed" | "cancelled" | "held", StateMeta> = {
  ended: STATE.succeeded!, waiting: SHARED_STATUS.open, failed: STATE.failed!, cancelled: STATE.cancelled!, held: STATE.held!,
};
/** 기록과 표지가 갈리는 위임 · 리뷰가 끝났는데 같은 실행의 기록을 못 봤을 때 - 성공이라 하지 않는다(ORB-536-1). */
export const RESULT_UNCHECKED: StateMeta = { sym: "?", text: "결과 확인 전", tone: "warn" };
/** 끝난(succeeded) 실행에서 runBadge 가 낼 수 있는 표지 - 그 밖(running 같은 낡은 기록)은 믿지 않고 '결과 확인 전'. */
const ENDED_BADGES: ReadonlySet<string> = new Set(["succeeded", "check-failed", "check-unknown", "FINDINGS", "NO_FINDINGS", "STALE", "UNKNOWN"]);
function terminalMeta(run: ActivityRun, key: keyof typeof terminal, badge: string | null | undefined): StateMeta {
  if (key !== "ended" || (run.kind !== "delegate" && run.kind !== "review")) return terminal[key];
  return badge && ENDED_BADGES.has(badge) ? STATE[badge]! : RESULT_UNCHECKED; // GUARD:orb536-badge
}
const verbs: Record<Exclude<ActivityKind, "progress">, string> = {
  start: "시작했어요", read: "읽었어요", write: "고쳤어요", command: "명령을 실행했어요",
  tool: "도구를 썼어요", text: "글을 썼어요", error: "오류가 났어요",
};
const busyNote = "Orbit 이 이 PC 에서 돌리는 단계예요";
export const UNKNOWN_STAGE = "단계를 확인 못 했어요";
/** 단계가 있는 실행(위임)이 막 시작해 단계가 아직 안 온 틈(ORB-537-6) - 한도(STAGE_READING_MS) 뒤에도 없으면 UNKNOWN_STAGE. */
export const READING_STAGE = "단계를 읽는 중이에요";
/** 단계가 따로 없는 실행 종류(정기 점검 · 스킬 요약 · 일반 manual)의 띠 문장 - '모름'이 아니다(ORB-537-6). */
export const NO_STAGE_SENTENCE = "단계가 따로 없는 실행이에요.";
/** 읽는 중 한도 - 기존 활동 임계(조용해짐 30초)와 같다. */
const STAGE_READING_MS = 30_000;
export const UNKNOWN_NAME = "이름 모름";

/** 줄의 「누구」(ORB-530) - 배포 줄은 카드를 적용한 사람, 그 밖은 에이전트. 모르면 이름을 지어내지 않는다. */
export function activityWho(run: ActivityRun): string {
  if (run.deploy) return run.deploy.by ?? UNKNOWN_NAME; // GUARD:orb530-deploy-who
  return run.agent?.name ?? UNKNOWN_NAME;
}

/** 줄의 「무엇」(ORB-530) - 배포 줄은 「배포 · 대상 · 빌드 #N」(모르는 칸은 뺀다), 그 밖은 이슈 제목 또는 실행 종류. */
export function activityWhat(run: ActivityRun): string {
  if (run.deploy) {
    const { target, build } = run.deploy;
    const parts = ["배포"];
    if (target) parts.push(target);
    if (build !== null) parts.push(`빌드 #${build}`);
    return parts.join(" · ");
  }
  return run.issue?.title ?? (run.stage === "diagnosis" ? "모니터링 진단" : runKindLabel(run));
}

function timestamp(value: string | null): number {
  const ms = value === null ? NaN : Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

function duration(seconds: number, precise: boolean): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes === 0) return `${rest}초`;
  return precise && rest > 0 ? `${minutes}분 ${rest}초` : `${minutes}분`;
}

function elapsed(from: string | null, to: number, precise = false): string | null {
  const seconds = Math.floor((to - timestamp(from)) / 1000);
  return Number.isFinite(seconds) && seconds >= 0 ? duration(seconds, precise) : null;
}

/** A1 sends masked file/tool names only. Text and progress events never expose a payload. */
export function activityEntryView(entry: ActivityEntry) {
  if (entry.kind === "progress") return null;
  return {
    kind: entry.kind, text: verbs[entry.kind],
    target: entry.kind === "text" || entry.kind === "start"
      || entry.kind === "command"
      || (entry.kind !== "read" && entry.target === "file_change") ? null : entry.target,
  };
}

function lastActivity(run: ActivityRun) {
  const first = timestamp(run.stageStartedAt ?? run.startedAt);
  const entry = run.activities.findLast(entry =>
    timestamp(entry.at) >= first && entry.kind !== "start" && entry.kind !== "progress");
  return entry ? activityEntryView(entry) : null;
}

/** 단계라는 개념이 있는 실행인가 - 서버 stageOf 가 단계를 싣는 종류(위임 · 리뷰 · 모니터링 진단). 그 밖은 처음부터 끝까지 stage 가 없다. */
const hasStages = (run: Pick<ActivityRun, "kind" | "stage">): boolean => run.kind === "delegate" || run.kind === "review" || run.stage !== null;

/** 단계가 있는 실행이 시작한 지 한도 안인데 단계가 아직 없는가(읽는 중). 시각을 못 읽으면 아니다(그때는 확인 못 함). */
function stageReading(run: ActivityRun, now: number): boolean {
  if (run.status !== "running" || run.stage !== null || !hasStages(run)) return false;
  const since = now - timestamp(run.stageStartedAt ?? run.startedAt);
  return Number.isFinite(since) && since >= 0 && since < STAGE_READING_MS;
}

function viewState(run: ActivityRun, now: number, connected: boolean, timing = activityTiming(run, now)): ActivityViewState {
  switch (run.status) {
    case "succeeded": return run.waitingForHuman === true ? "waiting" : "ended";
    case "failed":
    case "cancelled":
    case "held": return run.status;
    case "running":
      if (!connected || timing.state === "unknown") return "unknown";
      return run.stage === "check" || run.stage === "card" ? "busy" : timing.state;
    default: return "unknown";
  }
}

/** Clock-only changes that affect the row. Seconds in labels have their own subscriber. */
export function activityViewKey(run: ActivityRun, now: number, connected: boolean): string {
  return `${activityVisible(run, now)}:${viewState(run, now, connected)}${stageReading(run, now) ? ":reading" : ""}`;
}

function failureReason(state: "failed" | "cancelled" | "held", outcome: string | null | undefined, modelResult: ActivityViewOptions["modelResult"]): string {
  if (state === "failed" && outcome === "orphaned") return "Orbit 이 다시 켜지면서 끊겼어요";
  if (modelResult === "stop-unknown") return "모델 실행이 끝났는지 확인하지 못했어요";
  if (outcome === "brain:failed") return "모델이 일을 마치지 못했어요";
  const code = outcome?.startsWith("brain:")
    ? ["crash", "timeout", "inactivity", "unparseable", "unavailable"].find(value => outcome === `brain:${value}`)
    : outcome;
  const reason = code && isCode(code) ? outcomeLabel(code) : null;
  // 상태 한마디(실패했어요 · 취소됐어요 · 보류됐어요)는 이유가 아니다 - 상태 말은 표지 한 곳에만(ORB-536-2). 위임을 사람이 멈춘 기록은 outcome 'cancelled'
  if (state === "cancelled" && outcome === "cancelled") return "사람이 멈췄어요";
  if (reason && reason !== "다른 결과" && !statusOnlyText(reason)) return reason;
  return state === "failed" ? "실패 이유를 확인 못 했어요" : "이유를 확인 못 했어요";
}

export function activityView(run: ActivityRun, now: number, { connected, outcome, modelResult, badge }: ActivityViewOptions) {
  const timing = activityTiming(run, now);
  const current = viewState(run, now, connected, timing);
  // 실행 기록이 보류라고 하면 보류 그대로 - 같은 실행을 실행 기록(◇ 보류)과 다른 이름으로 그리지 않는다(ORB-536-1)
  const state = current === "held" && modelResult === "failed" && badge !== "held" ? "failed" : current;
  const stageName = run.stage && stages[run.stage]?.label;
  // 단계가 없는 종류는 '모름'이 아니라 해당 없음 - 단계 칸을 비우고 종류 이름을 쓴다. 위임이 막 시작한 틈은 읽는 중(ORB-537-6)
  const staged = hasStages(run);
  const reading = stageReading(run, now);
  const kindName = runKindLabel(run);
  const stage: string | null = run.stage && stages[run.stage]?.text || (!staged ? null : reading ? READING_STAGE : UNKNOWN_STAGE); // GUARD:orb537-stage-gap
  const stageTime = elapsed(run.stageStartedAt ?? (run.stage === "brain" ? run.startedAt : null), now);
  const stageElapsed = stageName && stageTime ? `${run.stage === "brain" ? "모델 단계" : stageName} ${stageTime}째` : null;
  const version = (
    main: string, sub: string | null, mini: string,
    detail = { main, sub }, stream = main,
  ) => ({ main, sub, mini, detail, stream });

  const visible = activityVisible(run, now);
  const mood = state === "active" ? "working" : state === "waiting" ? "waiting" : state === "failed" ? "error" : state === "unknown" ? "unknown" : "idle";
  const stageSentence = !staged ? NO_STAGE_SENTENCE : reading ? "위임의 현재 단계를 읽는 중이에요." : activityStageText(run);
  const last = lastActivity(run);
  const note = (text: string) => ({ kind: null, text, target: null });
  const base = {
    state, mood, visible, stage, stageElapsed, last: last ?? note(state === "unknown" ? "마지막 활동 모름" : ""),
    /** 끝난 상태의 기호(STATE 의 sym) - 글 앞에 따로 그린다. 끝나지 않았으면 null. */
    mark: null as string | null,
    /** 끝난 상태의 색(STATE 의 tone). 끝나지 않았으면 null. */
    tone: null as ToneName | null,
  } as const;

  if (state in terminal) {
    const key = state as keyof typeof terminal;
    const meta = terminalMeta(run, key, badge);
    const main = meta.text;
    const time = elapsed(run.startedAt, timestamp(run.endedAt), true);
    const result = time === null ? "걸린 시간 모름" : `${time} 걸렸어요`;
    const sub = key === "ended" || key === "waiting" ? result : failureReason(key, outcome, modelResult);
    return {
      // 상태 말은 오른쪽 표지 한 곳에만 - 가운데 단계 칸에 같은 말을 또 쓰지 않는다(ORB-536-2)
      ...base, stage: key === "waiting" ? "결정 카드가 준비됐어요" : !stageName ? "단계 기록 없음" : null, // GUARD:orb536-stage-once
      stageElapsed: null, last: note(sub), mark: meta.sym, tone: meta.tone, ...version(main, sub, main),
    };
  }

  if (state === "unknown") {
    const times = [run.startedAt, run.stageStartedAt ?? run.startedAt, run.lastProgressAt];
    const reason = !connected ? "최근 활동을 다시 읽어야 해요" : times.some(value => !Number.isFinite(timestamp(value)))
      ? "마지막 신호 시각을 못 읽었어요" : "이 PC 시계와 맞지 않아요";
    return {
      ...base, stageElapsed: null, last: run.stage === "check" || run.stage === "card" ? note(busyNote) : base.last,
      ...version("확인 못 함", reason, "움직임 확인 못 함", {
        main: "지금 상태를 확인하지 못했어요.",
        sub: `${reason}.`,
      }, `움직임을 확인 못 했어요 · ${reason}`),
    };
  }

  if (state === "busy") {
    const main = run.stage === "check" ? "검사 중" : "결정 카드 만드는 중";
    return {
      ...base, last: note(busyNote),
      ...version(main, stageElapsed ?? "걸린 시간 모름", `${main} · ${stageTime ? `${stageTime}째` : "걸린 시간 모름"}`, {
        main: stageSentence, sub: "Orbit 이 이 PC 에서 돌리는 단계라 모델 움직임이 없어요. 끝나면 다음 단계로 넘어가요.",
      }, `${stageElapsed ?? main} · ${busyNote}`),
    };
  }

  const seconds = timing.seconds ?? 0;
  const age = duration(seconds, state !== "long-quiet");
  const name = stageName ?? (!staged ? kindName : reading ? "단계 읽는 중" : "단계 모름");
  if (state === "active") {
    const ago = seconds === 0 ? "방금" : `${age} 전`;
    return { ...base, ...version("움직이는 중", stageElapsed ? `${ago} 움직임 · ${stageElapsed}` : `${ago} 움직임`, `${name} · ${ago}`, {
      main: stageSentence,
      sub: `마지막 움직임 ${ago}${last ? ` · ${last.text}${last.target ? ` ${last.target}` : ""}` : ""}`,
    }, `움직이는 중 · ${ago}${last ? ` ${last.text}` : ""}`) };
  }
  const quiet = `${age}째 조용해요`;
  const running = stageElapsed ? `아직 실행 중 · ${stageElapsed}` : "아직 실행 중";
  // 이슈 화면은 머리 띠(main · sub) · 띠 문장(detail) · 활동 줄기(stream)를 한 화면에 같이 보인다. 조용하다는 말과 단계 시간은 머리 띠에만 두고,
  // 줄기의 '지금' 줄은 지금 하는 일(단계 글)만 말한다(#436 가 10: 같은 상태 · 같은 단계 시간을 거듭 말했다).
  // 오래 조용하면 띠 문장의 굵은 글이 그 경고다 - quiet 와 굵은 글부터 달라야 한다(리뷰 C 낮음: 경고가 sub 한 줄로 약해졌다).
  return { ...base, ...(state === "quiet"
    ? version(quiet, running, `${name} · ${age}째 조용`, {
      main: stageSentence, sub: "모델이 생각하거나 긴 명령을 돌릴 때는 조용할 수 있어요.",
    }, stage ?? kindName)
    : version(quiet, running, `${name} · ${age}째 조용`, {
      main: `${age} 넘게 새 움직임이 없어요.`,
      sub: "더 기다리거나, 멈추고 다시 위임할 수 있어요.",
    }, stage ?? kindName)) };
}

type View = ReturnType<typeof activityView>;
export function activityAnnouncement(run: ActivityRun, before: Pick<View, "state" | "stage">, after: View): string | null {
  const stateChanged = before.state !== after.state;
  // 끝난 상태로 바뀔 때도 한 번 알린다 - 끝난 줄은 단계 칸을 비우므로 단계 변화로는 알 수 없다(ORB-536-2). 결정 대기는 단계 글(결정 카드가 준비됐어요)이 알린다.
  const ended = after.state === "ended" || after.state === "failed" || after.state === "cancelled" || after.state === "held";
  const text = stateChanged && (after.state === "quiet" || after.state === "long-quiet" || after.state === "unknown" || ended)
    ? after.main : before.stage !== after.stage ? after.stage : null; // GUARD:orb536-announce
  return text === null ? null : `${activityWho(run)}, ${text}`;
}
