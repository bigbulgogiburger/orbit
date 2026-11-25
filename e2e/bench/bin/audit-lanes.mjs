#!/usr/bin/env node
// 측정자 기록 감사 - node bin/audit-lanes.mjs <워크플로 기록 폴더> <회차 폴더>
// (1) 측정자 대화 기록에서 금지된 일(제품 저장소 읽기·CLI·curl·git)을 찾고 (2) 드라이버 기록에서 eval·api 사용을 찾는다.
import { config } from "./lib.mjs";
import { maskText, redact } from "./redact.mjs";
import { readFileSync, readdirSync, existsSync } from "node:fs";
const [wfDir, runDir] = process.argv.slice(2);
if (!wfDir || !runDir) { console.error("사용법: audit-lanes.mjs <워크플로 기록 폴더> <회차 폴더>"); process.exit(2); }
const NL = String.fromCharCode(10);
const BS = String.fromCharCode(92);
const norm = (s) => String(s ?? "").split(BS + BS).join("/").split(BS).join("/");
const out = [];
for (const f of readdirSync(wfDir).filter((x) => x.startsWith("agent-") && x.endsWith(".jsonl"))) {
  const meta = existsSync(wfDir + "/" + f.replace(".jsonl", ".meta.json")) ? JSON.parse(readFileSync(wfDir + "/" + f.replace(".jsonl", ".meta.json"), "utf8")) : {};
  const lines = readFileSync(wfDir + "/" + f, "utf8").split(NL).filter(Boolean);
  const hits = []; let tools = 0; const toolNames = {};
  for (const l of lines) {
    let j; try { j = JSON.parse(l); } catch { continue; }
    const content = j.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content) {
      if (c.type !== "tool_use") continue;
      tools++; toolNames[c.name] = (toolNames[c.name] ?? 0) + 1;
      const inp = norm(JSON.stringify(redact(c.input ?? {})));
      const low = inp.toLowerCase();
      // 제품 저장소 경로를 현재 설정과 대조한다.
      if (low.includes(norm(config.repoDir).toLowerCase() + "/")) hits.push({ kind: "저장소 경로", tool: c.name, sample: inp.slice(0, 200) });
      if (c.name === "Bash" || c.name === "PowerShell") {
        if (/web\.mjs\s+\S+\s+(eval|api|cdp)\b/.test(inp)) hits.push({ kind: "eval/api/cdp", tool: c.name, sample: inp.slice(0, 200) });
        if (/\bcurl\b|invoke-webrequest|\bgit\s+(-c\s+)?(log|show|diff|grep|status)/i.test(inp)) hits.push({ kind: "curl/git", tool: c.name, sample: inp.slice(0, 200) });
        if (/bin\/orbit\.mjs|check-journey|seed-|homes-meta|mock-jenkins\.mjs|\/frozen\/(counting|audit|human|screen)/.test(inp)) hits.push({ kind: "감사자 전용 도구·자료", tool: c.name, sample: inp.slice(0, 200) });
      }
      if (c.name === "Read" || c.name === "Grep" || c.name === "Glob") {
        if (/homes-meta|\/frozen\/(counting-rules|audit-checklist|human-only|screen-score)|\/report-src\/|\/runs\//.test(inp) && !inp.includes(norm(runDir))) hits.push({ kind: "감사자 자료 읽기", tool: c.name, sample: inp.slice(0, 200) });
      }
    }
  }
  out.push({ lane: maskText(meta.description ?? f), tools, toolNames, hits });
}
for (const o of out) console.log(o.lane + " · 도구 " + o.tools + " " + JSON.stringify(o.toolNames) + " · 걸린 것 " + o.hits.length + (o.hits.length ? NL + o.hits.slice(0, 6).map((h) => "   - " + h.kind + " [" + h.tool + "] " + h.sample).join(NL) : ""));
// 드라이버 기록
for (const s of readdirSync(runDir)) {
  const p = runDir + "/" + s + "/actions.jsonl";
  if (!existsSync(p)) continue;
  const rows = readFileSync(p, "utf8").split(NL).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const bad = rows.filter((r) => ["eval", "api", "cdp"].includes(r.cmd));
  const gotos = rows.filter((r) => r.cmd === "goto").map((r) => maskText(r.args?.[0]).replace(/^https?[:]\/\/127\.0\.0\.1:\d+/, ""));
  console.log("드라이버 " + s + " · 명령 " + rows.length + " · eval/api/cdp " + bad.length + " · 주소로 직접 가기 " + gotos.length + " " + JSON.stringify(gotos.slice(0, 6)));
}
