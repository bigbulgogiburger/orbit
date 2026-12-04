import { delegateStage } from "./run-text.ts";
import type { Agent, Run } from "./types.ts";

export const ACTIVITY_TOPIC = "activity";
const ACTIVITY_RECENT_MS = 120_000;

// 화면에서 쓰는 GET /api/activity 응답 모양.
export type ActivityStage = "brain" | "check" | "review" | "card" | "diagnosis" | "done";
export type ActivityKind = "start" | "read" | "write" | "command" | "tool" | "text" | "error" | "progress";
export type ActivityEntry = { at: string; kind: ActivityKind; target: string | null };
export type ActivityRun = {
  id: string;
  agent: { id: string; name: string | null; role: string | null; look: Agent["look"] } | null;
  project: { id: string; name: string | null } | null;
  issue: { id: string; title: string | null } | null;
  kind: Run["kind"];
  status: Run["status"];
  stage: ActivityStage | null;
  startedAt: string | null;
  stageStartedAt: string | null;
  endedAt: string | null;
  lastProgressAt: string | null;
  waitingForHuman: boolean | null;
  activities: ActivityEntry[];
  /** 배포 run 만(ORB-530) - 대상 이름 · 빌드 번호 · 카드를 적용한 사람 이름, 못 읽은 칸은 null. 없거나 null 이면 배포 줄이 아니다. */
  deploy?: { target: string | null; build: number | null; by: string | null } | null;
};
export type ActivityResponse = { runs: ActivityRun[] };

export type ActivityState = "active" | "quiet" | "long-quiet" | "unknown";
type Timing = { state: ActivityState; seconds: number | null; text: string };

export function activityStateText(state: ActivityState): string {
  switch (state) {
    case "active": return "움직이고 있어요.";
    case "quiet": return "지금은 조용해요.";
    case "long-quiet": return "오랫동안 조용해요.";
    case "unknown": return "진행을 확인하지 못했어요.";
  }
}

function timestamp(value: string | null): number {
  if (value === null) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value ? ms : NaN;
}

/** Recompute against the caller's clock. This does not advance the server's progress time. */
export function activityTiming(run: Pick<ActivityRun, "startedAt" | "stageStartedAt" | "lastProgressAt">, now: number): Timing {
  const start = timestamp(run.startedAt);
  const stage = run.stageStartedAt === null ? start : timestamp(run.stageStartedAt);
  const progress = timestamp(run.lastProgressAt);
  if (!Number.isFinite(now) || !(start <= stage && stage <= progress && progress <= now)) {
    return { state: "unknown", seconds: null, text: "마지막 진행 신호를 확인하지 못했어요." };
  }
  const seconds = Math.floor((now - progress) / 1000);
  const state = now - progress >= ACTIVITY_RECENT_MS ? "long-quiet" : seconds >= 30 ? "quiet" : "active";
  return { state, seconds, text: `마지막 진행 신호 ${seconds}초 전` };
}

export function activityStageText(run: Pick<ActivityRun, "kind" | "stage">): string {
  if (run.stage === "done") return "실행이 끝났어요.";
  if (run.kind === "delegate") return delegateStage({ status: "running", refs: { stage: run.stage } });
  if (run.stage === "diagnosis") return "모니터링 결과를 진단하고 있어요.";
  if (run.stage === "review") return "AI 리뷰 단계예요.";
  return "현재 단계를 확인하지 못했어요.";
}

/** Drop completed rows when their display window ends even if no other event arrived. */
export function activityVisible(run: Pick<ActivityRun, "status" | "endedAt">, now: number): boolean {
  if (run.status === "running") return true;
  if (!["succeeded", "failed", "cancelled", "held"].includes(run.status)) return false;
  const age = now - timestamp(run.endedAt);
  return age >= 0 && age < ACTIVITY_RECENT_MS;
}
