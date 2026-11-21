// ORB-208 화면 — 권한 없는 사람의 버튼 끄기·이유, 한국어 안내, Enter 전송, 게이트 다시 읽는 중 표시. React 없이 ui/src 의 순수 함수와 소스 글자를 본다.
// 다시 나면 빨개지는 것: 결정 권한 없는 사람에게 push·권한 넓히기 '적용'이 켜지는 것, 영어 "Failed to fetch", 조합 중 Enter 로 보내지는 것.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as api from "../../ui/src/lib/api.ts";
import * as brains from "../../ui/src/lib/brains.ts";
import * as clarify from "../../ui/src/lib/clarify.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as setup from "../../ui/src/lib/setup.ts";

const uiDir = fileURLToPath(new URL("../../ui/src/", import.meta.url));
const ui = (p: string) => readFileSync(join(uiDir, p), "utf8").replaceAll("\r\n", "\n");

// ── 1·3 결정 권한(서버 canApprove 와 같은 뜻) ──

const members = [
  { personId: "po", role: "owner" },
  { personId: "pa", role: "approver" },
  { personId: "pv", role: "viewer" },
];

test("ORB-208-role canDecideProject - 전체 owner·프로젝트 owner·구성원 approver 만 true", () => {
  assert.equal(decision.canDecideProject({ id: "o", role: "owner" }, undefined), true, "전체 owner 는 구성원 목록 없이도");
  assert.equal(decision.canDecideProject({ id: "po", role: "approver" }, members), true, "프로젝트 owner");
  assert.equal(decision.canDecideProject({ id: "pa", role: "approver" }, members), true, "구성원 approver");
  assert.equal(decision.canDecideProject({ id: "pa", role: "viewer" }, members), true, "전체 viewer 여도 그 프로젝트 approver 면(서버와 같다)");
  assert.equal(decision.canDecideProject({ id: "out", role: "approver" }, members), false, "구성원 아닌 approver");
  assert.equal(decision.canDecideProject({ id: "pv", role: "viewer" }, members), false, "viewer");
  assert.equal(decision.canDecideProject({ id: "pv", role: "approver" }, members), false, "프로젝트 viewer 구성원");
  assert.equal(decision.canDecideProject(null, members), false, "세션 없음");
  assert.equal(decision.canDecideProject({ id: "pa", role: "approver" }, undefined), null, "구성원 목록을 못 읽었으면 모름(켜지 않음)");
});

test("ORB-208-role PushBox - 결정 권한이 없거나 모르면 '원격으로 push'를 끄고 이유를 보인다(서버 검사는 그대로)", () => {
  const s = ui("components/merge-gate.tsx");
  const box = s.slice(s.indexOf("function PushBox"));
  assert.match(box, /const decide = canDecideProject\(session\?\.person \?\? null, members\.data\?\.members\);/);
  assert.match(box, /disabled=\{loading \|\| pushing \|\| decide !== true\}/);
  assert.match(box, /disabled=\{loading \|\| pushing \|\| !canPush\(p\) \|\| decide !== true\}/);
  assert.match(box, /\{NO_DECIDE_PUSH\}/);
  assert.equal(decision.NO_DECIDE_PUSH, "결정 권한이 있는 사람만 올릴 수 있어요");
});

// ── 2 권한 넓히기 적용 ──

test("ORB-208-role applyRoleBlock - 권한 넓히기는 전체 owner 만, 다른 종류는 그대로", () => {
  assert.equal(decision.applyRoleBlock("brain-permission", "owner"), null);
  for (const role of ["approver", "viewer", null, undefined]) assert.equal(decision.applyRoleBlock("brain-permission", role), "전체 owner 만 적용할 수 있어요", String(role));
  for (const kind of ["delegate-start", "deploy", "unattended-local"]) assert.equal(decision.applyRoleBlock(kind, "approver"), null, kind);
  const s = ui("pages/approvals.tsx");
  assert.match(s, /const roleBlock = applyRoleBlock\(a\.kind, session\?\.person\.role\);/);
  assert.match(s, /disabled=\{viewer \|\| a\.canApply !== true \|\| roleBlock !== null\}/);
  assert.match(s, /roleBlock !== null \? roleBlock/); assert.match(s, /applyWhy && applyTarget !== null && <Why why=\{applyWhy\}/);
});

// ── 3 viewer 의 일감 대화 ──

test("ORB-208-role viewer 의 이슈 대화 - 입력이 숨는 자리에 안내(대화가 있을 때도 없을 때도)", () => {
  const s = ui("components/work-chat.tsx");
  assert.equal(clarify.VIEWER_CHAT_NOTE, "결정 권한이 있는 사람만 대화하고 위임할 수 있어요 - 지난 대화는 읽을 수 있어요");
  assert.match(s, /\{!can && <p className="text-sm text-muted-foreground">\{VIEWER_CHAT_NOTE\}<\/p>\}/);
  assert.match(s, /\) : \(\s*<p className="text-sm text-muted-foreground">\{VIEWER_CHAT_NOTE\}<\/p>\s*\)\}/);
});

// ── 4 네트워크 오류 글 ──

test("ORB-208-net fetch 의 TypeError(응답 없음)는 한국어 글로, 다른 오류는 그대로", () => {
  const net = api.networkErrorOf(new TypeError("Failed to fetch"));
  assert.ok(net instanceof Error);
  assert.equal((net as Error).message, "Orbit 에 연결하지 못했어요 - 다시 연결되면 한 번 더 해 주세요");
  const http = new api.ApiError(409, { message: "이미 답이 접수됐다", code: "CONFLICT" });
  assert.equal(api.networkErrorOf(http), http, "HTTP 오류 글을 바꿨다");
  const abort = new Error("aborted");
  assert.equal(api.networkErrorOf(abort), abort);
});

test("ORB-208-net api() - fetch 가 던지면 한국어 글, HTTP 오류 응답의 서버 글은 그대로", async () => {
  const real = globalThis.fetch;
  try {
    globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as typeof fetch;
    await assert.rejects(api.get("/api/x"), { message: api.NETWORK_ERROR_TEXT });
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: { message: "없어요", code: "NOT_FOUND" } }), { status: 404 })) as typeof fetch;
    await assert.rejects(api.get("/api/x"), (e: unknown) => e instanceof api.ApiError && e.message === "없어요" && e.status === 404);
  } finally {
    globalThis.fetch = real;
  }
});

// ── 5 첫 세팅 예산 칸 ──

test("ORB-208-budget 예산 칸 안내 - 값이 있는데 정수 모양이 아닐 때만, 비어 있으면 안 보인다", () => {
  for (const bad of ["-1", "1.5", "abc", "1e3", "1234567890"]) assert.equal(setup.budgetLimitInvalid(bad), true, bad);
  for (const ok of ["", "  ", "0", "30", " 7 "]) assert.equal(setup.budgetLimitInvalid(ok), false, JSON.stringify(ok));
  assert.equal(setup.BUDGET_LIMIT_HINT, "0 이상의 정수를 적어 주세요");
  // ORB-363: 안내는 예산 칸(Field) 바로 아래 오류 줄 — 같은 조건(값이 있는데 정수 모양이 아닐 때만)
  assert.match(ui("components/first-setup.tsx"), /error=\{budgetLimitInvalid\(limit\) \? BUDGET_LIMIT_HINT : null\}/);
});

// ── 6 지원 끝난 두뇌 ──

test("ORB-208-brain 지원 끝난 모델은 못 찾음과 구분한다 - 목록에 unsupported 로 온 이름만", () => {
  const list = { brains: [{ name: "old", kind: "hermes", unsupported: true }, { name: "ok", kind: "claude-code" }] };
  assert.equal(brains.brainUnsupported(list, "old"), true);
  assert.equal(brains.brainUnsupported(list, "gone"), false, "목록에 없는 이름(못 찾음)");
  assert.equal(brains.brainUnsupported(list, "ok"), false);
  assert.equal(brains.brainUnsupported(undefined, "old"), false, "목록을 못 읽음");
  assert.equal(brains.UNSUPPORTED_BRAIN, "더 지원하지 않는 종류의 모델이에요 - 모델을 다시 골라 주세요");
  assert.match(ui("pages/org.tsx"), /brainNotSupported\(brainList\.data, a\.brain, q\.data\.brainRetired\) \? UNSUPPORTED_BRAIN : RE_PICK_BRAIN/);
});

test("ORB-208-brain 서버가 알린 옛 내장 이름(brainRetired)도 지원 끝남으로 - 목록에 줄이 없어도", () => {
  const list = { brains: [{ name: "ok", kind: "claude-code" }] };
  assert.equal(brains.brainNotSupported(list, "old-builtin", true), true);
  assert.equal(brains.brainNotSupported(list, "old-builtin", false), false, "그냥 없는 이름");
  assert.equal(brains.brainNotSupported(list, "old-builtin", undefined), false, "옛 응답(값 없음)");
  assert.equal(brains.brainNotSupported(list, "old-builtin", "true"), false, "모양이 아닌 값");
  assert.equal(brains.brainNotSupported({ brains: [{ name: "old", kind: "x", unsupported: true }] }, "old", false), true, "목록의 unsupported 는 그대로");
});

// ── 7 Enter 전송 ──

test("ORB-208-enter enterAction - Enter 보내기 · Shift+Enter 줄바꿈 · 조합 중 안 보냄 · 꺼져 있으면 아무 일도 안 함", () => {
  const k = (o: Partial<clarify.EnterKey>): clarify.EnterKey => ({ key: "Enter", shiftKey: false, ...o });
  assert.equal(clarify.enterAction(k({}), true), "send");
  assert.equal(clarify.enterAction(k({ shiftKey: true }), true), "pass", "Shift+Enter 는 줄바꿈");
  assert.equal(clarify.enterAction(k({ isComposing: true }), true), "pass", "한글 조합 중에 보냈다");
  assert.equal(clarify.enterAction(k({ keyCode: 229 }), true), "pass", "keyCode 229(조합) 에 보냈다");
  assert.equal(clarify.enterAction(k({}), false), "block", "보내기가 꺼졌는데 보냈다(또는 줄을 바꿨다)");
  assert.equal(clarify.enterAction(k({ repeat: true }), true), "block", "길게 눌러 반복된 Enter 로 또 보냈다");
  assert.equal(clarify.enterAction(k({ key: "a" }), true), "pass");
  for (const f of ["components/clarify-chat.tsx", "components/work-chat.tsx"]) {
    const s = ui(f);
    assert.match(s, /enterAction\(\{ key: e\.key, shiftKey: e\.shiftKey, isComposing: e\.nativeEvent\.isComposing, keyCode: e\.keyCode, repeat: e\.repeat \}/, f);
    assert.match(s, /\{ENTER_HINT\}/, f);
  }
  // ORB-320 8: 막힌 대화(stuck)에서도 Enter 로 보내지 않는다
  assert.match(ui("components/clarify-chat.tsx"), /!waiting && !stuck && text\.trim\(\) !== ""\);/, "기다리는 중·빈 글·막힌 대화에도 Enter 로 보낸다");
  assert.equal(clarify.ENTER_HINT, "Enter 로 보내고 Shift+Enter 로 줄을 바꿔요");
});

// ── 8 게이트 다시 읽는 중 ──

test("ORB-208-refresh useApi 는 refreshing 을 더하고, 머지 게이트 머리에 '다시 확인 중…' - merge 버튼 조건은 그대로", () => {
  const hook = ui("hooks/use-api.ts");
  assert.match(hook, /refreshing: boolean/);
  assert.match(hook, /const refreshing = path !== null && data !== undefined && inflight\.path === path && inflight\.settled < inflight\.started;/);
  const s = ui("components/merge-gate.tsx");
  assert.match(s, /\{gate\.refreshing && \(/);
  assert.match(s, /다시 확인 중…/);
  assert.match(s, /disabled=\{!mergeReady\}/, "merge 단추가 판정에 연동되지 않았다");
  assert.match(s, /const mergeReady = !mergeInProgress && canSubmitMerge\(g, gate\.refreshing, settling\)/);
});

/** 진짜 useApi 를 작은 React 대역으로 돌린다(use-api.test.ts 와 같은 방식) — 요청 완료 순서는 시험이 정한다. */
function apiHarness() {
  const slots: unknown[] = [];
  const effects: { deps: unknown[]; cleanup?: (() => void) | undefined }[] = [];
  const pending: (() => void)[] = [];
  const requests: { resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
  let slot = 0;
  let effect = 0;
  let tick = 0;
  class ApiError extends Error { status = 500; }
  const react = {
    useState(initial: unknown) { const i = slot++; if (!(i in slots)) slots[i] = initial; return [slots[i], (v: unknown) => { slots[i] = typeof v === "function" ? (v as (x: unknown) => unknown)(slots[i]) : v; }]; },
    useRef(initial: unknown) { const i = slot++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i]; },
    useCallback(fn: unknown) { return fn; },
    useEffect(fn: () => (() => void) | undefined, deps: unknown[]) {
      const i = effect++;
      const prev = effects[i];
      if (!prev || deps.some((v, n) => !Object.is(v, prev.deps[n]))) pending.push(() => { prev?.cleanup?.(); effects[i] = { deps, cleanup: fn() }; });
    },
  };
  const module = { exports: {} as Record<string, unknown> };
  runInNewContext(transformSync(ui("hooks/use-api.ts"), { loader: "ts", format: "cjs" }).code, {
    module, exports: module.exports, Error, setInterval() {},
    require(name: string) {
      if (name === "react") return react;
      if (name === "@/lib/api") return { ApiError, get: () => new Promise((resolve, reject) => requests.push({ resolve, reject })) };
      if (name === "@/lib/store") return { changeStore: {}, sessionChangeStore: { get: () => null }, useStore: () => tick };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const useApi = module.exports.useApi as (p: string | null) => { data: unknown; loading: boolean; refreshing: boolean };
  return {
    requests,
    render(path: string | null = "/gate", nextTick = tick) {
      slot = 0; effect = 0; tick = nextTick;
      const r = useApi(path);
      for (const f of pending.splice(0)) f();
      return r;
    },
  };
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("ORB-208-refresh useApi.refreshing - 처음 읽기는 loading(refreshing 아님), 데이터를 둔 채 다시 읽는 동안만 true, 끝나면 false", async () => {
  const h = apiHarness();
  const first = h.render();
  assert.equal(first.loading, true);
  assert.equal(first.refreshing, false);
  h.requests[0]!.resolve("판정 1"); await settle();
  assert.equal(h.render().refreshing, false);
  h.render("/gate", 1); // 서버가 "바뀌었다" — 다시 읽기 시작
  const during = h.render("/gate", 1);
  assert.equal(during.data, "판정 1", "다시 읽는 동안 보던 데이터를 비웠다");
  assert.equal(during.refreshing, true);
  h.requests[1]!.resolve("판정 2"); await settle();
  const after = h.render("/gate", 1);
  assert.equal(after.data, "판정 2");
  assert.equal(after.refreshing, false);
  // 실패로 끝나도 다시 읽는 중 표시는 꺼진다.
  h.render("/gate", 2); h.render("/gate", 2);
  h.requests[2]!.reject(new Error("끊김")); await settle();
  assert.equal(h.render("/gate", 2).refreshing, false);
});
