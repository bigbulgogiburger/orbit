// 하트비트 표 - wake(깨움 영수증)·routines(정기 점검)·지켜본 브랜치 머리·막힘 횟수·틱 기록.
// wake 하나 = "이 상태 지문 때문에 한 번 일한다". 같은 지문(state_key)은 한 번만 접수된다(멱등).
import { createHash } from "node:crypto";
import { type App, newId } from "../core/app.ts";
import { all, jsonCol, migrate, one, run, tx } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import { ensureRuns } from "../org/runs.ts";
import { ensureOrg } from "../org/schema.ts";

export const WAKE_SOURCES = ["change", "timer", "tracker", "manual", "routine", "retry"] as const;
export const WAKE_STATUSES = ["queued", "claimed", "coalesced", "skipped", "done", "failed"] as const;
export const WAKE_WORKS = ["watch", "pickup", "routine"] as const;
export type WakeSource = (typeof WAKE_SOURCES)[number];
export type WakeStatus = (typeof WAKE_STATUSES)[number];
export type WakeWork = (typeof WAKE_WORKS)[number];
export type Trigger = "auto" | "human";

export type Wake = {
  id: string;
  agentId: string | null;
  projectId: string | null;
  source: WakeSource;
  /** 무슨 일을 하려고 깨웠나 - 변경 검사(watch)·일감 집기(pickup)·정기 점검(routine). 재시도도 원래 일을 그대로 한다. */
  work: WakeWork;
  reason: string;
  stateKey: string;
  status: WakeStatus;
  coalesced: number;
  runId: string | null;
  skipReason: string | null;
  outcome: string | null;
  error: string | null;
  attempt: number;
  parentId: string | null;
  trigger: Trigger;
  target: Record<string, unknown>;
  notBefore: string;
  leaseUntil: string | null;
  /** 집은 실행(데몬·CLI)의 bootId·pid - 주인이 사라졌는지 가린다. */
  bootId: string | null;
  pid: number | null;
  at: string;
  endedAt: string | null;
};

const list = (xs: readonly string[]): string => xs.map((x) => `'${x}'`).join(",");

export function ensureHeartbeat(app: App): void {
  ensureOrg(app);
  ensureRuns(app);
  migrate(app.db, "heartbeat", [
    `CREATE TABLE wakes (
       id TEXT PRIMARY KEY, agent_id TEXT, project_id TEXT,
       source TEXT NOT NULL CHECK (source IN (${list(WAKE_SOURCES)})),
       work TEXT NOT NULL CHECK (work IN (${list(WAKE_WORKS)})),
       reason TEXT NOT NULL DEFAULT '', state_key TEXT NOT NULL UNIQUE,
       status TEXT NOT NULL CHECK (status IN (${list(WAKE_STATUSES)})),
       coalesced INTEGER NOT NULL DEFAULT 0, run_id TEXT, skip_reason TEXT, outcome TEXT, error TEXT,
       attempt INTEGER NOT NULL DEFAULT 0, parent_id TEXT,
       trigger_kind TEXT NOT NULL DEFAULT 'auto' CHECK (trigger_kind IN ('auto','human')),
       target TEXT NOT NULL DEFAULT '{}', not_before TEXT NOT NULL,
       lease_until TEXT, boot_id TEXT, pid INTEGER, at TEXT NOT NULL, ended_at TEXT);
     CREATE INDEX wakes_status ON wakes(status, not_before);
     CREATE INDEX wakes_project ON wakes(project_id, at);
     CREATE TABLE routines (
       id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), agent_id TEXT,
       kind TEXT NOT NULL CHECK (kind IN ('deps','secrets','docs','custom')), schedule TEXT NOT NULL,
       coalesce_on INTEGER NOT NULL DEFAULT 1, command TEXT, enabled INTEGER NOT NULL DEFAULT 1,
       last_at TEXT, next_at TEXT, last_result TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
       CHECK ((kind = 'custom') = (command IS NOT NULL)));
     CREATE INDEX routines_due ON routines(enabled, next_at);
     CREATE TABLE heartbeat_heads (
       project_id TEXT NOT NULL, root_commit TEXT NOT NULL, branch TEXT NOT NULL, commit_id TEXT NOT NULL, tree TEXT NOT NULL, seen_at TEXT NOT NULL,
       PRIMARY KEY (project_id, root_commit, branch));
     CREATE TABLE heartbeat_streaks (project_id TEXT PRIMARY KEY, strikes INTEGER NOT NULL DEFAULT 0, cooldown_until TEXT, last_reason TEXT, updated_at TEXT NOT NULL);
     CREATE TABLE heartbeat_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  ]);
}

const sv = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const toWake = (r: Record<string, unknown>): Wake => ({
  id: String(r.id),
  agentId: sv(r.agent_id),
  projectId: sv(r.project_id),
  source: String(r.source) as WakeSource,
  work: String(r.work) as WakeWork,
  reason: String(r.reason),
  stateKey: String(r.state_key),
  status: String(r.status) as WakeStatus,
  coalesced: Number(r.coalesced),
  runId: sv(r.run_id),
  skipReason: sv(r.skip_reason),
  outcome: sv(r.outcome),
  error: sv(r.error),
  attempt: Number(r.attempt),
  parentId: sv(r.parent_id),
  trigger: String(r.trigger_kind) === "human" ? "human" : "auto",
  target: jsonCol<Record<string, unknown>>(r.target, {}),
  notBefore: String(r.not_before),
  leaseUntil: sv(r.lease_until),
  bootId: sv(r.boot_id),
  pid: r.pid === null || r.pid === undefined ? null : Number(r.pid),
  at: String(r.at),
  endedAt: sv(r.ended_at),
});

export const sha256hex = (s: string): string => createHash("sha256").update(s).digest("hex");

/** 상태 지문 - sha256(출처:프로젝트:대상 지문). 같은 지문은 한 번만 일한다. */
export const stateKeyOf = (parts: readonly string[]): string => sha256hex(parts.join(":"));

export function getWake(app: App, id: string): Wake {
  ensureHeartbeat(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM wakes WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `wake 가 없어요: ${id}`);
  return toWake(r);
}

export function listWakes(app: App, f: { projectId?: string; status?: WakeStatus[]; limit?: number } = {}): Wake[] {
  ensureHeartbeat(app);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (f.projectId !== undefined) (where.push("project_id = ?"), args.push(f.projectId));
  if (f.status !== undefined && f.status.length > 0) (where.push(`status IN (${f.status.map(() => "?").join(",")})`), args.push(...f.status));
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 500);
  return all<Record<string, unknown>>(app.db, `SELECT * FROM wakes ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY at DESC, rowid DESC LIMIT ?`, ...args, limit).map(toWake);
}

export type WakeInput = {
  agentId: string | null;
  projectId: string | null;
  source: WakeSource;
  work: WakeWork;
  reason: string;
  /** 상태 지문 재료 - [출처, 프로젝트, 대상…]. */
  key: readonly string[];
  target: Record<string, unknown>;
  trigger?: Trigger;
  notBefore?: Date;
  attempt?: number;
  parentId?: string | null;
  /** 바로 닫힌 기록으로 남길 때(합쳐짐·건너뜀). 기본 queued. */
  status?: "queued" | "coalesced" | "skipped";
  skipReason?: string | null;
};

/** wake 를 접수한다. 같은 상태 지문이 이미 있으면 새로 만들지 않고 그것을 돌려준다(created=false). */
export function enqueueWake(app: App, i: WakeInput): { wake: Wake; created: boolean } {
  ensureHeartbeat(app);
  const stateKey = stateKeyOf(i.key);
  const now = app.now();
  const id = newId("wake", now);
  const status = i.status ?? "queued";
  const changed = run(
    app.db,
    `INSERT INTO wakes (id, agent_id, project_id, source, work, reason, state_key, status, skip_reason, attempt, parent_id, trigger_kind, target, not_before, at, ended_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(state_key) DO NOTHING`,
    id, i.agentId, i.projectId, i.source, i.work, i.reason.slice(0, 300), stateKey, status, i.skipReason ?? null, i.attempt ?? 0, i.parentId ?? null,
    i.trigger ?? "auto", JSON.stringify(i.target), (i.notBefore ?? now).toISOString(), now.toISOString(), status === "queued" ? null : now.toISOString(),
  );
  if (changed !== 1) {
    const hit = one<Record<string, unknown>>(app.db, "SELECT * FROM wakes WHERE state_key = ?", stateKey);
    if (hit === undefined) throw new OrbitError("CONFLICT", "wake 를 접수하지 못했어요");
    return { wake: toWake(hit), created: false };
  }
  app.bus.emit("wake", { id, projectId: i.projectId ?? undefined });
  return { wake: getWake(app, id), created: true };
}

/** 집을 차례가 된(not_before 가 지난) 대기 wake - 먼저 기다린 것부터. */
export function dueWakes(app: App, now: Date, limit = 500): Wake[] {
  ensureHeartbeat(app);
  return all<Record<string, unknown>>(app.db, "SELECT * FROM wakes WHERE status = 'queued' AND not_before <= ? ORDER BY not_before, at, rowid LIMIT ?", now.toISOString(), limit).map(toWake);
}

export function claimedWakes(app: App): Wake[] {
  ensureHeartbeat(app);
  return all<Record<string, unknown>>(app.db, "SELECT * FROM wakes WHERE status = 'claimed' ORDER BY at LIMIT 500").map(toWake);
}

/** 그 정기 점검의 아직 끝나지 않은(대기·집힘) wake. */
export function pendingRoutineWake(app: App, routineId: string): Wake | null {
  ensureHeartbeat(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM wakes WHERE work = 'routine' AND status IN ('queued', 'claimed') AND json_extract(target, '$.routineId') = ? ORDER BY at LIMIT 1", routineId);
  return r === undefined ? null : toWake(r);
}

/** 대기 중 wake 를 이 실행(bootId·pid)이 집는다 - 조건부 UPDATE 한 줄이 1행을 바꿨을 때만 내 것이다. */
export function claimWake(app: App, id: string, leaseSec: number): Wake | null {
  const lease = new Date(app.now().getTime() + leaseSec * 1000).toISOString();
  const n = run(app.db, "UPDATE wakes SET status = 'claimed', lease_until = ?, boot_id = ?, pid = ? WHERE id = ? AND status = 'queued'", lease, app.bootId, process.pid, id);
  return n === 1 ? getWake(app, id) : null;
}

export function setWakeRun(app: App, id: string, runId: string): void {
  run(app.db, "UPDATE wakes SET run_id = ? WHERE id = ?", runId, id);
}

/** wake 를 닫는다(집힌·대기 중인 것만). 이미 닫혔으면 아무것도 바꾸지 않는다. */
export function finishWake(app: App, id: string, status: "done" | "failed" | "skipped", o: { outcome?: string | null; skipReason?: string | null; error?: string | null; runId?: string | null } = {}): boolean {
  const cur = getWake(app, id);
  const n = run(
    app.db,
    "UPDATE wakes SET status = ?, outcome = ?, skip_reason = ?, error = ?, run_id = COALESCE(?, run_id), ended_at = ?, lease_until = NULL WHERE id = ? AND status IN ('queued', 'claimed')",
    status, o.outcome ?? null, o.skipReason ?? null, o.error === undefined || o.error === null ? null : o.error.slice(0, 500), o.runId ?? null, app.now().toISOString(), id,
  );
  if (n === 1) app.bus.emit("wake", { id, projectId: cur.projectId ?? undefined });
  return n === 1;
}

export function bumpCoalesced(app: App, id: string): void {
  run(app.db, "UPDATE wakes SET coalesced = coalesced + 1 WHERE id = ?", id);
}

// ── 막힘 횟수(연속 실패) - 프로젝트마다. 쿨다운 동안 그 프로젝트의 자동 wake 는 집지 않는다. ──

export type Streak = { projectId: string; strikes: number; cooldownUntil: string | null; lastReason: string | null };

export function streakOf(app: App, projectId: string): Streak {
  ensureHeartbeat(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM heartbeat_streaks WHERE project_id = ?", projectId);
  return r === undefined
    ? { projectId, strikes: 0, cooldownUntil: null, lastReason: null }
    : { projectId, strikes: Number(r.strikes), cooldownUntil: sv(r.cooldown_until), lastReason: sv(r.last_reason) };
}

/** 쿨다운 = 1분 × 2^(횟수-1), 최대 6시간(지수). */
export const cooldownMs = (strikes: number): number => Math.min(60_000 * 2 ** Math.max(strikes - 1, 0), 6 * 3600_000);

export function addStrike(app: App, projectId: string, reason: string): Streak {
  ensureHeartbeat(app);
  return tx(app.db, () => {
    const cur = streakOf(app, projectId);
    const strikes = cur.strikes + 1;
    const until = new Date(app.now().getTime() + cooldownMs(strikes)).toISOString();
    run(
      app.db,
      `INSERT INTO heartbeat_streaks (project_id, strikes, cooldown_until, last_reason, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET strikes = excluded.strikes, cooldown_until = excluded.cooldown_until, last_reason = excluded.last_reason, updated_at = excluded.updated_at`,
      projectId, strikes, until, reason.slice(0, 300), app.now().toISOString(),
    );
    return streakOf(app, projectId);
  });
}

export function clearStrikes(app: App, projectId: string): void {
  ensureHeartbeat(app);
  run(app.db, "UPDATE heartbeat_streaks SET strikes = 0, cooldown_until = NULL, updated_at = ? WHERE project_id = ? AND (strikes <> 0 OR cooldown_until IS NOT NULL)", app.now().toISOString(), projectId);
}

// ── 작은 기록(마지막 틱·틱 잠금) ──

/**
 * 막힘 카드 "다시 시도" - 이 프로젝트의 막혀 끝난 집기 기록(outcome …:hold)에 ":reset" 을 붙여 일감별 막힘 수·대기를 새로 세게 한다(Codex r3).
 * 시각을 비교하지 않고 기록 자체에 표시한다 - 리셋과 같은 ms 에 끝난 새 막힘이 빠지지 않는다(Codex r4).
 */
export function resetHeldPickups(app: App, projectId: string): number {
  ensureHeartbeat(app);
  return run(app.db, "UPDATE wakes SET outcome = outcome || ':reset' WHERE work = 'pickup' AND project_id = ? AND outcome LIKE '%:hold'", projectId);
}

export function getMeta<T>(app: App, key: string): T | null {
  ensureHeartbeat(app);
  const r = one<{ value: string }>(app.db, "SELECT value FROM heartbeat_meta WHERE key = ?", key);
  return r === undefined ? null : jsonCol<T | null>(r.value, null);
}

export function setMeta(app: App, key: string, value: unknown): void {
  ensureHeartbeat(app);
  run(app.db, "INSERT INTO heartbeat_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, JSON.stringify(value));
}

export function deleteMeta(app: App, key: string): void {
  ensureHeartbeat(app);
  run(app.db, "DELETE FROM heartbeat_meta WHERE key = ?", key);
}
