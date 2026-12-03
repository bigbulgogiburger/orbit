import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { setImmediate } from "node:timers/promises";
import test from "node:test";
import { activityRender } from "../helpers/activity-render.ts";
import { apiHarness } from "../helpers/use-api-mock.ts";

const work = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
const requireUi = createRequire(new URL("../../ui/package.json", import.meta.url));
const react = requireUi("react");
const jsx = requireUi("react/jsx-runtime");
const parent = { id: "parent", projectId: "p" };
const repos = [{ rootCommit: "a", name: "결제" }, { rootCommit: "b", name: "주문" }];
const child = (id: string, status: string, dependsOn: string[], repoRoot = "a") => ({
  ...parent, parentId: parent.id, id, title: `하위 ${id}`, status, dependsOn, repoRoot, updatedAt: "2026-12-01T00:00:00Z",
});

type Effect = { run: () => void | (() => void); deps: readonly unknown[] };
type ListReader = ReturnType<typeof apiHarness>["render"];

function screen(items: ReturnType<typeof child>[] | undefined, options: {
  withoutAny?: boolean;
  ignoreAbort?: boolean;
  useListApi?: ListReader;
} = {}) {
  const { withoutAny = false, ignoreAbort = false, useListApi } = options;
  const slots: unknown[] = [];
  let listRef: { current: unknown } | undefined;
  const effects: Effect[] = [];
  const requests: { path: string; signal: AbortSignal; resolve: (value: unknown) => void; reject: (error: Error) => void }[] = [];
  const timers = new Map<number, { at: number; run: () => void }>();
  const timeouts: number[] = [];
  const q = { data: items && { items }, refreshing: false, error: null as Error | null, reload() { q.refreshing = true; } };
  let now = 0;
  let timerId = 0;
  let stateIndex = 0;
  let refIndex = 0;
  let reloadProgress: (() => void) | undefined;
  const appliedEffects: { deps: Effect["deps"]; cleanup: ReturnType<Effect["run"]> }[] = [];
  function schedule(run: () => void, ms: number) {
    timeouts.push(ms);
    timers.set(++timerId, { at: now + ms, run });
    return timerId;
  }
  const render = activityRender(Date.parse("2026-12-03T00:00:00Z"), {
    source: `${work}\nexport { SubIssues };\nexport { TooltipProvider } from "@/components/ui/tooltip";\nconst { AbortController, AbortSignal, setTimeout, clearTimeout } = require("test-globals");`,
    wrapper: "TooltipProvider",
    mocks: {
      "test-globals": {
        AbortController,
        AbortSignal: withoutAny ? {} : {
          any: AbortSignal.any.bind(AbortSignal),
          timeout(ms: number) {
            const deadline = new AbortController();
            schedule(() => deadline.abort(new DOMException("응답 시간이 지났어요", "TimeoutError")), ms);
            return deadline.signal;
          },
        },
        setTimeout: schedule,
        clearTimeout: (id: number) => { timers.delete(id); },
      },
      react: {
        ...react,
        useState(initial: unknown) {
          const index = stateIndex++;
          if (index >= 3) return react.useState(initial);
          const [value] = react.useState(index in slots ? slots[index] : initial);
          return [value, (next: unknown) => {
            const previous = index in slots ? slots[index] : value;
            slots[index] = typeof next === "function" ? next(previous) : next;
          }];
        },
        useRef(initial: unknown) {
          if (refIndex++ === 0) return listRef ??= { current: initial };
          return react.useRef(initial);
        },
        useEffect(run: Effect["run"], deps: Effect["deps"]) { effects.push({ run, deps }); },
      },
      "react/jsx-runtime": {
        ...jsx,
        jsx(type: unknown, props: { children?: unknown; onClick?: () => void }, key?: string) {
          if (props.children === "진행 다시 읽기") reloadProgress = props.onClick;
          return jsx.jsx(type, props, key);
        },
      },
      "@/hooks/use-directory": { useDir: () => ({ work: [], projectOf: () => ({ repos }) }) },
      "@/hooks/use-permit": { usePermit: () => ({ why: () => null }) },
      "@/hooks/use-api": { useApi: useListApi ?? (() => q), useNow: () => Date.parse("2026-12-03T00:00:00Z") },
      "@/lib/store": { useStore: () => null },
      "@/lib/api": {
        ApiError: class extends Error {},
        enc: encodeURIComponent,
        get(path: string, signal: AbortSignal) {
          return new Promise((resolve, reject) => {
            requests.push({ path, signal, resolve, reject });
            if (!ignoreAbort) signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        },
      },
    },
  });
  function page() {
    stateIndex = 0;
    refIndex = 0;
    reloadProgress = undefined;
    effects.length = 0;
    return render("SubIssues", { w: parent }).replaceAll("<!-- -->", "");
  }
  return {
    q, requests, timeouts, timers, page,
    advance(ms: number) {
      now += ms;
      for (const [id, timer] of timers) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.run();
      }
    },
    table() {
      const html = page();
      const table = html.match(/<section aria-labelledby="repo-progress-title"[^>]*>([\s\S]*?)<\/section>/)?.[1];
      assert.ok(table, "저장소별 진행 표를 그려야 해요");
      return table;
    },
    reloadProgress() {
      assert.ok(reloadProgress, "진행 다시 읽기 버튼이 있어야 해요");
      reloadProgress();
    },
    readExternal() {
      for (const [index, { run, deps }] of effects.entries()) {
        const previous = appliedEffects[index];
        if (previous?.deps.length === deps.length && deps.every((dep, i) => Object.is(dep, previous.deps[i]))) continue;
        previous?.cleanup?.();
        appliedEffects[index] = { deps, cleanup: run() };
      }
    },
    unmount() {
      for (const { cleanup } of appliedEffects) cleanup?.();
      appliedEffects.length = 0;
    },
  };
}

const row = (html: string, id: string) => html.split(`하위 ${id}</a>`)[1]?.split("</li>")[0] ?? "";
const groupBadge = (html: string, name: string) => html.split(`${name}</h4>`)[1]?.split("</div>")[0] ?? "";

test("501f 다음 하위 목록 요청이 남아 있어도 새 목록을 받으면 앞 이슈가 다시 열렸음을 표시한다", async (t) => {
  const api = apiHarness();
  let tick = 0;
  let refreshing = false;
  const s = screen(undefined, { useListApi: (path) => {
    const result = api.render(path, tick);
    refreshing = result.refreshing;
    return result;
  } });
  t.after(() => { s.unmount(); api.unmount(); });
  const draw = () => { const html = s.table(); s.readExternal(); return html; };
  const listPath = "/api/work?parentId=parent";
  const list = (id: string) => ({ items: [child(id, "in_progress", ["outside"])] });
  const externalPath = "/api/work/outside";

  s.page();
  assert.equal(api.requests[0]?.path, listPath);
  api.requests[0]!.resolve(list("active"));
  await setImmediate();
  assert.match(row(draw(), "active"), /읽는 중/);
  assert.equal(s.requests[0]?.path, externalPath);
  s.requests[0]!.resolve(child("outside", "done", []));
  await setImmediate();
  assert.match(row(draw(), "active"), /진행 중/);

  tick = 1;
  draw();
  tick = 2;
  draw();
  assert.equal(api.of(listPath).length, 2);
  assert.equal(s.requests.length, 1);
  api.requests[1]!.resolve(list("updated"));
  await setImmediate();
  assert.match(row(draw(), "updated"), /진행 중/);
  assert.equal(api.of(listPath).length, 3);
  assert.equal(refreshing, true);
  assert.deepEqual(s.requests.map(({ path }) => path), [externalPath, externalPath]);

  s.requests[1]!.resolve(child("outside", "todo", []));
  await setImmediate();
  const waiting = draw();
  assert.equal(refreshing, true);
  assert.match(row(waiting, "updated"), /먼저: 하위 outside/);
  assert.match(groupBadge(waiting, "결제"), /기다림/);
});

test("AbortSignal.any와 timeout이 없는 브라우저에서도 앞 이슈를 요청한다", () => {
  const s = screen([child("active", "in_progress", ["outside"])], { withoutAny: true });
  s.table();
  assert.doesNotThrow(() => s.readExternal());
  assert.deepEqual(s.requests.map(({ path }) => path), ["/api/work/outside"]);
});

test("앞 이슈 요청에 응답이 올 때까지 줄과 묶음에 읽는 중을 표시한다", async () => {
  const s = screen([child("active", "in_progress", ["outside"]), child("blocked", "blocked", ["outside"])]);
  s.table();
  s.readExternal();
  assert.equal(s.requests[0]?.path, "/api/work/outside");
  const reading = s.table();
  assert.match(reading.split("</h4>")[1]?.split("</div>")[0] ?? "", /읽는 중/);
  assert.match(row(reading, "active"), /읽는 중/);
  assert.match(row(reading, "blocked"), /막힘[\s\S]*읽는 중/);
  assert.doesNotMatch(reading, /확인 못 함|확인하지 못했어요|진행 중|기다림/);

  s.requests[0]!.reject(new Error("앞 이슈를 읽을 수 없어요"));
  await setImmediate();
  const failed = s.table();
  assert.match(row(failed, "active"), /확인 못 함[\s\S]*앞 이슈를 확인하지 못했어요/);
  assert.match(row(failed, "blocked"), /막힘[\s\S]*앞 이슈는 확인하지 못했어요/);
  assert.doesNotMatch(failed, /읽는 중/);
});

test("실패한 앞 이슈의 줄을 즉시 바꾸고 응답이 없는 앞 이슈의 줄만 읽는 중으로 둔다", async () => {
  const s = screen([child("failed", "in_progress", ["first"]), child("pending", "in_progress", ["second"])]);
  s.table();
  s.readExternal();
  assert.deepEqual(s.requests.map(({ path }) => path), ["/api/work/first", "/api/work/second"]);
  assert.deepEqual(s.timeouts, [15_000], "여러 앞 이슈가 한 시간 제한을 써요");
  const initial = s.table();
  assert.match(row(initial, "failed"), /읽는 중/);
  assert.match(row(initial, "pending"), /읽는 중/);

  s.requests[0]!.reject(new Error("앞 이슈를 읽을 수 없어요"));
  await setImmediate();
  const partial = s.table();
  assert.match(row(partial, "failed"), /확인 못 함[\s\S]*앞 이슈를 확인하지 못했어요/);
  assert.doesNotMatch(row(partial, "failed"), /읽는 중/);
  assert.match(row(partial, "pending"), /읽는 중/);
  assert.doesNotMatch(row(partial, "pending"), /확인 못 함|확인하지 못했어요/);
  assert.match(groupBadge(partial, "결제"), /읽는 중/);
});

test("앞 이슈를 읽는 저장소 묶음에만 읽는 중을 표시한다", () => {
  const s = screen([child("pending", "in_progress", ["outside"]), child("done", "done", [], "b")]);
  s.table();
  s.readExternal();
  assert.deepEqual(s.requests.map(({ path }) => path), ["/api/work/outside"]);
  const reading = s.table();
  assert.match(groupBadge(reading, "결제"), /읽는 중/);
  assert.match(row(reading, "pending"), /읽는 중/);
  assert.match(groupBadge(reading, "주문"), /끝남/);
  assert.match(row(reading, "done"), /끝남/);
});

test("같은 줄에 응답을 기다리는 앞 이슈가 있으면 먼저 읽는 중이고 검증 실패는 응답 뒤 알린다", async () => {
  const s = screen([child("active", "in_progress", ["pending", "foreign"])]);
  s.table();
  s.readExternal();
  s.requests.find(({ path }) => path === "/api/work/foreign")!.resolve({ ...child("foreign", "done", []), projectId: "other" });
  await setImmediate();
  const reading = s.table();
  assert.match(row(reading, "active"), /읽는 중/);
  assert.match(groupBadge(reading, "결제"), /읽는 중/);
  assert.doesNotMatch(reading, /확인 못 함|확인하지 못했어요|하위 foreign/);

  s.requests.find(({ path }) => path === "/api/work/pending")!.resolve(child("pending", "done", []));
  await setImmediate();
  const failed = row(s.table(), "active");
  assert.match(failed, /확인 못 함[\s\S]*href="#\/work\/foreign"/);
  assert.doesNotMatch(failed, /읽는 중/);
});

test("15초가 지나면 응답 없는 앞 이슈 요청을 끊고 확인 못 함을 표시한다", async () => {
  const s = screen([child("active", "in_progress", ["outside"])]);
  s.table();
  s.readExternal();
  assert.match(row(s.table(), "active"), /읽는 중/);
  assert.deepEqual(s.timeouts, [15_000]);

  s.advance(15_000);
  await setImmediate();
  assert.equal(s.requests[0]!.signal.aborted, true);
  const failed = s.table();
  assert.match(row(failed, "active"), /확인 못 함/);
  assert.match(groupBadge(failed, "결제"), /확인 못 함/);
  assert.doesNotMatch(failed, /읽는 중/);
});

test("501e 최초 조회의 15초가 지나도 성공한 줄은 유지하고 응답 없는 줄만 확인 못 함을 표시한다", async () => {
  const s = screen([child("ready", "in_progress", ["first"]), child("slow", "in_progress", ["second"], "b")]);
  s.table();
  s.readExternal();
  s.requests[0]!.resolve(child("first", "done", []));
  await setImmediate();
  s.advance(14_999);

  const partial = s.table();
  assert.match(row(partial, "ready"), /진행 중/);
  assert.match(row(partial, "slow"), /읽는 중/);
  assert.equal(s.requests[1]!.signal.aborted, false);

  s.advance(1);
  await setImmediate();
  const failed = s.table();
  assert.equal(row(failed, "ready"), row(partial, "ready"));
  assert.match(groupBadge(failed, "결제"), /진행 중/);
  assert.match(row(failed, "slow"), /확인 못 함[\s\S]*href="#\/work\/second"/);
  assert.match(groupBadge(failed, "주문"), /확인 못 함/);
  assert.doesNotMatch(failed, /읽는 중/);
  assert.equal(s.requests[1]!.signal.aborted, true);
});

test("같은 하위 이슈 목록을 5초마다 다시 읽어도 첫 요청 15초 뒤 앞 이슈가 확인 못 함이 된다", async () => {
  const items = [child("active", "in_progress", ["outside"])];
  const s = screen(items);
  const draw = () => { const html = s.table(); s.readExternal(); return html; };
  assert.match(row(draw(), "active"), /읽는 중/);
  const first = s.requests[0]!;

  for (let elapsed = 5_000; elapsed <= 15_000; elapsed += 5_000) {
    s.advance(4_999);
    s.q.refreshing = true;
    const refreshing = draw();
    assert.match(row(refreshing, "active"), /읽는 중/);
    assert.doesNotMatch(refreshing, /확인 못 함/);

    s.advance(1);
    await setImmediate();
    if (elapsed === 15_000) break;
    s.q.data = { items: structuredClone(items) };
    s.q.refreshing = false;
    assert.match(row(draw(), "active"), /읽는 중/);
    assert.equal(first.signal.aborted, false);
    assert.equal(s.requests.length, 1);
  }

  const failedDuringRefresh = draw();
  s.q.data = { items: structuredClone(items) };
  s.q.refreshing = false;
  const failedAfterRefresh = draw();
  for (const failed of [failedDuringRefresh, failedAfterRefresh]) {
    assert.match(row(failed, "active"), /확인 못 함/);
    assert.match(groupBadge(failed, "결제"), /확인 못 함/);
    assert.doesNotMatch(failed, /읽는 중/);
  }
  assert.equal(first.signal.aborted, true);
  assert.equal(s.requests.length, 2);
  assert.equal(s.requests[1]?.path, "/api/work/outside");
  assert.deepEqual(s.timeouts, [15_000, 15_000]);
});

test("진행 다시 읽기 버튼으로 시간 초과를 재시도한다", async () => {
  const items = [child("active", "in_progress", ["outside"])];
  const s = screen(items);
  s.table();
  s.readExternal();
  s.advance(15_000);
  await setImmediate();
  assert.match(row(s.table(), "active"), /확인 못 함/);

  s.reloadProgress();
  assert.equal(s.q.refreshing, true);
  s.table();
  s.readExternal();
  assert.equal(s.requests[1]?.path, "/api/work/outside");
  s.q.data = { items: structuredClone(items) };
  s.q.refreshing = false;
  s.table();
  s.readExternal();
  assert.equal(s.requests.length, 2);
  assert.match(row(s.table(), "active"), /읽는 중/);

  s.requests[1]!.resolve(child("outside", "done", []));
  await setImmediate();
  assert.match(row(s.table(), "active"), /진행 중/);
  assert.equal(s.requests[2]?.path, "/api/work/outside");
  s.requests[2]!.resolve(child("outside", "done", []));
  await setImmediate();
  s.advance(15_000);
  assert.equal(s.requests[1]!.signal.aborted, false, "응답을 받으면 예약한 제한을 정리해요");
});

test("501e 같은 키의 새 목록이 도착하면 지난 결과를 보이며 앞 이슈를 하나씩 갱신한다", async () => {
  const items = [child("active", "in_progress", ["first"]), child("unknown", "in_progress", ["second"], "b")];
  const s = screen(items);
  const draw = () => { const html = s.table(); s.readExternal(); return html; };
  draw();
  s.requests[0]!.resolve(child("first", "done", []));
  s.requests[1]!.reject(new Error("앞 이슈를 읽을 수 없어요"));
  await setImmediate();
  const previous = draw();
  assert.match(row(previous, "active"), /진행 중/);
  assert.match(row(previous, "unknown"), /확인 못 함/);

  s.q.reload();
  assert.equal(draw(), previous);
  s.q.refreshing = false;
  assert.equal(draw(), previous);
  assert.equal(s.requests.length, 2, "목록 참조가 같은 새로고침은 앞 이슈를 다시 읽지 않아요");

  s.q.reload();
  s.q.data = { items: structuredClone(items) };
  assert.equal(draw(), previous);
  assert.deepEqual(s.requests.slice(2).map(({ path }) => path), ["/api/work/first", "/api/work/second"]);
  s.q.refreshing = false;
  assert.equal(draw(), previous);
  assert.equal(s.requests.length, 4, "목록 참조가 같으면 새로고침이 끝나도 다시 읽지 않아요");

  s.requests[2]!.resolve(child("first", "todo", []));
  await setImmediate();
  const waiting = draw();
  assert.match(row(waiting, "active"), /먼저: 하위 first/);
  assert.match(groupBadge(waiting, "결제"), /기다림/);
  assert.equal(row(waiting, "unknown"), row(previous, "unknown"));
  assert.doesNotMatch(waiting, /읽는 중/);

  s.requests[3]!.resolve(child("second", "done", []));
  await setImmediate();
  const ready = draw();
  assert.equal(row(ready, "active"), row(waiting, "active"));
  assert.match(row(ready, "unknown"), /진행 중/);
  assert.doesNotMatch(ready, /읽는 중|확인 못 함/);
});

test("501e 다시 읽는 중 들어온 새 목록을 모아 진행 중인 요청 뒤 한 번 더 읽는다", async () => {
  const items = [child("active", "in_progress", ["outside"])];
  const s = screen(items);
  const draw = () => { const html = s.table(); s.readExternal(); return html; };
  draw();
  s.requests[0]!.resolve(child("outside", "done", []));
  await setImmediate();

  s.q.data = { items: structuredClone(items) };
  assert.match(row(draw(), "active"), /진행 중/);
  assert.equal(s.requests[1]?.path, "/api/work/outside");
  const background = s.requests[1]!;
  for (let i = 0; i < 2; i++) {
    s.q.data = { items: structuredClone(items) };
    const previous = draw();
    assert.match(row(previous, "active"), /진행 중/);
    assert.doesNotMatch(previous, /읽는 중/);
    assert.equal(s.requests.length, 2);
    assert.equal(background.signal.aborted, false);
    assert.equal(s.timers.size, 1);
  }

  background.resolve(child("outside", "todo", []));
  await setImmediate();
  const waiting = draw();
  assert.match(row(waiting, "active"), /먼저: 하위 outside/);
  assert.doesNotMatch(waiting, /읽는 중/);
  assert.equal(s.requests.length, 3);
  assert.equal(s.requests[2]?.path, "/api/work/outside");
  s.requests[2]!.resolve(child("outside", "done", []));
  await setImmediate();
  assert.match(row(draw(), "active"), /진행 중/);
  assert.equal(s.requests.length, 3);
  assert.equal(s.timers.size, 0);
});

test("501e 다시 읽기의 15초에는 이번에 응답한 줄을 유지하고 응답 없는 줄만 실패한다", async () => {
  const items = [child("ready", "in_progress", ["first"]), child("slow", "in_progress", ["second"], "b")];
  const s = screen(items, { ignoreAbort: true });
  const draw = () => { const html = s.table(); s.readExternal(); return html; };
  draw();
  s.requests[0]!.resolve(child("first", "todo", []));
  s.requests[1]!.resolve(child("second", "done", []));
  await setImmediate();
  s.advance(10_000);
  s.q.data = { items: structuredClone(items) };
  draw();
  assert.deepEqual(s.requests.slice(2).map(({ path }) => path), ["/api/work/first", "/api/work/second"]);
  s.requests[2]!.resolve(child("first", "done", []));
  await setImmediate();
  s.advance(14_999);
  const previous = draw();
  assert.match(row(previous, "ready"), /진행 중/);
  assert.match(row(previous, "slow"), /진행 중/);
  assert.doesNotMatch(previous, /읽는 중|확인 못 함/);

  s.q.data = { items: structuredClone(items) };
  draw();
  assert.equal(s.requests.length, 4);
  s.advance(1);
  assert.equal(s.requests[3]!.signal.aborted, true);
  s.requests[3]!.resolve(child("second", "todo", []));
  await setImmediate();
  const failed = draw();
  assert.equal(row(failed, "ready"), row(previous, "ready"));
  assert.match(row(failed, "slow"), /확인 못 함[\s\S]*href="#\/work\/second"/);
  assert.doesNotMatch(failed, /읽는 중/);
  assert.deepEqual(s.requests.slice(4).map(({ path }) => path), ["/api/work/first", "/api/work/second"]);
  assert.ok(s.requests.slice(4).every(({ signal }) => !signal.aborted));
  assert.equal(s.timers.size, 1);
  s.unmount();
  assert.ok(s.requests.slice(4).every(({ signal }) => signal.aborted));
  assert.equal(s.timers.size, 0);
});

test("앞 이슈 순서만 바뀌면 이어 가고 ID가 바뀌면 옛 요청과 타이머를 끊고 응답을 버린다", async () => {
  const s = screen([child("active", "in_progress", ["first", "second"])], { ignoreAbort: true });
  const read = () => { s.table(); s.readExternal(); };
  read();
  s.q.data = { items: [child("active", "in_progress", ["second", "first"])] };
  read();
  assert.deepEqual(s.requests.map(({ path }) => path), ["/api/work/first", "/api/work/second"]);
  assert.equal(s.requests.every(({ signal }) => !signal.aborted), true);

  s.q.data = { items: [child("active", "in_progress", ["first", "new"])] };
  read();
  assert.deepEqual(s.requests.slice(2).map(({ path }) => path), ["/api/work/first", "/api/work/new"]);
  assert.equal(s.requests.slice(0, 2).every(({ signal }) => signal.aborted), true);
  assert.equal(s.timers.size, 1);
  s.requests[2]!.resolve(child("first", "done", []));
  s.requests[3]!.resolve(child("new", "done", []));
  s.requests[0]!.resolve(child("first", "todo", []));
  await setImmediate();
  assert.match(row(s.table(), "active"), /진행 중/);
  assert.doesNotMatch(s.table(), /기다림|읽는 중|확인 못 함/);
  assert.equal(s.requests.length, 4, "지난 키의 대기 중인 다시 읽기도 버려요");
  assert.equal(s.timers.size, 0);
});

test("형제 밖 앞 이슈가 21개면 읽기를 시작하지 않고 확인 못 함을 표시한다", () => {
  const ids = Array.from({ length: 21 }, (_, index) => `outside-${index}`);
  const s = screen([child("active", "in_progress", ids.slice(0, 20)), child("other", "todo", ids.slice(20))]);
  const skipped = s.table();
  s.readExternal();
  assert.deepEqual(s.requests, []);
  assert.match(row(skipped, "active"), /확인 못 함/);
  assert.match(row(skipped, "other"), /확인 못 함/);
  assert.doesNotMatch(skipped, /읽는 중/);
});

test("하위 이슈 목록을 다시 읽는 동안과 새 앞 이슈 요청 중에 확인 못 함이 깜빡이지 않는다", async () => {
  const s = screen([child("active", "in_progress", ["outside"])]);
  s.table();
  s.readExternal();
  s.requests[0]!.resolve(child("outside", "done", []));
  await setImmediate();
  assert.match(row(s.table(), "active"), /진행 중/);

  s.q.reload();
  const refreshing = s.table();
  assert.match(refreshing, /읽는 중|진행 중/);
  assert.doesNotMatch(refreshing, /확인 못 함|확인하지 못했어요/);
  s.readExternal();
  assert.equal(s.requests.length, 1, "목록을 다시 읽는 동안 옛 목록으로 외부 요청을 하지 않아요");

  s.q.data = { items: [child("active", "in_progress", ["new-outside"])] };
  s.q.refreshing = false;
  const reading = s.table();
  assert.match(row(reading, "active"), /읽는 중/);
  assert.doesNotMatch(reading, /확인 못 함|확인하지 못했어요/);
  s.readExternal();
  assert.equal(s.requests[1]?.path, "/api/work/new-outside");
  s.requests[1]!.resolve(child("new-outside", "todo", []));
  await setImmediate();
  const waiting = s.table();
  assert.match(waiting, /기다림[\s\S]*먼저: 하위 new-outside/);
  assert.doesNotMatch(waiting, /읽는 중|확인 못 함/);
});

test("실패한 하위 이슈 목록을 다시 읽을 때도 앞 이슈를 조회하고 읽는 중을 표시한다", () => {
  const s = screen([child("active", "in_progress", ["outside"])]);
  s.q.error = new Error("하위 이슈 목록을 읽지 못했어요");
  s.q.reload();
  const reading = s.table();
  assert.match(row(reading, "active"), /읽는 중/);
  assert.doesNotMatch(reading, /확인 못 함|확인하지 못했어요/);
  s.readExternal();
  assert.deepEqual(s.requests.map(({ path }) => path), ["/api/work/outside"]);
  s.unmount();
  assert.equal(s.requests[0]!.signal.aborted, true);
  assert.equal(s.timers.size, 0);
});

test("501d 조회 중 새 하위 목록이 오면 같은 앞 이슈의 응답을 새 줄과 묶음에 반영한다", async () => {
  const s = screen([child("old", "in_progress", ["outside"])]);
  s.table();
  s.readExternal();
  const first = s.requests[0]!;

  s.q.refreshing = true;
  s.q.data = { items: [child("new", "in_progress", ["outside"]), child("done", "done", [], "b")] };
  assert.match(row(s.table(), "new"), /읽는 중/);
  s.readExternal();
  assert.equal(s.requests.length, 1);
  assert.equal(first.signal.aborted, false);

  first.resolve(child("outside", "todo", []));
  await setImmediate();
  const waiting = s.table();
  assert.match(row(waiting, "new"), /먼저: 하위 outside/);
  assert.match(groupBadge(waiting, "결제"), /기다림/);
  assert.match(groupBadge(waiting, "주문"), /끝남/);
  assert.doesNotMatch(waiting, /하위 old|읽는 중|확인 못 함/);
  assert.equal(s.requests.length, 2);
  assert.equal(s.requests[1]?.path, "/api/work/outside");
  s.q.refreshing = false;
  assert.equal(s.table(), waiting);
  s.readExternal();
  assert.equal(s.requests.length, 2);
});

test("501d 하위 목록 조회가 실패했다 복구돼도 최초 앞 이슈 조회 뒤 15초에 끝난다", async () => {
  const items = [child("active", "in_progress", ["outside"])];
  const s = screen(items);
  s.table();
  s.readExternal();
  s.advance(13_000);

  s.q.error = new Error("하위 이슈 목록을 읽지 못했어요");
  const errorPage = s.page();
  assert.match(errorPage, /하위 이슈 목록을 읽지 못했어요/);
  assert.doesNotMatch(errorPage, /저장소별 진행/);
  s.readExternal();

  s.advance(1_999);
  s.q.data = { items: structuredClone(items) };
  s.q.error = null;
  assert.match(row(s.table(), "active"), /읽는 중/);
  s.readExternal();
  assert.equal(s.requests.length, 1);
  s.advance(1);
  await setImmediate();

  const failed = s.table();
  assert.match(row(failed, "active"), /확인 못 함/);
  assert.match(groupBadge(failed, "결제"), /확인 못 함/);
  assert.doesNotMatch(failed, /읽는 중/);
  assert.equal(s.requests[0]!.signal.aborted, true);
  assert.equal(s.requests.length, 2);
  assert.deepEqual(s.timeouts, [15_000, 15_000]);
});

test("501d 하위 목록 새로고침이 계속돼도 앞 이슈 조회를 시작하고 15초에 끝낸다", async () => {
  const items = [child("active", "in_progress", ["outside"])];
  const s = screen(undefined);
  s.page();
  s.readExternal();
  assert.equal(s.requests.length, 0);

  s.q.refreshing = true;
  for (let elapsed = 0; elapsed < 15_000; elapsed += 5_000) {
    s.q.data = { items: structuredClone(items) };
    const reading = s.table();
    s.readExternal();
    assert.match(row(reading, "active"), /읽는 중/);
    assert.doesNotMatch(reading, /확인 못 함|확인하지 못했어요/);
    assert.deepEqual(s.requests.map(({ path }) => path), ["/api/work/outside"]);
    s.advance(5_000);
  }
  await setImmediate();

  const failed = s.table();
  assert.match(row(failed, "active"), /확인 못 함/);
  assert.match(groupBadge(failed, "결제"), /확인 못 함/);
  assert.doesNotMatch(failed, /읽는 중/);
  assert.equal(s.requests[0]!.signal.aborted, true);
  assert.deepEqual(s.requests.map(({ path }) => path), ["/api/work/outside", "/api/work/outside"]);
  assert.deepEqual(s.timeouts, [15_000, 15_000]);
});

test("501d 진행 다시 읽기는 응답을 기다리는 중에도 새 앞 이슈 조회를 바로 시작한다", async () => {
  const s = screen([child("active", "in_progress", ["outside"])]);
  s.table();
  s.readExternal();
  s.advance(14_000);

  s.reloadProgress();
  assert.equal(s.q.refreshing, true);
  s.table();
  s.readExternal();
  assert.deepEqual(s.requests.map(({ path }) => path), ["/api/work/outside", "/api/work/outside"]);
  assert.equal(s.requests[0]!.signal.aborted, true);
  s.advance(1_000);
  assert.equal(s.requests[1]!.signal.aborted, false);
  assert.match(row(s.table(), "active"), /읽는 중/);

  s.requests[1]!.resolve(child("outside", "done", []));
  await setImmediate();
  assert.match(row(s.table(), "active"), /진행 중/);
  assert.match(groupBadge(s.table(), "결제"), /진행 중/);
  assert.deepEqual(s.timeouts, [15_000, 15_000]);
});
