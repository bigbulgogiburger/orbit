// run - 담당 에이전트가 깨어나 "한 번 일한" 기록. 결과는 말이 아니라 영수증·리뷰·카드 id(refs)로만 주장한다.
// 임대(leaseUntil + bootId + pid): 데몬이 죽거나 PC 가 잠들어도 임대가 끝나고 pid 가 없으면 회수(reap)한다.
import { type App, newId } from "../core/app.ts";
import { DELEGATE_STAGES } from "../core/activity-types.ts";
import { audit } from "../core/audit.ts";
import { afterCommit, all, jsonCol, migrate, one, run, tx } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import { emitRunEnded } from "../core/hooks.ts";
import { finishRunActivity, noteRunActivityStage } from "./run-activity.ts";

// skill-summary(ORB-30): 위임이 끝난 뒤 스킬 요약을 위해 두뇌를 다시 부르는 별도 run - 자기 입장 검사·예산·비용 줄을 갖는다.
// review: AI 리뷰 한 번(하트비트 자동 리뷰·웹 리뷰 버튼) - 리뷰 에이전트를 부르는 일이라 예산 원장에 한 run 으로 잡힌다.
export const RUN_KINDS = ["watch", "delegate", "routine", "alert", "manual", "skill-summary", "review", "skill-build", "skill-test", "skill-grade", "observe-template"] as const;
export const RUN_STATUSES = ["running", "succeeded", "failed", "cancelled", "held"] as const;
export type RunKind = (typeof RUN_KINDS)[number];
export type RunStatus = (typeof RUN_STATUSES)[number];
export type CostStatus = "reported" | "estimated" | "unpriced" | "subscription" | "none";
/** root·base 는 하트비트 감시 run 이 낸 카드의 저장소(root 커밋)·범위 base - head 는 commit. */
export type RunRefs = { receiptIds?: string[]; reviewIds?: string[]; cardIds?: string[]; commit?: string; tree?: string; worktree?: string; wakeId?: string; root?: string; base?: string; [k: string]: unknown };
/** 토큰 사용량. in = 캐시에서 읽지 않은 입력, cacheRead = 캐시에서 읽은 입력, cacheWrite = 캐시에 쓴 입력, out = 출력(추론 포함). 서로 겹치지 않는다. */
export type Usage = { in: number; out: number; cacheRead: number; cacheWrite: number };

export type Run = {
  id: string;
  agentId: string | null;
  projectId: string | null;
  workItemId: string | null;
  kind: RunKind;
  brain: string | null;
  status: RunStatus;
  outcome: string | null;
  summary: string;
  error: string | null;
  leaseUntil: string | null;
  bootId: string | null;
  pid: number | null;
  usage: Usage | null;
  costUsd: number | null;
  costStatus: CostStatus;
  sessionKey: string | null;
  refs: RunRefs;
  logPath: string | null;
  startedAt: string;
  endedAt: string | null;
};

export function ensureRuns(app: App): void {
  migrate(app.db, "runs", [
    `CREATE TABLE runs (
       id TEXT PRIMARY KEY, agent_id TEXT, project_id TEXT, work_item_id TEXT,
       kind TEXT NOT NULL CHECK (kind IN (${RUN_KINDS.map((k) => `'${k}'`).join(",")})), brain TEXT,
       status TEXT NOT NULL CHECK (status IN (${RUN_STATUSES.map((k) => `'${k}'`).join(",")})),
       outcome TEXT, summary TEXT NOT NULL DEFAULT '', error TEXT,
       lease_until TEXT, boot_id TEXT, pid INTEGER,
       usage TEXT, cost_usd REAL, cost_status TEXT NOT NULL DEFAULT 'none', session_key TEXT,
       refs TEXT NOT NULL DEFAULT '{}', log_path TEXT, started_at TEXT NOT NULL, ended_at TEXT);
     CREATE INDEX runs_project ON runs(project_id, started_at);
     CREATE INDEX runs_status ON runs(status);`,
    // 2단계(ORB-30·3단): 종류 CHECK 에 skill-summary·review 를 더한다(RUN_KINDS 를 그대로 쓴다). SQLite 는 CHECK 를 고칠 수 없어 표를 새로 만들어 옮긴다(1단계만 있는 DB 에도 맞다).
    `CREATE TABLE runs_v2 (
       id TEXT PRIMARY KEY, agent_id TEXT, project_id TEXT, work_item_id TEXT,
       kind TEXT NOT NULL CHECK (kind IN (${RUN_KINDS.map((k) => `'${k}'`).join(",")})), brain TEXT,
       status TEXT NOT NULL CHECK (status IN (${RUN_STATUSES.map((k) => `'${k}'`).join(",")})),
       outcome TEXT, summary TEXT NOT NULL DEFAULT '', error TEXT,
       lease_until TEXT, boot_id TEXT, pid INTEGER,
       usage TEXT, cost_usd REAL, cost_status TEXT NOT NULL DEFAULT 'none', session_key TEXT,
       refs TEXT NOT NULL DEFAULT '{}', log_path TEXT, started_at TEXT NOT NULL, ended_at TEXT);
     INSERT INTO runs_v2 (id, agent_id, project_id, work_item_id, kind, brain, status, outcome, summary, error, lease_until, boot_id, pid, usage, cost_usd, cost_status, session_key, refs, log_path, started_at, ended_at)
       SELECT id, agent_id, project_id, work_item_id, kind, brain, status, outcome, summary, error, lease_until, boot_id, pid, usage, cost_usd, cost_status, session_key, refs, log_path, started_at, ended_at FROM runs;
     DROP TABLE runs;
     ALTER TABLE runs_v2 RENAME TO runs;
     CREATE INDEX runs_project ON runs(project_id, started_at);
     CREATE INDEX runs_status ON runs(status);`,
    // 3단계(3단 통합): 2단계를 review 없이 이미 마친 DB(레인 빌드)에도 review 를 더한다 - 같은 방식으로 다시 만든다(Codex r2). 종류를 또 늘리면 단계를 하나 더 둔다.
    `CREATE TABLE runs_v3 (
       id TEXT PRIMARY KEY, agent_id TEXT, project_id TEXT, work_item_id TEXT,
       kind TEXT NOT NULL CHECK (kind IN (${RUN_KINDS.map((k) => `'${k}'`).join(",")})), brain TEXT,
       status TEXT NOT NULL CHECK (status IN (${RUN_STATUSES.map((k) => `'${k}'`).join(",")})),
       outcome TEXT, summary TEXT NOT NULL DEFAULT '', error TEXT,
       lease_until TEXT, boot_id TEXT, pid INTEGER,
       usage TEXT, cost_usd REAL, cost_status TEXT NOT NULL DEFAULT 'none', session_key TEXT,
       refs TEXT NOT NULL DEFAULT '{}', log_path TEXT, started_at TEXT NOT NULL, ended_at TEXT);
     INSERT INTO runs_v3 (id, agent_id, project_id, work_item_id, kind, brain, status, outcome, summary, error, lease_until, boot_id, pid, usage, cost_usd, cost_status, session_key, refs, log_path, started_at, ended_at)
       SELECT id, agent_id, project_id, work_item_id, kind, brain, status, outcome, summary, error, lease_until, boot_id, pid, usage, cost_usd, cost_status, session_key, refs, log_path, started_at, ended_at FROM runs;
     DROP TABLE runs;
     ALTER TABLE runs_v3 RENAME TO runs;
     CREATE INDEX runs_project ON runs(project_id, started_at);
     CREATE INDEX runs_status ON runs(status);`,
    // ORB-133: 3단계를 마친 DB도 만들기·시험·채점 종류를 받는다. 표 재작성으로 CHECK를 넓힌다.
    `CREATE TABLE runs_v4 (
       id TEXT PRIMARY KEY, agent_id TEXT, project_id TEXT, work_item_id TEXT,
       kind TEXT NOT NULL CHECK (kind IN (${RUN_KINDS.map((k) => `'${k}'`).join(",")})), brain TEXT,
       status TEXT NOT NULL CHECK (status IN (${RUN_STATUSES.map((k) => `'${k}'`).join(",")})),
       outcome TEXT, summary TEXT NOT NULL DEFAULT '', error TEXT,
       lease_until TEXT, boot_id TEXT, pid INTEGER,
       usage TEXT, cost_usd REAL, cost_status TEXT NOT NULL DEFAULT 'none', session_key TEXT,
       refs TEXT NOT NULL DEFAULT '{}', log_path TEXT, started_at TEXT NOT NULL, ended_at TEXT);
     INSERT INTO runs_v4 (id, agent_id, project_id, work_item_id, kind, brain, status, outcome, summary, error, lease_until, boot_id, pid, usage, cost_usd, cost_status, session_key, refs, log_path, started_at, ended_at)
       SELECT id, agent_id, project_id, work_item_id, kind, brain, status, outcome, summary, error, lease_until, boot_id, pid, usage, cost_usd, cost_status, session_key, refs, log_path, started_at, ended_at FROM runs;
     DROP TABLE runs;
     ALTER TABLE runs_v4 RENAME TO runs;
     CREATE INDEX runs_project ON runs(project_id, started_at);
     CREATE INDEX runs_status ON runs(status);`,
    // ORB-143: already migrated installations need the new draft run kind too.
    `CREATE TABLE runs_v5 (
       id TEXT PRIMARY KEY, agent_id TEXT, project_id TEXT, work_item_id TEXT,
       kind TEXT NOT NULL CHECK (kind IN (${RUN_KINDS.map((k) => `'${k}'`).join(",")})), brain TEXT,
       status TEXT NOT NULL CHECK (status IN (${RUN_STATUSES.map((k) => `'${k}'`).join(",")})),
       outcome TEXT, summary TEXT NOT NULL DEFAULT '', error TEXT,
       lease_until TEXT, boot_id TEXT, pid INTEGER,
       usage TEXT, cost_usd REAL, cost_status TEXT NOT NULL DEFAULT 'none', session_key TEXT,
       refs TEXT NOT NULL DEFAULT '{}', log_path TEXT, started_at TEXT NOT NULL, ended_at TEXT);
     INSERT INTO runs_v5 (id, agent_id, project_id, work_item_id, kind, brain, status, outcome, summary, error, lease_until, boot_id, pid, usage, cost_usd, cost_status, session_key, refs, log_path, started_at, ended_at)
       SELECT id, agent_id, project_id, work_item_id, kind, brain, status, outcome, summary, error, lease_until, boot_id, pid, usage, cost_usd, cost_status, session_key, refs, log_path, started_at, ended_at FROM runs;
     DROP TABLE runs;
     ALTER TABLE runs_v5 RENAME TO runs;
     CREATE INDEX runs_project ON runs(project_id, started_at);
     CREATE INDEX runs_status ON runs(status);`,
    `CREATE INDEX runs_agent_latest ON runs(agent_id, started_at);
     CREATE INDEX runs_agent_running ON runs(agent_id) WHERE status = 'running';`,
    `CREATE INDEX runs_activity_ended ON runs(ended_at) WHERE status <> 'running';`,
    `CREATE INDEX runs_work_kind_started ON runs(work_item_id, kind, started_at);`,
  ]);
}

const n = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const sv = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const toRun = (r: Record<string, unknown>): Run => ({
  id: String(r.id),
  agentId: sv(r.agent_id),
  projectId: sv(r.project_id),
  workItemId: sv(r.work_item_id),
  kind: String(r.kind) as RunKind,
  brain: sv(r.brain),
  status: String(r.status) as RunStatus,
  outcome: sv(r.outcome),
  summary: String(r.summary),
  error: sv(r.error),
  leaseUntil: sv(r.lease_until),
  bootId: sv(r.boot_id),
  pid: n(r.pid),
  usage: jsonCol<Usage | null>(r.usage, null),
  costUsd: n(r.cost_usd),
  costStatus: String(r.cost_status) as CostStatus,
  sessionKey: sv(r.session_key),
  refs: jsonCol<RunRefs>(r.refs, {}),
  logPath: sv(r.log_path),
  startedAt: String(r.started_at),
  endedAt: sv(r.ended_at),
});

export function startRun(app: App, o: { kind: RunKind; agentId?: string | null; projectId?: string | null; workItemId?: string | null; brain?: string | null; leaseSec?: number; refs?: RunRefs }): Run {
  ensureRuns(app);
  const id = newId("run", app.now());
  const at = app.now();
  const lease = new Date(at.getTime() + (o.leaseSec ?? 900) * 1000).toISOString();
  run(
    app.db,
    // pid = 이 run 을 쥔 프로세스(데몬 또는 CLI). 다른 실행이 거둘 때 주인이 살아 있으면 건드리지 않는다.
    "INSERT INTO runs (id, agent_id, project_id, work_item_id, kind, brain, status, lease_until, boot_id, pid, refs, started_at) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?)",
    id, o.agentId ?? null, o.projectId ?? null, o.workItemId ?? null, o.kind, o.brain ?? null, lease, app.bootId, process.pid, JSON.stringify(o.refs ?? {}), at.toISOString(),
  );
  app.bus.emit("run", { id, projectId: o.projectId ?? undefined });
  return getRun(app, id);
}

export function getRun(app: App, id: string): Run {
  ensureRuns(app);
  const r = one<Record<string, unknown>>(app.db, "SELECT * FROM runs WHERE id = ?", id);
  if (r === undefined) throw new OrbitError("NOT_FOUND", `실행 기록이 없어요: ${id}`);
  return toRun(r);
}

/** 진행 중 run 의 임대를 늘리고 pid·요약·refs 를 덧쓴다(끝난 run 은 건드리지 않는다). */
export function touchRun(app: App, id: string, o: { leaseSec?: number; pid?: number | null; summary?: string; refs?: RunRefs; logPath?: string }): void {
  ensureRuns(app);
  const cur = getRun(app, id);
  if (cur.status !== "running") return;
  const lease = o.leaseSec === undefined ? cur.leaseUntil : new Date(app.now().getTime() + o.leaseSec * 1000).toISOString();
  const refs = { ...cur.refs, ...o.refs };
  const stage = cur.kind === "delegate" && refs.stage !== cur.refs.stage ? DELEGATE_STAGES.find(stage => stage === refs.stage) : undefined;
  const changed = run(
    app.db,
    "UPDATE runs SET lease_until = ?, pid = ?, summary = ?, refs = ?, log_path = ? WHERE id = ? AND status = 'running'",
    lease, o.pid === undefined ? cur.pid : o.pid, o.summary ?? cur.summary, JSON.stringify(refs), o.logPath ?? cur.logPath, id,
  );
  if (changed === 1 && stage !== undefined) {
    const startedAt = app.now().toISOString();
    afterCommit(app.db, () => noteRunActivityStage(app, id, { kind: stage, startedAt }));
  }
  app.bus.emit("run", { id, projectId: cur.projectId ?? undefined });
}

export type RunEnd = { status: Exclude<RunStatus, "running">; outcome: string; summary?: string; error?: string | null; usage?: Usage | null; costUsd?: number | null; costStatus?: CostStatus; sessionKey?: string | null; refs?: RunRefs };

/** run 을 끝낸다. 이미 끝난 run 이면 아무것도 바꾸지 않고 false(두 번 끝내기 방지). */
export function endRun(app: App, id: string, e: RunEnd): boolean {
  ensureRuns(app);
  const cur = getRun(app, id);
  const changed = run(
    app.db,
    `UPDATE runs SET status = ?, outcome = ?, summary = ?, error = ?, usage = ?, cost_usd = ?, cost_status = ?, session_key = ?, refs = ?, ended_at = ?, lease_until = NULL
     WHERE id = ? AND status = 'running'`,
    e.status, e.outcome, e.summary ?? cur.summary, e.error ?? null, e.usage === undefined || e.usage === null ? null : JSON.stringify(e.usage),
    e.costUsd ?? null, e.costStatus ?? "none", e.sessionKey ?? null, JSON.stringify({ ...cur.refs, ...(e.refs ?? {}) }), app.now().toISOString(), id,
  );
  if (changed === 1) {
    afterCommit(app.db, () => finishRunActivity(app, id));
    audit(app, cur.agentId === null ? "system" : `agent:${cur.agentId}`, "run.end", id, { status: e.status, outcome: e.outcome });
    app.bus.emit("run", { id, projectId: cur.projectId ?? undefined });
    emitRunEnded(app, { runId: id });
  }
  return changed === 1;
}

/** 모니터링 정기 읽기를 고르는 조건(SQL) - listRuns 의 거르기와 hasSuccessfulObserveReads 가 같은 조건을 쓴다. */
const OBSERVE_READ_SQL = `(CASE WHEN kind IN ('manual', 'routine') AND json_valid(refs) THEN
  json_extract(refs, '$.observe') = 1 AND json_extract(refs, '$.operation') = 'read' AND json_extract(refs, '$.trigger') = 'auto' END)`;
/** 이 프로젝트에 성공한 모니터링 정기 읽기가 하나라도 있나 - 프로젝트 상세가 '최근 실행'에서 그것을 뺐다고 말할지 정한다(hideSuccessfulObserveReads 가 빼는 바로 그 줄). */
export function hasSuccessfulObserveReads(app: App, projectId: string): boolean {
  ensureRuns(app);
  return one(app.db, `SELECT 1 FROM runs WHERE project_id = ? AND COALESCE(status = 'succeeded' AND ${OBSERVE_READ_SQL}, 0) LIMIT 1`, projectId) !== undefined;
}

/** refRoot: refs.root(카드를 낸 저장소)가 이 값인 run(refs JSON 이 깨진 행은 고르지 않는다). */
// statuses·hideObserveReads(ORB-297 S71): 실행 기록 화면의 거르기. 홈은 hideSuccessfulObserveReads로 성공한 정기 읽기만 숨긴다.
type RunFilter = { projectId?: string; agentId?: string; workItemId?: string; status?: RunStatus; statuses?: readonly RunStatus[]; kind?: RunKind; refRoot?: string; hideObserveReads?: boolean; hideSuccessfulObserveReads?: boolean; limit?: number };
const runLimit = (f: RunFilter): number => Math.min(Math.max(f.limit ?? 100, 1), 1000);

export function listRuns(app: App, f: RunFilter = {}): Run[] {
  return queryRuns(app, f, runLimit(f));
}

export function listRunPage(app: App, f: RunFilter, before: string | null): { runs: Run[]; nextCursor: string | null } {
  const limit = runLimit(f);
  const batch = queryRuns(app, f, limit + 1, before);
  const runs = batch.slice(0, limit);
  return { runs, nextCursor: batch.length > limit ? runs.at(-1)!.id : null };
}

// before: undefined for internal lists, null for the first API page, or the last displayed run's id.
function queryRuns(app: App, f: RunFilter, limit: number, before?: string | null): Run[] {
  ensureRuns(app);
  const where: string[] = [];
  const args: (string | number)[] = [];
  if (f.projectId !== undefined) (where.push("project_id = ?"), args.push(f.projectId));
  if (f.agentId !== undefined) (where.push("agent_id = ?"), args.push(f.agentId));
  if (f.workItemId !== undefined) (where.push("work_item_id = ?"), args.push(f.workItemId));
  if (f.status !== undefined) (where.push("status = ?"), args.push(f.status));
  if (f.kind !== undefined) (where.push("kind = ?"), args.push(f.kind));
  if (f.statuses !== undefined && f.statuses.length > 0) (where.push(`status IN (${f.statuses.map(() => "?").join(", ")})`), args.push(...f.statuses));
  // 정기 틱에서 시작했다고 적은 읽기만 거른다. 사람 시작·시험 읽기·서버 행동·시작 경로가 없는 옛 기록은 남긴다.
  // 키가 없으면 json_extract 가 NULL 이라 NOT(…) 전체가 NULL 이 되어 배포·되묻기 같은 다른 manual 줄까지 빠진다 - COALESCE 로 거짓에 묶는다(Codex r1).
  if (f.hideObserveReads === true || f.hideSuccessfulObserveReads === true) where.push(`NOT COALESCE(${f.hideObserveReads === true ? "" : "status = 'succeeded' AND "}${OBSERVE_READ_SQL}, 0)`);
  if (f.refRoot !== undefined) (where.push("(CASE WHEN json_valid(refs) THEN json_extract(refs, '$.root') END) = ?"), args.push(f.refRoot));
  if (before != null) {
    const cursor = one<{ started_at: string; rowid: number }>(app.db, "SELECT started_at, rowid FROM runs WHERE id = ?", before);
    if (cursor === undefined) throw new OrbitError("BAD_INPUT", "이어 읽을 위치를 찾지 못했어요 - 처음부터 다시 읽어 주세요");
    where.push("(started_at, rowid) < (?, ?)");
    args.push(cursor.started_at, cursor.rowid);
  }
  const tie = before === undefined ? "" : ", rowid DESC";
  return all<Record<string, unknown>>(app.db, `SELECT * FROM runs ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY started_at DESC${tie} LIMIT ?`, ...args, limit).map(toRun);
}

export type AgentRunState = { running: boolean; latestStatus: RunStatus | null };
/** Agent state is independent of the bounded history list; any active run wins over newer completed runs. */
export function agentRunStates(app: App, agentIds: readonly string[]): Record<string, AgentRunState> {
  ensureRuns(app);
  return Object.fromEntries(agentIds.map(id => {
    const latest = one<{ status: RunStatus }>(app.db, "SELECT status FROM runs WHERE agent_id = ? ORDER BY started_at DESC, rowid DESC LIMIT 1", id);
    const running = !!one(app.db, "SELECT 1 FROM runs WHERE agent_id = ? AND status = 'running' LIMIT 1", id);
    return [id, { running, latestStatus: latest?.status ?? null }];
  }));
}

/** pid 가 아직 살아 있는가(같은 사용자 권한으로 신호 0 을 보내 본다). */
export function pidAlive(pid: number | null): boolean {
  if (pid === null || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** A committed terminal run can no longer finish a checkout. Release it on startup or a later tick. */
export function releaseEndedCheckouts(app: App): void {
  if (one(app.db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'work_items'") === undefined) return;
  ensureRuns(app);
  const rows = all<{ id: string; project_id: string; run_id: string; status: RunStatus; outcome: string | null }>(app.db,
    `SELECT w.id, w.project_id, r.id AS run_id, r.status, r.outcome FROM work_items w
     JOIN runs r ON r.id = w.checkout_run_id WHERE w.status = 'in_progress' AND r.status <> 'running'`);
  if (rows.length === 0) return;
  const at = app.now().toISOString();
  tx(app.db, () => {
    for (const w of rows) {
      const changed = run(app.db, `UPDATE work_items SET status = 'todo', checkout_run_id = NULL, updated_at = ?, version = version + 1
        WHERE id = ? AND checkout_run_id = ? AND status = 'in_progress'`, at, w.id, w.run_id);
      if (changed !== 1) continue;
      const why = w.status === "failed" && (w.outcome === "orphaned" || w.outcome === "lease-expired") ? "reaped" : "run-ended";
      audit(app, "system", "work.release", w.id, { runId: w.run_id, why });
      afterCommit(app.db, () => app.bus.emit("work", { id: w.id, projectId: w.project_id }));
    }
  });
}

/** Expired local leases and vanished owners are reaped as failed, then their checkouts are released. */
export function reapRuns(app: App): Run[] {
  ensureRuns(app);
  const now = app.now().toISOString();
  const reaped: Run[] = [];
  for (const r of all<Record<string, unknown>>(app.db, "SELECT * FROM runs WHERE status = 'running'").map(toRun)) {
    const leaseOver = r.leaseUntil === null || r.leaseUntil < now;
    const foreignBoot = r.bootId !== app.bootId;
    // 내 실행의 run 은 임대가 끝나야, 다른 실행의 run 은 주인 프로세스가 죽었을 때만 거둔다.
    if (!foreignBoot && !leaseOver) continue;
    if (foreignBoot && r.pid !== process.pid && pidAlive(r.pid)) continue;
    if (endRun(app, r.id, { status: "failed", outcome: foreignBoot ? "orphaned" : "lease-expired", error: "실행이 끝났다는 신호 없이 멈췄어요. 결과는 쓰지 않고 실패로 닫았어요." })) { // ORB-432 F9: 사람처럼 말하지 않고 한 일을
      reaped.push(getRun(app, r.id));
    }
  }
  releaseEndedCheckouts(app);
  return reaped;
}
