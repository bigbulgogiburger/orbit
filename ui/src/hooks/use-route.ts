// 해시 길(#/projects/…)을 구독한다. 해석은 lib/route 의 순수 함수(못 읽는 길은 던지지 않고 '없는 화면').
import { useState, useSyncExternalStore } from "react";
import { parseHash, withQuery, type RouteMatch } from "@/lib/route";

export type { RouteMatch };

const subscribe = (f: () => void) => {
  window.addEventListener("hashchange", f);
  return () => window.removeEventListener("hashchange", f);
};
const read = () => location.hash;

export function useRoute(): RouteMatch {
  const hash = useSyncExternalStore(subscribe, read, read);
  return parseHash(hash);
}

export const go = (href: string) => {
  location.hash = href.startsWith("#") ? href : `#${href}`;
};

/**
 * 화면에서 고른 값을 주소 질의 칸(key)에 남긴다(ORB-262) - 다른 화면에 갔다가 뒤로가기로 돌아와도 그 값으로 다시 열린다.
 * 기본값이면 칸을 뺀다. replaceState 라 고를 때마다 기록이 늘지 않고 hashchange 도 일으키지 않는다(화면이 다시 열리지 않음).
 */
export function useQueryState(key: string, initial: string): [string, (v: string) => void] {
  const [value, setValue] = useState(() => parseHash(location.hash).query.get(key) ?? initial);
  const set = (next: string) => {
    setValue(next);
    history.replaceState(history.state, "", withQuery(location.hash, { [key]: next === initial ? null : next }));
  };
  return [value, set];
}
