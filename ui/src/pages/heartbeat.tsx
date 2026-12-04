// 하트비트 - 모두 멈춤(ESTOP), 프로젝트마다 "누가 제어 중"(담당 에이전트·지금 도는 실행·마지막 깨움), 최근 깨움(wake) 표, 정기 점검.
// 사람 없이 코드를 돌리는 일(자동 검사·위임·정책 명령)은 격리 실행 장소나 적용된 허용 카드가 있을 때만 - 건너뛴 이유를 그대로 보인다.
import { absTime, span } from "@/lib/format";
import { useState } from "react";
import { CalendarClock, HeartPulse, OctagonPause, Play, Plus, Power, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ActionButton, Actor, AgentChip, CodeHint, EmptyState, ErrorState, Field, FormActions, IdChip, ListGroup, ListRow, StatusStrip, NeedBox, NeedButtons, Notice, PageHeader, PageSkeleton, PowerActionButton, Section, StateBadge, Tone, When, Why, jumpToForm } from "@/components/common";
import { NEED_PROJECT, routineNeed } from "@/lib/empty";
import { useActivity } from "@/hooks/use-activity";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { api, enc, post } from "@/lib/api";
import type { StateMeta, ToneName } from "@/lib/labels";
import { hideCodes, outcomeLabel, runKindLabel } from "@/lib/run-text";
import { proposedWake, startCardNow, wakeLine, wakeTitle, wakeWho } from "@/lib/pickup";
import { SHARED_STATUS, STATE, VIEW_ONLY_REASON, enabledStatus } from "@/lib/labels";
import { bumpChange, sessionStore, useStore } from "@/lib/store";
import { firstWhy } from "@/lib/form-why";
import type { Run } from "@/lib/types";
import { josa } from "@/lib/plain";
import { wakeConfirm } from "@/lib/confirm";

type Estop = { on: boolean; broken: boolean; by: string | null; at: string | null; reason: string | null; problem: string | null; brokenId?: string | null };
type Unattended = { ok: boolean; isolated: boolean; allowLocal: boolean; reason: string };
type Control = {
  id: string;
  name: string;
  repos: number;
  watchBranches: string[];
  lead: { id: string; name: string; status: string; holds: string[]; autoPickup: boolean; autoStart: boolean; reviewBrain: string | null } | null;
  unattended: Unattended;
  /** docker 엔진이 되는지 - true/false 는 실행 장소 확인 결과, null 은 확인 전·모름(통과로 보지 않는다). */
  dockerEngine: boolean | null;
  currentRun: Run | null;
  lastWakeAt: string | null;
  stoppedPickup?: { count: number; first: { id: string; title: string } } | null;
  strikes: number;
  cooldownUntil: string | null;
};
type Wake = {
  id: string;
  target?: Record<string, unknown> | null;
  agentId: string | null;
  projectId: string | null;
  source: string;
  work: string;
  reason: string;
  status: string;
  coalesced: number;
  runId: string | null;
  skipReason: string | null;
  outcome: string | null;
  error: string | null;
  attempt: number;
  trigger: "auto" | "human";
  at: string;
};
type TickInfo = { intervalSec: number | null; nextAt: string | null; running: boolean; skipped: number; last: { at?: string; queued?: number; claimed?: number; errors?: string[] } | null };
type Overview = { estop: Estop; tick: TickInfo; projects: Control[]; wakes: Wake[] };
type RoutineResult = { outcome: string; summary: string; problems: string[]; at: string };
type Routine = { id: string; projectId: string; kind: string; schedule: string; coalesce: boolean; command: string | null; enabled: boolean; lastAt: string | null; nextAt: string | null; lastResult: RoutineResult | null };

const WAKE_STATE: Record<string, StateMeta> = {
  queued: { sym: "◌", text: "대기", tone: "info" },
  proposed: SHARED_STATUS.open,
  // ORB-537-9: 낸 시작 카드가 열림·답함 목록에 없으면 결정 대기가 아니다(조용한 표지), 목록을 못 읽었으면 모름(확인 전)
  proposedClosed: { sym: "⊣", text: "지난 일", tone: "muted" },
  proposedUnknown: { sym: "○", text: "확인 전", tone: "muted" },
  startQueued: { sym: "◌", text: "시작 대기", tone: "info" },
  claimed: SHARED_STATUS.running,
  coalesced: { sym: "≡", text: "합쳐짐", tone: "muted" },
  skipped: { sym: "↷", text: "건너뜀", tone: "warn" },
  done: STATE.succeeded!,
  held: SHARED_STATUS.held,
  failed: SHARED_STATUS.failed,
};
const TICK_STATE = { idle: SHARED_STATUS.idle, running: SHARED_STATUS.running, stopped: { ...SHARED_STATUS.blocked, text: "모두 멈춤" } };
const SKIP: Record<string, string> = {
  no_isolated_executor: "무인 실행 조건이 없어 건너뛰었어요. 검사는 사람이 시작해 주세요.",
  no_project: "프로젝트가 없어졌어요",
  ESTOP: "모두 멈춤 중이라 건너뛰었어요",
  superseded: "더 새 변경이 와서 건너뛰었어요",
  stale: "그 사이 이슈가 바뀌었어요",
  "no-worker": "위임할 담당이 아직 없어요",
  agent_unavailable: "담당 에이전트가 쉬는 중이에요",
  auto_pickup_off: "'새 이슈 스스로 가져오기'가 꺼져 있어요",
  routine_off: "정기 점검이 꺼졌어요",
  repo_gone: "저장소가 프로젝트에서 빠졌어요",
  waiting_on: "먼저 끝나야 할 이슈가 있어 기다려요",
  repo_unset: "어느 저장소 일인지 정해지지 않아 건너뛰었어요",
  stopped_by_person: "사람이 멈춰서 자동으로 다시 시작하지 않아요",
  overlap: "앞 실행과 겹쳐 건너뛰었어요",
  coalesced: "앞 실행에 합쳤어요",
  ADMISSION_MISSING: "시작 전에 필요한 확인을 준비하지 못했어요",
  ADMISSION_ERROR: "시작 전 확인에 실패했어요",
};
const KIND: Record<string, string> = { deps: "의존성", secrets: "비밀 스캔", docs: "문서", custom: "정책 명령" };

export function unattendedTone(u: Unattended, dockerEngine: boolean | null | undefined): { tone: ToneName; sym: string; text: string } {
  // 격리 배지는 docker 엔진이 되는 것이 확인됐을 때만 - 안 되면 경고, 모르면 확인 전으로 보인다(모름을 통과처럼 보이지 않는다).
  if (u.isolated && dockerEngine === true) return { ...SHARED_STATUS.enabled, text: "격리 실행 환경에서 무인 실행" };
  if (u.isolated && dockerEngine === false) return { tone: "warn", sym: "!", text: "docker 엔진이 안 돼요 - 격리 실행 환경에서 못 돌아요" };
  if (u.isolated) return { tone: "muted", sym: "?", text: "격리 실행 환경 · docker 엔진 확인 전" };
  if (u.allowLocal) return { tone: "warn", sym: "!", text: "이 PC 무인 실행 허용(격리 아님)" };
  return { ...SHARED_STATUS.disabled, text: "무인 실행 꺼짐 · 변경은 알림만" };
}

/** 격리 장소인데 docker 엔진을 아직 모르거나 안 될 때 할 일(ORB-329 덧붙임 2) - 실행 장소 화면의 「검진」이 엔진을 확인한다. */
export const ISOLATED_CHECK_TEXT = "실행 환경에서 docker 엔진 연결을 확인해 주세요. 연결되면 '격리 실행 환경에서 무인 실행'으로 표시돼요.";
/** 검진은 전체 owner 만 된다(서버 mustOwner) - 그 밖의 사람에게는 누구에게 부탁할지(Codex 델타). */
export const ISOLATED_CHECK_ASK = "docker 엔진 연결을 아직 확인하지 못했어요. 전체 owner에게 연결 확인을 부탁해 주세요.";

/** 격리 장소도 무인 허용도 없을 때 할 일(ORB-273 - 이유가 title 에만 있었다): 글 + 「실행 장소」·「무인 실행 허용 요청」(그 프로젝트 화면). */
export const NO_UNATTENDED_TEXT = "무인 실행 조건이 없어요. 새 변경은 알리기만 하고 검사는 사람이 시작해요.";
export function NoUnattendedNext({ projectId, showEnvironment = true }: { projectId: string | null; showEnvironment?: boolean }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      {showEnvironment && <a href="#/exec" className="inline-flex min-h-6 items-center font-medium text-primary hover:underline">실행 환경</a>}
      {projectId && (
        <a href={`#/projects/${enc(projectId)}`} className="inline-flex min-h-6 items-center font-medium text-primary hover:underline">무인 실행 허용 요청</a>
      )}
    </span>
  );
}

export function EstopPanel({ estop, onChanged }: { estop: Estop; onChanged: () => void }) {
  const [reason, setReason] = useState("");
  // 풀기는 이 PC 전체의 자동 실행을 다시 켜는 일이라 owner 만(서버도 403) - 다른 사람에게는 버튼 대신 안내만.
  const session = useStore(sessionStore);
  const canRelease = session !== null && session.person.role === "owner";
  const canStop = session !== null && session.person.role !== "viewer";
  if (estop.on)
    return (
      <section className="surface flex flex-col gap-4 bg-bad-soft/60 p-5 ring-2 ring-bad/40 sm:flex-row sm:items-center" aria-live="polite">
        <OctagonPause className="size-10 shrink-0 text-bad" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold text-bad">모두 멈춤 중</h2>
          <p className="mt-1 text-sm text-pretty">새 자동 실행(검사·위임·정기 점검)을 시작하지 않아요. 사람이 시작한 위임도 새로 시작하지 않고, 이미 돌고 있으면 검사 전에 멈춰요. 배포도 받거나 적용하지 않아요. 사람이 직접 누르는 검사·리뷰는 그대로 돼요.</p>
          {estop.broken && <p className="mt-1 text-sm text-bad">{estop.problem ?? "모두 멈춤 표시를 읽지 못해 멈춘 것으로 봐요."}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {estop.reason && <span className="min-w-0 break-words">이유: {estop.reason}</span>}
            {estop.by && <Actor actor={estop.by} size={18} />}
            <When iso={estop.at} />
          </div>
        </div>
        {canRelease ? (
        <ActionButton
          variant="outline"
          onAct={(f: { at: string | null; broken: boolean; brokenId?: string | null }) => post("/api/heartbeat/estop", { on: false, seenAt: f.at, ...(f.broken ? { seenBroken: true, seenBrokenId: f.brokenId } : {}) })}
          freeze={() => ({ at: estop.at, broken: estop.broken, brokenId: estop.brokenId })}
          changed={(f) => f.at !== estop.at || f.broken !== estop.broken || f.brokenId !== estop.brokenId}
          confirmTitle="다시 돌릴까요?"
          confirm={estop.broken ? "읽지 못한 모두 멈춤 표시를 지우면 다음 확인부터 자동 실행(검사·위임·정기 점검)과 기다리던 위임을 다시 시작하고 배포도 다시 돼요. 표시 안의 내용은 읽지 못한 상태예요." : "다시 돌리면 다음 확인부터 자동 실행(검사·위임·정기 점검)과 기다리던 위임을 다시 시작하고 배포도 다시 돼요."}
          confirmLabel="다시 돌리기"
          ok="다시 돌기 시작했어요"
          after={onChanged}
          className="rounded-md"
        >
          <Play /> 다시 돌리기
        </ActionButton>
        ) : (
          <p className="text-xs text-muted-foreground sm:max-w-48">다시 돌리기는 owner 만 할 수 있어요.</p>
        )}
      </section>
    );
  return (
    <section className="surface flex flex-col gap-4 p-5 sm:flex-row sm:items-end">
      <div className="min-w-0 flex-1">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Power className="size-4 text-muted-foreground" aria-hidden="true" /> 모두 멈춤
        </h2>
        <p className="mt-1 text-sm text-pretty text-muted-foreground">누르면 이 PC 의 Orbit 이 새 자동 실행·위임(사람이 시작한 것도)·배포를 바로 멈춰요. 「다시 돌리기」를 누르면 다시 돌아요.</p>
        <Field label="멈추는 이유(선택)" htmlFor="estop-reason">
        <Input id="estop-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="예: 배포 중이라 잠깐" className="max-w-md" /></Field>
      </div>
      {/* 꺼진 이유 줄이 가로 칸(sm:flex-row)의 셋째 칸으로 붙어 설명 칸 폭을 0 으로 밀었다(ORB-316 I-15, viewer) - 버튼과 이유를 한 묶음(FormActions)에 넣고 폭을 묶는다 */}
      <FormActions className="shrink-0 sm:max-w-64">
      <ActionButton
        onAct={(r: string) => post("/api/heartbeat/estop", { on: true, reason: r === "" ? undefined : r })}
        freeze={() => reason.trim()}
        changed={() => estop.on}
        disabled={!canStop}
        title={canStop ? undefined : VIEW_ONLY_REASON}
        disabledReason={VIEW_ONLY_REASON}
        confirmTitle="모두 멈출까요?"
        confirm="새 자동 실행(검사·위임·정기 점검)과 사람이 시작한 위임을 시작하지 않아요. 이미 도는 위임은 검사 전에 멈추고, 그 밖에 이미 도는 실행은 끝까지 가요. 배포도 멈춰요 - 배포 카드를 받거나 적용할 수 없어요."
        confirmLabel="모두 멈춤"
        danger
        variant="destructive"
        size="lg"
        ok="모두 멈췄어요"
        after={() => {
          setReason("");
          onChanged();
        }}
        className="h-12 rounded-md px-6 text-base font-semibold"
      >
        <OctagonPause /> 모두 멈춤
      </ActionButton>
      </FormActions>
    </section>
  );
}

function ControlRow({ c, onChanged }: { c: Control; onChanged: () => void }) {
  const u = unattendedTone(c.unattended, c.dockerEngine);
  const lead = c.lead;
  const cooling = c.cooldownUntil !== null && Date.parse(c.cooldownUntil) > Date.now();
  // 쉬는 시각은 어느 갈래에서나 줄에 쓴다 - 사람이 깨운 일은 쉬는 중에도 돌아서 '도는 중 + 쉬는 중'이 실제로 생기고, 풍선말(title)에만 두면 키보드·터치로는 못 본다
  const coolText = cooling ? `${absTime(c.cooldownUntil!)}까지 쉬는 중` : "";
  // 깨우기는 그 프로젝트의 결정 권한(서버 wake 의 mustApprove, ORB-299)
  const wakeWhy = usePermit().why("decide", c.id);
  const wakeDisabledReason = lead === null ? "담당이 없어서 깨울 수 없어요" : c.repos === 0 ? "저장소가 없어서 깨울 수 없어요" : wakeWhy;
  const runText = c.currentRun ? `${runKindLabel(c.currentRun)} 도는 중${c.strikes > 0 ? ` · 연속 실패 ${c.strikes}` : ""}${cooling ? ` · ${coolText}` : ""}`
    : c.strikes > 0 ? `연속 실패 ${c.strikes}${cooling ? ` · ${coolText}` : ""}` : cooling ? coolText : "실행 중인 일 없음";
  const repoText = c.repos === 0 ? "저장소 없음 · 지켜볼 branch 없음"
    : `저장소 ${c.repos}개 · ${c.watchBranches.length > 0 ? `지켜보는 branch ${c.watchBranches.join(", ")}` : "지켜볼 branch 없음"}`;
  return (
    <div>
      <ListRow twoLine wrapTitle title={<a href={`#/projects/${enc(c.id)}`} className="inline-flex min-h-6 items-center hover:underline">{c.name}</a>}
        meta={<span title={`${lead?.name ?? "담당 없음"} · ${runText} · ${repoText}`}>
          <span className="flex min-w-0 flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
            {lead ? <AgentChip id={lead.id} size={20} className="min-h-6" wrapName /> : "담당 없음"}
            <span>{runText}</span><span className="min-w-0">{repoText}</span>
          </span>
        </span>}
        badges={<Tone tone={u.tone}><span aria-hidden="true">{u.sym}</span>{u.text}</Tone>}
        time={<When iso={c.lastWakeAt} />} action={<>
      {lead && c.repos > 0 ? (
        <ActionButton
          disabled={wakeDisabledReason !== null}
          disabledReason={wakeDisabledReason}
          onAct={() => post(`/api/agents/${enc(lead.id)}/wake`, { reason: "사람이 깨움" })}
          confirmTitle={`${lead.name}${josa(lead.name, "을", "를")} 깨울까요?`}
          confirm={wakeConfirm(c.unattended.isolated)}
          confirmLabel="깨우기"
          ok="깨웠어요 - 다음 확인에 돌아요"
          after={onChanged}
          size="sm"
          variant="outline"
          className="rounded-md"
        >
          <HeartPulse /> 깨우기
        </ActionButton>
      ) : <Button size="sm" variant="outline" disabled><HeartPulse /> 깨우기</Button>}
      </>} />
      {(!lead || c.repos === 0) && <Why why={wakeDisabledReason} className="px-3 pb-2 text-right" />}
      {c.stoppedPickup && (
        <p className="px-3 pb-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
          사람이 멈춘 이슈 {c.stoppedPickup.count}건은 자동으로 다시 시작하지 않아요 - 다시 위임하면 시작해요.{" "}
          <a href={`#/work/${enc(c.stoppedPickup.first.id)}`} className="inline-flex min-h-6 items-center text-primary underline">{c.stoppedPickup.first.title}</a>
        </p>
      )}
      {/* 무인 실행이 꺼진 프로젝트는 그 줄에서 바로 다음 길(실행 환경 · 그 프로젝트의 무인 실행 허용 요청) - ORB-273 */}
      {!c.unattended.isolated && !c.unattended.allowLocal && <p className="px-3 pb-2 text-xs text-muted-foreground"><NoUnattendedNext projectId={c.id} showEnvironment={false} /></p>}
    </div>
  );
}

function WakeRow({ w }: { w: Wake }) {
  const dir = useDir();
  // 무인 실행 조건이 없어 건너뛴 깨움은 이유 글과 다음 길(실행 환경 · 그 프로젝트의 무인 실행 허용 요청)을 펼치지 않아도 보인다(ORB-273)
  const noUnattended = w.skipReason === "no_isolated_executor";
  const skip = w.skipReason && !noUnattended ? (SKIP[w.skipReason] ?? w.skipReason) : null;
  const detail = w.status === "failed" ? w.error : null;
  let line = wakeLine(w);
  if (w.work === "pickup" && line.state === "done" && w.runId === null) {
    // ORB-537-9: 깨움 기록은 그때 결과라, 시작 카드는 디렉터리의 열린·답한 목록과 대조해 지금도 결정을 기다릴 때만 결정 대기로
    if (w.outcome === "proposed") line = proposedWake(line, startCardNow(w.target, dir.approvals, dir.countReady.approvals));
    else line.state = w.outcome === "queued" ? "startQueued" : "skipped";
  }
  const who = wakeWho(w);
  const title = wakeTitle(who.work, w.work, hideCodes(w.reason));
  const code = line.reasonCode ?? line.code ?? w.skipReason;
  return (
    <div>
      <ListRow title={title} titleText={title} wrapTitle
        meta={<span className="inline-flex flex-wrap items-center gap-2">{who.source}{w.projectId && <span>{dir.projectOf(w.projectId)?.name ?? "프로젝트 확인 못 함"}</span>}{w.agentId && <AgentChip id={w.agentId} size={20} className="min-h-6" />}{line.text && <span title={code === "proposed" ? code : undefined}>{line.text}</span>}{w.coalesced > 0 && <span>{w.coalesced}번 합침</span>}{w.runId && <IdChip id={w.runId} max="6rem" className="min-h-6" />}</span>}
        badges={<><StateBadge k={line.state} table={WAKE_STATE} /><CodeHint code={code === "proposed" && line.text ? null : code} /></>}
        time={<When iso={w.at} />} action={line.link ? <Button size="sm" variant="ghost" asChild><a href={line.link.href}>{line.link.text}</a></Button> : undefined} />
      {noUnattended && <p className="px-3 pb-2 text-xs break-words">{SKIP.no_isolated_executor} <NoUnattendedNext projectId={w.projectId} /></p>}
      {/* 막힘·실패는 이유와 풀러 가는 길을 접지 않는다 - 건너뜀처럼 볼 일이 적은 이유만 접는다 */}
      {(skip || detail || line.reason) && (w.status === "failed" || line.state === "held" || line.steps.length > 0
        ? <div className="px-3 pb-2 text-xs"><p className="break-words">{skip} {detail} {line.reason}</p>{line.steps.map((step) => <a key={step.href} href={step.href} className="mr-2 inline-block min-h-6 text-primary underline">{step.text}</a>)}</div>
        : <details className="px-3 text-xs"><summary className="min-h-6 cursor-pointer">이유 보기</summary><p className="break-words">{skip} {detail} {line.reason}</p></details>)}
    </div>
  );
}

const DAYS = ["일", "월", "화", "수", "목", "금", "토"];
const hhmm = (min: number): string => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

/**
 * 정기 점검 일정(5칸 cron)을 사람 말로. 서버(src/heartbeat/cron.ts)는 시각을 UTC 로 해석하므로 글에 UTC 를 밝히고,
 * 이 PC 시간대가 UTC 와 다르면 이 PC 시각(요일이 넘어가면 그 요일)을 덧붙인다. offsetMin 은 UTC 보다 앞선 분(한국 +540) - 기본은 이 PC.
 */
export function scheduleText(schedule: string, offsetMin = -new Date().getTimezoneOffset()): string {
  const parts = schedule.trim().split(/\s+/);
  if (parts.length === 5 && /^\d+$/.test(parts[0]!) && /^\d+$/.test(parts[1]!) && Number(parts[0]) < 60 && Number(parts[1]) < 24) {
    const utc = Number(parts[1]) * 60 + Number(parts[0]);
    const shifted = utc + offsetMin;
    const dayShift = Math.floor(shifted / 1440);
    const local = hhmm(((shifted % 1440) + 1440) % 1440);
    if (parts.slice(2).join(" ") === "* * *") return `매일 ${hhmm(utc)} UTC${offsetMin === 0 ? "" : `(이 PC 시간 ${local})`}`;
    const dow = Number(parts[4]);
    const day = DAYS[dow];
    if (parts[2] === "*" && parts[3] === "*" && day) return `매주 ${day}요일 ${hhmm(utc)} UTC${offsetMin === 0 ? "" : `(이 PC 시간 ${DAYS[(((dow + dayShift) % 7) + 7) % 7]}요일 ${local})`}`;
  }
  return "정해 둔 일정";
}

function RoutineRow({ r, onChanged }: { r: Routine; onChanged: () => void }) {
  const dir = useDir();
  // 정기 점검 켜기·끄기는 그 프로젝트 관리(서버 mustManage, ORB-299)
  const routineWhy = usePermit().why("manage", r.projectId);
  const res = r.lastResult;
  const resultCode = res?.summary === "PASS" || res?.summary === "diagnosed" ? res.summary : null;
  return (
    <div>
      <ListRow wrapTitle title={KIND[r.kind] ?? "정기 점검"} meta={<span className="inline-flex flex-wrap items-center gap-2">{dir.projectOf(r.projectId)?.name ?? "프로젝트 확인 못 함"} · {scheduleText(r.schedule)}{res && <span className={res.problems.length > 0 ? "text-warn" : undefined}>{resultCode === null ? hideCodes(res.summary) : outcomeLabel(resultCode)}</span>}<CodeHint code={r.schedule} title="정기 점검 일정(UTC)" /></span>}
        badges={<><StateBadge k={enabledStatus(r.enabled)} table={SHARED_STATUS} /><CodeHint code={resultCode} title="점검 결과 코드" /></>}
        time={<When iso={r.nextAt} prefix="다음 " />} action={<>
        <PowerActionButton enabled={r.enabled}
          disabled={routineWhy !== null}
          onAct={() => api("PATCH", `/api/routines/${enc(r.id)}`, { enabled: !r.enabled })}
          confirm={!r.enabled && r.kind === "custom" ? "정책 명령은 저장소 코드를 내 권한으로 돌려요. 무인 실행 조건(격리 실행 환경·허용 카드)이 있을 때만 돌아요." : undefined}
          confirmLabel="켜기"
          ok={r.enabled ? "껐어요" : "켰어요"}
          after={onChanged}
        />
        </>} />
      {r.command && <p className="px-3 text-xs"><CodeHint code={r.command} title="고정한 정책 명령" /></p>}
      {/* 찾은 문제는 풍선말이 아니라 줄 아래에 - 키보드·터치로도 볼 수 있다 */}
      {res && res.problems.length > 0 && <details className="px-3 pb-2 text-xs text-muted-foreground"><summary className="min-h-6 cursor-pointer">찾은 문제 {res.problems.length}건 보기</summary><ul className="mt-1 list-disc space-y-0.5 pl-4">{res.problems.map((p, i) => <li key={i} className="break-words">{hideCodes(p)}</li>)}</ul></details>}
      <Why why={routineWhy} className="text-right" />
    </div>
  );
}

function AddRoutine({ onChanged }: { onChanged: () => void }) {
  const dir = useDir();
  const manageable = usePermit().projectsFor("manage"); // 정기 점검은 프로젝트 owner·전체 owner 만(서버 mustManage)
  const [pickedProject, setProjectId] = useState("");
  const availableProjects = dir.projects.filter((p) => manageable.includes(p.id));
  const projectId = pickedProject || (availableProjects.length === 1 ? availableProjects[0]!.id : "");
  const [kind, setKind] = useState("deps");
  const [schedule, setSchedule] = useState("0 9 * * 1");
  const [command, setCommand] = useState("");
  const cmds = useApi<{ commands: string[] }>(projectId && kind === "custom" ? `/api/routines?projectId=${enc(projectId)}` : null);
  const commands = cmds.data?.commands ?? [];
  // 꺼진 「더하기」의 이유(ORB-265)
  const addWhy = firstWhy([projectId === "", "프로젝트를 골라 주세요"], [schedule.trim() === "", "일정을 적어 주세요(분 시 일 월 요일)"], [kind === "custom" && command === "", commands.length === 0 ? "고정한 정책 명령이 없어요 - 저장소의 정책을 먼저 고정해 주세요" : "돌릴 정책 명령을 골라 주세요"]);
  const ready = addWhy === null;
  // 프로젝트가 하나도 없으면 고를 것 없는 양식 대신 먼저 할 일과 그 길(ORB-312 7, 관측 1단계와 같은 안내)
  const need = dir.ready ? routineNeed(dir.projects) : null;
  if (need !== null)
    return (
      <div className="mt-3 secondary-actions">
        <NeedBox need={need} />
      </div>
    );
  return (
    <form className="mt-3 grid gap-3 rounded-lg bg-muted/40 p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_10rem_10rem_minmax(0,1fr)_auto] lg:items-end" onSubmit={(e) => e.preventDefault()}>
      <div className="min-w-0">
        <Field label="프로젝트" htmlFor="rt-project">
        <NativeSelect id="rt-project" value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-full">
          <NativeSelectOption value="">고르세요</NativeSelectOption>
          {availableProjects.map((p) => (
            <NativeSelectOption key={p.id} value={p.id}>
              {p.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        </Field>
      </div>
      <div>
        <Field label="종류" htmlFor="rt-kind">
        <NativeSelect id="rt-kind" value={kind} onChange={(e) => setKind(e.target.value)} className="w-full">
          {Object.entries(KIND).map(([k, label]) => (
            <NativeSelectOption key={k} value={k}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        </Field>
      </div>
      <div>
        <Field label="일정(분 시 일 월 요일, UTC)" htmlFor="rt-schedule">
        <Input id="rt-schedule" value={schedule} maxLength={100} onChange={(e) => setSchedule(e.target.value)} className="font-mono text-[13px]" />
        </Field>
      </div>
      <div className="min-w-0">
        <Field label="고정 정책의 명령(정책 명령만)" htmlFor="rt-command">
        <NativeSelect id="rt-command" value={command} onChange={(e) => setCommand(e.target.value)} className="w-full" disabled={kind !== "custom"}>
          <NativeSelectOption value="">{kind !== "custom" ? "필요 없어요" : commands.length === 0 ? "고정한 정책이 없어요" : "고르세요"}</NativeSelectOption>
          {commands.map((c) => (
            <NativeSelectOption key={c} value={c}>
              {c}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        </Field>
      </div>
      <ActionButton
        variant="outline"
        onAct={() => post("/api/routines", { projectId, kind, schedule: schedule.trim(), ...(kind === "custom" ? { command } : {}) })}
        confirm={kind === "custom" ? "정책 명령은 저장소 코드를 내 권한으로 돌려요(보안 샌드박스 아님). 무인 실행 조건(격리 실행 환경·허용 카드)이 있을 때만 돌아요." : undefined}
        confirmLabel="추가"
        ok="정기 점검을 추가했어요"
        after={onChanged}
        disabled={!ready}
        disabledReason={addWhy}
        className="rounded-md px-5"
      >
        <Plus /> 추가
      </ActionButton>
    </form>
  );
}

export function HeartbeatPage() {
  const session = useStore(sessionStore);
  const viewer = session === null || session.person.role === "viewer";
  const q = useApi<Overview>("/api/heartbeat");
  const rq = useApi<{ routines: Routine[] }>("/api/routines");
  const activity = useActivity();
  const delegations = activity.connected ? activity.runs.filter(run => run.status === "running" && run.kind === "delegate").length : 0;
  const [adding, setAdding] = useState(false);
  const dir = useDir();
  const permit = usePermit();
  // 점검 더하기 - 관리할 수 있는 프로젝트가 하나도 없으면 열지 않고 이유 한 줄(ORB-299, 서버 mustManage). 디렉터리를 읽기 전에는 단정하지 않는다.
  const addRoutineWhy = dir.ready && permit.projectsFor("manage").length === 0 ? permit.why("manage", dir.projects[0]?.id ?? null) : null;
  const refresh = () => {
    q.reload();
    rq.reload();
    bumpChange();
  };
  if (!q.data) return q.error ? <ErrorState error={q.error} onRetry={q.reload} /> : <PageSkeleton />;
  const o = q.data;
  const last = o.tick.last;
  const routines = rq.data?.routines;
  return (
    <div className="space-y-7">
      <PageHeader
        title="하트비트"
        description="에이전트가 언제 깨어나 무엇을 살폈는지 보고, 필요하면 멈춰요."
        actions={
          // 두 버튼은 한 줄, 꺼진 이유는 그 아래 오른쪽(FormActions) - 「점검 더하기」 이유는 이름을 붙여 어느 버튼 것인지 말한다(ORB-316 persons 3). 같은 말이면 한 번만.
          <FormActions>

            <Button
              disabled={addRoutineWhy !== null}
              aria-describedby={addRoutineWhy ? "routine-why-head" : undefined}
              onClick={() => {
                setAdding(true);
                setTimeout(() => jumpToForm("routines"), 0);
              }}
            >
              <CalendarClock /> 점검 추가
            </Button>
            <Why id="routine-why-head" why={addRoutineWhy !== null ? `「점검 추가」 - ${addRoutineWhy}` : null} />
          </FormActions>
        }
      />
      {q.error && <StatusStrip tone="warn" label="확인 못 함" action={<Button onClick={q.reload}>다시 읽기</Button>}>지금 하트비트 상태를 읽지 못했어요. 마지막으로 읽은 내용을 보여요.</StatusStrip>}
      {delegations > 0 && <a href="#/" className="block text-sm text-primary hover:underline">지금 · 방금 끝난 일 → 홈 (실행 중 {delegations}건)</a>}
      {/* 모두 멈춤 중에도 「지금 한 번 살피기」는 남는다 - 틱은 돌되 자동 깨우기는 건너뛰고 사람이 직접 깨운 것만 처리한다(서버 reconcile 의 claimDue) */}
      {/* ORB-536-5: 띠에 'ESTOP' 원문 표지를 두지 않는다 - 상태 표지가 이미 '모두 멈춤'을 말한다(#327 규칙) */}
      <StatusStrip state={o.estop.on ? "stopped" : o.tick.running ? "running" : "idle"} table={TICK_STATE}
        action={<>{o.estop.on && session?.person.role === "owner" && (        <ActionButton
          onAct={(f: { at: string | null; broken: boolean; brokenId?: string | null }) => post("/api/heartbeat/estop", { on: false, seenAt: f.at, ...(f.broken ? { seenBroken: true, seenBrokenId: f.brokenId } : {}) })}
          freeze={() => ({ at: o.estop.at, broken: o.estop.broken, brokenId: o.estop.brokenId })}
          changed={(f) => f.at !== o.estop.at || f.broken !== o.estop.broken || f.brokenId !== o.estop.brokenId}
          confirmTitle="다시 돌릴까요?"
          confirm={o.estop.broken ? "읽지 못한 모두 멈춤 표시를 지우면 다음 확인부터 자동 실행(검사·위임·정기 점검)과 기다리던 위임을 다시 시작하고 배포도 다시 돼요. 표시 안의 내용은 읽지 못한 상태예요." : "다시 돌리면 다음 확인부터 자동 실행(검사·위임·정기 점검)과 기다리던 위임을 다시 시작하고 배포도 다시 돼요."}
          confirmLabel="다시 돌리기"
          ok="다시 돌기 시작했어요"
          after={refresh}
          variant="outline"
          className="rounded-md"
        >
          <Play /> 다시 돌리기
        </ActionButton>)}<ActionButton onAct={() => post("/api/heartbeat/tick", {})} ok="한 번 살폈어요" after={refresh} size="sm" variant="outline" className="rounded-md" disabled={o.tick.running || viewer} title={viewer ? VIEW_ONLY_REASON : undefined} disabledReason={viewer ? VIEW_ONLY_REASON : "지금 도는 중이에요 - 끝나면 다시 돌릴 수 있어요"}>
              <RefreshCw /> 지금 한 번 살피기
            </ActionButton></>}>
        {last?.at ? <When iso={last.at} prefix="마지막 확인 " /> : "아직 확인한 적 없어요"} · {o.estop.on ? "다음 확인: 멈춤 중(새 자동 실행 없음)" : o.tick.nextAt ? <When iso={o.tick.nextAt} prefix="다음 확인 " /> : "자동 확인을 돌리지 않아요"}{o.tick.intervalSec !== null && ` · 간격 ${span(o.tick.intervalSec * 1000)}`}
      </StatusStrip>
      {o.projects.some((c) => !c.unattended.isolated && !c.unattended.allowLocal) && <Notice tone="warn">{NO_UNATTENDED_TEXT} <NoUnattendedNext projectId={null} /> · 프로젝트 줄의 「무인 실행 허용 요청」으로 요청할 수 있어요.</Notice>}
      {o.projects.some((c) => c.unattended.isolated && c.dockerEngine !== true) && <Notice tone="warn">{session?.person.role === "owner" ? <>{ISOLATED_CHECK_TEXT} <a href="#/exec" className="inline-flex min-h-6 items-center underline">실행 환경 보기</a></> : ISOLATED_CHECK_ASK}</Notice>}
      {last?.errors && last.errors.length > 0 && (
        <Notice tone="warn" icon={<span aria-hidden="true">!</span>}>
          지난 확인에서 오류가 있었어요: {last.errors.join(" / ")}
        </Notice>
      )}
      <Section title="프로젝트별 담당" description="프로젝트마다 담당 에이전트 하나가 지켜봐요. 담당이 없거나 쉬는 중이면 지켜보지 않아요.">
        {o.projects.length === 0 ? (
          <EmptyState compact title="아직 지켜볼 프로젝트가 없어요" hint="저장소를 붙이고 담당 에이전트를 두면 여기서 돌기 시작해요." action={<span className="secondary-actions contents"><NeedButtons actions={NEED_PROJECT.actions} /></span>} />
        ) : (
          <ListGroup>
            {o.projects.map((c) => (
              <ControlRow key={c.id} c={c} onChanged={refresh} />
            ))}
          </ListGroup>
        )}
      </Section>
      <Section
        title="정기 점검"
        id="routines"
        description="정기 점검은 의존성, 비밀, 문서를 읽기만 해요. 검사 명령은 무인 실행 조건이 있을 때만 돌아요. 놓친 실행은 몰아서 돌리지 않아요."
        action={
          adding ? (
            <Button size="sm" variant="ghost" className="rounded-md" onClick={() => setAdding(false)}>
              닫기
            </Button>
          ) : undefined
        }
       
      >
        <details className="text-xs text-muted-foreground"><summary className="min-h-6 cursor-pointer">일정 시간대 안내</summary><Why why="정기 점검 일정은 UTC 기준이에요. 다음 확인 시각은 이 PC 시간대로 보여요." /></details>
        <Why id="routine-why" why={addRoutineWhy} className="px-3 pb-2" />
        {rq.error && routines && <StatusStrip tone="warn" label="확인 못 함" action={<Button onClick={rq.reload}>다시 읽기</Button>}>정기 점검을 다시 읽지 못했어요. 마지막으로 읽은 내용을 보여요.</StatusStrip>}
        {!routines ? (rq.error ? <ErrorState error={rq.error} onRetry={rq.reload} /> : <PageSkeleton />) : routines.length === 0 && !adding ? (
          <EmptyState compact title="정기 점검이 없어요" hint="매주 의존성·비밀·문서를 살펴보게 해 보세요." action={<Button size="sm" variant="outline" className="rounded-md" disabled={addRoutineWhy !== null} aria-describedby={addRoutineWhy ? "routine-why" : undefined} onClick={() => { setAdding(true); setTimeout(() => jumpToForm("routines"), 0); }}><CalendarClock /> 점검 추가</Button>} />
        ) : (
          <ListGroup>
            {routines.map((r) => (
              <RoutineRow key={r.id} r={r} onChanged={refresh} />
            ))}
          </ListGroup>
        )}
        {adding && (
          <div className="px-2">
            <AddRoutine
              onChanged={() => {
                setAdding(false);
                refresh();
              }}
            />
          </div>
        )}
      </Section>
      <Section title={`최근 깨움 ${o.wakes.length}건`} description="깨운 까닭(출처)·한 일·건너뛴 이유를 그대로 남겨요.">
        {o.wakes.length === 0 ? (
          <EmptyState compact title="아직 깨운 적이 없어요 - 조용한 하루예요" hint="새 커밋·할 일·정기 점검이 오면 여기에 남아요." />
        ) : (
          <ListGroup>
            {o.wakes.map((w) => (
              <WakeRow key={w.id} w={w} />
            ))}
          </ListGroup>
        )}
      </Section>
      <EstopPanel estop={o.estop} onChanged={refresh} />
    </div>
  );
}
