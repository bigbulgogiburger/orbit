// 스킬(ORB-30, D-026) — "다시 쓸 만한 절차" 글 한 장(SKILL.md). 제안 → 승인 카드 → 적용되면 활성. Orbit 은 스킬 본문을 실행하지 않는다.
//  · 원본은 파일: 활성·은퇴 판은 ORBIT_HOME/skills/<global | project/<projectId>>/<name>/<version>/SKILL.md, 제안은 격리 폴더 skills/_proposed/<id>.md.
//  · 키 = (scope, projectId, name). baseHash = 제안 때 그 키의 활성 판 파일 바이트 sha256(없으면 null — "그 키의 활성 파일이 없음"이 기준).
//    proposalHash = 제안 원문 바이트 sha256(카드 payload 에 묶여 사람이 본 것을 고정한다).
//  · 적용 직전에 둘을 다시 본다 — 활성 판이 그대로인지(처음이면 여전히 없는지), 제안 파일이 사람이 본 바이트와 같은지. 하나라도 다르면 카드 만료.
//  · 활성화는 제안 파일을 같은 바이트 그대로 옮긴다. 같은 이름의 옛 활성 판은 은퇴. 끄기(은퇴)·되돌리기(옛 판을 새 제안으로) 가능.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type Approval, type ApprovalOption, ensureApprovals, getApproval, issueApproval, registerApprovalKind } from "../approvals/approvals.ts";
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { afterCommit, all, migrate, one, run, tx } from "../core/db.ts";
import { OrbitError, isId, oneOfValue, text } from "../core/errors.ts";
import { type ContextPart, registerContext } from "../core/hooks.ts";
import { getPerson, getProject } from "../org/projects.ts";
import { exclusiveWrite } from "../runner/fsx.ts";
import { maskSecrets, secretValues } from "../runner/secrets.ts";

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

export const SKILL_NAME = /^[a-z0-9-]{2,40}$/;
export const MAX_SKILL_BYTES = 24 * 1024;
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
export const sha = (b: Buffer | string): string => `sha256:${createHash("sha256").update(b).digest("hex")}`;

// ── 파일 ──

const skillsRoot = (app: App): string => join(app.home, "skills");
export const proposedPath = (app: App, id: string): string => {
  if (!isId(id)) throw new OrbitError("BAD_INPUT", "스킬 id 모양이 아니다");
  return join(skillsRoot(app), "_proposed", `${id}.md`);
};
export function activePath(app: App, s: Pick<Skill, "scope" | "projectId" | "name" | "version">): string {
  if (!SKILL_NAME.test(s.name)) throw new OrbitError("BAD_INPUT", "스킬 이름 모양이 아니다");
  const scopeDir = s.scope === "global" ? ["global"] : ["project", String(s.projectId)];
  if (s.scope === "project" && !isId(s.projectId)) throw new OrbitError("BAD_INPUT", "프로젝트 id 모양이 아니다");
  return join(skillsRoot(app), ...scopeDir, s.name, String(s.version), "SKILL.md");
}

/** 파일 바이트의 해시(없거나 못 읽으면 null). */
function fileHash(f: string): string | null {
  try {
    return sha(readFileSync(f));
  } catch {
    return null;
  }
}

/** 이 스킬 판의 파일 — 제안은 격리 폴더, 활성·은퇴는 판 폴더. 제안이 거둬진(은퇴) 것은 격리 폴더에 남아 있다. */
export function skillFile(app: App, s: Skill): string {
  return s.activatedAt === null ? proposedPath(app, s.id) : activePath(app, s);
}

/** 스킬 글과 그 바이트가 기록된 해시와 같은지. */
export function skillText(app: App, s: Skill): { text: string | null; hashOk: boolean } {
  try {
    const b = readFileSync(skillFile(app, s));
    if (b.length > MAX_SKILL_BYTES * 2) return { text: null, hashOk: false };
    return { text: b.toString("utf8"), hashOk: sha(b) === s.proposalHash };
  } catch {
    return { text: null, hashOk: false };
  }
}

// ── SKILL.md 형식 ──

export type ParsedSkill = { name: string; description: string; body: string };

/**
 * SKILL.md 를 읽는다 — 머리말은 JSON 한 덩어리(`---json` 줄 ~ `---` 줄), 그 뒤가 본문. 두뇌 출력도 사람 글도 같은 규칙.
 * 이름 모양 · 모르는 키 · 빈 본문 · 제어·방향 문자 · 크기 · 비밀(토큰 모양·환경의 비밀 값)은 거절한다.
 */
export function parseSkillMd(raw: string, env: NodeJS.ProcessEnv): ParsedSkill {
  if (typeof raw !== "string") throw new OrbitError("BAD_INPUT", "SKILL.md 는 글이어야 한다");
  const t = raw.replace(/\r\n/g, "\n");
  if (Buffer.byteLength(t, "utf8") > MAX_SKILL_BYTES) throw new OrbitError("BAD_INPUT", `SKILL.md 는 ${MAX_SKILL_BYTES / 1024}KB 이하여야 한다`);
  if (!t.startsWith("---json\n")) throw new OrbitError("BAD_INPUT", "SKILL.md 는 '---json' 줄(JSON 머리말)로 시작해야 한다");
  const end = t.indexOf("\n---\n", 8);
  const endAtEof = t.endsWith("\n---") ? t.length - 4 : -1;
  const close = end >= 0 ? end : endAtEof;
  if (close < 0) throw new OrbitError("BAD_INPUT", "머리말을 닫는 '---' 줄이 없다");
  let head: unknown;
  try {
    head = JSON.parse(t.slice(8, close));
  } catch {
    throw new OrbitError("BAD_INPUT", "머리말이 JSON 이 아니다");
  }
  if (typeof head !== "object" || head === null || Array.isArray(head)) throw new OrbitError("BAD_INPUT", "머리말은 JSON 객체여야 한다");
  const h = head as Record<string, unknown>;
  for (const k of Object.keys(h)) if (k !== "name" && k !== "description") throw new OrbitError("BAD_INPUT", `머리말의 모르는 키: ${k}`);
  if (typeof h.name !== "string" || !SKILL_NAME.test(h.name)) throw new OrbitError("BAD_INPUT", "스킬 이름은 영어 소문자·숫자·- 로 2~40자여야 한다");
  const description = text(h.description, "스킬 설명", { max: 200 });
  const body = text(t.slice(close + 5).trim(), "스킬 본문", { min: 1, max: MAX_SKILL_BYTES, multiline: true });
  if (maskSecrets(t, secretValues(env)) !== t) throw new OrbitError("BAD_INPUT", "스킬 글에 비밀(토큰 모양·환경의 비밀 값)이 들어 있다 — 비밀은 스킬에 넣지 않는다");
  return { name: h.name, description, body };
}

/** 두뇌 답에서 SKILL.md 부분만 — 줄 머리의 `---json` 부터 끝까지(감싼 ``` 울타리는 벗긴다). 없으면 그대로(파싱이 거절한다). */
export function extractSkillMd(answer: string): string {
  const t = answer.replace(/\r\n/g, "\n");
  const i = t.startsWith("---json\n") ? 0 : t.indexOf("\n---json\n") + 1;
  if (i <= 0 && !t.startsWith("---json\n")) return t;
  let s = t.slice(i).trimEnd();
  if (/\n`{3,}$/.test(s)) s = s.replace(/\n`{3,}$/, "");
  return `${s}\n`;
}

// ── 조회 ──

export function getSkill(app: App, id: string): Skill {
  ensureSkills(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM skills WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `스킬이 없다: ${id}`);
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

export type ProposeInput = { text: unknown; scope: unknown; projectId?: unknown; sourceRunId?: string | null; revertOf?: string | null };
export type Proposal = { skill: Skill; approval: Approval; reused: boolean };

const OPTIONS: readonly ApprovalOption[] = [
  { answer: "approve", label: "켜기", effect: "적용할 때 기준 판과 제안 바이트가 그대로인지 다시 확인하고 켭니다. 같은 이름의 옛 판은 은퇴합니다." },
  { answer: "reject", label: "거절", effect: "거절로 기록합니다. 스킬은 켜지지 않습니다." },
  { answer: "hold", label: "보류", effect: "보류로만 기록합니다. 스킬은 켜지지 않습니다." },
];

/**
 * 스킬을 제안한다 — 격리 폴더에 원문을 쓰고(배타 생성), 표에 proposed 로 넣고, "스킬 켜기" 카드를 낸다. 효력은 카드가 적용돼야 생긴다.
 * 같은 키·같은 바이트의 대기 중 제안이 있으면 그것을 돌려준다. 지금 활성 판과 같은 바이트면 거절한다.
 */
export function proposeSkill(app: App, i: ProposeInput, actor: string): Proposal {
  ensureSkills(app);
  ensureApprovals(app);
  const scope = oneOfValue(i.scope, ["global", "project"] as const, "스킬 범위");
  let projectId: string | null = null;
  if (scope === "project") {
    if (!isId(i.projectId)) throw new OrbitError("BAD_INPUT", "프로젝트 스킬은 프로젝트 id 가 있어야 한다");
    projectId = getProject(app, i.projectId).id;
  } else if (i.projectId !== undefined && i.projectId !== null && i.projectId !== "") throw new OrbitError("BAD_INPUT", "전체 스킬에는 프로젝트를 정하지 않는다");
  if (typeof i.text !== "string") throw new OrbitError("BAD_INPUT", "SKILL.md 는 글이어야 한다");
  const normalized = i.text.replace(/\r\n/g, "\n");
  const parsed = parseSkillMd(normalized, app.env);
  const bytes = Buffer.from(normalized, "utf8");
  const proposalHash = sha(bytes);
  const scopeKey = scopeKeyOf(scope, projectId);
  const id = newId("skl", app.now());
  const file = proposedPath(app, id);
  // 격리 폴더에 먼저 쓴다(파일이 원본). 표에 못 넣으면 지운다.
  if (!exclusiveWrite(file, normalized)) throw new OrbitError("CONFLICT", "같은 제안 파일이 이미 있다");
  try {
    return tx(app.db, (): Proposal => {
      const cur = activeOf(app, scopeKey, parsed.name);
      let baseHash: string | null = null;
      if (cur !== null) {
        baseHash = fileHash(activePath(app, cur));
        if (baseHash === null) throw new OrbitError("UNAVAILABLE", `지금 켜진 판(v${cur.version})의 파일을 읽지 못했다 — 기준을 정할 수 없다`);
        if (baseHash === proposalHash) throw new OrbitError("CONFLICT", `지금 켜진 v${cur.version} 과 같은 글이다`);
      }
      const same = one<Record<string, unknown>>(app.db, "SELECT * FROM skills WHERE scope_key = ? AND name = ? AND status = 'proposed' AND proposal_hash = ? AND base_hash IS ? ORDER BY version DESC LIMIT 1", scopeKey, parsed.name, proposalHash, baseHash);
      if (same !== undefined) {
        const s = toSkill(same);
        const a = s.approvalId === null ? null : getApproval(app, s.approvalId);
        if (a !== null && (a.status === "open" || a.status === "answered")) {
          rmSync(file, { force: true });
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
      const from = i.sourceRunId ? `run ${i.sourceRunId} 의 요약(두뇌가 쓴 글 — 자료일 뿐)` : i.revertOf ? `옛 판 되돌리기(${i.revertOf})` : "사람이 직접 씀";
      const preview = normalized.length > 3000 ? `${normalized.slice(0, 3000)}\n…(나머지는 스킬 화면에서)` : normalized;
      const approval = issueApproval(app, {
        kind: SKILL_KIND,
        subjectKey: `skill:${id}`,
        projectId,
        title: `스킬 켜기: ${parsed.name} v${version}${scope === "global" ? " (전체)" : ""}`,
        body: [
          `설명: ${parsed.description}`,
          `범위: ${where}`,
          cur === null ? "처음 만드는 스킬입니다(적용할 때 그 사이 같은 이름이 켜졌으면 만료)." : `지금 켜진 v${cur.version} 을 바꿉니다(적용할 때 v${cur.version} 파일이 그대로인지 다시 봅니다).`,
          `출처: ${from}`,
          `제안 해시: ${proposalHash}`,
          "켜면 이 범위의 두뇌 지시에 스킬 이름·설명이 붙고, 관련 있을 때 본문이 자료로 붙습니다. Orbit 은 스킬 본문을 실행하지 않습니다.",
          "",
          "── 제안 원문 ──",
          preview,
        ].join("\n"),
        options: OPTIONS,
        payload: { skillId: id, name: parsed.name, scope, projectId, version, proposalHash, baseHash },
        createdBy: actor,
      });
      run(app.db, "UPDATE skills SET approval_id = ? WHERE id = ?", approval.id, id);
      audit(app, actor, "skill.propose", id, { name: parsed.name, version, scope, projectId, proposalHash, baseHash, sourceRunId: i.sourceRunId ?? null });
      app.bus.emit("skill", { id, projectId: projectId ?? undefined });
      return { skill: getSkill(app, id), approval, reused: false };
    });
  } catch (e) {
    rmSync(file, { force: true });
    throw e;
  }
}

/**
 * 끄기 — 활성은 은퇴(다음 두뇌 지시에서 빠짐), 대기 중 제안은 거둠(그 카드는 적용 때 낡음). 끄기는 안전한 쪽이라 카드 없이 한다.
 * seenStatus: 사람이 본 상태. 주면 지금 상태와 다를 때 거절한다(제안을 거두려다 그 사이 켜진 판을 끄지 않게).
 */
export function retireSkill(app: App, id: string, actor: string, seenStatus: SkillStatus | null = null): Skill {
  ensureSkills(app);
  return tx(app.db, () => {
    const s = getSkill(app, id);
    if (s.status === "retired") throw new OrbitError("CONFLICT", "이미 꺼진 스킬이다");
    if (seenStatus !== null && seenStatus !== s.status) throw new OrbitError("CONFLICT", `그 사이 상태가 바뀌었다(본 것: ${seenStatus}, 지금: ${s.status}) — 새로 읽고 다시 정하세요`);
    run(app.db, "UPDATE skills SET status = 'retired', retired_at = ? WHERE id = ? AND status = ?", app.now().toISOString(), s.id, s.status);
    audit(app, actor, "skill.retire", s.id, { name: s.name, version: s.version, was: s.status });
    app.bus.emit("skill", { id: s.id, projectId: s.projectId ?? undefined });
    return getSkill(app, s.id);
  });
}

/** 되돌리기 — 한때 켜졌던 옛 판의 글을 그대로 새 판으로 제안한다(역시 카드를 거친다). */
export function revertSkill(app: App, id: string, actor: string): Proposal {
  const s = getSkill(app, id);
  if (s.status !== "retired" || s.activatedAt === null) throw new OrbitError("CONFLICT", "되돌릴 수 있는 것은 한때 켜졌다가 꺼진 판뿐이다");
  const t = skillText(app, s);
  if (t.text === null || !t.hashOk) throw new OrbitError("HOLD", "옛 판 파일이 없거나 기록된 해시와 다르다 — 되돌리지 않는다");
  return proposeSkill(app, { text: t.text, scope: s.scope, projectId: s.projectId, revertOf: s.id }, actor);
}

// ── 승인 종류: 스킬 켜기 ──

function staleOf(app: App, a: Approval): string | null {
  const p = a.payload;
  if (typeof p.skillId !== "string") return "카드에 스킬 id 가 없다";
  let s: Skill;
  try {
    s = getSkill(app, p.skillId);
  } catch {
    return "스킬 제안이 없다";
  }
  if (s.status !== "proposed") return `제안이 더는 대기 중이 아니다(${s.status})`;
  if (p.proposalHash !== s.proposalHash || (p.baseHash ?? null) !== s.baseHash || p.name !== s.name || p.version !== s.version || (p.projectId ?? null) !== s.projectId) return "카드와 제안 기록이 다르다";
  // 전체 스킬은 이 PC 의 모든 프로젝트 두뇌 지시에 붙는다 — 전체 owner 가 답한 것만 켠다.
  if (s.scope === "global") {
    try {
      if (a.answeredBy === null || getPerson(app, a.answeredBy).role !== "owner") return "전체 스킬은 전체 owner 만 켤 수 있다";
    } catch {
      return "답한 사람을 찾을 수 없다";
    }
  }
  const cur = activeOf(app, scopeKeyOf(s.scope, s.projectId), s.name);
  if (s.baseHash === null) {
    if (cur !== null) return `그 사이 같은 이름의 스킬(v${cur.version})이 켜졌다`;
  } else {
    if (cur === null) return "기준으로 삼은 판이 꺼졌다";
    if (fileHash(activePath(app, cur)) !== s.baseHash) return "기준으로 삼은 판의 파일이 바뀌었다";
  }
  const target = activePath(app, s);
  if (existsSync(target) && fileHash(target) !== s.proposalHash) return "같은 판 자리에 다른 파일이 있다";
  if (fileHash(proposedPath(app, s.id)) !== s.proposalHash) return "제안 파일이 사람이 본 것과 다르다(바뀌었거나 없다)";
  return null;
}

registerApprovalKind(SKILL_KIND, {
  label: "스킬 켜기",
  staleReason: staleOf,
  // 켠 판을 끄거나 새 판으로 바꾸면(은퇴) 그 카드의 결정은 효력이 없다 — 결정 기억으로 옛 원문이 두뇌 지시에 붙지 않게.
  effectLive: (app, a) => getSkill(app, String(a.payload.skillId)).status === "active",
  apply: (app, a, actor) => {
    const s = getSkill(app, String(a.payload.skillId));
    const src = proposedPath(app, s.id);
    const bytes = readFileSync(src);
    if (sha(bytes) !== s.proposalHash) throw new OrbitError("CONFLICT", "제안 파일이 바뀌었다");
    const target = activePath(app, s);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    if (!existsSync(target)) writeFileSync(target, bytes, { flag: "wx", mode: 0o600 });
    else if (fileHash(target) !== s.proposalHash) throw new OrbitError("CONFLICT", "같은 판 자리에 다른 파일이 있다");
    const at = app.now().toISOString();
    const cur = activeOf(app, scopeKeyOf(s.scope, s.projectId), s.name);
    if (cur !== null) run(app.db, "UPDATE skills SET status = 'retired', retired_at = ? WHERE id = ? AND status = 'active'", at, cur.id);
    if (run(app.db, "UPDATE skills SET status = 'active', activated_at = ? WHERE id = ? AND status = 'proposed'", at, s.id) !== 1) throw new OrbitError("CONFLICT", "제안이 더는 대기 중이 아니다");
    audit(app, actor, "skill.activate", s.id, { name: s.name, version: s.version, retired: cur?.id ?? null, approvalId: a.id });
    app.bus.emit("skill", { id: s.id, projectId: s.projectId ?? undefined });
    // 같은 바이트를 판 폴더로 옮겼다 — 격리 폴더의 사본은 커밋 뒤에 지운다(되돌려지면 남겨 둔다).
    afterCommit(app.db, () => rmSync(src, { force: true }));
    return `스킬 ${s.name} v${s.version} 을 켰다${cur === null ? "" : ` (v${cur.version} 은 은퇴)`}`;
  },
});

// ── 두뇌 맥락 — 활성 스킬 이름·설명 목록 + 질의와 관련 있는 본문 1~2개(자료로). ──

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
  if (ws.length === 0) return parts;
  const scored = active
    .map((s) => {
      const hay = `${s.name} ${s.name.replace(/-/g, " ")} ${s.description}`.toLowerCase();
      return { s, score: ws.filter((w) => hay.includes(w)).length };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (a.s.at < b.s.at ? 1 : -1))
    .slice(0, 2);
  for (const { s } of scored) {
    const t = skillText(app, s);
    if (t.text === null || !t.hashOk) continue; // 파일이 기록과 다르면(누가 고침) 붙이지 않는다
    parts.push({ title: `스킬 · ${s.name} v${s.version} · ${s.activatedAt?.slice(0, 10) ?? ""}`, body: t.text });
  }
  return parts;
}

registerContext("skills", 30, (app, r) => skillsContext(app, r));

/** 화면용 — 파일 크기(바이트). */
export function skillSize(app: App, s: Skill): number | null {
  try {
    return statSync(skillFile(app, s)).size;
  } catch {
    return null;
  }
}
