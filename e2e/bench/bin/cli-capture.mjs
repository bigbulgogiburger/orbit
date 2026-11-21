#!/usr/bin/env node
// 터미널 첫 실행 기록 — node bin/cli-capture.mjs <홈(등록됨·비어 있음)> <결과 이름>
// 설치 뒤 처음 치는 명령의 출력을 모은다. 로그인 링크와 로컬 경로는 가린다. 결과: runs/cli/<결과 이름>.json · .txt
import { BIN, ROOT, getHome, homeDir } from "./lib.mjs";
import { maskLocalPaths } from "./redact.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
const [home, outName] = process.argv.slice(2);
if (!home || !outName) { console.error("사용법: cli-capture.mjs <홈> <결과 이름>"); process.exit(2); }
const RUN = ROOT + "/runs/cli";
mkdirSync(RUN, { recursive: true });
const port = String(getHome(home).port);
const localPaths = { workDir: ROOT, homeDir: homeDir(home), profiles: [homedir(), process.env.USERPROFILE, process.env.HOME] };
const empty = RUN + "/empty-dir-" + outName;
mkdirSync(empty, { recursive: true });
const run = (name, args, cwd) => {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [BIN + "/orbit.mjs", home, ...args], { encoding: "utf8", timeout: 180000, windowsHide: true, env: { ...process.env, BENCH_CWD: cwd || empty, MSYS_NO_PATHCONV: "1" } });
  const out = maskLocalPaths(((r.stdout ?? "") + (r.stderr ? "[stderr] " + r.stderr : "")).replaceAll("\r", ""), localPaths);
  return { name, cmd: "orbit " + args.join(" "), exit: r.status, ms: Date.now() - t0, lines: out.split(String.fromCharCode(10)).filter((l) => l.trim()).length, chars: out.length, out };
};
const rows = [];
rows.push(run("버전", ["--version"]));
rows.push(run("도움말", ["--help"]));
rows.push(run("준비 상태(데몬 꺼짐)", ["doctor"]));
rows.push(run("띄우기", ["up", "--detach", "--port", port]));
rows.push(run("상태", ["status"]));
rows.push(run("준비 상태(데몬 켜짐)", ["doctor"]));
rows.push(run("이미 떠 있을 때 띄우기", ["up", "--detach", "--port", port]));
rows.push(run("git 저장소가 아닌 폴더에서 저장소 붙이기", ["repo", "add", "."]));
rows.push(run("붙인 저장소 없이 검사", ["check", "run"]));
rows.push(run("모르는 명령", ["foo"]));
rows.push(run("모르는 하위 명령", ["repo", "foo"]));
rows.push(run("내리기", ["down"]));
// 오류 안내에 '다음에 할 일'이 있는가(어림): orbit 명령 제안이나 '~하세요/해 주세요/먼저'
const hint = (s) => ["orbit ", "하세요", "해 주세요", "주세요", "먼저", "--help"].some((w) => s.includes(w));
for (const r of rows) if (r.exit !== 0) r.hasNextStep = hint(r.out);
writeFileSync(RUN + "/" + outName + ".json", JSON.stringify({ home, build: getHome(home).build, at: new Date().toISOString(), rows: rows.map(({ out, ...x }) => x) }, null, 1));
writeFileSync(RUN + "/" + outName + ".txt", rows.map((r) => "$ " + r.cmd + "   # " + r.name + " · exit " + r.exit + " · " + r.ms + "ms" + String.fromCharCode(10) + r.out).join(String.fromCharCode(10) + "-----" + String.fromCharCode(10)));
for (const r of rows) console.log([r.name, "exit " + r.exit, r.ms + "ms", r.lines + "줄", r.exit !== 0 ? "다음 할 일 " + (r.hasNextStep ? "있음" : "없음") : ""].join(" · "));
