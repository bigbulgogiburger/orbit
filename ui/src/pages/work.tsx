// 일감 - Linear 같은 촘촘한 목록(상태별 묶음)과 보드, 일감 상세(전이). 진행 중으로 들어가는 길은 담당 에이전트의 집기(checkout)뿐이다.
import { useEffect, useMemo, useRef, useState } from "react";
import { Bot, ChevronDown, CircleStop, Columns3, GitCommitHorizontal, Plus, Receipt, Rows3, ScanSearch, ShieldAlert, Stamp } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Markdown } from "@/components/markdown";
import { ContractCheckHelp } from "@/components/check-help";
import { flatGoals } from "@/components/create-dialogs";
import { ActionButton, Actor, CodeHint, Field, fieldAria, ListGroup, ListRow, ListSkeleton, StatusStrip, AgentChip, EmptyState, ErrorState, IdChip, KV, Notice, PageHeader, PageSkeleton, Section, StateBadge, Tone, When, Why } from "@/components/common";
import { ONLY_CLOSED_WORK, WORK_NEED_PROJECT, onlyClosedWork, pickupAheadText } from "@/lib/empty";
import { WorkIcon } from "@/components/status-icon";
import { ActivityStream } from "@/components/activity-stream";
import { LiveStrip } from "@/components/live-strip";
import { ActivityStatus } from "@/components/live-pulse";
import { RunLine } from "@/components/run-line";
import type { Provenance } from "@/components/provenance";
import type { Changes } from "@/components/repo-changes";
import { useApi, useNow } from "@/hooks/use-api";
import { useActivity } from "@/hooks/use-activity";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { go } from "@/hooks/use-route";
import { ApiError, api, enc, get, post } from "@/lib/api";
import { ExistingWorkChat } from "@/components/work-chat";
import { candidateCardHref, rangeUrl, repoRangeOf } from "@/lib/decision";
import type { ActivityRun } from "@/lib/activity";
import { absTime, deadlineText, localizeDayStarts, localizeTimes } from "@/lib/format";
import { WORK_LIST_CAP, findGoal, workApiPath, workListCapped, workListHref } from "@/lib/goal-work";
import { otherActorName, PRIORITY, roleName, SHARED_STATUS, STATE, WORK, WORK_BOARD, WORK_KIND, workNextOf } from "@/lib/labels";
import { cardTitleView } from "@/lib/card-text";
import { PERMISSION_REQUEST_LINK, WATCH_HOLD_LINK, isBudgetUnset, watchHoldHref, writeDeniedNote } from "@/lib/setup";
import { bumpChange, openCreate } from "@/lib/store";
import type { Goal, Repo, Run, WaitingOn, WorkDetail, WorkItem } from "@/lib/types";
import { collapseWorkTitle, observeSourceLabel, workOriginView, workTitleView } from "@/lib/work-title";
import { TrackerExports, TrackerNote } from "@/pages/trackers";
import { ObservationNote } from "@/pages/observe";
import { errorView, heldToast, josa, nextSteps, plainText, ro, splitCode } from "@/lib/plain";
import { CHECK_WHEN_CLASS, SANDBOX_TEXT, candidateText, checkWhen, delegateResultOf, delegateStage, runBadge, storedReasonText, summaryBesideHead } from "@/lib/run-text";
import { pickedBy, type Picked } from "@/lib/pickup";
import { focusSection } from "@/lib/focus-section";
import { WHY_VIEWER } from "@/lib/permissions";
import { WaitChip } from "@/components/work-wait";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NO_LINKS_EDIT, addDep, linksView, removeDep, repoNameOf, subIssueBody, waitTitle, workLinksOf, workLinksPatch, type LinksEdit } from "@/lib/work-links";
import { PROGRESS_STATUS, ecmExisting, ecmPlan, ecmRun, ecmStageLabel, externalProgressIds, repoProgress, type EcmConflict, type EcmDraft, type EcmResult, type EcmStep, type ProgressRef, type RepoProgressTable } from "@/lib/work-progress";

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
    <Tone tone={PRIORITY[p]?.tone ?? "muted"} className="h-5 px-1.5 font-mono text-xs" title={`${p} ${PRIORITY[p]?.text ?? ""}`}>
      {p}
    </Tone>
  );
}

const SOURCE_NAME: Record<string, string> = { github: "GitHub", gitlab: "GitLab", jira: "Jira" };

/** 트래커에서 들여온 일감의 출처 - 목록에서도 원본을 알아보게 짧게("GitHub #3"), 전체 참조는 title 로. */
export function SourceChip({ w, className }: { w: WorkItem; className?: string }) {
  if (w.externalRef?.startsWith("observe:")) return <Tone tone="info" className={className}>{observeSourceLabel(w.labels)}</Tone>;
  if (w.source === "local") return null;
  const n = w.externalRef?.match(/#([^#]+)$/)?.[1];
  return (
    <Tone tone="info" className={className} title={w.externalRef ?? undefined}>
      {SOURCE_NAME[w.source] ?? w.source}
      {n !== undefined && ` #${n}`}
    </Tone>
  );
}

function isWorkActivity(w: WorkItem, activity: ActivityRun | undefined): activity is ActivityRun {
  return w.status === "in_progress" && activity?.status === "running" && activity.id === w.checkoutRunId
    && activity.issue?.id === w.id && activity.project?.id === w.projectId;
}

/** known: 기다림 표지가 앞 이슈 상태를 찾을 목록(이 화면이 받은 이슈, #471). */
export function Row({ w, projectName, activity, connected = false, known }: { w: WorkItem; projectName: string; activity?: ActivityRun; connected?: boolean; known?: readonly WorkItem[] }) {
  const dir = useDir();
  const live = isWorkActivity(w, activity) ? activity : undefined;
  return <ListRow href={`#/work/${enc(w.id)}`} title={<span className="line-clamp-2 whitespace-normal [overflow-wrap:anywhere] sm:truncate sm:whitespace-nowrap" title={w.title}>{workTitleView(w.title)}</span>} titleText={w.title}
    icon={<WorkIcon status={w.status} />} meta={<>{projectName} · {WORK_KIND[w.kind] ?? w.kind}{w.assigneeAgentId ? ` · ${dir.agentOf(w.assigneeAgentId)?.name ?? "담당 확인 못 함"}` : ""}</>}
    className={live ? "work-live-row" : undefined}
    badges={<><span className="contents"><PriorityChip p={w.priority} /><WaitChip w={w} known={known} className="max-w-48 truncate" /><SourceChip w={w} className="hidden max-w-40 truncate text-xs sm:inline-flex" /></span>
      {live && <span className="work-live-status"><RunLine run={live} connected={connected} variant="row" /></span>}</>} time={<When iso={w.updatedAt} />} />;
}

/** 일감 목록 - 프로젝트·목표(하위 목표 포함)·상태로 거르고, 거르기는 주소(#/work?project=&goal=&status=)에 남는다(ORB-257). */
export function WorkPage({ projectId, goalId = "", status = "", monitoring = false, sourceId }: { projectId: string; goalId?: string; status?: string; monitoring?: boolean; sourceId?: string }) {
  const dir = useDir();
  const q = useApi<{ items: WorkItem[] }>(workApiPath({ projectId, goalId, status, monitoring, sourceId }));
  const goals = useApi<{ roots: Goal[] }>("/api/goals");
  const activity = useActivity();
  const roots = goals.data?.roots ?? [];
  const goal = goalId === "" ? null : findGoal(roots, goalId);
  const filtered = projectId !== "" || goalId !== "" || status !== "" || monitoring || sourceId !== undefined;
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
  const controls = <div className="flex min-h-8 flex-wrap items-center gap-2" aria-label="이슈 거르기">          <NativeSelect
            aria-label="프로젝트로 거르기"
            value={projectId}
            onChange={(e) => go(workListHref({ projectId: e.target.value, goalId, status, monitoring }))}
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
          <NativeSelect aria-label="목표로 거르기" value={goalId} onChange={(e) => go(workListHref({ projectId, goalId: e.target.value, status, monitoring, sourceId }))} className="w-44" size="sm">
            <NativeSelectOption value="">모든 목표</NativeSelectOption>
            {goalId !== "" && goal === null && <NativeSelectOption value={goalId}>{goals.data ? "찾지 못한 목표" : "목표 읽는 중…"}</NativeSelectOption>}
            {flatGoals(roots, "  ").map(([id, label]) => (
              <NativeSelectOption key={id} value={id}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <div className="flex rounded-md bg-muted p-0.5" role="group" aria-label="보기">
            <Button size="icon-sm" variant={view === "list" ? "secondary" : "ghost"} className={cn("rounded-md", view === "list" && "bg-card")} aria-pressed={view === "list"} aria-label="목록 보기" onClick={() => pick("list")}>
              <Rows3 />
            </Button>
            <Button size="icon-sm" variant={view === "board" ? "secondary" : "ghost"} className={cn("rounded-md", view === "board" && "bg-card")} aria-pressed={view === "board"} aria-label="보드 보기" onClick={() => pick("board")}>
              <Columns3 />
            </Button>
          </div>
</div>;
  const header = (
    <PageHeader
      title="이슈"
      // 가운뎃점 덩어리는 한 줄로 - 브라우저가 '·' 앞에서 꺾어 둘째 줄이 '·끝내요.'로 시작하던 것(ORB-325 10, 묶음 때 1280 실제 화면에서 확인)
      description="이슈를 만들고, 에이전트에게 위임하고, 진행을 봐요."
      actions={
        <>
          <Button size="sm" className="rounded-md" onClick={() => openCreate("work", projectId ? { projectId } : undefined)} disabled={dir.projects.length === 0} title={dir.projects.length === 0 ? WORK_NEED_PROJECT.why : undefined} aria-describedby={dir.projects.length === 0 ? "work-new-why" : undefined}>
            <Plus /> 새 이슈
          </Button>
          {/* 꺼진 이유를 버튼 옆 한 줄로(ORB-320 15) */}
          <Why id="work-new-why" why={dir.projects.length === 0 ? WORK_NEED_PROJECT.why : null} />
        </>
      }
    />
  );
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data)
    return (
      <div className="space-y-6">
        {header}
      {controls}
        <PageSkeleton />
      </div>
    );
  const items = q.data.items; // 목표(하위 목표 포함)·상태는 서버가 이미 걸렀다
  const activityById = new Map(activity.runs.map(run => [run.id, run]));
  const visibleActivity = items.flatMap(w => {
    const run = w.checkoutRunId ? activityById.get(w.checkoutRunId) : undefined;
    return isWorkActivity(w, run) ? [run] : [];
  });
  const activityByWork = new Map(visibleActivity.map(run => [run.issue?.id, run]));
  // 목표·상태·모니터링을 풀 때는 고른 프로젝트를 남긴다(main 과 같은 동작 - RV3-M4). 프로젝트만 걸려 있으면 그것을 푼다.
  const keepProject = goalId !== "" || status !== "" || monitoring || sourceId !== undefined;
  const clearHref = workListHref(keepProject ? { projectId } : {});
  const filterBar = filtered && (
    <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
      <span className="text-muted-foreground">거르는 중</span>
      {goalId !== "" && <Tone tone="brand">목표 · {goal?.title ?? (goals.data ? "찾지 못한 목표" : "읽는 중")}{goal && goal.children.length > 0 ? " (하위 목표 포함)" : ""}</Tone>}
      {status !== "" && <StateBadge k={status} table={WORK} />}
      {items.length > 0 && <a href={clearHref} className="text-xs font-medium text-primary hover:underline">
        거르기 풀기
      </a>}
    </div>
  );
  if (dir.ready && dir.projects.length === 0)
    return (
      <div className="space-y-6">
        {header}
      {controls}
        <div className="surface">
          <EmptyState
            title={WORK_NEED_PROJECT.title}
            hint={WORK_NEED_PROJECT.hint}
            action={
              <Button asChild className="rounded-md">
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
      <ActivityStatus runs={visibleActivity} connected={activity.connected} />
      {controls}
      {(monitoring || sourceId !== undefined) && <Notice tone="info">{sourceId === undefined ? "모니터링 이슈만 보고 있어요." : "이 소스의 열린 모니터링 이슈만 보고 있어요."} 이슈를 열고 「상태 바꾸기」에서 완료 또는 취소하면 닫혀요. <a href={workListHref({ projectId })} className="underline">전체 이슈 보기</a></Notice>}
      {filterBar}
      {workListCapped(items.length) && (
        <Notice tone="warn">
          이슈가 많아 우선순위 순으로 {WORK_LIST_CAP}건까지만 보여요 - 더 있을 수 있어요.{" "}
          {status !== "blocked" && (
            <a href={workListHref({ projectId, goalId, status: "blocked", monitoring, sourceId })} className="font-medium underline">
              막힌 이슈만 보기
            </a>
          )}
        </Notice>
      )}
      {items.length === 0 && filtered ? (
        <EmptyState onClearFilters={() => go(clearHref)} compact />
      ) : items.length === 0 ? (
        <div className="surface">
          <EmptyState
            title="이슈가 없어요"
            hint="이슈를 만들면 담당 에이전트가 '할 일'을 가져갈 수 있어요."
            action={
              <Button className="rounded-md" onClick={() => openCreate("work", projectId ? { projectId } : undefined)}>
                <Plus /> 이슈 만들기
              </Button>
            }
          />
        </div>
      ) : view === "list" ? (
        <>
        {onlyClosedWork(items, status) && (
          <div className="surface">
            <EmptyState compact title={ONLY_CLOSED_WORK.title} hint={ONLY_CLOSED_WORK.hint} action={<Button className="rounded-md" onClick={() => openCreate("work", projectId ? { projectId } : undefined)}><Plus /> 이슈 만들기</Button>} />
          </div>
        )}
        <div className="space-y-3">
          {WORK_BOARD.map((st) => {
            const xs = items.filter((w) => w.status === st);
            if (xs.length === 0) return null;
            const isFolded = folded[st] === true && st !== status; // 상태로 거른 줄은 접지 않는다(끝 거르기도 바로 보이게)
            return (
              // 접힌 묶음도 머리·개수·펼치기 버튼은 남긴다(collapsed) - 통째로 사라지면 다시 펼 길이 없다(리뷰 W-1)
              <ListGroup key={st} collapsed={isFolded} title={<StateBadge k={st} table={WORK} />} count={xs.length} action={<Button variant="ghost" size="sm" onClick={() => setFolded((f) => ({ ...f, [st]: !isFolded }))} aria-expanded={!isFolded} aria-label={`${WORK[st]!.text} ${isFolded ? "펼치기" : "접기"}`}><ChevronDown className={cn("size-4", isFolded && "-rotate-90")} /></Button>}>
                {!isFolded && xs.map((w) => <Row key={w.id} w={w} projectName={pname(w.projectId)} known={items}
                  activity={w.checkoutRunId ? activityById.get(w.checkoutRunId) : undefined} connected={activity.connected} />)}
              </ListGroup>
            );
          })}
        </div>
        </>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3" role="list">
          {(status === "" ? (["backlog", "todo", "in_progress", "in_review", "blocked", "done"] as const) : [status]).map((st) => {
            const xs = items.filter((w) => w.status === st);
            return (
              <div key={st} role="listitem" className="rounded-lg bg-muted/50 p-2.5 border border-border">
                <h3 className="flex items-center gap-2 px-1.5 pt-1 pb-2.5 text-sm font-semibold">
                  <StateBadge k={st} table={WORK} />
                  <span className="tnum text-muted-foreground">{xs.length}</span>
                </h3>
                <div className="space-y-2">
                  {xs.length === 0 && <p className="px-2 pb-2 text-xs text-muted-foreground">비어 있어요</p>}
                  {xs.map((w) => {
                    const live = activityByWork.get(w.id);
                    return <a key={w.id} href={`#/work/${enc(w.id)}`} className="rounded-lg border border-border bg-card hover:bg-muted block space-y-2 p-3">
                      <span className="block text-sm leading-snug font-medium text-pretty">{w.externalRef?.startsWith("observe:") ? collapseWorkTitle(w.title) : w.title}</span>
                      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <PriorityChip p={w.priority} />
                        <WaitChip w={w} known={items} className="max-w-full truncate" />
                        <SourceChip w={w} className="max-w-full truncate" />
                        <span>{WORK_KIND[w.kind] ?? w.kind}</span>
                        <span className="truncate">· {pname(w.projectId)}</span>
                        {w.assigneeAgentId && <span className="ml-auto text-xs">{dir.agentOf(w.assigneeAgentId)?.name ?? "담당 확인 못 함"}</span>}
                      </span>
                      {live && <span className="work-live-status"><RunLine run={live} connected={activity.connected} variant="row" /></span>}
                    </a>;
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ── 위임(ORB-12): 담당에게 맡기기 + 위임 기록. 판정은 영수증·리뷰·카드 id 로만 보인다. ──

/** writeDenied·permissionRequestId: 서버가 붙인 표시용 값(ORB-207). */
type DelegateRun = Run & { refs: Record<string, unknown>; live?: boolean; writeDenied?: boolean; permissionRequestId?: string | null; permissionRequest?: unknown };

/** 서버(src/delegate/start-card.ts ESTOP_WAIT)가 ESTOP 중 착수를 기다리게 할 때 대기 줄 result 에 남기는 고정 문구. */
const ESTOP_WAIT = "ESTOP 중 대기 — 모두 멈춤을 풀면 다음 틱에 시작"; // 서버 고정 표지와 글자까지 같아야 한다(ORB-340)
/** 서버(src/delegate/start-card.ts PREREQ_WAIT)가 앞 이슈를 기다려 적용된 착수 줄을 남길 때 result 에 남기는 고정 문구(#471). 글자까지 같아야 한다. */
const PREREQ_WAIT = "앞 이슈를 기다려요 - 먼저 끝나야 할 이슈가 끝나면 다음 정기 확인 때 시작해요";

type DelegateView = {
  runs: DelegateRun[];
  diagnosisRunId?: string | null;
  startCards: { id: string; status: string; title: string; display?: { issue: { start: number; text: string } } | null; version: number; payload?: Record<string, unknown> | null; expiredReason?: string | null }[];
  queue: { approvalId: string; agentId?: string | null; claimedAt: string | null; startedRunId: string | null; result: string | null }[];
};

const OUTCOME: Record<string, string> = {
  candidate: "변경이 준비됐어요",
  "no-change": "바뀐 파일이 없어요",
  cancelled: "사람이 멈췄어요",
  "brain-missing": "모델을 찾지 못했어요",
  "brain-unavailable": "모델 연결을 확인하지 못했어요",
  "worktree-failed": "위임할 작업 폴더를 만들지 못했어요",
  "commit-failed": "바뀐 내용을 커밋하지 못했어요",
  "check-refused": "바뀐 내용을 검사하지 못했어요",
  "card-failed": "결정 카드를 못 만들었어요",
  "brain-git": "모델이 스스로 커밋했어요 - 커밋은 Orbit 만 해요",
  error: "예상하지 못한 오류",
};

function outcomeText(o: string | null): string {
  if (!o) return "진행 중";
  if (isBudgetUnset(o)) return "예산이 정해지지 않아 막혔어요";
  // 코드는 제목에 두지 않는다 - 아래 이유 줄의 작은 표지와 다음 길로(ORB-291 S03)
  if (o.startsWith("admission:")) return "시작 전 확인에서 멈췄어요";
  if (o.startsWith("brain:")) return "모델이 일을 마치지 못했어요";
  return OUTCOME[o] ?? "결과를 확인하지 못했어요";
}

const idsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const strOf = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** 보류 사유 코드 - outcome "admission:<코드>" 가 먼저, 없으면 이유 글의 "<코드>: " 앞머리(ORB-291). */
const holdCode = (outcome: string | null, error: string | null | undefined): string | null => (outcome?.startsWith("admission:") ? outcome.slice("admission:".length) : splitCode(error ?? "").code);

/** 보류 사유의 작은 코드 표지와 그 사유를 풀러 가는 길(ORB-291 S03·S73) - 모르는 코드는 표지만. */
function HoldSteps({ code, projectId }: { code: string | null; projectId: string }) {
  if (code === null) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {nextSteps(code, projectId).map((x) => (
        <a key={x.href} href={x.href} className="font-medium text-primary hover:underline">
          {x.text}
        </a>
      ))}
      <CodeHint code={code} />
    </div>
  );
}

/** 예산 미설정으로 막혔을 때 - 이유와 예산 화면으로 가는 "지금 정하기"(ORB-196). 예산 유무를 화면에서 다시 계산하지 않고 서버가 준 보류 이유만 본다. */
function BudgetUnsetNote() {
  return (
    <Notice tone="warn">
      예산이 정해지지 않아 위임이 막혔어요 - 한도를 정하거나 무제한을 명시하면 다시 위임할 수 있어요.{" "}
      <a href="#/budget" className="font-medium underline">
        지금 정하기
      </a>
    </Notice>
  );
}

/** 위임 전에 볼 앞 이슈(#471) - 상세 응답의 waitingOn. 그 칸이 없는데 앞 이슈가 있으면 모름(null)이다 - 통과로 보지 않는다. */
const waitingOf = (w: WorkDetail): WaitingOn[] | null => w.waitingOn ?? ((w.dependsOn ?? []).length > 0 ? null : []);
/** 서버 위임 보류와 같은 꼴(#471) - "먼저 끝나야 할 이슈가 있어요: <제목> 외 N개". */
const waitingWhy = (xs: readonly WaitingOn[]): string => `먼저 끝나야 할 이슈가 있어요: ${collapseWorkTitle(xs[0]?.title ?? "")}${xs.length > 1 ? ` 외 ${xs.length - 1}개` : ""}`;
/** 위임 버튼의 저장소 이유(#469) - 저장소가 여럿인데 이 이슈에서 고르지 않았을 때. */
const REPO_PICK_WHY = "저장소를 먼저 골라 주세요. 아래 「저장소와 순서」에서 골라요.";

/** lastHold·onHold: 상태 줄과 곁칸의 위임은 화면(WorkItemPage)에 같은 요청 결과를 전달한다. */
function DelegateBox({ w, onDone, compact = false, showAction = true, pickedAgent, onPickAgent, lastHold, onHold, diagnosing, onStarted }: {
  w: WorkDetail; onDone: () => void; compact?: boolean; showAction?: boolean; pickedAgent: string; onPickAgent: (id: string) => void;
  lastHold: string | null; onHold: (hold: string | null) => void; diagnosing?: boolean; onStarted?: (runId: string) => void;
}) {
  const dir = useDir();
  const project = dir.projectOf(w.projectId);
  const agent = dir.agentOf(pickedAgent || w.assigneeAgentId || dir.leadOf(w.projectId)?.id || null);
  const agents = dir.agents.filter((a) => a.status !== "retired" && (a.projectId === w.projectId || a.projectId === null));
  const newAssignee = agents.find((a) => a.id === agent?.id && a.id !== w.assigneeAgentId);
  const assigneeName = dir.agentOf(w.assigneeAgentId)?.name;
  const repos = project?.repos.length ?? 0;
  // 이 이슈에 고른 저장소(#469) - 프로젝트에 붙은 것만. 여럿이면 골라야 위임하고, 하나뿐이고 안 골랐으면 지금처럼 그 저장소로 간다
  const pickedRepo = w.repoRoot && project?.repos.some((r) => r.rootCommit === w.repoRoot) ? w.repoRoot : null;
  const waiting = waitingOf(w);
  // 맡기기는 그 프로젝트의 결정 권한(서버 delegate mustApprove 와 같은 판정) - 없으면 누르기 전에 이유(ORB-299 Z-35·H-19)
  const permit = usePermit();
  const decideWhy = permit.why("decide", w.projectId);
  const viewer = decideWhy === WHY_VIEWER; // 보기 전용 이유는 화면 머리 한 줄(WORK_VIEWER_WHY_ID) - 버튼은 그 줄을 가리킨다(ORB-537-10)
  const noRepo = dir.ready && repos === 0;
  const repoHref = `#/projects/${enc(w.projectId)}`;
  const why =
    decideWhy ?? (diagnosing ? "진단 중이에요. 끝나면 위임할 수 있어요." : w.status !== "todo"
      ? `'할 일' 상태일 때만 위임할 수 있어요 - 지금은 '${WORK[w.status]?.text ?? "다른"}' 상태예요.` // GUARD:orb315-todo-word
      : noRepo
        ? "이 프로젝트에는 저장소가 없어 위임할 수 없어요. 저장소를 붙이면 위임할 수 있어요."
        : !agent
          ? "담당 에이전트가 없어요. 프로젝트에서 담당을 정해 주세요. 에이전트 대화에서 일을 말한 뒤 「위임」을 눌러도 돼요."
          : repos > 1 && pickedRepo === null
            ? REPO_PICK_WHY
            : waiting === null
              ? "먼저 끝나야 할 이슈를 확인하지 못했어요. 다시 읽어 주세요."
              : waiting.length > 0
                ? waitingWhy(waiting)
                : null);
  const action = (
        <ActionButton
          variant={compact ? "default" : "outline"}
          busyLabel="위임 요청 중…"
          className="w-full"
          disabled={why !== null}
          disabledReason={viewer ? null : why}
          aria-describedby={viewer ? WORK_VIEWER_WHY_ID : undefined}
          freeze={() => ({ version: w.version, agentId: agent?.id, repoRoot: pickedRepo })}
          changed={(f) => f.version !== w.version || f.agentId !== agent?.id || f.repoRoot !== pickedRepo}
          confirmTitle={`${agent?.name ?? "담당"} 에게 위임할까요?`}
          confirm={<>
            <span className="block">- 모델({agent?.brain ?? "?"})이 작업 폴더(worktree)에서 코드를 고쳐요</span>
            <span className="block">- 고친 뒤 검사·리뷰를 돌리고 결정 카드를 만들어요</span>
            <span className="block">- merge 는 직접 해요</span>
          </>}
          confirmLabel="위임"
          onAct={async (f) => {
            // 다른 담당을 골랐으면 기존 수정 API로 명시적으로 변경한다. 위임의 담당 일치 검사는 그대로다.
            const version = f.agentId && w.assigneeAgentId && f.agentId !== w.assigneeAgentId
              ? (await api<WorkDetail>("PATCH", `/api/work/${enc(w.id)}`, { version: f.version, assigneeAgentId: f.agentId })).version
              : f.version;
            try {
              // 고른 저장소가 있을 때만 싣는다 - 없으면 본문이 지금과 같다(저장소 하나인 옛 이슈)
              return await post<{ runId: string; status: string; hold: string | null }>(`/api/work/${enc(w.id)}/delegate`, { version, agentId: f.agentId, ...(f.repoRoot ? { repoRoot: f.repoRoot } : {}) });
            } catch (error) {
              if (error instanceof ApiError && error.code === "HOLD" && watchHoldHref(error.raw, w.projectId)) onHold(error.raw);
              throw error;
            }
          }}
          toastOnly
          ok={(r) => (r.status === "running" ? "위임 실행을 시작했어요" : heldToast(r.hold))}
          after={(r) => {
            onHold(r.status === "held" ? r.hold : null);
            if (r.status === "running") onStarted?.(r.runId);
            onDone();
            bumpChange();
          }}
        >
          <Bot /> 담당에게 위임
        </ActionButton>
  );
  const repoStep = noRepo && <a href={repoHref} className="inline-flex min-h-6 items-center text-xs text-primary underline">
    {permit.why("manage", w.projectId) === null ? "프로젝트에서 저장소 붙이기" : "프로젝트에서 저장소 보기"}
  </a>;
  if (compact) return <div id={DELEGATE_START_ID} tabIndex={-1}>{action}{repoStep}</div>;
  return (
    <Section title="담당에게 위임" description={noRepo ? undefined : "에이전트가 변경을 만들어요. 검사와 AI 리뷰 기록은 결정 카드에서 확인해요."}>
      <div className="space-y-3">
        <label className="block space-y-1 text-sm font-medium">위임할 에이전트
          <NativeSelect aria-label="위임할 에이전트" value={agent?.id ?? ""} onChange={(e) => onPickAgent(e.target.value)}>
            {!agent && <NativeSelectOption value="">에이전트 선택</NativeSelectOption>}
            {agents.map((a) => <NativeSelectOption key={a.id} value={a.id}>{a.name} · {roleName(a.role)}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        {agent && (
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
            <AgentChip id={agent.id} size={22} />
            <span className="text-xs text-muted-foreground">· 모델 {agent.brain}</span>
          </div>
        )}
        {newAssignee && <div className="space-y-1.5">
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{w.assigneeAgentId === null
            ? "이슈에 저장된 담당이 없어요."
            : assigneeName ? `지금 담당은 ${assigneeName}${josa(assigneeName, "이에요", "예요")}.` : "지금 담당을 확인하지 못했어요."}</p>
          <ActionButton variant="outline" size="sm" busyLabel="담당 저장 중…" disabled={decideWhy !== null} disabledReason={viewer ? null : decideWhy}
            aria-describedby={viewer ? WORK_VIEWER_WHY_ID : undefined}
            onAct={() => api<WorkItem>("PATCH", `/api/work/${enc(w.id)}`, { version: w.version, assigneeAgentId: newAssignee.id })}
            ok="담당을 바꿨어요" after={onDone}>담당만 바꾸기</ActionButton>
        </div>}
        <Notice tone="warn" icon={<ShieldAlert className="size-4" aria-hidden="true" />}>
          {SANDBOX_TEXT}
        </Notice>
        {showAction && <div id={DELEGATE_START_ID} tabIndex={-1} className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring">{action}</div>}
        {showAction && repoStep}
        {isBudgetUnset(lastHold) && <BudgetUnsetNote />}
        {watchHoldHref(lastHold, w.projectId) && (
          <Notice tone="warn">
            <a href={watchHoldHref(lastHold, w.projectId) ?? undefined} className="font-medium underline">
              {WATCH_HOLD_LINK}
            </a>
          </Notice>
        )}
      </div>
    </Section>
  );
}

function WriteDeniedNotice({ note }: { note: ReturnType<typeof writeDeniedNote> }) {
  if (note === null) return null;
  return <Notice tone="warn">
    {note.text}{" "}
    {note.href !== null && <a href={note.href} className="font-medium underline">{PERMISSION_REQUEST_LINK}</a>}
    {note.hint && <span className="ml-1">{note.hint}</span>}
  </Notice>;
}

function StopDelegate({ runId, why, reload, onCancelled }: { runId: string; why: string | null; reload: () => void; onCancelled?: () => void }) {
  const viewer = why === WHY_VIEWER; // ORB-537-10
  return <ActionButton
    size="sm" variant="outline" danger disabled={why !== null} disabledReason={viewer ? null : why} aria-describedby={viewer ? WORK_VIEWER_WHY_ID : undefined} className="rounded-md"
    freeze={() => ({ id: runId })}
    changed={(f) => f.id !== runId || why !== null}
    confirmTitle="위임을 멈출까요?"
    confirm="모델에게 멈춤 신호를 보내고 자식 프로세스까지 끝났는지 확인해요. 확인하지 못하면 보류로 남아요. 멈추면 이슈는 할 일로 돌아가고, 다시 위임할 때까지 자동으로 시작하지 않아요."
    confirmLabel="멈추기"
    onAct={(f) => post<{ settled: boolean; run: Pick<Run, "status"> }>(`/api/runs/${enc(f.id)}/cancel`, {})}
    ok={result => result.settled && result.run.status === "cancelled"
      ? "멈췄어요" : { text: "실행이 멈췄는지 확인하지 못했어요", tone: "warn" }}
    after={result => {
      if (result.run.status !== "running") onCancelled?.();
      reload();
      bumpChange();
    }}
  ><CircleStop /> 멈추기</ActionButton>;
}

/** budgetInStrip: 위 상태 줄이 이 예산 보류의 이유와 「지금 정하기」를 이미 말했다 - 줄은 무슨 기록인지(제목)만 남기고 같은 안내를 되풀이하지 않는다(ORB-537-1). */
function DelegateRunRow({ r, w, reload, permissionAbove = false, showStop = true, stopWhy = "권한을 확인하는 중이에요.", showEnd = false, budgetInStrip = false }: {
  r: DelegateRun; w: WorkDetail; reload: () => void; permissionAbove?: boolean; showStop?: boolean; stopWhy?: string | null; showEnd?: boolean; budgetInStrip?: boolean;
}) {
  const stripSaid = budgetInStrip && r.status === "held" && isBudgetUnset(r.outcome);
  const commit = strOf(r.refs.commit);
  const tree = strOf(r.refs.tree);
  const root = strOf(r.refs.repoRoot);
  const cards = idsOf(r.refs.cardIds);
  // 카드가 없어도 후보 커밋이 남았으면(검사 직전 보류 등) 그 변경을 볼 길을 준다 - '검사는 사람이 누르세요'의 그 화면(ORB-315 재확인 T073)
  const rangeHref = commit && root ? candidateCardHref(`#/projects/${enc(w.projectId)}/repos/${enc(root)}`, commit, strOf(r.refs.base)) : null;
  const cardHref = cards.length > 0 ? rangeHref : null;
  const candidateHref = cards.length === 0 && r.status !== "running" ? rangeHref : null; // GUARD:orb315-candidate-link
  const summary = candidateText(r.summary ?? "");
  const besideHead = r.error && summary ? summaryBesideHead(summary, outcomeText(r.outcome)) : null;
  const brainCode = r.outcome?.startsWith("brain:") ? r.outcome.slice(6) : null;
  const chips: [string, string, typeof Receipt][] = [
    ...idsOf(r.refs.receiptIds).map((x): [string, string, typeof Receipt] => ["검사 기록", x, Receipt]),
    ...idsOf(r.refs.reviewIds).map((x): [string, string, typeof Receipt] => ["리뷰", x, ScanSearch]),
    ...cards.map((x): [string, string, typeof Receipt] => ["결정 카드", x, Stamp]),
  ];
  return (
    <li className="space-y-1.5 rounded-md px-3 py-2.5">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <StateBadge k={runBadge(r, summary)} />
        {checkWhen(r) && <span className={CHECK_WHEN_CLASS} data-testid="check-when">{checkWhen(r)}</span>}
        <span className="min-w-0 flex-1 break-words text-sm font-medium" title={brainCode === "failed" ? brainCode : outcomeText(r.outcome)}>
          {outcomeText(r.outcome)}
        </span>
        <CodeHint code={brainCode === "failed" ? null : brainCode} />
        <When iso={showEnd ? r.endedAt : r.startedAt} prefix={showEnd ? "종료 " : undefined} className="text-xs" />
      </div>
      {summary && checkWhen(r) && <p className="text-xs font-medium">Orbit 검사·리뷰</p>}
      {/* 요약(무슨 일이 있었는지)과 오류(왜)가 둘 다 있으면 둘 다 - 오류만 보이면 '후보 브랜치는 남아 있어요' 같은 요약이 가려졌다(ORB-315 재확인 T073) */}
      {besideHead !== null && <p className="text-xs break-words text-pretty text-muted-foreground">{localizeDayStarts(besideHead)}</p>}
      {/* 띠가 이미 말한 예산 사유(오류 한 줄)는 되풀이하지 않는다(ORB-537-1) - 요약은 위 besideHead 줄에 남는다 */}
      {(r.error || summary) && !stripSaid && <p className="text-xs break-words text-pretty text-muted-foreground">{localizeDayStarts(r.error ? storedReasonText(r.error) : summary)}</p>}
      {r.status === "held" && !isBudgetUnset(r.outcome) && <HoldSteps code={holdCode(r.outcome, r.error)} projectId={w.projectId} />}
      {r.status === "held" && isBudgetUnset(r.outcome) && !stripSaid && <BudgetUnsetNote />}
      {!permissionAbove && <WriteDeniedNotice note={writeDeniedNote(r)} />}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
        {r.agentId && <AgentChip id={r.agentId} size={18} className="text-xs" />}
        {r.brain && <span>모델 {r.brain}</span>}
        {typeof r.refs.brainIsolationWarning === "string" && <Tone tone="warn">모델 · {r.refs.brainIsolationWarning}</Tone>}
        {typeof r.refs.reviewIsolationWarning === "string" && <Tone tone="warn">리뷰 · {r.refs.reviewIsolationWarning}</Tone>}
        <span>{r.refs.trigger === "auto" ? "하트비트가 시작" : "사람이 시작"}</span>
        {commit && (
          <span className="inline-flex items-center gap-1">
            <GitCommitHorizontal className="size-3" aria-hidden="true" /> 커밋 <IdChip id={commit} max="6rem" className="h-5" />
          </span>
        )}
        {tree && (
          <span className="inline-flex items-center gap-1">
            변경 내용 식별자 <IdChip id={tree} max="6rem" className="h-5" />
          </span>
        )}
        {chips.map(([label, x, Icon]) => (
          label === "결정 카드" && cardHref !== null ? (
            <span key={`${label}-${x}`} className="inline-flex items-center gap-1"><a href={cardHref} className="font-medium text-primary hover:underline">바뀐 내용 보고 결정하기</a><IdChip id={x} max="6rem" /></span>
          ) : (
            <span key={`${label}-${x}`} className="inline-flex items-center gap-1">
              <Icon className="size-3" aria-hidden="true" /> {label} <IdChip id={x} max="6rem" className="h-5" />
            </span>
          )
        ))}
        {candidateHref !== null && (
          <a href={candidateHref} className="font-medium text-foreground hover:underline">
            저장소에서 바뀐 내용 보기
          </a>
        )}
        <IdChip id={r.id} max="6rem" className="h-5" />
      </div>
      {showStop && r.status === "running" && r.live !== true && <p className="text-xs text-pretty text-muted-foreground">이 데몬이 돌리는 위임이 아니에요(터미널에서 시작했거나 데몬이 다시 떴어요) - 여기서는 멈출 수 없어요.</p>}
      {showStop && r.status === "running" && r.live === true && (
        <StopDelegate runId={r.id} why={stopWhy} reload={reload} />
      )}
    </li>
  );
}

function DelegateRuns({ w, v, reload, className, stopInStrip, stopWhy, budgetInStrip = false }: {
  w: WorkDetail; v: DelegateView; reload: () => void; className?: string; stopInStrip?: string; stopWhy: string | null; budgetInStrip?: boolean;
}) {
  const cards = v.startCards.filter((c) => c.status === "open" || c.status === "answered");
  const diagnosisClosed = v.startCards.find(c => c.status === "expired" && c.expiredReason?.startsWith("진단하는 동안 "));
  const waiting = v.queue.filter((x) => x.claimedAt === null);
  const active = v.runs.filter((r) => r.status === "running");
  const past = v.runs.filter((r) => r.status !== "running");
  const latestFinished = past.reduce<DelegateRun | undefined>((latest, r) =>
    !latest || (r.endedAt ?? "") > (latest.endedAt ?? "") ? r : latest, undefined);
  const older = past.filter(r => r !== latestFinished);
  const pendingPermissions = new Map<string, NonNullable<ReturnType<typeof writeDeniedNote>>>();
  for (const r of past) {
    if (!r.permissionRequestId) continue; // API에서 열린 요청과 답 접수 상태에만 준다.
    const note = writeDeniedNote(r);
    if (note?.href === `#/approvals/${enc(r.permissionRequestId)}`) pendingPermissions.set(r.id, note);
  }
  return (
    <Section className={className} title="위임 기록" bodyClassName="space-y-2">
      {diagnosisClosed && <Notice tone="info">{diagnosisClosed.expiredReason}</Notice>}
      {cards.map((c) => (
        <Notice key={c.id} tone="info" icon={<Stamp className="size-4" aria-hidden="true" />}>
          시작 카드가 결정을 기다려요 -{" "}
          <a href={`#/approvals/${enc(c.id)}`} className="font-semibold hover:underline">
            {cardTitleView(c)}
          </a>{" "}
          (적용해야 시작해요)
        </Notice>
      ))}
      {waiting.length > 0 && (
        <Notice tone="info" icon={<Bot className="size-4" aria-hidden="true" />}>
          {waiting.some((x) => x.result === ESTOP_WAIT) ? "시작 카드가 적용됐지만 모두 멈춤 중이라 시작하지 않아요. 모두 멈춤을 풀면 다음 정기 확인 때 시작해요."
            : waiting.some((x) => x.result === PREREQ_WAIT) ? "시작 카드가 적용됐지만 먼저 끝나야 할 이슈를 기다려요. 그 이슈가 끝나면 다음 정기 확인 때 시작해요."
            : "시작 카드가 적용됐어요. 다음 정기 확인 때 시작해요."}
        </Notice>
      )}
      {[...pendingPermissions].map(([runId, note]) => <WriteDeniedNotice key={runId} note={note} />)}
      {active.length > 0 && (
        <ul className="divide-y divide-border/50">
          {active.map((r) => (
            <DelegateRunRow key={r.id} r={r} w={w} reload={reload} showStop={r.id !== stopInStrip} stopWhy={stopWhy} />
          ))}
        </ul>
      )}
      {latestFinished && <ul className="divide-y divide-border/50">
        <DelegateRunRow r={latestFinished} w={w} reload={reload} permissionAbove={pendingPermissions.has(latestFinished.id)} showEnd budgetInStrip={budgetInStrip} />
      </ul>}
      <details id="work-delegate-runs">
        <summary className="min-h-6 cursor-pointer text-sm font-medium">지난 위임 기록</summary>
        <div className="space-y-2 pt-2">
          <Why why="검사 기록·리뷰·결정 카드로 결과를 확인해요. 모델의 말만으로 끝났다고 보지 않아요." />
          {older.length === 0 ? <p className="text-sm text-muted-foreground">이전 위임 실행 기록이 없어요.</p> :
            <ul className="divide-y divide-border/50">
              {older.map((r) => <DelegateRunRow key={r.id} r={r} w={w} reload={reload} permissionAbove={pendingPermissions.has(r.id)} />)}
            </ul>}
        </div>
      </details>
    </Section>
  );
}

/** 「담당에게 맡기기」 버튼을 감싼 자리 - 스스로 집지 않는 일감의 안내 줄이 여기로 초점을 옮긴다(ORB-300). */
export const DELEGATE_START_ID = "work-delegate-start";
/** 보기 전용(viewer) 이유 한 줄의 자리(ORB-537-10) - 이슈 상세 머리에 한 번 그리고, 꺼진 버튼들은 칸마다 이유를 다시 쓰지 않고 이 줄을 가리킨다(repo.tsx 방식). */
const WORK_VIEWER_WHY_ID = "work-viewer-why";
/**
 * 스스로 집기 안내(ORB-300 Z-05) - 리드가 스스로 집을 일감이면 그렇다고, 아니면 이유와 「담당에게 맡기기」 길을 한 줄로.
 * 집는다고 바로 시작하는 것은 아니다(무인 조건·카드는 따로) - 그래서 '집어요'까지만 말한다.
 */
function PickupLine({ pickup }: { pickup: WorkDetail["pickup"] }) {
  if (!pickup) return null;
  if (pickup.by !== null)
    return (
      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" data-testid="pickup-line">
        가져갈 에이전트: <AgentChip id={pickup.by} size={18} /> ·{" "}
        {pickup.after ? ( // GUARD:orb319-ui-after - 앞 일감이 있으면 '다음 틱'이라 약속하지 않는다
          <>
            앞 이슈{" "}
            <a href={`#/work/${enc(pickup.after.id)}`} className="font-medium text-primary hover:underline">
              {collapseWorkTitle(pickup.after.title)}
            </a>{" "}
            {/* 앞에 여럿이면 몇 개인지(ORB-329 덧붙임 3) - 바로 다음처럼 읽히지 않게 */}
            {pickupAheadText(pickup.after.ahead)}
          </>
        ) : (
          "다음 정기 확인 때 가져가요(이 이슈의 담당은 그대로)"
        )}
      </span>
    );
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" data-testid="pickup-line">
      에이전트가 스스로 가져가지 않아요 - {pickup.why}
      <button type="button" className="font-medium text-primary hover:underline" onClick={() => focusSection(DELEGATE_START_ID)}>
        담당에게 위임
      </button>
    </span>
  );
}

/**
 * 담당 칸(ORB-288) - 스스로 집기는 담당을 바꾸지 않고 착수 카드만 낸다. 그래서 담당이 '없음'이어도 누가 집어 무엇을 기다리는지
 * (카드 결정·적용·다음 틱 시작)를 같은 칸에 보인다. 담당 자체는 서버 값 그대로, 카드는 적용돼야 효력이 있다.
 */
function AssigneeCell({ w, picked }: { w: WorkDetail; picked: Picked | null }) {
  if (picked === null)
    return (
      <span className="flex min-w-0 flex-col gap-1">
        <AgentChip id={w.assigneeAgentId} />
        <PickupLine pickup={w.pickup} />
      </span>
    );
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
      {w.assigneeAgentId !== null ? <AgentChip id={w.assigneeAgentId} /> : <span className="text-muted-foreground">없음</span>}
      <span className="text-muted-foreground">· 가져온 에이전트:</span>
      <AgentChip id={picked.agentId} size={20} />
      <span className="text-muted-foreground">·</span>
      <a href={picked.href} className="font-medium text-primary hover:underline">
        {picked.text}
      </a>
    </span>
  );
}

function CandidateReceipt({ run, projectId }: { run: DelegateRun; projectId: string }) {
  const range = repoRangeOf(strOf(run.refs.commit), strOf(run.refs.base));
  const root = strOf(run.refs.repoRoot);
  const repo = root && range.head ? `/api/projects/${enc(projectId)}/repos/${enc(root)}` : null;
  const changes = useApi<Pick<Changes, "totals">>(repo ? rangeUrl(repo + "/changes", range) : null);
  const evidence = useApi<Provenance>(repo ? rangeUrl(repo + "/provenance", range) : null);
  const proof = !evidence.error && evidence.data?.available && evidence.data.head === range.head
    && evidence.data.base === range.base && (!strOf(run.refs.tree) || evidence.data.tree === run.refs.tree) ? evidence.data : undefined;
  const self = proof?.self;
  const matchCheck = self?.receiptId && idsOf(run.refs.receiptIds).includes(self.receiptId);
  const check = strOf(run.refs.checkState);
  const checkText = check && idsOf(run.refs.receiptIds).length > 0
    && ["PASS", "HOLD", "FAILED", "UNVERIFIED", "NOT_RUN", "STALE"].includes(check) ? STATE[check]?.text : undefined;
  const tally = matchCheck && self.counts ? /^테스트 (\d+)개 중 통과 (\d+) · 실패 (\d+) · 건너뜀 (\d+)$/.exec(self.counts) : null;
  // 같은 변경(위 proof 가 commit · base · tree 를 맞춘 것)의 더 새 검사 기록 - 위임 때 기록이 아닌 검사 기록이 지금 판정이면 같이 보인다(ORB-436 · D8-2).
  // 통과든 실패든 그대로 - 위임 때 통과였어도 뒤에 실패했으면 그것을 말한다. 기록이 없으면(null) 말하지 않는다
  const recheck = self?.receiptId && !idsOf(run.refs.receiptIds).includes(self.receiptId) ? STATE[self.state] : undefined;
  const allPassed = check === "PASS" && self?.state === "PASS" && tally && tally[1] !== "0"
    && tally[1] === tally[2] && tally[3] === "0" && tally[4] === "0";
  const ai = proof?.ai;
  const reviewCount = ai?.reviewId && idsOf(run.refs.reviewIds).includes(ai.reviewId)
    && (ai.state === "FINDINGS" || ai.state === "NO_FINDINGS") && Number.isSafeInteger(ai.total) && ai.total >= 0 ? ai.total : null;
  const files = !changes.error && repo ? changes.data?.totals?.files : undefined;
  const version = run.refs.cardVersion;
  const elapsed = Math.floor((Date.parse(run.endedAt ?? "") - Date.parse(run.startedAt)) / 1000);
  const seconds = elapsed % 60;
  const duration = Number.isFinite(elapsed) && elapsed >= 0
    ? [elapsed >= 60 ? `${Math.floor(elapsed / 60)}분` : "", seconds || elapsed < 60 ? `${seconds}초` : ""].filter(Boolean).join(" ")
    : null;
  const facts = [
    duration && <><strong>{duration}</strong> 걸렸어요</>,
    typeof files === "number" && Number.isSafeInteger(files) && files >= 0 && <>파일 {files}개 고침</>,
    checkText && (allPassed ? <span className="text-ok">✓ 검사 {tally[2]}/{tally[1]} 통과</span> : <>{matchCheck ? "" : "위임 때 "}검사 {checkText}</>),
    recheck && <span data-testid="check-recheck">위임 뒤 다시 검사 {recheck.sym} {recheck.text}</span>,
    reviewCount !== null && <>AI 리뷰 지적 {reviewCount}개 (승인 아님)</>,
    typeof version === "number" && Number.isSafeInteger(version) && version > 0 && idsOf(run.refs.cardIds).length > 0 && <>결정 카드 v{version}</>,
  ].filter(Boolean);
  return facts.length > 0 ? <ul className="work-run-receipt">{facts.map((fact, i) => <li key={i}>{fact}</li>)}</ul> : null;
}

export function WorkItemPage({ id }: { id: string }) {
  const [delegateChoice, setDelegateChoice] = useState<{ workId: string; agentId: string } | null>(null);
  // 맡기기 보류 이유(두 위임 버튼이 같이 씀, W-4)와 Grilling 접힘(사람이 여닫은 값, W-5) - 둘 다 이슈마다 따로
  const [delegateHold, setDelegateHold] = useState<{ workId: string; hold: string | null } | null>(null);
  const [chatFold, setChatFold] = useState<{ workId: string; open: boolean } | null>(null);
  const [startedDelegate, setStartedDelegate] = useState<{ workId: string; runId: string } | null>(null);
  const q = useApi<WorkDetail>(`/api/work/${enc(id)}`);
  const d = useApi<DelegateView>(`/api/work/${enc(id)}/runs`);
  const activity = useActivity();
  const permit = usePermit();
  const postedId = startedDelegate?.workId === id ? startedDelegate.runId : null;
  const postedRun = postedId === null ? undefined : d.data?.runs.find(r => r.id === postedId);
  const postedEnded = postedId !== null && ((postedRun !== undefined && postedRun.status !== "running")
    || activity.runs.some(r => r.id === postedId && r.status !== "running"));
  // 한 번 종료가 확인되면 활동 목록에서 빠진 뒤에도 POST의 실행 중 표시를 되살리지 않아요.
  if (postedEnded) setStartedDelegate(null);
  if (q.error) return <>{!errorView(q.error).notFound && <StatusStrip tone="warn" label="확인 못 함" action={<Button onClick={q.reload}>다시 읽기</Button>}>이슈 상태를 읽지 못했어요.</StatusStrip>}<ErrorState error={q.error} onRetry={q.reload} back={{ text: "이슈 목록으로", href: "#/work" }} /></>;
  if (!q.data) return <><StatusStrip tone="muted" label="읽는 중">이슈 상태를 가져오고 있어요.</StatusStrip><PageSkeleton /></>;
  const w = q.data;
  const pickedDelegate = delegateChoice?.workId === w.id ? delegateChoice.agentId : "";
  const pickDelegate = (agentId: string) => setDelegateChoice({ workId: w.id, agentId });
  const lastHold = delegateHold?.workId === w.id ? delegateHold.hold : null;
  const holdDelegate = (hold: string | null) => setDelegateHold({ workId: w.id, hold });
  const onStarted = (runId: string) => setStartedDelegate({ workId: w.id, runId });
  const chatOpen = chatFold?.workId === w.id ? chatFold.open : false;
  const next = workNextOf(w);
  const closeIncident = w.kind === "incident" && w.status === "todo";
  const statusWhy = permit.why("decide", w.projectId);
  // 보기 전용이면 같은 이유를 칸마다 쓰지 않고 머리에 한 번(ORB-537-10) - 다른 사람의 서로 다른 이유는 칸마다 그대로
  const viewer = statusWhy === WHY_VIEWER;
  const viewerWhyId = viewer ? WORK_VIEWER_WHY_ID : undefined;
  const refresh = () => { q.reload(); d.reload(); bumpChange(); };
  const runs = d.data?.runs;
  const latest = runs?.[0];
  const activeRun = w.checkoutRunId === null ? undefined : runs?.find((r) => r.id === w.checkoutRunId);
  const live = !activeRun || activeRun.status === "running"
    ? activity.runs.find(run => isWorkActivity(w, run) && !(postedEnded && run.id === postedId)) : undefined;
  const diagnosing = live?.stage === "diagnosis" || (!d.error && typeof d.data?.diagnosisRunId === "string" && d.data.diagnosisRunId === w.checkoutRunId);
  // POST가 확인한 실행은 활동이나 위임 기록의 다음 조회를 기다리지 않고 보여요.
  const pendingRunId = postedId !== null && !postedEnded && !d.error && !live ? postedId : null;
  const blockedBy = w.status === "blocked" ? w.blockedBy : null;
  const blockingRunId = blockedBy?.kind === "run" ? blockedBy.runId : null;
  // 원인으로 쓰는 실행은 실제로 보류·실패로 끝난 것만(리뷰 W-3·RV7) - 막힘 사건이 가리켜도 성공 실행은 원인이 아니다
  const blockingRun = blockingRunId === null ? undefined : runs?.find((r) => r.id === blockingRunId && (r.status === "held" || r.status === "failed"));
  const recentFailure = w.status === "blocked"
    ? runs?.find((r) => r.status === "held" || r.status === "failed")
    : latest?.status === "held" || latest?.status === "failed" ? latest : undefined;
  const cause = blockingRun ?? recentFailure;
  const code = !cause ? null : cause.outcome?.startsWith("brain:") ? cause.outcome.slice(6) : holdCode(cause.outcome ?? null, cause.error);
  const candidate = !d.error && latest?.status === "succeeded" && latest.outcome === "candidate"
    && (w.status === "in_review" || w.status === "done") ? latest : undefined;
  const candidateRoot = candidate && strOf(candidate.refs.repoRoot);
  const range = candidate && candidateRoot
    ? candidateCardHref(`#/projects/${enc(w.projectId)}/repos/${enc(candidateRoot)}`, strOf(candidate.refs.commit), strOf(candidate.refs.base)) : null;
  const step = blockingRun ? nextSteps(code, w.projectId)[0] : undefined;
  const candidatePending = w.status === "in_review" && !d.data && d.loading && !d.error;
  const unknown = !WORK[w.status] || (!d.data && !candidatePending) || !!d.error;
  const label = unknown ? "확인 못 함" : WORK[w.status]!.text;
  // 이유 글 뒤에 마침표를 붙여 쓴다 - 이유가 문장(마침표로 끝남)이면 마침표가 겹치지 않게 끝의 것을 뗀다
  const reason = (cause?.outcome ? outcomeText(cause.outcome) : cause?.error ? plainText(cause.error) : "이유를 확인하지 못했어요").replace(/[.\s]+$/, "");
  const restore = <ActionButton size="sm" disabled={statusWhy !== null} disabledReason={viewer ? null : statusWhy} aria-describedby={viewerWhyId} onAct={() => post(`/api/work/${enc(w.id)}/transition`, { status: "todo" })} ok="할 일로 되돌렸어요" after={refresh}>할 일로 되돌리기</ActionButton>;
  const picked = d.data ? pickedBy(d.data.startCards, d.data.queue) : null;
  const interrupted = !unknown && w.status === "todo" && picked === null && latest?.status === "failed" && latest.outcome === "orphaned" ? latest : undefined;
  const finished = candidate ?? interrupted;
  const finishedActivity: ActivityRun | undefined = finished && {
    id: finished.id, kind: finished.kind ?? "delegate", status: finished.status, stage: "done",
    agent: null, project: { id: w.projectId, name: w.projectName }, issue: null,
    startedAt: finished.startedAt, stageStartedAt: finished.endedAt, endedAt: finished.endedAt,
    lastProgressAt: null, waitingForHuman: candidate !== undefined && w.status === "in_review",
    activities: activity.runs.find(run => run.id === finished.id && run.status === finished.status && run.endedAt === finished.endedAt
      && run.issue?.id === w.id && run.project?.id === w.projectId)?.activities ?? [],
  };
  const streamRun = live ?? finishedActivity;
  // 단계 줄의 검사 · 리뷰는 그 run 기록의 결과대로(ORB-483) - 기록이 없으면 확인 전 모양
  const streamResult = live ? (activeRun?.id === live.id ? delegateResultOf(activeRun) : undefined) : finished && delegateResultOf(finished);
  const showTopDelegate = !unknown && w.status === "todo" && picked === null && !interrupted;
  const pastHold = cause?.status === "held" ? cause : undefined;
  const budgetHold = showTopDelegate && isBudgetUnset(lastHold ?? pastHold?.outcome);
  const watchHref = showTopDelegate && !budgetHold ? watchHoldHref(lastHold ?? pastHold?.error, w.projectId) : null;
  const blockedText = blockingRun ? `막혔어요. ${reason}. ${step ? "원인을 푼 뒤 할 일로 되돌리고 다시 위임해요." : "할 일로 되돌린 뒤 다시 위임해요."}`
    : blockedBy?.kind === "manual" ? "막힌 까닭이 기록되지 않았어요. 할 일로 되돌린 뒤 다시 위임해요."
    : cause ? `막힌 까닭을 확인하지 못했어요. 최근 위임 기록 - ${reason}.`
    : "막혔어요. 이유를 확인하지 못했어요. 할 일로 되돌린 뒤 다시 위임해요.";
  const statusText = unknown ? "지금 상태를 확인하지 못했어요. 다시 읽어 주세요."
    : w.status === "blocked" ? blockedText
    : w.status === "in_review" && range ? "에이전트가 일을 끝냈어요. 바뀐 내용을 보고 정해 주세요."
    : candidatePending ? "검토 중이에요. 바뀐 내용의 범위를 읽고 있어요."
    : w.status === "in_progress" ? delegateStage(activeRun) + " 진행 신호를 확인하지 못했어요."
    : w.status === "done" ? "끝났어요."
    : w.status === "cancelled" ? "취소한 이슈예요."
    : picked ? picked.text
    : budgetHold ? `${pastHold ? "지난 " : ""}위임이 보류됐어요 - 예산이 정해지지 않아 막혔어요.`
    : watchHref ? "위임이 보류됐어요 - 감시 branch에서 커밋을 찾지 못했어요."
    : w.status === "todo" ? cause ? `지난 위임이 ${cause.status === "held" ? "보류됐어요" : "실패했어요"} - ${reason}.`
      // 모델 실행 중에 사람이 멈춰 할 일로 돌아온 이슈(ORB-537-7) - 아무도 시작하지 않은 것이 아니다. 막힘·실패가 아니라 코드 표지는 없다
      : latest?.status === "cancelled" ? "지난 위임을 사람이 멈췄어요 - 다시 하려면 「담당에게 위임」을 눌러 주세요."
      : "아직 아무도 시작하지 않았어요."
    : w.status === "in_review" ? "검토 중이에요. 바뀐 내용의 범위를 확인하지 못했어요 - 위임 기록에서 확인해 주세요."
    : "아직 할 일로 옮기지 않았어요.";
  const todoCause = w.status === "todo" && !picked && cause !== undefined;
  const showCode = !unknown && (todoCause || blockingRun !== undefined);
  const openDelegateRuns = () => focusSection("work-delegate-runs");
  const statusAction = unknown ? <Button size="sm" onClick={refresh}>다시 읽기</Button>
    : w.status === "blocked" ? step ? <Button asChild size="sm"><a href={step.href}>{step.text}</a></Button> : next.includes("todo") ? restore : <Button size="sm" onClick={openDelegateRuns}>위임 기록 보기</Button>
    : w.status === "in_review" && range ? <Button asChild size="sm"><a href={range}>바뀐 내용 보고 정하기</a></Button>
    : w.status === "done" && range ? <Button asChild size="sm"><a href={range}>결과 보기</a></Button>
    : picked ? <Button asChild size="sm"><a href={picked.href}>기다리는 결정 보기</a></Button>
    : w.status === "todo" ? <DelegateBox w={w} compact pickedAgent={pickedDelegate} onPickAgent={pickDelegate} onDone={refresh} lastHold={lastHold} onHold={holdDelegate} diagnosing={diagnosing} onStarted={onStarted} />
    : w.status === "in_review" ? <Button size="sm" onClick={openDelegateRuns}>위임 기록 보기</Button>
    : w.checkoutRunId ? <Button asChild size="sm"><a href={`#/runs?run=${enc(w.checkoutRunId)}`}>실행 보기</a></Button> : undefined;
  return (
    <div className="space-y-7">
      <PageHeader crumbs={[{ label: "이슈", href: "#/work" }, { label: w.projectName, href: `#/work?project=${enc(w.projectId)}` }]} title={<span className="[overflow-wrap:anywhere]" title={w.title}>{w.externalRef?.startsWith("observe:") ? collapseWorkTitle(w.title) : w.title}</span>}
        meta={<><PriorityChip p={w.priority} /><span>{PRIORITY[w.priority]?.text}</span><span>· {WORK_KIND[w.kind] ?? w.kind}</span>{viewer && <Why id={WORK_VIEWER_WHY_ID} why={WHY_VIEWER} className="basis-full" />}</>} />
      {live ? <LiveStrip run={live} connected={activity.connected} record={runs?.find(r => r.id === live.id) ?? null} live={!d.error && (activeRun?.status === "running" ? activeRun.live === true : live.id === postedId)} reload={refresh} viewerWhyId={viewerWhyId} />
      : pendingRunId !== null ? <StatusStrip state="running" table={SHARED_STATUS} icon={SHARED_STATUS.running.sym}
        action={<StopDelegate runId={pendingRunId} why={postedRun?.live === false ? "이 실행은 여기서는 멈출 수 없어요." : statusWhy} reload={refresh}
          onCancelled={() => setStartedDelegate(current => current?.runId === pendingRunId ? null : current)} />}>
        위임을 시작했어요.
      </StatusStrip>
      : interrupted && finishedActivity ? <LiveStrip run={finishedActivity} connected={activity.connected} outcome={interrupted.outcome} record={runs?.find(r => r.id === finishedActivity.id) ?? null} onReassign={() => focusSection(DELEGATE_START_ID)} viewerWhyId={viewerWhyId} />
      : <div className={candidate ? "work-result" : undefined}>
      <StatusStrip className={candidate ? "work-result-strip" : undefined} tone={candidatePending ? "muted" : unknown ? "warn" : WORK[w.status]!.tone}
        label={label} state={unknown || candidatePending ? undefined : w.status} table={WORK} icon={candidatePending ? undefined : unknown ? "?" : WORK[w.status]!.sym}
        code={showCode && code !== "failed" ? code : null} action={statusAction}>
        {w.status === "in_review" && range ? <><strong>에이전트가 일을 끝냈어요.</strong> 바뀐 내용을 보고 정해 주세요.</>  : <span title={showCode && code === "failed" ? code : undefined}>{statusText}</span>}
        {budgetHold && <a href="#/budget" className="ml-2 inline-flex min-h-6 items-center text-xs font-medium underline">지금 정하기</a>}
        {watchHref && <a href={watchHref} className="ml-2 inline-flex min-h-6 items-center text-xs font-medium underline">{WATCH_HOLD_LINK}</a>}
        {!unknown && w.status === "blocked" && (step || next.includes("todo")) && <button type="button" className="ml-2 min-h-6 text-xs text-primary underline" onClick={openDelegateRuns}>위임 기록 보기</button>}
      </StatusStrip>
      {candidate && <CandidateReceipt run={candidate} projectId={w.projectId} />}
      </div>}
      <WaitingNote w={w} />
      <div className="work-detail-columns">
        <div className="min-w-0 space-y-7">
          {streamRun && <ActivityStream run={streamRun} connected={activity.connected} outcome={finished?.outcome} result={streamResult} />}
          <Section title="내용">{w.body ? <Markdown text={localizeTimes(w.body)} /> : <p className="text-sm text-muted-foreground">설명 없음</p>}</Section>
          <SubIssues w={w} />
          {w.externalRef?.startsWith("observe:") && <ObservationNote workId={w.id} projectId={w.projectId} viewerWhyId={viewerWhyId} />}
          {w.source !== "local" ? <TrackerNote workId={w.id} /> : <TrackerExports workId={w.id} />}
          {d.error ? <ErrorState error={d.error} onRetry={d.reload} /> : d.data ? <DelegateRuns w={w} v={d.data} reload={d.reload} stopInStrip={live?.id ?? pendingRunId ?? undefined} stopWhy={statusWhy} budgetInStrip={budgetHold} /> : <ListSkeleton rows={3} />}
          <MadeByChat workId={w.id} />
          {/* 진행 중인 정리 대화가 있거나 예산 화면에서 돌아왔으면 열어 둔다(ExistingWorkChat 의 onActive) - 사람이 여닫으면 그 값을 따른다(리뷰 W-5) */}
          <details open={chatOpen} onToggle={(e) => { const open = e.currentTarget.open; setChatFold((c) => (c?.workId === w.id && c.open === open ? c : { workId: w.id, open })); }} className="rounded-lg border border-border p-3"><summary className="cursor-pointer text-sm font-medium">질문으로 이슈 다듬기</summary><div className="mt-3"><ExistingWorkChat titled={false} key={w.id} work={w} viewerWhyId={viewerWhyId} onSaved={q.reload} onActive={() => setChatFold((c) => (c?.workId === w.id ? c : { workId: w.id, open: true }))} /></div></details>
          <DeployPanel projectId={w.projectId} history={false} actionVariant="outline" />
          <Section title="상태 바꾸기" description="진행 중으로는 담당 에이전트만 옮길 수 있어요.">
            {w.status === "in_progress" ? <p className="text-sm text-muted-foreground">진행 중에는 이곳에서 상태를 바꿀 수 없어요.</p> : <div className="flex flex-wrap gap-2">
              {closeIncident && <p className="basis-full text-xs text-muted-foreground">사람이 끝으로 옮겨도 같은 장애가 다시 나면 같은 이슈가 다시 열려요.</p>}
              {!viewer && <Why why={statusWhy} />}
              {next.map((to) => <ActionButton key={to} variant="outline" disabled={statusWhy !== null} aria-describedby={viewerWhyId} onAct={() => post(`/api/work/${enc(w.id)}/transition`, { status: to })} ok={`${WORK[to]?.text}${ro(WORK[to]?.text ?? "")} 옮겼어요`} after={refresh}><WorkIcon status={to} className="text-current" />{WORK[to]?.text}{ro(WORK[to]?.text ?? "")}</ActionButton>)}
            </div>}
          </Section>
        </div>
        <aside className="min-w-0 space-y-7">
          <DelegateBox w={w} showAction={!showTopDelegate && pendingRunId === null} pickedAgent={pickedDelegate} onPickAgent={pickDelegate} onDone={refresh} lastHold={showTopDelegate ? null : lastHold} onHold={holdDelegate} diagnosing={diagnosing} onStarted={onStarted} />
          <WorkLinks key={w.id} w={w} onSaved={refresh} />
          <Section title="속성"><KV className="[&_dd]:break-keep [&_dd]:[overflow-wrap:anywhere]" rows={[
            ["프로젝트", <a href={`#/projects/${enc(w.projectId)}`} className="hover:underline">{w.projectName}</a>],
            ["담당", <AssigneeCell w={w} picked={d.data ? pickedBy(d.data.startCards, d.data.queue) : null} />],
            ["지금 맡아 돌리는 실행", w.checkoutRunId ? <IdChip id={w.checkoutRunId} /> : "없음"],
            ["출처", <OriginCell w={w} />],
            ["만든 이", <span className="flex flex-wrap gap-2">{w.createdBy.startsWith("person:") || w.createdBy.startsWith("agent:") ? <Actor actor={w.createdBy} /> : otherActorName(w.createdBy)}<When iso={w.createdAt} /></span>],
            w.slaResolveBy ? ["해결 기한", <Deadline iso={w.slaResolveBy} />] : null,
            w.goalId ? ["목표", <span className="flex flex-wrap gap-2"><a href="#/goals" className="hover:underline">목표 목록 보기</a><IdChip id={w.goalId} /></span>] : null,
            ["버전", <span className="tnum">v{w.version}</span>],
            ["이슈 id", <IdChip id={w.id} />],
          ]} /></Section>
        </aside>
      </div>
    </div>
  );
}

import { DeployPanel } from "@/components/deploy";

/** 이 일감을 만든 대화(ORB-198) - 읽기 전용. 대화에서 맡긴 일감에만 보인다. */
function MadeByChat({ workId }: { workId: string }) {
  const estop = usePermit().estop; // 모두 멈춤 맥락(ORB-324)
  const q = useApi<{ sessions: unknown[] }>(`/api/clarify?purpose=work&workItemId=${enc(workId)}`);
  const s = (q.data?.sessions ?? []).map(readSession).find((x) => x !== null && !x.refinement) ?? null;
  if (s === null) return null;
  return (
    <details className="rounded-lg bg-muted/40 px-4 py-3" data-testid="made-by-chat">
      <summary className="cursor-pointer text-sm font-medium">이 이슈를 만든 대화</summary>
      <div className="mt-2 space-y-2">
        {s.agentId && (
          <a href={`#/agents/${enc(s.agentId)}`} className="text-xs text-primary hover:underline">
            그 에이전트 보기
          </a>
        )}
        <ClarifyChat session={s} readOnly estop={estop} onSend={async () => {}} />
      </div>
    </details>
  );
}
import { ClarifyChat } from "@/components/clarify-chat";
import { readSession } from "@/lib/clarify";

/** 출처 칸 - 관측 지문 원문은 '자세히' 안으로(ORB-302 1). */
function OriginCell({ w }: { w: WorkDetail }) {
  const o = workOriginView(w);
  if (o.raw === null) return <span>{o.text}</span>;
  return (
    <span className="min-w-0">
      {o.text}
      <details className="mt-1 text-xs text-muted-foreground">
        <summary className="cursor-pointer">자세히</summary>
        <code className="font-mono break-all">{o.raw}</code>
      </details>
    </span>
  );
}

/** 기한 한 꼴(ORB-271) - 이 PC 시각 + 지남/남음, 지났으면 경고 색 · 마우스 올리면 정확한 시각. 홈 알림 본문과 같은 꼴. */
function Deadline({ iso }: { iso: string }) {
  const now = useNow();
  const d = deadlineText(iso, Math.max(now, Date.now()));
  return (
    <span title={absTime(iso)} className={d.past ? "font-medium text-bad" : undefined}>
      {d.past && <span aria-hidden="true">■ </span>}
      {d.text}
    </span>
  );
}

// ── 저장소 · 먼저 끝나야 할 이슈 · 약속 메모 · 하위 이슈(#469~#473). 판정은 서버가 한다(위임 보류 · 고리 거절). ──

/** 기다림 표지(#471) - 앞 이슈 중 끝나지 않은 것(취소 포함). 끝나야 위임할 수 있어요. 앞 이슈를 모르면 모른다고 말한다. */
function WaitingNote({ w }: { w: WorkDetail }) {
  if (w.status === "done" || w.status === "cancelled") return null;
  const waiting = waitingOf(w);
  if (waiting === null) return <Notice tone="warn">❗ 먼저 끝나야 할 이슈를 확인하지 못했어요. 다시 읽어 주세요.</Notice>;
  if (waiting.length === 0) return null;
  return (
    <Notice tone="warn">
      <span data-testid="waiting-note">
        ❗ 먼저:{" "}
        {waiting.map((x, i) => (
          <span key={x.id}>
            {i > 0 && ", "}
            <a href={`#/work/${enc(x.id)}`}>{collapseWorkTitle(x.title)}</a> ({WORK[x.status]?.text ?? "상태 확인 못 함"})
          </span>
        ))}
        {" "}- {waiting.length > 1 ? "이 이슈들이" : "이 이슈가"} 끝나야 위임할 수 있어요.
        {waiting.some((x) => x.status === "cancelled") && " 취소한 이슈는 끝난 것으로 보지 않아요."}
      </span>
    </Notice>
  );
}

/**
 * 저장소 · 먼저 끝나야 할 이슈 · 약속 메모(#469 · #471 · #473) - 한 번에 저장한다(version 확인, 고친 칸만 보낸다).
 * 저장소는 둘 이상일 때만 고른다 - 하나면 이름만(옛 이슈는 지금처럼 그 저장소로 위임). 다른 프로젝트 · 고리는 서버가 거절한다.
 */
function WorkLinks({ w, onSaved }: { w: WorkDetail; onSaved: () => void }) {
  const dir = useDir();
  const why = usePermit().why("decide", w.projectId);
  const viewer = why === WHY_VIEWER; // ORB-537-10 - 이유는 머리 한 줄
  const project = dir.projectOf(w.projectId);
  const repos = project?.repos ?? [];
  const pool = useApi<{ items: WorkItem[] }>(`/api/work?projectId=${enc(w.projectId)}`);
  const base = workLinksOf(w);
  // 손댄 것만 쥔다(#469 리뷰) - 손대지 않은 칸은 다시 읽은 서버 값을 따르고, 앞 이슈는 더하고 뺀 것만 얹어 그 사이 남이 더한 것을 지우지 않는다. 저장하면 비운다
  const [edit, setEdit] = useState<LinksEdit>(NO_LINKS_EDIT);
  const draft = linksView(base, edit);
  const patch = workLinksPatch(base, edit);
  const items = pool.data?.items ?? [];
  const byId = new Map(items.map((x) => [x.id, x]));
  // 취소한 이슈는 고르지 않는다 - 끝난 것으로 보지 않아 영영 기다린다. 끝난 이슈는 고를 수 있다(그 변경이 지시문에 들어간다)
  const choices = items.filter((x) => x.id !== w.id && x.status !== "cancelled" && !draft.dependsOn.includes(x.id));
  const full = draft.dependsOn.length >= 20;
  const off = why !== null;
  return (
    <Section title="저장소와 순서" description="먼저 끝나야 할 이슈가 끝나야 위임해요. 약속 메모는 뒤 이슈의 위임 지시문에 들어가요.">
      <div className="space-y-4">
        {repos.length >= 2 ? (
          <Field label="저장소" htmlFor="work-repo" help={draft.repoRoot === null ? "저장소가 여럿이라 골라야 위임할 수 있어요." : undefined}>
            <NativeSelect {...fieldAria("work-repo", { help: draft.repoRoot === null })} value={draft.repoRoot ?? ""} disabled={off} className="w-full" onChange={(e) => setEdit({ ...edit, repoRoot: e.target.value === "" ? null : e.target.value })}>
              <NativeSelectOption value="">고르지 않음</NativeSelectOption>
              {draft.repoRoot !== null && repoNameOf(repos, draft.repoRoot) === null && <NativeSelectOption value={draft.repoRoot}>붙어 있지 않은 저장소</NativeSelectOption>}
              {repos.map((r) => <NativeSelectOption key={r.rootCommit} value={r.rootCommit}>{r.name}</NativeSelectOption>)}
            </NativeSelect>
          </Field>
        ) : (
          <p className="text-sm" data-testid="work-repo-name">
            <span className="text-muted-foreground">저장소 · </span>
            {repos.length === 1 ? repos[0]!.name : !dir.ready ? "읽는 중…" : "없음"}
          </p>
        )}
        <Field label="먼저 끝나야 할 이슈" htmlFor="work-deps" help="취소한 이슈는 끝난 것으로 보지 않아요.">
          {draft.dependsOn.length > 0 && (
            <ul className="space-y-1">
              {draft.dependsOn.map((id) => {
                const x = byId.get(id);
                const name = x ? collapseWorkTitle(x.title) : (pool.error ? "이슈를 읽지 못했어요" : pool.data ? "찾지 못한 이슈" : "읽는 중…");
                return (
                  <li key={id} className="flex min-w-0 items-center gap-2 text-sm">
                    <a href={`#/work/${enc(id)}`} className="min-w-0 flex-1 truncate hover:underline" title={name}>{name}</a>
                    {x && <StateBadge k={x.status} table={WORK} />}
                    <Button type="button" variant="ghost" size="sm" disabled={off} onClick={() => setEdit(removeDep(edit, id, base))}><span className="sr-only">{name} </span>빼기</Button>
                  </li>
                );
              })}
            </ul>
          )}
          <NativeSelect {...fieldAria("work-deps", { help: true })} value="" disabled={off || full || choices.length === 0} className="w-full" onChange={(e) => { const id = e.target.value; if (id !== "") setEdit(addDep(edit, id, base)); }}>
            <NativeSelectOption value="">{pool.error ? "이슈 목록을 읽지 못했어요" : !pool.data ? "읽는 중…" : full ? "20개까지 고를 수 있어요" : choices.length === 0 ? "고를 이슈가 없어요" : "이슈 더하기"}</NativeSelectOption>
            {choices.map((x) => <NativeSelectOption key={x.id} value={x.id}>{collapseWorkTitle(x.title)}</NativeSelectOption>)}
          </NativeSelect>
        </Field>
        <Field label="약속 메모" htmlFor="work-promise" help="이 이슈가 끝나면 뒤 이슈에 넘길 말이에요. 바꾼 API와 지킬 약속을 적어요.">
          <Textarea {...fieldAria("work-promise", { help: true })} value={draft.promiseNote} maxLength={2000} rows={3} disabled={off} onChange={(e) => setEdit({ ...edit, promiseNote: e.target.value })} />
        </Field>
        <ActionButton size="sm" variant="outline" className="w-full" busyLabel="저장 중…" disabled={off || patch === null} disabledReason={viewer ? null : why ?? (patch === null ? "바꾼 것이 없어요" : null)}
          aria-describedby={viewer ? WORK_VIEWER_WHY_ID : undefined}
          onAct={() => api<WorkItem>("PATCH", `/api/work/${enc(w.id)}`, { version: w.version, ...patch })} ok="저장했어요" after={() => { setEdit(NO_LINKS_EDIT); onSaved(); }}>
          저장
        </ActionButton>
      </div>
    </Section>
  );
}

const NO_SUB = { title: "", repoRoot: "", dependsOn: "" };
const childIssuesPath = (id: string) => `/api/work?parentId=${enc(id)}`;
const EXTERNAL_PROGRESS_TIMEOUT_MS = 15_000;

type ExternalProgressResult = { state: "pending" | "failed" } | { state: "ok"; ref: ProgressRef };
type ExternalProgressRow = { state: "reading" } | { state: "failed"; id: string };
type ExternalProgressRead = {
  refs?: ReadonlyMap<string, ProgressRef>;
  rows?: ReadonlyMap<string, ExternalProgressRow>;
  retry: () => void;
};

function useExternalProgress(items: WorkItem[] | undefined, w: WorkDetail, enabled: boolean): ExternalProgressRead {
  const { id, projectId } = w;
  const ids = useMemo(() => items && enabled ? externalProgressIds(items)?.sort() ?? null : undefined, [items, enabled]);
  const [read, setRead] = useState<{ key: string; results: ReadonlyMap<string, ExternalProgressResult> }>();
  const [nonce, setNonce] = useState(0);
  const onItems = useRef<((items: WorkItem[]) => void) | null>(null);
  const key = ids?.length ? JSON.stringify([ids, id, projectId, nonce]) : null;

  useEffect(() => {
    if (key === null) {
      setRead(undefined);
      return;
    }
    const [deps, , projectId]: [string[], string, string, number] = JSON.parse(key);
    const results = new Map<string, ExternalProgressResult>(deps.map((dep) => [dep, { state: "pending" }]));
    const publish = () => setRead({ key, results: new Map(results) });
    const readRef = async (dep: string, signal: AbortSignal) => {
      const item = await get<WorkDetail | null>(`/api/work/${enc(dep)}`, signal);
      if (item?.id !== dep || item.projectId !== projectId || typeof item.title !== "string" || typeof item.status !== "string" || !Object.hasOwn(WORK, item.status)) return null;
      if (item.dependsOn !== undefined && (!Array.isArray(item.dependsOn) || item.dependsOn.some((d) => typeof d !== "string"))) return null;
      return item;
    };
    let lastItems: WorkItem[] | undefined;
    let active: { abort: AbortController; timer: ReturnType<typeof setTimeout> } | undefined;
    let queued = false;
    const start = () => {
      const abort = new AbortController();
      const { signal } = abort;
      // 다시 읽을 때도 지난 결과를 보이고, 이번에 응답을 기다리는 ID만 따로 기억한다.
      const pending = new Set(deps);
      const end = () => {
        clearTimeout(timer);
        active = undefined;
        if (queued) {
          queued = false;
          start();
        }
      };
      const timer = setTimeout(() => {
        for (const dep of deps) {
          if (pending.has(dep)) results.set(dep, { state: "failed" });
        }
        abort.abort();
        publish();
        end();
      }, EXTERNAL_PROGRESS_TIMEOUT_MS);
      const finish = (dep: string, ref: ProgressRef | null) => {
        if (signal.aborted) return;
        pending.delete(dep);
        results.set(dep, ref ? { state: "ok", ref } : { state: "failed" });
        publish();
        if (pending.size === 0) end();
      };
      active = { abort, timer };
      for (const dep of deps) void readRef(dep, signal).then((ref) => finish(dep, ref), () => finish(dep, null));
    };

    onItems.current = (items) => {
      // 첫 목록은 이 키의 첫 조회가 이미 읽고 있다.
      if (lastItems === undefined) {
        lastItems = items;
        return;
      }
      // 뒤에 하위 목록 요청이 남아 있어도 새 목록을 받았으면 다시 읽는다.
      if (items === lastItems) return;
      lastItems = items;
      if (active) queued = true;
      else start();
    };
    publish();
    start();
    return () => {
      onItems.current = null;
      if (active) {
        clearTimeout(active.timer);
        active.abort.abort();
      }
    };
  }, [key]);
  useEffect(() => {
    if (items) onItems.current?.(items);
  }, [key, items]);

  const retry = () => setNonce((value) => value + 1);
  // 상한을 넘기면 조회를 건너뛰고 진행 표가 읽지 못한 앞 이슈를 표시한다.
  if (!items || !ids?.length) return { retry };
  const results = read?.key === key ? read.results : undefined;
  const refs = new Map<string, ProgressRef>();
  for (const [dep, result] of results ?? []) if (result.state === "ok") refs.set(dep, result.ref);

  const requested = new Set(ids);
  const rows = new Map<string, ExternalProgressRow>();
  for (const item of items) {
    if (item.status === "done" || !Array.isArray(item.dependsOn)) continue;
    if (item.dependsOn.some((dep) => requested.has(dep) && (results?.get(dep)?.state ?? "pending") === "pending")) {
      rows.set(item.id, { state: "reading" });
    } else {
      const failed = item.dependsOn.find((dep) => results?.get(dep)?.state === "failed");
      if (failed !== undefined) rows.set(item.id, { state: "failed", id: failed });
    }
  }
  return { refs, rows, retry };
}

function ProgressBadge({ state }: { state: keyof typeof PROGRESS_STATUS | "reading" }) {
  if (state === "reading") return <Tone tone="muted">읽는 중</Tone>;
  const { symbol, label, tone } = PROGRESS_STATUS[state];
  return <Tone tone={tone}><span aria-hidden="true">{symbol}</span> {label}</Tone>;
}

const PROGRESS_LINK = "inline-flex min-h-6 min-w-6 max-w-full items-center font-medium underline underline-offset-2 [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-ring";

function ProgressTable({ table, onReload, externalRows, hasExternalRefs = false }: {
  table: RepoProgressTable;
  onReload: () => void;
  externalRows?: ExternalProgressRead["rows"];
  hasExternalRefs?: boolean;
}) {
  return (
    <section aria-labelledby="repo-progress-title" className="mb-4 min-w-0 space-y-2">
      <h3 id="repo-progress-title" className="text-sm font-semibold">저장소별 진행</h3>
      {table.truncated && <Notice tone="warn">하위 이슈가 500개 이상이라 전체 진행을 확인하지 못했어요. 아래에서 필요한 이슈를 열어 주세요.</Notice>}
      <ul className="divide-y divide-border/60 rounded-lg border border-border/60">
        {table.groups.map((group) => (
          <li key={group.key} className="min-w-0 space-y-2 px-3 py-2 text-sm">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h4 className="min-w-0 font-medium [overflow-wrap:anywhere]">{group.number} {group.name}</h4>
              <ProgressBadge state={group.rows.some((row) => externalRows?.get(row.id)?.state === "reading") ? "reading" : group.state} />
            </div>
            <ul className="space-y-2 border-l border-border/60 pl-2">
              {group.rows.map((row) => {
                const external = externalRows?.get(row.id);
                const reading = external?.state === "reading";
                const unreadId = external?.state === "failed" ? external.id : row.unreadId;
                const href = `#/work/${enc(row.id)}`;
                const waitingTitle = row.waitingOn && waitTitle(row.waitingOn.title, row.waitingOn.remaining);
                return (
                  <li key={row.id} className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <a href={href} className={PROGRESS_LINK}>{row.number} {collapseWorkTitle(row.title)}</a>
                      {row.state === "waiting" && row.waitingOn ? (
                        <Tone tone={PROGRESS_STATUS.waiting.tone} className="h-auto min-w-0 max-w-full shrink whitespace-normal">
                          <span aria-hidden="true">{PROGRESS_STATUS.waiting.symbol}</span>
                          <a href={'#/work/' + enc(row.waitingOn.id)} className={PROGRESS_LINK}>먼저: {waitingTitle}</a>
                        </Tone>
                      ) : <ProgressBadge state={reading && row.state === "unknown" ? "reading" : row.state} />}
                      {row.workStatus && row.workStatus !== PROGRESS_STATUS[row.state].label && <span className="text-xs text-muted-foreground">{row.workStatus}</span>}
                    </div>
                    {row.state !== "waiting" && row.waitingOn && <p className="text-xs text-muted-foreground">먼저: <a href={`#/work/${enc(row.waitingOn.id)}`} className={PROGRESS_LINK}>{waitingTitle}</a></p>}
                    {!reading && row.state === "unknown" && (unreadId
                      ? <p className="text-xs text-muted-foreground">앞 이슈를 확인하지 못했어요 - <a href={`#/work/${enc(unreadId)}`} className={PROGRESS_LINK}>앞 이슈를 열어 상태를 확인해 주세요</a></p>
                      : <p className="text-xs text-muted-foreground">이슈 상태나 앞 관계를 확인하지 못했어요 - <a href={href} className={PROGRESS_LINK}>이슈를 열어 확인해 주세요</a></p>)}
                    {row.predecessorsUnknown && (reading
                      ? <p className="text-xs text-muted-foreground">앞 이슈를 읽는 중이에요.</p>
                      : <p className="text-xs text-muted-foreground">앞 이슈는 확인하지 못했어요{unreadId && <> - <a href={`#/work/${enc(unreadId)}`} className={PROGRESS_LINK}>앞 이슈 열기</a></>}</p>)}
                    {row.state === "blocked" && !row.workStatus && <p className="text-xs text-muted-foreground"><a href={href} className={PROGRESS_LINK}>이슈를 열어 막힌 이유를 확인해 주세요</a></p>}
                    {row.needsRepo && <p className="text-xs text-muted-foreground"><a href={href} className={PROGRESS_LINK}>저장소를 골라 주세요</a> - 고르기 전에는 위임할 수 없어요</p>}
                  </li>
                );
              })}
            </ul>
          </li>
        ))}
      </ul>
      {(hasExternalRefs || table.groups.some((group) => group.state === "unknown" || group.rows.some((row) => row.state === "unknown" || row.predecessorsUnknown))) &&
        <Button type="button" size="xs" variant="outline" onClick={onReload}>진행 다시 읽기</Button>}
    </section>
  );
}

const NO_ECM: EcmDraft = { change: "", providerRepo: "", consumerRepo: "" };
type EcmAttempt = { steps: EcmStep[]; result: EcmResult; existingCount: number };
const ECM_NUMBERS = ["①", "②", "③"];
const ecmInProgress = new Set<string>();
const ECM_READ_ERROR = "지금 만들어진 이슈를 확인하지 못했어요 - 다시 눌러 주세요";
const ECM_CONFLICT_TEXT: Record<EcmConflict["reason"], string> = {
  parent: "상위 이슈가 제안과 달라요.",
  cancelled: "이미 취소된 이슈예요.",
  repository: "저장소가 제안과 달라요.",
  predecessor: "먼저 끝나야 할 이슈가 제안과 달라요.",
  "predecessor-unknown": "먼저 끝나야 할 이슈를 확인하지 못했어요.",
  unavailable: "먼저 만든 이슈를 찾지 못했어요.",
  ambiguous: "같은 제목으로 조건에 맞는 이슈가 여럿 있어요.",
  "ambiguous-predecessor-unknown": "같은 제목의 이슈 가운데 먼저 끝나야 할 이슈를 확인하지 못한 것이 있어요.",
};

async function createEcm(parentId: string, steps: EcmStep[], previousRun: EcmResult["made"] | undefined): Promise<EcmAttempt | { conflict: EcmConflict } | { readFailed: true }> {
  // 같은 탭에서 이슈를 떠났다가 돌아와도 진행 중인 요청이 먼저 끝나게 한다.
  if (ecmInProgress.has(parentId)) throw new Error("이 이슈의 3단계를 만들고 있어요 - 끝난 뒤 다시 눌러 주세요");
  ecmInProgress.add(parentId);
  try {
    const read = await get<{ items: WorkItem[] } | null>(childIssuesPath(parentId)).catch(() => null);
    const fresh = read?.items;
    if (!Array.isArray(fresh) || workListCapped(fresh.length) ||
        fresh.some((item) => typeof item?.id !== "string" || item.id === "" || typeof item.title !== "string" || typeof item.status !== "string")) {
      return { readFailed: true };
    }
    const { made, conflicts } = ecmExisting(steps, fresh, previousRun);
    if (conflicts[0]) return { conflict: conflicts[0] };
    const result = await ecmRun(steps, (body) => post<WorkItem>("/api/work", body), made);
    return { steps, result, existingCount: made.length };
  } finally {
    ecmInProgress.delete(parentId);
  }
}

function EcmProposal({ w, repos, items, why, onChanged }: {
  w: WorkDetail; repos: readonly Repo[]; items: readonly WorkItem[]; why: string | null; onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(NO_ECM);
  const [attempt, setAttempt] = useState<EcmAttempt | null>(null);
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState<EcmConflict | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const plan = ecmPlan(w, draft, repos);
  const steps = attempt?.steps ?? ("steps" in plan ? plan.steps : null);
  const result = attempt?.result;
  const visibleExisting = open && !attempt && !conflict && steps ? ecmExisting(steps, items) : null;
  const stoppedStep = conflict ? steps?.find((s) => s.step === conflict.step) : undefined;
  const failed = result?.failed;
  const error = failed?.error;
  // 응답이 끊겼거나 어느 세션의 응답인지 모르면 서버에 이미 이슈가 생겼을 수 있다.
  const rejected = error !== undefined && error instanceof ApiError && error.status >= 400 && error.status < 500 && error.code !== "ERROR" && error.code !== "SESSION_CHANGED";
  const missing = rejected && error.status === 404;
  const failureText = missing
    ? "필요한 프로젝트나 이슈를 찾지 못했어요. 하위 이슈를 다시 읽어 주세요."
    : rejected ? "입력과 만들기 권한을 확인해 주세요."
      : "하위 이슈를 다시 읽고 이 단계의 이슈가 이미 생겼는지 확인해 주세요. 남은 단계는 「하위 이슈 더하기」에서 앞 이슈를 골라 이어 주세요.";
  const finished = result?.failed === null;
  const finishedText = attempt?.existingCount === 3 ? "하위 이슈 3개가 이미 있어요"
    : attempt?.existingCount ? "하위 이슈 3개가 준비됐어요" : "하위 이슈 3개를 만들었어요";
  const locked = busy || why !== null || attempt !== null;
  const viewer = why === WHY_VIEWER; // ORB-537-10 - 보기 전용 이유는 머리 한 줄이 말한다
  const updateDraft = (next: EcmDraft) => { setDraft(next); setConflict(null); setReadFailed(false); };

  return (
    <>
      <div>
        <Button type="button" size="sm" variant="outline" disabled={busy || (why !== null && !open)} aria-expanded={open}
          aria-controls={open ? "ecm-proposal" : undefined} aria-describedby={why ? (viewer ? WORK_VIEWER_WHY_ID : "ecm-why") : undefined}
          onClick={() => setOpen(!open)}>3단계로 나누기</Button>
        <Why id="ecm-why" why={viewer ? null : why} className="mt-1" />
      </div>
      {open && (
        <section id="ecm-proposal" aria-label="3단계 제안" className="min-w-0 basis-full space-y-3 rounded-lg border border-border/60 p-3">
          {attempt === null && (
            <>
              <Field label="바꿀 것" htmlFor="ecm-change" required>
                <Input {...fieldAria("ecm-change", { required: true })} value={draft.change} disabled={locked}
                  onChange={(e) => updateDraft({ ...draft, change: e.target.value })} />
              </Field>
              {repos.length >= 2 && (
                <div className="grid gap-2 sm:grid-cols-2">
                  {([["providerRepo", "ecm-provider", "만드는 쪽 저장소"], ["consumerRepo", "ecm-consumer", "쓰는 쪽 저장소"]] as const).map(([field, id, label]) => (
                    <Field key={id} label={label} htmlFor={id} className="min-w-0">
                      <NativeSelect {...fieldAria(id)} className="w-full" value={draft[field]} disabled={locked}
                        onChange={(e) => updateDraft({ ...draft, [field]: e.target.value })}>
                        <NativeSelectOption value="">고르지 않음</NativeSelectOption>
                        {repos.map((r) => <NativeSelectOption key={r.rootCommit} value={r.rootCommit}>{r.name}</NativeSelectOption>)}
                      </NativeSelect>
                    </Field>
                  ))}
                </div>
              )}
              {steps && !conflict && (
                <ol className="space-y-2 text-sm">
                  {steps.map((s, i) => (
                    <li key={s.step} className="[overflow-wrap:anywhere]">
                      <p className="font-medium">{ECM_NUMBERS[i]} {s.title}</p>
                      {visibleExisting?.made.some((item) => item.step === s.step) && <p className="text-xs text-muted-foreground">이미 있어요</p>}
                      {visibleExisting?.conflicts.some((item) => item.step === s.step) && <p className="text-xs text-warn">확인이 필요해요</p>}
                      <p className="text-xs text-muted-foreground">저장소 {repoNameOf(repos, s.repoRoot) ?? (repos.length === 1 ? repos[0]?.name : "고르지 않음")}</p>
                      <p className="text-xs text-muted-foreground">먼저 {steps[i - 1]?.title ?? "없음"}</p>
                    </li>
                  ))}
                </ol>
              )}
              <p className="text-sm text-muted-foreground">기존에 쓰던 방식이 깨지는 변경인지는 사람이 정해요.</p>
              <ContractCheckHelp />
            </>
          )}
          {readFailed && <p role="alert" className="text-sm text-destructive">{ECM_READ_ERROR}</p>}
          {conflict && <div role="status" className="space-y-1 text-sm [overflow-wrap:anywhere]">
            {stoppedStep && <p className="font-medium">{ecmStageLabel(stoppedStep)}</p>}
            <p>
              {ECM_CONFLICT_TEXT[conflict.reason]}{" "}
              {conflict.reason === "ambiguous-predecessor-unknown" ? "그 이슈를 열어 확인해 주세요." : "이슈를 열어 확인해 주세요."}
            </p>
            <a href={`#/work/${enc(conflict.id)}`} className={PROGRESS_LINK}>이슈 열기</a>
          </div>}
          {result && (
            <div role="status" className="space-y-2 text-sm [overflow-wrap:anywhere]">
              {finished && <p className="font-medium">{finishedText}</p>}
              {result.made.length > 0 && (
                <div><p className="font-medium">만든 것</p><ul>
                  {result.made.map((s) => <li key={s.step}><a href={`#/work/${enc(s.id)}`} className={PROGRESS_LINK}>{s.title}</a></li>)}
                </ul></div>
              )}
              {failed && <div>
                <p className="font-medium">{rejected ? "못 만든 것" : "생성 결과를 확인하지 못했어요"}</p>
                <p>{ecmStageLabel(failed)}</p>
                <p className="text-muted-foreground">{failureText}</p>
              </div>}
              {result.skipped.length > 0 && (
                <div><p className="font-medium">만들지 않은 것</p><ul>
                  {result.skipped.map((s) => <li key={s.step}>{ecmStageLabel(s)}</li>)}
                </ul></div>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-start gap-2">
            {(attempt === null || (rejected && !missing)) && (
              <ActionButton size="sm" busyLabel="3단계 이슈 만드는 중…" disabled={why !== null || !steps}
                disabledReason={why ?? ("error" in plan ? plan.error : null)} onBusyChange={setBusy}
                onAct={async () => {
                  if (!steps || why !== null) return null;
                  return createEcm(w.id, steps, result?.made);
                }}
                ok={(next) => (next && ("conflict" in next || "readFailed" in next) ? { text: "확인이 필요해요", tone: "warn" } : { text: "요청을 마쳤어요", tone: "info" })}
                after={(next) => {
                  if (!next) return;
                  if ("readFailed" in next) {
                    setReadFailed(true);
                    return;
                  }
                  setReadFailed(false);
                  if ("conflict" in next) setConflict(next.conflict);
                  else {
                    setConflict(null);
                    setAttempt(next);
                  }
                  onChanged();
                }}>
                {attempt === null ? "3개 만들기" : "남은 것 만들기"}
              </ActionButton>
            )}
            {failed && (!rejected || missing) && <Button type="button" size="sm" variant="outline" onClick={onChanged}>하위 이슈 다시 읽기</Button>}
            {(finished || (rejected && result?.made.length === 0)) && (
              <Button type="button" size="sm" variant="outline" disabled={busy || why !== null} onClick={() => {
                setAttempt(null);
                if (finished) setDraft(NO_ECM);
              }}>{finished ? "새 제안 만들기" : "제안 고치기"}</Button>
            )}
          </div>
        </section>
      )}
    </>
  );
}

/** 하위 이슈(#472) - 이 이슈 밑의 이슈(제목 · 저장소 · 상태 · 기다림)와 「하위 이슈 더하기」(제목 · 저장소 · 먼저). */
function SubIssues({ w }: { w: WorkDetail }) {
  const dir = useDir();
  const why = usePermit().why("decide", w.projectId);
  const project = dir.projectOf(w.projectId);
  const repos = project?.repos ?? [];
  const q = useApi<{ items: WorkItem[] }>(childIssuesPath(w.id));
  const [form, setForm] = useState(NO_SUB);
  const items = q.data?.items ?? [];
  const external = useExternalProgress(q.data?.items, w, repos.length >= 2);
  const progress = repoProgress(items, repos, { external: external.refs });
  const empty = form.title.trim() === "";
  const onChanged = () => { q.reload(); bumpChange(); };
  return (
    <Section title="하위 이슈" description="큰 일을 저장소별 이슈로 나눠요. 먼저 끝나야 할 이슈를 고르면 그 이슈가 끝난 뒤에 위임해요.">
      {q.error && !q.refreshing ? <ErrorState error={q.error} onRetry={q.reload} /> : !q.data ? <ListSkeleton rows={2} /> : (
        <>
          {progress && <ProgressTable table={progress} onReload={() => { external.retry(); q.reload(); }} externalRows={external.rows} hasExternalRefs={Boolean(external.refs?.size)} />}
          <ListGroup empty={<span>하위 이슈가 없어요.</span>}>
            {items.map((c) => (
              <ListRow key={c.id} href={`#/work/${enc(c.id)}`} title={collapseWorkTitle(c.title)} icon={<WorkIcon status={c.status} className="size-4" />}
                meta={repoNameOf(repos, c.repoRoot) ?? (c.repoRoot ? "붙어 있지 않은 저장소" : repos.length === 1 ? repos[0]!.name : "저장소 고르지 않음")}
                badges={<><StateBadge k={c.status} table={WORK} />{!progress && <WaitChip w={c} known={items} className="max-w-48 truncate" />}</>} time={<When iso={c.updatedAt} />} />
            ))}
          </ListGroup>
        </>
      )}
      <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-border/60 pt-3">
        <Field label="제목" htmlFor="sub-title" className="min-w-48 flex-1">
          <Input {...fieldAria("sub-title")} value={form.title} maxLength={200} disabled={why !== null} onChange={(e) => setForm({ ...form, title: e.target.value })} className="h-8 rounded-md" />
        </Field>
        {repos.length >= 2 && (
          <Field label="저장소" htmlFor="sub-repo" className="min-w-0 max-w-full">
            <NativeSelect {...fieldAria("sub-repo")} className="max-w-full" value={form.repoRoot} disabled={why !== null} onChange={(e) => setForm({ ...form, repoRoot: e.target.value })}>
              <NativeSelectOption value="">고르지 않음</NativeSelectOption>
              {repos.map((r) => <NativeSelectOption key={r.rootCommit} value={r.rootCommit}>{r.name}</NativeSelectOption>)}
            </NativeSelect>
          </Field>
        )}
        <Field label="먼저 끝나야 할 이슈" htmlFor="sub-dep" className="min-w-0 max-w-full">
          <NativeSelect {...fieldAria("sub-dep")} className="max-w-full" value={form.dependsOn} disabled={why !== null} onChange={(e) => setForm({ ...form, dependsOn: e.target.value })}>
            <NativeSelectOption value="">없음</NativeSelectOption>
            {items.filter((c) => c.status !== "cancelled").map((c) => <NativeSelectOption key={c.id} value={c.id}>{collapseWorkTitle(c.title)}</NativeSelectOption>)}
          </NativeSelect>
        </Field>
        <ActionButton size="sm" variant="outline" busyLabel="만드는 중…" disabled={why !== null || empty} disabledReason={why === null && empty ? "제목을 적어 주세요" : null}
          aria-describedby={why === null ? undefined : why === WHY_VIEWER ? WORK_VIEWER_WHY_ID : "ecm-why"}
          onAct={() => post<WorkItem>("/api/work", subIssueBody(w, form))} ok="하위 이슈를 만들었어요"
          after={() => { setForm(NO_SUB); onChanged(); }}>
          <Plus /> 하위 이슈 더하기
        </ActionButton>
        <EcmProposal key={w.id} w={w} repos={repos} items={items} why={why ?? (project ? null : "프로젝트 저장소를 확인하지 못했어요. 화면을 다시 읽어 주세요.")} onChanged={onChanged} />
      </div>
    </Section>
  );
}
