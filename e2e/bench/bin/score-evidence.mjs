#!/usr/bin/env node
// 화면별 점수 근거 모으기 — node bin/score-evidence.mjs <촬영 회차 이름> <접근성 결과 이름> [결과 이름]
// sweep 이 남긴 <화면>.scan.json·<화면>.txt 와 a11y-scan 결과를 화면마다 한 줄로 묶는다. 기계로 볼 수 있는 확인(기준표 ⑦3·⑦4·⑧·⑨1·⑨3·⑨4)은 여기서 예/아니오를 낸다.
// 눈으로 봐야 하는 확인은 감사자가 report-src/score-manual-<결과 이름>.json 에 적는다. 결과: runs/score/<결과 이름>.evidence.json
import { BIN, ROOT } from "./lib.mjs";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const [sweepRun, a11yName, outNameArg] = process.argv.slice(2);
if (!sweepRun || !a11yName) { console.error("사용법: score-evidence.mjs <촬영 회차 이름> <접근성 결과 이름> [결과 이름]"); process.exit(2); }
const outName = outNameArg ?? sweepRun;
const dir = `${ROOT}/runs/` + sweepRun + "/sw/shots";
const NL = String.fromCharCode(10);
const a11yPath = `${ROOT}/runs/a11y/` + a11yName + ".json";
const a11y = existsSync(a11yPath) ? Object.fromEntries(JSON.parse(readFileSync(a11yPath, "utf8")).rows.map((r) => [r.key, r])) : {};
const lintRun = spawnSync(process.execPath, [`${BIN}/lint-text.mjs`, dir, "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
let lint = {};
try { const j = JSON.parse(lintRun.stdout); lint = Object.fromEntries((j.screens ?? j.rows ?? j).map((r) => [r.screen, r.hits])); } catch { /* 린트 없이 간다 */ }

const keys = readdirSync(dir).filter((f) => f.endsWith(".scan.json")).map((f) => f.slice(0, -10)).sort();
const scans = Object.fromEntries(keys.map((k) => [k, JSON.parse(readFileSync(dir + "/" + k + ".scan.json", "utf8")).scans]));

// 틀(사이드바·위 막대)에서 온 것: 화면의 90% 이상에서 똑같이 나오는 낮은 대비·작은 글씨 글
const pageKeys = keys.filter((k) => !k.startsWith("dlg-"));
const freq = (pick) => { const m = new Map(); for (const k of pageKeys) for (const t of new Set(pick(scans[k]["1280-light"] ?? {}))) m.set(t, (m.get(t) ?? 0) + 1); return new Set([...m].filter(([, n]) => n >= pageKeys.length * 0.9).map(([t]) => t)); };
const shellLow = freq((s) => (s.lowContrast ?? []).filter((x) => !x.disabled).map((x) => x.text));
const shellTiny = freq((s) => (s.tiny ?? []).map((x) => String(x)));

// 화면 글에서 틀(사이드바·위 막대) 부분을 뗀다: 위 막대의 "새로 만들기" 다음부터가 본문
const mainText = (t) => { const lines = t.split(NL).map((x) => x.trim()); const i = lines.indexOf("새로 만들기"); return (i >= 0 ? lines.slice(i + 1) : lines).filter(Boolean); };
const isSentence = (l) => l.length >= 15 && /[가-힣]/.test(l) && /(요|다|죠|까|음|함|\.|\)|…)$/.test(l);

const rows = [];
for (const k of keys) {
  const s = scans[k];
  const txtPath = dir + "/" + k + ".txt";
  const lines = existsSync(txtPath) ? mainText(readFileSync(txtPath, "utf8")) : [];
  const count = new Map();
  for (const l of lines) if (isSentence(l)) count.set(l, (count.get(l) ?? 0) + 1);
  const repeated = [...count].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]);
  const c = (combo) => s[combo] ?? {};
  const low = (combo) => (c(combo).lowContrast ?? []).filter((x) => !x.disabled);
  const cutBad = (combo) => (c(combo).truncated ?? []).filter((x) => x.kind === "잘림" || !x.hasTitle).length;
  const L = lint[k] ?? {};
  const n = (name) => L[name]?.n ?? 0;
  const a = a11y[k] ?? null;
  const e = {
    key: k, route: JSON.parse(readFileSync(dir + "/" + k + ".scan.json", "utf8")).route ?? null,
    title: lines[0] ?? null, subtitle: lines[1] ?? null, subtitleChars: (lines[1] ?? "").length, mainLines: lines.length,
    repeatedSentences: repeated.length, repeatedTop: repeated.slice(0, 3).map(([t, x]) => x + "× " + t.slice(0, 60)),
    lint: { 원값id: n("원값 id"), 긴해시: n("긴 해시"), 영어코드: n("영어 코드(대문자_)"), 영어상태: n("영어 상태 원값"), 문어체: n("반말·문어체 끝"), 긴줄표: n("긴 줄표"), 억지한글화: n("억지 한글화 후보(가지·병합·올리기)"), 괄호영어역할: n("괄호 속 영어 역할"), UTC: n("UTC 표기"), 기계시각: n("기계 시각(ISO)") },
    lowContrast: { light: low("1280-light").length, dark: low("1280-dark").length, lightPageOnly: low("1280-light").filter((x) => !shellLow.has(x.text)).length },
    tiny: { light: c("1280-light").tinyCount ?? 0, pageOnly: (c("1280-light").tiny ?? []).filter((x) => !shellTiny.has(String(x))).length, sizes: c("1280-light").fontSizes ?? {} },
    w360: { overflowX: !!(c("360-light").overflowX || c("360-dark").overflowX), cutBad: cutBad("360-light"), overlaps: (c("360-light").overlaps ?? []).length, smallTargets: (c("360-light").smallTargets ?? []).length },
    a11y: a ? { fields: a.fields, unlabeled: a.unlabeled, buttonsNoName: a.buttonsNoName, tabStops: a.tabStops, tabStopsWithRing: a.tabStopsWithRing, h1: a.h1 } : null,
  };
  // 기계로 내는 확인(기준표 번호)
  e.auto = {
    "7.3": e.repeatedSentences === 0,
    "7.4": e.lint.문어체 + e.lint.긴줄표 + e.lint.억지한글화 === 0,
    "8.1": e.lowContrast.light === 0 && e.lowContrast.dark === 0,
    "8.2": e.tiny.light === 0,
    "8.3": a ? a.tabStops > 0 && a.tabStopsWithRing === a.tabStops : null,
    "8.4": a ? a.unlabeled === 0 && a.buttonsNoName === 0 : null,
    "9.1": !e.w360.overflowX,
    "9.3": e.w360.cutBad === 0 && e.w360.overlaps === 0,
    "9.4": e.w360.smallTargets === 0,
  };
  rows.push(e);
}
mkdirSync(`${ROOT}/runs/score`, { recursive: true });
writeFileSync(`${ROOT}/runs/score/` + outName + ".evidence.json", JSON.stringify({ sweepRun, a11yName, at: new Date().toISOString(), shellLowContrast: [...shellLow], shellTiny: [...shellTiny].slice(0, 30), rows }, null, 1));
const yn = (v) => (v === null ? "-" : v ? "o" : "x");
for (const e of rows) console.log([e.key.padEnd(20), "글 " + ["7.3", "7.4"].map((x) => yn(e.auto[x])).join(""), "대비·초점 " + ["8.1", "8.2", "8.3", "8.4"].map((x) => yn(e.auto[x])).join(""), "360 " + ["9.1", "9.3", "9.4"].map((x) => yn(e.auto[x])).join(""), "낮은대비 " + e.lowContrast.light + "/" + e.lowContrast.dark + "(화면만 " + e.lowContrast.lightPageOnly + ")", "작은글 " + e.tiny.light + "(화면만 " + e.tiny.pageOnly + ")", "되풀이 " + e.repeatedSentences, "360 잘림" + e.w360.cutBad + " 겹침" + e.w360.overlaps + " 작은곳" + e.w360.smallTargets, "id " + e.lint.원값id + " 영어 " + (e.lint.영어코드 + e.lint.영어상태)].join(" · "));
console.log("틀에서 오는 낮은 대비 글: " + [...shellLow].join(" | "));
