// 화면 전역 상태 - 작은 저장소 몇 개(useSyncExternalStore). 라이브러리 없이.
import { useSyncExternalStore } from "react";
import type { Session } from "./types";
import type { BuilderChat } from "./confirm";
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
/** 다른 탭에서 로그인이 바뀌었음(ORB-245) - 값이 있으면 위쪽 띠를 띄우고 신원 자리는 "확인 필요". 새로 고침 전까지 그대로. */
export const sessionChangeStore = createStore<SessionChange | null>(null);

// ── 실시간 연결과 "무엇이 바뀌었다" 신호 ──
export type Live = "connecting" | "on" | "off";
export const liveStore = createStore<Live>("connecting");
/** 서버가 변경을 알릴 때마다 1 씩 오른다. 데이터 훅이 이 값을 보고 다시 읽는다. */
export const changeStore = createStore(0);

// 알림 묶음이 어느 프로젝트에 닿는지 센다(#433). 저장소 화면의 카드 · 판정 · 출처는 그 프로젝트에 닿는 묶음에만 다시 읽는다 -
// 다른 프로젝트의 실행 알림마다 다시 읽으면 읽는 동안 merge 버튼이 꺼지고 일꾼도 그 읽기로 바빠진다.
// 한 저장소는 한 프로젝트에만 붙는다(서버 project_repos 의 기본 키가 루트 커밋). 그래서 다른 프로젝트 번호가 붙은 알림은 이 저장소의 git · 기록을 바꾸지 않는다.
// 모르면 닿는 것으로 센다: 프로젝트 번호 없는 알림, 읽지 못한 알림(main.tsx 가 null 로 넘김), 묶음 없이 부른 다시 읽기(사람이 누른 「새로 읽기」 · 화면 동작 뒤).
/** 알림 한 건 - 주제와 프로젝트 번호만(서버가 내용은 싣지 않는다). projectId 가 null 이면 모름. */
export type ChangeNote = { topic: string; projectId: string | null };
/** 다시 읽기 신호 - useSyncExternalStore 에 넘기는 모양. */
export type ChangeSignal = { get: () => number; subscribe: (notify: () => void) => () => void };
const isNote = (n: unknown): n is ChangeNote =>
  typeof n === "object" && n !== null && typeof (n as ChangeNote).topic === "string" &&
  ((n as ChangeNote).projectId === null || typeof (n as ChangeNote).projectId === "string");
/**
 * 묶음 기록. note(묶음, at) 는 전체 변경 번호를 at 으로 올리기 바로 전에 한 번 부른다.
 * tick(프로젝트, 전체 번호) = 그 프로젝트에 닿은(또는 모르는) 마지막 묶음의 전체 번호. 전체 번호와 같은 눈금이라
 * 같은 주소를 전체 신호로 읽는 화면과 나눠 써도 "진행 중인 읽기가 그 신호 뒤에 시작했나"(use-api 의 epoch 비교)가 맞다. 줄지 않는다.
 * 적지 않고 오른 전체 번호가 있으면 모름 - 모든 프로젝트에 닿은 것으로 본다.
 */
export function createChangeScope() {
  /** 마지막으로 적은 묶음의 전체 번호. */
  let noted = 0;
  /** 모든 프로젝트에 닿은(모르는) 마지막 묶음의 전체 번호. */
  let lastAll = 0;
  /** 프로젝트마다 닿은 마지막 묶음의 전체 번호. */
  const last = new Map<string, number>();
  return {
    /** 배열이 아니거나 모르는 알림이 하나라도 있으면 모든 프로젝트에 닿은 것으로 적는다. activity 는 데이터 읽기에 닿지 않는다(main.tsx 와 같다). */
    note(batch: unknown, at: number): void {
      if (at - 1 > noted) lastAll = at - 1;
      noted = at;
      if (!Array.isArray(batch)) { lastAll = at; return; }
      const projects = new Set<string>();
      for (const n of batch as unknown[]) {
        if (!isNote(n) || (n.topic !== "activity" && (n.projectId === null || n.projectId === ""))) { lastAll = at; return; }
        if (n.topic !== "activity") projects.add(n.projectId as string);
      }
      for (const p of projects) last.set(p, at);
    },
    tick(projectId: string, total: number): number {
      return total > noted ? total : Math.max(lastAll, last.get(projectId) ?? 0);
    },
  };
}
// 배포 대상 목록을 다시 읽게 하는 알림만 센다(ORB-436 · 리뷰 7 의 D7-3). 배포 대상 한 번 읽기는 대상마다 금고를 읽어 몇 초에서 수십 초가 걸린다.
// 실행 진행처럼 목록을 바꿀 수 없는 알림마다 다시 읽으면 읽기가 끝나기 전에 다음 읽기가 줄을 서서 '다시 읽는 중'이 끝나지 않고, 그동안 카드 받기와 「이어서 배포」가 꺼져 있었다.
/**
 * GET /api/deploy/targets 의 어느 칸도 바꿀 수 없는 알림 주제.
 * 칸마다 그 값을 쓰는 서버 코드가 내는 주제를 따라가 골랐다:
 * - 대상 · 비밀 있음/없음 · 마지막 확인 · 기본 대상 · 쓰인 적 · 설정 잠금(진행 중 배포) → deploy (src/deploy/*)
 * - 열린 배포 카드 수 → approval (src/approvals/approvals.ts)
 * - 연결 방식 정체(SSH 터널이 쓰는 서버) → observe
 * - 카드 받을 권한 · 설정 권한 → project · person
 * 그래서 아래 주제만 건너뛴다. 여기 없는 주제(위 다섯과 처음 보는 주제)는 읽는다 - 판단이 안 서면 읽는 쪽이다.
 */
export const DEPLOY_QUIET_TOPICS: ReadonlySet<string> = new Set([
  "activity", "run", "work", "clarify", "sism", "tracker", "budget", "skill", "channel", "brain", "agent",
  "review", "wake", "card", "routine", "receipt", "notification", "merge", "heartbeat", "goal", "memory",
]);
// 사이드바 · 지금 할 일의 "사람이 볼 것"(GET /api/attention)을 다시 읽게 하는 알림만 센다(#433 두 번째). attention 한 번 읽기는 저장소마다 카드를 계산해
// 실행 중에는 그 읽기가 PC 와 판정 git 을 같이 느리게 했다. 그 목록을 바꿀 수 없는 알림 묶음에는 다시 읽지 않는다.
/**
 * GET /api/attention 의 어느 칸도 바꿀 수 없는 알림 주제. attention 이 읽는 것마다 그 값을 쓰는 서버 코드가 내는 주제를 따라가 골랐다:
 * - 알림(notify) → notification · 결정 카드(approvals) → approval · run → run · 일감(막힘 · 출처) → work · tracker
 * - 에이전트 멈춤 → agent · 예산 알림 · 원장 → budget · ESTOP → heartbeat · 프로젝트 · 저장소 · 권한 → project · person
 * - 저장소 카드(git · .git/orbit) → card · receipt · review · merge · project, 감시 · 위임 후보 → run · work
 * - 관측 연결 세대 → observe.connection
 * 아래 주제를 내는 코드가 위 것을 쓸 때는 그 주제도 같이 낸다(일감 → work, 알림 → notification, 결정 카드 → approval).
 * 그래서 아래 주제만 건너뛴다. 여기 없는 주제(위 것과 처음 보는 주제)는 읽는다 - 판단이 안 서면 읽는 쪽이다.
 */
export const ATTENTION_QUIET_TOPICS: ReadonlySet<string> = new Set([
  "activity", "memory", "skill", "clarify", "channel", "goal", "routine", "wake", "exec", "deploy", "observe", "sism",
]);

/** 조용한 주제만 든 묶음인가 - 배열이 아니거나 비었거나(사람이 누른 다시 읽기 · 화면 동작 뒤 · 못 읽은 알림) 모르는 모양이 하나라도 있으면 아니다. */
function quietBatch(batch: unknown, quiet: ReadonlySet<string>): boolean {
  if (!Array.isArray(batch) || batch.length === 0) return false;
  return (batch as unknown[]).every((n) => typeof n === "object" && n !== null && typeof (n as { topic?: unknown }).topic === "string" && quiet.has((n as { topic: string }).topic));
}

/**
 * 묶음 기록(위 createChangeScope 와 같은 꼴 · 같은 규칙, #433 B-NOTES). note(묶음, at) 는 전체 변경 번호를 at 으로 올리기 바로 전에 한 번 부른다.
 * tick(전체 번호) = 그 읽기를 다시 하게 한(조용한 주제만 든 묶음이 아닌, 또는 모르는) 마지막 묶음의 전체 번호. 전체 번호와 같은 눈금이고 줄지 않는다.
 * 적지 않고 오른 전체 번호가 있으면 모름 - 다시 읽는다. quiet 를 주지 않으면 배포 대상의 조용한 주제(deployScope), attention 은 ATTENTION_QUIET_TOPICS 를 준다.
 */
export function createQuietScope(quiet: ReadonlySet<string> = DEPLOY_QUIET_TOPICS) {
  /** 마지막으로 적은 묶음의 전체 번호. */
  let noted = 0;
  /** 다시 읽게 한 마지막 묶음의 전체 번호. */
  let last = 0;
  return {
    note(batch: unknown, at: number): void {
      if (at - 1 > noted) last = at - 1;
      noted = at;
      if (!quietBatch(batch, quiet)) last = at;
    },
    tick(total: number): number {
      return total > noted ? total : last;
    },
  };
}
const changeScope = createChangeScope();
const deployScope = createQuietScope();
const attentionScope = createQuietScope(ATTENTION_QUIET_TOPICS);
/** batch: 이 다시 읽기를 부른 서버 알림 묶음(main.tsx, #433). 없거나 배열이 아니면 모름 - 저장소 읽기까지 모두 다시 읽는다. */
export const bumpChange = (batch?: unknown) => {
  const at = changeStore.get() + 1;
  changeScope.note(batch, at);
  deployScope.note(batch, at); // ORB-436 D7-3: 배포 대상 읽기는 그 목록을 바꿀 수 있는 묶음에만
  attentionScope.note(batch, at); // ORB-433: attention 은 그 목록을 바꿀 수 있는 묶음에만
  changeStore.set(at);
};
const projectSignals = new Map<string, ChangeSignal>();
/** 저장소 화면의 카드 · 판정 · 출처 읽기 신호(#433) - 그 프로젝트에 닿을 수 있는 알림 묶음에만 오른다. 프로젝트마다 같은 객체. */
export function projectChange(projectId: string): ChangeSignal {
  let s = projectSignals.get(projectId);
  if (s === undefined) {
    s = { get: () => changeScope.tick(projectId, changeStore.get()), subscribe: changeStore.subscribe };
    projectSignals.set(projectId, s);
  }
  return s;
}
/** 배포 대상 목록 읽기 신호(ORB-436 · D7-3) - 실행 진행처럼 그 목록을 바꿀 수 없는 알림 묶음에는 오르지 않는다(위 DEPLOY_QUIET_TOPICS). 사람이 누른 다시 읽기 · 화면 동작 뒤 · 모르는 묶음에는 오른다. */
export const deployChange: ChangeSignal = { get: () => deployScope.tick(changeStore.get()), subscribe: changeStore.subscribe };
/** 사이드바 · 지금 할 일의 attention 읽기 신호(#433) - 그 목록을 바꿀 수 있는(또는 모르는) 알림 묶음에만 오른다. */
export const attentionChange: ChangeSignal = { get: () => attentionScope.tick(changeStore.get()), subscribe: changeStore.subscribe };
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
/** 실패 알림(ORB-292) - 이유 + 다음 길 버튼 하나: 버전 충돌만 「새로 읽기」, 막힘 코드는 그 화면, 다른 프로젝트를 가리키면 그 프로젝트. */
const shownFails = new WeakSet<object>();
/** 화면 안 줄이 이미 같은 글과 다음 길을 보이는 실패 - failToast 가 알림으로 한 번 더 띄우지 않는다(ORB-314 재확인 9). */
export const markShownFail = (e: unknown): void => {
  if (typeof e === "object" && e !== null) shownFails.add(e);
};
/** 표시해 둔 실패가 끝내 화면에 안 그려졌을 때 - 표시를 지우고 알림으로 띄운다. */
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
/** 테마 이름 - 위 막대 「테마 바꾸기」 메뉴와 ⌘K 가 같은 말을 쓴다(ORB-315 Z-34). */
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
// 창을 닫으면 초점을 연 버튼으로 돌린다(ORB-267) - 여는 순간의 초점(메뉴면 그 트리거, ⌘K 안이면 ⌘K 를 연 곳)을 기억한다.
let createOpener: ReturnType<typeof openerOf> = null;
let paletteOpener: ReturnType<typeof openerOf> = null;
const hasDom = (): boolean => typeof document !== "undefined";
export const createReturnTo = () => createOpener;
export const paletteReturnTo = () => paletteOpener;
export const openCreate = (kind: CreateKind, preset?: Record<string, string>) => {
  if (hasDom()) createOpener = createOpenerFor(document, { createOpen: createStore_.get() !== null, current: createOpener, palette: paletteOpener });
  createStore_.set({ kind, preset });
};
/** 만들기 창 안에 진행 중인 대화가 있는지(ORB-251) - 있으면 Esc·바깥 누르기·닫기 버튼이 바로 닫지 않고 묻는다. */
export const createDirtyStore = createStore(false);
export const closeCreate = () => {
  createDirtyStore.set(false);
  createStore_.set(null);
};
/** 만들기 창의 설명 대화(ORB-538) - AgentBuilder 가 열린 대화 id 를 적고, 확인한 「닫기」가 그 id 로 서버 대화를 닫는다(lib/confirm.ts chatToClose). */
export const builderChatStore = createStore<BuilderChat>(null);

// ── 명령 팔레트 ──
export const paletteStore = createStore(false);
/** ⌘K 열기·닫기 - 열 때 초점이 있던 곳을 기억한다(닫히면 그리로). */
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
