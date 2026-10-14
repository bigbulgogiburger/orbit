// 하트비트 한눈에 — ESTOP·틱 상태·프로젝트별 "누가 제어 중"(담당 에이전트·지금 도는 run·마지막 깨움·막힘)·최근 wake.
import type { App } from "../core/app.ts";
import { leadOf } from "../org/agents.ts";
import { listProjects } from "../org/projects.ts";
import { type Run, listRuns } from "../org/runs.ts";
import { type EstopState, estopState } from "./estop.ts";
import { type Unattended, unattendedOf } from "./gates.ts";
import { type TickInfo, tickInfo } from "./loop.ts";
import { type Wake, ensureHeartbeat, listWakes, streakOf } from "./store.ts";

export type ProjectControl = {
  id: string;
  name: string;
  repos: number;
  watchBranches: string[];
  lead: { id: string; name: string; status: string; holds: string[]; autoPickup: boolean; autoStart: boolean; reviewBrain: string | null } | null;
  unattended: Unattended;
  currentRun: Run | null;
  lastWakeAt: string | null;
  strikes: number;
  cooldownUntil: string | null;
};

export type HeartbeatOverview = { estop: EstopState; tick: TickInfo; projects: ProjectControl[]; wakes: Wake[] };

export function heartbeatOverview(app: App, o: { limit?: number } = {}): HeartbeatOverview {
  ensureHeartbeat(app);
  const projects = listProjects(app).map((p): ProjectControl => {
    const lead = leadOf(app, p.id);
    const s = streakOf(app, p.id);
    return {
      id: p.id,
      name: p.name,
      repos: p.repos.length,
      watchBranches: p.watchBranches,
      lead: lead === null ? null : { id: lead.id, name: lead.name, status: lead.status, holds: lead.holds, autoPickup: lead.autoPickup, autoStart: lead.autoStart, reviewBrain: lead.reviewBrain },
      unattended: unattendedOf(app, p.id),
      currentRun: listRuns(app, { projectId: p.id, status: "running", limit: 1 })[0] ?? null,
      lastWakeAt: listWakes(app, { projectId: p.id, limit: 1 })[0]?.at ?? null,
      strikes: s.strikes,
      cooldownUntil: s.cooldownUntil,
    };
  });
  return { estop: estopState(app.home), tick: tickInfo(app), projects, wakes: listWakes(app, { limit: o.limit ?? 50 }) };
}
