// 하트비트 API - 한눈에 보기·지금 한 바퀴·모두 멈춤(ESTOP)·정기 점검·담당 에이전트 깨우기.
// 멈춤 켜기는 로그인한 사람 누구나(멈추는 쪽은 안전하다 - viewer 는 서버가 이미 막는다). 풀기는 이 PC 전체의 자동 실행을 다시 켜는 일이라 전체 owner 만.
// 정기 점검(자동 실행 정의)은 그 프로젝트를 관리하는 사람(canManageProject)만, 틱·깨우기는 결정 권한이 있는 사람만.
import type { App } from "../../core/app.ts";
import { OrbitError, idOf } from "../../core/errors.ts";
import { ROUTINE_KINDS, createRoutine, estopState, getRoutine, heartbeatOverview, listRoutines, manualWake, pinnedCommands, setEstop, tick, updateRoutine } from "../../heartbeat/index.ts";
import { getAgent } from "../../org/agents.ts";
import { type Person, canApprove, canManageProject, getProject } from "../../org/projects.ts";
import { route } from "../router.ts";

function mustApprove(app: App, person: Person, projectId: string | null): void {
  if (!canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 ${projectId === null ? "이 결정" : "이 프로젝트의 결정"} 권한이 없어요`);
}

/** 정기 점검은 자동 실행 정의다 - 전체 owner 이거나 그 프로젝트의 owner 만 만들고 고친다. */
function mustManage(app: App, person: Person, projectId: string): void {
  if (!canManageProject(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트의 정기 점검을 바꿀 수 없어요. 프로젝트 owner 만 할 수 있어요`);
}

route("GET", "/api/heartbeat", ({ app }) => heartbeatOverview(app));

route("POST", "/api/heartbeat/tick", async ({ app, person }) => {
  mustApprove(app, person, null);
  const p = tick(app);
  p.catch(() => {});
  // 금방 끝나면 결과를, 오래 걸리면(검사가 돈다) 도는 중이라고만 답한다 - 화면은 이벤트로 다시 읽는다.
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((ok) => {
    timer = setTimeout(() => ok(null), 3000);
  });
  const r = await Promise.race([p, late]);
  clearTimeout(timer);
  return r === null ? { ok: true, running: true } : r;
});

route("POST", "/api/heartbeat/estop", ({ app, body, actor, person }) => {
  if (typeof body.on !== "boolean") throw new OrbitError("BAD_INPUT", "on 은 true 나 false 예요");
  if (!body.on && person.role !== "owner") throw new OrbitError("FORBIDDEN", `${person.name} 님은 모두 멈춤을 풀 수 없어요 - 이 PC 전체의 자동 실행을 다시 켜는 일이라 owner 만 할 수 있어요`);
  // 푸는 사람은 자기가 본 멈춤(언제 누가 왜)을 푼다 - 그 사이 다시 멈췄거나 깨진 파일로 바뀌었으면 풀지 않는다(본 것과 지금이 다르면 409).
  if (!body.on) {
    if (body.seenAt !== null && typeof body.seenAt !== "string") throw new OrbitError("BAD_INPUT", "seenAt 은 화면에서 본 멈춤 시각이에요. 문자열이나 null 로 보내 주세요");
    if (body.seenBroken !== undefined && typeof body.seenBroken !== "boolean") throw new OrbitError("BAD_INPUT", "seenBroken 은 true 나 false 예요");
    if (body.seenBrokenId !== undefined && typeof body.seenBrokenId !== "string") throw new OrbitError("BAD_INPUT", "seenBrokenId 는 화면에서 본 깨진 파일 표시예요. 문자열로 보내 주세요");
    const now = estopState(app.home);
    if (now.on) {
      // 깨진 파일은 깨진 것을 본 사람만 푼다. 유효한 멈춤은 본 시각이 같아야 하고, 깨졌다고 본 화면으로는 풀지 않는다.
      if (now.broken && (body.seenBroken !== true || body.seenBrokenId !== now.brokenId)) throw new OrbitError("CONFLICT", "화면을 연 뒤 모두 멈춤이 바뀌었어요 - 새로 보고 다시 누르세요"); // GUARD:orb185-estop-seen
      if (!now.broken && (body.seenBroken === true || now.at !== body.seenAt)) throw new OrbitError("CONFLICT", "화면을 연 뒤 모두 멈춤이 바뀌었어요 - 새로 보고 다시 누르세요");
    }
  }
  return setEstop(app, { on: body.on, by: actor, reason: body.reason });
});

route("GET", "/api/routines", ({ app, query }) => {
  const projectId = query.get("projectId");
  const routines = listRoutines(app, { projectId: projectId === null || projectId === "" ? undefined : idOf(projectId, "프로젝트") });
  const commands = projectId === null || projectId === "" ? [] : pinnedCommands(app, getProject(app, projectId));
  return { routines, kinds: ROUTINE_KINDS, commands };
});

route("POST", "/api/routines", ({ app, body, actor, person }) => {
  mustManage(app, person, idOf(body.projectId, "프로젝트"));
  return createRoutine(app, { projectId: body.projectId, agentId: body.agentId, kind: body.kind, schedule: body.schedule, coalesce: body.coalesce, command: body.command, enabled: body.enabled }, actor);
});

route("PATCH", "/api/routines/:id", ({ app, params, body, actor, person }) => {
  const r = getRoutine(app, idOf(params.id, "정기 점검"));
  mustManage(app, person, r.projectId);
  const patch: Record<string, unknown> = {};
  for (const k of ["enabled", "schedule", "coalesce", "command"] as const) if (body[k] !== undefined) patch[k] = body[k];
  return updateRoutine(app, r.id, patch, actor);
});

// 사람이 깨우면 그 프로젝트의 최신 변경을 검사한다(저장소 코드를 내 권한으로 실행) - 그 프로젝트의 결정 권한이 있어야 한다.
route("POST", "/api/agents/:id/wake", ({ app, params, body, actor, person }) => {
  const agent = getAgent(app, idOf(params.id, "에이전트"));
  mustApprove(app, person, agent.projectId);
  return manualWake(app, agent.id, actor, body.reason);
});
