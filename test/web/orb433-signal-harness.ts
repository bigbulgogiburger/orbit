// #433 화면 다시 읽기 신호 시험 도구 - 실제 ui/src/lib/store.ts 와 hooks/use-api.ts 를 React 없이 돌린다(*.test.ts 가 아니라 시험으로 돌지 않는다).
// orb433-repo-signal(저장소 화면) · orb433-attention-quiet(사이드바 attention) 이 같이 쓴다.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
export const read = (rel: string) => readFileSync(new URL(`../../ui/src/${rel}`, import.meta.url), "utf8");

export type Scope = { note: (batch: unknown, at: number) => void; tick: (projectId: string, total: number) => number };
export type QuietScope = { note: (batch: unknown, at: number) => void; tick: (total: number) => number };
export type Store = { bumpChange: (batch?: unknown) => void; createChangeScope: () => Scope; createQuietScope: (quiet: ReadonlySet<string>) => QuietScope; ATTENTION_QUIET_TOPICS: ReadonlySet<string> } & Record<string, unknown>;
/** 진짜 lib/store.ts 를 React 없이(orb314 와 같은 방법). 부를 때마다 새 저장소. */
export function loadStore(): Store {
  const module = { exports: {} as Record<string, unknown> };
  const deps: Record<string, unknown> = { react: { useSyncExternalStore: (_s: unknown, get: () => unknown) => get() } };
  runInNewContext(transformSync(read("lib/store.ts"), { loader: "ts", format: "cjs" }).code, { module, exports: module.exports, setTimeout, clearTimeout, require: (n: string) => deps[n] ?? {} });
  return module.exports as Store;
}

// ── 실제 use-api.ts 를 실제 store.ts 와 작은 React 대역으로 돌린다(요청은 시험이 푼다) ──
export function hookHarness() {
  const store = loadStore();
  const requests: { path: string; resolve: (v: unknown) => void }[] = [];
  type Slots = { slots: unknown[]; effects: { deps: unknown[]; cleanup?: (() => void) | undefined }[]; pending: (() => void)[]; slot: number; effect: number };
  let cur: Slots | null = null;
  const react = {
    useSyncExternalStore(_s: unknown, get: () => unknown) { return get(); },
    useState(initial: unknown) {
      const c = cur!; const i = c.slot++;
      if (!(i in c.slots)) c.slots[i] = initial;
      return [c.slots[i], (v: unknown) => { c.slots[i] = typeof v === "function" ? (v as (x: unknown) => unknown)(c.slots[i]) : v; }];
    },
    useRef(initial: unknown) { const c = cur!; const i = c.slot++; if (!(i in c.slots)) c.slots[i] = { current: initial }; return c.slots[i]; },
    useCallback(fn: unknown) { return fn; },
    useEffect(fn: () => (() => void) | undefined, deps: unknown[]) {
      const c = cur!; const i = c.effect++; const prev = c.effects[i];
      if (!prev || deps.some((v, n) => !Object.is(v, prev.deps[n]))) c.pending.push(() => { prev?.cleanup?.(); c.effects[i] = { deps, cleanup: fn() }; });
    },
  };
  class ApiError extends Error { status = 500; }
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(transformSync(read("hooks/use-api.ts"), { loader: "ts", format: "cjs" }).code, {
    module, exports: module.exports, Error, Date, setInterval() {}, setTimeout() { return 0; }, clearTimeout() {},
    AbortSignal: { timeout: () => new AbortController().signal },
    require(name: string) {
      if (name === "react") return react;
      if (name === "@/lib/api") return { ApiError, get: (path: string) => new Promise((resolve) => requests.push({ path, resolve })) };
      if (name === "@/lib/store") return store;
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const useApi = module.exports.useApi as (path: string | null, projectId?: string) => { refreshing: boolean; data?: unknown };
  const mount = (path: string, projectId?: string) => {
    const me: Slots = { slots: [], effects: [], pending: [], slot: 0, effect: 0 };
    return () => {
      me.slot = 0; me.effect = 0; cur = me;
      const r = useApi(path, projectId);
      cur = null;
      for (const fn of me.pending.splice(0)) fn();
      return r;
    };
  };
  return { bump: store.bumpChange, mount, requests, of: (path: string) => requests.filter((r) => r.path === path).length };
}
export const settle = () => new Promise<void>((r) => setImmediate(r));
