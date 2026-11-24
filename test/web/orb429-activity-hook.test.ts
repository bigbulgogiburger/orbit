import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { activityVisible, type ActivityRun } from "../../ui/src/lib/activity.ts";
import { activityViewKey } from "../../ui/src/lib/activity-view.ts";

const source = readFileSync(new URL("../../ui/src/hooks/use-activity.ts", import.meta.url), "utf8");
const code = transformSync(source, { loader: "ts", format: "cjs" }).code;

function fixture() {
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
  const api = { data: { runs: [run] } as { runs?: ActivityRun[] } | undefined, error: null as Error | null, readOrder: 1, reload: () => { reloads++; } };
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
        case "@/hooks/use-api": return { useApi(path: string) { assert.equal(path, "/api/activity"); return api; } };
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
    draw, api, cleanups,
    setLive(value: string) { live = value; },
    changeSession() { sessionChanged = {}; },
    clock(seconds: number) { now = start + seconds * 1000; interval?.(); return changes; },
    show(visible: boolean) { document.hidden = !visible; visibilityChanged?.(); },
    hasTimer: () => interval !== undefined,
    reloads: () => reloads,
  };
}

test("activity shares a clock, repaints at thresholds and catches up after a hidden tab", () => {
  const f = fixture();
  f.draw(true);
  assert.equal(f.hasTimer(), true);
  assert.equal(f.clock(29), 0);
  assert.equal(f.clock(30), 1);
  f.show(false);
  assert.equal(f.hasTimer(), false);
  assert.equal(f.clock(120), 1);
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
  f.api.readOrder++;
  assert.equal(f.draw().connected, true);
  f.api.error = new Error("failed");
  assert.equal(f.draw().connected, false);
  f.changeSession();
  assert.equal(f.draw().runs.length, 0);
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
