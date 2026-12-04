import type { OrbLook } from "./orb-look.ts";

export const ACTIVITY_TOPIC = "activity";
export const ACTIVITY_RECENT_MS = 120_000;
export const DELEGATE_STAGES = ["brain", "check", "review", "card"] as const;

export type ActivityStage = (typeof DELEGATE_STAGES)[number] | "diagnosis" | "done";
export type ActivityKind = "start" | "read" | "write" | "command" | "tool" | "text" | "error" | "progress";
export type ActivityEntry = { at: string; kind: ActivityKind; target: string | null };

export type ActivityRun = {
  id: string;
  agent: { id: string; name: string | null; role: string | null; look: OrbLook | null } | null;
  project: { id: string; name: string | null } | null;
  issue: { id: string; title: string | null } | null;
  kind: string;
  status: string;
  stage: ActivityStage | null;
  startedAt: string | null;
  stageStartedAt: string | null;
  endedAt: string | null;
  lastProgressAt: string | null;
  waitingForHuman: boolean | null;
  activities: ActivityEntry[];
  /** 배포 run 만(ORB-530). 대상 이름 · Jenkins 빌드 번호 · 카드를 적용한 사람 이름, 못 읽은 칸은 null. 배포가 아닌 줄은 null. */
  deploy: { target: string | null; build: number | null; by: string | null } | null;
};

export type ActivityResponse = { runs: ActivityRun[] };
