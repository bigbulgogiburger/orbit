// 목표 — 목표 → 일감으로 이어진다. 진척은 아래 일감에서 센다(하위 목표 포함).
// 숫자는 일감 목록(목표·상태로 거른 주소)으로 가는 링크, 펼치면 이어진 일감이 막힘부터 보인다(ORB-257).
import { useState } from "react";
import { Check, Plus, Target } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { ActionButton, EmptyState, ErrorState, Notice, ListGroup, ListRow, PageHeader, PageSkeleton, StateBadge } from "@/components/common";
import { WorkIcon } from "@/components/status-icon";
import { useDir } from "@/hooks/use-directory";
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
  done: { key: "succeeded", text: "완료" },
  dropped: { key: "cancelled", text: "버림" },
};

/** 목표에 이어진 일감(하위 목표 포함) — 펼칠 때 그 목표만 서버에 묻는다(취소 빼고). 상태 표지·이름·링크, 막힘이 위로. */
function GoalWork({ g }: { g: Goal }) {
  // 막힌 일감은 따로 묻는다 — 한 번에 물으면 서버 상한(500, 우선순위 순)에 밀려 막힌 일감이 빠질 수 있다(Codex r2)
  const blocked = useApi<{ items: WorkItem[] }>(workApiPath({ goalId: g.id }, ["blocked"]));
  const rest = useApi<{ items: WorkItem[] }>(workApiPath({ goalId: g.id }, GOAL_WORK_ORDER.filter((st) => st !== "blocked")));
  if (blocked.error || rest.error) return <p className="px-1 text-xs text-muted-foreground">이슈를 읽지 못했어요 - 숫자를 누르면 이슈 목록에서 볼 수 있어요.</p>;
  if (!blocked.data || !rest.data) return <p className="px-1 text-xs text-muted-foreground">이슈를 읽는 중이에요…</p>;
  const xs = goalWork(g, [...blocked.data.items, ...rest.data.items]);
  const capped = workListCapped(blocked.data.items.length) || workListCapped(rest.data.items.length); // 상한에 닿아 다 못 받았을 수 있다(Codex r3)
  if (xs.length === 0)
    return (
      <p className="flex flex-wrap items-center gap-2 px-1 text-xs text-muted-foreground">
        연결된 이슈가 없어요 - 이슈를 만들 때 「목표」를 고르면 여기 연결돼요.
        <Button size="sm" variant="outline" className="rounded-md" onClick={() => openCreate("work", { goalId: g.id })}>
          <Plus /> 이 목표에 이슈 만들기
        </Button>
      </p>
    );
  return (
    <ListGroup aria-label={`${g.title}에 연결된 이슈`}>
      {xs.slice(0, SHOW).map((w) => (
        <ListRow key={w.id} href={`#/work/${enc(w.id)}`} icon={<WorkIcon status={w.status} />} title={w.title} badges={<StateBadge k={w.status} text={w.status === "blocked" ? "막힘" : WORK[w.status]?.text ?? "확인 못 함"} />} />
      ))}
      {xs.length > SHOW && (
        <div>
          <a href={workListHref({ goalId: g.id })} className="block px-2 py-1 text-xs font-medium text-primary hover:underline">
            모두 보기({capped ? `${xs.length}건 넘음` : xs.length}) →
          </a>
        </div>
      )}
    </ListGroup>
  );
}

function GoalNode({ g, depth, onChange }: { g: Goal; depth: number; onChange: () => void }) {
  const pct = g.total === 0 ? 0 : Math.round((g.done / g.total) * 100);
  const st = GOAL_STATE[g.status]!;
  // 막힌 일감이 있으면 처음부터 펼쳐 둔다 — 목표에서 막힌 일감까지 한 번에(ORB-257)
  const [open, setOpen] = useState(g.blocked > 0);
  return (
    <div className={cn(depth > 0 && "border-l border-border pl-3")}>
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="min-h-10 cursor-pointer list-none"><ListRow title={g.title} icon={g.status === "done" ? <Check className="size-4" /> : <Target className="size-4" />}
        badges={<StateBadge k={st.key} text={st.text} />} meta={<span className="tnum inline-flex flex-wrap items-center gap-2"><progress value={pct} max={100} aria-label={`진척 ${pct}%`} className="h-1 w-20 accent-primary" />이슈 {g.done}/{g.total} · 막힘 {g.blocked} · {pct}%</span>}
        action={<Button variant="ghost" size="icon-sm" aria-label={`${g.title} 아래에 목표 추가`} onClick={() => openCreate("goal", { parentId: g.id })}><Plus /></Button>} /></summary>
      {open && <div className="space-y-3 border-t border-border p-3">
            {g.body && <p className="text-sm break-words">{g.body}</p>}
            <p className="tnum text-xs text-muted-foreground">
              <a href={workListHref({ goalId: g.id })} className="hover:text-foreground hover:underline" title="이 목표(하위 목표 포함)의 이슈 목록">
                이슈 {g.done}/{g.total}
              </a>
              {g.blocked > 0 && (
                <>
                  {" · "}
                  <a href={workListHref({ goalId: g.id, status: "blocked" })} className="font-medium text-bad underline-offset-2 hover:underline" title="막힌 이슈만 거른 목록">
                    막힘 {g.blocked}
                  </a>
                </>
              )}
              <span className="ml-1">· {pct}%</span>
            </p>
          {g.status === "active" && (
            <ActionButton size="sm" variant="outline" className="rounded-md" onAct={() => post(`/api/goals/${enc(g.id)}/status`, { status: "done" })} ok="끝냈어요 🎉" after={onChange}>
              끝
            </ActionButton>
          )}
            <GoalWork g={g} />
      </div>}
      </details>
      {g.children.length > 0 && (
        <div>
          {g.children.map((c) => (
            <GoalNode key={c.id} g={c} depth={depth + 1} onChange={onChange} />
          ))}
        </div>
      )}
    </div>
  );
}

export function GoalsPage() {
  const dir = useDir();
  const q = useApi<{ roots: Goal[] }>("/api/goals");
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const roots = q.data.roots;
  const refresh = () => {
    q.reload();
    bumpChange();
  };
  return (
    <div className="space-y-7">
      <PageHeader
        title="목표"
        description="큰 목표를 정하고 이슈를 이어 진척을 봐요."
        actions={
          <Button className="rounded-md" onClick={() => openCreate("goal")}>
            <Plus /> 목표 만들기
          </Button>
        }
      />
      {dir.attention?.summary.estop === true && <Notice tone="bad" action={<Button size="sm" variant="outline" asChild><a href="#/heartbeat">상태 보기</a></Button>}>모두 멈춤 중이에요. 새 자동 실행과 배포를 시작하지 않아요.</Notice>}
      {roots.length === 0 ? (
        <div className="surface">
          <EmptyState
            title="목표가 없어요"
            hint="큰 목표를 하나 정하고 이슈를 거기에 이어 보세요."
          />
        </div>
      ) : (
        <ListGroup aria-label="목표">
          {roots.map((g) => (
            <GoalNode key={g.id} g={g} depth={0} onChange={refresh} />
          ))}
        </ListGroup>
      )}
    </div>
  );
}
