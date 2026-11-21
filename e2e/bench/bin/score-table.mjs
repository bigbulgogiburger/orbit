#!/usr/bin/env node
// 화면별 점수표 만들기 - node bin/score-table.mjs <결과 이름>
// 눈으로 본 판정(report-src/score-manual-<이름>.json)과 기계 확인(runs/score/<이름>.evidence.json)을 합쳐 화면마다 아홉 칸 0~4 점을 낸다.
// 규칙(frozen/screen-score-rubric.md): 칸마다 확인 4개의 "예" 수가 점수. 해당 없음(-)·못 봄(?)은 빼고, 남은 확인 수에 맞춰 4점 만점으로 고쳐 적는다(확인 2개 중 1개 예 = 2.0).
import { ROOT } from "./lib.mjs";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const name = process.argv[2];
if (!name) { console.error("사용법: score-table.mjs <결과 이름>"); process.exit(2); }
const manual = JSON.parse(readFileSync(`${ROOT}/report-src/score-manual-` + name + ".json", "utf8"));
const ev = JSON.parse(readFileSync(`${ROOT}/runs/score/` + (manual._evidence ?? name) + ".evidence.json", "utf8"));
const rowOf = Object.fromEntries(ev.rows.map((r) => [r.key, r]));
const DIMS = ["① 위계", "② 밀도", "③ 상태", "④ 빈·로딩", "⑤ 확인창", "⑥ 양식", "⑦ 글", "⑧ 대비·초점", "⑨ 360"];
const out = [];
for (const [page, p] of Object.entries(manual.pages)) {
  if (p.skip) { out.push({ page, skip: p.skip }); continue; }
  const keys = p.keys ?? [];
  // 기계 확인: 대표 화면이 여럿이면 모두 통과해야 예
  const auto = (id) => { const vs = keys.map((k) => rowOf[k]?.auto?.[id]).filter((v) => v !== undefined && v !== null); return vs.length === 0 ? null : vs.every(Boolean); };
  const ch = (s, i) => { const c = (s ?? "")[i]; return c === "1" ? true : c === "0" ? false : null; };
  const checks = {
    1: [0, 1, 2, 3].map((i) => ch(p.d1, i)), 2: [0, 1, 2, 3].map((i) => ch(p.d2, i)), 3: [0, 1, 2, 3].map((i) => ch(p.d3, i)),
    4: [0, 1, 2, 3].map((i) => ch(p.d4, i)), 5: [0, 1, 2, 3].map((i) => ch(p.d5, i)), 6: [0, 1, 2, 3].map((i) => ch(p.d6, i)),
    7: [ch(p.d7, 0), ch(p.d7, 1), auto("7.3"), auto("7.4")],
    8: [auto("8.1"), auto("8.2"), auto("8.3"), auto("8.4")],
    9: [auto("9.1"), ch(p.d9, 0), auto("9.3"), auto("9.4")],
  };
  const score = {}; const fails = [];
  for (const d of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    const vs = checks[d]; const known = vs.filter((v) => v !== null);
    score[d] = known.length === 0 ? null : Math.round((known.filter(Boolean).length / known.length) * 40) / 10;
    vs.forEach((v, i) => { if (v === false) fails.push(d + "." + (i + 1)); });
  }
  const nums = Object.values(score).filter((v) => v !== null);
  out.push({ page, keys, score, mean: Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100, fails, why: p.why ?? {} });
}
mkdirSync(`${ROOT}/runs/score`, { recursive: true });
writeFileSync(`${ROOT}/runs/score/` + name + ".table.json", JSON.stringify({ name, at: new Date().toISOString(), dims: DIMS, rows: out }, null, 1));
const f = (v) => (v === null ? " - " : v.toFixed(1));
console.log("화면".padEnd(18) + DIMS.map((d) => d.slice(0, 2)).join("   ") + "   평균");
for (const r of out) { if (r.skip) { console.log(r.page.padEnd(18) + "못 잼 - " + r.skip); continue; } console.log(r.page.padEnd(18) + [1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => f(r.score[d])).join("  ") + "   " + r.mean.toFixed(2)); }
const rated = out.filter((r) => !r.skip);
const colMean = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => { const v = rated.map((r) => r.score[d]).filter((x) => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; });
console.log("칸 평균".padEnd(16) + colMean.map(f).join("  ") + "   " + (rated.reduce((a, r) => a + r.mean, 0) / rated.length).toFixed(2));
