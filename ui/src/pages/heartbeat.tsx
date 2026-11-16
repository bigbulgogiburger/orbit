// 하트비트 — 모두 멈춤(ESTOP), 프로젝트마다 "누가 제어 중"(담당 에이전트·지금 도는 실행·마지막 깨움), 최근 깨움(wake) 표, 정기 점검.
// 사람 없이 코드를 돌리는 일(자동 검사·위임·정책 명령)은 격리 실행 장소나 적용된 허용 카드가 있을 때만 — 건너뛴 이유를 그대로 보인다.
import { absTime, span } from "@/lib/format";
import { useState } from "react";
import { CalendarClock, HeartPulse, OctagonPause, Play, Plus, Power, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ActionButton, Actor, AgentChip, CodeHint, EmptyState, ErrorState, FormActions, IdChip, NeedBox, NeedButtons, Notice, PageHeader, PageSkeleton, Section, StateBadge, Tone, When, Why, jumpToForm } from "@/components/common";
import { NEED_PROJECT, routineNeed } from "@/lib/empty";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { api, enc, post } from "@/lib/api";
import type { StateMeta, ToneName } from "@/lib/labels";
import { runKindLabel } from "@/lib/run-text";
import { wakeLine, wakeWho } from "@/lib/pickup";
import { VIEW_ONLY_REASON } from "@/lib/labels";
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
  /** docker 엔진이 되는지 — true/false 는 실행 장소 확인 결과, null 은 확인 전·모름(통과로 보지 않는다). */
  dockerEngine: boolean | null;
  currentRun: Run | null;
  lastWakeAt: string | null;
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
  claimed: { sym: "●", text: "도는 중", tone: "brand" },
  coalesced: { sym: "≡", text: "합쳐짐", tone: "muted" },
  skipped: { sym: "↷", text: "건너뜀", tone: "warn" },
  done: { sym: "✓", text: "끝", tone: "ok" },
  held: { sym: "◇", text: "보류", tone: "warn" }, // 끝났지만 막혀 멈춘 깨우기(결과 '<…>:hold') — ✓ 끝으로 보이지 않게(ORB-288)
  failed: { sym: "✕", text: "실패", tone: "bad" },
};
const SKIP: Record<string, string> = {
  no_isolated_executor: "격리 실행 장소도 무인 허용 카드도 없어요 — 검사는 사람이 누르세요",
  no_project: "프로젝트가 없어졌어요",
  ESTOP: "모두 멈춤 중이라 건너뛰었어요",
  superseded: "더 새 변경이 와서 건너뛰었어요",
  stale: "그 사이 일감이 바뀌었어요",
  "no-worker": "맡길 일꾼이 아직 없어요",
  agent_unavailable: "담당 에이전트가 쉬는 중이에요",
  auto_pickup_off: "일감 집기가 꺼졌어요",
  routine_off: "정기 점검이 꺼졌어요",
  repo_gone: "저장소가 프로젝트에서 빠졌어요",
  overlap: "앞 실행과 겹쳐 건너뛰었어요",
  coalesced: "앞 실행에 합쳤어요",
  ADMISSION_MISSING: "필수 입장 검사가 아직 붙지 않았어요",
  ADMISSION_ERROR: "입장 검사가 실패했어요",
};
const KIND: Record<string, string> = { deps: "의존성", secrets: "비밀 스캔", docs: "문서", custom: "정책 명령" };

export function unattendedTone(u: Unattended, dockerEngine: boolean | null | undefined): { tone: ToneName; sym: string; text: string } {
  // 격리 배지는 docker 엔진이 되는 것이 확인됐을 때만 — 안 되면 경고, 모르면 확인 전으로 보인다(모름을 통과처럼 보이지 않는다).
  if (u.isolated && dockerEngine === true) return { tone: "ok", sym: "◆", text: "격리 장소에서 무인 실행" };
  if (u.isolated && dockerEngine === false) return { tone: "warn", sym: "!", text: "docker 엔진이 안 돼요 — 격리 장소에서 못 돌아요" };
  if (u.isolated) return { tone: "muted", sym: "?", text: "격리 장소 · docker 엔진 확인 전" };
  if (u.allowLocal) return { tone: "warn", sym: "!", text: "무인 로컬 실행 허용(격리 아님)" };
  return { tone: "muted", sym: "—", text: "무인 실행 꺼짐 · 변경은 알림만" };
}

/** 격리 장소인데 docker 엔진을 아직 모르거나 안 될 때 할 일(ORB-329 덧붙임 2) — 실행 장소 화면의 「검진」이 엔진을 확인한다. */
export const ISOLATED_CHECK_TEXT = "실행 장소 화면에서 「검진」을 누르면 docker 엔진을 확인해요 — 되면 '격리 장소에서 무인 실행'으로 바뀌어요.";
/** 검진은 전체 owner 만 된다(서버 mustOwner) — 그 밖의 사람에게는 누구에게 부탁할지(Codex 델타). */
export const ISOLATED_CHECK_ASK = "docker 엔진을 아직 확인하지 않았어요 — 실행 장소 검진은 전체 owner 가 해요. 그분께 부탁해 주세요.";

/** 격리 장소도 무인 허용도 없을 때 할 일(ORB-273 — 이유가 title 에만 있었다): 글 + 「실행 장소」·「무인 실행 허용 요청」(그 프로젝트 화면). */
export const NO_UNATTENDED_TEXT = "격리 실행 장소도, 적용된 무인 로컬 실행 허용 카드도 없어요 — 새 변경은 알리기만 하고 검사는 사람이 눌러요.";
export function NoUnattendedNext({ projectId }: { projectId: string | null }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <a href="#/exec" className="font-medium text-primary hover:underline">실행 장소</a>
      {projectId && (
        <a href={`#/projects/${enc(projectId)}`} className="font-medium text-primary hover:underline">무인 실행 허용 요청</a>
      )}
    </span>
  );
}

export function EstopPanel({ estop, onChanged }: { estop: Estop; onChanged: () => void }) {
  const [reason, setReason] = useState("");
  // 풀기는 이 PC 전체의 자동 실행을 다시 켜는 일이라 owner 만(서버도 403) — 다른 사람에게는 버튼 대신 안내만.
  const session = useStore(sessionStore);
  const canRelease = session !== null && session.person.role === "owner";
  const canStop = session !== null && session.person.role !== "viewer";
  if (estop.on)
    return (
      <section className="surface flex flex-col gap-4 bg-bad-soft/60 p-5 ring-2 ring-bad/40 sm:flex-row sm:items-center" aria-live="polite">
        <OctagonPause className="size-10 shrink-0 text-bad" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold text-bad">모두 멈춤(ESTOP) 중</h2>
          <p className="mt-1 text-sm text-pretty">새 자동 실행(검사·맡기기·정기 점검)을 시작하지 않아요. 사람이 시작한 맡기기도 새로 시작하지 않고, 돌고 있으면 후보 검사 전에 멈춰요. 배포도 받거나 적용하지 않아요. 사람이 직접 누르는 검사·리뷰는 그대로 돼요.</p>
          {estop.broken && <p className="mt-1 text-sm text-bad">{estop.problem ?? "모두 멈춤 표시를 읽지 못해 멈춘 것으로 봐요."}</p>}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {estop.reason && <span className="min-w-0 break-words">이유: {estop.reason}</span>}
            {estop.by && <Actor actor={estop.by} size={18} />}
            <When iso={estop.at} />
          </div>
        </div>
        {canRelease ? (
        <ActionButton
          onAct={(f: { at: string | null; broken: boolean; brokenId?: string | null }) => post("/api/heartbeat/estop", { on: false, seenAt: f.at, ...(f.broken ? { seenBroken: true, seenBrokenId: f.brokenId } : {}) })}
          freeze={() => ({ at: estop.at, broken: estop.broken, brokenId: estop.brokenId })}
          changed={(f) => f.at !== estop.at || f.broken !== estop.broken || f.brokenId !== estop.brokenId}
          confirmTitle="다시 돌릴까요?"
          confirm={estop.broken ? "읽지 못한 모두 멈춤 표시를 지우면 다음 틱부터 자동 실행(검사·맡기기·정기 점검)과 기다리던 맡기기 착수가 다시 시작되고 배포도 다시 돼요. 표시 안의 내용은 읽지 못한 상태예요." : "다시 돌리면 다음 틱부터 자동 실행(검사·맡기기·정기 점검)과 기다리던 맡기기 착수가 다시 시작되고 배포도 다시 돼요."}
          confirmLabel="다시 돌리기"
          ok="다시 돌기 시작했어요"
          after={onChanged}
          className="rounded-full"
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
        <h2 className="flex items-center gap-2 text-[15px] font-semibold">
          <Power className="size-4 text-muted-foreground" aria-hidden="true" /> 비상 정지
        </h2>
        <p className="mt-1 text-sm text-pretty text-muted-foreground">누르면 이 PC 의 Orbit 이 새 자동 실행·맡기기(사람이 시작한 것도)·배포를 바로 멈춰요. 「다시 돌리기」를 누르면 다시 돌아요.</p>
        <Label htmlFor="estop-reason" className="mt-3 mb-1.5 block text-xs text-muted-foreground">
          멈추는 이유(선택)
        </Label>
        <Input id="estop-reason" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} placeholder="예: 배포 중이라 잠깐" className="max-w-md" />
      </div>
      {/* 꺼진 이유 줄이 가로 칸(sm:flex-row)의 셋째 칸으로 붙어 설명 칸 폭을 0 으로 밀었다(ORB-316 I-15, viewer) — 단추와 이유를 한 묶음(FormActions)에 넣고 폭을 묶는다 */}
      <FormActions className="shrink-0 sm:max-w-64">
      <ActionButton
        onAct={(r: string) => post("/api/heartbeat/estop", { on: true, reason: r === "" ? undefined : r })}
        freeze={() => reason.trim()}
        changed={() => estop.on}
        disabled={!canStop}
        title={canStop ? undefined : VIEW_ONLY_REASON}
        disabledReason={VIEW_ONLY_REASON}
        confirmTitle="모두 멈출까요?"
        confirm="새 자동 실행(검사·맡기기·정기 점검)과 사람이 시작한 맡기기를 시작하지 않아요. 이미 도는 맡기기는 후보 검사 전에 멈추고, 그 밖에 이미 도는 실행은 끝까지 가요. 배포도 멈춰요 — 배포 카드를 받거나 적용할 수 없어요."
        confirmLabel="모두 멈춤"
        danger
        variant="destructive"
        size="lg"
        ok="모두 멈췄어요"
        after={() => {
          setReason("");
          onChanged();
        }}
        className="h-12 rounded-full px-6 text-base font-bold"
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
  // 깨우기는 그 프로젝트의 결정 권한(서버 wake 의 mustApprove, ORB-299)
  const wakeWhy = usePermit().why("decide", c.id);
  const owner = useStore(sessionStore)?.person.role === "owner";
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl px-3 py-3 transition-colors hover:bg-muted/50">
      <div className="min-w-0 basis-full sm:basis-48">
        <a href={`#/projects/${enc(c.id)}`} className="block truncate text-sm font-semibold hover:underline" title={c.name}>
          {c.name}
        </a>
        <span className="block truncate text-xs text-muted-foreground">
          저장소 {c.repos}개 · {c.watchBranches.length > 0 ? `${c.watchBranches.join(", ")} 지켜봄` : "지켜보는 브랜치 없음"}
        </span>
      </div>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        {lead ? <AgentChip id={lead.id} size={26} showMood className="text-sm" /> : <span className="text-xs text-muted-foreground">담당 에이전트가 없어요 — 지켜보지 않아요</span>}
        <Tone tone={u.tone}>
          <span aria-hidden="true">{u.sym}</span>
          {u.text}
        </Tone>
        {c.unattended.isolated && c.dockerEngine !== true && (
          <span className="basis-full text-xs text-pretty text-muted-foreground">
            {owner ? (
              <>
                {ISOLATED_CHECK_TEXT}{" "}
                <a href="#/exec" className="font-medium text-primary hover:underline">실행 장소에서 검진하기</a>
              </>
            ) : (
              ISOLATED_CHECK_ASK
            )}
          </span>
        )}
        {!c.unattended.isolated && !c.unattended.allowLocal && (
          <span className="basis-full text-xs text-pretty text-muted-foreground">
            {NO_UNATTENDED_TEXT} <NoUnattendedNext projectId={c.id} />
          </span>
        )}
        {c.currentRun && <StateBadge k={c.currentRun.status} text={`${runKindLabel(c.currentRun)} 도는 중`} />}
        {c.strikes > 0 && (
          <Tone tone="bad" title={c.cooldownUntil ? `${absTime(c.cooldownUntil)}까지 쉬어요` : undefined}>
            <span aria-hidden="true">✕</span>연속 실패 {c.strikes}
            {cooling ? " · 쉬는 중" : ""}
          </Tone>
        )}
        {c.lastWakeAt && <When iso={c.lastWakeAt} prefix="깨움 " className="text-xs" />}
      </div>
      {lead && c.repos > 0 && (
        <ActionButton
          disabled={wakeWhy !== null}
          onAct={() => post(`/api/agents/${enc(lead.id)}/wake`, { reason: "사람이 깨움" })}
          confirmTitle={`${lead.name}${josa(lead.name, "을", "를")} 깨울까요?`}
          confirm={wakeConfirm(c.unattended.isolated)}
          confirmLabel="깨우기"
          ok="깨웠어요 — 다음 틱에 돌아요"
          after={onChanged}
          size="sm"
          variant="outline"
          className="rounded-full"
        >
          <HeartPulse /> 깨우기
        </ActionButton>
      )}
      {lead && c.repos > 0 && <Why why={wakeWhy} className="basis-full text-right" />}
    </li>
  );
}

function WakeRow({ w }: { w: Wake }) {
  const dir = useDir();
  const skip = w.skipReason ? (SKIP[w.skipReason] ?? w.skipReason) : null;
  const detail = w.status === "failed" ? w.error : null;
  const line = wakeLine(w);
  const who = wakeWho(w);
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2.5 transition-colors hover:bg-muted/50">
      <StateBadge k={line.state} table={WAKE_STATE} />
      <Tone tone={w.trigger === "human" ? "brand" : "muted"}>{who.source}</Tone>
      <div className="min-w-0 flex-1 basis-56">
        <div className="truncate text-sm" title={w.reason}>
          <span className="font-medium">{who.work}</span> · {w.reason}
          {w.coalesced > 0 && <span className="text-muted-foreground"> · {w.coalesced}번 합침</span>}
        </div>
        {skip && (
          <div className="text-xs text-warn" title={w.error ?? undefined}>
            {skip}
            {w.skipReason === "no_isolated_executor" && (
              <>
                {" "}
                <NoUnattendedNext projectId={w.projectId} />
              </>
            )}
          </div>
        )}
        {detail && <div className="truncate text-xs text-muted-foreground" title={detail}>{detail}</div>}
        {line.text !== null && (
          <div className={`flex flex-wrap items-center gap-x-2 gap-y-1 text-xs ${line.state === "held" ? "text-warn" : "text-muted-foreground"}`}>
            결과: {line.text}
            {line.link && (
              <a href={line.link.href} className="font-medium text-primary hover:underline">
                {line.link.text}
              </a>
            )}
            <CodeHint code={line.code} />
          </div>
        )}
        {line.reason !== null && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            이유: {line.reason}
            {line.steps.map((s) => (
              <a key={s.href} href={s.href} className="font-medium text-primary hover:underline">
                {s.text}
              </a>
            ))}
            <CodeHint code={line.reasonCode} />
          </div>
        )}
      </div>
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 text-xs text-muted-foreground">
        {w.projectId && <span className="max-w-36 truncate" title={dir.projectOf(w.projectId)?.name ?? ""}>{dir.projectOf(w.projectId)?.name ?? ""}</span>}
        {w.agentId && <AgentChip id={w.agentId} size={18} className="text-xs" />}
        {w.runId && <IdChip id={w.runId} max="6rem" className="h-5" />}
        <When iso={w.at} />
      </div>
    </li>
  );
}

function RoutineRow({ r, onChanged }: { r: Routine; onChanged: () => void }) {
  const dir = useDir();
  // 정기 점검 켜기·끄기는 그 프로젝트 관리(서버 mustManage, ORB-299)
  const routineWhy = usePermit().why("manage", r.projectId);
  const res = r.lastResult;
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2.5 transition-colors hover:bg-muted/50">
      <StateBadge k={r.enabled ? "active" : "paused"} text={r.enabled ? "켜짐" : "꺼짐"} />
      <div className="min-w-0 flex-1 basis-56">
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold">{KIND[r.kind] ?? r.kind}</span>
          {r.command && <code className="rounded bg-muted px-1.5 font-mono text-xs">{r.command}</code>}
          <code className="font-mono text-xs text-muted-foreground">{r.schedule}</code>
          <span className="truncate text-xs text-muted-foreground" title={dir.projectOf(r.projectId)?.name ?? ""}>{dir.projectOf(r.projectId)?.name ?? ""}</span>
        </div>
        {res && (
          <div className={res.problems.length > 0 ? "truncate text-xs text-warn" : "truncate text-xs text-muted-foreground"} title={res.problems.join("\n")}>
            지난 결과: {res.summary}
          </div>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
        {r.nextAt && <When iso={r.nextAt} prefix="다음 " />}
        <ActionButton
          disabled={routineWhy !== null}
          onAct={() => api("PATCH", `/api/routines/${enc(r.id)}`, { enabled: !r.enabled })}
          confirm={!r.enabled && r.kind === "custom" ? "정책 명령은 저장소 코드를 내 권한으로 돌려요. 무인 실행 조건(격리 장소·허용 카드)이 있을 때만 돌아요." : undefined}
          confirmLabel="켜기"
          ok={r.enabled ? "껐어요" : "켰어요"}
          after={onChanged}
          size="xs"
          variant="ghost"
          className="rounded-full"
        >
          {r.enabled ? "끄기" : "켜기"}
        </ActionButton>
      </div>
      <Why why={routineWhy} className="basis-full text-right" />
    </li>
  );
}

function AddRoutine({ onChanged }: { onChanged: () => void }) {
  const dir = useDir();
  const manageable = usePermit().projectsFor("manage"); // 정기 점검은 프로젝트 owner·전체 owner 만(서버 mustManage)
  const [projectId, setProjectId] = useState("");
  const [kind, setKind] = useState("deps");
  const [schedule, setSchedule] = useState("0 9 * * 1");
  const [command, setCommand] = useState("");
  const cmds = useApi<{ commands: string[] }>(projectId && kind === "custom" ? `/api/routines?projectId=${enc(projectId)}` : null);
  const commands = cmds.data?.commands ?? [];
  // 꺼진 「더하기」의 이유(ORB-265)
  const addWhy = firstWhy([projectId === "", "프로젝트를 골라 주세요"], [schedule.trim() === "", "일정을 적어 주세요(분 시 일 월 요일)"], [kind === "custom" && command === "", commands.length === 0 ? "고정한 정책 명령이 없어요 — 저장소의 정책을 먼저 고정해 주세요" : "돌릴 정책 명령을 골라 주세요"]);
  const ready = addWhy === null;
  // 프로젝트가 하나도 없으면 고를 것 없는 양식 대신 먼저 할 일과 그 길(ORB-312 7, 관측 1단계와 같은 안내)
  const need = dir.ready ? routineNeed(dir.projects) : null;
  if (need !== null)
    return (
      <div className="mt-3">
        <NeedBox need={need} />
      </div>
    );
  return (
    <form className="mt-3 grid gap-3 rounded-2xl bg-muted/40 p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)_10rem_10rem_minmax(0,1fr)_auto] lg:items-end" onSubmit={(e) => e.preventDefault()}>
      <div className="min-w-0">
        <Label htmlFor="rt-project" className="mb-1.5 block text-[13px] font-medium">
          프로젝트
        </Label>
        <NativeSelect id="rt-project" value={projectId} onChange={(e) => setProjectId(e.target.value)} className="w-full">
          <NativeSelectOption value="">고르세요</NativeSelectOption>
          {dir.projects.filter((p) => manageable.includes(p.id)).map((p) => (
            <NativeSelectOption key={p.id} value={p.id}>
              {p.name}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <div>
        <Label htmlFor="rt-kind" className="mb-1.5 block text-[13px] font-medium">
          종류
        </Label>
        <NativeSelect id="rt-kind" value={kind} onChange={(e) => setKind(e.target.value)} className="w-full">
          {Object.entries(KIND).map(([k, label]) => (
            <NativeSelectOption key={k} value={k}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <div>
        <Label htmlFor="rt-schedule" className="mb-1.5 block text-[13px] font-medium">
          일정(분 시 일 월 요일, UTC)
        </Label>
        <Input id="rt-schedule" value={schedule} maxLength={100} onChange={(e) => setSchedule(e.target.value)} className="font-mono text-[13px]" />
      </div>
      <div className="min-w-0">
        <Label htmlFor="rt-command" className="mb-1.5 block text-[13px] font-medium">
          고정 정책의 명령(정책 명령만)
        </Label>
        <NativeSelect id="rt-command" value={command} onChange={(e) => setCommand(e.target.value)} className="w-full" disabled={kind !== "custom"}>
          <NativeSelectOption value="">{kind !== "custom" ? "필요 없어요" : commands.length === 0 ? "고정한 정책이 없어요" : "고르세요"}</NativeSelectOption>
          {commands.map((c) => (
            <NativeSelectOption key={c} value={c}>
              {c}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <ActionButton
        onAct={() => post("/api/routines", { projectId, kind, schedule: schedule.trim(), ...(kind === "custom" ? { command } : {}) })}
        confirm={kind === "custom" ? "정책 명령은 저장소 코드를 내 권한으로 돌려요(보안 샌드박스 아님). 무인 실행 조건(격리 장소·허용 카드)이 있을 때만 돌아요." : undefined}
        confirmLabel="더하기"
        ok="정기 점검을 더했어요"
        after={onChanged}
        disabled={!ready}
        disabledReason={addWhy}
        className="rounded-full px-5"
      >
        <Plus /> 더하기
      </ActionButton>
    </form>
  );
}

export function HeartbeatPage() {
  const session = useStore(sessionStore);
  const viewer = session === null || session.person.role === "viewer";
  const q = useApi<Overview>("/api/heartbeat");
  const rq = useApi<{ routines: Routine[] }>("/api/routines");
  const [adding, setAdding] = useState(false);
  const dir = useDir();
  const permit = usePermit();
  // 점검 더하기 — 관리할 수 있는 프로젝트가 하나도 없으면 열지 않고 이유 한 줄(ORB-299, 서버 mustManage). 디렉터리를 읽기 전에는 단정하지 않는다.
  const addRoutineWhy = dir.ready && permit.projectsFor("manage").length === 0 ? permit.why("manage", dir.projects[0]?.id ?? null) : null;
  const refresh = () => {
    q.reload();
    rq.reload();
    bumpChange();
  };
  const err = q.error ?? rq.error;
  if (err)
    return (
      <ErrorState
        error={err}
        onRetry={() => {
          q.reload();
          rq.reload();
        }}
      />
    );
  if (!q.data || !rq.data) return <PageSkeleton />;
  const o = q.data;
  const last = o.tick.last;
  const routines = rq.data.routines;
  return (
    <div className="space-y-6">
      <PageHeader
        title="하트비트"
        description="담당 에이전트가 정해진 간격으로 깨어나 새 변경·할 일·정기 점검을 살펴요. 사람 없이 코드를 돌리는 일은 격리 실행 장소나 적용된 허용 카드가 있을 때만 해요."
        meta={
          <>
            {/* 모두 멈춤 중이면 '쉬는 중'이 아니라 멈춤 — 틱은 돌아도 새 자동 실행을 시작하지 않는다(ORB-268 S009) */}
            {o.estop.on ? <Tone tone="bad">■ 모두 멈춤</Tone> : o.tick.running ? <Tone tone="info">● 도는 중</Tone> : <Tone tone="muted">○ 쉬는 중</Tone>}
            {last?.at ? <When iso={last.at} prefix="마지막 틱 " /> : <span>아직 돈 적 없어요</span>}
            {/* 멈춤 중엔 '다음 틱 곧' 대신 멈춤 — 틱은 돌아도 새 자동 실행은 없다(ORB-291 S08) */}
            {o.estop.on ? <span>다음 틱: 멈춤 중(새 자동 실행 없음)</span> : o.tick.nextAt ? <When iso={o.tick.nextAt} prefix="다음 틱 " /> : <span>이 화면의 데몬은 틱을 돌리지 않아요</span>}
            {o.tick.intervalSec !== null && <span className="tnum">간격 {span(o.tick.intervalSec * 1000)}</span>}
          </>
        }
        actions={
          // 두 단추는 한 줄, 꺼진 이유는 그 아래 오른쪽(FormActions) — 「점검 더하기」 이유는 이름을 붙여 어느 단추 것인지 말한다(ORB-316 persons 3). 같은 말이면 한 번만.
          <FormActions>
            <ActionButton onAct={() => post("/api/heartbeat/tick", {})} ok="한 바퀴 돌렸어요" after={refresh} size="sm" variant="outline" className="rounded-full" disabled={o.tick.running || viewer} title={viewer ? VIEW_ONLY_REASON : undefined} disabledReason={viewer ? VIEW_ONLY_REASON : "지금 도는 중이에요 — 끝나면 다시 돌릴 수 있어요"}>
              <RefreshCw /> 지금 한 바퀴
            </ActionButton>
            <Button
              size="sm"
              className="rounded-full"
              disabled={addRoutineWhy !== null}
              aria-describedby={addRoutineWhy ? "routine-why-head" : undefined}
              onClick={() => {
                setAdding(true);
                setTimeout(() => jumpToForm("routines"), 0);
              }}
            >
              <CalendarClock /> 점검 더하기
            </Button>
            <Why id="routine-why-head" why={addRoutineWhy !== null && !(viewer && addRoutineWhy === VIEW_ONLY_REASON) ? `「점검 더하기」 — ${addRoutineWhy}` : null} />
          </FormActions>
        }
      />
      <EstopPanel estop={o.estop} onChanged={refresh} />
      {last?.errors && last.errors.length > 0 && (
        <Notice tone="warn" icon={<span aria-hidden="true">!</span>}>
          지난 틱에서 오류가 있었어요: {last.errors.join(" / ")}
        </Notice>
      )}
      <Section title="누가 제어 중" description="프로젝트마다 담당 에이전트 하나가 지켜봐요. 담당이 없거나 쉬는 중이면 지켜보지 않아요." bodyClassName="px-2 pb-2">
        {o.projects.length === 0 ? (
          <EmptyState compact title="아직 지켜볼 프로젝트가 없어요" hint="저장소를 붙이고 담당 에이전트를 두면 여기서 돌기 시작해요." action={<NeedButtons actions={NEED_PROJECT.actions} />} />
        ) : (
          <ul className="divide-y divide-border/50">
            {o.projects.map((c) => (
              <ControlRow key={c.id} c={c} onChanged={refresh} />
            ))}
          </ul>
        )}
      </Section>
      <Section title={`최근 깨움 ${o.wakes.length}건`} description="깨운 까닭(출처)·한 일·건너뛴 이유를 그대로 남겨요." bodyClassName="px-2 pb-2">
        {o.wakes.length === 0 ? (
          <EmptyState compact title="아직 깨운 적이 없어요 — 조용한 하루예요" hint="새 커밋·할 일·정기 점검이 오면 여기에 남아요." />
        ) : (
          <ul className="divide-y divide-border/50">
            {o.wakes.map((w) => (
              <WakeRow key={w.id} w={w} />
            ))}
          </ul>
        )}
      </Section>
      <Section
        title="정기 점검"
        id="routines"
        description="의존성·비밀·문서는 읽기만 하고, 정책 명령은 무인 실행 조건을 따라요. 놓친 실행은 몰아서 돌리지 않아요."
        action={
          adding ? (
            <Button size="sm" variant="ghost" className="rounded-full" onClick={() => setAdding(false)}>
              닫기
            </Button>
          ) : undefined
        }
        bodyClassName="px-2 pb-3"
      >
        <Why id="routine-why" why={addRoutineWhy} className="px-3 pb-2" />
        {routines.length === 0 && !adding ? (
          <EmptyState compact title="정기 점검이 없어요" hint="매주 의존성·비밀·문서를 살펴보게 해 보세요." action={<Button size="sm" className="rounded-full" disabled={addRoutineWhy !== null} aria-describedby={addRoutineWhy ? "routine-why" : undefined} onClick={() => setAdding(true)}><CalendarClock /> 점검 더하기</Button>} />
        ) : (
          <ul className="divide-y divide-border/50">
            {routines.map((r) => (
              <RoutineRow key={r.id} r={r} onChanged={refresh} />
            ))}
          </ul>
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
    </div>
  );
}
