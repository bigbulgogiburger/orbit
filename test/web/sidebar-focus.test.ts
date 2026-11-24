// 실제 sidebar.tsx 를 실행하고 React·DOM·Sheet 수명주기만 대역으로 제공한다.
// Radix 의 실제 애니메이션·inert·브라우저별 초점은 별도 npm pack UAT 로 확인한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { confirmationChanged, freezeConfirmation } from "../../ui/src/lib/confirm.ts";

const source = readFileSync(new URL("../../ui/src/components/ui/sidebar.tsx", import.meta.url), "utf8");
const commonSource = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8");
type Node = { type: string; props: Record<string, any>; children: unknown[] };

function harness() {
  const listeners = new Map<string, Set<(event: any) => void>>();
  const input = (type: string, target = document.activeElement) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn({ type, target });
  };
  const document = {
    body: null as unknown as Element, activeElement: null as unknown as Element,
    getElementById: (): Element => main,
    querySelector: () => null,
    addEventListener(type: string, fn: (event: any) => void, capture: boolean) { assert.equal(capture, true); listeners.set(type, new Set([...(listeners.get(type) ?? []), fn])); },
    removeEventListener(type: string, fn: (event: any) => void) { listeners.get(type)?.delete(fn); },
  };
  class Element {
    isConnected = true;
    disabled = false;
    hidden = false;
    blocked = false;
    attributes = new Map<string, string>();
    readonly parent: Element | null;
    constructor(parent: Element | null = null) { this.parent = parent; }
    contains(other: Element | null): boolean { return other === this || !!other?.parent && this.contains(other.parent); }
    getAttribute(name: string) { return this.attributes.get(name) ?? null; }
    closest(selector: string): Element | null {
      if (selector === '[role="alertdialog"]') {
        for (let el: Element | null = this; el; el = el.parent) if (el.getAttribute("role") === "alertdialog") return el;
        return null;
      }
      return this.blocked ? this : null;
    }
    matches() { return this.disabled; }
    getClientRects() { return this.hidden ? [] : [{}]; }
    focus() {
      if (this.isConnected && !this.disabled && !this.hidden && !this.blocked && document.activeElement !== this) {
        document.activeElement = this; input("focusin", this);
      }
    }
    remove() { this.isConnected = false; if (document.activeElement === this) document.activeElement = document.body; }
  }
  document.body = new Element(); document.activeElement = document.body;
  const main = new Element(document.body), opener = new Element(document.body), elsewhere = new Element(main);
  let dialog = new Element(document.body), link = new Element(dialog);
  const location = { hash: "#/" };
  const instances = new Map<string, { slots: any[]; effects: { deps: unknown[]; cleanup?: () => void }[] }>();
  let instance: ReturnType<typeof instances.get>;
  let slot = 0, effect = 0, context: any;
  const pending: (() => void)[] = [];
  const react = {
    createContext: () => ({ Provider: "Provider" }), useContext: () => context,
    useState(initial: unknown) {
      const slots = instance!.slots, i = slot++;
      if (!(i in slots)) slots[i] = typeof initial === "function" ? initial() : initial;
      return [slots[i], (v: any) => { slots[i] = typeof v === "function" ? v(slots[i]) : v; }];
    },
    useRef(initial: unknown) {
      const slots = instance!.slots, i = slot++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useMemo: (fn: () => unknown) => fn(), useCallback: (fn: unknown) => fn,
    useEffect(setup: () => (() => void) | undefined, deps: unknown[]) {
      const effects = instance!.effects, i = effect++, old = effects[i];
      if (!old || deps.some((v, n) => !Object.is(v, old.deps[n]))) pending.push(() => {
        old?.cleanup?.(); effects[i] = { deps, cleanup: setup() };
      });
    },
  };
  const hooks = { ...react, useLayoutEffect: react.useEffect };
  let isMobile = true;
  const common = { exports: {} as Record<string, any> };
  const globals = {
    document, location, window: { location, addEventListener() {}, removeEventListener() {} },
    HTMLElement: Element, Element, localStorage: { getItem: () => null },
    jsx(type: string, props: Node["props"] | null, ...children: unknown[]) { return { type, props: props ?? {}, children }; },
    require(name: string) {
      if (name === "react") return hooks;
      if (name === "@/components/common") return common.exports;
      if (name === "@/hooks/use-mobile") return { useIsMobile: () => isMobile, useIsNarrow: () => true };
      if (name === "cn") return { cn: () => "" };
      if (name === "@/lib/confirm") return { confirmationChanged, freezeConfirmation };
      if (name === "@/lib/store") return { toast() {}, sessionChangeStore: {}, useStore: () => null }; // 세션 변경 띠 없음
      if (name === "class-variance-authority") return { cva: () => () => "" };
      return new Proxy({}, { get: (_, key) => String(key) });
    },
  };
  function load(source: string, module: typeof common) {
    runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code,
      { ...globals, module, exports: module.exports, Fragment: "Fragment" });
  }
  load(commonSource, common);
  // #84와 메뉴가 같은 문서의 실제 입력 번호표를 사용한다.
  instance = { slots: [], effects: [] };
  common.exports.ActionButton({ children: "공유 감시자 설치" });
  pending.splice(0);
  const module = { exports: {} as Record<string, any> };
  load(source, module);
  function component(name: string, props = {}): Node {
    instance = instances.get(name);
    if (!instance) { instance = { slots: [], effects: [] }; instances.set(name, instance); }
    slot = 0; effect = 0;
    return module.exports[name](props);
  }
  const find = (type: string, node: any): Node | undefined => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.map((n) => find(type, n)).find(Boolean);
    return node.type === type ? node : node.children?.map((n: unknown) => find(type, n)).find(Boolean);
  };
  let sheet: Node, content: Node, finishClose: () => void;
  function closingCallback() {
    const closing = content;
    const closingDialog = dialog;
    return () => {
      if (closingDialog.contains(document.activeElement)) document.activeElement = document.body;
      closing.props.onCloseAutoFocus?.({ target: closingDialog, currentTarget: closingDialog, preventDefault() {} });
    };
  }
  function render() {
    context = component("SidebarProvider").props.value;
    const trigger = component("SidebarTrigger");
    const ref = trigger.props.ref;
    if (typeof ref === "function") ref(opener); else if (ref) ref.current = opener;
    sheet = component("Sidebar"); content = find("SheetContent", sheet)!;
    for (const fn of pending.splice(0)) fn();
  }
  render();
  return {
    document, opener, main, elsewhere, location, currentInputSeq: common.exports.currentInputSeq,
    openConfirmation() {
      const alert = new Element(document.body), cancel = new Element(alert);
      alert.attributes.set("role", "alertdialog"); alert.attributes.set("data-state", "open"); cancel.focus();
      return { button: cancel, cancel() { alert.attributes.set("data-state", "closed"); cancel.remove(); } };
    },
    open(focus = true) {
      dialog = new Element(document.body); link = new Element(dialog);
      if (focus) { opener.focus(); component("SidebarTrigger").props.onClick({ currentTarget: opener }); }
      else context.setOpenMobile(true);
      render();
      assert.equal(sheet.props.open, true);
      if (focus) { content.props.onOpenAutoFocus?.({ target: dialog }); link.focus(); }
    },
    close(navigate = false) {
      finishClose = closingCallback();
      if (navigate) { location.hash = "#/work"; context.setOpenMobile(false); }
      else sheet.props.onOpenChange(false);
      render(); assert.equal(sheet.props.open, false); return finishClose;
    },
    finishClose() { finishClose(); },
    resize(mobile: boolean) {
      const finish = closingCallback(); isMobile = mobile; render(); render(); return finish;
    },
    input,
    unmount() { for (const inst of instances.values()) for (const e of inst.effects) e.cleanup?.(); },
    get listenerCount() { return [...listeners.values()].reduce((n, xs) => n + xs.size, 0); },
  };
}

for (const how of ["Esc", "바깥 누르기", "닫기 버튼"]) {
  test(`모바일 ${how}: Sheet 제거 뒤 실제 열기 버튼으로 초점 복귀`, () => {
    const h = harness(); h.open(); h.close(); h.finishClose();
    assert.equal(h.document.activeElement, h.opener);
  });
}

test("메뉴 링크로 다른 화면 이동: 기존 본문 초점 규칙을 따른다", () => {
  const h = harness(); h.open(); h.close(true); h.finishClose();
  assert.equal(h.document.activeElement, h.main);
});

test("현재 화면 메뉴 링크: 열기 버튼으로 복귀", () => {
  const h = harness(); h.open(); h.close(); h.finishClose();
  assert.equal(h.document.activeElement, h.opener);
});

test("빈 해시 홈에서 #/ 홈 메뉴 누르기도 같은 화면으로 처리", () => {
  const h = harness(); h.location.hash = ""; h.open(); h.location.hash = "#/"; h.close(); h.finishClose();
  assert.equal(h.document.activeElement, h.opener);
});

for (const type of ["pointerdown", "keydown"]) {
  test(`닫는 사이 ${type}: BODY에 남아도 초점을 빼앗지 않는다`, () => {
    const h = harness(); h.open(); h.close(); h.input(type); h.finishClose();
    assert.equal(h.document.activeElement, h.document.body);
  });
}

test("닫는 사이 다른 곳의 초점은 유지", () => {
  const h = harness(); h.open(); h.close(); h.elsewhere.focus(); h.finishClose();
  assert.equal(h.document.activeElement, h.elsewhere);
});

for (const property of ["hidden", "disabled", "blocked", "isConnected"] as const) {
  test(`복귀 대상 ${property}: 쓸 수 없는 열기 버튼에는 복귀하지 않는다`, () => {
    const h = harness(); h.open(); h.close(); h.opener[property] = property !== "isConnected"; h.finishClose();
    assert.equal(h.document.activeElement, h.document.body);
  });
}

test("두 번째 열기·닫기도 복귀하고 해제 뒤 메뉴 감시자가 남지 않는다", () => {
  const h = harness();
  for (let i = 0; i < 2; i++) { h.open(); h.close(); h.finishClose(); assert.equal(h.document.activeElement, h.opener); }
  h.unmount(); assert.equal(h.listenerCount, 3); // 문서 수명의 #84 감시자만 남는다.
});

test("r1: 이전 닫힘 콜백이 재개방 뒤 도착해도 다음 Esc 복귀를 지우지 않는다", () => {
  const h = harness(); h.open(); const previous = h.close();
  h.open(); const active = h.document.activeElement; previous();
  assert.equal(h.document.activeElement, active);
  h.close(); h.finishClose();
  assert.equal(h.document.activeElement, h.opener);
});

test("r1: 360→768 전환 뒤 BODY 입력은 대기 중 메뉴 복귀를 취소한다", () => {
  const h = harness(); h.open(); const previous = h.resize(false);
  h.document.activeElement = h.document.body; h.input("pointerdown"); previous();
  assert.equal(h.document.activeElement, h.document.body);
});

test("r1: 닫히는 사이 focusin 후 그 버튼이 사라져도 BODY 초점을 빼앗지 않는다", () => {
  const h = harness(); h.open(); h.close(); h.elsewhere.focus(); h.elsewhere.remove(); h.finishClose();
  assert.equal(h.document.activeElement, h.document.body);
});

test("같은 입력 번호라도 새 세대가 열리고 닫힌 뒤 이전 복귀는 무효", () => {
  const h = harness(); h.open(); const previous = h.close();
  h.document.activeElement = h.document.body; h.open(false); h.close(); previous();
  assert.equal(h.document.activeElement, h.document.body);
  h.finishClose(); assert.equal(h.document.activeElement, h.opener);
});

test("메뉴와 ActionButton은 문서 capture 감시자 세 개를 공유한다", () => {
  const h = harness(); assert.equal(h.listenerCount, 3);
  h.open(); assert.equal(h.listenerCount, 3);
  h.close(); assert.equal(h.listenerCount, 3);
  h.finishClose(); h.unmount(); assert.equal(h.listenerCount, 3);
});

test("닫기를 요청한 Esc까지 센 뒤 기록하고 복귀 focusin은 입력 번호를 바꾸지 않는다", () => {
  const h = harness(); h.open(); h.input("keydown"); h.close();
  const seq = h.currentInputSeq(); h.finishClose();
  assert.equal(h.document.activeElement, h.opener);
  assert.equal(h.currentInputSeq(), seq);
});

for (const type of ["pointerdown", "keydown", "focusin"]) {
  test(`r2: 열린 확인창 안 ${type} 뒤 취소하면 늦은 메뉴 복귀가 BODY 초점을 빼앗지 않는다`, () => {
    const h = harness(), confirmation = h.openConfirmation();
    h.open(); h.close(); const seq = h.currentInputSeq();
    if (type === "focusin") confirmation.button.focus();
    else h.input(type, confirmation.button);
    confirmation.cancel(); h.finishClose();
    assert.equal(h.document.activeElement, h.document.body);
    assert.equal(h.currentInputSeq(), seq + 1);
    assert.equal(h.listenerCount, 3);
  });
}
