#!/usr/bin/env node
// 측정용 가짜 AI 리뷰 에이전트 — 실제 모델을 부르지 않는다. Orbit 의 리뷰 프로필(<ORBIT_HOME>/agents.json)에서 cli=node, argv=[이 파일] 로 쓴다.
// Orbit 이 빈 임시 폴더에 둔 prompt.md(고정 diff 포함)를 읽고, diff 안의 표식으로 정해진 지적을 claude-json 모양(사용량 포함)으로 낸다.
//   표식(추가된 줄 기준):  "Math.ceil"  → 필수 지적 1건(반올림 방향)
//                         "TODO"       → 권고 지적 1건
//                         "console.log"→ 권고 지적 1건
//   그 밖에는 지적 없음({"findings":[]}).
// agents.json 프로필에는 Node 실행 경로와 복사한 bin/fake-reviewer.mjs 경로를 넣는다.
import { readFileSync } from "node:fs";

let prompt = "";
try { prompt = readFileSync("prompt.md", "utf8"); } catch { prompt = ""; }
const added = prompt.split(/\r?\n/).filter((l) => l.startsWith("+") && !l.startsWith("+++")).join("\n");
const findings = [];
if (added.includes("Math.ceil")) findings.push({ required: true, text: "src/cart.js discount(): 비율 쿠폰을 Math.ceil 로 올림하면 고객에게 1원 더 깎아 줘요 - 기존 시험(내림)과 정책이 어긋나요" });
if (added.includes("TODO")) findings.push({ required: false, text: "TODO 주석이 남아 있어요 - 이슈로 옮기거나 지워 주세요" });
if (added.includes("console.log")) findings.push({ required: false, text: "디버그용 console.log 가 남아 있어요" });
const result = JSON.stringify({ findings });
const out = {
  type: "result",
  subtype: "success",
  is_error: false,
  result,
  usage: { input_tokens: 1800 + added.length, output_tokens: 60 + 40 * findings.length, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  total_cost_usd: 0.004,
};
process.stdout.write(JSON.stringify(out));
