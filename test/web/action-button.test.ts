import { fieldParts } from "../helpers/field-parts.ts";
// 실제 common.tsx 를 esbuild 로 실행한다. React·DOM·Radix 수명주기만 작은 대역으로 제공한다.
// 실제 브라우저의 키보드·초점 확인은 별도 패키지 UAT 에서 수행한다.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { STATE } from "../../ui/src/lib/labels.ts";
import { heldToast } from "../../ui/src/lib/plain.ts";
import { errorView } from "../../ui/src/lib/plain.ts";
import { CLOSE_CHAT_CONFIRM, brainDeleteConfirm, builderDirty, closeAsk, confirmationChanged, freezeConfirmation, objectParticle, retireConfirm, secretDeleteConfirm, type CloseEvent } from "../../ui/src/lib/confirm.ts";

const source = readFileSync(new URL("../../ui/src/components/common.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
type Node = { type: string; props: Record<string, any>; children: unknown[] };

test("ORB-382: an accessible name and caller descriptions survive busy, results and a disabled reason", async () => {
  const h = harness();
  Object.assign(h.props, { "aria-label": "요청의 첫 응답 기록", "aria-describedby": "context directions", confirm: "" });
  h.render();
  const button = () => h.find("Button")!;
  assert.equal(button().props["aria-label"], "요청의 첫 응답 기록");
  assert.equal(button().props["aria-describedby"], "context directions");
  h.click();
  h.render();
  assert.equal(button().props["aria-busy"], true);
  const resultId = h.find("p")!.props.id;
  assert.equal(button().props["aria-describedby"], `context directions ${resultId}`);
  await h.finish();
  assert.equal(button().props["aria-describedby"], `context directions ${resultId}`);
  Object.assign(h.props, { disabled: true, disabledReason: "지금 답할 수 없어요" });
  h.render();
  const whyId = h.find(h.module.exports.Why)!.props.id;
  assert.equal(button().props["aria-describedby"], `context directions ${whyId} ${resultId}`);
});

test("ORB-355 느린 행동은 진행 문구를 보이고 완료 문구를 칸에 남긴다", async () => {
  const h = harness(); Object.assign(h.props, { confirm: "", busyLabel: "읽는 중…" }); h.render();
  h.click(); h.render();
  assert.equal(h.find("Button")!.props["aria-busy"], true);
  assert.ok(JSON.stringify(h.find("Button")!.children).includes("읽는 중…"));
  await h.finish();
  assert.ok(JSON.stringify(h.find("p")!.children).includes("끝"));
});

test("ORB-355 거절은 사라지는 알림 외에 칸 곁에도 이유를 남긴다", async () => {
  const h = harness(); Object.assign(h.props, { confirm: "", onAct: async () => { throw new Error("대상을 먼저 확인해 주세요"); } }); h.render();
  h.click(); await new Promise((r) => setImmediate(r)); h.render();
  const line = h.find("p")!;
  assert.equal(line.props.role, "alert");
  assert.match(JSON.stringify(line.children), /대상을 먼저 확인해 주세요/);
});

test("ORB-362 지난 시간: 2초 전에는 숨기고 느린 동작에만 읽지 않는 고정 폭 숫자를 붙인다", async () => {
  const h = harness(); Object.assign(h.props, { confirm: "", busyLabel: "merge 하는 중…" }); h.render(); h.click();
  h.advance(1999);
  assert.equal(h.find("span", h.find("Button")), undefined);
  h.advance(1001);
  const elapsed = h.find("span", h.find("Button"))!;
  assert.ok(elapsed, "지난 시간 숫자가 없다");
  assert.equal(elapsed.props["aria-hidden"], "true");
  assert.match(elapsed.props.className, /tnum/);
  assert.match(elapsed.props.className, /w-\[5ch\]/);
  assert.match(JSON.stringify(elapsed.children), /3.*초/);
  assert.match(JSON.stringify(h.find("Button")!.children), /merge 하는 중…/);
  assert.equal(h.find("Button")!.props["aria-busy"], true);
  await h.finish();
  assert.equal(h.find("span", h.find("Button")), undefined);
  assert.equal(h.timerCount, 0);
});

test("ORB-362 지난 시간: 빠른 성공·실패·언마운트 뒤 타이머가 남지 않는다", async () => {
  const fast = harness(); Object.assign(fast.props, { confirm: "" }); fast.render(); fast.click(); fast.advance(1000); await fast.finish();
  assert.equal(fast.find("span", fast.find("Button")), undefined);
  assert.equal(fast.timerCount, 0);
  const failed = harness();
  let reject!: (e: Error) => void;
  Object.assign(failed.props, { confirm: "", onAct: () => new Promise((_, no) => { reject = no; }) }); failed.render(); failed.click(); failed.advance(5000);
  reject(new Error("실패했어요")); await new Promise(setImmediate); failed.render();
  assert.equal(failed.timerCount, 0);
  assert.equal(failed.find("span", failed.find("Button")), undefined);
  const gone = harness(); Object.assign(gone.props, { confirm: "" }); gone.render(); gone.click(); gone.advance(4000); gone.unmount();
  assert.equal(gone.timerCount, 0);
});

test("RVD-2 이전 요청이 살아 있어도 현재 판정이 바뀌면 진행 글과 시간이 사라져요", async () => {
  const h = harness();
  Object.assign(h.props, { confirm: "", busyLabel: "merge 중…", progressing: true });
  h.render();
  h.click();
  h.advance(3000);
  assert.equal(h.find("Button")!.props["aria-busy"], true);
  assert.ok(h.find("span", h.find("Button")));
  Object.assign(h.props, { progressing: false, disabled: true });
  h.render();
  assert.equal(h.find("Button")!.props["aria-busy"], undefined);
  assert.doesNotMatch(JSON.stringify(h.find("Button")!.children), /merge 중…|3초/);
  assert.equal(h.find("span", h.find("Button")), undefined);
  assert.equal(h.find("p"), undefined);
  await h.finish();
});

function harness(shared?: any, withListGroup = false) {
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
        if (s === ".surface") return this.getAttribute("class") === "surface";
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
  const group = withListGroup ? new Element("DIV", card) : null;
  group?.setAttribute("class", "surface");
  const row = new Element("DIV", group ?? card);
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
  let now = 0;
  let timerSeq = 0;
  const timers = new Map<number, { fn: () => void; every: number; next: number }>();
  let slot = 0;
  let effect = 0;
  let tree: Node;
  let open = false;
  let deferClose = false;
  let closeAnimation: (() => void) | null = null;
  let finish!: () => void;
  let calls = 0;
  let sessionChanged: unknown = null; // 다른 탭에서 로그인이 바뀐 띠(묶음 1)
  const SESSION_CHANGE_STORE = { name: "sessionChangeStore" };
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
    Date: class extends Date { static override now() { return now; } },
    setInterval(fn: () => void, every: number) { const id = ++timerSeq; timers.set(id, { fn, every, next: now + every }); return id; },
    clearInterval(id: number) { timers.delete(id); },
    requestAnimationFrame(fn: () => void) { frames.push(fn); },
    jsx(type: string, props: Node["props"] | null, ...children: unknown[]) { return { type, props: props ?? {}, children }; },
    require(name: string) {
      if (name === "react") return new Proxy({}, { get: (_, key) => runtime.hooks[key] });
      if (name === "cn") return { cn: (...xs: unknown[]) => xs.filter(Boolean).join(" ") };
      if (name === "@/lib/plain") return { errorView };
      if (name === "@/lib/confirm") return { confirmationChanged, freezeConfirmation };
      if (name === "@/lib/store") return { toast: (...args: unknown[]) => messages.push(args), failToast: (e: unknown) => messages.push([e instanceof Error ? e.message : String(e), "bad"]), sessionChangeStore: SESSION_CHANGE_STORE, useStore: (st: unknown) => (st === SESSION_CHANGE_STORE ? sessionChanged : null) };
      if (name === "@/lib/session-change") return { SESSION_CHANGED_REASON: "다른 탭에서 로그인이 바뀌었어요 - 새로 고침해 주세요" };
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
    document, module, runtime, frames, opener, next, row, group, card, main, heading, elsewhere, props, messages, find, render, click, close, confirm, flush, unmount,
    set deferClose(value: boolean) { deferClose = value; },
    endClose() { closeAnimation?.(); },
    pointer(target = document.body) { document.dispatch("pointerdown", target); target.focus(); },
    key(key: string, target = document.activeElement) { document.dispatch("keydown", target, key); },
    get listenerCount() { return [...document.listeners.values()].reduce((n: number, xs: Set<unknown>) => n + xs.size, 0); },
    addCardButton() { return new Element("BUTTON", card); },
    setValue(v: string) { value = v; render(); },
    setSessionChanged(v: unknown) { sessionChanged = v; render(); },
    get calls() { return calls; }, get received() { return received; },
    get timerCount() { return timers.size; },
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const next = [...timers.values()].sort((a, b) => a.next - b.next)[0];
        if (!next || next.next > until) break;
        now = next.next; next.next += next.every; next.fn(); render();
      }
      now = until; render();
    },
    async finish() { finish(); await new Promise(setImmediate); render(); flush(); },
  };
}

for (const how of ["취소", "Esc"]) {
  test(`${how}: 확인창이 닫히면 document.activeElement 는 연 버튼`, () => {
    const h = harness(); h.click();
    assert.equal(h.document.activeElement.tagName, "BUTTON");
    // 두 입력 모두 Radix 의 onOpenChange(false) 로 공통 부품에 전달된다.
    h.close(); h.flush();
    assert.equal(h.document.activeElement, h.opener);
    assert.equal(h.calls, 0);
  });
}

test("확인: busy 동안 원래 버튼 초점을 유지하고 중복 실행을 막는다", async () => {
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

test("ORB-124: ok 가 {text, tone} 을 주면 그 색으로, 글만 주면 성공(ok)으로 알린다", async () => {
  for (const [ok, want] of [
    [() => ({ text: "실패: 시크릿 저장소에 이메일이 없다", tone: "bad" }), ["실패: 시크릿 저장소에 이메일이 없다", "bad"]],
    [() => ({ text: "보류됐어요", tone: "warn" }), ["보류됐어요", "warn"]],
    [() => "가져왔어요", ["가져왔어요", "ok"]],
    ["끝", ["끝", "ok"]],
  ] as const) {
    const h = harness(); h.props.confirm = ""; (h.props as any).ok = ok; h.render();
    h.click(); await h.finish();
    assert.deepEqual(h.messages, [want]);
  }
});

// 화면 소스의 실제 ok 콜백을 꺼내 실행한다(낱말 검사만으로는 실패 갈래를 "ok" 색으로 바꿔도 통과 - Codex r1).
const uiRoot = new URL("../../ui/src/", import.meta.url);
const uiRead = (f: string) => readFileSync(new URL(f.replaceAll("\\", "/"), uiRoot), "utf8").replaceAll("\r\n", "\n");
function okCallbacks(): { where: string; expr: string }[] {
  const out: { where: string; expr: string }[] = [];
  for (const f of readdirSync(uiRoot, { recursive: true }).map(String).filter((x) => x.endsWith(".tsx"))) {
    for (const [i, line] of uiRead(f).split(/\r?\n/).entries()) {
      const at = line.indexOf("ok={(");
      if (at < 0) continue;
      let depth = 0, end = -1;
      for (let k = at + 3; k < line.length; k++) {
        if (line[k] === "{") depth++;
        else if (line[k] === "}" && --depth === 0) { end = k; break; }
      }
      assert.ok(end > 0, `ok 콜백이 한 줄에서 닫히지 않는다: ${f}:${i + 1}`);
      out.push({ where: `${f}:${i + 1}`, expr: line.slice(at + 4, end) });
    }
  }
  return out;
}
function runCallback(expr: string): (r: unknown) => unknown {
  const toastToneSrc = /export const toastTone = ([^\n]+);/.exec(uiRead("components/common.tsx"))![1];
  const resultSrc = /const RESULT: [^=]+= (\{[\s\S]*?\n\});/.exec(uiRead("pages/trackers.tsx"))![1];
  const code = transformSync(`const toastTone = ${toastToneSrc}; const RESULT = ${resultSrc}; module.exports = ${expr};`, { loader: "ts", format: "cjs" }).code;
  const module = { exports: null as unknown };
  // 화면이 쓰는 진짜 보류 알림 도우미(ORB-314 스킬 제안 알림) - 흉내가 아니라 그 함수 그대로
  runInNewContext(code, { module, STATE, heldToast, branchName: String, short: String });
  return module.exports as (r: unknown) => unknown;
}
// 실패·보류 응답들 - 성공 값(status ok·running, ok true, verdict proved, outcome proposed)은 하나도 없다.
// outcome 을 바꿔 가며 "끝났지만 결과가 나쁜" 갈래(검사 영수증 실패·미검증, AI 리뷰 지적 있음·알 수 없음)도 실행한다(Codex r1 델타).
const FAILED = { status: "failed", ok: false, verdict: "failed", outcome: "held", state: "FINDINGS", message: "m", reason: "r", hold: "h", receiptId: "x", already: false, reused: false };
const FAILED_VARIANTS = [
  FAILED,
  { ...FAILED, verdict: "error" },
  { ...FAILED, status: "unavailable" },
  { ...FAILED, outcome: "receipt", status: "FAILED" },
  { ...FAILED, outcome: "receipt", status: "UNVERIFIED" },
  { ...FAILED, outcome: "review", state: "FINDINGS" },
  { ...FAILED, outcome: "review", state: "UNKNOWN" },
  { ...FAILED, outcome: "review", state: "NOT_RUN" },
];
const FAILURE_WORDS = /못 |못했|실패|보류|막히지|사용 불가|RESULT\[|r\.ok\b/;

test("ORB-124: 실패·보류를 말하는 실제 화면 ok 콜백에 실패 응답을 넣으면 빨강·주황으로 알린다", () => {
  const cbs = okCallbacks();
  assert.ok(cbs.length >= 15, "ok 콜백을 찾지 못했다 - 검사 자체가 깨짐");
  const failing = cbs.filter((c) => FAILURE_WORDS.test(c.expr));
  assert.ok(failing.length >= 8, `실패를 말하는 콜백이 줄었다: ${failing.map((c) => c.where).join(", ")}`);
  for (const c of failing) for (const input of FAILED_VARIANTS) {
    const out = runCallback(c.expr)(input) as { text?: unknown; tone?: unknown };
    const at = `${c.where} ← ${JSON.stringify({ outcome: input.outcome, status: input.status, state: input.state, verdict: input.verdict })}`;
    assert.equal(typeof out, "object", `${at}: 실패 응답이 성공 색 글로 알린다 - ${JSON.stringify(out)}`);
    assert.ok(out.tone === "bad" || out.tone === "warn", `${at}: 실패 응답의 색이 ${String(out.tone)}`);
    assert.equal(typeof out.text, "string");
  }
});

test("ORB-124: AI 리뷰 요청은 성공 알림으로 결과를 확정하지 않는다", () => {
  const repo = readFileSync(new URL("../../ui/src/pages/repo.tsx", import.meta.url), "utf8");
  const review = repo.slice(repo.indexOf("const reviewButton"), repo.indexOf("const jump"));
  assert.match(review, /post<.*>\(`\$\{base\}\/review`/);
  assert.doesNotMatch(review, /\bok=/);
  assert.match(review, /else toast\([^\n]*"warn"\)/);
  assert.match(review, /refresh\(\)/);
});

test("ORB-124: 검사 기록이 실패면 빨강, 통과면 초록 · 트래커 가져오기 사용 불가는 주황", () => {
  const check = runCallback(okCallbacks().find((c) => /repo\.tsx/.test(c.where) && /검사 끝/.test(c.expr))!.expr);
  assert.deepEqual((check({ outcome: "receipt", status: "FAILED", receiptId: "x" }) as { tone: string }).tone, "bad");
  assert.deepEqual((check({ outcome: "receipt", status: "PASS", receiptId: "x" }) as { tone: string }).tone, "ok");
  const sync = runCallback(okCallbacks().find((c) => /trackers\.tsx/.test(c.where) && /가져왔어요/.test(c.expr))!.expr);
  assert.equal((sync({ status: "unavailable", message: "m" }) as { tone: string }).tone, "warn");
  assert.equal(typeof sync({ status: "ok", message: "새 1" }), "string", "성공은 글(초록) 그대로");
  const probe = runCallback(okCallbacks().find((c) => /trackers\.tsx/.test(c.where) && /r\.ok\b/.test(c.expr))!.expr);
  assert.equal(probe({ ok: true, message: "연결됨" }), "연결됨");
});

test("확인: 완료 후 버튼이 사라지면 같은 행동 줄의 활성 버튼", async () => {
  const h = harness();
  h.props.after = () => h.unmount();
  h.click(); h.confirm();
  await h.finish();
  assert.equal(h.opener.isConnected, false);
  assert.equal(h.document.activeElement, h.next);
});

test("확인: 뒤늦은 화면 갱신으로 버튼이 사라져도 주변으로 복원", async () => {
  const h = harness(); h.click(); h.confirm(); await h.finish();
  assert.equal(h.document.activeElement, h.opener);
  h.unmount();
  assert.equal(h.document.activeElement, h.next);
});

test("취소: 연 버튼이 사라졌으면 같은 카드, 활성 버튼도 없으면 제목", () => {
  const h = harness(); h.click(); h.opener.remove(); h.next.disabled = true;
  h.close(); h.flush();
  assert.equal(h.document.activeElement, h.heading);
  assert.equal(h.heading.tabIndex, -1);
});

test("확인: 행동 줄이 사라지면 같은 카드의 활성 버튼", async () => {
  const h = harness(); const cardButton = h.addCardButton();
  h.props.after = () => { h.row.remove(); h.unmount(); };
  h.click(); h.confirm();
  await h.finish();
  assert.equal(h.document.activeElement, cardButton);
});

for (const fallback of ["버튼으로", "제목으로"]) {
  test(`OFC1: 마지막 줄과 목록이 사라지면 바깥 구역의 ${fallback} 초점을 돌린다`, async () => {
    const h = harness(undefined, true);
    const copy = h.addCardButton();
    copy.setAttribute("data-copy-chip", "");
    h.addCardButton().disabled = true;
    const target = fallback === "버튼으로" ? h.addCardButton() : h.heading;
    h.click(); h.confirm(); await h.finish();
    assert.equal(h.document.activeElement, h.opener);
    h.group!.remove(); h.unmount();
    assert.equal(h.document.activeElement === target, true);
  });
}

test("비동기 작업 중 사용자가 옮긴 초점은 완료·제거 때 빼앗지 않는다", async () => {
  const h = harness(); h.click(); h.confirm(); h.flush(); h.elsewhere.focus();
  await h.finish(); h.unmount();
  assert.equal(h.document.activeElement, h.elsewhere);
});

test("확인창 없는 행동도 완료 후 버튼이 제거되면 같은 줄로 복원", async () => {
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


test("r1: 형제 버튼으로 돌아온 사용자의 초점을 완료 시 빼앗지 않는다", async () => {
  const h = harness(); h.click(); h.confirm(); h.flush();
  h.elsewhere.focus(); h.next.focus();
  await h.finish();
  assert.equal(h.document.activeElement === h.next, true);
});

test("r1: 확인창 없는 A 다음 B 시작, 먼저 끝난 A는 B의 빈 초점을 가져가지 않는다", async () => {
  const a = harness(); const b = harness(a);
  a.props.confirm = ""; b.props.confirm = ""; a.render(); b.render();
  a.click(); b.click();
  // 두 버튼이 화면 갱신으로 함께 사라진 경우에도 최근 행동 B만 복원할 수 있다.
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

test("F6 D7-4: 확인창을 열어 둔 뒤 호출자가 disabled 를 참으로 바꾸면 그 창의 확정이 꺼지고 실행하지 않는다", () => {
  const h = harness(); h.click();
  assert.equal(h.find("AlertDialog")!.props.open, true);
  assert.equal(h.find("AlertDialogAction")!.props.disabled, false, "시험 전제: 열린 창의 확정이 켜져 있다");
  h.props.disabled = true; h.render(); // 배포 대상 읽기가 실패해 옛 목록이 된 때처럼
  assert.equal(h.find("AlertDialogAction")!.props.disabled, true, "열린 확인창의 확정이 켜져 있다");
  let prevented = false;
  h.find("AlertDialogAction")!.props.onClick({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(h.calls, 0, "꺼진 확정으로 실행했다");
});

test("묶음 1: 다른 탭에서 로그인이 바뀌면 버튼과 이미 열린 확인창의 실행이 모두 꺼지고 실행하지 않는다", () => {
  const h = harness(); h.click();
  assert.equal(h.find("AlertDialog")!.props.open, true);
  h.setSessionChanged({ name: "주인", samePerson: false });
  assert.equal(h.opener.disabled, true, "바깥 버튼이 켜져 있다");
  assert.match(String(h.find("Button")!.props.title), /다른 탭에서 로그인이 바뀌었어요/);
  assert.equal(h.find("AlertDialogAction")!.props.disabled, true, "열린 확인창의 실행이 켜져 있다");
  let prevented = false;
  h.find("AlertDialogAction")!.props.onClick({ preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(h.calls, 0, "옛 탭에서 실행했다");
  h.setSessionChanged(null);
  assert.equal(h.find("AlertDialogAction")!.props.disabled, false, "띠가 없으면 원래대로");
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

test("r2: 닫힘 때 aria-hidden 부모 안의 연 버튼에 초점을 주지 않는다", () => {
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

test("행동 없이 Tab으로 온 버튼의 늦은 제거는 BODY를 유지한다", () => {
  const h = harness(); h.key("Tab"); h.opener.focus(); h.unmount();
  assert.equal(h.document.activeElement === h.document.body, true);
});

// ── ORB-251 - 되돌릴 수 없는 일은 확인창을 거치고, 확인창은 무엇이 사라지는지 말한다 ──
const uiFiles = (dir: URL): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? uiFiles(new URL(`${e.name}/`, dir)) : /\.tsx?$/.test(e.name) ? [fileURLToPath(new URL(e.name, dir))] : []);
/** 금고 비밀을 지우는 del 호출(경로에 /secret·/key·?field=)마다 그것을 감싼 요소(<ActionButton …> 또는 트래커의 <SecretDelete …/>). */
function secretDeletes(): { file: string; tag: string; el: string }[] {
  const out: { file: string; tag: string; el: string }[] = [];
  for (const file of uiFiles(new URL("../../ui/src/", import.meta.url))) {
    const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    for (const m of text.matchAll(/\bdel(?:<[^>]*>)?\(/g)) {
      const call = text.slice(m.index, text.indexOf("\n", m.index)); // 경로 안의 enc(…) 괄호 때문에 줄 끝까지 본다
      if (!/secret|\/key\b|\?field=/.test(call)) continue;
      const a = text.lastIndexOf("<ActionButton", m.index), b = text.lastIndexOf("<SecretDelete", m.index);
      const tag = b > a ? "SecretDelete" : a >= 0 ? "ActionButton" : "";
      const close = tag === "SecretDelete" ? text.indexOf("/>", m.index) : text.indexOf("</ActionButton>", m.index);
      out.push({ file: file.replaceAll("\\", "/").replace(/.*\/ui\/src\//, ""), tag, el: text.slice(Math.max(a, b), close) });
    }
  }
  return out;
}
test("ORB-251 모든 시크릿 저장소 비밀 지우기는 확인창(confirm)을 거친다 - 트래커·배포·모니터링·모델 키", () => {
  const found = secretDeletes();
  assert.deepEqual([...new Set(found.map((f) => f.file))].sort(), ["components/brain-dialog.tsx", "components/deploy.tsx", "components/observe-secrets.tsx", "pages/trackers.tsx"]);
  for (const f of found) {
    assert.ok(f.tag !== "", `${f.file}: 비밀 지우기는 ActionButton 으로`);
    if (f.tag === "SecretDelete") continue; // 아래에서 SecretDelete 본문을 본다
    assert.match(f.el, /\bconfirm=\{/, `${f.file}: 비밀 지우기가 확인 없이 바로 지운다`);
    assert.match(f.el, /\bdanger\b/, `${f.file}: 지우기 확인은 위험 색`);
  }
  // 트래커는 작은 SecretDelete 가 ActionButton 을 감싼다 - 그 안에서 확인창을 붙이는지.
  const trackers = readFileSync(new URL("../../ui/src/pages/trackers.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(trackers, /function SecretDelete[\s\S]{0,500}<ActionButton [^>]*confirm=\{c\.body\}[^>]*danger/);
  assert.ok(found.some((f) => f.file === "pages/trackers.tsx" && f.tag === "SecretDelete"));
});
test("ORB-251 비밀 지우기 문구 - 무엇을, 되돌릴 수 없음, 다시 넣을 때까지 못 씀", () => {
  const c = secretDeleteConfirm("Jenkins API 토큰");
  assert.equal(c.title, "Jenkins API 토큰을 시크릿 저장소에서 지울까요?");
  assert.match(c.body, /다시 넣을 때까지 이 연결을 쓰지 못해요/); assert.match(c.body, /되돌릴 수 없어요/);
  assert.equal(secretDeleteConfirm("트래커 이메일").title, "트래커 이메일을 시크릿 저장소에서 지울까요?");
  assert.equal(secretDeleteConfirm("키 암호").title, "키 암호를 시크릿 저장소에서 지울까요?");
  assert.equal(objectParticle("token"), "을", "영문은 읽는 소리로(토큰, ORB-293)");
});
test("ORB-251 모델 지우기 확인 - 되돌릴 수 없음 · 시크릿 저장소 키도 · 쓰는 에이전트 이름(은퇴한 에이전트는 빼고)", () => {
  const agents = [
    { name: "리드", brain: "gpt", status: "active" as const }, { name: "쉬는이", brain: "gpt", status: "paused" as const },
    { name: "옛사람", brain: "gpt", status: "retired" as const }, { name: "남", brain: "other", status: "active" as const },
  ];
  const key = brainDeleteConfirm({ name: "gpt", auth: { mode: "vault-key" }, keyPresent: true }, []);
  assert.equal(key.title, "모델을 지울까요?"); assert.match(key.body, /되돌릴 수 없어요/); assert.match(key.body, /API 키도 함께 지워져요/);
  // ORB-294 S27: 쓰는 에이전트가 있으면 처음부터 '지금은 지울 수 없어요' - '지울까요?'·'되돌릴 수 없어요'·키 말로 시작했다가 뒤집지 않는다
  const used = brainDeleteConfirm({ name: "gpt", auth: { mode: "vault-key" }, keyPresent: true }, agents);
  assert.deepEqual(used.users, ["리드", "쉬는이"]); assert.equal(used.title, "지금은 지울 수 없어요"); assert.equal(used.label, "닫기");
  assert.match(used.body, /쓰는 에이전트가 있어요: 리드, 쉬는이 - 먼저 에이전트의 모델을 바꿔 주세요/);
  assert.doesNotMatch(`${used.title} ${used.body}`, /지울까요|되돌릴 수 없어요|함께 지워져요/);
  const cli = brainDeleteConfirm({ name: "로컬", auth: { mode: "cli-login" } }, []);
  assert.equal(cli.body, "모델 로컬을 지워요. 되돌릴 수 없어요."); assert.doesNotMatch(cli.body, /API 키/);
  assert.doesNotMatch(brainDeleteConfirm({ name: "gpt", auth: { mode: "vault-key" }, keyPresent: false }, []).body, /API 키/, "키가 없으면 키 말은 안 한다");
  const many = brainDeleteConfirm({ name: "x" }, ["a", "b", "c", "d", "e"].map((n) => ({ name: n, brain: "x", status: "active" as const })));
  assert.match(many.body, /a, b, c 외 2명/);
  const page = readFileSync(new URL("../../ui/src/pages/brains.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(page, /const ask = brainDeleteConfirm\(b, useDir\(\)\.agents\);/); assert.match(page, /confirm=\{ask\.body\}/);
});
test("ORB-251 은퇴 확인 - 멈추는 것 목록과 되돌릴 수 없음, 은퇴한 에이전트 화면은 고치는 칸이 없다", () => {
  const r = retireConfirm("리뷰어");
  assert.equal(r.title, "리뷰어를 은퇴시킬까요?");
  assert.deepEqual(r.lines.map((l) => l.split(" ")[0]), ["하트비트로", "일을", "대화·지침·모델·꾸미기를", "되돌릴"]);
  assert.match(r.lines.join(" "), /되돌릴 수 없어요 - 다시 쓰려면 새 에이전트를 만들어야 해요/);
  const org = readFileSync(new URL("../../ui/src/pages/org.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(org, /confirmTitle=\{retireConfirm\(a\.name\)\.title\}/);
  assert.match(org, /confirm=\{retireConfirm\(a\.name\)\.lines\.map/);
  assert.doesNotMatch(org, /을 은퇴시켜요\./);
  assert.match(org, /canManageLook && a\.status !== "retired" \? \(\s*<InstructionsEditor/, "지침 저장은 은퇴 전만");
  assert.match(org, /<OrbLookEditor key=\{a\.id\} agent=\{a\} canManage=\{q\.data\.canManageLook && a\.status !== "retired"\}/);
});
test("ORB-251 설명해서 만들기 대화 중 Esc·바깥·닫기 버튼은 바로 닫지 않고 묻는다(빈 대화는 그냥 닫힘)", () => {
  assert.equal(builderDirty("", 0), false); assert.equal(builderDirty("   ", 0), false);
  assert.equal(builderDirty("리뷰어 하나", 0), true); assert.equal(builderDirty("", 2), true);
  assert.equal(CLOSE_CHAT_CONFIRM, "대화를 닫을까요? 지금까지 답은 사라져요.");
  // 창의 상태 전이를 화면과 같은 규칙으로 밟는다: dirty 는 대화 칸이 정하고, clean 은 대화가 빌 때 화면이 보낸다.
  const run = (steps: [CloseEvent, boolean][]) => {
    let asking = false; let open = true; const seen: string[] = [];
    for (const [ev, dirty] of steps) {
      const r = closeAsk(ev, dirty); asking = r.asking; if (r.close) open = false;
      seen.push(`${ev}:${asking ? "묻기" : "-"}:${open ? "열림" : "닫힘"}`);
    }
    return seen;
  };
  assert.deepEqual(run([["request", false]]), ["request:-:닫힘"], "빈 대화는 Esc 에 그냥 닫힌다");
  assert.deepEqual(run([["request", true], ["keep", true]]), ["request:묻기:열림", "keep:-:열림"], "계속 쓰기는 그대로 둔다");
  assert.deepEqual(run([["request", true], ["confirm", true]]), ["request:묻기:열림", "confirm:-:닫힘"]);
  // Codex r1: 묻는 중 '양식으로 직접'(대화 칸이 사라짐 → clean) 뒤 저장해 닫혀도, 다음 창에 묻기가 남지 않는다.
  const leak = run([["request", true], ["clean", false]]);
  assert.equal(leak.at(-1), "clean:-:열림");
  const dlg = readFileSync(new URL("../../ui/src/components/create-dialogs.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(dlg, /<Dialog open=\{intent !== null\} onOpenChange=\{onOpenChange\}>/);
  assert.match(dlg, /if \(!o\) step\("request"\);/);
  assert.match(dlg, /if \(!dirty\) setAskClose\(closeAsk\("clean", dirty\)\.asking\);\s*\}, \[dirty\]\);/, "대화가 비면 묻기를 지운다");
  assert.match(dlg, /onClick=\{\(\) => step\("confirm"\)\}>\s*닫기/); assert.match(dlg, /onClick=\{\(\) => step\("keep"\)\}>\s*계속 쓰기/);
  assert.match(dlg, /\{askClose && dirty && \(/); assert.match(dlg, /\{CLOSE_CHAT_CONFIRM\}/);
  const builder = readFileSync(new URL("../../ui/src/components/agent-builder.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(builder, /const dirty = builderDirty\(text, session\?\.chat\.length \?\? 0\);/);
  assert.match(builder, /createDirtyStore\.set\(dirty\)/); assert.match(builder, /\(\) => \(\) => createDirtyStore\.set\(false\)/);
  const store = readFileSync(new URL("../../ui/src/lib/store.ts", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(store, /export const closeCreate = \(\) => \{\s*createDirtyStore\.set\(false\);/, "저장 뒤 닫기·확인한 닫기는 다음 창에 물음을 남기지 않는다");
});
test("ORB-251 감사(J-33) 할 수 없는 일의 확인창은 실행 버튼 없이 「닫기」만 - 실행 환경·모델", () => {
  const h = harness(); (h.props as Record<string, unknown>).blocked = true; h.render(); h.click();
  assert.equal(h.find("AlertDialog")!.props.open, true, "이유는 확인창으로 말한다");
  assert.equal(h.find("AlertDialogAction"), undefined, "할 수 없는데 빨강 실행 버튼이 있다");
  assert.deepEqual(h.find("AlertDialogCancel")!.children, ["닫기"]);
  h.close(); assert.equal(h.calls, 0);
  const ok = harness(); ok.click();
  assert.notEqual(ok.find("AlertDialogAction"), undefined); assert.deepEqual(ok.find("AlertDialogCancel")!.children, ["취소"]);
  const exec = readFileSync(new URL("../../ui/src/pages/exec.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(exec, /const delAsk = execDeleteConfirm\(l\.name, l\.usedBy\.length\);/); assert.match(exec, /blocked=\{delAsk\.blocked\}/);
  const brains = readFileSync(new URL("../../ui/src/pages/brains.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(brains, /blocked=\{ask\.users\.length > 0\}/);
});
// ── ORB-261 - 같은 순간 두 번 누르기(빠른 두 번 클릭·엔터+클릭)는 요청 한 번 ──
test("ORB-261 ActionButton: 다시 그리기 전에 두 번 눌러도 onAct 는 한 번 - 확인창 없이·확인 버튼 두 번 모두", async () => {
  const h = harness(); h.props.confirm = ""; h.render();
  const onClick = h.find("Button")!.props.onClick; // 같은 렌더의 같은 처리기 - 상태가 아직 안 바뀐 순간
  h.opener.focus(); onClick({ currentTarget: h.opener }); onClick({ currentTarget: h.opener });
  assert.equal(h.calls, 1, "같은 순간 두 번 눌러 요청이 두 번 갔다");
  await h.finish();
  h.click(); assert.equal(h.calls, 2, "끝난 뒤에는 다시 누를 수 있다");
  await h.finish();
  const c = harness(); c.click();
  const act = c.find("AlertDialogAction")!.props.onClick;
  act({ preventDefault() {} }); act({ preventDefault() {} });
  assert.equal(c.calls, 1, "확인 버튼을 같은 순간 두 번 눌러도 한 번");
  await c.finish();
});

/** 진짜 spec-form.tsx 를 돌린다 - 상태 바꾸기는 다시 그리지 않는다(빠른 두 번 클릭의 그 순간). */
function specForm(onSubmit: (v: unknown) => Promise<void>) {
  const module = { exports: {} as Record<string, any> };
  const slots: unknown[] = []; let slot = 0;
  const react = {
    useState: (init: unknown) => { const i = slot++; if (!(i in slots)) slots[i] = typeof init === "function" ? (init as () => unknown)() : init; return [slots[i], (v: unknown) => { slots[i] = typeof v === "function" ? (v as (x: unknown) => unknown)(slots[i]) : v; }]; },
    useRef: (v: unknown) => { const i = slot++; if (!(i in slots)) slots[i] = { current: v }; return slots[i]; },
    useId: () => "id",
  };
  const toasts: unknown[] = [];
  runInNewContext(transformSync(readFileSync(new URL("../../ui/src/components/spec-form.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n"), { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Error, Fragment: "Fragment",
    jsx: (type: unknown, props: Record<string, any> | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "react") return react;
      if (name === "@/components/common") return fieldParts;
      if (name === "cn") return { cn: (...xs: unknown[]) => xs.filter(Boolean).join(" ") };
      // ORB-292: 실패 알림은 store 의 failToast(이유 + 다음 길 버튼) - 여기서는 글·색만 본다
      if (name === "@/lib/store") return { toast: (...a: unknown[]) => toasts.push(a), failToast: (e: unknown) => toasts.push([e instanceof Error ? e.message : String(e), "bad"]) };
      return new Proxy({}, { get: (_, k) => String(k) });
    },
  });
  const render = () => { slot = 0; return module.exports.SpecForm({ fields: [{ name: "title", label: "제목", value: "같은 이슈" }], submitLabel: "만들기", onSubmit }) as { props: Record<string, any> }; };
  return { render, toasts };
}
test("ORB-261 만들기 양식(SpecForm): 다시 그리기 전에 두 번 제출해도 요청은 한 번, 끝나면 다시 제출할 수 있다", async () => {
  const sent: unknown[] = []; let finish!: () => void;
  const f = specForm((v) => { sent.push(v); return new Promise<void>((r) => { finish = r; }); });
  const submit = f.render().props.onSubmit; // 같은 렌더의 제출 처리기
  const first = submit({ preventDefault() {} }); const second = submit({ preventDefault() {} });
  assert.equal(sent.length, 1, "같은 이슈가 두 번 만들어진다");
  assert.equal(JSON.stringify(sent[0]), JSON.stringify({ title: "같은 이슈" }));
  finish(); await first; await second;
  const again = f.render().props.onSubmit({ preventDefault() {} });
  assert.equal(sent.length, 2, "끝난 뒤에는 다시 만들 수 있다"); finish(); await again;
  // 실패해도 잠금은 풀린다 - 같은 양식에서 첫 제출이 실패하면 다음 제출이 실제로 간다(Codex r1).
  let n = 0;
  const g = specForm(async () => { n++; if (n === 1) throw new Error("서버 거절"); });
  await g.render().props.onSubmit({ preventDefault() {} });
  assert.equal(JSON.stringify(g.toasts), JSON.stringify([["서버 거절", "bad"]]));
  await g.render().props.onSubmit({ preventDefault() {} });
  assert.equal(n, 2, "실패한 뒤 양식이 잠긴 채로 남았다");
});
test("ORB-261 모델 만들기 양식도 그 자리에서 잠근다", () => {
  const src = readFileSync(new URL("../../ui/src/components/brain-dialog.tsx", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(src, /if \(busy \|\| pending\.current \|\| !owner\) return;/);
  assert.match(src, /pending\.current = true;\s*setBusy\(true\);/);
  assert.match(src, /\} finally \{\s*pending\.current = false;\s*setBusy\(false\);/);
});

test("ORB-265: 꺼진 실행 버튼은 바로 뒤에 이유 한 줄(Why)을 그리고 aria-describedby 로 묶는다 - 켜지면·로그인이 바뀐 띠면 그리지 않는다", () => {
  const h = harness();
  const why = () => h.find(h.module.exports.Why);
  Object.assign(h.props, { disabled: true, disabledReason: "대상을 골라 주세요" });
  h.render();
  const line = why()!;
  assert.equal(line.props.why, "대상을 골라 주세요", "꺼진 이유를 그리지 않는다");
  assert.equal(h.find("Button")!.props["aria-describedby"], line.props.id, "버튼과 이유 줄이 묶이지 않았다");
  assert.equal(h.find("Button")!.props.disabled, true);
  // 켜져 있으면 이유를 그리지 않는다
  Object.assign(h.props, { disabled: false });
  h.render();
  assert.equal(why()!.props.why, null);
  assert.equal(h.find("Button")!.props["aria-describedby"], undefined);
  // 로그인이 바뀐 띠(ORB-245) 때는 그 이유(title)가 우선 - 화면 이유 줄은 그리지 않는다
  Object.assign(h.props, { disabled: true });
  h.setSessionChanged({ at: 1 });
  assert.equal(why()!.props.why, null);
});
