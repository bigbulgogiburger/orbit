// "지금 할 일" — 사람이 봐야 할 것만 모은다. 순서: 결정(내가 답할 수 있는 것) → 적용 대기 → 빈틈·막힘 → 알림.
// 각 줄은 기호 + 글자로 상태를 말한다(색에 기대지 않는다). 계산은 매번 원본(카드 파일·DB)에서 다시 한다.
import { listApprovals } from "../approvals/approvals.ts";
import { budgetNoticeLive } from "../budget/budget.ts";
import type { App } from "../core/app.ts";
import { listAgents } from "../org/agents.ts";
import { type Person, type Project, type ProjectRepo, canApprove, listProjects } from "../org/projects.ts";
import { type Run, listRuns } from "../org/runs.ts";
import { listWork } from "../org/work.ts";
import { estopState } from "../heartbeat/index.ts";
import { type Notification, listNotifications } from "../notify/notify.ts";
import { type CardState, cardState } from "./gitcards.ts";
import { cardStateOff } from "./offload.ts";

export type AttentionKind = "decide" | "apply" | "gap" | "blocked" | "alert";
export type AttentionItem = {
  kind: AttentionKind;
  /** 화면 기호(색 없이도 읽힌다). */
  mark: string;
  title: string;
  why: string;
  projectId: string | null;
  /** 화면 안 길(#/…). */
  href: string;
  at: string | null;
  /** 이유 코드(STALE_UNKNOWN 등) — why 글에는 넣지 않고 화면이 쉬운 말로 바꾼다(ORB-255 Z-24). */
  code?: string;
  /** 실패·보류 run 경보 — 화면이 종류 이름·결과 문장을 run-text 표로 만든다(코드 원문을 본문에 두지 않게). */
  run?: { kind: string; status: string; outcome: string | null; summary: string; error: string | null; brain: string | null; refs: Record<string, unknown> };
  /** 카드를 낸 이("person:…"·"agent:…"·"system") — 화면이 '누가'를 리드로 짐작하지 않게(ORB-326 덧붙임 1). */
  by?: string;
  /** 알림에서 온 줄 — 화면이 같은 알림을 알림 칸과 겹쳐 보이지 않게 id 로 가른다(ORB-324). */
  notificationId?: string;
};

const REV = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** 답 원값 → 화면 이름 + 조사(ORB-296 Z-34 — 홈 피드에 답 원값(approve)이 그대로 보였다). 모르는 값은 원값 그대로(추측하지 않는다). */
const ANSWER_NAME: Readonly<Record<string, string>> = { approve: "'승인'으로", reject: "'거절'로", hold: "'보류'로" };
const RECOMMEND_NAME: Readonly<Record<string, string>> = { approve: "승인", reject: "거절", hold: "보류" };
// 모르는 값은 조사를 고를 수 없으니 '…라고'(받침과 상관없음) — 조사 병기를 쓰지 않는다(ORB-293 규칙)
const answered = (answer: string | null | undefined): string => (answer != null && Object.hasOwn(ANSWER_NAME, answer) ? ANSWER_NAME[answer]! : `'${answer ?? "?"}'라고`);
const codeOf = (c: string | null | undefined): { code?: string } => (c ? { code: c } : {});
/** 경보 run 의 화면용 사본 — 화면이 종류 이름(배포·관측 읽기…)과 결과 문장을 표로 만든다(ORB-255 Z-24). */
const runView = (r: Run): NonNullable<AttentionItem["run"]> => ({ kind: r.kind, status: r.status, outcome: r.outcome, summary: r.summary, error: r.error, brain: r.brain, refs: r.refs });

/**
 * 이 저장소에서 하트비트 감시가 낸 가장 새 카드의 범위 — 감시 run 이 남긴 저장소(refs.root)·head(commit)·base 로 고른다.
 * 저장소로 골라 읽으므로 다른 저장소·다른 종류 run 이 쌓여도 밀리지 않고, 기본 범위(HEAD·정책)를 못 읽어도 상관없다.
 * 범위를 남기기 전(ORB-46 전)의 run 은 고르지 않는다 — v0.6 출시 전의 개발용 기록뿐이고, 그 카드는 저장소 화면·알림 링크로 연다.
 */
function newestWatchCard(app: App, projectId: string, root: string): { head: string; base: string } | null {
  const [run] = listRuns(app, { projectId, kind: "watch", status: "succeeded", refRoot: root, limit: 1 });
  const { commit, base } = run?.refs ?? {};
  return typeof commit === "string" && typeof base === "string" && REV.test(commit) && REV.test(base) ? { head: commit, base } : null;
}

/** 위임 후보 하나 — 결정 카드까지 끝난 범위(head·base)와 그 카드. */
type Candidate = { head: string; base: string; cardId: string; at: string };

/** 저장소 하나에서 카드를 다시 읽을 후보의 상한 — 후보마다 비동기 git 이 더 든다. */
const CANDIDATE_LIMIT = 5;

/**
 * 답을 기다릴 수 있는 위임 후보 — 검토 중 일감마다 가장 새 위임 run 하나(다시 맡기면 옛 후보는 세지 않는다).
 * DB 에 남은 기록만 읽는다(git 없음). 위임 run 은 저장소를 refs.repoRoot 로 남긴다(감시 run 의 refs.root 와 다르다).
 */
function candidatesOf(app: App, projectId: string, root: string): Candidate[] {
  return listWork(app, { projectId, status: "in_review", limit: 200 })
    .flatMap((w): Candidate[] => {
      const [run] = listRuns(app, { projectId, workItemId: w.id, kind: "delegate", status: "succeeded", limit: 1 });
      if (run === undefined || run.outcome !== "candidate" || run.refs.repoRoot !== root) return [];
      const { commit, base, cardIds } = run.refs;
      const cardId = Array.isArray(cardIds) ? cardIds[0] : undefined;
      return typeof commit === "string" && typeof base === "string" && typeof cardId === "string" && REV.test(commit) && REV.test(base) ? [{ head: commit, base, cardId, at: run.startedAt }] : [];
    })
    .sort((x, y) => y.at.localeCompare(x.at));
}

/** 카드를 읽을 후보 — 위에서 이미 보인 카드(기본·감시 범위)와 저장된 기록에 이미 적용된 카드는 git 을 더 띄우지 않고 뺀다. */
function candidatesToRead(found: readonly Candidate[], s: CardState, ws: CardState | null): Candidate[] {
  const done = new Set<string | undefined>([s.cardId, ws?.cardId, ...(s.others ?? []).filter((o) => o.state === "APPLIED").map((o) => o.cardId)]);
  const byCard = new Map<string, Candidate>();
  for (const c of found) if (!done.has(c.cardId) && !byCard.has(c.cardId)) byCard.set(c.cardId, c);
  return [...byCard.values()].slice(0, CANDIDATE_LIMIT);
}

const MARK: Readonly<Record<AttentionKind, string>> = { decide: "◆ 결정", apply: "▲ 적용 대기", gap: "◇ 미확인 항목", blocked: "■ 막힘", alert: "● 알림" };
const ORDER: readonly AttentionKind[] = ["decide", "apply", "gap", "blocked", "alert"];

export type Attention = { items: AttentionItem[]; counts: Record<AttentionKind, number>; summary: { projects: number; running: number; agents: number; /** 지금 모두 멈춤인지(ORB-324) — 화면이 지난 멈춤을 지금 일처럼 말하지 않게 */ estop: boolean } };
/** 저장소 하나의 카드 상태 — 기본 범위(s)와, 범위가 다르면 하트비트 감시 카드(ws), 위임 후보 카드들. */
type RepoCards = { s: CardState; watch: { head: string; base: string } | null; ws: CardState | null; candidates: { c: Candidate; cs: CardState }[] };

/** 감시 카드가 기본 범위와 같은 범위면 위에서 이미 보였다 — 따로 읽지 않는다. */
const needsWatch = (s: CardState, watch: RepoCards["watch"]): watch is { head: string; base: string } =>
  watch !== null && !(s.available && s.head === watch.head && s.base === watch.base);

/** 위임 후보 카드를 읽는다 — 카드 상태 계산은 기본·감시 범위와 같은 길(read)이라 효력·낡음 규칙도 같다. */
async function candidateCards(app: App, projectId: string, root: string, s: CardState, ws: CardState | null, read: (head: string, base: string) => Promise<CardState>): Promise<RepoCards["candidates"]> {
  const out: RepoCards["candidates"] = [];
  for (const c of candidatesToRead(candidatesOf(app, projectId, root), s, ws)) out.push({ c, cs: await read(c.head, c.base) });
  return out;
}

export async function attention(app: App, person: Person): Promise<Attention> {
  const projects = listProjects(app);
  const byRepo = new Map<string, RepoCards>();
  for (const p of projects) for (const r of p.repos) {
    const s = await cardState(app, r.path);
    const watch = newestWatchCard(app, p.id, r.rootCommit);
    const ws = needsWatch(s, watch) ? await cardState(app, r.path, watch.head, watch.base) : null;
    const candidates = await candidateCards(app, p.id, r.rootCommit, s, ws, (head, base) => cardState(app, r.path, head, base));
    byRepo.set(`${p.id}\n${r.rootCommit}`, { s, watch, ws, candidates });
  }
  return compose(app, person, projects, (p, r) => byRepo.get(`${p.id}\n${r.rootCommit}`) as RepoCards);
}

/**
 * 같은 "지금 할 일"을, 저장소마다의 카드 계산(동기 git 이 많다)을 일꾼 스레드에서 나란히 돌려 만든다(ORB-48) — 데몬 이벤트 루프를 붙잡지 않는다.
 * 카드 상태를 다 모은 뒤 attention 과 같은 조립(compose)으로 줄을 만든다.
 */
export async function attentionAsync(app: App, person: Person): Promise<Attention> {
  const projects = listProjects(app);
  const pairs = projects.flatMap((p) => p.repos.map((r) => ({ p, r })));
  const got = await Promise.all(
    pairs.map(async ({ p, r }): Promise<RepoCards> => {
      const s = await cardStateOff(app, r.path);
      const watch = newestWatchCard(app, p.id, r.rootCommit);
      const ws = needsWatch(s, watch) ? await cardStateOff(app, r.path, watch.head, watch.base) : null;
      return { s, watch, ws, candidates: await candidateCards(app, p.id, r.rootCommit, s, ws, (head, base) => cardStateOff(app, r.path, head, base)) };
    }),
  );
  const byRepo = new Map(pairs.map(({ p, r }, i) => [`${p.id}\n${r.rootCommit}`, got[i] as RepoCards]));
  return compose(app, person, projects, (p, r) => byRepo.get(`${p.id}\n${r.rootCommit}`) as RepoCards);
}

/** 정책 없는 저장소(ORB-253) — 원문 코드 대신 무엇을 하면 되는지. 자세한 안내·예시는 저장소 화면에. */
export const NO_POLICY_WHY = "검사 규칙(.orbit/policy.json)이 없어요 - 저장소 화면에서 만드는 법과 예시를 보세요";

/** 본문이 빈 알림의 이유 줄 — 종류 원값(heartbeat.estop) 대신 쉬운 말(ORB-324). */
const EMPTY_WHY: Readonly<Record<string, string>> = { "heartbeat.estop": "멈춘 이유는 적지 않았어요 - 하트비트에서 풀 수 있어요" };
const EMPTY_WHY_DEFAULT = "자세한 설명이 없어요 - 눌러서 보세요";

/**
 * 알림이 알린 상태가 지금도 그런가(ORB-324) — 모두 멈춤은 지금 켜진 그 멈춤의 알림만(켤 때마다 한 장씩 쌓여도 지난 것은 세지 않는다),
 * 예산은 그 사건·창·정책이 아직 살아 있을 때만. 다른 종류와 확인 중 오류는 그렇다고 본다(막힘을 숨기지 않는다).
 */
const NOTICE_LIMIT = 50;
/**
 * 지금 할 일로 보일 읽지 않은 경고·긴급 알림 — 새 것부터 쪽을 넘기며 살아 있는 것만 상한까지(ORB-324 Codex r1).
 * 풀린 알림을 먼저 상한으로 자르면 켰다 끈 모두 멈춤 알림이 쌓여 지금 살아 있는 긴급 알림을 밀어낸다.
 * 새 카드 알림은 위의 카드 줄과 같은 것이다 — 겹쳐 보이거나, 답할 수 없는 사람에게 "결정"처럼 보이지 않게 뺀다(카드는 권한대로 위에서 보인다).
 */
function liveNotices(app: App, max: number): Notification[] {
  const live = liveNotice(app);
  const out: Notification[] = [];
  const PAGE = 200;
  for (let offset = 0; out.length < max; offset += PAGE) {
    const page = listNotifications(app, { unread: true, minSeverity: "warn", limit: PAGE, offset });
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
  const push = (kind: AttentionKind, i: Omit<AttentionItem, "kind" | "mark">): void => {
    items.push({ kind, mark: MARK[kind], ...i });
  };

  for (const p of projects) {
    const mayDecide = canApprove(app, person.id, p.id);
    /** 카드 하나의 상태를 줄로 — 결정(답할 수 있으면) · 적용 대기 · 만료·빈틈. */
    const cardLines = (s: CardState, title: string, href: string): void => {
      const latest = s.versions?.find((v) => v.version === s.latest);
      if (latest === undefined) {
        const gaps = s.view?.gaps ?? [];
        if (gaps.length > 0) push("gap", { title, why: `미확인 항목 ${gaps.length}개 - ${gaps[0]}`, projectId: p.id, href, at: null });
        else if (mayDecide) push("decide", { title, why: "증거가 모였어요 - 결정 카드를 받으세요", projectId: p.id, href, at: null });
        return;
      }
      if (latest.state === "OPEN" && latest.fresh && mayDecide) push("decide", { title, why: s.view?.question ?? "결정해 주세요", projectId: p.id, href, at: null });
      else if (latest.state === "ANSWERED" && !latest.applied) push("apply", { title, why: latest.answer === "approve" && latest.identityVerified !== true ? `${latest.answeredBy ?? "?"} 님이 ${answered("approve")} 답했어요 - 신원을 확인하지 못한 답이라 적용해도 승인 효력이 없어요` : `${latest.answeredBy ?? "?"} 님이 ${answered(latest.answer)} 답했어요 - 적용해야 효력이 생겨요`, projectId: p.id, href, at: null });
      else if (latest.state === "EXPIRED" || !latest.fresh) push("gap", { title, why: "변경이 바뀌어 옛 카드가 만료됐어요 - 새 카드가 필요해요", ...codeOf(latest.staleReason ?? latest.expiredReason), projectId: p.id, href, at: null });
    };
    // 하트비트 감시가 낸 카드 — 기본 브랜치에 바로 커밋하면 그 카드(이전 머리 → 새 커밋)는 "HEAD 대 기본 base" 카드와 범위가 다르다.
    for (const r of p.repos) {
      const href = `#/projects/${p.id}/repos/${r.rootCommit}`;
      const title = p.name === r.name ? p.name : `${p.name} · ${r.name}`; // 이름이 같으면 한 번만(ORB-253)
      const { s, watch, ws, candidates } = cardsOf(p, r);
      // 기본 범위를 못 읽어도(정책 오류 등) 하트비트 카드는 자기 범위로 따로 본다.
      if (!s.available) push("gap", { title, why: s.code === "NO_POLICY" ? NO_POLICY_WHY : `변경을 읽지 못했어요: ${s.reason ?? "?"}`, projectId: p.id, href, at: null });
      // 빈 변경(base = head — 기본 브랜치 위)에는 결정할 것이 없다.
      else if (s.base === undefined || s.base !== s.head) cardLines(s, title, href);
      // 기본 범위와 같은 범위·같은 카드면 위에서 이미 보였다.
      if (watch !== null && ws !== null && ws.available && !(s.available && ws.cardId === s.cardId)) {
        cardLines(ws, `${title} · 커밋 ${watch.head.slice(0, 12)}`, `${href}?head=${watch.head}&base=${watch.base}`);
      }
      // 위임 후보의 카드 — 기본 범위와 다른 범위라 저장소 화면 맨 아래에서야 보이던 것을, 같은 규칙으로 올린다.
      for (const { c, cs } of candidates) {
        const label = `${title} · 위임 후보 ${c.head.slice(0, 12)}`;
        const candidateHref = `${href}?head=${c.head}&base=${c.base}`;
        if (cs.available) cardLines(cs, label, candidateHref);
        else push("gap", { title: label, why: `변경을 읽지 못했어요: ${cs.reason ?? "?"}`, projectId: p.id, href: candidateHref, at: null });
      }
    }
    for (const w of listWork(app, { projectId: p.id, status: "blocked", limit: 20 })) {
      push("blocked", { title: `${p.name} · ${w.title}`, why: "이슈가 막혔어요", projectId: p.id, href: `#/work/${w.id}`, at: w.updatedAt });
    }
  }

  for (const a of listApprovals(app, { status: ["open", "answered"] })) {
    const href = `#/approvals/${a.id}`;
    if (a.status === "open" && canApprove(app, person.id, a.projectId)) push("decide", { title: a.title, why: a.recommend === null ? "결정해 주세요" : `권장: ${Object.hasOwn(RECOMMEND_NAME, a.recommend) ? RECOMMEND_NAME[a.recommend] : a.recommend}`, projectId: a.projectId, href, at: a.createdAt, by: a.createdBy });
    else if (a.status === "answered") push("apply", { title: a.title, why: `${answered(a.answer)} 답했어요 - 적용해야 효력이 생겨요`, projectId: a.projectId, href, at: a.answeredAt, by: a.createdBy });
  }

  for (const ag of listAgents(app)) {
    if (ag.holds.length > 0) push("blocked", { title: `에이전트 ${ag.name}`, why: `멈춤: ${ag.holds.join(", ")}`, projectId: ag.projectId, href: `#/agents/${ag.id}`, at: ag.updatedAt });
  }

  for (const n of liveNotices(app, NOTICE_LIMIT)) {
    push(n.severity === "urgent" ? "blocked" : "alert", { title: n.title, why: n.body.split("\n")[0] || (EMPTY_WHY[n.kind] ?? EMPTY_WHY_DEFAULT), projectId: n.projectId, href: n.ref !== null && n.ref.startsWith("#/") ? n.ref : "#/now", at: n.at, notificationId: n.id });
  }

  const dayAgo = new Date(app.now().getTime() - 24 * 3600 * 1000).toISOString();
  const runs = listRuns(app, { limit: 200 });
  for (const r of runs) {
    if ((r.status === "failed" || r.status === "held") && (r.endedAt ?? r.startedAt) >= dayAgo) {
      // 예산 미설정으로 막힌 실행은 이유(예산 미설정)를 보이고 예산 화면으로 데려간다 — 거기서 바로 정한다(ORB-196).
      if (r.status === "held" && r.outcome === "admission:BUDGET_UNSET") {
        push("alert", { title: `run ${r.kind}${r.brain === null ? "" : ` · ${r.brain}`}`, why: `보류: ${r.error || "예산 미설정"} - 예산 화면에서 지금 정하세요`, run: runView(r), projectId: r.projectId, href: "#/budget", at: r.endedAt ?? r.startedAt });
        continue;
      }
      push("alert", { title: `run ${r.kind}${r.brain === null ? "" : ` · ${r.brain}`}`, why: `${r.status === "failed" ? "실패" : "보류"}: ${r.summary || r.outcome || r.error || "?"}`, run: runView(r), projectId: r.projectId, href: r.agentId === null ? "#/runs" : `#/agents/${r.agentId}`, at: r.endedAt ?? r.startedAt });
    }
  }

  items.sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind) || (y.at ?? "").localeCompare(x.at ?? ""));
  const counts = Object.fromEntries(ORDER.map((k) => [k, items.filter((i) => i.kind === k).length])) as Record<AttentionKind, number>;
  return { items, counts, summary: { projects: projects.length, running: runs.filter((r) => r.status === "running").length, agents: listAgents(app).length, estop: estopState(app.home).on } };
}
