#!/usr/bin/env node
// 화면 글 점검 - node bin/lint-text.mjs <shots 폴더> [--json]
// sweep.mjs 가 뽑은 <화면>.txt 를 읽어, 글 규칙에 어긋나는 후보를 화면마다 센다(후보일 뿐 - 사람이 보고 확정).
import { readFileSync, readdirSync } from "node:fs";
const dir = (process.argv[2] ?? "").replace(/\\/g, "/");
const asJson = process.argv.includes("--json");
const files = readdirSync(dir).filter((f) => f.endsWith(".txt"));
const RULES = [
  ["긴 줄표", /—/g],
  ["기계 시각(ISO)", /\b\d{4}-\d\d-\d\dT\d\d[:]\d\d/g],
  ["원값 id", /\b(?:agt|prj|wrk|psn|bud|run|crd|apr|src|dep|tgt|skl|mem|chn|trk|cla|goal|cus|sla|req)-[a-z0-9]{6,}-[a-f0-9]{6,}\b/g],
  ["긴 해시", /\b[a-f0-9]{16,}\b/g],
  ["영어 코드(대문자_)", /\b[A-Z][A-Z0-9]{2,}(?:_[A-Z0-9]+)+\b/g],
  ["영어 상태 원값", /\b(?:succeeded|failed|running|skipped|held|queued|pending|backlog|in_review|in_progress|blocked|cancelled|unknown|stale|expired|received|applied|hardStop|softPct|autoPickup|autoStart|workspace-write|read-only|cli-login|vault-key)\b/g],
  ["옛 이름(두뇌·일감·관측·기억·창구·실행 장소)", /두뇌|일감|관측|(?<![가-힣])기억(?![가-힣]*력)|창구|실행 장소/g],
  ["억지 한글화 후보(가지·병합·올리기)", /(?<![가-힣])가지(?=[에를로의 ]|$)|병합|서버로 올리기|끌어오기/g],
  ["반말·문어체 끝", /(?:했다|한다|된다|됐다|없다|있다|이다|않는다|떴다|보낸다|만든다)(?:[.\s]|$)/g],
  ["괄호 속 영어 역할", /\((?:lead|builder|reviewer|qa|ops|owner|approver|viewer)\)/g],
  ["UTC 표기", /UTC/g],
];
const out = [];
for (const f of files) {
  const t = readFileSync(`${dir}/${f}`, "utf8");
  const row = { screen: f.replace(/\.txt$/, ""), chars: t.length, hits: {} };
  for (const [name, re] of RULES) {
    const m = t.match(re);
    if (m) row.hits[name] = { n: m.length, samples: [...new Set(m)].slice(0, 6) };
  }
  out.push(row);
}
if (asJson) { console.log(JSON.stringify(out, null, 1)); process.exit(0); }
const totals = {};
for (const r of out) for (const [k, v] of Object.entries(r.hits)) totals[k] = (totals[k] || 0) + v.n;
console.log("== 규칙별 합계(화면 " + out.length + "개)");
for (const [k, n] of Object.entries(totals).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${k}`);
console.log("\n== 화면별");
for (const r of out) {
  const parts = Object.entries(r.hits).map(([k, v]) => `${k} ${v.n} [${v.samples.slice(0, 3).join(" | ")}]`);
  if (parts.length) console.log(`- ${r.screen}: ${parts.join(" · ")}`);
}
