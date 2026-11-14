// 읽기 훅 — 처음엔 skeleton, 서버가 "바뀌었다"를 알리면(SSE) 조용히 다시 읽는다(보던 데이터는 그대로 두고 바꿔 끼운다).
// React 가 폼 입력 상태를 따로 들고 있으므로, 다시 읽어도 쓰던 글은 지워지지 않는다.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, get } from "@/lib/api";
import { changeStore, sessionChangeStore, useStore } from "@/lib/store";

/** refreshing: 보던 데이터를 둔 채 다시 읽는 중(ORB-208) — 처음 읽기(loading)와 따로. */
export type ApiState<T> = { data: T | undefined; error: ApiError | Error | null; loading: boolean; refreshing: boolean; reload: () => void };

export function useApi<T>(path: string | null): ApiState<T> {
  const tick = useStore(changeStore);
  const [result, setResult] = useState<{
    path: string | null; data: T | undefined; error: ApiError | Error | null;
  }>({ path: null, data: undefined, error: null });
  const [manual, setManual] = useState(0);
  const requests = useRef<{ started: number; applied: number; settled: number } | null>(null);
  // 이 세대(path)에서 시작한 요청 수와 끝난(성공·실패·버림) 가장 늦은 요청 번호 — 다시 읽는 중인지 보이기만 한다.
  const [inflight, setInflight] = useState<{ path: string | null; started: number; settled: number }>({ path: null, started: 0, settled: 0 });

  useEffect(() => {
    // 길이 바뀌거나 화면을 떠나면 그 세대의 응답은 모두 버린다(같은 길로 돌아와도).
    requests.current = { started: 0, applied: 0, settled: 0 };
    setResult({ path, data: undefined, error: null });
    return () => { requests.current = null; };
  }, [path]);

  useEffect(() => {
    const scope = requests.current;
    if (path === null || scope === null) return;
    const started = ++scope.started;
    setInflight({ path, started, settled: scope.settled });
    const settle = () => {
      if (requests.current !== scope) return;
      scope.settled = Math.max(scope.settled, started);
      setInflight({ path, started: scope.started, settled: scope.settled });
    };
    // 뒤 요청이 대기 중이어도 지금까지 적용한 응답보다 새로우면 바로 보여 준다.
    // 다른 탭에서 로그인이 바뀐 옛 탭(띠가 뜬 동안)은 새 결과를 넣지 않고 마지막에 본 값을 그대로 둔다(묶음 1) —
    // 그 읽기는 새 쿠키(다른 사람)로 나가서, 권한 값이 바뀌어 열린 폼이 사라지면 적던 값을 잃는다. 바꾸는 요청은 api.ts 가 막는다.
    const apply = () => {
      if (requests.current !== scope || started <= scope.applied || sessionChangeStore.get() !== null) return false;
      scope.applied = started;
      return true;
    };
    get<T>(path).then(
      (v) => {
        settle();
        if (!apply()) return;
        setResult({ path, data: v, error: null });
      },
      (e: unknown) => {
        settle();
        if (e instanceof ApiError && e.status === 401) return;
        if (!apply()) return;
        setResult((previous) => ({ ...previous, path, error: e instanceof Error ? e : new Error(String(e)) }));
      },
    );
  }, [path, tick, manual]);

  const reload = useCallback(() => setManual((n) => n + 1), []);
  // 효과가 돌기 전 첫 렌더에서도 다른 주소의 결과를 반환하지 않는다.
  const { data, error } = result.path === path ? result : { data: undefined, error: null };
  const refreshing = path !== null && data !== undefined && inflight.path === path && inflight.settled < inflight.started;
  return { data, error, loading: path !== null && data === undefined && error === null, refreshing, reload };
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
