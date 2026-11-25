#!/usr/bin/env node
// 여정 시작 상태 만들기 - node bin/seed-journey.mjs <J1|J2|J3|J4|J5|J6> <홈>
//   J1: 빈 홈(owner 만) + 시범 저장소(아직 안 붙임)
//   J2: J1 을 끝낸 상태(모델 claude 연결·예산 하루 30회·프로젝트 shop-api·에이전트 backend-dev)
//   J3: J2 를 끝낸 상태(+ 에이전트 code-reviewer)
//   J4: 배포만 남은 상태(seed-deploy.mjs - merge·push 된 변경 + 확인된 배포 대상 staging + 모의 Jenkins)
//   J5: 운영 프로젝트 shop-ops + 에이전트 shop-lead·ops-watch(모델 claude 연결, 실행은 안 함) + 모의 SSH 서버·홈 전용 로그 파일
//   J6: 매일 쓰는 사람의 찬 홈(seed-full.mjs - 개발 모드 홈이어야 한다)
// 홈을 비우고 처음부터 다시 만든다. 화면이 만드는 것과 같은 값으로 만든다(모델 권한 workspace-write 등).
// 홈은 미리 등록돼 있어야 한다(daemon.mjs <홈> init [--dev]). 실제 모델은 실행하지 않는다(연결 확인 probe 만).
import { BIN, BUILDS, getHome } from "./lib.mjs";
import { assertHomeBuild, assertPreparedDaemon } from "./round-build.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { ROOT, api, daemon, freshRepo, login, orbit, orbitJson, web } from "./seedlib.mjs";

const [journey, home, option, build] = process.argv.slice(2);
if (!["J1", "J2", "J3", "J4", "J5", "J6", "J7"].includes(journey) || !home
    || (option !== undefined && (option !== "--build" || !Object.hasOwn(BUILDS, build)))) {
  console.error("사용법: seed-journey.mjs <J1…J7> <홈> [--build base|after]"); process.exit(2);
}
const registration = getHome(home);
const requested = build ?? registration.build;
assertHomeBuild(home, registration, requested);
const buildArgs = ["--build", requested];
const log = (m) => console.log(`[seed ${journey} ${home}] ${m}`);
const node = (script, ...args) => {
  const r = spawnSync(process.execPath, [`${BIN}/${script}`, ...args], { encoding: "utf8", timeout: 900000, windowsHide: true, env: { ...process.env, MSYS_NO_PATHCONV: "1" }, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`${script} ${args.join(" ")} 실패: ${(r.stderr || r.stdout || "").trim().slice(-600)}`);
  return (r.stdout ?? "").trim();
};
const lastJson = (out) => { const line = out.split(/\r?\n/).reverse().find((l) => l.trim().startsWith("{")); return line ? JSON.parse(line) : {}; };
const connectClaude = (s) => {
  api(s, "POST", "/api/brains", { name: "claude", kind: "claude-code", model: null, permission: "workspace-write", auth: { mode: "cli-login" }, envAllow: [] });
  const probe = api(s, "POST", "/api/brains/claude/probe", {});
  log("모델 연결 확인: " + String(probe.status ?? JSON.stringify(probe).slice(0, 80)));
  api(s, "POST", "/api/budgets", { scope: "global", metric: "runs", window: "day", limit: 30 });
};

if (journey !== "J6") log(daemon(home, "wipe", ...buildArgs).split("\n").pop());
const meta = { journey, home, at: new Date().toISOString(), vars: {} };
let daemonPid;

if (journey === "J4" || journey === "J7") {
  for (const p of [`${ROOT}/repos/${home}/shop-api`, `${ROOT}/repos/${home}/shop-api.git`]) rmSync(p, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  const out = lastJson(node("seed-deploy.mjs", home, ...buildArgs));
  daemonPid = out.daemonPid;
  Object.assign(meta, { deploy: out, projectId: out.projectId, mergeCommit: out.mergeCommit });
  const s4 = "seed-" + home;
  login(s4, home);
  try {
    connectClaude(s4);
    const dev = api(s4, "POST", "/api/agents", { name: "backend-dev", role: "builder", projectId: out.projectId, brain: "claude", reviewBrain: "", reportsTo: "", title: "", heartbeatSec: 300, autoPickup: false, autoStart: false, instructions: "" });
    meta.backendDev = dev.id;
  } finally { try { web(s4, "stop"); } catch { /* 이미 닫힘 */ } }
  // J7: 첫 배포만 실패하게(저장소 접근 실패) 모의 Jenkins 에 한 번 걸어 둔다
  if (journey === "J7") {
    const r = spawnSync("curl", ["--silent", "--show-error", "--fail", "--cacert", ROOT + "/tls/ca.pem", out.endpoint + "/__bench/next?result=FAILURE&reason=publickey"], { encoding: "utf8", timeout: 30000, windowsHide: true });
    let armed = null; try { armed = JSON.parse(String(r.stdout)); } catch { /* 아래에서 멈춘다 */ }
    if (!armed || !armed.next || armed.next.result !== "FAILURE") throw new Error("J7: 첫 배포 실패를 걸지 못했다 - " + String(r.stdout || r.stderr).slice(0, 200));
    log("첫 배포 실패 걸기: " + JSON.stringify(armed.next));
    meta.firstBuild = "FAILURE:publickey";
  }
} else if (journey === "J6") {
  log(node("mock-sshd.mjs", "up").trim().split(String.fromCharCode(10)).pop());
  const out = node("seed-full.mjs", home, "--reset", ...buildArgs);
  daemonPid = lastJson(out).daemonPid;
  const mon = lastJson(node("seed-monitor.mjs", home, "--with-source"));
  meta.monitor = mon;
  log(out.split(/\r?\n/).at(-2));
  const full = `${ROOT}/homes-meta/${home}.json`;
  if (existsSync(full)) { const fm = JSON.parse(readFileSync(full, "utf8")); Object.assign(meta, fm, { journey, home, at: meta.at, vars: {}, full: fm, monitor: meta.monitor }); }
  const bl = orbitJson(home, ["budget", "list"]); const pols = bl.policies ?? bl.budgets ?? bl;
  const shop = (Array.isArray(pols) ? pols : []).find((p) => (p.id ?? p.policy?.id) === meta.budgets?.shop);
  meta.shopLimitBefore = shop ? Number(shop.limit ?? shop.lim ?? shop.policy?.limit) : null;
} else {
  const repo = journey === "J5" ? null : freshRepo(home);
  if (repo) meta.repo = repo;
  const started = lastJson(daemon(home, "up", ...buildArgs));
  daemonPid = started.pid;
  log(`데몬 띄움: ${requested} (pid ${daemonPid})`);
  if (journey !== "J1") {
    const s = `seed-${home}`;
    login(s, home);
    try {
      connectClaude(s);
      if (journey === "J5") {
        const add = orbit(home, ["project", "add", "shop-ops", "--mode", "sm"]);
        log(add.out.split("\n").pop());
        const project = orbitJson(home, ["project", "list"]).projects.find((p) => p.name === "shop-ops");
        meta.projectId = project.id;
        const lead = api(s, "POST", "/api/agents", { name: "shop-lead", role: "lead", projectId: project.id, brain: "claude", autoPickup: false, autoStart: false });
        const ops = api(s, "POST", "/api/agents", { name: "ops-watch", role: "ops", projectId: project.id, reportsTo: lead.id, brain: "claude" });
        Object.assign(meta, { leadId: lead.id, opsId: ops.id });
        // 모의 SSH 서버와 이 홈만 보는 로그 파일(다른 홈의 에러와 섞이지 않게)
        log(node("mock-sshd.mjs", "up").split(/\r?\n/).pop());
        const logFile = `${ROOT}/sshd/root/var/log/${home}/app.log`;
        mkdirSync(`${ROOT}/sshd/root/var/log/${home}`, { recursive: true });
        writeFileSync(logFile, `${new Date().toISOString()} INFO shop-api started on :8080\n`);
        meta.logFile = logFile;
      } else {
        const add = orbit(home, ["repo", "add", "."], repo);
        log(add.out.split("\n").pop());
        const project = orbitJson(home, ["project", "list"]).projects.find((p) => p.name === "shop-api");
        meta.projectId = project.id; meta.root = project.repos[0].rootCommit;
        const dev = api(s, "POST", "/api/agents", { name: "backend-dev", role: "builder", projectId: project.id, brain: "claude", reviewBrain: "", reportsTo: "", title: "", heartbeatSec: 300, autoPickup: false, autoStart: false, instructions: "" });
        meta.backendDev = dev.id;
        if (journey === "J3") {
          const rv = api(s, "POST", "/api/agents", { name: "code-reviewer", role: "reviewer", projectId: project.id, brain: "claude", reviewBrain: "", reportsTo: "", title: "코드 리뷰 담당", heartbeatSec: 300, autoPickup: false, autoStart: false, instructions: "shop-api 의 변경을 읽고 버그, 빠진 테스트, 위험한 부분을 한국어로 짚어 준다. 코드는 직접 고치지 않는다." });
          meta.codeReviewer = rv.id;
        }
      }
    } finally { try { web(s, "stop"); } catch { /* 이미 닫힘 */ } }
  }
}
assertPreparedDaemon(home, getHome(home), requested, daemonPid, JSON.parse(daemon(home, "status", "--json")));
meta.build = requested;
meta.daemonPid = daemonPid;
mkdirSync(`${ROOT}/homes-meta`, { recursive: true });
writeFileSync(`${ROOT}/homes-meta/${home}.json`, JSON.stringify(meta, null, 1));
console.log(JSON.stringify({ journey, home, ok: true, build: requested }));
