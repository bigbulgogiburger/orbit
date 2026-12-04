import { settingsFrame } from "../helpers/settings-frame.ts";
// ORB-184·ORB-185 화면 시험 - 소스를 esbuild 로 바꿔 vm 에서 돌리고, 그린 JSX 트리(ActionButton 의 props 포함)를 직접 읽는다.
// 데이터 훅·공용 부품은 가짜이고, 화면이 거는 조건(권한·종류·상태)은 진짜 소스다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import * as confirmLib from "../../ui/src/lib/confirm.ts";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { ApiError } from "../../ui/src/lib/api.ts";
import * as brainsLib from "../../ui/src/lib/brains.ts";
import { appVerificationText, deployErrorText, deploymentView, failureHelp } from "../../ui/src/lib/deploy-text.ts";
import * as runText from "../../ui/src/lib/run-text.ts";
import * as format from "../../ui/src/lib/format.ts";
import * as budgetView from "../../ui/src/lib/budget-view.ts";
import { permissions, permitMock } from "../helpers/permit-mock.ts";
import { enabledStatus, otherActorName, roleName, SHARED_STATUS, WORK_NEXT, workNextOf } from "../../ui/src/lib/labels.ts";
import * as setupLib from "../../ui/src/lib/setup.ts";
import * as clarifyLib from "../../ui/src/lib/clarify.ts";
import * as plainLib from "../../ui/src/lib/plain.ts";
import * as deployGuide from "../../ui/src/lib/deploy-guide.ts";

// vm 안에서 만든 배열·객체는 다른 realm 이라 deepStrictEqual 이 프로토타입 때문에 어긋난다 - JSON 으로 풀어 비교한다.
const eq = (actual: unknown, expected: unknown) => assert.deepStrictEqual(actual === undefined ? undefined : JSON.parse(JSON.stringify(actual)), expected);

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
type Mocks = Record<string, any>;

const calls: { method: string; path: string; body?: unknown }[] = [];
const fakeApi = {
  enc: encodeURIComponent,
  api: async (method: string, path: string, body?: unknown) => { calls.push({ method, path, body }); return {}; },
  post: async (path: string, body?: unknown) => { calls.push({ method: "POST", path, body }); return {}; },
  del: async (path: string) => { calls.push({ method: "DELETE", path }); return {}; },
};

function load(file: string, extra: string, mocks: Mocks = {}, states: unknown[] = []) {
  const source = readFileSync(new URL(`../../ui/src/${file}`, import.meta.url), "utf8").replaceAll("\r\n", "\n") + extra;
  const module = { exports: {} as Record<string, any> };
  let stateIndex = 0;
  const react = {
    useState: (init: unknown) => [stateIndex < states.length ? states[stateIndex++] : typeof init === "function" ? (init as () => unknown)() : init, () => {}],
    useEffect: () => {}, useLayoutEffect: () => {}, useRef: (v: unknown) => ({ current: v }), useId: () => "id", useMemo: (f: () => unknown) => f(), useCallback: (f: unknown) => f,
  };
  const loose = (name: string) => new Proxy({}, { get: (_, key) => (key === "__esModule" ? false : mocks[`${name}#${String(key)}`] ?? String(key)) });
  runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports,
    jsx(type: unknown, props: Node["props"] | null, ...children: unknown[]) { return { type, props: props ?? {}, children }; },
    Fragment: "Fragment",
    require(name: string) {
      if (name === "@/hooks/use-activity") return { useActivity: () => ({ runs: [], connected: false }) };
      if (name === "react") return react;
      if (name === "@/components/common" && !(name in mocks)) return new Proxy(settingsFrame, { get: (target, key) => target[String(key)] ?? String(key) });
      if (name === "@/hooks/use-directory" && !(name in mocks)) return { useDir: () => ({ agentOf: () => undefined }) };
      if (name === "@/lib/plain") return plainLib; // 순수 함수라 진짜를 쓴다(ORB-260)
      // ORB-510 R10: 화면이 모듈 첫 줄에서 공용 상태 표를 펼친다(AGENT_STATE · unattendedTone) - labels 대역에도 진짜 표를 덧댄다
      if (name === "@/lib/labels") {
        const base = (name in mocks ? mocks[name] : loose(name)) as Record<string, unknown>;
        return new Proxy(base, { get: (target, key) => key === "SHARED_STATUS" ? SHARED_STATUS : key === "enabledStatus" ? enabledStatus : target[String(key)] });
      }
      if (name in mocks) return mocks[name];
      if (name === "@/lib/deploy-guide") return deployGuide;
      if (name === "@/lib/permissions") return permissions;
      if (name === "@/hooks/use-permit") return permitMock(mocks["@/lib/store"], mocks["@/hooks/use-directory"]);
      if (name === "@/lib/api") return fakeApi;
      if (name === "cn") return { cn: () => "" };
      if (name === "@/lib/confirm") return confirmLib; // 확인창 문구는 순수 함수 - 진짜를 쓴다(ORB-251)
      if (name === "@/lib/format") return format; // 시간 글(span 등)은 순수 함수 - 진짜를 쓴다(ORB-296)
      if (name === "@/lib/budget-view") return budgetView; // 한도 단위 변환(분↔밀리초)도 순수 함수(ORB-296)
      return loose(name);
    },
  });
  return module.exports;
}

function kids(n: unknown): unknown[] {
  if (n == null || typeof n === "boolean" || typeof n !== "object") return [];
  if (Array.isArray(n)) return n.flatMap(kids);
  const node = n as Node;
  // 공용 부품 대역은 이름("ListRow")일 수도, 실제 함수(settingsFrame)일 수도 있다 - 어느 쪽이든 줄의 보이는 칸을 읽는다
  const isRow = node.type === "ListRow" || (typeof node.type === "function" && node.type.name === "ListRow");
  const slots = isRow ? [node.props.title, node.props.meta, node.props.badges, node.props.time, node.props.action] : [];
  return [...node.children, ...slots].flatMap((c) => (Array.isArray(c) ? c : [c]));
}
function walk(n: unknown, f: (x: Node) => void, deep = false): void {
  if (n == null || typeof n === "boolean" || typeof n !== "object") return;
  if (Array.isArray(n)) { n.forEach((x) => walk(x, f, deep)); return; }
  const node = n as Node;
  if (deep && typeof node.type === "function") { walk((node.type as (p: unknown) => unknown)({ ...node.props, children: node.children }), f, deep); return; }
  f(node);
  kids(node).forEach((c) => walk(c, f, deep));
}
const all = (n: unknown, deep = false) => { const out: Node[] = []; walk(n, (x) => out.push(x), deep); return out; };
const byType = (n: unknown, type: string, deep = false) => all(n, deep).filter((x) => x.type === type);
function text(n: unknown, deep = false): string {
  if (n == null || typeof n === "boolean") return "";
  if (Array.isArray(n)) return n.map((x) => text(x, deep)).join("");
  if (typeof n === "object") {
    const node = n as Node;
    if (deep && typeof node.type === "function") return text((node.type as (p: unknown) => unknown)({ ...node.props, children: node.children }), deep);
    return kids(node).map((c) => text(c, deep)).join("");
  }
  return String(n);
}
const buttons = (n: unknown, deep = false) => byType(n, "ActionButton", deep);
const labelOf = (b: Node) => text(b);

const dirOf = (over: Record<string, unknown> = {}) => ({ ready: true, projects: [], agents: [], people: [], moodOf: () => "idle", projectOf: () => null, ...over });
const sessionOf = (role: string) => ({ useStore: () => ({ person: { role } }), sessionStore: {}, bumpChange: () => {}, openCreate: () => {}, toast: () => {} });
const apiOf = (data: Record<string, unknown>) => ({ useApi: (path: string | null) => ({ data: path === null ? undefined : data[path], error: undefined, reload: () => {} }) });

// ───────────── ORB-184 리뷰 두뇌 고르기(만들기) ─────────────

function agentFields(brainList: Record<string, unknown>) {
  const mod = load("components/create-dialogs.tsx", "\nexport { CreateBody };", {
    "@/hooks/use-api": apiOf({ "/api/brains": brainList }),
    "@/hooks/use-directory": { useDir: () => dirOf({ projects: [{ id: "p1", name: "프로젝트" }] }) },
    "@/lib/labels": { MODE: {}, ROLE: { lead: "담당" }, WORK_KIND: {}, BRAIN_KIND: {} },
    "@/lib/brains": brainsLib,
    "@/lib/store": sessionOf("owner"),
  });
  const tree = mod.CreateBody({ kind: "agent", preset: {} });
  const form = byType(tree, "SpecForm")[0]!;
  return form.props.fields as { name: string; options?: [string, string][]; hint?: string; type?: string }[];
}

test("ORB-184 에이전트 만들기에 AI 리뷰 모델 칸이 있고 첫 선택지는 '안 씀' 이다", () => {
  const fields = agentFields({ brains: [{ name: "fake", label: "가짜" }], reviewProfiles: ["codex-review", "claude-review"] });
  const f = fields.find((x) => x.name === "reviewBrain");
  assert.ok(f, "reviewBrain 칸");
  assert.equal(f.type, "select");
  eq(f.options, [["", "안 씀"], ["codex-review", "codex-review"], ["claude-review", "claude-review"]]);
  assert.match(f.hint ?? "", /안 고르면 AI 리뷰 없이 돌아요/);
  assert.match(f.hint ?? "", /사람 검토 기록/);
});

test("ORB-184 리뷰 프로필 목록을 못 읽으면 '안 씀' 만 남고 안내가 바뀐다", () => {
  const f = agentFields({ brains: [], reviewProfiles: [], reviewProfilesError: true }).find((x) => x.name === "reviewBrain")!;
  eq(f.options, [["", "안 씀"]]);
  assert.match(f.hint ?? "", /읽지 못했어요/);
});

test("ORB-184 서버가 리뷰 프로필 필드를 아직 안 줘도(옛 응답) 만들기 칸이 깨지지 않는다", () => {
  const f = agentFields({ brains: [] }).find((x) => x.name === "reviewBrain")!;
  eq(f.options, [["", "안 씀"]]);
});

// ───────────── ORB-184 에이전트 상세: 두뇌·리뷰 두뇌 바꾸기 ─────────────

const agent = (over: Record<string, unknown> = {}) => ({ id: "a1", name: "담당", role: "lead", brain: "fake", reviewBrain: null, status: "active", version: 7, holds: [], autoPickup: false, autoStart: false, heartbeatSec: 300, instructions: "", updatedAt: "2026-01-01T00:00:00Z", projectId: null, reportsTo: null, look: null, ...over });
const BRAINS = { brains: [{ name: "fake", label: "가짜", kind: "fake" }, { name: "claude", label: "Claude", kind: "claude-code" }], reviewProfiles: ["codex-review"] };

function agentPage(canManageLook: boolean, over: Record<string, unknown> = {}) {
  const a = agent(over);
  const mod = load("pages/org.tsx", "\nexport { AgentBrainEditor };", {
    "@/hooks/use-api": apiOf({ "/api/agents/a1": { agent: a, runs: [], canManageLook, reviewBrainKnown: null }, "/api/brains": BRAINS }),
    "@/hooks/use-directory": { useDir: () => dirOf(), MOOD_TEXT: { idle: "대기" } },
    "@/components/mascot": { Mascot: "Mascot", paletteOf: () => ({ deep: "blue" }) },
    "@/lib/labels": { roleName },
    "@/lib/brains": brainsLib,
    "@/lib/store": sessionOf("owner"),
  });
  return mod.AgentPage({ id: "a1" });
}

test("ORB-184 관리 권한이 있으면 에이전트 상세에 모델 바꾸기가 보인다", () => {
  const tree = agentPage(true);
  const editor = all(tree).filter((n) => n.type === "function" || typeof n.type === "function").find((n) => (n.type as { name?: string }).name === "AgentBrainEditor");
  assert.ok(editor, "AgentBrainEditor 가 그려진다");
  assert.equal(editor.props.agent.id, "a1");
});

test("ORB-184 reject: 관리 권한이 없으면 모델 바꾸기 입력이 보이지 않는다", () => {
  const tree = agentPage(false);
  assert.equal(all(tree).some((n) => (n.type as { name?: string }).name === "AgentBrainEditor"), false);
});

test("ORB-184 reject: 은퇴한 에이전트에는 모델 바꾸기가 보이지 않는다", () => {
  const tree = agentPage(true, { status: "retired" });
  assert.equal(all(tree).some((n) => (n.type as { name?: string }).name === "AgentBrainEditor"), false);
});

function editorOf(a: Record<string, unknown>, list: Record<string, unknown>, states: unknown[], reviewBrainKnown: boolean | null = null) {
  const mod = load("pages/org.tsx", "\nexport { AgentBrainEditor };", {
    "@/hooks/use-api": apiOf({ "/api/brains": list }),
    "@/hooks/use-directory": { useDir: () => dirOf(), MOOD_TEXT: {} },
    "@/lib/labels": { ROLE: {} },
    "@/lib/brains": brainsLib,
    "@/lib/store": sessionOf("owner"),
  }, states);
  return mod.AgentBrainEditor({ agent: agent(a), reviewBrainKnown, refresh: () => {} });
}

test("ORB-184 저장하면 version·brain·reviewBrain 을 PATCH 로 보낸다(비우면 null)", async () => {
  calls.length = 0;
  const tree = editorOf({ reviewBrain: "codex-review" }, BRAINS, ["claude", ""]);
  assert.match(text(tree), /안 씀/);
  const save = buttons(tree)[0]!;
  await save.props.onAct();
  eq(calls.at(-1), { method: "PATCH", path: "/api/agents/a1", body: { version: 7, brain: "claude", reviewBrain: null } });
  const picked = buttons(editorOf({}, BRAINS, ["fake", "codex-review"]))[0]!;
  await picked.props.onAct();
  eq(calls.at(-1)?.body, { version: 7, brain: "fake", reviewBrain: "codex-review" });
});

test("ORB-184 저장된 이름이 목록에 없으면 '(찾지 못함)' 으로 남긴다", () => {
  const tree = editorOf({ brain: "gone", reviewBrain: "lost-review" }, BRAINS, [], false);
  const html = text(tree);
  assert.match(html, /gone \(찾지 못함\)/);
  assert.match(html, /lost-review \(찾지 못함\)/);
});

test("ORB-184 reject: 안 바꾸면 저장 버튼이 막혀 있다", () => {
  const save = buttons(editorOf({}, BRAINS, []))[0]!;
  assert.equal(save.props.disabled, true);
});

test("ORB-184 reject: 리뷰 프로필 목록을 못 읽으면 리뷰 모델 칸이 막히고 reviewBrain 은 보내지 않는다", async () => {
  calls.length = 0;
  const tree = editorOf({ reviewBrain: "codex-review" }, { brains: BRAINS.brains, reviewProfiles: [], reviewProfilesError: true }, ["claude", "codex-review"]);
  const select = byType(tree, "NativeSelect").find((s) => s.props.id === "agent-review-brain")!; // ORB-525: 공용 꺾쇠 고르기
  assert.equal(select.props.disabled, true);
  assert.match(text(tree), /읽지 못해 지금은 AI 리뷰 모델을 바꿀 수 없어요/);
  await buttons(tree)[0]!.props.onAct();
  eq(calls.at(-1)?.body, { version: 7, brain: "claude" });
});

// ───────────── ORB-184 프로젝트 구성원 ─────────────

const PEOPLE = [{ id: "pe1", name: "주인" }, { id: "pe2", name: "결재자" }, { id: "pe3", name: "새사람" }, { id: "pe4", name: "구경꾼", role: "viewer" }];
const MEMBERS = [{ personId: "pe1", name: "주인", role: "owner" }, { personId: "pe2", name: "결재자", role: "viewer" }];
function members(canManage: boolean, list = MEMBERS, states: unknown[] = []) {
  const mod = load("pages/projects.tsx", "\nexport { MembersSection };", {
    "@/hooks/use-directory": { useDir: () => dirOf({ people: PEOPLE }), MOOD_TEXT: {} },
    "@/lib/labels": { MODE: {}, PRIORITY: {}, ROLE: {}, WORK: {}, PERSON_ROLE: { owner: "owner(전체)", approver: "approver(결정 가능)", viewer: "viewer(보기만)" }, MEMBER_ROLE: { owner: "프로젝트 owner(관리)", approver: "approver(결정 가능)", viewer: "viewer(보기만)" } },
    "@/lib/store": sessionOf("owner"),
  }, states);
  return mod.MembersSection({ projectId: "p 1", members: list, canManage, reload: () => {} });
}

test("ORB-184 reject: 구성원 후보 - approver 로 넣을 때는 전체 viewer 를 빼고, viewer 역할로 넣을 때만 보인다", () => {
  const pick = (states: unknown[]) => byType(members(true, MEMBERS, states), "NativeSelect").find((s) => s.props["aria-label"] === "넣을 사람")!;
  eq(kids(pick(["", "approver"])).map((o) => text(o)), ["새사람"]);
  eq(kids(pick(["", "viewer"])).map((o) => text(o)), ["새사람", "구경꾼"]);
});

test("ORB-184 구성원 칸: 남은 사람이 전체 viewer 뿐이어도 역할 선택은 남아 viewer 로 넣는 길이 있다", () => {
  const onlyViewerLeft = [...MEMBERS, { personId: "pe3", name: "새사람", role: "viewer" as const }];
  const tree = members(true, onlyViewerLeft, ["", "approver"]);
  assert.ok(byType(tree, "NativeSelect").some((s) => s.props["aria-label"] === "넣을 역할"), "역할 선택이 있어야 한다");
  const pick = byType(tree, "NativeSelect").find((s) => s.props["aria-label"] === "넣을 사람")!;
  eq(kids(pick).length, 0);
});

// ───────────── ORB-243 지켜볼 가지 ─────────────

function watch(canManage: boolean, states: unknown[] = []) {
  const mod = load("pages/projects.tsx", "\nexport { WatchBranches };", {
    "@/hooks/use-directory": { useDir: () => dirOf(), MOOD_TEXT: {} },
    "@/lib/labels": { MODE: {}, PRIORITY: {}, ROLE: {}, WORK: {}, PERSON_ROLE: {} },
    "@/lib/setup": setupLib,
    "@/lib/store": sessionOf("owner"),
  }, states);
  return mod.WatchBranches({ p: { id: "p 1", watchBranches: ["main"] }, canManage, reload: () => {} });
}

test("ORB-243 프로젝트 화면 감시 branch: 관리자는 쉼표로 여럿 바꾸고 PATCH 로 보낸다 - 그대로·빈 값이면 버튼 꺼짐", async () => {
  calls.length = 0;
  const same = watch(true);
  assert.equal(byType(same, "Input")[0]!.props.disabled, false);
  assert.equal(buttons(same)[0]!.props.disabled, true, "바뀐 게 없는데 버튼이 켜졌다");
  assert.equal(buttons(watch(true, [" , "]))[0]!.props.disabled, true, "빈 목록을 보낼 수 있다");
  const b = buttons(watch(true, ["master, develop "]))[0]!;
  assert.equal(b.props.disabled, false);
  await b.props.onAct();
  eq(calls.at(-1), { method: "PATCH", path: "/api/projects/p%201", body: { watchBranches: ["master", "develop"] } });
});

test("ORB-243 reject: 관리 권한이 없으면 감시 branch 칸·버튼이 꺼지고 이유가 보인다", () => {
  const tree = watch(false, ["master"]);
  assert.equal(byType(tree, "Input")[0]!.props.disabled, true);
  assert.equal(buttons(tree)[0]!.props.disabled, true);
  assert.match(text(tree), /감시 branch 는 전체 owner 와 이 프로젝트의 owner 만 바꿀 수 있어요/);
});

test("ORB-243 위임 보류가 감시 branch 때문이면 프로젝트 화면 길 - 다른 보류·프로젝트 모름은 길 없음", () => {
  const hold = "기본 브랜치(main)에서 커밋을 찾지 못했어요 - 저장소에 그 branch 가 없다면 프로젝트 화면에서 감시 branch 를 바꿔 주세요";
  assert.equal(setupLib.watchHoldHref(hold, "p 1"), "#/projects/p%201");
  assert.equal(setupLib.watchHoldHref("ESTOP", "p1"), null);
  assert.equal(setupLib.watchHoldHref(hold, null), null);
  eq(setupLib.parseWatchBranches(" main, ,develop"), ["main", "develop"]);
  // 맡기기 두 곳(일감 화면·일감 대화)이 같은 판정으로 길을 붙이고, 붙이기 알림은 지켜볼 가지를 보인다
  for (const f of ["pages/work.tsx", "components/work-chat.tsx"]) assert.match(readFileSync(new URL(`../../ui/src/${f}`, import.meta.url), "utf8").replaceAll("\r\n", "\n"), /watchHoldHref\(/, f);
  // ORB-272: 붙이기 알림 글은 lib/setup.ts 의 attachToast 로 옮겼다(다시 붙이기와 가르려고) - 처음 붙였으면 여전히 지켜볼 가지를 보인다
  assert.match(readFileSync(new URL("../../ui/src/components/create-dialogs.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n"), /const t = attachToast\(p\);/);
  assert.match(setupLib.attachToast({ name: "shop", watchBranches: ["main"] }).text, /^붙였어요: shop - 감시 branch main$/);
});

test("ORB-185 reject: 터널 실패·시간 초과는 내부 코드 대신 연결 안내로 보인다", () => {
  for (const c of ["TUNNEL_UNAVAILABLE", "HTTP_TIMEOUT"]) {
    assert.notEqual(deployErrorText(c), c);
    assert.doesNotMatch(deployErrorText(c), /권한|ExtendedRead/);
  }
});

test("ORB-184 구성원 칸: 관리자는 추가·역할 변경·빼기를 하고 요청 경로가 맞다", async () => {
  calls.length = 0;
  const tree = members(true, MEMBERS, ["approver"]);
  const bs = buttons(tree, true);
  const labels = bs.map(labelOf);
  assert.ok(labels.some((l) => /넣기/.test(l)), "넣기");
  assert.equal(labels.filter((l) => l === "바꾸기").length, 2);
  assert.equal(labels.filter((l) => l === "빼기").length, 2);
  // 새로 넣을 후보에는 이미 구성원인 사람이 없다.
  const pick = byType(tree, "NativeSelect").find((s) => s.props["aria-label"] === "넣을 사람")!;
  eq(kids(pick).map((o) => text(o)), ["새사람"]);
  await bs.find((b) => /넣기/.test(labelOf(b)))!.props.onAct();
  eq(calls.at(-1), { method: "PUT", path: "/api/projects/p%201/members/pe3", body: { role: "approver" } });
  const remove = bs.filter((b) => labelOf(b) === "빼기")[1]!;
  assert.ok(remove.props.confirm, "빼기는 확인창을 건다");
  await remove.props.onAct();
  eq(calls.at(-1), { method: "DELETE", path: "/api/projects/p%201/members/pe2" });
});

test("ORB-184 reject: 관리 권한이 없으면 구성원 입력·버튼 없이 목록만 보인다", () => {
  const tree = members(false);
  assert.equal(buttons(tree, true).length, 0);
  assert.equal(byType(tree, "NativeSelect", true).length, 0);
  assert.equal(byType(tree, "select", true).length, 0);
  const html = text(tree, true);
  assert.match(html, /주인/);
  assert.match(html, /결재자/);
  assert.match(html, /owner 만 바꿀 수 있어요/);
});

// ───────────── ORB-184 관측 일감 끝내기 ─────────────

test("ORB-184 incident 의 할 일은 사람이 끝(done)으로 옮길 수 있다", () => {
  eq(workNextOf({ status: "todo", kind: "incident" }), ["done", ...WORK_NEXT.todo!]);
});

test("ORB-184 reject: incident 가 아니거나 할 일이 아니면 끝으로 가는 길이 열리지 않는다", () => {
  for (const kind of ["task", "change", "inquiry", "routine", "alert"]) assert.equal(workNextOf({ status: "todo", kind }).includes("done"), false, kind);
  for (const status of ["backlog", "blocked", "cancelled", "in_progress"]) assert.equal(workNextOf({ status, kind: "incident" }).includes("done"), false, status);
  eq(WORK_NEXT.todo, ["backlog", "blocked", "cancelled"]); // 표는 그대로
  eq(workNextOf({ status: "in_review", kind: "incident" }), WORK_NEXT.in_review);
});

function workPage(w: Record<string, unknown>) {
  const mod = load("pages/work.tsx", "", {
    "@/hooks/use-api": apiOf({ "/api/work/w1": { id: "w1", title: "장애", body: "", projectId: "p1", projectName: "P", priority: "P2", version: 3, source: "local", externalRef: null, createdBy: "x", createdByName: "x", createdAt: "", assigneeAgentId: null, checkoutRunId: null, slaResolveBy: null, ...w }, "/api/work/w1/runs": undefined }),
    "@/lib/labels": { ...require_labels(), },
  });
  return mod.WorkItemPage({ id: "w1" });
}
function require_labels() {
  return { PRIORITY: { P2: { text: "높음", tone: "warn" } }, WORK: { todo: { text: "할 일" }, done: { text: "끝" }, backlog: { text: "백로그" }, blocked: { text: "막힘" }, cancelled: { text: "취소" } }, WORK_BOARD: [], WORK_KIND: { incident: "장애", task: "작업" }, OTHER_ACTOR: { observe: "모니터링" }, otherActorName, workNextOf };
}

test("ORB-184 incident 이슈 화면은 '끝으로' 버튼과 재오픈 안내를 보인다", async () => {
  calls.length = 0;
  const tree = workPage({ status: "todo", kind: "incident" });
  const done = buttons(tree).find((b) => /끝으로/.test(labelOf(b)));
  assert.ok(done, "끝으로 버튼");
  assert.equal(buttons(tree)[0], done, "끝이 맨 앞");
  assert.match(text(tree), /다시 나면 같은 이슈가 다시 열려요/);
  await done.props.onAct();
  eq(calls.at(-1), { method: "POST", path: "/api/work/w1/transition", body: { status: "done" } });
});

test("ORB-184 reject: 작업(task) 이슈 화면에는 끝으로 버튼도 재오픈 안내도 없다", () => {
  const tree = workPage({ status: "todo", kind: "task" });
  assert.equal(buttons(tree).some((b) => /끝으로/.test(labelOf(b))), false);
  assert.doesNotMatch(text(tree), /같은 이슈가 다시 열려요/);
});

// ───────────── ORB-185 깨진 ESTOP ─────────────

const estopMod = (role: string) => load("pages/heartbeat.tsx", "", { "@/lib/store": sessionOf(role) });
const estopProps = (over: Record<string, unknown>) => ({ on: true, broken: false, by: null, at: "2026-01-01T00:00:00Z", reason: null, problem: null, ...over });

test("ORB-185 깨진 ESTOP 을 풀 때 본 상태(seenBroken)를 함께 보낸다", async () => {
  calls.length = 0;
  const tree = estopMod("owner").EstopPanel({ estop: estopProps({ broken: true, at: null, brokenId: "b1" }), onChanged: () => {} });
  const release = buttons(tree)[0]!;
  const frozen = release.props.freeze();
  eq(frozen, { at: null, broken: true, brokenId: "b1" });
  assert.match(String(release.props.confirm), /읽지 못한 모두 멈춤 표시를 지우면/);
  await release.props.onAct(frozen);
  eq(calls.at(-1), { method: "POST", path: "/api/heartbeat/estop", body: { on: false, seenAt: null, seenBroken: true, seenBrokenId: "b1" } });
});

test("ORB-185 확인창이 열린 사이 ESTOP 상태(시각·깨짐)가 바뀌면 바뀌었다고 막는다", () => {
  const at = "2026-01-01T00:00:00Z";
  const release = buttons(estopMod("owner").EstopPanel({ estop: estopProps({ broken: true, at }), onChanged: () => {} }))[0]!;
  assert.equal(release.props.changed({ at, broken: true }), false);
  assert.equal(release.props.changed({ at, broken: false }), true, "깨짐 여부가 달라짐");
  assert.equal(release.props.changed({ at: "2026-02-02T00:00:00Z", broken: true }), true, "시각이 달라짐");
});

test("ORB-185 reject: 멀쩡한 ESTOP 을 풀 때는 seenBroken 을 싣지 않는다", async () => {
  calls.length = 0;
  const release = buttons(estopMod("owner").EstopPanel({ estop: estopProps({}), onChanged: () => {} }))[0]!;
  assert.doesNotMatch(String(release.props.confirm), /깨진/);
  await release.props.onAct(release.props.freeze());
  eq(calls.at(-1)?.body, { on: false, seenAt: "2026-01-01T00:00:00Z" });
});

test("ORB-185 reject: owner 가 아니면 다시 돌리기 버튼이 없다", () => {
  const tree = estopMod("approver").EstopPanel({ estop: estopProps({ broken: true }), onChanged: () => {} });
  assert.equal(buttons(tree).length, 0);
  assert.match(text(tree), /owner 만 할 수 있어요/);
});

// ───────────── ORB-185 docker 엔진 배지 ─────────────

test("ORB-185 격리 배지는 docker 엔진이 확인됐을 때만 뜬다", () => {
  const { unattendedTone } = estopMod("owner");
  const iso = { ok: true, isolated: true, allowLocal: false, reason: "" };
  assert.equal(unattendedTone(iso, true).text, "격리 실행 환경에서 무인 실행");
  assert.equal(unattendedTone(iso, true).tone, "ok");
  const bad = unattendedTone(iso, false);
  assert.equal(bad.tone, "warn");
  assert.match(bad.text, /docker 엔진이 안 돼요/);
  const unknown = unattendedTone(iso, null);
  assert.equal(unknown.tone, "muted");
  assert.match(unknown.text, /docker 엔진 확인 전/);
});

test("ORB-185 reject: 엔진 값이 없거나 거짓이면 '격리 실행 환경에서 무인 실행' 이라 말하지 않는다 · 격리 아닌 쪽은 그대로", () => {
  const { unattendedTone } = estopMod("owner");
  const iso = { ok: true, isolated: true, allowLocal: false, reason: "" };
  for (const engine of [false, null, undefined]) {
    const badge = unattendedTone(iso, engine);
    assert.notEqual(badge.tone, "ok");
    assert.doesNotMatch(badge.text, /격리 (?:실행 환경|장소)에서 무인 실행/);
  }
  assert.equal(unattendedTone({ ok: true, isolated: false, allowLocal: true, reason: "" }, true).text, "이 PC 무인 실행 허용(격리 아님)");
  assert.equal(unattendedTone({ ok: false, isolated: false, allowLocal: false, reason: "" }, null).text, "무인 실행 꺼짐 · 변경은 알림만");
});

// ───────────── ORB-185 계속 멈춤 뒤 예산 안내 ─────────────

const policy = (openIncident: Record<string, unknown> | null) => ({ id: "b1", metric: "usd", window: "month", windowKey: "2026-11", windowEnd: "2026-12-01T00:00:00Z", scopeName: "전체", limit: 10, unlimited: false, softPct: 80, hardStop: true, version: 1, used: 10, remaining: 0, state: "hard", unpriced: 0, unknownUsage: 0, unsettledRuns: 0, subscription: 0, openIncident });
function budgetNotice(p: Record<string, unknown>) {
  const mod = load("pages/budget.tsx", "\nexport { PolicyCard };", {
    "@/lib/store": sessionOf("owner"),
    "@/lib/format": format,
  }, [""]);
  return mod.PolicyCard({ p, canEdit: false, reload: () => {} });
}

test("ORB-185 계속 멈춤으로 적용된 뒤에는 그 문장만 보이고 카드로 가라는 안내·링크가 없다", () => {
  const note = "계속 멈춤으로 정했어요 - 창이 끝나는 2026-12-01 에 다시 열려요.";
  const tree = budgetNotice(policy({ id: "i1", approvalId: "ap1", approvalStatus: "applied", openedAt: "x", keptStoppedNote: note }));
  const html = text(tree);
  assert.match(html, /계속 멈춤으로 정했어요/);
  assert.doesNotMatch(html, /카드에서 한도를 올리고/);
  assert.doesNotMatch(html, /카드로 가기/);
  assert.equal(byType(tree, "a").length, 0);
});

test("ORB-185 reject: 계속 멈춤 문장이 없으면(접수만·열린 카드) 옛 안내와 카드 링크가 그대로다", () => {
  for (const keptStoppedNote of [null, undefined]) {
    const tree = budgetNotice(policy({ id: "i1", approvalId: "ap1", approvalStatus: "answered", openedAt: "x", keptStoppedNote }));
    const html = text(tree);
    assert.match(html, /카드에 답하고 적용해야 다시 시작해요/);
    assert.match(html, /카드로 가기/);
    assert.equal(byType(tree, "a")[0]?.props.href, "#/approvals/ap1");
  }
});

// ───────────── ORB-185 배포 오류 번역 ─────────────

const CODES = ["JENKINS_UNREACHABLE", "JOB_CONFIG_UNVERIFIED", "AUTH_REJECTED", "PERMISSION_DENIED_OR_TOKEN_REVOKED", "CREDENTIALS_MISSING", "CREDENTIALS_UNAVAILABLE", "VAULT_UNAVAILABLE", "RESERVED_PARAMETER_UNDECLARED", "TRANSPORT_OUTCOME_UNKNOWN"];

test("ORB-185 배포 오류 코드는 서로 다른 한국어 문장이 되고 코드 글자는 화면에 나오지 않는다", () => {
  const out = CODES.map((c) => deployErrorText(c));
  assert.equal(new Set(out).size, CODES.length, "문장이 서로 다름");
  for (const [i, s] of out.entries()) {
    assert.ok(!s.includes(CODES[i]!), `${CODES[i]} 코드 글자가 문장에 남음`);
    assert.notEqual(s, CODES[i]);
  }
});

test("ORB-185 연결 실패 문구에는 권한 이야기가 없고, 권한을 말하는 문장은 권한 코드 하나뿐이다", () => {
  assert.doesNotMatch(deployErrorText("JENKINS_UNREACHABLE"), /권한|ExtendedRead/);
  assert.match(deployErrorText("PERMISSION_DENIED_OR_TOKEN_REVOKED"), /권한/);
  for (const c of CODES.filter((x) => x !== "PERMISSION_DENIED_OR_TOKEN_REVOKED")) assert.doesNotMatch(deployErrorText(c), /ExtendedRead/, c);
  assert.match(deployErrorText("CREDENTIALS_MISSING"), /비어 있어요/);
  assert.notEqual(deployErrorText("JENKINS_UNREACHABLE"), deployErrorText("CREDENTIALS_MISSING"));
});

test("ORB-185 'CODE: 설명' 은 설명만 보인다", () => {
  assert.equal(deployErrorText("JOB_CONFIG_UNVERIFIED: 대상 확인을 먼저 해 주세요"), "대상 확인을 먼저 해 주세요");
  assert.equal(deployErrorText("JOB_CONFIG_UNVERIFIED: 대상의 연결 방식 정체를 먼저 확인해 주세요"), "대상의 연결 방식 정체를 먼저 확인해 주세요");
});

test("ORB-185 reject: 표에 없는 글자는 바꾸지 않는다(원문 그대로)", () => {
  for (const s of ["SOMETHING_NEW_CODE", "QUEUE_NOT_A_REAL_CODE", "다른 곳에서 먼저 고쳤다 - 새로 읽고 다시 하세요", "NOT_FOUND: 없다", "", "요청 실패(500)"]) assert.equal(deployErrorText(s), s);
});

test("ORB-185 ApiError 가 메시지만 번역하고 code·status 는 그대로 둔다", () => {
  const e = new ApiError(502, { message: "JENKINS_UNREACHABLE", code: "BAD_GATEWAY" });
  assert.equal(e.message, deployErrorText("JENKINS_UNREACHABLE"));
  assert.equal(e.code, "BAD_GATEWAY");
  assert.equal(e.status, 502);
  assert.equal(new ApiError(404, { message: "없는 이슈예요", code: "NOT_FOUND" }).message, "없는 이슈예요");
  assert.equal(new ApiError(500).message, "요청 실패(500)");
});

test("ORB-185 배포 기록의 reason 칸도 같은 번역을 지난다", () => {
  const mod = load("components/deploy.tsx", "", {
    "@/lib/store": sessionOf("approver"),
    "@/hooks/use-directory": { useDir: () => dirOf({ personName: () => "사람" }) },
    "@/lib/deploy-text": { appVerificationText, deployErrorText, deploymentView, failureHelp }, // ORB-317 옛 '실측 대기' 떼기
    "@/lib/run-text": runText, // ORB-255: 이유 문장은 run-text 의 deployReasonLine 이 deployErrorText 로 만든다(코드는 보조 표지 CodeHint 로만)
  });
  const d = (reason: string) => ({ id: "d1", status: "failed", reason, queueId: null, buildNumber: null, appVerification: "", updatedAt: "t", lockReleased: null });
  const html = text(mod.DeploymentStatus({ d: d("JENKINS_UNREACHABLE"), reload: () => {} }));
  assert.match(html, /Jenkins 에 연결하지 못했어요/);
  assert.doesNotMatch(html, /JENKINS_UNREACHABLE/);
  assert.match(text(mod.DeploymentStatus({ d: d("COMMIT_NOT_ON_REMOTE"), reload: () => {} })), /원격에 올라가지 않은 커밋/);
});

test("ORB-356 publickey failure renders cause, repair and fresh-card link without console; unknown keeps Jenkins guidance", () => {
  const beforeCalls = calls.length;
  const mod = load("components/deploy.tsx", "", {
    "@/lib/store": sessionOf("approver"),
    "@/hooks/use-directory": { useDir: () => dirOf() },
    "@/lib/deploy-text": { appVerificationText, deployErrorText, deploymentView, failureHelp },
    "@/lib/run-text": runText,
  });
  const d = { id: "d1", projectId: "p1", status: "failed", reason: "JENKINS_FAILURE", queueId: 7, buildNumber: 42, appVerification: "",
    jenkinsBuildUrl: "https://jenkins.example/job/release/42/", repositoryKeysUrl: "https://github.com/team/app/settings/keys", failure: { kind: "repository-access" } };
  const tree = mod.DeploymentStatus({ d, reload: () => {} });
  const rendered = text(tree);
  assert.match(rendered, /Jenkins 가 저장소를 못 읽어요/);
  assert.match(rendered, /SSH 공개 키.*배포 키/);
  assert.match(rendered, /새 배포 카드 받기/);
  assert.equal(byType(tree, "pre").length, 0);
  const legacy = text(mod.DeploymentStatus({ d: { ...d, failure: { ...d.failure, console: "opaque-job-only-value" } }, reload: () => {} }));
  assert.doesNotMatch(legacy, /opaque-job-only-value|가린 Jenkins 콘솔/);
  assert.ok(byType(tree, "a").some(n => n.props.href === d.jenkinsBuildUrl));
  assert.ok(byType(tree, "a").some(n => n.props.href === d.repositoryKeysUrl));
  assert.equal(calls.length, beforeCalls, "render must not resend the deployment");
  const unknown = text(mod.DeploymentStatus({ d: { ...d, failure: { kind: "unknown" } }, reload: () => {} }));
  assert.match(unknown, /Jenkins 의 빌드 기록을 확인/); assert.doesNotMatch(unknown, /SSH 공개 키/);
});

test("ORB-184 reject: 서버가 아는 리뷰 이름(reviewBrainKnown true·null)에는 '찾지 못함' 을 붙이지 않는다", () => {
  for (const known of [true, null]) assert.doesNotMatch(text(editorOf({ reviewBrain: "codex-review" }, { ...BRAINS, reviewProfiles: [] }, [], known)), /찾지 못함/);
});

// ───────────── ORB-272 만들기 창 두 탭의 기본 프로젝트 ─────────────

function agentForm(role: string, preset: Record<string, string> = {}) {
  const mod = load("components/create-dialogs.tsx", "\nexport { CreateBody };", {
    "@/hooks/use-api": apiOf({ "/api/brains": { brains: [{ name: "fake", label: "가짜" }], reviewProfiles: [] } }),
    "@/hooks/use-directory": { useDir: () => dirOf({ projects: [{ id: "p1", name: "다른 레인 프로젝트" }, { id: "p2", name: "내 프로젝트" }] }) }, // 여럿일 때의 약속(ORB-272). 꼭 하나일 때는 미리 고른다 - bm-w8-fixes.test.ts
    "@/lib/labels": { MODE: {}, ROLE: { lead: "담당", builder: "구현" }, WORK_KIND: {}, BRAIN_KIND: {} },
    "@/lib/brains": brainsLib,
    "@/lib/clarify": clarifyLib,
    "@/lib/setup": setupLib,
    "@/lib/store": sessionOf(role),
  });
  const form = byType(mod.CreateBody({ kind: "agent", preset }), "SpecForm")[0]!;
  return { fields: form.props.fields as { name: string; value?: string; options?: [string, string][] }[], blockWhy: form.props.blockWhy as (v: Record<string, string | boolean>) => string | null };
}

test("ORB-272 S004: 양식 탭도 프로젝트 기본은 '없음' - 말없이 첫 프로젝트로 잡지 않고, 담당이면 프로젝트를 고를 때까지 「만들기」가 꺼진다", () => {
  // 관리하는 프로젝트가 있는 사람 화면은 하네스 권한 대역 밖이라 owner 로 그리고, owner 아닌 쪽 판정은 순수 함수로 본다
  assert.equal(clarifyLib.agentFormWhy({ role: "builder", projectId: "" }, false), "프로젝트를 골라 주세요 - 프로젝트 없는 에이전트(전사)는 전체 owner 만 만들 수 있어요");
  assert.match(clarifyLib.agentFormWhy({ role: "lead", projectId: "" }, false)!, /담당은/);
  assert.equal(clarifyLib.agentFormWhy({ role: "builder", projectId: "p1" }, false), null);
  for (const role of ["owner"]) {
    const f = agentForm(role);
    const pid = f.fields.find((x) => x.name === "projectId")!;
    assert.equal(pid.value, "", `${role}: 양식 탭이 첫 프로젝트로 잡혔다`);
    assert.equal(JSON.stringify(pid.options![0]), JSON.stringify(["", role === "owner" ? "없음(전사)" : "프로젝트를 고르세요"]));
    assert.equal(f.fields.find((x) => x.name === "role")!.value, "lead", "시험 전제: 역할 기본은 담당");
    // 두뇌는 목록에 있는 것으로 고른 채 프로젝트 판정만 본다(두뇌 빈 값 막기는 ORB-312 - orb195·orb312 시험)
    const brain = "fake";
    assert.match(f.blockWhy({ role: "lead", projectId: "", brain })!, /담당은 맡을 프로젝트를 골라야 해요/);
    assert.equal(f.blockWhy({ role: "lead", projectId: "p1", brain }), null);
    assert.equal(f.blockWhy({ role: "builder", projectId: "", brain }), role === "owner" ? null : "프로젝트를 골라 주세요 - 프로젝트 없는 에이전트(전사)는 전체 owner 만 만들 수 있어요");
  }
  // 프로젝트 화면에서 연 창(preset)은 그 프로젝트 그대로
  assert.equal(agentForm("owner", { projectId: "p1" }).fields.find((x) => x.name === "projectId")!.value, "p1");
  // 설명 탭도 같은 기본(preset 없으면 '')
  assert.match(readFileSync(new URL("../../ui/src/components/create-dialogs.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n"), /<AgentBuilder\n\s+projectId=\{preset\.projectId \?\? ""\}/);
  // 꺼진 이유는 버튼 아래 한 줄로, Enter 로도 보내지 않는다
  const sf = readFileSync(new URL("../../ui/src/components/spec-form.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(sf, /disabled=\{busy \|\| why !== null\} aria-describedby=/);
  assert.match(sf, /if \(pending\.current \|\| why !== null\) return;/);
});
