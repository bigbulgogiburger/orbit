// 조직도·에이전트 상세 — 프로젝트마다 담당(lead) 1명이 지켜보고, 아래 에이전트에게 맡긴다.
import { useEffect } from "react";
import { Bot, Pause, Play, Plus, Unlock, UserX } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { ActionButton, AgentChip, EmptyState, ErrorState, IdChip, KV, PageHeader, PageSkeleton, Prose, Section, StateBadge, Tone, When } from "@/components/common";
import { Mascot, paletteOf } from "@/components/mascot";
import { RunRows } from "@/pages/runs";
import { useApi } from "@/hooks/use-api";
import { MOOD_TEXT, useDir } from "@/hooks/use-directory";
import { enc, post } from "@/lib/api";
import { ROLE } from "@/lib/labels";
import { bumpChange, openCreate } from "@/lib/store";
import type { Agent, OrgNode, Run } from "@/lib/types";

function NodeCard({ n }: { n: OrgNode }) {
  const dir = useDir();
  const mood = dir.moodOf(n);
  const project = dir.projectOf(n.projectId);
  return (
    <a href={`#/agents/${enc(n.id)}`} className="surface lift flex min-w-0 items-center gap-3 p-3 pr-4">
      <Mascot seed={n.id} mood={mood} size={48} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <b className="truncate">{n.name}</b>
          <Tone tone={n.role === "lead" ? "brand" : "muted"}>{ROLE[n.role] ?? n.role}</Tone>
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {n.title ? `${n.title} · ` : ""}
          {project ? project.name : "전사"} · 두뇌 {n.brain}
        </p>
        <p className="mt-0.5 text-[11px] font-medium text-muted-foreground">{MOOD_TEXT[mood]}</p>
      </div>
      <StateBadge k={n.holds.length > 0 ? "held" : n.status} className="hidden sm:inline-flex" />
    </a>
  );
}

function Tree({ nodes, depth = 0 }: { nodes: OrgNode[]; depth?: number }) {
  return (
    <ul className={cn("space-y-2", depth > 0 && "mt-2 ml-5 border-l-2 border-dashed border-primary/20 pl-4 sm:ml-7 sm:pl-5")}>
      {nodes.map((n) => (
        <li key={n.id} className="relative">
          {depth > 0 && <span aria-hidden="true" className="absolute top-7 -left-4 h-0.5 w-3 bg-primary/20 sm:-left-5 sm:w-4" />}
          <NodeCard n={n} />
          {n.reports.length > 0 && <Tree nodes={n.reports} depth={depth + 1} />}
        </li>
      ))}
    </ul>
  );
}

export function OrgPage({ presetProject }: { presetProject: string }) {
  const q = useApi<{ roots: OrgNode[] }>("/api/org");
  // 옛 화면의 "#/org?project=…" 링크 — 그 프로젝트로 미리 골라 둔 만들기 창을 연다.
  useEffect(() => {
    if (presetProject) openCreate("agent", { projectId: presetProject });
  }, [presetProject]);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const roots = q.data.roots;
  return (
    <div className="space-y-6">
      <PageHeader
        title="에이전트·조직도"
        description="프로젝트마다 담당(lead) 에이전트 하나가 새 변경·일감·기한을 지켜보고, 아래 에이전트에게 맡겨요."
        actions={
          <Button className="rounded-full" onClick={() => openCreate("agent", presetProject ? { projectId: presetProject } : undefined)}>
            <Plus /> 에이전트 만들기
          </Button>
        }
      />
      {roots.length === 0 ? (
        <div className="surface">
          <EmptyState
            title="아직 에이전트가 없어요"
            hint="담당 에이전트를 만들면 프로젝트 주위를 돌며 대신 지켜봐요."
            action={
              <Button className="rounded-full" onClick={() => openCreate("agent")}>
                <Bot /> 에이전트 만들기
              </Button>
            }
          />
        </div>
      ) : (
        <div className="max-w-3xl">
          <Tree nodes={roots} />
        </div>
      )}
    </div>
  );
}

export function AgentPage({ id }: { id: string }) {
  const dir = useDir();
  const q = useApi<{ agent: Agent; runs: Run[] }>(`/api/agents/${enc(id)}`);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const { agent: a, runs } = q.data;
  const mood = dir.moodOf(a);
  const project = dir.projectOf(a.projectId);
  const refresh = () => {
    q.reload();
    bumpChange();
  };
  return (
    <div className="space-y-6">
      <PageHeader
        crumbs={[{ label: "에이전트·조직도", href: "#/org" }]}
        icon={
          <div className="relative shrink-0">
            <div aria-hidden="true" className="absolute -inset-2 rounded-full opacity-45 blur-lg" style={{ background: `radial-gradient(circle, ${paletteOf(a.id).deep}, transparent 70%)` }} />
            <Mascot seed={a.id} mood={mood} size={76} label={`${a.name} — ${MOOD_TEXT[mood]}`} className="relative" />
          </div>
        }
        title={a.name}
        meta={
          <>
            <StateBadge k={a.holds.length > 0 ? "held" : a.status} />
            <span className="font-medium text-foreground">{MOOD_TEXT[mood]}</span>
            <span>
              · {ROLE[a.role] ?? a.role}
              {a.title ? ` · ${a.title}` : ""}
            </span>
          </>
        }
        actions={
          <>
            {a.status === "active" && (
              <ActionButton variant="outline" className="rounded-full" onAct={() => post(`/api/agents/${enc(a.id)}/status`, { status: "paused" })} after={refresh}>
                <Pause /> 멈추기
              </ActionButton>
            )}
            {a.status === "paused" && (
              <ActionButton className="rounded-full" onAct={() => post(`/api/agents/${enc(a.id)}/status`, { status: "active" })} after={refresh}>
                <Play /> 다시 시작
              </ActionButton>
            )}
            {a.holds.map((r) => (
              <ActionButton key={r} variant="secondary" className="rounded-full" onAct={() => post(`/api/agents/${enc(a.id)}/release`, { reason: r })} after={refresh}>
                <Unlock /> 멈춤 풀기: {r}
              </ActionButton>
            ))}
            {a.status !== "retired" && (
              <ActionButton
                variant="ghost"
                className="rounded-full text-bad hover:text-bad"
                onAct={() => post(`/api/agents/${enc(a.id)}/status`, { status: "retired" })}
                confirmTitle="은퇴시킬까요?"
                confirm={`${a.name} 을 은퇴시킵니다.`}
                confirmLabel="은퇴"
                danger
                after={refresh}
              >
                <UserX /> 은퇴
              </ActionButton>
            )}
          </>
        }
      />
      <div className="grid items-start gap-6 lg:grid-cols-[360px_minmax(0,1fr)]">
        <Section title="설정">
          <KV
            rows={[
              [
                "프로젝트",
                a.projectId ? (
                  <a href={`#/projects/${enc(a.projectId)}`} className="font-medium hover:underline">
                    {project?.name ?? a.projectId}
                  </a>
                ) : (
                  "없음(전사)"
                ),
              ],
              ["보고 대상", a.reportsTo ? <AgentChip id={a.reportsTo} size={20} /> : "없음"],
              [
                "두뇌",
                <span>
                  {a.brain}
                  {a.reviewBrain ? ` · 리뷰 ${a.reviewBrain}` : ""}
                </span>,
              ],
              ["깨우는 간격", <span className="tnum">{a.heartbeatSec}초</span>],
              ["스스로 집기", a.autoPickup ? "켬" : "끔"],
              ["바로 시작", a.autoStart ? "켬(착수 카드 없이)" : "끔(착수는 카드로)"],
              ["멈춤 사유", a.holds.length === 0 ? "없음" : <span className="text-warn">{a.holds.join(", ")}</span>],
              [
                "바뀜",
                <span className="flex items-center gap-1.5">
                  <When iso={a.updatedAt} /> <span className="tnum text-muted-foreground">· v{a.version}</span>
                </span>,
              ],
              ["id", <IdChip id={a.id} />],
            ]}
          />
          {a.instructions && (
            <details className="group mt-4 rounded-2xl bg-muted/50 px-4 py-3">
              <summary className="cursor-pointer text-sm font-medium">지침</summary>
              <Prose text={a.instructions} className="mt-2 text-[13px]" />
            </details>
          )}
        </Section>
        <Section title="최근 실행" bodyClassName="px-2 pb-2">
          <RunRows runs={runs} showAgent={false} />
        </Section>
      </div>
    </div>
  );
}
