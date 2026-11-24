// 실제 훅을 작은 React 대역으로 실행한다. 요청 완료 순서는 시험이 직접 정하고 React·DOM 의존성은 추가하지 않는다.
// ORB-369: 같은 주소의 읽기는 화면 전체에서 나눠 쓰고(요청 1개), 끝나지 않은 요청 위에 새 요청을 쌓지 않는다(진행 중 1 + 다음 1).
// 그래서 "뒤 요청이 앞 요청보다 먼저 끝나는" 순서는 이제 생기지 않는다 — 옛 시험의 그 순서는 "앞 응답 → 뒤 응답" 순서로 바꿔
// 같은 뜻(신호 뒤 요청의 응답으로 끝남 · 옛 응답이 새 응답을 덮지 않음)을 본다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

const source = readFileSync(new URL("../../ui/src/hooks/use-api.ts", import.meta.url), "utf8");

type Req = { path: string; resolve: (v: unknown) => void; reject: (e: unknown) => void };

/** 모듈 하나(같은 나눠 쓰기 상태)에 훅 여러 개를 띄울 수 있다. doc: 화면 숨김 흉내(없으면 document 없음). */
function harness(src = source, o: { doc?: boolean } = {}) {
  const requests: Req[] = [];
  let tick = 0;
  const changed = { current: null as unknown };
  const listeners: (() => void)[] = [];
  const doc = { hidden: false, addEventListener: (_: string, f: () => void) => { listeners.push(f); } };
  class ApiError extends Error {
    status: number;
    constructor(status: number) { super(String(status)); this.status = status; }
  }
  // 지금 렌더 중인 훅의 칸
  let cur: { slots: unknown[]; effects: { deps: unknown[]; setup: () => (() => void) | undefined; cleanup?: (() => void) | undefined }[]; pending: (() => void)[]; slot: number; effect: number } | null = null;
  const react = {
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
  const api = { ApiError, get: (path: string) => new Promise((resolve, reject) => requests.push({ path, resolve, reject })) };
  // esbuild 의 CJS 내보내기는 module.exports 를 교체한다.
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(transformSync(src, { loader: "ts", format: "cjs" }).code, {
    module, exports: module.exports, Error, setInterval() {}, ...(o.doc === true ? { document: doc } : {}),
    require(name: string) {
      if (name === "react") return react;
      if (name === "@/lib/api") return api;
      if (name === "@/lib/store") return { changeStore: {}, sessionChangeStore: { get: () => changed.current }, useStore: () => tick };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const useApi = module.exports.useApi as (path: string | null) => {
    data: unknown; error: Error | null; loading: boolean; refreshing: boolean; reload: () => void;
    readOrder?: number; readAt?: number; attemptAt?: number; recheck: () => void;
  };
  /** 훅 하나 — 같은 모듈(나눠 쓰기 상태)을 쓴다. */
  const mount = () => {
    const me = { slots: [] as unknown[], effects: [] as { deps: unknown[]; setup: () => (() => void) | undefined; cleanup?: (() => void) | undefined }[], pending: [] as (() => void)[], slot: 0, effect: 0 };
    return {
      render(path: string | null = "/card", nextTick = tick) {
        me.slot = 0; me.effect = 0; tick = nextTick; cur = me;
        const result = useApi(path);
        cur = null;
        for (const fn of me.pending.splice(0)) fn();
        return result;
      },
      unmount() { for (const e of me.effects) e.cleanup?.(); },
      restartEffects() {
        for (const e of me.effects) e.cleanup?.();
        for (const e of me.effects) e.cleanup = e.setup();
      },
    };
  };
  const first = mount();
  return {
    requests, ApiError, changed, doc, mount, nextReadOrder: module.exports.nextReadOrder as () => number,
    of: (path: string) => requests.filter((r) => r.path === path),
    show() { doc.hidden = false; for (const f of listeners) f(); },
    render: first.render, unmount: first.unmount, restartEffects: first.restartEffects,
  };
}

// 나눠 쓰는 요청은 한 번 더 이어서 풀리므로 이번 차례의 일이 다 끝날 때까지 기다린다.
const settle = () => new Promise<void>((r) => setImmediate(r));

test("RVE-3 공유 GET의 읽기 순서는 예약이나 완료 시점이 아닌 실제 요청 시작이에요", async () => {
  const h = harness();
  const sibling = h.mount();
  h.render(); sibling.render(); h.render("/card", 1);
  const otherRead = h.nextReadOrder();
  h.requests[0]!.resolve("ahead"); await settle();
  const first = h.render("/card", 1).readOrder!;
  assert.ok(first < otherRead);
  assert.equal(sibling.render("/card", 0).readOrder, first);
  h.requests[1]!.resolve("after"); await settle();
  assert.ok(h.render("/card", 1).readOrder! > otherRead);
});

test("activity background rechecks share one request and failure retains the last successful read time", async () => {
  const h = harness();
  const sibling = h.mount();
  const path = "/api/activity";
  h.render(path);
  sibling.render(path);
  h.requests[0]!.resolve({ runs: [] });
  await settle();
  const first = h.render(path);
  const other = sibling.render(path);
  assert.equal(typeof first.readAt, "number");
  assert.equal(first.readAt, other.readAt);
  first.recheck();
  other.recheck();
  h.render(path);
  sibling.render(path);
  assert.equal(h.requests.length, 2);
  h.requests[1]!.reject(new Error("background read failed"));
  await settle();
  assert.equal(h.render(path).readAt, first.readAt);
  assert.equal(sibling.render(path).error?.message, "background read failed");
  assert.equal(typeof h.render(path).attemptAt, "number");
});

test("같은 path: 뒤 신호가 대기 중이어도 앞 요청의 새 응답을 적용하고, 끝나면 신호 뒤 요청의 응답으로 바꾼다", async () => {
  const h = harness();
  h.render(); h.render("/card", 1);
  assert.equal(h.requests.length, 1, "끝나지 않은 요청 위에 새 요청을 쌓았다");
  h.requests[0]!.resolve("new card"); await settle();
  assert.equal(h.render().data, "new card");
  assert.equal(h.requests.length, 2, "신호 뒤 다시 읽지 않았다");
  h.requests[1]!.resolve("newer card"); await settle();
  assert.equal(h.render().data, "newer card");
});

test("같은 path: 수동 reload 뒤에도 먼저 시작한 새 응답을 적용하고, 진행 중이면 끝난 뒤 한 번 더 읽는다", async () => {
  const h = harness();
  h.render().reload(); h.render();
  assert.equal(h.requests.length, 1, "누른 reload 가 진행 중 요청 위에 쌓였다");
  h.requests[0]!.resolve("new card"); await settle();
  assert.equal(h.render().data, "new card");
  assert.equal(h.requests.length, 2, "누른 reload 를 버렸다(진행 중 요청에 그냥 끼웠다)");
  h.requests[1]!.resolve("after reload"); await settle();
  assert.equal(h.render().data, "after reload");
});

test("같은 path: 진행 중에 신호가 3번 와도 뒤 요청은 1번, 화면은 신호 뒤에 시작한 그 요청의 응답으로 끝난다(옛 응답이 덮지 않음)", async () => {
  const h = harness();
  h.render(); h.render("/card", 1); h.render("/card", 2); h.render("/card", 3);
  assert.equal(h.requests.length, 1);
  assert.equal(h.render("/card", 3).refreshing, false, "처음 읽기는 refreshing 이 아니다");
  h.requests[0]!.resolve("old card"); await settle();
  assert.equal(h.requests.length, 2, "뒤 요청이 한 번이 아니다");
  const during = h.render("/card", 3);
  assert.equal(during.data, "old card");
  assert.equal(during.refreshing, true, "뒤 요청을 기다리는 동안 다시 읽는 중이 아니다");
  h.requests[1]!.resolve("new card"); await settle();
  const after = h.render("/card", 3);
  assert.equal(after.data, "new card");
  assert.equal(after.refreshing, false);
  assert.equal(h.requests.length, 2);
});

test("오류도 순서대로: 옛 오류 뒤에 온 새 데이터가 오류를 지우고, 옛 성공 뒤에 온 새 오류가 그대로 남는다", async () => {
  const h = harness();
  h.render(); h.render("/card", 1);
  h.requests[0]!.reject(new Error("old error")); await settle();
  h.requests[1]!.resolve("new card"); await settle();
  assert.equal(h.render().error, null);
  assert.equal(h.render().data, "new card");
  h.render("/card", 2); h.render("/card", 3);
  assert.equal(h.requests.length, 3);
  const currentError = new Error("new error");
  h.requests[2]!.resolve("old success"); await settle();
  h.requests[3]!.reject(currentError); await settle();
  assert.equal(h.render().error, currentError);
  assert.equal(h.render().data, "old success");
});

test("뒤 요청이 대기 중인 오류도 적용하고 다음 성공이 오류를 지운다", async () => {
  const h = harness();
  h.render(); h.render("/card", 1);
  h.requests[0]!.reject("first error"); await settle();
  assert.equal(h.render().error?.message, "first error");
  h.requests[1]!.resolve("recovered"); await settle();
  assert.equal(h.render().error, null);
  assert.equal(h.render().data, "recovered");
});

for (const path of ["/other", null]) {
  test(`path 변경 첫 렌더(${path}): 이전 데이터·오류를 반환하지 않는다`, async () => {
    const h = harness();
    h.render(); h.requests[0]!.resolve("A card"); await settle();
    assert.equal(h.render().data, "A card");
    h.render("/card", 1);
    const error = new Error("A error");
    h.requests[1]!.reject(error); await settle();
    assert.equal(h.render().error, error);
    const first = h.render(path);
    assert.equal(first.data, undefined);
    assert.equal(first.error, null);
    assert.equal(first.loading, path !== null);
  });
}

test("path 변경은 데이터를 비우고, 같은 path 로 돌아와도 옛 세대의 성공·오류를 버린다", async () => {
  const h = harness();
  h.render(); h.requests[0]!.resolve("A"); await settle();
  h.render("/card", 1); h.render("/card", 2); // 1 은 진행 중, 2 는 그 뒤 한 번 더
  const firstOther = h.render("/other");
  assert.equal(firstOther.data, undefined);
  assert.equal(firstOther.error, null);
  assert.equal(firstOther.loading, true);
  assert.equal(h.render("/other").data, undefined);
  const firstBack = h.render("/card");
  assert.equal(firstBack.data, undefined);
  assert.equal(firstBack.error, null);
  assert.equal(firstBack.loading, true);
  // 옛 세대의 /card 성공과 떠난 /other 의 오류는 버린다
  h.of("/card")[1]!.resolve("old A"); h.of("/other")[0]!.reject(new Error("old other error")); await settle();
  assert.equal(h.render().data, undefined);
  assert.equal(h.render().error, null);
  // 돌아온 세대는 신호 2 뒤에 시작한 한 번 더(돌아온 뒤 시작)의 응답을 받는다 — 새 요청을 또 쌓지 않는다
  assert.equal(h.of("/card").length, 3);
  h.of("/card")[2]!.resolve("current A"); await settle();
  assert.equal(h.render().data, "current A");
});

test("null path 는 데이터·오류를 비우고 진행 중 응답을 버린다", async () => {
  const h = harness();
  h.render(); h.requests[0]!.resolve("A"); await settle();
  h.render("/card", 1); h.requests[1]!.reject(new Error("error")); await settle();
  h.render("/card", 2);
  const firstNull = h.render(null);
  assert.equal(firstNull.data, undefined);
  assert.equal(firstNull.error, null);
  assert.equal(firstNull.loading, false);
  h.requests[2]!.resolve("old A"); await settle();
  assert.equal(h.render(null).data, undefined);
  assert.equal(h.render(null).error, null);
  assert.equal(h.render(null).loading, false);
  assert.equal(h.requests.length, 3);
});

test("화면 종료 뒤 응답은 버린다", async () => {
  const h = harness();
  h.render(); h.unmount();
  h.requests[0]!.resolve("unmounted"); await settle();
  assert.equal(h.render().data, undefined);
});

test("StrictMode 의 효과 재시작은 이전 세대를 버리고, 새 세대는 같은 요청을 나눠 써(요청 1개) 그 응답을 적용한다", async () => {
  const h = harness();
  h.render(); h.restartEffects();
  assert.equal(h.requests.length, 1, "효과 재시작마다 같은 주소를 또 요청했다");
  h.requests[0]!.resolve("current mount"); await settle();
  assert.equal(h.render().data, "current mount");
});

test("401 은 기존처럼 화면 오류로 적용하지 않는다", async () => {
  const h = harness();
  h.render(); h.requests[0]!.reject(new h.ApiError(401)); await settle();
  assert.equal(h.render().error, null);
  assert.equal(h.render().data, undefined);
});

test("묶음 1 옛 탭: 다른 탭에서 로그인이 바뀐 띠가 뜬 동안은 다시 읽은 결과(권한이 다른 새 사람의 값·403)를 넣지 않고 마지막 값을 그대로 둔다", async () => {
  const h = harness();
  h.render(); h.requests[0]!.resolve({ canConfigure: true }); await settle();
  assert.deepEqual(h.render().data, { canConfigure: true });
  h.changed.current = { name: "결재자", samePerson: false }; // 띠가 떴다
  h.render("/card", 1); h.requests[1]!.resolve({ canConfigure: false }); await settle();
  assert.deepEqual(h.render("/card", 1).data, { canConfigure: true }, "옛 탭이 새 사람의 권한 값으로 바뀌어 폼이 사라진다");
  h.render("/card", 2); h.requests[2]!.reject(new h.ApiError(403)); await settle();
  const after = h.render("/card", 2);
  assert.equal(after.error, null, "새 쿠키의 403 이 옛 탭 화면을 오류로 덮었다");
  assert.deepEqual(after.data, { canConfigure: true });
  h.changed.current = null; // 띠가 없으면 평소처럼 바꿔 끼운다
  h.render("/card", 3); h.requests[3]!.resolve({ canConfigure: false }); await settle();
  assert.deepEqual(h.render("/card", 3).data, { canConfigure: false });
});

// ── ORB-369 나눠 쓰기 ──

test("ORB-369 같은 주소를 두 화면(사이드바·홈)이 함께 읽으면 요청 1개, 둘 다 같은 응답 - 다른 주소는 따로", async () => {
  const h = harness();
  const side = h.mount();
  h.render("/api/attention"); side.render("/api/attention"); side.render("/api/other");
  assert.equal(h.of("/api/attention").length, 1, "같은 주소를 두 번 요청했다");
  assert.equal(h.of("/api/other").length, 1);
  h.of("/api/attention")[0]!.resolve("지금 할 일"); await settle();
  assert.equal(h.render("/api/attention").data, "지금 할 일");
  // 신호가 오면 두 화면이 함께 다시 읽어도 요청 1개
  h.render("/api/attention", 1); side.render("/api/attention", 1);
  assert.equal(h.of("/api/attention").length, 2);
  h.of("/api/attention")[1]!.resolve("새 할 일"); await settle();
  assert.equal(h.render("/api/attention", 1).data, "새 할 일");
  assert.equal(side.render("/api/attention", 1).data, "새 할 일");
});

test("ORB-369 신호가 온 뒤 새로 뜬 화면은 신호 전에 시작한 요청에 끼지 않는다 - 끝난 뒤 한 번 더 읽은 응답으로 끝난다", async () => {
  const h = harness();
  h.render("/x"); h.unmount(); // 요청 0 은 아직 진행 중인데 화면은 떠났다
  const late = h.mount();
  late.render("/x", 1); // 그 사이 신호가 왔고, 새 화면이 떴다
  assert.equal(h.of("/x").length, 1);
  h.of("/x")[0]!.resolve("신호 전"); await settle();
  assert.equal(late.render("/x", 1).data, undefined, "신호 전에 시작한 요청의 응답을 받았다");
  assert.equal(h.of("/x").length, 2);
  h.of("/x")[1]!.resolve("신호 뒤"); await settle();
  assert.equal(late.render("/x", 1).data, "신호 뒤");
});

test("ORB-369 화면이 숨겨진 동안 온 신호는 모아 두었다가 다시 보일 때 한 번만 읽는다 - 처음 보이기는 숨겨져도 읽는다", async () => {
  const h = harness(source, { doc: true });
  h.doc.hidden = true;
  h.render();
  assert.equal(h.requests.length, 1, "숨겨진 탭의 처음 읽기를 미뤘다");
  h.requests[0]!.resolve("A"); await settle();
  h.render("/card", 1); h.render("/card", 2); h.render("/card", 3);
  await settle();
  assert.equal(h.requests.length, 1, "숨겨진 탭이 신호마다 다시 읽었다");
  h.show();
  assert.equal(h.requests.length, 2, "다시 보였는데 읽지 않았다(신호를 버렸다)");
  h.requests[1]!.resolve("B"); await settle();
  assert.equal(h.render("/card", 3).data, "B");
  h.show();
  assert.equal(h.requests.length, 2, "모인 신호가 없는데 또 읽었다");
});

test("ORB-369 숨겨진 동안에도 사람이 누른 다시 읽기는 기다리지 않는다", async () => {
  const h = harness(source, { doc: true });
  h.render(); h.requests[0]!.resolve("A"); await settle();
  h.doc.hidden = true;
  h.render().reload(); h.render();
  assert.equal(h.requests.length, 2);
});
