import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as oneAct from "../../ui/src/lib/one-act.ts";
import { errorView } from "../../ui/src/lib/plain.ts";
import { apiHarness } from "../helpers/use-api-mock.ts";

const source = readFileSync(new URL("../../ui/src/components/one-act.tsx", import.meta.url), "utf8");
const { code } = transformSync(source, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" });
type Node = { type: string; props: Record<string, any>; children: (Node | string)[] };

function harness(primaryAction: oneAct.OneActAction, sourceText = source) {
  const slots: unknown[] = [];
  let hook = 0;
  let pendingLayout: (() => void)[] = [];
  let tree: Node;
  const react = {
    useState(initial: unknown) {
      const i = hook++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (next: unknown) => { slots[i] = typeof next === "function" ? next(slots[i]) : next; }];
    },
    useRef(initial: unknown) { return react.useState({ current: initial })[0]; },
    useId: () => "why",
    useLayoutEffect(run: () => void) { pendingLayout.push(run); },
    useEffect(run: () => (() => void) | undefined, deps: unknown[]) {
      const i = hook++;
      const before = slots[i] as { deps: unknown[]; cleanup?: () => void } | undefined;
      if (before && deps.every((v, index) => Object.is(v, before.deps[index]))) return;
      pendingLayout.push(() => {
        before?.cleanup?.();
        slots[i] = { deps, cleanup: run() };
      });
    },
  };
  const module = { exports: {} as { OneAct: (props: unknown) => Node } };
  runInNewContext(sourceText === source ? code : transformSync(sourceText, { loader: "tsx", format: "cjs", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    setInterval, clearInterval,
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

const mergeConfirm = { title: "main 에 merge 할까요?", body: "되돌릴 수 없어요.", label: "merge" };

test("RF1 B2: 활동 알림이 와도 열린 merge 확인 버튼이 그대로 켜져 있어요", async () => {
  const api = apiHarness();
  const gatePath = "/api/projects/p/repos/r/merge-gate", cardPath = "/api/projects/p/repos/r/card";
  const gate = api.mount(), card = api.mount();
  gate.render(gatePath); card.render(cardPath);
  for (const req of api.requests) req.resolve({});
  await new Promise(setImmediate);

  let writes = 0;
  const h = harness({ receive: async () => { writes++; return "ok"; }, apply: async () => "ok", read: async () => "none" });
  Object.assign(h.props.primary, { confirm: mergeConfirm });
  h.render();
  await h.click("Button", "승인하고 main 에 merge");
  for (let second = 1; second <= 20; second++) {
    api.advance(1000);
    api.bumpActivity!();
    const confirmationPending = card.render(cardPath).refreshing || gate.render(gatePath).refreshing;
    Object.assign(h.props, { confirmationPending });
    h.render();
    assert.equal(h.find("AlertDialogAction", "merge")?.props.disabled, false);
  }
  assert.equal(api.requests.length, 2);
  assert.equal(writes, 0);
  await h.click("AlertDialogAction", "merge");
  assert.equal(writes, 1);
});

test("RF1 B1: merge 확인 창은 직접 읽었다는 체크와 범위를 받을 때까지 보내지 않아요", async () => {
  const writes: unknown[] = [];
  const h = harness({
    requiresHumanReview: true,
    receive: async () => { writes.push("receive"); return "ok"; },
    apply: async () => { writes.push("apply"); return "ok"; },
    execute: async (_seen, review) => { writes.push(review); return "ok"; },
    read: async () => "none",
  });
  Object.assign(h.props.primary, { confirm: mergeConfirm });
  h.render();
  await h.click("Button", "승인하고 main 에 merge");
  const check = h.find("Checkbox")!;
  const scope = h.find("Input")!;
  assert.equal(check.props.checked, false);
  assert.equal(scope.props.value, "");
  assert.equal(scope.props.maxLength, 200);
  assert.ok(h.find("Why", "변경을 직접 읽었는지 확인해 주세요."));
  const confirm = () => h.find("AlertDialogAction", "merge")!;
  const blocked = () => {
    assert.equal(confirm().props.disabled, true);
    confirm().props.onClick({ preventDefault() {} });
    assert.deepEqual(writes, []);
  };
  blocked();
  check.props.onCheckedChange(true);
  h.render();
  blocked();
  assert.ok(h.find("Why", "읽은 범위를 적어 주세요."));
  const text = "diff와 검사 결과를 읽었어요";
  scope.props.onChange({ target: { value: text } });
  h.render();
  assert.equal(confirm().props.disabled, false);
  // 취소 뒤 다시 열면 이전 확인이 다음 시도에 섞이지 않아요.
  h.find("AlertDialog")!.props.onOpenChange(false);
  h.render();
  await h.click("Button", "승인하고 main 에 merge");
  assert.equal(h.find("Checkbox")!.props.checked, false);
  assert.equal(h.find("Input")!.props.value, "");
  h.find("Checkbox")!.props.onCheckedChange(true);
  h.find("Input")!.props.onChange({ target: { value: text } });
  h.render();
  await h.click("AlertDialogAction", "merge");
  assert.deepEqual(JSON.parse(JSON.stringify(writes)), ["receive", "apply", { read: true, scope: text }]);
});

test("RF1 B7: 다른 경로에서 merge된 변경은 이 카드의 완료로 보여 주지 않아요", async () => {
  const reason = "이 변경은 이미 대상 branch 에 들어가 있어요. 이 카드로 한 일인지는 확인하지 못했어요.";
  const h = harness({
    receive: async () => "lost", apply: async () => assert.fail("적용 요청"),
    read: async () => ({ reached: "unreadable", feedback: { text: reason } }),
  });
  await h.click("Button", "승인하고 main 에 merge");
  assert.ok(h.find("p", reason));
  assert.equal(h.find("span", "✓"), undefined);
  assert.ok(h.find("Button", "다시 읽기"));
});

async function assertChangedConfirm(sourceText = source) {
  let writes = 0;
  const h = harness({ receive: async () => { writes++; return "ok"; }, apply: async () => "ok", read: async () => "none" }, sourceText);
  Object.assign(h.props.primary, { confirm: mergeConfirm });
  const old = { scope: "range", checks: "check-1", review: "review-1" };
  Object.assign(h.props, { confirmationEvidence: old });
  h.render();
  await h.click("Button", "승인하고 main 에 merge");
  Object.assign(h.props.primary, { disabledReason: "merge 판정을 확인하고 있어요." });
  Object.assign(h.props, { confirmationPending: true, confirmationEvidence: { ...old, review: "review-2" }, viewHash: "next-view" });
  h.render();
  const confirm = h.find("AlertDialogAction", "merge")!;
  assert.equal(confirm.props.disabled, true);
  // A queued click must be safe even when the browser already had an old enabled control.
  let prevented = false;
  confirm.props.onClick({ preventDefault() { prevented = true; } });
  await new Promise(setImmediate);
  assert.equal(writes, 0);
  assert.equal(prevented, true);
  assert.ok(h.find("b", "카드가 바뀌어서 멈췄어요."));
  assert.ok(h.find("p", "AI 리뷰나 사람 검토 기록이 바뀌었어요."));
  assert.ok(h.find("AlertDialogCancel", "바뀐 내용 보기"));
}

test("다시 읽는 중에 해시가 달라져도 확인 창이 즉시 바뀐 이유를 보여요", () => assertChangedConfirm());

test("게이트 읽기가 밀려도 별도 카드 읽기에서 확인한 변경은 바로 보여요", async () => {
  const h = harness({ receive: async () => { assert.fail("낡은 보내기가 실행됐어요."); }, apply: async () => "ok", read: async () => "none" });
  Object.assign(h.props.primary, { confirm: mergeConfirm });
  Object.assign(h.props, { confirmationEvidence: { scope: "range", checks: "before", review: "review" },
    checkConfirmation: async () => ({ viewHash: "fresh", evidence: { scope: "range", checks: "after", review: "review" } }) });
  h.render();
  await h.click("Button", "승인하고 main 에 merge");
  Object.assign(h.props, { confirmationPending: true });
  h.render();
  await new Promise(setImmediate);
  h.render();
  assert.ok(h.find("b", "카드가 바뀌어서 멈췄어요."));
  assert.ok(h.find("p", "검사 기록이나 정책이 바뀌었어요."));
  assert.equal(h.props.viewHash, "current-view");
  assert.equal(h.find("AlertDialogAction", "merge")?.props.disabled, true);
});

test("약화 사본 두 개는 변경 안내와 낡은 요청 차단 시험에서 각각 실패해요", async () => {
  const waits = source.replace("{changed && <Notice", "{!confirmationPending && changed && <Notice");
  assert.notEqual(waits, source);
  await assert.rejects(assertChangedConfirm(waits), assert.AssertionError);

  const writes = source
    .replace(/useLayoutEffect\(\(\) => machine\.cardChanged\(confirmHash,[^;]+;/, "")
    .replace(/onClick=\{e => \{\s*if \(confirmBlocked[^]*?else void machine\.confirm\(confirmHash,[^;]+\);/, "onClick={e => { void machine.confirm(seen?.viewHash ?? null);");
  assert.notEqual(writes, waits);
  assert.match(writes, /void machine\.confirm\(seen\?\.viewHash/);
  await assert.rejects(assertChangedConfirm(writes), /1 !== 0/);
});

test("RF1 F1 pending refresh leaves a reviewed confirmation enabled for six seconds", async () => {
  const api = apiHarness();
  const card = api.mount();
  const path = "/api/projects/p/repos/r/card";
  card.render(path);
  api.requests[0]!.resolve({});
  await new Promise(setImmediate);
  const writes: unknown[] = [];
  const h = harness({ requiresHumanReview: true, receive: async seen => { writes.push(seen); return "ok"; }, apply: async () => "ok", read: async () => "none" });
  Object.assign(h.props.primary, { confirm: mergeConfirm });
  h.render();
  await h.click("Button", "승인하고 main 에 merge");
  h.find("Checkbox")!.props.onCheckedChange(true);
  h.find("Input")!.props.onChange({ target: { value: "변경과 검사 결과" } });
  card.render(path, 1);
  assert.equal(api.requests.length, 2);
  for (let second = 0; second <= 6; second++) {
    const read = card.render(path, 1);
    assert.equal(read.refreshing, true);
    Object.assign(h.props, { confirmationPending: read.refreshing });
    h.render();
    assert.equal(h.find("AlertDialogAction", "merge")?.props.disabled, false);
    api.advance(1000);
  }
  await h.click("AlertDialogAction", "merge");
  assert.deepEqual(writes, [{ seenViewHash: "current-view" }]);
});

test("RF1 F1 changed gate hash blocks even when card id, version and view stay the same", async () => {
  const h = harness({ receive: async () => { assert.fail("stale merge wrote"); }, apply: async () => "ok", read: async () => "none" });
  Object.assign(h.props.primary, { confirm: mergeConfirm });
  Object.assign(h.props, { confirmationId: "card:1", confirmationGateHash: "gate-before" });
  h.render();
  await h.click("Button", "승인하고 main 에 merge");
  Object.assign(h.props, { confirmationGateHash: "gate-after" });
  h.render();
  assert.equal(h.find("AlertDialogAction", "merge")?.props.disabled, true);
  assert.ok(h.find("b", "카드가 바뀌어서 멈췄어요."));
  assert.ok(h.find("p", "merge 판정이 바뀌었어요."));
});

test("RF1 D3-5 changing only the card version or merge target stops confirmation", async () => {
  const id = JSON.stringify(["refs/heads/main", "card", 1]);
  for (const changedId of [["refs/heads/main", "card", 2], ["refs/heads/release", "card", 1]]) {
    let writes = 0;
    const h = harness({ receive: async () => { writes++; return "ok"; }, apply: async () => "ok", read: async () => "none" });
    Object.assign(h.props.primary, { confirm: mergeConfirm });
    Object.assign(h.props, { confirmationId: id, confirmationGateHash: "same-gate" });
    h.render();
    await h.click("Button", "승인하고 main 에 merge");
    assert.equal(h.find("AlertDialogAction", "merge")?.props.disabled, false);
    Object.assign(h.props, { confirmationId: JSON.stringify(changedId) });
    h.render();
    const button = h.find("AlertDialogAction", "merge")!;
    assert.equal(button.props.disabled, true);
    assert.ok(h.find("b", "카드가 바뀌어서 멈췄어요."));
    assert.ok(h.find("p", "카드의 버전이나 merge 대상이 바뀌었어요."));
    button.props.onClick({ preventDefault() {} });
    await new Promise(setImmediate);
    assert.equal(writes, 0);
  }
});

test("RF1 F1 a failed read blocks the open confirmation and its click handler", async () => {
  let writes = 0;
  const h = harness({ receive: async () => { writes++; return "ok"; }, apply: async () => "ok", read: async () => "none" });
  Object.assign(h.props.primary, { confirm: mergeConfirm });
  Object.assign(h.props, { viewHash: null });
  h.render();
  assert.equal(h.find("Button", "승인하고 main 에 merge")?.props.disabled, true);
  Object.assign(h.props, { viewHash: "current-view" });
  h.render();
  await h.click("Button", "승인하고 main 에 merge");
  Object.assign(h.props, { disabledReason: "카드를 읽지 못했어요. 다시 읽어 주세요." });
  h.render();
  const button = h.find("AlertDialogAction", "merge")!;
  assert.equal(button.props.disabled, true);
  button.props.onClick({ preventDefault() {} });
  await new Promise(setImmediate);
  assert.equal(writes, 0);
});

test("RF1 F1 stale write feedback remains visible even when refresh already found another gate", async () => {
  const h = harness({
    receive: async () => {
      Object.assign(h.props, { confirmationGateHash: "new-gate", viewHash: "new-view" });
      return { status: "stale", feedback: { text: "서버 판정이 달라졌어요." } };
    },
    apply: async () => { assert.fail("stale approval was applied"); },
    read: async () => "unreadable",
  });
  Object.assign(h.props.primary, { confirm: mergeConfirm });
  Object.assign(h.props, { confirmationPending: true, confirmationGateHash: "old-gate" });
  h.render();
  await h.click("Button", "승인하고 main 에 merge");
  await h.click("AlertDialogAction", "merge");
  h.render();
  assert.ok(h.find("p", "카드가 바뀌어서 멈췄어요."));
  await h.click("Button", "바뀐 내용 보기");
  h.render();
  assert.ok(h.find("Button", "승인하고 main 에 merge"));
});

test("RF1 F1 rereading a stale gate can recover even when the view hash stays the same", async () => {
  const h = harness({
    receive: async () => "stale",
    apply: async () => { assert.fail("stale approval was applied"); },
    read: async () => {
      Object.assign(h.props, { confirmationGateHash: "gate-new" });
      return "unreadable";
    },
  });
  Object.assign(h.props.primary, { confirm: mergeConfirm });
  Object.assign(h.props, { confirmationGateHash: "gate-old" });
  h.render();
  await h.click("Button", "승인하고 main 에 merge");
  await h.click("AlertDialogAction", "merge");
  assert.ok(h.find("p", "카드가 바뀌어서 멈췄어요."));
  await h.click("Button", "바뀐 내용 보기");
  h.render();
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

test("실행 전용 버튼은 미실행 확인 뒤에만 나오고 확인 창에서 실행만 보내요", async () => {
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
