import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as clarify from "../../ui/src/lib/clarify.ts";
import * as runText from "../../ui/src/lib/run-text.ts";

type Node = { type: string; props: Record<string, unknown>; children: unknown[] };
function render(status: string, summary: string, error: string | null, outcome: string | null = "FAILED") {
  const module = { exports: {} as Record<string, any> };
  const source = readFileSync(new URL("../../ui/src/pages/runs.tsx", import.meta.url), "utf8");
  runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx" }).code, {
    module, exports: module.exports,
    jsx(type: string, props: Node["props"] | null, ...children: unknown[]) { return { type, props: props ?? {}, children }; },
    require(name: string) {
      if (name === "@/lib/run-text") return runText; // ORB-255 부터 실행 줄 글·종류 이름을 여기서 고른다 — 진짜 모듈
      if (name === "@/lib/clarify") return clarify; // #197 부터 runs.tsx 가 실행 종류 이름을 여기서 고른다 — 진짜 모듈을 넣는다
      if (name === "@/lib/format") return { usd: String, num: String };
      if (name === "@/lib/labels") return { COST_STATUS: {}, RUN_KIND: {} };
      return new Proxy({}, { get: (_, key) => String(key) });
    },
  });
  const tree = module.exports.RunRows({ runs: [{ id: "run-test", kind: "review", status, summary, error, outcome, costUsd: null, refs: {}, startedAt: "2026-10-19T00:00:00Z" }] });
  const nodes: Node[] = [];
  function text(node: any): string {
    if (node == null || typeof node === "boolean") return "";
    if (Array.isArray(node)) return node.map(text).join("");
    if (typeof node === "object") { nodes.push(node); return [...node.children, ...(node.type === "ListRow" ? [node.props.title, node.props.meta, node.props.badges, node.props.time, node.props.action] : [])].map(text).join(""); }
    return String(node);
  }
  return { text: text(tree), nodes };
}

for (const status of ["failed", "cancelled", "held"]) {
  test(`실행 기록 ${status}: 요약과 서버에서 가린 오류 이유를 함께 본문에 표시한다`, () => {
    const error = "에이전트가 종료 코드 7 로 끝났다 · ***";
    const r = render(status, "AI 리뷰 실패", error);
    assert.ok(r.text.includes("AI 리뷰 실패"));
    assert.ok(r.text.includes(error), "summary가 error를 가렸다");
    const reason = r.nodes.find((n) => n.children.includes(error));
    assert.ok(reason);
    assert.doesNotMatch(String(reason.props.className), /truncate|line-clamp/);
    assert.match(String(reason.props.className), /break-words/);
    assert.equal(r.nodes.some((n) => "dangerouslySetInnerHTML" in n.props), false);
  });
}

test("실행 기록: 요약·outcome이 없어도 오류를 한 번 표시하고, 이유가 없으면 빈 이유 줄이 없다", () => {
  const error = "중단됨 <script>fixture</script>";
  assert.equal(render("cancelled", "", error, null).text.split(error).length - 1, 1);
  assert.equal(render("failed", "AI 리뷰 실패", null).nodes.filter((n) => n.type === "p").length, 0);
});
