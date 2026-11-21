// ORB-196 첫 세팅 화면 — 진짜 소스(first-setup.tsx·work.tsx·home.tsx)를 esbuild 로 바꿔 vm 에서 그리고, 그린 트리와 보낸 요청을 읽는다(React 없음).
// 막혀야 하는 것: 그리기만 했는데 예산·두뇌 요청이 나가는 것(사람이 누르기 전 정책 생성), owner 가 아닌 사람에게 바꾸기 버튼, 예산 미설정 막힘에 이유·"지금 정하기"가 없는 것.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as brains from "../../ui/src/lib/brains.ts";
import * as setup from "../../ui/src/lib/setup.ts";
import * as plainLib from "../../ui/src/lib/plain.ts";

const uiDir = fileURLToPath(new URL("../../ui/src/", import.meta.url));
const ui = (p: string) => readFileSync(join(uiDir, p), "utf8").replaceAll("\r\n", "\n");

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
// fieldAria 만 함수로 — 첫 세팅 예산 칸이 Field 가 됐다(ORB-363)
const loose = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : k === "fieldAria" ? (id: string) => ({ id }) : String(k)) });

/** 훅을 흉내 내는 작은 React — 상태는 렌더 순서로, useEffect 는 첫 렌더에서 한 번만 돈다. */
function loadUi(file: string, extra: string, mocks: Record<string, unknown>) {
  const module = { exports: {} as Record<string, any> };
  const state: unknown[] = [];
  let index = 0;
  let effects = 0;
  let firstRender = true;
  const react = {
    useState: (init: unknown) => {
      const i = index++;
      if (!(i in state)) state[i] = typeof init === "function" ? (init as () => unknown)() : init;
      return [state[i], (v: unknown) => { state[i] = typeof v === "function" ? (v as (x: unknown) => unknown)(state[i]) : v; }];
    },
    useEffect(f: () => void) { if (firstRender) { effects++; f(); } },
    useLayoutEffect() {}, useRef: (v: unknown) => ({ current: v }), useId: () => "id", useCallback: (f: unknown) => f, useMemo: (f: () => unknown) => f(),
  };
  const code = transformSync(ui(file) + extra, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code;
  runInNewContext(code, {
    module, exports: module.exports, Error, Promise, Fragment: "Fragment",
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "react") return react;
      if (name === "@/lib/plain") return plainLib; // 순수 함수라 진짜를 쓴다(ORB-260)
      if (name === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (name in mocks) return mocks[name];
      return loose;
    },
  });
  return { exports: module.exports, rewind: () => { index = 0; }, done: () => { firstRender = false; }, effects: () => effects };
}

const isNode = (n: unknown): n is Node => typeof n === "object" && n !== null && !Array.isArray(n) && "children" in n;
function nodes(n: unknown, out: Node[] = []): Node[] {
  if (Array.isArray(n)) n.forEach((x) => nodes(x, out));
  else if (isNode(n)) {
    if (typeof n.type === "function") nodes((n.type as (p: unknown) => unknown)({ ...n.props, children: n.children }), out);
    else { out.push(n); n.children.forEach((c) => nodes(c, out)); }
  }
  return out;
}
function text(n: unknown): string {
  if (n === null || n === undefined || typeof n === "boolean") return "";
  if (Array.isArray(n)) return n.map(text).join("");
  if (isNode(n)) return typeof n.type === "function" ? text((n.type as (p: unknown) => unknown)({ ...n.props, children: n.children })) : n.children.map(text).join("");
  return String(n);
}
const plain = (v: unknown) => JSON.parse(JSON.stringify(v));
const tick = () => new Promise((r) => setImmediate(r));

/** brainsError: 화면의 두뇌 목록 읽기 오류. fresh: "이걸로 연결"을 누른 순간 다시 읽는 GET /api/brains 응답("fail" 이면 실패). */
type Opts = { role?: "owner" | "approver" | "viewer"; brains?: unknown; budget?: unknown; projects?: unknown[]; detect?: unknown; brainsError?: boolean; fresh?: unknown; brainConflict?: boolean };

function setupView(o: Opts = {}) {
  const gets: string[] = [];
  const posts: { path: string; body: any }[] = [];
  const created: unknown[][] = [];
  const reloads: string[] = [];
  const data: Record<string, unknown> = {
    "/api/brains": o.brains ?? { brains: [] },
    "/api/budget": o.budget ?? { unset: { global: true, projects: [] }, policies: [] },
  };
  const mod = loadUi("components/first-setup.tsx", "", {
    "@/lib/brains": brains,
    "@/lib/setup": setup,
    "@/hooks/use-api": { useApi: (p: string | null) => (p === "/api/brains" && o.brainsError ? { data: undefined, error: new Error("읽기 실패"), reload() { reloads.push(p); } } : { data: p === null ? undefined : data[p], error: null, reload() { if (p !== null) reloads.push(p); } }) },
    "@/hooks/use-directory": { useDir: () => ({ ready: true, projects: o.projects ?? [], agents: [] }) },
    "@/lib/api": {
      enc: encodeURIComponent,
      get: async (p: string) => {
        gets.push(p);
        if (p !== "/api/brains") return o.detect ?? { brains: [] };
        if (o.fresh === "fail") throw new Error("다시 읽기 실패");
        return o.fresh ?? data["/api/brains"];
      },
      post: async (p: string, b: unknown) => {
        posts.push({ path: p, body: plain(b ?? null) });
        if (p === "/api/brains" && o.brainConflict) throw Object.assign(new Error("이미 같은 이름의 모델이 있어요"), { status: 409, code: "CONFLICT" });
        if (p === "/api/brains") return { name: (b as { name: string }).name };
        if (p.endsWith("/probe")) return { status: "pass", checks: [], version: null, at: "" };
        return {};
      },
    },
    "@/lib/store": { useStore: () => ({ person: { role: o.role ?? "owner" } }), sessionStore: {}, bumpChange() {}, openCreate: (...a: unknown[]) => created.push(a) },
  });
  const models = { data: o.brainsError ? undefined : data["/api/brains"], error: o.brainsError ? new Error("읽기 실패") : null, reload() { reloads.push("/api/brains"); } };
  const render = () => { mod.rewind(); const t = mod.exports.FirstSetup({ brains: models }) as Node; mod.done(); return t; };
  return { render, gets, posts, created, reloads, effects: mod.effects };
}

const byText = (t: Node, type: string, want: RegExp) => nodes(t).filter((n) => n.type === type && want.test(text(n)));


const existing = (name = "old", kind = "claude-code") => ({ name, kind, label: name, model: null, permission: "read-only", timeoutSec: 900 });
const ready = { brains: [{ kind: "claude-code", found: true, login: { status: "logged-in", authMethod: "cli" } }] };
const connectButtons = (t: Node) => byText(t, "ActionButton", /^이걸로 연결$/);
test("기존 같은 종류는 새 연결 대신 기존 이름 확인", async () => { const v = setupView({ brains: { brains: [existing()] }, detect: ready }); v.render(); await tick(); const t = v.render(); assert.equal(connectButtons(t).length, 0); assert.ok(byText(t, "ActionButton", /연결 확인/).length); assert.match(text(t), /old/); assert.equal(v.posts.length, 0); });
test("같은 종류 여러 개를 임의로 덮지 않음", async () => { const v = setupView({ brains: { brains: [existing("one"), existing("two")] }, detect: ready }); v.render(); await tick(); const t = v.render(); assert.equal(connectButtons(t).length, 0); assert.equal(byText(t, "ActionButton", /연결 확인/).length, 2); });
test("다른 종류만 있으면 새 종류 연결 허용", async () => { const v = setupView({ brains: { brains: [existing("c", "codex")] }, detect: ready }); v.render(); await tick(); assert.equal(connectButtons(v.render()).length, 1); });
test("기존 연결을 확인 못했어도 같은 종류 재생성 안 함", async () => { const v = setupView({ brains: { brains: [existing()] }, detect: ready }); v.render(); await tick(); assert.equal(connectButtons(v.render()).length, 0); });
test("클릭 직전 같은 종류가 생기면 POST 0", async () => { const v = setupView({ detect: ready, fresh: { brains: [existing("other-name")] } }); v.render(); await tick(); const b = connectButtons(v.render())[0]!; await assert.rejects(b.props.onAct(), /이미|기존/); assert.equal(v.posts.length, 0); });
test("목록 재조회 실패도 POST 0", async () => { const v = setupView({ detect: ready, fresh: "fail" }); v.render(); await tick(); await assert.rejects(connectButtons(v.render())[0]!.props.onAct()); assert.equal(v.posts.length, 0); });
test("이름 충돌은 덮지 않고 안내", async () => { const v = setupView({ detect: ready, brainConflict: true }); v.render(); await tick(); await assert.rejects(connectButtons(v.render())[0]!.props.onAct()); assert.equal(v.posts.filter(x => x.path.endsWith("/probe")).length, 0); assert.equal(v.posts[0]!.body.createOnly, true); });
test("viewer에게 기존 연결 확인·새 연결 행동 없음", async () => { const v = setupView({ role: "viewer", brains: { brains: [existing()] }, detect: ready }); v.render(); await tick(); const t = v.render(); assert.equal(connectButtons(t).length, 0); assert.equal(byText(t, "ActionButton", /연결 확인/).length, 0); });
