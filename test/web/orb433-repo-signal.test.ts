// #433 저장소 화면의 카드 · 판정 · 출처는 그 프로젝트에 닿을 수 있는 알림 묶음에만 다시 읽는다.
// 다른 프로젝트의 실행 알림마다 판정을 다시 읽으면(MD3: 한 번에 12~32초) 그동안 merge 버튼이 꺼진다.
// 지키는 것: 닿는 알림(이 프로젝트 · 프로젝트 번호 없음 · 못 읽은 알림 · 묶음 없는 다시 읽기)은 빠짐없이 읽는다 - 놓치면 낡은 판정이 남는다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

const read = (rel: string) => readFileSync(new URL(`../../ui/src/${rel}`, import.meta.url), "utf8");

type Scope = { note: (batch: unknown, at: number) => void; tick: (projectId: string, total: number) => number };
type Store = { bumpChange: (batch?: unknown) => void; createChangeScope: () => Scope } & Record<string, unknown>;
/** 진짜 lib/store.ts 를 React 없이(orb314 와 같은 방법). 부를 때마다 새 저장소. */
function loadStore(): Store {
  const module = { exports: {} as Record<string, unknown> };
  const deps: Record<string, unknown> = { react: { useSyncExternalStore: (_s: unknown, get: () => unknown) => get() } };
  runInNewContext(transformSync(read("lib/store.ts"), { loader: "ts", format: "cjs" }).code, { module, exports: module.exports, setTimeout, clearTimeout, require: (n: string) => deps[n] ?? {} });
  return module.exports as Store;
}

// ── 실제 use-api.ts 를 실제 store.ts 와 작은 React 대역으로 돌린다(요청은 시험이 푼다) ──
function hookHarness() {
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
const settle = () => new Promise<void>((r) => setImmediate(r));

const P = "prj-viewed", A = "prj-other";
const GATE = `/api/projects/${P}/repos/root/merge-gate?head=h&base=b`;
const CARD = `/api/projects/${P}/repos/root/card`;
const ATTENTION = "/api/attention";

async function world() {
  const h = hookHarness();
  const views = [h.mount(GATE, P), h.mount(CARD, P), h.mount(ATTENTION)];
  const draw = () => views.map((v) => v());
  draw();
  for (const r of h.requests) r.resolve({});
  await settle();
  draw();
  /** 묶음 하나를 보내고 다시 그린 뒤, 새로 나간 요청을 풀고 기다린다. 이번에 나간 주소들을 돌려준다. */
  const signal = async (batch?: unknown) => {
    const before = h.requests.length;
    h.bump(batch);
    const shown = draw();
    const sent = h.requests.slice(before).map((r) => r.path);
    for (const r of h.requests.slice(before)) r.resolve({});
    await settle();
    draw();
    return { sent, gateRefreshing: shown[0]!.refreshing, cardRefreshing: shown[1]!.refreshing };
  };
  return { h, signal };
}

test("#433 다른 프로젝트의 실행 알림은 이 저장소의 판정 · 카드를 다시 읽지 않고 merge 버튼도 끄지 않는다 - 전체 읽기(attention)는 그대로 읽는다", async () => {
  const { h, signal } = await world();
  for (let i = 0; i < 30; i++) {
    const r = await signal([{ topic: "run", projectId: A }, { topic: "work", projectId: A }, { topic: "activity", projectId: A }, { topic: "budget", projectId: A }]);
    assert.deepEqual(r.sent, [ATTENTION], `${i + 1}번째 다른 프로젝트 알림에 저장소 읽기가 나갔어요`);
    assert.equal(r.gateRefreshing || r.cardRefreshing, false, "다른 프로젝트 알림 동안 merge 버튼이 꺼졌어요");
  }
  assert.equal(h.of(GATE), 1);
  assert.equal(h.of(CARD), 1);
  assert.equal(h.of(ATTENTION), 31);
});

test("#433 닿는 알림은 빠짐없이 다시 읽는다 - 이 프로젝트 · 프로젝트 번호 없음 · 못 읽은 알림 · 모르는 모양 · 묶음 없는 다시 읽기", async () => {
  const { signal } = await world();
  const cases: [string, unknown][] = [
    ["이 프로젝트의 검사 기록", [{ topic: "receipt", projectId: P }]],
    ["다른 프로젝트와 섞인 이 프로젝트 카드", [{ topic: "run", projectId: A }, { topic: "card", projectId: P }]],
    ["프로젝트 번호 없는 검사 기록(web 검사)", [{ topic: "receipt", projectId: null }]],
    ["프로젝트 번호 없는 카드 발급", [{ topic: "run", projectId: A }, { topic: "card", projectId: null }]],
    ["빈 문자열 프로젝트 번호", [{ topic: "review", projectId: "" }]],
    ["못 읽은 알림이 섞인 묶음(main.tsx 가 null 로 넘김)", null],
    ["모르는 모양의 알림", [{ topic: 3, projectId: A }]],
    ["주제 없는 알림", [{ projectId: A }]],
    ["사람이 누른 새로 읽기 · 화면 동작 뒤(인자 없음)", undefined],
    ["버튼 처리기가 넘긴 엉뚱한 값", { type: "click" }],
  ];
  for (const [what, batch] of cases) {
    const r = await signal(batch);
    assert.ok(r.sent.includes(GATE), `${what}: 판정을 다시 읽지 않았어요`);
    assert.ok(r.sent.includes(CARD), `${what}: 카드를 다시 읽지 않았어요`);
  }
});

test("#433 프로젝트 신호는 전체 변경 번호와 같은 눈금이고 줄지 않는다(나눠 쓰는 읽기가 순서를 비교한다)", () => {
  const scope = loadStore().createChangeScope();
  let total = 0;
  const seen: number[] = [];
  const batches: unknown[] = [[{ topic: "run", projectId: A }], undefined, [{ topic: "card", projectId: P }], [{ topic: "activity", projectId: P }, { topic: "run", projectId: A }], null, [{ topic: "run", projectId: A }]];
  for (const b of batches) {
    total++; scope.note(b, total);
    const t = scope.tick(P, total);
    assert.ok(t <= total, "전체 번호보다 커졌어요");
    if (seen.length > 0) assert.ok(t >= seen.at(-1)!, "신호 값이 줄었어요");
    seen.push(t);
  }
  // 값 = P 에 닿은(또는 모르는) 마지막 묶음의 전체 번호: 2(모름) · 3(P 카드) · 5(못 읽음)
  assert.deepEqual(seen, [0, 2, 3, 3, 5, 5]);
  assert.equal(scope.tick(A, total), 6, "프로젝트 A 는 자기 알림 묶음의 전체 번호여야 해요");
  // 적지 않고 오른 전체 번호(묶음 기록을 거치지 않은 신호)는 모름 - 모든 프로젝트가 다시 읽는다
  assert.equal(scope.tick(P, total + 1), total + 1, "적지 않은 신호를 건너뛰었어요");
  scope.note([{ topic: "run", projectId: A }], total + 2);
  assert.equal(scope.tick(P, total + 2), total + 1, "적지 않은 신호가 다음 묶음 뒤에 잊혔어요");
});

test("#433 같은 주소를 전체 신호로 읽는 화면(일감의 출처)과 나눠 써도, 이 프로젝트 알림 뒤에 시작한 응답을 받는다", async () => {
  const h = hookHarness();
  const PROV = `/api/projects/${P}/repos/root/provenance`;
  const views = [h.mount(PROV, P), h.mount(PROV)]; // 저장소 화면(프로젝트 번호) · 일감 화면(전체 신호)
  const draw = () => views.map((v) => v());
  let done = 0;
  const finish = async (value: unknown) => {
    while (done < h.requests.length) { h.requests[done++]!.resolve(value); await settle(); draw(); }
  };
  draw();
  await finish({ v: "처음" });
  for (let i = 0; i < 3; i++) { h.bump([{ topic: "run", projectId: A }]); draw(); await finish({ v: `다른 ${i}` }); }
  // 다른 프로젝트 알림으로 일감 화면의 읽기가 나가 있는 동안 이 프로젝트의 검사 기록이 생긴다
  h.bump([{ topic: "run", projectId: A }]);
  draw();
  const old = done;
  assert.equal(h.requests.length, old + 1, "전체 신호 쪽 읽기가 나가지 않았어요");
  h.bump([{ topic: "receipt", projectId: P }]);
  draw();
  h.requests[done++]!.resolve({ v: "검사 기록 전" });
  await settle();
  draw();
  await finish({ v: "검사 기록 뒤" });
  const [repoView, workView] = draw() as { data?: { v: string } }[];
  assert.equal(workView!.data?.v, "검사 기록 뒤");
  assert.equal(repoView!.data?.v, "검사 기록 뒤", "이 프로젝트 알림 전에 시작한 응답을 새것으로 받았어요(낡은 출처)");
});

test("#433 main.tsx 는 묶음의 알림(주제 · 프로젝트 번호)을 그대로 넘기고, 못 읽은 알림이 하나라도 있으면 모름(null)으로 넘긴다", () => {
  const main = read("main.tsx");
  const connect = main.slice(main.indexOf("function connect()"), main.indexOf("/** 다른 탭에서 로그인이 바뀐 옛 탭"));
  const events = new Map<string, (event: { data: string }) => void>();
  const timers = new Map<number, { at: number; cb: () => void }>();
  let now = 0, timerId = 0;
  const global: unknown[] = [];
  const activity: number[] = [];
  runInNewContext(transformSync(connect, { loader: "ts" }).code + "\nconnect()", {
    es: null,
    EventSource: class { addEventListener(name: string, fn: (event: { data: string }) => void) { events.set(name, fn); } },
    bumpActivity: () => activity.push(now),
    bumpChange: (batch?: unknown) => global.push(batch === undefined ? "인자 없음" : JSON.parse(JSON.stringify(batch))),
    runChangeStore: { set() {} },
    nextReadOrder: () => 0,
    liveStore: { set() {} },
    setTimeout(cb: () => void, ms: number) { timers.set(++timerId, { at: now + ms, cb }); return timerId; },
    clearTimeout(id: number) { timers.delete(id); },
  });
  const send = (data: string) => events.get("change")!({ data });
  const flush = () => { now += 250; for (const [id, t] of timers) if (t.at <= now) { timers.delete(id); t.cb(); } };
  send(JSON.stringify({ topic: "run", id: "r1", projectId: A }));
  send(JSON.stringify({ topic: "activity", id: "r1", projectId: A }));
  send(JSON.stringify({ topic: "receipt", id: null, projectId: null }));
  flush();
  assert.deepEqual(global.at(-1), [{ topic: "run", projectId: A }, { topic: "activity", projectId: A }, { topic: "receipt", projectId: null }]);
  send(JSON.stringify({ topic: "card", id: "c", projectId: P }));
  send("{깨진");
  flush();
  assert.equal(global.at(-1), null, "못 읽은 알림이 섞였는데 묶음을 알고 있다고 넘겼어요");
  send(JSON.stringify({ topic: "work", projectId: "" }));
  flush();
  assert.deepEqual(global.at(-1), [{ topic: "work", projectId: null }], "빈 프로젝트 번호는 모름(null)이에요");
  send(JSON.stringify({ topic: "activity", projectId: A }));
  flush();
  assert.equal(global.length, 3, "activity 만 온 묶음이 전체 다시 읽기를 불렀어요");
  assert.deepEqual(activity, [1000]);
  send(JSON.stringify({ topic: "run", projectId: A }));
  flush();
  assert.deepEqual(global.at(-1), [{ topic: "run", projectId: A }], "앞 묶음의 알림이 다음 묶음에 남았어요");
});

test("#433 저장소 화면은 카드 · 판정 · 출처 세 읽기에 그 프로젝트 번호를 넘기고, store 는 묶음을 적은 뒤 번호를 올린다", () => {
  const repo = read("pages/repo.tsx");
  assert.match(repo, /useApi<CardState>\(cardPath, id\)/);
  assert.match(repo, /useApi<MergeGate>\([^;]*, id\);/);
  assert.match(repo, /useApi<Provenance>\([^;]*, id\);/);
  const store = read("lib/store.ts");
  assert.match(store, /export const bumpChange = \(batch\?: unknown\) => \{\s*const at = changeStore\.get\(\) \+ 1;\s*changeScope\.note\(batch, at\);\s*changeStore\.set\(at\);\s*\};/);
  assert.match(store, /get: \(\) => changeScope\.tick\(projectId, changeStore\.get\(\)\), subscribe: changeStore\.subscribe/);
  const api = read("hooks/use-api.ts");
  assert.match(api, /const signal = projectId !== undefined \? projectChange\(projectId\) : path === "\/api\/activity" \? activityChange : changeStore;/);
});
