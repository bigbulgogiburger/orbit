#!/usr/bin/env node
// 화면별 점수표 만들기 - node bin/score-table.mjs <결과 이름>
// 눈으로 본 판정(report-src/score-manual-<이름>.json)과 기계 확인(runs/score/<이름>.evidence.json)을 합쳐 화면마다 아홉 칸 0~4 점을 낸다.
// 규칙(frozen/screen-score-rubric.md): 칸마다 확인 4개의 "예" 수가 점수. 해당 없음(-)·못 봄(?)은 빼고, 남은 확인 수에 맞춰 4점 만점으로 고쳐 적는다(확인 2개 중 1개 예 = 2.0).
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const DIMS = ["① 위계", "② 밀도", "③ 상태", "④ 빈·로딩", "⑤ 확인창", "⑥ 양식", "⑦ 글", "⑧ 대비·초점", "⑨ 360"];
const DIM_NUMBERS = DIMS.map((_, i) => i + 1);
const mean = (numbers) => numbers.length ? numbers.reduce((sum, n) => sum + n, 0) / numbers.length : null;

export function scoreRows(pages, evidence = []) {
  const rowOf = Object.fromEntries(evidence.map((r) => [r.key, r]));
  const out = [];
  for (const [page, p] of Object.entries(pages)) {
    if (p.skip) { out.push({ page, skip: p.skip }); continue; }
    const keys = p.keys ?? [];
    const unmeasured = [];
    // 위반 하나면 아니오. 예는 대표 화면 모두에서 확인해야 한다.
    const auto = (id) => {
      const vs = keys.map((k) => rowOf[k]?.auto?.[id]);
      if (vs.includes(false)) return false;
      if (vs.length && vs.every((v) => v === true)) return true;
      unmeasured.push(id);
      return null;
    };
    const ch = (s, i) => { const c = (s ?? "")[i]; return c === "1" ? true : c === "0" ? false : null; };
    const checks = {
      1: [0, 1, 2, 3].map((i) => ch(p.d1, i)), 2: [0, 1, 2, 3].map((i) => ch(p.d2, i)), 3: [0, 1, 2, 3].map((i) => ch(p.d3, i)),
      4: [0, 1, 2, 3].map((i) => ch(p.d4, i)), 5: [0, 1, 2, 3].map((i) => ch(p.d5, i)), 6: [0, 1, 2, 3].map((i) => ch(p.d6, i)),
      7: [ch(p.d7, 0), ch(p.d7, 1), auto("7.3"), auto("7.4")],
      8: [auto("8.1"), auto("8.2"), auto("8.3"), auto("8.4")],
      9: [auto("9.1"), ch(p.d9, 0), auto("9.3"), auto("9.4")],
    };
    const score = {}; const fails = [];
    for (const d of DIM_NUMBERS) {
      const vs = checks[d]; const known = vs.filter((v) => v !== null);
      score[d] = known.length === 0 ? null : Math.round((known.filter(Boolean).length / known.length) * 40) / 10;
      vs.forEach((v, i) => { if (v === false) fails.push(d + "." + (i + 1)); });
    }
    const nums = Object.values(score).filter((v) => v !== null);
    const average = mean(nums);
    out.push({ page, keys, score, mean: average === null ? null : Math.round(average * 100) / 100, fails, unmeasured, why: p.why ?? {} });
  }
  return out;
}

export function formatScoreTable(out) {
  const lines = [];
  const f = (v) => (v === null ? " - " : v.toFixed(1));
  lines.push("화면".padEnd(18) + DIMS.map((d) => d.slice(0, 2)).join("   ") + "   평균");
  for (const r of out) {
    if (r.skip) { lines.push(r.page.padEnd(18) + "못 잼 - " + r.skip); continue; }
    const score = DIM_NUMBERS.map((d) => f(r.score[d])).join("  ");
    const unmeasured = r.unmeasured.length ? "   못 잼 " + r.unmeasured.join(", ") : "";
    lines.push(r.page.padEnd(18) + score + "   " + (r.mean?.toFixed(2) ?? " - ") + unmeasured);
  }
  const rated = out.filter((r) => !r.skip);
  const colMean = DIM_NUMBERS.map((d) => mean(rated.map((r) => r.score[d]).filter((v) => v !== null)));
  const totalMean = mean(rated.map((r) => r.mean).filter((v) => v !== null));
  lines.push("칸 평균".padEnd(16) + colMean.map(f).join("  ") + "   " + (totalMean?.toFixed(2) ?? "못 잼"));
  return lines.join("\n");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { ROOT } = await import("./lib.mjs");
  const name = process.argv[2];
  if (!name) { console.error("사용법: score-table.mjs <결과 이름>"); process.exit(2); }
  const manual = JSON.parse(readFileSync(`${ROOT}/report-src/score-manual-` + name + ".json", "utf8"));
  let evidence;
  try {
    const ev = JSON.parse(readFileSync(`${ROOT}/runs/score/` + (manual._evidence ?? name) + ".evidence.json", "utf8"));
    if (Array.isArray(ev?.rows)) evidence = ev.rows.filter((r) => typeof r?.key === "string");
  } catch { /* Automated checks will be marked unmeasured. */ }
  const out = scoreRows(manual.pages, evidence);
  mkdirSync(`${ROOT}/runs/score`, { recursive: true });
  writeFileSync(`${ROOT}/runs/score/` + name + ".table.json", JSON.stringify({ name, at: new Date().toISOString(), dims: DIMS, rows: out }, null, 1));
  console.log(formatScoreTable(out));
}
