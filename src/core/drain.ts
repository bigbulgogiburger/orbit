// 종료 대기 - 연결 수가 아니라 DB 를 다시 쓸 수 있는 비동기 처리의 끝을 기다린다.
import type { App } from "./app.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { OrbitError } from "./errors.ts";

// 보통 몇 초인 git·HTTP 처리를 마칠 여유를 주되, 응답 없는 일 때문에 종료를 무한히 붙잡지 않는다.
const DRAIN_MS = 5_000;
const controllers = new WeakMap<App, AbortController>();
const finished = new WeakSet<App>();
const work = new AsyncLocalStorage<{ app: App; signal?: AbortSignal }>();
const background = new WeakMap<App, Map<Promise<unknown>, string>>();

export function shutdownSignal(app: App): AbortSignal {
  let controller = controllers.get(app);
  if (controller === undefined) { controller = new AbortController(); controllers.set(app, controller); }
  return controller.signal;
}
export const shuttingDown = (app: App): boolean => shutdownSignal(app).aborted;
export function beginShutdown(app: App): void {
  shutdownSignal(app);
  controllers.get(app)!.abort(new OrbitError("UNAVAILABLE", "데몬이 종료 중이라 새 일을 시작하지 않아요"));
}
export const assertActive = (app: App): void => { shutdownSignal(app).throwIfAborted(); };
export const finishShutdown = (app: App): void => { finished.add(app); };

/** 앱의 비동기 호출 사슬에 같은 신호를 전달한다. 다른 앱·CLI 호출로 새지 않는다. */
export function runForApp<T>(app: App, fn: () => T): T {
  assertActive(app);
  return work.run({ app, signal: shutdownSignal(app) }, fn);
}

/** 독립 읽기 작업의 종료 증거를 따로 묶는다. 앱 종료는 모든 작업에 함께 전달한다. */
export function runForAppTask<T>(app: App, fn: (signal: AbortSignal) => T): T {
  assertActive(app);
  const signal = AbortSignal.any([shutdownSignal(app)]); // GUARD:orb79-r2-task-signal
  return work.run({ app, signal }, () => fn(signal));
}

/** 이미 뜬 컨테이너·작업공간을 멈추는 정리만 허용한다. DB 종료 경계를 넘으면 정리 자식도 새로 띄우지 않는다. */
export function cleanupForApp<T>(app: App, fn: () => T): T {
  if (finished.has(app)) throw new OrbitError("UNAVAILABLE", "종료가 끝나 정리를 새로 시작하지 않아요");
  return work.run({ app }, fn);
}
export function cleanupWork<T>(fn: () => T): T {
  const context = work.getStore();
  return context === undefined ? fn() : cleanupForApp(context.app, fn);
}

/** 바깥 요청·자식 실행은 시작 직전에 검사하고 이 신호로 중단한다. */
export function workSignal(signal?: AbortSignal): AbortSignal | undefined {
  const context = work.getStore();
  const appSignal = context === undefined ? undefined : finished.has(context.app) ? shutdownSignal(context.app) : context.signal;
  return signal === undefined ? appSignal : appSignal === undefined || appSignal === signal ? signal : AbortSignal.any([appSignal, signal]);
}

/** 새 일은 부르는 쪽에서 막는다. 시험에서만 짧은 상한을 넘길 수 있다. */
export async function drain(pending: ReadonlyMap<Promise<unknown>, string>, label: string, testWaitMs = DRAIN_MS, mask: (value: string) => string = (value) => value): Promise<void> {
  if (pending.size === 0) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    const finished = await Promise.race([
      Promise.allSettled([...pending.keys()]).then(() => true),
      new Promise<boolean>((r) => { timer = setTimeout(() => r(false), testWaitMs); }),
    ]);
    if (!finished && pending.size > 0) {
      process.stderr.write(`[orbit ${label}] 종료 대기 초과: ${pending.size}건 ${JSON.stringify([...pending.values()].map(mask))}\n`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/** 요청에서 분리되어 도는 위임·배송도 같은 앱의 DB 가 닫히기 전에 기다린다. */
export function trackBackground<T>(app: App, path: string, done: Promise<T>): Promise<T> {
  let pending = background.get(app);
  if (pending === undefined) {
    pending = new Map();
    background.set(app, pending);
  }
  pending.set(done, path);
  const settled = (): void => { pending.delete(done); };
  void done.then(settled, settled);
  return done;
}

export function drainBackground(app: App, testWaitMs?: number): Promise<void> {
  return drain(background.get(app) ?? new Map(), "background", testWaitMs);
}
