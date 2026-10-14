// 화면 전역 상태 — 작은 저장소 몇 개(useSyncExternalStore). 라이브러리 없이.
import { useSyncExternalStore } from "react";
import type { Session } from "./types";

function createStore<T>(initial: T) {
  let value = initial;
  const subs = new Set<() => void>();
  return {
    get: () => value,
    set(next: T | ((v: T) => T)) {
      value = typeof next === "function" ? (next as (v: T) => T)(value) : next;
      for (const s of subs) s();
    },
    subscribe(f: () => void) {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
  };
}
type Store<T> = ReturnType<typeof createStore<T>>;
export function useStore<T>(s: Store<T>): T {
  return useSyncExternalStore(s.subscribe, s.get, s.get);
}

// ── 세션(로그인한 사람·버전) ──
export const sessionStore = createStore<Session | null>(null);

// ── 실시간 연결과 "무엇이 바뀌었다" 신호 ──
export type Live = "connecting" | "on" | "off";
export const liveStore = createStore<Live>("connecting");
/** 서버가 변경을 알릴 때마다 1 씩 오른다. 데이터 훅이 이 값을 보고 다시 읽는다. */
export const changeStore = createStore(0);
export const bumpChange = () => changeStore.set((n) => n + 1);

// ── 토스트 ──
export type Tone = "ok" | "bad" | "info" | "warn";
export type Toast = { id: number; text: string; tone: Tone };
export const toastStore = createStore<Toast[]>([]);
let toastSeq = 0;
export function toast(text: string, tone: Tone = "info") {
  const id = ++toastSeq;
  toastStore.set((xs) => [...xs.slice(-3), { id, text, tone }]);
  setTimeout(() => dismissToast(id), tone === "bad" ? 8000 : 4200);
}
export const dismissToast = (id: number) => toastStore.set((xs) => xs.filter((x) => x.id !== id));

// ── 테마: system → light → dark. 고른 값은 브라우저 저장소의 orbit-theme 키, 기본은 시스템 ──
export type Theme = "system" | "light" | "dark";
function loadTheme(): Theme {
  try {
    const v = localStorage.getItem("orbit-theme");
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}
export const themeStore = createStore<Theme>(loadTheme());
const media = typeof window !== "undefined" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
export function applyTheme(t: Theme = themeStore.get()) {
  const dark = t === "dark" || (t === "system" && media?.matches === true);
  document.documentElement.classList.toggle("dark", dark);
}
media?.addEventListener("change", () => applyTheme());
export function setTheme(t: Theme) {
  try {
    if (t === "system") localStorage.removeItem("orbit-theme");
    else localStorage.setItem("orbit-theme", t);
  } catch {
    /* 저장 못 해도 이번 화면엔 적용 */
  }
  themeStore.set(t);
  applyTheme(t);
}
export const nextTheme = (t: Theme): Theme => (t === "system" ? "light" : t === "light" ? "dark" : "system");

// ── 만들기 대화상자(어디서든 연다: 버튼·⌘K) ──
export type CreateKind = "project" | "repo" | "work" | "agent" | "goal" | "brain" | "person";
export type CreateIntent = { kind: CreateKind; preset?: Record<string, string> } | null;
export const createStore_ = createStore<CreateIntent>(null);
export const openCreate = (kind: CreateKind, preset?: Record<string, string>) => createStore_.set({ kind, preset });
export const closeCreate = () => createStore_.set(null);

// ── 명령 팔레트 ──
export const paletteStore = createStore(false);
