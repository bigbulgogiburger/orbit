// 리드 스스로 집기의 대상(ORB-300 Z-05) - 담당이 없거나 리드 자신, 또는 리드의 직속 에이전트가 담당인 할 일.
// 관측이 만든 일감은 수리 담당(ops)이 정해져 있어 예전 규칙(빈 담당·리드만)으로는 끝내 집히지 않았다. 담당은 바꾸지 않는다 -
// 착수 카드는 그 담당이 일하는 카드로 나간다. 일감 화면은 같은 규칙으로 '누가 집는지 / 왜 안 집는지'를 말한다.
import type { App } from "../core/app.ts";
import { ensureAudit } from "../core/audit.ts";
import { maskOrbitAuth } from "../core/auth-secrets.ts";
import { all, one } from "../core/db.ts";
import { josa } from "../core/josa.ts";
import { type Agent, canWork, getAgent, leadOf } from "../org/agents.ts";
import { type ProjectRepo, getProject } from "../org/projects.ts";
import { type WorkItem, listWork, waitingOn } from "../org/work.ts";
import { deleteMeta, ensureHeartbeat, getMeta, setMeta, stateKeyOf } from "./store.ts";

function agentOrNull(app: App, id: string): Agent | null {
  try {
    return getAgent(app, id);
  } catch {
    return null;
  }
}

/** 대화 위임이 만든 이슈를 위임 시작이 끝날 때까지 자동 집기에서 빼는 기한(#546). 표지를 지우기 전에 프로세스가 죽으면 이 기한이 풀어 준다. */
export const PICKUP_STARTING_MS = 10 * 60_000;
/** 이 프로세스에서 지금 위임을 시작하는 이슈 - 요청이 살아 있는 동안은 기한이 지나도 표지를 지킨다(Codex 리뷰). 다른 프로세스는 DB 표지와 기한만 본다. */
const STARTING_HERE = new Set<string>();
const PICKUP_STARTING = "대화에서 위임을 시작하는 중이에요";
const startingKey = (workItemId: string): string => `pickup-starting:${workItemId}`;

/**
 * 대화 「위임」이 만든 이슈에 '위임 시작 중' 표지를 단다(#546) - 이슈를 만드는 덩어리 안에서 불러, 이슈가 보이는 순간부터 담당이 집어
 * 시작 카드 · 알림을 내지 않게 한다. 덩어리 밖에서 ensureHeartbeat 를 먼저 불러 둔다(덩어리 안에서 표를 만들지 않게).
 */
export function holdPickupWhileStarting(app: App, workItemId: string): void {
  STARTING_HERE.add(workItemId);
  setMeta(app, startingKey(workItemId), { until: new Date(app.now().getTime() + PICKUP_STARTING_MS).toISOString() });
}

/** 위임 시작이 끝나면(시작 · 보류 · 거절 모두) 표지를 지운다 - 그 뒤는 보통 이슈처럼 집기 대상이다. */
export function releasePickupHold(app: App, workItemId: string): void {
  STARTING_HERE.delete(workItemId);
  deleteMeta(app, startingKey(workItemId));
}

/** 위임 시작 중인가 - 이 프로세스가 시작하는 중이거나, DB 표지가 기한 안에 있다. */
function startingNow(app: App, workItemId: string): boolean {
  if (STARTING_HERE.has(workItemId)) return true;
  const v = getMeta<{ until?: unknown }>(app, startingKey(workItemId));
  return typeof v?.until === "string" && Date.parse(v.until) > app.now().getTime();
}

/** 이 리드가 스스로 집을 수 있는 담당인가 - 없음·리드 자신·리드 직속. */
export function pickupCovers(app: App, lead: Agent, w: Pick<WorkItem, "assigneeAgentId">): boolean {
  if (w.assigneeAgentId === null || w.assigneeAgentId === lead.id) return true;
  return agentOrNull(app, w.assigneeAgentId)?.reportsTo === lead.id;
}

/** 집으면 실제로 일할 에이전트 - 담당이 있으면 그 담당, 없으면 리드. */
export const pickupWorker = (lead: Agent, w: Pick<WorkItem, "assigneeAgentId">): string => w.assigneeAgentId ?? lead.id;

/**
 * 이 run 이 이 집기(wake)의 일인가 - 리드 자신이 일했거나, 리드가 집은 직속 담당(지금 일감의 담당)이 일했을 때만.
 * 담당이 그 사이 바뀌었으면 맞지 않는다(그 run 의 종료로 리드의 집기를 닫지 않는다).
 */
export function pickupRunOwner(app: App, wakeAgentId: string | null, runAgentId: string | null, w: Pick<WorkItem, "assigneeAgentId">): boolean {
  if (wakeAgentId === null || runAgentId === null) return false;
  if (runAgentId === wakeAgentId) return true;
  return w.assigneeAgentId === runAgentId && agentOrNull(app, runAgentId)?.reportsTo === wakeAgentId;
}

/**
 * total 은 막히거나 취소된 집기 수로, 다시 접수할 열쇠에 쓰여요. n·last 는 :reset 되지 않은 막힘 기록만 세어요.
 */
export function heldPickups(app: App, projectId: string, workItemId: string, version: number): { total: number; n: number; last: string | null } {
  const h = one<{ total: number; n: number; last: string | null }>(
    app.db,
    `SELECT COUNT(*) AS total, COUNT(CASE WHEN outcome LIKE '%:hold' THEN 1 END) AS n, MAX(CASE WHEN outcome LIKE '%:hold' THEN COALESCE(ended_at, at) END) AS last
       FROM wakes WHERE work = 'pickup' AND project_id = ? AND json_extract(target, '$.workItemId') = ? AND COALESCE(json_extract(target, '$.pickupVersion'), json_extract(target, '$.workVersion')) = ?
        AND (outcome LIKE '%:hold' OR outcome LIKE '%:hold:reset' OR (status = 'skipped' AND skip_reason = 'cancelled'))`,
    projectId, workItemId, version,
  );
  return { total: Number(h?.total ?? 0), n: Number(h?.n ?? 0), last: h?.last ?? null };
}

/** checkout/finish만으로 오른 판은 같은 집기다. 중간에 사람이 고쳤으면 +2가 아니므로 새 판이다(#67). */
export function pickupVersion(app: App, projectId: string, workItemId: string, version: number): number {
  const prior = one<{ version: number }>(app.db,
    `SELECT COALESCE(json_extract(w.target, '$.pickupVersion'), json_extract(w.target, '$.workVersion')) AS version
       FROM wakes w JOIN runs r ON r.id = w.run_id
      WHERE w.work = 'pickup' AND w.project_id = ? AND r.work_item_id = ? AND r.kind = 'delegate' AND r.status <> 'running'
        AND json_extract(r.refs, '$.workVersion') = ? AND json_extract(w.target, '$.workVersion') = json_extract(r.refs, '$.workVersion')
      ORDER BY w.rowid DESC LIMIT 1`, projectId, workItemId, version - 2);
  return prior !== undefined && Number.isSafeInteger(prior.version) && prior.version > 0 ? prior.version : version;
}

/** 저장소를 정하지 못한 이슈의 이유(위임의 보류 이유와 같은 말 - 위임 모듈은 읽지 않는다). */
export const PICKUP_REPO_UNSET = "어느 저장소 일인지 정해 주세요 - 이슈에서 저장소를 골라 주세요";

/** 이 판으로 가져가서 낸 시작 카드가 시작 없이 끝난 이슈의 이유(ORB-319 · #536-6). */
const PICKUP_SPENT = "이미 한 번 가져가서 낸 시작 카드가 시작 없이 끝났어요. 만료나 거절, 보류로 끝나서 같은 내용으로는 다시 내지 않아요. 이슈를 고치면 다시 가져가요";
const PICKUP_STOPPED = "사람이 멈춰서 자동으로 다시 시작하지 않아요. 다시 하려면 「담당에게 위임」을 눌러 주세요";
const PERSON_CANCEL = "action = 'delegate.cancel' AND actor LIKE 'person:%'";

/** 마지막 위임은 삽입 순서로 골라 시계가 뒤로 가도 새 위임을 봐요. 취소의 주체는 감사 줄로 확인해요. */
function stoppedByPerson(app: App, w: WorkItem): boolean {
  try {
    ensureAudit(app);
    const latest = one<{ id: string; status: string }>(app.db,
      `SELECT id, status FROM runs WHERE project_id = ? AND work_item_id = ? AND kind = 'delegate'
       ORDER BY rowid DESC LIMIT 1`,
      w.projectId, w.id);
    if (latest?.status !== "cancelled") return false;
    return one<{ found: number }>(app.db,
      `SELECT 1 AS found FROM audit WHERE subject = ? AND ${PERSON_CANCEL} LIMIT 1`,
      latest.id) !== undefined;
  } catch {
    return true; // 중단 이력을 확인할 수 없으면 자동으로 시작하지 않는다.
  }
}

/** 개요는 프로젝트의 할 일과 각 할 일의 최신 위임을 한 번에 확인해요. null 은 중단 이력을 못 읽은 상태예요. */
function stoppedWorkIds(app: App, projectId: string): Set<string> | null {
  try {
    ensureAudit(app);
    const rows = all<{ work_item_id: string }>(app.db,
      `SELECT latest.work_item_id FROM (
         SELECT r.id, r.work_item_id, r.status,
                ROW_NUMBER() OVER (PARTITION BY r.work_item_id ORDER BY r.rowid DESC) AS rank
           FROM runs r JOIN work_items w ON w.id = r.work_item_id AND w.project_id = r.project_id
          WHERE r.project_id = ? AND r.kind = 'delegate' AND w.status = 'todo'
       ) latest
       WHERE latest.rank = 1 AND latest.status = 'cancelled'
         AND EXISTS (SELECT 1 FROM audit WHERE subject = latest.id AND ${PERSON_CANCEL})`, projectId);
    return new Set(rows.map((row) => row.work_item_id));
  } catch {
    return null;
  }
}

export type StoppedPickup = { count: number; first: { id: string; title: string } };

/** 하트비트 프로젝트 줄에 이 담당이 가져올 범위의 중단된 할 일만 센다. */
export function stoppedPickupSummary(app: App, projectId: string, lead: Agent): StoppedPickup | null {
  const stopped = stoppedWorkIds(app, projectId);
  if (stopped?.size === 0) return null;
  const page = 200;
  let summary: StoppedPickup | null = null;
  for (let offset = 0; ; offset += page) {
    const rows = listWork(app, { projectId, status: "todo", limit: page, offset });
    for (const w of rows) {
      if (w.checkoutRunId !== null || (stopped !== null && !stopped.has(w.id)) || !pickupCovers(app, lead, w)) continue;
      if (summary === null) summary = { count: 1, first: { id: w.id, title: maskOrbitAuth(app, w.title) } };
      else summary.count++;
    }
    if (rows.length < page) return summary;
  }
}

/**
 * 자동 집기가 이 이슈를 건너뛰는 이유 - 사람이 위임을 멈췄거나, 앞 이슈를 기다리거나, 저장소를 정할 수 없는 경우.
 * 저장소 선택은 위임(repoFor)과 같은 규칙이다. 저장소가 없는 프로젝트에서는 저장소 때문에 건너뛰지 않는다.
 */
export function pickupBlocked(app: App, w: WorkItem, repos: readonly Pick<ProjectRepo, "rootCommit">[]): { code: "waiting_on" | "repo_unset" | "stopped_by_person"; why: string } | null {
  if (stoppedByPerson(app, w)) return { code: "stopped_by_person", why: PICKUP_STOPPED }; // GUARD:orb522-stopped
  if (w.dependsOn.length > 0) {
    const waiting = waitingOn(app, w);
    if (waiting.length > 0) return { code: "waiting_on", why: `먼저 끝나야 할 이슈가 있어요: ${waiting[0]!.title.slice(0, 120)}${waiting.length > 1 ? ` 외 ${waiting.length - 1}개` : ""}` };
  }
  if (repos.length === 0) return null;
  const picked = w.repoRoot ?? "";
  if (picked !== "" ? !repos.some((r) => r.rootCommit === picked) : repos.length > 1) return { code: "repo_unset", why: PICKUP_REPO_UNSET };
  return null;
}

export type PickupCandidate = { work: WorkItem; revision: number; held: { total: number; n: number; last: string | null }; key: string[] };

/** 막힘이나 취소로 끝난 집기 수를 열쇠에 넣어 같은 판에서도 다시 접수해요. 사람 중단은 후보 확인에서 막아요. */
function pickupCandidate(app: App, projectId: string, w: WorkItem): PickupCandidate {
  const revision = pickupVersion(app, projectId, w.id, w.version);
  const held = heldPickups(app, projectId, w.id, revision);
  return { work: w, revision, held, key: ["pickup", projectId, w.id, String(revision), ...(held.total > 0 ? [`again-${held.total}`] : [])] };
}

/**
 * 이 판으로 집기가 이미 끝난 일감인가(ORB-319) - 같은 열쇠의 집기가 끝났고(done) 그 일감의 착수 카드가 더 결정·적용을 기다리지 않는다(만료·거절·적용).
 * 같은 열쇠는 다시 접수되지 않으니(enqueueWake ON CONFLICT) 이런 일감에 머물면 뒤 일감이 영원히 굶는다. 다시 집는 건 지금 규칙 그대로 - 판이 바뀌거나(새 열쇠) 사람이 맡길 때.
 * 확인하다 오류가 나면 끝나지 않은 것으로 본다(예전처럼 그 일감에서 기다림).
 */
function pickupSpent(app: App, c: PickupCandidate): boolean {
  try {
    const wake = one<{ status: string }>(app.db, "SELECT status FROM wakes WHERE state_key = ?", stateKeyOf(c.key));
    if (wake?.status !== "done") return false;
    const live = one<{ x: number }>(app.db, "SELECT 1 AS x FROM approvals WHERE kind = 'delegate-start' AND subject_key = ? AND status IN ('open', 'answered') LIMIT 1", c.work.id);
    return live === undefined;
  } catch {
    return false;
  }
}

/**
 * 리드가 다음에 집을 할 일 - 우선순위(P1→P4)·SLA 기한 순(listWork 정렬)으로 아무도 안 집었고 이 리드가 집을 수 있는 담당인 할 일 중,
 * 이 판으로 집기가 이미 끝난 것은 건너뛴 첫 하나(한 틱에 하나). 일감 화면도 같은 함수로 '다음 틱에 집는지'를 말한다.
 */
export function nextPickup(app: App, projectId: string, lead: Agent, page = 200): PickupCandidate | null {
  ensureHeartbeat(app); // 일감 화면은 하트비트가 한 번도 돌기 전에도 묻는다
  // 끝난 집기는 할 일로 남아 앞자리를 차지하므로 한 쪽(page)만 보면 그 뒤가 다시 굶는다 - 끝까지 넘겨 본다(Codex r1). GUARD:orb319-page-all
  const repos = getProject(app, projectId).repos;
  for (let offset = 0; ; offset += page) {
    const rows = listWork(app, { projectId, status: "todo", limit: page, offset });
    for (const w of rows) {
      if (w.checkoutRunId !== null || !pickupCovers(app, lead, w)) continue; // GUARD:orb300-direct-report
      if (startingNow(app, w.id)) continue; // 대화 위임이 시작하는 중인 이슈(#546) GUARD:orb546-skip
      if (pickupBlocked(app, w, repos) !== null) continue; // 사람 중단·앞 이슈 기다림·저장소 미정이면 다음 후보를 본다
      const c = pickupCandidate(app, projectId, w);
      if (!pickupSpent(app, c)) return c; // GUARD:orb319-skip-spent
    }
    if (rows.length < page) return null;
  }
}

/**
 * 이 일감 앞에서 먼저 집힐 할 일 수 - nextPickup 과 같은 순서·같은 거르기로 센다(ORB-329 덧붙임 3: '앞 일감 하나'만 말해 바로 다음처럼 읽혔다).
 * 이 일감에 닿기 전까지 센 수. 끝까지 못 만나면(걸러짐) null.
 */
export function pickupAhead(app: App, projectId: string, lead: Agent, workId: string, page = 200): number | null {
  ensureHeartbeat(app);
  let ahead = 0;
  const repos = getProject(app, projectId).repos;
  for (let offset = 0; ; offset += page) {
    const rows = listWork(app, { projectId, status: "todo", limit: page, offset });
    for (const w of rows) {
      if (w.checkoutRunId !== null || !pickupCovers(app, lead, w) || pickupBlocked(app, w, repos) !== null || startingNow(app, w.id)) continue;
      if (w.id === workId) return ahead;
      if (!pickupSpent(app, pickupCandidate(app, projectId, w))) ahead++; // GUARD:orb329-pickup-ahead
    }
    if (rows.length < page) return null;
  }
}

/** 이슈를 맡은 에이전트가 쉬는 이유(#537-5) - 멈춤 · 은퇴 · 막힘(holds)을 쉬운 말로. 막힘 코드는 글에 넣지 않는다. 화면이 앞에 '스스로 가져가지 않아요 - ' 를 붙이므로 이유만 말한다. */
/** 쉬는 담당의 상태 문장(약속 없음) - 다른 이유와 겹칠 때 그대로 붙인다. */
function restingState(a: Agent): string {
  const who = `이 이슈를 맡은 에이전트 ${a.name}${josa(a.name, "이", "가")}`;
  return a.status === "retired" ? `${who} 은퇴했어요` : a.status !== "active" ? `${who} 멈춰 있어요` : `${who} 막혀 있어요`;
}
function restingWhy(a: Agent): string {
  const next = a.status === "retired" ? "이슈의 담당을 바꾸면 가져가요" : a.status !== "active" ? "다시 시작하면 가져가요" : "막힘이 풀리면 가져가요";
  return `${restingState(a)}. ${next}`;
}

/** after: 이 일감보다 먼저 집을 할 일(있으면) - 한 틱에 하나라 '다음 틱'이 아니라 그 일감 다음 차례다(ORB-319). ahead: 그 앞에 있는 할 일 수(첫 차례 포함). */
export type PickupStatus = { by: string | null; why: string | null; after?: { id: string; title: string; ahead?: number } };
/**
 * 일감 화면용 - 할 일이고 아무도 안 집었을 때만. by: 스스로 집을 리드, why: 스스로 집지 않는 이유(그러면 사람이 「담당에게 맡기기」).
 * 집는다고 바로 시작하는 것은 아니다(무인 조건·예산·카드는 따로) - 그건 집은 뒤 깨우기 줄·착수 카드가 말한다.
 * '다음 틱에 집어요'는 하트비트와 같은 함수(nextPickup)가 이 일감을 고를 때만 - 이 판으로 집기가 끝났거나 앞 일감이 있으면 그 사실을 말한다(ORB-319).
 */
export function pickupStatus(app: App, w: WorkItem): PickupStatus | null {
  if (w.status !== "todo" || w.checkoutRunId !== null) return null;
  if (startingNow(app, w.id)) return { by: null, why: PICKUP_STARTING }; // #546
  const blocked = pickupBlocked(app, w, getProject(app, w.projectId).repos);
  if (blocked?.code === "stopped_by_person") return { by: null, why: blocked.why };
  const lead = leadOf(app, w.projectId);
  if (lead === null) return { by: null, why: "이 프로젝트에 담당 에이전트가 없어요" };
  // '담당'만 쓰면 이슈를 맡은 에이전트와 헷갈린다(r1 J5-1) - 프로젝트의 담당 에이전트라고 풀어 쓴다
  if (!lead.autoPickup) return { by: null, why: `이 프로젝트의 담당 에이전트 ${lead.name} 의 '새 이슈 스스로 가져오기'가 꺼져 있어요` };
  if (!canWork(lead)) return { by: null, why: `이 프로젝트의 담당 에이전트(${lead.name})가 지금 쉬는 중이에요` };
  if (!pickupCovers(app, lead, w)) return { by: null, why: `이 이슈에 배정된 에이전트가 프로젝트 담당 에이전트 ${lead.name} 의 직속이 아니에요` };
  // 일할 에이전트(직속 담당)가 쉬면 일꾼이 매번 건너뛴다(start-card 의 canWork) - '가져가요'를 약속하지 않고 쉬는 이유를 말한다(#537-5).
  const worker = pickupWorker(lead, w);
  const resting = worker === lead.id ? null : agentOrNull(app, worker);
  const restingNow = resting !== null && !canWork(resting) ? resting : null;
  // 앞 이슈를 기다리거나 저장소를 못 정하면 스스로 집지 않는다 - 그 이유를 이슈 화면에 보인다(#469·#471).
  // 담당도 쉬면 '그 이슈가 끝나면 가져가요'는 거짓 약속이다 - 약속 없이 두 사실만 말한다(Codex r1 델타).
  if (blocked !== null) {
    // 이 판의 집기가 이미 끝났으면 앞 이슈가 끝나도 같은 판은 다시 집지 않는다 - '그 이슈가 끝나면 가져가요' 대신 두 사실을 함께 말한다(ORB-542).
    if (blocked.code === "waiting_on") {
      ensureHeartbeat(app);
      if (pickupSpent(app, pickupCandidate(app, w.projectId, w))) return { by: null, why: `${blocked.why}. ${PICKUP_SPENT}` }; // GUARD:orb542-wait-spent
    }
    if (restingNow !== null) return { by: null, why: `${blocked.why}. ${restingState(restingNow)}` };
    return { by: null, why: blocked.code === "waiting_on" ? `${blocked.why}. 그 이슈가 끝나면 가져가요` : blocked.why };
  }
  ensureHeartbeat(app);
  if (pickupSpent(app, pickupCandidate(app, w.projectId, w))) // GUARD:orb319-status-spent
    return { by: null, why: PICKUP_SPENT };
  // 쉬는 담당의 '다시 시작하면 가져가요'는 이미 낸 시작 카드가 끝난 이슈(위)보다 뒤다 - 다시 시작해도 가져가지 않는 이슈에 약속하지 않는다.
  if (restingNow !== null) return { by: null, why: restingWhy(restingNow) };
  const next = nextPickup(app, w.projectId, lead);
  if (next !== null && next.work.id !== w.id) {
    const ahead = pickupAhead(app, w.projectId, lead, w.id);
    return { by: lead.id, why: null, after: { id: next.work.id, title: next.work.title, ...(ahead !== null && ahead > 1 ? { ahead } : {}) } }; // GUARD:orb319-status-after
  }
  return { by: lead.id, why: null };
}
