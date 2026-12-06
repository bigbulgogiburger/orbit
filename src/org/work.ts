// 일감 - 프로젝트의 할 일. 상태 전이 표 밖은 거절하고, "진행 중"은 체크아웃(원자적)으로만 들어간다.
// 체크아웃: 조건부 UPDATE 한 줄이 1행을 바꿨을 때만 내 것이다 - 두 run 이 동시에 집어도 하나만 성공한다(같은 일 두 번 방지).
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { maskOrbitAuth, orbitAuthMasker } from "../core/auth-secrets.ts";
import { all, jsonCol, one, run, tx } from "../core/db.ts";
import { OrbitError, idOf, oneOfValue, optText, text } from "../core/errors.ts";
import { PRIORITIES, WORK_KINDS, WORK_SOURCES, WORK_STATUSES, ensureOrg } from "./schema.ts";

export type WorkStatus = (typeof WORK_STATUSES)[number];
export type WorkKind = (typeof WORK_KINDS)[number];
export type Priority = (typeof PRIORITIES)[number];
export type WorkSource = (typeof WORK_SOURCES)[number];
export type WorkOrigin = "monitoring" | "ordinary" | "unknown";
export type WorkItem = {
  id: string;
  projectId: string;
  goalId: string | null;
  parentId: string | null;
  title: string;
  body: string;
  kind: WorkKind;
  priority: Priority;
  status: WorkStatus;
  assigneeAgentId: string | null;
  checkoutRunId: string | null;
  source: WorkSource;
  externalRef: string | null;
  customerId: string | null;
  slaRespondBy: string | null;
  slaResolveBy: string | null;
  respondedAt: string | null;
  resolvedAt: string | null;
  labels: string[];
  /** 어느 저장소의 일인지(project_repos.root_commit). 비어 있으면 옛 동작(저장소 하나인 프로젝트는 그 저장소). */
  repoRoot: string | null;
  /** 이 이슈가 끝나면 뒤 이슈에 넘길 약속 메모(사람 글, 저장 전에 가린다). */
  promiseNote: string;
  /** 먼저 끝나야 할 이슈 id(만든 순서). */
  dependsOn: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
  /** Computed only for callers that request origin alongside the work row. */
  workOrigin?: WorkOrigin;
};

/** 앞 이슈 id 를 만든 순서로(통째 바꾸면 시각이 같아 rowid 가 순서를 정한다) - 목록도 한 질의로 읽는다. */
const DEPS_SQL = "(SELECT json_group_array(depends_on) FROM (SELECT depends_on FROM work_deps WHERE work_id = work_items.id ORDER BY created_at, rowid)) AS depends_on_list";
const s = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const toWork = (r: Record<string, unknown>): WorkItem => ({
  id: String(r.id),
  projectId: String(r.project_id),
  goalId: s(r.goal_id),
  parentId: s(r.parent_id),
  title: String(r.title),
  body: String(r.body),
  kind: String(r.kind) as WorkKind,
  priority: String(r.priority) as Priority,
  status: String(r.status) as WorkStatus,
  assigneeAgentId: s(r.assignee_agent_id),
  checkoutRunId: s(r.checkout_run_id),
  source: String(r.source) as WorkSource,
  externalRef: s(r.external_ref),
  customerId: s(r.customer_id),
  slaRespondBy: s(r.sla_respond_by),
  slaResolveBy: s(r.sla_resolve_by),
  respondedAt: s(r.responded_at),
  resolvedAt: s(r.resolved_at),
  labels: jsonCol<string[]>(r.labels, []),
  repoRoot: s(r.repo_root),
  promiseNote: r.promise_note === null || r.promise_note === undefined ? "" : String(r.promise_note),
  dependsOn: jsonCol<string[]>(r.depends_on_list, []),
  createdBy: String(r.created_by),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
  version: Number(r.version),
});

/** 사람·에이전트가 고를 수 있는 전이. in_progress 로 들어가는 길은 checkout 뿐이고, 나오는 길은 finish·release 뿐이다. */
export const TRANSITIONS: Readonly<Record<WorkStatus, readonly WorkStatus[]>> = {
  backlog: ["todo", "cancelled"],
  todo: ["backlog", "blocked", "cancelled"],
  in_progress: [],
  in_review: ["done", "todo", "blocked", "cancelled"],
  blocked: ["todo", "cancelled"],
  done: ["todo"],
  cancelled: ["backlog"],
};

export const MAX_DELEGATION_DEPTH = 3;

export function getWork(app: App, id: string): WorkItem {
  ensureOrg(app);
  const r = one<Record<string, unknown>>(app.db, `SELECT *, ${DEPS_SQL} FROM work_items WHERE id = ?`, id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `이슈가 없어요: ${id}`);
  return toWork(r);
}

/**
 * 이슈의 판과 "횟수만 바뀐 재읽기" 수(#529, 서버만 올리는 칸 - org 스키마 6단계)를 한 번에 읽는다.
 * WorkItem · API 응답에는 넣지 않는다 - 착수 카드의 낡음 판정만 쓴다.
 */
export function recountOf(app: App, id: string): { version: number; recountRev: number } | null {
  ensureOrg(app);
  const r = one<{ version: number; recount_rev: number }>(app.db, "SELECT version, recount_rev FROM work_items WHERE id = ?", id);
  return r === undefined ? null : { version: Number(r.version), recountRev: Number(r.recount_rev) };
}

/** Shield legacy issue text when presenting it or using it as model input. */
export function maskWorkText(app: App, work: WorkItem): WorkItem {
  return workTextMasker(app)(work);
}

export function workTextMasker(app: App): (work: WorkItem) => WorkItem {
  const mask = orbitAuthMasker(app);
  return (work) => ({ ...work, title: mask(work.title), body: mask(work.body), promiseNote: mask(work.promiseNote) });
}

/** 제목·우선순위 수정과 무관하게 이슈를 막힘으로 보낸 마지막 감사 사건을 읽는다. */
export function workBlockedBy(app: App, id: string): { kind: "run"; runId: string } | { kind: "manual" } | null {
  const row = one<{ run_id: string | null }>(app.db,
    `SELECT CASE WHEN action = 'work.finish' THEN json_extract(detail, '$.runId') END AS run_id
     FROM audit WHERE subject = ? AND (
       (action = 'work.finish' AND json_extract(detail, '$.outcome') = 'blocked'
        AND json_type(detail, '$.runId') = 'text' AND json_extract(detail, '$.runId') <> '')
       OR (action = 'work.transition' AND json_extract(detail, '$.to') = 'blocked')
     ) ORDER BY rowid DESC LIMIT 1`, id);
  if (row === undefined) return null;
  return row.run_id === null ? { kind: "manual" } : { kind: "run", runId: row.run_id };
}

/** goalIds - 여러 목표 중 하나(하위 목표 포함 거르기, ORB-257). goalId 와 함께 주면 둘 다 맞아야 한다. */
export type WorkFilter = { projectId?: string; parentId?: string; status?: WorkStatus | WorkStatus[]; assigneeAgentId?: string; goalId?: string; goalIds?: string[]; kind?: WorkKind; monitoring?: boolean; withOrigin?: boolean; ids?: readonly string[]; limit?: number; offset?: number };

const PRIORITY_ORDER = "CASE priority WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 WHEN 'P3' THEN 3 ELSE 4 END";

function originSql(app: App): string {
  // A fresh installation may not have initialized the optional monitoring module.
  const hasIncidents = one(app.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'observe_incidents'") !== undefined;
  const link = "SELECT 1 FROM observe_incidents i WHERE i.work_item_id = work_items.id";
  const confirmed = hasIncidents ? `WHEN created_by = 'observe' AND source = 'local' AND EXISTS (
    ${link} AND i.project_id = work_items.project_id
      AND (external_ref IS NULL OR external_ref = 'observe:' || i.fingerprint)
  ) THEN 'monitoring' WHEN EXISTS (${link}) THEN 'unknown'` : "";
  return `CASE ${confirmed} WHEN created_by = 'observe' OR trim(created_by) = '' THEN 'unknown' ELSE 'ordinary' END`;
}

/** 홈·사이드바 개수는 목록 상한과 무관하게 센다. */
export function workCounts(app: App): { open: number; blocked: number; monitoring: number } {
  ensureOrg(app);
  const row = one<{ open: number; blocked: number; monitoring: number }>(app.db,
    `SELECT COUNT(*) AS open, COUNT(CASE WHEN status = 'blocked' THEN 1 END) AS blocked,
     COUNT(CASE WHEN (${originSql(app)}) = 'monitoring' THEN 1 END) AS monitoring
     FROM work_items WHERE status NOT IN ('done', 'cancelled')`)!;
  return { open: Number(row.open), blocked: Number(row.blocked), monitoring: Number(row.monitoring) };
}

export function listWork(app: App, f: WorkFilter = {}): WorkItem[] {
  ensureOrg(app);
  const where: string[] = [];
  const args: (string | number)[] = [];
  const eq = (col: string, v: string | undefined): void => {
    if (v === undefined) return;
    where.push(`${col} = ?`);
    args.push(v);
  };
  eq("project_id", f.projectId);
  eq("parent_id", f.parentId);
  eq("assignee_agent_id", f.assigneeAgentId);
  eq("goal_id", f.goalId);
  eq("kind", f.kind);
  const origin = f.monitoring || f.withOrigin ? originSql(app) : null;
  if (f.monitoring) where.push(`(${origin}) = 'monitoring'`);
  if (f.ids !== undefined) {
    where.push("id IN (SELECT value FROM json_each(?))");
    args.push(JSON.stringify(f.ids));
  }
  if (f.goalIds !== undefined) {
    // 빈 목록은 "아무 목표도 아님" - 거르기를 빼먹어 전부 보이는 쪽으로 가지 않는다
    if (f.goalIds.length === 0) where.push("0");
    else {
      where.push(`goal_id IN (${f.goalIds.map(() => "?").join(",")})`);
      args.push(...f.goalIds);
    }
  }
  if (f.status !== undefined) {
    const st = Array.isArray(f.status) ? f.status : [f.status];
    where.push(`status IN (${st.map(() => "?").join(",")})`);
    args.push(...st);
  }
  const limit = Math.min(Math.max(f.limit ?? 500, 1), 2000);
  return all<Record<string, unknown>>(
    app.db,
    `SELECT *, ${DEPS_SQL}${f.withOrigin ? `, ${origin} AS work_origin` : ""} FROM work_items ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${PRIORITY_ORDER}, COALESCE(sla_resolve_by, '9999'), created_at, rowid LIMIT ? OFFSET ?`,
    ...args,
    limit,
    Math.max(Math.trunc(f.offset ?? 0), 0), // 넘겨 읽기(ORB-319 리드 집기) - 같은 시각 줄은 rowid 로 순서를 고정한다
  ).map((row) => f.withOrigin ? { ...toWork(row), workOrigin: row.work_origin as WorkOrigin } : toWork(row));
}

export type WorkInput = {
  projectId: unknown;
  title: unknown;
  body?: unknown;
  kind?: unknown;
  priority?: unknown;
  goalId?: unknown;
  parentId?: unknown;
  assigneeAgentId?: unknown;
  status?: unknown;
  labels?: unknown;
  source?: unknown;
  externalRef?: unknown;
  customerId?: unknown;
  slaRespondBy?: unknown;
  slaResolveBy?: unknown;
  repoRoot?: unknown;
  dependsOn?: unknown;
  promiseNote?: unknown;
};

const optId = (v: unknown, what: string): string | null => (v === undefined || v === null || v === "" ? null : idOf(v, what));
const isoOrNull = (v: unknown, what: string): string | null => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) throw new OrbitError("BAD_INPUT", `${what}: 날짜로 적어 주세요`);
  return new Date(v).toISOString();
};

export const MAX_DEPENDS_ON = 20;
export const MAX_PROMISE_NOTE = 2000;
const DEP_WHAT = "먼저 끝나야 할 이슈";

/** 저장소 칸 - 비우기(null·빈 글) 또는 그 프로젝트에 붙은 저장소만. tx 안에서 부른다. */
function repoRootOf(app: App, projectId: string, v: unknown): string | null {
  if (v === null || v === "") return null;
  if (typeof v !== "string" || one(app.db, "SELECT 1 FROM project_repos WHERE project_id = ? AND root_commit = ?", projectId, v) === undefined) {
    throw new OrbitError("BAD_INPUT", "이 프로젝트에 붙은 저장소가 아니에요");
  }
  return v;
}

/** 앞 이슈 목록의 모양(null 은 비우기, 같은 id 는 한 번만 · 순서 유지). 있는지·프로젝트·고리는 checkDeps 가 tx 안에서 본다. */
function depsOf(v: unknown): string[] {
  if (v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_DEPENDS_ON) throw new OrbitError("BAD_INPUT", `${DEP_WHAT}는 ${MAX_DEPENDS_ON}개 이하 목록이어야 해요`);
  return [...new Set(v.map((x) => idOf(x, DEP_WHAT)))];
}

/** 앞 이슈는 같은 프로젝트에 있어야 하고, 자기 자신이거나 따라가다 이 이슈로 돌아오면(고리) 거절한다. */
function checkDeps(app: App, workId: string, projectId: string, deps: readonly string[]): void {
  for (const d of deps) {
    if (d === workId) throw new OrbitError("BAD_INPUT", "자기 자신을 먼저 끝나야 할 이슈로 둘 수 없어요");
    const r = one<{ project_id: string }>(app.db, "SELECT project_id FROM work_items WHERE id = ?", d);
    if (r === undefined) throw new OrbitError("NOT_FOUND", `${DEP_WHAT}가 없어요: ${d}`);
    if (r.project_id !== projectId) throw new OrbitError("BAD_INPUT", `${DEP_WHAT}는 같은 프로젝트여야 해요`);
  }
  const seen = new Set<string>();
  const next = [...deps];
  while (next.length > 0) {
    const cur = next.pop() as string;
    if (cur === workId) throw new OrbitError("BAD_INPUT", "먼저 끝나야 할 이슈가 서로 기다려요");
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const r of all<{ depends_on: string }>(app.db, "SELECT depends_on FROM work_deps WHERE work_id = ?", cur)) next.push(String(r.depends_on));
  }
}

/** 앞 이슈를 통째 바꾼다(주어진 순서대로 - 읽을 때 rowid 순). */
function writeDeps(app: App, workId: string, deps: readonly string[], at: string): void {
  run(app.db, "DELETE FROM work_deps WHERE work_id = ?", workId);
  for (const d of deps) run(app.db, "INSERT INTO work_deps (work_id, depends_on, created_at) VALUES (?, ?, ?)", workId, d, at);
}

/** 약속 메모 - 사람이 붙여 넣는 글이라 저장 전에 Orbit 로그인 값을 가린다. */
const promiseNoteOf = (app: App, v: unknown): string => maskOrbitAuth(app, optText(v, "약속 메모", { max: MAX_PROMISE_NOTE, multiline: true }) ?? "");

/**
 * 앞 이슈 중 아직 끝나지 않은 것(만든 순서). 취소도 기다림이다 - 취소는 통과가 아니다.
 * 제목은 가려서 돌려준다(응답·HOLD 문구·지시문에 그대로 써도 되게).
 */
export function waitingOn(app: App, w: WorkItem): { id: string; title: string; status: WorkStatus }[] {
  ensureOrg(app);
  const mask = orbitAuthMasker(app);
  return all<{ id: string; title: string; status: string }>(
    app.db,
    "SELECT w.id, w.title, w.status FROM work_deps d JOIN work_items w ON w.id = d.depends_on WHERE d.work_id = ? AND w.status <> 'done' ORDER BY d.created_at, d.rowid",
    w.id,
  ).map((r) => ({ id: String(r.id), title: mask(String(r.title)), status: String(r.status) as WorkStatus }));
}

function labelsOf(v: unknown): string[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 20) throw new OrbitError("BAD_INPUT", "라벨은 20개 이하 목록이어야 해요");
  return v.map((x) => text(x, "라벨", { max: 40 }));
}

export function createWork(app: App, input: WorkInput, actor: string): WorkItem {
  ensureOrg(app);
  const projectId = idOf(input.projectId, "프로젝트");
  let title = text(input.title, "이슈 제목", { max: 200 });
  let body = optText(input.body, "본문", { max: 20_000, multiline: true }) ?? "";
  const kind = input.kind === undefined ? "task" : oneOfValue(input.kind, WORK_KINDS, "종류");
  const priority = input.priority === undefined ? "P3" : oneOfValue(input.priority, PRIORITIES, "우선순위");
  const status = input.status === undefined ? "todo" : oneOfValue(input.status, ["backlog", "todo"] as const, "처음 상태");
  const source = input.source === undefined ? "local" : oneOfValue(input.source, WORK_SOURCES, "출처");
  if (source === "local") {
    title = maskOrbitAuth(app, title);
    body = maskOrbitAuth(app, body);
  }
  const externalRef = optText(input.externalRef, "외부 참조", { max: 200 });
  const goalId = optId(input.goalId, "목표");
  const parentId = optId(input.parentId, "상위 이슈");
  const assignee = optId(input.assigneeAgentId, "담당 에이전트");
  const customerId = optText(input.customerId, "고객사", { max: 40 });
  const labels = labelsOf(input.labels);
  const deps = input.dependsOn === undefined ? [] : depsOf(input.dependsOn);
  const promiseNote = promiseNoteOf(app, input.promiseNote);
  const id = newId("work", app.now());
  const at = app.now().toISOString();
  return tx(app.db, () => {
    if (one(app.db, "SELECT 1 FROM projects WHERE id = ?", projectId) === undefined) throw new OrbitError("NOT_FOUND", `프로젝트가 없어요: ${projectId}`);
    if (goalId !== null && one(app.db, "SELECT 1 FROM goals WHERE id = ?", goalId) === undefined) throw new OrbitError("NOT_FOUND", `목표가 없어요: ${goalId}`);
    if (assignee !== null && one(app.db, "SELECT 1 FROM agents WHERE id = ? AND status <> 'retired'", assignee) === undefined) throw new OrbitError("NOT_FOUND", `담당 에이전트가 없어요: ${assignee}`);
    if (parentId !== null) {
      let depth = 1;
      let cur: string | null = parentId;
      while (cur !== null) {
        const r: { parent_id: string | null; project_id: string } | undefined = one(app.db, "SELECT parent_id, project_id FROM work_items WHERE id = ?", cur);
        if (r === undefined) throw new OrbitError("NOT_FOUND", `상위 이슈가 없어요: ${cur}`);
        if (cur === parentId && r.project_id !== projectId) throw new OrbitError("BAD_INPUT", "상위 이슈는 같은 프로젝트여야 해요");
        cur = r.parent_id;
        if (++depth > MAX_DELEGATION_DEPTH) throw new OrbitError("CONFLICT", `이슈 나누기는 ${MAX_DELEGATION_DEPTH}단계까지예요`);
      }
    }
    if (externalRef !== null && one(app.db, "SELECT 1 FROM work_items WHERE project_id = ? AND source = ? AND external_ref = ?", projectId, source, externalRef) !== undefined) {
      throw new OrbitError("CONFLICT", `이미 가져온 외부 이슈예요: ${externalRef}`);
    }
    const repoRoot = input.repoRoot === undefined ? null : repoRootOf(app, projectId, input.repoRoot);
    checkDeps(app, id, projectId, deps);
    run(
      app.db,
      `INSERT INTO work_items (id, project_id, goal_id, parent_id, title, body, kind, priority, status, assignee_agent_id, source, external_ref, customer_id,
         sla_respond_by, sla_resolve_by, labels, created_by, created_at, updated_at, repo_root, promise_note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, projectId, goalId, parentId, title, body, kind, priority, status, assignee, source, externalRef, customerId,
      isoOrNull(input.slaRespondBy, "응답 기한"), isoOrNull(input.slaResolveBy, "해결 기한"), JSON.stringify(labels), actor, at, at, repoRoot, promiseNote,
    );
    writeDeps(app, id, deps, at);
    audit(app, actor, "work.create", id, { projectId, kind, priority });
    app.bus.emit("work", { id, projectId });
    return getWork(app, id);
  });
}

/** 사람이 고치는 칸(제목·본문·우선순위·목표·담당·라벨·기한·저장소·앞 이슈·약속 메모). 상태는 transition 으로만. version 을 맞춰야 한다. */
export function updateWork(app: App, id: string, version: number, patch: Record<string, unknown>, actor: string): WorkItem {
  const cur = getWork(app, id);
  const checkVersion = (actual: number) => {
    if (actual !== version) throw new OrbitError("CONFLICT", "다른 곳에서 먼저 고쳤어요 - 새로 읽고 다시 하세요", { version: actual });
  };
  checkVersion(cur.version);
  // 트래커에서 가져온 일감(source≠local)의 제목·본문은 트래커가 원본이다(D-007·명세 §5.4) - Orbit 에서는 고치지 않는다.
  if (cur.source !== "local" && ((patch.title !== undefined && patch.title !== cur.title) || (patch.body !== undefined && patch.body !== cur.body))) throw new OrbitError("FORBIDDEN", "트래커에서 가져온 이슈의 제목·본문은 트래커에서 고치세요");
  const updateTitle = cur.source === "local" && patch.title !== undefined;
  const updateBody = cur.source === "local" && patch.body !== undefined;
  // Prepare the response before taking the write lock. Omitted text stays in storage as-is.
  const mask = orbitAuthMasker(app);
  const title = mask(updateTitle ? text(patch.title, "이슈 제목", { max: 200 }) : cur.title);
  const body = mask(updateBody ? optText(patch.body, "본문", { max: 20_000, multiline: true }) ?? "" : cur.body);
  // 저장소·앞 이슈·약속 메모는 Orbit 칸이다 - 트래커에서 가져온 이슈도 고친다.
  const promiseNote = patch.promiseNote === undefined ? cur.promiseNote : promiseNoteOf(app, patch.promiseNote);
  const promiseNoteView = mask(promiseNote);
  const deps = patch.dependsOn === undefined ? null : depsOf(patch.dependsOn);
  return tx(app.db, () => {
    const current = one<{ version: number }>(app.db, "SELECT version FROM work_items WHERE id = ?", id);
    if (current === undefined) throw new OrbitError("NOT_FOUND", `이슈가 없어요: ${id}`);
    checkVersion(current.version);
    const priority = patch.priority === undefined ? cur.priority : oneOfValue(patch.priority, PRIORITIES, "우선순위");
    const goalId = patch.goalId === undefined ? cur.goalId : optId(patch.goalId, "목표");
    const assignee = patch.assigneeAgentId === undefined ? cur.assigneeAgentId : optId(patch.assigneeAgentId, "담당 에이전트");
    const labels = patch.labels === undefined ? cur.labels : labelsOf(patch.labels);
    const slaRespondBy = patch.slaRespondBy === undefined ? cur.slaRespondBy : isoOrNull(patch.slaRespondBy, "응답 기한");
    const slaResolveBy = patch.slaResolveBy === undefined ? cur.slaResolveBy : isoOrNull(patch.slaResolveBy, "해결 기한");
    if (goalId !== null && one(app.db, "SELECT 1 FROM goals WHERE id = ?", goalId) === undefined) throw new OrbitError("NOT_FOUND", `목표가 없어요: ${goalId}`);
    if (assignee !== null && one(app.db, "SELECT 1 FROM agents WHERE id = ? AND status <> 'retired'", assignee) === undefined) throw new OrbitError("NOT_FOUND", `담당 에이전트가 없어요: ${assignee}`);
    const repoRoot = patch.repoRoot === undefined ? cur.repoRoot : repoRootOf(app, cur.projectId, patch.repoRoot);
    if (deps !== null) checkDeps(app, id, cur.projectId, deps);
    const at = app.now().toISOString();
    const n = run(
      app.db,
      `UPDATE work_items SET ${updateTitle ? "title = ?, " : ""}${updateBody ? "body = ?, " : ""}
       priority = ?, goal_id = ?, assignee_agent_id = ?, labels = ?, sla_respond_by = ?, sla_resolve_by = ?, repo_root = ?, promise_note = ?, updated_at = ?, version = version + 1
       WHERE id = ? AND version = ?`,
      ...(updateTitle ? [title] : []), ...(updateBody ? [body] : []),
      priority, goalId, assignee, JSON.stringify(labels), slaRespondBy, slaResolveBy, repoRoot, promiseNote, at, id, version,
    );
    if (n !== 1) throw new OrbitError("CONFLICT", "다른 곳에서 먼저 고쳤어요");
    if (deps !== null) writeDeps(app, id, deps, at);
    audit(app, actor, "work.update", id, { fields: Object.keys(patch) });
    app.bus.emit("work", { id, projectId: cur.projectId });
    return { ...getWork(app, id), title, body, promiseNote: promiseNoteView };
  });
}

/** 상태를 바꾼다(전이 표 안에서만). 완료·취소면 해결 시각을 찍는다. */
export function transitionWork(app: App, id: string, to: unknown, actor: string): WorkItem {
  const next = oneOfValue(to, WORK_STATUSES, "상태");
  return tx(app.db, () => {
    const cur = getWork(app, id);
    if (cur.status === next) return cur;
    // 사람이 관측 일감(incident)을 끝내는 길 - 표를 넓히지 않고 종류·상태·행위자 셋이 다 맞을 때만 연다(재발하면 관측이 같은 일감을 todo 로 다시 연다).
    const humanCloseIncident = cur.status === "todo" && next === "done" && cur.kind === "incident" && actor.startsWith("person:"); // GUARD:orb184-incident-done
    if (!humanCloseIncident && !TRANSITIONS[cur.status].includes(next)) throw new OrbitError("CONFLICT", `${cur.status} 에서 ${next} 로 바꿀 수 없어요`);
    const at = app.now().toISOString();
    const resolvedAt = next === "done" || next === "cancelled" ? at : next === "todo" || next === "backlog" ? null : cur.resolvedAt;
    run(app.db, "UPDATE work_items SET status = ?, resolved_at = ?, updated_at = ?, version = version + 1 WHERE id = ?", next, resolvedAt, at, id);
    audit(app, actor, "work.transition", id, { from: cur.status, to: next });
    app.bus.emit("work", { id, projectId: cur.projectId });
    return getWork(app, id);
  });
}

/** 원자적 체크아웃 - todo 이고 아무도 안 집었을 때만 이 run 이 갖는다. 실패하면 null(누가 먼저 집었거나 상태가 아님). */
export function checkoutWork(app: App, id: string, runId: string, agentId: string): WorkItem | null {
  ensureOrg(app);
  const at = app.now().toISOString();
  const n = run(
    app.db,
    `UPDATE work_items SET status = 'in_progress', checkout_run_id = ?, assignee_agent_id = COALESCE(assignee_agent_id, ?),
       responded_at = COALESCE(responded_at, ?), updated_at = ?, version = version + 1
     WHERE id = ? AND status = 'todo' AND checkout_run_id IS NULL`,
    runId, agentId, at, at, id,
  );
  if (n !== 1) return null;
  const w = getWork(app, id);
  audit(app, `agent:${agentId}`, "work.checkout", id, { runId });
  app.bus.emit("work", { id, projectId: w.projectId });
  return w;
}

/** 체크아웃을 내려놓는다 - 그 run 이 쥔 경우에만. outcome 에 따라 검토 대기·다시 할 일·막힘으로 간다. */
export function finishCheckout(app: App, id: string, runId: string, outcome: "in_review" | "todo" | "blocked", actor: string): WorkItem {
  ensureOrg(app);
  // 타입만으로는 막지 못한다(JS 호출) - 검토를 건너뛰는 done 같은 값은 거절한다.
  if (!(["in_review", "todo", "blocked"] as const).includes(outcome)) throw new OrbitError("BAD_INPUT", `체크아웃 결과가 아니에요: ${String(outcome)}`);
  const at = app.now().toISOString();
  // 상태와 감사 줄을 한 덩어리로 쓴다 - 다른 프로세스(CLI)의 전이가 사이에 끼면 '막힌 사건'(workBlockedBy)의 순서가 어긋난다(RV7)
  tx(app.db, () => {
    const n = run(app.db, "UPDATE work_items SET status = ?, checkout_run_id = NULL, updated_at = ?, version = version + 1 WHERE id = ? AND checkout_run_id = ?", outcome, at, id, runId);
    if (n !== 1) throw new OrbitError("CONFLICT", "이 실행이 잡고 있는 이슈가 아니에요");
    audit(app, actor, "work.finish", id, { runId, outcome });
  });
  const w = getWork(app, id);
  app.bus.emit("work", { id, projectId: w.projectId });
  return w;
}
