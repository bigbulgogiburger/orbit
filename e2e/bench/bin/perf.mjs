#!/usr/bin/env node
// 성능 측정 — node bin/perf.mjs <홈> <라벨> [--reps 10] [--skip-start] [--only 구간,구간]
// 실제 데몬(측정 홈)과 헤드리스 Edge 로 잰다. 결과: runs/perf/<라벨>.json
// 구간: start(데몬 시작→응답) · load(첫 화면: 캐시 없음/있음) · nav(화면 전환·화면별 API) · api(주소별 응답 p50·p95) · sse(다시 읽기 요청 수) · idle(홈 유휴) · bundle(번들 크기)
// 주의: 헤드리스 Edge(그래픽 가속 없음)라 유휴 CPU·그리기 시간은 실제 창의 대용값이다. 측정 중에는 다른 레인·게이트를 돌리지 않는다.
import { loopback, BIN, DRIVER_PORT, ROOT, brokerLogin, BUILDS, getHome, homeDir } from "./lib.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const [home, label, ...rest] = process.argv.slice(2);
if (!home || !label) { console.error("사용법: perf.mjs <홈> <라벨> [--reps 10] [--skip-start] [--only a,b]"); process.exit(2); }
const opt = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };
const REPS = Number(opt("--reps")) || 10;
const only = opt("--only") ? opt("--only").split(",") : null;
const want = (k) => !only || only.includes(k);
const h = getHome(home);
const port = h.port;
const origin = loopback(port);
const DRIVER = `${loopback(DRIVER_PORT)}/`;
const S = `perf-${home}`;
const RUN = `${ROOT}/runs/perf`;
mkdirSync(RUN, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const drv = async (cmd, ...args) => {
  const r = await fetch(DRIVER, { method: "POST", body: JSON.stringify({ session: S, cmd, args, run: `${RUN}/_log` }) });
  const j = await r.json();
  if (!j.ok) throw new Error(`${cmd}: ${j.error}`);
  return j.result;
};
const ev = (js) => drv("eval", js);
const daemon = (...a) => spawnSync(process.execPath, [`${BIN}/daemon.mjs`, home, ...a], { encoding: "utf8", timeout: 180000, windowsHide: true });
const q = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]; };
const stat = (xs) => ({ n: xs.length, p50: r1(q(xs, 0.5)), p95: r1(q(xs, 0.95)), min: r1(Math.min(...xs)), max: r1(Math.max(...xs)) });
const r1 = (v) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const out = { home, label, build: h.build, dev: h.dev, at: new Date().toISOString(), reps: REPS, note: "헤드리스 Edge · 같은 PC · ORBIT_TICK_SEC=30" };
const save = () => writeFileSync(`${RUN}/${label}.json`, JSON.stringify(out, null, 1));

// ── start: 데몬 시작 → 첫 응답 ──
if (want("start") && !rest.includes("--skip-start")) {
  const ready = []; const cmdMs = [];
  for (let i = 0; i < 5; i++) {
    daemon("down"); await sleep(800);
    const t0 = Date.now();
    daemon("up");
    cmdMs.push(Date.now() - t0);
    let ok = false;
    for (let k = 0; k < 200 && !ok; k++) { try { const r = await fetch(origin + "/api/session", { signal: AbortSignal.timeout(1000) }); ok = r.status > 0; } catch { await sleep(50); } }
    ready.push(Date.now() - t0);
  }
  out.start = { upCommandMs: stat(cmdMs), readyMs: stat(ready), raw: { cmdMs, ready } };
  save();
} else { daemon("up"); await sleep(1500); }

await drv("start", "1280", "800");
await drv("goto", brokerLogin(home));
await sleep(1500);

// ── load: 첫 화면(홈) 다시 읽기 — 캐시 없음 / 있음 ──
const loadOnce = async () => {
  await drv("reload");
  await sleep(600);
  return ev(`(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const paints = Object.fromEntries(performance.getEntriesByType('paint').map((p) => [p.name, p.startTime]));
    const res = performance.getEntriesByType('resource');
    const kind = (n) => /\\.js(\\?|$)/.test(n) ? 'js' : /\\.css(\\?|$)/.test(n) ? 'css' : /\\/api\\//.test(n) ? 'api' : /\\.(woff2?|ttf)/.test(n) ? 'font' : /\\.(png|svg|jpg|webp|ico)/.test(n) ? 'img' : 'other';
    const by = {};
    for (const r of res) { const k = kind(r.name); by[k] = by[k] || { n: 0, transfer: 0, decoded: 0 }; by[k].n++; by[k].transfer += r.transferSize || 0; by[k].decoded += r.decodedBodySize || 0; }
    return { dcl: nav.domContentLoadedEventEnd, load: nav.loadEventEnd, fcp: paints['first-contentful-paint'] ?? null, settled: window.__uat ? __uat.quiet().lastMut : null,
      requests: res.length + 1, transfer: res.reduce((a, r) => a + (r.transferSize || 0), nav.transferSize || 0), decoded: res.reduce((a, r) => a + (r.decodedBodySize || 0), nav.decodedBodySize || 0), by,
      apiCount: res.filter((r) => r.name.includes('/api/')).length };
  })()`);
};
if (want("load")) {
  const run = async (cacheDisabled) => {
    await drv("cdp", "Network.setCacheDisabled", JSON.stringify({ cacheDisabled }));
    const rows = [];
    for (let i = 0; i < REPS; i++) rows.push(await loadOnce());
    return { dcl: stat(rows.map((r) => r.dcl)), load: stat(rows.map((r) => r.load)), fcp: stat(rows.map((r) => r.fcp).filter((v) => v !== null)), settled: stat(rows.map((r) => r.settled).filter((v) => v !== null)), requests: rows[0].requests, transferBytes: rows[0].transfer, decodedBytes: rows[0].decoded, byKind: rows[0].by, apiCount: stat(rows.map((r) => r.apiCount)) };
  };
  out.load = { cold: await run(true), warm: await run(false) };
  save();
}

// ── nav: 화면 전환(해시 길) — 전환 → 가라앉기까지, 그 사이 API 요청 ──
const ROUTES = ["#/", "#/approvals", "#/projects", "#/work", "#/goals", "#/sism", "#/trackers", "#/observe", "#/org", "#/runs", "#/heartbeat", "#/brains", "#/memory", "#/skills", "#/settings", "#/budget", "#/exec", "#/channels"];
const apiSeen = new Map();
const goRoute = async (hash) => ev(`(async () => {
  performance.clearResourceTimings();
  const t0 = performance.now();
  location.hash = ${JSON.stringify(hash)};
  let last = t0, quietSince = t0;
  // 가라앉기: 진행 중 요청 0 + 300ms 동안 DOM 변화 없음(최대 8초)
  while (performance.now() - t0 < 8000) {
    await new Promise((r) => setTimeout(r, 50));
    const s = __uat.quiet();
    if (s.inflight === 0 && s.since >= 300) break;
  }
  const lastMut = __uat.quiet().lastMut;
  const res = performance.getEntriesByType('resource').filter((r) => r.name.includes('/api/'));
  return { settleMs: Math.max(0, lastMut - t0), api: res.map((r) => ({ url: r.name.replace(location.origin, ''), ms: r.duration, bytes: r.transferSize || 0 })) };
})()`);
if (want("nav") || want("api")) {
  await drv("cdp", "Network.setCacheDisabled", JSON.stringify({ cacheDisabled: false }));
  const nav = {};
  for (const hash of ROUTES) {
    const rows = [];
    for (let i = 0; i < Math.max(3, Math.ceil(REPS / 2)); i++) {
      await goRoute(hash === "#/" ? "#/settings" : "#/");   // 다른 화면에 갔다가
      await sleep(150);
      const r = await goRoute(hash);
      rows.push(r);
      for (const a of r.api) { const key = a.url.replace(/[?&]_=\d+/, ""); if (!apiSeen.has(key)) apiSeen.set(key, []); }
    }
    nav[hash] = { settleMs: stat(rows.map((r) => r.settleMs)), apiCount: stat(rows.map((r) => r.api.length)), apiBytes: stat(rows.map((r) => r.api.reduce((a, x) => a + x.bytes, 0))), slowestApiMs: stat(rows.map((r) => Math.max(0, ...r.api.map((x) => x.ms)))), urls: [...new Set(rows.flatMap((r) => r.api.map((x) => x.url)))] };
  }
  out.nav = nav;
  save();
}

// ── api: 주소별 응답 시간(같은 세션에서 차례로 REPS*2 번) ──
if (want("api")) {
  const api = {};
  for (const url of [...apiSeen.keys()].filter((u) => !u.includes("/api/events"))) {
    // 한 번에 한 요청씩 잰다(느린 주소가 CDP 시간 제한에 걸리지 않게). 첫 요청이 2초를 넘으면 반복을 줄인다.
    const one = () => ev(`(async () => { const t = performance.now(); const r = await fetch(${JSON.stringify(url)}, { cache: 'no-store' }); await r.arrayBuffer(); return performance.now() - t; })()`);
    // 한 표본이 CDP 제한(30초)에 걸리면 도구를 죽이지 않고 그 표본만 버린다(버린 수를 timeouts 로 남긴다). 첫 표본부터 걸리면 그 주소는 못 잼.
    const safe = async () => { try { return await one(); } catch (e) { if (!String(e.message).includes("시간 초과")) throw e; return null; } };
    let timeouts = 0;
    const first = await safe();
    if (first === null) { api[url] = { n: 0, timeouts: 1, unmeasured: true }; continue; }
    const times = [first];
    const more = times[0] > 2000 ? Math.max(4, Math.ceil(REPS / 2)) - 1 : REPS * 2 - 1;
    for (let k = 0; k < more; k++) { const t = await safe(); if (t === null) timeouts++; else times.push(t); }
    const size = await ev(`(async () => { const r = await fetch(${JSON.stringify(url)}, { cache: 'no-store' }); return (await r.arrayBuffer()).byteLength; })()`);
    api[url] = { ...stat(times), bytes: size, timeouts };
  }
  out.api = api;
  const all = Object.values(api).filter((a) => !a.unmeasured);
  out.apiSummary = { endpoints: all.length, p50OfP50: r1(q(all.map((a) => a.p50), 0.5)), maxP95: r1(Math.max(...all.map((a) => a.p95))), slowest: Object.entries(api).sort((a, b) => b[1].p95 - a[1].p95).slice(0, 8).map(([u, a]) => `${u} p50 ${a.p50} p95 ${a.p95} ${a.bytes}B`) };
  save();
}

// ── sse: 바깥에서 변화 하나를 일으켰을 때 화면이 다시 읽는 요청 수 ──
if (want("sse")) {
  const projects = JSON.parse(spawnSync(process.execPath, [`${BIN}/orbit.mjs`, home, "project", "list", "--json"], { encoding: "utf8", windowsHide: true }).stdout.replace(/^[^{]*/, "")).projects;
  const pid = projects[0]?.id;
  const sse = {};
  for (const hash of ["#/", "#/work", "#/approvals", "#/projects"]) {
    const counts = []; const urls = new Set();
    for (let i = 0; i < 3; i++) {
      await goRoute(hash); await sleep(1200);
      await ev("performance.clearResourceTimings()");
      spawnSync(process.execPath, [`${BIN}/orbit.mjs`, home, "work", "add", `perf probe ${label} ${hash} ${i}`, "--project", pid, "--priority", "P4"], { encoding: "utf8", windowsHide: true });
      await sleep(3500);
      const got = await ev("performance.getEntriesByType('resource').filter((r) => r.name.includes('/api/') && !r.name.includes('/api/events')).map((r) => r.name.replace(location.origin, ''))");
      counts.push(got.length); for (const u of got) urls.add(u);
    }
    sse[hash] = { requestsAfterOneEvent: stat(counts), urls: [...urls] };
  }
  out.sse = sse;
  save();
}

// ── idle: 홈을 띄워 두고 30초 — 렌더러 일 시간·요청 수·데몬 CPU ──
if (want("idle")) {
  await goRoute("#/"); await sleep(2000);
  await drv("cdp", "Performance.enable");
  const m = async () => Object.fromEntries((await drv("cdp", "Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
  const dpid = (() => { try { return JSON.parse(readFileSync(homeDir(home) + "/daemon.json", "utf8")).pid; } catch { return null; } })();
  const cpu = () => { if (!dpid) return null; try { return Number(execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Process -Id ${dpid}).TotalProcessorTime.TotalMilliseconds`], { encoding: "utf8" }).trim()); } catch { return null; } };
  await ev("performance.clearResourceTimings()");
  const a = await m(); const c0 = cpu(); const t0 = Date.now();
  await sleep(30000);
  const b = await m(); const c1 = cpu(); const sec = (Date.now() - t0) / 1000;
  const reqs = await ev("performance.getEntriesByType('resource').filter((r) => r.name.includes('/api/')).length");
  out.idle = { seconds: r1(sec), rendererTaskMsPerSec: r1(((b.TaskDuration - a.TaskDuration) * 1000) / sec), scriptMsPerSec: r1(((b.ScriptDuration - a.ScriptDuration) * 1000) / sec), layoutMsPerSec: r1(((b.LayoutDuration - a.LayoutDuration) * 1000) / sec), styleMsPerSec: r1(((b.RecalcStyleDuration - a.RecalcStyleDuration) * 1000) / sec), apiRequests: reqs, daemonCpuMsPerSec: c0 !== null && c1 !== null ? r1((c1 - c0) / sec) : null, jsHeapMB: r1(b.JSHeapUsedSize / 1048576), domNodes: b.Nodes };
  save();
}

// ── bundle: 내주는 화면 파일 크기 ──
if (want("bundle")) {
  const webDir = BUILDS[h.build].replace(/bin\/orbit\.mjs$/, "web");
  const files = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = d + "/" + f; const st = statSync(p); if (st.isDirectory()) walk(p); else files.push({ p: p.slice(webDir.length + 1), bytes: st.size, gz: /\.(js|css|html|svg|json)$/.test(f) ? gzipSync(readFileSync(p)).length : st.size }); } };
  if (existsSync(webDir)) walk(webDir);
  const sum = (f) => files.filter(f).reduce((a, x) => a + x.bytes, 0);
  out.bundle = { files: files.length, totalBytes: sum(() => true), jsBytes: sum((x) => x.p.endsWith(".js")), cssBytes: sum((x) => x.p.endsWith(".css")), jsGz: files.filter((x) => x.p.endsWith(".js")).reduce((a, x) => a + x.gz, 0), cssGz: files.filter((x) => x.p.endsWith(".css")).reduce((a, x) => a + x.gz, 0), largest: files.sort((a, b) => b.bytes - a.bytes).slice(0, 8).map((x) => `${x.p} ${x.bytes} (gz ${x.gz})`) };
  save();
}
await drv("stop");
save();
console.log(`성능 측정 끝 → ${RUN}/${label}.json`);
