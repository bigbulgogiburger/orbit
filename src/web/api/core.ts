// 뼈대 API — 세션·지금 할 일·조직(프로젝트·사람·에이전트·목표·일감)·run·두뇌·승인 카드·git 카드·감사.
import { listApprovals, applyApproval, getApproval, receiveApproval } from "../../approvals/approvals.ts";
import { requestUnattendedLocal } from "../../approvals/kinds.ts";
import { deleteBrain, getBrain, listBrains, probeBrain, saveBrain } from "../../brains/index.ts";
import { listAudit } from "../../core/audit.ts";
import { OrbitError, idOf, intIn, text } from "../../core/errors.ts";
import { createAgent, getAgent, listAgents, orgChart, releaseAgent, setAgentStatus, updateAgent } from "../../org/agents.ts";
import { createGoal, goalTree, setGoalStatus } from "../../org/goals.ts";
import { type Person, addPerson, addRepo, canApprove, canManageProject, createProject, getPerson, getProject, listPeople, setMember, syncProjects, updateProject } from "../../org/projects.ts";
import { listRuns } from "../../org/runs.ts";
import { WORK_STATUSES } from "../../org/schema.ts";
import { type WorkStatus, createWork, getWork, listWork, transitionWork, updateWork } from "../../org/work.ts";
import { answerGitCard, applyGitCard, cardState, checkNow, issueGitCard, repoOf, reviewNow, safeRev } from "../gitcards.ts";
import { listNotifications, markRead } from "../../notify/notify.ts";
import { type Handler, route } from "../router.ts";
import { attention } from "../attention.ts";
import { VERSION } from "../../version.ts";


/** 목록 개수 — 없으면 기본값, 숫자가 아니면 거절. */
function limitOf(query: URLSearchParams, def: number): number {
  const v = query.get("limit");
  if (v === null || v === "") return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new OrbitError("BAD_INPUT", "limit 은 1 이상의 정수여야 한다");
  return n;
}

/** 이 프로젝트의 결정·검사(저장소 코드 실행)는 전체 owner 이거나 프로젝트 owner·approver 만. */
function mustApprove(app: Parameters<typeof getPerson>[0], person: Person, projectId: string | null): void {
  if (!canApprove(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 은 이 프로젝트의 결정 권한이 없다`);
}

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

route("GET", "/api/session", ({ app, person, session }) => ({ person, csrf: session.csrf, version: VERSION, bootId: app.bootId, now: app.now().toISOString() }));
route("GET", "/api/attention", ({ app, person }) => attention(app, person));
route("GET", "/api/audit", ({ app, query }) => ({ entries: listAudit(app, { subject: query.get("subject") ?? undefined, limit: limitOf(query, 100) }) }));

// ── 프로젝트·사람 ──
route("GET", "/api/projects", ({ app }) => ({ projects: syncProjects(app) }));
route("POST", "/api/projects", ({ app, body, actor }) => createProject(app, { name: body.name, mode: body.mode, customerId: body.customerId }, actor));
route("POST", "/api/repos", ({ app, body, actor }) => addRepo(app, { repoDir: text(body.path, "저장소 경로", { max: 400 }), name: body.name, projectId: body.projectId, actor }));
route("GET", "/api/projects/:id", ({ app, params }) => {
  const p = getProject(app, params.id as string);
  return { project: p, agents: listAgents(app, { projectId: p.id }), runs: listRuns(app, { projectId: p.id, limit: 30 }), work: listWork(app, { projectId: p.id, limit: 200 }), approvals: listApprovals(app, { projectId: p.id, status: ["open", "answered"] }) };
});
route("PATCH", "/api/projects/:id", ({ app, params, body, actor }) => updateProject(app, params.id as string, body, actor));
route("POST", "/api/projects/:id/unattended", ({ app, params, body, actor }) => requestUnattendedLocal(app, params.id as string, body.allow !== false, actor));
route("PUT", "/api/projects/:id/members/:personId", ({ app, params, body, actor, person }) => {
  if (!canManageProject(app, person.id, params.id as string)) throw new OrbitError("FORBIDDEN", "구성원은 owner 만 바꾼다");
  setMember(app, params.id as string, params.personId as string, body.role, actor);
  return { ok: true };
});
route("GET", "/api/people", ({ app }) => ({ people: listPeople(app) }));
route("POST", "/api/people", ({ app, body, actor, person }) => {
  if (person.role !== "owner") throw new OrbitError("FORBIDDEN", "사람은 owner 만 더한다");
  return addPerson(app, { name: body.name, role: body.role }, actor);
});

// ── git 카드·검사·리뷰(저장소 단위) ──
const repoPath = (app: Parameters<typeof repoOf>[0], params: Record<string, string>): string => repoOf(app, params.id as string, params.root as string).path;
route("GET", "/api/projects/:id/repos/:root/card", ({ app, params, query }) => cardState(app, repoPath(app, params), safeRev(query.get("head")), safeRev(query.get("base"))));
route("POST", "/api/projects/:id/repos/:root/card/issue", asApprover(({ app, params, body, actor }) => issueGitCard(app, repoPath(app, params), actor, { head: safeRev(body.head as string), base: safeRev(body.base as string), renew: body.renew === true })));
route("POST", "/api/projects/:id/repos/:root/card/answer", ({ app, params, body, person }) =>
  answerGitCard(app, params.id as string, repoPath(app, params), person, { answer: body.answer, seenViewHash: body.seenViewHash, cardId: body.cardId, version: body.version, head: safeRev(body.head as string), base: safeRev(body.base as string) }),
);
route("POST", "/api/projects/:id/repos/:root/card/apply", asApprover(({ app, params, body, actor }) => applyGitCard(app, params.id as string, repoPath(app, params), actor, { cardId: body.cardId, version: body.version, head: safeRev(body.head as string), base: safeRev(body.base as string) })));
route("POST", "/api/projects/:id/repos/:root/check", asApprover(({ app, params, body, actor }) => checkNow(app, repoPath(app, params), actor, { head: safeRev(body.head as string), base: safeRev(body.base as string) })));
route("POST", "/api/projects/:id/repos/:root/review", asApprover(({ app, params, body, actor }) =>
  reviewNow(app, repoPath(app, params), actor, { agent: typeof body.agent === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(body.agent) ? body.agent : undefined, head: safeRev(body.head as string), base: safeRev(body.base as string) }),
));

// ── 에이전트·조직도 ──
route("GET", "/api/agents", ({ app, query }) => ({ agents: listAgents(app, { projectId: query.get("projectId") ?? undefined, includeRetired: query.get("all") === "1" }) }));
route("GET", "/api/org", ({ app }) => ({ roots: orgChart(app) }));
route("POST", "/api/agents", ({ app, body, actor }) => createAgent(app, body as { name: unknown }, actor));
route("GET", "/api/agents/:id", ({ app, params }) => ({ agent: getAgent(app, params.id as string), runs: listRuns(app, { agentId: params.id as string, limit: 30 }) }));
route("PATCH", "/api/agents/:id", ({ app, params, body, actor }) => updateAgent(app, params.id as string, intIn(body.version, "version", 1, Number.MAX_SAFE_INTEGER), body, actor));
route("POST", "/api/agents/:id/status", ({ app, params, body, actor }) => setAgentStatus(app, params.id as string, body.status, actor));
route("POST", "/api/agents/:id/release", ({ app, params, body, actor }) => releaseAgent(app, params.id as string, text(body.reason, "멈춤 사유", { max: 80 }), actor));

// ── 목표·일감 ──
route("GET", "/api/goals", ({ app }) => ({ roots: goalTree(app) }));
route("POST", "/api/goals", ({ app, body, actor }) => createGoal(app, body as { title: unknown }, actor));
route("POST", "/api/goals/:id/status", ({ app, params, body, actor }) => setGoalStatus(app, params.id as string, body.status, actor));
route("GET", "/api/work", ({ app, query }) => {
  const st = query.getAll("status").filter((s): s is WorkStatus => (WORK_STATUSES as readonly string[]).includes(s));
  return { items: listWork(app, { projectId: query.get("projectId") ?? undefined, goalId: query.get("goalId") ?? undefined, status: st.length > 0 ? st : undefined }) };
});
route("POST", "/api/work", ({ app, body, actor }) => createWork(app, body as { projectId: unknown; title: unknown }, actor));
route("GET", "/api/work/:id", ({ app, params }) => {
  const w = getWork(app, idOf(params.id, "일감"));
  return { ...w, projectName: getProject(app, w.projectId).name, createdByName: nameOfActor(app, w.createdBy) };
});
route("PATCH", "/api/work/:id", ({ app, params, body, actor }) => updateWork(app, params.id as string, intIn(body.version, "version", 1, Number.MAX_SAFE_INTEGER), body, actor));
route("POST", "/api/work/:id/transition", ({ app, params, body, actor }) => transitionWork(app, params.id as string, body.status, actor));

// ── run ──
route("GET", "/api/runs", ({ app, query }) => ({ runs: listRuns(app, { projectId: query.get("projectId") ?? undefined, agentId: query.get("agentId") ?? undefined, limit: limitOf(query, 50) }) }));

// ── 두뇌 ──
route("GET", "/api/brains", ({ app }) => ({ brains: listBrains(app) }));
route("POST", "/api/brains", ({ app, body, actor }) => saveBrain(app, body, actor));
route("DELETE", "/api/brains/:name", ({ app, params, actor }) => {
  deleteBrain(app, params.name as string, actor);
  return { ok: true };
});
route("POST", "/api/brains/:name/probe", async ({ app, params }) => probeBrain(app, getBrain(app, params.name as string), true));

// ── 알림 ──
route("GET", "/api/notifications", ({ app, query }) => ({ notifications: listNotifications(app, { projectId: query.get("projectId") ?? undefined, unread: query.get("unread") === "1", limit: limitOf(query, 50) }) }));
route("POST", "/api/notifications/:id/read", ({ app, params }) => ({ changed: markRead(app, params.id === "all" ? "all" : idOf(params.id, "알림")) }));

// ── 승인 카드(git 밖 결정) ──
route("GET", "/api/approvals", ({ app, query }) => {
  const st = query.getAll("status") as never[];
  return { approvals: listApprovals(app, { status: st.length > 0 ? st : undefined, projectId: query.get("projectId") ?? undefined, kind: query.get("kind") ?? undefined }) };
});
route("GET", "/api/approvals/:id", ({ app, params }) => getApproval(app, params.id as string));
route("POST", "/api/approvals/:id/answer", ({ app, params, body, person }) =>
  receiveApproval(app, { id: params.id as string, answer: text(body.answer, "답", { max: 20 }), personId: person.id, seenViewHash: text(body.seenViewHash, "본 화면 해시", { max: 100 }), channel: "web", identityVerified: true }),
);
route("POST", "/api/approvals/:id/apply", ({ app, params, actor, person }) => {
  mustApprove(app, person, getApproval(app, params.id as string).projectId);
  return applyApproval(app, params.id as string, actor);
});
