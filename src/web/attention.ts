// "지금 할 일" — 사람이 봐야 할 것만 모은다. 순서: 결정(내가 답할 수 있는 것) → 적용 대기 → 빈틈·막힘 → 알림.
// 각 줄은 기호 + 글자로 상태를 말한다(색에 기대지 않는다). 계산은 매번 원본(카드 파일·DB)에서 다시 한다.
import { listApprovals } from "../approvals/approvals.ts";
import type { App } from "../core/app.ts";
import { listAgents } from "../org/agents.ts";
import { type Person, canApprove, listProjects } from "../org/projects.ts";
import { listRuns } from "../org/runs.ts";
import { listWork } from "../org/work.ts";
import { listNotifications } from "../notify/notify.ts";
import { cardState } from "./gitcards.ts";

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

const MARK: Readonly<Record<AttentionKind, string>> = { decide: "◆ 결정", apply: "▲ 적용 대기", gap: "◇ 빈틈", blocked: "■ 막힘", alert: "● 알림" };
const ORDER: readonly AttentionKind[] = ["decide", "apply", "gap", "blocked", "alert"];

export function attention(app: App, person: Person): { items: AttentionItem[]; counts: Record<AttentionKind, number>; summary: { projects: number; running: number; agents: number } } {
  const items: AttentionItem[] = [];
  const push = (kind: AttentionKind, i: Omit<AttentionItem, "kind" | "mark">): void => {
    items.push({ kind, mark: MARK[kind], ...i });
  };
  const projects = listProjects(app);

  for (const p of projects) {
    const mayDecide = canApprove(app, person.id, p.id);
    for (const r of p.repos) {
      const href = `#/projects/${p.id}/repos/${r.rootCommit}`;
      const s = cardState(app, r.path);
      if (!s.available) {
        push("gap", { title: `${p.name} · ${r.name}`, why: `변경을 읽지 못했다: ${s.reason ?? "?"}`, projectId: p.id, href, at: null });
        continue;
      }
      const latest = s.versions?.find((v) => v.version === s.latest);
      if (latest === undefined) {
        const gaps = s.view?.gaps ?? [];
        if (gaps.length > 0) push("gap", { title: `${p.name} · ${r.name}`, why: `빈틈 ${gaps.length}개 — ${gaps[0]}`, projectId: p.id, href, at: null });
        else if (mayDecide) push("decide", { title: `${p.name} · ${r.name}`, why: "증거가 모였다 — 결정 카드를 받으세요", projectId: p.id, href, at: null });
        continue;
      }
      if (latest.state === "OPEN" && latest.fresh && mayDecide) push("decide", { title: `${p.name} · ${r.name}`, why: s.view?.question ?? "결정해 주세요", projectId: p.id, href, at: null });
      else if (latest.state === "ANSWERED" && !latest.applied) push("apply", { title: `${p.name} · ${r.name}`, why: `${latest.answeredBy ?? "?"} 님이 '${latest.answer ?? "?"}'로 답했다 — 적용해야 효력이 생긴다`, projectId: p.id, href, at: null });
      else if (latest.state === "EXPIRED" || !latest.fresh) push("gap", { title: `${p.name} · ${r.name}`, why: `변경이 바뀌어 옛 카드가 만료됐다(${latest.staleReason ?? latest.expiredReason ?? "?"}) — 새 카드가 필요하다`, projectId: p.id, href, at: null });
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
