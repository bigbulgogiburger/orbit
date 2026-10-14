// 읽기 훅 — 처음엔 skeleton, 서버가 "바뀌었다"를 알리면(SSE) 조용히 다시 읽는다(보던 데이터는 그대로 두고 바꿔 끼운다).
// React 가 폼 입력 상태를 따로 들고 있으므로, 다시 읽어도 쓰던 글은 지워지지 않는다.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, get } from "@/lib/api";
import { changeStore, useStore } from "@/lib/store";

export type ApiState<T> = { data: T | undefined; error: ApiError | Error | null; loading: boolean; reload: () => void };

export function useApi<T>(path: string | null): ApiState<T> {
  const tick = useStore(changeStore);
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<ApiError | Error | null>(null);
  const [manual, setManual] = useState(0);
  const lastPath = useRef<string | null>(null);

  useEffect(() => {
    if (path === null) return;
    let alive = true;
    // 길이 바뀌면 옛 화면 데이터를 버린다(다른 대상의 내용이 잠깐 보이지 않게).
    if (lastPath.current !== path) {
      lastPath.current = path;
      setData(undefined);
      setError(null);
    }
    get<T>(path).then(
      (v) => {
        if (!alive) return;
        setData(v);
        setError(null);
      },
      (e: unknown) => {
        if (!alive) return;
        if (e instanceof ApiError && e.status === 401) return;
        setError(e instanceof Error ? e : new Error(String(e)));
      },
    );
    return () => {
      alive = false;
    };
  }, [path, tick, manual]);

  const reload = useCallback(() => setManual((n) => n + 1), []);
  return { data, error, loading: data === undefined && error === null, reload };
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
