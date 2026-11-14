// 목표 — 목표 → 일감으로 이어진다. 진척은 아래 일감에서 센다(하위 목표 포함).
// 숫자는 일감 목록(목표·상태로 거른 주소)으로 가는 링크, 펼치면 이어진 일감이 막힘부터 보인다(ORB-257).
import { useState } from "react";
import { Check, ChevronDown, Plus, Target } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ActionButton, EmptyState, ErrorState, PageHeader, PageSkeleton, StateBadge } from "@/components/common";
import { WorkIcon } from "@/components/status-icon";
import { useApi } from "@/hooks/use-api";
import { enc, post } from "@/lib/api";
import { bumpChange, openCreate } from "@/lib/store";
import { GOAL_WORK_ORDER, goalWork, workApiPath, workListCapped, workListHref } from "@/lib/goal-work";
import { WORK } from "@/lib/labels";
import type { Goal, WorkItem } from "@/lib/types";

/** 펼친 목록에 바로 보일 일감 수 — 넘으면 「모두 보기」로 일감 목록에. */
const SHOW = 8;

const GOAL_STATE: Record<string, { key: string; text: string }> = {
  active: { key: "active", text: "진행" },
  done: { key: "succeeded", text: "끝" },
  dropped: { key: "cancelled", text: "버림" },
};

/** 목표에 이어진 일감(하위 목표 포함) — 펼칠 때 그 목표만 서버에 묻는다(취소 빼고). 상태 표지·이름·링크, 막힘이 위로. */
function GoalWork({ g }: { g: Goal }) {
  // 막힌 일감은 따로 묻는다 — 한 번에 물으면 서버 상한(500, 우선순위 순)에 밀려 막힌 일감이 빠질 수 있다(Codex r2)
  const blocked = useApi<{ items: WorkItem[] }>(workApiPath({ goalId: g.id }, ["blocked"]));
  const rest = useApi<{ items: WorkItem[] }>(workApiPath({ goalId: g.id }, GOAL_WORK_ORDER.filter((st) => st !== "blocked")));
  if (blocked.error || rest.error) return <p className="px-1 text-xs text-muted-foreground">일감을 읽지 못했어요 — 숫자를 누르면 일감 목록에서 볼 수 있어요.</p>;
  if (!blocked.data || !rest.data) return <p className="px-1 text-xs text-muted-foreground">일감을 읽는 중이에요…</p>;
  const xs = goalWork(g, [...blocked.data.items, ...rest.data.items]);
  const capped = workListCapped(blocked.data.items.length) || workListCapped(rest.data.items.length); // 상한에 닿아 다 못 받았을 수 있다(Codex r3)
  if (xs.length === 0)
    return (
      <p className="flex flex-wrap items-center gap-2 px-1 text-xs text-muted-foreground">
        이어진 일감이 없어요 — 일감을 만들 때 「목표」를 고르면 여기 이어져요.
        <Button size="xs" variant="outline" className="rounded-full" onClick={() => openCreate("work", { goalId: g.id })}>
          <Plus /> 이 목표에 일감 만들기
        </Button>
      </p>
    );
  return (
    <ul className="space-y-0.5" aria-label={`${g.title}에 이어진 일감`}>
      {xs.slice(0, SHOW).map((w) => (
        <li key={w.id}>
          <a href={`#/work/${enc(w.id)}`} className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-muted/60">
            <WorkIcon status={w.status} />
            <span className={cn("shrink-0 text-xs font-medium", w.status === "blocked" ? "text-bad" : "text-muted-foreground")}>{WORK[w.status]?.text ?? w.status}</span>
            <span className="min-w-0 flex-1 truncate" title={w.title}>{w.title}</span>
          </a>
        </li>
      ))}
      {xs.length > SHOW && (
        <li>
          <a href={workListHref({ goalId: g.id })} className="block px-2 py-1 text-xs font-medium text-primary hover:underline">
            모두 보기({capped ? `${xs.length}건 넘음` : xs.length}) →
          </a>
        </li>
      )}
    </ul>
  );
}

function GoalNode({ g, depth, onChange }: { g: Goal; depth: number; onChange: () => void }) {
  const pct = g.total === 0 ? 0 : Math.round((g.done / g.total) * 100);
  const st = GOAL_STATE[g.status]!;
  // 막힌 일감이 있으면 처음부터 펼쳐 둔다 — 목표에서 막힌 일감까지 한 번에(ORB-257)
  const [open, setOpen] = useState(g.blocked > 0);
  return (
    <li className={cn(depth > 0 && "relative pl-5 before:absolute before:top-0 before:bottom-0 before:left-2 before:w-px before:bg-border")}>
      <div className={cn("surface lift my-2 flex flex-col gap-3 p-4 sm:flex-row sm:items-center", g.status !== "active" && "opacity-75")}>
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-xl", g.status === "done" ? "bg-ok-soft text-ok" : "bg-secondary text-primary")}>
            {g.status === "done" ? <Check className="size-4" aria-hidden="true" /> : <Target className="size-4" aria-hidden="true" />}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <b className="truncate text-[15px]" title={g.title}>{g.title}</b>
              <StateBadge k={st.key} text={st.text} />
            </div>
            {g.body && <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{g.body}</p>}
          </div>
        </div>
        <div className="flex items-center gap-3 sm:w-72">
          <div className="min-w-0 flex-1">
            <Progress value={pct} aria-label={`진척 ${pct}%`} className="h-2" />
            <p className="tnum mt-1 text-[11px] text-muted-foreground">
              <a href={workListHref({ goalId: g.id })} className="hover:text-foreground hover:underline" title="이 목표(하위 목표 포함)의 일감 목록">
                일감 {g.done}/{g.total}
              </a>
              {g.blocked > 0 && (
                <>
                  {" · "}
                  <a href={workListHref({ goalId: g.id, status: "blocked" })} className="font-medium text-bad underline-offset-2 hover:underline" title="막힌 일감만 거른 목록">
                    막힘 {g.blocked}
                  </a>
                </>
              )}
              <span className="ml-1">· {pct}%</span>
            </p>
          </div>
          <Button variant="ghost" size="icon-sm" className="rounded-full" aria-label={`${g.title} 아래에 목표 더하기`} onClick={() => openCreate("goal", { parentId: g.id })}>
            <Plus />
          </Button>
          {g.status === "active" && (
            <ActionButton size="sm" variant="outline" className="rounded-full" onAct={() => post(`/api/goals/${enc(g.id)}/status`, { status: "done" })} ok="끝냈어요 🎉" after={onChange}>
              끝
            </ActionButton>
          )}
        </div>
      </div>
      <div className="-mt-1 mb-2 pl-1">
        <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
          <ChevronDown className={cn("size-3.5 transition-transform", !open && "-rotate-90")} aria-hidden="true" />
          이어진 일감 {g.total}
        </button>
        {open && (
          <div className="mt-1 rounded-xl border bg-card/60 p-1.5">
            <GoalWork g={g} />
          </div>
        )}
      </div>
      {g.children.length > 0 && (
        <ul>
          {g.children.map((c) => (
            <GoalNode key={c.id} g={c} depth={depth + 1} onChange={onChange} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function GoalsPage() {
  const q = useApi<{ roots: Goal[] }>("/api/goals");
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const roots = q.data.roots;
  const refresh = () => {
    q.reload();
    bumpChange();
  };
  return (
    <div className="space-y-6">
      <PageHeader
        title="목표"
        description="목표 → 일감으로 이어져요. 진척은 아래 일감에서 세요."
        actions={
          <Button className="rounded-full" onClick={() => openCreate("goal")}>
            <Plus /> 목표 만들기
          </Button>
        }
      />
      {roots.length === 0 ? (
        <div className="surface">
          <EmptyState
            title="목표가 없어요"
            hint="큰 목표를 하나 정하고 일감을 거기에 이어 보세요."
            action={
              <Button className="rounded-full" onClick={() => openCreate("goal")}>
                <Plus /> 목표 만들기
              </Button>
            }
          />
        </div>
      ) : (
        <ul className="stagger">
          {roots.map((g) => (
            <GoalNode key={g.id} g={g} depth={0} onChange={refresh} />
          ))}
        </ul>
      )}
    </div>
  );
}
