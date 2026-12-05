import { useId, useState } from "react";
import { useVisibleActivity } from "@/hooks/use-activity";
import type { ActivityRun } from "@/lib/activity";
import { activityRunResult } from "@/lib/activity-view";
import type { Run } from "@/lib/types";
import { ActivityStatus } from "./live-pulse";
import { RunLine } from "./run-line";

const LIMIT = 5;

export type LiveBandProps = {
  runs: readonly ActivityRun[];
  connected: boolean;
  disconnected?: boolean;
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
  /** Only use an outcome from the matching execution record. 기록에 없는 줄도 '기록 없음'으로 알린다(ORB-536-1). */
  outcomes?: ReadonlyMap<string, Pick<Run, "kind" | "status" | "refs" | "outcome" | "summary" | "error">>;
  /** Omit the local region if the screen already provides its own. */
  announce?: boolean;
};

export function LiveBand({ runs, connected, disconnected, loading, error, onRetry, outcomes, announce = true }: LiveBandProps) {
  const [expanded, setExpanded] = useState(false);
  const titleId = useId();
  const moreId = useId();
  const visible = useVisibleActivity(runs);
  const running = visible.filter(run => run.status === "running");
  const recent = visible.filter(run => run.status !== "running");
  const count = [running.length > 0 && `실행 중 ${running.length}`, recent.length > 0 && `방금 끝남 ${recent.length}`].filter(Boolean).join(" · ");
  const ordered = [...running, ...recent];
  const first = ordered.slice(0, LIMIT);
  const rest = ordered.slice(LIMIT);
  const state = error ? "활동을 확인하지 못했어요." : disconnected ? null
    : loading ? "활동을 읽는 중이에요." : !connected ? "활동을 확인하는 중이에요." : null;
  // 기록이 없어도(아직 못 읽음 · 60건 밖) 판정 함수를 부른다 - 위임 · 리뷰의 끝을 성공으로 읽지 않게(ORB-536-1)
  const resultOf = (run: ActivityRun) => activityRunResult(outcomes?.get(run.id));
  const rows = (items: readonly ActivityRun[]) => items.map(run =>
    <li key={run.id}><RunLine run={run} connected={connected} {...resultOf(run)} /></li>);

  return <section className="live-band" aria-labelledby={titleId}>
    <header className="lb-head">
      <h2 id={titleId}>지금 · 방금 끝난 일</h2>
      {state === null && !disconnected && count && <span className="lb-count">{count}</span>}
      {disconnected && <span className="text-xs text-warn">실시간 끊김</span>}
      <span className="lb-hint">줄을 누르면 그 이슈로 가요</span>
      <a href="#/runs">실행 기록 →</a>
    </header>
    {state !== null && <div className="lb-empty">
      <p>{state}</p>
      {error && onRetry && <button type="button" className="text-primary hover:underline" onClick={onRetry}>다시 읽기</button>}
    </div>}
    {state === null && !disconnected && running.length === 0 && recent.length > 0 && <div className="lb-empty">
      <p>지금 도는 일은 없어요. 아래는 방금 끝난 일이에요.</p>
    </div>}
    {state === null && !disconnected && ordered.length === 0 && <div className="lb-empty">
      <p>지금 일하는 에이전트가 없어요. 이슈를 맡기면 여기에 한 줄씩 보여요.</p>
      <a href="#/work">이슈 보기</a>
    </div>}
    {first.length > 0 && <ul className="lb-rows">{rows(first)}</ul>}
    {rest.length > 0 && <>
      <button type="button" className="lb-more" aria-expanded={expanded} aria-controls={moreId}
        onClick={() => setExpanded(value => !value)}>{expanded ? "접기" : `+${rest.length}명 더 보기`}</button>
      <ul className="lb-rows" id={moreId} hidden={!expanded}>{rows(expanded ? rest : [])}</ul>
    </>}
    {announce && <ActivityStatus runs={visible} connected={connected} resultOf={resultOf} />}
  </section>;
}
