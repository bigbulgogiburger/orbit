#!/usr/bin/env node
// 회차 지휘 - node bin/round.mjs <회차> <명령> <묶음> [--build base|after]
//   묶음: A = J1×3 · B = J4×3 · C = J5×3 · D = J6×3(개발 모드 홈) · E = J2·J3(실제 모델, 1명씩) · F = J7×3(배포 실패 뒤 다시 배포) · D1·D2·D3 = J6 한 명씩(계수 규칙: 찬 홈은 차례로) · E2·E3 = J2·J3 따로
//   seed    그 묶음의 홈을 등록(없으면)하고 여정 시작 상태를 심고 대본을 놓는다. 끝에 측정자 목록(JSON)을 찍는다
//   lanes   측정자 목록(JSON)만 다시 찍는다(워크플로 args 로 넘긴다)
//   collect 묶음의 기록을 모은다: metrics · 바깥 확인 · verdict.json 검사 → runs/<회차>/collect-<묶음>.json
//   down    묶음의 데몬·모의 Jenkins 를 내린다
// 회차 이름 예: b1(기준선) · r1(재측정). 홈 이름 = <회차>-<세션>(예: b1-j1a). 세션 = j1a·j1b·j1c …
import { BIN, BUILDS, ROOT, getHome, readReg, safeName, workFile } from "./lib.mjs";
import { assertHomeBuild, homesToRegister } from "./round-build.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const NL = String.fromCharCode(10);
const [round, cmd, group, ...rest] = process.argv.slice(2);
const GROUPS = { A: [["J1", "j1a"], ["J1", "j1b"], ["J1", "j1c"]], B: [["J4", "j4a"], ["J4", "j4b"], ["J4", "j4c"]], C: [["J5", "j5a"], ["J5", "j5b"], ["J5", "j5c"]], D: [["J6", "j6a"], ["J6", "j6b"], ["J6", "j6c"]], E: [["J2", "j2a"], ["J3", "j3a"]], F: [["J7", "j7a"], ["J7", "j7b"], ["J7", "j7c"]], D1: [["J6", "j6a"]], D2: [["J6", "j6b"]], D3: [["J6", "j6c"]], E2: [["J2", "j2a"]], E3: [["J3", "j3a"]] };
if (!safeName(round) || !cmd || !Object.hasOwn(GROUPS, group)) { console.error("사용법: round.mjs <회차> <seed|lanes|collect|down> <A|B|C|D1|D2|D3|E2|E3|F> [--build base|after]"); process.exit(2); }
const build = rest.includes("--build") ? rest[rest.indexOf("--build") + 1] : "base";
const node = (script, args, timeout = 900000) => {
  const r = spawnSync(process.execPath, [BIN + "/" + script, ...args], { encoding: "utf8", timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, MSYS_NO_PATHCONV: "1" } });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};
const runDir = workFile(ROOT + "/runs/" + round);
const lanes = GROUPS[group].map(([journey, session]) => ({ journey, session, home: round + "-" + session, runDir }));
const last = (s) => s.split(NL).filter(Boolean).pop() ?? "";

if (cmd === "seed") {
  if (!Object.hasOwn(BUILDS, build)) { console.error("모르는 빌드입니다. --build 값을 확인하세요."); process.exit(2); }
  const unregistered = new Set(homesToRegister(lanes, readReg(), build));
  for (const l of lanes) {
    if (unregistered.has(l)) { const a = [l.home, "init", "--build", build]; if (l.journey === "J6") a.push("--dev"); const r = node("daemon.mjs", a); if (!r.ok) throw new Error(r.err || r.out); console.log(last(r.out)); }
    const s = node("seed-journey.mjs", [l.journey, l.home, "--build", build]);
    if (!s.ok) { console.error("시드 실패 " + l.home + ": " + (s.err || s.out).slice(-500)); process.exit(1); }
    const seeded = JSON.parse(last(s.out));
    if (seeded.home !== l.home || seeded.ok !== true || seeded.build !== build) throw new Error(`${l.home} 홈의 시드 빌드를 확인하지 못했습니다.`);
    const p = node("prepare-run.mjs", [round, l.session, l.journey, l.home]);
    if (!p.ok) { console.error("대본 준비 실패 " + l.home + ": " + (p.err || p.out).slice(-300)); process.exit(1); }
    assertHomeBuild(l.home, getHome(l.home), build);
    console.log("준비됨 " + l.home + " (" + l.journey + ", " + build + ")");
  }
  node("load-stamp.mjs", [ROOT + "/runs/" + round, "seeded-" + group]);
  console.log(JSON.stringify(lanes));
} else if (cmd === "lanes") {
  console.log(JSON.stringify(lanes));
} else if (cmd === "collect") {
  const rows = [];
  for (const l of lanes) {
    const dir = l.runDir + "/" + l.session;
    const row = { ...l };
    const m = node("metrics.mjs", [dir, "--json"]);
    try { row.metrics = JSON.parse(m.out); } catch { row.metricsError = (m.err || m.out).slice(0, 300); }
    const c = node("check-journey.mjs", [l.journey, l.home], 120000);
    try { row.check = JSON.parse(c.out); } catch { row.checkError = (c.err || c.out).slice(0, 300); }
    const vf = dir + "/verdict.json";
    if (!existsSync(vf)) row.verdictError = "verdict.json 없음";
    else { try { row.verdict = JSON.parse(readFileSync(vf, "utf8")); } catch (e) { row.verdictError = "JSON 아님: " + e.message.slice(0, 120); } }
    rows.push(row);
    const mm = row.metrics?.journeys?.[0] ?? row.metrics ?? {};
    console.log([l.session, l.journey, "측정자: " + (row.verdict?.result ?? row.verdictError), "바깥 확인: " + (row.check ? (row.check.pass ? "통과" : "실패") : "오류"), "걸린 지점(측정자) " + (row.verdict?.stuck?.length ?? "?")].join(" · "));
  }
  writeFileSync(workFile(runDir + "/collect-" + group + ".json"), JSON.stringify(rows, null, 1));
  node("load-stamp.mjs", [ROOT + "/runs/" + round, "collected-" + group]);
} else if (cmd === "down") {
  for (const l of lanes) {
    console.log(last(node("daemon.mjs", [l.home, "down"], 120000).out));
    if (l.journey === "J4" || l.journey === "J7") console.log(last(node("mock-jenkins.mjs", ["down", "--home", l.home], 60000).out));
  }
} else { console.error("모르는 명령: " + cmd); process.exit(2); }
