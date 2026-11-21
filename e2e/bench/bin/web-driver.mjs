// 측정용 브라우저 드라이버 — 세션마다 헤드리스 Edge 를 CDP 로 붙잡고 있는 작은 서버(127.0.0.1의 설정 포트).
// bin/web.mjs CLI 로만 부른다. 누른 것·친 것·옮긴 화면을 세션별 actions.jsonl 에 자동으로 적는다(누른 횟수·화면 이동 수의 원본).
// 로그인 링크·쿠키·CSRF 는 출력·기록에 남기지 않는다. 비밀 칸에 넣은 값은 길이만 적는다.
import { loopback, ROOT as WORK, config, ports, workFile } from "./lib.mjs";
import { maskText as mask, publicArgs, redact, shotName } from "./redact.mjs";
import { browserDomSource } from "./dom-rules.mjs";
import { documentRequestCommand, NavigationAddressError, navigationUrl } from "./navigation.mjs";
import { browserProxyArgs, startBrowserProxy } from "./browser-proxy.mjs";
import http from "node:http";
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const EDGE = config.browserPath;
const ROOT = `${WORK}/runtime/edge`;
const PORT = ports.driver;
const proxy = await startBrowserProxy(ports);
const sessions = new Map();
let nextPort = ports.cdpStart;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.wait = new Map(); this.handlers = []; ws.addEventListener("message", (e) => this.onMsg(e)); }
  onMsg(e) {
    const m = JSON.parse(e.data);
    if (m.id && this.wait.has(m.id)) { const w = this.wait.get(m.id); this.wait.delete(m.id); clearTimeout(w.t); m.error ? w.rej(new Error(m.error.message)) : w.res(m.result); return; }
    for (const h of this.handlers) h(m);
  }
  send(method, params = {}, timeout = 30000) {
    if (method === "Page.navigate") params = { ...params, url: navigationUrl(params?.url, ports) };
    return new Promise((res, rej) => {
      const id = ++this.id;
      const t = setTimeout(() => { this.wait.delete(id); rej(new Error("CDP 시간 초과: " + method)); }, timeout);
      this.wait.set(id, { res, rej, t });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

async function startSession(name, o) {
  if (sessions.has(name)) return { already: true };
  const count = ports.cdpEnd - ports.cdpStart + 1;
  const busy = new Set([...sessions.values()].map((session) => session.port));
  for (let attempt = 0; attempt < count && busy.has(nextPort); attempt++) { nextPort = nextPort === ports.cdpEnd ? ports.cdpStart : nextPort + 1; }
  if (busy.has(nextPort)) throw new Error("ports.cdpEnd: no free browser port");
  const port = nextPort;
  nextPort = nextPort === ports.cdpEnd ? ports.cdpStart : nextPort + 1;
  const dir = workFile(join(ROOT, name));
  mkdirSync(dir, { recursive: true });
  const proc = spawn(EDGE, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, ...browserProxyArgs(proxy.port), "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-features=msEdgeSidebarV2,Translate,msImplicitSignin", `--window-size=${o.width || 1280},${o.height || 800}`, "about:blank"], { stdio: "ignore", windowsHide: true });
  let page = null;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(500);
    try { page = (await (await fetch(`${loopback(port)}/json/list`)).json()).find((t) => t.type === "page"); } catch { /* 아직 안 뜸 */ }
  }
  if (!page) { proc.kill(); throw new Error("Edge 를 띄우지 못했다"); }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("CDP 연결 실패")); });
  const cdp = new Cdp(ws);
  const s = { name, port, proc, cdp, errors: [], requests: 0, bytes: 0, width: o.width || 1280, height: o.height || 800, seq: 0, pid: proc.pid };
  cdp.handlers.push((m) => {
    const p = m.params || {};
    const push = (x) => { if (s.errors.length < 300) s.errors.push(redact(x)); };
    if (m.method === "Fetch.requestPaused") {
      const { method, params, reason } = documentRequestCommand(p, ports);
      if (reason) push(reason);
      cdp.send(method, params).catch(() => {});
    }
    if (m.method === "Runtime.exceptionThrown") push("예외: " + (p.exceptionDetails?.exception?.description || p.exceptionDetails?.text));
    if (m.method === "Runtime.consoleAPICalled" && (p.type === "error" || p.type === "warning")) push(`console.${p.type}: ` + (p.args || []).map((a) => redact(a.value ?? a.description ?? "")).join(" "));
    if (m.method === "Log.entryAdded" && p.entry?.level === "error") push("log: " + p.entry.text + " " + (p.entry.url || ""));
    if (m.method === "Network.requestWillBeSent") s.requests++;
    if (m.method === "Network.loadingFinished") s.bytes += p.encodedDataLength || 0;
    if (m.method === "Network.responseReceived" && p.response?.status >= 400) push(`HTTP ${p.response.status} ${p.response.url}`);
    if (m.method === "Network.loadingFailed" && !p.canceled) push(`요청 실패 ${p.errorText} (${p.type})`);
    if (m.method === "Page.javascriptDialogOpening") { push("대화상자 자동 닫음: " + p.message); cdp.send("Page.handleJavaScriptDialog", { accept: false }).catch(() => {}); }
  });
  for (const d of ["Page", "Runtime", "Log", "Network", "DOM"]) await cdp.send(`${d}.enable`);
  try {
    await cdp.send("Fetch.enable", { patterns: [{ resourceType: "Document" }] });
  } catch (error) {
    ws.close();
    proc.kill();
    throw error;
  }
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: false });
  sessions.set(name, s);
  return { started: name, pid: proc.pid };
}

const evalJs = async (s, expression, timeout = 30000) => {
  const r = await s.cdp.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true }, timeout);
  if (r.exceptionDetails) throw new Error("페이지 스크립트 오류: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result?.value;
};

const PAGE_LIB = `(() => {
  if (window.__uat) return;
  const dom = ${browserDomSource};
  const SEL = 'a[href],button,input,textarea,select,summary,[role=button],[role=tab],[role=menuitem],[role=menuitemradio],[role=checkbox],[role=switch],[role=radio],[role=combobox],[role=option],[role=link],[contenteditable=true]';
  const vis = dom.isShown;
  const label = (el) => dom.nameOf(el).slice(0, 90);
  let n = 0;
  const refOf = (el) => { if (!el.dataset.uatRef) el.dataset.uatRef = String(++n); return el.dataset.uatRef; };
  const list = () => [...document.querySelectorAll(SEL)].filter(vis);
  const find = (q) => {
    if (q.startsWith('@')) return document.querySelector('[data-uat-ref="' + q.slice(1) + '"]');
    if (q.startsWith('css=')) return document.querySelector(q.slice(4));
    const all = list();
    return all.find((el) => label(el) === q) || all.find((el) => label(el).includes(q)) || null;
  };
  // 응답 시간 재기: 진행 중 fetch 수와 마지막 DOM 변경 시각
  let inflight = 0; let lastMut = performance.now(); let muts = 0; let reqs = 0;
  const of = window.fetch.bind(window);
  window.fetch = (...a) => { inflight++; reqs++; return of(...a).finally(() => { inflight--; lastMut = performance.now(); }); };
  new MutationObserver((recs) => { lastMut = performance.now(); muts += recs.length; }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  window.__uat = {
    now() { return performance.now(); },
    stamp() { return { muts, reqs }; },
    scan() {
      const vw = document.documentElement.clientWidth;
      const cv = document.createElement('canvas'); cv.width = 1; cv.height = 1;
      const cx = cv.getContext('2d', { willReadFrequently: true });
      const memo = new Map();
      const rgba = (c) => {
        if (memo.has(c)) return memo.get(c);
        cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1);
        const d = cx.getImageData(0, 0, 1, 1).data; const v = [d[0], d[1], d[2], d[3] / 255];
        memo.set(c, v); return v;
      };
      const over = (top, under) => { const a = top[3]; return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1]; };
      const bgOf = (el) => {
        const stack = []; let known = true;
        for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
          const cs = getComputedStyle(e);
          if (cs.backgroundImage && cs.backgroundImage !== 'none') known = false;
          const c = rgba(cs.backgroundColor);
          if (c[3] > 0) { stack.push(c); if (c[3] >= 0.999) break; }
        }
        let base = [255, 255, 255, 1];
        for (let i = stack.length - 1; i >= 0; i--) base = over(stack[i], base);
        return { c: base, known };
      };
      const lum = (c) => { const g = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * g(c[0]) + 0.7152 * g(c[1]) + 0.0722 * g(c[2]); };
      const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
      const desc = (el) => { const t = (el.innerText || el.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 50); return el.tagName.toLowerCase() + (t ? ' "' + t + '"' : ''); };
      const res = { truncated: [], offscreen: [], lowContrast: [], unknownBg: 0, smallTargets: [], overlaps: [], hscroll: [], tiny: [], tinyCount: 0, textCount: 0, fontSizes: {}, overflowX: document.documentElement.scrollWidth > vw + 1 };
      // 화면 낭독기 전용(sr-only)·건너뛰기 링크처럼 눈에 안 보이는 것은 뺀다
      const hiddenForEyes = (el) => {
        for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
          const c = getComputedStyle(e);
          if ((c.clip && c.clip !== 'auto') || (c.clipPath && c.clipPath !== 'none')) return true;
          if (c.position === 'absolute' || c.position === 'fixed') { const q = e.getBoundingClientRect(); if (q.width <= 1 || q.height <= 1 || q.bottom <= 0 || q.right <= 0) return true; }
          if (typeof e.className === 'string' && e.className.split(' ').includes('sr-only')) return true;
        }
        return false;
      };
      const seenLow = new Set();
      for (const el of document.querySelectorAll('body *')) {
        if (!vis(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0) continue;
        if (hiddenForEyes(el)) continue;
        const cs = getComputedStyle(el);
        if ((cs.overflowX === 'auto' || cs.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1 && res.hscroll.length < 20) res.hscroll.push(desc(el).slice(0, 60) + ' ' + el.clientWidth + '/' + el.scrollWidth);
        if (r.left < vw && r.right > vw + 1 && cs.position !== 'fixed' && res.offscreen.length < 40) {
          let inner = false; for (let e = el.parentElement; e; e = e.parentElement) { const o = getComputedStyle(e).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') { inner = e.getBoundingClientRect().right <= vw + 1; break; } }
          if (!inner) res.offscreen.push(desc(el) + ' right=' + Math.round(r.right));
        }
        const own = [...el.childNodes].filter((n) => n.nodeType === 3 && n.nodeValue.trim()).map((n) => n.nodeValue.trim()).join(' ');
        if (!own) continue;
        const kind = dom.truncation(el, r, cs);
        if (kind && res.truncated.length < 60) res.truncated.push({ el: desc(el), kind, hasTitle: !!(el.getAttribute('title') || el.closest('[title]')) });
        const fs0 = Math.round(parseFloat(cs.fontSize) * 10) / 10;
        res.textCount++; res.fontSizes[fs0] = (res.fontSizes[fs0] || 0) + 1;
        if (fs0 < 12) { res.tinyCount++; if (res.tiny.length < 25) res.tiny.push(own.slice(0, 30) + ' ' + fs0 + 'px'); }
        const fg = rgba(cs.color);
        let op = 1; for (let e = el; e && e.nodeType === 1; e = e.parentElement) op *= Number(getComputedStyle(e).opacity);
        const bg = bgOf(el);
        if (!bg.known) { res.unknownBg++; continue; }
        const fgc = over([fg[0], fg[1], fg[2], fg[3] * op], bg.c);
        const cr = ratio(fgc, bg.c);
        const size = parseFloat(cs.fontSize); const bold = Number(cs.fontWeight) >= 700;
        const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
        if (cr < need) {
          const key = own.slice(0, 30) + '|' + Math.round(cr * 10);
          if (!seenLow.has(key) && res.lowContrast.length < 80) { seenLow.add(key); res.lowContrast.push({ text: own.slice(0, 50), ratio: Math.round(cr * 100) / 100, need, size: Math.round(size * 10) / 10, disabled: !!el.closest('[disabled],[aria-disabled=true]') }); }
        }
      }
      // 창(모달)이 떠 있으면 그 안의 것만 본다 - 뒤 화면이 가려진 것은 겹침이 아니다
      const modals = [...document.querySelectorAll("[role=dialog],[role=alertdialog]")].filter(vis);
      const modal = modals.length ? modals[modals.length - 1] : null;
      res.modal = !!modal;
      for (const el of list()) {
        if (hiddenForEyes(el)) continue;
        if (modal && !modal.contains(el)) continue;
        const r = el.getBoundingClientRect();
        if ((r.width < 24 || r.height < 24) && res.smallTargets.length < 40 && !(el.tagName === 'A' && getComputedStyle(el).display === 'inline')) res.smallTargets.push(label(el).slice(0, 40) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height));
        const point = dom.point(el, r);
        if (!point) continue;
        const top = document.elementFromPoint(point.x, point.y);
        if (top && top !== el && !el.contains(top) && !top.contains(el) && res.overlaps.length < 30) res.overlaps.push(label(el).slice(0, 40) + ' <- ' + desc(top));
      }
      return res;
    },
    quiet() { return { inflight, since: performance.now() - lastMut, lastMut }; },
    snap() {
      const out = list().map((el) => {
        const tag = el.getAttribute('role') || el.tagName.toLowerCase();
        const t = el.tagName === 'INPUT' ? el.type : '';
        const flags = [el.disabled || el.getAttribute('aria-disabled') === 'true' ? 'disabled' : '', el.checked || el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true' ? 'on' : '', el.value && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') && el.type !== 'password' ? 'value=' + JSON.stringify(String(el.tagName === 'SELECT' && el.selectedOptions[0] ? el.selectedOptions[0].text.trim() : el.value).slice(0, 40)) : ''].filter(Boolean).join(' ');
        return '@' + refOf(el) + ' ' + tag + (t ? ':' + t : '') + ' "' + label(el) + '"' + (flags ? ' [' + flags + ']' : '');
      });
      const heads = [...document.querySelectorAll('h1,h2,h3,[role=heading],[role=dialog],[role=alertdialog]')].filter(vis).map((e) => '# ' + (/dialog/.test(e.getAttribute('role') || '') ? '(대화상자) ' : '') + (e.getAttribute('aria-label') || e.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120));
      return { url: location.origin + location.pathname + location.hash, title: document.title, heads, items: out };
    },
    point(q) {
      const el = find(q);
      if (!el) return { err: '찾지 못함: ' + q };
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const top = document.elementFromPoint(x, y);
      const covered = !(top && (el === top || el.contains(top) || top.contains(el)));
      return { x, y, disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true', covered, by: covered && top ? (top.tagName + ' ' + (top.innerText || '').slice(0, 40)) : null, label: label(el), secret: el.type === 'password' };
    },
    focus(q) { const el = find(q); if (!el) return null; el.scrollIntoView({ block: 'center' }); el.focus(); if (el.select) el.select(); return { label: label(el), secret: el.type === 'password' }; },
    clear(q) { const el = find(q); if (!el) return false; const p = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(p, 'value').set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); return true; },
    select(q, v) { const el = find(q); if (!el || el.tagName !== 'SELECT') return null; const o = [...el.options].find((x) => x.value === v || x.text.trim() === v) || [...el.options].find((x) => x.text.includes(v)); if (!o) return null; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, o.value); el.dispatchEvent(new Event('change', { bubbles: true })); return { label: label(el), option: o.text.trim() }; },
    options(q) { const el = find(q); if (!el || el.tagName !== 'SELECT') return null; return [...el.options].map((x) => x.text.trim() + (x.disabled ? ' [disabled]' : '') + (x.selected ? ' [on]' : '')); },
    has(t) { return (document.body.innerText || '').includes(t); },
  };
})()`;

const hashOf = async (s) => { try { return await evalJs(s, "location.pathname + location.hash", 5000); } catch { return null; } };
const routeOf = (h) => (h ?? "").replace(/\?.*$/, "");

/** 누른 뒤 화면이 가라앉을 때까지(진행 중 요청 0 + 250ms 동안 DOM 변화 없음) 기다리고, 누름 → 마지막 변화까지의 ms 를 돌려준다. */
async function settle(s, t0page, max = 8000) {
  const end = Date.now() + max;
  let last = null;
  while (Date.now() < end) {
    await sleep(120);
    try {
      await evalJs(s, PAGE_LIB, 5000);
      const q = await evalJs(s, "__uat.quiet()", 5000);
      last = q;
      if (q.inflight === 0 && q.since >= 250) return t0page === null ? null : Math.max(0, Math.round(q.lastMut - t0page));
    } catch { /* 이동 중 */ }
  }
  return last && t0page !== null ? Math.round(last.lastMut - t0page) : null;
}

/** 누른 뒤 무엇이 바뀌었나 — DOM 변화 기록 수·새 요청 수. 페이지가 통째로 바뀌었으면(새 문서) 변화로 본다. */
async function effectSince(s, st0) {
  if (!st0) return null;
  try {
    await evalJs(s, PAGE_LIB, 5000);
    const st1 = await evalJs(s, "__uat.stamp()", 5000);
    const mut = st1.muts - st0.muts, req = st1.reqs - st0.reqs;
    if (mut < 0 || req < 0) return { mut: null, req: null, none: false };
    return { mut, req, none: mut === 0 && req === 0 };
  } catch { return null; }
}

const bodyText = async (s) => { try { return String(await evalJs(s, "document.body ? document.body.innerText : ''", 5000)); } catch { return ""; } };
/** 누르기 전후의 화면 글을 견줘 새로 생긴 줄만(최대 14줄). */
function appeared(before, after) {
  const seen = new Set(before.split("\n").map((x) => x.trim()).filter(Boolean));
  const out = [];
  for (const line of after.split("\n").map((x) => x.trim()).filter(Boolean)) {
    if (seen.has(line) || out.includes(line)) continue;
    out.push(line.slice(0, 200));
    if (out.length >= 14) break;
  }
  return out;
}

const KEYS = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Backspace: 8, Delete: 46, Home: 36, End: 35, Space: 32 };

const commands = {
  async start(s, a, name) { return startSession(name, { width: Number(a[0]) || undefined, height: Number(a[1]) || undefined }); },
  async stop(s, a, name) { if (s) { try { await s.cdp.send("Browser.close", {}, 3000); } catch { /* 이미 닫힘 */ } s.proc.kill(); sessions.delete(name); } return { stopped: name }; },
  async goto(s, [url]) {
    const result = await s.cdp.send("Page.navigate", { url });
    if (result.errorText) throw new Error("이동을 마치지 못했습니다. 이동 주소와 드라이버 errors를 확인하세요.");
    await sleep(1200); await waitIdle(s); await evalJs(s, PAGE_LIB); await settle(s, null, 6000); return snapHead(s);
  },
  async reload(s) { s.cdp.send("Page.reload", {}).catch(() => {}); await sleep(1200); await waitIdle(s); await evalJs(s, PAGE_LIB); await settle(s, null, 6000); return snapHead(s); },
  async back(s) { await evalJs(s, "history.back()"); await sleep(600); await evalJs(s, PAGE_LIB); await settle(s, null, 5000); return snapHead(s); },
  async snap(s) { await evalJs(s, PAGE_LIB); return evalJs(s, "__uat.snap()"); },
  async text(s, [sel]) {
    const v = await evalJs(s, sel ? `(document.querySelector(${JSON.stringify(sel)})||{}).innerText||''` : "document.body.innerText");
    return String(v).slice(0, 16000);
  },
  async click(s, [q, opt], _n, meta) {
    await evalJs(s, PAGE_LIB);
    const p = await evalJs(s, `__uat.point(${JSON.stringify(q)})`);
    if (p.err) throw new Error(p.err);
    meta.label = p.label;
    if (p.disabled) { meta.disabled = true; throw new Error("꺼진 단추: " + p.label); }
    if (p.covered && opt !== "--force") throw new Error(`다른 요소에 가려짐(${p.by}) — ${p.label}. 그래도 누르려면 --force`);
    const t0 = await evalJs(s, "__uat.now()");
    const st0 = await evalJs(s, "__uat.stamp()");
    const txt0 = await bodyText(s);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await s.cdp.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, button: type === "mouseMoved" ? "none" : "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: type === "mouseMoved" ? 0 : 1 });
    meta.settleMs = await settle(s, t0);
    meta.effect = await effectSince(s, st0);
    return { clicked: p.label, settleMs: meta.settleMs, ...(meta.effect && meta.effect.none ? { note: "화면에 아무 변화가 없었다" } : {}), appeared: appeared(txt0, await bodyText(s)) };
  },
  async hover(s, [q], _n, meta) {
    await evalJs(s, PAGE_LIB);
    const p = await evalJs(s, `__uat.point(${JSON.stringify(q)})`);
    if (p.err) throw new Error(p.err);
    meta.label = p.label;
    await s.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y, button: "none" });
    await sleep(900);
    return { hovered: p.label };
  },
  async fill(s, [q, value], _n, meta) {
    await evalJs(s, PAGE_LIB);
    const f = await evalJs(s, `__uat.focus(${JSON.stringify(q)})`);
    if (!f) throw new Error("찾지 못함: " + q);
    meta.label = f.label;
    inputCounts(meta, value);
    await evalJs(s, `__uat.clear(${JSON.stringify(q)})`);
    await s.cdp.send("Input.insertText", { text: value ?? "" });
    await sleep(150);
    return { filled: f.label };
  },
  async type(s, [value], _n, meta) { inputCounts(meta, value); await s.cdp.send("Input.insertText", { text: value ?? "" }); await sleep(250); return { typed: meta.chars }; },
  async select(s, [q, v], _n, meta) {
    await evalJs(s, PAGE_LIB);
    const txt0 = await bodyText(s);
    const r = await evalJs(s, `__uat.select(${JSON.stringify(q)}, ${JSON.stringify(v)})`);
    if (!r) throw new Error("select 실패 — 네이티브 select 가 아니거나 그 항목이 없다(options 로 목록 확인, 아니면 click)");
    meta.label = r.label + " → " + r.option;
    await settle(s, null, 4000);
    return { selected: r.option, appeared: appeared(txt0, await bodyText(s)) };
  },
  async options(s, [q]) { await evalJs(s, PAGE_LIB); const r = await evalJs(s, `__uat.options(${JSON.stringify(q)})`); if (!r) throw new Error("네이티브 select 가 아니다"); return r; },
  async press(s, [combo], _n, meta) {
    const parts = String(combo).split("+");
    const key = parts.pop();
    let modifiers = 0;
    for (const m of parts) modifiers |= { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Cmd: 4, Shift: 8 }[m] ?? 0;
    const single = key.length === 1;
    const vk = single ? key.toUpperCase().charCodeAt(0) : (KEYS[key] ?? 0);
    const code = single ? (/[a-z]/i.test(key) ? "Key" + key.toUpperCase() : /[0-9]/.test(key) ? "Digit" + key : key) : key === "Space" ? "Space" : key;
    const text = key === "Enter" ? "\r" : single && modifiers === 0 ? key : undefined;
    meta.label = combo;
    const t0 = await evalJs(s, "(window.__uat ? __uat.now() : performance.now())").catch(() => null);
    const st0 = await evalJs(s, "(window.__uat ? __uat.stamp() : null)").catch(() => null);
    const txt0 = await bodyText(s);
    await s.cdp.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", key: key === "Space" ? " " : key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers, text });
    await s.cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: key === "Space" ? " " : key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, modifiers });
    meta.settleMs = await settle(s, t0, 6000);
    meta.effect = await effectSince(s, st0);
    return { pressed: combo, ...(meta.effect && meta.effect.none ? { note: "화면에 아무 변화가 없었다" } : {}), appeared: appeared(txt0, await bodyText(s)) };
  },
  async wait(s, [text, ms], _n, meta) {
    await evalJs(s, PAGE_LIB);
    const t = Date.now();
    const end = t + (Number(ms) || 15000);
    while (Date.now() < end) { try { if (await evalJs(s, `(window.__uat||{has:()=>false}).has(${JSON.stringify(text)})`)) { meta.waitedMs = Date.now() - t; return { found: text, waitedMs: meta.waitedMs }; } } catch { /* 이동 중 */ } await sleep(300); try { await evalJs(s, PAGE_LIB); } catch { /* 이동 중 */ } }
    meta.waitedMs = Date.now() - t;
    throw new Error("시간 안에 나타나지 않음: " + text);
  },
  async sleep(s, [ms], _n, meta) { const n = Math.min(Number(ms) || 1000, 120000); await sleep(n); meta.waitedMs = n; return { slept: n }; },
  async shot(s, [path, full]) {
    mkdirSync(dirname(path), { recursive: true });
    await capture(s, path, full === "--full");
    return { saved: path };
  },
  // 여섯 조합(1280·768·360 × 라이트·다크)을 한 번에. 끝나면 원래 폭·테마로 돌려놓는다.
  async shots6(s, [base]) {
    const saved = []; const scans = {};
    const w0 = s.width, h0 = s.height, sc0 = s.scheme;
    try {
      for (const [w, h] of [[1280, 800], [768, 1024], [360, 800]]) {
        for (const scheme of ["light", "dark"]) {
          s.width = w; s.height = h; s.scheme = scheme;
          await s.cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 });
          await applyMedia(s);
          await sleep(450);
          const path = `${base}-${w}-${scheme}.png`;
          mkdirSync(dirname(path), { recursive: true });
          await capture(s, path, true);
          await evalJs(s, PAGE_LIB);
          const sc = await evalJs(s, "__uat.scan()");
          scans[w + "-" + scheme] = sc;
          saved.push({ path, overflowX: sc.overflowX ?? null, tiny: sc.tinyCount ?? null, truncated: sc.truncated?.length ?? null, offscreen: sc.offscreen?.length ?? null, lowContrast: sc.lowContrast?.filter((x) => !x.disabled).length ?? null, overlaps: sc.overlaps?.length ?? null });
        }
      }
    } finally {
      s.width = w0; s.height = h0; s.scheme = sc0;
      await s.cdp.send("Emulation.setDeviceMetricsOverride", { width: w0, height: h0, deviceScaleFactor: 1, mobile: w0 < 600 });
      await applyMedia(s);
    }
    writeFileSync(workFile(base + ".scan.json"), JSON.stringify(redact({ route: await hashOf(s), scans }), null, 1));
    return saved;
  },
  async eval(s, [js]) { return evalJs(s, js); },
  // 성능 측정용: CDP 명령을 그대로 보낸다(예: cdp Network.setCacheDisabled {"cacheDisabled":true} · cdp Performance.getMetrics)
  async cdp(s, [method, params]) {
    if (typeof method !== "string" || /^(?:Fetch|Target|Browser)\./.test(method)) throw new Error("이동 주소 검사 설정은 바꿀 수 없습니다.");
    return s.cdp.send(method, params ? JSON.parse(params) : {});
  },
  async api(s, [method, path, body]) {
    if (typeof path !== "string" || !path.startsWith("/api/")) throw new Error("API 경로는 /api/로 시작해야 합니다.");
    const js = `(async () => {
      const sess = await fetch('/api/session', { cache: 'no-store' });
      const csrf = sess.ok ? (await sess.json()).csrf : null;
      const init = { method: ${JSON.stringify(method)}, cache: 'no-store', headers: {} };
      if (${JSON.stringify(method)} !== 'GET') { init.headers['Content-Type'] = 'application/json'; init.headers['X-Orbit-CSRF'] = csrf || ''; init.body = ${JSON.stringify(body ?? "{}")}; }
      const r = await fetch(${JSON.stringify(path)}, { ...init, redirect: 'error' });
      const t = await r.text();
      let j = t; try { j = JSON.parse(t); } catch {}
      return { status: r.status, body: j };
    })()`;
    return evalJs(s, js);
  },
  async viewport(s, [w, h]) { s.width = Number(w); s.height = Number(h); await s.cdp.send("Emulation.setDeviceMetricsOverride", { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.width < 600 }); await sleep(300); return { viewport: [s.width, s.height] }; },
  async theme(s, [mode]) { s.scheme = mode; await applyMedia(s); return { theme: mode }; },
  async motion(s, [mode]) { s.motion = mode === "reduce" ? "reduce" : "no-preference"; await applyMedia(s); return { motion: s.motion }; },
  async scan(s) { await evalJs(s, PAGE_LIB); return evalJs(s, "__uat.scan()"); },
  async overflow(s) { return evalJs(s, `({ scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1 })`); },
  async errors(s) { const e = s.errors.slice(); s.errors.length = 0; return e; },
  async net(s) { const v = { requests: s.requests, bytes: s.bytes }; s.requests = 0; s.bytes = 0; return v; },
  async mark() { return { marked: true }; },
  async pid(s) { return { pid: s.pid, port: s.port }; },
};

/** 화면 전체를 찍는다 — 안쪽 스크롤 칸이 있는 틀이라 내용 높이만큼 창을 잠깐 키운다. */
function inputCounts(meta, value) {
  const chars = [...String(value ?? "")];
  meta.chars = chars.length;
  meta.wideChars = chars.filter((ch) => ch.charCodeAt(0) > 0x2e7f).length;
}

async function screenshot(s, options) {
  const safe = await evalJs(s, `(() => {
    const masked = (${mask});
    const text = document.body?.innerText ?? '';
    return location.pathname !== '/login' && masked(location.href) === location.href && masked(text) === text
      && [...document.querySelectorAll('input, textarea')].every(el => {
        if (!el.value || !el.getClientRects().length) return true;
        const identity = [el.type, el.name, el.id, el.getAttribute('aria-label'), el.placeholder, ...[...(el.labels ?? [])].map(l => l.innerText)].join(' ');
        return !/password|secret|token|csrf|api.?key|비밀|토큰/i.test(identity) && masked(el.value) === el.value;
      });
  })()`);
  if (!safe) throw new Error("로그인 화면이나 비밀 값이 보이면 사진을 저장할 수 없습니다.");
  return s.cdp.send("Page.captureScreenshot", { format: "png", ...options });
}

async function capture(s, path, full) {
  path = workFile(path);
  if (!full) {
    const r = await screenshot(s);
    writeFileSync(path, Buffer.from(r.data, "base64"));
    return;
  }
  const h = await evalJs(s, `(() => { let m = document.documentElement.scrollHeight; for (const el of document.querySelectorAll('main, [data-slot="sidebar-inset"], .overflow-y-auto, .overflow-auto')) { m = Math.max(m, el.scrollHeight + el.getBoundingClientRect().top); } return Math.min(Math.ceil(m), 9000); })()`);
  const tall = Math.max(s.height, h);
  await s.cdp.send("Emulation.setDeviceMetricsOverride", { width: s.width, height: tall, deviceScaleFactor: 1, mobile: s.width < 600 });
  await sleep(350);
  try {
    const r = await screenshot(s, { captureBeyondViewport: true });
    writeFileSync(path, Buffer.from(r.data, "base64"));
  } finally {
    await s.cdp.send("Emulation.setDeviceMetricsOverride", { width: s.width, height: s.height, deviceScaleFactor: 1, mobile: s.width < 600 });
  }
  await sleep(150);
}
async function applyMedia(s) {
  const features = [];
  if (s.scheme) features.push({ name: "prefers-color-scheme", value: s.scheme });
  if (s.motion) features.push({ name: "prefers-reduced-motion", value: s.motion });
  await s.cdp.send("Emulation.setEmulatedMedia", { features });
  await sleep(250);
}
async function waitIdle(s) { for (let i = 0; i < 40; i++) { try { if ((await evalJs(s, "document.readyState")) === "complete") break; } catch { /* 이동 중 */ } await sleep(250); } await sleep(400); }
async function snapHead(s) { return evalJs(s, "({url: location.origin + location.pathname + location.hash, title: document.title})"); }

const ACT = new Set(["click", "fill", "type", "select", "press", "goto", "reload", "back", "hover"]);
const SILENT = new Set(["pid", "start", "stop"]);

http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  let session, cmd, args, dir;
  try {
    const request = JSON.parse(body);
    ({ session, cmd, args = [] } = request);
    if (req.method !== "POST" || !Array.isArray(args) || !Object.hasOwn(commands, cmd)
      || typeof session !== "string" || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(session)) throw new Error();
    dir = workFile(join(request.run, session));
  } catch {
    res.writeHead(400).end(JSON.stringify({ ok: false, error: "명령, 세션 이름과 작업 폴더를 확인하세요." }));
    return;
  }
  const meta = {};
  const t0 = Date.now();
  let s = sessions.get(session);
  let hash0 = null; let out; let error = null;
  try {
    let actual = args;
    if (cmd === "goto") actual = [navigationUrl(args[0], ports)];
    if (cmd === "shot" || cmd === "shots6") {
      const file = shotName(args[0]) + (cmd === "shot" ? ".png" : "");
      actual = [workFile(join(dir, "shots", file)), ...args.slice(1)];
    }
    if (cmd !== "start" && !s) {
      if (cmd === "stop") throw new Error("없는 세션");
      await startSession(session, {});
      s = sessions.get(session);
    }
    if (s && cmd !== "start") hash0 = await hashOf(s);
    out = await commands[cmd](s, actual, session, meta);
  } catch (e) {
    if (e instanceof NavigationAddressError) {
      error = e.message;
      if (cmd === "goto") args = [];
    } else {
      error = ["fill", "type", "api", "cdp", "eval"].includes(cmd) ? "입력 또는 진단 명령을 마치지 못했습니다." : e.message;
    }
  }
  // 기록 — 측정의 원본
  if (!SILENT.has(cmd)) {
    s = sessions.get(session);
    const hash1 = s ? await hashOf(s) : null;
    try {
      mkdirSync(dir, { recursive: true });
      const shown = cmd === "shot" || cmd === "shots6" ? [] : publicArgs(cmd, args);
      const row = { i: s ? ++s.seq : 0, at: new Date(t0).toISOString(), cmd, kind: cmd === "mark" ? "mark" : ACT.has(cmd) ? "act" : "read", args: shown, label: meta.label ?? null, ok: error === null, err: error, ms: Date.now() - t0, settleMs: meta.settleMs ?? null, waitedMs: meta.waitedMs ?? null, chars: meta.chars ?? null, effect: meta.effect ?? undefined, disabled: meta.disabled === true ? true : undefined, route0: routeOf(hash0), route1: routeOf(hash1), nav: hash0 !== null && hash1 !== null && routeOf(hash0) !== routeOf(hash1) };
      appendFileSync(workFile(`${dir}/actions.jsonl`), JSON.stringify(redact({ ...row, wideChars: meta.wideChars })) + "\n");
    } catch { /* 기록 실패는 명령을 막지 않는다 */ }
  }
  res.end(JSON.stringify(redact(error === null ? { ok: true, result: out } : { ok: false, error })));
}).listen(PORT, "127.0.0.1", () => console.log(`WEB_DRIVER_READY 127.0.0.1:${PORT}`));
