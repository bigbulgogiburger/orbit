// 화면 전역 상태 — 작은 저장소 몇 개(useSyncExternalStore). 라이브러리 없이.
import { useSyncExternalStore } from "react";
import type { Session } from "./types";
import type { SessionChange } from "./session-change";
import { agentIdOfHref, inAppHref, parseHash } from "./route";
import { createOpenerFor, openerOf } from "./focus-return";
import { RELOAD_LABEL, errorNext } from "./concurrent";
import { MERGE_IN_PROGRESS_TEXT, type SeenGate } from "./merge-gate";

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
/** 다른 탭에서 로그인이 바뀌었음(ORB-245) — 값이 있으면 위쪽 띠를 띄우고 신원 자리는 "확인 필요". 새로 고침 전까지 그대로. */
export const sessionChangeStore = createStore<SessionChange | null>(null);

// ── 실시간 연결과 "무엇이 바뀌었다" 신호 ──
export type Live = "connecting" | "on" | "off";
export const liveStore = createStore<Live>("connecting");
/** 서버가 변경을 알릴 때마다 1 씩 오른다. 데이터 훅이 이 값을 보고 다시 읽는다. */
export const changeStore = createStore(0);
export const bumpChange = () => changeStore.set((n) => n + 1);
/** 실행 기록에서 첫 쪽으로 확인할 수 없는 변경을 찾는 신호. 읽기 순서와 같은 번호를 쓴다. */
export const runChangeStore = createStore<{ id: string | null; projectId: string | null; order: number } | null>(null);

// branch·변경 범위를 옮겨도 같은 저장소의 요청이 끝날 때까지 새 merge를 막는다.
export const mergeRequests = createStore<ReadonlyMap<string, SeenGate>>(new Map());

export async function withMergeRequest<T>(repo: string, seen: SeenGate, act: () => Promise<T>): Promise<T> {
  const active = mergeRequests.get();
  if (active.has(repo)) throw new Error(MERGE_IN_PROGRESS_TEXT);
  mergeRequests.set(new Map(active).set(repo, seen));
  try {
    return await act();
  } finally {
    const next = new Map(mergeRequests.get());
    next.delete(repo);
    mergeRequests.set(next);
  }
}

// ── 토스트 ──
export type Tone = "ok" | "bad" | "info" | "warn";
/** action: 알림 안의 버튼 하나(예: 409 의 「새로 읽기」, ORB-256). */
export type ToastAction = { label: string; run: () => void };
export type Toast = { id: number; text: string; tone: Tone; action?: ToastAction };
export const toastStore = createStore<Toast[]>([]);
let toastSeq = 0;
export function toast(text: string, tone: Tone = "info", action?: ToastAction) {
  const id = ++toastSeq;
  toastStore.set((xs) => [...xs.slice(-3), action === undefined ? { id, text, tone } : { id, text, tone, action }]);
  setTimeout(() => dismissToast(id), tone === "bad" ? 8000 : 4200);
}
/** 실패 알림(ORB-292) — 이유 + 다음 길 버튼 하나: 버전 충돌만 「새로 읽기」, 막힘 코드는 그 화면, 다른 프로젝트를 가리키면 그 프로젝트. */
const shownFails = new WeakSet<object>();
/** 화면 안 줄이 이미 같은 글과 다음 길을 보이는 실패 — failToast 가 알림으로 한 번 더 띄우지 않는다(ORB-314 재확인 9). */
export const markShownFail = (e: unknown): void => {
  if (typeof e === "object" && e !== null) shownFails.add(e);
};
/** 표시해 둔 실패가 끝내 화면에 안 그려졌을 때 — 표시를 지우고 알림으로 띄운다. */
export function showFail(e: unknown) {
  if (typeof e === "object" && e !== null) shownFails.delete(e);
  failToast(e);
}
export function failToast(e: unknown) {
  if (typeof e === "object" && e !== null && shownFails.has(e)) return;
  const next = errorNext(e);
  const action = next === null ? undefined : next.kind === "reload" ? { label: RELOAD_LABEL, run: bumpChange } : { label: next.label, run: () => void (location.hash = next.href) };
  toast(e instanceof Error ? e.message : String(e), "bad", action);
}
export const dismissToast = (id: number) => toastStore.set((xs) => xs.filter((x) => x.id !== id));

// ── 테마: system → light → dark. 고른 값은 브라우저 저장소의 orbit-theme 키, 기본은 시스템 ──
export type Theme = "system" | "light" | "dark";
/** 테마 이름 — 위 막대 「테마 바꾸기」 메뉴와 ⌘K 가 같은 말을 쓴다(ORB-315 Z-34). */
export const THEME_LABEL: Readonly<Record<Theme, string>> = { system: "시스템 테마 따라가기", light: "밝은 테마", dark: "어두운 테마" };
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
// 창을 닫으면 초점을 연 버튼으로 돌린다(ORB-267) — 여는 순간의 초점(메뉴면 그 트리거, ⌘K 안이면 ⌘K 를 연 곳)을 기억한다.
let createOpener: ReturnType<typeof openerOf> = null;
let paletteOpener: ReturnType<typeof openerOf> = null;
const hasDom = (): boolean => typeof document !== "undefined";
export const createReturnTo = () => createOpener;
export const paletteReturnTo = () => paletteOpener;
export const openCreate = (kind: CreateKind, preset?: Record<string, string>) => {
  if (hasDom()) createOpener = createOpenerFor(document, { createOpen: createStore_.get() !== null, current: createOpener, palette: paletteOpener });
  createStore_.set({ kind, preset });
};
/** 만들기 창 안에 진행 중인 대화가 있는지(ORB-251) — 있으면 Esc·바깥 누르기·닫기 버튼이 바로 닫지 않고 묻는다. */
export const createDirtyStore = createStore(false);
export const closeCreate = () => {
  createDirtyStore.set(false);
  createStore_.set(null);
};

// ── 명령 팔레트 ──
export const paletteStore = createStore(false);
/** ⌘K 열기·닫기 — 열 때 초점이 있던 곳을 기억한다(닫히면 그리로). */
export const setPalette = (open: boolean) => {
  if (open && !paletteStore.get() && hasDom()) paletteOpener = openerOf(document);
  paletteStore.set(open);
};

// 이번 예산 왕복에만 쓴다. 페이지를 새로 읽으면 사라진다.
export type ChatReturn = { href: string; sessionId: string; purpose: "agent" | "work"; projectId: string | null; agentId: string | null; personId: string; bootId: string; returning: boolean };
export const chatReturnStore = createStore<ChatReturn | null>(null);
export const clearChatReturn = () => chatReturnStore.set(null);
sessionStore.subscribe(() => {
  const saved = chatReturnStore.get();
  const current = sessionStore.get();
  if (saved && (saved.personId !== current?.person.id || saved.bootId !== current?.bootId)) clearChatReturn();
});

export function rememberChatReturn(s: { id: string; purpose: string; projectId: string | null; agentId: string | null; status: string; workItemId?: string | null; refinement?: unknown }, href: string): boolean {
  const current = sessionStore.get();
  const path = inAppHref(href === "" ? "#/" : href);
  if (!current || !path || !["open", "drafted"].includes(s.status) || (s.purpose !== "agent" && s.purpose !== "work")) return false;
  if (s.purpose === "work") {
    const r = parseHash(path);
    const matches = s.refinement
      ? !!s.workItemId && r.name === "workItem" && r.params.id === s.workItemId
      : !!s.agentId && agentIdOfHref(path) === s.agentId;
    if (!matches) return false;
  }
  chatReturnStore.set({ href: path, sessionId: s.id, purpose: s.purpose, projectId: s.projectId, agentId: s.agentId, personId: current.person.id, bootId: current.bootId, returning: false });
  closeCreate();
  return true;
}

export function beginChatReturn(): string | null {
  const saved = chatReturnStore.get();
  if (!saved) return null;
  chatReturnStore.set({ ...saved, returning: true });
  return saved.href;
}

/** hashchange 처리가 끝난 뒤(같은 주소면 즉시) 불러 Dialog 닫힘과 겹치지 않게 한다. */
export function restoreAgentChat(href: string): boolean {
  const saved = chatReturnStore.get();
  if (!saved?.returning || saved.purpose !== "agent" || saved.href !== href) return false;
  openCreate("agent", { projectId: saved.projectId ?? "", resumeClarifyId: saved.sessionId });
  clearChatReturn();
  return true;
}
