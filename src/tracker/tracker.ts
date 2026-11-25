// 외부 트래커(GitHub Issues·GitLab) → 일감. 원본 규칙(D-007 2026-10-13 변경, 명세 §5.4):
//  · 트래커가 있는 일감의 제목·본문·외부 상태(열림·닫힘)는 트래커가 원본 - 가져올 때마다 사본 칸을 덮어쓴다(Orbit 에서는 읽기만).
//  · Orbit 은 실행 칸(담당·run·체크아웃·Orbit 상태)만 가진다. 외부가 닫혀도 Orbit 상태는 자동으로 바꾸지 않고 알림만.
//  · Orbit 쪽 상태를 트래커로 자동 역동기화하지 않는다 - 댓글은 사람이 누를 때만(commentOnWork).
//  · 외부 본문은 자료다: 제어·방향 문자를 빼고 64KB 로 자른다. 실행하지 않고, 화면은 글자로만 보인다.
//  · 인증: 트래커별 OS 금고(ref 만 DB) 또는 환경변수 이름, GitHub 은 gh 자체 인증도 고른다. HTTP 인증 값은 머리로만 쓴다(DB·감사·오류에 없음).
//  · GitLab 기준 주소가 이 PC 밖 평문 http 면 설정 allowPlainHttp 가 있어야 부른다(core/url.ts). 없으면 가져오기·댓글을 하지 않고 이유를 남긴다.
import { createHash } from "node:crypto";
import { type App, newId } from "../core/app.ts";
import { audit, ensureAudit } from "../core/audit.ts";
import { maskOrbitAuth } from "../core/auth-secrets.ts";
import { josa } from "../core/josa.ts";
import { all, jsonCol, migrate, one, run, tx } from "../core/db.ts";
import { OrbitError, idOf, intIn, oneOfValue, text } from "../core/errors.ts";
import { type PlainHttp, plainHttpOfText } from "../core/url.ts";
import { registerStartupRecovery, registerTickTask, registerWorkExporter } from "../core/hooks.ts";
import { assertActive, runForApp, shuttingDown, trackBackground } from "../core/drain.ts";
import { ensureNotify, notify } from "../notify/notify.ts";
import { getProject } from "../org/projects.ts";
import { ensureOrg } from "../org/schema.ts";
import { getWork } from "../org/work.ts";
import { outputMasker, readSecret, secretValues, variantsOf } from "../runner/secrets.ts";
import { commentIssue, isRepo, listOpenIssues, viewIssue } from "./github.ts";
import { OVERLAP_MS, fetchIssues, isProjectPath, normalizeBaseUrl, postNote } from "./gitlab.ts";
import { type GitLabProbe, probeGitLab } from "./gitlab-probe.ts";
import { type JiraAuth, type JiraProbe, PROJECT_KEY, fetchJiraIssues, normalizeJiraUrl, probeJira } from "./jira.ts";
import type { ExtIssue, FetchOutcome } from "./types.ts";
import { storedSecret, secretRef, withTrackerSecrets } from "./secrets.ts";
import { githubComment, githubList, githubTokenRejected, githubView, githubRequest } from "./github-rest.ts";
import { OFF_REASON, type WorkExport, exportsOfWork, isExported, queueExport, recoverExports } from "./export.ts";

export const TRACKER_KINDS = ["github", "gitlab", "jira"] as const;
export type TrackerKind = (typeof TRACKER_KINDS)[number];
export type TrackerAuth = "gh" | "none" | "env" | "token";
export const BODY_MAX_BYTES = 64 * 1024;
export const TITLE_MAX = 200;
export const DEFAULT_INTERVAL_MIN = 15;
/** 목록에서 사라진 열린 이슈를 한 번에 몇 개까지 하나씩 확인하나(GitHub - 닫혔는지 확인된 것만 닫힘으로 적는다). */
export const VIEW_LIMIT = 20;
/** GitLab 토큰 환경변수 이름 - Orbit 이 읽는 비밀은 ORBIT_ 로 시작하는 이름뿐이다(runner/secrets.ts readSecret). */
const TOKEN_ENV = /^ORBIT_[A-Z0-9_]{1,60}$/;

export type SyncStatus = "ok" | "unavailable" | "failed";
export type SyncResult = {
  trackerId: string;
  status: SyncStatus;
  at: string;
  created: number;
  updated: number;
  closed: number;
  reopened: number;
  unchanged: number;
  skipped: number;
  truncated: boolean;
  message: string;
  code?: string;
};

export type Tracker = {
  id: string;
  projectId: string;
  kind: TrackerKind;
  auth: TrackerAuth;
  /** 외부 참조 앞부분 - "github:owner/name" · "gitlab:host/group/proj". 일감 externalRef = sourceKey + "#번호". */
  sourceKey: string;
  /** 사람이 읽는 이름 - owner/name · host/group/proj. */
  display: string;
  config: { repo?: string; baseUrl?: string; projectPath?: string; projectKey?: string; jql?: string; allowPlainHttp?: boolean };
  /** GitLab 기준 주소의 평문 http 상태(https·loopback·allowed·blocked) - GitHub 은 null. blocked 면 가져오지 않는다. */
  plainHttp: PlainHttp | null;
  tokenEnv: string | null;
  emailEnv: string | null;
  /** null = 금고를 읽지 못해 확인 불가(token 방식만). */
  emailPresent: boolean | null;
  /** 토큰 환경변수가 지금 이 프로세스에 있는가(값은 보이지 않는다). token 방식은 금고 항목 - null 이면 확인 불가. */
  tokenPresent: boolean | null;
  intervalMin: number;
  lastSyncAt: string | null;
  lastAttemptAt: string | null;
  lastResult: SyncResult | null;
  /** GitLab 기능 확인의 마지막 결과(ORB-16, 사람이 누를 때만) - 없으면 null. GitHub 은 늘 null. */
  lastProbe: GitLabProbe | null;
  lastJiraProbe: JiraProbe | null;
  lastGithubProbe: GithubProbe | null;
  counts: { open: number; closed: number };
  /** 새 일감(관측 에러·만들기 대화)을 이 트래커에도 이슈로 만드는가(ORB-236, 기본 꺼짐, 전체 owner 가 켠다). */
  exportNew: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
};

export function ensureTracker(app: App): void {
  ensureAudit(app);
  ensureOrg(app);
  ensureNotify(app);
  migrate(app.db, "tracker", [
    `CREATE TABLE trackers (
       id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
       kind TEXT NOT NULL CHECK (kind IN ('github','gitlab')), source_key TEXT NOT NULL, config TEXT NOT NULL,
       token_env TEXT, interval_min INTEGER NOT NULL DEFAULT 15 CHECK (interval_min BETWEEN 5 AND 1440),
       last_sync_at TEXT, last_attempt_at TEXT, cursor TEXT, last_result TEXT,
       created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
       UNIQUE (project_id, source_key));
     CREATE TABLE tracker_items (
       work_item_id TEXT PRIMARY KEY REFERENCES work_items(id), tracker_id TEXT NOT NULL, number INTEGER NOT NULL, url TEXT,
       external_state TEXT NOT NULL CHECK (external_state IN ('open','closed')), external_updated_at TEXT,
       synced_at TEXT NOT NULL, closed_at TEXT);
     CREATE INDEX tracker_items_tracker ON tracker_items(tracker_id, external_state);`,
    // 목록에서 사라진 이슈를 마지막으로 열어 본 때 - 열어 볼 수 없는 이슈(지워짐 등)가 확인 칸을 늘 차지하지 않게 돌려 가며 본다.
    "ALTER TABLE tracker_items ADD COLUMN checked_at TEXT;",
    // GitLab 기능 확인의 마지막 결과(ORB-16) - 트래커마다 한 줄, 다시 확인하면 덮어쓴다.
    "CREATE TABLE tracker_probes (tracker_id TEXT PRIMARY KEY REFERENCES trackers(id), at TEXT NOT NULL, result TEXT NOT NULL);",
    // 사람이 받은 바깥 변경(PR·MR, ORB-5) - 한 변경 한 줄, 다시 읽으면 덮어쓴다. host_change_heads 는 그 변경에서 본 head 전부(밀려난 옛 head 도) -
    // 검사가 "바깥 코드인가"를 묻는 칸이다(PR 이 움직여도 이 PC 에 남은 옛 head 를 이 PC 코드로 치지 않게).
    `CREATE TABLE host_changes (
       id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), tracker_id TEXT NOT NULL REFERENCES trackers(id), number INTEGER NOT NULL,
       head TEXT, head_tree TEXT, repo_root TEXT, data TEXT NOT NULL, fetched_at TEXT NOT NULL,
       created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
       UNIQUE (tracker_id, number));
     CREATE TABLE host_change_heads (
       change_id TEXT NOT NULL REFERENCES host_changes(id), head TEXT NOT NULL, head_tree TEXT, repo_root TEXT, seen_at TEXT NOT NULL,
       PRIMARY KEY (change_id, head));
     CREATE INDEX host_change_heads_head ON host_change_heads(head);
     CREATE INDEX host_change_heads_tree ON host_change_heads(head_tree);`,
    // ORB-101: CHECK 의 허용값만 늘린다(기존 행·인덱스·외래 키 유지). RESET 으로 다시 읽고 ALTER 가 schema_version 을 올린다.
    // SQLite ALTER TABLE §8 의 CHECK 완화 절차. 바뀌지 않는 두 원문만 치환하며, 이미 나간 단계는 그대로 둔다.
    `PRAGMA writable_schema = ON;
     UPDATE sqlite_schema SET sql = replace(sql, 'kind IN (''github'',''gitlab'')', 'kind IN (''github'',''gitlab'',''jira'')') WHERE type = 'table' AND name = 'trackers';
     UPDATE sqlite_schema SET sql = replace(sql, 'source IN (''local'',''github'',''gitlab'')', 'source IN (''local'',''github'',''gitlab'',''jira'')') WHERE type = 'table' AND name = 'work_items';
     PRAGMA writable_schema = RESET;
     ALTER TABLE trackers ADD COLUMN email_env TEXT;
     ALTER TABLE tracker_items ADD COLUMN external_key TEXT;
     ALTER TABLE tracker_items ADD COLUMN external_assignee TEXT;`,
    `ALTER TABLE trackers ADD COLUMN auth TEXT;
     ALTER TABLE trackers ADD COLUMN token_ref TEXT;
     ALTER TABLE trackers ADD COLUMN email_ref TEXT;
     UPDATE trackers SET auth = CASE WHEN kind = 'github' THEN 'gh' WHEN token_env IS NOT NULL AND token_env <> '' THEN 'env' ELSE 'none' END;`,
    // ORB-236 새 일감을 이 트래커에도 만들기(기본 꺼짐) · 내보낸 기록 - 일감·트래커마다 한 줄. 내보낸 이슈는 가져오기에서 다시 들이지 않는다.
    `ALTER TABLE trackers ADD COLUMN export_new INTEGER NOT NULL DEFAULT 0;
     CREATE TABLE tracker_exports (
       work_item_id TEXT NOT NULL REFERENCES work_items(id), tracker_id TEXT NOT NULL, kind TEXT NOT NULL, target_key TEXT NOT NULL, display TEXT NOT NULL,
       origin TEXT NOT NULL CHECK (origin IN ('observe','chat')),
       status TEXT NOT NULL CHECK (status IN ('pending','sending','created','failed','unknown')),
       external_number INTEGER, external_key TEXT, url TEXT, reason TEXT, at TEXT NOT NULL,
       PRIMARY KEY (work_item_id, tracker_id));
     CREATE INDEX tracker_exports_external ON tracker_exports(target_key, external_number);`,
  ]);
}

// ── 외부 글 다듬기(자료) ─────────────────────────────────

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
/** 보이는 순서를 뒤집거나 숨는 글자(방향 제어·폭 없는 공백·BOM 등) - 제목·본문 눈속임에 쓰인다(core/errors.ts 와 같은 목록). */
const INVISIBLE = /[\u00ad\u115f\u1160\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\u3164\ufeff\uffa0]/g;
/** 짝 없는 대리 문자 - 저장·화면에서 깨진다. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
const CUT_NOTE = "\n\n…(트래커 본문이 64KB 를 넘어 여기서 잘랐어요 - 전체는 트래커에서 보세요)";

/** UTF-16 길이 max 안에서 자른다(대리 문자 쌍은 쪼개지 않는다). 잘랐으면 끝에 …. */
function clip(s: string, max: number): string {
  if (s.length <= max) return s;
  let out = "";
  for (const ch of s) {
    if (out.length + ch.length > max - 1) break;
    out += ch;
  }
  return `${out}…`;
}

/** 외부 본문 → 저장할 사본: 줄바꿈 맞춤, 제어·숨은 문자 제거, UTF-8 64KB 상한(넘으면 자르고 그 사실을 끝에 적는다). */
export function cleanBody(s: string): string {
  const t = bodyText(s);
  if (Buffer.byteLength(t) <= BODY_MAX_BYTES) return t;
  const room = BODY_MAX_BYTES - Buffer.byteLength(CUT_NOTE);
  let out = "";
  let used = 0;
  for (const ch of t) {
    const b = Buffer.byteLength(ch);
    if (used + b > room) break;
    out += ch;
    used += b;
  }
  return out + CUT_NOTE;
}

const bodyText = (s: string): string => s.replace(/\r\n?/g, "\n").replace(CONTROL, "").replace(INVISIBLE, "").replace(LONE_SURROGATE, "\ufffd");

/** 외부 제목 → 한 줄, 제어·숨은 문자 제거, 200자. 비면 "(제목 없음)". */
export function cleanTitle(s: string): string {
  const t = s
    .replace(/[\t\n\r\u000b\u000c\u2028\u2029]+/g, " ")
    .replace(CONTROL, "")
    .replace(INVISIBLE, "")
    .replace(LONE_SURROGATE, "\ufffd")
    .replace(/ {2,}/g, " ")
    .trim();
  return t === "" ? "(제목 없음)" : clip(t, TITLE_MAX);
}

function cleanLabels(xs: readonly string[]): string[] {
  const out: string[] = [];
  for (const x of xs) {
    const l = x.replace(/[\t\n\r\u2028\u2029]+/g, " ").replace(CONTROL, "").replace(INVISIBLE, "").replace(LONE_SURROGATE, "").trim();
    if (l === "" || out.includes(clip(l, 40))) continue;
    out.push(clip(l, 40));
    if (out.length >= 20) break;
  }
  return out;
}

/** 바깥 시각 → ISO 시각(읽을 수 없으면 null). 바깥 값을 그대로 알림 중복 키·저장 칸에 넣지 않는다(줄바꿈·긴 글이면 알림 검사에 걸려 가져오기가 통째로 멈춘다). */
export function isoOf(v: string | null): string | null {
  if (v === null || v.length > 64) return null;
  const n = Date.parse(v);
  return Number.isFinite(n) ? new Date(n).toISOString() : null;
}

/** 바깥 주소는 http(s) 만 - 다른 스킴(스크립트 주소 등)은 버린다. */
export function safeUrl(u: string | null): string | null {
  if (u === null || u.length > 500) return null;
  try {
    const p = new URL(u);
    return p.protocol === "https:" || p.protocol === "http:" ? p.toString() : null;
  } catch {
    return null;
  }
}

// ── 트래커 표 ──────────────────────────────────────────

const s = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
export const displayOfSource = (kind: string, key: string): string => {
  const display = key.slice(kind.length + 1);
  return kind === "jira" ? display.replace(/\/jql-[a-f0-9]{64}$/, "/JQL") : display;
};

function toTracker(app: App, r: Record<string, unknown>): Tracker {
  const id = String(r.id);
  const kind = String(r.kind) as TrackerKind;
  const config = jsonCol<Tracker["config"]>(r.config, {});
  const tokenEnv = s(r.token_env);
  const counts = { open: 0, closed: 0 };
  for (const c of all<{ external_state: string; n: number }>(app.db, "SELECT external_state, COUNT(*) AS n FROM tracker_items WHERE tracker_id = ? GROUP BY external_state", id)) {
    if (c.external_state === "open") counts.open = Number(c.n);
    if (c.external_state === "closed") counts.closed = Number(c.n);
  }
  return {
    id,
    projectId: String(r.project_id),
    kind,
    auth: String(r.auth) as TrackerAuth,
    sourceKey: String(r.source_key),
    display: displayOfSource(kind, String(r.source_key)),
    config,
    plainHttp: kind === "gitlab" && typeof config.baseUrl === "string" ? plainHttpOfText(config.baseUrl, config.allowPlainHttp === true) : null,
    tokenEnv,
    emailEnv: s(r.email_env),
    emailPresent: r.auth === "token" ? !!r.email_ref : typeof r.email_env === "string" && !!app.env[r.email_env],
    tokenPresent: r.auth === "token" ? !!r.token_ref : tokenEnv !== null && typeof app.env[tokenEnv] === "string" && app.env[tokenEnv] !== "",
    intervalMin: Number(r.interval_min),
    lastSyncAt: s(r.last_sync_at),
    lastAttemptAt: s(r.last_attempt_at),
    lastResult: jsonCol<SyncResult | null>(r.last_result, null),
    lastProbe: kind === "gitlab" ? jsonCol<GitLabProbe | null>(one<{ result: string }>(app.db, "SELECT result FROM tracker_probes WHERE tracker_id = ?", id)?.result, null) : null,
    lastGithubProbe: kind === "github" ? jsonCol<GithubProbe | null>(one<{ result: string }>(app.db, "SELECT result FROM tracker_probes WHERE tracker_id = ?", id)?.result, null) : null,
    lastJiraProbe: kind === "jira" ? jsonCol<JiraProbe | null>(one<{ result: string }>(app.db, "SELECT result FROM tracker_probes WHERE tracker_id = ?", id)?.result, null) : null,
    counts,
    exportNew: Number(r.export_new) === 1,
    createdBy: String(r.created_by),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    version: Number(r.version),
  };
}

export function getTracker(app: App, id: string): Tracker {
  ensureTracker(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM trackers WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", "트래커가 없어요 - 목록에서 트래커를 다시 골라 주세요");
  return toTracker(app, r);
}

export function listTrackers(app: App, f: { projectId?: string } = {}): Tracker[] {
  ensureTracker(app);
  const rows =
    f.projectId === undefined
      ? all<Record<string, unknown>>(app.db, "SELECT * FROM trackers ORDER BY created_at LIMIT 200")
      : all<Record<string, unknown>>(app.db, "SELECT * FROM trackers WHERE project_id = ? ORDER BY created_at LIMIT 200", f.projectId);
  return rows.map((r) => toTracker(app, r));
}

export type TrackerInput = { projectId: unknown; kind: unknown; auth?: unknown; repo?: unknown; baseUrl?: unknown; projectPath?: unknown; projectKey?: unknown; jql?: unknown; emailEnv?: unknown; tokenEnv?: unknown; intervalMin?: unknown; allowPlainHttp?: unknown };

const absent = (v: unknown): boolean => v === undefined || v === null || v === "";

/** 평문 http 허용 칸 - 없으면 false, 참·거짓만. */
function plainFlagOf(v: unknown): boolean {
  if (v === undefined || v === null || v === false) return false;
  if (v === true) return true;
  throw new OrbitError("BAD_INPUT", "평문 http 허용(allowPlainHttp)은 참·거짓이어야 해요");
}

function tokenEnvOf(v: unknown): string | null {
  if (absent(v)) return null;
  if (typeof v !== "string" || !TOKEN_ENV.test(v)) throw new OrbitError("BAD_INPUT", "토큰 환경변수 이름은 ORBIT_ 로 시작하고 대문자와 숫자, _ 만 써야 해요. 예: ORBIT_GITLAB_TOKEN. 값이 아니라 이름을 적어 주세요");
  return v;
}

const KIND_NAME: Record<TrackerKind, string> = { github: "GitHub", gitlab: "GitLab", jira: "Jira" };
/**
 * 트래커를 붙인다(프로젝트 설정 - 권한은 부르는 쪽이 canManageProject 로 본다. 토큰 이름은 전체 owner). 같은 프로젝트에 같은 원본은 한 번만.
 * GitLab 기준 주소가 이 PC 밖 평문 http 면 allowPlainHttp: true 를 함께 줘야 붙는다(폐쇄망 옛 GitLab - 막아 버리지 않되 명시로만).
 */
export function addTracker(app: App, input: TrackerInput, actor: string): Tracker {
  ensureTracker(app);
  const projectId = getProject(app, idOf(input.projectId, "프로젝트")).id;
  const kind = oneOfValue(input.kind, TRACKER_KINDS, "트래커 종류");
  const auth = oneOfValue(input.auth ?? (kind === "github" ? "gh" : !absent(input.tokenEnv) || kind === "jira" ? "env" : "none"), kind === "github" ? ["gh", "token"] as const : kind === "jira" ? ["token", "env"] as const : ["none", "token", "env"] as const, "인증 방식") as TrackerAuth;
  if (auth !== "env" && (!absent(input.tokenEnv) || !absent(input.emailEnv))) throw new OrbitError("BAD_INPUT", "환경변수 이름은 env 인증 방식에만 적어요");
  const intervalMin = absent(input.intervalMin) ? DEFAULT_INTERVAL_MIN : intIn(input.intervalMin, "가져오기 간격(분)", 5, 1440);
  let config: Tracker["config"];
  let sourceKey: string;
  let tokenEnv: string | null = null;
  let emailEnv: string | null = null;
  const allowPlainHttp = plainFlagOf(input.allowPlainHttp);
  if (kind !== "jira" && !absent(input.emailEnv)) throw new OrbitError("BAD_INPUT", "이메일 환경변수 이름은 Jira 에만 둬요");
  if (kind === "github") {
    if (allowPlainHttp) throw new OrbitError("BAD_INPUT", "GitHub 은 gh 를 써요 - 평문 http 허용은 GitLab 주소에만 둬요");
    const repo = text(input.repo, "저장소(owner/name)", { max: 140 }).toLowerCase();
    if (!isRepo(repo)) throw new OrbitError("BAD_INPUT", "저장소는 owner/name 모양이어야 해요. 영문과 숫자, . _ - 만 쓸 수 있어요");
    if (!absent(input.tokenEnv)) throw new OrbitError("BAD_INPUT", "GitHub 은 gh 자체 로그인을 써요 - Orbit 에 토큰 이름을 적지 않아요");
    config = { repo };
    sourceKey = `github:${repo}`;
  } else if (kind === "jira") {
    if (allowPlainHttp) throw new OrbitError("BAD_INPUT", "Jira Cloud 는 https 사이트만 써요");
    const baseUrl = normalizeJiraUrl(text(input.baseUrl, "Jira 사이트 주소", { max: 200 }));
    if (baseUrl === null) throw new OrbitError("BAD_INPUT", "Jira Cloud 사이트의 루트 주소만 적어 주세요. https://<site>.atlassian.net 꼴이에요. 자격 정보와 경로, ? 나 # 같은 글자는 넣지 않아요");
    if (absent(input.projectKey) === absent(input.jql)) throw new OrbitError("BAD_INPUT", "Jira 프로젝트 키 또는 JQL 중 하나만 적으세요");
    const projectKey = absent(input.projectKey) ? undefined : text(input.projectKey, "Jira 프로젝트 키", { max: 50 }).toUpperCase();
    if (projectKey !== undefined && !PROJECT_KEY.test(projectKey)) throw new OrbitError("BAD_INPUT", "Jira 프로젝트 키는 영문 대문자로 시작하는 대문자·숫자·_ 이어야 해요");
    const jql = projectKey === undefined ? text(input.jql, "JQL", { max: 2000 }) : undefined;
    tokenEnv = tokenEnvOf(input.tokenEnv);
    emailEnv = tokenEnvOf(input.emailEnv);
    if (auth === "env" && (tokenEnv === null || emailEnv === null || tokenEnv === emailEnv)) throw new OrbitError("BAD_INPUT", "Jira 이메일과 API 토큰에는 서로 다른 환경변수 이름 두 개를 적어 주세요. 이름은 ORBIT_ 로 시작하고, 값은 적지 않아요");
    const values = [emailEnv === null ? undefined : app.env[emailEnv], tokenEnv === null ? undefined : app.env[tokenEnv]].filter((v): v is string => typeof v === "string" && v !== "");
    if (outputMasker(values)(jql ?? "") !== (jql ?? "")) throw new OrbitError("BAD_INPUT", "JQL 에 인증 값을 넣지 마세요");
    config = { baseUrl, ...(projectKey === undefined ? { jql } : { projectKey }) };
    sourceKey = `jira:${new URL(baseUrl).host}/${projectKey ?? `jql-${createHash("sha256").update(jql as string).digest("hex")}`}`;
  } else {
    const baseUrl = normalizeBaseUrl(text(input.baseUrl, "GitLab 주소", { max: 200 }));
    if (baseUrl === null) throw new OrbitError("BAD_INPUT", "GitLab 주소는 http(s)://호스트[/경로] 모양이어야 해요. 아이디와 비밀번호, ? 나 # 같은 글자는 넣지 않아요");
    const projectPath = text(input.projectPath, "GitLab 프로젝트 경로", { max: 150 });
    if (!isProjectPath(projectPath)) throw new OrbitError("BAD_INPUT", "GitLab 프로젝트는 group/project 경로 또는 숫자 id 여야 해요");
    if (plainHttpOfText(baseUrl, allowPlainHttp) === "blocked")
      throw new OrbitError("BAD_INPUT", "GitLab 주소가 평문 http 예요. 토큰과 이슈 내용이 암호화 없이 나가요. https 로 적어 주세요. 폐쇄망처럼 꼭 필요할 때만 '평문 http 허용(allowPlainHttp)'을 함께 켜요");
    tokenEnv = tokenEnvOf(input.tokenEnv);
    config = { baseUrl, projectPath, ...(allowPlainHttp ? { allowPlainHttp: true } : {}) };
    if (auth === "env" && tokenEnv === null) throw new OrbitError("BAD_INPUT", "env 인증에는 토큰 환경변수 이름을 적으세요");
    sourceKey = `gitlab:${baseUrl.replace(/^https?:\/\//, "")}/${projectPath}`;
  }
  const id = newId("trk", app.now());
  const at = app.now().toISOString();
  return tx(app.db, () => {
    if (one(app.db, "SELECT 1 FROM trackers WHERE project_id = ? AND source_key = ?", projectId, sourceKey) !== undefined) throw new OrbitError("CONFLICT", `이 프로젝트에는 같은 ${KIND_NAME[kind]} 트래커가 이미 붙어 있어요 - 트래커 목록의 그 줄을 써 주세요`);
    run(
      app.db,
      "INSERT INTO trackers (id, project_id, kind, auth, source_key, config, token_env, email_env, interval_min, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id, projectId, kind, auth, sourceKey, JSON.stringify(config), tokenEnv, emailEnv, intervalMin, actor, at, at,
    );
    audit(app, actor, "tracker.add", id, { projectId, kind, sourceKey, tokenEnv, ...(emailEnv === null ? {} : { emailEnv }), ...(config.allowPlainHttp === true ? { plainHttp: true } : {}) });
    app.bus.emit("tracker", { id, projectId });
    return getTracker(app, id);
  });
}

/**
 * 고칠 수 있는 칸: 토큰 환경변수 이름(GitLab)·간격·평문 http 허용(GitLab). 원본(저장소·주소)은 바꾸지 않는다 - 지우고 다시 붙인다.
 * 평문 http 허용을 끄는 것은 늘 된다(그 뒤 http 주소면 가져오지 않고 이유를 남긴다). 켜는 권한은 부르는 쪽(API)이 본다.
 */
export function updateTracker(app: App, id: string, version: number, patch: Record<string, unknown>, actor: string): Tracker {
  ensureTracker(app);
  return tx(app.db, () => {
    const cur = getTracker(app, id);
    if (cur.version !== version) throw new OrbitError("CONFLICT", "다른 곳에서 먼저 고쳤어요 - 새로 읽고 다시 하세요", { version: cur.version });
    const unknownField = Object.keys(patch).findIndex(k => !["version", "tokenEnv", "emailEnv", "intervalMin", "allowPlainHttp", "exportNew"].includes(k));
    if (unknownField !== -1) throw new OrbitError("BAD_INPUT", `${unknownField + 1}번째 칸은 트래커 설정에서 바꿀 수 없어요 - 토큰 값은 시크릿 저장소에 넣어 주세요`);
    if (cur.auth === "token" && (patch.tokenEnv !== undefined || patch.emailEnv !== undefined)) throw new OrbitError("BAD_INPUT", "토큰 입력 트래커의 인증은 비밀 바꾸기·지우기로 관리하세요");
    if (patch.tokenEnv !== undefined && cur.kind === "github" && !absent(patch.tokenEnv)) throw new OrbitError("BAD_INPUT", "GitHub 은 gh 자체 로그인을 써요 - 토큰 이름을 적지 않아요");
    const tokenEnv = patch.tokenEnv === undefined ? cur.tokenEnv : tokenEnvOf(patch.tokenEnv);
    if (patch.emailEnv !== undefined && cur.kind !== "jira") throw new OrbitError("BAD_INPUT", "이메일 환경변수 이름은 Jira 에만 둬요");
    const emailEnv = patch.emailEnv === undefined ? cur.emailEnv : tokenEnvOf(patch.emailEnv);
    if (cur.kind === "jira" && cur.auth === "env" && (emailEnv === null || tokenEnv === null || emailEnv === tokenEnv)) throw new OrbitError("BAD_INPUT", "Jira 이메일·토큰 환경변수 이름 두 개가 필요해요");
    const intervalMin = patch.intervalMin === undefined ? cur.intervalMin : intIn(patch.intervalMin, "가져오기 간격(분)", 5, 1440);
    const plain = patch.allowPlainHttp === undefined ? cur.config.allowPlainHttp === true : plainFlagOf(patch.allowPlainHttp);
    if (plain && cur.kind !== "gitlab") throw new OrbitError("BAD_INPUT", "GitHub 은 gh 를 써요 - 평문 http 허용은 GitLab 주소에만 둬요");
    if (patch.exportNew !== undefined && typeof patch.exportNew !== "boolean") throw new OrbitError("BAD_INPUT", "exportNew 는 true·false 로 적어요");
    const exportNew = patch.exportNew === undefined ? cur.exportNew : patch.exportNew === true;
    if (exportNew && cur.kind === "jira" && cur.config.projectKey === undefined) throw new OrbitError("BAD_INPUT", "JQL 로 연결한 Jira 는 어느 프로젝트에 만들지 몰라 켤 수 없어요 - 프로젝트 키로 연결해 주세요");
    const { allowPlainHttp: _old, ...rest } = cur.config;
    const config = { ...rest, ...(plain ? { allowPlainHttp: true } : {}) };
    const n = run(
      app.db,
      "UPDATE trackers SET auth = ?, token_env = ?, email_env = ?, interval_min = ?, config = ?, export_new = ?, updated_at = ?, version = version + 1 WHERE id = ? AND version = ?",
      cur.auth === "token" || cur.kind !== "gitlab" ? cur.auth : tokenEnv === null ? "none" : "env", tokenEnv, emailEnv, intervalMin, JSON.stringify(config), exportNew ? 1 : 0, app.now().toISOString(), id, version,
    );
    if (n !== 1) throw new OrbitError("CONFLICT", "다른 곳에서 먼저 고쳤어요");
    // 끄면 아직 보내지 않은 것은 보내지 않는다(Codex r1).
    if (cur.exportNew && !exportNew) run(app.db, "UPDATE tracker_exports SET status = 'failed', reason = ?, at = ? WHERE tracker_id = ? AND status = 'pending'", OFF_REASON, app.now().toISOString(), id);
    audit(app, actor, "tracker.update", id, { tokenEnv, ...(emailEnv === null ? {} : { emailEnv }), intervalMin, ...(plain ? { plainHttp: true } : {}), ...(exportNew !== cur.exportNew ? { exportNew } : {}) });
    app.bus.emit("tracker", { id, projectId: cur.projectId });
    return getTracker(app, id);
  });
}

/** 트래커를 뗀다. 가져온 일감은 지우지 않는다(실행 기록이 걸려 있다) - 사본은 그 자리에서 멈춘다. */
export function removeTracker(app: App, id: string, actor: string): Promise<{ ok: true; warning?: string }> {
  ensureTracker(app);
  if (getTracker(app, id).auth === "token") return withTrackerSecrets(app, id, async () => {
    getTracker(app, id);
    let remaining = false;
    for (const field of ["token", "email"] as const) {
      try { await app.vault.delete(secretRef(id, field)); }
      catch { remaining = true; audit(app, actor, "tracker.secret.remaining", id, { field, message: "시크릿 저장소 항목 남음" }); }
    }
    removeTrackerRows(app, id, actor);
    return { ok: true, ...(remaining ? { warning: "트래커는 뗐지만 시크릿 저장소 항목이 남았어요 - 시크릿 저장소를 복구한 뒤 정리가 필요해요" } : {}) };
  });
  removeTrackerRows(app, id, actor);
  return Promise.resolve({ ok: true });
}

function removeTrackerRows(app: App, id: string, actor: string): void {
  tx(app.db, () => {
    const cur = getTracker(app, id);
    run(app.db, "DELETE FROM tracker_items WHERE tracker_id = ?", id);
    run(app.db, "DELETE FROM tracker_probes WHERE tracker_id = ?", id);
    // 내보낸 기록은 남긴다(일감에 바깥 키·주소가 보이게) - 아직 안 보낸 것만 못 보냄으로(ORB-236).
    run(app.db, "UPDATE tracker_exports SET status = 'failed', reason = '보내기 전에 트래커를 떼어 냈어요' WHERE tracker_id = ? AND status = 'pending'", id);
    run(app.db, "DELETE FROM host_change_heads WHERE change_id IN (SELECT id FROM host_changes WHERE tracker_id = ?)", id);
    run(app.db, "DELETE FROM host_changes WHERE tracker_id = ?", id);
    run(app.db, "DELETE FROM trackers WHERE id = ?", id);
    audit(app, actor, "tracker.remove", id, { projectId: cur.projectId, sourceKey: cur.sourceKey });
    app.bus.emit("tracker", { id, projectId: cur.projectId });
  });
}

// ── GitLab 기능 확인(ORB-16) ─────────────────────────────

/** GitHub 연결 확인 결과(ORB-269) - 원인별 해요체 한 줄 + 다음 길(cause), 마지막 결과는 줄에 남는다. 값·토큰은 담지 않는다. */
export type GithubProbeCause = "ok" | "token-rejected" | "not-found" | "no-secret" | "env-empty" | "vault" | "gh-missing" | "gh-failed" | "network" | "refused";
export type GithubProbe = { at: string; ok: boolean; cause: GithubProbeCause; message: string; readOnly: true };

type ProbeReply = { ok: true } | { ok: false; status?: number | string; code?: string };
/** 순수 함수 - 인증 읽기 결과와 GitHub 응답(REST 상태 코드 또는 gh 결과 코드)으로 문장을 고른다. 서버가 준 글은 쓰지 않는다. */
export function githubProbeOf(repo: string, auth: Tracker["auth"], tok: { ok: true } | { ok: false; code?: string; message: string }, r: ProbeReply | null, at: string): GithubProbe {
  const out = (ok: boolean, cause: GithubProbeCause, message: string): GithubProbe => ({ at, ok, cause, message, readOnly: true });
  if (!tok.ok) {
    if (tok.code === "NO_SECRET") return out(false, "no-secret", "시크릿 저장소에 토큰이 없어요 - 「넣기」로 GitHub 토큰을 먼저 넣어 주세요");
    if (tok.code === "ENV_EMPTY") return out(false, "env-empty", "토큰 환경변수가 비어 있어요 - 'orbit up' 을 띄운 셸에 값을 넣고 다시 띄워 주세요");
    return out(false, "vault", "시크릿 저장소 값을 읽지 못했어요 - 이 PC 의 OS 자격 증명 저장소 상태를 확인해 주세요");
  }
  if (r === null || r.ok) return out(true, "ok", `읽기만 했어요 - GitHub 저장소 ${repo} 에 연결됐어요`);
  const status = typeof r.status === "number" ? r.status : null;
  if (status === 401 || status === 403)
    return out(false, "token-rejected", githubTokenRejected(status));
  if (status === 404)
    return out(false, "not-found", `저장소 ${repo} 를 찾지 못했어요(HTTP 404) - 저장소 이름과 토큰의 저장소 접근 권한을 확인해 주세요`);
  if (status !== null) return out(false, "refused", `GitHub 이 요청을 받지 않았어요(HTTP ${status}) - 잠시 뒤 다시 확인해 주세요`);
  if (auth === "gh") {
    if (r.code === "NO_GH") return out(false, "gh-missing", "이 PC 에 gh(GitHub CLI)가 없어요 - 설치하고 터미널에서 gh auth login 으로 로그인해 주세요");
    if (r.code !== undefined) return out(false, "gh-failed", `gh 로 저장소 ${repo} 를 읽지 못했어요 - 터미널에서 gh auth status 로 로그인과 저장소 접근을 확인해 주세요`);
  }
  return out(false, "network", "GitHub 에 닿지 못했어요 - 이 PC 의 네트워크를 확인해 주세요");
}

export async function probeGithubTracker(app: App, id: string, actor: string): Promise<GithubProbe> {
  assertActive(app);
  const t = getTracker(app, id);
  if (t.kind !== "github") throw new OrbitError("BAD_INPUT", "GitHub 트래커만 확인할 수 있어요");
  const tok = await readTrackerAuth(app, t);
  const r: ProbeReply | null = !tok.ok ? null : await runForApp(app, () => t.auth === "token" ? githubRequest(`repos/${t.config.repo}`, tok.token as string) : listOpenIssues(app.env, t.config.repo as string));
  const clean = githubProbeOf(String(t.config.repo), t.auth, tok.ok ? { ok: true } : tok, r, app.now().toISOString());
  tx(app.db, () => {
    getTracker(app, id); // 그사이 떼어졌으면 남기지 않는다
    run(app.db, "INSERT INTO tracker_probes (tracker_id, at, result) VALUES (?, ?, ?) ON CONFLICT(tracker_id) DO UPDATE SET at = excluded.at, result = excluded.result", id, clean.at, JSON.stringify(clean));
    audit(app, actor, "tracker.probe", id, { kind: "github", ok: clean.ok, cause: clean.cause });
  });
  app.bus.emit("tracker", { id, projectId: t.projectId });
  return clean;
}

/**
 * 버전·API 판·기능별 사용 가능 여부를 읽기 요청으로만 확인하고 마지막 결과로 남긴다(사람이 누를 때만 - 틱에서 부르지 않는다).
 * GitHub 트래커는 gh CLI 가 맡아 대상이 아니다. 토큰 환경변수가 비면 묻지 않는다. 결과의 글은 고정 문장·상태 코드·다듬은 버전뿐이고,
 * 서버가 준 버전 글자까지 모든 글을 비밀 가리기에 통과시킨다(서버가 토큰을 되돌려 줘도 DB·감사·화면에 남지 않게).
 */
export async function probeTracker(app: App, id: string, actor: string): Promise<GitLabProbe> {
  assertActive(app);
  const t = getTracker(app, id);
  if (t.kind !== "gitlab") throw new OrbitError("BAD_INPUT", "기능 확인은 GitLab 트래커만 해요 - GitHub 은 gh CLI 가 맡아요");
  const tok = await readTrackerAuth(app, t);
  if (!tok.ok) throw new OrbitError("UNAVAILABLE", tok.message);
  const p = await runForApp(app, () => probeGitLab({ baseUrl: t.config.baseUrl as string, projectPath: t.config.projectPath as string, token: tok.token, allowPlainHttp: t.config.allowPlainHttp === true, now: app.now }));
  const mask = maskOf(app, tok.values);
  const clean: GitLabProbe = {
    ...p,
    serverVersion: p.serverVersion === null ? null : mask(p.serverVersion),
    project: { ...p.project, reason: mask(p.project.reason) },
    caps: Object.fromEntries(Object.entries(p.caps).map(([k, c]) => [k, { ...c, reason: mask(c.reason) }])) as GitLabProbe["caps"],
    notes: p.notes.map(mask),
  };
  tx(app.db, () => {
    getTracker(app, id); // 그 사이 떼였으면 남기지 않는다
    run(app.db, "INSERT INTO tracker_probes (tracker_id, at, result) VALUES (?, ?, ?) ON CONFLICT(tracker_id) DO UPDATE SET at = excluded.at, result = excluded.result", id, clean.at, JSON.stringify(clean));
    audit(app, actor, "tracker.probe", id, { apiVersion: clean.apiVersion, serverVersion: clean.serverVersion, gitRangeOnly: clean.gitRangeOnly, caps: Object.fromEntries(Object.entries(clean.caps).map(([k, c]) => [k, c.state])) });
    app.bus.emit("tracker", { id, projectId: t.projectId });
  });
  return clean;
}

/** Jira 확인도 사람이 누를 때만. 계정 응답은 저장하지 않고 인증 여부·가린 서버 판만 남긴다. */
export async function probeJiraTracker(app: App, id: string, actor: string): Promise<JiraProbe> {
  assertActive(app);
  const t = getTracker(app, id);
  if (t.kind !== "jira") throw new OrbitError("BAD_INPUT", "Jira 트래커만 확인할 수 있어요");
  const auth = await readTrackerAuth(app, t);
  const p: JiraProbe = auth.ok
    ? await runForApp(app, () => probeJira({ baseUrl: t.config.baseUrl as string, auth: auth.auth!, now: app.now, ...(t.config.projectKey === undefined ? {} : { projectKey: t.config.projectKey }) }))
    : { at: app.now().toISOString(), ok: false, code: "NO_AUTH", message: auth.message, serverVersion: null, readOnly: true };
  // 요청을 기다리는 사이 금고 값이 바뀌어도, 이 응답이 본 옛 인증으로 가린다.
  const mask = outputMasker(auth.values);
  const clean = { ...p, message: mask(flatten(p.message)).slice(0, 500), serverVersion: p.serverVersion === null ? null : cleanTitle(mask(flatten(p.serverVersion))) };
  tx(app.db, () => {
    getTracker(app, id);
    run(app.db, "INSERT INTO tracker_probes (tracker_id, at, result) VALUES (?, ?, ?) ON CONFLICT(tracker_id) DO UPDATE SET at = excluded.at, result = excluded.result", id, clean.at, JSON.stringify(clean));
    audit(app, actor, "tracker.probe", id, { kind: "jira", ok: clean.ok, code: clean.code, readOnly: true });
    app.bus.emit("tracker", { id, projectId: t.projectId });
  });
  return clean;
}

export type TrackerAuthSnapshot = { values: string[] } & (
  | { ok: true; token: string | null; auth: JiraAuth | null }
  | { ok: false; message: string; code?: "NO_SECRET" | "ENV_EMPTY" | "VAULT_READ" }
);

/** 작업마다 한 번 읽고 요청·응답 가림에 함께 쓴다. 다른 App 이 금고를 바꿔도 다시 읽지 않는다. */
export async function readTrackerAuth(app: App, t: Tracker): Promise<TrackerAuthSnapshot> {
  const values = [...secretValues(app.env)];
  try {
    const email = t.kind !== "jira" ? null : t.auth === "token" ? await storedSecret(app, t.id, "email") : t.emailEnv === null ? null : readSecret(t.emailEnv, app.env);
    if (email !== null) values.push(email, encodeURIComponent(email));
    const token = t.auth === "token" ? await storedSecret(app, t.id, "token") : t.tokenEnv === null ? null : readSecret(t.tokenEnv, app.env);
    if (token !== null) values.push(token, encodeURIComponent(token));
    if (t.kind === "jira") {
      // 금고 방식에는 환경변수가 없다 - 사람이 셸을 고치러 가지 않게, 넣는 곳을 그대로 알려 준다(ORB-122).
      const vault = t.auth === "token";
      const missing = (what: string, field: "email" | "token"): string => vault
        ? `시크릿 저장소에 Jira ${what}이 없어요. 트래커 화면의 비밀 칸에 넣어 주세요. 터미널에서는 orbit tracker secret set ${t.id} --field ${field} 로 넣어요`
        : `Jira ${what} 환경변수가 비어 있어요 - 데몬을 띄운 셸에 넣어 주세요`;
      if (email === null) return { ok: false, values, message: missing("이메일", "email") };
      if (token === null) return { ok: false, values, message: missing("API 토큰", "token") };
      values.push(Buffer.from(`${email}:${token}`).toString("base64"));
      if (email.length > 320 || !/^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/.test(email) || token.length < 4 || token.length > 16_384 || /\s/.test(token))
        return { ok: false, values, message: vault ? "시크릿 저장소에 든 Jira 이메일·API 토큰 값의 형식을 확인하세요 - 트래커 화면에서 다시 넣어 주세요" : "Jira 이메일·API 토큰 환경변수 값의 형식을 확인하세요" };
      return { ok: true, values, token, auth: { email, token } };
    }
    if (t.auth === "token" && token === null) return { ok: false, values, code: "NO_SECRET", message: "시크릿 저장소에 토큰이 없어요 - 비밀 값을 먼저 넣어 주세요" };
    if (t.tokenEnv !== null && token === null) return { ok: false, values, code: "ENV_EMPTY", message: `토큰 환경변수 ${t.tokenEnv}${josa(t.tokenEnv, "이", "가")} 비어 있어요 - 데몬을 띄운 셸에 넣어 주세요` }; // GUARD:orb317-env-josa
    return { ok: true, values, token, auth: null };
  } catch {
    return { ok: false, values, code: "VAULT_READ", message: "시크릿 저장소 값을 읽지 못했어요 - OS 자격 증명 저장소 상태를 확인하세요" };
  }
}

// ── 가져오기 ───────────────────────────────────────────

const running = new Set<string>();

/** 한 줄로 다듬기 - 줄바꿈·제어·숨는 글자·짝 없는 대리 문자를 빼고 겹친 공백을 하나로. */
const flatten = (x: string): string =>
  x.replace(/[\t\n\r\u000b\u000c\u2028\u2029]+/g, " ").replace(CONTROL, "").replace(INVISIBLE, "").replace(LONE_SURROGATE, "").replace(/ {2,}/g, " ");

/**
 * 저장·알림에 남길 문장: 바깥 도구가 낸 제어·숨은 문자(색 코드 등)를 빼 한 줄로 다듬은 글자에 **한 번** 비밀 값·토큰 모양을 가린다 -
 * 다듬기 전에 가리면 숨는 글자(U+200B 등)로 쪼갠 비밀이 빠져나가거나 앞부분만 가려져 뒷부분이 남는다(Codex ORB-5 r3·r5).
 * 비밀 값은 그 변형(JSON 이스케이프 등)까지 같은 다듬기를 거친 꼴로 준비한다 - 줄바꿈·겹친 공백이 든 비밀이 이스케이프로 새도 맞게(r4).
 */
export const maskOf = (app: App, extra: (string | null)[] = []): ((x: string) => string) => {
  const raw = [...secretValues(app.env), ...extra.filter((v): v is string => v !== null && v.length >= 4)];
  const values = [...new Set([...raw, ...raw.flatMap(variantsOf).map(flatten)])].filter((v) => v.length >= 4);
  const mask = outputMasker(values);
  return (x: string) => mask(maskOrbitAuth(app, flatten(x))).trim();
};

const emptyResult = (trackerId: string, at: string, status: SyncStatus, message: string): SyncResult => ({
  trackerId, status, at, created: 0, updated: 0, closed: 0, reopened: 0, unchanged: 0, skipped: 0, truncated: false, message,
});

type Fetched = { outcome: FetchOutcome; token: string | null; notes: string[]; checked: number[] };

const GITLAB_V3 = "GITLAB_V3";
const GITLAB_V3_MESSAGE =
  "마지막 기능 확인에서 이 GitLab 은 API v3 판이었어요. 이 Orbit 의 이슈 가져오기는 v4 경로만 불러서 서버에 묻지 않았어요. 검사와 카드, 머지 게이트는 git 범위 경로로 그대로 써요. 서버를 올렸으면 '기능 확인'을 다시 눌러 주세요";

async function fetchOf(app: App, t: Tracker, cursor: string | null, tok: TrackerAuthSnapshot): Promise<Fetched> {
  // 인증을 읽지 못했어도 이미 확인한 v3 서버에는 기존 안내를 유지한다.
  if (t.kind === "gitlab" && t.lastProbe?.apiVersion === "v3")
    return { outcome: { ok: false, status: "unavailable", code: GITLAB_V3, message: GITLAB_V3_MESSAGE }, token: null, notes: [], checked: [] };
  if (!tok.ok) return { outcome: { ok: false, status: "failed", code: t.kind === "jira" ? "NO_AUTH" : "NO_TOKEN", message: tok.message }, token: null, notes: [], checked: [] };
  if (t.kind === "jira") {
    const outcome = await fetchJiraIssues({ baseUrl: t.config.baseUrl as string, jql: t.config.jql ?? `project = "${t.config.projectKey}" ORDER BY key ASC`, auth: tok.auth!, ...(t.config.projectKey === undefined ? {} : { projectKey: t.config.projectKey }) });
    if (outcome.ok) {
      const values = tok.values;
      const mask = outputMasker([...values, ...values.flatMap(variantsOf).map(bodyText), ...values.flatMap(variantsOf).map(flatten)]);
      if (outcome.issues.some((i) => [i.key ?? "", i.url ?? "", i.updatedAt ?? ""].some((v) => mask(v) !== v)))
        return { outcome: { ok: false, status: "failed", code: "SECRET_FIELD", message: "Jira 식별 칸에 인증 값이 포함돼 이슈를 그대로 둬요" }, token: tok.token, notes: [], checked: [] };
      outcome.issues = outcome.issues.map((i) => ({ ...i, title: mask(flatten(i.title)), body: mask(bodyText(i.body)), labels: i.labels.map((l) => mask(flatten(l))), assignee: i.assignee == null ? null : mask(flatten(i.assignee)) }));
    }
    return { outcome, token: tok.token, notes: [], checked: [] };
  }
  if (t.kind === "github") {
    const repo = t.config.repo as string;
    const outcome = t.auth === "token" ? await githubList(repo, tok.token as string) : await listOpenIssues(app.env, repo);
    const notes: string[] = [];
    const checked: number[] = [];
    if (!outcome.ok) return { outcome, token: tok.token, notes, checked };
    // 목록(열린 것)에서 사라진 이슈는 닫혔거나 목록 상한 밖이다 - 하나씩 열어 닫힘이 확인된 것만 닫힘으로 적는다.
    // 마지막으로 소식을 들은 때(목록에서 본 때·열어 본 때 중 늦은 것)가 오래된 것부터 - 열어 볼 수 없는 이슈가 늘 앞자리를 차지하지 않게.
    const seen = new Set(outcome.issues.map((i) => i.number));
    const missing = all<{ number: number }>(
      app.db,
      "SELECT number FROM tracker_items WHERE tracker_id = ? AND external_state = 'open' ORDER BY MAX(COALESCE(checked_at, ''), synced_at), number",
      t.id,
    ).filter((r) => !seen.has(Number(r.number)));
    let unknown = 0;
    for (const m of missing.slice(0, VIEW_LIMIT)) {
      checked.push(Number(m.number));
      const v = t.auth === "token" ? await githubView(repo, Number(m.number), tok.token as string) : await viewIssue(app.env, repo, Number(m.number));
      if (v.ok) outcome.issues.push(v.issue);
      else unknown++;
    }
    if (unknown > 0) notes.push(`상태를 확인하지 못한 이슈 ${unknown}개(그대로 둠)`);
    if (missing.length > VIEW_LIMIT) notes.push(`목록에서 사라진 이슈 ${missing.length - VIEW_LIMIT}개는 다음에 확인`);
    return { outcome, token: tok.token, notes, checked };
  }
  // 지난번이 끝까지 읽었으면 cursor 보다 조금 앞에서(겹침) - 늦게 저장된 이슈를 놓치지 않게. 상한에 닿아 멈췄으면 멈춘 경계에서 겹침 없이 잇는다.
  const outcome = await fetchIssues({
    baseUrl: t.config.baseUrl as string,
    projectPath: t.config.projectPath as string,
    token: tok.token,
    cursor,
    overlapMs: t.lastResult?.status === "ok" && t.lastResult.truncated ? 0 : OVERLAP_MS,
    allowPlainHttp: t.config.allowPlainHttp === true,
  });
  if (outcome.ok && outcome.note !== undefined) return { outcome, token: tok.token, notes: [outcome.note], checked: [] };
  return { outcome, token: tok.token, notes: [], checked: [] };
}

type Counts = Pick<SyncResult, "created" | "updated" | "closed" | "reopened" | "unchanged">;

/** 이슈 하나를 일감 사본에 맞춘다(덩어리 안에서 부른다). 닫힌 이슈는 새로 가져오지 않는다. */
function applyIssue(app: App, t: Tracker, i: ExtIssue, actor: string, at: string, c: Counts): void {
  // Orbit 이 이 트래커에 만든 이슈(ORB-236)는 이미 Orbit 일감이 있다 - 다시 들여오면 같은 일이 둘이 된다.
  if (isExported(app, t, i.number, i.body)) { c.unchanged++; return; } // GUARD:orb236-no-reimport
  const ref = `${t.sourceKey}#${i.key ?? i.number}`;
  const title = cleanTitle(i.title);
  const body = cleanBody(i.body);
  const url = safeUrl(i.url);
  const updatedAt = isoOf(i.updatedAt);
  const w = t.kind === "jira"
    ? one<{ id: string; title: string; body: string; status: string }>(app.db, "SELECT w.id, w.title, w.body, w.status FROM work_items w JOIN tracker_items i ON i.work_item_id = w.id WHERE i.tracker_id = ? AND i.number = ?", t.id, i.number)
      ?? one<{ id: string; title: string; body: string; status: string }>(app.db, "SELECT id, title, body, status FROM work_items WHERE project_id = ? AND source = ? AND external_ref = ?", t.projectId, t.kind, ref)
    : one<{ id: string; title: string; body: string; status: string }>(app.db, "SELECT id, title, body, status FROM work_items WHERE project_id = ? AND source = ? AND external_ref = ?", t.projectId, t.kind, ref);
  const link = (workId: string, closedAt: string | null): void => {
    run(
      app.db,
      `INSERT INTO tracker_items (work_item_id, tracker_id, number, url, external_state, external_updated_at, synced_at, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(work_item_id) DO UPDATE SET tracker_id = excluded.tracker_id, number = excluded.number, url = excluded.url, external_state = excluded.external_state,
         external_updated_at = excluded.external_updated_at, synced_at = excluded.synced_at, closed_at = excluded.closed_at`,
      workId, t.id, i.number, url, i.state, updatedAt, at, closedAt,
    );
    if (t.kind === "jira") {
      run(app.db, "UPDATE tracker_items SET external_key = ?, external_assignee = ? WHERE work_item_id = ?", i.key ?? null, i.assignee === null || i.assignee === undefined ? null : cleanTitle(i.assignee), workId);
      run(app.db, "UPDATE work_items SET external_ref = ? WHERE id = ?", ref, workId);
    }
  };
  if (w === undefined) {
    if (i.state === "closed") return;
    const id = newId("work", app.now());
    run(
      app.db,
      `INSERT INTO work_items (id, project_id, title, body, kind, priority, status, source, external_ref, labels, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'task', 'P3', 'todo', ?, ?, ?, ?, ?, ?)`,
      id, t.projectId, title, body, t.kind, ref, JSON.stringify(cleanLabels(i.labels)), `tracker:${t.kind}:${t.display}`, at, at,
    );
    link(id, null);
    audit(app, actor, "tracker.import", id, { trackerId: t.id, externalRef: ref });
    app.bus.emit("work", { id, projectId: t.projectId });
    c.created++;
    return;
  }
  let changed = false;
  if (w.title !== title || w.body !== body) {
    // 트래커가 원본이다 - 사본을 덮어쓰고 version 을 올린다(그 사이 낸 착수 카드는 낡음이 된다).
    run(app.db, "UPDATE work_items SET title = ?, body = ?, updated_at = ?, version = version + 1 WHERE id = ?", title, body, at, w.id);
    audit(app, actor, "tracker.update", w.id, { trackerId: t.id, externalRef: ref, fields: [...(w.title !== title ? ["title"] : []), ...(w.body !== body ? ["body"] : [])] });
    c.updated++;
    changed = true;
  }
  const prev = one<{ external_state: string; closed_at: string | null }>(app.db, "SELECT external_state, closed_at FROM tracker_items WHERE work_item_id = ?", w.id);
  const wasClosed = prev?.external_state === "closed";
  link(w.id, i.state === "closed" ? (wasClosed ? (prev?.closed_at ?? at) : at) : null);
  if (!wasClosed && i.state === "closed") {
    const active = w.status !== "done" && w.status !== "cancelled";
    notify(app, {
      projectId: t.projectId,
      kind: "tracker.closed",
      severity: active ? "warn" : "info",
      title: clip(`트래커에서 닫힘: ${title}`, 200),
      body: `${ref} 가 트래커에서 닫혔어요. Orbit 상태는 그대로예요 - 필요하면 사람이 바꾸세요.`,
      ref: `#/work/${w.id}`,
      dedupeKey: `tracker:closed:${w.id}:${updatedAt ?? at}`,
    });
    audit(app, actor, "tracker.closed", w.id, { trackerId: t.id, externalRef: ref });
    c.closed++;
    changed = true;
  } else if (wasClosed && i.state === "open") {
    audit(app, actor, "tracker.reopened", w.id, { trackerId: t.id, externalRef: ref });
    c.reopened++;
    changed = true;
  }
  if (changed) app.bus.emit("work", { id: w.id, projectId: t.projectId });
  else c.unchanged++;
}

function summary(r: SyncResult): string {
  const parts = [`새 ${r.created}`, `바뀜 ${r.updated}`, `닫힘 ${r.closed}`];
  if (r.reopened > 0) parts.push(`다시 열림 ${r.reopened}`);
  if (r.skipped > 0) parts.push(`모양이 틀려 건너뜀 ${r.skipped}`);
  return parts.join(" · ");
}

/**
 * 지금 가져온다. 바깥을 먼저 읽고(네트워크·gh - 덩어리 밖), 쓰기는 한 덩어리로. 실패해도 일감은 지우지 않고 알림(warn, 하루 한 번)만 남긴다.
 * 같은 트래커를 이 프로세스에서 겹쳐 돌리지 않는다(CONFLICT).
 */
export async function syncTracker(app: App, id: string, actor: string): Promise<SyncResult> {
  // 큐를 기다리기 전에도 진행 중으로 표시한다 - 같은 틱이 느린 트래커 뒤에 다시 줄 서지 않게.
  if (running.has(id)) throw new OrbitError("CONFLICT", "이 트래커는 지금 가져오는 중이에요");
  running.add(id);
  try { return await runForApp(app, () => withTrackerSecrets(app, id, () => syncTrackerWork(app, id, actor))); }
  finally { running.delete(id); }
}

async function syncTrackerWork(app: App, id: string, actor: string): Promise<SyncResult> {
  ensureTracker(app);
  const t = getTracker(app, id);
  try {
    const at = app.now().toISOString();
    const cursor = s(one<{ cursor: string | null }>(app.db, "SELECT cursor FROM trackers WHERE id = ?", id)?.cursor);
    let got: Fetched;
    const auth = await readTrackerAuth(app, t);
    const values = auth.values;
    const bodyMask = outputMasker([...values, ...values.flatMap(variantsOf).map(bodyText), ...values.flatMap(variantsOf).map(flatten)]);
    const mask = maskOf(app, values);
    try {
      got = await fetchOf(app, t, cursor, auth);
    } catch (e) {
      got = { outcome: { ok: false, status: "failed", code: "ERROR", message: `가져오다 멈췄어요: ${(e as Error).message ?? String(e)}` }, token: null, notes: [], checked: [] };
    }
    /** 실패를 남긴다 - 마지막 시도·결과·경고 알림(하루 한 번). 일감은 건드리지 않는다. 틱은 마지막 시도로부터 간격을 재므로 매 틱 다시 두드리지 않는다. */
    const fail = (status: "unavailable" | "failed", code: string, message: string): SyncResult => {
      const r = { ...emptyResult(id, at, status, mask(message).slice(0, 500)), code };
      tx(app.db, () => {
        if (one(app.db, "SELECT 1 FROM trackers WHERE id = ?", id) === undefined) return; // 그 사이 뗐다
        run(app.db, "UPDATE trackers SET last_attempt_at = ?, last_result = ? WHERE id = ?", at, JSON.stringify(r), id);
        notify(app, {
          projectId: t.projectId,
          kind: "tracker.sync",
          severity: "warn",
          title: clip(`트래커 가져오기 ${status === "unavailable" ? "사용 불가" : "실패"}: ${t.display}`, 200),
          body: `${r.message}\n이슈는 그대로 둬요.`,
          ref: "#/trackers",
          // v3 판이라 못 가져오는 것은 바뀌지 않는 사정이라 그 확인 결과 하나당 한 번만 알린다(하루마다 쌓지 않는다).
          dedupeKey: code === GITLAB_V3 && t.lastProbe !== null ? `tracker:${id}:gitlab-v3:${t.lastProbe.at}` : `tracker:${id}:fail:${at.slice(0, 10)}:${code}`,
        });
        app.bus.emit("tracker", { id, projectId: t.projectId });
      });
      return r;
    };
    const o = got.outcome;
    if (!o.ok) return fail(o.status, o.code, o.message);
    // 서버가 인증을 이슈·URL·라벨에 반사해도 DB 전체·감사·알림에 남기지 않는다.
    o.issues = o.issues.map((i) => ({ ...i, title: cleanTitle(mask(i.title)), body: cleanBody(bodyMask(maskOrbitAuth(app, bodyText(i.body)))), labels: cleanLabels(i.labels.map(mask)), url: i.url === null ? null : mask(i.url), ...(i.assignee == null ? {} : { assignee: cleanTitle(mask(i.assignee)) }) }));
    const c: Counts = { created: 0, updated: 0, closed: 0, reopened: 0, unchanged: 0 };
    const gone = new OrbitError("CONFLICT", "가져오는 사이 트래커가 떨어졌어요");
    try {
      return tx(app.db, () => {
        if (one(app.db, "SELECT 1 FROM trackers WHERE id = ?", id) === undefined) throw gone;
        for (const i of o.issues) applyIssue(app, t, i, actor, at, c);
        for (const n of got.checked) run(app.db, "UPDATE tracker_items SET checked_at = ? WHERE tracker_id = ? AND number = ?", at, id, n);
        const r: SyncResult = { trackerId: id, status: "ok", at, ...c, skipped: o.skipped, truncated: o.truncated, message: "" };
        r.message = mask([summary(r), ...(o.truncated ? ["목록 상한에 닿았어요 - 나머지는 다음에"] : []), ...got.notes].join(" · ")).slice(0, 500);
        run(app.db, "UPDATE trackers SET last_sync_at = ?, last_attempt_at = ?, cursor = ?, last_result = ? WHERE id = ?", at, at, o.cursor ?? cursor, JSON.stringify(r), id);
        audit(app, actor, "tracker.sync", id, { created: c.created, updated: c.updated, closed: c.closed, reopened: c.reopened });
        app.bus.emit("tracker", { id, projectId: t.projectId });
        return r;
      });
    } catch (e) {
      // 그 사이 뗀 것만 그대로 올린다. 그 밖의 저장 중 오류(DB 잠김·제약·바깥 값이 검사에 걸림 등)는 덩어리째 되돌려졌으니 실패로 남기고 알린다
      // - 남기지 않으면 성공도 실패도 아닌 채 틱마다 바깥을 다시 두드리고, 사람은 아무 소식도 못 듣는다.
      if (e === gone) throw e;
      return fail("failed", "STORE", `가져온 이슈를 저장하지 못해서 바꾼 것을 모두 되돌렸어요: ${(e as Error).message ?? String(e)}`);
    }
  } finally {
    running.delete(id);
  }
}

/** 하트비트 한 바퀴: 간격(마지막 시도로부터)이 지난 트래커를 가져온다. 보관한 프로젝트는 건너뛴다. 하나가 실패해도 나머지는 돈다. */
export async function tickTracker(app: App, now: Date): Promise<SyncResult[]> {
  assertActive(app);
  ensureTracker(app);
  const rows = all<{ id: string }>(
    app.db,
    "SELECT t.id FROM trackers t JOIN projects p ON p.id = t.project_id WHERE p.archived = 0 ORDER BY t.last_attempt_at LIMIT 200",
  );
  const out: SyncResult[] = [];
  for (const { id } of rows) {
    if (shuttingDown(app)) break;
    if (running.has(id)) continue;
    // 목록을 읽은 뒤 앞 트래커를 기다리는 사이 다른 바퀴(틱은 시작만 하고 돌아온다)가 이미 가져왔을 수 있다 - 바로 앞에서 다시 읽는다.
    const r = one<{ last_attempt_at: string | null; interval_min: number }>(app.db, "SELECT last_attempt_at, interval_min FROM trackers WHERE id = ?", id);
    if (r === undefined) continue;
    const last = r.last_attempt_at === null ? NaN : Date.parse(r.last_attempt_at);
    if (Number.isFinite(last) && now.getTime() - last < Number(r.interval_min) * 60_000) continue;
    try {
      out.push(await syncTracker(app, id, "system:tracker"));
    } catch {
      /* 그 사이 떨어졌거나 겹쳤다 - 다음 바퀴에 */
    }
  }
  return out;
}

// 하트비트 틱에 끼운다 - 네트워크·gh 를 기다리느라 틱을 붙잡지 않게 시작만 하고 돌아온다(겹침은 running 이 막아요).
registerTickTask("tracker", (app, now) => {
  if (shuttingDown(app)) return;
  void trackBackground(app, "tracker", tickTracker(app, now)).catch(() => {});
});

// ── 일감 쪽 ────────────────────────────────────────────

export type WorkTrackerInfo = {
  source: string;
  externalRef: string | null;
  tracker: { id: string; kind: TrackerKind; display: string } | null;
  externalState: "open" | "closed" | null;
  url: string | null;
  syncedAt: string | null;
  closedAt: string | null;
  externalKey: string | null;
  externalAssignee: string | null;
  /** 외부 이슈에 댓글을 남길 수 있는 상태인가(검토 중·완료 + 연결된 트래커 있음). */
  commentable: boolean;
  /** 이 일감을 트래커에 만든 기록(ORB-236) - 만듦(키·주소) · 못 만듦(이유) · 모름 · 보내는 중. */
  exports: WorkExport[];
};

export function trackerInfoOfWork(app: App, workId: string): WorkTrackerInfo {
  ensureTracker(app);
  const w = getWork(app, idOf(workId, "이슈"));
  const m = one<Record<string, unknown>>(app.db, "SELECT * FROM tracker_items WHERE work_item_id = ?", w.id);
  const tr = m === undefined ? undefined : one<Record<string, unknown>>(app.db, "SELECT * FROM trackers WHERE id = ?", String(m.tracker_id));
  const tracker = tr === undefined ? null : { id: String(tr.id), kind: String(tr.kind) as TrackerKind, display: displayOfSource(String(tr.kind), String(tr.source_key)) };
  return {
    source: w.source,
    externalRef: w.externalRef,
    tracker,
    externalState: m === undefined ? null : (String(m.external_state) as "open" | "closed"),
    url: m === undefined ? null : s(m.url),
    syncedAt: m === undefined ? null : s(m.synced_at),
    closedAt: m === undefined ? null : s(m.closed_at),
    externalKey: m === undefined ? null : s(m.external_key),
    externalAssignee: m === undefined ? null : s(m.external_assignee),
    commentable: tracker !== null && tracker.kind !== "jira" && (w.status === "in_review" || w.status === "done"),
    exports: exportsOfWork(app, w.id),
  };
}

/** 외부 이슈에 댓글 - 사람이 누를 때만(자동 발송 없음). 일감이 검토 중·완료일 때만. 권한은 부르는 쪽이 canApprove 로 본다. */
export async function commentOnWork(app: App, workId: string, body: unknown, actor: string): Promise<{ ok: true; externalRef: string }> {
  assertActive(app);
  ensureTracker(app);
  const w = getWork(app, idOf(workId, "이슈"));
  const note = text(body, "댓글", { max: 4000, multiline: true });
  const m = one<{ tracker_id: string; number: number }>(app.db, "SELECT tracker_id, number FROM tracker_items WHERE work_item_id = ?", w.id);
  if (m === undefined || w.externalRef === null) throw new OrbitError("CONFLICT", "트래커에 연결된 이슈가 아니에요");
  if (w.status !== "in_review" && w.status !== "done") throw new OrbitError("CONFLICT", "검토 중·완료인 이슈만 외부 이슈에 댓글을 남겨요");
  const t = getTracker(app, m.tracker_id);
  if (t.kind === "jira") throw new OrbitError("FORBIDDEN", "Jira 는 읽기만 해요 - 댓글·상태를 보내지 않아요");
  const auth = await readTrackerAuth(app, t);
  if (!auth.ok) throw new OrbitError("UNAVAILABLE", auth.message);
  const token = auth.token;
  let res: { ok: true } | { ok: false; message: string; unavailable?: boolean };
  if (t.kind === "github") {
    res = await runForApp(app, () => t.auth === "token" ? githubComment(t.config.repo as string, Number(m.number), token as string, note) : commentIssue(app.env, t.config.repo as string, Number(m.number), note));
  }
  else {
    res = await runForApp(app, () => postNote({ baseUrl: t.config.baseUrl as string, projectPath: t.config.projectPath as string, token, iid: Number(m.number), body: note, allowPlainHttp: t.config.allowPlainHttp === true }));
  }
  if (!res.ok) throw new OrbitError("UNAVAILABLE", `댓글을 남기지 못했어요: ${maskOf(app, auth.values)(res.message).slice(0, 300)}`);
  audit(app, actor, "tracker.comment", w.id, { trackerId: t.id, externalRef: w.externalRef, chars: note.length });
  app.bus.emit("work", { id: w.id, projectId: w.projectId });
  return { ok: true, externalRef: w.externalRef };
}

registerWorkExporter(queueExport);
registerStartupRecovery("tracker-export", recoverExports);
