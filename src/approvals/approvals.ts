// 승인 카드(git 밖 결정) - 예산 올리기·스킬 켜기·착수 승인·무인 로컬 실행 허용·SLA 예외·공수 확정 같은 결정.
// git 결정 카드(src/runner/decisions.ts, 계약 v0)는 그대로 두고, 같은 규칙을 따로 지킨다:
//   발급 화면 해시(viewHash)에 답이 묶인다 · 접수 ≠ 적용 · 적용 직전에 그 종류의 조건을 다시 확인한다 · 만료가 있다 · 효력은 적용된 답만.
// cardId 는 sha256(kind:subjectKey) 앞 12자 - 같은 대상에 같은 종류의 열린 카드는 하나다(화면이 바뀌면 옛 버전은 superseded).
import { createHash } from "node:crypto";
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, jsonCol, migrate, one, run, tx } from "../core/db.ts";
import { OrbitError, text } from "../core/errors.ts";
import { notify } from "../notify/notify.ts";
import { canApprove, canManageProject, getPerson } from "../org/projects.ts";

export const APPROVAL_STATUSES = ["open", "answered", "applied", "expired", "superseded"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];
export type ApprovalOption = { answer: string; label: string; effect: string };
/**
 * 화면 표시용 값(ORB-519) - viewHash 입력이 아니다(이 값이 바뀌어도 열린 카드가 밀려나지 않는다).
 * issue: 카드 제목 안에서 이슈 제목이 시작하는 자리와 그 글자. 저장 제목과 글자까지 맞을 때만 둔다.
 */
export type ApprovalDisplay = { issue: { start: number; text: string } };
export type Channel = "web" | "cli" | "messenger";

export type Approval = {
  id: string;
  cardId: string;
  version: number;
  kind: string;
  subjectKey: string;
  projectId: string | null;
  title: string;
  body: string;
  options: ApprovalOption[];
  recommend: string | null;
  viewHash: string;
  payload: Record<string, unknown>;
  /** 화면 표시용 값(해시 밖). 없거나 모양이 다르면 null - 화면은 제목 원문을 보인다. */
  display: ApprovalDisplay | null;
  status: ApprovalStatus;
  answer: string | null;
  answeredBy: string | null;
  answeredByName: string | null;
  identityVerified: boolean | null;
  channel: Channel | null;
  answeredAt: string | null;
  appliedAt: string | null;
  applyResult: string | null;
  expiresAt: string | null;
  expiredReason: string | null;
  createdBy: string;
  createdAt: string;
};

/** 종류마다 적용(효과)과 낡음 판정을 등록한다. 적용은 답을 보고 효과를 내거나(승인) 기록만 한다(거절·보류). */
export type ApprovalKind = {
  label: string;
  /**
   * 답할 수 있는 사람. "approve"(기본) = 그 프로젝트의 owner·approver. "manage" = 그 프로젝트 owner(프로젝트가 없으면 전체 owner) -
   * 설정을 바꾸거나 자동 실행을 켜는 카드(무인 로컬 실행·예산 한도)는 카드로 설정 API 의 권한을 우회하지 못하게 manage 로 둔다.
   * 접수할 때와 적용할 때 둘 다 본다(그 사이 역할이 바뀌면 낡음).
   */
  answerBy?: "approve" | "manage";
  /** 이 사람이 이 답을 할 수 없는 이유(없으면 null) - 예: 자기 공수뿐인 카드의 승인. 접수할 때와 적용할 때 둘 다 본다. */
  answerBlock?: (app: App, a: Approval, personId: string, answer: string) => string | null;
  /** 적용 직전에 부른다. 문자열을 돌려주면 그 이유로 만료시키고 적용하지 않는다. */
  staleReason?: (app: App, a: Approval) => string | null;
  /** 조회·만료 정리 때도 낡음을 확인할 종류만 켠다(예: 이미 풀린 멈춤 사건). */
  expireWhenStale?: boolean;
  /** 답에 따른 효과. 효과가 없으면 null 을 돌려준다. 던지면 적용하지 않고 답은 접수 상태로 남는다. */
  apply: (app: App, a: Approval, actor: string) => string | null;
  /**
   * 승인이 아닌 답(거절·보류 …)을 적용할 때 부른다(ORB-263) - 효과는 내지 않고 그 답으로 닫을 것만 닫는다(예: 거절된 스킬 제안).
   * 승인 효력은 여전히 apply 뿐이다. 던지면 적용하지 않고 답은 접수 상태로 남는다.
   */
  applyDecline?: (app: App, a: Approval, actor: string) => string | null;
  /**
   * 적용된 승인의 효과가 아직 살아 있는가 - 카드 밖에서 효과가 풀릴 수 있는 종류만 둔다(예: 스킬은 끄기·새 판으로 은퇴).
   * 결정 기억이 두뇌 맥락에 들어가기 직전에 부른다(D-020: 효력 없는 결정은 다음 작업에 쓰지 않는다). 없으면 살아 있다고 본다.
   */
  effectLive?: (app: App, a: Approval) => boolean;
  /** 결정 기억에 남길 글. 없으면 카드 본문 그대로, 실패하면 본문으로 대신하지 않는다. */
  memoryText?: (a: Approval) => string;
};

const KINDS = new Map<string, ApprovalKind>();

export function registerApprovalKind(kind: string, k: ApprovalKind): void {
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(kind)) throw new Error(`승인 종류 이름 모양이 아니에요: ${kind}`);
  KINDS.set(kind, k);
}
export const approvalKinds = (): string[] => [...KINDS.keys()].sort();
export const kindLabel = (kind: string): string => KINDS.get(kind)?.label ?? kind;
export const hasApprovalMemoryText = (kind: string): boolean => KINDS.get(kind)?.memoryText !== undefined;

/** 수집할 때만 기억용 글을 만든다. 주입 때는 저장된 글을 그대로 사용한다. 실패하면 호출자에게 알린다. */
export function approvalMemoryText(a: Approval, fallback = a.body): string {
  const k = KINDS.get(a.kind);
  return k?.memoryText === undefined ? fallback : k.memoryText(a);
}

/** 적용된 승인의 효과가 아직 살아 있나 - 종류가 판정을 두지 않았으면 true, 판정이 던지면 false(모르면 살아 있다고 치지 않는다). */
export function approvalEffectLive(app: App, a: Approval): boolean {
  const k = KINDS.get(a.kind);
  if (k?.effectLive === undefined) return true;
  try {
    return k.effectLive(app, a);
  } catch {
    return false;
  }
}

export function ensureApprovals(app: App): void {
  migrate(app.db, "approvals", [
    `CREATE TABLE approvals (
       id TEXT PRIMARY KEY, card_id TEXT NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL, subject_key TEXT NOT NULL, project_id TEXT,
       title TEXT NOT NULL, body TEXT NOT NULL, options TEXT NOT NULL, recommend TEXT, view_hash TEXT NOT NULL, payload TEXT NOT NULL DEFAULT '{}',
       status TEXT NOT NULL CHECK (status IN (${APPROVAL_STATUSES.map((s) => `'${s}'`).join(",")})),
       answer TEXT, answered_by TEXT, answered_by_name TEXT, identity_verified INTEGER, channel TEXT, answered_at TEXT,
       applied_at TEXT, apply_result TEXT, expires_at TEXT, expired_reason TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
       UNIQUE (card_id, version));
     CREATE UNIQUE INDEX approvals_one_live ON approvals(card_id) WHERE status IN ('open', 'answered');
     CREATE INDEX approvals_status ON approvals(status, created_at);`,
    // ORB-519: 화면 표시용 값(해시 밖) - 옛 줄은 NULL = 제목 원문
    "ALTER TABLE approvals ADD COLUMN display TEXT",
  ]);
}

const sv = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
/** 제목 안 구간이 글자까지 맞는 표시 값만 - 자리는 0 이상의 정수, 글은 빈 글이 아니어야 한다. 아니면 null(제목 원문). */
function displayFor(title: string, v: unknown): ApprovalDisplay | null {
  const issue = typeof v === "object" && v !== null ? (v as { issue?: unknown }).issue : undefined;
  if (typeof issue !== "object" || issue === null) return null;
  const { start, text: seg } = issue as { start?: unknown; text?: unknown };
  if (typeof start !== "number" || !Number.isInteger(start) || start < 0 || typeof seg !== "string" || seg === "") return null;
  return title.slice(start, start + seg.length) === seg ? { issue: { start, text: seg } } : null;
}
const toApproval = (r: Record<string, unknown>): Approval => ({
  id: String(r.id),
  cardId: String(r.card_id),
  version: Number(r.version),
  kind: String(r.kind),
  subjectKey: String(r.subject_key),
  projectId: sv(r.project_id),
  title: String(r.title),
  body: String(r.body),
  options: jsonCol<ApprovalOption[]>(r.options, []),
  recommend: sv(r.recommend),
  viewHash: String(r.view_hash),
  payload: jsonCol<Record<string, unknown>>(r.payload, {}),
  display: displayFor(String(r.title), jsonCol<unknown>(r.display, null)),
  status: String(r.status) as ApprovalStatus,
  answer: sv(r.answer),
  answeredBy: sv(r.answered_by),
  answeredByName: sv(r.answered_by_name),
  identityVerified: r.identity_verified === null || r.identity_verified === undefined ? null : Number(r.identity_verified) === 1,
  channel: sv(r.channel) as Channel | null,
  answeredAt: sv(r.answered_at),
  appliedAt: sv(r.applied_at),
  applyResult: sv(r.apply_result),
  expiresAt: sv(r.expires_at),
  expiredReason: sv(r.expired_reason),
  createdBy: String(r.created_by),
  createdAt: String(r.created_at),
});

export const cardIdFor = (kind: string, subjectKey: string): string => `apr-${createHash("sha256").update(`${kind}:${subjectKey}`).digest("hex").slice(0, 12)}`;

/** 사람이 보는 화면과 효과 입력(payload)의 지문 - 제목·본문·선택지·추천·대상·payload. 이 해시를 본 사람만 답할 수 있고, payload 가 바뀌면 다른 카드다. */
export function approvalViewHash(v: { kind: string; subjectKey: string; projectId: string | null; title: string; body: string; options: ApprovalOption[]; recommend: string | null; payload: Record<string, unknown> }): string {
  return `sha256:${createHash("sha256").update(JSON.stringify([v.kind, v.subjectKey, v.projectId, v.title, v.body, v.options, v.recommend, v.payload])).digest("hex")}`;
}

export const DEFAULT_OPTIONS: readonly ApprovalOption[] = [
  // ORB-432: 새 카드부터 이 글. 옛 카드는 저장된 글 그대로(확인값도 그대로)이고 화면 card-text 표가 같은 글로 바꿔 보인다.
  { answer: "approve", label: "승인", effect: "적용하면 조건을 다시 확인한 뒤 바로 반영해요." },
  { answer: "reject", label: "거절", effect: "거절로 기록해요. 이 카드의 요청은 실행하지 않아요." },
  { answer: "hold", label: "보류", effect: "보류로만 기록해요. 다시 정하려면 새 카드를 받아 주세요." },
];

export type IssueInput = {
  kind: string;
  subjectKey: string;
  projectId: string | null;
  title: string;
  body: string;
  options?: readonly ApprovalOption[];
  recommend?: string | null;
  payload?: Record<string, unknown>;
  /** 화면 표시용 값 - viewHash 에 넣지 않는다. 다듬은 제목과 구간이 맞지 않으면 저장하지 않는다(ORB-519). */
  display?: ApprovalDisplay | null;
  /** 카드 기한(초). 생략하면 7일, 최대 90일 - 기한 없는 카드는 없다. */
  ttlSec?: number;
  createdBy: string;
  /** 새 카드 알림(approval.new)을 내지 않는다 - 부르는 쪽이 같은 카드를 가리키는 알림을 따로 낼 때만. */
  quiet?: boolean;
};

export const DEFAULT_TTL_SEC = 7 * 24 * 3600;
export const MAX_TTL_SEC = 90 * 24 * 3600;

/**
 * 카드를 낸다. 같은 화면의 열린 카드가 있으면 그대로 돌려준다. 화면이 다르면 옛 버전을 superseded 로 닫고 새 버전을 낸다
 * (옛 화면을 본 답은 받지 않는다). 이미 답이 접수된 카드는 화면이 바뀌어도 바꾸지 않는다 - 적용 때 다시 확인한다.
 */
export function issueApproval(app: App, i: IssueInput): Approval {
  ensureApprovals(app);
  if (!KINDS.has(i.kind)) throw new OrbitError("BAD_INPUT", `모르는 승인 종류: ${i.kind}`);
  const title = text(i.title, "카드 제목", { max: 200 });
  const body = text(i.body, "카드 본문", { max: 8000, multiline: true });
  const subjectKey = text(i.subjectKey, "대상", { max: 200 });
  const options = [...(i.options ?? DEFAULT_OPTIONS)];
  const recommend = i.recommend ?? null;
  const payload = i.payload ?? {};
  const viewHash = approvalViewHash({ kind: i.kind, subjectKey, projectId: i.projectId, title, body, options, recommend, payload });
  const display = displayFor(title, i.display);
  const cardId = cardIdFor(i.kind, subjectKey);
  const ttlSec: unknown = i.ttlSec === undefined ? DEFAULT_TTL_SEC : i.ttlSec;
  if (typeof ttlSec !== "number" || !Number.isFinite(ttlSec) || ttlSec <= 0 || ttlSec > MAX_TTL_SEC) throw new OrbitError("BAD_INPUT", `카드 기한(초)은 0보다 크고 ${MAX_TTL_SEC} 이하여야 해요: ${String(i.ttlSec)}`);
  return tx(app.db, () => {
    const live = one<Record<string, unknown>>(app.db, "SELECT * FROM approvals WHERE card_id = ? AND status IN ('open', 'answered')", cardId);
    if (live !== undefined) {
      const cur = toApproval(live);
      if (cur.viewHash === viewHash || cur.status === "answered") return cur;
      run(app.db, "UPDATE approvals SET status = 'superseded', expired_reason = 'view-changed' WHERE id = ?", cur.id);
    }
    const last = one<{ v: number | null }>(app.db, "SELECT MAX(version) AS v FROM approvals WHERE card_id = ?", cardId);
    const version = Number(last?.v ?? 0) + 1;
    const id = newId("apr", app.now());
    const at = app.now();
    const expiresAt = new Date(at.getTime() + ttlSec * 1000).toISOString();
    run(
      app.db,
      `INSERT INTO approvals (id, card_id, version, kind, subject_key, project_id, title, body, options, recommend, view_hash, payload, display, status, expires_at, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
      id, cardId, version, i.kind, subjectKey, i.projectId, title, body, JSON.stringify(options), recommend, viewHash, JSON.stringify(payload), display === null ? null : JSON.stringify(display), expiresAt, i.createdBy, at.toISOString(),
    );
    audit(app, i.createdBy, "approval.issue", id, { kind: i.kind, cardId, version });
    app.bus.emit("approval", { id, projectId: i.projectId ?? undefined });
    // 새 카드(새 버전 포함)는 알림 하나로 사람에게 간다 - 알림 창구가 메신저로 보내고 보류 버튼을 붙인다. 카드 줄과 같은 덩어리라 되돌려지면 알림도 없다.
    // 본문은 웹에서만 보인다(카드 본문에는 저장소 자료가 섞일 수 있어 메신저로 내보내지 않는다).
    if (i.quiet !== true) {
      notify(app, {
        projectId: i.projectId,
        kind: "approval.new",
        severity: "warn",
        title: `승인 카드: ${title}`.slice(0, 200), // ORB-432: 승인 카드를 '결정 카드'라 부르지 않는다(옛 알림은 화면 noticeText 가 바꿔 보인다)
        body: "승인 카드에서 내용을 보고 정해 주세요.",
        ref: `#/approvals/${id}`,
        dedupeKey: `approval:${id}`,
      });
    }
    return getApproval(app, id);
  });
}

export function getApproval(app: App, id: string): Approval {
  ensureApprovals(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM approvals WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `승인 카드가 없어요: ${id}`);
  const a = toApproval(r);
  expireStale(app, a);
  return a;
}

function expireStale(app: App, a: Approval): boolean {
  const kind = KINDS.get(a.kind);
  if (!kind?.expireWhenStale || !(a.status === "open" || a.status === "answered")) return false;
  const reason = kind.staleReason?.(app, a) ?? null;
  if (reason === null) return false;
  if (run(app.db, "UPDATE approvals SET status = 'expired', expired_reason = ? WHERE id = ? AND status IN ('open', 'answered')", reason.slice(0, 200), a.id) !== 1) return false;
  a.status = "expired";
  a.expiredReason = reason.slice(0, 200);
  audit(app, "system", "approval.expire", a.id, { reason });
  app.bus.emit("approval", { id: a.id, projectId: a.projectId ?? undefined });
  return true;
}

/** limit 없이 부른 목록의 상한(최신 순) - 화면 ui/src/lib/pickup.ts APPROVALS_LIST_LIMIT 이 같은 값이어야 한다(시험이 묶음). */
export const APPROVALS_LIST_DEFAULT_LIMIT = 200;
export function listApprovals(app: App, f: { status?: ApprovalStatus[]; projectId?: string; kind?: string; limit?: number } = {}): Approval[] {
  ensureApprovals(app);
  sweepExpired(app);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (f.status !== undefined && f.status.length > 0) (where.push(`status IN (${f.status.map(() => "?").join(",")})`), args.push(...f.status));
  if (f.projectId !== undefined) (where.push("project_id = ?"), args.push(f.projectId));
  if (f.kind !== undefined) (where.push("kind = ?"), args.push(f.kind));
  const limit = Math.min(Math.max(f.limit ?? APPROVALS_LIST_DEFAULT_LIMIT, 1), 1000);
  return all<Record<string, unknown>>(app.db, `SELECT * FROM approvals ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`, ...args, limit).map(toApproval);
}

/** App.now의 ISO 시각으로 답변 기한을 지났는가(정각 포함). 적용된 답의 효력 기한은 아니다. */
export const approvalDeadlinePassed = (expiresAt: string | null, now: string): boolean => expiresAt !== null && expiresAt <= now;

/** 기한 또는 종류가 명시한 사건의 수명이 끝난 열린·접수 카드를 닫는다. */
export function sweepExpired(app: App): number {
  ensureApprovals(app);
  const now = app.now().toISOString();
  const rows = all<{ id: string; project_id: string | null }>(app.db, "SELECT id, project_id FROM approvals WHERE status IN ('open', 'answered') AND expires_at IS NOT NULL AND expires_at <= ?", now);
  for (const r of rows) {
    run(app.db, "UPDATE approvals SET status = 'expired', expired_reason = 'deadline' WHERE id = ? AND status IN ('open', 'answered')", r.id);
    audit(app, "system", "approval.expire", r.id, { reason: "deadline" });
    app.bus.emit("approval", { id: r.id, projectId: r.project_id ?? undefined });
  }
  let expired = rows.length;
  const kinds = [...KINDS].filter(([, k]) => k.expireWhenStale).map(([kind]) => kind);
  if (kinds.length > 0) {
    for (const r of all<Record<string, unknown>>(app.db, `SELECT * FROM approvals WHERE status IN ('open', 'answered') AND kind IN (${kinds.map(() => "?").join(",")})`, ...kinds)) {
      if (expireStale(app, toApproval(r))) expired++;
    }
  }
  return expired;
}

/**
 * seenViewHash: 사람이 본 화면의 해시 - 웹·터미널(신원 확인됨) 답은 발급 화면과 같아야 한다.
 * 신원 미확인 경로(메신저)는 "보류"만 받고 본 화면 증거를 요구하지 않는다(null) - 대상은 카드 id(=그 버전)로만 묶는다.
 */
export type ReceiveInput = { id: string; answer: string; personId: string; seenViewHash: string | null; channel: Channel; identityVerified: boolean };

/**
 * 답을 접수한다(효력 없음). 조건: 열린 카드 · 기한 안 · 사람이 본 화면 = 발급 화면 · 선택지 안의 답 · 이 사람이 이 프로젝트의 결정을 할 수 있음.
 * 신원이 확인되지 않은 경로(메신저 등)는 "보류"만 받는다 - 승인·거절은 화면 해시가 있는 웹·CLI 에서.
 */
export function receiveApproval(app: App, i: ReceiveInput): Approval {
  ensureApprovals(app);
  sweepExpired(app);
  return tx(app.db, () => {
    const a = getApproval(app, i.id);
    if (a.status !== "open") throw new OrbitError("CONFLICT", a.status === "answered" ? "이미 답이 접수됐어요" : `열린 카드가 아니에요(${a.status})`);
    if (!i.identityVerified && i.answer !== "hold") throw new OrbitError("FORBIDDEN", "신원이 확인되지 않은 경로에서는 보류만 받아요 - 승인·거절은 웹에서");
    if ((i.identityVerified || i.seenViewHash !== null) && a.viewHash !== i.seenViewHash) throw new OrbitError("CONFLICT", "본 화면이 발급 화면과 달라요 - 새로 읽고 답하세요");
    if (!a.options.some((o) => o.answer === i.answer)) throw new OrbitError("BAD_INPUT", `선택지에 없는 답: ${i.answer}`);
    const person = getPerson(app, i.personId);
    if (!canApprove(app, person.id, a.projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 결정을 할 수 있는 사람이 아니에요`);
    if (!mayManage(app, KINDS.get(a.kind), person.id, a.projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 카드에 답할 수 없어요. 설정을 바꾸는 카드라 프로젝트 owner 만 답할 수 있어요. 프로젝트가 없는 카드는 전체 owner 만 답해요`);
    const blocked = KINDS.get(a.kind)?.answerBlock?.(app, a, person.id, i.answer) ?? null;
    if (blocked !== null) throw new OrbitError("FORBIDDEN", `${person.name}: ${blocked}`);
    const n = run(
      app.db,
      "UPDATE approvals SET status = 'answered', answer = ?, answered_by = ?, answered_by_name = ?, identity_verified = ?, channel = ?, answered_at = ? WHERE id = ? AND status = 'open'",
      i.answer, person.id, person.name, i.identityVerified ? 1 : 0, i.channel, app.now().toISOString(), a.id,
    );
    if (n !== 1) throw new OrbitError("CONFLICT", "이미 답이 접수됐어요");
    audit(app, `person:${person.id}`, "approval.receive", a.id, { answer: i.answer, channel: i.channel });
    app.bus.emit("approval", { id: a.id, projectId: a.projectId ?? undefined });
    return getApproval(app, a.id);
  });
}

/**
 * 접수한 답을 적용한다. 그 종류의 낡음 판정을 다시 보고(낡았으면 만료), 승인이면 효과를 낸다. 거절·보류는 효과 없이 적용으로 닫는다.
 * 두 번 불러도 한 번만 적용된다.
 */
export function applyApproval(app: App, id: string, actor: string): Approval {
  ensureApprovals(app);
  sweepExpired(app);
  // 낡음으로 만료시킨 기록은 남기고(덩어리를 되돌리지 않게) 덩어리 밖에서 거절을 던진다.
  const out = tx(app.db, (): { a: Approval; stale: string | null } => {
    const a = getApproval(app, id);
    if (a.status === "applied") return { a, stale: null };
    if (a.status !== "answered") throw new OrbitError("CONFLICT", a.status === "open" ? "아직 답이 접수되지 않았어요" : `적용할 수 없는 상태예요(${a.status})${a.expiredReason === null ? "" : `: ${a.expiredReason}`}`);
    // 잠금을 얻은 뒤 기한을 다시 본다 - 덩어리 밖 sweepExpired 와 잠금 사이에 기한이 지났을 수 있다.
    if (approvalDeadlinePassed(a.expiresAt, app.now().toISOString())) {
      run(app.db, "UPDATE approvals SET status = 'expired', expired_reason = 'deadline' WHERE id = ? AND status = 'answered'", a.id);
      audit(app, actor, "approval.expire", a.id, { reason: "deadline" });
      app.bus.emit("approval", { id: a.id, projectId: a.projectId ?? undefined });
      return { a, stale: "기한이 지났어요" };
    }
    const kind = KINDS.get(a.kind);
    if (kind === undefined) throw new OrbitError("UNAVAILABLE", `이 종류를 적용할 부품이 없어요: ${a.kind}`);
    // 답한 사람의 결정 권한이 그 사이 없어졌으면(구성원에서 빠짐·역할 바뀜·사람 삭제) 그 답은 효력이 없다.
    const stale = answererRevoked(app, a) ?? kind.staleReason?.(app, a) ?? null;
    if (stale !== null) {
      run(app.db, "UPDATE approvals SET status = 'expired', expired_reason = ? WHERE id = ?", stale.slice(0, 200), a.id);
      audit(app, actor, "approval.expire", a.id, { reason: stale });
      app.bus.emit("approval", { id: a.id, projectId: a.projectId ?? undefined });
      return { a, stale };
    }
    const result = a.answer === "approve" ? kind.apply(app, a, actor) : (kind.applyDecline?.(app, a, actor) ?? null);
    run(app.db, "UPDATE approvals SET status = 'applied', applied_at = ?, apply_result = ? WHERE id = ? AND status = 'answered'", app.now().toISOString(), result, a.id);
    audit(app, actor, "approval.apply", a.id, { answer: a.answer, result });
    app.bus.emit("approval", { id: a.id, projectId: a.projectId ?? undefined });
    return { a: getApproval(app, a.id), stale: null };
  });
  // expired: 화면이 이 거절을 버전 충돌(「새로 읽기」)로 보지 않고 그 카드 종류의 다음 길을 붙인다(ORB-317 K-53). projectId·version 은 싣지 않는다.
  if (out.stale !== null) throw new OrbitError("CONFLICT", `적용 직전 확인에 걸려 카드를 만료했어요(효력 없음): ${out.stale}`, { expired: true, kind: out.a.kind });
  return out.a;
}

function answererRevoked(app: App, a: Approval): string | null {
  if (a.answeredBy === null) return "답한 사람이 기록되지 않았어요";
  try {
    if (!canApprove(app, a.answeredBy, a.projectId)) return "답한 사람의 결정 권한이 없어졌어요";
    if (!mayManage(app, KINDS.get(a.kind), a.answeredBy, a.projectId)) return "답한 사람에게 이 설정을 바꿀 권한이 없어요. 프로젝트 owner 만 바꿀 수 있어요";
    return KINDS.get(a.kind)?.answerBlock?.(app, a, a.answeredBy, a.answer ?? "") ?? null;
  } catch {
    return "답한 사람을 찾을 수 없어요";
  }
}

/** 이 종류가 관리자 답을 요구하면 그 사람이 관리자인가(요구하지 않으면 참). 모르는 종류는 적용 단계에서 막힌다. */
function mayManage(app: App, kind: ApprovalKind | undefined, personId: string, projectId: string | null): boolean {
  if (kind?.answerBy !== "manage") return true;
  return projectId === null ? getPerson(app, personId).role === "owner" : canManageProject(app, personId, projectId);
}

/** 이 종류의 카드에 누가 답하나 - 화면이 "답할 수 있는 사람"을 카드에 보이는 데 쓴다(ORB-244). 모르는 종류는 approve(결정 권한). */
export function answerByOf(kind: string): "approve" | "manage" {
  return KINDS.get(kind)?.answerBy === "manage" ? "manage" : "approve";
}

/** 이 사람이 이 카드에 답할 수 있는가 - 화면 버튼을 살릴지 정하는 값일 뿐이고, 권한은 receiveApproval 이 다시 본다. 선택지가 모두 막혀 있으면 거짓. */
export function canAnswerApproval(app: App, personId: string, a: Approval): boolean {
  if (getPerson(app, personId).role === "viewer") return false;
  const kind = KINDS.get(a.kind);
  if (!canApprove(app, personId, a.projectId) || !mayManage(app, kind, personId, a.projectId)) return false;
  return kind?.answerBlock === undefined || a.options.some((o) => kind.answerBlock?.(app, a, personId, o.answer) === null);
}

/** 이 사람에게 막힌 선택지와 이유 - 자기 공수 승인처럼 선택지마다 다를 때 화면이 그 버튼만 막게 한다. 권한은 receiveApproval 이 다시 본다. */
export function blockedAnswers(app: App, personId: string, a: Approval): Record<string, string> {
  const block = KINDS.get(a.kind)?.answerBlock;
  const out: Record<string, string> = {};
  for (const o of a.options) {
    const why = block?.(app, a, personId, o.answer) ?? null;
    if (why !== null) out[o.answer] = why;
  }
  return out;
}

/** 같은 대상의 가장 최근 "적용된 승인"이 있는가(효력은 적용된 답만). */
export function approvedFor(app: App, kind: string, subjectKey: string): Approval | null {
  ensureApprovals(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM approvals WHERE card_id = ? AND status = 'applied' ORDER BY version DESC LIMIT 1", cardIdFor(kind, subjectKey));
  if (r === undefined) return null;
  const a = toApproval(r);
  return a.answer === "approve" ? a : null;
}
