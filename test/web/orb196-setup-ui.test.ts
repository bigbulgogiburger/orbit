// ORB-196 첫 세팅 화면 - 진짜 소스(first-setup.tsx·work.tsx·home.tsx)를 esbuild 로 바꿔 vm 에서 그리고, 그린 트리와 보낸 요청을 읽는다(React 없음).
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
import * as formatLib from "../../ui/src/lib/format.ts"; // 순수 함수 - 보류 사유의 예산 창 끝 시각(ORB-291 localizeDayStarts)
import * as runTextLib from "../../ui/src/lib/run-text.ts"; // 맡기기 요약의 검사 이름표(ORB-315 candidateText)

const uiDir = fileURLToPath(new URL("../../ui/src/", import.meta.url));
const ui = (p: string) => readFileSync(join(uiDir, p), "utf8").replaceAll("\r\n", "\n");

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const loose = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
/** 공용 부품은 이름(글)로 남기되, 칸에 펼치는 fieldAria 만 함수로(ORB-363 - 예산 칸이 Field 가 됐다). */
const common = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : k === "fieldAria" ? (id: string) => ({ id }) : String(k)) });

/** 훅을 흉내 내는 작은 React - 상태는 렌더 순서로, useEffect 는 첫 렌더에서 한 번만 돈다. */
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
      if (name === "@/lib/format") return formatLib;
      if (name === "@/lib/run-text") return runTextLib;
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
    else { out.push(n); n.children.forEach((c) => nodes(c, out)); nodes(n.props.action, out); }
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
type Opts = { role?: "owner" | "approver" | "viewer"; brains?: unknown; budget?: unknown; projects?: unknown[]; agents?: unknown[]; detect?: unknown; brainsError?: boolean; fresh?: unknown; brainConflict?: boolean; sources?: unknown; agentsUnread?: boolean };

function setupView(o: Opts = {}) {
  const gets: string[] = [];
  const posts: { path: string; body: any }[] = [];
  const created: unknown[][] = [];
  const reloads: string[] = [];
  const data: Record<string, unknown> = {
    "/api/brains": o.brains ?? { brains: [] },
    "/api/budget": o.budget ?? { unset: { global: true, projects: [] }, policies: [] },
    "/api/observe/sources?projectId=ops-project": o.sources,
  };
  const mod = loadUi("components/first-setup.tsx", "", {
    "@/lib/brains": brains,
    "@/lib/setup": setup,
    "@/hooks/use-api": { useApi: (p: string | null) => (p === "/api/brains" && o.brainsError ? { data: undefined, error: new Error("읽기 실패"), reload() { reloads.push(p); } } : { data: p === null ? undefined : data[p], error: null, reload() { if (p !== null) reloads.push(p); } }) },
    "@/hooks/use-directory": { useDir: () => ({ ready: true, countReady: { agents: !o.agentsUnread }, projects: o.projects ?? [], agents: o.agents ?? [] }) },
    "@/hooks/use-permit": { usePermit: () => ({ whyCreate: () => null }) },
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
    "@/components/common": common,
  });
  const models = { data: o.brainsError ? undefined : data["/api/brains"], error: o.brainsError ? new Error("읽기 실패") : null, reload() { reloads.push("/api/brains"); } };
  const render = () => { mod.rewind(); const t = mod.exports.FirstSetup({ brains: models }) as Node; mod.done(); return t; };
  const operating = (collapsed = false) => { mod.rewind(); return mod.exports.OperatingSetup({ brains: models, collapsed }) as Node; };
  const done = () => mod.exports.SetupDone({ brains: models }) as Node;
  return { render, operating, done, gets, posts, created, reloads, effects: mod.effects };
}

const byText = (t: Node, type: string, want: RegExp) => nodes(t).filter((n) => n.type === type && want.test(text(n)));

const devProject = { id: "dev-project", name: "개발 프로젝트", mode: "general", archived: false, repos: [{}] };
const opsProject = { id: "ops-project", name: "운영 프로젝트", mode: "sm", archived: false, repos: [] };
const setupModel = { brains: [{ name: "fixture-model", kind: "fake", permission: "workspace-write" }] };
const setupBudget = { unset: { global: false, projects: [] }, policies: [{ scope: "global", metric: "runs", window: "day", limit: 30 }] };

test("ORB-462: 개발 ③ 뒤 운영으로 전환해도 개발 ④와 프로젝트가 보이고, 운영 ③ 뒤에는 반대 방향도 이어진다", () => {
  const projects = [devProject];
  const v = setupView({ projects, brains: setupModel, budget: setupBudget });
  const initial = v.render();
  assert.match(text(initial), /저장소를 붙였어요/);
  assert.doesNotMatch(text(initial), /길 ④.*남았어요/);
  byText(initial, "Button", /운영 \(SM/)[0]!.props.onClick();
  const sm = v.render();
  assert.match(text(sm), /개발 길 ④ 첫 에이전트가 남았어요 - 프로젝트 개발 프로젝트/);
  const [resumeDev] = byText(sm, "Button", /^개발 에이전트 만들기$/);
  assert.ok(resumeDev);
  resumeDev.props.onClick();
  assert.deepEqual(plain(v.created.at(-1)), ["agent", { projectId: devProject.id, stay: "1" }]);

  projects.push(opsProject);
  byText(v.render(), "Button", /개발 \(SI/)[0]!.props.onClick();
  const si = v.render();
  assert.match(text(si), /운영 길 ④ 담당 에이전트가 남았어요 - 프로젝트 운영 프로젝트/);
  byText(si, "Button", /^운영 세팅 이어서 하기$/)[0]!.props.onClick();
  const lead = byText(v.render(), "Button", /^담당 에이전트 만들기$/)[0]!;
  lead.props.onClick();
  assert.equal((v.created.at(-1)?.[1] as { projectId: string }).projectId, opsProject.id);
});

test("ORB-462: 운영 프로젝트만 있으면 개발 에이전트에 같은 프로젝트를 미리 고르지 않는다", () => {
  const v = setupView({ projects: [{ ...opsProject, repos: [{}] }], brains: setupModel });
  byText(v.render(), "Button", /개발 \(SI/)[0]!.props.onClick();
  const si = v.render();
  assert.doesNotMatch(text(si), /저장소를 붙였어요/);
  byText(si, "Button", /^\s*에이전트 만들기$/)[0]!.props.onClick();
  assert.deepEqual(plain(v.created.at(-1)), ["agent", { projectId: "", stay: "1" }]);
});

test("ORB-462: 운영 소스까지 붙여도 개발 안내는 남고, 선택한 개발 프로젝트에 에이전트가 생기면 사라진다", () => {
  const lead = { id: "lead", role: "lead", name: "ops-lead", projectId: opsProject.id, status: "active" };
  const ops = { id: "ops", role: "ops", name: "ops-agent", projectId: opsProject.id, reportsTo: lead.id, status: "active" };
  const agents = [lead];
  const opts = { projects: [opsProject, devProject], agents, brains: setupModel, budget: setupBudget, sources: { sources: [{ projectId: opsProject.id, agentId: ops.id }] } };
  const v = setupView(opts);
  const pending = /개발 길 ④ 첫 에이전트가 남았어요 - 프로젝트 개발 프로젝트/;
  assert.match(text(v.operating(true)), pending);
  assert.notEqual(v.done().props.title, "첫 세팅이 끝났어요");
  agents.push(ops);
  assert.match(text(v.operating(true)), pending);
  assert.doesNotMatch(text(v.operating(true)), /운영 모니터링 시작하기/);
  assert.doesNotMatch(text(setupView({ ...opts, agentsUnread: true }).operating()), pending);
  assert.equal(byText(setupView({ ...opts, role: "viewer" }).operating(), "Button", /^개발 에이전트 만들기$/).length, 0);
  agents.push({ ...lead, id: "dev", projectId: devProject.id });
  assert.equal(v.operating(), null);
});

test("ORB-462: 에이전트 창 머리에 첫 세팅에서 미리 고른 실제 프로젝트 이름이 보인다", () => {
  const draw = (preset: Record<string, string>) => {
    const createStore_ = {};
    const mod = loadUi("components/create-dialogs.tsx", "", {
      "@/lib/store": { createStore_, useStore: (store: unknown) => store === createStore_ ? { kind: "agent", preset } : false },
      "@/lib/confirm": { closeAsk: () => ({ asking: false }) },
      "@/hooks/use-directory": { useDir: () => ({ ready: true, projects: [opsProject, devProject] }) },
      "@/hooks/use-permit": { usePermit: () => ({ why: () => null, whyCreate: () => null }) },
    });
    return text(nodes(mod.exports.CreateDialogs()).find((n) => n.type === "DialogHeader"));
  };
  assert.match(draw({ stay: "1", projectId: devProject.id }), /처음 고른 프로젝트 개발 프로젝트/);
  assert.match(draw({ stay: "1", projectId: opsProject.id }), /처음 고른 프로젝트 운영 프로젝트/);
  assert.doesNotMatch(draw({ stay: "1", projectId: "missing" }), /처음 고른 프로젝트|missing/);
  assert.doesNotMatch(draw({ projectId: devProject.id }), /처음 고른 프로젝트/);
});

test("ORB-345: first setup offers operations without a repository and creates an SM project on the same page", () => {
  const v = setupView();
  const [sm] = byText(v.render(), "Button", /운영.*SM/);
  assert.ok(sm, "운영 시작점이 없다"); sm.props.onClick();
  const t = v.render();
  assert.equal(byText(t, "Button", /저장소 붙이기/).length, 0);
  const [project] = byText(t, "Button", /운영 프로젝트 만들기/);
  assert.ok(project); project.props.onClick();
  assert.deepEqual(plain(v.created.at(-1)), ["project", { mode: "sm", stay: "1" }]);
  assert.equal(v.posts.length, 0);
});

test("ORB-345: operations setup continues after the lead exists, then shows the source path after ops creation", () => {
  const project = { id: "p", name: "Ops", mode: "sm", archived: false, repos: [] };
  const lead = { id: "lead", role: "lead", projectId: "p", status: "active" };
  const v = setupView({ projects: [project], agents: [lead], brains: { brains: [{ name: "b", kind: "fake", permission: "workspace-write" }] } });
  const t = v.operating();
  const [ops] = byText(t, "Button", /모니터링 에이전트 만들기/);
  assert.ok(ops); ops.props.onClick();
  assert.deepEqual(plain(v.created.at(-1)), ["agent", { projectId: "p", role: "ops", mode: "form", stay: "1" }]);
  const ready = setupView({ projects: [project], agents: [lead, { id: "ops", role: "ops", projectId: "p", reportsTo: "lead", status: "active" }] });
  assert.ok(nodes(ready.operating()).some(n => n.type === "a" && n.props.href === "#/observe" && /모니터링 소스 추가/.test(text(n))));
});

test("ORB-345: project and agent forms save without a repository and stay on the setup page", async () => {
  const posts: { path: string; body: unknown }[] = []; const moved: string[] = [];
  const mod = loadUi("components/create-dialogs.tsx", "\nexport { specOf };", {
    "@/lib/labels": { MODE: { sm: "SM" }, ROLE: { lead: "리드", ops: "운영" } },
    "@/lib/brains": brains,
    "@/lib/api": { post: async (path: string, body: unknown) => { posts.push({ path, body }); return { id: "made", name: "made" }; } },
    "@/hooks/use-route": { go: (p: string) => moved.push(p) },
    "@/lib/store": { toast() {}, sessionStore: { get: () => ({ person: { role: "owner" } }) } },
  });
  const d = { projects: [], agents: [], brains: [], reviewProfiles: [] };
  await mod.exports.specOf("project", { mode: "sm", stay: "1" }, d).onSubmit({ name: "ops", mode: "sm" });
  await mod.exports.specOf("agent", { stay: "1" }, d).onSubmit({ name: "ops", role: "ops", brain: "b", projectId: "made" });
  assert.deepEqual(posts.map(p => p.path), ["/api/projects", "/api/agents"]);
  assert.deepEqual(moved, []);
});

test("ORB-196-ui-budget: 그리기만으로는 요청 0건 - 칸에 30 이 채워져 있고, '정하기'를 눌러야 전체·실행 횟수·하루·30 정책을 보낸다", async () => {
  const v = setupView();
  const t = v.render();
  assert.equal(v.posts.length, 0, "그리기만 했는데 변경 요청이 나갔다");
  // 이름은 위 칸 이름(Field label) 하나 - 칸에 다른 글의 aria-label 을 또 주지 않는다(리뷰 3차 뒤 델타: 보이는 이름과 낭독 이름이 갈렸다)
  const input = nodes(t).find((n) => n.type === "Input" && n.props.id === "setup-budget-limit");
  assert.ok(input, "예산 한도 칸이 없다");
  assert.equal(input.props.value, "30");
  assert.equal(input.props["aria-label"], undefined, "보이는 칸 이름과 다른 aria-label 이 또 붙었다");
  // 칸 이름은 칸 위 Field 이름(ORB-363 H4) - 글로 남는지만 본다
  assert.ok(nodes(t).some((n) => n.type === "Field" && /하루\(UTC 기준\) 모델 실행/.test(String(n.props.label))), "예산 칸 이름이 없다");
  const [decide] = byText(t, "ActionButton", /^정하기$/);
  assert.ok(decide);
  assert.equal(decide.props.disabled, false);
  await decide.props.onAct();
  assert.deepEqual(v.posts, [{ path: "/api/budgets", body: { scope: "global", metric: "runs", window: "day", limit: "30" } }]);
  const [unlimited] = byText(t, "ActionButton", /무제한/);
  assert.ok(unlimited?.props.confirm, "무제한은 확인창을 거친다");
});

test("ORB-196-ui-budget: '나중에'는 화면에서만 접는다 - 요청 없음, 건너뛴 이유와 '지금 정하기'가 남는다", () => {
  const v = setupView();
  const t = v.render();
  const [later] = byText(t, "Button", /^나중에$/);
  assert.ok(later);
  later.props.onClick();
  const t2 = v.render();
  assert.equal(v.posts.length, 0);
  assert.match(text(t2), /건너뛰었어요 - 예산이 없으면 위임이 막혀요/);
  assert.equal(byText(t2, "Button", /^지금 정하기$/).length, 1);
  assert.equal(byText(t2, "ActionButton", /^정하기$/).length, 0);
});

test("ORB-196-ui-brain: 찾은 CLI 를 제안 - '이걸로 연결'은 확인창(샌드박스 아님) 뒤 이 PC 로그인·고치기 권한 모델을 만들고 바로 연결 확인한다", async () => {
  const v = setupView({ detect: { brains: [
    { kind: "claude-code", found: true, login: { status: "logged-in", authMethod: "claude.ai" } },
    { kind: "codex", found: true, login: { status: "logged-out", authMethod: null } },
  ] } });
  v.render();
  assert.deepEqual(v.gets, ["/api/brains/detect"], "감지는 화면이 열릴 때 한 번");
  await tick();
  const t = v.render();
  assert.deepEqual(v.gets, ["/api/brains/detect"], "다시 그려도 감지를 또 부르지 않는다");
  assert.equal(v.posts.length, 0, "연결 확인(probe)을 자동으로 쏘지 않는다");
  assert.match(text(t), /Claude Code찾음 · 로그인됨/);
  assert.match(text(t), /터미널에서 codex 를 열어 로그인/);
  const connect = byText(t, "ActionButton", /^이걸로 연결$/);
  assert.equal(connect.length, 1, "로그인 안 된 Codex 에는 연결 버튼이 없다");
  assert.match(String(connect[0]!.props.confirm), /보안 샌드박스가 아니에요/);
  assert.match(String(connect[0]!.props.confirm), /고치기까지/);
  await connect[0]!.props.onAct();
  assert.equal(v.posts[0]?.path, "/api/brains");
  const body = v.posts[0]!.body;
  assert.deepEqual([body.kind, body.permission, body.auth, body.envAllow], ["claude-code", "workspace-write", { mode: "cli-login" }, []]);
  assert.equal(v.posts[1]?.path, `/api/brains/${body.name}/probe`, "만든 직후 연결 확인");
  assert.equal(byText(t, "Button", /API 키로 연결/).length, 1);
});

test("ORB-196-ui-brain: 모델이 있으면 확인 전에는 '확인 필요' - 연결 확인을 눌러 통과해야 됨", async () => {
  const v = setupView({ brains: { brains: [{ name: "claude", kind: "claude-code", label: "claude", model: null, permission: "workspace-write", timeoutSec: 900 }] } });
  const t = v.render();
  assert.match(text(t), /모델 연결확인 필요/);
  assert.match(text(t), /연결 확인 전/);
  const [check] = byText(t, "ActionButton", /연결 확인/);
  assert.ok(check);
  await check.props.onAct();
  assert.deepEqual(v.posts.map((p) => p.path), ["/api/brains/claude/probe"]);
  const t2 = v.render();
  assert.match(text(t2), /모델 연결됨/);
});

test("ORB-196-ui-steps: 저장소 붙이기는 홈에 머물고(stay), 에이전트 만들기는 기존 양식을 첫 프로젝트로 연다 - 모델이 없으면 막고 이유", () => {
  const none = setupView();
  const t = none.render();
  byText(t, "Button", /저장소 붙이기/)[0]!.props.onClick();
  assert.deepEqual(plain(none.created), [["repo", { stay: "1" }]]);
  const [agentOff] = byText(t, "Button", /에이전트 만들기/);
  assert.equal(agentOff!.props.disabled, true);
  assert.equal(agentOff!.props.title, brains.NEED_BRAIN);

  const v = setupView({ brains: { brains: [{ name: "claude", kind: "claude-code", label: "claude", model: null, permission: "workspace-write", timeoutSec: 900 }] }, projects: [{ id: "p-empty", archived: false, repos: [] }, { id: "p-repo", archived: false, repos: [{}] }] });
  const t2 = v.render();
  const [agentOn] = byText(t2, "Button", /에이전트 만들기/);
  assert.equal(agentOn!.props.disabled, false, "연결 확인 전이어도 고를 모델이 있으면 막다른 길이 아니다");
  agentOn!.props.onClick();
  assert.deepEqual(plain(v.created), [["agent", { projectId: "p-repo", stay: "1" }]], "에이전트도 홈에 머문다(stay) - 만든 뒤 홈에 '첫 세팅이 끝났어요'와 다음 할 일(ORB-363 J1)");
  assert.equal(byText(t2, "Button", /저장소 붙이기/).length, 0, "저장소가 있으면 붙이기 버튼이 없다");
});

test("ORB-196-ui-owner: owner 가 아니면 진행 상태와 이유만 - 바꾸는 버튼·감지 요청 없음", () => {
  for (const role of ["approver", "viewer"] as const) {
    const v = setupView({ role });
    const t = v.render();
    assert.deepEqual(v.gets, [], `${role}: owner 전용 감지를 불렀다`);
    assert.match(text(t), /전체 owner 가 할 수 있어요/);
    const actions = nodes(t).filter((n) => n.type === "ActionButton" || n.type === "Button" || n.type === "Input");
    assert.deepEqual(actions.map((n) => text(n)), [], `${role}: 버튼이 보인다`);
  }
});

test("ORB-196-ui-home: 홈은 showFirstSetup 일 때만 첫 세팅을 그린다(서버 상태·플래그 없음)", () => {
  const s = ui("pages/home.tsx");
  assert.match(s, /const first = showFirstSetup\(dir\);/);
  assert.match(s, /\{first && <FirstSetup brains=\{brains\} \/>\}/);
  assert.equal(setup.showFirstSetup({ ready: true, agents: [{ id: "a" }] }), false);
  const fs = ui("components/first-setup.tsx");
  assert.ok(!/localStorage|sessionStorage/.test(fs), "끝냈다 표시를 브라우저에 저장하지 않는다");
});

test("ORB-196-ui-unset: 이슈 실행 줄이 예산 미설정 보류면 이유와 '지금 정하기'(#/budget) - 다른 보류는 그대로", () => {
  const mod = loadUi("pages/work.tsx", "\nexport { DelegateRunRow };", {
    "@/lib/setup": setup,
    "@/lib/api": { enc: encodeURIComponent, post: async () => ({}) },
    "@/lib/store": { bumpChange() {}, openCreate() {} },
  });
  const row = (outcome: string, error: string) => {
    mod.rewind();
    return mod.exports.DelegateRunRow({ r: { id: "run-1", status: "held", outcome, error, summary: "사전 검사에서 막혔어요 - 이슈는 할 일로 남아요", startedAt: "", refs: {}, agentId: null, brain: "first" }, w: { id: "w", projectId: "p" }, reload() {} }) as Node;
  };
  const held = row("admission:BUDGET_UNSET", "예산 미설정 - 한도를 정하거나 무제한을 명시하세요");
  assert.match(text(held), /예산이 정해지지 않아 막혔어요/);
  const link = nodes(held).find((n) => n.type === "a" && n.props.href === "#/budget");
  assert.ok(link, "예산 화면으로 가는 링크가 없다");
  assert.equal(text(link), "지금 정하기");
  const other = row("admission:ESTOP", "모두 멈춤(ESTOP) 중");
  assert.ok(!nodes(other).some((n) => n.type === "a" && n.props.href === "#/budget"));
  // ORB-291: 제목에 코드를 붙이지 않고(코드는 작은 표지) 사유의 다음 길을 단다
  assert.match(text(other), /시작 전 확인에서 멈췄어요/);
  assert.doesNotMatch(text(other), /막혔어요 \(ESTOP\)/);
  assert.match(text(other), /하트비트에서 모두 멈춤 풀기/);
});

const READY_CLAUDE = { brains: [{ kind: "claude-code", found: true, login: { status: "logged-in", authMethod: "claude.ai" } }] };
const connectButton = async (v: ReturnType<typeof setupView>) => {
  v.render();
  await tick();
  const [b] = byText(v.render(), "ActionButton", /^이걸로 연결$/);
  assert.ok(b, "이걸로 연결 버튼이 없다");
  return b;
};

test("ORB-196-R1: 모델 목록을 못 읽으면 '이걸로 연결'이 꺼지고 이유가 보인다 - 눌러도 POST 0건(같은 이름 고치기로 권한이 넓어지는 길)", async () => {
  const v = setupView({ detect: READY_CLAUDE, brainsError: true });
  const b = await connectButton(v);
  assert.equal(b.props.disabled, true, "목록을 못 읽었는데 연결 버튼이 켜져 있다");
  assert.equal(b.props.title, setup.LIST_UNREAD);
  assert.match(text(v.render()), /모델 목록을 읽지 못했어요/);
  await assert.rejects(b.props.onAct(), /모델 목록을 읽지 못했어요/);
  assert.equal(v.posts.length, 0, "목록을 못 읽은 채 모델을 만들었다");
});

test("ORB-196-R1: 화면 목록엔 없었지만 누르는 순간 다시 읽으니 같은 이름이 있으면 만들지 않는다 - 다시 읽기 실패도 만들지 않는다", async () => {
  const taken = setupView({ detect: READY_CLAUDE, brains: { brains: [] }, fresh: { brains: [{ name: "claude", kind: "claude-code", label: "", model: null, permission: "read-only", timeoutSec: 900 }] } });
  const b = await connectButton(taken);
  assert.equal(b.props.disabled, false);
  await assert.rejects(b.props.onAct(), /이미 같은 이름의 모델이 있어요/);
  assert.equal(taken.posts.length, 0, "다른 창에서 만든 같은 이름 모델을 덮어썼다");
  const failed = setupView({ detect: READY_CLAUDE, brains: { brains: [] }, fresh: "fail" });
  await assert.rejects((await connectButton(failed)).props.onAct(), /모델 목록을 읽지 못했어요/);
  assert.equal(failed.posts.length, 0, "다시 읽기가 실패했는데 만들었다");
});

test("ORB-196-R1: 정상 길은 그대로 - 목록을 읽었고 다시 읽어도 겹치는 이름이 없으면 POST 1건 + 연결 확인", async () => {
  const v = setupView({ detect: READY_CLAUDE, brains: { brains: [] } });
  const b = await connectButton(v);
  assert.equal(b.props.disabled, false);
  await b.props.onAct();
  assert.deepEqual(v.posts.map((p) => p.path), ["/api/brains", "/api/brains/claude/probe"]);
});

test("ORB-196-R2: '이걸로 연결'은 늘 createOnly:true 로 보낸다 - 서버가 409 면 이유를 보이고 목록을 다시 읽으며 연결 확인은 부르지 않는다", async () => {
  const ok = setupView({ detect: READY_CLAUDE, brains: { brains: [] } });
  await (await connectButton(ok)).props.onAct();
  assert.equal(ok.posts[0]?.body.createOnly, true, "막는 것은 서버 - 만들기만 요청이어야 한다");
  const conflict = setupView({ detect: READY_CLAUDE, brains: { brains: [] }, brainConflict: true });
  await assert.rejects((await connectButton(conflict)).props.onAct(), /이미 같은 이름의 모델이 있어요/);
  assert.deepEqual(conflict.posts.map((p) => [p.path, p.body.createOnly]), [["/api/brains", true]], "409 뒤에 연결 확인(probe)을 불렀다");
  assert.ok(conflict.reloads.includes("/api/brains"), "409 뒤 모델 목록을 다시 읽지 않았다");
});
