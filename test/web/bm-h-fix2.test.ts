// 리뷰 2차 고침 fix2-GH(홈·첫 세팅·만들기 창) — H-1·PINT-3·H-7(일을 시작하는 방식·담당 역할 글), H-4(첫 세팅 끝 안내), H-5(담당 없음 줄), H-6(역할 원값 표지).
// 진짜 create-dialogs.tsx·first-setup.tsx 를 esbuild 로 바꿔 vm 에서 그린다(React 없음) — 함수 컴포넌트는 펼쳐 그리고, 공용 부품은 이름만 남긴다.
// 막혀야 하는 것: 서버가 하는 일과 다른 화면 글(바로 시작이 담당만 효과 있다고 하기·사람이 만든 이슈면 다 바로 시작한다고 하기·스위치가 꺼져도 담당이 이슈를 가져온다고 하기),
// 모델·예산이 남았는데 '첫 세팅이 끝났어요', 프로젝트를 바꿨는데 처음 프로젝트 기준의 '담당이 없어요', 역할 값에 '원인 코드' 툴팁.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as labels from "../../ui/src/lib/labels.ts";
import * as setup from "../../ui/src/lib/setup.ts";
import * as brains from "../../ui/src/lib/brains.ts";
import * as plain from "../../ui/src/lib/plain.ts";

type Node = { type: any; props: Record<string, any>; children: unknown[] };
const src = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const loose = new Proxy({}, { get: (_, k) => (k === "__esModule" ? false : String(k)) });
const jsx = (type: unknown, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children });

function load(file: string, mocks: Record<string, unknown>, extra = "") {
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(src(`ui/src/${file}`) + extra, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment", jsx,
    require: (name: string) => mocks[name] ?? loose,
  });
  return module.exports;
}
/** 그린 나무를 펼친다 — 함수 컴포넌트는 불러 그리고, 노드 목록으로. */
function flat(v: any, out: Node[] = []): Node[] {
  if (Array.isArray(v)) { v.forEach((x) => flat(x, out)); return out; }
  if (!v || typeof v !== "object" || !("children" in v)) return out;
  if (typeof v.type === "function") return flat(v.type({ ...v.props, children: v.children }), out);
  out.push(v);
  v.children.forEach((x: unknown) => flat(x, out));
  return out;
}
const textOf = (v: any): string => {
  if (v === null || v === undefined || typeof v === "boolean") return "";
  if (Array.isArray(v)) return v.map(textOf).join("");
  if (typeof v === "object" && "children" in v) return typeof v.type === "function" ? textOf(v.type({ ...v.props, children: v.children })) : v.children.map(textOf).join("");
  return String(v);
};

// ── H-1·PINT-3·H-7: 서버 사실 ──
// (가) 스스로 가져오기는 리드만: reconcile.ts pickupProject `if (!lead.autoPickup) return;` · (나) 리드가 집은 이슈는 pickupWorker(맡은 에이전트)로 일꾼을 부르고
// start-card.ts 일꾼은 그 에이전트의 autoStart 를 본다 · (다) autoStartSource 는 approver·owner 가 Orbit 에서 만든 local 이슈만 · (라) 집기는 담당을 바꾸지 않는다.
test("리뷰 H-1·PINT-3·H-7 서버가 하는 일 그대로 - 근거 코드가 그대로 있다", () => {
  const rec = src("src/heartbeat/reconcile.ts");
  assert.match(rec, /function pickupProject\([^)]*\): void \{\n\s*if \(!lead\.autoPickup\) return;/, "(가)·(라) 스스로 가져오기는 리드가 스위치를 켰을 때만");
  assert.match(rec, /worker\(app, \{ agentId: pickupWorker\(agent, work\), pickedBy: agent\.id/, "(나) 리드가 집은 이슈의 일꾼은 맡은 에이전트");
  assert.match(src("src/heartbeat/pickup-scope.ts"), /export const pickupWorker = \(lead: Agent, w: Pick<WorkItem, "assigneeAgentId">\): string => w\.assigneeAgentId \?\? lead\.id;/);
  const sc = src("src/delegate/start-card.ts");
  assert.match(sc, /const agent = getAgent\(app, r\.agentId\);[\s\S]{0,400}if \(agent\.autoStart && src\.ok\)/, "(나) 바로 시작은 그 에이전트의 설정");
  assert.match(sc, /if \(!canApprove\(app, w\.createdBy\.slice\("person:"\.length\), w\.projectId\)\) return \{ ok: false/, "(다) 만든 사람이 approver·owner 여야");
});

test("리뷰 H-1·PINT-3·H-7 화면 글이 서버 사실과 같다 - 짧은 해요체, 문장 속 역할 원값 없음", () => {
  const { START_MODE, ROLE_DOES } = setup;
  const P = labels.WORK_START_LABELS.pickup;
  // (가) 스스로 가져오기만 '담당 에이전트만'
  assert.match(START_MODE.pickupHint, /담당 에이전트만 작동하는 설정이에요/); // ORB-432: '효과' → '작동'(카드 답의 효력과 섞지 않음)
  assert.match(START_MODE.notLead, /스스로 가져오기는 담당에게만 작동해요/);
  // (나) 바로 시작은 담당이 아니어도 효과가 있다 - '효과가 없어요'·'담당 에이전트만'이라고 하지 않는다
  assert.doesNotMatch(START_MODE.notLead, /작동하지 않아요|효과가 없어요/);
  assert.match(START_MODE.notLead, /바로 시작은 이 에이전트가 담당의 직속일 때, 담당이 이 에이전트의 이슈를 가져오면 작동해요/); // 서버 pickupCovers: 담당 없음·담당 자신·담당의 직속이 맡은 이슈만 가져간다
  assert.doesNotMatch(START_MODE.startHint, /담당 에이전트만/);
  assert.match(START_MODE.startHint, /그 이슈를 맡은 에이전트\(담당 자신이나 담당의 직속\)의 이 설정으로 정해요/);
  // (다) 결정 권한이 있는 사람이 만든 이슈만 · 그 밖(트래커 포함)은 승인
  assert.match(START_MODE.startHint, /Orbit 에서 결정 권한이 있는 사람이 만든 이슈만 바로 시작하고, 그 밖의 이슈\(트래커에서 가져온 것 포함\)는 승인을 물어요\./);
  assert.doesNotMatch(START_MODE.startHint, /사람이 만든 이슈만 바로 시작하고, 트래커/, "옛 글 - 만든 사람의 결정 권한 조건이 빠졌다");
  // (라) 담당이 이슈를 가져오는 것은 스위치를 켰을 때만 · 나누지 않는다(담당은 바꾸지 않는다)
  assert.match(ROLE_DOES.lead!, new RegExp(`^프로젝트마다 한 명인 대표예요\\. '${P}'를 켜면 '할 일' 이슈를 가져와 직접 하거나, 직속 에이전트가 맡은 이슈는 그 에이전트가 하게 해요\\.$`));
  assert.doesNotMatch(ROLE_DOES.lead!, /나눠요/);
  // 쉬운 말 규칙: 긴 줄표 없음 · 역할 원값은 문장 속에 없다(줄 끝 표지로)
  for (const t of [START_MODE.pickup, START_MODE.start, START_MODE.pickupHint, START_MODE.startHint, START_MODE.notLead, ROLE_DOES.lead!, setup.ROLE_LEAD_DEFAULT_WHY]) {
    assert.doesNotMatch(t, /—/, t);
    assert.doesNotMatch(t, /\b(lead|builder|reviewer|qa|ops|approver|owner|autoPickup|autoStart)\b/, `문장 속 원값: ${t}`);
  }
});

test("ORB-402 좁은 에이전트 양식에서 만들기가 꺼진 이유와 제출 단추가 붙는다", () => {
  const { SpecForm } = load("components/spec-form.tsx", {
    react: { useId: () => "form", useState: (v: unknown) => [typeof v === "function" ? v() : v, () => {}], useRef: (current: unknown) => ({ current }) },
    cn: { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") },
  });
  for (const whyBeforeSubmit of [true, false]) {
    const tree = SpecForm({ fields: [], blockWhy: () => "모델을 골라 주세요", whyBeforeSubmit });
    const footer = tree.children.at(-1);
    const controls = footer.children.filter((n: Node | undefined) => n?.props?.id === "form-why" || n?.props?.type === "submit");
    assert.deepEqual(Array.from(controls, (n: Node) => n.type), whyBeforeSubmit ? ["p", "Button"] : ["Button", "p"]);
    const submit = controls.find((n: Node) => n.type === "Button");
    assert.equal(submit.props.disabled, true);
    assert.equal(submit.props["aria-describedby"], "form-why");
  }
});

// ── 만들기 창(create-dialogs.tsx) ──
function dialogs() {
  return load("components/create-dialogs.tsx", {
    "@/lib/setup": setup, "@/lib/labels": labels, "@/lib/brains": brains, "@/lib/plain": plain,
    react: { useState: (v: unknown) => [v, () => {}], useEffect() {} },
  });
}
const dirWith = (agents: unknown[]) => ({ projects: [{ id: "p1", name: "shop" }, { id: "p2", name: "pay" }], agents, brains: [], reviewProfiles: [], reviewProfilesError: false, owner: true }) as any;

test("리뷰 H-5 '이 프로젝트에 아직 담당이 없어요'는 칸에서 지금 고른 프로젝트로 판단한다", () => {
  const { agentFields } = dialogs();
  // p2 에는 담당이 있고 p1 에는 없다 · 은퇴한 담당은 담당이 아니다
  const d = dirWith([{ id: "a2", name: "pay-lead", role: "lead", projectId: "p2", status: "active" }, { id: "a1", name: "old", role: "lead", projectId: "p1", status: "retired" }]);
  const fields = agentFields({ projectId: "p1" }, d);
  const project = fields.find((f: any) => f.name === "projectId");
  const role = fields.find((f: any) => f.name === "role");
  const note = (v: string) => textOf(project.pick(v, () => {}));
  assert.equal(note("p1"), setup.ROLE_LEAD_DEFAULT_WHY, "창을 연 프로젝트(담당 없음)");
  assert.equal(note("p2"), "", "담당이 있는 프로젝트로 바꿨는데 '아직 담당이 없어요'가 남았다");
  assert.equal(note(""), "", "프로젝트를 고르지 않았는데 '담당이 없어요'");
  // 창을 담당이 있는 프로젝트로 열고 담당 없는 프로젝트로 바꿔도 지금 값으로
  assert.equal(textOf(agentFields({ projectId: "p2" }, d).find((f: any) => f.name === "projectId").pick("p1", () => {})), setup.ROLE_LEAD_DEFAULT_WHY);
  // 역할 칸 설명 줄은 창을 연 순간의 프로젝트를 보지 않는다
  assert.doesNotMatch(textOf(role.pick("lead", () => {})), /아직 담당이 없/);
  assert.doesNotMatch(src("ui/src/components/create-dialogs.tsx"), /leadDefault|preset\.projectId === undefined && preset\.projectId !== ""|const leadMissing = preset\.projectId/);
});

test("리뷰 H-6 역할 원값 표지의 툴팁은 '역할 원값' - 원인 코드 안내가 아니다(만들기 창·에이전트 초안 카드)", () => {
  const { agentFields } = dialogs();
  const role = agentFields({}, dirWith([])).find((f: any) => f.name === "role");
  for (const r of Object.keys(labels.ROLE)) {
    const hints = flat(role.pick(r, () => {})).filter((n) => n.type === "CodeHint");
    assert.equal(hints.length, 1, `${r}: 원값 표지는 줄 끝 하나`);
    assert.equal(hints[0]!.props.code, r);
    assert.equal(hints[0]!.props.title, "역할 원값", `${r}: 역할 값에 원인 코드 툴팁`);
    // 담당이 아니면 두 선택이 언제 효과가 있는지 말한다(효과가 없다고 하지 않는다)
    const line = textOf(role.pick(r, () => {}));
    if (r === "lead") assert.doesNotMatch(line, /담당에게만 작동해요|담당만 효과가 있어요/);
    else assert.ok(line.includes(setup.START_MODE.notLead), r);
  }
  assert.match(src("ui/src/components/agent-builder.tsx"), /\{ROLE\[value\]\}\n\s*<CodeHint code=\{value\} title="역할 원값" \/>/);
  // 공용 부품 기본값(원인 코드 안내)은 그대로 - 원인 코드 쓰는 곳은 바뀌지 않는다
  assert.match(src("ui/src/components/common.tsx"), /export function CodeHint\(\{ code, className, title = "원인 코드 - 문의할 때 알려 주세요" \}/);
});

// ── 첫 세팅 끝 안내(first-setup.tsx SetupDone) ──
test("리뷰 H-4 setupDoneTitle - 모델이 없거나 예산이 아직(todo·unknown)이면 '끝났어요'라고 하지 않고 남은 것을 말한다", () => {
  const t = setup.setupDoneTitle;
  assert.deepEqual(t({ models: 1, budget: "done" }), { title: "첫 세팅이 끝났어요", left: [] });
  assert.deepEqual(t({ models: 1, budget: "todo" }), { title: "첫 세팅이 거의 끝났어요 - 예산이 남았어요", left: ["budget"] });
  assert.deepEqual(t({ models: 1, budget: "unknown" }), { title: "첫 세팅이 거의 끝났어요 - 예산이 남았어요", left: ["budget"] }, "못 읽음은 '됨'이 아니다");
  assert.deepEqual(t({ models: 0, budget: "done" }), { title: "첫 세팅이 거의 끝났어요 - 모델이 남았어요", left: ["model"] });
  assert.deepEqual(t({ models: null, budget: "done" }), { title: "첫 세팅이 거의 끝났어요 - 모델이 남았어요", left: ["model"] }, "모델 목록을 못 읽었는데 '끝났어요'");
  assert.deepEqual(t({ models: 0, budget: "todo" }), { title: "첫 세팅이 거의 끝났어요 - 모델·예산이 남았어요", left: ["model", "budget"] });
  // 읽는 중이면 단정하지 않는다
  assert.equal(t({ models: undefined, budget: "done" }).title, "첫 세팅을 확인하는 중이에요");
  assert.equal(t({ models: 1, budget: undefined }).title, "첫 세팅을 확인하는 중이에요");
  assert.deepEqual(t({ models: undefined, budget: "todo" }).left, ["budget"], "읽는 중인 것이 있어도 이미 남은 것은 말한다");
});

function setupDone(o: { brains?: unknown; brainsError?: boolean; budget?: unknown; budgetError?: boolean }) {
  const dir = { ready: true, agents: [{ id: "a1", name: "shop-lead", role: "lead", projectId: "p", status: "active" }], projects: [{ id: "p", name: "shop", archived: false, repos: [{}] }], work: [], workLoaded: true };
  const api = (data: unknown, error: boolean) => ({ data: error ? undefined : data, error: error ? new Error("x") : null, loading: false, reload() {} });
  const mod = load("components/first-setup.tsx", {
    "@/lib/setup": setup, "@/lib/brains": brains, "@/lib/plain": plain,
    react: { useState: (v: unknown) => [v, () => {}], useEffect() {}, useCallback: (f: unknown) => f },
    "@/hooks/use-directory": { useDir: () => dir },
    "@/hooks/use-permit": { usePermit: () => ({ whyCreate: () => null }) },
    "@/hooks/use-api": { useApi: (p: string) => (p === "/api/brains" ? api(o.brains, o.brainsError === true) : api(o.budget, o.budgetError === true)) },
    "@/lib/store": { openCreate() {}, bumpChange() {}, sessionStore: { get: () => null }, useStore: () => null },
  });
  const tree = mod.SetupDone({ brains: api(o.brains, o.brainsError === true) });
  const nodes = flat(tree);
  return { title: String(tree.props.title), hrefs: nodes.filter((n) => n.type === "a").map((n) => n.props.href), nodes };
}
const oneBrain = { brains: [{ name: "claude", kind: "claude-code" }] };
const budgetSet = { unset: { global: false, projects: [] }, policies: [{ scope: "global", metric: "runs", window: "day", limit: 30, unlimited: false }] };
const budgetUnset = { unset: { global: true, projects: ["p"] }, policies: [] };

test("리뷰 H-4 첫 세팅 끝 안내 - 남은 것이 있으면 그 화면으로 가는 길, 다 됐으면 예전 그대로", () => {
  const done = setupDone({ brains: oneBrain, budget: budgetSet });
  assert.equal(done.title, "첫 세팅이 끝났어요");
  assert.equal(done.hrefs.includes("#/budget") || done.hrefs.includes("#/brains"), false, "다 됐는데 남은 일 길");
  const noBudget = setupDone({ brains: oneBrain, budget: budgetUnset });
  assert.equal(noBudget.title, "첫 세팅이 거의 끝났어요 - 예산이 남았어요");
  assert.ok(noBudget.hrefs.includes("#/budget"), "예산이 남았는데 예산 화면으로 가는 길이 없다");
  assert.equal(noBudget.hrefs.includes("#/brains"), false);
  const budgetFail = setupDone({ brains: oneBrain, budgetError: true });
  assert.notEqual(budgetFail.title, "첫 세팅이 끝났어요", "예산을 못 읽었는데 '끝났어요'");
  assert.ok(budgetFail.hrefs.includes("#/budget"));
  const noModel = setupDone({ brains: { brains: [] }, budget: budgetSet });
  assert.equal(noModel.title, "첫 세팅이 거의 끝났어요 - 모델이 남았어요");
  assert.ok(noModel.hrefs.includes("#/brains"), "모델이 없는데 모델 화면으로 가는 길이 없다");
  // 다음 할 일(이슈 만들기·에이전트)은 그대로 있다
  assert.ok(noBudget.hrefs.includes("#/org"));
  // 안내를 언제 보일지(setupDone)는 바꾸지 않았다 - 모델·예산을 판정에 넣지 않는다
  assert.match(src("ui/src/lib/setup.ts"), /return d\.ready && d\.workLoaded === true && d\.agents\.length > 0 && d\.projects\.some\(\(p\) => !p\.archived\) && d\.work\.length === 0;/);
});
