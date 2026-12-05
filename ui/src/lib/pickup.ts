// 일 집기 글(ORB-288) - 스스로 집기로 집은 일감과 하트비트 깨우기 결과를 사람이 읽는 말로. React 없는 순수 함수(시험이 직접 import).
// 집기는 담당을 바꾸지 않고 착수 카드만 낸다(서버 그대로) - 화면은 "누가 집어 무엇을 기다리는지"만 보인다. 효력은 적용된 카드뿐이다.
import { nextSteps, splitCode, type NextStep } from "./plain.ts";
import { candidateCardHref } from "./decision.ts";
import { isCode, outcomeLabel } from "./run-text.ts";
import { collapseWorkTitle } from "./work-title.ts";

type StartCard = { id: string; status: string; payload?: Record<string, unknown> | null; createdBy?: string | null };
type QueueRow = { approvalId: string; agentId?: string | null; claimedAt: string | null };

/** 집은 에이전트와 지금 기다리는 것 - 열린 카드는 결정, 답한 카드는 적용, 적용돼 줄 선 것은 다음 틱 시작. 없으면 null. */
export type Picked = { agentId: string; text: string; href: string };

const agentOfCard = (c: StartCard): string | null => (typeof c.payload?.agentId === "string" && c.payload.agentId !== "" ? c.payload.agentId : null);

/** 카드를 낸 에이전트(스스로 집기) - 리드가 직속 담당의 일감을 집으면 낸 쪽은 리드, 일할 쪽은 담당이다(ORB-300). 사람이 낸 카드는 null. */
const pickerOfCard = (c: StartCard): string | null => (typeof c.createdBy === "string" && c.createdBy.startsWith("agent:") && c.createdBy.length > 6 ? c.createdBy.slice(6) : null);

export function pickedBy(cards: readonly StartCard[], queue: readonly QueueRow[] = []): Picked | null {
  for (const c of cards) {
    if (agentOfCard(c) === null) continue;
    const agentId = pickerOfCard(c) ?? agentOfCard(c)!;
    const href = `#/approvals/${encodeURIComponent(c.id)}`;
    if (c.status === "open") return { agentId, text: "시작 카드 결정 대기", href };
    if (c.status === "answered") return { agentId, text: "시작 카드 적용 대기", href };
  }
  for (const q of queue) {
    if (q.claimedAt !== null || typeof q.agentId !== "string" || q.agentId === "") continue;
    const c = cards.find((x) => x.id === q.approvalId);
    return { agentId: (c && pickerOfCard(c)) ?? q.agentId, text: "시작 카드 적용됨 · 다음 확인 때 시작", href: `#/approvals/${encodeURIComponent(q.approvalId)}` };
  }
  return null;
}

type WakeLike = { status: string; work: string; outcome: string | null; error: string | null; projectId: string | null; target?: Record<string, unknown> | null };

/**
 * 깨우기 한 줄 - state 는 표지 키(보류는 ✓ 끝이 아니라 held), text 는 결과 문장, code 는 원값(작은 표지로만).
 * 보류 이유는 코드 접두를 떼어 reason 으로, 그 코드로 풀러 갈 길(steps)을 고른다. link 는 착수 카드가 있는 일감으로.
 */
export type WakeLine = { state: string; text: string | null; code: string | null; reason: string | null; reasonCode: string | null; steps: NextStep[]; link: { text: string; href: string } | null };

/**
 * 막혀 멈춘 결과 - 일꾼이 hold 를 붙여 끝낸 것(`<결과>:hold`)과 맡기기가 입장 검사에서 막힌 것(held).
 * 막힘을 풀면 서버가 옛 기록을 `<결과>:hold:reset` 으로 바꿔 다시 센다(resetHeldPickups) - 그래도 그때 보류였던 사실은 같다(Codex r1).
 */
export const isHeldOutcome = (o: string | null | undefined): boolean => typeof o === "string" && /^(?:held|[a-z-]+:hold)(?::reset)?$/.test(o);

/** 일감 집기(pickup) 결과 - 착수 카드를 낸 것은 '제안을 받았다'가 아니라 사람의 결정을 기다리는 것이다. */
const PICKUP: Record<string, string> = {
  proposed: "시작 카드를 냈어요 - 결정을 기다려요",
  queued: "시작 카드가 이미 적용돼 시작을 기다려요",
  declined: "같은 시작 카드가 보류되거나 거절돼 다시 묻지 않았어요",
  started: "위임을 시작했어요",
  // ORB-536-3: 위임이 후보를 만들고 끝난 깨움 - 이슈 화면(work.tsx OUTCOME)과 같은 말. 원값 candidate 는 줄 끝 코드 표지로만 남는다.
  candidate: "변경이 준비됐어요",
};

export function wakeLine(w: WakeLike): WakeLine {
  const outcome = w.status === "done" && w.outcome ? w.outcome : null;
  const held = outcome !== null && isHeldOutcome(outcome);
  const workId = typeof w.target?.workItemId === "string" && w.target.workItemId !== "" ? w.target.workItemId : null;
  const line: WakeLine = { state: held ? "held" : w.status, text: null, code: null, reason: null, reasonCode: null, steps: [], link: null };
  if (outcome === null) return line;
  line.code = isCode(outcome) ? outcome : null;
  const pickup = w.work === "pickup" && Object.hasOwn(PICKUP, outcome) ? PICKUP[outcome]! : null;
  if (pickup !== null) line.text = pickup;
  else if (held) {
    // 깨우기 줄의 보류는 이 표가 먼저(멈춤을 푼 뒤·집기) - 실행 줄의 일반 보류 문장(run-text held:, ORB-291)보다 구체적이다.
    const known = outcomeLabel(outcome);
    line.text = outcome.endsWith(":reset")
      ? "보류했어요 - 그 뒤 멈춤을 풀어 다시 가져와요"
      : w.work === "pickup"
        ? "보류했어요 - 이유가 풀리면 다시 가져와요"
        : known !== "다른 결과" && known !== outcome
          ? known
          : "보류했어요";
  } else line.text = outcomeLabel(outcome);
  if (held && (w.error ?? "").trim() !== "") {
    const s = splitCode((w.error ?? "").trim());
    line.reason = s.text;
    line.reasonCode = s.code;
    line.steps = nextSteps(s.code, w.projectId);
  }
  if (w.work === "pickup" && workId !== null && (outcome === "proposed" || outcome === "queued" || held))
    line.link = { text: outcome === "proposed" ? "시작 카드 보기" : "이슈 보기", href: `#/work/${encodeURIComponent(workId)}` };
  return line;
}

type CardLike = { kind: string; subjectKey: string; status: string; payload?: Record<string, unknown> | null };

/** 시작 카드를 낸 깨움의 그 카드가 지금 어디 있는가 - open·answered 는 결정 대기, closed 는 더는 기다리지 않음, unknown 은 모름. */
export type StartCardNow = "open" | "answered" | "closed" | "unknown";

/**
 * 시작 카드를 낸 깨움(outcome proposed)의 카드가 지금도 결정을 기다리는가(ORB-537-9).
 * 깨움 기록은 그때 결과 하나로 닫혀, 카드가 만료·적용·거절돼도 그대로 남는다 - 그래서 디렉터리의 열린·답한 카드 목록과 대조한다.
 * - 같은 이슈(subjectKey)·같은 판(payload.workVersion = 깨움 target.workVersion)의 delegate-start 카드가 열림·답함이면 그 상태.
 * - 목록(`/api/approvals?status=open&status=answered`)은 사람별 거르기는 없지만 최신 APPROVALS_LIST_LIMIT 건에서 잘린다 - 목록이 그만큼 차 있으면
 *   없는 카드가 잘려 나간 것일 수 있어 모름(unknown), 덜 차 있으면 닫힌 것(closed).
 * - 목록을 못 읽었거나 낡았으면(ready 거짓), 깨움에 이슈·판이 없어 대조할 수 없으면 모름(unknown) - 대기도 평온도 단정하지 않는다.
 * - 답한 카드는 판이 달라도 새 발급이 그 카드를 그대로 돌려준다(issueApproval) - 같은 이슈의 다른 판 답한 카드가 있으면 이 깨움의 카드일 수 있어 모름.
 */
/** 서버 listApprovals 의 기본 상한(src/approvals/approvals.ts - limit 없이 부르면 최신 200건). */
export const APPROVALS_LIST_LIMIT = 200;
export function startCardNow(target: Record<string, unknown> | null | undefined, cards: readonly CardLike[], ready: boolean): StartCardNow {
  if (!ready) return "unknown";
  const workId = typeof target?.workItemId === "string" && target.workItemId !== "" ? target.workItemId : null;
  const version = typeof target?.workVersion === "number" ? target.workVersion : null;
  if (workId === null || version === null) return "unknown";
  const same = cards.filter((c) => c.kind === "delegate-start" && c.subjectKey === workId);
  const exact = same.filter((c) => c.payload?.workVersion === version);
  if (exact.some((c) => c.status === "open")) return "open";
  if (exact.some((c) => c.status === "answered")) return "answered";
  if (same.some((c) => c.status === "answered")) return "unknown";
  if (cards.length >= APPROVALS_LIST_LIMIT) return "unknown"; // GUARD:orb537-list-cap 잘린 목록에서 못 찾은 것은 닫힘이 아니다
  return "closed";
}

/** 결정을 더는 기다리지 않는 시작 카드 깨움의 글(ORB-537-9) - 만료·적용·거절 가운데 무엇인지는 모르므로 지어내지 않는다. */
export const PROPOSED_CLOSED_TEXT = "시작 카드를 냈어요 - 지금은 결정을 기다리지 않아요";
/** 카드 목록을 아직 못 읽었을 때의 중립 글 - 결정 대기도 평온도 말하지 않는다. */
export const PROPOSED_UNKNOWN_TEXT = "시작 카드를 냈어요";

/**
 * 시작 카드를 낸 깨움 줄을 카드의 지금 자리로 고친다(ORB-537-9). state 는 하트비트 WAKE_STATE 키.
 * 열림·답함은 지금처럼 결정 대기, 닫힘은 조용한 표지 + 「이슈 보기」(이슈 화면이 카드의 실제 상태를 보인다), 모름은 중립 글 + 「이슈 보기」.
 */
export function proposedWake(line: WakeLine, now: StartCardNow): WakeLine {
  if (now === "open" || now === "answered") return { ...line, state: "proposed" };
  const link = line.link === null ? null : { text: "이슈 보기", href: line.link.href };
  return now === "closed"
    ? { ...line, state: "proposedClosed", text: PROPOSED_CLOSED_TEXT, link }
    : { ...line, state: "proposedUnknown", text: PROPOSED_UNKNOWN_TEXT, link };
}

/** 옛 깨움 기록과 새 기록의 제목을 같은 일 이름으로 보여요. */
export function wakeTitle(workName: string, work: string, reason: string): string {
  if (reason === "diagnosed" || reason === "PASS") return workName;
  const picked = work === "pickup" ? /^이슈 (?:집기|가져오기): ([\s\S]*)$/.exec(reason) : null;
  if (picked) return workName + ": " + collapseWorkTitle(picked[1]!);
  return reason.startsWith(workName + ":") || reason === workName ? reason : workName + " · " + reason;
}

const WAKE_SOURCE: Record<string, string> = { change: "새 변경", timer: "정기 확인", tracker: "트래커", manual: "사람이 깨움", routine: "정기 점검", retry: "다시 시도" };
const WAKE_WORK: Record<string, string> = { watch: "변경 검사", pickup: "이슈 가져오기", routine: "정기 점검" };

/**
 * 깨우기의 출처·일 이름(ORB-301) - 관측 진단 깨움(target.observe)은 '트래커 · 일감 집기'가 아니라 '관측 진단'이고,
 * 사람이 누른 진단은 '사람이 깨움'(서버가 manual·human 으로 남김), 자동 진단은 '관측 일감'.
 */
export function wakeWho(w: { source: string; work: string; trigger: string; target?: Record<string, unknown> | null }): { source: string; work: string } {
  if (w.target?.observe === true) return { source: w.trigger === "human" ? WAKE_SOURCE.manual! : "모니터링 이슈", work: "모니터링 진단" };
  return { source: WAKE_SOURCE[w.source] ?? w.source, work: WAKE_WORK[w.work] ?? w.work };
}

// 시작 방식의 이름은 잎 모듈(labels.ts)에 있다 - 만들기 창(lib/setup.ts)도 같은 것을 쓴다. 여기서는 다시 내보내기만 한다.
export { WORK_START_LABELS } from "./labels.ts";

/** 서버가 준 저장소와 후보 범위가 모두 있을 때만 변경 화면으로 간다. */
export function candidateRunHref(run: { projectId?: string | null; refs?: Record<string, unknown> }, projectId = run.projectId): string | null {
  const { repoRoot, commit, base } = run.refs ?? {};
  if (!projectId || typeof repoRoot !== "string" || repoRoot === "" || typeof commit !== "string" || typeof base !== "string") return null;
  return candidateCardHref(`#/projects/${encodeURIComponent(projectId)}/repos/${encodeURIComponent(repoRoot)}`, commit, base);
}

/**
 * 이 결정·적용 대기 줄이 이 에이전트를 기다리게 하는가.
 * - 그 카드를 낸 에이전트(by), 그 후보(위임 결과)를 만든 에이전트(agentId - 서버가 후보 줄에 싣는다).
 * - 담당(lead)은 사람·Orbit·에이전트가 낸 것이 아닌 그 프로젝트의 결정 - 낸 이가 없거나(저장소 merge 결정) 하트비트·터미널이 낸 것.
 *   홈 피드(authorFor)가 그런 줄의 '묻는 이'를 담당으로 그리는 것과 같은 규칙이다. 사람·Orbit·다른 에이전트가 낸 카드는 그쪽이 묻는 것이라 담당이 기다리는 일이 아니다.
 * 실행 목록에는 기대지 않는다 - 최근 N건 창이라, 다른 실행이 쌓이면 같은 자료인데 기분이 뒤집혔다.
 */
export function waitsOn(a: { id: string; role: string; projectId: string | null }, i: { by?: string | null; agentId?: string | null; projectId: string | null }): boolean {
  if (i.by === `agent:${a.id}` || i.agentId === a.id) return true;
  const asker = !i.by ? null : i.by.startsWith("person:") || i.by.startsWith("agent:") || i.by === "system" ? i.by : null;
  return a.role === "lead" && a.projectId !== null && i.projectId === a.projectId && asker === null;
}
