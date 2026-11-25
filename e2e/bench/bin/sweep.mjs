#!/usr/bin/env node
// 화면 전수 촬영 - node bin/sweep.mjs <홈> <회차 이름> [--only 글자] [--person 이름]
// 모든 화면(목록·상세·주요 대화상자)을 1280·768·360 × 라이트·다크로 찍고, 화면 글(.txt)과 자동 훑기 결과(.scan.json)를 남긴다.
// 결과: runs/<회차 이름>/sw/shots/<키>-<폭>-<테마>.png · <키>.txt · <키>.scan.json · ../sweep.json(요약)
// 감사용이라 주소로 직접 간다(여정 측정이 아니다). 상세 화면의 id 는 로그인한 세션의 읽기 API 로 찾는다.
import { loopback, BIN, ROOT, brokerLogin, getHome, safeName, workFile } from "./lib.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const [home, runName, ...rest] = process.argv.slice(2);
if (!home || !safeName(runName)) { console.error("사용법: sweep.mjs <홈> <회차 이름> [--only 글자] [--person 이름]"); process.exit(2); }
const opt = (n) => { const i = rest.indexOf(n); return i >= 0 ? rest[i + 1] : undefined; };
const only = opt("--only"); const person = opt("--person");
const RUN = `${ROOT}/runs/${runName}`;
const S = "sw";
const port = getHome(home).port;
const base = `${loopback(port)}/`;
mkdirSync(`${RUN}/${S}/shots`, { recursive: true });
const web = (...a) => {
  const r = spawnSync(process.execPath, [`${BIN}/web.mjs`, S, ...a], { encoding: "utf8", timeout: 240000, windowsHide: true, env: { ...process.env, BENCH_RUN: RUN }, maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};
const apiGet = (path) => { const r = web("api", "GET", path); if (!r.ok) return null; try { const j = JSON.parse(r.out); return j.status === 200 ? j.body : null; } catch { return null; } };
const meta = existsSync(`${ROOT}/homes-meta/${home}.json`) ? JSON.parse(readFileSync(`${ROOT}/homes-meta/${home}.json`, "utf8")) : {};

web("start", "1280", "800");
const lg = web("goto", brokerLogin(home, person));
if (!lg.ok) { console.error("로그인 실패: " + lg.err); process.exit(1); }

// ── 화면 목록 ──
const routes = [
  ["home", "#/"], ["approvals", "#/approvals"], ["projects", "#/projects"], ["work", "#/work"], ["work-board", "#/work?view=board"], ["goals", "#/goals"], ["sism", "#/sism"],
  ["trackers", "#/trackers"], ["observe", "#/observe"], ["org", "#/org"], ["runs", "#/runs"], ["heartbeat", "#/heartbeat"], ["brains", "#/brains"], ["memory", "#/memory"],
  ["skills", "#/skills"], ["settings", "#/settings"], ["budget", "#/budget"], ["exec", "#/exec"], ["channels", "#/channels"], ["notfound", "#/no-such-page"],
];
const arr = (v, ...keys) => { if (Array.isArray(v)) return v; for (const k of keys) if (Array.isArray(v?.[k])) return v[k]; return []; };
const projects = arr(apiGet("/api/projects"), "projects");
const works = arr(apiGet("/api/work"), "work", "items", "works");
const cards = arr(apiGet("/api/approvals"), "approvals", "cards", "items");
const agents = arr(apiGet("/api/agents"), "agents");
const sources = arr(apiGet("/api/observe/sources"), "sources");
const drafts = arr(apiGet("/api/skills/drafts"), "drafts");
const pick = (list, f) => list.find(f) ?? null;
const add = (key, hash) => { if (hash) routes.push([key, hash]); };
const pDev = pick(projects, (p) => (p.repos ?? []).length > 0);
const pOps = pick(projects, (p) => (p.repos ?? []).length === 0);
add("project-dev", pDev && `#/projects/${pDev.id}`);
add("project-ops", pOps && `#/projects/${pOps.id}`);
const st = (w) => w.status ?? w.state;
for (const [key, f] of [["work-review", (w) => st(w) === "in_review"], ["work-blocked", (w) => st(w) === "blocked"], ["work-todo", (w) => st(w) === "todo"], ["work-done", (w) => st(w) === "done"], ["work-incident", (w) => w.kind === "incident"]]) {
  const w = pick(works, f); add(key, w && `#/work/${w.id}`);
}
const cs = (c) => c.state ?? c.status;
for (const [key, f] of [["approval-open", (c) => cs(c) === "open" || cs(c) === "pending"], ["approval-received", (c) => cs(c) === "received" || cs(c) === "answered"], ["approval-applied", (c) => cs(c) === "applied"]]) {
  const c = pick(cards, f); add(key, c && `#/approvals/${c.id}`);
}
const lead = pick(agents, (a) => a.role === "lead"); const ops = pick(agents, (a) => a.role === "ops"); const builder = pick(agents, (a) => a.role === "builder");
add("agent-lead", lead && `#/agents/${lead.id}`); add("agent-builder", builder && `#/agents/${builder.id}`); add("agent-ops", ops && `#/agents/${ops.id}`);
if (sources[0]) add("observe-template", `#/observe?source=${sources[0].id}`);
if (drafts[0]) add("skill-draft", `#/skills/drafts/${drafts[0].id}`);
for (const [key, hash] of Object.entries(meta.sweepRoutes ?? {})) add(key, hash);

const onlyList = only ? only.split(",") : null; // 쉼표로 여러 개
const todo = routes.filter(([k]) => !onlyList || onlyList.some((o) => k.includes(o)));
const summary = { home, build: getHome(home).build, at: new Date().toISOString(), screens: [] };
const clearEvidence = (key) => {
  if (!safeName(key)) throw new Error("화면 키는 소문자·숫자·-를 쓰세요.");
  for (const ext of [".txt", ".scan.json"]) rmSync(workFile(`${RUN}/${S}/shots/${key}${ext}`), { force: true });
};
const shotOne = (key) => {
  const errs = web("errors");
  const sh = web("shots6", key);
  const tx = web("text");
  if (tx.ok) writeFileSync(`${RUN}/${S}/shots/${key}.txt`, tx.out);
  let combos = []; try { combos = JSON.parse(sh.out); } catch { /* 아래에서 빈 값 */ }
  let consoleErrors = []; try { consoleErrors = JSON.parse(errs.out); } catch { /* 없음 */ }
  summary.screens.push({ key, ok: sh.ok, consoleErrors: consoleErrors.slice(0, 10), combos: combos.map((c) => ({ k: c.path.replace(/^.*-(\d+-\w+)\.png$/, "$1"), overflowX: c.overflowX, tiny: c.tiny, truncated: c.truncated, offscreen: c.offscreen, lowContrast: c.lowContrast, overlaps: c.overlaps })) });
  console.log(`${sh.ok ? "ok " : "ERR"} ${key}`);
};
for (const [key, hash] of todo) {
  clearEvidence(key);
  web("errors");
  const g = web("goto", base + hash);
  if (!g.ok) { summary.screens.push({ key, ok: false, error: g.err.slice(0, 200) }); console.log("ERR " + key + " " + g.err.slice(0, 120)); continue; }
  web("sleep", "700");
  shotOne(key);
}
// ── 대화상자: 명령창(Ctrl+K)과 새로 만들기 ──
if (!onlyList || onlyList.some((o) => o === "dialogs" || o.startsWith("dlg"))) {
  const dialogs = [["dlg-new-work", "이슈"], ["dlg-new-repo", "저장소 붙이기"], ["dlg-new-project", "프로젝트"], ["dlg-new-agent", "에이전트"], ["dlg-new-goal", "목표"]];
  for (const key of ["dlg-command", "dlg-new-menu", "dlg-new-agent-form", ...dialogs.map(([key]) => key)]) clearEvidence(key);
  web("goto", base + "#/");
  web("press", "Control+k"); web("sleep", "500"); shotOne("dlg-command"); web("press", "Escape"); web("sleep", "600"); // 명령 창이 다 닫힌 뒤 누른다(2026-11-20 23:00 - 고친 빌드에서 덮개가 남아 메뉴 누름이 빗나감)
  const openNew = web("click", "새로 만들기");
  if (openNew.ok) { web("sleep", "400"); shotOne("dlg-new-menu"); web("press", "Escape"); }
  // 새로 만들기 메뉴의 항목마다 창을 열어 찍는다(사이드바의 같은 글 링크와 헷갈리지 않게 메뉴 항목만 고른다)
  const menuItem = (label) => {
    const r = web("eval", `(() => { const el = [...document.querySelectorAll('[role=menuitem]')].find((e) => e.innerText.trim() === ${JSON.stringify(label)}); if (!el) return ''; el.dataset.uatRef = 'mi' + Math.floor(performance.now()); return el.dataset.uatRef; })()`);
    return r.ok && r.out ? r.out.replace(/"/g, "") : "";
  };
  for (const [key, label] of dialogs) {
    web("goto", base + "#/"); web("sleep", "300");
    if (!web("click", "새로 만들기").ok) continue;
    web("sleep", "300");
    const ref = menuItem(label);
    if (!ref || !web("click", "@" + ref).ok) { console.log("ERR " + key + " (메뉴 항목 없음)"); web("press", "Escape"); continue; }
    web("sleep", "600");
    shotOne(key);
    if (key === "dlg-new-agent" && web("click", "양식으로 직접").ok) { web("sleep", "400"); shotOne("dlg-new-agent-form"); }
    web("press", "Escape"); web("sleep", "200");
  }
}
// 일부만 다시 찍은 때는 앞선 요약에 덮어 합친다
if (onlyList && existsSync(`${RUN}/sweep.json`)) {
  const prev = JSON.parse(readFileSync(`${RUN}/sweep.json`, "utf8"));
  const fresh = new Set(summary.screens.map((x) => x.key));
  summary.screens = [...prev.screens.filter((x) => !fresh.has(x.key)), ...summary.screens];
}
writeFileSync(`${RUN}/sweep.json`, JSON.stringify(summary, null, 1));
web("stop");
const bad = summary.screens.filter((s) => !s.ok).length;
console.log(`화면 ${summary.screens.length}개 · 실패 ${bad} → ${RUN}/sweep.json`);
