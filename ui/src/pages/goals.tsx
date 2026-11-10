// 목표 — 목표 → 일감으로 이어진다. 진척은 아래 일감에서 센다.
import { Check, Plus, Target } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ActionButton, EmptyState, ErrorState, PageHeader, PageSkeleton, StateBadge } from "@/components/common";
import { useApi } from "@/hooks/use-api";
import { enc, post } from "@/lib/api";
import { bumpChange, openCreate } from "@/lib/store";
import type { Goal } from "@/lib/types";

const GOAL_STATE: Record<string, { key: string; text: string }> = {
  active: { key: "active", text: "진행" },
  done: { key: "succeeded", text: "끝" },
  dropped: { key: "cancelled", text: "버림" },
};

function GoalNode({ g, depth, onChange }: { g: Goal; depth: number; onChange: () => void }) {
  const pct = g.total === 0 ? 0 : Math.round((g.done / g.total) * 100);
  const st = GOAL_STATE[g.status]!;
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
              일감 {g.done}/{g.total}
              {g.blocked > 0 && <span className="text-bad"> · 막힘 {g.blocked}</span>}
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
