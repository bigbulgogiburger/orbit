// "지금 할 일" — 사람이 봐야 할 것만 모은다. 순서: 결정(내가 답할 수 있는 것) → 적용 대기 → 빈틈·막힘 → 알림.
// 각 줄은 기호 + 글자로 상태를 말한다(색에 기대지 않는다). 계산은 매번 원본(카드 파일·DB)에서 다시 한다.
import { listApprovals } from "../approvals/approvals.ts";
import type { App } from "../core/app.ts";
import { listAgents } from "../org/agents.ts";
import { type Person, type Project, type ProjectRepo, canApprove, listProjects } from "../org/projects.ts";
import { listRuns } from "../org/runs.ts";
import { listWork } from "../org/work.ts";
import { listNotifications } from "../notify/notify.ts";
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
};

const REV = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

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

const MARK: Readonly<Record<AttentionKind, string>> = { decide: "◆ 결정", apply: "▲ 적용 대기", gap: "◇ 빈틈", blocked: "■ 막힘", alert: "● 알림" };
const ORDER: readonly AttentionKind[] = ["decide", "apply", "gap", "blocked", "alert"];

export type Attention = { items: AttentionItem[]; counts: Record<AttentionKind, number>; summary: { projects: number; running: number; agents: number } };
/** 저장소 하나의 카드 상태 — 기본 범위(s)와, 범위가 다르면 하트비트 감시 카드(ws). */
type RepoCards = { s: CardState; watch: { head: string; base: string } | null; ws: CardState | null };

/** 감시 카드가 기본 범위와 같은 범위면 위에서 이미 보였다 — 따로 읽지 않는다. */
const needsWatch = (s: CardState, watch: RepoCards["watch"]): watch is { head: string; base: string } =>
  watch !== null && !(s.available && s.head === watch.head && s.base === watch.base);

export async function attention(app: App, person: Person): Promise<Attention> {
  const projects = listProjects(app);
  const byRepo = new Map<string, RepoCards>();
  for (const p of projects) for (const r of p.repos) {
    const s = await cardState(app, r.path);
    const watch = newestWatchCard(app, p.id, r.rootCommit);
    const ws = needsWatch(s, watch) ? await cardState(app, r.path, watch.head, watch.base) : null;
    byRepo.set(`${p.id}\n${r.rootCommit}`, { s, watch, ws });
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
      return { s, watch, ws: needsWatch(s, watch) ? await cardStateOff(app, r.path, watch.head, watch.base) : null };
    }),
  );
  const byRepo = new Map(pairs.map(({ p, r }, i) => [`${p.id}\n${r.rootCommit}`, got[i] as RepoCards]));
  return compose(app, person, projects, (p, r) => byRepo.get(`${p.id}\n${r.rootCommit}`) as RepoCards);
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
        if (gaps.length > 0) push("gap", { title, why: `빈틈 ${gaps.length}개 — ${gaps[0]}`, projectId: p.id, href, at: null });
        else if (mayDecide) push("decide", { title, why: "증거가 모였다 — 결정 카드를 받으세요", projectId: p.id, href, at: null });
        return;
      }
      if (latest.state === "OPEN" && latest.fresh && mayDecide) push("decide", { title, why: s.view?.question ?? "결정해 주세요", projectId: p.id, href, at: null });
      else if (latest.state === "ANSWERED" && !latest.applied) push("apply", { title, why: `${latest.answeredBy ?? "?"} 님이 '${latest.answer ?? "?"}'로 답했다 — 적용해야 효력이 생긴다`, projectId: p.id, href, at: null });
      else if (latest.state === "EXPIRED" || !latest.fresh) push("gap", { title, why: `변경이 바뀌어 옛 카드가 만료됐다(${latest.staleReason ?? latest.expiredReason ?? "?"}) — 새 카드가 필요하다`, projectId: p.id, href, at: null });
    };
    // 하트비트 감시가 낸 카드 — 기본 브랜치에 바로 커밋하면 그 카드(이전 머리 → 새 커밋)는 "HEAD 대 기본 base" 카드와 범위가 다르다.
    for (const r of p.repos) {
      const href = `#/projects/${p.id}/repos/${r.rootCommit}`;
      const title = `${p.name} · ${r.name}`;
      const { s, watch, ws } = cardsOf(p, r);
      // 기본 범위를 못 읽어도(정책 오류 등) 하트비트 카드는 자기 범위로 따로 본다.
      if (!s.available) push("gap", { title, why: `변경을 읽지 못했다: ${s.reason ?? "?"}`, projectId: p.id, href, at: null });
      // 빈 변경(base = head — 기본 브랜치 위)에는 결정할 것이 없다.
      else if (s.base === undefined || s.base !== s.head) cardLines(s, title, href);
      // 기본 범위와 같은 범위·같은 카드면 위에서 이미 보였다.
      if (watch !== null && ws !== null && ws.available && !(s.available && ws.cardId === s.cardId)) {
        cardLines(ws, `${title} · 커밋 ${watch.head.slice(0, 12)}`, `${href}?head=${watch.head}&base=${watch.base}`);
      }
    }
    for (const w of listWork(app, { projectId: p.id, status: "blocked", limit: 20 })) {
      push("blocked", { title: `${p.name} · ${w.title}`, why: "일감이 막혔다", projectId: p.id, href: `#/work/${w.id}`, at: w.updatedAt });
    }
  }

  for (const a of listApprovals(app, { status: ["open", "answered"] })) {
    const href = `#/approvals/${a.id}`;
    if (a.status === "open" && canApprove(app, person.id, a.projectId)) push("decide", { title: a.title, why: a.recommend === null ? "결정해 주세요" : `권장: ${a.recommend}`, projectId: a.projectId, href, at: a.createdAt });
    else if (a.status === "answered") push("apply", { title: a.title, why: `'${a.answer ?? "?"}'로 답했다 — 적용해야 효력이 생긴다`, projectId: a.projectId, href, at: a.answeredAt });
  }

  for (const ag of listAgents(app)) {
    if (ag.holds.length > 0) push("blocked", { title: `에이전트 ${ag.name}`, why: `멈춤: ${ag.holds.join(", ")}`, projectId: ag.projectId, href: `#/agents/${ag.id}`, at: ag.updatedAt });
  }

  for (const n of listNotifications(app, { unread: true, minSeverity: "warn", limit: 50 })) {
    // 새 카드 알림은 위의 카드 줄과 같은 것이다 — 겹쳐 보이거나, 답할 수 없는 사람에게 "결정"처럼 보이지 않게 뺀다(카드는 권한대로 위에서 보인다).
    if (n.kind === "approval.new") continue;
    push(n.severity === "urgent" ? "blocked" : "alert", { title: n.title, why: n.body.split("\n")[0] || n.kind, projectId: n.projectId, href: n.ref !== null && n.ref.startsWith("#/") ? n.ref : "#/now", at: n.at });
  }

  const dayAgo = new Date(app.now().getTime() - 24 * 3600 * 1000).toISOString();
  const runs = listRuns(app, { limit: 200 });
  for (const r of runs) {
    if ((r.status === "failed" || r.status === "held") && (r.endedAt ?? r.startedAt) >= dayAgo) {
      push("alert", { title: `run ${r.kind}${r.brain === null ? "" : ` · ${r.brain}`}`, why: `${r.status === "failed" ? "실패" : "보류"}: ${r.summary || r.outcome || r.error || "?"}`, projectId: r.projectId, href: r.agentId === null ? "#/runs" : `#/agents/${r.agentId}`, at: r.endedAt ?? r.startedAt });
    }
  }

  items.sort((x, y) => ORDER.indexOf(x.kind) - ORDER.indexOf(y.kind) || (y.at ?? "").localeCompare(x.at ?? ""));
  const counts = Object.fromEntries(ORDER.map((k) => [k, items.filter((i) => i.kind === k).length])) as Record<AttentionKind, number>;
  return { items, counts, summary: { projects: projects.length, running: runs.filter((r) => r.status === "running").length, agents: listAgents(app).length } };
}
