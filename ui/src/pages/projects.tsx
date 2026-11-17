// 프로젝트 — 목록(카드)과 상세(담당 에이전트가 "누가 지켜보나"를 머리에).
import { span } from "@/lib/format";
import { ArrowRight, Bot, FolderGit2, FolderPlus, GitBranch, ListTodo, Plus, ShieldCheck, ShieldOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ActionButton, AgentChip, AgentEmpty, EmptyState, ErrorState, IdChip, PageHeader, PageSkeleton, Section, StateBadge, Tone, When, Why } from "@/components/common";
import { projectsEmptyHint } from "@/lib/empty";
import { Mascot } from "@/components/mascot";
import { RunRows } from "@/pages/runs";
import { useState } from "react";
import { useApi } from "@/hooks/use-api";
import { MOOD_TEXT, useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { go } from "@/hooks/use-route";
import { api, del, enc, post } from "@/lib/api";
import { MEMBER_ROLE, MODE, PRIORITY, ROLE, WORK } from "@/lib/labels";
import { parseWatchBranches } from "@/lib/setup";
import { runKindLabel } from "@/lib/run-text";
import { bumpChange, openCreate } from "@/lib/store";
import type { Approval, Person, Project, ProjectDetail, ProjectMember, UnattendedView } from "@/lib/types";

export function ProjectsPage() {
  const dir = useDir();
  // 할 수 없는 만들기는 숨기고 이유 한 줄(ORB-244 — 위 막대·⌘K·만들기 창과 같은 판단).
  const permit = usePermit();
  const canProject = permit.canCreate("project");
  const canRepo = permit.canCreate("repo");
  const createWhy = permit.whyCreate("repo");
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
            {canProject && (
              <Button variant="outline" className="rounded-full" onClick={() => openCreate("project")}>
                <FolderPlus /> 새 프로젝트
              </Button>
            )}
            {canRepo && (
              <Button className="rounded-full" onClick={() => openCreate("repo")}>
                <FolderGit2 /> 저장소 붙이기
              </Button>
            )}
            {/* 프로젝트가 없으면 이유는 아래 빈 상태 글에 한 번만(ORB-329 덧붙임 1) */}
            {projects.length > 0 && <Why why={createWhy} className="max-w-xs" />}
          </>
        }
      />
      {projects.length === 0 ? (
        <div className="surface">
          <EmptyState
            title="아직 프로젝트가 없어요"
            hint={projectsEmptyHint(canRepo, canProject, createWhy)}
            action={
              <>
                {canRepo && (
                  <Button className="rounded-full" onClick={() => openCreate("repo")}>
                    <FolderGit2 /> 저장소 붙이기
                  </Button>
                )}
                {canProject && (
                  <Button variant="outline" className="rounded-full" onClick={() => openCreate("project")}>
                    <FolderPlus /> 빈 프로젝트
                  </Button>
                )}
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
              <a key={p.id} href={`#/projects/${enc(p.id)}`} className="surface lift group flex min-w-0 flex-col gap-4 p-5">
                <div className="flex items-start gap-3">
                  {lead ? (
                    <Mascot look={lead.look} seed={lead.id} mood={dir.moodOf(lead)} size={48} />
                  ) : (
                    <span className="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
                      <FolderGit2 className="size-5" aria-hidden="true" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-base font-bold" title={p.name}>{p.name}</h2>
                    <p className="truncate text-xs text-muted-foreground" title={lead ? `${lead.name} · ${MOOD_TEXT[dir.moodOf(lead)]}` : undefined}>{lead ? `${lead.name} · ${MOOD_TEXT[dir.moodOf(lead)]}` : "담당 에이전트 없음"}</p>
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
                        <span className="truncate" title={r.name}>{r.name}</span>
                      </span>
                    ))
                  )}
                </div>
                {/* 꼬리 표지는 낱말 단위로만 줄바꿈 — '에이전트 / 0' 처럼 이름과 숫자가 갈라지지 않게(ORB-266 C-15) */}
                <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-3 text-xs text-muted-foreground">
                  <span className="tnum inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
                    <Bot className="size-3.5" aria-hidden="true" />
                    에이전트 {agents}
                  </span>
                  <span className="tnum inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
                    <ListTodo className="size-3.5" aria-hidden="true" />
                    열린 이슈 {work}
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

const MEMBER_ROLES = ["owner", "approver", "viewer"] as const;

function MemberRow({ projectId, m, canManage, refresh }: { projectId: string; m: ProjectMember; canManage: boolean; refresh: () => void }) {
  const [role, setRole] = useState<string>(m.role);
  const base = `/api/projects/${enc(projectId)}/members/${enc(m.personId)}`;
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-3 py-2">
      <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={m.name}>{m.name}</span>
      {canManage ? (
        <>
          <select aria-label={`${m.name} 역할`} value={role} onChange={(e) => setRole(e.target.value)} className="rounded-xl border bg-background p-1.5 text-sm">
            {MEMBER_ROLES.map((r) => (
              <option key={r} value={r}>
                {MEMBER_ROLE[r]}
              </option>
            ))}
          </select>
          <ActionButton size="sm" variant="outline" className="rounded-full" disabled={role === m.role} title={role === m.role ? "지금 역할과 같아요 - 다른 역할을 고르면 바꿀 수 있어요" : undefined} onAct={() => api("PUT", base, { role })} ok="역할을 바꿨어요" after={refresh}>
            바꾸기
          </ActionButton>
          <ActionButton
            size="sm"
            variant="ghost"
            className="rounded-full text-bad hover:text-bad"
            onAct={() => del(base)}
            confirmTitle="구성원에서 뺄까요?"
            confirm={`${m.name}${josa(m.name, "은", "는")} 이 프로젝트의 결정에 더 답할 수 없어요(전체 역할이 owner 이면 그대로예요).`}
            confirmLabel="빼기"
            danger
            ok="뺐어요"
            after={refresh}
          >
            빼기
          </ActionButton>
        </>
      ) : (
        <Tone tone="muted">{MEMBER_ROLE[m.role] ?? m.role}</Tone>
      )}
    </li>
  );
}

/** 프로젝트 구성원 — 추가·역할 변경·빼기는 전체 owner·프로젝트 owner 만(서버도 403). 그 밖의 사람은 목록만 본다. */
function MembersSection({ projectId, members, canManage, reload }: { projectId: string; members: ProjectMember[]; canManage: boolean; reload: () => void }) {
  const dir = useDir();
  const [personId, setPersonId] = useState("");
  const [role, setRole] = useState<string>("approver");
  const refresh = () => {
    reload();
    bumpChange();
  };
  // 전체 viewer 는 답할 수 없어서 approver·owner 후보에 넣지 않는다(서버도 거절).
  const candidates = dir.people.filter((x: Person) => !members.some((m) => m.personId === x.id) && (role === "viewer" || x.role !== "viewer"));
  const chosen = candidates.some((x) => x.id === personId) ? personId : (candidates[0]?.id ?? "");
  const anyLeft = dir.people.some((x: Person) => !members.some((m) => m.personId === x.id)); // 후보가 비어도 역할을 viewer 로 바꿀 길은 남긴다
  return (
    <Section title="구성원" description="여기서 approver 로 넣은 사람이 이 프로젝트의 결정에 답할 수 있어요. 전체 owner 는 어디서나 답해요." bodyClassName="px-2 pb-2">
      {members.length === 0 ? <EmptyState compact title="구성원이 없어요" /> : (
        <ul className="space-y-1">
          {members.map((m) => (
            <MemberRow key={`${m.personId}:${m.role}`} projectId={projectId} m={m} canManage={canManage} refresh={refresh} />
          ))}
        </ul>
      )}
      {canManage ? (
        !anyLeft ? (
          <p className="px-3 pt-2 text-xs text-muted-foreground">더 넣을 사람이 없어요. 설정에서 사람을 먼저 추가해 주세요.</p>
        ) : (
          <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border/60 px-3 pt-3">
            {candidates.length === 0 && <p className="w-full text-xs text-muted-foreground">이 역할로 넣을 사람이 없어요. 전체 역할이 viewer 인 사람은 역할을 viewer 로 골라 주세요.</p>}
            <select aria-label="넣을 사람" value={chosen} onChange={(e) => setPersonId(e.target.value)} className="rounded-xl border bg-background p-1.5 text-sm">
              {candidates.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <select aria-label="넣을 역할" value={role} onChange={(e) => setRole(e.target.value)} className="rounded-xl border bg-background p-1.5 text-sm">
              {MEMBER_ROLES.map((r) => (
                <option key={r} value={r}>
                  {MEMBER_ROLE[r]}
                </option>
              ))}
            </select>
            <ActionButton size="sm" className="rounded-full" disabled={chosen === ""} disabledReason={candidates.length === 0 ? null : "넣을 사람을 골라 주세요"} onAct={() => api("PUT", `/api/projects/${enc(projectId)}/members/${enc(chosen)}`, { role })} ok="구성원으로 넣었어요" after={refresh}>
              <Plus /> 넣기
            </ActionButton>
          </div>
        )
      ) : (
        <p className="px-3 pt-2 text-xs text-muted-foreground">구성원은 전체 owner 와 이 프로젝트의 owner 만 바꿀 수 있어요.</p>
      )}
    </Section>
  );
}

/**
 * 지켜볼 가지 — 맡기기·되묻기는 첫째 가지의 지금 커밋에서 시작하고, 담당 에이전트는 이 가지들의 새 커밋을 본다(#243).
 * 바꾸기는 전체 owner·프로젝트 owner 만(서버 PATCH 도 403). 그 밖의 사람에게는 칸을 끄고 이유를 보인다.
 */
function WatchBranches({ p, canManage, reload }: { p: Project; canManage: boolean; reload: () => void }) {
  const [text, setText] = useState(p.watchBranches.join(", "));
  const next = parseWatchBranches(text);
  const same = next.join(",") === p.watchBranches.join(",");
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border/60 px-3 pt-3">
      <label htmlFor="watch-branches" className="text-sm font-semibold">
        감시 branch
      </label>
      <Input id="watch-branches" value={text} disabled={!canManage} onChange={(e) => setText(e.target.value)} placeholder="main" className="h-8 min-w-0 flex-1 rounded-xl font-mono text-sm" />
      <ActionButton
        size="sm"
        variant="outline"
        className="rounded-full"
        disabled={!canManage || same || next.length === 0}
        disabledReason={canManage && next.length === 0 ? "branch 이름을 하나 이상 적어 주세요(쉼표로 나눠요)" : null}
        title={canManage && same && next.length > 0 ? "지금 branch 와 같아요" : undefined}
        onAct={() => api("PATCH", `/api/projects/${enc(p.id)}`, { watchBranches: next })}
        ok="감시 branch 를 바꿨어요"
        after={() => {
          reload();
          bumpChange();
        }}
      >
        바꾸기
      </ActionButton>
      <p className="w-full text-xs text-pretty text-muted-foreground">
        {canManage ? "위임은 첫째 branch 의 지금 커밋에서 시작해요. 여럿이면 쉼표로 나눠요(예: main, develop)." : "감시 branch 는 전체 owner 와 이 프로젝트의 owner 만 바꿀 수 있어요."}
      </p>
    </div>
  );
}

/**
 * 무인 실행 안내(ORB-300) — 서버가 입장 규칙(unattendedAdmission)으로 만든 두 줄을 그대로 보인다. 격리 장소가 있으면 그렇다고 말하고,
 * 무인 맡기기·진단은 두뇌 실행 장소까지 격리여야 한다는 것을 같은 자리에서 말한다(예전엔 허용 카드만 보고 '격리 장소가 없으면…'이라 했다).
 */
function UnattendedLines({ u }: { u: UnattendedView }) {
  const head = u.allowLocal
    ? "이 PC 에서 무인 검사·위임을 허용했어요(승인 카드로 결정됨)."
    : u.isolated
      ? "격리 실행 환경이 있어요 - 무인 실행이 무엇까지 열리는지는 아래와 같아요."
      : "무인 실행은 꺼져 있어요 - 격리 실행 환경도, 무인 로컬 실행 허용 카드도 없어 담당 에이전트는 새 변경을 알리기만 하고 검사는 사람이 눌러요.";
  return (
    <div className="flex-1 space-y-1 text-sm text-pretty" data-testid="unattended-lines">
      <p>{head}</p>
      {(u.isolated || u.allowLocal) && (
        <>
          <p className={u.checks.ok ? "text-ok" : "text-bad"}>{u.checks.ok ? "✓" : "✕"} 자동 검사 - {u.checks.reason}</p>
          <p className={u.delegate.ok ? "text-ok" : "text-warn"}>{u.delegate.ok ? "✓" : "◇"} 무인 위임·진단 - {u.delegate.reason}</p>
        </>
      )}
    </div>
  );
}

export function ProjectPage({ id }: { id: string }) {
  const dir = useDir();
  const permit = usePermit();
  const q = useApi<ProjectDetail>(`/api/projects/${enc(id)}`);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} back={{ text: "프로젝트 목록으로", href: "#/projects" }} />;
  if (!q.data) return <PageSkeleton />;
  const d = q.data;
  const p = d.project;
  const lead = d.agents.find((a) => a.role === "lead");
  const running = d.runs.find((r) => r.status === "running");
  const leadMood = lead ? dir.moodOf(lead) : "idle";
  // 저장소·에이전트는 관리 권한, 일감은 결정 권한(서버 mustManage·mustApprove 와 같은 판단, ORB-244).
  const manageWhy = permit.why("manage", p.id);
  const decideWhy = permit.why("decide", p.id);
  return (
    <div className="space-y-6">
      <PageHeader
        crumbs={[{ label: "프로젝트", href: "#/projects" }]}
        title={p.name}
        meta={
          <>
            <Tone tone="muted">{MODE[p.mode] ?? p.mode}</Tone>
            <span>저장소 {p.repos.length}개</span>
            <span>· 실행 환경 {p.execLocation}</span>
            <IdChip id={p.id} />
          </>
        }
        actions={
          <>
            {manageWhy === null && (
              <Button variant="outline" className="rounded-full" onClick={() => openCreate("repo", { projectId: p.id })}>
                <FolderGit2 /> 저장소 붙이기
              </Button>
            )}
            {decideWhy === null && (
              <Button className="rounded-full" onClick={() => openCreate("work", { projectId: p.id })}>
                <Plus /> 이슈
              </Button>
            )}
            <Why why={decideWhy ?? manageWhy} className="max-w-xs" />
          </>
        }
      />

      <section className="surface relative min-w-0 overflow-hidden p-5 sm:p-6" aria-labelledby="watch-h">
        <div aria-hidden="true" className="pointer-events-none absolute -top-20 -right-10 size-56 rounded-full bg-[radial-gradient(circle,rgb(124_92_255/0.16),transparent_65%)]" />
        <h2 id="watch-h" className="mb-4 text-xs font-semibold tracking-wide text-muted-foreground">
          누가 지켜보나
        </h2>
        {lead === undefined ? (
          <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
            <Mascot seed={`${p.id}-ghost`} mood="sleeping" size={56} />
            <p className="flex-1 text-sm text-pretty">담당(lead) 에이전트가 없어요. 담당을 정하면 새 변경을 지켜보고 이슈를 집어요.</p>
            {manageWhy === null ? (
              <Button className="rounded-full" onClick={() => openCreate("agent", { projectId: p.id })}>
                <Bot /> 담당 에이전트 만들기
              </Button>
            ) : (
              <Why why={manageWhy} className="max-w-xs" />
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
            <Mascot look={lead.look} seed={lead.id} mood={leadMood} size={72} label={`${lead.name} - ${MOOD_TEXT[leadMood]}`} />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <a href={`#/agents/${enc(lead.id)}`} title={lead.name} className="min-w-0 max-w-full truncate text-lg font-bold hover:underline">
                  {lead.name}
                </a>
                <StateBadge k={lead.holds.length > 0 ? "held" : lead.status} />
                {running ? <Tone tone="info">● 지금 {runKindLabel(running)} 실행 중</Tone> : <span className="text-xs text-muted-foreground">{MOOD_TEXT[leadMood]}</span>}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {lead.title || "담당"} · 모델 {lead.brain} · {span(lead.heartbeatSec * 1000)}마다 깨어나요
              </p>
              {lead.holds.length > 0 && <p className="mt-1 text-sm text-warn">멈춤 사유: {lead.holds.join(", ")}</p>}
            </div>
          </div>
        )}
        <div className="mt-5 flex flex-col gap-3 rounded-2xl bg-muted/60 p-4 sm:flex-row sm:items-center">
          {(d.unattended?.checks.ok ?? p.allowUnattendedLocal) ? <ShieldCheck className="size-5 shrink-0 text-ok" aria-hidden="true" /> : <ShieldOff className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          {d.unattended ? <UnattendedLines u={d.unattended} /> : (
            <p className="flex-1 text-sm text-pretty">
              {p.allowUnattendedLocal
                ? "이 PC 에서 무인 검사·위임을 허용했어요(승인 카드로 결정됨)."
                : "무인 실행은 꺼져 있어요 - 격리 실행 환경이 없으면 담당 에이전트는 새 변경을 알리기만 하고 검사는 사람이 눌러요."}
            </p>
          )}
          <ActionButton
            variant="outline"
            size="sm"
            className="rounded-full"
            disabled={manageWhy !== null}
            onAct={() => post<Approval>(`/api/projects/${enc(p.id)}/unattended`, { allow: !p.allowUnattendedLocal })}
            // GUARD:orb315-toast-no-id — 내부 id 대신 카드로 가는 단추(UAT45 사람별 E-27)
            ok={(a) => ({ text: "승인 카드를 만들었어요 - 답하고 적용해야 효력이 생겨요", tone: "ok", action: { label: "카드 열기", run: () => go(`#/approvals/${enc(a.id)}`) } })}
            after={(a) => {
              bumpChange();
              go(`#/approvals/${enc(a.id)}`);
            }}
          >
            {p.allowUnattendedLocal ? "무인 실행 끄기 요청" : "이 PC 무인 실행 허용 요청"}
          </ActionButton>
          <Why why={manageWhy} className="sm:max-w-56" />
        </div>
      </section>

      <div className="grid gap-6 lg:grid-cols-2">
        <Section
          title="저장소"
          action={
            manageWhy === null && (
              <Button variant="ghost" size="sm" className="rounded-full" onClick={() => openCreate("repo", { projectId: p.id })}>
                <Plus /> 더 붙이기
              </Button>
            )
          }
          bodyClassName="px-2 pb-2"
        >
          {p.repos.length === 0 ? (
            <EmptyState
              compact
              title="저장소가 없어요"
              hint="이 PC 의 git 저장소를 붙이면 검사·리뷰·결정 카드·머지 게이트를 쓸 수 있어요."
              action={<Button size="sm" className="rounded-full" onClick={() => openCreate("repo", { projectId: p.id })}><Plus /> 저장소 붙이기</Button>}
            />
          ) : (
            <ul className="space-y-1">
              {p.repos.map((r) => (
                <li key={r.rootCommit}>
                  <a href={`#/projects/${enc(p.id)}/repos/${enc(r.rootCommit)}`} className="group flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-muted/60">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-secondary text-primary">
                      <GitBranch className="size-4" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold" title={r.name}>{r.name}</span>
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
          {/* 저장소가 없으면 무엇의 가지인지 알 수 없다 — 저장소를 붙인 뒤에 보인다(ORB-316 C-11) */}
          {p.repos.length > 0 && <WatchBranches key={p.watchBranches.join(",")} p={p} canManage={d.canManageMembers === true} reload={q.reload} />}
        </Section>
        <Section
          title="에이전트"
          action={
            manageWhy === null && (
              <Button variant="ghost" size="sm" className="rounded-full" onClick={() => openCreate("agent", { projectId: p.id })}>
                <Plus /> 만들기
              </Button>
            )
          }
          bodyClassName="px-2 pb-2"
        >
          {d.agents.length === 0 ? (
            <AgentEmpty projectId={p.id} why={manageWhy} />
          ) : (
            <ul className="space-y-1">
              {d.agents.map((a) => (
                <li key={a.id}>
                  <a href={`#/agents/${enc(a.id)}`} className="flex items-center gap-3 rounded-xl px-3 py-2 transition-colors hover:bg-muted/60">
                    <Mascot look={a.look} seed={a.id} mood={dir.moodOf(a)} size={34} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold" title={a.name}>{a.name}</span>
                      <span className="block truncate text-xs text-muted-foreground" title={`${ROLE[a.role] ?? a.role} · 모델 ${a.brain}`}>
                        {ROLE[a.role] ?? a.role} · 모델 {a.brain}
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

      <MembersSection projectId={p.id} members={d.members ?? []} canManage={d.canManageMembers === true} reload={q.reload} />

      <DeployPanel projectId={p.id} settings />
      {d.approvals.length > 0 && (
        <Section title="열린 승인 카드" bodyClassName="px-2 pb-2">
          <ul className="space-y-1">
            {d.approvals.map((a) => (
              <li key={a.id}>
                <a href={`#/approvals/${enc(a.id)}`} className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-muted/60">
                  <StateBadge k={a.status} />
                  <span className="min-w-0 flex-1 truncate text-sm font-medium" title={a.title}>{a.title}</span>
                  <When iso={a.createdAt} className="text-xs" />
                </a>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section
        title="이슈"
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
            title="이슈가 없어요"
            hint="이슈를 만들어 담당에게 위임하면 모델이 후보를 만들고, 검사·리뷰·결정 카드로 판정해요."
            action={
              decideWhy === null ? (
                <Button size="sm" className="rounded-full" onClick={() => openCreate("work", { projectId: p.id })}>
                  <Plus /> 이슈 만들기
                </Button>
              ) : (
                <Why why={decideWhy} />
              )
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
                  {/* 상태 표지 폭이 달라도 제목은 같은 x 에서 시작한다(ORB-316 C-15) — 가장 긴 표지('● 진행 중')에 맞춘 고정 칸 */}
                  <span className="flex w-[5.5rem] shrink-0"><StateBadge k={w.status} table={WORK} /></span>
                  <span className="min-w-0 flex-1 truncate text-sm font-medium" title={w.title}>{w.title}</span>
                  {w.assigneeAgentId && <AgentChip id={w.assigneeAgentId} size={20} className="hidden text-xs md:inline-flex" />}
                  <When iso={w.updatedAt} className="text-xs" />
                </a>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="최근 실행" bodyClassName="px-2 pb-2">
        <RunRows runs={d.runs} estop={permit.estop} />
      </Section>
    </div>
  );
}
import { DeployPanel } from "@/components/deploy";
import { josa } from "@/lib/plain";
