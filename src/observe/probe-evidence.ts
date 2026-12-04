import type { App } from "../core/app.ts";
import { all, jsonCol } from "../core/db.ts";
import type { Run, RunRefs } from "../org/runs.ts";
import { getSource } from "./store.ts";
import type { Source } from "./types.ts";

type ProbeSuccess = Pick<Run, "status" | "refs" | "startedAt">;

function failedProbeSource(failure: Run): string | null {
  const { refs } = failure;
  if (failure.status !== "failed" || refs === null || typeof refs !== "object" || Array.isArray(refs)) return null;
  return refs.observe === true && refs.operation === "probe" && refs.connection === "ssh" &&
    typeof refs.sourceId === "string" ? refs.sourceId : null;
}

export function probeFailureCleared(failure: Run, source: Source | null, success: readonly ProbeSuccess[]): boolean {
  const failedAt = failure.endedAt;
  if (!source || failedProbeSource(failure) !== source.id || failure.projectId !== source.projectId || failedAt === null ||
      source.connection.kind !== "ssh" || !source.hostKey?.key || source.pendingHost !== null || source.secretWritePending) return false;
  const gen = source.connGen ?? 0;
  if (!Number.isSafeInteger(gen) || gen < 0) return false;
  const proves = (s: ProbeSuccess): boolean =>
    s.refs.probeRead === true && // GUARD:orb518-read
    s.refs.connGen === gen && // GUARD:orb518-gen
    s.startedAt > failedAt;
  return success.some(s => s.status === "succeeded" && s.refs.observe === true && s.refs.operation === "probe" &&
    s.refs.connection === "ssh" && s.refs.sourceId === source.id && proves(s));
}

/** Cache only during this attention response. Read the history window once per project. */
export function probeFailureResolver(app: App, since: string): (failure: Run) => boolean {
  const sources = new Map<string, Source | null>();
  const projects = new Map<string, Map<string, ProbeSuccess[]> | null>();
  return failure => {
    try {
      const id = failedProbeSource(failure);
      if (id === null) return false;
      let source = sources.get(id);
      if (source === undefined) {
        sources.set(id, null);
        source = getSource(app, id);
        sources.set(id, source);
      }
      if (source === null || source.projectId !== failure.projectId) return false;
      let bySource = projects.get(source.projectId);
      if (bySource === undefined) {
        projects.set(source.projectId, null);
        const rows = all<{ status: Run["status"]; started_at: string; refs: string }>(app.db, `
          SELECT status, started_at, refs FROM runs
          WHERE project_id = ? AND started_at > ? AND kind = 'manual' AND status = 'succeeded'
            AND CASE WHEN json_valid(refs) THEN
              json_extract(refs, '$.operation') = 'probe'
            ELSE 0 END`, source.projectId, since);
        bySource = new Map();
        for (const row of rows) {
          const refs = jsonCol<RunRefs>(row.refs, {});
          if (typeof refs.sourceId !== "string") continue;
          const successes = bySource.get(refs.sourceId) ?? [];
          successes.push({ status: row.status, startedAt: row.started_at, refs });
          bySource.set(refs.sourceId, successes);
        }
        projects.set(source.projectId, bySource);
      }
      return bySource !== null && probeFailureCleared(failure, source, bySource.get(id) ?? []);
    } catch {
      return false;
    }
  };
}
