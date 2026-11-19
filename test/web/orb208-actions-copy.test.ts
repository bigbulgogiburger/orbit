import assert from "node:assert/strict";
import { cardAnswers, cardText } from "../helpers/card-answers-mock.ts";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as format from "../../ui/src/lib/format.ts";
import * as skills from "../../ui/src/lib/skills.ts";
import { permissions, permitMock } from "../helpers/permit-mock.ts";
const ui = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
type VNode = { type: any; props: Record<string, any>; children: any[] };
const loose = new Proxy({}, { get: (_, k) => k === "__esModule" ? false : String(k) });
function load(file: string, mocks: Record<string, unknown> = {}, extra = "") {
  const module = { exports: {} as Record<string, any> };
  const state: any[] = []; let index = 0;
  const react = { useState(v: any) { const k = index++; if (!(k in state)) state[k] = typeof v === "function" ? v() : v; return [state[k], (x: any) => state[k] = typeof x === "function" ? x(state[k]) : x]; }, useEffect() {}, useRef: (v: unknown) => ({ current: v }), useCallback: (v: unknown) => v };
  runInNewContext(transformSync(ui(file) + extra, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Promise, Error, URLSearchParams, Fragment: "Fragment", jsx: (type: unknown, props: any, ...children: any[]) => ({ type, props: props ?? {}, children }),
    require: (n: string) => n in mocks ? mocks[n] : n === "@/lib/skills" ? skills : n === "@/lib/plain" ? plainLib : n === "@/lib/format" ? format : n === "@/lib/permissions" ? permissions : n === "@/hooks/use-permit" ? permitMock(mocks["@/lib/store"], mocks["@/hooks/use-directory"]) : n === "react" ? react : n === "cn" ? { cn: (...xs: any[]) => xs.filter(Boolean).join(" ") } : loose,
  });
  return { exports: module.exports, render(name: string, props: any) { index = 0; return module.exports[name](props); } };
}
function nodes(n: any): VNode[] {
  if (Array.isArray(n)) return n.flatMap(nodes);
  if (n === null || typeof n !== "object" || !("children" in n)) return [];
  if (typeof n.type === "function") return nodes(n.type({ ...n.props, children: n.children }));
  return [n, ...n.children.flatMap(nodes), ...(n.props.action ? nodes(n.props.action) : [])];
}
function text(n: any): string {
  if (n === null || n === undefined || typeof n === "boolean") return "";
  if (Array.isArray(n)) return n.map(text).join("");
  return typeof n === "object" ? text(n.children) : String(n);
}
import { approveLast } from "../../ui/src/lib/approvals.ts";
import * as labels from "../../ui/src/lib/labels.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as concurrent from "../../ui/src/lib/concurrent.ts";
import * as plainLib from "../../ui/src/lib/plain.ts";
const opts = [{ answer: "approve", label: "승인", effect: "넓혀요" }, { answer: "reject", label: "거절", effect: "거절해요" }, { answer: "hold", label: "보류", effect: "기다려요" }];
function page(fields: Record<string, unknown> = {}, role = "owner") {
 const sent: any[] = []; const a = { id: "a", cardId: "c", viewHash: "hash", version: 1, status: "open", title: "제목", body: "## 옛 요청입니다\n- 그대로입니다", options: opts, canAnswer: true, canApply: true, kind: "brain-permission", payload: {}, ...fields };
 const h = load("pages/approvals.tsx", { "@/lib/approvals": { approveLast }, "@/lib/concurrent": concurrent, "@/lib/card-text": cardText, "@/components/card-answers": cardAnswers((type: unknown, props: any, ...children: unknown[]) => ({ type, props: props ?? {}, children })), "@/lib/labels": labels, "@/lib/decision": decision, "@/hooks/use-directory": { useDir: () => ({ projectOf: () => null }) }, "@/hooks/use-api": { useApi: () => ({ data: a, reload() {} }) }, "@/lib/store": { useStore: () => ({ person: { role } }), bumpChange() {}, sessionStore: {} }, "@/lib/api": { enc: encodeURIComponent, post: (...args: any[]) => { sent.push(args); return Promise.resolve({}); } } });
 return { tree: nodes(h.render("ApprovalPage", { id: "a" })), a, sent };
}
const answers = (r: VNode[]) => r.filter(n => n.type === "ActionButton" && /로 접수$/.test(n.props.confirmLabel ?? ""));
test("승인만 마지막, 나머지 순서 유지", () => assert.deepEqual(approveLast(opts).map(x => x.answer), ["reject", "hold", "approve"]));
test("서버 옵션 배열은 그대로", () => { const before = JSON.stringify(opts); approveLast(Object.freeze(opts)); assert.equal(JSON.stringify(opts), before); });
test("긴 본문 다음 곁칸에 답 단추 한 묶음", () => { const r = page({ body: "긴 본문\n".repeat(100) }).tree; assert.equal(answers(r).length, 3); const body = r.findIndex(n => n.type === "Markdown"); assert.ok(body >= 0, "본문이 Markdown 으로 그려지지 않았다"); assert.ok(r.indexOf(answers(r)[0]!) > body); });
test("추천 보류여도 승인 답은 마지막, 모든 답은 같은 급(outline)", () => { const r = answers(page({ recommend: "hold" }).tree); assert.equal(text(r.at(-1)), "승인"); assert.equal(r.at(-1)!.props.variant, "outline"); });
test("답 권한 없음·모름은 모든 답 차단", () => { for (const v of [false, undefined]) assert.ok(answers(page({ canAnswer: v }, "viewer").tree).every(n => n.props.disabled)); });

test("적용한 거절·보류·모르는 답은 상태 줄도 승인 색으로 칠하지 않는다", () => {
  for (const answer of ["reject", "hold", null]) {
    const strip = page({ status: "applied", answer }).tree.find(n => n.type === "StatusStrip")!;
    assert.equal(strip.props.tone, "warn");
  }
  assert.equal(page({ status: "applied", answer: "approve" }).tree.find(n => n.type === "StatusStrip")!.props.tone, "ok");
});
test("막힌 답 차단과 사람이 본 해시 유지", async () => { const r = page({ blockedAnswers: { approve: "막힘" } }); const b = answers(r.tree).at(-1)!; assert.equal(b.props.disabled, true); const seen = b.props.freeze(); assert.equal(seen.viewHash, "hash"); await b.props.onAct(seen); assert.equal(r.sent[0][1].seenViewHash, "hash"); assert.equal(b.props.changed({ ...seen, version: 2 }), true); });
test("이미 발급한 본문은 글자를 고치지 않음", () => { const r = page(); assert.equal(r.tree.find(n => n.type === "Markdown")!.props.text, r.a.body); assert.doesNotMatch(ui("lib/approvals.ts"), /replace|입니다|습니다/); });
// ORB-255: '맡기기' 한 낱말로 — 실행 기록만 덮어쓰던 것을 공용 표(labels)로 옮겼다. 서버 kind 값(delegate)은 그대로.
test("지정 화면의 위임 글, 공용 kind는 그대로", () => { assert.match(ui("pages/work.tsx"), /title="위임 기록"/); assert.match(ui("pages/runs.tsx"), /runKindLabel\(r\)/); assert.match(ui("lib/labels.ts"), /delegate: "위임"/); });
test("권한 적용은 여전히 owner만, 위쪽 배치", () => { const r = page({ status: "answered", answer: "approve", answeredVersion: 1 }); const src = ui("pages/approvals.tsx"); assert.match(src, /disabled=\{viewer \|\| a\.canApply !== true \|\| roleBlock !== null\}/); assert.ok(src.indexOf("const applyAction = applyTarget !== null") < src.indexOf("<CardBody a={a}")); assert.ok(r.tree); });

test("선택지가 두 개여도 빈 세 번째 열 없이 승인 오른쪽", () => { const r = page({ options: [opts[0], opts[2]] }).tree; assert.equal(text(answers(r).at(-1)), "승인"); assert.equal(answers(r).length, 2); assert.match(ui("components/card-answers.tsx"), /divide-y divide-border/); assert.doesNotMatch(ui("pages/approvals.tsx"), /grid-cols-3/); });
