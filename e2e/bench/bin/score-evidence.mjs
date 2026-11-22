#!/usr/bin/env node
// 화면별 점수 근거 모으기 — node bin/score-evidence.mjs <촬영 회차 이름> <접근성 결과 이름> [결과 이름]
// sweep 이 남긴 <화면>.scan.json·<화면>.txt 와 a11y-scan 결과를 화면마다 한 줄로 묶는다. 기계로 볼 수 있는 확인(기준표 ⑦3·⑦4·⑧·⑨1·⑨3·⑨4)은 여기서 예/아니오를 낸다.
// 눈으로 봐야 하는 확인은 감사자가 report-src/score-manual-<결과 이름>.json 에 적는다. 결과: runs/score/<결과 이름>.evidence.json
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const list = (value) => Array.isArray(value) ? value : null;
const count = (value) => Number.isInteger(value) && value >= 0 ? value : null;
const zero = (...counts) => counts.some((n) => n > 0) ? false : counts.includes(null) ? null : true;
const low = (scan) => list(scan?.lowContrast)?.filter((x) => !x?.disabled);

export function collectEvidence(scanFiles, texts, lint, a11y) {
  const keys = [...new Set([...Object.keys(scanFiles), ...Object.keys(texts), ...Object.keys(a11y)])].sort();


  // 틀(사이드바·위 막대)에서 온 것: 화면의 90% 이상에서 똑같이 나오는 낮은 대비·작은 글씨 글
  const pageScans = keys.filter((k) => !k.startsWith("dlg-")).map((k) => scanFiles[k]?.scans?.["1280-light"]);
  const freq = (pick) => {
    const samples = pageScans.map(pick).filter(Array.isArray);
    const hits = new Map();
    for (const sample of samples) for (const text of new Set(sample)) hits.set(text, (hits.get(text) ?? 0) + 1);
    return new Set([...hits].filter(([, n]) => n >= samples.length * 0.9).map(([text]) => text));
  };
  const shellLow = freq((s) => low(s)?.map((x) => x?.text));
  const shellTiny = freq((s) => list(s?.tiny)?.map(String));

  // 화면 글에서 틀(사이드바·위 막대) 부분을 뗀다: 위 막대의 "새로 만들기" 다음부터가 본문
  const mainText = (t) => { const lines = t.split("\n").map((x) => x.trim()); const i = lines.indexOf("새로 만들기"); return (i >= 0 ? lines.slice(i + 1) : lines).filter(Boolean); };
  const isSentence = (l) => l.length >= 15 && /[가-힣]/.test(l) && /(요|다|죠|까|음|함|\.|\)|…)$/.test(l);

  const rows = [];
  for (const k of keys) {
    const s = scanFiles[k]?.scans ?? {};
    const hasText = typeof texts[k] === "string" && texts[k].trim() !== "";
    const lines = hasText ? mainText(texts[k]) : [];
    const repeats = new Map();
    for (const l of lines) if (isSentence(l)) repeats.set(l, (repeats.get(l) ?? 0) + 1);
    const repeated = [...repeats].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]);
    const L = lint[k];
    const n = (name) => hasText && L && typeof L === "object" && !Array.isArray(L)
      ? (Object.hasOwn(L, name) ? count(L[name]?.n) : 0) : null;
    const desktop = s["1280-light"];
    const light = low(desktop);
    const dark = low(s["1280-dark"]);
    const narrow = s["360-light"];
    const overflow = [narrow?.overflowX, s["360-dark"]?.overflowX];
    const a = a11y[k] ?? null;
    const tabTargets = count(a?.tabTargets);
    const tabStops = count(a?.tabStops);
    const tabStopsWithRing = count(a?.tabStopsWithRing);
    const focus = a?.tabTrapped === true ? false
      : tabStops === null || tabStopsWithRing === null || tabStopsWithRing > tabStops ? null
      : tabStopsWithRing < tabStops ? false
      : a?.tabComplete === true && a.tabTrapped === false && tabStops > 0 && tabStops === tabTargets ? true : null;
    const e = {
      key: k, route: scanFiles[k]?.route ?? null,
      title: lines[0] ?? null, subtitle: lines[1] ?? null, subtitleChars: hasText ? (lines[1] ?? "").length : null, mainLines: hasText ? lines.length : null,
      repeatedSentences: hasText ? repeated.length : null, repeatedTop: hasText ? repeated.slice(0, 3).map(([t, x]) => x + "× " + t.slice(0, 60)) : null,
      lint: { 원값id: n("원값 id"), 긴해시: n("긴 해시"), 영어코드: n("영어 코드(대문자_)"), 영어상태: n("영어 상태 원값"), 문어체: n("반말·문어체 끝"), 긴줄표: n("긴 줄표"), 억지한글화: n("억지 한글화 후보(가지·병합·올리기)"), 괄호영어역할: n("괄호 속 영어 역할"), UTC: n("UTC 표기"), 기계시각: n("기계 시각(ISO)") },
      lowContrast: { light: light?.length ?? null, dark: dark?.length ?? null, lightPageOnly: light?.filter((x) => !shellLow.has(x?.text)).length ?? null },
      tiny: { light: count(desktop?.tinyCount), pageOnly: list(desktop?.tiny)?.filter((x) => !shellTiny.has(String(x))).length ?? null, sizes: desktop?.fontSizes ?? null },
      w360: {
        overflowX: overflow.includes(true) ? true : overflow.every((x) => x === false) ? false : null,
        cutBad: list(narrow?.truncated)?.filter((x) => x?.kind === "잘림" || !x?.hasTitle).length ?? null,
        overlaps: list(narrow?.overlaps)?.length ?? null,
        smallTargets: list(narrow?.smallTargets)?.length ?? null,
      },
      a11y: a ? { fields: a.fields, unlabeled: a.unlabeled, buttonsNoName: a.buttonsNoName, tabComplete: a.tabComplete, tabTrapped: a.tabTrapped, tabTargets, tabStops: a.tabStops, tabStopsWithRing: a.tabStopsWithRing, h1: a.h1 } : null,
    };
    // 기계로 내는 확인(기준표 번호)
    e.auto = {
      "7.3": zero(e.repeatedSentences),
      "7.4": zero(e.lint.문어체, e.lint.긴줄표, e.lint.억지한글화),
      "8.1": zero(e.lowContrast.light, e.lowContrast.dark),
      "8.2": zero(e.tiny.light),
      "8.3": focus,
      "8.4": a?.ok === true ? zero(count(a.unlabeled), count(a.buttonsNoName)) : null,
      "9.1": e.w360.overflowX === null ? null : !e.w360.overflowX,
      "9.3": zero(e.w360.cutBad, e.w360.overlaps),
      "9.4": zero(e.w360.smallTargets),
    };
    rows.push(e);
  }
  return { shellLow, shellTiny, rows };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { BIN, ROOT } = await import("./lib.mjs");
  const [sweepRun, a11yName, outNameArg] = process.argv.slice(2);
  if (!sweepRun || !a11yName) { console.error("사용법: score-evidence.mjs <촬영 회차 이름> <접근성 결과 이름> [결과 이름]"); process.exit(2); }
  const outName = outNameArg ?? sweepRun;
  const dir = `${ROOT}/runs/` + sweepRun + "/sw/shots";
  const a11yPath = `${ROOT}/runs/a11y/` + a11yName + ".json";
  const read = (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } };
  const parse = (data) => { try { return JSON.parse(data); } catch { return null; } };
  const a11y = Object.fromEntries((list(parse(read(a11yPath))?.rows) ?? []).filter((r) => typeof r?.key === "string").map((r) => [r.key, r]));
  const lintRun = spawnSync(process.execPath, [`${BIN}/lint-text.mjs`, dir, "--json"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const lintRows = lintRun.status === 0 ? parse(lintRun.stdout) : null;
  const lint = Object.fromEntries((list(lintRows?.screens ?? lintRows?.rows ?? lintRows) ?? []).filter((r) => typeof r?.screen === "string").map((r) => [r.screen, r.hits]));
  let files = [];
  try { files = readdirSync(dir); } catch { /* All scan and text evidence is unavailable. */ }
  const scanFiles = Object.fromEntries(files.filter((f) => f.endsWith(".scan.json")).map((f) => [f.slice(0, -10), parse(read(dir + "/" + f))]));
  const texts = Object.fromEntries(files.filter((f) => f.endsWith(".txt")).map((f) => [f.slice(0, -4), read(dir + "/" + f)]));
  const { shellLow, shellTiny, rows } = collectEvidence(scanFiles, texts, lint, a11y);
  mkdirSync(`${ROOT}/runs/score`, { recursive: true });
  writeFileSync(`${ROOT}/runs/score/` + outName + ".evidence.json", JSON.stringify({ sweepRun, a11yName, at: new Date().toISOString(), shellLowContrast: [...shellLow], shellTiny: [...shellTiny].slice(0, 30), rows }, null, 1));
  const yn = (v) => (v === null ? "못 잼" : v ? "o" : "x");
  for (const e of rows) console.log([e.key.padEnd(20), "글 " + ["7.3", "7.4"].map((x) => yn(e.auto[x])).join(""), "대비·초점 " + ["8.1", "8.2", "8.3", "8.4"].map((x) => yn(e.auto[x])).join(""), "360 " + ["9.1", "9.3", "9.4"].map((x) => yn(e.auto[x])).join(""), "낮은대비 " + e.lowContrast.light + "/" + e.lowContrast.dark + "(화면만 " + e.lowContrast.lightPageOnly + ")", "작은글 " + e.tiny.light + "(화면만 " + e.tiny.pageOnly + ")", "되풀이 " + e.repeatedSentences, "360 잘림" + e.w360.cutBad + " 겹침" + e.w360.overlaps + " 작은곳" + e.w360.smallTargets, "id " + e.lint.원값id + " 영어 " + (e.lint.영어코드 + e.lint.영어상태)].join(" · "));
  console.log("틀에서 오는 낮은 대비 글: " + [...shellLow].join(" | "));
}
