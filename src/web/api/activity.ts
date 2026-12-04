import { ACTIVITY_RECENT_MS, DELEGATE_STAGES, type ActivityResponse, type ActivityRun, type ActivityStage } from "../../core/activity-types.ts";
import type { App } from "../../core/app.ts";
import { orbitAuthMasker } from "../../core/auth-secrets.ts";
import { all, jsonCol } from "../../core/db.ts";
import { parseOrbLook } from "../../core/orb-look.ts";
import { deployment, getTarget } from "../../deploy/store.ts";
import type { Deployment } from "../../deploy/types.ts";
import { getPerson } from "../../org/projects.ts";
import { outputMasker, secretValues } from "../../runner/secrets.ts";
import { runActivity } from "../../org/run-activity.ts";
import { ensureRuns, type RunRefs } from "../../org/runs.ts";
import { route } from "../router.ts";

type Row = {
  id: string; kind: string; status: string; outcome: string | null;
  started_at: string; ended_at: string | null; refs: string;
  agent_id: string | null; agent_name: string | null; agent_role: string | null; agent_look: string | null;
  project_id: string | null; project_name: string | null;
  issue_id: string | null; issue_title: string | null; issue_status: string | null;
};

function stageOf(row: Row, refs: RunRefs): ActivityStage | null {
  if (row.status !== "running") return "done";
  if (row.kind === "delegate") return DELEGATE_STAGES.find(stage => refs.stage === stage) ?? null;
  if (row.kind === "review") return "review";
  if (row.kind === "manual" && refs.observe === true && refs.operation === "diagnosis") return "diagnosis";
  return null;
}

/** Reads one part and leaves it null when it cannot be read. A display label never blocks the activity read. */
function readOrNull<T>(read: () => T | null): T | null {
  try { return read(); } catch { return null; }
}

/** ORB-530: deploy runs have no agent. Name the target, the build and the person who applied the card. Unknown stays null. */
function deployOf(app: App, refs: RunRefs, display: (text: string | null) => string | null): ActivityRun["deploy"] {
  if (refs.deploy !== true) return null;
  const id = refs.deploymentId;
  const d = typeof id === "string" ? readOrNull<Deployment>(() => deployment(app, id)) : null;
  if (d === null) return { target: null, build: null, by: null };
  const actor = typeof d.actor === "string" && d.actor.startsWith("person:") ? d.actor.slice("person:".length) : null;
  return {
    target: display(readOrNull(() => getTarget(app, d.targetId).name)),
    build: Number.isSafeInteger(d.buildNumber) ? d.buildNumber : null,
    by: actor === null ? null : display(readOrNull(() => getPerson(app, actor).name)),
  };
}

route("GET", "/api/activity", ({ app, person }): ActivityResponse => {
  ensureRuns(app);
  const now = app.now();
  const since = new Date(now.getTime() - ACTIVITY_RECENT_MS).toISOString();
  const rows = all<Row>(app.db, `SELECT r.id, r.kind, r.status, r.outcome, r.started_at, r.ended_at, r.refs,
      a.id AS agent_id, a.name AS agent_name, a.role AS agent_role, a.look AS agent_look,
      p.id AS project_id, p.name AS project_name, w.id AS issue_id, w.title AS issue_title, w.status AS issue_status
    FROM runs r
    LEFT JOIN projects p ON p.id = r.project_id
    LEFT JOIN agents a ON a.id = r.agent_id AND (a.project_id IS NULL OR a.project_id = r.project_id)
    LEFT JOIN work_items w ON w.id = r.work_item_id AND w.project_id = r.project_id
    WHERE (r.status = 'running' OR (r.status <> 'running' AND r.ended_at > ? AND r.ended_at <= ?))
      AND (? = 1 OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.person_id = ?))
    ORDER BY (r.status = 'running') DESC, COALESCE(r.ended_at, r.started_at) DESC, r.rowid DESC`,
  since, now.toISOString(), Number(person.role === "owner"), person.id);
  const mask = outputMasker(secretValues(app.env));
  const maskAuth = orbitAuthMasker(app);
  const display = (text: string | null): string | null => text === null ? null : maskAuth(mask(text));
  return { runs: rows.map(row => {
    const refs = jsonCol<RunRefs | null>(row.refs, null) ?? {};
    const stage = stageOf(row, refs);
    const { rows: activities, stage: recordedStage } = runActivity(app, row.id);
    const recordedStart = recordedStage?.kind === stage ? recordedStage.startedAt : null;
    const stageStartedAt = stage === "done" ? row.ended_at : stage === null ? null : row.kind === "delegate" ? recordedStart : row.started_at;
    const baseline = (stage === "done" ? recordedStage?.startedAt : stageStartedAt) ?? row.started_at;
    const lastEventAt = activities.at(-1)?.at;
    return {
      id: row.id,
      kind: row.kind,
      status: row.status,
      agent: row.agent_id === null ? null : { id: row.agent_id, name: display(row.agent_name), role: row.agent_role, look: parseOrbLook(jsonCol(row.agent_look, null)) },
      project: row.project_id === null ? null : { id: row.project_id, name: display(row.project_name) },
      issue: row.issue_id === null ? null : { id: row.issue_id, title: display(row.issue_title) },
      stage,
      stageStartedAt,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      lastProgressAt: lastEventAt !== undefined && lastEventAt > baseline ? lastEventAt : baseline,
      // in_review is the existing handoff to a person. It does not confer card approval or effect.
      waitingForHuman: row.kind === "delegate" && row.status === "succeeded" && row.outcome === "candidate"
        ? row.issue_status === null ? null : row.issue_status === "in_review"
        : false,
      activities,
      deploy: deployOf(app, refs, display),
    };
  }) };
});
