// 프로젝트 — 목록(카드)과 상세(담당 에이전트가 "누가 지켜보나"를 머리에).
import { ArrowRight, Bot, FolderGit2, FolderPlus, GitBranch, ListTodo, Plus, ShieldOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ActionButton, AgentChip, CodeHint, Field, fieldAria, ListGroup, ListRow, ListSkeleton, StatusStrip, EmptyState, ErrorState, IdChip, PageHeader, PageSkeleton, Section, StateBadge, Tone, When, Why } from "@/components/common";
import { projectsEmptyHint } from "@/lib/empty";
import { Mascot } from "@/components/mascot";
import { RunRows } from "@/pages/runs";
import { useState } from "react";
import { useApi } from "@/hooks/use-api";
import { MOOD_TEXT, useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { go } from "@/hooks/use-route";
import { api, del, enc, post } from "@/lib/api";
import { MEMBER_ROLE, MODE, ROLE, WORK } from "@/lib/labels";
import { parseWatchBranches } from "@/lib/setup";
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
              <Button variant="outline" className="rounded-md" onClick={() => openCreate("project")}>
                <FolderPlus /> 새 프로젝트
              </Button>
            )}
            {canRepo && (
              <Button className="rounded-md" onClick={() => openCreate("repo")}>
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
                  <Button className="rounded-md" onClick={() => openCreate("repo")}>
                    <FolderGit2 /> 저장소 붙이기
                  </Button>
                )}
                {canProject && (
                  <Button variant="outline" className="rounded-md" onClick={() => openCreate("project")}>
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
              <a key={p.id} href={`#/projects/${enc(p.id)}`} className="rounded-lg border border-border bg-card hover:bg-muted group flex min-w-0 flex-col gap-4 p-5">
                <div className="flex items-start gap-3">
                  {lead ? (
                    <Mascot look={lead.look} seed={lead.id} mood={dir.moodOf(lead)} size={48} />
                  ) : (
                    <span className="flex size-12 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <FolderGit2 className="size-5" aria-hidden="true" />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <h2 className="truncate text-base font-semibold" title={p.name}>{p.name}</h2>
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
          <Field label={`${m.name} 역할`} htmlFor={`member-${m.personId}`}><select {...fieldAria(`member-${m.personId}`)} aria-label={`${m.name} 역할`} value={role} onChange={(e) => setRole(e.target.value)} className="rounded-xl border bg-background p-1.5 text-sm">
            {MEMBER_ROLES.map((r) => (
              <option key={r} value={r}>
                {r === "approver" ? "결정할 수 있음" : MEMBER_ROLE[r]}
              </option>
            ))}
          </select></Field>
          <ActionButton size="sm" variant="outline" className="rounded-md" disabled={role === m.role} disabledReason={role === m.role ? "지금 역할과 같아요 - 다른 역할을 골라 주세요" : null} title={role === m.role ? "지금 역할과 같아요 - 다른 역할을 고르면 바꿀 수 있어요" : undefined} onAct={() => api("PUT", base, { role })} ok="역할을 바꿨어요" after={refresh}>
            바꾸기
          </ActionButton>
          <ActionButton
            size="sm"
            variant="ghost"
            className="rounded-md text-bad hover:text-bad"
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
        <><Tone tone="muted">{m.role === "approver" ? "결정할 수 있음" : MEMBER_ROLE[m.role] ?? m.role}</Tone><CodeHint code={m.role} /></>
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
    <Section title="구성원" description="결정할 수 있는 구성원을 정해요." bodyClassName="px-2 pb-2">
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
            <Field label="넣을 사람" htmlFor="member-person"><select {...fieldAria("member-person")} aria-label="넣을 사람" value={chosen} onChange={(e) => setPersonId(e.target.value)} className="rounded-xl border bg-background p-1.5 text-sm">
              {candidates.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select></Field>
            <Field label="넣을 역할" htmlFor="member-role"><select {...fieldAria("member-role")} aria-label="넣을 역할" value={role} onChange={(e) => setRole(e.target.value)} className="rounded-xl border bg-background p-1.5 text-sm">
              {MEMBER_ROLES.map((r) => (
                <option key={r} value={r}>
                  {r === "approver" ? "결정할 수 있음" : MEMBER_ROLE[r]}
                </option>
              ))}
            </select></Field>
            <ActionButton size="sm" className="rounded-md" disabled={chosen === ""} disabledReason={candidates.length === 0 ? null : "넣을 사람을 골라 주세요"} onAct={() => api("PUT", `/api/projects/${enc(projectId)}/members/${enc(chosen)}`, { role })} ok="구성원으로 넣었어요" after={refresh}>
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
      <Field label="감시 branch" htmlFor="watch-branches"><Input {...fieldAria("watch-branches")} value={text} disabled={!canManage} onChange={(e) => setText(e.target.value)} placeholder="main" className="h-8 min-w-0 flex-1 rounded-md font-mono text-sm" /></Field>
      <ActionButton
        size="sm"
        variant="outline"
        className="rounded-md"
        disabled={!canManage || same || next.length === 0}
        disabledReason={!canManage ? "프로젝트 관리자만 바꿀 수 있어요" : same ? "지금 branch 와 같아요" : next.length === 0 ? "branch 이름을 하나 이상 적어 주세요(쉼표로 나눠요)" : null}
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
      : "무인 실행은 꺼져 있어요. 새 변경의 검사는 사람이 시작해요.";
  return (
    <div className="flex-1 space-y-1 text-sm text-pretty" data-testid="unattended-lines">
      <p>{head}</p>
      <details><summary className="cursor-pointer text-xs text-muted-foreground">왜 허용이 필요한가요?</summary><Why why="격리 실행 환경이나 이 PC 무인 실행 허용 카드가 있어야 해요. 무인 위임·진단은 모델의 실행 환경과 예산도 확인해요." /></details>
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
  const targets = useApi<{ targets: { id: string }[] }>(`/api/deploy/targets?projectId=${enc(id)}`);
  if (q.error) return <><StatusStrip tone="warn" label="확인 못 함" action={<Button onClick={q.reload}>다시 읽기</Button>}>프로젝트를 읽지 못했어요.</StatusStrip><ErrorState error={q.error} onRetry={q.reload} back={{ text: "프로젝트 목록으로", href: "#/projects" }} /></>;
  if (!q.data) return <><StatusStrip tone="warn" label="확인 못 함">프로젝트를 읽는 중이에요.</StatusStrip><PageSkeleton /></>;
  const d = q.data;
  const p = d.project;
  const lead = d.agents.find((a) => a.role === "lead" && a.status !== "retired");
  const manageWhy = permit.why("manage", p.id);
  const decideWhy = permit.why("decide", p.id);
  const decisions = dir.attention?.items.filter((i) => i.projectId === p.id && (i.kind === "decide" || i.kind === "apply"));
  const approvals = d.approvals.filter((a) => a.status === "open" || a.status === "answered");
  const openWork = d.work.filter((w) => w.status !== "done" && w.status !== "cancelled");
  const decision = decisions?.[0];
  const unknown = dir.attention === undefined;
  const action = unknown ? <Button size="sm" onClick={() => { q.reload(); bumpChange(); }}>다시 읽기</Button>
    : decision ? <Button asChild size="sm"><a href={decision.href}>결정 보기</a></Button>
    : approvals[0] ? <Button asChild size="sm"><a href={`#/approvals/${enc(approvals[0].id)}`}>승인 카드 보기</a></Button>
    : !lead ? <Button size="sm" disabled={manageWhy !== null} onClick={() => openCreate("agent", { projectId: p.id })}>담당 에이전트 만들기</Button>
    : p.repos.length === 0 ? <Button size="sm" disabled={manageWhy !== null} onClick={() => openCreate("repo", { projectId: p.id })}>저장소 붙이기</Button> : undefined;
  const needRepo = !unknown && !decision && approvals.length === 0 && !!lead && p.repos.length === 0;
  const message = unknown ? "기다리는 결정을 확인하지 못했어요."
    : decisions!.length > 0 ? `결정하거나 적용할 변경이 ${decisions!.length}건 있어요.`
    : approvals.length > 0 ? `열린 승인 카드 ${approvals.length}건이 기다려요.`
    : !lead ? "담당 에이전트를 만들고 새 변경과 이슈를 맡겨요."
    : p.repos.length === 0 ? "저장소를 붙이면 코드의 변경을 검사할 수 있어요."
    : "이슈와 최근 실행에서 진행을 확인해요.";
  return (
    <div className="space-y-7">
      <PageHeader crumbs={[{ label: "프로젝트", href: "#/projects" }]} title={p.name}
        meta={<><Tone tone="muted">{MODE[p.mode] ?? p.mode}</Tone><span>저장소 {p.repos.length}개</span>{lead ? <AgentChip id={lead.id} size={24} /> : <span>담당 없음</span>}</>}
        actions={<>{targets.data && targets.data.targets.length > 0 && <Button variant="outline" onClick={() => focusSection("deploy-panel")}>배포</Button>}{decideWhy === null && <Button onClick={() => openCreate("work", { projectId: p.id })}><Plus /> 이슈</Button>}<Why why={decideWhy ?? manageWhy} /></>} />
      <StatusStrip tone={unknown ? "warn" : "info"} label={unknown ? "확인 못 함" : "프로젝트"} action={action}>{message}</StatusStrip>
      {(unknown || (!decision && approvals.length === 0 && (!lead || p.repos.length === 0))) && <Why why={manageWhy} />}
      {decisions === undefined ? <ListGroup title="기다리는 결정"><ListSkeleton rows={3} /></ListGroup> : decisions.length > 0 && <ListGroup title="기다리는 결정" count={decisions.length}>{decisions.map((i) => <ListRow key={i.href} href={i.href} title={i.title} wrapTitle meta={i.kind === "apply" ? "접수됨 · 적용 대기" : "결정 대기"} time={i.at ? <When iso={i.at} /> : undefined} />)}</ListGroup>}
      {approvals.length > 0 && <ListGroup title="열린 승인 카드" count={approvals.length}>{approvals.map((a) => <ListRow key={a.id} href={`#/approvals/${enc(a.id)}`} title={a.title} wrapTitle badges={<StateBadge k={a.status} />} time={<When iso={a.createdAt} />} />)}</ListGroup>}
      <Section title="이슈" action={<Button asChild variant="ghost" size="sm"><a href={`#/work?project=${enc(p.id)}`}>모두 보기 <ArrowRight /></a></Button>}>
        <ListGroup empty={<span>열린 이슈가 없어요. 머리의 이슈 단추로 새 일을 만들 수 있어요.</span>}>{openWork.slice(0, 30).map((w) => <ListRow key={w.id} href={`#/work/${enc(w.id)}`} title={w.title} icon={<StateBadge k={w.status} table={WORK} />} meta={w.assigneeAgentId ? dir.agentOf(w.assigneeAgentId)?.name ?? "담당 확인 못 함" : "담당 없음"} time={<When iso={w.updatedAt} />} />)}</ListGroup>
        {openWork.length > 30 && <p className="text-xs text-muted-foreground">열린 이슈 {openWork.length}건 가운데 앞의 30건이에요.</p>}
      </Section>
      <DeployPanel projectId={p.id} settings />
      <Section title="최근 실행"><RunRows runs={d.runs} estop={permit.estop} /></Section>
      <Section title="설정" variant="boxed">
        <div className="space-y-7">
          <Section title="담당과 무인 실행">
            {lead ? <div className="flex flex-wrap items-center gap-2"><AgentChip id={lead.id} size={24} /><span className="text-sm">담당 · 모델 {lead.brain}</span></div> : <p className="text-sm text-muted-foreground">담당 에이전트가 없어요.</p>}
            <div className="mt-3 flex flex-wrap items-start gap-3 border-t border-border pt-3"><ShieldOff className="size-4 shrink-0" aria-hidden="true" />
              {d.unattended ? <UnattendedLines u={d.unattended} /> : <p className="text-sm">무인 실행 조건은 확인 못 함</p>}
              <ActionButton variant="outline" size="sm" disabled={manageWhy !== null} disabledReason={manageWhy} onAct={() => post<Approval>(`/api/projects/${enc(p.id)}/unattended`, { allow: !p.allowUnattendedLocal })}
                ok={(a) => ({ text: "승인 카드를 만들었어요 - 답하고 적용해야 효력이 생겨요", tone: "ok", action: { label: "카드 열기", run: () => go(`#/approvals/${enc(a.id)}`) } })}
                after={(a) => { bumpChange(); go(`#/approvals/${enc(a.id)}`); }}>
                {p.allowUnattendedLocal ? "무인 실행 끄기 요청" : "이 PC 무인 실행 허용 요청"}
              </ActionButton>
            </div>
          </Section>
          <Section title="저장소" action={!needRepo && <Button variant="outline" size="sm" disabled={manageWhy !== null} onClick={() => openCreate("repo", { projectId: p.id })}><Plus /> 저장소 붙이기</Button>}>
            {p.repos.length === 0 ? <p className="text-sm text-muted-foreground">저장소가 없어요.</p> : <ul className="divide-y divide-border">{p.repos.map((r) => <li key={r.rootCommit}><a href={`#/projects/${enc(p.id)}/repos/${enc(r.rootCommit)}`} className="flex min-w-0 flex-wrap items-center gap-2 py-2 text-sm"><GitBranch className="size-4" /><span className="min-w-0 break-all" title={r.path}>{r.name}</span><span className="ml-auto text-xs">{p.watchBranches[0] ? `${p.watchBranches[0]} 의 새 변경 보기` : "기본 branch 의 새 변경 보기"}</span></a></li>)}</ul>}
            {p.repos.length > 0 && <WatchBranches key={p.watchBranches.join(",")} p={p} canManage={d.canManageMembers === true} reload={q.reload} />}
            <Why why={manageWhy} />
          </Section>
          <Section title="에이전트" action={manageWhy === null && <Button variant="outline" size="sm" onClick={() => openCreate("agent", { projectId: p.id })}><Plus /> 만들기</Button>}>
            {d.agents.length === 0 ? <p className="text-sm text-muted-foreground">에이전트가 없어요. 담당 에이전트를 만들면 이슈를 맡길 수 있어요.</p> : <ul className="divide-y divide-border">{d.agents.map((a) => <li key={a.id} className="flex flex-wrap items-center gap-2 py-2"><AgentChip id={a.id} size={24} /><span className="text-sm">{ROLE[a.role] ?? a.role} · 모델 {a.brain}</span><StateBadge k={a.holds.length > 0 ? "held" : a.status} /></li>)}</ul>}
          </Section>
          <MembersSection projectId={p.id} members={d.members ?? []} canManage={d.canManageMembers === true} reload={q.reload} />
          <p className="flex flex-wrap gap-2 text-sm">실행 환경: {p.execLocation === "local" ? "이 PC" : "등록한 환경"}<CodeHint code={p.execLocation} /></p>
          <p className="flex flex-wrap gap-2 text-xs">프로젝트 id <IdChip id={p.id} /></p>
        </div>
      </Section>
    </div>
  );
}

import { DeployPanel } from "@/components/deploy";
import { josa } from "@/lib/plain";

import { focusSection } from "@/lib/focus-section";
