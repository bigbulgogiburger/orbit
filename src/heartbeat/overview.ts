// 하트비트 한눈에 - ESTOP·틱 상태·프로젝트별 "누가 제어 중"(담당 에이전트·지금 도는 run·마지막 깨움·막힘)·최근 wake.
import type { App } from "../core/app.ts";
import { maskOrbitAuth } from "../core/auth-secrets.ts";
import { one } from "../core/db.ts";
import { locationEngineOf } from "../core/hooks.ts";
import { leadOf } from "../org/agents.ts";
import { listProjects } from "../org/projects.ts";
import { type Run, listRuns } from "../org/runs.ts";
import { type EstopState, estopState } from "./estop.ts";
import { type Unattended, unattendedOf } from "./gates.ts";
import { type TickInfo, tickInfo } from "./loop.ts";
import { type StoppedPickup, stoppedPickupSummary } from "./pickup-scope.ts";
import { type Wake, ensureHeartbeat, listWakes, streakOf } from "./store.ts";

export type ProjectControl = {
  id: string;
  name: string;
  repos: number;
  watchBranches: string[];
  lead: { id: string; name: string; status: string; holds: string[]; autoPickup: boolean; autoStart: boolean; reviewBrain: string | null } | null;
  unattended: Unattended;
  /** 이 PC 의 docker 엔진 마지막 검진 - 됨·안 됨, 검진 전·표 없음·오류는 null(모름을 된 것으로 보이지 않게). */
  dockerEngine: boolean | null;
  currentRun: Run | null;
  lastWakeAt: string | null;
  stoppedPickup: StoppedPickup | null;
  strikes: number;
  cooldownUntil: string | null;
};

export type HeartbeatOverview = { estop: EstopState; tick: TickInfo; projects: ProjectControl[]; wakes: Wake[] };

/** 실행 장소 검진 표를 직접 읽는다(gates.ts 처럼 - 모듈끼리 import 하지 않는다). */
function dockerEngineOf(app: App): boolean | null {
  try {
    const r = one<{ ok: number }>(app.db, "SELECT ok FROM exec_doctor WHERE tool = 'docker'");
    return r === undefined ? null : Number(r.ok) === 1;
  } catch {
    return null;
  }
}

/** 그 장소의 마지막 엔진 검진 - 읽다 오류가 나면 모르는 것(null)으로 둔다(화면 전체가 죽지 않게). */
function locationEngine(app: App, location: string): boolean | null {
  try {
    return locationEngineOf(app, location);
  } catch {
    return null;
  }
}

/** 프로젝트 장소가 docker context 를 고른 곳인가 - 기본 엔진 검진은 그 엔진을 말해 주지 못한다. 못 읽으면 모르는 것으로 둔다. */
function hasDockerContext(app: App, location: string): boolean {
  if (location === "local") return false;
  try {
    const r = one<{ config: string }>(app.db, "SELECT config FROM exec_locations WHERE id = ? OR name = ? LIMIT 1", location, location);
    return r !== undefined && (JSON.parse(r.config) as { context?: unknown }).context != null;
  } catch {
    return true;
  }
}

export function heartbeatOverview(app: App, o: { limit?: number } = {}): HeartbeatOverview {
  ensureHeartbeat(app);
  const dockerEngine = dockerEngineOf(app);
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
      // context 장소는 기본 엔진 검진이 말해 주지 못한다 - 그 장소의 마지막 검진(ORB-301: 검진을 마치면 '확인 전'에 머물지 않게), 없으면 null.
      dockerEngine: hasDockerContext(app, p.execLocation) ? locationEngine(app, p.execLocation) : dockerEngine, // GUARD:orb185-engine-context
      currentRun: listRuns(app, { projectId: p.id, status: "running", limit: 1 })[0] ?? null,
      lastWakeAt: listWakes(app, { projectId: p.id, limit: 1 })[0]?.at ?? null,
      stoppedPickup: lead === null ? null : stoppedPickupSummary(app, p.id, lead),
      strikes: s.strikes,
      cooldownUntil: s.cooldownUntil,
    };
  });
  const wakes = listWakes(app, { limit: o.limit ?? 50 }).map((w) => w.work === "pickup" ? { ...w, reason: maskOrbitAuth(app, w.reason) } : w);
  return { estop: estopState(app.home), tick: tickInfo(app), projects, wakes };
}
