// 되묻기 대화 표(ORB-197) - 대화 하나 = 행 하나. 대화 글·칸 값·초안은 비밀을 가린 뒤 data(JSON) 한 칸에 둔다.
// 질문 수(asked)·예산 1번을 맡은 run(charged_run)·점유(busy)는 서버만 쓰는 칸이다(요청 본문 값을 받지 않는다).
import { randomUUID } from "node:crypto";
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { all, migrate, one, run, tx } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import { pidAlive } from "../org/runs.ts";
import type { Question } from "./format.ts";
import type { Draft, Slots } from "./purposes.ts";

export const MAX_ASK = 20;
export const SUMMARY_EVERY = 5;
/** 대화 하나의 두뇌 턴 총수 상한(ORB-198) - 답(answer) 턴도 센다. 실행 1번으로 세는 대화가 끝없이 이어지지 않게. */
export const MAX_TURNS = 40;
export type ClarifyStatus = "open" | "drafted" | "saved" | "closed";
export type TurnProgress = { receivedAt: string; stage: "accepted" | "prepare" | "model" | "validate" | "fallback-draft" };
export type ChatLine = {
  role: "human" | "assistant";
  text: string;
  question?: Question;
  /** 서버가 대신 낸 질문·초안(두뇌 답을 받지 못함). */
  fallback?: boolean;
  /** 서버가 대신 낸 질문이 묻는 칸 - 사람 답을 서버가 그 칸에 넣는다. */
  slot?: string;
  /** 서버가 칸 값으로 만든 요약(5번마다). */
  summary?: boolean;
  /** 입장(ESTOP·예산)에서 막혔거나 두뇌 답을 버렸다. */
  held?: boolean;
  /** 입장에서 막혔을 때 그 거절 코드(ORB-206) - 대문자·밑줄만, 비밀·경로·모델 글 없음. 옛 줄에는 없다. */
  code?: string;
  runId?: string;
};
/** 대화 줄에 싣는 거절 코드 모양(ORB-206). */
export const HOLD_CODE = /^[A-Z_]{1,64}$/;
/** 읽은 줄 - code 가 모양에 맞지 않으면 버린다(옛 줄·code 없는 줄은 그대로). */
function lineOf(c: ChatLine): ChatLine {
  if (c.code === undefined || (typeof c.code === "string" && HOLD_CODE.test(c.code))) return c;
  const { code: _c, ...rest } = c;
  return rest;
}
export type Session = {
  id: string;
  purpose: "agent" | "work";
  projectId: string | null;
  agentId: string | null;
  workItemId: string | null;
  /** 기존 이슈 정리 전 원문과 시작 시점의 판. SLA·고객사·요청자는 이 모듈에서 쓰지 않는다. */
  refinement: { version: number; title: string; body: string; kind: string; priority: string } | null;
  brain: string;
  status: ClarifyStatus;
  asked: number;
  chargedRun: string | null;
  busy: string | null;
  /** 점유 중에 닫기를 요청받았다(ORB-538) - 점유가 풀리는 대로 닫힌다. 요청한 사람은 내보내지 않는다. */
  closeRequested: boolean;
  turnProgress?: TurnProgress;
  chat: ChatLine[];
  slots: Slots;
  draft: Draft | null;
  /** 두뇌를 부른 턴 수(답·형식 오류 포함, ORB-198). */
  turns: number;
  /** 마지막 턴의 코드 읽기 - read 면 읽기 도구를 줬고, 아니면 reason 이 이유(ORB-198). */
  repo: { read: boolean; reason: string | null } | null;
  /** 에이전트 두뇌 대신 다른 되묻기 두뇌로 하는 대화면 그 안내(ORB-198). */
  brainNote: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};
type Data = { chat: ChatLine[]; slots: Slots; draft: Draft | null; turns?: number; repo?: Session["repo"]; brainNote?: string | null; refinement?: Session["refinement"] };

export function ensureClarify(app: App): void {
  migrate(app.db, "clarify", [
    `CREATE TABLE clarify_sessions (
       id TEXT PRIMARY KEY,
       purpose TEXT NOT NULL CHECK (purpose IN ('agent', 'work')),
       project_id TEXT, agent_id TEXT, work_item_id TEXT,
       brain TEXT NOT NULL,
       status TEXT NOT NULL CHECK (status IN ('open', 'drafted', 'saved', 'closed')),
       asked INTEGER NOT NULL DEFAULT 0 CHECK (asked BETWEEN 0 AND ${MAX_ASK}),
       charged_run TEXT,
       busy TEXT, busy_pid INTEGER,
       data TEXT NOT NULL,
       created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
     CREATE INDEX clarify_sessions_project ON clarify_sessions(purpose, project_id, updated_at);`,
    "ALTER TABLE clarify_sessions ADD COLUMN turn_progress TEXT",
    // ORB-538: 점유 중 닫기 요청 - 요청한 사람(actor). 점유가 풀릴 때 닫고 그 사람으로 clarify.close 를 남긴다.
    "ALTER TABLE clarify_sessions ADD COLUMN close_requested TEXT",
  ]);
}

function toSession(r: Record<string, unknown>): Session {
  const d = JSON.parse(String(r.data)) as Data;
  return {
    id: String(r.id),
    purpose: String(r.purpose) as Session["purpose"],
    projectId: r.project_id === null ? null : String(r.project_id),
    agentId: r.agent_id === null ? null : String(r.agent_id),
    workItemId: r.work_item_id === null ? null : String(r.work_item_id),
    refinement: d.refinement ?? null,
    brain: String(r.brain),
    status: String(r.status) as ClarifyStatus,
    asked: Number(r.asked),
    chargedRun: r.charged_run === null ? null : String(r.charged_run),
    busy: r.busy === null ? null : String(r.busy),
    closeRequested: typeof r.close_requested === "string",
    ...(typeof r.turn_progress === "string" ? { turnProgress: JSON.parse(r.turn_progress) as TurnProgress } : {}),
    chat: d.chat.map(lineOf),
    slots: d.slots,
    draft: d.draft,
    turns: d.turns ?? 0,
    repo: d.repo ?? null,
    brainNote: d.brainNote ?? null,
    createdBy: String(r.created_by),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

/** 대화 하나. 점유한 프로세스가 사라졌으면(데몬이 죽음) 점유를 풀어 다시 이어갈 수 있게 한다. */
export function getSession(app: App, id: string): Session {
  ensureClarify(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM clarify_sessions WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", "대화가 없어요");
  if (r.busy !== null && !pidAlive(r.busy_pid === null ? null : Number(r.busy_pid))) {
    // 본 그 점유만 푼다 - 그사이 새로 잡힌 점유는 건드리지 않는다.
    if (run(app.db, "UPDATE clarify_sessions SET busy = NULL, busy_pid = NULL WHERE id = ? AND busy = ?", id, String(r.busy)) === 1) {
      r.busy = null;
      // 죽은 턴 중에 닫기를 요청받았으면 되찾는 지금 닫는다(ORB-538) - 닫았으면 바뀐 줄을 다시 읽는다.
      if (closeIfRequested(app, id)) return getSession(app, id);
    } else return getSession(app, id);
  }
  // 점유는 풀렸는데 닫기 요청이 남았다 - 푼 직후 프로세스가 멈춘 경우. 읽는 지금 닫는다(Codex r1).
  if (r.busy === null && r.close_requested !== null && r.close_requested !== undefined && (r.status === "open" || r.status === "drafted") && closeIfRequested(app, id)) return getSession(app, id);
  return toSession(r);
}

export function listSessions(app: App, f: { purpose?: string; projectId?: string | null; agentId?: string; workItemId?: string; refinement?: boolean }): Session[] {
  ensureClarify(app);
  const where: string[] = [];
  const args: (string | null)[] = [];
  if (f.purpose !== undefined) (where.push("purpose = ?"), args.push(f.purpose));
  if (f.agentId !== undefined) (where.push("agent_id = ?"), args.push(f.agentId));
  if (f.workItemId !== undefined) (where.push("work_item_id = ?"), args.push(f.workItemId));
  if (f.refinement !== undefined) where.push(`json_extract(data, '$.refinement') IS ${f.refinement ? "NOT " : ""}NULL`);
  if (f.projectId !== undefined) f.projectId === null ? where.push("project_id IS NULL") : (where.push("project_id = ?"), args.push(f.projectId));
  return all<Record<string, unknown>>(app.db, `SELECT * FROM clarify_sessions${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC LIMIT 50`, ...args).map((row) => {
    const session = toSession(row);
    // 죽은 턴의 마지막 단계는 기록으로만 둔다. 점유 복구는 getSession이 한다.
    if (session.turnProgress && session.busy !== null && !pidAlive(row.busy_pid === null ? null : Number(row.busy_pid))) session.busy = null;
    return session;
  });
}

export function createSession(app: App, o: { purpose: Session["purpose"]; projectId: string | null; brain: string; agentId?: string | null; brainNote?: string | null; workItemId?: string; refinement?: Session["refinement"] }, actor: string): Session {
  ensureClarify(app);
  const at = app.now().toISOString();
  const id = newId("clr", app.now());
  const data: Data = { chat: [], slots: o.refinement ? { priority: o.refinement.priority } : {}, draft: null, turns: 0, repo: null, brainNote: o.brainNote ?? null, refinement: o.refinement ?? null };
  tx(app.db, () => {
    // 일감 대화는 에이전트마다 열린 대화 하나(ORB-198) - 같은 덩어리 안에서 보고 넣는다.
    if (o.purpose === "work" && one(app.db, `SELECT 1 FROM clarify_sessions WHERE purpose = 'work' AND ${o.workItemId ? "work_item_id = ?" : "agent_id = ? AND work_item_id IS NULL"} AND status IN ('open', 'drafted')`, o.workItemId ?? o.agentId ?? null) !== undefined) {
      throw new OrbitError("CONFLICT", o.workItemId ? "이 이슈의 정리 대화가 있어요 - 이어 가거나 닫은 뒤 새로 시작하세요" : "이 에이전트와 열린 대화가 있어요 - 이어 가거나 닫은 뒤 새로 시작하세요");
    }
    run(app.db, "INSERT INTO clarify_sessions (id, purpose, project_id, agent_id, work_item_id, brain, status, asked, data, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'open', 0, ?, ?, ?, ?)", id, o.purpose, o.projectId, o.agentId ?? null, o.workItemId ?? null, o.brain, JSON.stringify(data), actor, at, at);
  });
  return getSession(app, id);
}

/**
 * 대화 내용·상태 저장(서버만). charged_run·busy 는 따로 쓴다.
 * owner 가 있으면 그 토큰이 아직 점유 주인일 때만, null 이면 아무도 점유하지 않았을 때만 쓴다(ORB-197 R1). 썼으면 true.
 */
export function saveSession(app: App, s: Pick<Session, "id" | "status" | "asked" | "chat" | "slots" | "draft" | "agentId" | "projectId" | "turns" | "repo" | "brainNote"> & { refinement?: Session["refinement"] }, owner: string | null): boolean {
  const data: Data = { chat: s.chat, slots: s.slots, draft: s.draft, turns: s.turns, repo: s.repo, brainNote: s.brainNote, refinement: s.refinement ?? null };
  const n = run(app.db, `UPDATE clarify_sessions SET status = ?, asked = ?, data = ?, agent_id = ?, updated_at = ? WHERE id = ? AND ${owner === null ? "busy IS NULL" : "busy = ?"}`, s.status, s.asked, JSON.stringify(data), s.agentId, app.now().toISOString(), s.id, ...(owner === null ? [] : [owner]));
  if (n === 1) app.bus.emit("clarify", { id: s.id, projectId: s.projectId ?? undefined });
  return n === 1;
}

/** 점유 - 같은 대화의 턴이 겹치지 않게. 잡으면 이 턴만의 토큰("turn:<uuid>"), 이미 점유됐거나 열린 대화가 아니거나 닫기를 요청받았으면(ORB-538) null. */
export function claim(app: App, id: string, what: string, statuses: readonly ClarifyStatus[], turnProgress?: TurnProgress): string | null {
  const token = `${what}:${randomUUID()}`;
  return run(app.db, `UPDATE clarify_sessions SET busy = ?, busy_pid = ?, turn_progress = COALESCE(?, turn_progress) WHERE id = ? AND busy IS NULL AND close_requested IS NULL AND status IN (${statuses.map(() => "?").join(",")})`, token, process.pid, turnProgress === undefined ? null : JSON.stringify(turnProgress), id, ...statuses) === 1 ? token : null;
}

export function recordTurnStage(app: App, s: Pick<Session, "id" | "projectId">, owner: string, stage: TurnProgress["stage"]): void {
  const changed = run(app.db, "UPDATE clarify_sessions SET turn_progress = json_set(turn_progress, '$.stage', ?) WHERE id = ? AND busy = ?", stage, s.id, owner);
  if (changed === 1) app.bus.emit("clarify", { id: s.id, projectId: s.projectId ?? undefined });
}
/** 점유 풀기 - 내 토큰일 때만. 몇 번 불려도 남의 점유는 지우지 않는다. 점유 중에 닫기를 요청받았으면 푼 뒤 닫는다(ORB-538). */
export function release(app: App, id: string, owner: string): void {
  if (run(app.db, "UPDATE clarify_sessions SET busy = NULL, busy_pid = NULL WHERE id = ? AND busy = ?", id, owner) === 1) closeIfRequested(app, id);
}

/**
 * 점유 중 닫기 요청을 기억한다(ORB-538) - 아직 점유 중이고 열린(open·drafted) 대화일 때만. 적었으면 true.
 * 거짓이면 그 사이 점유가 풀렸거나 이미 저장·닫힘이다 - 부르는 쪽이 지금 상태로 다시 본다.
 */
export function requestClose(app: App, id: string, actor: string): boolean {
  ensureClarify(app);
  return run(app.db, "UPDATE clarify_sessions SET close_requested = ? WHERE id = ? AND busy IS NOT NULL AND status IN ('open', 'drafted')", actor, id) === 1;
}

/**
 * 점유가 풀린 대화에 닫기 요청이 있으면 닫는다(ORB-538) - 점유 없음 · 열린(open·drafted) · 요청 있음일 때만 바꾸고, 바꾼 줄이 1 일 때만 감사 1줄.
 * 그 사이 저장(saved)으로 끝난 차례는 닫지 않는다. 닫았으면 true.
 */
function closeIfRequested(app: App, id: string): boolean {
  const r = one<{ close_requested: string | null; purpose: string; project_id: string | null }>(app.db, "SELECT close_requested, purpose, project_id FROM clarify_sessions WHERE id = ?", id);
  if (r === undefined || r.close_requested === null) return false;
  const actor = String(r.close_requested);
  const closed = tx(app.db, () => {
    if (run(app.db, "UPDATE clarify_sessions SET status = 'closed', updated_at = ? WHERE id = ? AND busy IS NULL AND close_requested IS NOT NULL AND status IN ('open', 'drafted')", app.now().toISOString(), id) !== 1) return false;
    audit(app, actor, "clarify.close", id, { purpose: String(r.purpose), requested: "busy" });
    return true;
  });
  if (closed) app.bus.emit("clarify", { id, projectId: r.project_id ?? undefined });
  return closed;
}

export function chargedRunOf(app: App, id: string): string | null {
  const r = one<{ charged_run: string | null }>(app.db, "SELECT charged_run FROM clarify_sessions WHERE id = ?", id);
  return r?.charged_run ?? null;
}

/**
 * 끝난 턴의 run 이 원장에 "실행 1번"(counts_run=1, 두뇌를 부름)으로 적혔으면 그 run 을 대화의 charged_run 으로 적는다(비어 있을 때만).
 * 원장(cost_events)은 예산 모듈의 표다 - 그 모듈을 import 하지 않고 SQL 로 읽는다(sism 보고서와 같은 방식). 표가 없으면 적지 않는다.
 */
export function noteCharge(app: App, id: string, runId: string): void {
  if (one(app.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cost_events'") === undefined) return;
  const ev = one<{ counts_run: number; status: string }>(app.db, "SELECT counts_run, status FROM cost_events WHERE idempotency_key = ?", `run:${runId}`);
  if (ev === undefined || Number(ev.counts_run) !== 1 || ev.status === "none") return;
  run(app.db, "UPDATE clarify_sessions SET charged_run = ? WHERE id = ? AND charged_run IS NULL", runId, id);
}

/** 저장 연결 - 아무도 점유하지 않았고 아직 저장·닫기 전일 때만. 적었으면 true. */
export function linkAgent(app: App, id: string, agentId: string): boolean {
  return run(app.db, "UPDATE clarify_sessions SET status = 'saved', agent_id = ?, updated_at = ? WHERE id = ? AND busy IS NULL AND status IN ('open', 'drafted')", agentId, app.now().toISOString(), id) === 1;
}

/** 맡기기 연결(ORB-198) - commit 점유의 주인이고 초안이 나온(drafted) 대화일 때만 saved + work_item_id. 적었으면 true. */
export function linkWork(app: App, id: string, owner: string, workItemId: string): boolean {
  return run(app.db, "UPDATE clarify_sessions SET status = 'saved', work_item_id = ?, updated_at = ? WHERE id = ? AND busy = ? AND status = 'drafted'", workItemId, app.now().toISOString(), id, owner) === 1;
}
