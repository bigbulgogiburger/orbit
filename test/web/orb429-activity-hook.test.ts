import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { activityVisible, type ActivityRun } from "../../ui/src/lib/activity.ts";
import { activityViewKey } from "../../ui/src/lib/activity-view.ts";
import { apiHarness } from "../helpers/use-api-mock.ts";

const source = readFileSync(new URL("../../ui/src/hooks/use-activity.ts", import.meta.url), "utf8");
const code = transformSync(source, { loader: "ts", format: "cjs" }).code;

function fixture(readApi?: () => ReturnType<ReturnType<typeof apiHarness>["render"]>) {
  const start = Date.parse("2026-11-24T05:00:00.000Z");
  const at = (seconds: number) => new Date(start + seconds * 1000).toISOString();
  const run: ActivityRun = {
    id: "run-a", agent: null, project: null, issue: null, kind: "delegate", status: "running",
    stage: "brain", startedAt: at(0), stageStartedAt: at(0), lastProgressAt: at(0),
    endedAt: null, waitingForHuman: false, activities: [],
  };
  let now = start;
  let interval: (() => void) | undefined;
  let visibilityChanged: (() => void) | undefined;
  const document = {
    hidden: false,
    addEventListener: (name: string, cb: () => void) => { assert.equal(name, "visibilitychange"); visibilityChanged = cb; },
    removeEventListener: (name: string, cb: () => void) => { assert.equal(name, "visibilitychange"); assert.equal(cb, visibilityChanged); visibilityChanged = undefined; },
  };
  let live = "on";
  let sessionChanged: object | null = null;
  let reloads = 0;
  let rechecks = 0;
  let order = 1;
  const api = { data: { runs: [run] } as { runs?: ActivityRun[] } | undefined, error: null as Error | null,
    readOrder: 1, readAt: start, attemptAt: start, refreshing: false,
    reload: () => { reloads++; }, recheck: () => { rechecks++; api.attemptAt = now; } };
  const refs: { current: unknown }[] = [];
  const deps: unknown[][] = [];
  let refIndex = 0;
  let effectIndex = 0;
  let effects: (() => void)[] = [];
  let subscriptions = false;
  const cleanups: (() => void)[] = [];
  let changes = 0;
  const liveStore = Symbol("live");
  const sessionChangeStore = Symbol("session");
  const module = { exports: {} as { useActivity(): { connected: boolean; disconnected: boolean; error: Error | null; runs: ActivityRun[]; transitionKey: string } } };
  runInNewContext(code, {
    module, exports: module.exports, document, Date: { now: () => now },
    setInterval(cb: () => void, ms: number) { assert.equal(ms, 1000); assert.equal(interval, undefined); interval = cb; },
    clearInterval() { interval = undefined; },
    require(name: string) {
      switch (name) {
        case "react": return {
          useEffect(effect: () => void, next: unknown[]) {
            const i = effectIndex++;
            if (next.some((value, j) => !Object.is(value, deps[i]?.[j]))) effects.push(effect);
            deps[i] = next;
          },
          useMemo: (make: () => unknown) => make(),
          useRef: (value: unknown) => refs[refIndex++] ??= { current: value },
          useSyncExternalStore(subscribe: (cb: () => void) => () => void, snapshot: () => unknown) {
            let prev = snapshot();
            if (subscriptions) cleanups.push(subscribe(() => {
              const next = snapshot();
              if (!Object.is(next, prev)) changes++;
              prev = next;
            }));
            return prev;
          },
        };
        case "@/hooks/use-api": return { nextReadOrder: () => ++order, useApi(path: string) { assert.equal(path, "/api/activity"); return readApi?.() ?? api; } };
        case "@/lib/store": return { liveStore, sessionChangeStore, useStore: (store: symbol) => store === liveStore ? live : sessionChanged };
        case "@/lib/activity": return { activityVisible };
        case "@/lib/activity-view": return { activityViewKey };
        default: throw Error(name);
      }
    },
  });
  const draw = (subscribe = false) => {
    refIndex = 0;
    effectIndex = 0;
    subscriptions = subscribe;
    effects = [];
    const result = module.exports.useActivity();
    effects.forEach(effect => effect());
    return result;
  };
  return {
    draw, api, cleanups, start, run,
    setLive(value: string) { live = value; },
    changeSession() { sessionChanged = {}; },
    clock(seconds: number, fresh = false) {
      now = start + seconds * 1000;
      if (fresh) api.readAt = api.attemptAt = now;
      interval?.();
      return changes;
    },
    show(visible: boolean) { document.hidden = !visible; visibilityChanged?.(); },
    hasTimer: () => interval !== undefined,
    reloads: () => reloads,
    rechecks: () => rechecks,
  };
}

test("activity shares a clock, repaints at thresholds and catches up after a hidden tab", () => {
  const f = fixture();
  f.draw(true);
  assert.equal(f.hasTimer(), true);
  assert.equal(f.clock(29, true), 0);
  assert.equal(f.clock(30, true), 1);
  f.show(false);
  assert.equal(f.hasTimer(), false);
  assert.equal(f.clock(120), 1);
  f.clock(121, true);
  f.show(true);
  assert.equal(f.clock(121), 2);
  f.cleanups.forEach(cleanup => cleanup());
  assert.equal(f.hasTimer(), false);
});

test("activity keeps stale rows unknown until a fresh read after reconnect", () => {
  const f = fixture();
  assert.equal(f.draw().connected, true);
  f.setLive("off");
  const offline = f.draw();
  assert.equal(offline.connected, false);
  assert.equal(offline.disconnected, true);
  assert.equal(offline.runs.length, 1);
  f.setLive("on");
  assert.equal(f.draw().connected, false);
  assert.equal(f.reloads(), 1);
  assert.equal(f.draw().connected, false);
  assert.equal(f.reloads(), 1);
  f.api.readOrder = 2;
  assert.equal(f.draw().connected, false, "response from a request started before reopening");
  f.api.readOrder = 3;
  assert.equal(f.draw().connected, true);
  f.api.error = new Error("failed");
  assert.equal(f.draw().connected, false);
  f.changeSession();
  assert.equal(f.draw().runs.length, 0);
});

test("a lost activity notification triggers a shared recheck and stale rows cannot claim quiet or motion", () => {
  const f = fixture();
  assert.match(f.draw().transitionKey, /active/);
  f.clock(10);
  assert.match(f.draw().transitionKey, /active/);
  assert.equal(f.rechecks(), 1);
  f.clock(12);
  assert.match(f.draw().transitionKey, /unknown/);
  f.clock(35);
  f.api.refreshing = true;
  const stale = f.draw();
  assert.equal(stale.connected, false);
  assert.match(stale.transitionKey, /unknown/);
  assert.equal(f.rechecks(), 1);
  f.api.refreshing = false;
  f.api.data!.runs![0]!.lastProgressAt = "2026-11-24T05:00:34.000Z";
  f.clock(35, true);
  assert.match(f.draw().transitionKey, /active/);
  f.api.error = new Error("read failed");
  assert.match(f.draw().transitionKey, /unknown/);
  f.clock(45);
  f.draw();
  assert.equal(f.rechecks(), 2, "a failed read is retried at the next deadline");
});

test("hidden activity waits until visible and terminal or empty lists never poll", () => {
  const f = fixture();
  f.draw(true);
  f.show(false);
  f.clock(31);
  f.draw();
  assert.equal(f.rechecks(), 0);
  f.show(true);
  f.draw();
  assert.equal(f.rechecks(), 1);
  f.api.data!.runs![0]!.status = "failed";
  f.clock(50);
  f.draw();
  f.api.data = { runs: [] };
  f.clock(100);
  f.draw();
  assert.equal(f.rechecks(), 1);
});

test("RF1 MC: 실행 중에 활동 알림이 빠져도 10초에 다시 읽고 12초 안에 완료해요", async () => {
  const h = apiHarness();
  const activityPath = "/api/activity";
  const otherPath = "/api/slow-page";
  const other = h.mount();
  const f = fixture(() => h.render(activityPath));
  h.advance(f.start);
  other.render(otherPath); // 다른 화면의 읽기는 일부러 끝내지 않아요.
  f.draw(true);
  h.of(activityPath)[0]!.resolve({ runs: [f.run] });
  await new Promise(setImmediate);
  f.draw();
  let completedAt = 0;
  let maxGap = 0;
  let completed = 1;
  const started: number[] = [];
  for (let second = 1; second <= 34; second++) {
    h.advance(1000);
    if (second <= 3) h.bumpActivity!();
    f.clock(second);
    f.draw();
    // recheck를 예약한 렌더 뒤 useApi의 읽기 효과가 시작돼요.
    f.draw();
    const pending = h.of(activityPath);
    if (pending.length > started.length + 1) started.push(second);
    if (pending.length > completed && (second <= 3 || [14, 24, 34].includes(second))) {
      pending[completed++]!.resolve({ runs: [f.run] });
      await new Promise(setImmediate);
      maxGap = Math.max(maxGap, second - completedAt);
      completedAt = second;
    }
    assert.equal(f.draw().connected, true, `${second}초에 활동 상태가 모름으로 바뀌었어요`);
  }
  assert.equal(completed, 7);
  assert.equal(maxGap, 11);
  assert.deepEqual(started, [1, 2, 3, 13, 23, 33]);
  assert.equal(h.of(otherPath).length, 1);
  f.cleanups.forEach(cleanup => cleanup());
});
test("a sustained SSE burst cannot postpone the first shared activity read", () => {
  const main = readFileSync(new URL("../../ui/src/main.tsx", import.meta.url), "utf8");
  const connect = main.slice(main.indexOf("function connect()"), main.indexOf("/** 다른 탭에서 로그인이 바뀐 옛 탭"));
  const events = new Map<string, (event: { data: string }) => void>();
  const timers = new Map<number, { at: number; cb: () => void }>();
  let now = 0;
  let timerId = 0;
  const reads: number[] = [];
  const globalReads: number[] = [];
  runInNewContext(transformSync(connect, { loader: "ts" }).code + "\nconnect()", {
    es: null,
    EventSource: class { addEventListener(name: string, fn: (event: { data: string }) => void) { events.set(name, fn); } },
    bumpActivity: () => reads.push(now),
    bumpChange: () => globalReads.push(now),
    setTimeout(cb: () => void, ms: number) { timers.set(++timerId, { at: now + ms, cb }); return timerId; },
    clearTimeout(id: number) { timers.delete(id); },
  });
  const advance = (to: number) => {
    now = to;
    for (const [id, timer] of timers) {
      if (timer.at <= now) { timers.delete(id); timer.cb(); }
    }
  };
  for (let time = 0; time < 1000; time += 50) {
    advance(time);
    events.get("change")!({ data: '{"topic":"activity","id":"example"}' });
  }
  assert.deepEqual(reads, [250, 500, 750]);
  advance(1000);
  assert.deepEqual(reads, [250, 500, 750, 1000]);
  assert.deepEqual(globalReads, [], "activity 신호 20개가 전역 다시 읽기를 일으켰어요");
  for (const topics of [["activity", "work"], ["card", "activity"], ["project"]]) {
    const firstSignalAt = now;
    for (const topic of topics) events.get("change")!({ data: JSON.stringify({ topic }) });
    advance(firstSignalAt + 250);
    assert.equal(globalReads.at(-1), now);
  }
  assert.deepEqual(globalReads, [1250, 1500, 1750]);
  assert.deepEqual(reads, [250, 500, 750, 1000], "전역 신호가 있으면 활동만 따로 다시 읽지 않아요");
});

test("activity treats an omitted run list as unreadable and a read empty list as known empty", () => {
  const f = fixture();
  f.api.data = {};
  assert.equal(f.draw().connected, false);
  assert.match(f.draw().error?.message ?? "", /활동 목록을 확인하지 못했어요/);
  assert.equal(f.draw().runs.length, 0);
  f.api.data = { runs: [] };
  assert.equal(f.draw().connected, true);
  assert.equal(f.draw().error, null);
  assert.equal(f.draw().runs.length, 0);
});
