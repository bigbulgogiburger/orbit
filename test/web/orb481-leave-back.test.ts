// #481 붙이던 서버 화면에서 브라우저 뒤로 - 남겨 둘까요 창이 바로 닫히지 않고, 다음 뒤로도 앱 밖으로 나가지 않는다.
// 진짜 guardLeave(observe-wizard.tsx)와 진짜 useHashClose 를 흉내 낸 브라우저(기록 칸 · popstate 뒤 다음 task 의 hashchange)에 건다.
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { loose, src } from "./home-render.ts";

const OUT = "(앱 밖)";
const STAY = "#/observe/new?kind=ssh&source=s1";
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

function browser(entries: string[]) {
  // event.target instanceof Element 가 참이도록 document 를 Element 로 만든다 - closest 가 누른 링크를 돌려준다.
  let clicked: { hash: string; target: string } | null = null;
  class Element extends EventTarget { closest() { return clicked; } }
  const win = new EventTarget();
  const doc = new Element();
  const stack = [...entries];
  let index = stack.length - 1;
  const location = { get hash() { return stack[index]!; } };
  Object.assign(win, { location });
  const history = {
    state: null,
    pushState(_s: unknown, _t: string, url: string) { stack.splice(index + 1); stack.push(url); index++; },
    replaceState(_s: unknown, _t: string, url: string) { stack[index] = url; },
  };
  // 브라우저처럼 popstate 는 옮긴 그 자리에서, hashchange 는 다음 task 에 - 그 사이에 창이 그려진다.
  const moved = async (from: string) => {
    const to = stack[index]!;
    if (to === OUT) return; // 다른 사이트로 나가면 이 문서는 내려가 청취기가 아무것도 받지 못한다.
    win.dispatchEvent(new Event("popstate"));
    if (to !== from) { await tick(); win.dispatchEvent(new Event("hashchange")); }
  };
  const back = async () => { const from = stack[index]!; index--; await moved(from); };
  const navigate = async (hash: string) => { const from = stack[index]!; stack.splice(index + 1); stack.push(hash); index++; await moved(from); };
  const click = (hash: string) => {
    clicked = { hash, target: "" };
    const event = Object.assign(new Event("click", { cancelable: true }), { button: 0, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false });
    doc.dispatchEvent(event);
    clicked = null;
    return event.defaultPrevented;
  };
  const globals = { window: win, document: doc, history, location, Element, URLSearchParams };
  return { win, stack, at: () => index, location, back, navigate, click, globals };
}

function load(file: string, globals: Record<string, unknown>, react: unknown = loose) {
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(src(file), { loader: file.endsWith(".tsx") ? "tsx" : "ts", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, ...globals, Fragment: "Fragment", jsx: () => null,
    require: (name: string) => name === "react" ? react : loose,
  });
  return module.exports;
}

/** 붙이던 서버 화면: 막기 + 창(AlertDialog 의 useHashClose) + 길 청취기(useRoute). */
function wizard(entries: string[]) {
  const b = browser(entries);
  const { guardLeave } = load("pages/observe-wizard.tsx", b.globals);
  // useHashClose 는 창이 열릴 때 한 번 effect 를 단다 - 상태 바꾸기는 쓰지 않는 제어형.
  const hook = load("hooks/use-hash-close.ts", b.globals, { useState: (v: unknown) => [v, () => {}], useEffect: (run: () => () => void) => { cleanups.push(run()); } });
  const cleanups: (() => void)[] = [];
  const state = { exit: null as string | null, asked: [] as string[], allowed: false, routed: [] as string[] };
  const closeDialog = () => { state.exit = null; for (const off of cleanups.splice(0)) off(); };
  const ask = (target: string) => {
    state.asked.push(target);
    const mount = state.exit === null;
    state.exit = target;
    if (mount) hook.useHashClose(true, (open: boolean) => { if (!open) closeDialog(); });
  };
  const off = guardLeave("s1", () => !state.allowed, ask);
  // 브라우저는 window 에서 capture 청취기(막기)를 먼저 부른다 - 길 청취기는 그 뒤에 단다.
  b.win.addEventListener("hashchange", () => state.routed.push(b.location.hash));
  return { ...b, state, closeDialog, off };
}

test("#481 뒤로를 누르면 남겨 둘까요 창이 떠 있고 고를 수 있다", async () => {
  const w = wizard([OUT, "#/observe", STAY]);
  await w.back();
  assert.equal(w.state.exit, "#/observe", "뒤로 뒤에 창이 닫혀 있어요(hashchange 로 useHashClose 가 닫음)");
  assert.deepEqual(w.state.asked, ["#/observe"], "되돌린 주소로 다시 묻지 않아요");
  assert.equal(w.location.hash, STAY, "붙이던 서버 화면에 머물러요");
  assert.deepEqual(w.state.routed, [], "되돌린 hashchange 는 길 청취기에 넘기지 않아요");
  w.off();
});

test("#481 「계속 붙이기」 뒤 다시 뒤로 - 같은 창이 또 뜨고 앱 밖으로 나가지 않는다", async () => {
  const w = wizard([OUT, "#/observe", STAY]);
  await w.back();
  assert.equal(w.state.exit, "#/observe");
  w.closeDialog();
  await w.back();
  assert.notEqual(w.stack[w.at()], OUT, "두 번째 뒤로에 앱 밖으로 나갔어요");
  assert.equal(w.state.exit, "#/observe", "두 번째 뒤로에 창이 뜨지 않았어요");
  assert.equal(w.location.hash, STAY);
  assert.equal(w.stack[w.at() - 1], "#/observe", "뒤로 갈 항목(모니터링)이 남아 있어요");
  w.off();
});

test("#481 링크로 떠나는 길은 그대로 - 막고 묻고, 기록은 늘지 않는다", () => {
  const w = wizard([OUT, "#/observe", STAY]);
  assert.equal(w.click("#/settings"), true, "링크 이동을 막아요");
  assert.equal(w.state.exit, "#/settings");
  assert.deepEqual(w.stack, [OUT, "#/observe", STAY]);
  w.off();
});

test("#481 「남겨 두기」(떠나도 됨) · 단계 이동은 막지 않고 길 청취기가 받는다", async () => {
  const w = wizard([OUT, "#/observe", STAY]);
  await w.navigate("#/observe/new?step=2&source=s1");
  assert.deepEqual(w.state.asked, []);
  assert.deepEqual(w.state.routed, ["#/observe/new?step=2&source=s1"]);
  w.state.allowed = true;
  await w.navigate("#/observe");
  assert.deepEqual(w.state.asked, []);
  assert.equal(w.location.hash, "#/observe");
  assert.deepEqual(w.state.routed, ["#/observe/new?step=2&source=s1", "#/observe"]);
  w.off();
});

test("#481 화면은 guardLeave 로 막는다 - 떠나도 됨 · 저장 중 · 끝난 결과를 그대로 넘긴다", () => {
  const page = src("pages/observe-wizard.tsx");
  assert.match(page, /useLayoutEffect\(\(\) => guardLeave\(id, \(\) => !leaveAllowed\.current && !result && \(!!id \|\| pending\.current\),\n\s+target => \{ if \(!pending\.current\) openExit\(target\); \}\), \[query, id, result\]\);/);
});
