import { useEffect, useRef, useState } from "react";
import type { ActivityRun } from "@/lib/activity";
import { activityAnnouncement, activityView, activityViewKey, type ActivityViewOptions } from "@/lib/activity-view";
import { useActivityClock } from "@/hooks/use-activity";

export type LivePulseProps = ActivityViewOptions & { run: ActivityRun };
type TextField = "main" | "sub" | "mini" | "stageElapsed";

/** The timed words change independently of the row and have a static spoken equivalent. */
export function ActivityTimeText({ run, connected, outcome, field, spoken }: LivePulseProps & { field: TextField; spoken?: string }) {
  const text = useActivityClock(now => activityView(run, now, { connected, outcome })[field]);
  return <><span aria-hidden="true">{text}</span>{spoken && <span className="sr-only">{spoken}</span>}</>;
}

export function LivePulse({ run, hideSub, ...options }: LivePulseProps & { hideSub?: boolean }) {
  const { connected } = options;
  useActivityClock(now => activityViewKey(run, now, connected));
  const view = activityView(run, Date.now(), options);
  const [pulseAt, setPulseAt] = useState<string | null>(null);
  const previous = useRef(run.lastProgressAt);
  const signal = run.lastProgressAt;
  const active = view.state === "active";
  useEffect(() => {
    const changed = previous.current !== signal;
    previous.current = signal;
    setPulseAt(null);
    if (!changed || !active || signal === null || document.hidden) return;
    setPulseAt(signal);
    const timer = setTimeout(() => setPulseAt(null), 700);
    return () => clearTimeout(timer);
  }, [active, signal]);

  const timedMain = view.state === "quiet" || view.state === "long-quiet";
  const timedSub = active || timedMain || view.state === "busy";
  const spokenSub = view.state === "quiet" ? "아직 실행 중이에요." : view.state === "long-quiet" ? "끝나지 않았어요." : undefined;
  return <span className="pulse" data-live={view.state}>
    <span className="p-main">
      {/* 끝난 줄은 표지 기호(view.mark) 하나만 - 점 모양(실패는 네모)까지 두면 기호가 둘이 된다(ORB-536-1 '■ 실패했어요') */}
      {view.mark === null && <span className="p-dot" aria-hidden="true">
        {active && pulseAt !== null && pulseAt === signal && <span className="tick" key={pulseAt} />}
      </span>}
      {timedMain ? <ActivityTimeText run={run} connected={connected} field="main" spoken={view.state === "quiet" ? "지금은 조용해요." : "오랫동안 조용해요."} />
        : <>{view.mark && <span className="p-mark" aria-hidden="true">{`${view.mark} `}</span>}{view.main}</>}
    </span>
    {!hideSub && view.sub && <span className="p-sub">
      {timedSub ? <ActivityTimeText run={run} connected={connected} field="sub" spoken={spokenSub} />
        : view.state === "ended" || view.state === "waiting" ? <span aria-hidden="true">{view.sub}</span> : view.sub}
    </span>}
  </span>;
}

/** Mount once on a screen, outside its row links. resultOf: 줄과 같은 기록 결과(ORB-536-1) - 알림이 줄과 같은 상태 이름을 읽게. */
export function ActivityStatus({ runs, connected, resultOf }: {
  runs: readonly ActivityRun[]; connected: boolean; resultOf?: (run: ActivityRun) => Omit<ActivityViewOptions, "connected">;
}) {
  const key = useActivityClock(now => runs.map(run => activityViewKey(run, now, connected)).join("|"));
  const previous = useRef(new Map<string, ReturnType<typeof activityView>>());
  const [message, setMessage] = useState("");
  // 부모가 그릴 때마다 새 함수라 의존값에 넣지 않는다 - 넣으면 다시 그릴 때마다 알림을 지운다
  const results = useRef(resultOf);
  results.current = resultOf;
  useEffect(() => {
    const now = Date.now();
    const next = new Map<string, ReturnType<typeof activityView>>();
    const changes = [];
    for (const run of runs) {
      const view = activityView(run, now, { connected, ...results.current?.(run) });
      if (!view.visible) continue;
      next.set(run.id, view);
      const before = previous.current.get(run.id);
      const text = before && activityAnnouncement(run, before, view);
      if (text) changes.push(text);
    }
    previous.current = next;
    setMessage(changes.join(". "));
  }, [key, runs, connected]);
  return <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">{message}</span>;
}
