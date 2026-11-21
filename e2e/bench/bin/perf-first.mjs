#!/usr/bin/env node
// 첫 화면(홈)이 다 채워질 때까지 걸리는 시간 — node bin/perf-first.mjs <홈> <라벨> [--reps 5]
// 새 문서가 열릴 때마다 심는 작은 스크립트로 진행 중인 요청 수와 마지막 화면 변화를 직접 센다(느린 요청이 끝날 때까지 기다린다).
// fullMs = 새로 고침 시작 → 처음 요청들이 모두 끝나고 화면이 마지막으로 바뀐 때. 결과: runs/perf/<라벨>.first.json
import { loopback, DRIVER_PORT, ROOT, brokerLogin } from "./lib.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
const [home, label, ...rest] = process.argv.slice(2);
if (!home || !label) { console.error("사용법: perf-first.mjs <홈> <라벨> [--reps 5]"); process.exit(2); }
const REPS = rest.includes("--reps") ? Number(rest[rest.indexOf("--reps") + 1]) : 5;
const RUN = `${ROOT}/runs/perf`;
mkdirSync(RUN, { recursive: true });
const S = "pfirst-" + home;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const drv = async (cmd, ...args) => {
  const r = await fetch(loopback(DRIVER_PORT) + "/", { method: "POST", body: JSON.stringify({ session: S, cmd, args, run: RUN + "/_log" }) });
  const j = await r.json();
  if (!j.ok) throw new Error(cmd + ": " + j.error);
  return j.result;
};
const SRC = "(() => { const st = window.__pf = { inflight: 0, done: 0, lastEnd: 0, lastMut: 0, api: [] }; const of = window.fetch; window.fetch = function (input) { const url = typeof input === 'string' ? input : (input && input.url) || ''; const t = performance.now(); st.inflight++; let fin = () => { fin = () => {}; st.inflight--; st.done++; st.lastEnd = performance.now(); st.api.push([url.split('?')[0], Math.round(performance.now() - t)]); }; return of.apply(this, arguments).then((r) => { r.clone().arrayBuffer().then(() => fin(), () => fin()); return r; }, (e) => { fin(); throw e; }); }; new MutationObserver(() => { st.lastMut = performance.now(); }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true }); })()";
const q = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]; };
const stat = (xs) => ({ n: xs.length, p50: Math.round(q(xs, 0.5)), p95: Math.round(q(xs, 0.95)), min: Math.round(Math.min(...xs)), max: Math.round(Math.max(...xs)) });

await drv("start", "1280", "800");
await drv("goto", brokerLogin(home));
await sleep(8000); // 로그인 직후의 읽기가 끝나게 둔다
await drv("cdp", "Page.addScriptToEvaluateOnNewDocument", JSON.stringify({ source: SRC }));
const rows = [];
for (let i = 0; i < REPS; i++) {
  await drv("cdp", "Page.reload", JSON.stringify({ ignoreCache: false }));
  await sleep(700);
  let got = null;
  for (let k = 0; k < 450 && got === null; k++) {
    await sleep(100);
    let v = null;
    try { v = await drv("eval", "(() => { const s = window.__pf; if (!s) return null; const now = performance.now(); const last = Math.max(s.lastEnd, s.lastMut); return { ready: s.done > 0 && s.inflight === 0 && now - last > 800, now, last, lastEnd: s.lastEnd, lastMut: s.lastMut, done: s.done, api: s.api }; })()"); } catch { /* 새 문서로 넘어가는 중 */ }
    if (v && v.ready) got = v;
  }
  if (got === null) { rows.push({ timeout: true }); console.log("회 " + (i + 1) + ": 45초 안에 가라앉지 않음"); continue; }
  const slow = [...got.api].sort((a, b) => b[1] - a[1]).slice(0, 3);
  rows.push({ fullMs: Math.round(got.last), lastApiEndMs: Math.round(got.lastEnd), apiCount: got.done, slowest: slow });
  console.log("회 " + (i + 1) + ": 다 채워짐 " + Math.round(got.last) + "ms · 마지막 응답 " + Math.round(got.lastEnd) + "ms · 요청 " + got.done + "개 · 가장 느린 " + slow.map((x) => x[0] + " " + x[1] + "ms").join(", "));
  await sleep(1500);
}
await drv("stop");
const ok = rows.filter((r) => !r.timeout);
const out = { home, label, at: new Date().toISOString(), reps: REPS, fullMs: ok.length ? stat(ok.map((r) => r.fullMs)) : null, lastApiEndMs: ok.length ? stat(ok.map((r) => r.lastApiEndMs)) : null, timeouts: rows.length - ok.length, rows };
writeFileSync(RUN + "/" + label + ".first.json", JSON.stringify(out, null, 1));
console.log("첫 화면 완성: " + JSON.stringify(out.fullMs) + " → " + RUN + "/" + label + ".first.json");
