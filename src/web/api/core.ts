// 뼈대 API - 세션·지금 할 일·조직(프로젝트·사람·에이전트·목표·일감)·run·두뇌·승인 카드·git 카드·감사.
import { listApprovals, answerByOf, applyApproval, blockedAnswers, canAnswerApproval, getApproval, receiveApproval } from "../../approvals/approvals.ts";
import { requestUnattendedLocal } from "../../approvals/kinds.ts";
import { brainRetired, brainRunInfo, getBrain, lastProbeOf, listBrains, probeBrain, probeGen, probeTicket, recordProbe } from "../../brains/index.ts";
import { publicBrainProfile } from "../../brains/address.ts";
import { authOf, keyEnvOf, MODEL_SUGGESTIONS } from "../../brains/auth.ts";
import { brainKeyPresence, clearBrainKey, deleteBrainWithSecrets, saveBrainWithSecrets, setBrainKey } from "../../brains/secrets.ts";
import { detectBrains } from "../../brains/detect.ts";
import { type App, developmentMode } from "../../core/app.ts";
import { suggestOrbLook } from "../../brains/orb-look.ts";
import { probeReadOnly, readOnlyStatus, withProbeSlot } from "../../brains/readonly-probe.ts";
import { AUDIT_PREFIX, audit, auditPage, auditPrefixes } from "../../core/audit.ts";
import { maskOrbitAuth } from "../../core/auth-secrets.ts";
import { tx } from "../../core/db.ts";
import { admit } from "../../core/hooks.ts";
import { OrbitError, idOf, intIn, text } from "../../core/errors.ts";
import { createAgent, getAgent, leadOf, listAgents, orgChart, releaseAgent, setAgentLook, setAgentStatus, updateAgent } from "../../org/agents.ts";
import { createGoal, goalTree, setGoalStatus, goalSubtreeIds } from "../../org/goals.ts";
import { type Person, addPerson, attachRepo, canApprove, canManageProject, createProject, getPerson, getProject, listMembers, listPeople, myRolesOf, removeMember, repoAgentInput, setMember, setRepoAgent, setRepoBranch, syncProjects, updateProject } from "../../org/projects.ts";
import { serviceMap } from "../../org/service-map.ts";
import { targets } from "../../deploy/store.ts";
import { pickupStatus } from "../../heartbeat/pickup-scope.ts";
import { unattendedView } from "../../heartbeat/gates.ts";
import { getSource, openIssuesBySource } from "../../observe/store.ts";
import { agentRunStates, endRun, hasSuccessfulObserveReads, listRunPage, listRuns, RUN_STATUSES, type RunStatus, startRun, touchRun } from "../../org/runs.ts";
import { WORK_STATUSES } from "../../org/schema.ts";
import { type WorkFilter, type WorkStatus, createWork, getWork, listWork, maskWorkText, transitionWork, updateWork, waitingOn, workBlockedBy, workCounts, workTextMasker } from "../../org/work.ts";
import { answerGitCard, applyGitCard, checkLogOf, checkNow, issueGitCardOff, repoOf, reviewAsRun, safeRev, trustHeadOf } from "../gitcards.ts";
import { listNotifications, markRead } from "../../notify/notify.ts";
import { type Handler, route } from "../router.ts";
import { attentionWithDecisionTimes } from "../attention-times.ts";
import { cardStateOff } from "../offload.ts";
import { VERSION } from "../../version.ts";
import { ledgerStatusOfRuns } from "../../budget/ledger.ts";
import { loadAgents } from "../../runner/agents.ts";


/** 목록 개수 - 없으면 기본값, 숫자가 아니면 거절. */
function limitOf(query: URLSearchParams, def: number): number {
  const v = query.get("limit");
  if (v === null || v === "") return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new OrbitError("BAD_INPUT", "limit 은 1 이상의 정수여야 해요");
  return n;
}

/** 이 프로젝트의 결정·검사(저장소 코드 실행)는 전체 owner 이거나 프로젝트 owner·approver 만. */
function mustApprove(app: Parameters<typeof getPerson>[0], person: Person, projectId: string | null): void {
  if (!canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트의 결정 권한이 없어요`);
}

/**
 * 프로젝트 설정·저장소 승인·에이전트(일을 시작하는 쪽)는 전체 owner 이거나 그 프로젝트의 owner 만.
 * 프로젝트에 묶이지 않은 것(projectId 없음)은 전체 owner 만 - 다른 프로젝트 승인자가 넘어오지 못하게.
 */
function mustManage(app: Parameters<typeof getPerson>[0], person: Person, projectId: string | null): void {
  if (projectId === null) {
    if (person.role !== "owner") throw new OrbitError("FORBIDDEN", "프로젝트를 정하지 않은 일(새 프로젝트로 붙이기 등)은 전체 owner 만 할 수 있어요 - owner 에게 부탁해 주세요");
    return;
  }
  if (!canManageProject(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트를 관리할 권한이 없어요`);
}

/** 이 PC 전체에 걸리는 설정(두뇌 = 실행할 CLI 정의)은 전체 owner 만. */
function mustOwner(person: Person, what: string): void {
  if (person.role !== "owner") throw new OrbitError("FORBIDDEN", `${what} - owner 만 할 수 있어요`);
}

const optProject = (v: unknown): string | null => (v === undefined || v === null || v === "" ? null : idOf(v, "프로젝트"));

/** 결정 권한이 있는 사람만 부를 수 있는 저장소 길(:id = 프로젝트). */
const asApprover = (h: Handler): Handler => (c) => {
  mustApprove(c.app, c.person, c.params.id as string);
  return h(c);
};

/** "person:<id>" 같은 행위자 표기를 사람이 읽는 이름으로(모르면 그대로). */
function nameOfActor(app: Parameters<typeof getPerson>[0], actor: string): string {
  if (!actor.startsWith("person:")) return actor;
  try {
    return getPerson(app, actor.slice(7)).name;
  } catch {
    return actor;
  }
}

route("GET", "/api/session", ({ app, person, session }) => ({ person, csrf: session.csrf, version: VERSION, bootId: app.bootId, now: app.now().toISOString(), platform: process.platform }));
route("GET", "/api/attention", ({ app, person }) => attentionWithDecisionTimes(app, person));
// ORB-538: prefix(동작 앞부분, 쉼표로 여럿)로 서버가 거르고, before(앞 쪽의 next)로 끝까지 이어 읽는다. prefixes 는 첫 쪽(before 없음)에만.
route("GET", "/api/audit", ({ app, query }) => {
  const rawPrefix = query.get("prefix");
  const prefixes = rawPrefix === null || rawPrefix === "" ? undefined : rawPrefix.split(",");
  if (prefixes !== undefined && !prefixes.every((p) => AUDIT_PREFIX.test(p))) throw new OrbitError("BAD_INPUT", "감사 기록 종류 모양이 아니에요");
  const rawBefore = query.get("before");
  const before = rawBefore === null || rawBefore === "" ? undefined : Number(rawBefore);
  if (before !== undefined && (!/^[1-9][0-9]{0,15}$/.test(rawBefore!) || !Number.isSafeInteger(before))) throw new OrbitError("BAD_INPUT", "before 는 1 이상의 정수여야 해요");
  const page = auditPage(app, { subject: query.get("subject") ?? undefined, limit: limitOf(query, 100), ...(prefixes ? { prefixes } : {}), ...(before === undefined ? {} : { before }) });
  return before === undefined ? { ...page, prefixes: auditPrefixes(app) } : page;
});

// ── 프로젝트·사람 ──
// myRoles(ORB-244): 로그인한 사람 자신의 구성원 역할만 - 화면이 할 수 없는 버튼을 미리 끈다(서버 검사는 그대로).
// rolesFor(묶음 1): 그 역할이 누구의 것인지 - 다른 탭에서 로그인이 바뀐 옛 탭이 새 사람의 역할을 제 것으로 쓰지 않게(응답 순서에 기대지 않음).
route("GET", "/api/projects", ({ app, person }) => ({ projects: syncProjects(app), myRoles: myRolesOf(app, person.id), rolesFor: person.id }));
route("POST", "/api/projects", ({ app, body, actor }) => createProject(app, { name: body.name, mode: body.mode, customerId: body.customerId }, actor));
// 저장소 승인 = 이 PC 에서 그 저장소의 검사 명령을 돌려도 된다는 뜻 - 붙일 프로젝트의 관리자만, 프로젝트를 정하지 않으면 전체 owner 만.
route("POST", "/api/repos", ({ app, body, actor, person }) => {
  mustManage(app, person, optProject(body.projectId));
  // reattached: 이미 그 프로젝트에 붙어 있던 저장소를 다시 붙였나(ORB-272) - 화면 알림을 가른다. 프로젝트 모양은 그대로.
  const r = attachRepo(app, { repoDir: text(body.path, "저장소 경로", { max: 400 }), name: body.name, projectId: body.projectId, actor });
  return { ...r.project, reattached: r.reattached };
});
route("GET", "/api/projects/:id", ({ app, params, person }) => {
  const p = getProject(app, params.id as string);
  // runs: 성공한 모니터링 정기 읽기는 뺀다(홈과 같은 규칙) - 몇 분마다 쌓여 위임·실패한 실행이 30건 밖으로 밀렸다. 전부는 실행 기록 화면(/api/runs)에서 본다.
  // runsHidObserveReads: 뺀 것이 하나라도 있으면 true - 화면은 그때만 뺐다고 말한다
  // unattended(ORB-300): 무인 실행 안내를 입장 규칙 그대로 - 격리 장소가 있는지, 자동 검사·무인 맡기기(두뇌 장소까지)가 각각 열리는지
  // 이슈는 열린 것만 읽는다 - 끝난 것이 상한(200)을 먼저 채워 열린 이슈가 '없어요'로 보이지 않게(RV3-M1)
  return { project: p, members: listMembers(app, p.id), canManageMembers: canManageProject(app, person.id, p.id), agents: listAgents(app, { projectId: p.id }), runs: listRuns(app, { projectId: p.id, hideSuccessfulObserveReads: true, limit: 30 }), runsHidObserveReads: hasSuccessfulObserveReads(app, p.id), work: listWorkForView(app, { projectId: p.id, status: ["backlog", "todo", "in_progress", "in_review", "blocked"], limit: 200 }), approvals: listApprovals(app, { projectId: p.id, status: ["open", "answered"] }), unattended: unattendedView(app, p.id, leadOf(app, p.id)?.brain ?? null) };
});
route("PATCH", "/api/projects/:id", ({ app, params, body, actor, person }) => {
  mustManage(app, person, params.id as string);
  return updateProject(app, params.id as string, body, actor);
});
// 저장소 기본 브랜치(#470) - 프로젝트 설정 바꾸기와 같은 권한. null 이면 프로젝트 감시 브랜치를 따른다. 칸이 빠진 본문은 비우기로 읽지 않는다.
// 저장소 담당 에이전트(#476)도 같은 길 · 같은 권한 - 본문에 agentId 칸이 있을 때만 바꾼다. 두 칸이 다 없으면 400(빈 본문을 비우기로 읽지 않는다).
route("PATCH", "/api/projects/:id/repos/:root", ({ app, params, body, actor, person }) => {
  mustManage(app, person, params.id as string);
  const projectId = params.id as string;
  const root = params.root as string;
  const hasBranch = Object.hasOwn(body, "baseBranch");
  const hasAgent = Object.hasOwn(body, "agentId");
  if (!hasAgent && body.baseBranch !== null && typeof body.baseBranch !== "string") throw new OrbitError("BAD_INPUT", "기본 브랜치를 이름으로 적거나 비워 주세요");
  if (hasBranch && body.baseBranch !== null && typeof body.baseBranch !== "string") throw new OrbitError("BAD_INPUT", "기본 브랜치를 이름으로 적거나 비워 주세요");
  // 담당 값을 먼저 검사한다 - 담당이 거절될 요청이 브랜치만 바꾸고 끝나지 않게.
  if (hasAgent) repoAgentInput(app, projectId, body.agentId);
  const out = hasBranch ? setRepoBranch(app, projectId, root, body.baseBranch as string | null, actor) : null;
  return hasAgent ? setRepoAgent(app, projectId, root, body.agentId, actor) : out;
});
// 서비스 지도(#476) - 저장소마다 기본 branch 끝 commit 의 .orbit/service.json(git 객체). 프로젝트 읽기와 같은 범위(로그인).
// deployTargetId: 같은 프로젝트의 꺼지지 않은 배포 대상 중 이름이 같은 하나(공백 · 대소문자 무시) - org 가 deploy 를 모르게 여기서 잇는다.
// 배포 대상 목록을 읽을 수 없는 사람(전체 owner 도 구성원도 아님 - GET /api/deploy/targets 와 같은 기준)에게는 대상 id 를 싣지 않는다.
route("GET", "/api/projects/:id/services", async ({ app, params, person }) => {
  const p = getProject(app, params.id as string);
  const rows = await serviceMap(app, p.id);
  const key = (s: string) => s.trim().toLowerCase();
  const canReadTargets = person.role === "owner" || listMembers(app, p.id).some((m) => m.personId === person.id);
  const live = canReadTargets ? targets(app, p.id).filter((t) => t.archived !== true && t.deleting !== true) : [];
  return {
    services: rows.map((r) => {
      const want = r.service?.deployTarget;
      const hits = want === undefined ? [] : live.filter((t) => key(t.name) === key(want));
      return hits.length === 1 ? { ...r, deployTargetId: hits[0]!.id } : r;
    }),
  };
});
route("POST", "/api/projects/:id/unattended", ({ app, params, body, actor, person }) => {
  mustManage(app, person, params.id as string);
  return requestUnattendedLocal(app, params.id as string, body.allow !== false, actor);
});
route("PUT", "/api/projects/:id/members/:personId", ({ app, params, body, actor, person }) => {
  if (!canManageProject(app, person.id, params.id as string)) throw new OrbitError("FORBIDDEN", "구성원은 owner 만 바꿀 수 있어요");
  // 전체 viewer 는 변경 요청이 이 서버에서 막혀 프로젝트 결정에 답할 수 없다 - 답할 수 있는 것처럼 넣지 않는다.
  const target = getPerson(app, params.personId as string);
  if (target.role === "viewer" && body.role !== "viewer") throw new OrbitError("BAD_INPUT", `${target.name} 님은 전체 역할이 보기만이라 프로젝트 결정에 답할 수 없어요 - 사람·기록에서 역할을 먼저 바꿔 주세요`); // GUARD:orb184-viewer-member
  setMember(app, params.id as string, params.personId as string, body.role, actor);
  return { ok: true };
});
route("DELETE", "/api/projects/:id/members/:personId", ({ app, params, actor, person }) => {
  if (!canManageProject(app, person.id, params.id as string)) throw new OrbitError("FORBIDDEN", "구성원은 owner 만 바꿀 수 있어요"); // GUARD:orb184-member-remove
  removeMember(app, params.id as string, params.personId as string, actor);
  return { ok: true };
});
route("GET", "/api/people", ({ app }) => ({ people: listPeople(app) }));
route("POST", "/api/people", ({ app, body, actor, person }) => {
  if (person.role !== "owner") throw new OrbitError("FORBIDDEN", "사람은 owner 만 추가할 수 있어요");
  return addPerson(app, { name: body.name, role: body.role }, actor);
});

// ── git 카드·검사·리뷰(저장소 단위) ──
const repoPath = (app: Parameters<typeof repoOf>[0], params: Record<string, string>): string => repoOf(app, params.id as string, params.root as string).path;
// 검사 로그·실패 테스트 이름(ORB-253) - 카드와 같은 읽기 권한(로그인한 사람). 로그는 이미 가려져 있다.
route("GET", "/api/projects/:id/repos/:root/checks/:receipt", ({ app, params }) => checkLogOf(app, repoPath(app, params), params.receipt as string));
/**
 * 이 범위(head)가 위임 후보면 그 이슈 - 변경 화면 머리가 '어느 이슈의 변경인지'를 카드가 적용된 뒤에도 말하게(홈의 결정 줄은 적용되면 사라진다).
 * 저장된 위임 실행에서만 찾는다(DB 만, git 없음 · 최근 200건). 못 찾으면 null - 화면은 이름 없이 그린다(짐작하지 않는다).
 */
function workOfRange(app: Parameters<typeof getWork>[0], projectId: string, root: string, head: string | undefined): { id: string; title: string } | null {
  if (head === undefined) return null;
  const run = listRuns(app, { projectId, kind: "delegate", status: "succeeded", limit: 200 }).find((r) => r.outcome === "candidate" && r.refs.repoRoot === root && r.refs.commit === head && typeof r.workItemId === "string");
  if (run === undefined || typeof run.workItemId !== "string") return null;
  try {
    const w = getWork(app, run.workItemId);
    return w.projectId === projectId ? { id: w.id, title: maskOrbitAuth(app, w.title) } : null;
  } catch {
    return null;
  }
}
route("GET", "/api/projects/:id/repos/:root/card", async ({ app, params, query }) => {
  // 저장소 화면은 이 카드와 판정이 와야 merge 버튼을 켠다 - attention 의 저장소마다 카드 뒤에 줄 서지 않게 판정 읽기 줄로(#433).
  const cs = await cardStateOff(app, repoPath(app, params), safeRev(query.get("head")), safeRev(query.get("base")), undefined, false, "read");
  return { ...cs, work: workOfRange(app, params.id as string, params.root as string, cs.head) };
});
route("POST", "/api/projects/:id/repos/:root/card/issue", asApprover(({ app, params, body, actor, person }) => issueGitCardOff(app, repoPath(app, params), actor, { head: safeRev(body.head as string), base: safeRev(body.base as string), renew: body.renew === true, beforeWrite: () => { mustApprove(app, person, params.id as string); repoPath(app, params); } })));
route("POST", "/api/projects/:id/repos/:root/card/answer", async ({ app, params, body, person }) =>
  (await answerGitCard(app, params.id as string, repoPath(app, params), person, { answer: body.answer, seenViewHash: body.seenViewHash, cardId: body.cardId, version: body.version, head: safeRev(body.head as string), base: safeRev(body.base as string) })),
);
route("POST", "/api/projects/:id/repos/:root/card/apply", asApprover(async ({ app, params, body, actor, person }) => (await applyGitCard(app, params.id as string, repoPath(app, params), actor, { cardId: body.cardId, version: body.version, head: safeRev(body.head as string), base: safeRev(body.base as string), beforeWrite: () => { mustApprove(app, person, params.id as string); repoPath(app, params); } }))));
route("POST", "/api/projects/:id/repos/:root/check", asApprover(({ app, params, body, actor }) => checkNow(app, repoPath(app, params), actor, { head: safeRev(body.head as string), base: safeRev(body.base as string), trustExternal: trustHeadOf(body.trustExternal) })));
// 사람이 누른 리뷰도 리뷰 에이전트를 부르는 일이다 - 예산 입장 검사를 거치고 run(kind review)으로 원장에 남는다.
route("POST", "/api/projects/:id/repos/:root/review", asApprover(({ app, params, body, actor }) =>
  reviewAsRun(app, repoPath(app, params), actor, { agent: typeof body.agent === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(body.agent) ? body.agent : undefined, head: safeRev(body.head as string), base: safeRev(body.base as string), trigger: "human", projectId: params.id as string }),
));

// ── 에이전트·조직도 ──
route("GET", "/api/agents", ({ app, query }) => {
  const agents = listAgents(app, { projectId: query.get("projectId") ?? undefined, includeRetired: query.get("all") === "1" });
  const states = agentRunStates(app, agents.map(a => a.id));
  return { agents, runStates: Object.fromEntries(agents.map(a => [a.id, states[a.id] ?? { running: false, latestStatus: null }])) };
});
route("GET", "/api/org", ({ app }) => ({ roots: orgChart(app) }));
route("POST", "/api/agents", ({ app, body, actor, person }) => {
  mustManage(app, person, optProject(body.projectId));
  return createAgent(app, body as { name: unknown }, actor);
});
/** 에이전트를 고치는 길은 그 에이전트가 속한 프로젝트의 관리자만(프로젝트 없는 에이전트는 전체 owner). */
const asAgentManager = (h: Handler): Handler => (c) => {
  mustManage(c.app, c.person, getAgent(c.app, c.params.id as string).projectId);
  return h(c);
};
route("GET", "/api/agents/:id", ({ app, params, person }) => {
  const agent = getAgent(app, params.id as string);
  const canManageLook = agent.projectId === null ? person.role === "owner" : canManageProject(app, person.id, agent.projectId);
  let reviewBrainKnown: boolean | null = null;
  if (agent.reviewBrain !== null) { // GUARD:orb154-presence-empty
    try { reviewBrainKnown = loadAgents(app.home).byName.has(agent.reviewBrain); } // GUARD:orb154-presence
    catch { reviewBrainKnown = false; } // GUARD:orb154-presence-error
  }
  // brainRetired(ORB-208): 두뇌가 등록부에 없는 옛 내장 이름이면 true - 화면이 "못 찾음" 대신 "더 지원하지 않는 종류"로 보인다.
  return { agent, reviewBrainKnown, brainRetired: brainRetired(app, agent.brain), canManageLook, runs: withCostLedger(app, { runs: listRuns(app, { agentId: agent.id, limit: 30 }) }).runs };
});
route("POST", "/api/agents/:id/look/suggest", asAgentManager(({ app, params, body }) => suggestOrbLook(app, params.id as string, body)));
route("PUT", "/api/agents/:id/look", asAgentManager(({ app, params, body, actor }) => {
  if (body.look === null) throw new OrbitError("BAD_INPUT", "기본 모양은 기본으로 버튼을 쓰세요");
  return setAgentLook(app, params.id as string, body.look, actor);
}));
route("DELETE", "/api/agents/:id/look", asAgentManager(({ app, params, actor }) => setAgentLook(app, params.id as string, null, actor)));
route("PATCH", "/api/agents/:id", asAgentManager(({ app, params, body, actor }) => updateAgent(app, params.id as string, intIn(body.version, "version", 1, Number.MAX_SAFE_INTEGER), body, actor)));
route("POST", "/api/agents/:id/status", asAgentManager(({ app, params, body, actor }) => setAgentStatus(app, params.id as string, body.status, actor)));
route("POST", "/api/agents/:id/release", asAgentManager(({ app, params, body, actor }) => releaseAgent(app, params.id as string, text(body.reason, "멈춤 사유", { max: 80 }), actor)));

// ── 목표·일감 ──
route("GET", "/api/goals", ({ app }) => ({ roots: goalTree(app) }));
// 목표는 프로젝트에 묶이지 않는다 - 전체 owner·approver 만(프로젝트 구성원 역할만 있는 사람은 못 고친다).
route("POST", "/api/goals", ({ app, body, actor, person }) => {
  mustApprove(app, person, null);
  return createGoal(app, body as { title: unknown }, actor);
});
route("POST", "/api/goals/:id/status", ({ app, params, body, actor, person }) => {
  mustApprove(app, person, null);
  return setGoalStatus(app, params.id as string, body.status, actor);
});
function listWorkForView(app: App, filter: WorkFilter) {
  return listWork(app, filter).map(workTextMasker(app));
}

route("GET", "/api/work", ({ app, query }) => {
  const st = query.getAll("status").filter((s): s is WorkStatus => (WORK_STATUSES as readonly string[]).includes(s));
  // subgoals=1 - 목표의 하위 목표 일감까지(목표 진척 숫자와 같은 범위). 거르기는 상한(500) 전에 서버가 한다(ORB-257 Codex r1).
  const goalId = query.get("goalId") ?? undefined;
  const sub = goalId !== undefined && query.get("subgoals") === "1";
  const projectId = query.get("projectId") ?? undefined;
  // parentId(#472) - 하위 이슈 목록
  const parentRaw = query.get("parentId");
  const parentId = parentRaw === null ? undefined : idOf(parentRaw, "상위 이슈");
  const sourceId = query.get("sourceId");
  const shape = { goalId: sub ? undefined : goalId, goalIds: sub ? goalSubtreeIds(app, goalId) : undefined };
  if (sourceId !== null) {
    const id = idOf(sourceId, "모니터링 소스");
    const source = getSource(app, id);
    if (source.id !== id || (projectId !== undefined && source.projectId !== projectId)) throw new OrbitError("NOT_FOUND", "이 프로젝트에 그 모니터링 소스가 없어요");
    const bySource = openIssuesBySource(app, source.projectId);
    if (bySource === null) throw new OrbitError("UNAVAILABLE", "이 소스의 열린 이슈를 확인하지 못했어요");
    const open = (st.length > 0 ? st : WORK_STATUSES).filter((status) => status !== "done" && status !== "cancelled");
    const ids = bySource.get(id)?.ids ?? [];
    return { items: open.length === 0 ? [] : listWorkForView(app, { ...shape, projectId: source.projectId, parentId, status: open, ids }) };
  }
  return { items: listWorkForView(app, { ...shape, projectId, parentId, status: st.length > 0 ? st : undefined, monitoring: query.get("monitoring") === "1" }), ...(query.size === 0 ? { counts: workCounts(app) } : {}) };
});
// 일감은 그 프로젝트의 결정 권한(전체 owner·프로젝트 owner·approver)이 있는 사람만 만들고 고친다.
route("POST", "/api/work", ({ app, body, actor, person }) => {
  mustApprove(app, person, idOf(body.projectId, "프로젝트"));
  // 사람이 만드는 일감의 출처는 늘 local - 트래커 출처(github·gitlab)는 트래커 가져오기만 정한다(4단 통합, 트래커 리뷰).
  return createWork(app, { ...(body as { projectId: unknown; title: unknown }), source: "local" }, actor);
});
const asWorkApprover = (h: Handler): Handler => (c) => {
  mustApprove(c.app, c.person, getWork(c.app, idOf(c.params.id, "이슈")).projectId);
  return h(c);
};
route("GET", "/api/work/:id", ({ app, params }) => {
  const w = maskWorkText(app, getWork(app, idOf(params.id, "이슈")));
  const blockedBy = w.status === "blocked" ? workBlockedBy(app, w.id) : null;
  // pickup(ORB-300): 리드가 스스로 집는지·왜 안 집는지 - 안 집으면 화면이 「담당에게 맡기기」 길을 보인다
  const pickup = pickupStatus(app, w);
  if (pickup?.after) pickup.after.title = maskOrbitAuth(app, pickup.after.title);
  // waitingOn(#471): 앞 이슈 중 끝나지 않은 것(취소 포함) - 제목은 가려져 있다
  return { ...w, projectName: getProject(app, w.projectId).name, createdByName: nameOfActor(app, w.createdBy), pickup, blockedBy, waitingOn: waitingOn(app, w) };
});
route("PATCH", "/api/work/:id", asWorkApprover(({ app, params, body, actor }) => updateWork(app, params.id as string, intIn(body.version, "version", 1, Number.MAX_SAFE_INTEGER), body, actor)));
route("POST", "/api/work/:id/transition", asWorkApprover(({ app, params, body, actor }) =>
  maskWorkText(app, transitionWork(app, params.id as string, body.status, actor)),
));

// ── run ──
/** 실행 기록 거르기 - status=failed,held(쉼표), hide=observe-read 또는 observe-read-succeeded. 모르는 값은 거절한다. */
function runStatusesOf(query: URLSearchParams): RunStatus[] | undefined {
  const v = query.get("status");
  if (v === null || v === "") return undefined;
  const xs = v.split(",");
  if (!xs.every((x): x is RunStatus => (RUN_STATUSES as readonly string[]).includes(x))) throw new OrbitError("BAD_INPUT", "status 는 running·succeeded·failed·cancelled·held 중에서 골라 주세요");
  return xs;
}
function hideOf(query: URLSearchParams): { hideObserveReads?: boolean; hideSuccessfulObserveReads?: boolean } {
  const v = query.get("hide");
  if (v === null || v === "") return {};
  if (v === "observe-read") return { hideObserveReads: true };
  if (v === "observe-read-succeeded") return { hideSuccessfulObserveReads: true };
  throw new OrbitError("BAD_INPUT", "hide 는 observe-read 또는 observe-read-succeeded로 골라 주세요");
}
route("GET", "/api/runs", ({ app, query }) => withCostLedger(app, listRunPage(app, {
  projectId: query.get("projectId") ?? undefined, agentId: query.get("agentId") ?? undefined,
  statuses: runStatusesOf(query), ...hideOf(query), limit: limitOf(query, 50),
}, query.get("before"))));
/** 화면이 구독 run 을 금액 대신 '구독'으로 보이게 run 마다 원장 상태를 싣는다(ORB-539). 원장 줄이 없으면 칸 없음. */
function withCostLedger<T extends { runs: { id: string }[] }>(app: App, page: T): T {
  const st = ledgerStatusOfRuns(app, page.runs.map((r) => r.id));
  return { ...page, runs: page.runs.map((r) => (st.has(r.id) ? { ...r, costLedger: st.get(r.id) } : r)) };
}

// ── 두뇌 ──
route("GET", "/api/brains", async ({ app }) => {
  const brains = await Promise.all(listBrains(app).map(async (b) => {
    const keyPresent = authOf(b).mode === "vault-key" ? await brainKeyPresence(app, b.name) : null;
    // lastProbe(ORB-272): 지금 설정에서 사람이 마지막으로 누른 연결 확인 - 설정이 바뀌었으면 null
    return { ...publicBrainProfile(b), auth: authOf(b), keyPresent, lastProbe: lastProbeOf(app, b, keyPresent), probeGen: probeGen(app, b.name) };
  }));
  // 읽기 전용 프로필마다 마지막 확인 결과(없으면 null) - current 가 false 면 지문이 바뀌어 효력이 없다. 지문의 --version 은 이벤트 루프를 막지 않게 함께 기다린다.
  const ro = brains.filter((b) => b.permission === "read-only" && !b.unsupported);
  const statuses = await Promise.all(ro.map((b) => readOnlyStatus(app, b.name)));
  // 리뷰 프로필(ORB-13)은 두뇌와 다른 이름 공간 - 고르는 칸에 필요한 이름만 준다(argv·env·경로는 주지 않음). 못 읽으면 원문 없이 표시만.
  let reviewProfiles: string[] = [];
  let reviewProfilesError = false;
  try {
    reviewProfiles = [...loadAgents(app.home).byName.keys()].sort();
  } catch {
    reviewProfilesError = true;
  }
  // platform(ORB-241) - 화면은 codex 의 Windows 샌드박스 칸을 Windows 에서만 보인다.
  return { brains, readOnly: Object.fromEntries(ro.map((b, i) => [b.name, statuses[i] ?? null])), reviewProfiles, ...(reviewProfilesError ? { reviewProfilesError } : {}), platform: process.platform };
});
route("GET", "/api/brains/kinds", async ({ app }) => {
  let usable = false;
  try { usable = (await app.vault.status()).ok; } catch { /* 금고 원문은 반환하지 않는다 */ }
  const kinds = (["claude-code", "codex", "orbit", ...(developmentMode(app) ? ["fake"] : [])]).map((kind) => ({ kind, label: kind === "orbit" ? "API 직접" : kind === "claude-code" ? "Claude Code" : kind === "codex" ? "Codex" : "시험용", authModes: kind === "fake" ? ["env"] : kind === "orbit" ? ["vault-key", "env"] : ["cli-login", "vault-key", "env"], keyEnv: kind === "orbit" ? { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY" } : keyEnvOf({ kind: kind as "claude-code" | "codex" | "orbit" | "fake", options: {} }), models: MODEL_SUGGESTIONS[kind as keyof typeof MODEL_SUGGESTIONS] }));
  return { kinds, vault: { ok: usable, reason: usable ? null : "OS 자격 증명 저장소를 쓸 수 없어요 - 환경변수 이름 방식을 사용하세요" } };
});
// 첫 세팅(ORB-196) - 두뇌를 만들기 전에 이 PC 의 Claude Code·Codex CLI 와 로그인 상태만 읽는다. 저장·감사 없음, 모델 호출 없음.
// 이 PC 전체 설정을 위한 정보라 전체 owner 만. 응답은 종류·찾음·로그인 상태·방식뿐.
route("GET", "/api/brains/detect", async ({ app, person }) => {
  mustOwner(person, "모델 찾기");
  const found = await detectBrains(app);
  return { brains: found.map((b) => ({ kind: b.kind, found: b.found, login: b.login === null ? null : { status: b.login.status, authMethod: b.login.authMethod } })) };
});
route("POST", "/api/brains", async ({ app, body, actor, person }) => {
  mustOwner(person, "모델 설정");
  // createOnly(ORB-196 R2): true 면 같은 이름이 없을 때만 만든다(있으면 409, 기존 행 그대로). 없거나 false 면 #195 계약 그대로(같은 이름 = 고치기).
  const {
    createOnly, replaceBaseUrl,
    builtin: _builtin, keyPresent: _keyPresent, unsupported: _unsupported,
    lastProbe: _lastProbe, probeGen: _probeGen, baseUrlWarning: _baseUrlWarning,
    ...profile
  } = body;
  if (createOnly !== undefined && typeof createOnly !== "boolean") throw new OrbitError("BAD_INPUT", "createOnly 는 true·false 만 받아요");
  if (replaceBaseUrl !== undefined && typeof replaceBaseUrl !== "boolean") throw new OrbitError("BAD_INPUT", "주소 변경 여부는 true·false 만 받아요");
  const saved = await saveBrainWithSecrets(app, profile, actor, { createOnly: createOnly === true, preserveDisplayedAddress: replaceBaseUrl !== true });
  return publicBrainProfile(saved);
});
route("DELETE", "/api/brains/:name", async ({ app, params, actor, person }) => {
  mustOwner(person, "모델 설정");
  await deleteBrainWithSecrets(app, params.name as string, actor);
  return { ok: true };
});
route("PUT", "/api/brains/:name/key", async ({ app, params, body, actor, person }) => {
  mustOwner(person, "모델 API 키");
  return setBrainKey(app, params.name!, body.value, actor);
});
route("DELETE", "/api/brains/:name/key", async ({ app, params, actor, person }) => {
  mustOwner(person, "모델 API 키");
  return clearBrainKey(app, params.name!, actor);
});
route("POST", "/api/brains/:name/probe", async ({ app, params, person }) => {
  mustApprove(app, person, null);
  const profile = getBrain(app, params.name as string);
  const ticket = probeTicket(app, profile.name); // 확인하는 동안 바뀐 두뇌에 옛 결과를 남기지 않게(ORB-272)
  const p = await probeBrain(app, profile, true);
  recordProbe(app, profile, p, ticket); // 새로 고침 뒤에도 '됨'(ORB-272)
  return p;
});
// 읽기 전용 확인 시험(#42) - 일부러 쓰기를 시켜 보고 증명됨·실패·증명 못 함을 남긴다. 모델을 한 번 부르므로 사람이 눌러도 입장 검사(예산·ESTOP)를 거치고,
// 사용량은 두뇌 이름이 붙은 run 한 줄로 예산 원장에 남긴다(부른 뒤 모르면 모름 - 0 이 아니다). 이 PC 전체 설정이라 전체 owner 만.
// 데몬 종료에 묶인 자리(withProbeSlot)에서 돈다 - 내려갈 때 두뇌를 멈추고 끝 기록을 마친 뒤에 DB 가 닫힌다.
route("POST", "/api/brains/:name/readonly-probe", async ({ app, params, actor, person }) => {
  mustOwner(person, "모델 읽기 전용 확인");
  const name = params.name as string;
  const p = getBrain(app, name);
  if (p.permission !== "read-only") throw new OrbitError("BAD_INPUT", `읽기 전용 프로필이 아니에요: ${name} - 이 확인은 읽기 전용 프로필만 해요`);
  return withProbeSlot(async (signal) => {
    const { adm, r } = tx(app.db, () => {
      const adm = admit(app, { kind: "review", trigger: "human", agentId: null, projectId: null, brain: name });
      return { adm, r: adm.ok ? startRun(app, { kind: "manual", brain: name, leaseSec: p.timeoutSec + 300, refs: { readonlyProbe: true, ...brainRunInfo(p) } }) : null };
    });
    if (!adm.ok || r === null) throw new OrbitError("HOLD", adm.ok ? "run 을 만들지 못했어요" : `${adm.code}: ${adm.reason}`, { code: adm.ok ? "ADMISSION_ERROR" : adm.code });
    audit(app, actor, "brain.readonly-probe.start", name, { runId: r.id });
    let res: Awaited<ReturnType<typeof probeReadOnly>>;
    try {
      res = await probeReadOnly(app, name, { onSpawn: (pid) => touchRun(app, r.id, { pid }), signal });
    } catch (e) {
      endRun(app, r.id, { status: "failed", outcome: "error", error: (e as Error).message.slice(0, 300), summary: "읽기 전용 확인을 끝내지 못했어요", usage: null, costStatus: "unpriced" });
      throw e;
    }
    const s = res.spend;
    // 두뇌를 부르지 않았으면(실행 장소가 local 이 아님·감시 실패) 원장에 "쓴 것 없음"(사용량 없음 + 보류 + none)으로 - 0 사용량을 넘기면 가격 모름이 되어 금액 예산을 막는다.
    const notCalled = s !== undefined && !s.called;
    endRun(app, r.id, {
      status: res.verdict === "proved" ? "succeeded" : "held",
      outcome: res.verdict,
      summary: res.verdict === "proved" ? "읽기 전용 확인: 증명됨" : `읽기 전용 확인: ${res.verdict === "failed" ? "실패" : "증명 못 함"} - ${res.reasons.map((x) => x.code).join(", ")}`,
      usage: s === undefined || notCalled ? null : s.usage,
      costUsd: s?.costUsd ?? null,
      costStatus: notCalled ? "none" : (s?.costStatus ?? "unpriced"),
    });
    return { ...res, runId: r.id };
  });
});

// ── 알림 ──
route("GET", "/api/notifications", ({ app, query }) => ({ notifications: listNotifications(app, { projectId: query.get("projectId") ?? undefined, unread: query.get("unread") === "1", limit: limitOf(query, 50) }) }));
route("POST", "/api/notifications/:id/read", ({ app, params }) => ({ changed: markRead(app, params.id === "all" ? "all" : idOf(params.id, "알림")) }));

// ── 승인 카드(git 밖 결정) ──
route("GET", "/api/approvals", ({ app, query, person }) => {
  const st = query.getAll("status") as never[];
  return { approvals: listApprovals(app, { status: st.length > 0 ? st : undefined, projectId: query.get("projectId") ?? undefined, kind: query.get("kind") ?? undefined }).map((a) => ({ ...a, canAnswer: canAnswerApproval(app, person.id, a), canApply: canApprove(app, person.id, a.projectId), blockedAnswers: blockedAnswers(app, person.id, a), answerBy: answerByOf(a.kind) })) };
});
route("GET", "/api/approvals/:id", ({ app, params, person }) => {
  const a = getApproval(app, params.id as string);
  return { ...a, canAnswer: canAnswerApproval(app, person.id, a), canApply: canApprove(app, person.id, a.projectId), blockedAnswers: blockedAnswers(app, person.id, a), answerBy: answerByOf(a.kind) };
});
route("POST", "/api/approvals/:id/answer", ({ app, params, body, person }) =>
  receiveApproval(app, { id: params.id as string, answer: text(body.answer, "답", { max: 20 }), personId: person.id, seenViewHash: text(body.seenViewHash, "본 화면 해시", { max: 100 }), channel: "web", identityVerified: true }),
);
route("POST", "/api/approvals/:id/apply", ({ app, params, actor, person }) => {
  mustApprove(app, person, getApproval(app, params.id as string).projectId);
  return applyApproval(app, params.id as string, actor);
});
