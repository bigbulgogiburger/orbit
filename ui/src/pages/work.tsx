// 일감 — Linear 같은 촘촘한 목록(상태별 묶음)과 보드, 일감 상세(전이). 진행 중으로 들어가는 길은 담당 에이전트의 집기(checkout)뿐이다.
import { useState } from "react";
import { ChevronDown, Columns3, Plus, Rows3 } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ActionButton, Actor, AgentChip, EmptyState, ErrorState, IdChip, KV, PageHeader, PageSkeleton, Prose, Section, StateBadge, Tone, When } from "@/components/common";
import { WorkIcon } from "@/components/status-icon";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { go } from "@/hooks/use-route";
import { enc, post } from "@/lib/api";
import { absTime } from "@/lib/format";
import { PRIORITY, WORK, WORK_BOARD, WORK_KIND, WORK_NEXT } from "@/lib/labels";
import { bumpChange, openCreate } from "@/lib/store";
import type { WorkDetail, WorkItem } from "@/lib/types";

type View = "list" | "board";
function loadView(): View {
  try {
    return localStorage.getItem("orbit-work-view") === "board" ? "board" : "list";
  } catch {
    return "list";
  }
}

function PriorityChip({ p }: { p: string }) {
  return (
    <Tone tone={PRIORITY[p]?.tone ?? "muted"} className="h-5 px-1.5 font-mono text-[11px]" title={`${p} ${PRIORITY[p]?.text ?? ""}`}>
      {p}
    </Tone>
  );
}

function Row({ w, projectName }: { w: WorkItem; projectName: string }) {
  return (
    <a href={`#/work/${enc(w.id)}`} className="group flex min-w-0 items-center gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-muted/60">
      <PriorityChip p={w.priority} />
      <WorkIcon status={w.status} />
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{w.title}</span>
      <span className="hidden shrink-0 text-xs text-muted-foreground md:inline">{WORK_KIND[w.kind] ?? w.kind}</span>
      <span className="hidden max-w-36 shrink-0 truncate rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground lg:inline">{projectName}</span>
      {w.assigneeAgentId && <AgentChip id={w.assigneeAgentId} size={20} className="hidden max-w-32 text-xs sm:inline-flex" />}
      <When iso={w.updatedAt} className="w-14 shrink-0 text-right text-xs" />
    </a>
  );
}

export function WorkPage({ projectId }: { projectId: string }) {
  const dir = useDir();
  const q = useApi<{ items: WorkItem[] }>(`/api/work${projectId ? `?projectId=${enc(projectId)}` : ""}`);
  const [view, setView] = useState<View>(loadView);
  const [folded, setFolded] = useState<Record<string, boolean>>({ done: true, cancelled: true });
  const pick = (v: View) => {
    setView(v);
    try {
      localStorage.setItem("orbit-work-view", v);
    } catch {
      /* 이번 화면에만 */
    }
  };
  const pname = (id: string) => dir.projectOf(id)?.name ?? "";
  const header = (
    <PageHeader
      title="일감"
      description="담당 에이전트가 '할 일'을 집어 위임해요. 사람은 만들고·막고·끝내요."
      actions={
        <>
          <NativeSelect
            aria-label="프로젝트로 거르기"
            value={projectId}
            onChange={(e) => go(e.target.value ? `#/work?project=${enc(e.target.value)}` : "#/work")}
            className="w-44"
            size="sm"
          >
            <NativeSelectOption value="">모든 프로젝트</NativeSelectOption>
            {dir.projects.map((p) => (
              <NativeSelectOption key={p.id} value={p.id}>
                {p.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <div className="flex rounded-full bg-muted p-0.5" role="group" aria-label="보기">
            <Button size="icon-sm" variant={view === "list" ? "secondary" : "ghost"} className={cn("rounded-full", view === "list" && "bg-card shadow-xs")} aria-pressed={view === "list"} aria-label="목록 보기" onClick={() => pick("list")}>
              <Rows3 />
            </Button>
            <Button size="icon-sm" variant={view === "board" ? "secondary" : "ghost"} className={cn("rounded-full", view === "board" && "bg-card shadow-xs")} aria-pressed={view === "board"} aria-label="보드 보기" onClick={() => pick("board")}>
              <Columns3 />
            </Button>
          </div>
          <Button size="sm" className="rounded-full" onClick={() => openCreate("work", projectId ? { projectId } : undefined)} disabled={dir.projects.length === 0}>
            <Plus /> 새 일감
          </Button>
        </>
      }
    />
  );
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data)
    return (
      <div className="space-y-6">
        {header}
        <PageSkeleton />
      </div>
    );
  const items = q.data.items;
  if (dir.ready && dir.projects.length === 0)
    return (
      <div className="space-y-6">
        {header}
        <div className="surface">
          <EmptyState
            title="일감을 만들려면 먼저 프로젝트가 필요해요"
            action={
              <Button asChild className="rounded-full">
                <a href="#/projects">프로젝트로</a>
              </Button>
            }
          />
        </div>
      </div>
    );
  return (
    <div className="space-y-6">
      {header}
      {items.length === 0 ? (
        <div className="surface">
          <EmptyState
            title="일감이 없어요 ✨"
            hint="일감을 만들면 담당 에이전트가 '할 일'을 집어 갈 수 있어요."
            action={
              <Button className="rounded-full" onClick={() => openCreate("work", projectId ? { projectId } : undefined)}>
                <Plus /> 일감 만들기
              </Button>
            }
          />
        </div>
      ) : view === "list" ? (
        <div className="surface overflow-hidden p-2">
          {WORK_BOARD.map((st) => {
            const xs = items.filter((w) => w.status === st);
            if (xs.length === 0) return null;
            const isFolded = folded[st] === true;
            return (
              <section key={st} aria-label={WORK[st]!.text} className="mb-1 last:mb-0">
                <button
                  type="button"
                  onClick={() => setFolded((f) => ({ ...f, [st]: !isFolded }))}
                  aria-expanded={!isFolded}
                  className="flex w-full items-center gap-2 rounded-xl bg-muted/50 px-3 py-2 text-left text-sm font-semibold"
                >
                  <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", isFolded && "-rotate-90")} aria-hidden="true" />
                  <StateBadge k={st} table={WORK} />
                  <span className="tnum text-muted-foreground">{xs.length}</span>
                </button>
                {!isFolded && (
                  <div className="py-1">
                    {xs.map((w) => (
                      <Row key={w.id} w={w} projectName={pname(w.projectId)} />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" role="list">
          {(["backlog", "todo", "in_progress", "in_review", "blocked", "done"] as const).map((st) => {
            const xs = items.filter((w) => w.status === st);
            return (
              <div key={st} role="listitem" className="rounded-[20px] bg-muted/50 p-2.5 ring-1 ring-[var(--surface-ring)]">
                <h3 className="flex items-center gap-2 px-1.5 pt-1 pb-2.5 text-sm font-semibold">
                  <StateBadge k={st} table={WORK} />
                  <span className="tnum text-muted-foreground">{xs.length}</span>
                </h3>
                <div className="space-y-2">
                  {xs.length === 0 && <p className="px-2 pb-2 text-xs text-muted-foreground">비어 있어요</p>}
                  {xs.map((w) => (
                    <a key={w.id} href={`#/work/${enc(w.id)}`} className="surface lift block space-y-2 p-3">
                      <span className="block text-sm leading-snug font-medium text-pretty">{w.title}</span>
                      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <PriorityChip p={w.priority} />
                        <span>{WORK_KIND[w.kind] ?? w.kind}</span>
                        <span className="truncate">· {pname(w.projectId)}</span>
                        {w.assigneeAgentId && <AgentChip id={w.assigneeAgentId} size={18} className="ml-auto text-xs" />}
                      </span>
                    </a>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function WorkItemPage({ id }: { id: string }) {
  const q = useApi<WorkDetail>(`/api/work/${enc(id)}`);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const w = q.data;
  const next = WORK_NEXT[w.status] ?? [];
  return (
    <div className="space-y-6">
      <PageHeader
        crumbs={[
          { label: "일감", href: "#/work" },
          { label: w.projectName, href: `#/work?project=${enc(w.projectId)}` },
        ]}
        title={w.title}
        meta={
          <>
            <StateBadge k={w.status} table={WORK} />
            <PriorityChip p={w.priority} />
            <span>{PRIORITY[w.priority]?.text}</span>
            <span>· {WORK_KIND[w.kind] ?? w.kind}</span>
            <span className="tnum">· v{w.version}</span>
          </>
        }
      />
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Section title="내용">
          {w.body ? <Prose text={w.body} /> : <p className="text-sm text-muted-foreground">설명 없음</p>}
          <div className="mt-5 border-t border-border/60 pt-4">
            <KV
              rows={[
                [
                  "프로젝트",
                  <a href={`#/projects/${enc(w.projectId)}`} className="font-medium hover:underline">
                    {w.projectName}
                  </a>,
                ],
                ["담당", <AgentChip id={w.assigneeAgentId} showMood />],
                ["집은 실행", w.checkoutRunId ? <IdChip id={w.checkoutRunId} /> : <span className="text-muted-foreground">없음</span>],
                [
                  "출처",
                  <span>
                    {w.source}
                    {w.externalRef ? ` · ${w.externalRef}` : ""}
                  </span>,
                ],
                w.slaResolveBy ? ["해결 기한", <span title={absTime(w.slaResolveBy)}>{absTime(w.slaResolveBy)}</span>] : null,
                [
                  "만든 이",
                  <span className="flex flex-wrap items-center gap-2">
                    {w.createdBy.startsWith("person:") || w.createdBy.startsWith("agent:") ? <Actor actor={w.createdBy} /> : w.createdByName}
                    <When iso={w.createdAt} className="text-xs" />
                  </span>,
                ],
                ["id", <IdChip id={w.id} />],
              ]}
            />
          </div>
        </Section>
        <Section title="상태 바꾸기" description="진행 중으로는 담당 에이전트만 옮길 수 있어요(집기).">
          {w.status === "in_progress" ? (
            <p className="text-sm text-muted-foreground">담당 에이전트가 진행 중이에요. 끝나면 검토 중으로 와요.</p>
          ) : (
            <div className="flex flex-col gap-2">
              {next.map((to) => (
                <ActionButton
                  key={to}
                  variant={to === "done" ? "default" : to === "blocked" || to === "cancelled" ? "outline" : "secondary"}
                  className="w-full justify-start rounded-full"
                  onAct={() => post(`/api/work/${enc(w.id)}/transition`, { status: to })}
                  ok={`${WORK[to]?.text}(으)로 옮겼어요`}
                  after={() => {
                    q.reload();
                    bumpChange();
                  }}
                >
                  <WorkIcon status={to} className="text-current" /> {WORK[to]?.text}(으)로
                </ActionButton>
              ))}
            </div>
          )}
        </Section>
      </div>
    </div>
  );
}
