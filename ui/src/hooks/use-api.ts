// 읽기 훅 - 처음엔 skeleton, 서버가 "바뀌었다"를 알리면(SSE) 조용히 다시 읽는다(보던 데이터는 그대로 두고 바꿔 끼운다).
// 같은 주소의 읽기는 화면 전체에서 나눠 쓰고, 끝나지 않은 요청 위에 새 요청을 쌓지 않는다(createReader, ORB-369).
// React 가 폼 입력 상태를 따로 들고 있으므로, 다시 읽어도 쓰던 글은 지워지지 않는다.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiError, get } from "@/lib/api";
import { attentionChange, changeStore, deployChange, projectChange, sessionChangeStore } from "@/lib/store";

/** refreshing: 보던 데이터를 둔 채 다시 읽는 중(ORB-208) - 처음 읽기(loading)와 따로. */
// F5: reading 은 이 주소의 읽기가 아직 끝나지 않았다(오류 뒤 다시 읽는 중도), slow 는 그 읽기가 평소보다 오래 걸린다(배포 대상만), readAt 은 지금 보이는 data 를 읽은 시각.
// F6: reloading 은 사람이 누른 다시 읽기(manual)가 아직 끝나지 않았다 - 옛 오류는 그 읽기 동안만 가린다(신호로 도는 읽기는 가리지 않는다).
export type ApiState<T> = { data: T | undefined; error: ApiError | Error | null; loading: boolean; refreshing: boolean; reload: () => void; readOrder?: number; readAt?: number; reading?: boolean; reloading?: boolean; slow?: boolean };

/** 읽기를 부른 까닭 - 처음 보이기·주소 바뀜(mount), 서버의 "바뀌었다"(signal), 사람이 누른 다시 읽기(manual). */
export type ReadKind = "mount" | "signal" | "manual";

/**
 * 같은 주소의 GET 을 나눠 쓰고 겹쳐 쌓지 않는다(ORB-369) - 주소마다 "진행 중 1 + 다음 1".
 * - 진행 중인 요청이 이미 그 변경 신호(epoch = 변경 번호) 뒤에 시작한 것이면 함께 기다린다(사이드바·홈이 같은 주소를 읽어도 요청 1개).
 * - 아니면(신호가 그 뒤에 왔거나 사람이 다시 읽기를 눌렀으면) "한 번 더"만 표시해 두고, 진행 중인 것이 끝나면 딱 한 번 다시 읽는다 -
 *   그 사이 신호가 몇 번 와도 한 번이고, 그 응답은 신호 뒤에 시작한 요청의 것이다(신호를 버리지 않는다).
 * - 화면이 숨겨져 있을 때 온 신호는 모아 두었다가 다시 보일 때 한 번 읽는다. 처음 보이기와 사람이 누른 다시 읽기는 기다리지 않는다.
 * 응답을 기억해 두지 않는다 - 끝나면 비운다.
 */
export function createReader(fetch: (path: string) => Promise<unknown>, hidden: () => boolean) {
  type Next = { epoch: number; urgent: boolean; promise: Promise<unknown>; begin: () => void };
  type Entry = { inflight: { epoch: number; promise: Promise<unknown>; at: number } | null; next: Next | null };
  const entries = new Map<string, Entry>();
  const start = (path: string, entry: Entry, epoch: number): Promise<unknown> => {
    const promise = fetch(path);
    entry.inflight = { epoch, promise, at: Date.now() };
    const done = () => {
      entry.inflight = null;
      pump(entry);
      if (entry.inflight === null && entry.next === null && entries.get(path) === entry) entries.delete(path);
    };
    promise.then(done, done);
    return promise;
  };
  const pump = (entry: Entry) => {
    const next = entry.next;
    if (entry.inflight !== null || next === null || (hidden() && !next.urgent)) return;
    entry.next = null;
    next.begin();
  };
  return {
    read<T>(path: string, epoch: number, kind: ReadKind): Promise<T> {
      let entry = entries.get(path);
      if (entry === undefined) {
        entry = { inflight: null, next: null };
        entries.set(path, entry);
      }
      if (entry.inflight !== null && kind !== "manual" && entry.inflight.epoch >= epoch) return entry.inflight.promise as Promise<T>;
      const urgent = kind !== "signal";
      if (entry.inflight === null && entry.next === null && (urgent || !hidden())) return start(path, entry, epoch) as Promise<T>;
      let next = entry.next;
      if (next === null) {
        const e = entry;
        let begin = () => {};
        const promise = new Promise<unknown>((ok, bad) => {
          begin = () => void start(path, e, n.epoch).then(ok, bad);
        });
        const n: Next = { epoch, urgent, promise, begin };
        next = entry.next = n;
      } else {
        next.epoch = Math.max(next.epoch, epoch);
        next.urgent ||= urgent;
      }
      pump(entry);
      return next.promise as Promise<T>;
    },
    /** 화면이 다시 보였다 - 모아 둔 신호를 읽는다. */
    visible() {
      for (const entry of [...entries.values()]) pump(entry);
    },
    /** 그 주소에서 지금 돌고 있는 요청을 시작한 시각(F5). 뒤에 줄 선 신호·다시 읽기와 상관없이 실제 요청의 나이를 잰다. */
    since(path: string): number | undefined {
      return entries.get(path)?.inflight?.at;
    },
  };
}

const isHidden = () => typeof document !== "undefined" && document.hidden;
let readOrder = 0;
/** 같은 목록을 다른 주소에서 읽을 때 늦게 끝난 이전 읽기를 구분한다. */
export const nextReadOrder = () => ++readOrder;
/** 배포 대상 읽기 - 대상마다 금고를 읽어서 PC 가 바쁘면 대상 하나에도 몇 초가 걸린다(#435). */
const isDeployTargets = (path: string) => path === "/api/deploy/targets" || path.startsWith("/api/deploy/targets?");
/** 이만큼 지나도 오지 않으면 '아직 읽고 있어요'를 보인다. 오류가 아니고 요청도 끊지 않는다(F5). */
export const DEPLOY_TARGETS_SLOW_MS = 8_000;
/**
 * 그래도 끝은 있다(F5). 금고 읽기 한 번의 한도 15초 × 대상 2개의 읽기 4번(대상마다 token · username) = 60초.
 * 넘으면 끊고 오류 + 「다시 읽기」. 서버는 끊긴 요청의 남은 대상을 읽지 않는다(src/web/api/deploy.ts).
 */
export const DEPLOY_TARGETS_LIMIT_MS = 60_000;
/** 60초 한도에 끊었을 때의 글 - '늦어요'는 아직 기다리는 것으로 읽혀서, 기다리기를 그만뒀다는 것을 말한다(#436 · 걷기 8 의 5). */
export const DEPLOY_TARGETS_TIMEOUT_TEXT = "배포 대상 응답을 60초 기다렸지만 오지 않아 멈췄어요.";
const reader = createReader(async (path) => {
  const order = nextReadOrder();
  const readAt = Date.now();
  const deadline = isDeployTargets(path) ? AbortSignal.timeout(DEPLOY_TARGETS_LIMIT_MS) : undefined;
  try {
    const data = deadline ? await get(path, deadline) : await get(path);
    return { data, readOrder: order, readAt };
  } catch (error) {
    if (deadline?.aborted && !(error instanceof ApiError)) throw new Error(DEPLOY_TARGETS_TIMEOUT_TEXT);
    throw error;
  }
}, isHidden);
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) reader.visible();
  });
}

let activityTick = 0;
const activitySubscribers = new Set<() => void>();

export function bumpActivity() {
  activityTick++;
  for (const notify of activitySubscribers) notify();
}

// Activity also needs global changes, including run completion. Its reader epoch advances on either signal.
const activityChange = {
  get: () => changeStore.get() + activityTick,
  subscribe(notify: () => void) {
    activitySubscribers.add(notify);
    const unsubscribe = changeStore.subscribe(notify);
    return () => { activitySubscribers.delete(notify); unsubscribe(); };
  },
};

type ApiResult<T> = ApiState<T> & { readAt?: number; attemptAt?: number; recheck: () => void };

/**
 * projectId: 그 프로젝트에 닿을 수 있는 알림 묶음에만 다시 읽는다(#433, 저장소 화면의 카드 · 판정 · 출처). 없으면 모든 변경에.
 * 배포 대상 목록은 화면 전체가 한 상태를 같이 쓰고 늘 deployChange 로 읽는다(useSharedApi, ORB-436). 두 훅을 늘 같은 순서로 부르고 한쪽에는 null 을 준다.
 */
export function useApi<T>(path: string | null, projectId?: string): ApiResult<T> {
  const sharedPath = path !== null && isDeployTargets(path) ? path : null;
  const own = useOwnApi<T>(sharedPath === null ? path : null, projectId);
  const shared = useSharedApi<T>(sharedPath);
  return sharedPath === null ? own : shared;
}

function useOwnApi<T>(path: string | null, projectId?: string): ApiResult<T> {
  const signal = projectId !== undefined ? projectChange(projectId) : path === "/api/activity" ? activityChange : path === "/api/attention" ? attentionChange : changeStore;
  const tick = useSyncExternalStore(signal.subscribe, signal.get, signal.get);
  const [result, setResult] = useState<{
    path: string | null; data: T | undefined; error: ApiError | Error | null; readOrder?: number; readAt?: number;
  }>({ path: null, data: undefined, error: null });
  const [request, setRequest] = useState({ manual: 0 });
  const requests = useRef<{ started: number; applied: number; settled: number; manual: number } | null>(null);
  // 지난번 읽기를 부른 값 - 이번 읽기가 신호인지 사람이 누른 것인지 가른다.
  const last = useRef<{ tick: number; manual: number } | null>(null);
  // 이 세대(path)에서 시작한 요청 수와 끝난(성공·실패·버림) 가장 늦은 요청 번호 - 다시 읽는 중인지 보이기만 한다.
  const [inflight, setInflight] = useState<{ path: string | null; started: number; settled: number; manual?: number; attemptAt?: number }>({ path: null, started: 0, settled: 0 });

  useEffect(() => {
    // 길이 바뀌거나 화면을 떠나면 그 세대의 응답은 모두 버린다(같은 길로 돌아와도).
    requests.current = { started: 0, applied: 0, settled: 0, manual: 0 };
    last.current = null;
    setResult({ path, data: undefined, error: null });
    return () => { requests.current = null; };
  }, [path]);

  useEffect(() => {
    const scope = requests.current;
    if (path === null || scope === null) return;
    const { manual } = request;
    const prev = last.current;
    const kind: ReadKind = prev === null ? "mount" : manual !== prev.manual ? "manual" : tick !== prev.tick ? "signal" : "mount";
    last.current = { tick, manual };
    const started = ++scope.started;
    if (kind === "manual") scope.manual = started;
    setInflight({ path, started, settled: scope.settled, manual: scope.manual, attemptAt: Date.now() });
    const settle = () => {
      if (requests.current !== scope) return;
      scope.settled = Math.max(scope.settled, started);
      setInflight(previous => ({ ...previous, settled: scope.settled }));
    };
    // 뒤 요청이 대기 중이어도 지금까지 적용한 응답보다 새로우면 바로 보여 준다.
    // 다른 탭에서 로그인이 바뀐 옛 탭(띠가 뜬 동안)은 새 결과를 넣지 않고 마지막에 본 값을 그대로 둔다(묶음 1) -
    // 그 읽기는 새 쿠키(다른 사람)로 나가서, 권한 값이 바뀌어 열린 폼이 사라지면 적던 값을 잃는다. 바꾸는 요청은 api.ts 가 막는다.
    const apply = () => {
      if (requests.current !== scope || started <= scope.applied || sessionChangeStore.get() !== null) return false;
      scope.applied = started;
      return true;
    };
    reader.read<{ data: T; readOrder: number; readAt: number }>(path, tick, kind).then(
      (snapshot) => {
        settle();
        if (!apply()) return;
        setResult({ path, ...snapshot, error: null });
      },
      (e: unknown) => {
        settle();
        if (e instanceof ApiError && e.status === 401) return;
        if (!apply()) return;
        setResult((previous) => ({ ...previous, path, error: e instanceof Error ? e : new Error(String(e)) }));
      },
    );
  }, [path, tick, request]);

  const reload = useCallback(() => setRequest(({ manual }) => ({ manual: manual + 1 })), []);
  // A background check can share a current request. A person pressing reload always queues a fresh read.
  const recheck = useCallback(() => setRequest(request => ({ ...request })), []);
  // 효과가 돌기 전 첫 렌더에서도 다른 주소의 결과를 반환하지 않는다.
  const { data, error, readOrder, readAt } = result.path === path ? result : { data: undefined, error: null, readOrder: undefined, readAt: undefined };
  const reading = path !== null && inflight.path === path && inflight.settled < inflight.started;
  const refreshing = path !== null && data !== undefined && inflight.path === path && inflight.settled < inflight.started;
  const reloading = reading && inflight.settled < (inflight.manual ?? 0);
  const slow = useSlow(path !== null && reading && isDeployTargets(path) ? path : null);
  return { data, error, loading: path !== null && data === undefined && error === null, refreshing, reading, reloading, slow, reload, readOrder, readAt,
    attemptAt: inflight.path === path ? inflight.attemptAt : undefined, recheck };
}

/** 배포 대상 읽기가 늦으면(F5) 끊지 않고 '평소보다 오래 걸려요'만 알린다. 지금 도는 실제 요청의 시작부터 잰다. readingPath: 읽는 중인 배포 대상 주소, 아니면 null. */
function useSlow(readingPath: string | null): boolean {
  const since = readingPath !== null ? reader.since(readingPath) : undefined;
  const [, wake] = useState(0);
  useEffect(() => {
    if (since === undefined) return;
    const timer = setTimeout(() => wake((n) => n + 1), Math.max(0, since + DEPLOY_TARGETS_SLOW_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [since]);
  return since !== undefined && Date.now() - since >= DEPLOY_TARGETS_SLOW_MS;
}

/**
 * 배포 대상 목록은 화면 전체가 주소마다 한 상태를 같이 쓴다(#436 · 걷기 8).
 * 저장소 화면의 「이어서 배포」와 아래 배포 칸, 프로젝트 화면의 머리와 배포 칸이 같은 목록을 따로 읽으면
 * 한쪽의 「다시 읽기」가 다른 쪽 오류를 풀지 않았고, 첫 읽기가 끊긴 뒤 한쪽은 다른 신호가 올 때까지 돌아오지 않았다.
 * 그래서 읽은 값 · 오류 · 읽는 중 · 사람이 누른 다시 읽기 · 읽은 시각을 하나로 두고, 신호 하나에 읽기 한 번 · 「다시 읽기」 한 번에 요청 한 번이다.
 * 마지막 자리가 떠나면 버린다 - 다시 오면 새로 읽고, 다른 프로젝트로 옮기면 사람이 누른 다시 읽기 표시도 같이 비워진다(D8-1).
 */
type SharedView = { data: unknown; error: ApiError | Error | null; readOrder?: number; readAt?: number; started: number; settled: number; manual: number; attemptAt?: number };
type Shared = { view: SharedView; applied: number; tick: number | null; users: number };
const EMPTY_VIEW: SharedView = { data: undefined, error: null, started: 0, settled: 0, manual: 0 };
const shared = new Map<string, Shared>();
const sharedListeners = new Map<string, Set<() => void>>();
const notifyShared = (path: string) => { for (const notify of [...(sharedListeners.get(path) ?? [])]) notify(); };
function publish(path: string, e: Shared, patch: Partial<SharedView>) {
  e.view = { ...e.view, ...patch };
  notifyShared(path);
}
/** 읽기 한 번 - 이 세대(e)가 아직 살아 있을 때만 결과를 넣는다. 늦게 끝난 옛 요청이 새 응답을 덮지 않는다(useOwnApi 와 같은 규칙). */
function sharedRead(path: string, e: Shared, tick: number, kind: ReadKind) {
  const started = e.view.started + 1;
  publish(path, e, { started, manual: kind === "manual" ? started : e.view.manual, attemptAt: Date.now() });
  const finish = (patch: Partial<SharedView> | null) => {
    if (shared.get(path) !== e) return;
    const settled = Math.max(e.view.settled, started);
    // 다른 탭에서 로그인이 바뀐 옛 탭은 새 결과를 넣지 않는다(useOwnApi 와 같다). 401 은 화면 오류로 넣지 않는다.
    const apply = patch !== null && started > e.applied && sessionChangeStore.get() === null;
    if (apply) e.applied = started;
    publish(path, e, apply ? { ...patch, settled } : { settled });
  };
  reader.read<{ data: unknown; readOrder: number; readAt: number }>(path, tick, kind).then(
    (snapshot) => finish({ ...snapshot, error: null }),
    (error: unknown) => finish(error instanceof ApiError && error.status === 401 ? null : { error: error instanceof Error ? error : new Error(String(error)) }),
  );
}

function useSharedApi<T>(path: string | null): ApiResult<T> {
  const signal = deployChange;
  const tick = useSyncExternalStore(signal.subscribe, signal.get, signal.get);
  const subscribe = useCallback((notify: () => void) => {
    if (path === null) return () => {};
    let set = sharedListeners.get(path);
    if (set === undefined) sharedListeners.set(path, set = new Set());
    const mine = set;
    mine.add(notify);
    return () => {
      mine.delete(notify);
      if (mine.size === 0 && sharedListeners.get(path) === mine) sharedListeners.delete(path);
    };
  }, [path]);
  const snapshot = useCallback(() => (path === null ? EMPTY_VIEW : shared.get(path)?.view ?? EMPTY_VIEW), [path]);
  const view = useSyncExternalStore(subscribe, snapshot, snapshot);
  // 이 자리가 화면에 있는 동안 그 주소의 상태를 붙든다. 마지막 자리가 떠나면 버린다(StrictMode 의 효과 재시작도 새 세대 - 같은 요청은 나눠 쓴다).
  useEffect(() => {
    if (path === null) return;
    let e = shared.get(path);
    if (e === undefined) shared.set(path, e = { view: EMPTY_VIEW, applied: 0, tick: null, users: 0 });
    e.users++;
    const mine = e;
    return () => {
      mine.users--;
      if (mine.users === 0 && shared.get(path) === mine) {
        shared.delete(path);
        notifyShared(path);
      }
    };
  }, [path]);
  // 처음 붙은 자리가 읽고, 신호 하나에는 먼저 본 자리가 한 번만 읽는다. 뒤에 붙은 자리는 이미 읽은(읽는) 값을 같이 쓴다.
  useEffect(() => {
    if (path === null) return;
    const e = shared.get(path);
    if (e === undefined) return;
    if (e.tick === null) {
      e.tick = tick;
      sharedRead(path, e, tick, "mount");
    } else if (tick > e.tick) {
      e.tick = tick;
      sharedRead(path, e, tick, "signal");
    }
  }, [path, tick]);
  // 사람이 누른 다시 읽기는 늘 새 요청(진행 중이면 끝난 뒤 한 번 더). 어느 자리에서 눌러도 모든 자리가 같이 바뀐다.
  const reload = useCallback(() => {
    const e = path === null ? undefined : shared.get(path);
    if (path !== null && e !== undefined) sharedRead(path, e, signal.get(), "manual");
  }, [path, signal]);
  // 배경 확인은 도는 요청을 같이 쓴다(useOwnApi 의 recheck 와 같다).
  const recheck = useCallback(() => {
    const e = path === null ? undefined : shared.get(path);
    if (path !== null && e !== undefined) sharedRead(path, e, signal.get(), "mount");
  }, [path, signal]);
  const reading = path !== null && view.settled < view.started;
  const data = view.data as T | undefined;
  const slow = useSlow(reading ? path : null);
  return { data, error: view.error, loading: path !== null && data === undefined && view.error === null,
    refreshing: reading && data !== undefined, reading, reloading: reading && view.settled < view.manual, slow,
    reload, readOrder: view.readOrder, readAt: view.readAt, attemptAt: view.attemptAt, recheck };
}

/** 30초마다 다시 그려 "3분 전" 같은 상대 시각을 맞춘다. */
const nowSubs = new Set<() => void>();
let nowValue = Date.now();
setInterval(() => {
  nowValue = Date.now();
  for (const f of nowSubs) f();
}, 30_000);
export function useNow(): number {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((n) => n + 1);
    nowSubs.add(f);
    return () => {
      nowSubs.delete(f);
    };
  }, []);
  return nowValue;
}
