// 스킬 꾸러미(ORB-30·132, D-026). 제안 → 카드 적용 → 활성. 모든 파일은 자료이며 실행하지 않는다.
// baseHash·proposalHash 는 꾸러미 전체를 묶는다. 한 장짜리 해시는 예전과 같다.
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Approval, type ApprovalOption, ensureApprovals, getApproval, issueApproval, registerApprovalKind } from "../approvals/approvals.ts";
import { type App, newId } from "../core/app.ts";
import { josa } from "../core/josa.ts";
import { audit } from "../core/audit.ts";
import { afterCommit, all, migrate, one, run, tx } from "../core/db.ts";
import { OrbitError, idOf, intIn, isId, oneOfValue, text } from "../core/errors.ts";
import { type ContextPart, registerContext } from "../core/hooks.ts";
import { getPerson, getProject } from "../org/projects.ts";
import { SKILL_NAME, type SkillFile, type SkillPackage, checkedPath, diskExists, parseSkillPackage, readSkillPackage, writeSkillPackage } from "./package.ts";
export { SKILL_NAME, MAX_SKILL_BYTES, sha, parseSkillMd, extractSkillMd } from "./package.ts";
export type { ParsedSkill } from "./package.ts";

export const SKILL_STATUSES = ["proposed", "active", "retired"] as const;
export type SkillStatus = (typeof SKILL_STATUSES)[number];
export type SkillScope = "global" | "project";

export type Skill = {
  id: string;
  name: string;
  version: number;
  status: SkillStatus;
  scope: SkillScope;
  projectId: string | null;
  description: string;
  proposalHash: string;
  baseHash: string | null;
  sourceRunId: string | null;
  revertOf: string | null;
  approvalId: string | null;
  createdBy: string;
  at: string;
  activatedAt: string | null;
  retiredAt: string | null;
};

export const SKILL_KIND = "skill-activate";

export function ensureSkills(app: App): void {
  migrate(app.db, "skills", [
    `CREATE TABLE skills (
       id TEXT PRIMARY KEY, name TEXT NOT NULL, version INTEGER NOT NULL CHECK (version >= 1),
       status TEXT NOT NULL CHECK (status IN (${SKILL_STATUSES.map((s) => `'${s}'`).join(",")})),
       scope TEXT NOT NULL CHECK (scope IN ('global', 'project')), project_id TEXT, scope_key TEXT NOT NULL,
       description TEXT NOT NULL, proposal_hash TEXT NOT NULL, base_hash TEXT, source_run_id TEXT, revert_of TEXT, approval_id TEXT,
       created_by TEXT NOT NULL, at TEXT NOT NULL, activated_at TEXT, retired_at TEXT,
       CHECK ((scope = 'global') = (project_id IS NULL)),
       UNIQUE (scope_key, name, version));
     CREATE UNIQUE INDEX skills_one_active ON skills(scope_key, name) WHERE status = 'active';
     CREATE INDEX skills_status ON skills(status, at);`,
  ]);
}

const sv = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const toSkill = (r: Record<string, unknown>): Skill => ({
  id: String(r.id),
  name: String(r.name),
  version: Number(r.version),
  status: String(r.status) as SkillStatus,
  scope: String(r.scope) as SkillScope,
  projectId: sv(r.project_id),
  description: String(r.description),
  proposalHash: String(r.proposal_hash),
  baseHash: sv(r.base_hash),
  sourceRunId: sv(r.source_run_id),
  revertOf: sv(r.revert_of),
  approvalId: sv(r.approval_id),
  createdBy: String(r.created_by),
  at: String(r.at),
  activatedAt: sv(r.activated_at),
  retiredAt: sv(r.retired_at),
});

const scopeKeyOf = (scope: SkillScope, projectId: string | null): string => (scope === "global" ? "global" : `project:${projectId}`);

// ── 파일 ──

const skillsRoot = (app: App): string => checkedPath(app.home, join(app.home, "skills"));
export const proposedPath = (app: App, id: string): string => {
  if (!isId(id)) throw new OrbitError("BAD_INPUT", "스킬 주소가 올바르지 않아요");
  return checkedPath(skillsRoot(app), join(skillsRoot(app), "_proposed", id));
};
const legacyProposedPath = (app: App, id: string): string => `${proposedPath(app, id)}.md`;
export function activePath(app: App, s: Pick<Skill, "scope" | "projectId" | "name" | "version">): string {
  if (!SKILL_NAME.test(s.name)) throw new OrbitError("BAD_INPUT", "스킬 이름 모양이 아니에요");
  if (s.scope !== "global" && s.scope !== "project") throw new OrbitError("BAD_INPUT", "스킬 범위 모양이 아니에요");
  if (!Number.isSafeInteger(s.version) || s.version < 1) throw new OrbitError("BAD_INPUT", "스킬 판 모양이 아니에요");
  const scopeDir = s.scope === "global" ? ["global"] : ["project", String(s.projectId)];
  if (s.scope === "project" && !isId(s.projectId)) throw new OrbitError("BAD_INPUT", "프로젝트 주소가 올바르지 않아요");
  return checkedPath(skillsRoot(app), join(skillsRoot(app), ...scopeDir, s.name, String(s.version), "SKILL.md"));
}

/** 꾸러미 해시(없거나 형식·링크·한도 검사를 통과하지 못하면 null). */
function packageHash(app: App, path: string): string | null {
  try {
    return readSkillPackage(checkedPath(skillsRoot(app), path), app.env).hash;
  } catch {
    return null;
  }
}

/** 이 스킬 판의 파일 - 제안은 격리 폴더, 활성·은퇴는 판 폴더. 제안이 거둬진(은퇴) 것은 격리 폴더에 남아 있다. */
export function skillFile(app: App, s: Skill): string {
  return s.activatedAt === null ? (diskExists(proposedPath(app, s.id)) ? join(proposedPath(app, s.id), "SKILL.md") : legacyProposedPath(app, s.id)) : activePath(app, s);
}

function packagePath(app: App, s: Skill): string {
  const f = skillFile(app, s);
  return s.activatedAt === null && f.endsWith(`${s.id}.md`) ? f : dirname(f);
}

/** 화면·CLI 는 같은 검사를 거친 파일 목록과 글만 받는다. */
export function skillPackage(app: App, s: Skill): { text: string | null; files: SkillFile[]; hashOk: boolean } {
  try {
    const p = readSkillPackage(checkedPath(skillsRoot(app), packagePath(app, s)), app.env);
    return { text: p.files.find((f) => f.path === "SKILL.md")!.content, files: p.files, hashOk: p.hash === s.proposalHash };
  } catch {
    return { text: null, files: [], hashOk: false };
  }
}

export function skillText(app: App, s: Skill): { text: string | null; hashOk: boolean } {
  const { text, hashOk } = skillPackage(app, s);
  return { text, hashOk };
}

// ── 조회 ──

export function getSkill(app: App, id: string): Skill {
  ensureSkills(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM skills WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `스킬이 없어요: ${id}`);
  return toSkill(r);
}

/** projectId 를 주면 그 프로젝트에 붙는 스킬(전체 + 그 프로젝트)만. */
export function listSkills(app: App, f: { status?: SkillStatus; projectId?: string | null; limit?: number } = {}): Skill[] {
  ensureSkills(app);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (f.status !== undefined) (where.push("status = ?"), args.push(f.status));
  if (typeof f.projectId === "string") (where.push("(scope = 'global' OR project_id = ?)"), args.push(f.projectId));
  const limit = Math.min(Math.max(f.limit ?? 300, 1), 1000);
  return all<Record<string, unknown>>(app.db, `SELECT * FROM skills ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY name, version DESC LIMIT ?`, ...args, limit).map(toSkill);
}

const activeOf = (app: App, scopeKey: string, name: string): Skill | null => {
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM skills WHERE scope_key = ? AND name = ? AND status = 'active'", scopeKey, name);
  return r === undefined ? null : toSkill(r);
};

// ── 제안 ──

export type ProposeInput = { text?: unknown; files?: unknown; scope: unknown; projectId?: unknown; sourceRunId?: string | null; revertOf?: string | null; draftSource?: { id: string; iteration: number; summary: string };
  /** 근거 run id 들(ORB-200) - 자동 요약이면 센 되풀이 run 들. 없고 sourceRunId 가 있으면 그 run 하나. */
  evidenceRunIds?: string[] };
export type Proposal = { skill: Skill; approval: Approval; reused: boolean };

const OPTIONS: readonly ApprovalOption[] = [
  { answer: "approve", label: "켜기", effect: "적용할 때 기준 판과 제안한 스킬 파일 내용이 그대로인지 다시 확인하고 켜요. 같은 이름의 이전 판은 꺼져요." }, // ORB-432: 새 카드부터(옛 카드는 화면 표)
  { answer: "reject", label: "거절", effect: "거절로 기록해요. 스킬은 켜지지 않아요." },
  { answer: "hold", label: "보류", effect: "보류로만 기록해요. 스킬은 켜지지 않아요." },
];

function packageApprovalBody(lines: string[], pack: SkillPackage): string {
  const hasScripts = pack.files.some((f) => f.role === "code");
  const { license, allowedTools, metadata } = pack.parsed;
  // 머리말 요약 줄은 잘라서 카드 8000자 예산을 지킨다 - 전문은 SKILL.md 미리보기·스킬 화면에 있다.
  const clip = (s: string): string => s.length > 300 ? `${s.slice(0, 300)}…` : s;
  const head = [...lines, ...(license ? [`라이선스: ${clip(license)}`] : []), ...(allowedTools ? [`allowed-tools: ${clip(allowedTools)} - 글로 보관만, Orbit 은 이 권한을 주지 않아요`] : []),
    ...(metadata ? [`metadata: ${clip(Object.entries(metadata).map(([k, v]) => `${k}=${v}`).join(", "))}`] : []),
    "", "── 파일 목록 ──"].join("\n"); // ORB-432: 새 카드부터. 화면은 옛 머리도 읽는다(card-text FILE_HEADERS)
  const tail = [...(hasScripts ? ["실행 코드: Orbit 은 실행하지 않아요"] : []), "", "── SKILL.md 미리보기 ──"].join("\n");
  // 규격상 긴 경로 31개도 정상이다 - 미리보기 몫(1000자)을 남기고 목록이 넘치면 개수로 알린다.
  // 숨겨도 되는 건 주입·실행 어느 쪽도 아닌 파일뿐이다. SKILL.md·실행 코드·참고 글(두뇌 자료) 이름이 다 안 들어가면 카드를 만들지 않는다(ORB-138).
  const line = (f: SkillFile): string => `${f.path} | ${f.size}B | ${f.sha256.slice(7, 19)}${f.role === "code" ? " | 실행 코드" : ""}`;
  const mustShow = (f: SkillFile): boolean => f.role === "skill" || f.role === "code" || f.role === "reference";
  let room = 7000 - head.length - tail.length - 120;
  const shown = new Set<SkillFile>();
  for (const f of [...pack.files.filter(mustShow), ...pack.files.filter((f) => !mustShow(f))]) {
    if (line(f).length + 1 > room) {
      if (mustShow(f)) throw new OrbitError("BAD_INPUT", "SKILL.md·실행 코드·참고 글 경로가 길어 승인 카드에 모두 보일 수 없어요 - 경로를 줄이세요");
      continue;
    }
    shown.add(f); room -= line(f).length + 1;
  }
  const hidden = pack.files.length - shown.size;
  let body = [head, ...pack.files.filter((f) => shown.has(f)).map(line), ...(hidden > 0 ? [`…외 ${hidden}개 파일 - 전체 목록·바이트는 스킬 화면에서(해시는 꾸러미 전체를 묶어요)`] : []), tail].join("\n");
  const cut = "\n…(나머지는 스킬 화면에서 - 해시는 꾸러미 전체를 묶어요)";
  const main = pack.files.find((f) => f.path === "SKILL.md")!;
  const append = (s: string, cap: number): void => {
    const room = Math.max(0, Math.min(cap, 8000 - body.length - cut.length - 1));
    if (room === 0) return;
    body += `\n${s.slice(0, room)}`;
    if (s.length > room && body.length + cut.length <= 8000) body += cut;
  };
  append(main.content, hasScripts ? 2000 : 3000);
  for (const f of pack.files.filter((f) => f.role === "code")) {
    append(`\n── ${f.path} · 실행 코드 - Orbit 은 실행하지 않아요 ──\n${f.content}`, 8000);
  }
  return body;
}

/**
 * 스킬을 제안한다 - 격리 폴더에 원문을 쓰고(배타 생성), 표에 proposed 로 넣고, "스킬 켜기" 카드를 낸다. 효력은 카드가 적용돼야 생긴다.
 * 같은 키·같은 바이트의 대기 중 제안이 있으면 그것을 돌려준다. 지금 활성 판과 같은 바이트면 거절한다.
 */
export function proposeSkill(app: App, i: ProposeInput, actor: string): Proposal {
  ensureSkills(app);
  ensureApprovals(app);
  const scope = oneOfValue(i.scope, ["global", "project"] as const, "스킬 범위");
  let projectId: string | null = null;
  if (scope === "project") {
    if (!isId(i.projectId)) throw new OrbitError("BAD_INPUT", "프로젝트 스킬은 프로젝트 id 가 있어야 해요");
    projectId = getProject(app, i.projectId).id;
  } else if (i.projectId !== undefined && i.projectId !== null && i.projectId !== "") throw new OrbitError("BAD_INPUT", "전체 스킬에는 프로젝트를 정하지 않아요");
  const pack = parseSkillPackage(i, app.env);
  const { parsed, hash: proposalHash } = pack;
  const scopeKey = scopeKeyOf(scope, projectId);
  const id = newId("skl", app.now());
  const file = proposedPath(app, id);
  // 격리 폴더에 먼저 쓴다(파일이 원본). 표에 못 넣으면 지운다.
  if (diskExists(legacyProposedPath(app, id))) throw new OrbitError("CONFLICT", "같은 제안 파일이 이미 있어요");
  writeSkillPackage(skillsRoot(app), file, pack);
  try {
    return tx(app.db, (): Proposal => {
      const cur = activeOf(app, scopeKey, parsed.name);
      let baseHash: string | null = null;
      if (cur !== null) {
        if (!skillPackage(app, cur).hashOk) throw new OrbitError("UNAVAILABLE", `지금 켜진 판(v${cur.version})의 꾸러미가 없거나 기록과 달라요 - 기준을 정할 수 없어요`);
        baseHash = cur.proposalHash;
        if (baseHash === proposalHash) throw new OrbitError("CONFLICT", `지금 켜진 v${cur.version} 과 같은 글이에요`);
      }
      const same = one<Record<string, unknown>>(app.db, "SELECT * FROM skills WHERE scope_key = ? AND name = ? AND status = 'proposed' AND proposal_hash = ? AND base_hash IS ? ORDER BY version DESC LIMIT 1", scopeKey, parsed.name, proposalHash, baseHash);
      if (same !== undefined) {
        const s = toSkill(same);
        const a = s.approvalId === null ? null : getApproval(app, s.approvalId);
        if (a !== null && (a.status === "open" || a.status === "answered") && skillPackage(app, s).hashOk) {
          rmSync(checkedPath(skillsRoot(app), file), { recursive: true, force: true });
          return { skill: s, approval: a, reused: true };
        }
      }
      const last = one<{ v: number | null }>(app.db, "SELECT MAX(version) AS v FROM skills WHERE scope_key = ? AND name = ?", scopeKey, parsed.name);
      const version = Number(last?.v ?? 0) + 1;
      const at = app.now().toISOString();
      run(
        app.db,
        `INSERT INTO skills (id, name, version, status, scope, project_id, scope_key, description, proposal_hash, base_hash, source_run_id, revert_of, created_by, at)
         VALUES (?, ?, ?, 'proposed', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, parsed.name, version, scope, projectId, scopeKey, parsed.description, proposalHash, baseHash, i.sourceRunId ?? null, i.revertOf ?? null, actor, at,
      );
      const where = scope === "global" ? "전체(모든 프로젝트)" : `프로젝트 ${getProject(app, String(projectId)).name}`;
      // 근거 run(ORB-200): 자동 요약이면 센 되풀이 run 들, 사람 버튼이면 그 run. 손으로 쓴 제안·만들기 대화·되돌리기는 없음.
      const evidenceRunIds = i.sourceRunId ? (i.evidenceRunIds ?? [i.sourceRunId]).map((x) => idOf(x, "근거 run")).slice(0, 10) : null;
      const from = i.draftSource ? `만들기 대화 ${idOf(i.draftSource.id, "만들기 대화")} 반복 ${intIn(i.draftSource.iteration, "반복", 0, 10000)}` : i.sourceRunId ? `run ${i.sourceRunId} 의 요약(모델이 쓴 글 - 자료일 뿐)` : i.revertOf ? `옛 판 되돌리기(${i.revertOf})` : "사람이 직접 씀";
      const approval = issueApproval(app, {
        kind: SKILL_KIND,
        subjectKey: `skill:${id}`,
        projectId,
        title: `스킬 켜기: ${parsed.name} v${version}${scope === "global" ? " (전체)" : ""}`,
        body: packageApprovalBody([
          `설명: ${parsed.description}`,
          `범위: ${where}`,
          cur === null ? "처음 만드는 스킬이에요(적용할 때 그 사이 같은 이름이 켜졌으면 만료)." : `지금 켜진 v${cur.version}${josa(String(cur.version), "을", "를")} 바꿔요(적용할 때 v${cur.version} 파일이 그대로인지 다시 봐요).`,
          `출처: ${from}`,
          ...(evidenceRunIds === null ? [] : [`근거 run ${evidenceRunIds.length}개: ${evidenceRunIds.join(", ")}`]),
          ...(i.draftSource ? [text(i.draftSource.summary, "시험 참고", { max: 1000 })] : []),
          `제안 해시: ${proposalHash}`,
          "켜면 이 범위의 모델 지시에 스킬 이름·설명이 붙고, 관련 있을 때 본문이 자료로 붙어요. Orbit 은 스킬 본문을 실행하지 않아요.",
        ], pack),
        options: OPTIONS,
        payload: { skillId: id, name: parsed.name, scope, projectId, version, proposalHash, baseHash,
          description: parsed.description, files: pack.files.map(({ path, size }) => ({ path, size })), ...(evidenceRunIds === null ? {} : { evidenceRunIds }) },
        createdBy: actor,
      });
      run(app.db, "UPDATE skills SET approval_id = ? WHERE id = ?", approval.id, id);
      audit(app, actor, "skill.propose", id, { name: parsed.name, version, scope, projectId, proposalHash, baseHash, sourceRunId: i.sourceRunId ?? null });
      app.bus.emit("skill", { id, projectId: projectId ?? undefined });
      return { skill: getSkill(app, id), approval, reused: false };
    });
  } catch (e) {
    rmSync(checkedPath(skillsRoot(app), file), { recursive: true, force: true });
    throw e;
  }
}

/**
 * 끄기 - 활성은 은퇴(다음 두뇌 지시에서 빠짐), 대기 중 제안은 거둠(그 카드는 적용 때 낡음). 끄기는 안전한 쪽이라 카드 없이 한다.
 * seenStatus: 사람이 본 상태. 주면 지금 상태와 다를 때 거절한다(제안을 거두려다 그 사이 켜진 판을 끄지 않게).
 */
export function retireSkill(app: App, id: string, actor: string, seenStatus: SkillStatus | null = null): Skill {
  ensureSkills(app);
  return tx(app.db, () => {
    const s = getSkill(app, id);
    if (s.status === "retired") throw new OrbitError("CONFLICT", "이미 꺼진 스킬이에요");
    if (seenStatus !== null && seenStatus !== s.status) throw new OrbitError("CONFLICT", `그 사이 스킬 상태가 바뀌었어요(${seenStatus} → ${s.status}). 새로 읽고 다시 정하세요`);
    run(app.db, "UPDATE skills SET status = 'retired', retired_at = ? WHERE id = ? AND status = ?", app.now().toISOString(), s.id, s.status);
    audit(app, actor, "skill.retire", s.id, { name: s.name, version: s.version, was: s.status });
    app.bus.emit("skill", { id: s.id, projectId: s.projectId ?? undefined });
    return getSkill(app, s.id);
  });
}

/** 되돌리기 - 한때 켜졌던 옛 판의 글을 그대로 새 판으로 제안한다(역시 카드를 거친다). */
export function revertSkill(app: App, id: string, actor: string): Proposal {
  const s = getSkill(app, id);
  if (s.status !== "retired" || s.activatedAt === null) throw new OrbitError("CONFLICT", "되돌릴 수 있는 것은 한때 켜졌다가 꺼진 판뿐이에요");
  const t = skillPackage(app, s);
  if (t.text === null || !t.hashOk) throw new OrbitError("HOLD", "옛 판 파일이 없거나 기록된 해시와 달라요 - 되돌리지 않아요");
  return proposeSkill(app, { files: t.files.map(({ path, content }) => ({ path, content })), scope: s.scope, projectId: s.projectId, revertOf: s.id }, actor);
}

// ── 승인 종류: 스킬 켜기 ──

function staleOf(app: App, a: Approval): string | null {
  const p = a.payload;
  if (typeof p.skillId !== "string") return "카드에 스킬 id 가 없어요";
  let s: Skill;
  try {
    s = getSkill(app, p.skillId);
  } catch {
    return "스킬 제안이 없어요";
  }
  if (s.status !== "proposed") return `제안이 더는 대기 중이 아니에요(${s.status})`;
  if (p.proposalHash !== s.proposalHash || (p.baseHash ?? null) !== s.baseHash || p.name !== s.name || p.version !== s.version || (p.projectId ?? null) !== s.projectId) return "카드와 제안 기록이 달라요";
  // 전체 스킬은 이 PC 의 모든 프로젝트 두뇌 지시에 붙는다 - 전체 owner 가 답한 것만 켠다.
  if (s.scope === "global") {
    try {
      if (a.answeredBy === null || getPerson(app, a.answeredBy).role !== "owner") return "전체 스킬은 전체 owner 만 켤 수 있어요";
    } catch {
      return "답한 사람을 찾을 수 없어요";
    }
  }
  const cur = activeOf(app, scopeKeyOf(s.scope, s.projectId), s.name);
  if (s.baseHash === null) {
    if (cur !== null) return `그 사이 같은 이름의 스킬(v${cur.version})이 켜졌어요`;
  } else {
    if (cur === null) return "기준으로 삼은 판이 꺼졌어요";
    if (!skillPackage(app, cur).hashOk || cur.proposalHash !== s.baseHash) return "기준으로 삼은 판의 파일이 바뀌었어요";
  }
  try {
    const target = dirname(activePath(app, s));
    if (diskExists(target) && packageHash(app, target) !== s.proposalHash) return "같은 판 자리에 다른 파일이 있어요";
  } catch {
    return "같은 판 자리를 안전하게 읽을 수 없어요. 링크나 정션이거나 경로가 잘못됐어요";
  }
  if (!skillPackage(app, s).hashOk) return "제안 파일이 사람이 본 것과 달라요. 파일이 바뀌었거나 없어요";
  return null;
}

registerApprovalKind(SKILL_KIND, {
  label: "스킬 켜기",
  staleReason: staleOf,
  // 카드 전문은 검토용이다. 결정 기억에는 승인 때 고정한 메타데이터만, 파일 내용은 남기지 않는다.
  memoryText: (a) => [
    `이름: ${a.payload.name}`,
    `판: v${a.payload.version}`,
    // 결정 기억은 그 프로젝트의 기억에 남는다 - 프로젝트 id 원값 대신 '이 프로젝트'(ORB-327) GUARD:orb327-scope-name
    `범위: ${a.payload.scope === "global" ? "전체(모든 프로젝트)" : "이 프로젝트"}`,
    `설명: ${a.payload.description ?? "(옛 카드에 기록 없음)"}`,
    `꾸러미 해시: ${a.payload.proposalHash}`,
    "파일 목록(바이트):",
    ...(Array.isArray(a.payload.files) ? a.payload.files : []).map((f) => `${f.path} · ${f.size}바이트`),
  ].join("\n"),
  // 거절을 적용하면 그 제안을 닫는다(ORB-263) - 꺼짐(retired)으로, 켜진 적 없음(activatedAt 없음). 같은 글을 다시 제안하면 새 판이 된다.
  applyDecline: (app, a, actor) => {
    if (a.answer !== "reject") return null;
    const s = getSkill(app, String(a.payload.skillId));
    if (s.status !== "proposed") return null;
    run(app.db, "UPDATE skills SET status = 'retired', retired_at = ? WHERE id = ? AND status = 'proposed'", app.now().toISOString(), s.id);
    audit(app, actor, "skill.reject", s.id, { name: s.name, version: s.version, approvalId: a.id });
    app.bus.emit("skill", { id: s.id, projectId: s.projectId ?? undefined });
    return `스킬 ${s.name} v${s.version} 제안을 거절로 닫았어요 - 다시 켜려면 새로 제안해 주세요`;
  },
  // 켠 판을 끄거나 새 판으로 바꾸면(은퇴) 그 카드의 결정은 효력이 없다 - 결정 기억으로 옛 원문이 두뇌 지시에 붙지 않게.
  effectLive: (app, a) => getSkill(app, String(a.payload.skillId)).status === "active",
  apply: (app, a, actor) => {
    const s = getSkill(app, String(a.payload.skillId));
    const stale = staleOf(app, a);
    if (stale !== null) throw new OrbitError("CONFLICT", stale);
    const src = packagePath(app, s);
    const pack = readSkillPackage(checkedPath(skillsRoot(app), src), app.env);
    if (pack.hash !== s.proposalHash) throw new OrbitError("CONFLICT", "제안 파일이 바뀌었어요");
    const target = dirname(activePath(app, s));
    if (!diskExists(target)) writeSkillPackage(skillsRoot(app), target, pack);
    else if (packageHash(app, target) !== s.proposalHash) throw new OrbitError("CONFLICT", "같은 판 자리에 다른 파일이 있어요");
    const at = app.now().toISOString();
    const cur = activeOf(app, scopeKeyOf(s.scope, s.projectId), s.name);
    if (cur !== null) run(app.db, "UPDATE skills SET status = 'retired', retired_at = ? WHERE id = ? AND status = 'active'", at, cur.id);
    if (run(app.db, "UPDATE skills SET status = 'active', activated_at = ? WHERE id = ? AND status = 'proposed'", at, s.id) !== 1) throw new OrbitError("CONFLICT", "제안이 더는 대기 중이 아니에요");
    audit(app, actor, "skill.activate", s.id, { name: s.name, version: s.version, retired: cur?.id ?? null, approvalId: a.id });
    app.bus.emit("skill", { id: s.id, projectId: s.projectId ?? undefined });
    // 같은 바이트를 판 폴더로 옮겼다 - 격리 폴더의 사본은 커밋 뒤에 지운다(되돌려지면 남겨 둔다).
    afterCommit(app.db, () => rmSync(checkedPath(skillsRoot(app), src), { recursive: true, force: true }));
    return `스킬 ${s.name} v${s.version}${josa(String(s.version), "을", "를")} 켰어요${cur === null ? "" : ` (v${cur.version}${josa(String(cur.version), "은", "는")} 은퇴)`}`;
  },
});

// ── 두뇌 맥락 - 활성 스킬 이름·설명 목록 + 질의와 관련 있는 본문 1~2개(자료로). ──

const words = (q: string): string[] =>
  [...new Set(q.toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter((w) => [...w].length >= 2))].slice(0, 30);

export function skillsContext(app: App, r: { projectId: string | null; query: string }): ContextPart[] {
  ensureSkills(app);
  const active = listSkills(app, { status: "active", projectId: r.projectId ?? undefined }).filter((s) => s.scope === "global" || (r.projectId !== null && s.projectId === r.projectId));
  if (active.length === 0) return [];
  const parts: ContextPart[] = [
    {
      title: `쓸 수 있는 스킬 ${active.length}개(이름·설명)`,
      body: active.map((s) => `- ${s.name} (v${s.version}, ${s.scope === "global" ? "전체" : "이 프로젝트"}): ${s.description}`).join("\n"),
    },
  ];
  const ws = words(r.query ?? "");
  // 한 글자 이름(규격 1~64자)은 낱말 2자 하한에 걸리므로, 질의 낱말이 이름과 똑같으면 따로 맞춘다.
  const exact = new Set((r.query ?? "").toLowerCase().split(/[^\p{L}\p{N}-]+/u));
  const short = (s: Skill): boolean => [...s.name].length < 2 && exact.has(s.name);
  if (ws.length === 0 && !active.some(short)) return parts;
  const scored = active
    .map((s) => {
      const hay = `${s.name} ${s.name.replace(/-/g, " ")} ${s.description}`.toLowerCase();
      return { s, score: ws.filter((w) => hay.includes(w)).length + (short(s) ? 1 : 0) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (a.s.at < b.s.at ? 1 : -1))
    .slice(0, 2);
  for (const { s } of scored) {
    const t = skillPackage(app, s);
    if (t.text === null || !t.hashOk) continue; // 파일이 기록과 다르면(누가 고침) 붙이지 않는다
    parts.push({ title: `스킬 · ${s.name} v${s.version} · ${s.activatedAt?.slice(0, 10) ?? ""} · SKILL.md`, body: t.text });
    const others = t.files.filter((f) => f.path !== "SKILL.md");
    if (others.length > 0) parts.push({ title: `스킬 파일 · ${s.name}`, body: others.map((f) => `- ${f.path} · ${f.size}바이트${f.role === "code" || f.role === "asset" ? " (실행 코드 - 필요하면 사람이 보고 씀)" : ""}`).join("\n") });
    // 참고 글은 별도 자료 조각으로 낸다. contextFor 가 울타리까지 포함해 남은 바이트를 재므로,
    // 큰 참고 글이 있어도 SKILL.md·목록은 유지되고 scripts·assets 본문은 절대 붙지 않는다.
    for (const f of others.filter((f) => f.role === "reference")) parts.push({ title: `스킬 참고 · ${s.name} · ${f.path}`, body: f.content });
  }
  return parts;
}

registerContext("skills", 30, (app, r) => skillsContext(app, r));

/** 화면용 - 파일 크기(바이트). */
export function skillSize(app: App, s: Skill): number | null {
  try {
    const p = skillPackage(app, s);
    return p.text === null ? null : p.files.reduce((n, f) => n + f.size, 0);
  } catch {
    return null;
  }
}
