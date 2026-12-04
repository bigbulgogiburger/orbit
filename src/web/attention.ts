// "지금 할 일" - 사람이 봐야 할 것만 모은다. 순서: 결정(내가 답할 수 있는 것) → 적용 대기 → 빈틈·막힘 → 알림.
// 각 줄은 기호 + 글자로 상태를 말한다(색에 기대지 않는다). 카드 입력을 원본에서 확인하고 사람별 목록은 요청마다 조립한다.
import { listApprovals } from "../approvals/approvals.ts";
import { budgetNoticeLive } from "../budget/budget.ts";
import type { App } from "../core/app.ts";
import { orbitAuthMasker } from "../core/auth-secrets.ts";
import { listAgents } from "../org/agents.ts";
import { type Person, type Project, type ProjectRepo, canApprove, listProjects, myRolesOf } from "../org/projects.ts";
import { type Run, listRuns } from "../org/runs.ts";
import { type WorkOrigin, listWork } from "../org/work.ts";
import { estopState } from "../heartbeat/index.ts";
import { type Notification, listNotifications } from "../notify/notify.ts";
import { probeFailureResolver } from "../observe/probe-evidence.ts";
import { type CardState, cardState } from "./gitcards.ts";
import { cardStateOff } from "./offload.ts";

export type AttentionKind = "decide" | "apply" | "gap" | "blocked" | "alert";
export type AttentionItem = {
  kind: AttentionKind;
  cardKind?: string;
  /** 화면 기호(색 없이도 읽힌다). */
  mark: string;
  title: string;
  titleIssue?: { start: number; text: string };
  why: string;
  projectId: string | null;
  /** 화면 안 길(#/…). */
  href: string;
  at: string | null;
  /** 이유 코드(STALE_UNKNOWN 등) - why 글에는 넣지 않고 화면이 쉬운 말로 바꾼다(ORB-255 Z-24). */
  code?: string;
  /** 실패·보류 run 경보 - 화면이 종류 이름·결과 문장을 run-text 표로 만든다(코드 원문을 본문에 두지 않게). */
  run?: { kind: string; status: string; outcome: string | null; summary: string; error: string | null; brain: string | null; refs: Record<string, unknown> };
  /** 카드를 낸 이("person:…"·"agent:…"·"system") - 화면이 '누가'를 리드로 짐작하지 않게(ORB-326 덧붙임 1). */
  by?: string;
  /** 위임 후보의 줄 - 그 후보를 만든 에이전트. 화면이 '누가 이 결정을 기다리는지'를 최근 실행 목록(창 크기에 따라 달라진다)에 기대지 않고 안다. */
  agentId?: string;
  /** 막힌 이슈를 읽은 행에서 분류한다. 외부 참조 전문은 보내지 않는다. */
  workOrigin?: WorkOrigin;
  /** 알림에서 온 줄 - 화면이 같은 알림을 알림 칸과 겹쳐 보이지 않게 id 로 가른다(ORB-324). */
  notificationId?: string;
};

const REV = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** 답 원값 → 화면 이름 + 조사(ORB-296 Z-34 - 홈 피드에 답 원값(approve)이 그대로 보였다). 모르는 값은 원값 그대로(추측하지 않는다). */
const ANSWER_NAME: Readonly<Record<string, string>> = { approve: "'승인'으로", reject: "'거절'로", hold: "'보류'로" };
const RECOMMEND_NAME: Readonly<Record<string, string>> = { approve: "승인", reject: "거절", hold: "보류" };
// 모르는 값은 조사를 고를 수 없으니 '…라고'(받침과 상관없음) - 조사 병기를 쓰지 않는다(ORB-293 규칙)
const answered = (answer: string | null | undefined): string => (answer != null && Object.hasOwn(ANSWER_NAME, answer) ? ANSWER_NAME[answer]! : `'${answer ?? "?"}'라고`);
const codeOf = (c: string | null | undefined): { code?: string } => (c ? { code: c } : {});
/** 경보 run 의 화면용 사본 - 화면이 종류 이름(배포·관측 읽기…)과 결과 문장을 표로 만든다(ORB-255 Z-24). */
const runView = (r: Run): NonNullable<AttentionItem["run"]> => ({ kind: r.kind, status: r.status, outcome: r.outcome, summary: r.summary, error: r.error, brain: r.brain, refs: r.refs });

/**
 * 이 저장소에서 하트비트 감시가 낸 가장 새 카드의 범위 - 감시 run 이 남긴 저장소(refs.root)·head(commit)·base 로 고른다.
 * 저장소로 골라 읽으므로 다른 저장소·다른 종류 run 이 쌓여도 밀리지 않고, 기본 범위(HEAD·정책)를 못 읽어도 상관없다.
 * 범위를 남기기 전(ORB-46 전)의 run 은 고르지 않는다 - v0.6 출시 전의 개발용 기록뿐이고, 그 카드는 저장소 화면·알림 링크로 연다.
 */
function newestWatchCard(app: App, projectId: string, root: string): { head: string; base: string } | null {
  const [run] = listRuns(app, { projectId, kind: "watch", status: "succeeded", refRoot: root, limit: 1 });
  const { commit, base } = run?.refs ?? {};
  return typeof commit === "string" && typeof base === "string" && REV.test(commit) && REV.test(base) ? { head: commit, base } : null;
}

/** 위임 후보 하나 - 결정 카드까지 끝난 범위(head·base)와 그 카드, 그 이슈의 제목(홈 줄 제목에 해시 대신 싣는다). */
type Candidate = { head: string; base: string; cardId: string; at: string; workTitle: string; agentId: string | null };

/** 저장소 하나에서 카드를 다시 읽을 후보의 상한 - 후보마다 비동기 git 이 더 든다. */
const CANDIDATE_LIMIT = 5;

/**
 * 답을 기다릴 수 있는 위임 후보 - 검토 중 일감마다 가장 새 위임 run 하나(다시 맡기면 옛 후보는 세지 않는다).
 * DB 에 남은 기록만 읽는다(git 없음). 위임 run 은 저장소를 refs.repoRoot 로 남긴다(감시 run 의 refs.root 와 다르다).
 */
function candidatesOf(app: App, projectId: string, root: string): Candidate[] {
  return listWork(app, { projectId, status: "in_review", limit: 200 })
    .flatMap((w): Candidate[] => {
      const [run] = listRuns(app, { projectId, workItemId: w.id, kind: "delegate", status: "succeeded", limit: 1 });
      if (run === undefined || run.outcome !== "candidate" || run.refs.repoRoot !== root) return [];
      const { commit, base, cardIds } = run.refs;
      const cardId = Array.isArray(cardIds) ? cardIds[0] : undefined;
      return typeof commit === "string" && typeof base === "string" && typeof cardId === "string" && REV.test(commit) && REV.test(base) ? [{ head: commit, base, cardId, at: run.startedAt, workTitle: w.title, agentId: typeof run.agentId === "string" ? run.agentId : null }] : [];
    })
    .sort((x, y) => y.at.localeCompare(x.at));
}

/** 카드를 읽을 후보 - 위에서 이미 보인 카드(기본·감시 범위)와 저장된 기록에 이미 적용된 카드는 git 을 더 띄우지 않고 뺀다. */
function candidatesToRead(found: readonly Candidate[], s: CardState, ws: CardState | null, limit = CANDIDATE_LIMIT): Candidate[] {
  const done = new Set<string | undefined>([s.cardId, ws?.cardId, ...(s.others ?? []).filter((o) => o.state === "APPLIED").map((o) => o.cardId)]);
  const byCard = new Map<string, Candidate>();
  for (const c of found) if (!done.has(c.cardId) && !byCard.has(c.cardId)) byCard.set(c.cardId, c);
  return [...byCard.values()].slice(0, limit);
}

const MARK: Readonly<Record<AttentionKind, string>> = { decide: "◆ 결정", apply: "▲ 적용 대기", gap: "◇ 미확인 항목", blocked: "■ 막힘", alert: "● 알림" };
const ORDER: readonly AttentionKind[] = ["decide", "apply", "gap", "blocked", "alert"];

export type Attention = { items: AttentionItem[]; readOnlyDecisions?: AttentionItem[]; counts: Record<AttentionKind, number>; summary: { projects: number; running: number; agents: number; /** 지금 모두 멈춤인지(ORB-324) - 화면이 지난 멈춤을 지금 일처럼 말하지 않게 */ estop: boolean } };
/** 저장소 하나의 카드 상태 - 기본 범위(s)와, 범위가 다르면 하트비트 감시 카드(ws), 위임 후보 카드들. */
type RepoCards = { s: CardState; watch: { head: string; base: string } | null; ws: CardState | null; candidates: { c: Candidate; cs: CardState }[] };

/** 감시 카드가 기본 범위와 같은 범위면 위에서 이미 보였다 - 따로 읽지 않는다. */
const needsWatch = (s: CardState, watch: RepoCards["watch"]): watch is { head: string; base: string } =>
  watch !== null && !(s.available && s.head === watch.head && s.base === watch.base);

/** 카드 상태 읽기 - head·base 를 안 주면 기본 범위. 동기판은 이 스레드(cardState), 데몬 길은 일꾼(cardStateOff). */
export type ReadCard = (path: string, head?: string, base?: string) => Promise<CardState>;

/**
 * 저장소 하나의 카드들 - 기본 범위를 읽은 뒤, 감시 카드와 위임 후보 카드들을 한꺼번에 읽는다(ORB-369: 하나씩 기다리면 후보 수만큼 느려졌다).
 * 동시 실행 수는 일꾼 풀(offload.ts, 4 이하)이 묶는다. 결과(어느 후보를 몇 개, 어떤 순서로)는 하나씩 읽던 때와 같다:
 * 감시 카드와 같은 카드인 후보는 빼야 하므로, 감시 카드를 읽을 때는 후보를 하나 더 읽어 두고 그 카드를 뺀 뒤 상한으로 자른다.
 */
async function repoCards(app: App, projectId: string, r: ProjectRepo, read: ReadCard): Promise<RepoCards> {
  const s = await read(r.path);
  const watch = newestWatchCard(app, projectId, r.rootCommit);
  const watchRange = needsWatch(s, watch) ? watch : null;
  const pre = candidatesToRead(candidatesOf(app, projectId, r.rootCommit), s, null, watchRange === null ? CANDIDATE_LIMIT : CANDIDATE_LIMIT + 1);
  const [ws, got] = await Promise.all([
    watchRange === null ? null : read(r.path, watchRange.head, watchRange.base),
    Promise.all(pre.map(async (c): Promise<RepoCards["candidates"][number]> => {
      try {
        return { c, cs: await read(r.path, c.head, c.base) };
      } catch {
        // 아직 표시할 후보인지 모르므로 이 카드만 못 읽음으로 두고, 고른 뒤 범위 링크와 함께 보여 준다.
        return { c, cs: { available: false, reason: "카드 상태를 확인하지 못했어요" } };
      }
    })),
  ]);
  const candidates = got.filter(({ c }) => ws === null || c.cardId !== ws.cardId).slice(0, CANDIDATE_LIMIT);
  return { s, watch, ws, candidates };
}

/** 사람과 무관한 무거운 부분 - 프로젝트 목록과 저장소마다의 카드. 조립(compose)은 이 목록 그대로 쓴다(중간에 생긴 프로젝트로 칸이 비지 않게). */
export type Cards = { projects: Project[]; byRepo: Map<string, RepoCards> };
const repoKey = (p: Project, r: ProjectRepo): string => `${p.id}\n${r.rootCommit}`;

/** 프로젝트 목록·감시·후보 기록은 계산이 실제로 시작할 때 읽는다(기다리던 부름이 도착 전 목록을 받지 않게). */
export async function loadCards(app: App, read: ReadCard, sequential = false): Promise<Cards> {
  const projects = listProjects(app);
  const pairs = projects.flatMap((p) => p.repos.map((r) => ({ p, r })));
  const byRepo = new Map<string, RepoCards>();
  if (sequential) for (const { p, r } of pairs) byRepo.set(repoKey(p, r), await repoCards(app, p.id, r, read));
  else {
    const got = await Promise.all(pairs.map(({ p, r }) => repoCards(app, p.id, r, read)));
    pairs.forEach(({ p, r }, i) => byRepo.set(repoKey(p, r), got[i] as RepoCards));
  }
  return { projects, byRepo };
}

/** 사람마다의 조립 - 권한(canApprove)이 걸린 줄은 여기서만 정한다. 나눠 쓰는 것은 Cards 뿐이다. */
export const composeCards = (app: App, person: Person, c: Cards): Attention => compose(app, person, c.projects, (p, r) => c.byRepo.get(repoKey(p, r)) as RepoCards);

export async function attention(app: App, person: Person): Promise<Attention> {
  return composeCards(app, person, await loadCards(app, (path, head, base) => cardState(app, path, head, base), true));
}

/**
 * 같은 일을 겹쳐 돌리지 않는다(ORB-369) - 열쇠마다 "도는 계산 1 + 기다리는 계산 1".
 * 계산 중에 온 부름은 지금 도는 계산에 끼지 않고, 그것이 끝난 뒤 시작하는 다음 계산 하나에 모두 탄다 -
 * 그래서 부름은 늘 **자기가 도착한 뒤에 시작한** 계산의 결과만 받는다(도착 전 결과로 방금 생긴 카드를 "없음"으로 보이지 않게).
 * 결과를 기억해 두지 않는다(끝나면 비운다). 실패는 그 계산을 기다린 모두에게 같은 오류로 간다 - 빈 성공으로 바꾸지 않는다.
 */
export function coalesce<K extends object, T>(): (key: K, run: () => Promise<T>) => Promise<T> {
  type Slot = { running: boolean; queued: { promise: Promise<T>; begin: () => void } | null };
  const slots = new WeakMap<K, Slot>();
  const start = (slot: Slot, run: () => Promise<T>): Promise<T> => {
    let p: Promise<T>;
    try {
      p = run();
    } catch (e) {
      p = Promise.reject(e);
    }
    slot.running = true;
    // 같은 반응 안에서 비우고 다음 것을 시작한다 - 그 사이에 온 부름이 따로 계산을 시작하는 틈이 없다.
    const next = (): void => {
      slot.running = false;
      const q = slot.queued;
      slot.queued = null;
      q?.begin();
    };
    p.then(next, next);
    return p;
  };
  return (key, run) => {
    let slot = slots.get(key);
    if (slot === undefined) {
      slot = { running: false, queued: null };
      slots.set(key, slot);
    }
    if (!slot.running) return start(slot, run);
    if (slot.queued === null) {
      const s = slot;
      let begin = (): void => {};
      const promise = new Promise<T>((ok, bad) => {
        begin = () => void start(s, run).then(ok, bad);
      });
      slot.queued = { promise, begin };
    }
    return slot.queued.promise;
  };
}

/** 데몬 길의 카드 읽기 - 앱마다 실행 1 + 대기 1. 사람과 무관한 부분만 나눠 쓰고, 권한이 걸린 조립은 부름마다 그 사람으로 한다. */
const sharedCards = coalesce<App, Cards>();

/**
 * 같은 "지금 할 일"을, 저장소마다의 카드 계산(동기 git 이 많다)을 일꾼 스레드에서 나란히 돌려 만든다(ORB-48) - 데몬 이벤트 루프를 붙잡지 않는다.
 * 카드 상태를 다 모은 뒤 attention 과 같은 조립(compose)으로 줄을 만든다. 겹쳐 온 부름은 coalesce 로 묶는다(ORB-369).
 * read 는 시험이 무거운 읽기를 바꿔 끼울 때만 준다.
 */
export async function attentionAsync(app: App, person: Person, read: ReadCard = (path, head, base) => cardStateOff(app, path, head, base, undefined, true)): Promise<Attention> {
  return composeCards(app, person, await sharedCards(app, () => loadCards(app, read)));
}

/** 정책 없는 저장소(ORB-253) - 원문 코드 대신 무엇을 하면 되는지. 자세한 안내·예시는 저장소 화면에. */
/** 결정 카드 질문(src/runner/card.ts - 카드 화면 해시에 든 글이라 그대로 둔다)을 홈 피드에서는 지금 말로(ORB-432 머지 → merge). 모르는 질문은 그대로. */
const QUESTION: Readonly<Record<string, string>> = { "이 변경을 머지해도 되는지 정해 주세요": "이 변경을 merge 할지 정해 주세요" };
export const questionText = (q: string): string => (Object.hasOwn(QUESTION, q) ? QUESTION[q]! : q);

export const NO_POLICY_WHY = "검사 규칙(.orbit/policy.json)이 없어요 - 저장소 화면에서 만드는 법과 예시를 보세요";

/** 본문이 빈 알림의 이유 줄 - 종류 원값(heartbeat.estop) 대신 쉬운 말(ORB-324). */
const EMPTY_WHY: Readonly<Record<string, string>> = { "heartbeat.estop": "멈춘 이유는 적지 않았어요 - 하트비트에서 풀 수 있어요" };
const EMPTY_WHY_DEFAULT = "자세한 설명이 없어요 - 눌러서 보세요";

/**
 * 알림이 알린 상태가 지금도 그런가(ORB-324) - 모두 멈춤은 지금 켜진 그 멈춤의 알림만(켤 때마다 한 장씩 쌓여도 지난 것은 세지 않는다),
 * 예산은 그 사건·창·정책이 아직 살아 있을 때만. 다른 종류와 확인 중 오류는 그렇다고 본다(막힘을 숨기지 않는다).
 */
const NOTICE_LIMIT = 50;
/**
 * 지금 할 일로 보일 읽지 않은 경고·긴급 알림 - 새 것부터 쪽을 넘기며 살아 있는 것만 상한까지(ORB-324 Codex r1).
 * 풀린 알림을 먼저 상한으로 자르면 켰다 끈 모두 멈춤 알림이 쌓여 지금 살아 있는 긴급 알림을 밀어낸다.
 * 새 카드 알림은 위의 카드 줄과 같은 것이다 - 겹쳐 보이거나, 답할 수 없는 사람에게 "결정"처럼 보이지 않게 뺀다(카드는 권한대로 위에서 보인다).
 */
function liveNotices(app: App, max: number, mask: (text: string) => string): Notification[] {
  const live = liveNotice(app);
  const out: Notification[] = [];
  const PAGE = 200;
  for (let offset = 0; out.length < max; offset += PAGE) {
    const page = listNotifications(app, { unread: true, minSeverity: "warn", limit: PAGE, offset }, mask);
    for (const n of page) if (n.kind !== "approval.new" && live(n) && out.length < max) out.push(n); // GUARD:orb324-live-before-limit
    if (page.length < PAGE) break;
  }
  return out;
}

function liveNotice(app: App): (n: Notification) => boolean {
  const now = app.now();
  const estop = estopState(app.home);
  return (n) => {
    try {
      if (n.kind === "heartbeat.estop") return estop.on && (estop.at === null || n.dedupeKey === `hb:estop:${estop.at}`); // GUARD:orb324-estop-live
      if (n.kind === "budget") return budgetNoticeLive(app, n.dedupeKey, now);
    } catch {
      /* 확인하지 못하면 보인다 */
    }
    return true;
  };
}

function compose(app: App, person: Person, projects: Project[], cardsOf: (p: Project, r: ProjectRepo) => RepoCards): Attention {
  const items: AttentionItem[] = [];
  const readOnlyDecisions: AttentionItem[] = [];
  const viewerMembership = person.role === "viewer" ? myRolesOf(app, person.id) : null;
  const mask = orbitAuthMasker(app);
  const push = (kind: AttentionKind, i: Omit<AttentionItem, "kind" | "mark">): void => {
    items.push({ kind, mark: MARK[kind], ...i });
  };
  // Read-only decision rows follow the same project membership scope as activity.
  const openCard = (mayDecide: boolean, i: Omit<AttentionItem, "kind" | "mark">): void => {
    const row = { ...i, title: mask(i.title), why: mask(i.why),
      ...(i.titleIssue && { titleIssue: { start: i.titleIssue.start, text: mask(i.titleIssue.text) } }) };
    if (mayDecide) push("decide", row);
    else if (viewerMembership && i.projectId !== null && Object.hasOwn(viewerMembership, i.projectId)) {
      readOnlyDecisions.push({ ...row, kind: "decide", mark: MARK.decide });
    }
  };

  for (const p of projects) {
    const mayDecide = canApprove(app, person.id, p.id);
    /** 카드 하나의 상태를 줄로 - 결정(답할 수 있으면) · 적용 대기 · 만료·빈틈. */
    const cardLines = (s: CardState, title: string, href: string, from: { agentId?: string } = {}): void => {
      const latest = s.versions?.find((v) => v.version === s.latest);
      if (latest === undefined) {
        const gaps = s.view?.gaps ?? [];
        if (gaps.length > 0) push("gap", { title, why: `미확인 항목 ${gaps.length}개 - ${gaps[0]}`, projectId: p.id, href, at: null, ...from });
        else if (mayDecide) push("decide", { title, why: "증거가 모였어요 - 결정 카드를 받으세요", projectId: p.id, href, at: null, ...from });
        return;
      }
      if (latest.state === "OPEN" && latest.fresh) openCard(mayDecide, { title, why: questionText(s.view?.question ?? "결정해 주세요"), projectId: p.id, href, at: null, ...from });
      else if (latest.state === "ANSWERED" && !latest.applied) push("apply", { title, why: latest.answer === "approve" && latest.identityVerified !== true ? `${latest.answeredBy ?? "?"} 님이 ${answered("approve")} 답했어요 - 신원을 확인하지 못한 답이라 적용해도 승인 효력이 없어요` : `${latest.answeredBy ?? "?"} 님이 ${answered(latest.answer)} 답했어요 - 적용해야 효력이 생겨요`, projectId: p.id, href, at: null, ...from });
      else if (latest.state === "EXPIRED" || !latest.fresh) push("gap", { title, why: "변경이 바뀌어 옛 카드가 만료됐어요 - 새 카드가 필요해요", ...codeOf(latest.staleReason ?? latest.expiredReason), projectId: p.id, href, at: null, ...from });
    };
    // 하트비트 감시가 낸 카드 - 기본 브랜치에 바로 커밋하면 그 카드(이전 머리 → 새 커밋)는 "HEAD 대 기본 base" 카드와 범위가 다르다.
    for (const r of p.repos) {
      const href = `#/projects/${p.id}/repos/${r.rootCommit}`;
      const title = p.name === r.name ? p.name : `${p.name} · ${r.name}`; // 이름이 같으면 한 번만(ORB-253)
      const { s, watch, ws, candidates } = cardsOf(p, r);
      // 기본 범위를 못 읽어도(정책 오류 등) 하트비트 카드는 자기 범위로 따로 본다.
      if (!s.available) push("gap", { title, why: s.code === "NO_POLICY" ? NO_POLICY_WHY : `변경을 읽지 못했어요: ${s.reason ?? "?"}`, projectId: p.id, href, at: null });
      // 빈 변경(base = head - 기본 브랜치 위)에는 결정할 것이 없다.
      else if (s.base === undefined || s.base !== s.head) cardLines(s, title, href);
      // 기본 범위와 같은 범위·같은 카드면 위에서 이미 보였다.
      if (watch !== null && ws !== null && ws.available && !(s.available && ws.cardId === s.cardId)) {
        cardLines(ws, `${title} · 커밋 ${watch.head.slice(0, 12)}`, `${href}?head=${watch.head}&base=${watch.base}`);
      } else if (watch !== null && ws !== null && !ws.available && s.available) {
        // 감시 카드를 못 읽으면 조용히 빼지 않는다 - 후보 카드와 같은 틈 줄(RV1-6). 기본 범위도 못 읽었으면 위 줄이 이미 말했다(두 번 말하지 않음).
        push("gap", { title: `${title} · 커밋 ${watch.head.slice(0, 12)}`, why: `변경을 읽지 못했어요: ${ws.reason ?? "?"}`, projectId: p.id, href: `${href}?head=${watch.head}&base=${watch.base}`, at: null });
      }
      // 위임 후보의 카드 - 기본 범위와 다른 범위라 저장소 화면 맨 아래에서야 보이던 것을, 같은 규칙으로 올린다.
      // 제목은 해시 대신 이슈 제목(ORB-369 J6-1: 해시만으로는 어느 이슈의 결정인지 몰랐다). 같은 제목이 또 나오면 둘째부터 짧은 해시를 끝에 붙여 가른다.
      const seen = new Set<string>();
      for (const { c, cs } of candidates) {
        const plain = `${title} · ${mask(c.workTitle)}`;
        const label = seen.has(plain) ? `${plain} · ${c.head.slice(0, 7)}` : plain;
        seen.add(plain);
        const candidateHref = `${href}?head=${c.head}&base=${c.base}`;
        if (cs.available) cardLines(cs, label, candidateHref, c.agentId === null ? {} : { agentId: c.agentId });
        else push("gap", { title: label, why: `변경을 읽지 못했어요: ${cs.reason ?? "?"}`, projectId: p.id, href: candidateHref, at: null });
      }
    }
    for (const w of listWork(app, { projectId: p.id, status: "blocked", limit: 20, withOrigin: true })) {
      push("blocked", {
        title: `${p.name} · ${mask(w.title)}`, why: "이슈가 막혔어요", projectId: p.id, href: `#/work/${w.id}`, at: w.updatedAt,
        workOrigin: w.workOrigin ?? "unknown",
      });
    }
  }

  for (const a of listApprovals(app, { status: ["open", "answered"] })) {
    const href = `#/approvals/${a.id}`;
    const titleIssue = a.display?.issue;
    if (a.status === "open") openCard(canApprove(app, person.id, a.projectId), { cardKind: a.kind, title: a.title, why: a.recommend === null ? "결정해 주세요" : `권장: ${Object.hasOwn(RECOMMEND_NAME, a.recommend) ? RECOMMEND_NAME[a.recommend] : a.recommend}`, projectId: a.projectId, href, at: a.createdAt, by: a.createdBy, ...(titleIssue && { titleIssue }) });
    else if (a.status === "answered") push("apply", { cardKind: a.kind, title: mask(a.title), why: `${answered(a.answer)} 답했어요 - 적용해야 효력이 생겨요`, projectId: a.projectId, href, at: a.answeredAt, by: a.createdBy,
      ...(titleIssue && { titleIssue: { start: titleIssue.start, text: mask(titleIssue.text) } }) });
  }

  for (const ag of listAgents(app)) {
    if (ag.holds.length > 0) push("blocked", { title: `에이전트 ${ag.name}`, why: `멈춤: ${ag.holds.join(", ")}`, projectId: ag.projectId, href: `#/agents/${ag.id}`, at: ag.updatedAt });
  }

  for (const n of liveNotices(app, NOTICE_LIMIT, mask)) {
    push(n.severity === "urgent" ? "blocked" : "alert", { title: n.title, why: n.body.split("\n")[0] || (EMPTY_WHY[n.kind] ?? EMPTY_WHY_DEFAULT), projectId: n.projectId, href: n.ref !== null && n.ref.startsWith("#/") ? n.ref : "#/now", at: n.at, notificationId: n.id });
  }

  const dayAgo = new Date(app.now().getTime() - 24 * 3600 * 1000).toISOString();
  const runs = listRuns(app, { limit: 200 });
  const cleared = probeFailureResolver(app, dayAgo);
  for (const r of runs) {
    if ((r.status === "failed" || r.status === "held") && (r.endedAt ?? r.startedAt) >= dayAgo) {
      if (cleared(r)) continue;
      // 예산 미설정으로 막힌 실행은 이유(예산 미설정)를 보이고 예산 화면으로 데려간다 - 거기서 바로 정한다(ORB-196).
      if (r.status === "held" && r.outcome === "admission:BUDGET_UNSET") {
        push("alert", { title: `run ${r.kind}${r.brain === null ? "" : ` · ${r.brain}`}`, why: `보류: ${r.error || "예산 미설정"} - 예산 화면에서 지금 정하세요`, run: runView(r), projectId: r.projectId, href: "#/budget", at: r.endedAt ?? r.startedAt });
        continue;
      }
      push("alert", { title: `run ${r.kind}${r.brain === null ? "" : ` · ${r.brain}`}`, why: `${r.status === "failed" ? "실패" : "보류"}: ${r.summary || r.outcome || r.error || "?"}`, run: runView(r), projectId: r.projectId, href: r.agentId === null ? "#/runs" : `#/agents/${r.agentId}`, at: r.endedAt ?? r.startedAt });
    }
  }

  items.sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind) || (y.at ?? "").localeCompare(x.at ?? ""));
  const counts = Object.fromEntries(ORDER.map((k) => [k, items.filter((i) => i.kind === k).length])) as Record<AttentionKind, number>;
  readOnlyDecisions.sort((x, y) => (y.at ?? "").localeCompare(x.at ?? ""));
  return { items, ...(readOnlyDecisions.length > 0 ? { readOnlyDecisions } : {}), counts, summary: { projects: projects.length, running: runs.filter((r) => r.status === "running").length, agents: listAgents(app).length, estop: estopState(app.home).on } };
}
