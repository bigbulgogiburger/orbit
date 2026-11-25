import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

const source = readFileSync(new URL("../../ui/src/hooks/use-api.ts", import.meta.url), "utf8");

type Req = { path: string; resolve: (v: unknown) => void; reject: (e: unknown) => void };

/** 모듈 하나(같은 나눠 쓰기 상태)에 훅 여러 개를 띄울 수 있다. doc: 화면 숨김 흉내(없으면 document 없음). */
export function apiHarness(src = source, o: { doc?: boolean } = {}) {
  const requests: Req[] = [];
  let tick = 0;
  // 배포 대상 읽기 신호(deployChange, #436 D7-3) - 따로 주지 않으면 전체 신호와 같이 오른다(모든 알림이 배포 대상에 닿는 것으로 본다)
  let deployTick = 0;
  const changed = { current: null as unknown };
  const listeners: (() => void)[] = [];
  const doc = { hidden: false, addEventListener: (_: string, f: () => void) => { listeners.push(f); } };
  class ApiError extends Error {
    status: number;
    constructor(status: number) { super(String(status)); this.status = status; }
  }
  // 지금 렌더 중인 훅의 칸
  type Sub = { subscribe: unknown; unsubscribe?: () => void };
  let cur: { slots: unknown[]; effects: { deps: unknown[]; setup: () => (() => void) | undefined; cleanup?: (() => void) | undefined }[]; pending: (() => void)[]; slot: number; effect: number; store: number; subs: Sub[]; notified: number } | null = null;
  const react = {
    // 구독 함수가 있으면 그리기 뒤에 실제로 구독한다(바뀌면 옛 구독을 풀고 새로) - 알림이 오면 그 자리의 notified 를 센다.
    // 이 가짜 React 는 알림에 다시 그리지 않으므로, 시험은 notified 로 '이 자리가 다시 그려졌을 것'을 본다(#436 나).
    useSyncExternalStore(subscribe: unknown, get: () => unknown) {
      const c = cur!; const i = c.store++;
      const prev = c.subs[i];
      if (typeof subscribe === "function" && prev?.subscribe !== subscribe) {
        c.pending.push(() => {
          prev?.unsubscribe?.();
          c.subs[i] = { subscribe, unsubscribe: (subscribe as (f: () => void) => () => void)(() => { c.notified++; }) };
        });
      }
      return get();
    },
    useState(initial: unknown) {
      const c = cur!; const i = c.slot++;
      if (!(i in c.slots)) c.slots[i] = initial;
      return [c.slots[i], (v: unknown) => { c.slots[i] = typeof v === "function" ? (v as (x: unknown) => unknown)(c.slots[i]) : v; }];
    },
    useRef(initial: unknown) {
      const c = cur!; const i = c.slot++;
      if (!(i in c.slots)) c.slots[i] = { current: initial };
      return c.slots[i];
    },
    useCallback(fn: unknown) { return fn; },
    useEffect(fn: () => (() => void) | undefined, deps: unknown[]) {
      const c = cur!; const i = c.effect++;
      const prev = c.effects[i];
      if (!prev || deps.some((v, n) => !Object.is(v, prev.deps[n]))) {
        c.pending.push(() => {
          prev?.cleanup?.();
          c.effects[i] = { deps, setup: fn, cleanup: fn() };
        });
      }
    },
  };
  const api = { ApiError, get: (path: string, signal?: AbortSignal) => new Promise((resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    requests.push({ path, resolve, reject });
  }) };
  let now = 0;
  const deadlines = new Map<AbortController, number>();
  // 가짜 시계에 묶인 타이머(F5 - 배포 대상 읽기의 '늦음' 알림). advance 가 때가 된 것을 부른다.
  const timers = new Map<number, { at: number; run: () => void }>();
  let timerId = 0;
  function advance(ms: number) {
    now += ms;
    for (const [controller, deadline] of deadlines) {
      if (deadline <= now) { deadlines.delete(controller); controller.abort(); }
    }
    for (const [id, timer] of timers) {
      if (timer.at <= now) { timers.delete(id); timer.run(); }
    }
  }
  // esbuild 의 CJS 내보내기는 module.exports 를 교체한다.
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(transformSync(src, { loader: "ts", format: "cjs" }).code, {
    module, exports: module.exports, Error, setInterval() {}, Date: { now: () => now }, ...(o.doc === true ? { document: doc } : {}),
    setTimeout(run: () => void, ms: number) { timers.set(++timerId, { at: now + ms, run }); return timerId; },
    clearTimeout(id: number) { timers.delete(id); },
    AbortSignal: { timeout(ms: number) {
      const controller = new AbortController();
      deadlines.set(controller, now + ms);
      return controller.signal;
    } },
    require(name: string) {
      if (name === "react") return react;
      if (name === "@/lib/api") return api;
      // attentionChange(#433): 이 대역의 신호는 묶음 기록 없이 오른다 - 진짜 store 도 그때는 모름으로 보고 전체 번호를 그대로 쓴다(orb433-attention-quiet).
      if (name === "@/lib/store") return { changeStore: { get: () => tick, subscribe: () => () => {} }, attentionChange: { get: () => tick, subscribe: () => () => {} }, deployChange: { get: () => deployTick, subscribe: () => () => {} }, sessionChangeStore: { get: () => changed.current }, useStore: () => tick };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const useApi = module.exports.useApi as (path: string | null) => {
    data: unknown; error: Error | null; loading: boolean; refreshing: boolean; reload: () => void;
    readOrder?: number; readAt?: number; attemptAt?: number; recheck: () => void; reading?: boolean; reloading?: boolean; slow?: boolean;
  };
  /** 훅 하나 - 같은 모듈(나눠 쓰기 상태)을 쓴다. */
  const mount = () => {
    const me = { slots: [] as unknown[], effects: [] as { deps: unknown[]; setup: () => (() => void) | undefined; cleanup?: (() => void) | undefined }[], pending: [] as (() => void)[], slot: 0, effect: 0, store: 0, subs: [] as Sub[], notified: 0 };
    return {
      /** nextDeployTick: 배포 대상 신호만 따로 정한다 - 주지 않으면 전체 신호가 오른 만큼 같이 오른다. 조용한 알림(실행 진행 등)은 nextTick 만 올리고 이 값은 그대로 둔다. */
      render(path: string | null = "/card", nextTick = tick, nextDeployTick?: number) {
        deployTick = nextDeployTick ?? deployTick + (nextTick - tick);
        me.slot = 0; me.effect = 0; me.store = 0; tick = nextTick; cur = me;
        const result = useApi(path);
        cur = null;
        for (const fn of me.pending.splice(0)) fn();
        return result;
      },
      unmount() {
        for (const e of me.effects) e.cleanup?.();
        for (const sub of me.subs.splice(0)) sub.unsubscribe?.();
      },
      /** 이 자리에 온 구독 알림 수(useSyncExternalStore) */
      notified: () => me.notified,
      restartEffects() {
        for (const e of me.effects) e.cleanup?.();
        for (const e of me.effects) e.cleanup = e.setup();
      },
    };
  };
  const first = mount();
  return {
    requests, ApiError, changed, doc, mount, advance, nextReadOrder: module.exports.nextReadOrder as () => number,
    /** 아직 부르지 않은 가짜 타이머 수 - 끝난 읽기가 타이머를 남기지 않는지 본다. */
    timers: () => timers.size,
    bumpActivity: module.exports.bumpActivity as (() => void) | undefined,
    of: (path: string) => requests.filter((r) => r.path === path),
    show() { doc.hidden = false; for (const f of listeners) f(); },
    render: first.render, unmount: first.unmount, restartEffects: first.restartEffects,
  };
}
