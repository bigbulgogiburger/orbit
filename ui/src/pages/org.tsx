// 조직도·에이전트 상세 - 프로젝트마다 담당(lead) 1명이 지켜보고, 아래 에이전트에게 맡긴다.
import { span } from "@/lib/format";
import { errorView, josa } from "@/lib/plain";
import { useEffect, useRef, useState } from "react";
import { Pause, Play, Plus, Unlock, UserX } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { ActionButton, AgentChip, CodeHint, Field, fieldAria, ListGroup, ListRow, StatusStrip, AgentEmpty, ErrorState, FormActions, IdChip, KV, Notice, PageHeader, PageSkeleton, Prose, Section, StateBadge, Tone, When, Why } from "@/components/common";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { CONFLICT_NOTICE, RELOAD_LABEL } from "@/lib/concurrent";
import { instructionsErrorText, isConflict, openWorkSession, readSession, remainingChars, syncInstructions, type ClarifySession } from "@/lib/clarify";
import { OrbitHero } from "@/components/orbit-hero";
import { Mascot } from "@/components/mascot";
import { ActivityStatus } from "@/components/live-pulse";
import { RunLine } from "@/components/run-line";
import { useActivity } from "@/hooks/use-activity";
import type { ActivityRun } from "@/lib/activity";
import { CHECK_WHEN_CLASS, checkWhen, delegateStage, runCostText, runKindLabel, runLine, runSteps, runBadge } from "@/lib/run-text";
import { candidateRunHref, waitsOn, WORK_START_LABELS } from "@/lib/pickup";
import { num, usd } from "@/lib/format";
import { COST_STATUS, SHARED_STATUS, roleName, type SharedStatus, type StateMeta } from "@/lib/labels";
import { StatusIcon } from "@/components/status-icon";
import { AgentWorkChat } from "@/components/work-chat";
import { useApi } from "@/hooks/use-api";
import { MOOD_TEXT, useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { WHY_MANAGE, WHY_NO_PROJECT_MANAGE } from "@/lib/permissions";
import { ApiError, api, del, enc, post } from "@/lib/api";
import { AGENT_NEED_BRAIN, BRAIN_LINK, NEED_TOOL_BLOCK_BRAIN, UNSUPPORTED_BRAIN, brainGone, brainNotSupported, brainPickText, canChatWithoutTools, pickableBrains, readBrains } from "@/lib/brains";
import { canMakeAgent, START_MODE } from "@/lib/setup";
import { needsSourceHint, type ObserveSourceList } from "@/lib/observe";
import { retireConfirm } from "@/lib/confirm";
import { bumpChange, openCreate, toast } from "@/lib/store";
import type { Agent, Brain, BrainList, OrgNode, Run } from "@/lib/types";
import { parseOrbLook, type OrbLook } from "../../../src/core/orb-look.ts";

const RE_PICK_BRAIN = "모델을 다시 골라 주세요";
const AGENT_STATE: Record<string, StateMeta> = {
  active: SHARED_STATUS.enabled,
  paused: SHARED_STATUS.paused,
  retired: SHARED_STATUS.retired,
  held: SHARED_STATUS.held,
};
/** 멈춤 사유 코드의 사람 말(리뷰 W-2) - 서버가 거는 사유는 지금 heartbeat-stuck 하나다(src/heartbeat/gates.ts STUCK_HOLD). 모르는 코드는 뜻을 지어내지 않는다. */
const HOLD_TEXT: Record<string, string> = { "heartbeat-stuck": "같은 일이 계속 끝나지 못해 멈췄어요" };
export const holdText = (code: string): string => Object.hasOwn(HOLD_TEXT, code) ? HOLD_TEXT[code]! : "멈춤 사유를 확인하지 못했어요";

type OrgActivity = { activityByAgent: ReadonlyMap<string, ActivityRun>; connected: boolean };

function NodeCard({ n, brains, activityByAgent, connected }: { n: OrgNode; brains: BrainList | undefined } & OrgActivity) {
  const dir = useDir();
  const permit = usePermit();
  const savedMood = dir.moodOf(n);
  const mood = savedMood === "working" ? "unknown" : savedMood;
  const project = dir.projectOf(n.projectId);
  const why = permit.why("manage", n.projectId);
  const active = n.status === "active";
  const run = activityByAgent.get(n.id);
  const live = active && n.holds.length === 0 && (n.projectId === null || run?.project?.id === n.projectId) ? run : undefined;
  return <ListRow href={`#/agents/${enc(n.id)}`} title={live ? <RunLine run={live} connected={connected} variant="mini" /> : n.name} titleText={n.name}
    icon={live ? undefined : <Mascot look={n.look} seed={n.id} mood={mood} size={24} />}
    className="max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:has-[>[data-list-row-action]:empty]:grid-cols-1 max-sm:[&>[data-list-row-action]]:min-w-0 max-sm:[&>[data-list-row-action]]:max-w-28"
    meta={`${n.title ? `${n.title} · ` : ""}${project?.name ?? "전사"} · 모델 ${n.brain}${live ? "" : ` · ${MOOD_TEXT[mood]}`}${brainGone(brains, n.brain) ? ` · ${RE_PICK_BRAIN}` : ""}`}
    badges={<><Tone tone="muted">{roleName(n.role)}</Tone><StateBadge k={n.holds.length > 0 ? "held" : n.status} table={AGENT_STATE} /></>}
    action={n.status !== "retired" ? (
      <ActionButton className="relative" size="sm" variant="ghost" disabled={why !== null} disabledReason={why} onAct={() => post(`/api/agents/${enc(n.id)}/status`, { status: active ? "paused" : "active" })} after={() => bumpChange()}>
        {active ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
        <span className="sr-only">{n.name} </span>{active ? "멈추기" : "다시 시작"}
      </ActionButton>
    ) : undefined} />;
}

/** 조직도 한 갈래 - 에이전트 줄과 그에게 보고하는 에이전트의 중첩 목록. 보고 관계가 보조 기술에도 목록 계층으로 전해진다(리뷰 W-6). */
function Branch({ n, brains, ...activity }: { n: OrgNode; brains: BrainList | undefined } & OrgActivity) {
  return <div className="min-w-0"><NodeCard n={n} brains={brains} {...activity} />{n.reports.length > 0 && <Tree nodes={n.reports} boss={n.name} brains={brains} {...activity} />}</div>;
}

function Tree({ nodes, boss, brains, ...activity }: { nodes: OrgNode[]; boss: string; brains: BrainList | undefined } & OrgActivity) {
  return <ul role="list" aria-label={`${boss}에게 보고하는 에이전트`} className="ml-3 border-l border-border pl-2 sm:ml-4">
    {nodes.map((n) => <li key={n.id} className="min-w-0 border-t border-border"><Branch n={n} brains={brains} {...activity} /></li>)}
  </ul>;
}

export function OrgPage({ presetProject }: { presetProject: string }) {
  const dir = useDir();
  const [orbitOpen, setOrbitOpen] = useState(false);
  const q = useApi<{ roots: OrgNode[] }>("/api/org");
  const brains = useApi<BrainList>("/api/brains");
  const activity = useActivity();
  const permit = usePermit();
  const agentWhy = permit.whyCreate("agent"); // ORB-244 - 위 막대·⌘K 와 같은 판단
  // 옛 화면의 "#/org?project=…" 링크 - 그 프로젝트로 미리 골라 둔 만들기 창을 연다.
  useEffect(() => {
    if (presetProject) openCreate("agent", { projectId: presetProject });
  }, [presetProject]);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const roots = q.data.roots;
  const activityByAgent = new Map<string, ActivityRun>();
  for (const run of activity.runs) {
    const id = run.agent?.id;
    if (id && run.status === "running" && !activityByAgent.has(id)) activityByAgent.set(id, run);
  }
  const noBrain = brains.error === null && brains.data !== undefined && !canMakeAgent(brains.data);
  return (
    <div className="space-y-6">
      <PageHeader
        title="에이전트·조직도"
        description="에이전트를 만들고 보고 대상을 정해요."
        actions={
          agentWhy === null ? (
            // 두뇌가 없으면 홈 첫 세팅 ④처럼 꺼 둔다(ORB-294 B-30) - 이유는 아래 빈 상태가 버튼과 함께 말하고, 빈 상태가 없을 때만 여기 한 줄.
            <>
              <Button className="rounded-md" disabled={noBrain} title={noBrain ? AGENT_NEED_BRAIN : undefined} onClick={() => openCreate("agent", presetProject ? { projectId: presetProject } : undefined)}>
                <Plus /> 에이전트 만들기
              </Button>
              {noBrain && q.data.roots.length > 0 && (
                <p className="max-w-xs text-xs text-pretty text-muted-foreground">
                  {AGENT_NEED_BRAIN}{" "}
                  <a href="#/brains" className="font-medium underline">
                    {BRAIN_LINK}
                  </a>
                </p>
              )}
            </>
          ) : (
            <Why why={agentWhy} className="max-w-xs" />
          )
        }
      />
      <ActivityStatus runs={[...activityByAgent.values()]} connected={activity.connected} />
      {roots.length > 0 && <details open={orbitOpen} onToggle={(e) => setOrbitOpen(e.currentTarget.open)} className="min-w-0"><summary className="cursor-pointer text-xs text-muted-foreground">에이전트 궤도</summary><div className="flex max-h-[200px] justify-center overflow-hidden"><OrbitHero me="나" agents={dir.agents.filter((a) => a.status !== "retired")} moodOf={dir.moodOf} size={180} /></div></details>}
      {roots.length === 0 ? (
        <div className="surface">
          {/* 만들 수 없는 이유는 머리(PageHeader)에 이미 있다 - 빈 상태에는 버튼만 숨긴다(빈 이유 "" 는 그리지 않음) */}
          <AgentEmpty compact={false} why={agentWhy === null ? null : ""} hint="담당 에이전트를 만들면 프로젝트 주위를 돌며 대신 지켜봐요." />
        </div>
      ) : (
        <ListGroup aria-label="에이전트 조직도">{roots.map((n) => <Branch key={n.id} n={n} brains={brains.data} activityByAgent={activityByAgent} connected={activity.connected} />)}</ListGroup>
      )}
    </div>
  );
}

/** 은퇴한 에이전트 - 깨우기·오브·하트비트 안내 대신 이 한 줄(ORB-320 3). */
export const RETIRED_NOTE = "은퇴해서 더 일하지 않아요 - 하트비트로 깨우지 않고 새 일을 맡지 않아요.";
/** 은퇴 문장은 머리 띠에 한 번만(ORB-329 3·4·5) - 알림은 한 일만, 실행 칸은 그 칸의 상태만 말한다. */
export const retiredToast = (name: string): string => `${name}${josa(name, "을", "를")} 은퇴시켰어요`;
export const RETIRED_RUNS_EMPTY = "실행 기록이 없어요.";

function clarifyFallback(run: Run | undefined, raw: readonly unknown[], agentId: string) {
  if (run?.kind !== "manual" || run.status !== "failed" || run.outcome !== "rejected") return null;
  const ref = run.refs.clarify;
  if (!ref || typeof ref !== "object" || !("id" in ref) || !("purpose" in ref) || ref.purpose !== "work") return null;
  const current = openWorkSession(raw.map(readSession).filter((s): s is ClarifySession => s !== null && s.purpose === "work" && s.agentId === agentId && !s.refinement));
  if (!current || current.id !== ref.id || current.busy !== null) return null;
  const last = current.chat.findLast((line) => !line.summary);
  if (last?.role !== "assistant" || last.fallback !== true || last.runId !== run.id) return null;
  if (current.status === "open" && last.slot) return "question";
  if (current.status === "drafted" && !last.slot) return "draft";
  return null;
}

export function AgentPage({ id }: { id: string }) {
  const dir = useDir();
  const permit = usePermit();
  const q = useApi<{ agent: Agent; runs: Run[]; canManageLook: boolean; reviewBrainKnown: boolean | null; brainRetired?: boolean }>(`/api/agents/${enc(id)}`);
  const activity = useActivity();
  const brainList = useApi<BrainList>("/api/brains");
  const hasChat = Boolean(!q.error && q.data?.agent.projectId && q.data.agent.status !== "retired");
  const chatList = useApi<{ sessions: unknown[]; canChat: boolean }>(hasChat ? `/api/clarify?purpose=work&agentId=${enc(id)}&refinement=0` : null);
  // ops 의 '소스를 추가해 주세요' 는 맡은 소스가 0개로 확인됐을 때만(#526) - 그 프로젝트의 소스 목록을 읽는다. 프로젝트 없는 ops 는 소스를 가질 수 없어 읽지 않는다
  const opsProject = !q.error && q.data?.agent.role === "ops" && q.data.agent.status !== "retired" ? q.data.agent.projectId : null;
  const opsSources = useApi<ObserveSourceList>(opsProject ? `/api/observe/sources?projectId=${enc(opsProject)}` : null);
  if (q.error && errorView(q.error).notFound) {
    return <ErrorState error={q.error} back={{ text: "에이전트·조직도로", href: "#/org" }} />;
  }
  const unavailable = q.error && q.error instanceof ApiError && q.error.status === 403;
  if ((!q.data || unavailable) && q.error) return <><StatusStrip tone="warn" label="확인 못 함" action={<Button onClick={q.reload}>다시 읽기</Button>}>에이전트 상태를 읽지 못했어요.</StatusStrip><ErrorState error={q.error} onRetry={q.reload} /></>;
  if (!q.data) return <><StatusStrip tone="muted" label="읽는 중">에이전트 상태를 가져오고 있어요.</StatusStrip><PageSkeleton /></>;
  const { agent: a, runs } = q.data;
  const lead = a.role === "lead"; // GUARD:orb153-role
  const savedMood = dir.moodOf(a);
  const mood = savedMood === "working" ? "unknown" : savedMood;
  const project = dir.projectOf(a.projectId);
  const refresh = () => { q.reload(); dir.reloadAttention?.(); bumpChange(); };
  const running = runs.find((r) => r.status === "running");
  const live = a.status === "active" && a.holds.length === 0 && running
    ? activity.runs.find(run => run.id === running.id && run.status === "running" && run.agent?.id === a.id
      && (run.project?.id ?? null) === running.projectId) : undefined;
  const runningWork = running?.workItemId ? dir.work.find((w) => w.id === running.workItemId) : null;
  const waiting = dir.attention?.items.find((i) => (i.kind === "decide" || i.kind === "apply") && waitsOn(a, i));
  // 결정 목록을 아직 읽는 중(자료도 오류도 없음) - 읽기에 실패한 것과 다르다. 실패했을 때만 '확인 못 함'이다
  // 결정 목록은 디렉터리가 들고 있는 것을 쓴다(서버가 바뀌었다고 알릴 때마다 다시 읽힌다) - 화면을 열 때마다 따로 다시 읽으면 몇 초짜리 계산을 기다려, 그동안 띠가 '읽는 중'이었다.
  // 읽기에 실패했으면(받은 것이 없거나, 보던 목록은 있는데 가장 최근 읽기가 실패) 평온한 말을 하지 않는다
  const attentionFailed = dir.attentionError != null || dir.attentionStale === true;
  const pending = a.status === "active" && !running && !attentionFailed && dir.attention === undefined;
  const unknown = !["active", "paused", "retired"].includes(a.status) || (runs[0] && !["running", "succeeded", "failed", "cancelled", "held"].includes(runs[0].status)) || (a.status === "active" && !running && !pending && (dir.attention === undefined || attentionFailed));
  // 읽는 중은 '확인 못 함'(노랑)이 아니라 중립 띠다 - 멈춤 사유가 있으면 그 말이 먼저다(결정 목록과 무관)
  const reading = pending && !unknown && a.holds.length === 0;
  const lastFailed = !reading && !unknown && a.status === "active" && a.holds.length === 0 && !running && !waiting && runs[0]?.status === "failed";
  const fallback = lastFailed && chatList.error === null ? clarifyFallback(runs[0], chatList.data?.sessions ?? [], a.id) : null;
  const canDelegate = permit.why("decide", a.projectId) === null;
  const canChat = canDelegate && chatList.error === null && chatList.data?.canChat === true;
  const message = reading ? "지금 상태를 가져오고 있어요." : unknown ? "지금 무엇을 하는지 확인하지 못했어요."
    : a.status === "retired" ? RETIRED_NOTE
    : a.status === "paused" ? "멈춰 있어요. 다시 시작하면 일을 맡을 수 있어요."
    // 사유는 속성에, 푸는 버튼은 머리에(관리하는 사람만) 있다.
    : a.holds.length > 0 ? q.data.canManageLook ? "멈춤 사유가 있어 새 일을 시작하지 않아요. 속성에서 사유를 보고 '멈춤 풀기'를 누를 수 있어요." : `멈춤 사유가 있어 새 일을 시작하지 않아요. 속성에서 사유를 보고 ${a.projectId === null ? "전체 owner" : "이 프로젝트를 관리하는 사람"}에게 풀어 달라고 부탁해 주세요.`
    : running?.kind === "delegate" ? delegateStage(running)
    : running ? ((t: string) => `${t}${josa(t, "을", "를")} 하는 중이에요.`)(runningWork?.title ?? "맡은 일")
    : waiting ? "사람의 결정이나 적용을 기다려요."
    : runs.length === 0 ? canChat ? "아직 실행 기록이 없어요. 아래 대화로 첫 일을 위임할 수 있어요." : canDelegate ? "아직 실행 기록이 없어요. 이슈에서 이 에이전트에게 위임할 수 있어요." : "아직 실행 기록이 없어요."
    : fallback === "question" ? `모델 실행이 실패해 Orbit 이 대신 질문했어요.${canChat ? " 아래 대화에서 답해 주세요." : ""}`
    : fallback === "draft" ? `모델 실행이 실패해 Orbit 이 대신 초안을 만들었어요.${canChat ? " 아래에서 초안을 확인해 주세요." : ""}`
    : runs[0]?.status === "failed" ? "마지막 실행이 실패했어요. 아래 실행 기록에서 이유를 확인해 주세요."
    : canChat ? "아래 대화로 다음 일을 위임할 수 있어요." : "새 실행을 기다려요.";
  const status: SharedStatus = a.status === "retired" ? "retired" : a.status === "paused" ? "paused"
    : a.holds.length > 0 ? "held" : running ? "running" : waiting ? waiting.kind === "apply" ? "answered" : "open"
    : lastFailed ? "failed" : "idle";
  const strip = reading ? { tone: "muted", label: "읽는 중" } as const
    : unknown ? { tone: "warn", label: "확인 못 함" } as const
    : { state: status, table: SHARED_STATUS };
  const statusAction = reading ? undefined : unknown ? <Button size="sm" onClick={refresh}>다시 읽기</Button>
    : a.status === "paused" && q.data.canManageLook ? <ActionButton size="sm" onAct={() => post(`/api/agents/${enc(a.id)}/status`, { status: "active" })} after={refresh}>다시 시작</ActionButton>
    : waiting ? <Button size="sm" asChild><a href={waiting.href}>기다리는 결정 보기</a></Button>
    : running ? <Button size="sm" asChild><a href={`#/runs?run=${enc(running.id)}`}>실행 보기</a></Button> : undefined;
  // 머리 아래 첫 단(속성 곁칸 옆)에는 대화를 두고, 대화가 없는 에이전트(은퇴·프로젝트 없음)는 최근 실행을 둔다
  const chat = a.projectId && a.status !== "retired" ? (
    <Section title="대화" description="묻는 말엔 바로 답하고, 시키는 일은 되물어 이슈 초안을 만들어요. 위임은 사람이 눌러요.">
      <AgentWorkChat key={a.id} agentId={a.id} list={chatList} />
    </Section>
  ) : null;
  const recentRuns = (
    <Section title="최근 실행">
      {a.status === "retired" && runs.length === 0 ? <p className="px-3 py-4 text-sm text-muted-foreground">{RETIRED_RUNS_EMPTY}</p> : <AgentRunRows runs={runs} agent={a} />}
    </Section>
  );
  return <div className="space-y-7">
      {q.error && <StatusStrip tone="warn" label="확인 못 함" action={<Button onClick={q.reload}>다시 읽기</Button>}>지금 에이전트 상태를 읽지 못했어요. 마지막으로 읽은 내용을 보여요.</StatusStrip>}
      <PageHeader
        crumbs={[{ label: "에이전트·조직도", href: "#/org" }]}
        title={a.name}
        meta={
          <>
            {/* 오브 그림은 제목 왼쪽이 아니라 상태 줄 맨 앞 - 이동 경로·제목이 다른 상세 화면과 같은 자리에서 시작한다(ORB-295 Z-22). 큰 그림은 아래 '오브 꾸미기' 칸 */}
            {!live && <Mascot look={a.look} seed={a.id} mood={mood} size={56} label={`${a.name} - ${MOOD_TEXT[mood]}`} />}
            <StateBadge k={a.holds.length > 0 ? "held" : a.status} table={AGENT_STATE} />
            {!live && mood !== "retired" && <span className="font-medium text-foreground">{MOOD_TEXT[mood]}</span>}
            <span>
              · {roleName(a.role)}
              {a.title ? ` · ${a.title}` : ""}
            </span>
          </>
        }
        actions={
          // 멈추기·다시 시작·멈춤 풀기·은퇴는 그 에이전트의 프로젝트를 관리하는 사람만(서버 asAgentManager = canManageLook) - 아니면 숨기고 이유 한 줄(ORB-244).
          !q.data.canManageLook ? (
            <Why why={permit.why("manage", a.projectId) ?? (a.projectId === null ? WHY_NO_PROJECT_MANAGE : WHY_MANAGE)} className="max-w-xs" />
          ) : <>
            {a.status === "active" && (
              <ActionButton variant="outline" className="rounded-md" onAct={() => post(`/api/agents/${enc(a.id)}/status`, { status: "paused" })} after={refresh}>
                <Pause /> 멈추기
              </ActionButton>
            )}
            {a.status === "paused" && (
              <ActionButton variant="outline" className="rounded-md" onAct={() => post(`/api/agents/${enc(a.id)}/status`, { status: "active" })} after={refresh}>
                <Play /> 다시 시작
              </ActionButton>
            )}
            {a.holds.map((r) => (
              <ActionButton key={r} variant="outline" className="relative" title={holdText(r)} onAct={() => post(`/api/agents/${enc(a.id)}/release`, { reason: r })} after={refresh}>
                <Unlock aria-hidden="true" /> 멈춤 풀기<span className="sr-only"> - {holdText(r)}</span>
              </ActionButton>
            ))}
            {a.status !== "retired" && (
              <ActionButton
                variant="ghost"
                className="rounded-md text-bad hover:text-bad"
                onAct={() => post(`/api/agents/${enc(a.id)}/status`, { status: "retired" })}
                confirmTitle={retireConfirm(a.name).title}
                confirm={retireConfirm(a.name).lines.map((l) => <span key={l} className="block">· {l}</span>)}
                confirmLabel={retireConfirm(a.name).label}
                danger
                ok={retiredToast(a.name) /* 은퇴 뒤 알림(ORB-320 3) - 띠와 같은 문장을 되풀이하지 않게(ORB-329 4) */}
                after={refresh}
              >
                <UserX /> 은퇴
              </ActionButton>
            )}
          </>
        }
      />
      <StatusStrip {...strip} code={a.holds[0]} action={statusAction}>
        {live && !unknown ? <RunLine run={live} connected={activity.connected} variant="mini" /> : message}
      </StatusStrip>
      {/* 소스를 붙일 수 있는 사람(전체 owner - 서버 observe 라우트와 같음)에게만 권한다(ORB-537-11) - viewer·approver 에게 할 수 없는 일과 버튼을 보이지 않는다 */}
      {a.role === "ops" && a.status !== "retired" && permit.why("owner") === null && (!a.projectId || needsSourceHint(opsSources, a.id)) && <Notice tone="info">서버를 연결하려면 모니터링 화면에서 소스를 추가해 주세요.<Button asChild size="sm" variant="outline" className="ml-2"><a href="#/observe">모니터링 소스 추가</a></Button></Notice>}
      {/* 머리 아래 첫 단: 본문 + 오른쪽 곁칸(속성). 줄이 긴 목록(최근 실행)과 설정은 그 아래 전폭 - 곁칸 옆에 두면 1280px 에서 실행 줄이 서너 줄로 접힌다. 1024px 아래에서는 속성이 첫 묶음 바로 아래로 온다 */}
      <div className="grid items-start gap-7 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0 space-y-7">
          {chat ?? recentRuns}
        </div>
        {/* 읽기 전용 속성은 곁칸 - 맨 아래 설정 상자에 묻혀 있었다. 바꾸는 양식만 본문의 설정에 남는다 */}
        <aside className="min-w-0 lg:sticky lg:top-4" aria-label="에이전트 속성">
          <Section title="속성">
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
                "모델",
                <span>
                  {a.brain}
                  {a.reviewBrain ? ` · 리뷰 ${a.reviewBrain}` : ""}
                  {a.reviewBrain && q.data.reviewBrainKnown === false ? " (찾지 못함)" : ""} {/* GUARD:orb154-missing */}
                  {brainGone(brainList.data, a.brain) && <span className="block text-xs font-medium text-warn"><span aria-hidden="true">▲</span> {brainNotSupported(brainList.data, a.brain, q.data.brainRetired) ? UNSUPPORTED_BRAIN : RE_PICK_BRAIN}</span>}
                </span>,
              ],
              ["깨우는 간격", a.status === "retired" ? "깨우지 않아요(은퇴)" : <span className="tnum">{span(a.heartbeatSec * 1000)}마다</span>],
              // 사유를 모두 - 사람 말 + 줄 끝 원래 코드(리뷰 W-2·TEXT-3)
              ["멈춤 사유", a.holds.length === 0 ? "없음" : <ul className="space-y-1">{a.holds.map((r) => <li key={r} className="flex flex-wrap items-center gap-x-2"><span className="text-warn">{holdText(r)}</span><CodeHint code={r} /></li>)}</ul>],
              [
                "바뀜",
                <span className="flex items-center gap-1.5">
                  <When iso={a.updatedAt} /> <span className="tnum text-muted-foreground">· v{a.version}</span>
                </span>,
              ],
              ["에이전트 id", <IdChip id={a.id} />],
            ]}
          />
          </Section>
        </aside>
      </div>
      {chat !== null && recentRuns}
        <Section title="설정" variant="boxed">
          <div className="grid grid-cols-1 items-start gap-x-6 gap-y-4 lg:grid-cols-2">
            <ReportsToEditor key={`reports:${a.id}:${a.version}`} agent={a} canManage={q.data.canManageLook && a.status !== "retired"} refresh={refresh} />
            {lead && <PickupSwitches key={`pickup:${a.id}:${a.version}`} agent={a} canManage={q.data.canManageLook && a.status !== "retired"} retired={a.status === "retired"} refresh={refresh} />}
            {!lead && <PickupSwitches key={`start:${a.id}:${a.version}`} agent={a} startOnly canManage={q.data.canManageLook && a.status !== "retired"} retired={a.status === "retired"} refresh={refresh} />}
          </div>
          {q.data.canManageLook && a.status !== "retired" ? (
            <InstructionsEditor key={a.id} agent={a} refresh={refresh} />
          ) : a.instructions && (
            <details className="group mt-4 rounded-lg bg-muted/50 px-4 py-3">
              <summary className="cursor-pointer text-sm font-medium">지침</summary>
              <Prose text={a.instructions} className="mt-2 text-[13px]" />
            </details>
          )}
          {q.data.canManageLook && a.status !== "retired" && <AgentBrainEditor key={`brain:${a.id}:${a.version}`} agent={a} reviewBrainKnown={q.data.reviewBrainKnown} refresh={refresh} />}
        </Section>
      <details className="rounded-lg border border-border p-3"><summary className="cursor-pointer text-sm font-medium">오브 꾸미기</summary><div className="mt-3"><OrbLookEditor key={a.id} agent={a} canManage={q.data.canManageLook && a.status !== "retired"} retired={a.status === "retired"} refresh={refresh} /></div></details>
    </div>;
}

/** 공용 실행 목록은 다른 화면의 소유라서 에이전트의 후보 링크와 한 개 id 배치만 여기서 그린다. */
export function AgentRunRows({ runs, agent }: { runs: Run[]; agent: Agent }) {
  const estop = usePermit().estop;
  const isSuccessfulRead = (r: Run) => agent.role === "ops" && (r.kind === "manual" || r.kind === "routine") && r.status === "succeeded" && r.refs.observe === true && r.refs.operation === "read" && r.refs.trigger === "auto";
  const regularReads = runs.filter(isSuccessfulRead);
  const otherRuns = regularReads.length === 0 ? runs : runs.filter((r) => !isSuccessfulRead(r));
  const row = (r: Run) => {
    const line = runLine(r, estop?.now);
    const href = candidateRunHref(r, agent.projectId);
    const commit = line.hash;
    const cost = runCostText(r, usd); // 원장 줄이 구독이면 금액 대신 '구독'(ORB-539)
    const next = href ? { href, label: "바뀐 내용 보기" } : r.workItemId ? { href: `#/work/${enc(r.workItemId)}`, label: "이슈 보기" } : null;
    return <ListRow key={r.id} title={<a href={`#/runs?run=${enc(r.id)}`} className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 hover:underline">
      <span className="shrink-0">{runKindLabel(r)}</span>{" "}
      <span className="min-w-0 flex-[1_1_12rem] [overflow-wrap:anywhere]" title={line.detail}>{line.text}</span>
    </a>} wrapTitle
      meta={<span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <CodeHint code={line.code} /><CodeHint code={commit} title="변경을 담은 커밋" />
        {line.reason && <span className="basis-full">{line.reason} <CodeHint code={line.reasonCode} /></span>}
        {runSteps(r, line, estop).map((x) => <a key={x.href} href={x.href} className="text-primary hover:underline">{x.text}</a>)}
        {r.brain && <span>모델 {r.brain}</span>}
        {r.usage && <span>토큰 {num(r.usage.in)}/{num(r.usage.out)}</span>}
        <span>{cost !== null ? `비용 ${cost}` : r.costStatus === "none" ? COST_STATUS.none : `비용 ${COST_STATUS[r.costStatus] ?? "확인 못 함"}`}</span>
        {typeof r.refs.brainIsolationWarning === "string" && <Tone tone="warn">모델 · {r.refs.brainIsolationWarning}</Tone>}
        {typeof r.refs.reviewIsolationWarning === "string" && <Tone tone="warn">리뷰 · {r.refs.reviewIsolationWarning}</Tone>}
      </span>}
      badges={<><StateBadge k={runBadge(r, line.text)} />{checkWhen(r) && <span className={CHECK_WHEN_CLASS} data-testid="check-when">{checkWhen(r)}</span>}</>}
      time={<span className="inline-flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1"><When iso={r.startedAt} /><IdChip id={r.id} className="min-h-6" /></span>}
      action={next ? <span className="px-3 pb-2 sm:pb-0 sm:pt-2"><Button asChild size="sm" variant="outline"><a href={next.href}>{next.label}</a></Button></span> : undefined} />;
  };
  return <div className="space-y-2">
    {(otherRuns.length > 0 || regularReads.length === 0) && <ListGroup empty={<span>실행 기록이 없어요. <a href="#/heartbeat" className="text-primary hover:underline">하트비트 보기</a></span>}>
      {otherRuns.map(row)}
    </ListGroup>}
    {regularReads.length > 0 && <details className="rounded-lg border border-border px-3">
      <summary className="min-h-8 cursor-pointer py-1.5 text-sm font-medium">정기 읽기 <span className="tnum">{regularReads.length}</span>번 성공</summary>
      <ListGroup bare aria-label="성공한 정기 읽기">{regularReads.map(row)}</ListGroup>
    </details>}
  </div>;
}

function ReportsToEditor({ agent, canManage, refresh }: { agent: Agent; canManage: boolean; refresh: () => void }) {
  const dir = useDir();
  const [reportsTo, setReportsTo] = useState(agent.reportsTo ?? "");
  const [conflict, setConflict] = useState(false);
  return (
    <div className="grid min-w-0 gap-2">
      <label htmlFor="agent-reports-to" className="text-[13px] font-medium">보고 대상 변경</label>
      <NativeSelect id="agent-reports-to" className="w-full"
        value={reportsTo} disabled={!canManage || conflict} onChange={e => setReportsTo(e.target.value)}>
        <NativeSelectOption value="">없음</NativeSelectOption>
        {dir.agents.filter(a => a.id !== agent.id && a.status !== "retired").map(a => (
          <NativeSelectOption key={a.id} value={a.id}>{a.name}</NativeSelectOption>
        ))}
      </NativeSelect>
      <ActionButton variant="outline" disabled={!canManage || conflict || reportsTo === (agent.reportsTo ?? "")}
        disabledReason={!canManage ? "이 프로젝트의 관리자나 전체 owner 가 바꿀 수 있어요" : null}
        onAct={async () => {
          try {
            return await api("PATCH", `/api/agents/${enc(agent.id)}`, { version: agent.version, reportsTo: reportsTo || null });
          } catch (e) { if (isConflict(e)) setConflict(true); throw e; }
        }} ok="보고 대상을 변경했어요" after={refresh}>보고 대상 저장</ActionButton>
      {conflict && <Notice>{CONFLICT_NOTICE} <Button variant="outline" onClick={refresh}>{RELOAD_LABEL}</Button></Notice>}
    </div>
  );
}

/**
 * 리드의 '스스로 집기·바로 시작' 스위치(ORB-240) - 만든 뒤에도 켜고 끈다. 관리 권한(canManageLook = 서버 PATCH 판정)이 없으면 꺼진 채 이유를 보인다.
 * 바로 시작은 스스로 집기가 켜져 있을 때만 켤 수 있고, 스스로 집기를 끄면 바로 시작도 같이 끈다. 판(version)을 같이 보내고 저장 뒤 서버 값을 다시 읽는다.
 * 이름표(key)는 'pickup:' 으로 시작한다 - 옆 칸 두뇌 고치기와 같은 key 를 쓰면 저장(판 올림) 뒤 React 가 옛 칸을 못 지워 두 칸이 겹쳐 보였다(ORB-288).
 */
/** startOnly: 담당이 아닌 에이전트 - 스스로 가져오지 않으므로 '바로 시작' 하나만. 담당이 이 에이전트가 맡은 이슈를 가져오면 이 설정으로 시작한다(start-card 일꾼). */
function PickupSwitches({ agent, canManage, retired, refresh, startOnly = false }: { agent: Agent; canManage: boolean; retired: boolean; refresh: () => void; startOnly?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(false);
  const save = async (patch: { autoPickup?: boolean; autoStart?: boolean }, ok: string) => {
    setBusy(true);
    try {
      await api("PATCH", `/api/agents/${enc(agent.id)}`, { version: agent.version, ...patch });
      toast(ok, "ok");
      refresh();
    } catch (e) {
      if (isConflict(e)) setConflict(true);
      toast(instructionsErrorText(e), "bad");
    } finally {
      setBusy(false);
    }
  };
  const why = retired ? "은퇴한 에이전트는 바꿀 수 없어요" : canManage ? null : "바꿀 권한이 없어요 - 이 프로젝트의 관리자나 전체 owner 가 켤 수 있어요";
  const both: { id: string; label: string; on: boolean; state: string; disabled: boolean; hint: string; flip: (v: boolean) => void }[] = [
    {
      id: "agent-auto-pickup",
      label: WORK_START_LABELS.pickup,
      on: agent.autoPickup,
      state: agent.autoPickup ? "켬" : "끔",
      disabled: why !== null || busy,
      hint: "켜면 하트비트마다 '할 일' 이슈를 스스로 가져와요. 시작하기 전에 승인을 물어요.",
      flip: (v) => void save(v ? { autoPickup: true } : { autoPickup: false, autoStart: false }, v ? `${WORK_START_LABELS.pickup}를 켰어요` : `${WORK_START_LABELS.pickup}를 껐어요`),
    },
    {
      id: "agent-auto-start",
      label: WORK_START_LABELS.start,
      on: agent.autoStart,
      state: agent.autoStart ? "켬(시작 카드 없이)" : "끔(시작은 카드로)",
      disabled: why !== null || busy || (!agent.autoPickup && !agent.autoStart),
      hint: agent.autoPickup || agent.autoStart ? "켜면 가져온 이슈를 승인 없이 바로 시작해요. 실행 조건과 예산은 그대로 지켜요." : `'${WORK_START_LABELS.pickup}'를 먼저 켜야 해요.`,
      flip: (v) => void save({ autoStart: v }, v ? `${WORK_START_LABELS.start}을 켰어요` : `${WORK_START_LABELS.start}을 껐어요`),
    },
  ];
  // 담당이 아니면 스스로 가져오기와 묶지 않는다(그 스위치는 담당만 효과) - 언제 효과가 있는지와 어떤 이슈만 바로 시작하는지는 만들기 창과 같은 글로
  const rows = startOnly ? [{ ...both[1]!, disabled: why !== null || busy, hint: START_MODE.startHint }] : both;
  const pickupHint = retired ? "은퇴해서 이 설정은 작동하지 않아요" : "담당 에이전트만 쓸 수 있는 설정이에요";
  return (
    <div className="min-w-0 space-y-3 border-t border-border pt-3 lg:border-t-0 lg:pt-0" data-testid="pickup-switches">
      <p className="text-sm font-medium">{WORK_START_LABELS.group}</p>
      {startOnly && <p className="text-xs text-muted-foreground">새 이슈를 스스로 가져오지 않아요. {pickupHint}.</p>}
      {rows.map((r) => (
        <div key={r.id} className="flex items-start gap-2.5">
          <Checkbox id={r.id} className="mt-0.5" checked={r.on} disabled={r.disabled} onCheckedChange={(c) => r.flip(c === true)} />
          <label htmlFor={r.id} className="min-w-0 text-sm">
            <span className="font-medium">{r.label}</span> <span className="text-muted-foreground">· {r.state}</span>
            <span className="block text-xs text-muted-foreground">{r.hint}</span>
          </label>
        </div>
      ))}
      {why && <p className="text-xs text-muted-foreground">{why}</p>}
      {conflict && (
        <Notice tone="warn">
          {CONFLICT_NOTICE}{" "}
          <Button type="button" size="sm" variant="outline" className="ml-1 rounded-md" onClick={() => refresh()}>
            {RELOAD_LABEL}
          </Button>
        </Notice>
      )}
    </div>
  );
}

/**
 * 지침 고치기(ORB-197) - 관리 권한이 있는 사람에게만. 판(version)을 같이 보내고, 저장이 끝난 뒤 서버 값을 다시 읽는다(미리 바꿔 보이지 않는다).
 * 다른 곳에서 먼저 바뀌었으면(CONFLICT) "새로 읽기" - 같은 409 인 HOLD 등은 서버 글 그대로 보인다(code 로 가른다).
 */
function InstructionsEditor({ agent, refresh }: { agent: Agent; refresh: () => void }) {
  // 판(version)이 아니라 에이전트로 묶는다 - 같은 화면의 다른 저장(일 집기 스위치·두뇌)이 판을 올려도 쓰던 지침이 사라지지 않게(ORB-240 Codex r1).
  const server = agent.instructions ?? "";
  const [base, setBase] = useState(server);
  const [text, setText] = useState(server);
  const [conflict, setConflict] = useState(false);
  if (server !== base) {
    // 지침 자체가 바뀌었다 - 내 저장이거나 쓰던 글이 없으면 새 글을 받고, 쓰던 중에 남이 바꿨으면 덮지 않고 새로 읽기를 묻는다.
    const next = syncInstructions({ base, text }, server);
    setBase(next.base);
    setText(next.text);
    if (next.conflict) setConflict(true);
  }
  const left = remainingChars(text);
  const dirty = text !== server;
  return (
    <div className="mt-4 space-y-2 border-t border-border pt-3" data-testid="instructions-editor">
      <label htmlFor="agent-instructions" className="text-sm font-medium">
        지침
      </label>
      <Textarea id="agent-instructions" rows={8} value={text} onChange={(e) => setText(e.target.value)} className="text-[13px]" />
      <p className={cn("tnum text-xs", left < 0 ? "text-bad" : "text-muted-foreground")}>{left < 0 ? `${-left}자 넘었어요` : `${left}자 남음`}</p>
      {conflict && (
        <Notice tone="warn">
          {CONFLICT_NOTICE}{" "}
          <Button type="button" size="sm" variant="outline" className="ml-1 rounded-md" onClick={() => { setText(server); setConflict(false); refresh(); }}>
            {RELOAD_LABEL}
          </Button>
        </Notice>
      )}
      <ActionButton
        size="sm"
        variant="outline"
        className="rounded-md"
        disabled={!dirty || left < 0 || conflict}
        title={!dirty && !conflict ? "고친 것이 없어요" : undefined}
        onAct={async () => {
          try {
            return await api("PATCH", `/api/agents/${enc(agent.id)}`, { version: agent.version, instructions: text });
          } catch (e) {
            if (isConflict(e)) setConflict(true);
            // 코드를 남겨 알림에도 「새로 읽기」가 붙게(ORB-256)
            throw Object.assign(new Error(instructionsErrorText(e)), { code: (e as { code?: unknown } | null)?.code });
          }
        }}
        ok="지침을 저장했어요"
        after={refresh}
      >
        지침 저장
      </ActionButton>
    </div>
  );
}

/** 두뇌·AI 리뷰 두뇌 바꾸기 - 관리 권한(canManageLook, 서버 PATCH 의 asAgentManager 와 같은 판정)이 있는 사람에게만 보인다. */
function AgentBrainEditor({ agent, reviewBrainKnown, refresh }: { agent: Agent; reviewBrainKnown: boolean | null; refresh: () => void }) {
  const list = useApi<BrainList>("/api/brains");
  const [brain, setBrain] = useState(agent.brain);
  const [review, setReview] = useState(agent.reviewBrain ?? "");
  const brains = pickableBrains(list.data);
  const profiles = list.data?.reviewProfiles ?? [];
  const profilesBroken = list.data?.reviewProfilesError === true;
  const loaded = list.data !== undefined;
  const brainOptions: [string, string][] = brains.map((b) => [b.name, b.label && b.label !== b.name ? `${b.name} · ${b.label}` : b.name]); // ORB-320 2 - 이름(name)은 늘 보인다: label 은 사람이 붙이는 글이라 서로 겹칠 수 있다
  // 저장된 이름이 목록에 없으면 그 이름을 남겨 둔다(ORB-154 동작 유지) - 저장을 눌러도 그대로 보존된다.
  // 두뇌 목록이 비어 있으면(아직 하나도 안 만들었거나 제대로 못 읽은 것) 이름만 남기고 "찾지 못함" 이라 단정하지 않는다. 다시 고르라는 안내는 에이전트 줄에서 한다.
  if (loaded && !brains.some((b) => b.name === agent.brain)) brainOptions.unshift([agent.brain, brains.length > 0 ? `${agent.brain} (찾지 못함)` : agent.brain]);
  const reviewOptions: [string, string][] = [["", "안 씀 - AI 리뷰 없이 돌아요"], ...profiles.map((n): [string, string] => [n, n])];
  // 리뷰 이름은 서버가 알려 준 reviewBrainKnown(ORB-154)을 따른다 - false 일 때만 "찾지 못함".
  if (loaded && agent.reviewBrain && !profiles.includes(agent.reviewBrain)) reviewOptions.push([agent.reviewBrain, reviewBrainKnown === false ? `${agent.reviewBrain} (찾지 못함)` : agent.reviewBrain]);
  const dirty = brain !== agent.brain || (!profilesBroken && review !== (agent.reviewBrain ?? ""));
  return (
    <div className="mt-4 space-y-3 border-t border-border pt-3" data-testid="agent-brain-editor">
      <h3 className="text-sm font-medium">모델 바꾸기</h3>
      {list.error ? (
        <p className="text-xs text-muted-foreground">모델 목록을 읽지 못했어요. 다시 열어 주세요.</p>
      ) : !loaded ? (
        <p className="text-xs text-muted-foreground">모델 목록을 읽는 중이에요…</p>
      ) : (
        <>
          {/* 모델 · AI 리뷰 모델은 위쪽 설정과 같은 두 칸 격자 - lg 부터 두 칸, 768 · 360 은 한 칸(#526). 저장은 격자 아래 */}
          <div className="grid grid-cols-1 items-start gap-x-6 gap-y-4 lg:grid-cols-2">
            <div className="min-w-0 space-y-1.5">
              <Field label="모델" htmlFor="agent-brain"><NativeSelect {...fieldAria("agent-brain")} value={brain} onChange={(e) => setBrain(e.target.value)} className="w-full">
                  {brainOptions.map(([v, t]) => (
                    <NativeSelectOption key={v} value={v}>
                      {t}
                    </NativeSelectOption>
                  ))}
                </NativeSelect></Field>
              <p className="text-xs text-muted-foreground">{brains.find((b) => b.name === brain) ? brainPickText(brains.find((b) => b.name === brain)!) : "저장된 모델 이름이에요."}</p>
            </div>
            <div className="min-w-0 space-y-1.5">
              <label htmlFor="agent-review-brain" className="text-[13px] font-medium">
                AI 리뷰 모델
              </label>
              <NativeSelect id="agent-review-brain" value={review} disabled={profilesBroken} onChange={(e) => setReview(e.target.value)} className="w-full">
                {reviewOptions.map(([v, t]) => (
                  <NativeSelectOption key={v} value={v}>
                    {t}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <p className="text-xs text-muted-foreground">
                {profilesBroken
                  ? "리뷰 프로필 목록을 읽지 못해 지금은 AI 리뷰 모델을 바꿀 수 없어요."
                  : review === ""
                    ? "안 고르면 AI 리뷰 없이 돌아요 - merge 는 사람 검토 기록이 있어야 할 수 있어요."
                    : "위임한 변경은 이 모델이 고정 diff 를 읽기만 해요."}
              </p>
            </div>
          </div>
          <ActionButton
            size="sm"
            variant="outline"
            className="rounded-md"
            disabled={!dirty}
            title={dirty ? undefined : "바꾼 것이 없어요"}
            onAct={() => api("PATCH", `/api/agents/${enc(agent.id)}`, { version: agent.version, brain, ...(profilesBroken ? {} : { reviewBrain: review || null }) })}
            ok="모델을 바꿨어요"
            after={refresh}
          >
            저장
          </ActionButton>
        </>
      )}
    </div>
  );
}

const LOOK_EXAMPLES = ["벚꽃색에 왕관 쓴 졸린 오브", "민트색에 리본과 반짝이는 눈", "노란 오브에 헤드폰과 별 무늬"];

function OrbLookEditor({ agent, canManage, retired, refresh }: { agent: Agent; canManage: boolean; retired: boolean; refresh: () => void }) {
  const dir = useDir();
  const brains = useApi<{ brains: Brain[] }>("/api/brains");
  const usableBrains = pickableBrains(brains.data);
  const defaultBrain = usableBrains.find(b => b.name === agent.brain);
  const brainsRead = readBrains(brains.data) !== null;
  const defaultBlocked = brainsRead && (defaultBrain === undefined || !canChatWithoutTools(defaultBrain));
  const [prompt, setPrompt] = useState("");
  const [brain, setBrain] = useState("");
  const [proposal, setProposal] = useState<OrbLook | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // 거절·실패는 평소 안내와 다른 색·기호로(ORB-294 S42) - 같은 회색이면 오류로 보이지 않는다.
  const [failed, setFailed] = useState(false);
  const pending = useRef(false);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const base = `/api/agents/${enc(agent.id)}/look`;
  // 쉬는 동안 꺼진 「두뇌에게 맡기기」·「적용」의 이유 - 앞에서부터 하나만. 두뇌가 하나도 없으면 위 두뇌 칸이 이미 말한다.
  const idleWhy = busy ? null
    : !prompt.trim() ? "어떻게 꾸밀지 적으면 모델에게 위임할 수 있어요"
    : !brain && defaultBlocked ? (usableBrains.some(canChatWithoutTools) ? "에이전트 모델로는 꾸밀 수 없어요 - 위에서 다른 모델을 골라 주세요" : null)
    : !proposal ? "모델에게 위임해 새 오브가 나오면 적용할 수 있어요"
    : null;
  const changePrompt = (value: string) => { setPrompt(value); setProposal(null); setMessage(""); setFailed(false); };
  const act = async (kind: "suggest" | "apply" | "reset") => {
    if (!canManage || pending.current) return;
    pending.current = true;
    setBusy(true);
    setMessage("");
    setFailed(false);
    if (kind === "suggest") setProposal(null);
    try {
      if (kind === "suggest") {
        const result = await post<{ look: unknown }>(`${base}/suggest`, { prompt, ...(brain ? { brain } : {}) });
        const look = parseOrbLook(result.look);
        if (!look) throw new Error("정해진 오브 모양을 받지 못했어요. 다시 위임해 주세요");
        if (active.current) { setProposal(look); setMessage("아직 적용 전이에요. 새 오브를 보고 적용해 주세요."); }
      } else {
        if (kind === "apply") {
          if (!proposal) return;
          await api("PUT", base, { look: proposal });
        } else await del(base);
        if (active.current) { setProposal(null); setMessage(kind === "apply" ? "모든 화면에 새 오브를 적용했어요." : "기본 오브로 돌아왔어요."); refresh(); }
      }
    } catch (e) {
      if (active.current) { setFailed(true); setMessage(e instanceof Error ? e.message : "꾸미기를 마치지 못했어요. 다시 해 주세요."); }
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  };
  return <Section title="오브 꾸미기">
    <div className="min-w-0 space-y-4" aria-busy={busy}>
      {!canManage && <p className="text-sm text-muted-foreground">{retired ? "은퇴한 에이전트는 꾸밀 수 없어요." : "이 프로젝트를 관리할 수 있는 사람만 오브를 꾸밀 수 있어요."}</p>}
      {/* 꾸밀 수 없으면 지금 오브만 - 새 오브 미리 보기·적용 안내는 쓸 수 없는 말이다(ORB-320 3) */}
      <div className={canManage ? "grid grid-cols-2 gap-3 text-center" : "grid grid-cols-1 gap-3 text-center"}>
        <div className="flex min-w-0 flex-col items-center gap-2 rounded-lg bg-muted/50 p-3"><Mascot seed={agent.id} look={agent.look} mood={dir.moodOf(agent)} size={80} label="지금 오브" /><span className="text-sm">지금 오브</span></div>
        {canManage && <div className="flex min-w-0 flex-col items-center justify-center gap-2 rounded-lg bg-muted/50 p-3">{proposal ? <Mascot seed={agent.id} look={proposal} mood={dir.moodOf(agent)} size={80} label="새 오브 미리 보기" /> : <><span aria-hidden="true" data-testid="orb-empty-slot" className="flex size-20 items-center justify-center rounded-full border-2 border-dashed border-border text-2xl text-muted-foreground">?</span><span className="text-xs text-pretty text-muted-foreground">모델에게 위임하면 여기에 보여요</span></>}<span className="text-sm">새 오브</span></div>}
      </div>
      {canManage && <>
        <div className="space-y-2"><label htmlFor="orb-prompt" className="text-sm font-medium">어떻게 꾸밀까요?</label><textarea id="orb-prompt" value={prompt} onChange={e => changePrompt(e.target.value)} maxLength={300} rows={2} disabled={busy} placeholder="벚꽃색에 왕관 쓴 졸린 오브" className="w-full min-w-0 rounded-md border bg-background p-3 text-sm" /><p className="text-right text-xs text-muted-foreground">{prompt.length}/300</p></div>
        <div className="flex flex-wrap gap-2">{LOOK_EXAMPLES.map(example => <Button key={example} variant="outline" size="sm" disabled={busy} className="h-auto max-w-full whitespace-normal text-left" onClick={() => changePrompt(example)}>{example}</Button>)}</div>
        <div className="space-y-2"><label htmlFor="orb-brain" className="text-sm font-medium">모델 고르기</label><NativeSelect id="orb-brain" value={brain} onChange={e => { setBrain(e.target.value); setProposal(null); setMessage(""); }} disabled={busy} className="w-full"><NativeSelectOption value="" disabled={defaultBlocked}>에이전트 모델 ({agent.brain}){defaultBlocked ? " (쓸 수 없는 종류)" : ""}</NativeSelectOption>{usableBrains.map(b => <NativeSelectOption key={b.name} value={b.name} disabled={!canChatWithoutTools(b)}>{b.label || b.name}{b.kind === "fake" ? " (시험용)" : ""}{!canChatWithoutTools(b) ? " (쓸 수 없는 종류)" : ""}</NativeSelectOption>)}</NativeSelect>{brainsRead && !usableBrains.some(canChatWithoutTools) && <p className="text-xs text-pretty text-warn"><span aria-hidden="true">▲</span> {NEED_TOOL_BLOCK_BRAIN} <a href="#/brains" className="font-medium underline">모델 화면으로 가기</a></p>}{brains.error && <p className="text-xs text-muted-foreground">모델 목록을 읽지 못했어요. 에이전트 모델을 확인하거나 다시 읽어 주세요.</p>}</div>
        {/* 「모델에게 위임」은 맨 오른쪽, 꺼진 버튼의 이유는 버튼 줄 아래 오른쪽 한 줄(ORB-316 K-50 · ORB-294 S43). */}
        <FormActions><Button variant="outline" disabled={busy} onClick={() => void act("reset")}>기본으로</Button><Button variant="secondary" disabled={busy || !proposal} aria-describedby={idleWhy ? "orb-why" : undefined} onClick={() => void act("apply")}>적용</Button><Button variant="outline" disabled={busy || !prompt.trim() || (!brain && defaultBlocked)} aria-describedby={idleWhy ? "orb-why" : undefined} onClick={() => void act("suggest")}>{busy ? "처리 중…" : proposal ? "다시 위임" : "모델에게 위임"}</Button>
          <Why id="orb-why" why={idleWhy} /></FormActions>
      </>}
      {failed && message
        ? <p role="alert" className="break-words text-sm text-destructive"><StatusIcon status="failed" /> {message}</p>
        : canManage && <p role="status" aria-live="polite" className="break-words text-sm text-muted-foreground">{message || "미리 보기는 저장되지 않아요. 적용하면 모든 화면에서 바뀌어요."}</p>}
    </div>
  </Section>;
}
