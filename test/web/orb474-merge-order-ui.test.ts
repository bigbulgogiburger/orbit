import assert from "node:assert/strict";
import test from "node:test";
import { gateReasonText, type MergeGate } from "../../ui/src/lib/merge-gate.ts";
import { renderPanel } from "../helpers/merge-gate-render.ts";

type Node = { type: string; props: Record<string, unknown>; children: unknown[] };
function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (value === null || typeof value !== "object" || !("children" in value)) return [];
  const node = value as Node;
  return [node, ...node.children.flatMap(nodes)];
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(text).join("");
  if (value !== null && typeof value === "object" && "children" in value) return text(value.children);
  return "";
}

function render(row: MergeGate["explain"][number]) {
  const gate: MergeGate = {
    verdict: "HOLD", reasons: [], blockers: [{ code: row.code, message: row.text }],
    explain: [row], notes: [], gateHash: "sha256:gate", projectId: "p",
    targetRef: "refs/heads/main", targetOid: "t", head: "h", base: "b", headTree: "tree", resultTree: "tree",
    changeId: "c", policy: null, requiredScopes: [], evidence: null, checkedOut: null, branches: ["refs/heads/main"], recentMerges: [],
  };
  return renderPanel(gate, [], async () => null);
}

test("D14 ORDER_WAITING shows each earlier issue as a link beneath the reason", () => {
  const row = {
    code: "ORDER_WAITING", text: "먼저 끝나야 할 이슈가 있어요: 결제 이슈 외 1개",
    detail: { workId: "work-later", waiting: [
      { id: "work-a", title: "결제 이슈" }, { id: "work-b", title: "계약 이슈" },
    ] },
  };
  const { tree } = render(row);
  const reasons = nodes(tree).find((n) => n.props["aria-label"] === "보류 이유");
  assert.ok(reasons);
  assert.deepEqual(nodes(reasons).filter((n) => n.type === "a").map((n) => [n.props.href, text(n)]), [
    ["#/work/work-a", "결제 이슈"], ["#/work/work-b", "계약 이슈"],
  ]);
  assert.match(text(reasons), /이슈 화면에서 먼저 끝내 주세요/);
  assert.doesNotMatch(text(reasons), /ORDER_WAITING|work-later/);
  assert.match(gateReasonText(row), /결제 이슈/);
});

test("D14 ORDER_UNKNOWN shows a retry action and reloads the gate when pressed", () => {
  const { tree, reloads } = render({ code: "ORDER_UNKNOWN", text: "원본 응답" });
  const reasons = nodes(tree).find((n) => n.props["aria-label"] === "보류 이유");
  assert.ok(reasons);
  assert.match(text(reasons), /이슈 순서를 확인하지 못했어요/);
  assert.equal(nodes(reasons).some((n) => n.type === "a"), false);
  const retry = nodes(reasons).find((n) => n.type === "Button" && text(n) === "판정 다시 읽기");
  assert.ok(retry);
  assert.equal(typeof retry.props.onClick, "function");
  (retry.props.onClick as () => void)();
  assert.deepEqual(reloads, [1]);
});
