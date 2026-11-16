// 예산 — 한도별 사용(막대·soft 선·상태 기호), 미설정 경고와 "무제한으로 두기", 사건과 카드로 가는 길, 비용 원장(보고·추정·가격 모름·구독 구분).
// 창(하루·한 달)은 UTC 로 자른다. 정책 없는 범위의 위임은 막힌다(예산 미설정 ≠ 통과). 한도 0 은 0 이다.
import { useState } from "react";
import { ArrowRight, Coins, Gauge, Infinity as InfinityIcon, Plus, Trash2 } from "lucide-react";
import { cn } from "cn";
import { ActionButton, AgentChip, EmptyState, ErrorState, FormActions, IdChip, Notice, PageHeader, PageSkeleton, Section, Shimmer, StateBadge, Tone, When, Why, jumpToForm } from "@/components/common";
import { Mascot } from "@/components/mascot";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { go } from "@/hooks/use-route";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { api, del, enc, post } from "@/lib/api";
import { HELD_LABEL, LIMIT_UNIT, limitChangeText, limitForInput, limitToServer, policyEditWhy, policyProjectId, samePolicy } from "@/lib/budget-view";
import { localizeDayStarts, num, usd } from "@/lib/format";
import { COST_STATUS, type StateMeta, type ToneName } from "@/lib/labels";
import { BUDGET_DUP_WHY, firstWhy } from "@/lib/form-why";
import { beginChatReturn, bumpChange, chatReturnStore, restoreAgentChat, sessionStore, useStore } from "@/lib/store";

type Metric = "runs" | "tokens" | "wall_ms" | "usd";
type Win = "day" | "month";
type Scope = "global" | "project" | "agent";
type Sum = { runs: number; tokens: number; wallMs: number; usd: number; unpriced: number; unknownUsage: number; subscription: number; subscriptionUsd: number; events: number };
type Policy = {
  id: string;
  scope: Scope;
  scopeId: string | null;
  scopeName: string;
  metric: Metric;
  window: Win;
  limit: number;
  unlimited: boolean;
  softPct: number;
  hardStop: boolean;
  version: number;
  used: number;
  remaining: number | null;
  state: string;
  unpriced: number;
  unknownUsage: number;
  unsettledRuns: number;
  subscription: number;
  windowKey: string;
  windowEnd: string;
  openIncident: { id: string; approvalId: string | null; approvalStatus: string | null; openedAt: string; keptStoppedNote?: string | null } | null;
};
type Incident = { id: string; budgetId: string; windowKey: string; level: "soft" | "hard"; openedAt: string; resolvedAt: string | null; resolution: string | null; approvalId: string | null; approvalStatus: string | null; scopeName: string; metric: Metric | null; window: Win | null };
type Overview = {
  now: string;
  month: { key: string };
  policies: Policy[];
  incidents: Incident[];
  unset: { global: boolean; projects: { id: string; name: string }[] };
  unsettledRuns: number;
  deploys?: { month: number };
  totals: { month: Sum; byBrain: (Sum & { key: string | null })[]; byProject: (Sum & { key: string | null; name: string | null })[] };
};
type CostEvent = { id: number; runId: string; agentId: string | null; brain: string | null; model: string | null; inTok: number | null; outTok: number | null; cacheRead: number | null; cacheWrite: number | null; wallMs: number; usd: number | null; status: string; usageKnown: boolean; at: string; held?: "estop" | "blocked" | null };

const METRIC: Record<Metric, string> = { runs: "실행 횟수", tokens: "토큰", wall_ms: "걸린 시간", usd: "금액(USD)" };
const WINDOW: Record<Win, string> = { day: "하루", month: "한 달" };
const SCOPE: Record<Scope, string> = { global: "전체", project: "프로젝트", agent: "에이전트" };
const RESOLUTION: Record<string, string> = { raised: "카드로 한도 올림", window: "창이 넘어가 풀림", deleted: "정책을 지움" };

const POLICY_STATE: Record<string, StateMeta> = {
  unlimited: { sym: "∞", text: "무제한", tone: "muted" },
  ok: { sym: "●", text: "여유", tone: "ok" },
  soft: { sym: "▲", text: "경고 비율 넘음", tone: "warn" },
  hard: { sym: "■", text: "한도 — 맡기기 멈춤", tone: "bad" },
  over: { sym: "▲", text: "한도 넘음(알림만)", tone: "warn" },
  unpriced: { sym: "?", text: "가격 모름 — 막힘", tone: "bad" },
  "unknown-usage": { sym: "?", text: "사용량 모름 — 창 끝까지 못 셈", tone: "bad" },
  unsettled: { sym: "◇", text: "미정산 run — 막힘", tone: "warn" },
};
const COST_SYM: Record<string, string> = { reported: "✓", estimated: "≈", unpriced: "?", subscription: "↻", none: "—" };
const COST_TONE: Record<string, ToneName> = { reported: "ok", estimated: "info", unpriced: "warn", subscription: "brand", none: "muted" };
const INCIDENT_STATE: Record<string, StateMeta> = {
  hard: { sym: "■", text: "멈춤(hard)", tone: "bad" },
  soft: { sym: "▲", text: "경고(soft)", tone: "warn" },
};

/** 지표 값을 사람이 읽는 글로(걸린 시간은 분). */
function fmt(metric: Metric, n: number): string {
  if (metric === "runs") return `${num(n)}회`;
  if (metric === "tokens") return `${num(n)} 토큰`;
  if (metric === "wall_ms") return `${(n / 60000).toLocaleString("ko-KR", { maximumFractionDigits: 1 })}분`;
  return usd(n);
}

const tokensOf = (e: CostEvent): number => (e.inTok ?? 0) + (e.outTok ?? 0) + (e.cacheRead ?? 0) + (e.cacheWrite ?? 0);

function ScopeLabel({ p }: { p: Pick<Policy, "scope" | "scopeId" | "scopeName"> }) {
  if (p.scope === "agent" && p.scopeId) return <AgentChip id={p.scopeId} size={20} className="text-sm font-semibold" />;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-sm font-semibold">
      <Tone tone="muted" className="h-5 px-2 text-[11px]">
        {SCOPE[p.scope]}
      </Tone>
      <span className="truncate" title={p.scope === "global" ? "모든 프로젝트" : p.scopeName}>{p.scope === "global" ? "모든 프로젝트" : p.scopeName}</span>
    </span>
  );
}

/** 한도 막대 — 사용/한도, soft 선, 상태별 색(늘 기호·글자와 같이). */
function LimitBar({ p }: { p: Policy }) {
  const pct = p.limit <= 0 ? 100 : Math.min(100, (p.used / p.limit) * 100);
  return (
    <div className="relative pt-1">
      <Progress
        value={pct}
        aria-label={`사용 ${fmt(p.metric, p.used)} / 한도 ${fmt(p.metric, p.limit)}`}
        className={cn(
          // 빈 트랙이 카드 바탕과 구별되게(다크 I-21) · 상태 색이면 브랜드 그라데이션(background 단축 속성)을 꺼야 색이 보인다(S007)
          "h-2.5 bg-foreground/10 dark:bg-foreground/15",
          (p.state === "hard" || p.state === "unpriced" || p.state === "unknown-usage") && "[&_[data-slot=progress-indicator]]:bg-bad [&_[data-slot=progress-indicator]]:bg-none",
          (p.state === "soft" || p.state === "over" || p.state === "unsettled") && "[&_[data-slot=progress-indicator]]:bg-warn [&_[data-slot=progress-indicator]]:bg-none",
        )}
      />
      {p.softPct < 100 && (
        <span className="pointer-events-none absolute top-0 bottom-0 w-px bg-foreground/40" style={{ left: `${p.softPct}%` }} aria-hidden="true" title={`경고 ${p.softPct}%`} />
      )}
    </div>
  );
}

/** editWhy: 이 정책을 바꾸거나 지울 수 없는 이유(없으면 null) — 있으면 바꾸기·지우기 칸 대신 이유 한 줄(ORB-299 I-15). */
function PolicyCard({ p, editWhy, reload }: { p: Policy; editWhy: string | null; reload: () => void }) {
  const [limit, setLimit] = useState(limitForInput(p.metric, p.limit));
  const [softPct, setSoftPct] = useState(String(p.softPct));
  const [hardStop, setHardStop] = useState(p.hardStop);
  // 확인창을 여는 순간의 정책 판(version)과 새 값을 얼린다 — 그 사이 정책이 바뀌면 막고, 보낼 때는 얼린 값만 쓴다.
  const frozen = () => ({ id: p.id, version: p.version, limit: limitToServer(p.metric, limit) });
  // 확인창은 지금 한도와 새 한도를 같은 단위·반올림 없이(ORB-296 S02 — '0분 → 600'처럼 섞였다)
  const limitChange = limitChangeText(p.metric, p.limit, limit);
  // 경고 비율·멈춤 여부도 카드에서 고친다(ORB-268 S015 — 한도 숫자만 받던 것). 멈춤 중이면 서버가 멈춤 여부는 막고 경고 비율만 받는다.
  const settings = () => ({ id: p.id, version: p.version, softPct: softPct.trim(), hardStop });
  const settingsChanged = softPct.trim() !== String(p.softPct) || hardStop !== p.hardStop;
  const changed = (f: { id: string; version: number }) => f.version !== p.version;
  const hard = p.openIncident !== null;
  // "계속 멈춤" 으로 적용된 뒤에는 카드가 이미 끝났으므로 카드로 가라고 하지 않고 서버가 준 문장만 보인다(R10).
  const keptNote = p.openIncident?.keptStoppedNote ?? null; // 창 끝 시각은 이 PC 시각 한 꼴로 그린다(ORB-314 재확인 4)
  return (
    <article id={`policy-${p.id}`} className="surface flex min-w-0 flex-col gap-3 p-5">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="min-w-0 flex-[1_1_12rem]">
          <ScopeLabel p={p} />
          <p className="mt-1 text-xs text-muted-foreground">
            {METRIC[p.metric]} · {WINDOW[p.window]}(UTC {p.windowKey}){p.hardStop ? "" : " · 알림만"}
          </p>
        </div>
        <StateBadge k={p.state} table={POLICY_STATE} />
      </div>
      {p.unlimited ? (
        <div className="flex items-center gap-2 rounded-xl bg-muted/60 px-3 py-3 text-sm">
          <InfinityIcon className="size-4 text-muted-foreground" aria-hidden="true" />
          <span>
            무제한 — 이번 창 사용 <b className="tnum">{fmt(p.metric, p.used)}</b>
          </span>
        </div>
      ) : (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className="tnum text-xl font-bold tracking-tight">
              {fmt(p.metric, p.used)}
              <span className="text-sm font-medium text-muted-foreground"> / {fmt(p.metric, p.limit)}</span>
            </span>
            <span className="tnum text-xs text-muted-foreground">남음 {fmt(p.metric, p.remaining ?? 0)}</span>
          </div>
          <LimitBar p={p} />
          <p className="text-[11px] text-muted-foreground">
            세로선 = 경고(soft) {p.softPct}% · 창 끝 <When iso={p.windowEnd} />
          </p>
        </div>
      )}
      {(p.unpriced > 0 || p.unsettledRuns > 0 || p.unknownUsage > 0 || p.subscription > 0) && (
        <div className="flex flex-wrap gap-1.5 text-xs">
          {p.unpriced > 0 && <Tone tone="warn"><span aria-hidden="true">?</span> 가격 모름 {p.unpriced}건</Tone>}
          {p.unknownUsage > 0 && <Tone tone="warn"><span aria-hidden="true">?</span> 사용량 모름 {p.unknownUsage}건</Tone>}
          {p.unsettledRuns > 0 && <Tone tone="info"><span aria-hidden="true">◇</span> 정산 전 run {p.unsettledRuns}</Tone>}
          {p.subscription > 0 && <Tone tone="brand"><span aria-hidden="true">↻</span> 구독 {p.subscription}건</Tone>}
        </div>
      )}
      {hard && (
        <Notice tone="bad" icon={<span aria-hidden="true">■</span>}>
          {keptNote ? (
            localizeDayStarts(keptNote)
          ) : (
            <>
              한도에 닿아 새 맡기기가 멈췄어요. 카드에서 한도를 올리고 재개할 수 있어요(접수만으로는 안 풀려요 — 적용해야 해요).
              {p.openIncident?.approvalId && (
                <a href={`#/approvals/${enc(p.openIncident.approvalId)}`} className="mt-1.5 flex items-center gap-1 font-semibold underline-offset-2 hover:underline">
                  카드로 가기 {p.openIncident.approvalStatus && <StateBadge k={p.openIncident.approvalStatus} className="h-5" />} <ArrowRight className="size-3.5" aria-hidden="true" />
                </a>
              )}
            </>
          )}
        </Notice>
      )}
      {editWhy !== null && <Why why={editWhy} className="mt-auto border-t border-border/60 pt-3" />}
      {editWhy === null && (
        <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
          {!p.unlimited && !hard && (
            <>
              <Input type="number" min={0} step={p.metric === "usd" ? "0.01" : p.metric === "wall_ms" ? "0.5" : "1"} value={limit} onChange={(e) => setLimit(e.target.value)} aria-label={`새 한도(${LIMIT_UNIT[p.metric]})`} className="h-8 w-28" />
              <span className="text-xs text-muted-foreground">{LIMIT_UNIT[p.metric]}</span>
              <ActionButton
                size="sm"
                variant="outline"
                className="rounded-full"
                freeze={frozen}
                changed={changed}
                confirmTitle="한도를 바꿀까요?"
                disabled={limit.trim() === ""}
                disabledReason="새 한도를 넣어 주세요(0 은 0 이에요)"
                confirm={`${p.scopeName} ${METRIC[p.metric]} 한도: ${limitChange}. 0 은 무제한이 아니라 0 이에요.`}
                onAct={(f) => api("PATCH", `/api/budgets/${enc(f.id)}`, { version: f.version, limit: f.limit })}
                ok="한도를 바꿨어요"
                after={() => {
                  reload();
                  bumpChange();
                }}
              >
                바꾸기
              </ActionButton>
            </>
          )}
          {!p.unlimited && (
            <div className="flex w-full flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5 text-xs font-medium">
                경고(%)
                <Input type="number" min={1} max={100} value={softPct} onChange={(e) => setSoftPct(e.target.value)} aria-label="경고 알림 비율(%)" className="h-8 w-20" />
              </label>
              <label className={cn("flex items-center gap-1.5 text-xs", hard && "opacity-60")}>
                <Checkbox checked={hardStop} disabled={hard} onCheckedChange={(c) => setHardStop(c === true)} />
                한도에서 멈춤
              </label>
              <ActionButton
                size="sm"
                variant="outline"
                className="rounded-full"
                freeze={settings}
                changed={changed}
                disabled={!settingsChanged || softPct.trim() === ""}
                disabledReason={softPct.trim() === "" ? "경고 비율(%)을 넣어 주세요" : hard ? (keptNote ? "멈춘 동안은 '한도에서 멈춤'을 바꾸지 못해요 — 계속 멈춤으로 정해 창이 끝나면 풀려요. 경고 비율은 바꿀 수 있어요" : "멈춘 동안은 '한도에서 멈춤'을 바꾸지 못해요 — 카드로 풀어 주세요. 경고 비율은 바꿀 수 있어요") : "경고 비율이나 '한도에서 멈춤'을 바꾸면 저장할 수 있어요"}
                confirmTitle="경고·멈춤 설정을 바꿀까요?"
                confirm={`${p.scopeName} ${METRIC[p.metric]}: 경고 ${p.softPct}% → ${softPct.trim()}% · ${hardStop ? "한도에서 새 맡기기를 멈춰요" : "한도에 닿아도 알림만 해요"}`}
                onAct={(f) => api("PATCH", `/api/budgets/${enc(f.id)}`, { version: f.version, softPct: f.softPct, ...(f.hardStop !== p.hardStop ? { hardStop: f.hardStop } : {}) })}
                ok="설정을 바꿨어요"
                after={() => {
                  reload();
                  bumpChange();
                }}
              >
                설정 바꾸기
              </ActionButton>
            </div>
          )}
          <ActionButton
            size="sm"
            variant="ghost"
            danger
            className="ml-auto rounded-full text-muted-foreground"
            disabled={hard}
            disabledReason={keptNote ? "계속 멈춤으로 정한 동안은 지우지 못해요 — 창이 끝나 풀린 뒤에 지울 수 있어요" : "한도에 닿아 멈춘 동안은 지우지 못해요 — 카드로 한도를 올리고 재개한 뒤 지워 주세요"}
            freeze={frozen}
            changed={changed}
            confirmTitle="이 예산 정책을 지울까요?"
            confirm="지우면 이 범위에 다른 정책이 없을 때 예산이 정해지지 않아 맡기기가 막혀요."
            confirmLabel="지우기"
            onAct={(f) => del(`/api/budgets/${enc(f.id)}`)}
            ok="지웠어요"
            after={() => {
              reload();
              bumpChange();
            }}
          >
            <Trash2 /> 지우기
          </ActionButton>
        </div>
      )}
    </article>
  );
}

type Draft = { scope: Scope; scopeId: string; metric: Metric; window: Win; limit: string; unlimited: boolean; softPct: string; hardStop: boolean };
const EMPTY: Draft = { scope: "global", scopeId: "", metric: "runs", window: "day", limit: "", unlimited: false, softPct: "80", hardStop: true };

/** 정책 카드로 옮겨 그 카드의 첫 칸에 초점. */
function focusPolicy(id: string): void {
  const el = document.getElementById(`policy-${id}`);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.querySelector<HTMLElement>("input:not([disabled])")?.focus({ preventScroll: true });
}

function NewPolicy({ reload, policies }: { reload: () => void; policies: readonly Policy[] }) {
  const dir = useDir();
  const permit = usePermit();
  // 전체 범위는 전체 owner 만(서버 mustManage) — 아니면 처음 범위를 프로젝트로, 전체는 고를 수 없게(ORB-299 I-15)
  const globalWhy = permit.why("owner");
  const start: Draft = globalWhy === null ? EMPTY : { ...EMPTY, scope: "project" };
  const [d, setD] = useState<Draft>(start);
  const manageable = permit.projectsFor("manage");
  const agentProject = (id: string) => dir.agentOf(id)?.projectId;
  const dup = samePolicy(policies, d);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  // 대상은 이 사람이 정책을 둘 수 있는 것만(프로젝트 owner 의 프로젝트, 그 프로젝트의 에이전트)
  const targets = d.scope === "project" ? dir.projects.filter((p) => manageable.includes(p.id)).map((p) => ({ id: p.id, name: p.name })) : d.scope === "agent" ? dir.agents.filter((a) => a.status !== "retired" && (globalWhy === null || (a.projectId !== null && manageable.includes(a.projectId)))).map((a) => ({ id: a.id, name: a.name })) : [];
  const scopeWhy = d.scope !== "global" && d.scopeId === "" ? null : policyEditWhy(permit.why, policyProjectId({ scope: d.scope, scopeId: d.scopeId || null }, agentProject));
  // 꺼진 「만들기」의 이유(ORB-265)
  // 정책을 둘 수 있는 곳이 하나도 없으면(전체 owner 도, 어느 프로젝트의 owner 도 아님) '대상을 골라 주세요' 대신 권한 이유
  const nowhereWhy = globalWhy !== null && dir.ready && manageable.length === 0 ? permit.why("manage", dir.projects[0]?.id ?? null) : null;
  const createWhy = firstWhy(nowhereWhy, scopeWhy, [d.scope !== "global" && d.scopeId === "", d.scope === "project" ? "대상 프로젝트를 골라 주세요" : "대상 에이전트를 골라 주세요"], [!d.unlimited && d.limit.trim() === "", "한도를 넣거나 '무제한'을 골라 주세요"], [dup !== null, BUDGET_DUP_WHY]);
  const ready = createWhy === null;
  const targetName = targets.find((t) => t.id === d.scopeId)?.name ?? "모든 프로젝트";
  return (
    <Section title="새 예산 정책" id="new-policy" description="범위(전체·프로젝트·에이전트) × 지표 × 창(UTC). 한도 0 은 0 이에요 — 막지 않으려면 '무제한'을 고르세요.">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex min-w-0 flex-col gap-1.5 text-[13px] font-medium">
          범위
          <NativeSelect value={d.scope} onChange={(e) => setD({ ...d, scope: e.target.value as Scope, scopeId: "" })} className="w-full">
            {(Object.keys(SCOPE) as Scope[]).map((s) => (
              <NativeSelectOption key={s} value={s} disabled={s === "global" && globalWhy !== null}>
                {SCOPE[s]}{s === "global" && globalWhy !== null ? " (전체 owner 만)" : ""}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        {d.scope !== "global" && (
          <label className="flex min-w-0 flex-col gap-1.5 text-[13px] font-medium">
            대상
            <NativeSelect value={d.scopeId} onChange={(e) => set("scopeId", e.target.value)} className="w-full">
              <NativeSelectOption value="">고르세요</NativeSelectOption>
              {targets.map((t) => (
                <NativeSelectOption key={t.id} value={t.id}>
                  {t.name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
        )}
        <label className="flex min-w-0 flex-col gap-1.5 text-[13px] font-medium">
          지표
          <NativeSelect value={d.metric} onChange={(e) => set("metric", e.target.value as Metric)} className="w-full">
            {(Object.keys(METRIC) as Metric[]).map((m) => (
              <NativeSelectOption key={m} value={m}>
                {METRIC[m]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </label>
        <label className="flex min-w-0 flex-col gap-1.5 text-[13px] font-medium">
          창(UTC)
          <NativeSelect value={d.window} onChange={(e) => set("window", e.target.value as Win)} className="w-full">
            <NativeSelectOption value="day">하루</NativeSelectOption>
            <NativeSelectOption value="month">한 달</NativeSelectOption>
          </NativeSelect>
        </label>
        <label className="flex min-w-0 flex-col gap-1.5 text-[13px] font-medium">
          한도({LIMIT_UNIT[d.metric]})
          <Input type="number" min={0} step={d.metric === "usd" ? "0.01" : d.metric === "wall_ms" ? "0.5" : "1"} value={d.limit} disabled={d.unlimited} onChange={(e) => set("limit", e.target.value)} placeholder={d.unlimited ? "무제한" : "예: 20"} />
        </label>
        <label className="flex min-w-0 flex-col gap-1.5 text-[13px] font-medium">
          경고 알림(%)
          <Input type="number" min={1} max={100} value={d.softPct} disabled={d.unlimited} onChange={(e) => set("softPct", e.target.value)} />
        </label>
        <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-muted/50 px-3 py-2.5 text-sm">
          <Checkbox checked={d.unlimited} onCheckedChange={(c) => set("unlimited", c === true)} className="mt-0.5" />
          <span className="text-pretty">무제한(명시적으로 막지 않음)</span>
        </label>
        <label className="flex cursor-pointer items-start gap-2.5 rounded-xl bg-muted/50 px-3 py-2.5 text-sm">
          <Checkbox checked={d.hardStop} disabled={d.unlimited} onCheckedChange={(c) => set("hardStop", c === true)} className="mt-0.5" />
          <span className="text-pretty">한도에 닿으면 새 맡기기를 멈춤(끄면 알림만)</span>
        </label>
      </div>
      {dup !== null && (
        <div className="mt-4">
          <Notice tone="warn" icon={<span aria-hidden="true">!</span>}>
            같은 범위·지표·창의 정책이 이미 있어요 — 새로 만들지 말고 그 정책을 고쳐 주세요.{" "}
            <button type="button" className="font-semibold underline underline-offset-2" onClick={() => focusPolicy(dup)}>
              그 정책 고치기
            </button>
          </Notice>
        </div>
      )}
      {/* 꺼진 「만들기」 이유는 단추 줄 아래 오른쪽(ORB-316 I-03 · #295 FormActions) */}
      <FormActions className="mt-4 gap-y-1.5">
        <ActionButton
          className="rounded-full px-5"
          disabled={!ready || dup !== null}
          disabledReason={createWhy}
          freeze={() => d}
          changed={(f) => f !== d}
          confirmTitle="이 예산을 만들까요?"
          confirm={`${SCOPE[d.scope]} ${targetName} · ${METRIC[d.metric]} · ${WINDOW[d.window]}: ${d.unlimited ? "무제한(막지 않음)" : `한도 ${d.limit.trim()}${d.metric === "runs" || d.metric === "wall_ms" ? "" : " "}${LIMIT_UNIT[d.metric]}${d.hardStop ? " — 닿으면 새 맡기기를 멈춰요" : " — 알림만"}`}`}
          onAct={(f) =>
            post("/api/budgets", {
              scope: f.scope,
              ...(f.scope === "global" ? {} : { scopeId: f.scopeId }),
              metric: f.metric,
              window: f.window,
              unlimited: f.unlimited,
              ...(f.unlimited ? {} : { limit: limitToServer(f.metric, f.limit), softPct: f.softPct.trim(), hardStop: f.hardStop }),
            })
          }
          ok="예산을 만들었어요"
          after={() => {
            setD(start);
            reload();
            bumpChange();
          }}
        >
          <Plus /> 만들기
        </ActionButton>
      </FormActions>
    </Section>
  );
}

function UnsetBanner({ o, canEdit, reload }: { o: Overview; canEdit: boolean; reload: () => void }) {
  return (
    <section className="surface flex flex-col items-start gap-4 border-2 border-warn/50 p-6 sm:flex-row sm:items-center" aria-labelledby="unset-h">
      <Mascot seed="budget-unset" mood="waiting" size={64} />
      <div className="min-w-0 flex-1">
        <h2 id="unset-h" className="flex items-center gap-2 text-lg font-bold">
          <span aria-hidden="true">▲</span> 예산 미설정(맡기기 막힘)
        </h2>
        <p className="mt-1 text-sm text-pretty text-muted-foreground">
          전체 예산 정책이 없어요. 정책이 없는 범위의 맡기기·리뷰는 통과가 아니라 막혀요 — 한도를 정하거나 무제한을 명시해 주세요.
        </p>
        {o.unset.projects.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {o.unset.projects.map((p) => (
              <Tone key={p.id} tone="warn" className="h-5 text-[11px]">
                {p.name}
              </Tone>
            ))}
          </div>
        )}
      </div>
      {canEdit && (
        <ActionButton
          className="rounded-full"
          confirmTitle="전체를 무제한으로 둘까요?"
          confirm="모든 프로젝트의 맡기기가 예산으로는 막히지 않아요(실행 횟수·한 달·무제한). 다른 한도 정책을 만들면 그 정책은 그대로 지켜요."
          onAct={() => post("/api/budgets", { scope: "global", metric: "runs", window: "month", unlimited: true })}
          ok="전체를 무제한으로 뒀어요"
          after={() => {
            reload();
            bumpChange();
          }}
        >
          <InfinityIcon /> 무제한으로 두기
        </ActionButton>
      )}
    </section>
  );
}

function SumLine({ s }: { s: Sum }) {
  return (
    <span className="tnum flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span>실행 {num(s.runs)}회</span>
      <span>토큰 {num(s.tokens)}</span>
      <span>{usd(s.usd)}</span>
      {s.unpriced > 0 && <span className="text-warn">가격 모름 {s.unpriced}건</span>}
      {s.subscription > 0 && <span>구독 {s.subscription}건(추정 {usd(s.subscriptionUsd)}, 따로)</span>}
    </span>
  );
}

function Ledger() {
  // 두뇌 줄만(기본) · 전부 — 관측 읽기처럼 두뇌 없는 run 의 줄이 5분마다 쌓여 두뇌 줄을 묻던 것(ORB-268 S005)
  const [brainOnly, setBrainOnly] = useState(true);
  const q = useApi<{ events: CostEvent[]; totals: Sum }>(`/api/costs?limit=100${brainOnly ? "&brainOnly=1" : ""}`);
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <Shimmer className="h-40" />;
  const { events, totals } = q.data;
  return (
    <Section
      title="비용 원장"
      description="이번 달(UTC) — 두뇌 실행과 관측 읽기의 기록이에요. 가격 모름은 0원이 아니고, 구독은 금액 합계와 따로예요."
      action={
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect value={brainOnly ? "brain" : "all"} onChange={(e) => setBrainOnly(e.target.value === "brain")} aria-label="원장 거르기" size="sm" className="w-36">
            <NativeSelectOption value="brain">두뇌 줄만</NativeSelectOption>
            <NativeSelectOption value="all">전부(관측 읽기 포함)</NativeSelectOption>
          </NativeSelect>
          <SumLine s={totals} />
        </div>
      }
      bodyClassName="px-2 pb-2"
    >
      {events.length === 0 ? (
        <EmptyState compact title="아직 쓴 게 없어요" hint="두뇌를 부른 실행이 끝나면 여기에 한 줄씩 남아요." />
      ) : (
        <ul className="divide-y divide-border/50">
          {events.map((e) => (
            <li key={e.id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2.5 transition-colors hover:bg-muted/50">
              {e.held ? (
                <Tone tone={e.held === "estop" ? "bad" : "warn"} className="h-5 text-[11px]">
                  <span aria-hidden="true">{e.held === "estop" ? "■" : "◇"}</span> {HELD_LABEL[e.held]}
                </Tone>
              ) : (
                <Tone tone={COST_TONE[e.status] ?? "muted"} className="h-5 text-[11px]">
                  <span aria-hidden="true">{COST_SYM[e.status] ?? "?"}</span> {COST_STATUS[e.status] ?? e.status}
                </Tone>
              )}
              <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-muted-foreground">
                {e.agentId && <AgentChip id={e.agentId} size={18} className="text-xs font-medium text-foreground" />}
                {e.brain && <span>두뇌 {e.brain}</span>}
                <span className="tnum">{e.usageKnown ? `토큰 ${num(tokensOf(e))}` : "토큰 모름"}</span>
                <span className="tnum">{fmt("wall_ms", e.wallMs)}</span>
                <span className="tnum inline-flex items-center gap-1">
                  <Coins className="size-3" aria-hidden="true" />
                  {e.usd === null ? "—" : usd(e.usd)}
                </span>
                <IdChip id={e.runId} max="6rem" className="h-5" />
              </div>
              <When iso={e.at} className="text-xs" />
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export function BudgetPage() {
  const session = useStore(sessionStore);
  const back = useStore(chatReturnStore);
  const q = useApi<Overview>("/api/budget");
  const dir = useDir();
  const permit = usePermit();
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const o = q.data;
  const canEdit = session !== null && session.person.role !== "viewer";
  const owner = session?.person.role === "owner";
  const stopped = o.policies.filter((p) => p.state === "hard").length;
  return (
    <div className="space-y-6">
      <PageHeader
        title="예산"
        actions={<>
          {back && <Button variant="outline" className="rounded-full" onClick={() => {
            const href = beginChatReturn();
            if (href === location.hash) restoreAgentChat(href);
            else if (href) go(href);
          }}>대화로 돌아가기</Button>}
          {canEdit && <Button size="sm" className="rounded-full" onClick={() => jumpToForm("new-policy")}><Plus /> 정책 만들기</Button>}
        </>}
        description="두뇌를 부르는 일(맡기기·리뷰)과 관측 읽기는 예산 안에서만 시작해요. 한도에 닿으면 멈추고, 카드를 '적용'해야 다시 돌아요."
        meta={
          <>
            {stopped > 0 && <Tone tone="bad">■ 멈춘 예산 {stopped}</Tone>}
            {o.unsettledRuns > 0 && <Tone tone="info">◇ 정산 전 run {o.unsettledRuns}</Tone>}
            {(o.deploys?.month ?? 0) > 0 && <Tone tone="muted" title="배포는 두뇌를 부르지 않아 예산에 세지 않아요">↑ 이번 달 배포 {o.deploys?.month} · 예산 밖(참고)</Tone>}
            <Tone tone="muted">
              <Gauge className="size-3" aria-hidden="true" /> {o.month.key} (UTC)
            </Tone>
          </>
        }
      />
      {o.unset.global && <UnsetBanner o={o} canEdit={owner} reload={q.reload} />}
      {o.policies.length === 0 ? (
        <div className="surface">
          <EmptyState title="아직 예산이 없어요" hint={o.unset.global ? "아래에서 한도를 정하거나 '무제한'으로 둬 주세요." : "정책이 없으면 맡기기가 막혀요. 아래에서 한도를 정하거나 '무제한'으로 둬 주세요."} />
        </div>
      ) : (
        <div className="stagger grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {o.policies.map((p) => (
            <PolicyCard key={`${p.id}:${p.version}`} p={p} editWhy={policyEditWhy(permit.why, policyProjectId(p, (id) => dir.agentOf(id)?.projectId))} reload={q.reload} />
          ))}
        </div>
      )}
      {canEdit && <NewPolicy reload={q.reload} policies={o.policies} />}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        {/* 해요체 쉬운 말(ORB-312 2) + 관측 읽기도 멈춘다(ORB-314) — 두 고침을 함께 */}
        <Section title="사건" description="경고 선에 닿으면 알림만 하고, 한도에 닿으면 새 맡기기와 관측 읽기를 멈춰요. 멈춤은 카드를 적용하거나 다음 창으로 넘어가야 풀려요." bodyClassName="px-2 pb-2">
          {o.incidents.length === 0 ? (
            <EmptyState compact title="조용해요" hint="한도에 가까워지면 여기에 남아요." />
          ) : (
            <ul className="divide-y divide-border/50">
              {o.incidents.map((i) => (
                <li key={i.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                  <StateBadge k={i.level} table={INCIDENT_STATE} />
                  {/* 이름·지표는 자르지 않는다 — 카드 링크·표지가 붙은 줄에서 'uat-budg…'·'전체 · 실…'로 잘려 어느 지표인지 안 보였다. 좁으면 다음 줄로(ORB-325 4·5) */}
                  <span className="min-w-0 flex-[1_1_12rem] break-keep text-sm font-medium [overflow-wrap:anywhere]">
                    {i.scopeName}
                    {i.metric && <span className="text-muted-foreground"> · {METRIC[i.metric]}</span>}
                  </span>
                  <span className="text-xs text-muted-foreground">{i.resolvedAt ? (RESOLUTION[i.resolution ?? ""] ?? "풀림") : "열림"}</span>
                  {i.approvalId && (
                    <a href={`#/approvals/${enc(i.approvalId)}`} className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">
                      카드 {i.approvalStatus && <StateBadge k={i.approvalStatus} className="h-5" />}
                    </a>
                  )}
                  <When iso={i.openedAt} className="text-xs" />
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title="이번 달 합계" description="두뇌별 · 프로젝트별(UTC 월)" action={<SumLine s={o.totals.month} />}>
          {o.totals.byBrain.length === 0 ? (
            <EmptyState compact title="이번 달엔 아직 쓴 게 없어요" hint="두뇌를 부른 실행이 끝나면 두뇌별·프로젝트별로 여기에 더해져요." />
          ) : (
            <div className="space-y-4">
              <ul className="space-y-2">
                {o.totals.byBrain.map((b) => (
                  <li key={b.key ?? "-"} className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span className="text-sm font-medium">두뇌 {b.key ?? "없음"}</span>
                    <SumLine s={b} />
                  </li>
                ))}
              </ul>
              <ul className="space-y-2 border-t border-border/60 pt-3">
                {o.totals.byProject.map((b) => (
                  <li key={b.key ?? "-"} className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    {b.key ? (
                      <a href={`#/projects/${enc(b.key)}`} className="text-sm font-medium hover:underline">
                        {b.name ?? b.key}
                      </a>
                    ) : (
                      <span className="text-sm font-medium">프로젝트 없음</span>
                    )}
                    <SumLine s={b} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Section>
      </div>
      <Ledger />
    </div>
  );
}
