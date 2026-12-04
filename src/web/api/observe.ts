import { all } from "../../core/db.ts";
import { OrbitError, oneOfValue, text } from "../../core/errors.ts";
import { canApprove, getProject } from "../../org/projects.ts";
import { getWork } from "../../org/work.ts";
import { getAgent } from "../../org/agents.ts";
import { unattendedAdmission } from "../../heartbeat/gates.ts";
import { routeForSource } from "../../observe/group.ts";
import { bad, iso, obj, word } from "../../observe/commands.ts";
import { ensureObserve, listSources, openIssuesBySource, setSourceService, type SourceIssues } from "../../observe/store.ts";
import { PROBLEM_NEXT, connectionKeyPath, sourceProblemReason, type Source } from "../../observe/types.ts";
import type { CliProblemCode } from "../../observe/cli-guide.ts";
import { actionsFor, addSource, cliGuides, clearSourceSecret, configureSsh, confirmHost, diagnoses, diagnose, executeAction, executionOf, executionsFor, getSource, incidentFor, nextReadAt, proposeAction, publicSource, readSource, removeSource, scanHost, setAction, setSourceSecret, sourcePresence } from "../../observe/index.ts";
import { connectSource, finishSshSource, owner, probeSshSource, sourceReading, sshProbeProgress } from "../../observe/index.ts";
import { estopState } from "../../heartbeat/index.ts";
import { type Ctx, route } from "../router.ts";

const CLI_PROBLEMS: readonly CliProblemCode[] = ["cli-missing", "login", "sso", "keys", "permission"];
const fingerprintOnly = (host: Source["hostKey"]) => host === null ? null : { fingerprint: host.fingerprint };
const publicConnection = async (app: Ctx["app"], source: Source) => ({
  ...await publicSource(app, source), hostKey: fingerprintOnly(source.hostKey), pendingHost: fingerprintOnly(source.pendingHost),
});

function listedMetricState(s: Source): Source["metricState"] {
  if (s.connection.kind !== "ssh" || !s.metrics?.enabled || !s.metricState) return;
  try {
    const last = obj(s.metricState.last);
    const at = iso(last.at);
    const { cpu, memory, disk } = last;
    const percent = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100;
    if (!percent(cpu) || !percent(memory) || !percent(disk)) return;
    const aboveSince: NonNullable<Source["metricState"]>["aboveSince"] = {};
    for (const key of ["cpu", "memory", "disk"] as const) {
      const since = s.metricState.aboveSince?.[key];
      if (since === undefined) continue;
      try {
        const start = iso(since);
        if (Date.parse(start) <= Date.parse(at)) aboveSince[key] = start;
      } catch { /* 손상된 초과 시작 시각은 표시하지 않는다. */ }
    }
    return { last: { cpu, memory, disk, at }, aboveSince };
  } catch { return; } // 손상된 수치가 있어도 소스의 나머지 정보는 보인다.
}

/**
 * 목록 응답은 화면(모니터링 · 배포 칸 · 명령 템플릿)이 읽는 필드만 골라 만든다(#360). 저장 행을 그대로 펼치면 모양 검사를 통과한
 * 손상 행의 남은 필드(읽기 위치 `cursor` · 서버 키 원문 · 합성 값)가 응답에 실린다. 서버 키는 지문만, 수치 감시는 SSH 의 정규화된 값만.
 */
function listedProblemReason(s: { problemReason?: unknown; problemKeyPath?: unknown; connection: Source["connection"] }) {
  const reason = sourceProblemReason(s.problemReason);
  if (reason !== "key-permissions") return reason;
  const now = connectionKeyPath(s.connection);
  return now !== null && s.problemKeyPath === now ? reason : null;
}
function listedSource(s: Awaited<ReturnType<typeof sourcePresence>>) {
  const metricState = listedMetricState(s);
  return {
    id: s.id, projectId: s.projectId, name: s.name, agentId: s.agentId, autoDiagnose: s.autoDiagnose, connection: s.connection,
    status: s.status, ...(s.catchingUp === undefined ? {} : { catchingUp: s.catchingUp }), problem: s.problem,
    ...(s.setupPending === true ? { setupPending: true } : {}),
    // 서비스(저장소, #476) - 정한 소스에만 칸이 있다.
    ...(typeof s.repoRoot === "string" ? { repoRoot: s.repoRoot } : {}),
    problemNext: s.problemNext ?? null, problemCode: s.problemCode !== undefined && s.problemCode !== null && CLI_PROBLEMS.includes(s.problemCode) ? s.problemCode : null,
    // 키 권한 거절은 그 거절을 낸 키가 지금 키일 때만 알린다(ORB-507) - 키를 바꾼 뒤 옛 거절로 새 키의 권한을 바꾸는 명령이 나오지 않게.
    problemReason: listedProblemReason(s),
    // 서버 지문은 SSH 소스에서만 뜻이 있다 - 다른 종류에 남은 지문이 SSH 확인 안내를 켜지 않게.
    lastReadAt: s.lastReadAt ?? null, lastProbeAt: s.lastProbeAt ?? null,
    hostKey: s.connection.kind === "ssh" ? fingerprintOnly(s.hostKey) : null, pendingHost: s.connection.kind === "ssh" ? fingerprintOnly(s.pendingHost) : null,
    ...(s.connection.kind === "ssh" && s.metrics !== undefined ? { metrics: s.metrics } : {}),
    ...(metricState ? { metricState } : {}),
    secretPresent: s.secretPresent, secretProblems: s.secretProblems, cli: s.cli,
  };
}

/** 목록 줄의 서비스 저장소 이름(#476) - 고른 저장소가 아직 프로젝트에 있을 때만 칸이 있다. repoRoot 는 있는데 이 칸이 없으면 화면이 「빠진 저장소」로 말한다. */
function serviceRepoName(project: ReturnType<typeof getProject>, s: Source): { repoName?: string } {
  const name = typeof s.repoRoot === "string" ? project.repos.find((r) => r.rootCommit === s.repoRoot)?.name : undefined;
  return name === undefined ? {} : { repoName: name };
}
function approve(c: Ctx, projectId: string): void {
  if (!canApprove(c.app, c.person.id, projectId)) throw new OrbitError("FORBIDDEN", "이 프로젝트의 결정 권한이 없어요");
}
route("GET", "/api/observe/sources", async ({ app, query }) => {
  const sources = [];
  let skipped = 0;
  const projectId = query.has("projectId") ? word(query.get("projectId")) : undefined;
  // Native vault reads can launch PowerShell; keep the list bounded to one child at a time.
  // 모두 멈춤 중이면 정기 읽기를 돌리지 않는다 - '다음 정기 읽기: 곧' 대신 멈춤으로 보이게(ORB-291 S08)
  const paused = estopState(app.home).on;
  // 소스가 만든 열린 이슈(ORB-367) - 프로젝트마다 한 번만 훑는다. 모르면(손상 행) null, 화면은 숫자를 쓰지 않는다.
  const issueMaps = new Map<string, Map<string, SourceIssues> | null>();
  const issuesOf = (s: { id: string; projectId: string }): SourceIssues | null => {
    if (!issueMaps.has(s.projectId)) issueMaps.set(s.projectId, openIssuesBySource(app, s.projectId));
    const map = issueMaps.get(s.projectId);
    if (!map) return null;
    const found = map.get(s.id);
    return { open: found?.open ?? 0, latest: found?.latest ? { id: found.latest.id, title: found.latest.title } : null };
  };
  const limit = 500;
  ensureObserve(app);
  const readRows = () => all<{ id: string; agentId: string | null }>(app.db,
    `SELECT id, CASE WHEN json_valid(data) THEN json_extract(data, '$.agentId') END AS agentId
     FROM observe_sources ${projectId !== undefined ? "WHERE project_id = ?" : ""} ORDER BY id LIMIT ?`,
    ...(projectId !== undefined ? [projectId] : []), limit + 1);
  const initialRows = readRows();
  let reassignedDuringRead = false;
  for (const { id, agentId } of initialRows.slice(0, limit)) {
    try {
      const s = getSource(app, id);
      // getSource reparses the connection; validate the other fields, then copy only the listed ones (listedSource).
      if (word(s.id) !== id || (projectId !== undefined && s.projectId !== projectId)) bad();
      const project = getProject(app, word(s.projectId));
      if (getAgent(app, word(s.agentId)).projectId !== s.projectId) bad();
      if (s.agentId !== agentId) reassignedDuringRead = true;
      s.name = text(s.name, "소스 이름", { max: 80 });
      oneOfValue(s.status, ["new", "ok", "unreadable", "stopped"], "소스 상태");
      if (typeof s.autoDiagnose !== "boolean" || (s.catchingUp !== undefined && typeof s.catchingUp !== "boolean")) bad();
      if (s.problem !== null) text(s.problem, "소스 문제", { max: 8000 });
      if (s.problemNext !== undefined && s.problemNext !== null && !(PROBLEM_NEXT as readonly unknown[]).includes(s.problemNext)) s.problemNext = null;
      for (const at of [s.lastReadAt, s.lastAttemptAt, s.lastProbeAt]) if (at !== undefined && at !== null) iso(at);
      for (const host of [s.hostKey, s.pendingHost]) if (host !== null) {
        const key = obj(host);
        text(key.key, "서버 키", { max: 16000 });
        text(key.fingerprint, "서버 지문", { max: 200 });
      }
      if (typeof s.errorPattern !== "string" || s.errorPattern.length > 256) bad("에러 정규식");
      try { new RegExp(s.errorPattern); } catch { bad("에러 정규식"); }
      const presence = await sourcePresence(app, s);
      const assignment = routeForSource(app, s);
      const ready = assignment.id === null
        ? { ok: false, code: "agent_unavailable", reason: assignment.reason }
        : diagnosisReady(app, assignment.id);
      sources.push({ ...listedSource(presence), nextReadAt: paused ? null : nextReadAt(app, s), readPaused: paused, reading: sourceReading(app, s.id), assignment, ...serviceRepoName(project, s), diagnosisReady: ready, issues: issuesOf(s) });
    } catch { skipped++; } // No damaged settings or raw exception text crosses the list boundary.
  }
  // Vault reads can yield while sources are added, removed, or reassigned.
  const liveRows = readRows();
  const live = new Set(liveRows.map(row => row.id));
  const initial = new Map(initialRows.map(row => [row.id, row.agentId]));
  const truncated = initialRows.length > limit || liveRows.length > limit || reassignedDuringRead
    || liveRows.some(({ id, agentId }) => initial.get(id) !== agentId);
  // cliGuides: the one table of official install links and login commands (cli-guide.ts) - the screen never hardcodes them.
  return { sources: sources.filter(s => live.has(s.id)), skipped, truncated, cliGuides: cliGuides() };
});
route("POST", "/api/observe/sources", (c) => addSource(c.app, c.body, c.person.id));
route("PATCH", "/api/observe/sources/:id", async (c) => publicSource(c.app, await configureSsh(c.app, c.params.id!, c.body, c.person.id)));
// 이미 있는 소스의 서비스(저장소) 바꾸기 · 비우기(#476 R21) - 종류(ssh · cloudwatch · cli-template)와 설정 상태에 상관없이, 연결 설정 바꾸기와 같은 권한(전체 owner).
route("PUT", "/api/observe/sources/:id/service", (c) => {
  const s = setSourceService(c.app, c.params.id!, c.body, c.person.id);
  return { id: s.id, projectId: s.projectId, ...(s.repoRoot === undefined ? {} : { repoRoot: s.repoRoot }), assignment: routeForSource(c.app, s) };
});
function diagnosisReady(app: Ctx["app"], agentId: string) {
  const agent = getAgent(app, agentId);
  return unattendedAdmission(app, { kind: "observe-diagnose", trigger: "auto", projectId: agent.projectId, agentId, brain: agent.brain });
}
route("GET", "/api/observe/readiness/:agentId", c => diagnosisReady(c.app, c.params.agentId!));
route("POST", "/api/observe/sources/:id/connect", async c => {
  const s = getSource(c.app, c.params.id!); approve(c, s.projectId);
  const r = await connectSource(c.app, s.id, c.person.id, c.body);
  return { ...await publicSource(c.app, r), reading: sourceReading(c.app, s.id), nextReadAt: nextReadAt(c.app, r) };
});
route("DELETE", "/api/observe/sources/:id", async (c) => { await removeSource(c.app, c.params.id!, c.person.id); return { ok: true }; });
route("PUT", "/api/observe/sources/:id/secret", (c) => {
  if (Object.keys(c.body).some((key) => !["field", "value"].includes(key)) || Buffer.byteLength(JSON.stringify(c.body)) > 80_000) throw new OrbitError("BAD_INPUT", "비밀 입력의 형식·크기를 확인하세요");
  return setSourceSecret(c.app, c.params.id!, c.body.field, c.body.value, c.person.id);
});
route("DELETE", "/api/observe/sources/:id/secret", (c) => clearSourceSecret(c.app, c.params.id!, c.query.get("field"), c.person.id));
route("POST", "/api/observe/sources/:id/scan-host", async (c) => {
  if (Object.keys(c.body).some((key) => key !== "expectedFingerprint")) throw new OrbitError("BAD_INPUT", "지문 받기에는 알고 있는 지문(expectedFingerprint)만 넣을 수 있어요");
  return publicConnection(c.app, await scanHost(c.app, c.params.id!, c.person.id, c.body.expectedFingerprint));
});
route("POST", "/api/observe/sources/:id/confirm-host", (c) => publicConnection(c.app, confirmHost(c.app, c.params.id!, c.body.fingerprint, c.person.id)));
// 확인(probe)은 연결만 본다 - 응답에 다음 정기 읽기 시각을 실어 화면이 "에러는 정기 읽기에 모아요" 를 말하게 한다(ORB-259).
route("GET", "/api/observe/sources/:id/probe", c => sshProbeProgress(c.app, c.params.id!, c.person.id));
route("POST", "/api/observe/sources/:id/probe", async (c) => {
  if (c.body.steps === true) return probeSshSource(c.app, c.params.id!, c.person.id, c.body);
  const s = getSource(c.app, c.params.id!); approve(c, s.projectId);
  const r = await readSource(c.app, s.id, true);
  return { ...await publicSource(c.app, r), nextReadAt: nextReadAt(c.app, r) };
});
route("POST", "/api/observe/sources/:id/finish-setup", async c => {
  const id = c.params.id!;
  const source = await finishSshSource(c.app, id, c.person.id);
  if (source.setupPending) throw new OrbitError("HOLD", "첫 로그를 읽지 못했어요. 읽기 시험을 다시 해 주세요");
  const { name, agentId, projectId, hostKey, lastReadAt, readResult, metrics, metricState } = source;
  return { id, name, agentId, projectId, hostKey: fingerprintOnly(hostKey), lastReadAt, readResult,
    metricsEnabled: metrics?.enabled, sample: metricState?.last ?? null,
    nextReadAt: estopState(c.app.home).on ? null : nextReadAt(c.app, source) };
});
route("GET", "/api/observe/sources/:id/actions", (c) => ({ actions: actionsFor(c.app, c.params.id!) })); // 지운 원천은 빈 목록(ORB-182)
route("POST", "/api/observe/sources/:id/actions", (c) => setAction(c.app, c.params.id!, c.body, c.person.id));
route("GET", "/api/observe/work/:id", async (c) => {
  const w = getWork(c.app, c.params.id!);
  const incident = incidentFor(c.app, w.id);
  const sources = incident ? listSources(c.app, w.projectId).filter((s) => incident.sourceIds.includes(s.id)) : [];
  // estop: 지금 모두 멈춤인지(ORB-301) - 'ESTOP 이라 건너뛴' 옛 진단 줄이 풀린 뒤에도 「모두 멈춤 풀기」를 계속 보이지 않게. 켜고 끄면 하트비트 변경 알림으로 화면이 다시 읽는다.
  const visible = [];
  for (const source of sources) visible.push(await publicSource(c.app, source));
  return { incident, sources: visible, diagnoses: diagnoses(c.app, w.id), actions: sources.flatMap((s) => actionsFor(c.app, s.id)), executions: incident ? executionsFor(c.app, w.id) : [], estop: estopState(c.app.home).on };
});
route("POST", "/api/observe/work/:id/diagnose", (c) => {
  const w = getWork(c.app, c.params.id!); approve(c, w.projectId);
  return diagnose(c.app, w.id, String(c.body.sourceId), "human");
});
route("POST", "/api/observe/work/:id/action", (c) => {
  const w = getWork(c.app, c.params.id!); approve(c, w.projectId);
  return proposeAction(c.app, String(c.body.sourceId), w.id, c.body.name, typeof c.body.reason === "string" ? c.body.reason : "사람 제안", c.actor);
});
// 카드의 실행 기록 - 카드를 볼 수 있는 사람(GET /api/approvals/:id 와 같은 범위)이 읽는다. 쓰기 없음(ORB-250).
route("GET", "/api/observe/actions/:id/execution", async (c) => {
  const { getApproval } = await import("../../approvals/approvals.ts");
  const a = getApproval(c.app, c.params.id!);
  if (a.kind !== "observe-action") throw new OrbitError("NOT_FOUND", "서버 행동 카드가 아니에요");
  return { execution: executionOf(c.app, a.id) };
});
route("POST", "/api/observe/actions/:id/execute", async (c) => {
  const { getApproval } = await import("../../approvals/approvals.ts");
  const a = getApproval(c.app, c.params.id!);
  if (!a.projectId) throw new OrbitError("FORBIDDEN", "프로젝트가 없어요");
  approve(c, a.projectId);
  return executeAction(c.app, a.id);
});
