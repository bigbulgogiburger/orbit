// 프로젝트 — 목록(카드)과 상세(담당 에이전트가 "누가 지켜보나"를 머리에).
import { ArrowRight, Bot, FolderGit2, FolderPlus, GitBranch, ListTodo, Plus, ShieldCheck, ShieldOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ActionButton, AgentChip, EmptyState, ErrorState, IdChip, PageHeader, PageSkeleton, Section, StateBadge, Tone, When } from "@/components/common";
import { Mascot } from "@/components/mascot";
import { RunRows } from "@/pages/runs";
import { useApi } from "@/hooks/use-api";
import { MOOD_TEXT, useDir } from "@/hooks/use-directory";
import { go } from "@/hooks/use-route";
import { enc, post } from "@/lib/api";
import { MODE, PRIORITY, ROLE, WORK } from "@/lib/labels";
import { bumpChange, openCreate } from "@/lib/store";
import type { Approval, ProjectDetail } from "@/lib/types";

export function ProjectsPage() {
  const dir = useDir();
  const q = useApi<{ projects: ProjectDetail["project"][] }>("/api/projects");
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const projects = q.data.projects;
  return (
    <div className="space-y-6">
      <PageHeader
        title="프로젝트"
        description="프로젝트는 저장소 0~N개와 담당 에이전트를 가져요. 저장소 없는 운영(SM) 프로젝트도 돼요."
        actions={
          <>
            <Button variant="outline" className="rounded-full" onClick={() => openCreate("project")}>
              <FolderPlus /> 새 프로젝트
            </Button>
            <Button className="rounded-full" onClick={() => openCreate("repo")}>
              <FolderGit2 /> 저장소 붙이기
            </Button>
          </>
        }
      />
      {projects.length === 0 ? (
        <div className="surface">
          <EmptyState
            title="아직 프로젝트가 없어요"
            hint="이 PC 의 git 저장소를 붙이면 프로젝트가 생기고, 담당 에이전트가 지켜보기 시작해요."
            action={
              <>
                <Button className="rounded-full" onClick={() => openCreate("repo")}>
                  <FolderGit2 /> 저장소 붙이기
                </Button>
                <Button variant="outline" className="rounded-full" onClick={() => openCreate("project")}>
                  <FolderPlus /> 빈 프로젝트
                </Button>
              </>
            }
          />
        </div>
      ) : (
        <div className="stagger grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {projects.map((p) => {
            const lead = dir.leadOf(p.id);
            const agents = dir.agents.filter((a) => a.projectId === p.id && a.status !== "retired").length;
            const waiting = (dir.attention?.items ?? []).filter((i) => i.projectId === p.id).length;
            const work = dir.work.filter((w) => w.projectId === p.id && w.status !== "done" && w.status !== "cancelled").length;
            return (
              <a key={p.id} href={`#/projects/${enc(p.id)}`} className="surface lift group flex flex-col gap-4 p-5">
                <div className="flex items-start gap-3">
                  {lead ? (
                    <Mascot look={lead.look} seed={lead.id} mood={dir.moodOf(lead)} size={48} />
                  ) : (
                    <span className="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
                      <FolderGit2 className="size-5" aria-hidden="true" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-base font-bold">{p.name}</h2>
                    <p className="truncate text-xs text-muted-foreground">{lead ? `${lead.name} · ${MOOD_TEXT[dir.moodOf(lead)]}` : "담당 에이전트 없음"}</p>
                  </div>
                  <Tone tone="muted">{MODE[p.mode] ?? p.mode}</Tone>
                </div>
                <div className="flex min-h-6 flex-wrap gap-1.5">
                  {p.repos.length === 0 ? (
                    <span className="text-xs text-muted-foreground">저장소 없음</span>
                  ) : (
                    p.repos.map((r) => (
                      <span key={r.rootCommit} className="inline-flex max-w-full items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-xs">
                        <GitBranch className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="truncate">{r.name}</span>
                      </span>
                    ))
                  )}
                </div>
                <div className="mt-auto flex items-center gap-3 border-t border-border/60 pt-3 text-xs text-muted-foreground">
                  <span className="tnum inline-flex items-center gap-1">
                    <Bot className="size-3.5" aria-hidden="true" />
                    에이전트 {agents}
                  </span>
                  <span className="tnum inline-flex items-center gap-1">
                    <ListTodo className="size-3.5" aria-hidden="true" />
                    열린 일감 {work}
                  </span>
                  {waiting > 0 && <Tone tone="brand">볼 일 {waiting}</Tone>}
                  <When iso={p.updatedAt} className="ml-auto" />
                </div>
              </a>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function ProjectPage({ id }: { id: string }) {
  const dir = useDir();
  const q = useApi<ProjectDetail>(`/api/projects/${enc(id)}`);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const d = q.data;
  const p = d.project;
  const lead = d.agents.find((a) => a.role === "lead");
  const running = d.runs.find((r) => r.status === "running");
  const leadMood = lead ? dir.moodOf(lead) : "idle";
  return (
    <div className="space-y-6">
      <PageHeader
        crumbs={[{ label: "프로젝트", href: "#/projects" }]}
        title={p.name}
        meta={
          <>
            <Tone tone="muted">{MODE[p.mode] ?? p.mode}</Tone>
            <span>저장소 {p.repos.length}개</span>
            <span>· 실행 장소 {p.execLocation}</span>
            <IdChip id={p.id} />
          </>
        }
        actions={
          <>
            <Button variant="outline" className="rounded-full" onClick={() => openCreate("repo", { projectId: p.id })}>
              <FolderGit2 /> 저장소 붙이기
            </Button>
            <Button className="rounded-full" onClick={() => openCreate("work", { projectId: p.id })}>
              <Plus /> 일감
            </Button>
          </>
        }
      />

      <section className="surface relative overflow-hidden p-5 sm:p-6" aria-labelledby="watch-h">
        <div aria-hidden="true" className="pointer-events-none absolute -top-20 -right-10 size-56 rounded-full bg-[radial-gradient(circle,rgb(124_92_255/0.16),transparent_65%)]" />
        <h2 id="watch-h" className="mb-4 text-xs font-semibold tracking-wide text-muted-foreground">
          누가 지켜보나
        </h2>
        {lead === undefined ? (
          <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
            <Mascot seed={`${p.id}-ghost`} mood="sleeping" size={56} />
            <p className="flex-1 text-sm text-pretty">담당(lead) 에이전트가 없어요. 담당을 정하면 새 변경을 지켜보고 일감을 집어요.</p>
            <Button className="rounded-full" onClick={() => openCreate("agent", { projectId: p.id })}>
              <Bot /> 담당 에이전트 만들기
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            <Mascot look={lead.look} seed={lead.id} mood={leadMood} size={72} label={`${lead.name} — ${MOOD_TEXT[leadMood]}`} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <a href={`#/agents/${enc(lead.id)}`} className="text-lg font-bold hover:underline">
                  {lead.name}
                </a>
                <StateBadge k={lead.holds.length > 0 ? "held" : lead.status} />
                {running ? <Tone tone="info">● 지금 {running.kind} 실행 중</Tone> : <span className="text-xs text-muted-foreground">{MOOD_TEXT[leadMood]}</span>}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {lead.title || "담당"} · 두뇌 {lead.brain} · {lead.heartbeatSec}초마다 깨어나요
              </p>
              {lead.holds.length > 0 && <p className="mt-1 text-sm text-warn">멈춤 사유: {lead.holds.join(", ")}</p>}
            </div>
          </div>
        )}
        <div className="mt-5 flex flex-col gap-3 rounded-2xl bg-muted/60 p-4 sm:flex-row sm:items-center">
          {p.allowUnattendedLocal ? <ShieldCheck className="size-5 shrink-0 text-ok" aria-hidden="true" /> : <ShieldOff className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          <p className="flex-1 text-sm text-pretty">
            {p.allowUnattendedLocal
              ? "이 PC 에서 무인 검사·위임을 허용했어요(승인 카드로 결정됨)."
              : "무인 실행은 꺼져 있어요 — 격리 실행 장소가 없으면 담당 에이전트는 새 변경을 알리기만 하고 검사는 사람이 눌러요."}
          </p>
          <ActionButton
            variant="outline"
            size="sm"
            className="rounded-full"
            onAct={() => post<Approval>(`/api/projects/${enc(p.id)}/unattended`, { allow: !p.allowUnattendedLocal })}
            ok={(a) => `승인 카드를 만들었어요 — 답하고 적용해야 효력이 생겨요 (${a.id})`}
            after={(a) => {
              bumpChange();
              go(`#/approvals/${enc(a.id)}`);
            }}
          >
            {p.allowUnattendedLocal ? "무인 실행 끄기 요청" : "이 PC 무인 실행 허용 요청"}
          </ActionButton>
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section
          title="저장소"
          action={
            <Button variant="ghost" size="sm" className="rounded-full" onClick={() => openCreate("repo", { projectId: p.id })}>
              <Plus /> 더 붙이기
            </Button>
          }
          bodyClassName="px-2 pb-2"
        >
          {p.repos.length === 0 ? (
            <EmptyState compact title="저장소가 없어요" />
          ) : (
            <ul className="space-y-1">
              {p.repos.map((r) => (
                <li key={r.rootCommit}>
                  <a href={`#/projects/${enc(p.id)}/repos/${enc(r.rootCommit)}`} className="group flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-muted/60">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-secondary text-primary">
                      <GitBranch className="size-4" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{r.name}</span>
                      <span className="block truncate font-mono text-[11px] text-muted-foreground" title={r.path}>
                        {r.path}
                      </span>
                    </span>
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-primary">
                      변경 보기 <ArrowRight className="size-3.5 transition-transform group-hover:translate-x-0.5" />
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section
          title="에이전트"
          action={
            <Button variant="ghost" size="sm" className="rounded-full" onClick={() => openCreate("agent", { projectId: p.id })}>
              <Plus /> 만들기
            </Button>
          }
          bodyClassName="px-2 pb-2"
        >
          {d.agents.length === 0 ? (
            <EmptyState compact title="없어요" />
          ) : (
            <ul className="space-y-1">
              {d.agents.map((a) => (
                <li key={a.id}>
                  <a href={`#/agents/${enc(a.id)}`} className="flex items-center gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-muted/60">
                    <Mascot look={a.look} seed={a.id} mood={dir.moodOf(a)} size={34} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{a.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {ROLE[a.role] ?? a.role} · 두뇌 {a.brain}
                      </span>
                    </span>
                    <StateBadge k={a.holds.length > 0 ? "held" : a.status} />
                  </a>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <DeployPanel projectId={p.id} settings />
      {d.approvals.length > 0 && (
        <Section title="열린 승인 카드" bodyClassName="px-2 pb-2">
          <ul className="space-y-1">
            {d.approvals.map((a) => (
              <li key={a.id}>
                <a href={`#/approvals/${enc(a.id)}`} className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-muted/60">
                  <StateBadge k={a.status} />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{a.title}</span>
                  <When iso={a.createdAt} className="text-xs" />
                </a>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section
        title="일감"
        description={d.work.length > 30 ? `앞의 30건 · 모두 ${d.work.length}건` : undefined}
        action={
          <Button asChild variant="ghost" size="sm" className="rounded-full">
            <a href={`#/work?project=${enc(p.id)}`}>
              모두 보기 <ArrowRight />
            </a>
          </Button>
        }
        bodyClassName="px-2 pb-2"
      >
        {d.work.length === 0 ? (
          <EmptyState
            compact
            title="일감이 없어요"
            action={
              <Button size="sm" className="rounded-full" onClick={() => openCreate("work", { projectId: p.id })}>
                <Plus /> 일감 만들기
              </Button>
            }
          />
        ) : (
          <ul className="divide-y divide-border/50">
            {d.work.slice(0, 30).map((w) => (
              <li key={w.id}>
                <a href={`#/work/${enc(w.id)}`} className="flex min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-muted/60">
                  <Tone tone={PRIORITY[w.priority]?.tone ?? "muted"} className="h-5 px-1.5 font-mono text-[11px]">
                    {w.priority}
                  </Tone>
                  <StateBadge k={w.status} table={WORK} />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">{w.title}</span>
                  {w.assigneeAgentId && <AgentChip id={w.assigneeAgentId} size={20} className="hidden text-xs md:inline-flex" />}
                  <When iso={w.updatedAt} className="text-xs" />
                </a>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="최근 실행" bodyClassName="px-2 pb-2">
        <RunRows runs={d.runs} />
      </Section>
    </div>
  );
}
import { DeployPanel } from "@/components/deploy";
