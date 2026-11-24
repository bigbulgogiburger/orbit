import { ACTIVITY_RECENT_MS, ACTIVITY_TOPIC, type ActivityEntry, type ActivityKind, type ActivityStage } from "../core/activity-types.ts";
import type { App } from "../core/app.ts";
import { maskOrbitAuth } from "../core/auth-secrets.ts";
import type { BrainEvent } from "../brains/types.ts";
import type { Run } from "./runs.ts";

const MAX_ROWS = 50;
const NOTIFY_MS = 1000;

type Stage = { kind: ActivityStage; startedAt: string };
type Recordings = { rows: ActivityEntry[]; stage: Stage | null; pending?: NodeJS.Timeout; ended: boolean };
const recordings = new WeakMap<App, Map<string, Recordings>>();

function recordingFor(app: App, id: string): Recordings {
  let runs = recordings.get(app);
  if (!runs) recordings.set(app, runs = new Map());
  let activity = runs.get(id);
  if (!activity) runs.set(id, activity = { rows: [], stage: null, ended: false });
  return activity;
}

export function noteRunActivityStage(app: App, id: string, stage: Stage): void {
  const activity = recordingFor(app, id);
  if (!activity.ended) activity.stage = stage;
}

export function runActivity(app: App, id: string): { rows: ActivityEntry[]; stage: Stage | null } {
  const activity = recordings.get(app)?.get(id);
  return { rows: activity?.rows.slice() ?? [], stage: activity?.stage ?? null };
}

/** Call after committing the existing terminal run status. An already scheduled change may still fire. */
export function finishRunActivity(app: App, id: string): void {
  const runs = recordings.get(app);
  const activity = runs?.get(id);
  if (!activity || activity.ended) return;
  activity.ended = true;
  setTimeout(() => runs?.delete(id), ACTIVITY_RECENT_MS).unref();
}

const EVENT_KINDS = { init: "start", text: "text", tool: "tool", error: "error", usage: "progress", other: "progress" } as const satisfies Record<BrainEvent["kind"], ActivityKind>;

/** Store only public, structured metadata. The model's event text is deliberately unused. */
export function recordRunActivity(app: App, run: Pick<Run, "id" | "projectId" | "kind">): (event: BrainEvent) => void {
  const activity = recordingFor(app, run.id);
  return (event) => {
    if (activity.ended) return;
    const tool = event.kind === "tool" ? event.activityTool : undefined;
    const rawTarget = run.kind === "delegate" ? tool?.target : null;
    const kind = tool?.kind ?? EVENT_KINDS[event.kind];
    // Login and live-session values are registered by the web server, independently of the model's keys.
    let target: string | null = null;
    if (rawTarget != null) {
      try {
        if (maskOrbitAuth(app, rawTarget) === rawTarget) target = rawTarget;
      } catch { /* The name is unknown if the auth data cannot be checked. */ }
    }
    activity.rows.push({ at: app.now().toISOString(), kind, target });
    if (activity.rows.length > MAX_ROWS) activity.rows.shift();
    if (activity.pending !== undefined) return;
    activity.pending = setTimeout(() => {
      activity.pending = undefined;
      try {
        app.bus.emit(ACTIVITY_TOPIC, { id: run.id, projectId: run.projectId ?? undefined });
      } catch { /* The daemon may already have closed the database. */ }
    }, NOTIFY_MS).unref();
  };
}
