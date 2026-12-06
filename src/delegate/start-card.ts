// 위임 착수 카드(delegate-start)·대기열·하트비트 일꾼 - 집기(autoPickup)와 착수를 나눈다(spec §5.3, D-024).
//  · 일꾼(registerWorker "delegate"): 하트비트가 집은 일감을 받는다. 에이전트 autoStart 가 켜졌고 일감 출처가 허용되면(사람이 Orbit 에서 만든
//    local 일감, 만든 사람이 approver·owner) 바로 시작(trigger auto - 무인 실행 조건·예산·ESTOP 입장 검사 그대로). 아니면 착수 카드만 낸다.
//  · 착수 카드: 대상 스냅샷 {agentId, workItemId, workVersion, baseCommit, baseRef, brain, brainFingerprint, repoRoot} 에 묶인다. 그 사이 하나라도 바뀌면 낡음.
//    기본 브랜치 이름(baseRef)은 같은 커밋을 가리키는 다른 브랜치로 바꿔도 낡음이다(#545). 칸이 없는 옛 카드는 이름을 보지 않는다.
//    단 모니터링 재읽기가 횟수 · 마지막 시각만 바꿔 오른 판은 낡음이 아니다(#529) - 판 차이 = 서버만 쓰는 칸(recountRev) 차이일 때만.
//    적용(apply)은 실행하지 않고 대기열에 한 줄만 넣는다. 틱 작업이 적용된 줄을 집어 trigger human 으로 시작한다 - 한 줄은 한 번만.
//  · 접수만 된 카드로는 시작하지 않는다(효력은 적용된 답만).
import { statSync } from "node:fs";
import { join } from "node:path";
import { type Approval, type ApprovalOption, approvalDeadlinePassed, approvalViewHash, cardIdFor, ensureApprovals, getApproval, issueApproval, registerApprovalKind } from "../approvals/approvals.ts";
import { getBrain } from "../brains/index.ts";
import type { App } from "../core/app.ts";
import { audit } from "../core/audit.ts";
import { maskOrbitAuth } from "../core/auth-secrets.ts";
import { josa } from "../core/josa.ts";
import { all, one, run, tx } from "../core/db.ts";
import { OrbitError, text } from "../core/errors.ts";
import { registerTickTask, registerWorker } from "../core/hooks.ts";
import { notify } from "../notify/notify.ts";
import { type Agent, canWork, getAgent } from "../org/agents.ts";
import { canApprove, getPerson, getProject } from "../org/projects.ts";
import { ensureRuns } from "../org/runs.ts";
import { type WorkItem, getWork, recountOf } from "../org/work.ts";
import { type RepoChoice, SANDBOX_NOTE, agentFor, baseOf, beginDelegate, brainFingerprint, clean, ensureDelegate, mustNotWait, repoFor, WAITING_ON, waitHold } from "./delegate.ts";

export const DELEGATE_START = "delegate-start";

export type StartSnapshot = { agentId: string; workItemId: string; workVersion: number; baseCommit: string; baseRef?: string; brain: string; brainFingerprint: string; repoRoot: string; recountRev?: number };

// 선택지 글은 착수 카드 확인값의 입력이다 - 바꾸면 사람이 이미 거절한 카드를 다시 조른다(proposeDelegateStart). 화면 글은 card-text 표가 바꿔 보인다(ORB-432).
export const START_OPTIONS: readonly ApprovalOption[] = [
  { answer: "approve", label: "시작", effect: "적용하면 착수 대기열에 들어가고, 다음 하트비트 틱에 이 스냅샷 그대로 위임을 시작합니다." },
  { answer: "reject", label: "거절", effect: "거절로 기록합니다. 시작하지 않습니다." },
  { answer: "hold", label: "보류", effect: "보류로만 기록합니다. 시작하지 않습니다." },
];

// 카드 본문의 고지(ORB-145) - 정적 문구다. 프로젝트 장소를 여기서 읽지 않는다(장소가 바뀔 때마다 카드 해시가 바뀌지 않게).
// 착수 카드는 두뇌 실행 승인이지 모델이 쓴 코드를 이 PC 에서 돌리라는 승인이 아니다 - 후보 검사는 검사 직전에 무인 실행 조건을 본다.
// 착수 카드 본문에 들어가 카드 확인값(view hash)의 입력이다 - 바꾸면 이미 거절한 착수 카드를 다시 조른다(179-181줄). 글을 고치려면 화면에서 바꿔 보인다(ORB-432).
export const CHECK_CONDITION_NOTE = "격리 실행 환경이 있으면 그 안에서, 적용된 무인 로컬 실행 허용 카드가 있으면 이 PC 에서 검사해요. 둘 다 없으면 후보를 검사하지 않고 보류한 뒤 알려요.";
/** 일감 종류의 사람 말(화면 ui/src/lib/labels.ts WORK_KIND 와 같은 말). */
const KIND_TEXT: Readonly<Record<string, string>> = { task: "작업", incident: "장애", change: "변경 요청", inquiry: "문의", routine: "정기 점검", alert: "알림" };
/** 일감 상태의 사람 말(화면 ui/src/lib/labels.ts WORK 와 같은 말) - 이유 글에 todo·backlog 원값을 쓰지 않는다(ORB-315). */
const STATUS_TEXT: Readonly<Record<string, string>> = { backlog: "백로그", todo: "할 일", in_progress: "진행 중", in_review: "검토 중", blocked: "막힘", done: "끝", cancelled: "취소" };
const statusText = (status: string): string => `'${STATUS_TEXT[status] ?? "다른"}' 상태`;
const DIAGNOSIS_EXPIRED = "진단하는 동안 이슈가 진행 중이 되어 이 카드를 닫았어요. 진단이 끝나면 다시 물어요.";
export const ESTOP_CARD_NOTE = "모두 멈춤이 켜지면 이 위임은 시작하지 않고, 이미 돌고 있으면 후보 검사 전에 멈춰요.";
/** ESTOP 중이라 적용된 착수 줄을 집지 않고 기다릴 때 대기열 줄 result 에 남기는 고정 문구(화면이 이 값을 보고 안내를 바꾼다). */
export const ESTOP_WAIT = "ESTOP 중 대기 — 모두 멈춤을 풀면 다음 틱에 시작"; // DB delegate_queue.result 에 저장·비교하는 고정 표지 - 바꾸지 않는다(ORB-340)
/**
 * 적용된 착수 줄이 앞 이슈(먼저 끝나야 할 이슈)를 기다려 집지 않고 남을 때 result 에 남기는 고정 표지(#471 리뷰) - 화면이 이 값을 보고 안내를 바꾼다.
 * DB 에 저장·비교하는 값이라 바꾸지 않는다(ui/src/pages/work.tsx 와 글자까지 같다).
 */
export const PREREQ_WAIT = "앞 이슈를 기다려요 - 먼저 끝나야 할 이슈가 끝나면 다음 정기 확인 때 시작해요";

/** 지금 상태의 착수 스냅샷. 일감이 할 일이 아니거나 담당·저장소·두뇌를 정할 수 없으면 던진다. */
export function snapshotFor(app: App, workItemId: string, agentId?: string | null): { snap: StartSnapshot; work: WorkItem; agent: Agent; repo: RepoChoice } {
  const work = getWork(app, workItemId);
  if (work.status !== "todo" || work.checkoutRunId !== null) throw new OrbitError("CONFLICT", work.status === "todo" ? "이미 위임된 이슈예요" : `할 일 상태가 아니에요 - 지금 ${statusText(work.status)}예요`);
  const agent = agentFor(app, work, agentId);
  // 앞 이슈가 끝나지 않았으면 카드를 내지 않는다(#471). 저장소는 이슈에 고른 것(#469) - 여럿인데 안 골랐으면 보류.
  mustNotWait(app, work);
  const repo = repoFor(app, work.projectId, null, work);
  const profile = getBrain(app, agent.brain);
  // 판과 같은 줄에서 읽은 칸(#529) - 새 카드만 싣는다. 판이 그 사이 달라졌으면 카드를 내지 않는다.
  const rc = recountOf(app, work.id);
  if (rc === null || rc.version !== work.version) throw new OrbitError("CONFLICT", "이슈를 읽는 사이 이슈가 바뀌었어요 - 다시 시도해 주세요");
  const snap: StartSnapshot = { agentId: agent.id, workItemId: work.id, workVersion: work.version, baseCommit: baseOf(repo), baseRef: repo.branch, brain: agent.brain, brainFingerprint: brainFingerprint(profile), repoRoot: repo.root, recountRev: rc.recountRev };
  return { snap, work, agent, repo };
}

/**
 * 카드를 낸 뒤 오른 판이 모두 "횟수 · 마지막 시각만 바뀐 모니터링 재읽기"인가(#529). 그 쓰기만 판과 같은 UPDATE 로 칸(recount_rev)을 올리니,
 * 판 차이와 칸 차이가 같으면 사이에 다른 쓰기(사람 편집 · 상태 바꿈 · 담당 정하기 등)가 없었다. 본문 글자 같은 사람이 쓸 수 있는 사실은 보지 않는다.
 * 칸이 없는 옛 카드는 거짓(판이 같아야 한다).
 */
function onlyRecounts(app: App, p: { workItemId: string; workVersion: number; recountRev?: unknown }): boolean {
  if (typeof p.recountRev !== "number" || !Number.isSafeInteger(p.recountRev)) return false;
  const now = recountOf(app, p.workItemId);
  if (now === null) return false;
  const moved = now.version - p.workVersion;
  return moved > 0 && moved === now.recountRev - p.recountRev;
}

const isSnap = (p: Record<string, unknown>): boolean =>
  typeof p.agentId === "string" && typeof p.workItemId === "string" && typeof p.workVersion === "number" && typeof p.baseCommit === "string" && typeof p.brain === "string" && typeof p.brainFingerprint === "string" && typeof p.repoRoot === "string";

export function diagnosisCheckoutId(app: App, work: WorkItem): string | null {
  const id = work.checkoutRunId;
  if (work.status !== "in_progress" || id === null) return null;
  const row = one(app.db, `SELECT 1 FROM runs WHERE id = ? AND work_item_id = ? AND kind = 'manual' AND status = 'running'
    AND json_extract(refs, '$.observe') = 1 AND json_extract(refs, '$.operation') = 'diagnosis'`, id, work.id);
  return row ? id : null;
}

/**
 * 카드 스냅샷이 지금과 같은가. 다르면 이유(낡음). checkBase 면 기본 브랜치 커밋도 본다(적용 직전).
 * 틱에서 시작할 때는 base 커밋을 보지 않는다 - 스냅샷의 baseCommit 그대로 시작한다. 기본 브랜치 이름은 늘 본다(#545, git 을 부르지 않는다).
 */
export function startStaleReason(app: App, payload: Record<string, unknown>, o: { checkBase: boolean }): string | null {
  if (!isSnap(payload)) return "카드에 착수 스냅샷이 없어요";
  const p = payload as unknown as StartSnapshot;
  let work: WorkItem;
  try {
    work = getWork(app, p.workItemId);
  } catch {
    return "이슈가 없어요";
  }
  if (work.status !== "todo" || work.checkoutRunId !== null) {
    if (diagnosisCheckoutId(app, work) !== null) return DIAGNOSIS_EXPIRED;
    return work.status === "todo" ? "이슈가 이미 위임돼 더는 할 일이 아니에요" : `이슈가 ${statusText(work.status)}로 바뀌어 더는 할 일이 아니에요`; // GUARD:orb315-status-word
  }
  if (work.assigneeAgentId !== null && work.assigneeAgentId !== p.agentId) return "카드를 낸 뒤 담당이 바뀌었어요";
  if (work.version !== p.workVersion && !onlyRecounts(app, p)) return "카드를 낸 뒤 이슈가 바뀌었어요"; // GUARD:orb529-card-recount
  let agent: Agent;
  try {
    agent = agentFor(app, work, p.agentId);
  } catch (e) {
    return `담당 에이전트를 쓸 수 없어요: ${(e as Error).message}`;
  }
  if (agent.brain !== p.brain) return "카드를 낸 뒤 에이전트의 모델이 바뀌었어요";
  try {
    if (brainFingerprint(getBrain(app, agent.brain)) !== p.brainFingerprint) return "카드를 낸 뒤 모델 프로필이 바뀌었어요";
  } catch {
    return "모델을 찾지 못했어요";
  }
  let repo: RepoChoice;
  try {
    repo = repoFor(app, work.projectId, p.repoRoot, work);
  } catch (e) {
    return `저장소를 정할 수 없어요: ${(e as Error).message}`;
  }
  if (typeof p.baseRef === "string" && p.baseRef !== repo.branch) return "카드를 낸 뒤 프로젝트 기본 브랜치가 바뀌었어요"; // GUARD:orb545-ref
  if (o.checkBase) {
    try {
      if (baseOf(repo) !== p.baseCommit) return "카드를 낸 뒤 프로젝트 기본 브랜치가 움직였어요";
    } catch (e) {
      return (e as Error).message;
    }
  }
  return null;
}

registerApprovalKind(DELEGATE_START, {
  label: "위임 착수",
  // 열거나 목록을 읽을 때도 낡음을 본다(ORB-289 E-22) - 일감·담당·두뇌·base 가 바뀐 카드는 '결정 대기'로 보이거나 답을 받지 않고 바로 만료.
  // 적용 때 다시 보는 것(fail-closed)은 그대로다.
  expireWhenStale: true,
  staleReason: (app, a) => startStaleReason(app, a.payload, { checkBase: true }),
  // 적용은 실행하지 않는다 - 대기열에 한 줄만(동기·덩어리 안). 시작은 틱 작업이 한다.
  apply: (app, a) => {
    ensureDelegate(app);
    const p = a.payload as unknown as StartSnapshot;
    // 앞 이슈가 그 사이 다시 열렸으면(이 이슈의 version 은 그대로라 낡음이 아니다) 적용하지 않는다 - 던지면 덩어리가 되돌아가 카드는 답을 받은 채 남고,
    // 앞 이슈가 끝난 뒤 다시 적용할 수 있다(#471). 낡음(staleReason)에 넣지 않는다 - 읽기만 해도 카드가 만료된다.
    mustNotWait(app, getWork(app, p.workItemId));
    run(app.db, "INSERT INTO delegate_queue (approval_id, work_item_id, agent_id, at) VALUES (?, ?, ?, ?) ON CONFLICT(approval_id) DO NOTHING", a.id, p.workItemId, p.agentId, app.now().toISOString());
    app.bus.emit("work", { id: p.workItemId, projectId: a.projectId ?? undefined });
    return "시작 대기열에 넣었어요 - 다음 정기 확인 때 시작해요";
  },
});

const pendingFor = (app: App, workItemId: string): boolean => {
  ensureDelegate(app);
  return one(app.db, "SELECT 1 FROM delegate_queue WHERE work_item_id = ? AND claimed_at IS NULL", workItemId) !== undefined;
};

export type ProposeResult = { outcome: "proposed" | "queued" | "declined"; approval: Approval | null };

/** 카드에 보일 "만든 이" - 사람·에이전트는 이름으로(원본 id 를 보이지 않는다). 모르면 표기 그대로. */
/** 일감 출처 원값 → 이름(ORB-327 댓글 2 - 화면 ui/src/lib/work-title.ts 와 같은 표). 관측 일감은 원천 이름표로. */
const WORK_SOURCE_NAME: Readonly<Record<string, string>> = { local: "Orbit 에서 만든 이슈", github: "GitHub 에서 가져온 이슈", gitlab: "GitLab 에서 가져온 이슈", jira: "Jira 에서 가져온 이슈" };
function originText(work: { source: string; externalRef: string | null; labels: readonly string[] }): string {
  if (work.externalRef?.startsWith("observe:")) return `모니터링 소스 ${work.labels.find((l) => l.startsWith("ssh ") || l.startsWith("CloudWatch ")) ?? "모니터링"} 에서 모은 에러`;
  return Object.hasOwn(WORK_SOURCE_NAME, work.source) ? WORK_SOURCE_NAME[work.source]! : work.source; // GUARD:orb327-card-origin
}
/** 자동으로 만든 이(사람·에이전트가 아닌 actor) → 이름. */
const AUTO_CREATOR: Readonly<Record<string, string>> = { observe: "모니터링(자동)", system: "Orbit(자동)" };

function creatorName(app: App, by: string): string {
  if (Object.hasOwn(AUTO_CREATOR, by)) return AUTO_CREATOR[by]!;
  try {
    if (by.startsWith("person:")) return getPerson(app, by.slice("person:".length)).name;
    if (by.startsWith("agent:")) return `에이전트 ${getAgent(app, by.slice("agent:".length)).name}`;
  } catch {
    /* 지워진 사람·에이전트 */
  }
  return by;
}

/**
 * 착수 카드를 낸다(같은 화면이면 같은 카드 - issueApproval 이 멱등). 이미 적용돼 대기 중이면 새로 내지 않는다(queued).
 * 사람이 같은 스냅샷을 거절·보류했으면 다시 조르지 않는다(declined) - 일감·두뇌·base 가 바뀌면 새 카드.
 */
export function proposeDelegateStart(app: App, o: { workItemId: string; agentId?: string | null; actor: string; reason?: string | null; note?: string | null }): ProposeResult {
  ensureDelegate(app);
  ensureApprovals(app);
  if (pendingFor(app, o.workItemId)) return { outcome: "queued", approval: null };
  const { snap, work, agent, repo } = snapshotFor(app, o.workItemId, o.agentId);
  const project = getProject(app, work.projectId);
  const safeTitle = maskOrbitAuth(app, work.title);
  const workTitle = clean(safeTitle, 120);
  const title = clean(`${project.name}: '${workTitle}'${josa(workTitle, "을", "를")} ${agent.name} 에게 위임할까요?`, 200);
  // ORB-519: 화면이 이슈 제목 구간만 접게 그 자리와 글자를 따로 싣는다(viewHash · 거절 비교 · 알림 해시 입력인 input 밖).
  // 앞부분은 제목과 같은 clean 으로 재고, 구간은 저장될 글(끝 공백을 다듬은 제목)에서 자른다. 맞지 않으면 싣지 않는다.
  const head = clean(`${project.name}: '`, 200);
  const shown = title.trimEnd();
  // SQLite가 치환하는 끝의 짝 없는 상위 서로게이트는 표시 구간에서만 뺀다.
  const seg = shown.startsWith(head)
    ? shown.slice(head.length, head.length + workTitle.length).replace(/[\ud800-\udbff]$/u, "")
    : "";
  const display = seg !== "" && workTitle.startsWith(seg) ? { issue: { start: head.length, text: seg } } : null;
  // 사람 말로(ORB-291 S74) - 영어 종류·'v1' 대신 우선순위·종류·몇 번째 판
  const issueLine = `이슈: ${clean(safeTitle, 200)} (우선순위 ${work.priority} · ${KIND_TEXT[work.kind] ?? work.kind} · ${work.version}번째 판)`;
  const bodyLines = [
    `담당 에이전트: ${agent.name} · 모델: ${snap.brain}`,
    `저장소: ${repo.name} · 기본 브랜치 ${repo.branch} 의 커밋 ${snap.baseCommit.slice(0, 12)} 에서 시작`,
    `출처: ${clean(originText(work), 120)} · 만든 이: ${clean(creatorName(app, work.createdBy), 80)}`,
    ...(o.note ? [clean(o.note, 300)] : []),
    "",
    "시작하면 모델이 worktree에서 파일을 고치고, Orbit 이 후보를 커밋해 검사·리뷰·결정 카드를 만들어요. 머지는 하지 않아요.",
    `${SANDBOX_NOTE}.`,
    `후보 검사: ${CHECK_CONDITION_NOTE}`,
    ESTOP_CARD_NOTE,
    "카드를 낸 뒤 이슈·담당·모델 프로필·기본 브랜치가 바뀌면 이 카드는 낡아 적용되지 않아요.",
  ];
  const body = [issueLine, ...bodyLines].join("\n");
  const payload = { ...snap } as Record<string, unknown>;
  const recommend = "approve";
  const subjectKey = work.id;
  const input = { kind: DELEGATE_START, subjectKey, projectId: work.projectId, title, body, options: [...START_OPTIONS], recommend, payload, createdBy: o.actor };
  // 그 카드의 판 · 칸으로 되돌린 지금 카드가 그 카드와 같은가(#529). 확인값은 저장 때처럼 제목 · 본문을 다듬어 잰다(잘린 제목 끝 공백).
  // 판이 다르면 횟수만 오른 차이일 때만, 칸이 없는 옛 카드는 같은 판일 때만 견준다(칸을 뺀 옛 payload 로).
  // 기본 브랜치 이름 칸(baseRef, #545)이 없는 옛 카드는 그 칸을 빼고 견준다 - 이름은 본문에도 있어 확인값이 바뀐 이름을 잡는다.
  const sameAs = (card: Approval): boolean => {
    const p = card.payload;
    if (typeof p.workVersion !== "number") return false;
    const { baseRef: _baseRef, ...noRef } = snap;
    const cur: Record<string, unknown> = typeof p.baseRef === "string" ? snap : noRef;
    let then: Record<string, unknown>;
    if (typeof p.recountRev === "number") {
      if (p.workVersion !== snap.workVersion && !onlyRecounts(app, { workItemId: snap.workItemId, workVersion: p.workVersion, recountRev: p.recountRev })) return false;
      then = { ...cur, workVersion: p.workVersion, recountRev: p.recountRev };
    } else {
      if (p.workVersion !== snap.workVersion) return false;
      const { recountRev: _recountRev, ...old } = cur;
      then = old;
    }
    const thenBody = text([issueLine.replace(/ · \d+번째 판\)$/, ` · ${p.workVersion}번째 판)`), ...bodyLines].join("\n"), "카드 본문", { max: 8000, multiline: true });
    return card.viewHash === approvalViewHash({ ...input, title: text(title, "카드 제목", { max: 200 }), body: thenBody, payload: then });
  };
  return tx(app.db, () => {
    const liveRow = one<{ id: string }>(app.db, "SELECT id FROM approvals WHERE card_id = ? AND status IN ('open', 'answered')", cardIdFor(DELEGATE_START, subjectKey));
    // 열린 · 접수된 카드가 그 사이 낡았으면 여기서 먼저 만료해요(#529) - 낡은 접수 카드를 그대로 돌려주고 집기가 끝나지 않게.
    const live = liveRow === undefined ? undefined : getApproval(app, liveRow.id); // GUARD:orb529-expire-first
    // 판 차이가 횟수만 오른 재읽기뿐이고 내용이 같으면 그 카드 그대로 - 새 카드 · 새 알림을 내지 않아요.
    const reusable = (a: Approval): boolean => (a.status === "open" || a.status === "answered") && !approvalDeadlinePassed(a.expiresAt, app.now().toISOString()) && sameAs(a);
    if (live !== undefined && reusable(live)) return { outcome: "proposed", approval: live }; // GUARD:orb529-reuse
    // 다시 쓰지 못하는 살아 있는 카드는 새 카드에 자리를 내줘요(issueApproval 은 접수된 카드를 내용이 달라도 그대로 돌려줘요).
    //  · 기한이 지났으면 만료 - 기한 지난 접수 카드로 집기가 끝나지 않게.
    //  · 접수 카드의 내용(기본 브랜치 이름 · 카드 메모 등)이 지금과 달라졌으면 밀어내요(#529) - 그 답으로 바뀐 내용을 시작하지 않게. 열린 카드는 issueApproval 이 밀어내요.
    if (live !== undefined && (live.status === "open" || live.status === "answered")) {
      const lapsed = approvalDeadlinePassed(live.expiresAt, app.now().toISOString());
      const changed = live.status === "answered"; // 여기까지 왔으면 다시 쓸 수 없는 카드 GUARD:orb529-answered-changed
      if (lapsed || changed) {
        const [status, reason] = lapsed ? ["expired", "deadline"] : ["superseded", "view-changed"];
        if (run(app.db, "UPDATE approvals SET status = ?, expired_reason = ? WHERE id = ? AND status IN ('open', 'answered')", status, reason, live.id) === 1) {
          audit(app, "system", "approval.expire", live.id, { reason });
          app.bus.emit("approval", { id: live.id, projectId: live.projectId ?? undefined });
        }
      }
    }
    const last = one<{ id: string; status: string; answer: string | null; expired_reason: string | null }>(app.db,
      "SELECT id, status, answer, expired_reason FROM approvals WHERE card_id = ? ORDER BY version DESC LIMIT 1", cardIdFor(DELEGATE_START, subjectKey));
    // 사람이 거절 · 보류한 같은 카드(횟수만 오른 판 포함)는 다시 조르지 않아요.
    if (last?.status === "applied" && last.answer !== "approve" && sameAs(getApproval(app, last.id))) return { outcome: "declined", approval: null }; // GUARD:orb529-declined
    const afterDiagnosis = last?.status === "expired" && last.expired_reason === DIAGNOSIS_EXPIRED;
    const a = issueApproval(app, { ...input, display, quiet: afterDiagnosis });
    if (afterDiagnosis && a.id !== last.id && a.status === "open") {
      // 알림 중복은 이슈 버전 대신 모델이 읽는 제목·본문까지 포함한 내용으로 확인해요.
      const stableBody = [issueLine.replace(/ · \d+번째 판\)$/, ")"), ...bodyLines].join("\n");
      const { workVersion: _workVersion, recountRev: _recountRev, ...stableSnapshot } = snap;
      const content = approvalViewHash({ ...input, body: stableBody, payload: { ...stableSnapshot, title: work.title, body: work.body } });
      notify(app, { projectId: a.projectId, kind: "approval.new", severity: "warn", title: `승인 카드: ${a.title}`.slice(0, 200),
        body: "승인 카드에서 내용을 보고 정해 주세요.", ref: `#/approvals/${a.id}`, dedupeKey: `delegate-after-diagnosis:${content}` });
    }
    return { outcome: "proposed", approval: a };
  });
}

/** autoStart 로 카드 없이 착수해도 되는 일감인가 - Orbit 안에서 approver·owner 역할의 사람이 만든 local 일감만(D-007). */
export function autoStartSource(app: App, w: WorkItem): { ok: true } | { ok: false; why: string } {
  if (w.source !== "local") return { ok: false, why: "트래커에서 가져온 이슈예요" };
  if (!w.createdBy.startsWith("person:")) return { ok: false, why: "Orbit 에서 사람이 만든 이슈가 아니에요" };
  try {
    if (!canApprove(app, w.createdBy.slice("person:".length), w.projectId)) return { ok: false, why: "만든 사람이 이 프로젝트의 approver·owner 가 아니에요" };
  } catch {
    return { ok: false, why: "만든 사람을 찾지 못했어요" };
  }
  return { ok: true };
}

// 하트비트 일꾼 - 집은 일감을 받는다. 착수 여부는 여기서 정하고, 결과(outcome)를 돌려준다. 시작한 위임은 기다리지 않는다(틱을 막지 않게).
registerWorker("delegate", async (app, r) => {
  try {
    const agent = getAgent(app, r.agentId);
    if (!canWork(agent)) return { runId: null, outcome: "skipped", hold: "에이전트가 지금 일할 수 없어요" };
    const w = getWork(app, r.workItemId);
    const src = autoStartSource(app, w);
    if (agent.autoStart && src.ok) {
      const s = (await beginDelegate(app, { workItemId: w.id, agentId: agent.id, actor: `agent:${agent.id}`, reason: r.reason, trigger: "auto", wakeId: r.wakeId, seenVersion: r.workVersion, beforeStart: () => {
        const current = autoStartSource(app, getWork(app, w.id));
        if (!current.ok) throw new OrbitError("HOLD", current.why);
      } }));
      return { runId: s.runId, outcome: s.status === "running" ? "started" : "held", ...(s.hold === null ? {} : { hold: s.hold }) };
    }
    // 카드를 낸 것은 막힘(hold)이 아니라 사람의 결정을 기다리는 정상 경로다 - 하트비트가 "진척 없음"으로 세지 않게 hold 를 붙이지 않는다.
    // autoStart 인데 출처 때문에 카드를 거치는 이유는 카드 본문에 적는다.
    const autoNote = agent.autoStart && !src.ok ? `에이전트의 자동 착수(autoStart)가 켜져 있지만 이 이슈는 카드를 거쳐요 - ${src.why}` : null;
    // 리드가 직속 담당의 일감을 집었으면 누가 집고 누가 일하는지 카드에 적는다 - 담당은 바꾸지 않았다(ORB-300 Z-05).
    const picker = r.pickedBy !== undefined && r.pickedBy !== agent.id ? getAgent(app, r.pickedBy) : null;
    const pickNote = picker === null ? null : `집은 리드: ${picker.name} · 일할 담당: ${agent.name} - 담당은 바꾸지 않았어요`;
    const note = [pickNote, autoNote].filter((x): x is string => x !== null).join("\n") || null;
    // 카드를 낸 쪽은 집은 리드 - 화면 '집음:'과 감사가 실제로 집은 에이전트를 가리키게(ORB-300). 일할 에이전트는 payload.agentId(담당).
    const p = proposeDelegateStart(app, { workItemId: w.id, agentId: agent.id, actor: `agent:${picker?.id ?? agent.id}`, reason: r.reason, note });
    return { runId: null, outcome: p.outcome };
  } catch (e) {
    return { runId: null, outcome: "skipped", hold: e instanceof OrbitError ? `${e.code}: ${e.message}` : String((e as Error).message ?? e) };
  }
});

/** 비상 정지(spec §5.3 - `ORBIT_HOME/ESTOP` 파일). 있거나, 확인하다 오류가 나면(깨짐·권한) 멈춘 것으로 본다. 하트비트 모듈은 읽지 않고 파일만 본다. */
export function estopOn(home: string): boolean {
  try {
    statSync(join(home, "ESTOP"));
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

function stillApprover(app: App, personId: string, projectId: string | null): boolean {
  try {
    return canApprove(app, personId, projectId);
  } catch {
    return false;
  }
}

export type QueueRow ={ approvalId: string; workItemId: string; agentId: string; at: string; claimedAt: string | null; startedRunId: string | null; result: string | null };

export function listQueue(app: App, o: { workItemId?: string; limit?: number } = {}): QueueRow[] {
  ensureDelegate(app);
  const limit = Math.min(Math.max(o.limit ?? 50, 1), 500);
  const rows =
    o.workItemId === undefined
      ? all<Record<string, unknown>>(app.db, "SELECT * FROM delegate_queue ORDER BY at DESC LIMIT ?", limit)
      : all<Record<string, unknown>>(app.db, "SELECT * FROM delegate_queue WHERE work_item_id = ? ORDER BY at DESC LIMIT ?", o.workItemId, limit);
  const s = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
  return rows.map((r) => ({ approvalId: String(r.approval_id), workItemId: String(r.work_item_id), agentId: String(r.agent_id), at: String(r.at), claimedAt: s(r.claimed_at), startedRunId: s(r.started_run_id), result: s(r.result) }));
}

/** 집은 뒤 이만큼 지나도 시작 기록(run·결과)이 없으면 집은 프로세스가 죽은 것으로 본다. 시작 자체는 몇 초 - 넉넉히 둔다. */
export const QUEUE_CLAIM_STALE_MS = 10 * 60_000;

/**
 * 오래된 집음 회수 - 집음을 찍은 뒤 시작 기록 전에 프로세스가 죽은 줄. 이 카드로 이미 시작된 위임 run 이 있으면 그 run 을 기록하고(두 번 시작하지 않는다),
 * 없으면 집음을 지워 다음 틱이 다시 낡음·권한을 보고 시작하게 한다. 둘 다 "집음 시각이 그대로일 때만" 바꾼다(다른 프로세스가 먼저 회수했으면 손대지 않는다).
 */
export function recoverStaleClaims(app: App): { restarted: string[]; recorded: string[] } {
  ensureDelegate(app);
  ensureRuns(app);
  const out = { restarted: [] as string[], recorded: [] as string[] };
  const cutoff = new Date(app.now().getTime() - QUEUE_CLAIM_STALE_MS).toISOString();
  const rows = all<{ approval_id: string; claimed_at: string }>(app.db, "SELECT approval_id, claimed_at FROM delegate_queue WHERE claimed_at IS NOT NULL AND claimed_at <= ? AND started_run_id IS NULL AND result IS NULL LIMIT 50", cutoff);
  for (const r of rows) {
    const prior = one<{ id: string }>(app.db, "SELECT id FROM runs WHERE kind = 'delegate' AND json_extract(refs, '$.approvalId') = ? ORDER BY started_at LIMIT 1", r.approval_id);
    if (prior !== undefined) {
      if (run(app.db, "UPDATE delegate_queue SET started_run_id = ?, result = ? WHERE approval_id = ? AND claimed_at = ? AND started_run_id IS NULL AND result IS NULL", prior.id, "시작함. 집은 뒤 기록하기 전에 멈춰서 회수할 때 적었어요", r.approval_id, r.claimed_at) === 1) {
        out.recorded.push(r.approval_id);
        audit(app, "system", "delegate.queue.recover", r.approval_id, { runId: prior.id });
      }
    } else if (run(app.db, "UPDATE delegate_queue SET claimed_at = NULL WHERE approval_id = ? AND claimed_at = ? AND started_run_id IS NULL AND result IS NULL", r.approval_id, r.claimed_at) === 1) {
      out.restarted.push(r.approval_id);
      audit(app, "system", "delegate.queue.reclaim", r.approval_id, { claimedAt: r.claimed_at });
    }
  }
  return out;
}

/**
 * 적용된 착수 카드의 줄을 집어 시작한다(틱 작업). 줄마다 먼저 "집음"을 찍고(한 번만), 그다음 시작한다 - 다른 틱·프로세스가 같은 줄을 다시 시작하지 않는다.
 * 사람이 이 일감·이 에이전트를 승인했으므로 trigger human 이다. base 는 카드 스냅샷 그대로.
 */
export async function startQueued(app: App): Promise<{ started: string[]; skipped: { approvalId: string; reason: string }[]; waiting: string[] }> {
  ensureDelegate(app);
  ensureApprovals(app);
  ensureRuns(app);
  const out: { started: string[]; skipped: { approvalId: string; reason: string }[]; waiting: string[] } = { started: [], skipped: [], waiting: [] };
  recoverStaleClaims(app);
  // 비상 정지(ESTOP) 중에는 적용된 착수도 시작하지 않는다 - 줄은 집지 않고 남겨 둔다(풀면 다음 틱에 낡음을 다시 보고 시작).
  // 기다리는 이유는 줄의 result 에 한 번만 남기고, 처음 남길 때만 감사·알림 1건(틱이 반복돼도 늘지 않는다, ORB-145 R9).
  if (estopOn(app.home)) {
    // 이미 기록한 앞줄이 뒤의 미기록 줄을 가리지 않게 한다. 틱당 최대 20줄씩 결국 모두 기록한다.
    const rows = all<{ approval_id: string }>(app.db, "SELECT approval_id FROM delegate_queue WHERE claimed_at IS NULL ORDER BY CASE WHEN result = ? THEN 1 ELSE 0 END, at LIMIT 20", ESTOP_WAIT);
    for (const { approval_id: id } of rows) {
      out.waiting.push(id);
      const marked = run(app.db, "UPDATE delegate_queue SET result = ? WHERE approval_id = ? AND claimed_at IS NULL AND (result IS NULL OR result <> ?)", ESTOP_WAIT, id, ESTOP_WAIT) === 1;
      if (!marked) continue;
      audit(app, "system", "delegate.queue.estop", id, { reason: ESTOP_WAIT });
      try {
        const a = getApproval(app, id);
        const workItemId = a.payload.workItemId;
        notify(app, { projectId: a.projectId, kind: "delegate.held", severity: "warn", title: "모두 멈춤 중이라 위임 착수를 기다려요", body: `적용된 착수 카드를 시작하지 않고 기다려요 - ${ESTOP_WAIT}`, ref: typeof workItemId === "string" ? `#/work/${workItemId}` : null, dedupeKey: `delegate-queue-estop:${id}` });
      } catch {
        /* 알림 실패는 결과를 바꾸지 않는다 */
      }
    }
    return out;
  }
  // 시작 조회 상한 밖의 줄도 즉시 지운다 - 앞줄이 바쁜 프로젝트를 기다려도 ESTOP 이유가 남지 않게 한다.
  run(app.db, "UPDATE delegate_queue SET result = NULL WHERE claimed_at IS NULL AND result = ?", ESTOP_WAIT);
  // 앞 이슈를 기다리던 줄은 상한(20)을 고르기 전에 앞 이슈가 끝났는지 먼저 본다(#471 리뷰 2차) - 끝난 줄은 앞으로, 아직 기다리는 줄은 뒤로.
  // 기다리는 줄이 20개를 넘어도 풀린 줄이 밀리지 않는다. 이슈를 못 읽으면 앞으로 보내 아래 확인이 끝내게 한다(모름을 기다림으로 숨기지 않는다).
  type QueueRow = { approval_id: string; result: string | null; work_item_id: string; at: string };
  const fresh = all<QueueRow>(app.db, "SELECT approval_id, result, work_item_id, at FROM delegate_queue WHERE claimed_at IS NULL AND (result IS NULL OR result <> ?) ORDER BY at", PREREQ_WAIT);
  const ready: QueueRow[] = [];
  const still: QueueRow[] = [];
  for (const r of all<QueueRow>(app.db, "SELECT approval_id, result, work_item_id, at FROM delegate_queue WHERE claimed_at IS NULL AND result = ? ORDER BY at", PREREQ_WAIT)) {
    let waiting: boolean;
    try {
      waiting = waitHold(app, getWork(app, r.work_item_id)) !== null;
    } catch {
      waiting = false;
    }
    (waiting ? still : ready).push(r);
  }
  // 새 줄과 풀린 줄은 들어온 순서대로(풀린 줄이 새 줄 20개 뒤로 밀리지 않게), 아직 기다리는 줄은 그 뒤.
  // 프로젝트당 동시 1 run(하트비트 잠금과 같은 규칙) - 도는 run 이 있는 프로젝트의 줄은 상한(20)을 고르기 전에 빼서
  // 한 프로젝트의 줄이 다른 프로젝트의 착수를 막지 않게 한다(#471 리뷰 3차). 프로젝트는 카드가 없을 수 있어 이슈에서 읽는다.
  const busy = new Map<string, boolean>();
  const projectBusy = (r: QueueRow): boolean => {
    const pid = one<{ project_id: string | null }>(app.db, "SELECT project_id FROM approvals WHERE id = ?", r.approval_id)?.project_id
      ?? one<{ project_id: string }>(app.db, "SELECT project_id FROM work_items WHERE id = ?", r.work_item_id)?.project_id ?? null;
    if (pid === null) return false;
    if (!busy.has(pid)) busy.set(pid, one(app.db, "SELECT 1 FROM runs WHERE project_id = ? AND status = 'running' LIMIT 1", pid) !== undefined);
    return busy.get(pid)!;
  };
  const rows: QueueRow[] = [];
  for (const r of [...[...fresh, ...ready].sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0)), ...still]) {
    if (rows.length >= 20) break;
    if (projectBusy(r)) {
      out.waiting.push(r.approval_id);
      continue;
    }
    rows.push(r);
  }
  for (const { approval_id: id, result: wasWaiting, work_item_id: workItemId } of rows) {
    // 집기 직전에 다시 본다 - 이번 틱에 앞 줄이 같은 프로젝트에서 run 을 시작했으면 기다린다(프로젝트당 동시 1 run, 리뷰 4차).
    const pid = one<{ project_id: string | null }>(app.db, "SELECT project_id FROM approvals WHERE id = ?", id)?.project_id
      ?? one<{ project_id: string }>(app.db, "SELECT project_id FROM work_items WHERE id = ?", workItemId)?.project_id ?? null;
    if (pid !== null && one(app.db, "SELECT 1 FROM runs WHERE project_id = ? AND status = 'running' LIMIT 1", pid) !== undefined) {
      out.waiting.push(id);
      continue;
    }
    const claimedAt = app.now().toISOString();
    // 집을 때 기다림 표지를 지운다(ESTOP 표지와 같다) - 집은 뒤 멈추면 recoverStaleClaims(result IS NULL)가 줄을 되살린다.
    const claimed = tx(app.db, () => run(app.db, "UPDATE delegate_queue SET claimed_at = ?, result = NULL WHERE approval_id = ? AND claimed_at IS NULL", claimedAt, id) === 1);
    if (!claimed) continue;
    const record = (result: string, runId: string | null): void => {
      run(app.db, "UPDATE delegate_queue SET started_run_id = ?, result = ? WHERE approval_id = ?", runId, clean(result, 300), id);
    };
    let a: Approval;
    try {
      a = getApproval(app, id);
    } catch {
      record("카드를 찾지 못했어요", null);
      out.skipped.push({ approvalId: id, reason: "카드 없음" });
      continue;
    }
    const p = a.payload as unknown as StartSnapshot;
    const skip = (reason: string): void => {
      record(reason, null);
      out.skipped.push({ approvalId: id, reason });
      audit(app, "system", "delegate.queue.skip", id, { reason: clean(reason, 200) });
      try {
        notify(app, { projectId: a.projectId, kind: "delegate.held", severity: "warn", title: "위임 착수를 하지 않았어요", body: clean(`적용된 착수 카드를 시작하지 않았어요 - ${reason}`, 1000), ref: typeof p.workItemId === "string" ? `#/work/${p.workItemId}` : null, dedupeKey: `delegate-queue:${id}` });
      } catch {
        /* 알림 실패는 결과를 바꾸지 않는다 */
      }
    };
    // 효력은 적용된 승인만 - 대기열 줄이 있어도 카드가 적용된 승인이 아니면 시작하지 않는다.
    if (a.kind !== DELEGATE_START || a.status !== "applied" || a.answer !== "approve") {
      skip("카드가 적용된 승인이 아니에요");
      continue;
    }
    // 시작은 적용보다 늦다 - 그 사이 답한 사람의 결정 권한이 없어졌으면(구성원에서 빠짐·역할 바뀜·사람 삭제) 그 답으로 시작하지 않는다.
    if (a.answeredBy === null || !stillApprover(app, a.answeredBy, a.projectId)) {
      skip("답한 사람의 결정 권한이 없어졌어요");
      continue;
    }
    const stale = startStaleReason(app, a.payload, { checkBase: false });
    if (stale !== null) {
      skip(`낡음: ${stale}`);
      continue;
    }
    // 앞 이슈가 그 사이 다시 열렸으면(#471 리뷰) 적용된 승인을 소진하지 않는다 - 집음을 풀고 줄을 남겨, 앞 이슈가 끝나면 다음 틱에 다시 집는다.
    // 효력은 그대로 적용된 카드 답뿐이고, 기다리는 사이 이슈가 바뀌면 위 낡음 확인이 줄을 끝낸다. 감사 · 알림은 처음 기다릴 때만.
    const wait = (why: string): void => {
      run(app.db, "UPDATE delegate_queue SET claimed_at = NULL, result = ? WHERE approval_id = ? AND claimed_at = ? AND started_run_id IS NULL", PREREQ_WAIT, id, claimedAt);
      out.waiting.push(id);
      if (wasWaiting === PREREQ_WAIT) return;
      audit(app, "system", "delegate.queue.wait", id, { reason: clean(why, 200) });
      try {
        notify(app, { projectId: a.projectId, kind: "delegate.held", severity: "info", title: "앞 이슈가 끝나기를 기다려요", body: clean(`적용된 착수 카드를 아직 시작하지 않아요 - ${why}. 그 이슈가 끝나면 다음 정기 확인 때 시작해요`, 1000), ref: typeof p.workItemId === "string" ? `#/work/${p.workItemId}` : null, dedupeKey: `delegate-queue-wait:${id}` });
      } catch {
        /* 알림 실패는 결과를 바꾸지 않는다 */
      }
    };
    let waitWhy: string | null;
    try {
      waitWhy = waitHold(app, getWork(app, p.workItemId));
    } catch (e) {
      skip((e as Error).message ?? String(e));
      continue;
    }
    if (waitWhy !== null) {
      wait(waitWhy);
      continue;
    }
    try {
      // seenVersion: 카드가 묶은 일감 version. 그 뒤 오른 판이 횟수만 바뀐 재읽기뿐이면(#529, 바로 위 낡음 확인을 통과) 지금 판이다.
      // 본 판과 다르면 run 자리 잡기 덩어리 안에서도 거절된다 - 위임 지시문은 시작하는 순간의 이슈로 만든다.
      const seenVersion = recountOf(app, p.workItemId)?.version ?? p.workVersion; // GUARD:orb529-seen
      const s = (await beginDelegate(app, { workItemId: p.workItemId, agentId: p.agentId, actor: `person:${a.answeredBy}`, reason: `착수 카드 ${a.id} 적용`, trigger: "human", baseCommit: p.baseCommit, repoRoot: p.repoRoot, approvalId: a.id, seenVersion, beforeStart: () => {
        const current = getApproval(app, a.id);
        if (current.status !== "applied" || current.answer !== "approve" || current.answeredBy === null || !stillApprover(app, current.answeredBy, current.projectId)) throw new OrbitError("HOLD", "착수 준비 중 승인 효력 또는 결정 권한이 바뀌었어요");
        const reason = startStaleReason(app, current.payload, { checkBase: false });
        if (reason !== null) throw new OrbitError("HOLD", `낡음: ${reason}`);
      } }));
      record(s.status === "running" ? "시작함" : `보류: ${s.hold ?? ""}`, s.runId);
      out.started.push(s.runId);
    } catch (e) {
      // 시작 덩어리 안에서 앞 이슈 기다림으로 멈췄으면(run 을 남기지 않았다) 줄을 소진하지 않는다.
      if (e instanceof OrbitError && e.code === "HOLD" && e.detail.reason === WAITING_ON) wait(e.message);
      else if (e instanceof OrbitError && e.code === "CONFLICT" && typeof e.detail.version === "number" && startStaleReason(app, getApproval(app, id).payload, { checkBase: false }) === null) {
        // 착수 준비 중에 판이 또 올랐지만 횟수만 바뀐 재읽기라 카드는 그대로예요(#529) - run 을 남기지 않았으니 줄을 소진하지 않고 집음을 풀어 다음 틱에 다시 봐요.
        if (run(app.db, "UPDATE delegate_queue SET claimed_at = NULL WHERE approval_id = ? AND claimed_at = ? AND started_run_id IS NULL AND result IS NULL", id, claimedAt) === 1) out.waiting.push(id);
      } else skip((e as Error).message ?? String(e));
    }
  }
  return out;
}

registerTickTask(DELEGATE_START, async (app) => {
  (await startQueued(app));
});
