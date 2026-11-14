// 실제 훅을 작은 React 대역으로 실행한다. 요청 완료 순서는 시험이 직접 정하고 React·DOM 의존성은 추가하지 않는다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

const source = readFileSync(new URL("../../ui/src/hooks/use-api.ts", import.meta.url), "utf8");

function harness(src = source) {
  const slots: unknown[] = [];
  const effects: { deps: unknown[]; setup: () => (() => void) | undefined; cleanup?: () => void }[] = [];
  const pending: (() => void)[] = [];
  const requests: { path: string; resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
  let slot = 0;
  let effect = 0;
  let tick = 0;
  const changed = { current: null as unknown };
  class ApiError extends Error {
    status: number;
    constructor(status: number) { super(String(status)); this.status = status; }
  }
  const react = {
    useState(initial: unknown) {
      const i = slot++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], (v: unknown) => { slots[i] = typeof v === "function" ? v(slots[i]) : v; }];
    },
    useRef(initial: unknown) {
      const i = slot++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useCallback(fn: unknown) { return fn; },
    useEffect(fn: () => (() => void) | undefined, deps: unknown[]) {
      const i = effect++;
      const prev = effects[i];
      if (!prev || deps.some((v, n) => !Object.is(v, prev.deps[n]))) {
        pending.push(() => {
          prev?.cleanup?.();
          effects[i] = { deps, setup: fn, cleanup: fn() };
        });
      }
    },
  };
  const api = { ApiError, get: (path: string) => new Promise((resolve, reject) => requests.push({ path, resolve, reject })) };
  // esbuild 의 CJS 내보내기는 module.exports 를 교체한다.
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(transformSync(src, { loader: "ts", format: "cjs" }).code, {
    module, exports: module.exports, Error, setInterval() {},
    require(name: string) {
      if (name === "react") return react;
      if (name === "@/lib/api") return api;
      if (name === "@/lib/store") return { changeStore: {}, sessionChangeStore: { get: () => changed.current }, useStore: () => tick };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const useApi = module.exports.useApi as (path: string | null) => { data: unknown; error: Error | null; loading: boolean; reload: () => void };
  return {
    requests, ApiError, changed,
    render(path: string | null = "/card", nextTick = tick) {
      slot = 0; effect = 0; tick = nextTick;
      const result = useApi(path);
      for (const fn of pending.splice(0)) fn();
      return result;
    },
    unmount() { for (const e of effects) e.cleanup?.(); },
    restartEffects() {
      for (const e of effects) e.cleanup?.();
      for (const e of effects) e.cleanup = e.setup();
    },
  };
}

const settle = async () => { await Promise.resolve(); };

test("같은 path: 뒤 요청이 대기 중이어도 앞 요청의 새 응답을 적용한다", async () => {
  const h = harness();
  h.render(); h.render("/card", 1);
  h.requests[0]!.resolve("new card"); await settle();
  assert.equal(h.render().data, "new card");
  h.requests[1]!.resolve("newer card"); await settle();
  assert.equal(h.render().data, "newer card");
});

test("같은 path: 수동 reload 뒤에도 먼저 시작한 새 응답을 적용한다", async () => {
  const h = harness();
  h.render().reload(); h.render();
  h.requests[0]!.resolve("new card"); await settle();
  assert.equal(h.render().data, "new card");
});

test("같은 path: 늦게 온 옛 응답은 먼저 적용된 새 응답을 덮지 않는다", async () => {
  const h = harness();
  h.render(); h.render("/card", 1);
  h.requests[1]!.resolve("new card"); await settle();
  h.requests[0]!.resolve("old card"); await settle();
  assert.equal(h.render().data, "new card");
});

test("오류도 순서 비교: 옛 오류는 새 데이터를 덮지 않고 옛 성공은 새 오류를 지우지 않는다", async () => {
  const h = harness();
  h.render(); h.render("/card", 1);
  h.requests[1]!.resolve("new card"); await settle();
  h.requests[0]!.reject(new Error("old error")); await settle();
  assert.equal(h.render().error, null);
  assert.equal(h.render().data, "new card");
  h.render("/card", 2); h.render("/card", 3);
  const currentError = new Error("new error");
  h.requests[3]!.reject(currentError); await settle();
  h.requests[2]!.resolve("old success"); await settle();
  assert.equal(h.render().error, currentError);
  assert.equal(h.render().data, "new card");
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
  h.render("/card", 1); h.render("/card", 2);
  const firstOther = h.render("/other");
  assert.equal(firstOther.data, undefined);
  assert.equal(firstOther.error, null);
  assert.equal(firstOther.loading, true);
  assert.equal(h.render("/other").data, undefined);
  const firstBack = h.render("/card");
  assert.equal(firstBack.data, undefined);
  assert.equal(firstBack.error, null);
  assert.equal(firstBack.loading, true);
  h.requests[1]!.resolve("old A"); h.requests[2]!.reject(new Error("old A error")); await settle();
  assert.equal(h.render().data, undefined);
  assert.equal(h.render().error, null);
  h.requests[4]!.resolve("current A"); await settle();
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

test("StrictMode 의 효과 재시작은 이전 세대를 버리고 새 세대만 적용한다", async () => {
  const h = harness();
  h.render(); h.restartEffects();
  h.requests[0]!.resolve("old mount"); await settle();
  assert.equal(h.render().data, undefined);
  h.requests[1]!.resolve("current mount"); await settle();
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
