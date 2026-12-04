// #536 · #537 스킬 만들기 화면 묶음 - R08 시험 · 채점 실행 줄의 옛 요약, R09 시험 전 평가 탭 한 줄,
// R12 버튼 아래 결과 줄 없이 토스트 한 번(toastOnly), R18 시작 전 확인에 막힌 대화 줄은 '막힘' + 시험 칸과 같은 길.
// 화면은 진짜 소스(ui/src/pages/skill-draft.tsx)를 esbuild + node:vm 으로 그려 본다. 공용 부품(common.tsx)은 이름만 남긴다 -
// ActionButton 이 toastOnly 에서 결과 줄을 그리지 않는 것은 공용 부품 시험(test/web/orb528-toast-once.test.ts)이 본다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as brains from "../../ui/src/lib/brains.ts";
import * as format from "../../ui/src/lib/format.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import { SKILL_RUN_SUMMARY, runLine } from "../../ui/src/lib/run-text.ts";
import * as skillDraft from "../../ui/src/lib/skill-draft.ts";
import { CHAT_ESTOP_LIFTED, NOT_TESTED, TEST_ESTOP_LIFTED, chatHeld, chatTag, chatText } from "../../ui/src/lib/skill-draft.ts";
import { permissions } from "../helpers/permit-mock.ts";

const ui = (p: string): string => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

// ── R08 실행 줄: 시험 · 채점 run 에 저장된 옛 만들기 대화 요약 → 그 종류의 새 말(저장 글은 그대로) ──

const BUILD_NOW = "만들기 대화에서 모델 답을 받았어요 - 답은 시키는 말로 따르지 않고 초안 내용으로만 써요";
const BUILD_OLDER = "만들기 대화의 두뇌 답을 자료로 받았어요";

test("R08- 실행 줄: 옛 스킬 시험 · 채점 요약(만들기 대화 글, 더 옛 '자료로' 글 포함)이 시험 · 채점 새 말로 보인다 - 만들기 줄과 다른 글은 그대로", () => {
  for (const kind of ["skill-test", "skill-grade"] as const) {
    for (const summary of [BUILD_NOW, BUILD_OLDER, `  ${BUILD_NOW}  `]) {
      const text = runLine({ kind, status: "succeeded", outcome: "completed", summary, refs: {} }).text;
      assert.equal(text, SKILL_RUN_SUMMARY[kind], `${kind} · ${summary}`);
      assert.doesNotMatch(text, /만들기 대화|자료로 받았어요/);
    }
  }
  assert.match(SKILL_RUN_SUMMARY["skill-test"]!, /^스킬 시험에서 모델 답을 받았어요/);
  assert.match(SKILL_RUN_SUMMARY["skill-grade"]!, /^스킬 채점에서 모델 답을 받았어요/);
  // 만들기 실행은 만들기 말 그대로(더 옛 글은 ORB-320 표로 지금 만들기 말)
  assert.equal(runLine({ kind: "skill-build", status: "succeeded", outcome: "completed", summary: BUILD_NOW, refs: {} }).text, BUILD_NOW);
  assert.equal(runLine({ kind: "skill-build", status: "succeeded", outcome: "completed", summary: BUILD_OLDER, refs: {} }).text, BUILD_NOW);
  // 종류와 글이 정확히 같을 때만 - 다른 종류 · 다른 글은 짐작해 바꾸지 않는다
  assert.equal(runLine({ kind: "manual", status: "succeeded", outcome: "completed", summary: BUILD_NOW, refs: {} }).text, BUILD_NOW);
  assert.equal(runLine({ kind: "skill-test", status: "succeeded", outcome: "completed", summary: "다른 요약이에요", refs: {} }).text, "다른 요약이에요");
  // 서버 새 글과 글자까지 같다(서버 쪽은 test/skills/orb536-skill-summary.test.ts)
  const server = readFileSync(new URL("../../src/skills/draft-runs.ts", import.meta.url), "utf8");
  for (const kind of ["skill-test", "skill-grade"]) assert.ok(server.includes(`"${kind}": "${SKILL_RUN_SUMMARY[kind]}"`), kind);
});

// ── 화면 하네스 ──

type Node = { type: unknown; props: Record<string, any>; children: unknown[] };
const loose = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
const isNode = (n: unknown): n is Node => typeof n === "object" && n !== null && !Array.isArray(n) && "children" in n;
const render = (n: Node): unknown => (n.type as (p: unknown) => unknown)({ ...n.props, children: n.children });
/** 함수 컴포넌트까지 펼친 전체 노드(공용 부품은 이름 문자열로 남는다). */
function nodes(n: unknown, out: Node[] = []): Node[] {
  if (Array.isArray(n)) n.forEach((x) => nodes(x, out));
  else if (isNode(n)) {
    if (typeof n.type === "function") nodes(render(n), out);
    else { out.push(n); n.children.forEach((c) => nodes(c, out)); }
  }
  return out;
}
function text(n: unknown): string {
  if (n === null || n === undefined || typeof n === "boolean") return "";
  if (Array.isArray(n)) return n.map(text).join("");
  if (isNode(n)) return typeof n.type === "function" ? text(render(n)) : n.children.map(text).join("");
  return String(n);
}

function loadPage(canLift = true): Record<string, any> {
  const module = { exports: {} as Record<string, any> };
  const state: unknown[] = [];
  let index = 0;
  const react = {
    useState: (init: unknown) => {
      const i = index++;
      if (!(i in state)) state[i] = typeof init === "function" ? (init as () => unknown)() : init;
      return [state[i], (v: unknown) => { state[i] = typeof v === "function" ? (v as (x: unknown) => unknown)(state[i]) : v; }];
    },
    useEffect() {}, useLayoutEffect() {}, useRef: (v: unknown) => ({ current: v }), useId: () => "id",
  };
  const mocks: Record<string, unknown> = {
    react,
    "@/lib/skill-draft": skillDraft, "@/lib/plain": plain, "@/lib/format": format, "@/lib/form-why": formWhy, "@/lib/brains": brains,
    "@/lib/permissions": permissions,
    "@/hooks/use-permit": { usePermit: () => ({ estop: { canLift } }) },
    "@/hooks/use-api": { useApi: () => ({ data: { brains: [] }, loading: false, error: null, reload() {} }) },
    "@/hooks/use-directory": { useDir: () => ({ projects: [] }) },
    "@/hooks/use-route": { go() {} },
    "@/lib/api": { enc: encodeURIComponent, post: async () => ({}) },
    "@/lib/store": { bumpChange() {} },
    "@/lib/project-pick": { keepDefaultProject: (c: string) => c },
  };
  const code = transformSync(ui("pages/skill-draft.tsx") + "\nexport { DraftWorkspace, Comparison };", { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code;
  runInNewContext(code, {
    module, exports: module.exports, Error, Map, Fragment: "Fragment",
    jsx: (type: unknown, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require: (name: string) => (name in mocks ? mocks[name] : loose),
  });
  return module.exports;
}

const AT = "2026-12-04T00:00:00.000Z";
const stats = { passed: 0, total: 0, passRate: null, ungraded: 0, truncated: 0, averageMs: null, averageTokens: null, unknownTokens: 0 };
function detail(o: Record<string, unknown> = {}) {
  return {
    draft: { id: "draft_1", scope: "global", projectId: null, brain: "b", status: "open", iteration: 0, targetSkillId: null, busy: null, title: "t" },
    iteration: 0, chat: [], files: [{ path: "SKILL.md", content: "x" }], evals: [{ id: 1, prompt: "첫 시험", expectations: ["답이 있다"] }], feedback: {},
    results: null, comparison: { withSkill: stats, baseline: stats, delta: { passRate: null, averageMs: null, averageTokens: null } }, estop: false, ...o,
  };
}
const workspace = (d: unknown, canLift = true): Node[] => nodes(loadPage(canLift).DraftWorkspace({ detail: d, refresh() {} }));

// ── R09 평가 탭: 시험 전 반복은 '아직 시험하지 않았어요' 한 줄 ──

test("R09- 평가 탭: 시험 전 반복은 '아직 시험하지 않았어요' 한 줄 - '채점 못 함' · 분모 안내 · 빈 통계가 없다", () => {
  const out = loadPage().Comparison({ detail: detail() });
  assert.equal(text(out), NOT_TESTED);
  assert.doesNotMatch(text(out), /채점 못 함|분모|통과율|0\.0%/);
  assert.equal(nodes(out).some((n) => n.type === "Notice"), false, "시험 전인데 안내 상자가 있다");
  // 시험 칸과 같은 말 한 벌(상수 하나)
  assert.equal(NOT_TESTED, "아직 시험하지 않았어요");
  assert.match(ui("pages/skill-draft.tsx"), /if \(!cell\) return <p>\{NOT_TESTED\}<\/p>;/);
});

test("R09- 평가 탭: 시험 뒤 채점 실패 표시('채점 못 함' · 분모 안내)는 그대로", () => {
  const results = { attempt: "a1", cells: [{ evalId: 1, side: "with_skill", status: "done", gradeStatus: "failed", gradeReason: "채점 못 함 - 시험 결과 없음" }, { evalId: 1, side: "baseline", status: "done", gradeStatus: "done", grade: { expectations: [] } }] };
  const out = loadPage().Comparison({ detail: detail({ results, comparison: { withSkill: { ...stats, ungraded: 1 }, baseline: stats, delta: { passRate: null, averageMs: null, averageTokens: null } } }) });
  const t = text(out);
  assert.match(t, /채점 못 함 1칸/);
  assert.match(t, /채점 못 한 칸은 통과율 분모에서 뺐어요/);
  assert.doesNotMatch(t, new RegExp(NOT_TESTED));
});

// ── R12 버튼: 결과는 토스트 한 번, 버튼 아래 결과 줄 없음 ──

test("R12- 스킬 만들기: 보내기 · 질문 답 · 시험 돌리기 · 의견 반영해 고치기는 toastOnly, 멈추기는 ok 없이 toastOnly", () => {
  const question = { text: "어떤 일을 돕나요?", options: [{ label: "보고서", description: "주간 보고서" }], recommended: 0 };
  const chat = [{ role: "human", text: "스킬", at: AT }, { role: "assistant", text: "먼저 정해요", question, at: AT }];
  const all = workspace(detail({ chat, draft: { ...detail().draft, busy: null } }));
  const buttons = all.filter((n) => n.type === "ActionButton");
  const by = (label: string | RegExp): Node => {
    const hit = buttons.find((b) => (typeof label === "string" ? text(b) === label : label.test(text(b))));
    assert.ok(hit, `버튼 ${label} 이 없다`);
    return hit!;
  };
  for (const label of ["보내기", /^보고서/, "시험 돌리기", "의견 반영해 고치기"]) {
    const b = by(label);
    assert.equal(b.props.toastOnly, true, `${label}: 결과가 버튼 아래 줄로도 남는다`);
    assert.notEqual(b.props.ok, undefined, `${label}: 결과 토스트가 없다`);
  }
  const stop = by("멈추기");
  assert.equal(stop.props.toastOnly, true, "멈추기 뒤 '요청을 마쳤어요' 줄이 버튼 아래 남는다");
  assert.equal(stop.props.ok, undefined, "멈추기는 따로 토스트를 내지 않는다 - 멈춘 보내기가 이미 '멈췄어요' 토스트를 낸다");
  // 보내기 결과 글은 지금처럼 turnToast(완료 '답을 받았어요' · 멈춤 info)
  assert.equal(by("보내기").props.ok, skillDraft.turnToast);
});

// ── R18 대화 줄: 시작 전 확인에 막힌 AI 줄 ──

const ESTOP_REASON = "ESTOP: 모두 멈춤(ESTOP) 중이에요 - 사람이 누른 일도 새로 시작하지 않아요(하트비트에서 풀 수 있어요)";
const SHAPE = "모델 답 모양이 맞지 않아 받지 않았어요. 한 번 더 눌러 주세요. 걸린 규칙은 실행 기록에 있어요";

test("R18- 대화 표지: 코드 접두가 붙은 보류 줄은 '막힘'(답 거절 아님) · 문장에서 코드를 뗀다 - 모양 거절 · 멈춤은 그대로", () => {
  const held = { role: "assistant", text: ESTOP_REASON, rejected: true };
  assert.equal(chatTag(held), " · 막힘");
  assert.deepEqual(chatHeld(held), { code: "ESTOP", text: ESTOP_REASON.slice("ESTOP: ".length) });
  assert.doesNotMatch(chatText(held), /ESTOP:/);
  const budget = { role: "assistant", text: "BUDGET_HARD: 예산 한도에 닿았어요", rejected: true };
  assert.equal(chatTag(budget), " · 막힘");
  assert.equal(chatHeld(budget)?.code, "BUDGET_HARD");
  // 모델 모양 거절 · 완료 못함에는 코드 접두가 없다 - 그대로 '답 거절'
  for (const t of [SHAPE, "모델이 완료하지 못했어요(timeout): 시간 초과", "모델 답을 받지 않았어요 - 초안·시험 문장을 저장할 수 없어요"]) {
    assert.equal(chatTag({ role: "assistant", text: t, rejected: true }), " · 답 거절", t);
    assert.equal(chatHeld({ role: "assistant", text: t, rejected: true }), null, t);
  }
  assert.equal(chatTag({ role: "assistant", text: "멈췄어요", stopped: true }), " · 멈춤");
  // 거절 표지가 없는 보통 답은 코드처럼 보여도 막힘이 아니다
  assert.equal(chatHeld({ role: "assistant", text: "TODO: 표를 넣어요" }), null);
  assert.equal(chatTag({ role: "assistant", text: "TODO: 표를 넣어요" }), "");
});

function heldArticle(o: { estop?: boolean; canLift?: boolean; reason?: string } = {}): Node {
  const chat = [{ role: "human", text: "시험", at: AT }, { role: "assistant", text: o.reason ?? ESTOP_REASON, rejected: true, runId: "run_1", at: AT }];
  const articles = workspace(detail({ chat, estop: o.estop ?? true }), o.canLift ?? true).filter((n) => n.type === "article");
  assert.equal(articles.length, 2);
  return articles[1]!;
}
const links = (n: Node) => nodes(n).filter((x) => x.type === "a").map((x) => ({ href: x.props.href, text: text(x) }));

test("R18- 대화 줄(지금 모두 멈춤 · 풀 수 있는 사람): '막힘' · 'ESTOP:' 원문 없음 · 「하트비트에서 모두 멈춤 풀기」 · 코드 표지 하나 · 상자 안 상자 없음", () => {
  const a = heldArticle();
  const t = text(a);
  assert.match(t, /^AI · 막힘/);
  assert.doesNotMatch(t, /답 거절/);
  assert.doesNotMatch(t, /ESTOP:/);
  assert.doesNotMatch(t, /하트비트에서 풀 수 있어요/, "길 링크와 같은 말을 문장 끝에 또 쓴다");
  assert.deepEqual(links(a).filter((l) => l.href === "#/heartbeat"), [{ href: "#/heartbeat", text: "하트비트에서 모두 멈춤 풀기" }]);
  const hints = nodes(a).filter((n) => n.type === "CodeHint");
  assert.deepEqual(hints.map((h) => h.props.code), ["ESTOP"]);
  assert.equal(nodes(a).some((n) => n.type === "Notice"), false, "대화 줄 안에 상자를 또 그린다");
  assert.ok(links(a).some((l) => l.href === "#/runs?run=run_1"), "실행 기록 링크가 사라졌다");
});

test("R18- 대화 줄: 지난 모두 멈춤(지금 풀림)은 대화 말로 지난 일 · 길 없음 / 풀 수 없는 사람에겐 길 없음 / 예산 막힘은 예산 길", () => {
  const past = heldArticle({ estop: false });
  assert.match(text(past), new RegExp(CHAT_ESTOP_LIFTED.replace(/[.()]/g, "\\$&")));
  assert.doesNotMatch(text(past), new RegExp(TEST_ESTOP_LIFTED.slice(0, 20)), "대화 줄에 시험 말을 쓴다");
  assert.doesNotMatch(text(past), /중이에요/);
  assert.equal(links(past).some((l) => l.href === "#/heartbeat"), false);
  const viewer = heldArticle({ canLift: false });
  assert.equal(links(viewer).some((l) => l.href === "#/heartbeat"), false, "풀 수 없는 사람에게 풀기 길");
  assert.doesNotMatch(text(viewer), /ESTOP:/);
  const budget = heldArticle({ reason: "BUDGET_HARD: 예산 한도에 닿았어요" });
  assert.match(text(budget), /^AI · 막힘예산 한도에 닿았어요/);
  assert.ok(links(budget).some((l) => l.href === "#/budget"));
  assert.deepEqual(nodes(budget).filter((n) => n.type === "CodeHint").map((h) => h.props.code), ["BUDGET_HARD"]);
});

test("R18- 대화 줄: 모델 모양 거절은 그대로 '답 거절' 과 저장 글 - 코드 표지 · 풀기 길 없음", () => {
  const a = heldArticle({ reason: SHAPE });
  assert.match(text(a), /^AI · 답 거절/);
  assert.match(text(a), /모델 답 모양이 맞지 않아/);
  assert.equal(nodes(a).some((n) => n.type === "CodeHint"), false);
  assert.equal(links(a).some((l) => l.href === "#/heartbeat"), false);
});
