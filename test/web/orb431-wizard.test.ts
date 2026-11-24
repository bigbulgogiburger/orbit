import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { loose, src, textOf, type Node } from "./home-render.ts";

function render(file: string, name: string, props: Node["props"]): Node[] {
  const module = { exports: {} as Record<string, (p: Node["props"]) => Node> };
  const jsx = (type: string, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children });
  runInNewContext(transformSync(src(`components/${file}.tsx`), {
    loader: "tsx", format: "cjs", jsxFactory: "jsx", jsxFragment: "Fragment",
  }).code, { module, exports: module.exports, jsx, Fragment: "Fragment",
    require: (id: string) => id === "react" ? { useId: () => "reason" } : loose });
  const nodes: Node[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object" || !("children" in node)) return;
    const n = node as Node;
    if (typeof n.type === "function") return walk(n.type(n.props));
    nodes.push(n);
    n.children.forEach(walk);
  };
  walk(module.exports[name]!(props));
  return nodes;
}

test("wizard has one current step at each width and a linked reason for a disabled next action", () => {
  const nodes = render("connect-wizard", "ConnectWizard", {
    steps: ["준비", "시험", "끝"], step: 2, title: "연결 시험", next: { label: "다음", reason: "시험이 끝나면 계속해요.", onClick() {} },
  });
  assert.equal(nodes.filter(n => n.props["aria-current"] === "step").length, 2);
  assert.match(JSON.stringify(nodes), /@\[900px\]/);
  const next = nodes.find(n => n.type === "Button")!;
  assert.equal(next.props.disabled, true);
  assert.equal(next.props.variant, "outline");
  assert.equal(textOf(nodes.find(n => n.props.id === next.props["aria-describedby"] && n.type === "p")), "시험이 끝나면 계속해요.");
});

test("step test names the current and unverified states, and preserves time evidence", () => {
  const nodes = render("step-test", "StepTest", {
    rows: [
      { step: "first", label: "연결", state: "ok", ms: 9 },
      { step: "second", label: "서버 확인", state: "ask", action: { type: "button", props: {}, children: ["맞아요, 계속"] } },
      { step: "third", label: "로그인", state: "skip" },
      { step: "fourth", label: "로그 읽기", state: "unknown" },
    ],
  });
  const rows = nodes.filter(n => n.type === "li");
  assert.match(textOf(rows), /됨[\s\S]*9ms[\s\S]*한 번 확인해 주세요[\s\S]*맞아요, 계속[\s\S]*건너뜀[\s\S]*미확인/);
  assert.equal(rows.filter(n => n.props["data-state"] === "ok").length, 1);
});

test("connected shows observed results without promoting missing evidence", () => {
  const nodes = render("connected", "Connected", {
    title: "서버를 붙였어요", rows: [
      { label: "서버 확인", state: "ok", detail: "확인한 서버예요." },
      { label: "서버 수치", state: "unknown", detail: "아직 수치를 읽지 못했어요." },
    ],
  });
  assert.match(textOf(nodes.filter(n => ["h2", "dt", "dd"].includes(n.type))), /서버를 붙였어요[\s\S]*서버 확인[\s\S]*확인한 서버예요[\s\S]*미확인[\s\S]*서버 수치/);
});
