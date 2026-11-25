import { approvalDecision } from "../helpers/approval-decision-mock.ts";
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
import { createOneAct } from "../../ui/src/lib/one-act.ts";
const opts = [{ answer: "approve", label: "승인", effect: "넓혀요" }, { answer: "reject", label: "거절", effect: "거절해요" }, { answer: "hold", label: "보류", effect: "기다려요" }];
function page(fields: Record<string, unknown> = {}, role = "owner") {
 const sent: any[] = []; const a = { id: "a", cardId: "c", viewHash: "hash", version: 1, status: "open", title: "제목", body: "## 옛 요청입니다\n- 그대로입니다", options: opts, canAnswer: true, canApply: true, kind: "brain-permission", payload: {}, ...fields };
 const h = load("pages/approvals.tsx", { "@/lib/approvals": { approveLast }, "@/lib/concurrent": concurrent, "@/lib/card-text": cardText, "@/components/card-answers": cardAnswers((type: unknown, props: any, ...children: unknown[]) => ({ type, props: props ?? {}, children })), "@/lib/labels": labels, "@/lib/decision": decision, "@/hooks/use-directory": { useDir: () => ({ projectOf: () => null }) }, "@/hooks/use-api": { useApi: () => ({ data: a, reload() {} }) }, "@/lib/store": { useStore: () => ({ person: { role } }), bumpChange() {}, sessionStore: {} }, "@/lib/api": { enc: encodeURIComponent, post: (...args: any[]) => { sent.push(args); return Promise.resolve({}); } } });
 return { tree: nodes(h.render("ApprovalPage", { id: "a" })), a, sent };
}
const panel = (fields: Record<string, unknown> = {}, role = "owner") => {
  const { a } = page(fields, role);
  return nodes(approvalDecision(a, role)).find(n => n.type === "DecidePanel")!.props;
};
test("승인만 마지막, 나머지 순서 유지", () => assert.deepEqual(approveLast(opts).map(x => x.answer), ["reject", "hold", "approve"]));
test("서버 옵션 배열은 그대로", () => { const before = JSON.stringify(opts); approveLast(Object.freeze(opts)); assert.equal(JSON.stringify(opts), before); });
test("긴 본문에도 결정 판은 한 묶음이고 좁은 폭에서 먼저 보여요", () => {
  const r = page({ body: "긴 본문\n".repeat(100) }).tree;
  assert.equal(r.filter(n => n.type === "ApprovalDecision").length, 1);
  assert.ok(r.some(n => n.type === "CardBody"));
  const aside = r.find(n => n.type === "aside")!;
  assert.match(aside.props.className, /order-1/);
});
test("추천 보류와 주 승인, 보류·거절을 다 확인할 수 있어요", () => {
  const p = panel({ recommend: "hold" });
  assert.equal(p.recommendation.label, "보류");
  assert.equal(p.primary.label, "승인하고 적용");
  assert.equal(p.defer.label, "보류"); assert.equal(p.reject.label, "거절");
});
test("RF1 B3: 공수 확정은 승인할 때만 확인 창을 열어요", () => {
  for (const status of ["open", "answered"]) {
    const p = panel({ kind: "time-confirm", status, answer: status === "answered" ? "approve" : null });
    assert.equal(p.primary.confirm?.label, "확정");
    assert.match(p.primary.confirm?.body, /확정한 공수 기록은 고칠 수 없어요/);
    assert.equal(p.primary.plan.find((step: { step: string }) => step.step === "apply")?.text,
      "이 카드에서 승인한 사람의 기록을 뺀 뒤 남은 기록을 확정해요.");
    assert.equal(p.defer?.confirm, undefined);
    assert.equal(p.reject?.confirm, undefined);
  }
  for (const answer of ["hold", "reject"]) {
    assert.equal(panel({ kind: "time-confirm", status: "answered", answer }).primary.confirm, undefined);
  }
  assert.equal(panel({ kind: "skill-activate" }).primary.confirm, undefined);
});
test("RF1 B3: 공수 확정 창을 취소하면 요청이 없고 확인하면 접수와 적용을 한 번씩 보내요", async () => {
  const { a } = page({ kind: "time-confirm" });
  const calls: { path: string; body: unknown }[] = [];
  let live = { ...a, answer: null as string | null };
  const panel = nodes(approvalDecision(a, "owner", {
    get: async <T>() => live as T,
    post: async <T>(path: string, body?: unknown) => {
      calls.push({ path, body });
      live = { ...live, answer: "approve", status: path.endsWith("/answer") ? "answered" : "applied" };
      return live as T;
    },
  })).find(n => n.type === "DecidePanel")!.props;
  const machine = createOneAct(() => {});
  await machine.press(panel.viewHash, panel.primary.action, !!panel.primary.confirm);
  assert.equal(machine.state.status, "confirming");
  machine.cancel();
  assert.equal(calls.length, 0);
  await machine.press(panel.viewHash, panel.primary.action, !!panel.primary.confirm);
  assert.equal(calls.length, 0);
  await machine.confirm(panel.viewHash);
  assert.deepEqual(calls.map(c => c.path), ["/api/approvals/a/answer", "/api/approvals/a/apply"]);
  assert.equal(machine.state.status, "done");
});
test("답 권한 없음·모름은 모든 답 차단", () => {
  for (const canAnswer of [false, undefined]) {
    const p = panel({ canAnswer });
    for (const action of [p.primary, p.defer, p.reject]) assert.match(action.disabledReason, /권한/);
  }
});
test("적용한 거절·보류·모르는 답은 상태 줄도 승인 색으로 칠하지 않는다", () => {
  for (const answer of ["reject", "hold", null]) {
    const strip = page({ status: "applied", answer }).tree.find(n => n.type === "StatusStrip")!;
    assert.equal(strip.props.tone, "warn");
  }
  assert.equal(page({ status: "applied", answer: "approve" }).tree.find(n => n.type === "StatusStrip")!.props.tone, "ok");
});
test("막힌 답에는 이유가 있고 사용 가능한 답과 본 해시는 그대로", () => {
  const p = panel({ blockedAnswers: { approve: "막힘" } });
  assert.equal(p.primary.disabledReason, "막힘");
  assert.equal(p.defer.disabledReason, null);
  assert.equal(p.reject.disabledReason, null);
  assert.equal(p.viewHash, "hash");
});
test("이미 발급한 본문은 글자를 고치지 않음", () => { const r = page(); assert.equal(r.tree.find(n => n.type === "CardBody")!.props.a.body, r.a.body); assert.doesNotMatch(ui("lib/approvals.ts"), /replace|입니다|습니다/); });
// ORB-255: '맡기기' 한 낱말로 - 실행 기록만 덮어쓰던 것을 공용 표(labels)로 옮겼다. 서버 kind 값(delegate)은 그대로.
test("지정 화면의 위임 글, 공용 kind는 그대로", () => { assert.match(ui("pages/work.tsx"), /title="위임 기록"/); assert.match(ui("pages/runs.tsx"), /runKindLabel\(r\)/); assert.match(ui("lib/labels.ts"), /delegate: "위임"/); });
test("권한 적용은 여전히 전체 owner 전용", () => {
  const a = { status: "answered", answer: "approve" };
  assert.match(panel(a,"approver").primary.disabledReason, /owner/);
  assert.equal(panel(a,"owner").primary.disabledReason, null);
  assert.equal(panel(a,"owner").primary.action.receive,"already-received");
});
test("선택지가 두 개면 승인과 보류만 보여요", () => {
  const p = panel({ options: [opts[0],opts[2]] });
  assert.ok(p.primary); assert.ok(p.defer); assert.equal(p.reject, undefined);
  assert.doesNotMatch(ui("pages/approvals.tsx"), /grid-cols-3/);
});
