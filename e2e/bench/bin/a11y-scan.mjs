#!/usr/bin/env node
// 접근성 훑기 — node bin/a11y-scan.mjs <홈> <결과 이름> [촬영 회차 이름]
// 화면마다(1280 라이트) 이름 없는 입력 칸·이름 없는 단추·24px 미만 누를 곳·제목 구조·키보드 초점 표시를 센다. 결과: runs/a11y/<결과 이름>.json
// 주소로 직접 간다(감사용). 상세 화면 길은 앞선 촬영(sweep)이 남긴 scan.json 의 route 에서 가져온다(있으면).
import { loopback, BIN, ROOT, brokerLogin, getHome } from "./lib.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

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

// 페이지 안에서 도는 훑기 함수(문자열로 보낸다)
function scanPage() {
  // 닫힌 details 안은 크롬이 content-visibility 로 숨겨 크기가 남는다 → checkVisibility 로 실제로 그려졌는지도 본다(2026-11-20 22:03 고침, 두 빌드 모두 다시 훑음)
  const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none" && (typeof el.checkVisibility !== "function" || el.checkVisibility({ contentVisibilityAuto: true, visibilityProperty: true })); };
  const nameOf = (el) => {
    const al = el.getAttribute("aria-label");
    if (al && al.trim()) return al.trim();
    const lb = el.getAttribute("aria-labelledby");
    if (lb) { const t = lb.split(" ").map((id) => (document.getElementById(id) || {}).innerText || "").join(" ").trim(); if (t) return t; }
    if (el.id) { const l = [...document.querySelectorAll("label")].find((x) => x.htmlFor === el.id); if (l && l.innerText.trim()) return l.innerText.trim(); }
    const wrap = el.closest("label");
    if (wrap && wrap.innerText.trim()) return wrap.innerText.trim();
    const t = el.getAttribute("title");
    if (t && t.trim()) return t.trim();
    return "";
  };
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
// 키보드 초점: 지금 초점이 있는 곳에 눈에 보이는 표시(outline 또는 box-shadow)가 있는가
function focusInfo() {
  const el = document.activeElement;
  if (!el || el === document.body) return { none: true };
  const cs = getComputedStyle(el);
  const ring = (cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || (cs.boxShadow && cs.boxShadow !== "none");
  return { tag: el.tagName, ring: !!ring };
}
const SCAN = "(" + scanPage.toString() + ")()";
const FOCUS = "(" + focusInfo.toString() + ")()";

web("start", "1280", "800");
if (!web("goto", brokerLogin(home)).ok) { console.error("로그인 실패"); process.exit(1); }
web("sleep", "2500");
const rows = [];
for (const [key, hash] of routes) {
  if (!web("goto", base + hash).ok) { rows.push({ key, ok: false }); continue; }
  web("sleep", "900");
  let scan = null;
  try { scan = JSON.parse(web("eval", SCAN).out); } catch { /* 아래에서 실패로 */ }
  let seen = 0, ringed = 0;
  for (let i = 0; i < 12; i++) {
    web("press", "Tab");
    let f = null;
    try { f = JSON.parse(web("eval", FOCUS).out); } catch { /* 건너뜀 */ }
    if (f && !f.none) { seen++; if (f.ring) ringed++; }
  }
  rows.push({ key, ok: scan !== null, ...(scan ?? {}), tabStops: seen, tabStopsWithRing: ringed });
  console.log((scan ? "ok  " : "ERR ") + key + (scan ? " · 이름 없는 칸 " + scan.unlabeled + "/" + scan.fields + " · 이름 없는 단추 " + scan.buttonsNoName + " · 작은 누를 곳 " + scan.smallTargets + " · h1 " + scan.h1 + " · 초점 표시 " + ringed + "/" + seen : ""));
}
web("stop");
const sum = (k) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
const out = {
  home, at: new Date().toISOString(), build: getHome(home).build, screens: rows.length,
  totals: { fields: sum("fields"), unlabeled: sum("unlabeled"), buttons: sum("buttons"), buttonsNoName: sum("buttonsNoName"), smallTargets: sum("smallTargets"), tabStops: sum("tabStops"), tabStopsWithRing: sum("tabStopsWithRing"), screensWithoutOneH1: rows.filter((r) => r.ok && r.h1 !== 1).length, headingSkips: sum("headingSkips") },
  rows,
};
writeFileSync(RUN + "/" + outName + ".json", JSON.stringify(out, null, 1));
console.log("접근성 훑기 " + rows.length + "화면 → " + JSON.stringify(out.totals));
