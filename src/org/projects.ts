// 프로젝트 — 일의 단위. 저장소 0~N개를 묶는다(저장소 승인은 기존 `approveRepo` 그대로 — 승인한 저장소에서만 검사 명령을 돈다).
// 사람(people)·프로젝트 구성원(project_members)이 "누가 이 프로젝트 결정을 할 수 있나"를 정한다.
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, jsonCol, one, run, tx } from "../core/db.ts";
import { OrbitError, idOf, oneOfValue, optText, text } from "../core/errors.ts";
import { locationProblem } from "../core/hooks.ts";
import { watchBranchOf } from "../runner/git.ts";
import { type ApprovedRepo, approveRepo, readConfig } from "../runner/repos.ts";
import { PERSON_ROLES, PROJECT_MODES, ensureOrg } from "./schema.ts";

export type ProjectMode = (typeof PROJECT_MODES)[number];
export type PersonRole = (typeof PERSON_ROLES)[number];
export type ProjectRepo = { rootCommit: string; path: string; name: string; addedAt: string };
export type Project = {
  id: string;
  name: string;
  mode: ProjectMode;
  customerId: string | null;
  watchBranches: string[];
  archived: boolean;
  /** 격리 실행 장소 없이 이 PC 에서 무인 검사·위임을 돌려도 된다고 사람이 결정했는가(기본 false — 무인 실행은 코드 실행이다). */
  allowUnattendedLocal: boolean;
  /** 무인 실행 결정이 적용된 횟수(순번). 켜기 카드의 낡음 판정에 쓴다. */
  unattendedRev: number;
  execLocation: string;
  repos: ProjectRepo[];
  createdAt: string;
  updatedAt: string;
};
export type Person = { id: string; name: string; role: PersonRole; createdAt: string };

const BRANCH = /^[A-Za-z0-9._/-]{1,100}$/;

export function validBranches(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 10) throw new OrbitError("BAD_INPUT", "감시 브랜치는 10개 이하 목록이어야 해요");
  return v.map((b) => {
    if (typeof b !== "string" || !BRANCH.test(b) || b.includes("..") || b.startsWith("-") || b.endsWith(".lock")) throw new OrbitError("BAD_INPUT", `브랜치 이름이 안전하지 않아요: ${String(b)}`);
    return b;
  });
}

function reposOf(app: App, projectId: string): ProjectRepo[] {
  return all<Record<string, unknown>>(app.db, "SELECT * FROM project_repos WHERE project_id = ? ORDER BY added_at", projectId).map((r) => ({
    rootCommit: String(r.root_commit),
    path: String(r.path),
    name: String(r.name),
    addedAt: String(r.added_at),
  }));
}

const toProject = (app: App, r: Record<string, unknown>): Project => ({
  id: String(r.id),
  name: String(r.name),
  mode: String(r.mode) as ProjectMode,
  customerId: r.customer_id === null ? null : String(r.customer_id),
  watchBranches: jsonCol<string[]>(r.watch_branches, ["main"]),
  archived: Number(r.archived) === 1,
  allowUnattendedLocal: Number(r.allow_unattended_local) === 1,
  unattendedRev: Number(r.unattended_rev ?? 0),
  execLocation: String(r.exec_location),
  repos: reposOf(app, String(r.id)),
  createdAt: String(r.created_at),
  updatedAt: String(r.updated_at),
});

export function getProject(app: App, id: string): Project {
  ensureOrg(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM projects WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", "프로젝트를 찾지 못했어요 - 프로젝트를 다시 골라 주세요");
  return toProject(app, r);
}

export function listProjects(app: App, o: { includeArchived?: boolean } = {}): Project[] {
  ensureOrg(app);
  return all<Record<string, unknown>>(app.db, o.includeArchived === true ? "SELECT * FROM projects ORDER BY name" : "SELECT * FROM projects WHERE archived = 0 ORDER BY name").map((r) => toProject(app, r));
}

/** 저장소가 속한 프로젝트(없으면 null). */
export function projectOfRepo(app: App, rootCommit: string): Project | null {
  ensureOrg(app);
  const r = one<{ project_id: string }>(app.db, "SELECT project_id FROM project_repos WHERE root_commit = ?", rootCommit);
  return r === undefined ? null : getProject(app, r.project_id);
}

function uniqueName(app: App, base: string): string {
  let name = base.slice(0, 80);
  for (let i = 2; one(app.db, "SELECT 1 FROM projects WHERE name = ?", name) !== undefined; i++) name = `${base.slice(0, 74)}-${i}`;
  return name;
}

/** 저장소 없는 프로젝트(예: 운영만 하는 고객사)도 만들 수 있다. */
export function createProject(app: App, input: { name: unknown; mode?: unknown; customerId?: unknown }, actor: string): Project {
  ensureOrg(app);
  const name = text(input.name, "프로젝트 이름", { max: 80 });
  const mode = input.mode === undefined ? "general" : oneOfValue(input.mode, PROJECT_MODES, "모드");
  const customerId = optText(input.customerId, "고객사", { max: 40 });
  const id = newId("prj", app.now());
  const at = app.now().toISOString();
  return tx(app.db, () => {
    if (one(app.db, "SELECT 1 FROM projects WHERE name = ?", name) !== undefined) throw new OrbitError("CONFLICT", `같은 이름의 프로젝트가 있어요: ${name}`);
    run(app.db, "INSERT INTO projects (id, name, mode, customer_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)", id, name, mode, customerId, at, at);
    audit(app, actor, "project.create", id, { name, mode });
    app.bus.emit("project", { id, projectId: id });
    return getProject(app, id);
  });
}

const DEFAULT_WATCH = '["main"]';

/**
 * 프로젝트에 처음 붙는 저장소면 지켜볼 가지를 그 저장소의 지금 가지로 맞춘다(#243) — `git init` 기본이 master 인 저장소가
 * 늘 ["main"] 으로 붙어 맡기기가 "기본 브랜치 커밋 없음"으로 막혔다. 사람이 이미 바꾼 값(기본값이 아님)은 건드리지 않는다.
 */
function watchFirstRepo(app: App, projectId: string, repo: ApprovedRepo, actor: string): void {
  const p = one<{ watch_branches: string; n: number }>(app.db, "SELECT watch_branches, (SELECT COUNT(*) FROM project_repos WHERE project_id = ?) AS n FROM projects WHERE id = ?", projectId, projectId);
  if (p === undefined || Number(p.n) !== 0 || p.watch_branches !== DEFAULT_WATCH) return;
  const b = watchBranchOf(repo.path);
  if (b === null || b === "main") return;
  let watch: string[];
  try {
    watch = validBranches([b]);
  } catch {
    return; // 안전한 이름이 아니면 기본값 그대로 — 사람이 프로젝트 화면에서 고친다
  }
  run(app.db, "UPDATE projects SET watch_branches = ?, updated_at = ? WHERE id = ?", JSON.stringify(watch), app.now().toISOString(), projectId);
  audit(app, actor, "project.watch", projectId, { from: ["main"], to: watch, reason: "first-repo" });
}

/** 승인한 저장소를 프로젝트에 붙인다. 이미 다른 프로젝트에 붙어 있으면 거절한다(한 저장소 = 한 프로젝트). */
export function linkRepo(app: App, projectId: string, repo: ApprovedRepo, actor: string): Project {
  ensureOrg(app);
  return tx(app.db, () => {
    getProject(app, projectId);
    const cur = one<{ project_id: string }>(app.db, "SELECT project_id FROM project_repos WHERE root_commit = ?", repo.rootCommit);
    // 어느 프로젝트인지와 그리로 가는 길(detail.projectId — 화면 알림의 「그 프로젝트로 가기」, ORB-292 S56).
    if (cur !== undefined && cur.project_id !== projectId) {
      const other = getProject(app, cur.project_id);
      throw new OrbitError("CONFLICT", `이 저장소는 이미 '${other.name}' 프로젝트에 붙어 있어요 - 한 저장소는 한 프로젝트에만 붙어요. 그 프로젝트에서 써 주세요`, { projectId: other.id });
    }
    if (cur === undefined) {
      watchFirstRepo(app, projectId, repo, actor);
      run(app.db, "INSERT INTO project_repos (root_commit, project_id, path, name, added_at) VALUES (?, ?, ?, ?, ?)", repo.rootCommit, projectId, repo.path, repo.localName, app.now().toISOString());
    } else run(app.db, "UPDATE project_repos SET path = ?, name = ? WHERE root_commit = ?", repo.path, repo.localName, repo.rootCommit);
    audit(app, actor, "project.repo", projectId, { rootCommit: repo.rootCommit });
    app.bus.emit("project", { id: projectId, projectId });
    return getProject(app, projectId);
  });
}

/**
 * 저장소를 승인하고 프로젝트로 등록한다(웹·CLI 공통). projectId 를 주면 그 프로젝트에 붙이고,
 * 안 주면 이미 붙은 프로젝트를 돌려주거나 저장소 이름으로 새 프로젝트를 만든다.
 */
export function addRepo(app: App, o: { repoDir: string; name?: unknown; projectId?: unknown; actor: string }): Project {
  return attachRepo(app, o).project;
}

/**
 * 저장소 붙이기 + 이미 같은 프로젝트에 붙어 있던 저장소를 다시 붙인 것인지(reattached, ORB-272) — 화면이 "새로 붙였어요" 와 "이미 붙어 있어 그리로 데려왔어요" 를 가른다.
 * 판정·효과는 addRepo 와 같다(뜻만 더 알려 준다).
 */
export function attachRepo(app: App, o: { repoDir: string; name?: unknown; projectId?: unknown; actor: string }): { project: Project; reattached: boolean } {
  ensureOrg(app);
  const name = o.name === undefined || o.name === null || o.name === "" ? undefined : text(o.name, "저장소 이름", { max: 80 });
  // 붙일 프로젝트부터 확인한다 — 거절될 요청이 저장소 승인(이 PC 에서 검사 명령을 돌려도 됨)을 남기지 않게.
  const targetId = o.projectId !== undefined && o.projectId !== null && o.projectId !== "" ? getProject(app, idOf(o.projectId, "프로젝트")).id : null;
  let approved: ApprovedRepo;
  try {
    approved = approveRepo({ home: app.home, repoDir: o.repoDir, name, now: app.now() });
  } catch (e) {
    throw new OrbitError("BAD_INPUT", (e as Error).message);
  }
  const existing = projectOfRepo(app, approved.rootCommit);
  const reattached = (id: string) => existing !== null && existing.id === id;
  if (targetId !== null) return { project: linkRepo(app, targetId, approved, o.actor), reattached: reattached(targetId) };
  if (existing !== null) return { project: linkRepo(app, existing.id, approved, o.actor), reattached: true };
  const p = createProject(app, { name: uniqueName(app, approved.localName) }, o.actor);
  return { project: linkRepo(app, p.id, approved, o.actor), reattached: false };
}

/** config.json 에는 있는데 아직 프로젝트에 안 붙은 저장소를 각자 새 프로젝트로 맞춘다(CLI 로 repo add 한 경우). */
export function syncProjects(app: App, actor = "system"): Project[] {
  ensureOrg(app);
  const repos = readConfig(app.home).repos;
  for (const r of repos) {
    const p = projectOfRepo(app, r.rootCommit);
    if (p === null) {
      linkRepo(app, createProject(app, { name: uniqueName(app, r.localName) }, actor).id, r, actor);
      continue;
    }
    // 같은 저장소의 다른 작업 폴더(본 폴더 + worktree)를 둘 다 승인했으면 지금 붙은 경로가 승인 목록에 있는 한 그대로 둔다(멱등).
    const recorded = p.repos.find((x) => x.rootCommit === r.rootCommit)?.path;
    const approvedPaths = repos.filter((x) => x.rootCommit === r.rootCommit).map((x) => x.path);
    if (recorded === undefined || !approvedPaths.includes(recorded)) linkRepo(app, p.id, r, actor);
  }
  return listProjects(app);
}

export function updateProject(app: App, id: string, patch: Record<string, unknown>, actor: string): Project {
  ensureOrg(app);
  return tx(app.db, () => {
    const cur = getProject(app, id);
    const name = patch.name === undefined ? cur.name : text(patch.name, "프로젝트 이름", { max: 80 });
    if (name !== cur.name && one(app.db, "SELECT 1 FROM projects WHERE name = ? AND id <> ?", name, id) !== undefined) throw new OrbitError("CONFLICT", `같은 이름의 프로젝트가 있어요: ${name}`);
    const mode = patch.mode === undefined ? cur.mode : oneOfValue(patch.mode, PROJECT_MODES, "모드");
    const watch = patch.watchBranches === undefined ? cur.watchBranches : validBranches(patch.watchBranches);
    const customerId = patch.customerId === undefined ? cur.customerId : optText(patch.customerId, "고객사", { max: 40 });
    const archived = patch.archived === undefined ? cur.archived : patch.archived === true;
    const loc = patch.execLocation === undefined ? cur.execLocation : text(patch.execLocation, "실행 환경", { max: 40 });
    const badLoc = loc === cur.execLocation ? null : locationProblem(app, loc); // 없는 실행 장소 이름은 400(ORB-33 이 검사를 끼운다)
    if (badLoc !== null) throw new OrbitError("BAD_INPUT", badLoc);
    if (patch.allowUnattendedLocal !== undefined) throw new OrbitError("FORBIDDEN", "이 PC 무인 실행 허용은 승인 카드로만 켜요");
    run(
      app.db,
      "UPDATE projects SET name = ?, mode = ?, watch_branches = ?, customer_id = ?, archived = ?, exec_location = ?, updated_at = ? WHERE id = ?",
      name, mode, JSON.stringify(watch), customerId, archived ? 1 : 0, loc, app.now().toISOString(), id,
    );
    audit(app, actor, "project.update", id, { fields: Object.keys(patch) });
    app.bus.emit("project", { id, projectId: id });
    return getProject(app, id);
  });
}

/** 무인 로컬 실행 허용을 바꾼다 — 승인 카드의 "적용" 단계만 부른다(직접 노출하지 않는다). */
export function setUnattendedLocal(app: App, id: string, allow: boolean, actor: string): Project {
  getProject(app, id);
  run(app.db, "UPDATE projects SET allow_unattended_local = ?, unattended_rev = unattended_rev + 1, updated_at = ? WHERE id = ?", allow ? 1 : 0, app.now().toISOString(), id);
  audit(app, actor, "project.unattended", id, { allow });
  app.bus.emit("project", { id, projectId: id });
  return getProject(app, id);
}

// ── 사람 ───────────────────────────────────────────────

const toPerson = (r: Record<string, unknown>): Person => ({ id: String(r.id), name: String(r.name), role: String(r.role) as PersonRole, createdAt: String(r.created_at) });

export function listPeople(app: App): Person[] {
  ensureOrg(app);
  return all<Record<string, unknown>>(app.db, "SELECT * FROM people ORDER BY name").map(toPerson);
}

export function getPerson(app: App, id: string): Person {
  ensureOrg(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM people WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `사람이 없어요: ${id}`);
  return toPerson(r);
}

export function personByName(app: App, name: string): Person | null {
  ensureOrg(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM people WHERE name = ?", name);
  return r === undefined ? null : toPerson(r);
}

/** 사람을 더한다. 첫 사람은 owner 다(이 PC 에서 Orbit 을 처음 띄운 사람). */
export function addPerson(app: App, input: { name: unknown; role?: unknown }, actor: string): Person {
  ensureOrg(app);
  const name = text(input.name, "이름", { max: 60 });
  return tx(app.db, () => {
    if (personByName(app, name) !== null) throw new OrbitError("CONFLICT", `같은 이름의 사람이 있어요: ${name}`);
    const first = one(app.db, "SELECT 1 FROM people") === undefined;
    const role = first ? "owner" : input.role === undefined ? "approver" : oneOfValue(input.role, PERSON_ROLES, "역할");
    const id = newId("psn", app.now());
    run(app.db, "INSERT INTO people (id, name, role, created_at) VALUES (?, ?, ?, ?)", id, name, role, app.now().toISOString());
    audit(app, actor, "person.add", id, { name, role });
    app.bus.emit("person", { id });
    return getPerson(app, id);
  });
}

/** 이름으로 사람을 찾고, 없으면 만든다(로그인 때 쓴다). */
export function ensurePerson(app: App, name: string): Person {
  return personByName(app, name) ?? addPerson(app, { name }, "system");
}

export function setMember(app: App, projectId: string, personId: string, role: unknown, actor: string): void {
  ensureOrg(app);
  const r = oneOfValue(role, PERSON_ROLES, "역할");
  getProject(app, projectId);
  getPerson(app, personId);
  run(app.db, "INSERT INTO project_members (project_id, person_id, role) VALUES (?, ?, ?) ON CONFLICT(project_id, person_id) DO UPDATE SET role = excluded.role", projectId, personId, r);
  audit(app, actor, "project.member", projectId, { personId, role: r });
  app.bus.emit("project", { id: projectId, projectId });
}

/** 프로젝트 구성원 목록(이름 순). */
export function listMembers(app: App, projectId: string): { personId: string; name: string; role: PersonRole }[] {
  ensureOrg(app);
  return all<{ person_id: string; name: string; role: string }>(app.db, "SELECT m.person_id, p.name, m.role FROM project_members m JOIN people p ON p.id = m.person_id WHERE m.project_id = ? ORDER BY p.name", projectId).map((r) => ({
    personId: String(r.person_id),
    name: String(r.name),
    role: String(r.role) as PersonRole,
  }));
}

/** 구성원에서 뺀다. 구성원이 아니면 NOT_FOUND. */
export function removeMember(app: App, projectId: string, personId: string, actor: string): void {
  ensureOrg(app);
  getProject(app, projectId);
  if (run(app.db, "DELETE FROM project_members WHERE project_id = ? AND person_id = ?", projectId, personId) !== 1) throw new OrbitError("NOT_FOUND", `이 프로젝트의 구성원이 아니에요: ${personId}`);
  audit(app, actor, "project.member.remove", projectId, { personId });
  app.bus.emit("project", { id: projectId, projectId });
}

/** 이 사람이 프로젝트 구성원을 바꿀 수 있는가 — 전체 owner 이거나 그 프로젝트의 owner 일 때만(자기 권한을 스스로 올리지 못하게). */
export function canManageProject(app: App, personId: string, projectId: string): boolean {
  const p = getPerson(app, personId);
  if (p.role === "owner") return true;
  const m = one<{ role: string }>(app.db, "SELECT role FROM project_members WHERE project_id = ? AND person_id = ?", projectId, personId);
  return m !== undefined && m.role === "owner";
}

/**
 * 이 사람이 이 프로젝트의 결정을 할 수 있는가. 전체 owner 는 어디서나, 그 밖에는 구성원 역할이 owner·approver 일 때만.
 * 프로젝트가 없는 결정(전역 예산 등)은 전체 역할로 본다.
 */
export function canApprove(app: App, personId: string, projectId: string | null): boolean {
  const p = getPerson(app, personId);
  if (p.role === "owner") return true;
  if (projectId === null) return p.role === "approver";
  const m = one<{ role: string }>(app.db, "SELECT role FROM project_members WHERE project_id = ? AND person_id = ?", projectId, personId);
  return m !== undefined && (m.role === "owner" || m.role === "approver");
}

/** 이 사람 자신의 프로젝트 구성원 역할(projectId → 역할) — 화면이 단추를 미리 끄는 데 쓴다(ORB-244, 표시용 · 서버 검사는 그대로). */
export function myRolesOf(app: App, personId: string): Record<string, string> {
  ensureOrg(app);
  const out: Record<string, string> = {};
  for (const r of all<{ project_id: string; role: string }>(app.db, "SELECT project_id, role FROM project_members WHERE person_id = ?", personId)) out[r.project_id] = r.role;
  return out;
}
