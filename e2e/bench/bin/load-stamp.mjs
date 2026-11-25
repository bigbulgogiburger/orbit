#!/usr/bin/env node
// 측정 조건 기록 - node bin/load-stamp.mjs <회차 폴더> <라벨> [--wait-quiet <최대 초>]
// sysCpuPct = 시스템 전체 사용률(코어 시간 차이값 - 짧게 살다 죽는 프로세스·보호된 프로세스도 포함).
// top = 그 3초 남짓 동안 CPU 를 가장 많이 쓴 프로세스 이름 셋(Win32_Process 의 커널+사용자 시간 차이, 보호된 프로세스도 보인다).
// <회차 폴더>/load.jsonl 에 한 줄 덧붙인다. --wait-quiet 면 시스템 사용률이 35% 아래로 3번 이어질 때까지(최대 초) 기다린 뒤 적는다.
// 바뀐 내력: 11:51 전 줄은 Win32_Processor.LoadPercentage(부정확), 12:12 전 줄의 cpuPct 는 읽을 수 있는 프로세스만 더한 값(보호된 프로세스 빠짐).
import { spawnSync } from "node:child_process";
import { workFile } from "./lib.mjs";
import { appendFileSync, mkdirSync } from "node:fs";
import { cpus } from "node:os";

const [run, label = "", ...rest] = process.argv.slice(2);
if (!run) { console.error("사용법: load-stamp.mjs <회차 폴더> <라벨> [--wait-quiet <최대 초>]"); process.exit(2); }
const waitMax = rest.includes("--wait-quiet") ? Number(rest[rest.indexOf("--wait-quiet") + 1]) || 180 : 0;
const snap = () => cpus().reduce((a, c) => { const t = c.times; a.idle += t.idle; a.total += t.user + t.nice + t.sys + t.idle + t.irq; return a; }, { idle: 0, total: 0 });
const pct = (a, b) => (b.total > a.total ? Math.round((1 - (b.idle - a.idle) / (b.total - a.total)) * 1000) / 10 : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let waited = 0; let quiet = null;
if (waitMax > 0) {
  let streak = 0; const seen = [];
  const t0 = Date.now();
  while ((Date.now() - t0) / 1000 < waitMax && streak < 3) {
    const a = snap(); await sleep(3000); const v = pct(a, snap());
    seen.push(v); streak = v !== null && v < 35 ? streak + 1 : 0;
  }
  waited = Math.round((Date.now() - t0) / 1000); quiet = streak >= 3;
  console.error("조용해지길 기다림 " + waited + "초 · " + (quiet ? "조용함" : "끝내 시끄러움") + " · 표본 " + seen.slice(-8).join(" "));
}

const ps = [
  "$a = @{}; Get-CimInstance Win32_Process -OperationTimeoutSec 15 | ForEach-Object { $a[$_.ProcessId] = [double]$_.KernelModeTime + [double]$_.UserModeTime }",
  "Start-Sleep -Seconds 3",
  "$rows = Get-CimInstance Win32_Process -OperationTimeoutSec 15 | Where-Object { $a.ContainsKey($_.ProcessId) -and $_.Name -ne 'System Idle Process' } | ForEach-Object { [pscustomobject]@{ n = $_.Name; s = ([double]$_.KernelModeTime + [double]$_.UserModeTime - $a[$_.ProcessId]) / 1e7 } }",
  "$top = $rows | Group-Object n | ForEach-Object { [pscustomobject]@{ n = $_.Name; s = ($_.Group | Measure-Object s -Sum).Sum } } | Sort-Object s -Descending | Select-Object -First 4",
  "($top | ForEach-Object { $_.n + ':' + [math]::Round($_.s, 1) }) -join ','",
  "(Get-Process node -ErrorAction SilentlyContinue).Count",
  "(Get-Process msedge -ErrorAction SilentlyContinue).Count",
].join("; ");
const c0 = snap(); const t0 = Date.now();
const r = spawnSync("powershell", ["-NoProfile", "-Command", ps], { encoding: "utf8", windowsHide: true, timeout: 90000 });
const c1 = snap(); const sec = (Date.now() - t0) / 1000;
const lines = (r.stdout ?? "").split(String.fromCharCode(10)).map((x) => x.trim()).filter(Boolean);
const row = { at: new Date().toISOString(), label, sysCpuPct: pct(c0, c1), sampleSec: Math.round(sec * 10) / 10, topCpuSec: lines[0] ?? null, nodeProcs: Number(lines[1]), edgeProcs: Number(lines[2]), cores: cpus().length, ...(waitMax > 0 ? { waitedSec: waited, quiet } : {}) };
mkdirSync(workFile(run), { recursive: true });
appendFileSync(workFile(run + "/load.jsonl"), JSON.stringify(row) + "\n");
console.log(JSON.stringify(row));
