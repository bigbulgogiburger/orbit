// 해시 길(#/projects/…)을 구독한다. 해석은 lib/route 의 순수 함수(못 읽는 길은 던지지 않고 '없는 화면').
import { useSyncExternalStore } from "react";
import { parseHash, type RouteMatch } from "@/lib/route";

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
