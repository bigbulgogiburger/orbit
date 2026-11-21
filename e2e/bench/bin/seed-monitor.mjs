#!/usr/bin/env node
// 모니터링 측정 준비를 스크립트로 — node bin/seed-monitor.mjs <홈> [--with-source] [--ssh-path <ssh.exe>] [--log tail|journalctl]
//
// 만드는 것(이미 있으면 이름으로 찾아 다시 쓴다 — 여러 번 돌려도 된다)
//   · 프로젝트 shop-ops (mode sm)                         — CLI `project add`
//   · 모델 프로필: 개발 모드 홈이면 'fake'. 아니면 'bench-nokey'(API 직접·시크릿 저장소 키 방식·키는 넣지 않음)
//       → 에이전트를 만들 수는 있지만 모델을 실제로 부를 수 없다(구독·키 사용 0). 진단·위임을 누르면 키 없음으로 막힌다.
//   · 예산: 전체 · 실행 횟수 · 하루 30회 (홈 첫 세팅의 '정하기'와 같은 값)  — 웹 API POST /api/budgets
//   · 에이전트 shop-lead(lead) · shop-ops-agent(ops, shop-lead 에 보고) — 웹 API POST /api/agents (스스로 집기·바로 시작 끔)
//   · --with-source 면 모니터링 소스 'shop-api 서버'도: SSH 127.0.0.1:<ports.ssh> · 사용자 bench · 키 파일 sshd\client_ed25519
//       · 로그 tail /var/log/shop-api/app.log 100줄(--log journalctl 이면 journalctl -u shop-api) · 자동 진단 끔 · 수치 감시 기본(켬, 90%·5분)
//       그리고 지문 확인까지: scan-host 에 mock-sshd 호스트 공개 열쇠로 계산한 지문을 expectedFingerprint 로 넣어 기계 대조 → hostKey 저장.
//       연결 시험·읽기는 하지 않는다(첫 읽기는 하트비트 정기 읽기가 한다 — 바로 읽으려면 화면의 '지금 읽기').
//   기본(소스 없음)은 여정 측정용 — 소스 추가는 사람이 화면에서 한다.
//
// 전제: 그 홈 데몬이 떠 있어야 한다(없으면 daemon.mjs <홈> up 을 부른다) · 상주 드라이버·로그인 중계.
//       --with-source 면 mock-sshd 가 떠 있어야 지문을 받는다(node bin/mock-sshd.mjs up).
// 브라우저 세션 'seed-<홈>' 을 잠깐 열어 웹 API 를 부르고 끝에 닫는다(쿠키·CSRF 는 드라이버 안에만). 기록은 BENCH_RUN(없으면 runs/seed).
// 회차 시작 전: node bin/log-append.mjs --reset (가짜 로그는 모든 홈이 같이 본다 — 홈 둘을 동시에 돌리면 서로의 에러가 섞인다).
// 홈이 dev 가 아니면 화면 홈을 여는 것만으로 Orbit 이 이 PC 의 claude·codex 를 찾고 `claude auth status`·`codex login status` 를 돌린다(모델 호출은 아님).
// Git Bash 에서 web.mjs 로 '/' 로 시작하는 인자(api 경로·서버 경로)를 넘길 때는 MSYS_NO_PATHCONV=1 — 안 그러면 Git 설치 폴더 아래의 경로 로 바뀐다(이 스크립트는 알아서 붙인다).
// 출력: 마지막 줄에 만든·찾은 id 를 JSON 한 줄로 — {"home","projectId","brain","budgetId","leadId","opsAgentId","sourceId","fingerprint"}
import { ROOT, BIN, ports, brokerLogin, getHome } from "./lib.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";


const args = process.argv.slice(2);
const home = args[0];
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const withSource = args.includes("--with-source");
const sshPath = opt("--ssh-path");
const logKind = opt("--log") ?? "tail";
if (!home || home.startsWith("--") || !["tail", "journalctl"].includes(logKind)) {
  console.error("사용법: seed-monitor.mjs <홈> [--with-source] [--ssh-path <ssh.exe 절대 경로>] [--log tail|journalctl]");
  process.exit(2);
}
const h = getHome(home);
const session = `seed-${home}`;
const env = { ...process.env, BENCH_RUN: process.env.BENCH_RUN || `${ROOT}/runs/seed`, MSYS_NO_PATHCONV: "1" };
const say = (s) => process.stderr.write(s + "\n");
function node(script, argv, o = {}) {
  const r = spawnSync(process.execPath, [`${BIN}/${script}`, ...argv], { env, encoding: "utf8", windowsHide: true, timeout: 120000, ...o });
  if (r.status !== 0 && !o.allowFail) throw new Error(`${script} ${argv.slice(0, 3).join(" ")} 실패: ${(r.stderr || r.stdout || "").trim().slice(0, 400)}`);
  return r;
}
const cli = (...a) => JSON.parse(node("orbit.mjs", [home, ...a, "--json"]).stdout);
const web = (...a) => node("web.mjs", [session, ...a]);
function api(method, path, body) {
  const r = web("api", method, path, ...(body === undefined ? [] : [JSON.stringify(body)]));
  const j = JSON.parse(r.stdout);
  return { status: j.status, body: j.body };
}
const must = (r, what) => { if (r.status >= 300) throw new Error(`${what}: HTTP ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`); return r.body; };

// 0. 데몬
const st = node("daemon.mjs", [home, "status"], { allowFail: true });
if (!/127\.0\.0\.1:\d+/.test(st.stdout + st.stderr) || /떠 있지 않다/.test(st.stdout + st.stderr)) { say("데몬을 띄운다"); node("daemon.mjs", [home, "up"]); }

const out = { home, projectId: null, brain: null, budgetId: null, leadId: null, opsAgentId: null, sourceId: null, fingerprint: null };
try {
  // 1. 프로젝트
  let project = cli("project", "list").projects.find((p) => p.name === "shop-ops" && !p.archived);
  if (!project) project = cli("project", "add", "shop-ops", "--mode", "sm").project;
  out.projectId = project.id;

  // 2. 모델 프로필
  if (h.dev) out.brain = "fake";
  else {
    const brains = cli("brain", "list").brains;
    if (!brains.some((b) => b.name === "bench-nokey")) node("orbit.mjs", [home, "brain", "add", "bench-nokey", "--kind", "orbit", "--auth", "vault-key", "--model", "claude-sonnet-4-5"]);
    out.brain = "bench-nokey";
  }

  // 3. 웹 세션(로그인 중계로 owner)
  web("start");
  web("goto", brokerLogin(home));

  // 4. 예산(전체·실행 횟수·하루 30회)
  const b = api("POST", "/api/budgets", { scope: "global", metric: "runs", window: "day", limit: 30 });
  if (b.status >= 300 && b.status !== 409) must(b, "예산");
  out.budgetId = cli("budget", "list").policies.find((p) => p.scope === "global" && p.metric === "runs" && p.window === "day")?.id ?? null;

  // 5. 에이전트
  const agents = () => cli("agent", "list", "--project", out.projectId).agents;
  let lead = agents().find((a) => a.name === "shop-lead");
  if (!lead) lead = must(api("POST", "/api/agents", { name: "shop-lead", role: "lead", projectId: out.projectId, brain: out.brain, autoPickup: false, autoStart: false }), "리드");
  out.leadId = lead.id;
  let ops = agents().find((a) => a.name === "shop-ops-agent");
  if (!ops) ops = must(api("POST", "/api/agents", { name: "shop-ops-agent", role: "ops", projectId: out.projectId, reportsTo: out.leadId, brain: out.brain }), "ops 에이전트");
  out.opsAgentId = ops.id;

  // 6. 소스 + 지문 확인
  if (withSource) {
    const pub = readFileSync(`${ROOT}/sshd/host_ed25519.pub`, "utf8").trim().split(/\s+/)[1];
    out.fingerprint = `SHA256:${createHash("sha256").update(Buffer.from(pub, "base64")).digest("base64").replace(/=+$/, "")}`;
    const list = must(api("GET", `/api/observe/sources?projectId=${out.projectId}`), "소스 목록");
    let src = list.sources.find((s) => s.name === "shop-api 서버");
    if (!src) {
      const log = logKind === "tail" ? { kind: "tail", path: "/var/log/shop-api/app.log", lines: 100 } : { kind: "journalctl", service: "shop-api", since: new Date().toISOString().replace(/\.\d{3}Z$/, ".000Z") }; // journalctl 은 since 가 꼭 있어야 한다(없으면 400)
      src = must(api("POST", "/api/observe/sources", {
        projectId: out.projectId, name: "shop-api 서버", agentId: out.opsAgentId, autoDiagnose: false, errorPattern: "",
        connection: { kind: "ssh", ...(sshPath ? { sshPath } : {}), sudo: false, target: { host: "127.0.0.1", port: ports.ssh, user: "bench", auth: { kind: "key-file", path: `${ROOT}/sshd/client_ed25519`, passphrase: false } }, log },
      }), "소스 추가");
    }
    out.sourceId = src.id;
    if (!src.hostKey) {
      const scanned = must(api("POST", `/api/observe/sources/${src.id}/scan-host`, { expectedFingerprint: out.fingerprint }), "지문 받기(mock-sshd 가 떠 있는지 확인)");
      if (scanned.hostKey?.fingerprint !== out.fingerprint) throw new Error("지문이 저장되지 않았다");
    } else if (src.hostKey.fingerprint !== out.fingerprint) throw new Error(`이미 저장된 지문이 다르다: ${src.hostKey.fingerprint}`);
  }
} finally {
  node("web.mjs", [session, "stop"], { allowFail: true });
}
console.log(JSON.stringify(out));
