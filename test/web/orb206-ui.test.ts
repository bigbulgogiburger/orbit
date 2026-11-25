import { fieldParts } from "../helpers/field-parts.ts";
// ORB-206 화면 - 되묻기 대화의 막힌 줄. 화면 lib 가 줄의 code 로 '지금 정하기'(#/budget) 링크를 정하고, 막힌 줄은 한 번만 보인다.
// 다시 나면 빨개지는 것: 예산 미설정 막힘에 다음 길이 없는 것, 같은 글이 말풍선과 띠로 두 번 보이는 것, 코드가 있는데 일반 알림을 또 띄우는 것.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as clarify from "../../ui/src/lib/clarify.ts";

const uiDir = fileURLToPath(new URL("../../ui/src/", import.meta.url));
const ui = (p: string) => readFileSync(join(uiDir, p), "utf8").replaceAll("\r\n", "\n");

test("ORB-206-ui budgetLink - 막힌 줄의 code 가 BUDGET_UNSET 일 때만 true", () => {
  assert.equal(clarify.budgetLink({ held: true, code: "BUDGET_UNSET" }), true);
  assert.equal(clarify.budgetLink({ held: true }), false, "code 없는 옛 줄에 링크");
  assert.equal(clarify.budgetLink({ held: true, code: "ESTOP" }), false);
  assert.equal(clarify.budgetLink({ held: true, code: "BUDGET_HARD" }), false);
  assert.equal(clarify.budgetLink({ code: "BUDGET_UNSET" }), false, "막히지 않은 줄에 링크");
});

test("ORB-206-ui turnNotice - 막힌 줄에 code 가 있으면 일반 글을 다시 띄우지 않고, 없을 때만 일반 글", () => {
  assert.equal(clarify.turnNotice("held", { held: true, code: "BUDGET_UNSET" }), null);
  assert.equal(clarify.turnNotice("held", { held: true, code: "ESTOP" }), null);
  assert.equal(clarify.turnNotice("held", { held: true })?.tone, "warn");
  assert.equal(clarify.turnNotice("held")?.text, "멈췄어요 - 모두 멈춤·예산을 확인한 뒤 다시 보내 주세요");
  assert.equal(clarify.turnNotice("failed", { held: true, code: "BUDGET_UNSET" })?.tone, "bad", "실패 알림까지 지웠다");
});

test("ORB-206-ui 두 대화창이 마지막 줄을 turnNotice 에 넘긴다(에이전트 만들기·이슈 대화)", () => {
  assert.match(ui("components/agent-builder.tsx"), /turnNotice\(r\.result, s\.chat\.at\(-1\)\)/);
  assert.match(ui("components/work-chat.tsx"), /turnNotice\(r\.result, s\.chat\.at\(-1\)\)/);
});

type VNode = { type: unknown; props: Record<string, any>; children: unknown[] };
function renderChat(session: unknown): VNode[] {
  const module = { exports: {} as Record<string, any> };
  const state: unknown[] = [];
  let i = 0;
  const react = { useId: () => "chat-answer", useState: (init: unknown) => { const k = i++; if (!(k in state)) state[k] = init; return [state[k], (v: unknown) => { state[k] = v; }]; } };
  const loose = new Proxy({}, { get: (_t, k) => (k === "__esModule" ? false : String(k)) });
  runInNewContext(transformSync(ui("components/clarify-chat.tsx"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Promise, Error, Fragment: "Fragment",
    jsx: (type: unknown, props: VNode["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require: (name: string) => (name === "react" ? react : name === "cn" ? { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") } : name === "@/components/common" ? fieldParts : name === "@/lib/clarify" ? clarify : name === "@/lib/store" ? { toast() {} } : loose),
  });
  const out: VNode[] = [];
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (typeof n !== "object" || n === null || !("children" in n)) return;
    const v = n as VNode;
    if (typeof v.type === "function") return walk((v.type as (p: unknown) => unknown)({ ...v.props, children: v.children }));
    out.push(v);
    v.children.forEach(walk);
  };
  walk(module.exports.ClarifyChat({ session, onSend: async () => {} }));
  return out;
}
const textOf = (n: unknown): string => (Array.isArray(n) ? n.map(textOf).join("") : typeof n === "object" && n !== null && "children" in n ? textOf((n as VNode).children) : n === null || n === undefined || typeof n === "boolean" ? "" : String(n));
const sessionWith = (chat: unknown[]) => ({ id: "clr-1", purpose: "agent", projectId: null, agentId: null, brain: "b", status: "open", asked: 0, maxAsk: 20, busy: null, chat, draft: null, missing: [], slotLabels: {} });
const UNSET_TEXT = "예산을 아직 정하지 않아 멈췄어요 - 예산을 정한 뒤 다시 보내 주세요";

/** 목록(스크롤 칸 ol) 안의 노드 - "목록 밖"은 이 집합에 없음으로 본다. */
const insideList = (tree: VNode[]): Set<VNode> => {
  const set = new Set<VNode>();
  const add = (n: VNode) => { set.add(n); for (const c of n.children.flat(Infinity as 1)) if (typeof c === "object" && c !== null && "children" in c) add(c as VNode); };
  for (const ol of tree.filter((n) => n.type === "ol")) for (const c of ol.children.flat(Infinity as 1)) if (typeof c === "object" && c !== null && "children" in c) add(c as VNode);
  return set;
};
const budgetLinks = (tree: VNode[]) => tree.filter((n) => n.type === "a" && n.props.href === "#/budget");
const ESTOP_TEXT = "모두 멈춤이 켜져 있어 멈췄어요 - 끈 뒤 다시 보내 주세요";

test("ORB-206-ui 마지막 줄이 BUDGET_UNSET 막힘 - 스크롤 목록 밖 띠에 그 글과 '지금 정하기' 1개, 말풍선 안 링크 0개", () => {
  const tree = renderChat(sessionWith([{ role: "human", text: "가게 담당" }, { role: "assistant", text: UNSET_TEXT, held: true, code: "BUDGET_UNSET" }]));
  assert.ok(tree.some((n) => n.type === "ol"), "스크롤 목록이 없다");
  const inside = insideList(tree);
  const bands = tree.filter((n) => n.type === "Notice");
  assert.equal(bands.length, 1, "막힘 띠가 없거나 여럿이다");
  assert.equal(inside.has(bands[0]!), false, "띠가 스크롤 목록 안에 있다");
  assert.match(textOf(bands[0]), new RegExp(UNSET_TEXT));
  const links = budgetLinks(tree);
  assert.equal(links.length, 1, "링크가 화면에 정확히 하나가 아니다");
  assert.equal(textOf(links[0]), "지금 정하기");
  assert.equal(inside.has(links[0]!), false, "링크가 말풍선(목록) 안에 있다");
  assert.equal(links[0]!.props["data-testid"], "clarify-budget-link");
  // 마지막 막힘은 띠 하나에만 보인다. 지난 줄 기록은 다음 시험에서 확인한다.
  const bubble = tree.filter((n) => n.type === "Prose" && n.props.text === UNSET_TEXT);
  assert.equal(bubble.length, 0, "마지막 막힘을 말풍선으로도 그렸다");
});

test("ORB-206-ui 마지막 줄이 다른 코드·code 없는 막힘 - 띠는 있고 '지금 정하기'는 없다", () => {
  for (const line of [{ role: "assistant", text: ESTOP_TEXT, held: true, code: "ESTOP" }, { role: "assistant", text: "멈췄어요(BUDGET_UNSET) - 모두 멈춤·예산을 확인한 뒤 다시 보내 주세요", held: true }]) {
    const tree = renderChat(sessionWith([line]));
    const bands = tree.filter((n) => n.type === "Notice");
    assert.equal(bands.length, 1, line.text);
    assert.equal(insideList(tree).has(bands[0]!), false);
    assert.match(textOf(bands[0]), /멈췄어요/);
    assert.equal(budgetLinks(tree).length, 0, line.text);
  }
});

test("ORB-206-ui 막힘 줄이 마지막이 아니면(다시 보내 이어짐) 띠도 링크도 없다", () => {
  const tree = renderChat(sessionWith([{ role: "assistant", text: UNSET_TEXT, held: true, code: "BUDGET_UNSET" }, { role: "human", text: "다시" }, { role: "assistant", text: "무엇을 위임할까요?" }]));
  assert.equal(tree.filter((n) => n.type === "Notice").length, 0, "지난 막힘에 띠가 남았다");
  assert.equal(budgetLinks(tree).length, 0, "지난 막힘 줄에 링크가 남았다");
  assert.equal(tree.filter((n) => n.type === "Prose" && n.props.text === UNSET_TEXT).length, 1, "지난 막힘 기록을 지웠다");
});

test("ORB-314 재확인 11 모두 멈춤으로 막힌 띠 - 하트비트로 가는 다음 길 1개(목록 밖), 예산 미설정 띠에는 덧붙지 않는다", () => {
  const tree = renderChat(sessionWith([{ role: "assistant", text: ESTOP_TEXT, held: true, code: "ESTOP" }]));
  const steps = tree.filter((n) => n.type === "a" && n.props["data-testid"] === "clarify-next-step");
  assert.equal(steps.length, 1, "모두 멈춤 띠에 다음 길이 없다");
  assert.equal(steps[0]!.props.href, "#/heartbeat");
  assert.equal(textOf(steps[0]), "하트비트에서 모두 멈춤 풀기");
  assert.equal(insideList(tree).has(steps[0]!), false);
  const unset = renderChat(sessionWith([{ role: "assistant", text: UNSET_TEXT, held: true, code: "BUDGET_UNSET" }]));
  assert.equal(unset.filter((n) => n.type === "a" && n.props["data-testid"] === "clarify-next-step").length, 0, "'지금 정하기' 옆에 같은 길을 또 그렸다");
  const old = renderChat(sessionWith([{ role: "assistant", text: "멈췄어요", held: true }]));
  assert.equal(old.filter((n) => n.type === "a").length, 0, "코드 없는 옛 줄에 길을 지어냈다");
});
