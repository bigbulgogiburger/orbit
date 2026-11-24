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
};

export type ActivityResponse = { runs: ActivityRun[] };
