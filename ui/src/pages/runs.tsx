// 실행 기록 - 에이전트가 깨어나 한 일(지켜보기·맡기기·정기 점검·알림·배포·관측). 비용은 구조 이벤트에서만 읽는다.
// 결과·사유 코드는 run-text 표로 한국어 문장이 되고, 원래 코드는 작은 보조 표지(CodeHint)로만 보인다(ORB-255).
import { Coins } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ActivityStatus } from "@/components/live-pulse";
import { RunLine as LiveRunLine } from "@/components/run-line";
import { AgentChip, CodeHint, EmptyState, ErrorState, IdChip, ListGroup, ListRow, NeedButtons, Notice, PageHeader, PageSkeleton, Section, StateBadge, Tone, When, Why } from "@/components/common";
import { nextReadOrder, useApi } from "@/hooks/use-api";
import { useActivity } from "@/hooks/use-activity";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import { type EstopCtx, type NextStep, liftSteps, nextSteps } from "@/lib/plain";
import { enc, get } from "@/lib/api";
import type { RunFocus } from "@/lib/route";
import { num, usd } from "@/lib/format";
import { COST_STATUS } from "@/lib/labels";
import { DEFAULT_RUN_FILTER, type RunFilter, runsQuery } from "@/lib/run-filter";
import { runChangeStore, sessionChangeStore } from "@/lib/store";
import { runsEmpty, runsListEmpty } from "@/lib/empty";
import { CHECK_WHEN_CLASS, PROBLEM_BADGES, type RunLine, checkWhen, runBadge, runCostText, runCostTotal, runHeadWraps, runKindLabel, runLine, runSteps } from "@/lib/run-text";
import { cn } from "@/lib/utils";
import type { Run } from "@/lib/types";
import type { ActivityRun } from "@/lib/activity";
import { candidateCardHref } from "@/lib/decision";
import { collapseWorkTitle } from "@/lib/work-title";
import "@/components/issue-activity.css";

/** 실행 기록이 없을 때(ORB-294) - 에이전트가 없으면 만들러(두뇌가 없으면 두뇌 연결로), 있으면 하트비트로. 만들 권한이 없으면 버튼 대신 이유. */
function RunsEmpty() {
  const dir = useDir();
  const permit = usePermit();
  // 두뇌 목록은 일하는 에이전트가 없을 때만 읽는다(두뇌 연결로 보낼지 정할 때만 필요)
  const brains = useApi<unknown>(dir.ready && !dir.agents.some((a) => a.status !== "retired") ? "/api/brains" : null);
  if (!dir.ready) return <EmptyState compact title="실행 기록이 없어요" />;
  const e = runsEmpty(dir.agents, brains.error === null ? brains.data : undefined);
  const why = e.action.create === "agent" ? permit.whyCreate("agent") : null;
  return <EmptyState compact title={e.title} hint={e.hint} action={why === null ? <NeedButtons actions={[e.action]} /> : <Why why={why} />} />;
}

/**
 * 막힌 실행 줄의 다음 길 - 위임 사전 검사 막힘은 이유가 코드 없는 문장이라 runSteps 가 길을 못 고른다.
 * 그때는 결과(admission:<코드>)의 코드로 고른다 - 모두 멈춤이면 하트비트, 실행 환경이면 실행 환경·프로젝트, 예산이면 예산.
 */
function rowSteps(r: Run, line: RunLine, estop?: EstopCtx): NextStep[] {
  if (r.status === "failed" && r.outcome === "rejected") {
    const clarity = r.refs.clarify;
    if (r.kind !== "manual" || clarity === null || typeof clarity !== "object" || !("purpose" in clarity)) return [];
    if (r.error === "되묻기 모델이 코드 사본을 바꿔 답을 버렸어요" || r.error === "되묻기 모델이 허용 밖 도구를 불러 답을 버렸어요") {
      return [{ text: "다른 모델 확인하기", href: "#/brains" }];
    }
    if (clarity.purpose === "work" && r.agentId) return [{ text: "에이전트 대화 보기", href: `#/agents/${enc(r.agentId)}` }];
  }
  const steps = runSteps(r, line, estop);
  const code = /^admission:(\S+)$/.exec((r.outcome ?? "").trim())?.[1];
  return steps.length > 0 || r.status !== "held" || code === undefined ? steps : liftSteps(nextSteps(code, r.projectId), estop);
}

const STORED_OUTCOME_SUFFIX = /\s*\((failed|cancelled|timeout|unavailable|rejected)\)(?=\s*(?:[.!]|$))/;

type RunActivities = { activities?: ReadonlyMap<string, ActivityRun>; connected?: boolean };

/** 실행 종류와 요약 아래에 에이전트, 모델, 토큰, 비용, 실행 id를 둔다. */
/** estop: 모두 멈춤 맥락(ORB-324) - 부모 화면이 usePermit().estop 을 넘긴다. 없으면 예전처럼(저장된 글·길 그대로). */
export function RunRows({ runs, showAgent = true, estop, activities, connected = false }: { runs: Run[]; showAgent?: boolean; estop?: EstopCtx } & RunActivities) {
  if (runs.length === 0) return <RunsEmpty />;
  const safety = new Map<string, { number: number; roles: Set<string> }>();
  const rowWarnings = runs.map((r) => {
    const warnings = new Map<string, string[]>();
    for (const [role, key] of [["모델", "brainIsolationWarning"], ["리뷰", "reviewIsolationWarning"]] as const) {
      const text = r.refs[key];
      if (typeof text !== "string" || text.trim() === "") continue;
      const warning = safety.get(text) ?? { number: safety.size + 1, roles: new Set<string>() };
      warning.roles.add(role);
      safety.set(text, warning);
      warnings.set(text, [...(warnings.get(text) ?? []), role]);
    }
    return warnings;
  });
  // 같은 전문과 역할이 모든 줄에 해당하면 머리 띠 하나로 충분하다. 종류가 여럿이면 같은 번호로 연결한다.
  const numbered = safety.size > 1;
  const marked = numbered || new Set(rowWarnings.map((warnings) => [...warnings.values()].flat().join("·"))).size > 1;
  return (
    <div className="space-y-2">
    {/* 샌드박스 고지는 착수 카드 · 이슈 위임 칸 · 첫 세팅에서 한 번씩 - 실행 줄 · 실행 기록에서는 뺀다(ORB-432 F3, runLine 이 요약에서 걷는다) */}
    {[...safety].map(([text, warning]) => <Notice key={text} tone="warn"><span>{numbered && `경고 ${warning.number} · `}{[...warning.roles].join("·")} · {text}</span> <a href="#/exec" className="inline-flex min-h-6 items-center underline">실행 환경 보기</a></Notice>)}
    <ListGroup aria-label="실행 기록">
      {runs.map((r, i) => {
        const signal = r.status === "running" ? activities?.get(r.id) : undefined;
        const live = signal?.status === "running" && (!signal.project || signal.project.id === r.projectId)
          && (!signal.issue || signal.issue.id === r.workItemId) ? signal : undefined;
        const issueTitle = live?.issue?.title ? collapseWorkTitle(live.issue.title) : null;
        const cost = runCostText(r, usd) ?? (COST_STATUS[r.costStatus] ?? "확인 못 함");
        const line = runLine(r, estop?.now);
        const legacyOutcome = STORED_OUTCOME_SUFFIX.exec(line.text);
        const admission = r.outcome === "admission:ESTOP" && estop?.now === false ? undefined : /^admission:(\S+)$/.exec(r.outcome ?? "")?.[1];
        const inquiryCode = (line.reasonCode ?? line.code ?? admission ?? legacyOutcome?.[1])?.replace(/^admission:/, "");
        // 성공한 줄의 코드(JENKINS_SUCCESS_APP_PENDING 등)는 문의할 원인이 아니라 기록용이다 - 문장 옆이 아니라 아래 작은 기록 줄로(#436)
        const quietCode = r.status === "succeeded" && !line.reason;
        const text = legacyOutcome === null ? line.text : line.text.replace(STORED_OUTCOME_SUFFIX, "");
        const wrap = runHeadWraps(r);
        const kind = runKindLabel(r);
        const prefix = text.startsWith(`${kind}를 `) ? `${kind}를 ` : `${kind} `;
        const summary = text === kind ? "" : text.startsWith(prefix) ? text.slice(prefix.length) : text;
        const commit = line.hash;
        const change = r.projectId && typeof r.refs.repoRoot === "string" && r.refs.repoRoot !== ""
          ? candidateCardHref(`#/projects/${enc(r.projectId)}/repos/${enc(r.refs.repoRoot)}`, typeof r.refs.commit === "string" ? r.refs.commit : null, typeof r.refs.base === "string" ? r.refs.base : null) : null;
        return (
          <div key={r.id}>
          <ListRow twoLine wrapTitle={wrap} title={<span>
              {issueTitle && <span className="block truncate" title={issueTitle}>{issueTitle}</span>}
              {/* 보류·실패 줄의 이유 문장은 접어서 다 보인다 - 남은 폭이 12rem 보다 좁으면 다음 줄로 내려가 넓게(ORB-325 3) */}
              <span className={wrap ? "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5" : "flex min-w-0 items-center gap-2"}>
                <span className="shrink-0 text-sm font-medium">{kind}</span>{" "}
                {r.summary?.trim() && summary && checkWhen(r) && <span className="shrink-0 text-xs font-medium">Orbit 검사·리뷰</span>}
                <span className={wrap ? "min-w-0 flex-[1_1_12rem] break-keep text-sm text-muted-foreground [overflow-wrap:anywhere]" : "truncate text-sm text-muted-foreground"} title={line.detail ?? (wrap ? undefined : text)}>
                  {summary}
                </span>
                {!line.reason && !quietCode && <CodeHint code={inquiryCode} />}
              </span>
              </span>} badges={<span className="contents">
                {marked && [...rowWarnings[i]!].map(([warning, roles]) => (
                  <Tone key={warning} tone="warn"><span aria-hidden="true">▲</span> 격리 약함 · {roles.join("·")}{numbered && ` · 경고 ${safety.get(warning)!.number}`}</Tone>
                ))}
                {live ? <span className="work-live-status"><LiveRunLine run={live} connected={connected} variant="row" /></span>
                  : <StateBadge k={runBadge(r, line.text)} />}
                {!live && checkWhen(r) && <span className={CHECK_WHEN_CLASS} data-testid="check-when">{checkWhen(r)}</span>}
              </span>} meta={<span className="inline-flex flex-wrap items-center gap-2">
                {showAgent && r.agentId && <AgentChip id={r.agentId} size={20} className="text-xs font-medium text-foreground" />}
                {live?.project?.name && <span className="rl-project max-w-full truncate" title={live.project.name}>{live.project.name}</span>}
                {r.brain && <span>모델 {r.brain}</span>}
                {commit && <span>커밋 <code className="font-mono text-xs">{commit}</code></span>}
                {r.usage && <span className="tnum">토큰 입력 {num(r.usage.in)} · 출력 {num(r.usage.out)}</span>}
                <span className="tnum">{cost}</span><IdChip id={r.id} max="6rem" className="min-h-6" />
              </span>} className={live ? "run-live-row" : undefined} time={<When iso={r.startedAt} className="text-xs" />}
              action={change ? <Button size="sm" variant="ghost" asChild><a href={change}>바뀐 내용 보기</a></Button> : r.workItemId ? <Button size="sm" variant="ghost" asChild><a href={`#/work/${enc(r.workItemId)}`}>이슈 보기</a></Button> : undefined} />
              {/* 이유와 다음 길은 줄 글과 같은 안쪽 여백에 둔다(줄 왼쪽 끝에 붙지 않게). 둘 다 없으면 이 칸도 없다 */}
              <div className="px-3 pb-2 empty:hidden">
              {/* 성공한 줄의 결과 코드는 문장 옆 · 메타 줄이 아니라 접힌 자리에(#436 가 15 - 가 16 의 지원 코드와 같은 꼴) */}
              {quietCode && inquiryCode && <details className="text-xs text-muted-foreground" data-testid="run-code">
                <summary className="min-h-6 w-fit cursor-pointer">문의할 때 알려 줄 코드</summary>
                <p className="mt-1"><CodeHint code={inquiryCode} title="결과 코드 - 문의할 때 알려 주세요" /></p>
              </details>}
              {line.reason && (
                <p className={`whitespace-pre-wrap break-words text-sm [overflow-wrap:anywhere] ${r.status === "failed" ? "text-destructive" : "text-foreground"}`}>
                  {line.reason} <CodeHint code={inquiryCode} />
                </p>
              )}
              {/* 막힌 실행은 풀러 가는 길(ORB-314 재확인 12 - 모두 멈춤이면 하트비트, 예산이면 예산) - 위임 사전 검사 막힘은 결과 코드로 */}
              {rowSteps(r, line, estop).map((x) => (
                <a key={x.href} href={x.href} className="mt-1 mr-3 inline-flex min-h-6 items-center text-xs font-medium text-primary hover:underline" data-testid="run-next-step">
                  {x.text}
                </a>
              ))}
            </div>
            </div>
        );
      })}
    </ListGroup>
    </div>
  );
}

/** 주소가 가리킨 실행 하나(#/runs?run=<id>) - 최근 목록 밖이어도 따로 읽어 맨 위에 보인다. 모양이 틀리거나 못 읽으면(404·권한 없음) 안내. */
function FocusedRun({ focus, activities, connected }: { focus: RunFocus } & RunActivities) {
  const estop = usePermit().estop; // 모두 멈춤 맥락(ORB-324)
  const one = useApi<{ run: Run }>(focus.id === null ? null : `/api/runs/${enc(focus.id)}`);
  if (focus.id === null || one.error) return <Notice tone="warn">그 실행을 찾지 못했어요. {focus.id && <IdChip id={focus.id} />}</Notice>;
  if (!one.data) return <PageSkeleton />;
  return (
    <Section title="가리킨 실행">
      <RunRows runs={[one.data.run]} activities={activities} connected={connected} estop={estop} />
    </Section>
  );
}

/** 결과 두 가지 중 현재 고른 쪽은 밑줄로 표시한다. */
function FilterChip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={cn("min-h-8 border-b-2 px-2.5 text-xs font-medium transition-colors", on ? "border-primary text-foreground" : "border-transparent hover:bg-muted")}>
      {children}
    </button>
  );
}

export function RunsPage({ focus = { asked: false, id: null }, project = "" }: { focus?: RunFocus; project?: string }) {
  const estop = usePermit().estop; // 모두 멈춤 맥락(ORB-324)
  const dir = useDir();
  // 프로젝트 화면의 링크에서 오면 그 프로젝트만(RV3-B4) - 프로젝트 버튼으로 풀 수 있다
  const [filter, setFilter] = useState<RunFilter>(project !== "" ? { ...DEFAULT_RUN_FILTER, projectId: project } : DEFAULT_RUN_FILTER);
  const q = useApi<RunPage>(runsQuery(filter));
  const activity = useActivity();
  const [loaded, setLoaded] = useState<LoadedRuns | null>(null);
  const pending = useRef<Promise<unknown> | null>(null);
  const continuationStarted = useRef(false);
  useEffect(() => () => { pending.current = null; }, []);
  const first = q.data;
  const [uncheckedChanges, setUncheckedChanges] = useState(() => new Map<string | null, number>());
  const [rereadOrder, setRereadOrder] = useState(0);
  const markRunChange = useEffectEvent(() => {
    if (!filter.problemsOnly || !continuationStarted.current) return;
    const change = runChangeStore.get();
    if (change === null || first?.runs.some((run) => run.id === change.id)) return;
    if (filter.projectId && change.projectId != null && change.projectId !== filter.projectId) return;
    setUncheckedChanges((previous) => new Map(previous).set(change.id, change.order));
  });
  useEffect(() => runChangeStore.subscribe(() => markRunChange()), []);
  // 새 첫 쪽에서 본 실행만 확인한다. 처음부터 다시 읽기를 눌렀으면 그때까지 받은 신호도 처리한다.
  let outstanding = uncheckedChanges;
  if (first && uncheckedChanges.size > 0) {
    const readOrder = q.readOrder ?? 0;
    const firstIds = new Set(first.runs.map((run) => run.id));
    for (const [id, order] of uncheckedChanges) {
      if (readOrder > order && (order <= rereadOrder || (id !== null && firstIds.has(id)))) {
        if (outstanding === uncheckedChanges) outstanding = new Map(uncheckedChanges);
        outstanding.delete(id);
      }
    }
    if (outstanding !== uncheckedChanges) setUncheckedChanges(outstanding);
  }
  let current = loaded;
  if (loaded && first && loaded.first !== first) {
    const gap = first.runs.length > 0 && !first.runs.some((run) => loaded.rows.has(run.id));
    // 겹치는 행이 없으면 새 첫 쪽의 끝부터 빠진 구간을 확인한다.
    const nextCursor = gap ? first.nextCursor ?? first.runs.at(-1)!.id : loaded.nextCursor;
    current = { ...loaded, first, rows: mergeRunRows(loaded.rows, indexRunRows(first.runs, q.readOrder ?? 0), null), nextCursor, failed: !gap && loaded.failed };
    setLoaded(current);
  }
  const page = current ? { runs: Array.from(current.rows.values(), ({ run }) => run), nextCursor: current.nextCursor } : first;
  // 첫 쪽만 갱신해도 그 아래에서 늦게 실패한 실행까지 읽었다는 뜻은 아니다.
  const needsReread = filter.problemsOnly && outstanding.size > 0;
  const filtered = filter.problemsOnly || filter.hideObserveReads || !!filter.projectId;
  const projectName = filter.projectId ? dir.projects.find((p) => p.id === filter.projectId)?.name ?? "고른 프로젝트" : null;
  // 거른 목록이 비었을 때만 거르지 않은 전체가 하나라도 있는지 본다(ORB-312 1) - 0건이면 거르기 안내가 아니라 처음 빈 상태.
  const any = useApi<{ runs: Run[] }>(filtered && page?.runs.length === 0 ? "/api/runs?limit=1" : null);
  function resetPages() {
    pending.current = null;
    continuationStarted.current = false;
    setLoaded(null);
  }
  const set = (patch: Partial<RunFilter>) => {
    const next = { ...filter, ...patch };
    if (runsQuery(next) === runsQuery(filter)) return;
    resetPages();
    setUncheckedChanges(new Map());
    setFilter(next);
  };
  async function loadMore(cursor: string) {
    if (!first || pending.current !== null || sessionChangeStore.get() !== null) return;
    continuationStarted.current = true;
    // 첫 쪽을 다시 읽는 중이어도 이어 읽기의 경계는 누른 순간의 목록에 고정한다.
    const initial = current ?? { first, rows: indexRunRows(first.runs, q.readOrder ?? 0), nextCursor: cursor };
    const readOrder = nextReadOrder();
    const request = get<unknown>(runsQuery(filter, cursor));
    pending.current = request;
    setLoaded((old) => ({ ...(old ?? initial), loading: true, failed: false }));
    try {
      const next = await request;
      if (pending.current !== request) return;
      if (sessionChangeStore.get() !== null) {
        setLoaded((old) => old && { ...old, loading: false, failed: false });
        return;
      }
      const { rows, nextCursor } = readContinuation(next, readOrder);
      if (nextCursor === cursor) throw new Error("이어 읽기 위치가 바뀌지 않았어요");
      setLoaded((old) => old && { ...old, rows: mergeRunRows(old.rows, rows, cursor), nextCursor: old.nextCursor === cursor ? nextCursor : old.nextCursor, loading: false, failed: false });
    } catch {
      if (pending.current === request) setLoaded((old) => old && { ...old, loading: false, failed: old.nextCursor === cursor });
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }
  if (q.error && !current) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!page) return <PageSkeleton />;
  // 「문제만」은 서버가 실패 · 보류 · 성공 실행을 주고, 화면이 줄 표지(runBadge)와 같은 규칙으로 문제 줄만 남긴다(ORB-436) -
  // 위임은 끝났어도 검사가 실패했거나 통과를 확인하지 못한 후보도 문제다. 쪽 · 이어 읽기 · 빈틈 확인은 서버가 준 줄 그대로 쓴다.
  const { runs: readRuns, nextCursor } = page;
  const runs = filter.problemsOnly ? readRuns.filter((r) => PROBLEM_BADGES.has(runBadge(r, runLine(r, estop?.now).text))) : readRuns;
  // 읽은 쪽에 문제 줄이 없어도 더 읽을 기록이 남았으면 '없음'이라고 하지 않는다
  const moreToRead = typeof nextCursor === "string" && nextCursor !== "";
  const displayedIds = new Set(runs.filter(run => run.status === "running").map(run => run.id));
  if (focus.asked && focus.id !== null) displayedIds.add(focus.id);
  const live = activity.runs.filter(run => run.status === "running" && displayedIds.has(run.id));
  const activities = new Map(live.map(run => [run.id, run]));
  const running = runs.filter((r) => r.status === "running").length;
  const failed = runs.filter((r) => r.status === "failed").length;
  // 구독 run 은 금액 합에서 빼고 따로 센다(ORB-539)
  const spent = runCostTotal(runs);
  return (
    <div className="space-y-7">
      <PageHeader
        title="실행 기록"
        description="에이전트가 한 일과 든 비용을 봐요."
        meta={
          <>
            {running > 0 && <Tone tone="info">● 실행 중 {running}</Tone>}
            {/* 지금 거르기로 읽은 줄 안의 수 - 범위를 같이 말한다(ORB-317 D-19) */}
            {failed > 0 && <Tone tone="bad">✕ 실패 {failed} · 보이는 {runs.length}건 중</Tone>}
            <Tone tone="muted">
              <Coins className="size-3" aria-hidden="true" /> {usd(spent.usd)}{spent.unknown && " + 확인 못 한 비용"}{spent.subscription > 0 && ` · 구독 ${spent.subscription}건`}
            </Tone>
          </>
        }
      />
      <ActivityStatus runs={live} connected={activity.connected} />
      {q.error && <Notice tone="warn" action={<Button size="sm" variant="outline" onClick={q.reload}>다시 읽기</Button>}>최근 실행을 다시 읽지 못했어요.</Notice>}
      {estop.now === true && <Notice tone="bad" action={<Button size="sm" variant="outline" asChild><a href="#/heartbeat">상태 보기</a></Button>}>모두 멈춤 중이에요. 새 자동 실행과 배포를 시작하지 않아요.</Notice>}
      <details className="text-xs text-muted-foreground"><summary className="min-h-6 cursor-pointer">비용을 읽는 기준</summary><Why why="비용은 실행이 남긴 사용량 기록에서만 읽어요. 확인 못 한 비용은 0원이 아니에요." /></details>
      {focus.asked && <FocusedRun focus={focus} activities={activities} connected={activity.connected} />}
      <Section
        title={`최근 ${runs.length}건`}
        action={
          <div role="group" aria-label="실행 기록 거르기" className="flex flex-wrap items-center gap-1.5" data-testid="run-filter">
            <div role="group" aria-label="실행 결과" className="flex items-center gap-1">
              <FilterChip on={!filter.problemsOnly} onClick={() => set({ problemsOnly: false })}>전체 결과</FilterChip>
              <FilterChip on={filter.problemsOnly} onClick={() => set({ problemsOnly: true })}>문제만</FilterChip>
            </div>
            <label className="inline-flex min-h-8 cursor-pointer items-center gap-2 px-2.5 text-xs font-medium">
              <Checkbox checked={filter.hideObserveReads} onCheckedChange={(checked) => set({ hideObserveReads: checked === true })} />
              모니터링 정기 읽기 숨기기
            </label>
            {projectName !== null && <FilterChip on onClick={() => set({ projectId: undefined })}>{projectName} 만 · 풀기</FilterChip>}
          </div>
        }
       
      >
        {runs.length === 0 && readRuns.length > 0 && moreToRead ? (
          <p role="status" className="text-sm text-muted-foreground" data-testid="problems-none-yet">읽은 {readRuns.length}건에는 문제 실행이 없어요. 더 보기로 이전 기록을 확인해 주세요.</p>
        ) : runsListEmpty(runs.length, filtered, any.error === null ? any.data?.runs.length : undefined) === "filtered" ? (
          <EmptyState onClearFilters={() => set({ problemsOnly: false, hideObserveReads: false, projectId: undefined })} compact />
        ) : (
          <RunRows runs={runs} activities={activities} connected={activity.connected} estop={estop} />
        )}
        {moreToRead && (current !== null || !needsReread) ? (
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            <p role={current?.failed ? "alert" : "status"} className="text-xs text-muted-foreground">
              {current?.failed ? "이전 기록을 이어 읽지 못했어요." : "아직 더 읽을 기록이 있어요."}
            </p>
            <Button size="sm" variant="outline" disabled={current?.loading} aria-busy={current?.loading} onClick={() => void loadMore(nextCursor)}>
              {current?.loading ? "이전 기록을 읽는 중…" : "더 보기"}
            </Button>
          </div>
        ) : needsReread ? (
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            <p role="status" className="text-xs text-muted-foreground">실행 기록이 바뀌었어요. 이전 기록을 다시 확인해 주세요.</p>
            <Button size="sm" variant="outline" onClick={() => { resetPages(); setRereadOrder(nextReadOrder()); q.reload(); }}>처음부터 다시 읽기</Button>
          </div>
        ) : !q.error && <p role="status" className="text-xs text-muted-foreground">{nextCursor === null ? "전체를 읽었어요." : "남은 기록을 확인하지 못했어요."}</p>}
      </Section>
    </div>
  );
}

type RunPage = { runs: Run[]; nextCursor?: string | null };
type ReadRun = { run: Run; readOrder: number };
type RunRowsById = Map<string, ReadRun>;
type LoadedRuns = { first: RunPage; rows: RunRowsById; nextCursor: RunPage["nextCursor"]; loading: boolean; failed: boolean };

function indexRunRows(runs: Run[], readOrder: number): RunRowsById {
  return new Map(runs.map((run) => [run.id, { run, readOrder }]));
}

function isRunRow(value: unknown): value is Run {
  if (typeof value !== "object" || value === null) return false;
  const { id, refs, kind, status, summary, outcome, error, startedAt, agentId, projectId, workItemId, brain, costStatus, costUsd, usage } = value as Partial<Run>;
  return typeof id === "string" && id !== "" && typeof refs === "object" && refs !== null && !Array.isArray(refs) &&
    typeof kind === "string" && typeof status === "string" && typeof startedAt === "string" &&
    [summary, outcome, error, agentId, projectId, workItemId, brain, costStatus].every((text) => text == null || typeof text === "string") &&
    (costUsd === null || (typeof costUsd === "number" && Number.isFinite(costUsd))) &&
    (usage == null || (typeof usage.in === "number" && typeof usage.out === "number"));
}

function readContinuation(value: unknown, readOrder: number): { rows: RunRowsById; nextCursor: string | null } {
  if (typeof value !== "object" || value === null) throw new Error("이전 실행 기록 응답을 읽지 못했어요");
  const { runs, nextCursor } = value as Partial<RunPage>;
  if (!Array.isArray(runs) || !runs.every(isRunRow) || (nextCursor !== null && (typeof nextCursor !== "string" || nextCursor === ""))) {
    throw new Error("이전 실행 기록 응답을 읽지 못했어요");
  }
  return { rows: indexRunRows(runs, readOrder), nextCursor };
}

function latestRun(old: ReadRun | undefined, incoming: ReadRun): ReadRun {
  if (old === undefined) return incoming;
  // 완료는 서버에서 한 번만 기록된다. 요청과 실제 조회 순서가 어긋나도 실행 중으로 돌아가지 않는다.
  if (old.run.status === "running" && incoming.run.status !== "running") return incoming;
  if (old.run.status !== "running" && incoming.run.status === "running") return old;
  return incoming.readOrder >= old.readOrder ? incoming : old;
}

function mergeRunRows(previous: RunRowsById, incoming: RunRowsById, cursor: string | null): RunRowsById {
  const rows: RunRowsById = new Map();
  const insertPage = () => {
    for (const [id, entry] of incoming) if (!rows.has(id)) rows.set(id, latestRun(previous.get(id), entry));
  };
  if (cursor === null) insertPage();
  for (const [id, entry] of previous) {
    const update = incoming.get(id);
    if (!rows.has(id)) rows.set(id, update === undefined ? entry : latestRun(entry, update));
    if (id === cursor) insertPage();
  }
  if (cursor !== null && !previous.has(cursor)) insertPage();
  return rows;
}
