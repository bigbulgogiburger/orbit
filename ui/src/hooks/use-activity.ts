import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useApi } from "@/hooks/use-api";
import { liveStore, sessionChangeStore, useStore } from "@/lib/store";
import { activityVisible, type ActivityResponse, type ActivityRun } from "@/lib/activity";
import { activityViewKey } from "@/lib/activity-view";

const noRuns: ActivityRun[] = [];
const unreadable = new Error("활동 목록을 확인하지 못했어요.");
const subscribers = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function tick() {
  if (document.hidden) return;
  for (const subscriber of subscribers) subscriber();
}

function visibilityChanged() {
  clearInterval(timer);
  timer = undefined;
  if (document.hidden) return;
  tick();
  timer = setInterval(tick, 1000);
}

function subscribe(notify: () => void) {
  subscribers.add(notify);
  if (subscribers.size === 1) {
    document.addEventListener("visibilitychange", visibilityChanged);
    visibilityChanged();
  }
  return () => {
    subscribers.delete(notify);
    if (subscribers.size === 0) {
      clearInterval(timer);
      timer = undefined;
      document.removeEventListener("visibilitychange", visibilityChanged);
    }
  };
}

/** Each subscriber returns its own primitive snapshot. A seconds-only change updates the text leaf. */
export function useActivityClock<T extends string | number | boolean | null>(select: (now: number) => T): T {
  const snapshot = () => select(Date.now());
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function useVisibleActivity(runs: readonly ActivityRun[]): readonly ActivityRun[] {
  const visible = useActivityClock(now => runs.reduce((key, run) => key + (activityVisible(run, now) ? "1" : "0"), ""));
  return useMemo(() => runs.filter((_, i) => visible[i] === "1"), [runs, visible]);
}

export function useActivity() {
  // The shared reader receives all SSE change topics, including activity, run and work.
  // Its existing batching and in-flight coalescing also cover multiple activity consumers.
  const api = useApi<ActivityResponse>("/api/activity");
  const live = useStore(liveStore);
  const sessionChanged = useStore(sessionChangeStore) !== null;
  const { reload, readOrder } = api;
  const needsReadAfter = useRef<number | null>(null);
  const disconnected = useRef(false);
  useEffect(() => {
    if (live === "off") {
      disconnected.current = true;
      needsReadAfter.current = readOrder ?? 0;
    }
  }, [live, readOrder]);
  useEffect(() => {
    if (live !== "on" || !disconnected.current || sessionChanged) return;
    disconnected.current = false;
    reload();
  }, [live, reload, sessionChanged]);

  const valid = Array.isArray(api.data?.runs);
  const error = api.error ?? (api.data !== undefined && !valid ? unreadable : null);
  const connected = live === "on" && !sessionChanged && valid && error === null
    && (needsReadAfter.current === null || (readOrder ?? 0) > needsReadAfter.current);
  const rows = !sessionChanged && valid ? api.data!.runs : noRuns;
  const transitionKey = useActivityClock(now => rows.map(run => activityViewKey(run, now, connected)).join("|"));
  const runs = useVisibleActivity(rows);
  return { ...api, error, connected, disconnected: live === "off", runs, transitionKey };
}
