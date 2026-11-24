import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as oneAct from "../../ui/src/lib/one-act.ts";
import { errorView } from "../../ui/src/lib/plain.ts";

const source = readFileSync(new URL("../../ui/src/components/one-act.tsx", import.meta.url), "utf8");
const { code } = transformSync(source, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" });
type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };

function harness(primaryAction: oneAct.OneActAction) {
  const slots: unknown[] = [];
  let hook = 0;
  let pendingLayout: (() => void)[] = [];
  let tree: Node;
  const react = {
    useState(initial: unknown) {
      const i = hook++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (next: unknown) => { slots[i] = next; }];
    },
    useRef(initial: unknown) { return react.useState({ current: initial })[0]; },
    useId: () => "why",
    useLayoutEffect(run: () => void) { pendingLayout.push(run); },
    useEffect() {},
  };
  const module = { exports: {} as { OneAct: (props: unknown) => Node } };
  runInNewContext(code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: string, props: Node["props"] | null, ...children: Node["children"]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "react") return react;
      if (name === "@/lib/one-act") return oneAct;
      if (name === "@/lib/plain") return { errorView };
      if (name === "@/lib/store") return { useStore: () => null };
      if (name === "cn") return { cn: (...parts: unknown[]) => parts.filter(Boolean).join(" ") };
      return new Proxy({}, { get: (_target, key) => String(key) });
    },
  });
  const props = {
    viewHash: "current-view",
    primary: {
      label: "승인하고 main 에 merge",
      action: primaryAction,
      plan: [
        { step: "receive", text: "승인을 기록해요" },
        { step: "apply", text: "조건을 다시 확인해요" },
        { step: "execute", text: "main 에 합쳐요" },
      ],
      executeOnly: { label: "main 에 merge", confirm: { title: "main 에 merge 할까요?", body: "merge 는 되돌릴 수 없어요.", label: "merge" } },
    },
  };
  function render() {
    hook = 0;
    pendingLayout = [];
    tree = module.exports.OneAct(props);
    pendingLayout.forEach(run => run());
  }
  function find(type: string, text?: string): Node | undefined {
    function visit(item: unknown): Node | undefined {
      if (Array.isArray(item)) return item.map(visit).find(Boolean);
      if (!item || typeof item !== "object") return;
      const node = item as Node;
      if (node.type === type && (text === undefined || node.children.includes(text) || node.props.why === text)) return node;
      return visit(node.children);
    }
    return visit(tree);
  }
  async function click(type: string, text: string) {
    const button = find(type, text);
    assert.ok(button, text);
    assert.equal(button.props.disabled === true, false, text);
    button.props.onClick({ currentTarget: { isConnected: true }, preventDefault() {} });
    await new Promise(setImmediate);
    render();
  }
  render();
  return { props, render, click, find };
}

test("기록 없음 안내와 새 시도가 함께 보여요", async () => {
  const h = harness({ receive: async () => "lost", apply: async () => "ok", read: async () => "none" });
  await h.click("Button", "승인하고 main 에 merge");
  assert.ok(h.find("p", "기록되지 않았어요. 카드를 확인하고 다시 눌러 주세요."));
  assert.ok(h.find("Button", "승인하고 main 에 merge"));
});

test("실행이 막혀도 승인만 고른 답은 이어서 적용할 수 있어요", async () => {
  const h = harness({ receive: async () => "ok", apply: async () => "ok", read: async () => "none" });
  Object.assign(h.props.primary, { disabledReason: "서버 명령의 예산이 모자라요." });
  let applies = 0;
  Object.assign(h.props, { applyOnly: {
    label: "승인만 해 두기",
    plan: h.props.primary.plan.slice(0, 2),
    action: { receive: async () => "lost", apply: async () => { applies += 1; return "ok"; }, read: async () => "receive" },
  } });
  h.render();
  assert.equal(h.find("Button", "승인하고 main 에 merge")?.props.disabled, true);
  await h.click("Button", "승인만 해 두기");
  await h.click("Button", "이어서 적용");
  assert.equal(applies, 1);
});

test("실행 전용 단추는 미실행 확인 뒤에만 나오고 확인 창에서 실행만 보내요", async () => {
  const calls: string[] = [];
  let reached: oneAct.OneActReadResult = "apply";
  const h = harness({
    receive: async () => { calls.push("receive"); return "ok"; },
    apply: async () => { calls.push("apply"); return "lost"; },
    execute: async () => { calls.push("execute"); return "ok"; },
    read: async () => reached,
  });
  Object.assign(h.props, { resultActions: () => ({ type: "Button", props: {}, children: ["다른 실행"] }) });
  await h.click("Button", "승인하고 main 에 merge");
  assert.equal(h.find("Button", "main 에 merge"), undefined);
  assert.equal(h.find("Button", "다른 실행"), undefined);
  reached = "execute-not-started";
  await h.click("Button", "다시 읽기");
  await h.click("Button", "main 에 merge");
  assert.deepEqual(calls, ["receive", "apply"]);
  assert.equal(h.find("AlertDialog")?.props.open, true);
  assert.ok(h.find("AlertDialogTitle", "main 에 merge 할까요?"));
  await h.click("AlertDialogAction", "merge");
  assert.deepEqual(calls, ["receive", "apply", "execute"]);
});

test("거절 사유와 다음 길을 보여 주고 낡은 결과에서 카드를 다시 읽어요", async () => {
  const feedback = errorView(new Error("BUDGET_HARD: 예산 한도에 닿았어요."));
  const failed = harness({ receive: async () => ({ status: "failed", feedback }), apply: async () => "ok", read: async () => "none" });
  await failed.click("Button", "승인하고 main 에 merge");
  assert.ok(failed.find("Why", feedback.text));
  assert.equal(failed.find("a", "예산 보기")?.props.href, "#/budget");
  assert.ok(failed.find("Button", "다시 읽기"));

  const stale = harness({
    receive: async () => "ok", apply: async () => ({ status: "stale", feedback: { text: "새 커밋이 왔어요." } }),
    read: async () => { stale.props.viewHash = "next-view"; return "unreadable"; },
  });
  await stale.click("Button", "승인하고 main 에 merge");
  assert.ok(stale.find("Why", "새 커밋이 왔어요."));
  await stale.click("Button", "바뀐 내용 보기");
  stale.render();
  assert.ok(stale.find("Button", "승인하고 main 에 merge"));
});
