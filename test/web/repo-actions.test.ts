// 실제 저장소 화면을 esbuild 로 실행해 행동 줄이 가변 목록보다 앞에 있는지 확인한다.
import { cardAnswers, cardText } from "../helpers/card-answers-mock.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as mergeGate from "../../ui/src/lib/merge-gate.ts";
import * as act from "../../ui/src/lib/one-act-card.ts";
import { recommendLine } from "../../ui/src/lib/labels.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as checkHelp from "../../ui/src/lib/check-help.ts";
import * as permissions from "../../ui/src/lib/permissions.ts";

const source = readFileSync(new URL("../../ui/src/pages/repo.tsx", import.meta.url), "utf8");
type Node = { type: string; props: Record<string, unknown>; children: unknown[] };
function render(state = "none", src = source, role = "owner") {
  const view = {
    question: "이 변경을 승인할까요?", base: "a".repeat(40), head: "b".repeat(40), tree: "c".repeat(40),
    policy: { source: "base", fingerprint: "policy" },
    recommend: { answer: "approve", reason: "검사 통과" },
    checks: { state: "PASS", reasons: [] }, ai: { state: "STALE", findings: [], total: 0 },
    checkedScope: [], gaps: ["검사 기록이 오래됐다", "AI 리뷰가 오래됐다"],
    options: [{ answer: "approve", label: "승인", effect: "승인 입력" }],
  };
  const version = { version: 1, state, issuedViewHash: "view", fresh: true, applied: false, answer: "approve", answeredBy: "사람" };
  const card = { available: true, cardId: "card", viewHash: "view", view, latest: state === "none" ? null : 1, versions: state === "none" ? [] : [version] };
  const module = { exports: {} as Record<string, unknown> };
  const names = new Proxy({}, { get: (_target, key) => String(key) });
  runInNewContext(transformSync(src, { loader: "tsx", format: "cjs", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: string, props: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "react") return { useState: (v: unknown) => [v, () => {}], useRef: (v: unknown) => ({ current: v }), useEffect: () => {} };
      if (name === "cn") return { cn: (...v: unknown[]) => v.filter(Boolean).join(" ") };
      if (name === "@/lib/decision") return decision;
      if (name === "@/lib/one-act-card") return act;
      if (name === "@/lib/merge-gate") return mergeGate;
      if (name === "@/lib/check-help") return checkHelp;
      if (name === "@/lib/permissions") return permissions;
      if (name === "@/lib/card-text") return cardText;
      if (name === "@/components/card-answers") return cardAnswers((type: unknown, props: any, ...children: unknown[]) => ({ type, props: props ?? {}, children }));
      if (name === "@/hooks/use-api") return { useApi: (path: string | null) => ({ error: null, reload() {}, data: path === null || path.includes("/merge-gate") ? undefined : path.endsWith("/card") ? card : path.endsWith("/provenance") ? null : { project: { id: "project", name: "프로젝트", repos: [] } } }) };
      if (name === "@/hooks/use-directory") return { useDir: () => ({ leadOf: () => null }) };
      if (name === "@/lib/api") return { enc: encodeURIComponent, post: async () => ({}) };
      if (name === "@/components/provenance") return { ...names, externalOf: () => null };
      if (name === "@/lib/labels") return { recommendLine, ANSWER: {}, STATE: {} };
      if (name === "@/lib/format") return { short: (v: string) => v };
      if (name === "@/lib/store") return { bumpChange() {}, mergeRequests: "merges", sessionStore: {}, useStore: (key: unknown) => key === "merges" ? new Map() : { person: { role } } };
      return names;
    },
  });
  return (module.exports.RepoPage as (props: unknown) => Node)({ id: "project", root: "root", range: {} });
}
function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== "object" || !("children" in value)) return [];
  const n = value as Node;
  return [n, ...n.children.flatMap(nodes)];
}
function text(value: unknown): string {
  if (Array.isArray(value)) return value.map(text).join("");
  if (value && typeof value === "object" && "children" in value) return text((value as Node).children);
  return typeof value === "string" ? value : "";
}
function assertFirst(src = source) {
  const card = nodes(render("none", src)).find((n) => n.props["aria-label"] === "결정 카드")!;
  const first = card.children.find((n) => n && typeof n === "object") as Node;
  assert.ok(text(first).includes("결정 카드 받기"), "행동 줄은 모든 가변 근거보다 앞에 둔다");
}
test("저장소 카드의 첫 줄에 다음 행동이 있다", () => assertFirst());
test("viewer 저장소의 답하기 버튼은 머리의 역할 안내와 연결돼요", () => {
  const tree = nodes(render("OPEN", source, "viewer"));
  const header = tree.find(n => n.type === "PageHeader")!;
  const reasons = nodes(header.props.meta).filter(n => n.props.why === permissions.WHY_VIEWER);
  assert.equal(reasons.length, 1);
  const panel = tree.find(n => n.type === "DecidePanel")!;
  assert.equal(panel.props.disabledReason, permissions.WHY_VIEWER_ACTION);
  assert.ok(reasons[0]!.props.id);
  assert.equal(panel.props.disabledReasonId, reasons[0]!.props.id);
  assert.equal(nodes(render("OPEN")).find(n => n.type === "DecidePanel")?.props.disabledReasonId, undefined);
});
test("reject: 행동 줄을 미확인 항목 뒤로 돌린 원본 밖 사본은 구조 시험에 실패한다", () => {
  const block = "{canIssue && issueButton}";
  assert.ok(source.includes(block));
  const weak = source.replace(block, "");
  const after = "적용한 답만 효력이 있어요. 변경 내용이나 정책이 바뀌면 답이 만료돼요.</p>";
  assert.ok(weak.includes(after));
  const moved = weak.replace(after, after + block);
  assert.notEqual(moved, source);
  assert.throws(() => assertFirst(moved), assert.AssertionError);
});
