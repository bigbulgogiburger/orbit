#!/usr/bin/env node
// 접근성 훑기 - node bin/a11y-scan.mjs <홈> <결과 이름> [촬영 회차 이름]
// 화면마다(1280 라이트) 이름 없는 입력 칸·이름 없는 단추·24px 미만 누를 곳·제목 구조·키보드 초점 표시를 센다. 결과: runs/a11y/<결과 이름>.json
// 주소로 직접 간다(감사용). 상세 화면 길은 앞선 촬영(sweep)이 남긴 scan.json 의 route 에서 가져온다(있으면).
import { browserDomSource } from "./dom-rules.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

async function main() {
  const { loopback, BIN, ROOT, brokerLogin, getHome } = await import("./lib.mjs");
  const [home, outName, sweepRun] = process.argv.slice(2);
  if (!home || !outName) { console.error("사용법: a11y-scan.mjs <홈> <결과 이름> [촬영 회차 이름(상세 화면 길을 가져올 곳)]"); process.exit(2); }
  const RUN = `${ROOT}/runs/a11y`;
  mkdirSync(RUN, { recursive: true });
  const S = "a11y-" + outName;
  const web = (...a) => {
    const r = spawnSync(process.execPath, [`${BIN}/web.mjs`, S, ...a], { encoding: "utf8", timeout: 120000, windowsHide: true, env: { ...process.env, BENCH_RUN: RUN, MSYS_NO_PATHCONV: "1" }, maxBuffer: 64 * 1024 * 1024 });
    return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
  };
  const base = loopback(getHome(home).port) + "/";
  const routes = [["home", "#/"], ["approvals", "#/approvals"], ["projects", "#/projects"], ["work", "#/work"], ["goals", "#/goals"], ["sism", "#/sism"], ["trackers", "#/trackers"], ["observe", "#/observe"], ["org", "#/org"], ["runs", "#/runs"], ["heartbeat", "#/heartbeat"], ["brains", "#/brains"], ["memory", "#/memory"], ["skills", "#/skills"], ["settings", "#/settings"], ["budget", "#/budget"], ["exec", "#/exec"], ["channels", "#/channels"]];
  if (sweepRun) {
    const d = `${ROOT}/runs/` + sweepRun + "/sw/shots";
    if (existsSync(d)) {
      for (const f of readdirSync(d).filter((x) => x.endsWith(".scan.json"))) {
        const key = f.slice(0, -10);
        if (routes.some((r) => r[0] === key) || key.startsWith("dlg-") || key === "notfound" || key === "work-board") continue;
        try {
          const j = JSON.parse(readFileSync(d + "/" + f, "utf8"));
          const hash = String(j.route ?? "").replace(/^[/]/, "");
          if (hash.startsWith("#/")) routes.push([key, hash]);
        } catch { /* 건너뜀 */ }
      }
    }
  }

  const rows = [];
  if (!web("start", "1280", "800").ok) throw new Error("브라우저 시작 실패");
  try {
    if (!web("goto", brokerLogin(home)).ok || !web("sleep", "2500").ok) throw new Error("로그인 실패");
    for (const [key, hash] of routes) {
      if (!web("goto", base + hash).ok || !web("sleep", "900").ok) { rows.push({ key, ok: false }); continue; }
      const scan = readSample(web("eval", SCAN));
      const ok = Number.isInteger(scan?.unlabeled) && Number.isInteger(scan?.buttonsNoName);
      const focus = scanFocus(web);
      rows.push({ key, ok, ...(ok ? scan : {}), ...focus });
      console.log((ok ? "ok  " : "ERR ") + key + (ok ? " · 이름 없는 칸 " + scan.unlabeled + "/" + scan.fields + " · 이름 없는 단추 " + scan.buttonsNoName + " · 작은 누를 곳 " + scan.smallTargets + " · h1 " + scan.h1 : "") + (focus.tabTrapped ? " · 초점 갇힘" : focus.tabComplete ? " · 초점 표시 " + focus.tabStopsWithRing + "/" + focus.tabStops : " · 초점 못 잼"));
    }
  } finally {
    web("stop");
  }
  const sum = (k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const out = {
    home, at: new Date().toISOString(), build: getHome(home).build, screens: rows.length,
    totals: { fields: sum("fields"), unlabeled: sum("unlabeled"), buttons: sum("buttons"), buttonsNoName: sum("buttonsNoName"), smallTargets: sum("smallTargets"), tabStops: sum("tabStops"), tabStopsWithRing: sum("tabStopsWithRing"), incompleteTabScreens: rows.filter((r) => !r.tabComplete).length, screensWithoutOneH1: rows.filter((r) => r.ok && r.h1 !== 1).length, headingSkips: sum("headingSkips") },
    rows,
  };
  writeFileSync(RUN + "/" + outName + ".json", JSON.stringify(out, null, 1));
  console.log("접근성 훑기 " + rows.length + "화면 → " + JSON.stringify(out.totals));
}

// 페이지 안에서 도는 훑기 함수(문자열로 보낸다)
function scanPage(dom) {
  const vis = (el) => dom.isShown(el) && (typeof el.checkVisibility !== "function" || el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true }));
  const nameOf = (el) => dom.nameOf(el, false);
  const fields = [...document.querySelectorAll("input:not([type=hidden]),select,textarea")].filter(vis);
  const unlabeled = fields.filter((el) => !nameOf(el)).map((el) => el.tagName.toLowerCase() + (el.type ? ":" + el.type : "") + (el.getAttribute("placeholder") ? " ph=" + el.getAttribute("placeholder").slice(0, 24) : ""));
  const buttons = [...document.querySelectorAll("button,a[href],[role=button],[role=tab],[role=menuitem],summary")].filter(vis);
  const noName = buttons.filter((el) => !(el.innerText || "").trim() && !nameOf(el)).length;
  const small = buttons.filter((el) => { const r = el.getBoundingClientRect(); return (r.width < 24 || r.height < 24) && !(el.tagName === "A" && getComputedStyle(el).display === "inline"); }).length;
  const heads = [...document.querySelectorAll("h1,h2,h3,h4")].filter(vis).map((h) => h.tagName);
  let skip = 0;
  for (let i = 1; i < heads.length; i++) if (Number(heads[i][1]) - Number(heads[i - 1][1]) > 1) skip++;
  return {
    fields: fields.length, unlabeled: unlabeled.length, unlabeledSamples: unlabeled.slice(0, 6),
    buttons: buttons.length, buttonsNoName: noName, smallTargets: small,
    h1: heads.filter((h) => h === "H1").length, headings: heads.length, headingSkips: skip,
    landmarks: { main: document.querySelectorAll("main,[role=main]").length, nav: document.querySelectorAll("nav,[role=navigation]").length },
    lang: document.documentElement.lang || "",
  };
}
function focusId(el) {
  const state = window.__orbitBenchFocus ??= { ids: new WeakMap(), nextId: 0 };
  if (!state.ids.has(el)) state.ids.set(el, ++state.nextId);
  return state.ids.get(el);
}

// A DOM inventory is useful only when all sequential focus scopes can be counted.
function focusTargets(id) {
  if (document.designMode === "on" || document.querySelector(":modal,area[href]")) return { tabTargets: null };
  const targets = [];
  const radios = [];
  const scrollable = [];
  for (const el of document.querySelectorAll("*")) {
    if (el.closest("[inert]") || el.matches(":disabled,input[type=hidden]")) continue;
    const style = getComputedStyle(el);
    if (style.visibility !== "visible" || !el.getClientRects().length || el.checkVisibility?.() === false) continue;
    if (style.contentVisibility === "auto" || el.shadowRoot || el.localName.includes("-")
      || el.matches("iframe,frame,object,embed,audio[controls],video[controls],details:not(:has(> summary))")) return { tabTargets: null };
    const explicit = el.hasAttribute("tabindex");
    if (el === document.body || el === document.documentElement) {
      if (explicit && el.tabIndex >= 0) return { tabTargets: null };
      continue;
    }
    const native = el.matches("a[href],a[xlink\\:href],button,input,select,textarea,details > summary:first-of-type");
    const editable = el.isContentEditable && !el.parentElement?.isContentEditable;
    const tabbable = explicit ? el.tabIndex >= 0 : native || editable;
    if (!tabbable) {
      if (!explicit && ((/^(auto|scroll)$/.test(style.overflowY) && el.scrollHeight > el.clientHeight)
        || (/^(auto|scroll)$/.test(style.overflowX) && el.scrollWidth > el.clientWidth))) scrollable.push(el);
      continue;
    }
    if (el.matches("input[type=radio]") && el.name) {
      if (radios.some((radio) => radio.name === el.name && radio.form === el.form)) return { tabTargets: null };
      radios.push(el);
    }
    targets.push(el);
  }
  // Some browsers tab to a scroll container without another stop inside it.
  if (scrollable.some((el) => !targets.some((target) => el.contains(target)))) return { tabTargets: null };
  return { tabTargets: targets.map(id) };
}

// 키보드 초점: 지금 초점이 있는 곳에 눈에 보이는 표시(outline 또는 box-shadow)가 있는가
function focusInfo(id) {
  if (!document.hasFocus()) return null;
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el === document.body || el === document.documentElement) return { none: true };
  if (el.tagName === "IFRAME" || el.tagName === "FRAME") return null;
  const cs = getComputedStyle(el);
  const ring = (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow && cs.boxShadow !== "none");
  return { id: id(el), ring: !!ring };
}
const SCAN = `(${scanPage})(${browserDomSource})`;
const FOCUS = `(${focusInfo})(${focusId})`;
const TARGETS = `(${focusTargets})(${focusId})`;

function readSample(response) {
  if (!response.ok) return null;
  try { return JSON.parse(response.out); } catch { return null; }
}

export function scanFocus(web, attempts) {
  const inventory = () => {
    const ids = readSample(web("eval", TARGETS))?.tabTargets;
    return Array.isArray(ids) && ids.every((id) => Number.isSafeInteger(id) && id > 0) && new Set(ids).size === ids.length
      ? new Set(ids) : null;
  };
  const targets = inventory();
  // Allow for crossing browser chrome on wrap, without an unbounded series of driver calls.
  const budget = attempts ?? (targets === null ? 12 : Math.min(targets.size + 4, 512));
  const result = { tabComplete: false, tabTrapped: false, tabTargets: targets?.size ?? null, tabStops: 0, tabStopsWithRing: 0 };
  const reached = new Map();
  const focused = () => {
    const f = readSample(web("eval", FOCUS));
    if (f?.none === true) return { id: 0, ring: false };
    return Number.isSafeInteger(f?.id) && f.id > 0 && typeof f.ring === "boolean" ? f : null;
  };
  const initial = focused();
  if (initial === null) return result;
  let previousId = initial.id;
  const seen = new Set(initial.id > 0 ? [initial.id] : []);
  const conclude = (cycle) => {
    if (!targets) return result;
    if ([...reached.keys()].some((id) => !targets.has(id))) {
      result.tabTargets = null;
      return result;
    }
    if (targets.size === 0) return result;
    const allReached = reached.size === targets.size;
    if (!cycle && !allReached) return result;
    const current = inventory();
    if (current?.size !== targets.size || [...targets].some((id) => !current.has(id))) {
      result.tabTargets = null;
      return result;
    }
    result.tabComplete = cycle && allReached;
    result.tabTrapped = cycle && !allReached;
    return result;
  };
  for (let i = 0; i < budget; i++) {
    if (!web("press", "Tab").ok) return result;
    const f = focused();
    if (f === null) return conclude(false);
    if (f.id > 0) {
      if (f.id !== previousId || reached.has(f.id) || (targets?.size === 1 && targets.has(f.id))) {
        if (!reached.has(f.id) && f.ring) result.tabStopsWithRing++;
        if (reached.get(f.id) === true && !f.ring) result.tabStopsWithRing--;
        reached.set(f.id, (reached.get(f.id) ?? true) && f.ring);
        result.tabStops = reached.size;
      }
      if (seen.has(f.id)) return conclude(true);
      seen.add(f.id);
    }
    previousId = f.id;
  }
  return conclude(false);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
