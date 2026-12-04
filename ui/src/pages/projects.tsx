import { span } from "@/lib/format";
// 프로젝트 - 목록(카드)과 상세(담당 에이전트가 "누가 지켜보나"를 머리에).
import { ArrowRight, FolderGit2, FolderPlus, GitBranch, Plus, ShieldOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { WorkIcon } from "@/components/status-icon";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ActionButton, AgentChip, CodeHint, Field, fieldAria, ListGroup, ListRow, ListSkeleton, StatusStrip, EmptyState, ErrorState, IdChip, KV, PageHeader, PageSkeleton, Section, StateBadge, Tone, When, Why } from "@/components/common";
import { projectsEmptyHint, runsEmpty } from "@/lib/empty";
import { Mascot } from "@/components/mascot";
import { decisionRows } from "@/pages/home";
import { RunRows } from "@/pages/runs";
import { holdText } from "@/pages/org";
import { useState } from "react";
import { useApi } from "@/hooks/use-api";
import { MOOD_TEXT, useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { go } from "@/hooks/use-route";
import { api, del, enc, post } from "@/lib/api";
import { MEMBER_ROLE, MODE, ROLE, STATE, WORK } from "@/lib/labels";
import { cardTitleView } from "@/lib/card-text";
import { WHY_MANAGE } from "@/lib/permissions";
import { parseWatchBranches } from "@/lib/setup";
import { bumpChange, openCreate } from "@/lib/store";
import type { Approval, Person, Project, ProjectDetail, ProjectMember, Repo, UnattendedView } from "@/lib/types";
import { branchInput, repoBranchOf } from "@/lib/work-links";
import { collapseWorkTitle } from "@/lib/work-title";

export function ProjectsPage() {
  const dir = useDir();
  const permit = usePermit();
  const canProject = permit.canCreate("project");
  const canRepo = permit.canCreate("repo");
  const createWhy = permit.whyCreate("repo");
  const q = useApi<{ projects: ProjectDetail["project"][] }>("/api/projects");
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const projects = q.data.projects;
  return <div className="min-w-0 space-y-7">
    <PageHeader title="프로젝트" description="프로젝트를 만들고 저장소를 붙여요." actions={<>
      {canRepo && <Button variant="outline" onClick={() => openCreate("repo")}><FolderGit2 /> 저장소 붙이기</Button>}
      {canProject && <Button onClick={() => openCreate("project")}><FolderPlus /> 새 프로젝트</Button>}
      {projects.length > 0 && <Why why={createWhy} />}
    </>} />
    {projects.length === 0 ? <EmptyState title="아직 프로젝트가 없어요" hint={projectsEmptyHint(canRepo, canProject, createWhy)} /> : <ListGroup>{projects.map((p) => {
      const lead = dir.leadOf(p.id);
      const mood = lead ? dir.moodOf(lead) : undefined;
      const leadText = lead ? `담당 ${lead.name}${mood ? ` · ${MOOD_TEXT[mood]}` : ""}` : "담당 없음";
      const agents = dir.agents.filter((a) => a.projectId === p.id && a.status !== "retired").length;
      const waiting = dir.attention?.items.filter((i) => i.projectId === p.id).length;
      const work = dir.workCounts === undefined ? "-" : dir.work.filter((w) => w.projectId === p.id && w.status !== "done" && w.status !== "cancelled").length;
      return <ListRow key={p.id} href={`#/projects/${enc(p.id)}`} title={p.name}
        icon={lead ? <Mascot look={lead.look} seed={lead.id} mood={mood} size={24} /> : <FolderGit2 className="size-4" />}
        meta={`저장소 ${p.repos.length}개 · 에이전트 ${dir.ready ? agents : "-"}명 · 열린 이슈 ${work} · ${leadText}${waiting === undefined ? " · 볼 일 확인 못 함" : ""}`}
        badges={<><Tone tone="muted">{MODE[p.mode] ?? p.mode}</Tone>{waiting !== undefined && waiting > 0 && <Tone tone="brand">볼 일 {waiting}</Tone>}</>}
        time={<When iso={p.updatedAt} />} />;
    })}</ListGroup>}
  </div>;
}

const MEMBER_ROLES = ["owner", "approver", "viewer"] as const;

function MemberRow({ projectId, m, canManage, refresh }: { projectId: string; m: ProjectMember; canManage: boolean; refresh: () => void }) {
  const [role, setRole] = useState<string>(m.role);
  const base = `/api/projects/${enc(projectId)}/members/${enc(m.personId)}`;
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-md px-3 py-2">
      <span className="min-w-0 basis-full truncate text-sm font-medium sm:flex-1" title={m.name}>{m.name}</span>
      {canManage ? (
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          <Field label="역할" htmlFor={`member-${m.personId}`}><NativeSelect {...fieldAria(`member-${m.personId}`)} aria-label={`${m.name} 역할`} value={role} onChange={(e) => setRole(e.target.value)} className="w-full">
            {MEMBER_ROLES.map((r) => (
              <NativeSelectOption key={r} value={r}>
                {MEMBER_ROLE[r]}
              </NativeSelectOption>
            ))}
          </NativeSelect></Field>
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
        </div>
      ) : (
        <Tone tone="muted">{MEMBER_ROLE[m.role] ?? m.role}</Tone>
      )}
    </li>
  );
}

/** 프로젝트 구성원 - 추가·역할 변경·빼기는 전체 owner·프로젝트 owner 만(서버도 403). 그 밖의 사람은 목록만 본다. */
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
    <Section title="구성원" description="approver 로 넣은 사람이 이 프로젝트의 결정에 답할 수 있어요.">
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
            <Field label="넣을 사람" htmlFor="member-person"><NativeSelect {...fieldAria("member-person")} aria-label="넣을 사람" value={chosen} onChange={(e) => setPersonId(e.target.value)} className="w-full">
              {candidates.map((x) => (
                <NativeSelectOption key={x.id} value={x.id}>
                  {x.name}
                </NativeSelectOption>
              ))}
            </NativeSelect></Field>
            <Field label="넣을 역할" htmlFor="member-role"><NativeSelect {...fieldAria("member-role")} aria-label="넣을 역할" value={role} onChange={(e) => setRole(e.target.value)} className="w-full">
              {MEMBER_ROLES.map((r) => (
                <NativeSelectOption key={r} value={r}>
                  {MEMBER_ROLE[r]}
                </NativeSelectOption>
              ))}
            </NativeSelect></Field>
            <ActionButton size="sm" variant="outline" className="rounded-md" disabled={chosen === ""} disabledReason={candidates.length === 0 ? null : "넣을 사람을 골라 주세요"} onAct={() => api("PUT", `/api/projects/${enc(projectId)}/members/${enc(chosen)}`, { role })} ok="구성원으로 넣었어요" after={refresh}>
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
 * 지켜볼 가지 - 맡기기·되묻기는 첫째 가지의 지금 커밋에서 시작하고, 담당 에이전트는 이 가지들의 새 커밋을 본다(#243).
 * 바꾸기는 전체 owner·프로젝트 owner 만(서버 PATCH 도 403). 그 밖의 사람에게는 칸을 끄고 이유를 보인다.
 */
function WatchBranches({ p, canManage, reload, manageWhyId }: { p: Project; canManage: boolean; reload: () => void; manageWhyId?: string }) {
  const [text, setText] = useState(p.watchBranches.join(", "));
  const next = parseWatchBranches(text);
  const same = next.join(",") === p.watchBranches.join(",");
  const canEdit = canManage && !manageWhyId;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-border/60 px-3 pt-3">
      <Field label="감시 branch" htmlFor="watch-branches"><Input {...fieldAria("watch-branches")} aria-describedby={manageWhyId} value={text} disabled={!canEdit} onChange={(e) => setText(e.target.value)} placeholder="main" className="h-8 min-w-0 flex-1 rounded-md font-mono text-sm" /></Field>
      <ActionButton
        size="sm"
        variant="outline"
        className="rounded-md"
        disabled={!canEdit || same || next.length === 0}
        disabledReason={manageWhyId ? null : !canManage ? "전체 owner 와 이 프로젝트의 owner 만 바꿀 수 있어요" : same ? "지금 branch 와 같아요" : next.length === 0 ? "branch 이름을 하나 이상 적어 주세요(쉼표로 나눠요)" : null}
        aria-describedby={manageWhyId}
        title={canEdit && same && next.length > 0 ? "지금 branch 와 같아요" : undefined}
        onAct={() => api("PATCH", `/api/projects/${enc(p.id)}`, { watchBranches: next })}
        ok="감시 branch 를 바꿨어요"
        after={() => {
          reload();
          bumpChange();
        }}
      >
        바꾸기
      </ActionButton>
      {!manageWhyId && <p className="w-full text-xs text-pretty text-muted-foreground">
        {canManage ? "위임은 첫째 branch 의 지금 커밋에서 시작해요. 여럿이면 쉼표로 나눠요(예: main, develop)." : "감시 branch 는 전체 owner 와 이 프로젝트의 owner 만 바꿀 수 있어요."}
      </p>}
    </div>
  );
}

/**
 * 저장소 기본 branch(#470) - 위임 · 감시가 이 저장소에서 볼 branch. 비우면 감시 branch 첫째를 따른다(repoBranchOf, 서버 repoBranch 와 같은 차례).
 * 감시가 그 branch 를 찾지 못했으면(branchMissing) 이유 한 줄. 바꾸기는 프로젝트 설정 바꾸기와 같은 권한(서버도 403) - 그 밖의 사람은 보기만.
 */
function RepoBranch({ p, r, canManage, reload, manageWhyId }: { p: Project; r: Repo; canManage: boolean; reload: () => void; manageWhyId?: string }) {
  const [text, setText] = useState(r.baseBranch ?? "");
  const next = branchInput(text);
  const same = next === (r.baseBranch ?? null);
  const shown = repoBranchOf(p, r);
  const id = `repo-branch-${r.rootCommit}`;
  return (
    <div className="space-y-1.5 pl-6 text-xs text-muted-foreground" data-testid="repo-branch" role={manageWhyId ? "group" : undefined} aria-describedby={manageWhyId}>
      <p>기본 branch <span className="font-mono text-foreground">{shown}</span>{r.baseBranch ? "" : " (감시 branch 를 따라요)"}</p>
      {r.branchMissing === true && <p className="text-warn">감시가 이 저장소에서 {shown} branch 를 찾지 못했어요. branch 이름을 확인해 주세요.</p>}
      {canManage && !manageWhyId && (
        <details>
          <summary className="min-h-6 cursor-pointer">기본 branch 바꾸기</summary>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <Field label="기본 branch" htmlFor={id} help="비우면 감시 branch 를 따라요.">
              <Input {...fieldAria(id, { help: true })} value={text} onChange={(e) => setText(e.target.value)} placeholder={p.watchBranches[0] ?? "main"} className="h-8 min-w-0 rounded-md font-mono text-sm" />
            </Field>
            <ActionButton size="sm" variant="outline" className="rounded-md" disabled={same} disabledReason={same ? "지금 branch 와 같아요" : null}
              onAct={() => api("PATCH", `/api/projects/${enc(p.id)}/repos/${enc(r.rootCommit)}`, { baseBranch: next })}
              ok={next === null ? "감시 branch 를 따르게 했어요" : "기본 branch 를 바꿨어요"}
              after={() => {
                reload();
                bumpChange();
              }}
            >
              바꾸기
            </ActionButton>
          </div>
        </details>
      )}
    </div>
  );
}

/** 저장소 줄의 담당 에이전트 칸(ORB-476) - 서버 저장소 칸에 agentId 가 없으면 「정하지 않음」. 옛 서버 · 옛 저장소는 칸 자체가 없다. */
type RepoWithAgent = Repo & { agentId?: string };

/**
 * 저장소 담당 에이전트(ORB-476 R14) - 이 저장소 서비스의 모니터링 사고를 맡을 에이전트. 고르기는 목록에서만(「정하지 않음」 기본),
 * 바꾸기는 기본 branch 와 같은 길 · 같은 권한(프로젝트 관리). 사고 이슈는 저장소 담당에게 먼저 간다는 것을 같은 자리에서 말한다.
 */
export function RepoAgent({ p, r, agents, canManage, reload, manageWhyId }: { p: Project; r: RepoWithAgent; agents: ProjectDetail["agents"]; canManage: boolean; reload: () => void; manageWhyId?: string }) {
  const [chosen, setChosen] = useState(r.agentId ?? "");
  const live = agents.filter((a) => a.status !== "retired");
  const current = live.find((a) => a.id === r.agentId);
  const same = chosen === (r.agentId ?? "");
  const id = `repo-agent-${r.rootCommit}`;
  return (
    <div className="space-y-1.5 pl-6 text-xs text-muted-foreground" data-testid="repo-agent" role={manageWhyId ? "group" : undefined} aria-describedby={manageWhyId}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">담당 에이전트 {r.agentId ? (current ? <AgentChip id={current.id} size={18} wrapName /> : <span className="text-warn">찾지 못한 에이전트 - 다시 골라 주세요</span>) : <span className="text-foreground">정하지 않음</span>}</p>
      {canManage && !manageWhyId && (
        <details>
          <summary className="min-h-6 cursor-pointer">담당 에이전트 바꾸기</summary>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <Field label="담당 에이전트" htmlFor={id} help={REPO_AGENT_HELP}>
              <NativeSelect {...fieldAria(id, { help: true })} value={chosen} onChange={(e) => setChosen(e.target.value)} className="w-full">
                <NativeSelectOption value="">정하지 않음</NativeSelectOption>
                {live.map((a) => <NativeSelectOption key={a.id} value={a.id}>{a.name}</NativeSelectOption>)}
              </NativeSelect>
            </Field>
            <ActionButton size="sm" variant="outline" className="rounded-md" disabled={same} disabledReason={same ? "지금 담당과 같아요" : null}
              onAct={() => api("PATCH", `/api/projects/${enc(p.id)}/repos/${enc(r.rootCommit)}`, { agentId: chosen || null })}
              ok={chosen ? "저장소 담당을 정했어요" : "저장소 담당을 비웠어요"}
              after={() => {
                reload();
                bumpChange();
              }}
            >
              바꾸기
            </ActionButton>
          </div>
        </details>
      )}
    </div>
  );
}

/**
 * 서비스 표(ORB-476 R12 · R20) - 저장소마다 기본 branch 끝 commit 의 .orbit/service.json(서버가 git 객체에서 읽음).
 * 파일이 없는 저장소는 빈칸 "-", 읽지 못하면 그 이유 한 줄. 모든 저장소가 비면 예시 파일과 넣는 법. 읽기에 실패하면 빈 표로 그리지 않는다.
 */
export function ServicesSection({ projectId }: { projectId: string }) {
  const q = useApi<ServiceList>(`/api/projects/${enc(projectId)}/services`, projectId);
  const [copied, setCopied] = useState("");
  const rows = q.data?.services;
  return (
    <Section title="서비스" description="저장소의 기본 branch 에 있는 .orbit/service.json 을 읽어요." className="[&>div:first-child>div:first-child]:basis-0">
      {q.error && !rows ? <StatusStrip tone="warn" label="확인 못 함" action={<Button size="sm" variant="outline" onClick={q.reload}>다시 읽기</Button>}>서비스 지도를 읽지 못했어요.</StatusStrip>
        : !rows ? <ListSkeleton rows={2} />
        : rows.length === 0 ? <p className="text-sm text-muted-foreground">저장소를 붙이면 서비스가 보여요.</p>
        : servicesEmpty(rows) ? (
          <div className="space-y-2 text-sm" data-testid="services-empty">
            <p>아직 서비스 지도 파일이 있는 저장소가 없어요. {SERVICE_HOWTO}</p>
            <p className="text-xs text-muted-foreground">{SERVICE_FIELDS_HELP}</p>
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-medium"><span className="font-mono">{SERVICE_PATH}</span> 예시</p>
              <Button type="button" size="xs" variant="outline" onClick={() => {
                navigator.clipboard?.writeText(SERVICE_EXAMPLE).then(() => setCopied("복사했어요"), () => setCopied("복사하지 못했어요 - 직접 골라 복사해 주세요"));
              }}>복사</Button>
              {copied && <span role="status" className="text-xs text-muted-foreground">{copied}</span>}
            </div>
            <pre tabIndex={0} aria-label="서비스 지도 파일 예시" className="overflow-x-auto rounded-md bg-muted/50 p-3 font-mono text-xs">{SERVICE_EXAMPLE}</pre>
          </div>
        ) : (
          <ul className="divide-y divide-border" data-testid="services-table">
            {rows.map((r) => (
              <li key={r.root} className="grid min-w-0 gap-1 py-2 text-sm sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)] sm:gap-x-4">
                <div className="min-w-0">
                  <p className="font-medium [overflow-wrap:anywhere]">{r.service?.name ?? "-"}</p>
                  <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">저장소 {r.repoName} · 읽은 commit <span className="font-mono">{shortCommit(r.commit)}</span></p>
                </div>
                {r.problem ? <p className="min-w-0 text-xs text-warn"><span aria-hidden="true">▲ </span>{r.problem}</p> : (
                  <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs">
                    <dt className="text-muted-foreground">제공</dt><dd className="[overflow-wrap:anywhere]">{listText(r.service?.provides)}</dd>
                    <dt className="text-muted-foreground">사용</dt><dd className="[overflow-wrap:anywhere]">{listText(r.service?.consumes)}</dd>
                    <dt className="text-muted-foreground">배포 대상</dt>
                    <dd className="[overflow-wrap:anywhere]">{r.deployTargetId && r.service?.deployTarget ? <a href={deploySettingsHref(projectId, r.deployTargetId)} className="inline-flex min-h-6 min-w-6 max-w-full items-center text-primary underline focus-visible:outline-2 focus-visible:outline-ring">{r.service.deployTarget}</a> : r.service?.deployTarget ?? "-"}</dd>
                  </dl>
                )}
              </li>
            ))}
          </ul>
        )}
      {q.error && rows && <p className="text-xs text-warn">서비스 지도를 다시 읽지 못했어요. 보이는 것은 앞서 읽은 내용이에요.</p>}
    </Section>
  );
}

/**
 * 무인 실행 안내(ORB-300) - 서버가 입장 규칙(unattendedAdmission)으로 만든 두 줄을 그대로 보인다. 격리 장소가 있으면 그렇다고 말하고,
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

export function ProjectPage({ id, query }: { id: string; query?: URLSearchParams }) {
  const dir = useDir();
  const permit = usePermit();
  const q = useApi<ProjectDetail>(`/api/projects/${enc(id)}`);
  const deployReadable = permit.person?.role === "owner" || q.data?.members.some(member => member.personId === permit.person?.id);
  // Keep the read alive when switching between the target list and its wizard.
  const targets = useApi<DeployTargetList>(deployReadable ? `/api/deploy/targets?projectId=${enc(id)}` : null);
  if (query?.get("deploy") === "add" && (deployReadable !== undefined || !q.error)) {
    return <DeployWizardPage projectId={id} targetId={query.get("deployTarget")} requestedStep={query.get("step")} readable={deployReadable} targets={targets} />;
  }
  if (q.error) return <>{!errorView(q.error).notFound && <StatusStrip tone="warn" label="확인 못 함" action={<Button onClick={q.reload}>다시 읽기</Button>}>프로젝트를 읽지 못했어요.</StatusStrip>}<ErrorState error={q.error} onRetry={q.reload} back={{ text: "프로젝트 목록으로", href: "#/projects" }} /></>;
  if (!q.data) return <><StatusStrip tone="muted" label="읽는 중">프로젝트를 가져오고 있어요.</StatusStrip><PageSkeleton /></>;
  const d = q.data;
  const p = d.project;
  const lead = d.agents.find((a) => a.role === "lead" && a.status !== "retired");
  const manageWhy = permit.why("manage", p.id);
  const repoManageWhyId = p.repos.length > 0 && (manageWhy !== null || d.canManageMembers !== true) ? "project-repos-why" : undefined;
  const decideWhy = permit.why("decide", p.id);
  // 기다리는 결정은 디렉터리의 목록에서 고른다 - 화면을 열 때마다 따로 다시 읽으면 몇 초짜리 계산을 기다렸다. 읽기에 실패했으면(받은 것이 없거나 가장 최근 읽기가 실패) 모름이다
  const attentionFailed = dir.attentionError != null || dir.attentionStale === true;
  const decisions = attentionFailed ? undefined : dir.attention?.items.filter((i) => i.projectId === p.id && (i.kind === "decide" || i.kind === "apply"));
  const approvals = d.approvals.filter((a) => a.status === "open" || a.status === "answered");
  const openWork = d.work.filter((w) => w.status !== "done" && w.status !== "cancelled");
  // 대상을 못 읽어 꺼졌으면 다음 할 일을, 다시 읽는 중이면 읽는 중이라고(F5)
  // 한 번 읽은 뒤의 실패는 '아직'이 아니라 '다시 읽지 못했어요'(#436 · 걷기 8 의 5)
  const deployWhy = targets.error ? (targets.refreshing || targets.reading ? "배포 대상을 다시 읽고 있어요." : targets.data ? "배포 대상을 다시 읽지 못했어요. 아래 배포 대상 칸에서 다시 읽어 주세요." : "배포 대상을 읽지 못했어요. 아래 배포 대상 칸에서 다시 읽어 주세요.")
    : targets.data?.canApprove !== true ? decideWhy ?? "배포 카드를 요청할 권한을 확인하지 못했어요"
    : !targets.data.targets.some((t) => t.enabled && !t.archived && !t.deleting) ? "확인된 배포 대상이 없어요. 아래에서 대상을 켜고 확인해 주세요." : null;
  // 목록을 한 번도 못 읽고 끊겨도 꺼진 「배포」와 그 까닭을 보인다(걷기 8 의 6). 처음 읽는 동안은 아직 그리지 않는다(대상이 없는 프로젝트에서 깜빡이지 않게)
  const deployShown = (targets.data !== undefined && targets.data.targets.length > 0) || (targets.error !== null && targets.error !== undefined);
  // 다시 읽는 동안 「배포」는 양식을 열 수 있지만 카드 받기 제출은 읽기가 끝날 때까지 꺼진다 - 그 사실을 버튼 곁에서 말한다(걷기 8 의 8)
  const deployReading = deployWhy === null && targets.refreshing ? "배포 대상을 다시 읽고 있어요. 끝나야 카드를 받을 수 있어요." : null;
  const decision = decisions?.[0];
  const unknown = decisions === undefined;
  // 읽는 중은 실패가 아니다 - '확인하지 못했어요'(노란 띠·다시 읽기)는 정말 못 읽었을 때만
  const reading = unknown && !attentionFailed;
  // 내가 정하거나 적용할 카드는 위 '기다리는 결정'에 이미 있다 - 같은 카드를 아래 묶음에 한 번 더 그리지 않는다
  const otherApprovals = approvals.filter((a) => !decisions?.some((i) => i.href === `#/approvals/${a.id}`));
  const otherAction = reading ? undefined : unknown ? <Button size="sm" onClick={() => { q.reload(); dir.reloadAttention?.(); bumpChange(); }}>다시 읽기</Button>
    : decision ? <Button asChild size="sm"><a href={decision.href}>결정 보기</a></Button>
    : approvals[0] ? <Button asChild size="sm"><a href={`#/approvals/${enc(approvals[0].id)}`}>승인 카드 보기</a></Button>
    : lead && lead.holds.length > 0 ? <Button asChild size="sm"><a href={`#/agents/${enc(lead.id)}`}>담당 보기</a></Button>
    : !lead ? <Button size="sm" disabled={manageWhy !== null} onClick={() => openCreate("agent", { projectId: p.id })}>담당 에이전트 만들기</Button> : undefined;
  const repoAction = !unknown && otherAction === undefined && p.repos.length === 0 ? <Button size="sm" disabled={manageWhy !== null} onClick={() => openCreate("repo", { projectId: p.id })}>저장소 붙이기</Button> : undefined;
  const action = otherAction ?? repoAction;
  const leadHeld = lead !== undefined && lead.holds.length > 0;
  const waitingCount = decisions?.length ?? 0;
  const deciding = decisions?.some((i) => i.kind === "decide");
  const applying = decisions?.some((i) => i.kind === "apply");
  const decisionLabel = deciding && applying ? "결정·적용 대기" : applying ? STATE.ANSWERED!.text : STATE.OPEN!.text;
  const label = reading ? "읽는 중" : unknown ? "확인 못 함"
    : waitingCount > 0 ? `${decisionLabel} ${waitingCount}`
    : approvals.length > 0 ? `열린 승인 카드 ${approvals.length}건`
    : leadHeld ? `담당 ${STATE.paused!.text}`
    : !lead ? "담당 없음"
    : p.repos.length === 0 ? "저장소 없음" : "기다리는 결정 없음";
  const tone = reading ? "muted" : unknown || (waitingCount === 0 && approvals.length === 0 && leadHeld) || applying ? "warn"
    : action === undefined ? "muted" : "info";
  const emptyRuns = d.runs.length === 0 && dir.ready && dir.agents.some((a) => a.status !== "retired")
    ? runsEmpty(dir.agents, undefined) : null;
  const message = reading ? "기다리는 결정을 가져오고 있어요." : unknown ? "기다리는 결정을 확인하지 못했어요."
    : decisions!.length > 0 ? `결정하거나 적용할 변경이 ${decisions!.length}건 있어요.`
    : approvals.length > 0 ? `열린 승인 카드 ${approvals.length}건이 기다려요.`
    // 담당이 멈춰 있으면 그 사실과 사유를 맨 위에서 말한다(main 은 담당 줄에 멈춤 사유를 보였다 - RV3-m1)
    : lead && lead.holds.length > 0 ? `담당 ${lead.name}${josa(lead.name, "이", "가")} 멈춰 있어 새 일을 시작하지 않아요 - ${lead.holds.map(holdText).join(", ")}.`
    : !lead ? "담당 에이전트를 만들고 새 변경과 이슈를 위임해요."
    : p.repos.length === 0 ? "저장소를 붙이면 코드의 변경을 검사할 수 있어요."
    : "이슈와 최근 실행에서 진행을 확인해요.";
  return (
    <div className="min-w-0 space-y-7">
      <PageHeader crumbs={[{ label: "프로젝트", href: "#/projects" }]} title={p.name}
        meta={<><Tone tone="muted">{MODE[p.mode] ?? p.mode}</Tone><span>저장소 {p.repos.length}개</span>{lead ? <AgentChip id={lead.id} size={24} /> : <span>담당 없음</span>}</>}
        actions={<>{deployShown && <Button variant="outline" disabled={deployWhy !== null} onClick={() => openDeployForm()}>배포</Button>}{decideWhy === null && <Button variant="outline" onClick={() => openCreate("work", { projectId: p.id })}><Plus /> 이슈</Button>}<Why why={deployShown ? deployWhy ?? deployReading ?? decideWhy ?? manageWhy : decideWhy ?? manageWhy} /></>} />
      <StatusStrip tone={tone} label={label} action={action}>{message}</StatusStrip>
      {(unknown || (!decision && approvals.length === 0 && (!lead || p.repos.length === 0))) && <Why why={manageWhy} />}
      {/* 머리 아래 첫 단: 본문 + 오른쪽 곁칸(속성). 줄이 긴 목록(최근 실행)과 설정은 그 아래 전폭 - 곁칸 옆에 두면 1280px 에서 실행 줄이 세 줄로 접힌다. 1024px 아래에서는 속성이 첫 묶음 바로 아래로 온다 */}
      <div className="grid items-start gap-7 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 space-y-7">
      {decisions === undefined ? <ListGroup title="기다리는 결정"><ListSkeleton rows={3} /></ListGroup> : decisions.length > 0 && <ListGroup title="기다리는 결정" count={decisions.length} className="[&_[data-list-row]>a]:min-h-14 [&_[data-list-row]>a]:py-2 [&_[data-list-row-text]]:flex-col! [&_[data-list-row-text]]:items-start! [&_[data-list-row-text]]:gap-y-0">{decisionRows(decisions, dir, permit.estop)}</ListGroup>}
      {otherApprovals.length > 0 && <ListGroup title="열린 승인 카드" count={otherApprovals.length}>{otherApprovals.map((a) => <ListRow key={a.id} href={`#/approvals/${enc(a.id)}`} title={cardTitleView(a)} wrapTitle badges={<StateBadge k={a.status} />} time={<When iso={a.createdAt} />} />)}</ListGroup>}
      <Section title="이슈" action={<Button asChild variant="ghost" size="sm"><a href={`#/work?project=${enc(p.id)}`}>모두 보기 <ArrowRight /></a></Button>}>
        <ListGroup empty={<span>{decideWhy === null ? "열린 이슈가 없어요. 머리의 이슈 버튼으로 새 일을 만들 수 있어요." : "열린 이슈가 없어요."}</span>}>{openWork.slice(0, 30).map((w) => <ListRow key={w.id} href={`#/work/${enc(w.id)}`} title={collapseWorkTitle(w.title)} icon={<WorkIcon status={w.status} className="size-4" />} badges={<StateBadge k={w.status} table={WORK} />} meta={w.assigneeAgentId ? dir.agentOf(w.assigneeAgentId)?.name ?? "담당 확인 못 함" : "담당 없음"} time={<When iso={w.updatedAt} />} />)}</ListGroup>
        {openWork.length > 30 && <p className="text-xs text-muted-foreground">열린 이슈 {openWork.length}건 가운데 앞의 30건이에요.</p>}
      </Section>
      {p.repos.length > 0 && <ServicesSection projectId={p.id} />}
      {deployReadable && <DeployPanel projectId={p.id} settings actionVariant="outline" targetRead={targets} />}
        </div>
        {/* 읽기 전용 속성은 곁칸 - 맨 아래 설정 상자 끝의 두 줄(실행 환경·프로젝트 id)로 묻혀 있었다. 바꾸는 것(담당·저장소·에이전트·구성원)은 본문의 설정에 남는다 */}
        <aside className="min-w-0 lg:sticky lg:top-4" aria-label="프로젝트 속성">
          <Section title="속성">
            <KV
              className="[&_dd]:break-keep [&_dd]:[overflow-wrap:anywhere]"
              rows={[
                ["방식", MODE[p.mode] ?? p.mode],
                ["담당", lead ? <AgentChip id={lead.id} size={20} /> : "없음"],
                ["저장소", p.repos.length === 0 ? "없음" : `${p.repos.length}개`],
                ["에이전트", `${d.agents.length}명`],
                ["구성원", `${(d.members ?? []).length}명`],
                ["실행 환경", <span className="flex flex-wrap items-baseline gap-x-2">{p.execLocation === "local" ? "이 PC" : <>등록한 환경<CodeHint code={p.execLocation} title="실행 환경 이름" /></>}</span>], // ORB-436: 이 PC 면 원값 local 을 또 쓰지 않는다(「이 PC local」)
                ["프로젝트 id", <IdChip id={p.id} />],
              ]}
            />
          </Section>
        </aside>
      </div>
      {/* 서버가 성공한 모니터링 정기 읽기를 빼고 준다(홈과 같은 규칙) - 뺀 것이 있을 때만(runsHidObserveReads) 뺐다는 것과 전부 보는 법을 말한다 */}
      <Section title="최근 실행" description={d.runsHidObserveReads ? "성공한 모니터링 정기 읽기는 빼고 보여요. 모두 보기에서 「모니터링 정기 읽기 숨기기」를 끄면 포함돼요." : undefined}
        action={<Button asChild size="sm" variant="ghost"><a href={`#/runs?project=${enc(p.id)}`}>모두 보기</a></Button>}
        className="secondary-actions [&>div:first-child>div:first-child]:basis-0">
        {emptyRuns ? <EmptyState compact title={emptyRuns.title} hint={emptyRuns.hint} action={<a href={emptyRuns.action.href} className="text-primary underline">{emptyRuns.action.label}</a>} /> : <RunRows runs={d.runs.slice(0, 5)} estop={permit.estop} />}
      </Section>
      <Section title="설정" variant="boxed">
        <div className="min-w-0 space-y-7">
          <Section title="담당과 무인 실행">
            {lead ? <div className="flex flex-wrap items-center gap-2"><AgentChip id={lead.id} size={24} /><span className="text-sm">담당 · 모델 {lead.brain} · {span(lead.heartbeatSec * 1000)}마다 깨어나요</span></div> : <p className="text-sm text-muted-foreground">담당 에이전트가 없어요.</p>}
            {lead && lead.holds.length > 0 && <p className="mt-1 text-sm text-warn">멈춤 사유: {lead.holds.map(holdText).join(", ")}</p>}
            <div className="mt-3 flex flex-wrap items-start gap-3 border-t border-border pt-3"><ShieldOff className="size-4 shrink-0" aria-hidden="true" />
              {d.unattended ? <UnattendedLines u={d.unattended} /> : <p className="text-sm">무인 실행 조건은 확인 못 함</p>}
              <ActionButton variant="outline" size="sm" disabled={manageWhy !== null} disabledReason={manageWhy} onAct={() => post<Approval>(`/api/projects/${enc(p.id)}/unattended`, { allow: !p.allowUnattendedLocal })}
                ok={(a) => ({ text: "승인 카드를 만들었어요 - 답하고 적용해야 효력이 생겨요", tone: "ok", action: { label: "카드 열기", run: () => go(`#/approvals/${enc(a.id)}`) } })}
                after={(a) => { bumpChange(); go(`#/approvals/${enc(a.id)}`); }}>
                {p.allowUnattendedLocal ? "무인 실행 끄기 요청" : "이 PC 무인 실행 허용 요청"}
              </ActionButton>
            </div>
          </Section>
          <Section title="저장소" className="[&>div:first-child>div:first-child]:basis-0" action={repoAction === undefined && <Button variant="outline" size="sm" disabled={manageWhy !== null || repoManageWhyId !== undefined} aria-describedby={repoManageWhyId} onClick={() => openCreate("repo", { projectId: p.id })}><Plus /> 저장소 붙이기</Button>}>
            {repoManageWhyId && <Why id={repoManageWhyId} why={WHY_MANAGE} />}
            {p.repos.length === 0 ? <p className="text-sm text-muted-foreground">저장소가 없어요.</p> : (
              <ul className="divide-y divide-border">{p.repos.map((r) => (
                <li key={r.rootCommit} className="pb-2">
                  <a href={`#/projects/${enc(p.id)}/repos/${enc(r.rootCommit)}`} className="flex min-w-0 flex-wrap items-center gap-2 py-2 text-sm"><GitBranch className="size-4" /><span className="min-w-0 break-all" title={r.path}>{r.name}</span><span className="ml-auto text-xs">변경 보기</span></a>
                  <RepoBranch key={r.baseBranch ?? ""} p={p} r={r} canManage={d.canManageMembers === true} reload={q.reload} manageWhyId={repoManageWhyId} />
                  <RepoAgent key={`agent-${(r as RepoWithAgent).agentId ?? ""}`} p={p} r={r} agents={d.agents} canManage={d.canManageMembers === true} reload={q.reload} manageWhyId={repoManageWhyId} />
                </li>
              ))}</ul>
            )}
            {p.repos.length > 0 && <WatchBranches key={p.watchBranches.join(",")} p={p} canManage={d.canManageMembers === true} reload={q.reload} manageWhyId={repoManageWhyId} />}
            {p.repos.length === 0 && <Why why={manageWhy} />}
          </Section>
          <Section title="에이전트" className="[&>div:first-child>div:first-child]:basis-0" action={manageWhy === null && <Button variant="outline" size="sm" onClick={() => openCreate("agent", { projectId: p.id })}><Plus /> 만들기</Button>}>
            {d.agents.length === 0 ? <p className="text-sm text-muted-foreground">에이전트가 없어요. 담당 에이전트를 만들면 이슈를 위임할 수 있어요.</p> : <ul className="divide-y divide-border">{d.agents.map((a) => <li key={a.id} className="flex flex-wrap items-center gap-2 py-2"><AgentChip id={a.id} size={24} /><span className="text-sm">{ROLE[a.role] ?? a.role} · 모델 {a.brain}</span><StateBadge k={a.holds.length > 0 ? "held" : a.status} /></li>)}</ul>}
          </Section>
          <MembersSection projectId={p.id} members={d.members ?? []} canManage={d.canManageMembers === true} reload={q.reload} />
        </div>
      </Section>
    </div>
  );
}

import { DeployPanel, openDeployForm } from "@/components/deploy";
import { DeployWizardPage } from "@/components/deploy-wizard";
import { deploySettingsHref, type DeployTargetList } from "@/lib/deploy-guide";
import { REPO_AGENT_HELP, SERVICE_EXAMPLE, SERVICE_FIELDS_HELP, SERVICE_HOWTO, SERVICE_PATH, listText, servicesEmpty, shortCommit, type ServiceList } from "@/lib/observe-service";
import { errorView, josa } from "@/lib/plain";
