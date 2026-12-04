// 하트비트 한 틱(reconcile, 명세 §5.3) - 겹치지 않는 틱 하나가 정해진 간격으로 돈다(겹침 막기는 loop.ts).
//  ⓪ ESTOP 확인 → ① 주인 없는 run·wake 회수 → ② 재시도는 not_before 가 지나면 차례가 온다(최신성은 실행 직전에 다시 본다)
//  → ③ 프로젝트별 무비용 사전검사(감시 브랜치 머리 = git rev-parse 만 · autoPickup 할 일 · 도래 루틴 → wake 접수, 상태 지문 멱등)
//  → ④ 틱 작업(runTickTasks) → ⑤ 프로젝트 잠금(프로젝트당 동시 1 run) + 임대로 집기 → ⑥ 실행 → ⑦ 알림.
// 자동 실행은 입장 검사(ESTOP·무인 실행 조건)를 통과할 때만 한다. 못 하면 건너뛴 이유를 wake 에 남기고 사람에게 알린다.
import { type App, newId } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { maskOrbitAuth } from "../core/auth-secrets.ts";
import { one, run as dbRun, tx } from "../core/db.ts";
import { OrbitError, optText } from "../core/errors.ts";
import { admit, externalHeadOf, onRunEnded, runTickTasks, workerOf } from "../core/hooks.ts";
import { notify } from "../notify/notify.ts";
import { type Agent, canWork, getAgent, leadOf } from "../org/agents.ts";
import { type Project, getProject, listProjects, repoBranch, setRepoBranchMissing } from "../org/projects.ts";
import { endRun, getRun, pidAlive, reapRuns, startRun } from "../org/runs.ts";
import { createWork, getWork } from "../org/work.ts";
import { loadAgents } from "../runner/agents.ts";
import { resolveCommit, treeOf } from "../runner/git.ts";
import { STATUS_NAME, type StatusState } from "../runner/status.ts";
import { checkNow, issueGitCardOff, reviewAsRun } from "../web/gitcards.ts";
import { estopState } from "./estop.ts";
import { heldPickups, nextPickup, pickupBlocked, pickupCovers, pickupRunOwner, pickupWorker } from "./pickup-scope.ts";
import { STUCK_HOLD, raiseStuck } from "./gates.ts";
import "./gates.ts";
import { type CheckOut, ROUTINE_LABEL, type Routine, advanceRoutine, customCheck, depsCheck, docsCheck, dueRoutines, getRoutine, recordRoutineResult, routineTarget, secretsCheck } from "./routines.ts";
import { outputMasker, secretValues } from "../runner/secrets.ts";
import {
  type Trigger,
  type Wake,
  type WakeWork,
  addStrike,
  bumpCoalesced,
  claimWake,
  claimedWakes,
  clearStrikes,
  cooldownMs,
  dueWakes,
  enqueueWake,
  ensureHeartbeat,
  finishWake,
  getWake,
  pendingRoutineWake,
  setMeta,
  setWakeRun,
  sha256hex,
  streakOf,
} from "./store.ts";

/** 일시 실패만 다시 한다 - 30초 × 2번. 흔들기(지터)는 sha256(wakeId) 에서 나와 늘 같다. */
export const MAX_RETRIES = 2;
export const RETRY_BASE_MS = 30_000;
export const JITTER_MS = 5_000;
/** 연속으로 이만큼 끝나지 못하면 담당 에이전트를 멈추고 카드로 사람에게 넘긴다. */
export const STUCK_AFTER = 3;
const CLAIM_LEASE_SEC = 6 * 3600;
const RUN_LEASE_SEC = 6 * 3600;

export const retryDelayMs = (wakeId: string): number => RETRY_BASE_MS + (Number.parseInt(sha256hex(wakeId).slice(0, 8), 16) % JITTER_MS);

export const WORK_LABEL: Readonly<Record<WakeWork, string>> = { watch: "변경 검사", pickup: "이슈 가져오기", routine: "정기 점검" };
/** 알림 문장의 주어(라벨 + 받침에 맞는 조사). */
const WORK_SUBJECT: Readonly<Record<WakeWork, string>> = { watch: "변경 검사가", pickup: "이슈 가져오기가", routine: "정기 점검이" };

/** 일시 실패(다시 해 볼 만한 것) - 임시 책상 만들기 실패·사라진 실행·예상 못 한 오류. 규칙상 거절(OrbitError)은 다시 하지 않는다. */
export class Transient extends Error {}
const transientOf = (e: unknown): boolean => e instanceof Transient || !(e instanceof OrbitError) || e.code === "UNAVAILABLE";
const msgOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 300);
/** 기록·알림으로 나가는 오류 글 - 먼저 가리고 나서 자른다. 먼저 자르면 잘린 토큰 조각이 가림 규칙에 안 걸려 그대로 남는다(Codex r3). */
const errText = (app: App, e: unknown): string => hideSecrets(app, e instanceof Error ? e.message : String(e)).slice(0, 300);

// 알림 글에 들어가는 바깥 글(명령 출력·일감 제목)은 제어·보이지 않는 문자를 지우고 길이를 자른다 - 알림 하나가 틱을 깨지 않게.
const CLEAN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f­ᅟᅠ᠎​‎‏‪-‮⁠-⁤⁦-⁯ㅤ﻿ﾠ]/g;
const clean = (s: string, max: number): string => s.replace(/\r\n?/g, "\n").replace(CLEAN, " ").slice(0, max);

function say(app: App, i: { projectId: string | null; kind: string; severity: "info" | "warn" | "urgent"; title: string; body?: string; ref?: string; dedupeKey: string; code?: string | null }): void {
  try {
    notify(app, { ...i, title: clean(i.title, 200).replace(/\n/g, " ").trim() || "하트비트", body: i.body === undefined ? undefined : clean(i.body, 4000) });
  } catch {
    /* 알림을 못 남겨도 틱은 계속한다 */
  }
}

export type TickResult = { wakeId: string; projectId: string | null; work: WakeWork; status: string; reason: string | null };
export type TickReport = { at: string; estop: boolean; reaped: number; queued: number; claimed: number; results: TickResult[]; tickTaskErrors: { name: string; error: string }[]; errors: string[] };

type Done = { status: "done" | "failed" | "skipped" | "claimed"; reason: string | null };

const skip = (app: App, w: Wake, code: string, why?: string): Done => {
  finishWake(app, w.id, "skipped", { skipReason: code, error: why ?? null });
  return { status: "skipped", reason: code };
};

function tryAgent(app: App, id: string | null): Agent | null {
  if (id === null) return null;
  try {
    return getAgent(app, id);
  } catch {
    return null;
  }
}

// ── ③ 사전검사 ──

type Head = { commit_id: string; tree: string };

function watchProject(app: App, p: Project, lead: Agent, rep: TickReport): void {
  for (const repo of p.repos) {
    // 저장소에 기본 브랜치를 정했으면 그 브랜치를, 아니면 지금처럼 프로젝트 감시 브랜치들을 본다(#470).
    // 일할 브랜치(repoBranch)를 못 찾으면 말없이 넘기지 않고 저장소 줄에 표시한다 - 바뀔 때만 쓰고 알린다(알림 폭주 금지).
    const main = repoBranch(p, repo);
    const branches = repo.baseBranch !== null ? [repo.baseBranch] : p.watchBranches;
    let missing: boolean | null = null;
    for (const branch of branches) {
      const commit = resolveCommit(repo.path, `refs/heads/${branch}`);
      if (branch === main) missing = commit === null;
      if (commit === null) continue;
      const tree = treeOf(repo.path, commit);
      tx(app.db, () => {
        const prev = one<Head>(app.db, "SELECT commit_id, tree FROM heartbeat_heads WHERE project_id = ? AND root_commit = ? AND branch = ?", p.id, repo.rootCommit, branch);
        dbRun(
          app.db,
          `INSERT INTO heartbeat_heads (project_id, root_commit, branch, commit_id, tree, seen_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(project_id, root_commit, branch) DO UPDATE SET commit_id = excluded.commit_id, tree = excluded.tree, seen_at = excluded.seen_at`,
          p.id, repo.rootCommit, branch, commit, tree, app.now().toISOString(),
        );
        // 처음 보는 브랜치는 기준만 잡는다. 같은 tree(커밋만 바뀐 amend 포함)는 다시 하지 않는다.
        if (prev === undefined || prev.tree === tree) return;
        const r = enqueueWake(app, {
          agentId: lead.id,
          projectId: p.id,
          source: "change",
          work: "watch",
          reason: `${branch} 에 새 커밋 ${commit.slice(0, 12)}`,
          key: ["change", p.id, repo.rootCommit, tree],
          target: { root: repo.rootCommit, branch, head: commit, base: prev.commit_id, tree },
        });
        if (r.created) rep.queued++;
      });
    }
    // 일할 브랜치가 감시 목록 밖이면(감시 branch 를 비웠을 때 등) 따로 본다 - 옛 표시가 그대로 남지 않게(#470 리뷰).
    if (missing === null) missing = resolveCommit(repo.path, `refs/heads/${main}`) === null;
    if (setRepoBranchMissing(app, repo.rootCommit, missing) && missing) {
      say(app, {
        projectId: p.id,
        kind: "heartbeat.watch",
        severity: "warn",
        title: `${p.name}: ${repo.name} 저장소에서 ${main} 브랜치를 찾지 못했어요`,
        body: `이 저장소의 새 커밋을 볼 수 없고, 위임도 이 브랜치에서 시작하지 못해요.\n프로젝트 화면에서 이 저장소의 기본 브랜치를 저장소에 있는 브랜치로 바꿔 주세요.`,
        ref: `#/projects/${p.id}/repos/${repo.rootCommit}`,
        // 못 찾음으로 바뀔 때마다 한 번 - 같은 열쇠는 한 번만 남으므로 바뀐 시각을 넣는다.
        dedupeKey: `hb:branch-missing:${repo.rootCommit}:${app.now().toISOString()}`,
      });
    }
  }
}

function pickupProject(app: App, p: Project, lead: Agent, rep: TickReport, lookup: WorkerLookup): void {
  if (!lead.autoPickup) return;
  // 우선순위(P1→P4)·SLA 기한 순으로 아무도 안 집었고 담당이 비었거나 이 에이전트·이 에이전트의 직속인 할 일(ORB-300 Z-05 - 관측 일감은 ops 담당) 중
  // 이 판으로 집기가 이미 끝난 것(착수 카드 만료·거절·적용)은 건너뛴 첫 하나(ORB-319 - 앞 일감 하나에 뒤 일감이 굶지 않게). 담당을 바꾸지 않는다.
  const next = nextPickup(app, p.id, lead);
  if (next === null) return;
  const { work: pick, revision, held: h, key } = next;
  // 막혀(hold) 끝난 집기는 같은 일감·같은 version 이어도 다시 집는다 - 예산·ESTOP·무인 실행 조건이 풀리면 이어지게(Codex r1).
  // 몇 번째 다시인지를 열쇠에 넣어 한 번에 하나만 접수된다. 속도는 프로젝트 막힘 횟수와 따로, 이 일감·version 의 막힘 수로 늘어나는 대기(1분·2분·4분… 최대 6시간)가
  // 조절한다 - 다른 일(정기 점검 성공 등)이 프로젝트 막힘 횟수를 지워도 막힌 집기가 1분마다 되풀이되지 않는다(Codex r2).
  if (h.n > 0 && h.last !== null && Date.parse(h.last) + cooldownMs(h.n) > app.now().getTime()) return;
  // 실행 전에 쉬어서 건너뛴 집기는 같은 예약을 되살린다. 시도 번호·계보·원래 not_before는 유지한다(#67 r1).
  const paused = one<{ id: string }>(app.db,
    `SELECT id FROM wakes WHERE work = 'pickup' AND source IN ('timer', 'retry') AND status = 'skipped'
      AND project_id = ? AND agent_id = ? AND json_extract(target, '$.workItemId') = ? AND json_extract(target, '$.workVersion') = ?
      AND (skip_reason IN ('auto_pickup_off', 'agent_unavailable', 'waiting_on', 'repo_unset') OR (skip_reason = 'no-worker' AND ?)) ORDER BY rowid DESC LIMIT 1`,
    p.id, lead.id, pick.id, pick.version, lookup("delegate") !== undefined ? 1 : 0);
  if (paused !== undefined) {
    if (dbRun(app.db, "UPDATE wakes SET status = 'queued', skip_reason = NULL, ended_at = NULL, error = NULL WHERE id = ? AND status = 'skipped'", paused.id) === 1) {
      rep.queued++;
      app.bus.emit("wake", { id: paused.id, projectId: p.id });
    }
    return;
  }
  const r = enqueueWake(app, {
    agentId: lead.id,
    projectId: p.id,
    source: "timer",
    work: "pickup",
    reason: `${WORK_LABEL.pickup}: ${maskOrbitAuth(app, pick.title).slice(0, 120)}`,
    key,
    target: { workItemId: pick.id, workVersion: pick.version, pickupVersion: revision },
  });
  if (r.created) rep.queued++;
}

function routinesProject(app: App, p: Project, lead: Agent, now: Date, rep: TickReport): void {
  for (const r of dueRoutines(app, p.id, now)) {
    tx(app.db, () => {
      const slot = r.nextAt as string;
      advanceRoutine(app, r, now); // 놓친 시각은 버리고 지금 뒤로
      const base = {
        agentId: r.agentId ?? lead.id,
        projectId: p.id,
        source: "routine" as const,
        work: "routine" as const,
        reason: `정기 점검(${ROUTINE_LABEL[r.kind]}) ${slot}`,
        key: ["routine", p.id, r.id, slot],
        target: { routineId: r.id, slot },
      };
      const pending = pendingRoutineWake(app, r.id);
      if (pending !== null) {
        // 앞 실행이 아직이면 두 번 돌지 않는다 - 합치거나(coalesced+1) 겹침으로 건너뛴다.
        if (r.coalesce) bumpCoalesced(app, pending.id);
        enqueueWake(app, { ...base, status: r.coalesce ? "coalesced" : "skipped", skipReason: r.coalesce ? "coalesced" : "overlap" });
        return;
      }
      if (enqueueWake(app, base).created) rep.queued++;
    });
  }
}

function precheck(app: App, p: Project, now: Date, rep: TickReport, lookup: WorkerLookup): void {
  const lead = leadOf(app, p.id);
  // 담당 에이전트가 없거나 쉬는 중(멈춤·막힘)이면 그 프로젝트는 지켜보지 않는다 - 돌아오면 그때의 머리를 한 번 본다(몰아서 하지 않음).
  if (lead === null || !canWork(lead)) return;
  const part = (what: string, f: () => void): void => {
    try {
      f();
    } catch (e) {
      rep.errors.push(`${p.name} ${what}: ${msgOf(e)}`);
    }
  };
  part("변경 감시", () => watchProject(app, p, lead, rep));
  part("이슈 집기", () => pickupProject(app, p, lead, rep, lookup));
  part("정기 점검", () => routinesProject(app, p, lead, now, rep));
}

// ── ①·⑤ 회수와 집기 ──

const projectBusy = (app: App, projectId: string): boolean =>
  one(app.db, "SELECT 1 FROM runs WHERE project_id = ? AND status = 'running' LIMIT 1", projectId) !== undefined ||
  one(app.db, "SELECT 1 FROM wakes WHERE project_id = ? AND status = 'claimed' LIMIT 1", projectId) !== undefined;

/** 집힌 채 주인이 사라진 wake - 내 실행은 임대가 끝났을 때, 다른 실행은 그 프로세스가 죽었을 때 - 를 일시 실패로 닫고 재시도에 넘긴다. */
function reapWakes(app: App, now: Date, rep: TickReport): void {
  const at = now.toISOString();
  for (const w of claimedWakes(app)) {
    if (w.work === "pickup" && w.runId !== null && getRun(app, w.runId).status === "running") continue; // run 회수가 먼저 주인·임대를 확인했다.
    const leaseOver = w.leaseUntil === null || w.leaseUntil < at;
    const mine = w.bootId === app.bootId;
    if (mine && !leaseOver) continue;
    if (!mine && (w.pid === process.pid ? !leaseOver : pidAlive(w.pid))) continue;
    handleFailure(app, w, new Transient("실행이 끝을 알리지 못하고 사라졌어요(임대 끝·주인 없음)"));
    rep.reaped++;
  }
}

function claimDue(app: App, now: Date, estopOn: boolean): Wake[] {
  const out: Wake[] = [];
  const taken = new Set<string>();
  const at = now.toISOString();
  for (const w of dueWakes(app, now)) {
    // 모두 멈춤 중에는 사람이 지금 직접 시킨 wake(manual)만 집는다. 사람 일의 재시도(retry)는 하트비트가 스스로 다시 하는 일이라 집지 않는다.
    if (estopOn && !(w.trigger === "human" && w.source === "manual")) continue;
    const key = w.projectId ?? `none:${w.id}`;
    if (taken.has(key)) continue;
    if (w.projectId !== null) {
      if (projectBusy(app, w.projectId)) {
        taken.add(key);
        continue;
      }
      const s = streakOf(app, w.projectId);
      if (w.trigger === "auto" && s.cooldownUntil !== null && s.cooldownUntil > at) continue;
    }
    const c = claimWake(app, w.id, CLAIM_LEASE_SEC);
    if (c === null) continue;
    taken.add(key);
    out.push(c);
  }
  return out;
}

// ── ⑥ 실행 ──

type WatchTarget = { root: string; branch: string; head: string; base?: string; tree: string; by?: string };

/** 자동 리뷰는 ORB-13 리뷰 에이전트 경로만(빈 임시 폴더 + 고정 diff). 담당 에이전트의 reviewBrain 이름과 같은 리뷰 에이전트(또는 끝의 -review 를 뗀 이름)를 쓴다. */
function reviewAgentFor(app: App, agent: Agent | null, notes: string[]): string | null {
  if (agent === null || agent.reviewBrain === null) return null;
  let names: Set<string>;
  try {
    names = new Set(loadAgents(app.home).byName.keys());
  } catch (e) {
    notes.push(`리뷰 에이전트 설정을 읽지 못해 리뷰를 건너뜀: ${msgOf(e).slice(0, 120)}`);
    return null;
  }
  const rb = agent.reviewBrain;
  if (names.has(rb)) return rb;
  const stripped = rb.replace(/-review$/, "");
  if (names.has(stripped)) return stripped;
  notes.push(`리뷰 에이전트 ${rb} 를 찾지 못해 리뷰를 건너뜀`);
  return null;
}

async function doWatch(app: App, w: Wake): Promise<Done> {
  const t = w.target as WatchTarget;
  if (w.projectId === null) return skip(app, w, "no_project");
  const p = getProject(app, w.projectId);
  const repo = p.repos.find((r) => r.rootCommit === t.root);
  if (repo === undefined) return skip(app, w, "repo_gone", "저장소가 프로젝트에서 빠졌어요");
  if (w.trigger === "auto") {
    // 재시도·대기 뒤에도 그 tree 가 아직 브랜치 머리인가 - 아니면 새 변경이 따로 잡힌다.
    const cur = resolveCommit(repo.path, `refs/heads/${t.branch}`);
    if (cur === null || treeOf(repo.path, cur) !== t.tree) return skip(app, w, "superseded", "그 사이 더 새 변경이 왔어요");
  }
  const agent = tryAgent(app, w.agentId);
  if (w.trigger === "auto" && (agent === null || !canWork(agent))) return skip(app, w, "agent_unavailable", "담당 에이전트가 쉬는 중이에요");
  const adm = admit(app, { kind: "watch", trigger: w.trigger, agentId: w.agentId, projectId: p.id });
  if (!adm.ok) {
    say(app, {
      projectId: p.id,
      kind: "heartbeat.watch",
      severity: "warn",
      title: adm.code === "no_isolated_executor" ? `${p.name}: 새 커밋을 봤어요. 무인 실행 조건이 없어 검사는 사람이 시작해요.` : `${p.name}: 새 커밋을 봤어요. 자동 검사는 시작하지 않았어요.`,
      // 막힌 이유를 첫 줄에(ORB-273 - 홈 피드는 본문 첫 줄만 보인다)
      body: `${adm.reason}\n${t.branch} 에 새 커밋 ${t.head.slice(0, 12)}.`,
      ref: `#/projects/${p.id}/repos/${repo.rootCommit}`,
      dedupeKey: `hb:watch-skip:${w.id}`,
      code: adm.code, // 사유 코드 → 홈 피드 표지·다음 길(ORB-291 Codex r1)
    });
    return skip(app, w, adm.code, adm.reason);
  }
  const run = startRun(app, { kind: "watch", agentId: w.agentId, projectId: p.id, leaseSec: RUN_LEASE_SEC, refs: { wakeId: w.id } });
  setWakeRun(app, w.id, run.id);
  const actor = w.trigger === "human" && typeof t.by === "string" ? t.by : agent !== null ? `agent:${agent.id}` : "heartbeat";
  try {
    const c = await checkNow(app, repo.path, actor, { head: t.head, base: t.base });
    if (c.outcome === "refused" && c.code === "EXTERNAL_HEAD") {
      // 사람이 받은 바깥 변경(PR·MR, ORB-5)의 코드 - 자동 검사는 바깥 코드를 돌리지 않는다. 사람이 저장소 화면에서 확인하고 누를 수 있다.
      const why = (c.message ?? "").replace(/^EXTERNAL_HEAD: /, "");
      endRun(app, run.id, { status: "held", outcome: "external-head", summary: "바깥 변경 코드라 자동 검사하지 않았어요", error: why.slice(0, 300) });
      say(app, {
        projectId: p.id,
        kind: "heartbeat.watch",
        severity: "warn",
        title: `${p.name}: 바깥 변경 코드라 자동 검사하지 않았어요`,
        body: `${t.branch} 의 새 커밋 ${t.head.slice(0, 12)}.\n${why}\n돌려도 되면 저장소 화면에서 확인하고 검사를 누르세요.`,
        ref: `#/projects/${p.id}/repos/${repo.rootCommit}`,
        dedupeKey: `hb:watch-external:${w.id}`,
      });
      finishWake(app, w.id, "skipped", { skipReason: "external_head", error: why, runId: run.id });
      return { status: "skipped", reason: "external_head" };
    }
    if (c.outcome === "refused") {
      if ((c.message ?? "").startsWith("SETUP_FAILED")) throw new Transient(c.message ?? "임시 책상을 못 만들었어요");
      endRun(app, run.id, { status: "failed", outcome: "check-refused", summary: "검사를 시작하지 못했어요", error: c.message ?? null });
      say(app, { projectId: p.id, kind: "heartbeat.watch", severity: "warn", title: `${p.name}: 자동 검사를 시작하지 못했어요`, body: c.message ?? "", ref: `#/projects/${p.id}/repos/${repo.rootCommit}`, dedupeKey: `hb:watch-refused:${w.id}` });
      finishWake(app, w.id, "failed", { outcome: "check-refused", error: c.message ?? null });
      return { status: "failed", reason: "check-refused" };
    }
    const notes: string[] = [];
    const reviewIds: string[] = [];
    const ra = reviewAgentFor(app, agent, notes);
    if (ra !== null) {
      // AI 리뷰는 두뇌를 부르는 일이다 - 입장 검사(ESTOP·예산)를 따로 통과해야 하고, 자기 run(kind review)으로 예산 원장에 잡힌다.
      // 예산 미설정·검사 없음이면 리뷰하지 않는다(fail-closed).
      const r = await reviewAsRun(app, repo.path, actor, { agent: ra, head: t.head, base: t.base, trigger: w.trigger, projectId: p.id, agentId: w.agentId, refs: { wakeId: w.id, watchRunId: run.id } });
      if (r.outcome === "held") notes.push(`리뷰 사전 검사에서 막혀 리뷰를 건너뜀(${r.code ?? "?"}): ${(r.message ?? "").replace(/^[A-Za-z_]+: /, "")}`.slice(0, 300));
      else if (r.reviewId !== undefined) {
        reviewIds.push(r.reviewId);
        if (r.reviewStatus === "failed" || r.reviewStatus === "aborted") notes.push(`AI 리뷰 실패: ${r.message ?? "이유를 알 수 없음"}`.slice(0, 300));
      } else notes.push(`리뷰 못 함: ${r.message ?? r.outcome}`);
    }
    const cardIds: string[] = [];
    // 카드의 저장소·범위를 run 에 남긴다 - "지금 할 일"이 다른 run 개수나 기본 범위의 오류와 상관없이 이 카드를 그 범위로 연다.
    let cardRange: { root: string; base: string } | null = null;
    try {
      const card = await issueGitCardOff(app, repo.path, actor, { head: t.head, base: t.base });
      cardIds.push(card.cardId);
      cardRange = { root: repo.rootCommit, base: card.base };
    } catch (e) {
      notes.push(`결정 카드 못 냄: ${msgOf(e)}`);
    }
    const state = c.status ?? "UNKNOWN";
    const label = Object.hasOwn(STATUS_NAME, state) ? STATUS_NAME[state as StatusState] : "결과 모름"; // 꺾쇠 없이 낱말만 - 맡기기 줄 '검사 통과'와 같은 꼴(ORB-327) GUARD:orb327-watch-name
    endRun(app, run.id, {
      status: "succeeded",
      outcome: state,
      summary: [`검사 ${label}`, ...notes].join(" · ").slice(0, 500),
      refs: { receiptIds: c.receiptId === undefined ? [] : [c.receiptId], reviewIds, cardIds, commit: t.head, tree: t.tree, wakeId: w.id, ...cardRange },
    });
    say(app, {
      projectId: p.id,
      kind: "heartbeat.watch",
      severity: state === "PASS" ? "info" : "warn",
      title: `${p.name}: ${t.branch} 새 변경 검사 - ${label}`,
      body: [`커밋 ${t.head.slice(0, 12)}`, cardIds.length > 0 ? "결정 카드가 나왔어요." : "", ...notes].filter((x) => x !== "").join("\n"),
      ref: `#/projects/${p.id}/repos/${repo.rootCommit}`,
      dedupeKey: `hb:watch:${w.id}`,
    });
    finishWake(app, w.id, "done", { outcome: state });
    clearStrikes(app, p.id);
    return { status: "done", reason: state };
  } catch (e) {
    endRun(app, run.id, { status: "failed", outcome: "error", error: errText(app, e) });
    throw e;
  }
}

async function doPickup(app: App, w: Wake, lookup: WorkerLookup): Promise<Done> {
  const t = w.target as { workItemId: string; workVersion: number };
  const agent = tryAgent(app, w.agentId);
  if (agent === null || !canWork(agent)) return skip(app, w, "agent_unavailable", "담당 에이전트가 쉬는 중이에요");
  if (!agent.autoPickup) return skip(app, w, "auto_pickup_off", "이슈 집기가 꺼졌어요");
  let work;
  try {
    work = getWork(app, t.workItemId);
  } catch {
    return skip(app, w, "stale", "이슈가 없어졌어요");
  }
  if (work.status !== "todo" || work.checkoutRunId !== null || work.version !== t.workVersion || !pickupCovers(app, agent, work)) {
    return skip(app, w, "stale", "그 사이 이슈가 바뀌었어요");
  }
  // 접수한 뒤 앞 이슈가 다시 열렸거나 저장소가 빠졌으면 집지 않고 이유를 남긴다(#469·#471) - 막힘으로 세지 않고, 풀리면 같은 예약을 되살린다.
  const blocked = pickupBlocked(app, work, getProject(app, work.projectId).repos);
  if (blocked !== null) return skip(app, w, blocked.code, blocked.why);
  const worker = lookup("delegate");
  if (worker === undefined) {
    say(app, {
      projectId: work.projectId,
      kind: "heartbeat.pickup",
      severity: "info",
      title: `${agent.name}: 할 일을 집었지만 위임할 일꾼(위임)이 아직 없어요`,
      body: `${maskOrbitAuth(app, work.title)}\n위임 기능이 붙기 전에는 사람이 직접 해 주세요.`,
      ref: `#/work/${work.id}`,
      dedupeKey: `hb:no-worker:${w.id}`,
    });
    return skip(app, w, "no-worker", "위임 일꾼이 등록되지 않았어요");
  }
  // 착수 여부(카드만 낼지, 바로 시작할지)는 일꾼(위임)이 정한다. 하트비트는 결과를 적기만 한다.
  // 일하는 쪽은 담당(직속이면 그 에이전트) - 집은 리드는 pickedBy 로 카드에 적힌다(ORB-300).
  const res = await worker(app, { agentId: pickupWorker(agent, work), pickedBy: agent.id, workItemId: work.id, reason: maskOrbitAuth(app, w.reason), wakeId: w.id, workVersion: work.version });
  if (res.runId !== null && res.outcome === "started") {
    setWakeRun(app, w.id, res.runId);
    finishPickupRun(app, res.runId); // 이미 끝난 경우도 놓치지 않는다. 진행 중이면 종료 훅이 닫는다.
    return { status: "claimed", reason: "started" };
  }
  const hold = typeof res.hold === "string" && res.hold !== "" ? res.hold : null;
  // 일꾼이 준비하는 사이 앞 이슈가 다시 열렸거나 저장소가 빠져 run 없이 멈췄으면 막힘(진척 없음)이 아니라 기다림이다(#471 리뷰) -
  // 집기 전 확인과 같은 이유로 건너뛰고, 실패로 세지 않는다. 풀리면 같은 예약을 되살린다(pickupProject 의 paused).
  if (hold !== null && res.runId === null) {
    let fresh;
    try {
      fresh = getWork(app, work.id);
    } catch {
      fresh = null;
    }
    const waiting = fresh === null ? null : pickupBlocked(app, fresh, getProject(app, fresh.projectId).repos);
    if (waiting !== null) return skip(app, w, waiting.code, waiting.why);
  }
  finishWake(app, w.id, "done", { outcome: hold === null ? res.outcome : `${res.outcome}:hold`, runId: res.runId, error: hold });
  // 같은 일감·version 이 막힌 수도 막힘 판정에 넣는다 - 다른 일(정기 점검 등)의 성공이 프로젝트 막힘 횟수를 지워도 같은 일감이 STUCK_AFTER 번 막히면 멈추고 묻는다(Codex r2).
  if (hold !== null) strikeProject(app, work.projectId, agent.id, `진척 없음: ${hold}`, heldPickups(app, work.projectId, work.id, Number(w.target.pickupVersion ?? work.version)).n);
  else clearStrikes(app, work.projectId);
  return { status: "done", reason: res.outcome };
}

/** 문제가 있으면 일감(kind routine)을 하나 만든다 - 같은 점검·같은 문제 목록은 한 번만(외부 참조로 중복 방지). */
function routineWork(app: App, p: Project, r: Routine, out: CheckOut): string {
  const ref = `routine:${r.id}:${sha256hex(out.problems.join("\n")).slice(0, 12)}`;
  const hit = one<{ id: string }>(app.db, "SELECT id FROM work_items WHERE project_id = ? AND source = 'local' AND external_ref = ?", p.id, ref);
  if (hit !== undefined) return hit.id;
  return createWork(
    app,
    { projectId: p.id, title: `정기 점검(${ROUTINE_LABEL[r.kind]}): 문제 ${out.problems.length}건`, body: clean(out.problems.join("\n"), 20_000), kind: "routine", priority: "P3", externalRef: ref },
    "heartbeat",
  ).id;
}

async function doRoutine(app: App, w: Wake): Promise<Done> {
  const t = w.target as { routineId: string };
  let r: Routine;
  try {
    r = getRoutine(app, t.routineId);
  } catch {
    return skip(app, w, "routine_off", "정기 점검이 없어졌어요");
  }
  if (!r.enabled) return skip(app, w, "routine_off", "정기 점검이 꺼졌어요");
  const p = getProject(app, r.projectId);
  if (r.kind === "custom") {
    // 정책 명령은 저장소 코드 실행이다 - 무인 실행 조건·ESTOP 을 거친다.
    const adm = admit(app, { kind: "routine", trigger: w.trigger, agentId: w.agentId, projectId: p.id });
    if (!adm.ok) {
      say(app, { projectId: p.id, kind: "heartbeat.routine", severity: "warn", title: `${p.name}: 정기 점검(정책 명령)을 건너뛰었어요`, body: adm.reason, ref: "#/heartbeat", dedupeKey: `hb:routine-skip:${w.id}` });
      return skip(app, w, adm.code, adm.reason);
    }
  } else if (w.trigger === "auto" && estopState(app.home).on) return skip(app, w, "ESTOP", "모두 멈춤 중");
  const target = routineTarget(p);
  if (r.kind === "custom" && target !== null) {
    // 감시 가지 머리가 사람이 받은 바깥 변경(PR·MR, ORB-5)의 코드면 정책 명령을 돌리지 않는다 - 정기 점검은 사람이 그 head 를 믿는다고 확인할 수 없다.
    const ext = (await externalHeadOf(app, { repoRoot: target.repo.rootCommit, commit: target.commit, tree: treeOf(target.repo.path, target.commit) }));
    if (ext !== null) {
      const why = `${target.branch} 의 머리 ${target.commit.slice(0, 12)} 는 바깥 변경 ${ext.display} 의 코드예요 - 정기 점검은 바깥 코드를 돌리지 않아요`;
      say(app, { projectId: p.id, kind: "heartbeat.routine", severity: "warn", title: `${p.name}: 바깥 변경 코드라 정기 점검(정책 명령)을 건너뛰었어요`, body: why, ref: "#/heartbeat", dedupeKey: `hb:routine-external:${w.id}` });
      return skip(app, w, "external_head", why);
    }
    // 외부 head의 비동기 확인 동안 ESTOP·예산·무인 실행 조건이 바뀔 수 있다.
    const latest = admit(app, { kind: "routine", trigger: w.trigger, agentId: w.agentId, projectId: p.id });
    if (!latest.ok) return skip(app, w, latest.code, latest.reason);
  }
  const run = startRun(app, { kind: "routine", agentId: w.agentId, projectId: p.id, leaseSec: RUN_LEASE_SEC, refs: { wakeId: w.id, routineId: r.id } });
  setWakeRun(app, w.id, run.id);
  try {
    const out: CheckOut =
      target === null
        ? { outcome: "no-repo", summary: "점검할 저장소·브랜치가 없어요", problems: [], details: [] }
        : r.kind === "deps"
          ? await depsCheck(target.repo.path, target.commit)
          : r.kind === "secrets"
            ? await secretsCheck(target.repo.path, secretValues(app.env))
            : r.kind === "docs"
              ? await docsCheck(target.repo.path, target.commit)
              : await customCheck(app, target.repo, target.commit, r.command as string);
    // 점검 결과 글(파일 이름·명령 출력)은 저장소에서 온 자료다 - 토큰 모양·이 PC 의 비밀 값을 가린 뒤에만 기록·일감·알림에 남긴다.
    // 실패 글도 같다 - 재시도 wake·run 오류·알림으로 나가기 전에 가린다(Codex r2).
    const hide = (x: string): string => hideSecrets(app, x);
    if (out.outcome === "error") throw new Transient(hide(`${out.summary} ${out.details.join(" ")}`.trim()));
    out.summary = hide(out.summary);
    out.problems = out.problems.map(hide);
    out.details = out.details.map(hide);
    recordRoutineResult(app, r.id, { outcome: out.outcome, summary: out.summary, problems: out.problems, at: app.now().toISOString() });
    const workId = out.problems.length > 0 ? routineWork(app, p, r, out) : null;
    endRun(app, run.id, { status: "succeeded", outcome: out.outcome, summary: out.summary.slice(0, 500), refs: { wakeId: w.id, routineId: r.id, ...(workId === null ? {} : { workItemId: workId }) } });
    say(app, {
      projectId: p.id,
      kind: "heartbeat.routine",
      severity: out.problems.length > 0 ? "warn" : "info",
      title: `${p.name}: 정기 점검(${ROUTINE_LABEL[r.kind]}) - ${out.summary}`,
      body: [...out.problems, ...out.details].join("\n"),
      ref: workId === null ? "#/heartbeat" : `#/work/${workId}`,
      dedupeKey: `hb:routine:${w.id}`,
    });
    finishWake(app, w.id, "done", { outcome: out.outcome });
    clearStrikes(app, p.id);
    return { status: "done", reason: out.outcome };
  } catch (e) {
    endRun(app, run.id, { status: "failed", outcome: "error", error: errText(app, e) });
    throw e;
  }
}

/** 실패·점검 글에서 토큰 모양과 이 PC 의 비밀 값을 가린다(기록·알림으로 나가는 글). */
const hideSecrets = (app: App, s: string): string => outputMasker(secretValues(app.env))(s);

function strikeProject(app: App, projectId: string, agentId: string | null, reason: string, atLeast = 0): void {
  const s = addStrike(app, projectId, reason);
  const strikes = Math.max(s.strikes, atLeast);
  if (strikes < STUCK_AFTER) return;
  const lead = agentId ?? leadOf(app, projectId)?.id ?? null;
  if (lead === null) return;
  const card = raiseStuck(app, projectId, lead, strikes, reason);
  say(app, { projectId, kind: "heartbeat.stuck", severity: "urgent", title: card.title, body: `${STUCK_HOLD}: ${reason}`, ref: `#/approvals/${card.id}`, dedupeKey: `hb:stuck:${card.id}` });
}

/** 실패 처리 - 일시 실패면 30초(+흔들기) 뒤 재시도 wake 를 접수하고, 소진되면 막힘 횟수를 올린다. 규칙상 실패는 다시 하지 않는다. */
function handleFailure(app: App, w: Wake, e: unknown): Done {
  const msg = errText(app, e);
  const transient = transientOf(e);
  finishWake(app, w.id, "failed", { outcome: transient ? (w.work === "pickup" && w.attempt >= MAX_RETRIES ? "transient:hold" : "transient") : "error", error: msg });
  if (transient && w.attempt < MAX_RETRIES) {
    const attempt = w.attempt + 1;
    const root = w.parentId ?? w.id;
    enqueueWake(app, {
      agentId: w.agentId,
      projectId: w.projectId,
      source: "retry",
      work: w.work,
      reason: `다시 시도 ${attempt}/${MAX_RETRIES}: ${msg.slice(0, 120)}`,
      key: ["retry", w.projectId ?? "-", root, String(attempt)],
      target: w.target,
      trigger: w.trigger,
      notBefore: new Date(app.now().getTime() + retryDelayMs(w.id)),
      attempt,
      parentId: root,
    });
    return { status: "failed", reason: "retry-queued" };
  }
  let pname = "하트비트";
  try {
    if (w.projectId !== null) pname = getProject(app, w.projectId).name;
  } catch {
    /* 프로젝트가 없어졌다 */
  }
  say(app, { projectId: w.projectId, kind: "heartbeat.failed", severity: "warn", title: `${pname}: ${WORK_SUBJECT[w.work]} 끝나지 못했어요`, body: msg, ref: "#/heartbeat", dedupeKey: `hb:failed:${w.id}` });
  if (transient && w.projectId !== null) strikeProject(app, w.projectId, w.agentId, `재시도 ${MAX_RETRIES}번이 모두 실패: ${msg}`, w.work === "pickup" ? heldPickups(app, w.projectId, String(w.target.workItemId), Number(w.target.pickupVersion ?? w.target.workVersion)).n : 0);
  return { status: "failed", reason: transient ? "retries-exhausted" : "error" };
}

/** 자동 위임의 비동기 종료를 원래 집기에 돌려준다. 수신 중복과 재시작도 같은 wake를 한 번만 닫는다(#67). */
function finishPickupRun(app: App, runId: string): void {
  const r = getRun(app, runId);
  if (r.kind !== "delegate" || r.refs.trigger !== "auto" || typeof r.refs.wakeId !== "string" || typeof r.refs.workVersion !== "number") return;
  tx(app.db, () => {
    const w = getWake(app, r.refs.wakeId as string);
    if (w.work !== "pickup" || w.status !== "claimed" || w.projectId !== r.projectId || w.target.workItemId !== r.workItemId || w.target.workVersion !== r.refs.workVersion || (w.runId !== null && w.runId !== r.id)) return;
    const work = getWork(app, r.workItemId as string);
    // 리드가 직속 담당의 일감을 집으면 run 은 그 담당 것이다 - 집은 리드(wake)와 일한 담당(run)을 같은 집기로 본다(ORB-300 Codex r1). GUARD:orb300-run-owner
    if (!pickupRunOwner(app, w.agentId, r.agentId, work)) return;
    const reaped = r.outcome === "orphaned" || r.outcome === "lease-expired";
    setWakeRun(app, w.id, r.id);
    if (r.status === "running") return; // wake 쪽 주인이 사라져도 아직 도는 run의 연결과 잠금은 유지한다.
    if (reaped && work.checkoutRunId === r.id) return; // 연결을 남겨 reapRuns가 체크아웃을 놓은 뒤 틱에서 다시 받는다.
    if (r.refs.retryable === true || reaped) {
      if (work.status !== "todo" || work.checkoutRunId !== null || work.version !== (r.refs.workVersion as number) + 2 || work.assigneeAgentId !== r.agentId) {
        skip(app, w, "stale", "위임하는 중에 이슈나 담당이 바뀌었어요");
        return;
      }
      handleFailure(app, { ...w, target: { ...w.target, workVersion: work.version, pickupVersion: w.target.pickupVersion ?? w.target.workVersion } }, new Transient(r.error ?? r.outcome ?? "위임 일시 실패"));
    } else if (r.status === "succeeded" && r.outcome === "candidate" && work.status === "in_review") {
      finishWake(app, w.id, "done", { outcome: r.outcome });
      if (w.projectId !== null) clearStrikes(app, w.projectId);
    } else if (r.status === "cancelled" && r.outcome === "cancelled") {
      skip(app, w, "cancelled", "사람이 위임을 멈췄어요");
    } else {
      const msg = errText(app, r.error ?? r.outcome ?? "위임 종료를 확인하지 못했어요");
      finishWake(app, w.id, "failed", { outcome: "unconfirmed:hold", error: msg });
      if (r.status === "held" && work.status === "blocked") return; // 영구 실패는 막힌 일감으로 사람이 본다.
      if (w.projectId !== null && w.agentId !== null) {
        const card = raiseStuck(app, w.projectId, w.agentId, streakOf(app, w.projectId).strikes, `종료를 확인하지 못해 자동 재개하지 않음: ${msg}`, r.id);
        say(app, { projectId: w.projectId, kind: "heartbeat.stuck", severity: "urgent", title: card.title, body: `${STUCK_HOLD}: ${msg}`, ref: `#/approvals/${card.id}`, dedupeKey: `hb:stuck:${card.id}` });
      }
    }
  });
}

onRunEnded("heartbeat-pickup", (app, e) => finishPickupRun(app, e.runId));

async function execute(app: App, w: Wake, lookup: WorkerLookup): Promise<Done> {
  try {
    if (w.work === "watch") return await doWatch(app, w);
    if (w.work === "pickup") return await doPickup(app, w, lookup);
    return await doRoutine(app, w);
  } catch (e) {
    try {
      return handleFailure(app, w, e);
    } catch (e2) {
      return { status: "failed", reason: msgOf(e2) };
    }
  }
}

/** 일꾼 찾기 - 제품은 끼우는 지점(hooks.workerOf, 위임 모듈이 등록)을 쓴다. 시험은 가짜 일꾼을 넘길 수 있다(통합본에는 진짜 위임 일꾼이 늘 있다). */
export type WorkerLookup = typeof workerOf;

/** 한 틱. 겹침 막기·잠금은 부르는 쪽(loop.ts 의 tick)이 한다. */
export async function reconcile(app: App, now: Date = app.now(), opts: { workerOf?: WorkerLookup } = {}): Promise<TickReport> {
  const lookup = opts.workerOf ?? workerOf;
  ensureHeartbeat(app);
  const rep: TickReport = { at: now.toISOString(), estop: false, reaped: 0, queued: 0, claimed: 0, results: [], tickTaskErrors: [], errors: [] };
  const step = (what: string, f: () => void): void => {
    try {
      f();
    } catch (e) {
      rep.errors.push(`${what}: ${msgOf(e)}`);
    }
  };
  // ⓪
  const estopAtStart = estopState(app.home).on;
  // ①
  step("실행 회수", () => {
    for (const r of reapRuns(app)) {
      rep.reaped++;
      say(app, { projectId: r.projectId, kind: "heartbeat.reaped", severity: "warn", title: "실행이 끝났다는 신호 없이 멈췄어요.", body: "결과는 쓰지 않고 실패로 닫았어요.", ref: `#/runs?run=${encodeURIComponent(r.id)}`, dedupeKey: `hb:reaped:${r.id}` });
    }
  });
  step("위임 종료", () => {
    for (const w of claimedWakes(app)) {
      if (w.work !== "pickup") continue;
      let runId = w.runId;
      if (runId === null) {
        // run 의 주인은 리드가 아니라 직속 담당일 수 있다(ORB-300) - wakeId 로 찾고, 이 집기의 run 인지는 finishPickupRun 의 pickupRunOwner 가 가린다. GUARD:orb300-recover-run
        runId = one<{ id: string }>(app.db, `SELECT id FROM runs WHERE kind = 'delegate' AND project_id = ? AND work_item_id = ? AND json_extract(refs, '$.wakeId') = ? ORDER BY rowid DESC LIMIT 1`, w.projectId, String(w.target.workItemId), w.id)?.id ?? null;
      }
      if (runId !== null) finishPickupRun(app, runId);
    }
  });
  step("wake 회수", () => reapWakes(app, now, rep));
  // ③
  let projects: Project[] = [];
  step("프로젝트 읽기", () => {
    projects = listProjects(app);
  });
  for (const p of projects) precheck(app, p, now, rep, lookup);
  // ④
  rep.tickTaskErrors = await runTickTasks(app, now);
  // ⑤ - 집기 직전에 ESTOP 을 다시 본다(틱 사이에 생겼을 수 있다).
  const estopOn = estopAtStart || estopState(app.home).on;
  rep.estop = estopOn;
  let claimed: Wake[] = [];
  step("집기", () => {
    // 이번 틱에 접수한 wake 도 이번에 집는다 - 접수 시각(app.now)이 틱 시작보다 늦을 수 있다.
    claimed = claimDue(app, new Date(Math.max(now.getTime(), app.now().getTime())), estopOn);
  });
  rep.claimed = claimed.length;
  // ⑥⑦ - 프로젝트마다 하나씩, 서로 다른 프로젝트는 함께 돈다.
  await Promise.all(
    claimed.map(async (w) => {
      const d = await execute(app, w, lookup);
      rep.results.push({ wakeId: w.id, projectId: w.projectId, work: w.work, status: d.status, reason: d.reason });
    }),
  );
  step("틱 기록", () => setMeta(app, "last_tick", { at: rep.at, estop: rep.estop, reaped: rep.reaped, queued: rep.queued, claimed: rep.claimed, errors: rep.errors.slice(0, 5) }));
  if (rep.queued + rep.claimed + rep.reaped > 0) app.bus.emit("heartbeat", {});
  return rep;
}

/** 사람이 담당 에이전트를 깨운다 - 지금 그 프로젝트의 감시 브랜치 머리를 검사한다(사람이 시킨 일: trigger human, 무인 실행 조건과 무관). 다음 틱이 집는다. */
export function manualWake(app: App, agentId: string, by: string, reason?: unknown): Wake {
  ensureHeartbeat(app);
  const agent = getAgent(app, agentId);
  if (agent.status === "retired") throw new OrbitError("CONFLICT", "은퇴한 에이전트는 깨우지 않아요");
  if (agent.projectId === null) throw new OrbitError("BAD_INPUT", "담당 프로젝트가 없는 에이전트예요");
  const p = getProject(app, agent.projectId);
  const target = routineTarget(p);
  if (target === null) throw new OrbitError("BAD_INPUT", "이 프로젝트에는 지켜볼 저장소·브랜치가 없어요");
  const why = optText(reason, "깨우는 이유", { max: 200 }) ?? "사람이 깨움";
  const tree = treeOf(target.repo.path, target.commit);
  const prev = one<Head>(app.db, "SELECT commit_id, tree FROM heartbeat_heads WHERE project_id = ? AND root_commit = ? AND branch = ?", p.id, target.repo.rootCommit, target.branch);
  const base = prev !== undefined && prev.commit_id !== target.commit ? prev.commit_id : undefined;
  const trigger: Trigger = "human";
  const { wake } = enqueueWake(app, {
    agentId: agent.id,
    projectId: p.id,
    source: "manual",
    work: "watch",
    reason: why,
    key: ["manual", p.id, agent.id, newId("m", app.now())],
    target: { root: target.repo.rootCommit, branch: target.branch, head: target.commit, ...(base === undefined ? {} : { base }), tree, by },
    trigger,
  });
  audit(app, by, "heartbeat.wake", wake.id, { agentId: agent.id, projectId: p.id });
  return wake;
}
