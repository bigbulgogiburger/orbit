#!/usr/bin/env node
// 여정 계수 — node bin/metrics.mjs <회차 폴더>/<세션> [--json]
// actions.jsonl(드라이버가 자동으로 적은 원본)에서 여정마다 누른 횟수·입력·화면 이동·헛누름·걸린 시간(참고)을 센다.
// 계수 규칙의 원문은 frozen/counting-rules.md — 이 파일은 그 규칙을 그대로 옮긴 것이다.
import { existsSync, readFileSync } from "node:fs";

const dir = (process.argv[2] ?? "").replace(/\\/g, "/");
const asJson = process.argv.includes("--json");
if (!dir || !existsSync(dir + "/actions.jsonl")) { console.error("사용법: metrics.mjs <회차 폴더>/<세션> [--json]"); process.exit(2); }
const rows = readFileSync(dir + "/actions.jsonl", "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));

const PRESS = new Set(["click", "press", "select", "back", "reload"]);
const KLM = { press: 2.65, fieldBase: 1.75, charAscii: 0.28, charWide: 0.6 };
const journeys = [];
let cur = null;
let modelOpen = null;
const forbidden = [];
for (let k = 0; k < rows.length; k++) {
  const r = rows[k];
  if (r.cmd === "eval" || r.cmd === "api" || r.cmd === "cdp") forbidden.push({ i: r.i, cmd: r.cmd, at: r.at });
  if (r.cmd === "mark") {
    const [kind, ...rest] = r.args ?? [];
    const text = rest.join(" ");
    if (kind === "begin") { cur = { id: rest[0] ?? "?", beginAt: r.at, endAt: null, result: null, presses: 0, pressList: [], disabledPresses: 0, noEffect: 0, toolNoise: 0, fills: 0, chars: 0, navs: 0, gotos: 0, settleMs: 0, slowest: [], modelWaitMs: 0, steps: [], stuck: [], waste: [], notes: [], klmSec: 0 }; journeys.push(cur); continue; }
    if (!cur) continue;
    if (kind === "end") { cur.endAt = r.at; cur.result = rest.slice(1).join(" ") || null; cur = null; modelOpen = null; continue; }
    if (kind === "step") cur.steps.push({ at: r.at, name: text });
    else if (kind === "stuck") cur.stuck.push({ at: r.at, i: r.i, text });
    else if (kind === "waste") { cur.waste.push({ at: r.at, i: r.i, text }); }
    else if (kind === "tool") {
      // 바로 앞 누름을 도구 탓(측정 도구의 헛디딤)으로 돌린다 — 누른 횟수에서 뺀다
      const last = cur.pressList[cur.pressList.length - 1];
      if (last && !last.tool) { last.tool = true; cur.presses -= last.weight ?? 1; cur.toolNoise++; cur.klmSec -= KLM.press * (last.weight ?? 1); if (last.nav) cur.navs--; }
    } else if (kind === "model-start") modelOpen = Date.parse(r.at);
    else if (kind === "model-end") { if (modelOpen) cur.modelWaitMs += Date.parse(r.at) - modelOpen; modelOpen = null; }
    else if (kind === "note") cur.notes.push(text);
    continue;
  }
  if (!cur || r.kind !== "act") continue;
  if (r.cmd === "goto") { cur.gotos++; if (r.nav) cur.navs++; continue; }
  if (r.cmd === "hover") continue;
  if (r.cmd === "fill" || r.cmd === "type") {
    if (!r.ok) continue;
    cur.fills++; cur.chars += r.chars ?? 0;
    const txt = String((r.cmd === "fill" ? r.args?.[1] : r.args?.[0]) ?? "");
    const wide = r.wideChars ?? [...txt].filter((ch) => ch.charCodeAt(0) > 0x2e7f).length;
    const n = r.chars ?? [...txt].length;
    cur.klmSec += KLM.fieldBase + (n - wide) * KLM.charAscii + wide * KLM.charWide;
    continue;
  }
  if (!PRESS.has(r.cmd)) continue;
  // 누름: 성공한 것 + 꺼진 단추를 누른 것(사람도 눌러 본다). 대상을 못 찾은 실패는 도구 탓이라 세지 않는다.
  const disabled = r.disabled === true;
  if (!r.ok && !disabled) { cur.toolNoise++; continue; }
  const item = { i: r.i, cmd: r.cmd, label: r.label ?? r.args?.[0] ?? "", nav: r.nav === true, disabled, none: r.effect?.none === true, settleMs: r.settleMs ?? null };
  // 고르는 칸(select)은 사람 손으로는 열기 + 고르기 두 번이다
  const weight = r.cmd === "select" ? 2 : 1;
  item.weight = weight;
  cur.presses += weight; cur.pressList.push(item); cur.klmSec += KLM.press * weight;
  if (disabled) cur.disabledPresses++;
  if (item.none) cur.noEffect++;
  if (item.nav) cur.navs++;
  if (modelOpen === null && typeof r.settleMs === "number") { cur.settleMs += r.settleMs; cur.slowest.push({ label: item.label, ms: r.settleMs }); }
}
for (const j of journeys) {
  j.slowest = j.slowest.sort((a, b) => b.ms - a.ms).slice(0, 5);
  j.wallSec = j.endAt ? Math.round((Date.parse(j.endAt) - Date.parse(j.beginAt)) / 1000) : null;
  j.timeSec = Math.round(j.klmSec + j.settleMs / 1000);
  j.klmSec = Math.round(j.klmSec);
}
if (asJson) { console.log(JSON.stringify({ dir, journeys, forbidden }, null, 1)); process.exit(0); }
for (const j of journeys) {
  console.log(`\n== ${j.id} · ${j.result ?? "(끝 표시 없음)"}`);
  console.log(`  누른 횟수 ${j.presses} (꺼진 단추 ${j.disabledPresses} · 변화 없는 누름 ${j.noEffect} · 도구 탓으로 뺀 것 ${j.toolNoise}) · 입력 ${j.fills}칸 ${j.chars}자 · 화면 이동 ${j.navs}${j.gotos ? ` · 주소로 직접 감 ${j.gotos}` : ""}`);
  console.log(`  걸린 시간(참고) ${j.timeSec}초 = 손 ${j.klmSec}초 + 화면 응답 ${(j.settleMs / 1000).toFixed(1)}초 · 모델·검사 대기 ${(j.modelWaitMs / 1000).toFixed(0)}초(제외) · 실제 벽시계 ${j.wallSec ?? "?"}초`);
  console.log(`  걸린 지점 ${j.stuck.length} · 헛누름 표시 ${j.waste.length} · 단계 ${j.steps.length}`);
  for (const s of j.stuck) console.log(`    [걸림] #${s.i} ${s.text}`);
  for (const s of j.waste) console.log(`    [헛누름] #${s.i} ${s.text}`);
  console.log(`  가장 느린 응답: ${j.slowest.map((x) => `${x.label.slice(0, 18)} ${x.ms}ms`).join(" · ")}`);
}
if (forbidden.length) console.log(`\n!! 금지 명령(eval·api) ${forbidden.length}건: ${forbidden.map((x) => `#${x.i} ${x.cmd}`).join(", ")}`);
