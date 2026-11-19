// 실행 기록 — 에이전트가 깨어나 한 일(지켜보기·맡기기·정기 점검·알림·배포·관측). 비용은 구조 이벤트에서만 읽는다.
// 결과·사유 코드는 run-text 표로 한국어 문장이 되고, 원래 코드는 작은 보조 표지(CodeHint)로만 보인다(ORB-255).
import { Coins } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { AgentChip, CodeHint, EmptyState, ErrorState, IdChip, ListGroup, ListRow, NeedButtons, Notice, PageHeader, PageSkeleton, Section, StateBadge, Tone, When, Why } from "@/components/common";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { usePermit } from "@/hooks/use-permit";
import type { EstopCtx } from "@/lib/plain";
import { enc } from "@/lib/api";
import type { RunFocus } from "@/lib/route";
import { num, usd } from "@/lib/format";
import { COST_STATUS } from "@/lib/labels";
import { canLoadMore, DEFAULT_RUN_FILTER, RUN_PAGE, type RunFilter, runsQuery } from "@/lib/run-filter";
import { runsEmpty, runsListEmpty } from "@/lib/empty";
import { runHeadWraps, runKindLabel, runLine, runSteps } from "@/lib/run-text";
import { cn } from "@/lib/utils";
import type { Run } from "@/lib/types";
import { candidateCardHref } from "@/lib/decision";

/** 실행 기록이 없을 때(ORB-294) — 에이전트가 없으면 만들러(두뇌가 없으면 두뇌 연결로), 있으면 하트비트로. 만들 권한이 없으면 단추 대신 이유. */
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

/** 실행 줄 — 넓은 화면에서는 한 줄, 좁으면 두 줄로 접힌다(가로 스크롤 없음). */
/** estop: 모두 멈춤 맥락(ORB-324) — 부모 화면이 usePermit().estop 을 넘긴다. 없으면 예전처럼(저장된 글·길 그대로). */
export function RunRows({ runs, showAgent = true, estop }: { runs: Run[]; showAgent?: boolean; estop?: EstopCtx }) {
  if (runs.length === 0) return <RunsEmpty />;
  const safety = new Map<string, Set<string>>();
  for (const r of runs) for (const [role, key] of [["모델", "brainIsolationWarning"], ["리뷰", "reviewIsolationWarning"]] as const) {
    const text = r.refs[key];
    if (typeof text !== "string") continue;
    if (!safety.has(text)) safety.set(text, new Set());
    safety.get(text)!.add(role);
  }
  const admission = runs.some((r) => /사전 검사에서 막혔어요|입장 검사에서 막혔다/.test(r.summary));
  return (
    <div className="space-y-2">
    {[...safety].map(([text, roles]) => <Notice key={text} tone="warn"><span>{[...roles].join("·")} · {text}</span> <a href="#/exec" className="underline">실행 환경 보기</a></Notice>)}
    {admission && <Notice tone="warn">사전 검사에서 막혔어요 - 이슈는 할 일로 남아요. <a href="#/budget" className="underline">예산 보기</a></Notice>}
    <ListGroup aria-label="실행 기록">
      {runs.map((r) => {
        const cost = r.costUsd !== null ? usd(r.costUsd) : (COST_STATUS[r.costStatus] ?? "확인 못 함");
        const line = runLine(r, estop?.now);
        const wrap = runHeadWraps(r);
        const kind = runKindLabel(r);
        const summary = line.text.startsWith(kind) ? line.text.slice(kind.length).trim() : line.text;
        const text = /사전 검사에서 막혔어요|입장 검사에서 막혔다/.test(r.summary) ? "사전 검사에서 막힘" : summary;
        const change = r.projectId && typeof r.refs.repoRoot === "string" && r.refs.repoRoot !== ""
          ? candidateCardHref(`#/projects/${enc(r.projectId)}/repos/${enc(r.refs.repoRoot)}`, typeof r.refs.commit === "string" ? r.refs.commit : null, typeof r.refs.base === "string" ? r.refs.base : null) : null;
        return (
          <div key={r.id}>
          <ListRow wrapTitle={wrap} title={<span>
              {/* 보류·실패 줄의 이유 문장은 접어서 다 보인다 — 남은 폭이 12rem 보다 좁으면 다음 줄로 내려가 넓게(ORB-325 3) */}
              <span className={wrap ? "flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5" : "flex min-w-0 items-center gap-2"}>
                <span className="shrink-0 text-sm font-medium">{kind}</span>{" "}
                <span className={wrap ? "min-w-0 flex-[1_1_12rem] break-keep text-sm text-muted-foreground [overflow-wrap:anywhere]" : "truncate text-sm text-muted-foreground"} title={wrap ? undefined : line.text}>
                  {/* 커밋 해시는 고정폭(ORB-295 Z-15) — 글의 나머지는 비례 글꼴 */}
                  {line.hash ? text.replace(line.hash, "").replace("후보  ·", "후보 ·") : text}
                </span>
                <CodeHint code={line.code} />
              </span>
              </span>} badges={<StateBadge k={r.kind === "review" && /지적 없음/.test(line.text) ? "pending" : r.status} text={r.kind === "review" && /지적 없음/.test(line.text) ? "지적 없음 · 승인 아님" : undefined} />} meta={<span className="inline-flex flex-wrap items-center gap-2">
                {showAgent && r.agentId && <AgentChip id={r.agentId} size={20} className="text-xs font-medium text-foreground" />}
                {r.brain && <span>모델 {r.brain}</span>}
                {r.usage && <span className="tnum">토큰 {num(r.usage.in)}/{num(r.usage.out)}</span>}
                <span className="tnum">{cost}</span><IdChip id={line.hash ?? r.id} max="6rem" className="min-h-6" />
              </span>} time={<When iso={r.startedAt} className="text-xs" />}
              action={change ? <Button size="sm" variant="ghost" asChild><a href={change}>바뀐 내용 보기</a></Button> : r.workItemId ? <Button size="sm" variant="ghost" asChild><a href={`#/work/${enc(r.workItemId)}`}>이슈 보기</a></Button> : undefined} />
              {line.reason && (
                <p className="mt-1 whitespace-pre-wrap break-words text-sm text-destructive [overflow-wrap:anywhere]">
                  {line.reason} <CodeHint code={line.reasonCode} />
                </p>
              )}
              {/* 막힌 실행은 풀러 가는 길(ORB-314 재확인 12 — 모두 멈춤이면 하트비트, 예산이면 예산) */}
              {runSteps(r, line, estop).map((x) => (
                <a key={x.href} href={x.href} className="mt-1 mr-3 inline-block text-xs font-medium text-primary hover:underline" data-testid="run-next-step">
                  {x.text}
                </a>
              ))}
            </div>
        );
      })}
    </ListGroup>
    </div>
  );
}

/** 주소가 가리킨 실행 하나(#/runs?run=<id>) — 최근 목록 밖이어도 따로 읽어 맨 위에 보인다. 모양이 틀리거나 못 읽으면(404·권한 없음) 안내. */
function FocusedRun({ focus }: { focus: RunFocus }) {
  const estop = usePermit().estop; // 모두 멈춤 맥락(ORB-324)
  const one = useApi<{ run: Run }>(focus.id === null ? null : `/api/runs/${enc(focus.id)}`);
  if (focus.id === null || one.error) return <Notice tone="warn">그 실행을 찾지 못했어요. {focus.id && <IdChip id={focus.id} />}</Notice>;
  if (!one.data) return <PageSkeleton />;
  return (
    <Section title="가리킨 실행" bodyClassName="px-2 pb-2">
      <RunRows runs={[one.data.run]} estop={estop} />
    </Section>
  );
}

/** 거르기 알약 하나 — 누른 상태는 aria-pressed. */
function FilterChip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={cn("min-h-8 border-b-2 px-2.5 text-xs font-medium transition-colors", on ? "border-primary text-foreground" : "border-transparent hover:bg-muted")}>
      {children}
    </button>
  );
}

export function RunsPage({ focus = { asked: false, id: null } }: { focus?: RunFocus }) {
  const estop = usePermit().estop; // 모두 멈춤 맥락(ORB-324)
  const [filter, setFilter] = useState<RunFilter>(DEFAULT_RUN_FILTER);
  const q = useApi<{ runs: Run[] }>(runsQuery(filter));
  const filtered = filter.problemsOnly || filter.hideObserveReads;
  // 거른 목록이 비었을 때만 거르지 않은 전체가 하나라도 있는지 본다(ORB-312 1) — 0건이면 거르기 안내가 아니라 처음 빈 상태.
  const any = useApi<{ runs: Run[] }>(filtered && q.data?.runs.length === 0 ? "/api/runs?limit=1" : null);
  const set = (patch: Partial<RunFilter>) => setFilter((f) => ({ ...f, ...patch, limit: "limit" in patch ? patch.limit! : RUN_PAGE }));
  if (q.error) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <PageSkeleton />;
  const runs = q.data.runs;
  const running = runs.filter((r) => r.status === "running").length;
  const failed = runs.filter((r) => r.status === "failed").length;
  const spent = runs.reduce((s, r) => s + (r.costUsd ?? 0), 0);
  return (
    <div className="space-y-7">
      <PageHeader
        title="실행 기록"
        description="에이전트가 한 일과 든 비용을 봐요."
        meta={
          <>
            {running > 0 && <Tone tone="info">● 실행 중 {running}</Tone>}
            {/* 지금 거르기로 읽은 줄 안의 수 — 범위를 같이 말한다(ORB-317 D-19) */}
            {failed > 0 && <Tone tone="bad">✕ 실패 {failed} · 보이는 {runs.length}건 중</Tone>}
            <Tone tone="muted">
              <Coins className="size-3" aria-hidden="true" /> {usd(spent)}{runs.some((r) => r.costUsd === null) && " + 확인 못 한 비용"}
            </Tone>
          </>
        }
      />
      {estop.now === true && <Notice tone="bad" action={<Button size="sm" variant="outline" asChild><a href="#/heartbeat">상태 보기</a></Button>}>모두 멈춤 중이에요. 새 자동 실행과 배포를 시작하지 않아요.</Notice>}
      <details className="text-xs text-muted-foreground"><summary className="min-h-6 cursor-pointer">비용을 읽는 기준</summary><Why why="비용은 실행이 남긴 사용량 기록에서만 읽어요. 확인 못 한 비용은 0원이 아니에요." /></details>
      {focus.asked && <FocusedRun focus={focus} />}
      <Section
        title={`최근 ${runs.length}건`}
        action={
          <div role="group" aria-label="실행 기록 거르기" className="flex flex-wrap items-center gap-1.5" data-testid="run-filter">
            <FilterChip on={!filter.problemsOnly} onClick={() => set({ problemsOnly: false })}>전체 결과</FilterChip>
            <FilterChip on={filter.problemsOnly} onClick={() => set({ problemsOnly: true })}>실패·보류만</FilterChip>
            <FilterChip on={filter.hideObserveReads} onClick={() => set({ hideObserveReads: !filter.hideObserveReads })}>모니터링 정기 읽기 숨기기</FilterChip>
          </div>
        }
        bodyClassName="px-2 pb-2"
      >
        {runsListEmpty(runs.length, filtered, any.error === null ? any.data?.runs.length : undefined) === "filtered" ? (
          <EmptyState compact title="조건에 맞는 것이 없어요" action={<Button size="sm" variant="outline" onClick={() => setFilter({ problemsOnly: false, hideObserveReads: false, limit: RUN_PAGE })}>거르기 풀기</Button>} />
        ) : (
          <RunRows runs={runs} estop={estop} />
        )}
        {canLoadMore(runs.length, filter) && (
          <div className="flex justify-center pt-2">
            <Button size="sm" variant="outline" className="rounded-md" onClick={() => set({ limit: filter.limit + RUN_PAGE })}>
              더 보기
            </Button>
          </div>
        )}
      </Section>
    </div>
  );
}
