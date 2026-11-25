// 담당 에이전트와 조직도 - 프로젝트마다 담당(lead) 하나, reportsTo 로 트리를 이룬다.
// 상태는 active·paused·retired, 멈춤 사유(holds)는 집합이다(예산·사람·오류가 겹쳐도 하나를 풀었다고 다시 돌지 않게).
// 바꿀 때는 version 을 맞춰야 한다(두 화면이 동시에 고쳐 한쪽이 조용히 덮이지 않게).
import { type App, newId, developmentMode } from "../core/app.ts";
import { hasBrain } from "../core/hooks.ts";
import { audit } from "../core/audit.ts";
import { all, jsonCol, one, run, tx } from "../core/db.ts";
import { OrbitError, idOf, intIn, oneOfValue, optText, text } from "../core/errors.ts";
import { AGENT_ROLES, AGENT_STATUSES, ensureOrg } from "./schema.ts";
import { type OrbLook, parseOrbLook } from "../core/orb-look.ts";
import { loadAgents } from "../runner/agents.ts";

export type AgentRole = (typeof AGENT_ROLES)[number];
export type AgentStatus = (typeof AGENT_STATUSES)[number];
export type Agent = {
  id: string;
  name: string;
  title: string;
  role: AgentRole;
  projectId: string | null;
  reportsTo: string | null;
  brain: string;
  reviewBrain: string | null;
  heartbeatSec: number;
  /** 담당 프로젝트의 할 일을 스스로 집는다(선점만). 착수는 "착수" 승인 카드를 적용해야 한다. */
  autoPickup: boolean;
  /** 집은 일을 착수 카드 없이 바로 시작한다(무인 실행 조건·예산·ESTOP 은 그대로 본다). 기본 꺼짐. */
  autoStart: boolean;
  instructions: string;
  status: AgentStatus;
  holds: string[];
  createdAt: string;
  updatedAt: string;
  version: number;
  look: OrbLook | null;
};

const toAgent = (r: Record<string, unknown>): Agent => ({
  id: String(r.id),
  name: String(r.name),
  title: String(r.title),
  role: String(r.role) as AgentRole,
  projectId: r.project_id === null ? null : String(r.project_id),
  reportsTo: r.reports_to === null ? null : String(r.reports_to),
  brain: String(r.brain),
  reviewBrain: r.review_brain === null ? null : String(r.review_brain),
  heartbeatSec: Number(r.heartbeat_sec),
  autoPickup: Number(r.auto_pickup) === 1,
  autoStart: Number(r.auto_start) === 1,
  instructions: String(r.instructions),
  status: String(r.status) as AgentStatus,
  holds: jsonCol<string[]>(r.holds, []),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
  version: Number(r.version),
  look: parseOrbLook(jsonCol<unknown>(r.look, null)),
});

const NAME = /^[a-z][a-z0-9-]{1,39}$/;
const BRAIN = /^[a-z][a-z0-9_-]{0,39}$/;
export const HOLD_REASON = /^[a-z][a-z0-9_.:-]{0,79}$/;

/** 저장할 리뷰 이름을 실제 리뷰 프로필 목록에서 확인한다. 설정 파일 내용은 오류에 싣지 않는다. */
function assertKnownReviewBrain(app: App, name: string | null): void {
  if (name === null) return; // GUARD:orb154-empty
  let known: boolean;
  try {
    known = loadAgents(app.home).byName.has(name);
  } catch {
    throw new OrbitError("BAD_INPUT", "리뷰 프로필 설정(agents.json)을 읽지 못했어요 - 저장할 수 없어요"); // GUARD:orb154-config
  }
  if (!known) throw new OrbitError("BAD_INPUT", `모르는 리뷰 프로필: ${name} - 내장 codex·claude 또는 agents.json 에 적은 이름`); // GUARD:orb154-known
}

export function getAgent(app: App, id: string): Agent {
  ensureOrg(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM agents WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", "에이전트를 찾지 못했어요 - 에이전트를 다시 골라 주세요");
  return toAgent(r);
}

export function listAgents(app: App, o: { projectId?: string; includeRetired?: boolean } = {}): Agent[] {
  ensureOrg(app);
  const where: string[] = [];
  const args: string[] = [];
  if (o.projectId !== undefined) {
    where.push("project_id = ?");
    args.push(o.projectId);
  }
  if (o.includeRetired !== true) where.push("status <> 'retired'");
  return all<Record<string, unknown>>(app.db, `SELECT * FROM agents ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY name`, ...args).map(toAgent);
}

/** 프로젝트의 담당(lead). 없으면 null. */
export function leadOf(app: App, projectId: string): Agent | null {
  ensureOrg(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM agents WHERE project_id = ? AND role = 'lead' AND status <> 'retired'", projectId);
  return r === undefined ? null : toAgent(r);
}

/** reportsTo 를 따라 올라가며 순환을 찾는다. 자기 자신을 가리키거나 사슬이 돌아오면 거절. */
function assertNoCycle(app: App, agentId: string, reportsTo: string | null): void {
  let cur = reportsTo;
  const seen = new Set<string>([agentId]);
  for (let i = 0; cur !== null && i < 100; i++) {
    if (seen.has(cur)) throw new OrbitError("CONFLICT", "보고 라인이 돌아와요(순환)");
    seen.add(cur);
    const r = one<{ reports_to: string | null }>(app.db, "SELECT reports_to FROM agents WHERE id = ?", cur);
    if (r === undefined) throw new OrbitError("NOT_FOUND", `보고 대상 에이전트가 없어요: ${cur}`);
    cur = r.reports_to;
  }
  if (cur !== null) throw new OrbitError("CONFLICT", "보고 라인이 너무 길어요(100단계) - 순환을 확인할 수 없어 거절해요");
}

export type AgentInput = {
  name: unknown;
  title?: unknown;
  role?: unknown;
  projectId?: unknown;
  reportsTo?: unknown;
  brain?: unknown;
  reviewBrain?: unknown;
  heartbeatSec?: unknown;
  autoPickup?: unknown;
  autoStart?: unknown;
  instructions?: unknown;
};

export function createAgent(app: App, input: AgentInput, actor: string): Agent {
  ensureOrg(app);
  const name = text(input.name, "에이전트 이름", { max: 40 });
  if (!NAME.test(name)) throw new OrbitError("BAD_INPUT", "에이전트 이름은 영어 소문자로 시작해야 해요. 영어 소문자와 숫자, - 로 2~40자까지 써요");
  const role = input.role === undefined ? "lead" : oneOfValue(input.role, AGENT_ROLES, "역할");
  const projectId = input.projectId === undefined || input.projectId === null ? null : idOf(input.projectId, "프로젝트");
  const reportsTo = input.reportsTo === undefined || input.reportsTo === null || input.reportsTo === "" ? null : idOf(input.reportsTo, "보고 대상");
  if (input.brain === undefined && !developmentMode(app)) throw new OrbitError("BAD_INPUT", "모델을 골라 주세요");
  const brain = input.brain === undefined ? "fake" : text(input.brain, "모델", { max: 40 });
  if (!BRAIN.test(brain)) throw new OrbitError("BAD_INPUT", "모델 이름 모양이 아니에요");
  if (!hasBrain(app, brain)) throw new OrbitError("BAD_INPUT", "있는 모델을 골라 주세요");
  const reviewBrain = input.reviewBrain === undefined || input.reviewBrain === null || input.reviewBrain === "" ? null : text(input.reviewBrain, "리뷰 모델", { max: 40 });
  assertKnownReviewBrain(app, reviewBrain); // GUARD:orb154-create
  const heartbeatSec = input.heartbeatSec === undefined ? 300 : intIn(input.heartbeatSec, "깨우는 간격(초)", 10, 86_400);
  const instructions = optText(input.instructions, "지침", { max: 8000, multiline: true }) ?? "";
  const title = optText(input.title, "직함", { max: 80 }) ?? "";
  if (role === "lead" && projectId === null) throw new OrbitError("BAD_INPUT", "담당(lead)은 프로젝트가 있어야 해요");
  const id = newId("agt", app.now());
  const at = app.now().toISOString();
  return tx(app.db, () => {
    if (projectId !== null && one(app.db, "SELECT 1 FROM projects WHERE id = ?", projectId) === undefined) throw new OrbitError("NOT_FOUND", `프로젝트가 없어요: ${projectId}`);
    if (one(app.db, "SELECT 1 FROM agents WHERE name = ?", name) !== undefined) throw new OrbitError("CONFLICT", `같은 이름의 에이전트가 있어요: ${name}`);
    const lead = role === "lead" && projectId !== null ? leadOf(app, projectId) : null;
    // 다른 역할로 만드는 길을 같이 말한다(ORB-292 B-25).
    if (lead !== null) throw new OrbitError("CONFLICT", `이 프로젝트에는 이미 담당(lead)이 있어요: ${lead.name} - 역할을 구현·리뷰 등으로 바꾸면 만들 수 있어요`);
    if (reportsTo !== null) assertNoCycle(app, id, reportsTo);
    run(
      app.db,
      `INSERT INTO agents (id, name, title, role, project_id, reports_to, brain, review_brain, heartbeat_sec, auto_pickup, auto_start, instructions, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, name, title, role, projectId, reportsTo, brain, reviewBrain, heartbeatSec, input.autoPickup === true ? 1 : 0, input.autoStart === true ? 1 : 0, instructions, at, at,
    );
    audit(app, actor, "agent.create", id, { name, role, projectId });
    app.bus.emit("agent", { id, projectId: projectId ?? undefined });
    return getAgent(app, id);
  });
}

/** version 이 맞을 때만 고친다. 상태·멈춤 사유는 setStatus·hold·release 로만. */
export function updateAgent(app: App, id: string, version: number, patch: AgentInput | Record<string, unknown>, actor: string): Agent {
  ensureOrg(app);
  return tx(app.db, () => {
    const cur = getAgent(app, id);
    if (cur.version !== version) throw new OrbitError("CONFLICT", "다른 곳에서 먼저 고쳤어요 - 새로 읽고 다시 하세요", { version: cur.version });
    if (cur.status === "retired") throw new OrbitError("CONFLICT", "은퇴한 에이전트는 고치지 않아요");
    const p = patch as Record<string, unknown>;
    const title = p.title === undefined ? cur.title : (optText(p.title, "직함", { max: 80 }) ?? "");
    const brain = p.brain === undefined ? cur.brain : text(p.brain, "모델", { max: 40 });
    if (!BRAIN.test(brain)) throw new OrbitError("BAD_INPUT", "모델 이름 모양이 아니에요");
    if (p.brain !== undefined && !hasBrain(app, brain)) throw new OrbitError("BAD_INPUT", "있는 모델을 골라 주세요");
    const reviewBrain = p.reviewBrain === undefined ? cur.reviewBrain : p.reviewBrain === null || p.reviewBrain === "" ? null : text(p.reviewBrain, "리뷰 모델", { max: 40 });
    // 리뷰 이름을 바꿀 때만 확인한다 - 저장된 이름의 프로필이 나중에 사라져도 다른 칸(자동 집기 끄기 같은 안전 쪽 수정)은 막지 않는다(화면은 "찾지 못함" 으로 알린다).
    if (reviewBrain !== cur.reviewBrain) assertKnownReviewBrain(app, reviewBrain); // GUARD:orb154-update
    const heartbeatSec = p.heartbeatSec === undefined ? cur.heartbeatSec : intIn(p.heartbeatSec, "깨우는 간격(초)", 10, 86_400);
    const autoPickup = p.autoPickup === undefined ? cur.autoPickup : p.autoPickup === true;
    const autoStart = p.autoStart === undefined ? cur.autoStart : p.autoStart === true;
    const instructions = p.instructions === undefined ? cur.instructions : (optText(p.instructions, "지침", { max: 8000, multiline: true }) ?? "");
    const reportsTo = p.reportsTo === undefined ? cur.reportsTo : p.reportsTo === null || p.reportsTo === "" ? null : idOf(p.reportsTo, "보고 대상");
    if (reportsTo !== cur.reportsTo && reportsTo !== null) assertNoCycle(app, id, reportsTo);
    const n = run(
      app.db,
      `UPDATE agents SET title = ?, brain = ?, review_brain = ?, heartbeat_sec = ?, auto_pickup = ?, auto_start = ?, instructions = ?, reports_to = ?, updated_at = ?, version = version + 1
       WHERE id = ? AND version = ?`,
      title, brain, reviewBrain, heartbeatSec, autoPickup ? 1 : 0, autoStart ? 1 : 0, instructions, reportsTo, app.now().toISOString(), id, version,
    );
    if (n !== 1) throw new OrbitError("CONFLICT", "다른 곳에서 먼저 고쳤어요");
    audit(app, actor, "agent.update", id, { fields: Object.keys(p) });
    app.bus.emit("agent", { id, projectId: cur.projectId ?? undefined });
    return getAgent(app, id);
  });
}

const STATUS_NEXT: Readonly<Record<AgentStatus, readonly AgentStatus[]>> = { active: ["paused", "retired"], paused: ["active", "retired"], retired: [] };

export function setAgentStatus(app: App, id: string, status: unknown, actor: string): Agent {
  const next = oneOfValue(status, AGENT_STATUSES, "상태");
  return tx(app.db, () => {
    const cur = getAgent(app, id);
    if (cur.status === next) return cur;
    if (!STATUS_NEXT[cur.status].includes(next)) throw new OrbitError("CONFLICT", `${cur.status} 에서 ${next} 로 바꿀 수 없어요`);
    run(app.db, "UPDATE agents SET status = ?, updated_at = ?, version = version + 1 WHERE id = ?", next, app.now().toISOString(), id);
    audit(app, actor, "agent.status", id, { from: cur.status, to: next });
    app.bus.emit("agent", { id, projectId: cur.projectId ?? undefined });
    return getAgent(app, id);
  });
}

/** 멈춤 사유를 더한다(이미 있으면 그대로). 사유가 하나라도 있으면 그 에이전트는 새 일을 시작하지 않는다. */
export function holdAgent(app: App, id: string, reason: string, actor: string): Agent {
  if (!HOLD_REASON.test(reason)) throw new OrbitError("BAD_INPUT", "멈춤 사유 모양이 아니에요");
  return tx(app.db, () => {
    const cur = getAgent(app, id);
    if (cur.holds.includes(reason)) return cur;
    run(app.db, "UPDATE agents SET holds = ?, updated_at = ?, version = version + 1 WHERE id = ?", JSON.stringify([...cur.holds, reason].sort()), app.now().toISOString(), id);
    audit(app, actor, "agent.hold", id, { reason });
    app.bus.emit("agent", { id, projectId: cur.projectId ?? undefined });
    return getAgent(app, id);
  });
}

export function releaseAgent(app: App, id: string, reason: string, actor: string): Agent {
  return tx(app.db, () => {
    const cur = getAgent(app, id);
    if (!cur.holds.includes(reason)) return cur;
    run(app.db, "UPDATE agents SET holds = ?, updated_at = ?, version = version + 1 WHERE id = ?", JSON.stringify(cur.holds.filter((h) => h !== reason)), app.now().toISOString(), id);
    audit(app, actor, "agent.release", id, { reason });
    app.bus.emit("agent", { id, projectId: cur.projectId ?? undefined });
    return getAgent(app, id);
  });
}

/** 지금 새 일을 시작해도 되는가 - active 이고 멈춤 사유가 없을 때만. */
export const canWork = (a: Agent): boolean => a.status === "active" && a.holds.length === 0;

/** 제안은 여기를 부르지 않는다. 적용·초기화만 모양과 감사 기록을 한 덩어리로 바꾼다. */
export function setAgentLook(app: App, id: string, value: unknown, actor: string): Agent {
  const look = value === null ? null : parseOrbLook(value);
  if (value !== null && look === null) throw new OrbitError("BAD_INPUT", "정해진 오브 모양이 아니에요");
  return tx(app.db, () => {
    const cur = getAgent(app, id);
    run(app.db, "UPDATE agents SET look = ?, updated_at = ?, version = version + 1 WHERE id = ?", look === null ? null : JSON.stringify(look), app.now().toISOString(), id);
    audit(app, actor, look === null ? "agent.look.reset" : "agent.look.apply", id, { look });
    app.bus.emit("agent", { id, projectId: cur.projectId ?? undefined });
    return getAgent(app, id);
  });
}

export type OrgNode = Agent & { reports: OrgNode[] };

/** 조직도 - 은퇴하지 않은 에이전트를 reportsTo 트리로. 위가 없는(또는 위가 은퇴한) 에이전트가 뿌리다. */
export function orgChart(app: App): OrgNode[] {
  const agents = listAgents(app);
  const byId = new Map(agents.map((a) => [a.id, { ...a, reports: [] as OrgNode[] }]));
  const roots: OrgNode[] = [];
  for (const n of byId.values()) {
    const parent = n.reportsTo === null ? undefined : byId.get(n.reportsTo);
    if (parent === undefined) roots.push(n);
    else parent.reports.push(n);
  }
  return roots;
}
