// 실제 common.tsx 를 esbuild 로 실행한다. React·DOM·Radix 수명주기만 작은 대역으로 제공한다.
// 실제 브라우저의 키보드·초점 확인은 별도 패키지 UAT 에서 수행한다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";

const source = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8");
type Node = { type: string; props: Record<string, any>; children: unknown[] };

function harness(shared?: any) {
  const document = shared?.document ?? { body: null as unknown as Element, activeElement: null as unknown as Element };
  if (!shared) {
    const listeners = new Map<string, Set<(event: any) => void>>();
    Object.assign(document, {
      listeners,
      addEventListener(type: string, fn: (event: any) => void, capture: boolean) {
        assert.equal(capture, true); listeners.set(type, new Set([...(listeners.get(type) ?? []), fn]));
      },
      removeEventListener(type: string, fn: (event: any) => void, capture: boolean) {
        assert.equal(capture, true); listeners.get(type)?.delete(fn);
      },
      dispatch(type: string, target: any, key?: string) { for (const fn of [...(listeners.get(type) ?? [])]) fn({ type, target, key }); },
    });
  }
  class Element {
    disabled = false;
    isConnected = true;
    hidden = false;
    tabIndex = -1;
    attributes = new Map<string, string>();
    listeners = new Map<string, (() => void)[]>();
    onBlur?: (event: any) => void;
    getAttribute(name: string) { return this.attributes.get(name) ?? null; }
    setAttribute(name: string, value: string) { this.attributes.set(name, value); if (name === "tabindex") this.tabIndex = Number(value); }
    removeAttribute(name: string) { this.attributes.delete(name); if (name === "tabindex") this.tabIndex = -1; }
    addEventListener(name: string, fn: () => void) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]); }
    children: Element[] = [];
    readonly tagName: string;
    readonly parentElement: Element | null;
    constructor(tagName: string, parentElement: Element | null = null) {
      this.tagName = tagName;
      this.parentElement = parentElement;
      parentElement?.children.push(this);
    }
    matches(selector: string): boolean {
      return selector.split(",").some((s) => {
        s = s.trim();
        if (s === '[aria-disabled="true"]') return this.getAttribute("aria-disabled") === "true";
        if (s === '[role="alertdialog"]') return this.tagName === "ALERTDIALOG";
        const attr = /^\[([\w-]+)(?:=["']([^"']*)["'])?\]$/.exec(s);
        if (attr) return attr[2] === undefined ? this.attributes.has(attr[1]!) : this.getAttribute(attr[1]!) === attr[2];
        if (s === ":disabled") return this.disabled;
        if (s === "[hidden]") return this.hidden;
        if (s === '[role="alertdialog"]') return this.tagName === "ALERTDIALOG";
        return s.toUpperCase() === this.tagName;
      });
    }
    contains(other: Element | null): boolean {
      for (let el = other; el; el = el.parentElement) if (el === this) return true;
      return false;
    }
    closest(selector: string): Element | null {
      for (let el: Element | null = this; el; el = el.parentElement) if (el.matches(selector)) return el;
      return null;
    }
    querySelectorAll(selector: string): Element[] {
      return this.children.flatMap((child) => [child, ...child.querySelectorAll("*")])
        .filter((el) => selector === "*" || el.matches(selector));
    }
    querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
    getClientRects() { return this.isConnected && !this.hidden ? [{}] : []; }
    focus() {
      if (this.isConnected && !this.disabled && !this.hidden && document.activeElement !== this) {
        const old = document.activeElement;
        document.activeElement = this;
        for (const fn of old?.listeners?.get("blur") ?? []) fn();
        old?.listeners?.delete("blur");
        old?.onBlur?.({ relatedTarget: this });
        document.dispatch("focusin", this);
      }
    }
    remove() {
      this.isConnected = false;
      for (const child of this.children) child.remove();
      if (document.activeElement === this) document.activeElement = document.body;
    }
  }
  if (!shared) { document.body = new Element("BODY"); document.activeElement = document.body; }
  const main = new Element("MAIN", document.body);
  const card = new Element("SECTION", main);
  const heading = new Element("H2", card);
  const row = new Element("DIV", card);
  const opener = new Element("BUTTON", row);
  const next = new Element("BUTTON", row);
  const elsewhere = new Element("BUTTON", main);
  const dialog = new Element("ALERTDIALOG", document.body);
  const cancel = new Element("BUTTON", dialog);
  const action = new Element("BUTTON", dialog);
  const slots: any[] = [];
  const effects: { deps: unknown[]; cleanup?: () => void }[] = [];
  const pending: (() => void)[] = [];
  const frames: (() => void)[] = shared?.frames ?? [];
  const messages: unknown[][] = [];
  let slot = 0;
  let effect = 0;
  let tree: Node;
  let open = false;
  let deferClose = false;
  let closeAnimation: (() => void) | null = null;
  let finish!: () => void;
  let calls = 0;
  let value = "before";
  let received: unknown;
  const props = {
    disabled: false, children: "열기", confirm: "진행할까요?", freeze: () => value,
    changed: (f: string) => f !== value,
    onAct: (f: string) => { calls++; received = f; return new Promise<void>((resolve) => { finish = resolve; }); },
    after: () => {}, ok: "끝",
  };
  const react = {
    useState(initial: unknown) {
      const i = slot++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], (v: any) => { slots[i] = typeof v === "function" ? v(slots[i]) : v; }];
    },
    useRef(initial: unknown) {
      const i = slot++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useEffect(setup: () => (() => void) | undefined, deps: unknown[]) {
      const i = effect++;
      const prev = effects[i];
      if (!prev || deps.some((v, n) => !Object.is(v, prev.deps[n]))) {
        pending.push(() => { prev?.cleanup?.(); effects[i] = { deps, cleanup: setup() }; });
      }
    },
  };
  const hooks = { ...react, useLayoutEffect: react.useEffect };
  const runtime = shared?.runtime ?? { hooks: null as any };
  const module = shared?.module ?? { exports: {} as Record<string, any> };
  if (!shared) runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, document, HTMLElement: Element, Error, Fragment: "Fragment",
    requestAnimationFrame(fn: () => void) { frames.push(fn); },
    jsx(type: string, props: Node["props"] | null, ...children: unknown[]) { return { type, props: props ?? {}, children }; },
    require(name: string) {
      if (name === "react") return new Proxy({}, { get: (_, key) => runtime.hooks[key] });
      if (name === "cn") return { cn: (...xs: unknown[]) => xs.filter(Boolean).join(" ") };
      if (name === "@/lib/store") return { toast: (...args: unknown[]) => messages.push(args) };
      return new Proxy({}, { get: (_, key) => String(key) });
    },
  });
  const find = (type: string, node: unknown = tree): Node | undefined => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.map((n) => find(type, n)).find(Boolean);
    const n = node as Node;
    return n.type === type ? n : n.children?.map((child) => find(type, child)).find(Boolean);
  };
  function render() {
    const oldContent = find("AlertDialogContent");
    slot = 0; effect = 0;
    runtime.hooks = hooks;
    tree = module.exports.ActionButton(props);
    const ref = find("Button")!.props.ref;
    if (ref) ref.current = opener;
    opener.onBlur = find("Button")!.props.onBlur;
    opener.disabled = Boolean(find("Button")!.props.disabled);
    opener.setAttribute("aria-disabled", String(Boolean(find("Button")!.props["aria-disabled"])));
    if (opener.disabled && document.activeElement === opener) document.activeElement = document.body;
    const asking = Boolean(find("AlertDialog")?.props.open);
    const dialogRef = find("AlertDialogContent")?.props.ref;
    if (asking && dialogRef) { if (typeof dialogRef === "function") dialogRef(dialog); else dialogRef.current = dialog; }
    if (asking) dialog.setAttribute("data-state", "open");
    if (!open && asking) { dialog.isConnected = true; for (const child of dialog.querySelectorAll("*")) child.isConnected = true; cancel.focus(); }
    if (open && !asking) {
      dialog.setAttribute("data-state", "closed");
      closeAnimation = () => {
        // 다른 곳으로 옮긴 초점은 지우지 않는다. 닫힌 dialog 안의 초점만 DOM 제거로 BODY가 된다.
        dialog.remove();
        let prevented = false;
        oldContent?.props.onCloseAutoFocus?.({ target: dialog, preventDefault() { prevented = true; } });
        if (!prevented && document.activeElement === document.body) document.activeElement = document.body;
        if (dialogRef) { if (typeof dialogRef === "function") dialogRef(null); else dialogRef.current = null; }
        closeAnimation = null;
      };
      if (!deferClose) closeAnimation();
    }
    open = asking;
    for (const fn of pending.splice(0)) fn();
  }
  const click = () => { opener.focus(); find("Button")!.props.onClick({ currentTarget: opener }); render(); };
  const close = () => { find("AlertDialog")!.props.onOpenChange(false); render(); };
  const confirm = () => {
    action.focus();
    find("AlertDialogAction")!.props.onClick({ preventDefault() {} });
    render();
  };
  const flush = () => { for (const fn of frames.splice(0)) fn(); };
  const unmount = (runFrames = true) => {
    for (const e of effects) e.cleanup?.();
    opener.remove();
    const ref = find("Button")!.props.ref;
    if (ref) ref.current = null;
    if (runFrames) flush();
  };
  render();
  return {
    document, module, runtime, frames, opener, next, row, card, main, heading, elsewhere, props, messages, find, render, click, close, confirm, flush, unmount,
    set deferClose(value: boolean) { deferClose = value; },
    endClose() { closeAnimation?.(); },
    pointer(target = document.body) { document.dispatch("pointerdown", target); target.focus(); },
    key(key: string, target = document.activeElement) { document.dispatch("keydown", target, key); },
    get listenerCount() { return [...document.listeners.values()].reduce((n: number, xs: Set<unknown>) => n + xs.size, 0); },
    addCardButton() { return new Element("BUTTON", card); },
    setValue(v: string) { value = v; render(); },
    get calls() { return calls; }, get received() { return received; },
    async finish() { finish(); await new Promise(setImmediate); render(); flush(); },
  };
}

for (const how of ["취소", "Esc"]) {
  test(`${how}: 확인창이 닫히면 document.activeElement 는 연 단추`, () => {
    const h = harness(); h.click();
    assert.equal(h.document.activeElement.tagName, "BUTTON");
    // 두 입력 모두 Radix 의 onOpenChange(false) 로 공통 부품에 전달된다.
    h.close(); h.flush();
    assert.equal(h.document.activeElement, h.opener);
    assert.equal(h.calls, 0);
  });
}

test("확인: busy 동안 원래 단추 초점을 유지하고 중복 실행을 막는다", async () => {
  const h = harness(); h.click(); h.confirm(); h.flush();
  assert.equal(h.opener.disabled, false);
  assert.equal(h.find("Button")!.props["aria-disabled"], true);
  assert.equal(h.find("Button")!.props["aria-busy"], true);
  assert.match(h.find("Button")!.props.className, /aria-disabled:pointer-events-none/);
  assert.match(h.find("Button")!.props.className, /aria-disabled:opacity-50/);
  assert.equal(h.document.activeElement, h.opener);
  h.click();
  assert.equal(h.find("AlertDialog")!.props.open, false);
  assert.equal(h.calls, 1);
  assert.equal(h.received, "before");
  assert.deepEqual(h.messages, [], "완료 전에 성공 안내가 없다");
  await h.finish();
  assert.equal(h.document.activeElement, h.opener);
  assert.deepEqual(h.messages, [["끝", "ok"]]);
  assert.equal(h.find("Button")!.props["aria-disabled"], undefined);
  assert.equal(h.find("Button")!.props["aria-busy"], undefined);
});

test("확인: 완료 후 단추가 사라지면 같은 행동 줄의 활성 단추", async () => {
  const h = harness();
  h.props.after = () => h.unmount();
  h.click(); h.confirm();
  await h.finish();
  assert.equal(h.opener.isConnected, false);
  assert.equal(h.document.activeElement, h.next);
});

test("확인: 뒤늦은 화면 갱신으로 단추가 사라져도 주변으로 복원", async () => {
  const h = harness(); h.click(); h.confirm(); await h.finish();
  assert.equal(h.document.activeElement, h.opener);
  h.unmount();
  assert.equal(h.document.activeElement, h.next);
});

test("취소: 연 단추가 사라졌으면 같은 카드, 활성 단추도 없으면 제목", () => {
  const h = harness(); h.click(); h.opener.remove(); h.next.disabled = true;
  h.close(); h.flush();
  assert.equal(h.document.activeElement, h.heading);
  assert.equal(h.heading.tabIndex, -1);
});

test("확인: 행동 줄이 사라지면 같은 카드의 활성 단추", async () => {
  const h = harness(); const cardButton = h.addCardButton();
  h.props.after = () => { h.row.remove(); h.unmount(); };
  h.click(); h.confirm();
  await h.finish();
  assert.equal(h.document.activeElement, cardButton);
});

test("비동기 작업 중 사용자가 옮긴 초점은 완료·제거 때 빼앗지 않는다", async () => {
  const h = harness(); h.click(); h.confirm(); h.flush(); h.elsewhere.focus();
  await h.finish(); h.unmount();
  assert.equal(h.document.activeElement, h.elsewhere);
});

test("확인창 없는 행동도 완료 후 단추가 제거되면 같은 줄로 복원", async () => {
  const h = harness(); h.props.confirm = ""; h.props.after = () => h.unmount();
  h.render(); h.click(); await h.finish();
  assert.equal(h.document.activeElement, h.next);
});

test("freeze·changed: 열린 순간의 값을 유지하고 바뀐 확인은 차단", () => {
  const h = harness(); h.click(); h.setValue("after");
  assert.equal(h.find("AlertDialogAction")!.props.disabled, true);
  let prevented = false;
  h.find("AlertDialogAction")!.props.onClick({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(h.calls, 0);
  h.close(); h.flush();
  assert.equal(h.document.activeElement, h.opener);
});

for (const mode of ["cancel", "confirm"]) {
  test(`${mode}: 닫힘·완료 뒤 화면 이동 때 옛 카드로 다시 복원하지 않는다`, async () => {
    const h = harness(); h.click();
    if (mode === "cancel") { h.close(); h.flush(); }
    else { h.confirm(); await h.finish(); }
    assert.equal(h.listenerCount, 3, "페이지 청취기는 늘지 않는다");
    h.render();
    h.document.activeElement = h.document.body;
    h.card.remove(); h.unmount();
    assert.equal(h.document.activeElement === h.document.body, true, "나중 화면 이동에 옛 카드 초점을 되살리지 않는다");
  });
}


test("r1: 형제 단추로 돌아온 사용자의 초점을 완료 시 빼앗지 않는다", async () => {
  const h = harness(); h.click(); h.confirm(); h.flush();
  h.elsewhere.focus(); h.next.focus();
  await h.finish();
  assert.equal(h.document.activeElement === h.next, true);
});

test("r1: 확인창 없는 A 다음 B 시작, 먼저 끝난 A는 B의 빈 초점을 가져가지 않는다", async () => {
  const a = harness(); const b = harness(a);
  a.props.confirm = ""; b.props.confirm = ""; a.render(); b.render();
  a.click(); b.click();
  // 두 단추가 화면 갱신으로 함께 사라진 경우에도 최근 행동 B만 복원할 수 있다.
  a.unmount(); b.unmount();
  assert.equal(a.document.activeElement === a.document.body, false, "최근 행동 B가 같은 줄로 복원한다");
  a.document.activeElement = a.document.body;
  await a.finish();
  assert.equal(a.document.activeElement === a.document.body, true, "A는 B보다 먼저 끝나도 복원하지 않는다");
  await b.finish();
  assert.equal(b.document.activeElement === b.next, true);
});


test("r1: A 다음 B 실행, A가 먼저 끝나도 B의 초점은 유지된다", async () => {
  const a = harness(); const b = harness(a);
  a.props.confirm = ""; b.props.confirm = ""; a.render(); b.render();
  a.click(); b.click();
  await a.finish();
  assert.equal(b.document.activeElement === b.opener, true);
  await b.finish();
  assert.equal(b.document.activeElement === b.opener, true);
});

test("호출자가 준 disabled 는 실제 disabled 로 유지하고 실행하지 않는다", () => {
  const h = harness(); h.props.disabled = true; h.render();
  assert.equal(h.opener.disabled, true);
  h.click();
  assert.equal(h.calls, 0);
  assert.equal(h.find("AlertDialog")!.props.open, false);
});

test("제목 대체 초점의 tabindex 는 blur 때 원래 값으로 돌아간다", () => {
  for (const previous of [null, "0"]) {
    const h = harness();
    if (previous !== null) h.heading.setAttribute("tabindex", previous);
    h.click(); h.opener.remove(); h.next.disabled = true; h.close(); h.flush();
    assert.equal(h.document.activeElement === h.heading, true);
    assert.equal(h.heading.getAttribute("tabindex"), "-1");
    h.elsewhere.focus();
    assert.equal(h.heading.getAttribute("tabindex"), previous);
  }
});


test("r2: 닫힘 애니메이션 중 다른 링크로 옮긴 초점은 그대로 둔다", () => {
  const h = harness(); h.deferClose = true; h.click(); h.close();
  h.elsewhere.focus(); h.endClose(); h.flush();
  assert.equal(h.document.activeElement === h.elsewhere, true);
});

test("r2: 닫힘 때 aria-hidden 부모 안의 연 단추에 초점을 주지 않는다", () => {
  const h = harness(); h.deferClose = true; h.click(); h.close();
  h.row.setAttribute("aria-hidden", "true"); h.endClose(); h.flush();
  assert.equal(h.document.activeElement === h.opener, false);
  assert.equal(h.document.activeElement === h.heading, true);
});

test("r2: 보류 중 빈 곳 pointerdown으로 BODY를 고르면 완료·제거가 초점을 가져가지 않는다", async () => {
  const h = harness(); h.click(); h.confirm(); h.flush();
  h.pointer(); assert.equal(h.document.activeElement === h.document.body, true);
  await h.finish(); h.unmount();
  assert.equal(h.document.activeElement === h.document.body, true);
});


for (const input of ["pointerdown", "keydown"]) {
  test(`확인창 안 ${input}은 행동의 일부이고 취소 복원 뒤에도 페이지 청취기는 하나씩만 유지된다`, () => {
    const h = harness(); h.click();
    assert.equal(h.listenerCount, 3);
    if (input === "pointerdown") h.pointer(h.document.activeElement);
    else { h.key("Tab"); h.key("Enter"); h.key("Escape"); }
    h.close(); h.flush();
    assert.equal(h.document.activeElement === h.opener, true);
    assert.equal(h.listenerCount, 3);
    assert.equal(h.document.activeElement === h.opener, true);
  });
}

test("확인·확인창 없는 작업의 완료와 언마운트 뒤 페이지 청취기는 3개다", async () => {
  for (const confirm of [true, false]) {
    const h = harness(); if (!confirm) h.props.confirm = "";
    h.render(); h.click(); if (confirm) h.confirm();
    assert.equal(h.listenerCount, 3, "진행 중에는 한 묶음만 관찰한다");
    await h.finish();
    assert.equal(h.listenerCount, 3);
    assert.equal(h.document.activeElement === h.opener, true);
    h.unmount(); assert.equal(h.listenerCount, 3);
  }
  const h = harness(); h.props.confirm = ""; h.render(); h.click(); h.unmount();
  assert.equal(h.listenerCount, 3, "진행 중 제거 뒤에도 관찰 공백이나 추가 청취기가 없다");
  await h.finish(); assert.equal(h.listenerCount, 3);
});

test("닫힘보다 빠른 응답도 닫힘 중 사용자 이동을 끝까지 관찰한다", async () => {
  const h = harness(); h.deferClose = true; h.click(); h.confirm(); await h.finish();
  assert.equal(h.listenerCount, 3);
  h.pointer(h.elsewhere); h.endClose(); h.flush();
  assert.equal(h.document.activeElement === h.elsewhere, true);
  assert.equal(h.listenerCount, 3);
});

test("확인창 밖 keydown 뒤 BODY가 되어도 완료 때 초점을 되돌리지 않는다", async () => {
  const h = harness(); h.props.confirm = ""; h.render(); h.click();
  h.key("Tab"); h.opener.remove(); await h.finish();
  assert.equal(h.document.activeElement === h.document.body, true);
  assert.equal(h.listenerCount, 3);
});

test("작업 완료 뒤 떠났다가 돌아온 초점도 늦은 제거 때 되돌리지 않는다", async () => {
  const h = harness(); h.click(); h.confirm(); await h.finish();
  h.elsewhere.focus(); h.opener.focus(); h.unmount();
  assert.equal(h.document.activeElement === h.document.body, true);
  assert.equal(h.listenerCount, 3);
});


test("r3: 완료 뒤 초점을 유지한 ArrowDown도 뒤늦은 제거 복원을 막는다", async () => {
  const h = harness(); h.click(); h.confirm(); await h.finish();
  h.key("ArrowDown"); h.unmount(false);
  assert.equal(h.document.activeElement === h.document.body, true);
  h.flush();
  assert.equal(h.document.activeElement === h.document.body, true);
});

test("r3: 언마운트와 rAF 사이 빈 곳 pointerdown을 놓치지 않는다", async () => {
  const h = harness(); h.props.confirm = ""; h.render(); h.click(); h.unmount(false);
  h.pointer(); h.flush();
  assert.equal(h.document.activeElement === h.document.body, true);
  await h.finish();
  assert.equal(h.document.activeElement === h.document.body, true);
});


test("문서당 청취기는 여러 행동·부품·완료·제거를 거쳐도 정확히 3개다", async () => {
  const a = harness(); const b = harness(a);
  assert.equal(a.listenerCount, 3);
  for (let i = 0; i < 3; i++) { a.click(); a.close(); a.flush(); assert.equal(a.listenerCount, 3); }
  b.props.confirm = ""; b.render(); b.click(); await b.finish(); b.unmount();
  assert.equal(a.listenerCount, 3);
  a.unmount(); assert.equal(a.listenerCount, 3);
});

test("시작 pointerdown·keydown·focusin은 onClick 전에 세어도 그 행동 복원을 막지 않는다", async () => {
  const h = harness(); h.props.confirm = ""; h.render();
  h.pointer(h.opener); h.key("Enter", h.opener); h.click();
  await h.finish(); h.unmount();
  assert.equal(h.document.activeElement === h.next, true);
});

test("행동 없이 Tab으로 온 단추의 늦은 제거는 BODY를 유지한다", () => {
  const h = harness(); h.key("Tab"); h.opener.focus(); h.unmount();
  assert.equal(h.document.activeElement === h.document.body, true);
});
