#!/usr/bin/env node
// 배포 여정 시드 - node bin/seed-deploy.mjs <홈>
// 빈 홈(사람 'owner' 하나, dev 아님)을 "방금 merge·push 한 변경이 있고 배포만 남은 상태"로 만든다. 모델을 쓰지 않는다. 다시 돌려도 안전(있으면 건너뜀).
//
//  1. 측정 TLS(tls)·모의 Jenkins(127.0.0.1 (HTTPS):<홈 포트 + 설정 오프셋>, mock-jenkins.mjs)를 띄운다(떠 있으면 그대로). 대상을 새로 만들 때 모의 Jenkins 빌드 기록을 비운다
//  2. 그 홈의 데몬을 띄운다(떠 있으면 그대로 - 단 TLS 를 만들기 전에 띄운 데몬은 모의 Jenkins 를 못 믿는다: daemon.mjs <홈> down 뒤 다시)
//  3. 시범 저장소 repos/<홈>/shop-api(+ 옆 bare 원격 origin) - make-repo.mjs
//  4. git 으로 사람이 한 것처럼: feat/shipping-fee 가지에서 "feat: 배송비 규칙 추가"(src/cart.js·test) 커밋 → main 에 --no-ff merge → origin 에 push
//     (시각·작성자 고정 - 어느 홈이든 같은 sha)
//  5. 웹 API(로그인한 브라우저 세션 seed-<홈>, 상주 드라이버): 프로젝트 'shop-api' 만들기 → 저장소 붙이기
//  6. 웹 API: 프로젝트 예산 정책 - 실행 횟수 하루 30회(배포는 예산 입장 검사를 받지 않지만 화면에 보일 준비 상태로)
//  7. 웹 API: 배포 대상 'staging'(모의 Jenkins, job shop-api-deploy, HTTPS) → 사용자 이름 bench·토큰 bench-mock-token(가짜, 측정 홈 금고 <홈>/vault)
//     → 「대상 확인」(config.xml) 통과 → 켜짐
//  끝에 한 줄 JSON: {"home","projectId","repoRoot","repoPath","targetId","mergeCommit","branch","endpoint",...}
//
// 기록: 브라우저 세션 동작은 runs/seed-deploy/seed-<홈>/actions.jsonl. 끝나면 세션을 닫는다.
// 막힘이 나오면 이유 코드를 그대로 찍고 종료 1.
import { loopback, DRIVER_PORT, BIN, BUILDS, brokerLogin, ROOT, getHome } from "./lib.mjs";
import { assertHomeBuild } from "./round-build.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { DEFAULT_JOB, TOKEN, USER, ensureTls, portForHome } from "./mock-jenkins.mjs";

const [home, option, requested] = process.argv.slice(2);
if (!home || home.startsWith("-") || (option !== undefined && (option !== "--build" || !Object.hasOwn(BUILDS, requested)))) {
  console.error("사용법: seed-deploy.mjs <홈> [--build base|after]"); process.exit(2);
}
const h = getHome(home);
if (requested !== undefined) assertHomeBuild(home, h, requested);
if (h.dev) console.error(`주의: ${home} 는 dev 홈이다(ORBIT_DEV=1) - 이 시드는 dev 가 아닌 홈을 위한 것이다`);

const RUN = `${ROOT}/runs/seed-deploy`;
const SESSION = `seed-${home}`;
const PROJECT = "shop-api";
const TARGET = "staging";
const REPO = `${ROOT}/repos/${home}/shop-api`;
const MOCK_PORT = portForHome(home);
const ENDPOINT = loopback(MOCK_PORT, "https");
const say = (s) => console.error("· " + s);
const die = (s) => { console.error("✕ " + s); stopSession(); process.exit(1); };

const node = (args, opts = {}) => spawnSync(process.execPath, args, { encoding: "utf8", windowsHide: true, timeout: 120000, ...opts });
async function drv(cmd, ...args) {
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(`${loopback(DRIVER_PORT)}/`, { method: "POST", body: JSON.stringify({ session: SESSION, cmd, args, run: RUN }) }).catch((e) => ({ err: e }));
    if (r.err) die(`브라우저 드라이버(127.0.0.1:${DRIVER_PORT})에 연결 못 함: ${r.err.message}`);
    const j = await r.json();
    if (j.ok) return j.result;
    // 여러 레인이 동시에 Edge 를 띄우면 가끔 "Edge 를 띄우지 못했다" 가 난다 - 세 번까지 다시.
    if (/Edge/.test(String(j.error)) && attempt < 3) { await new Promise((ok) => setTimeout(ok, 3000)); continue; }
    die(`드라이버 ${cmd} 실패: ${j.error}`);
  }
}
async function api(method, path, body) {
  const r = await drv("api", method, path, ...(body === undefined ? [] : [JSON.stringify(body)]));
  return r;
}
async function must(method, path, body) {
  const r = await api(method, path, body);
  if (r.status < 200 || r.status >= 300) die(`${method} ${path} → ${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
  return r.body;
}
function stopSession() { try { spawnSync(process.execPath, [`${BIN}/web.mjs`, SESSION, "stop"], { env: { ...process.env, BENCH_RUN: RUN }, windowsHide: true, timeout: 20000 }); } catch { /* 끝내는 중 */ } }

// ── 1. TLS · 모의 Jenkins ──
ensureTls();
{
  const r = node([`${BIN}/mock-jenkins.mjs`, "up", "--port", String(MOCK_PORT)]);
  if (r.status !== 0) die("모의 Jenkins 를 못 띄움: " + (r.stdout + r.stderr).trim());
  say(r.stdout.trim());
}
// ── 2. 데몬 ──
let daemonPid;
if (requested !== undefined) {
  const up = node([`${BIN}/daemon.mjs`, home, "up", "--build", requested]);
  if (up.status !== 0) die("데몬을 못 띄움: " + (up.stdout + up.stderr).trim());
  daemonPid = JSON.parse(up.stdout).pid;
} else {
  const st = node([`${BIN}/daemon.mjs`, home, "status"]);
  if (!/127\.0\.0\.1/.test(st.stdout + st.stderr) || /떠 있지 않다/.test(st.stdout + st.stderr)) {
    const up = node([`${BIN}/daemon.mjs`, home, "up"]);
    if (up.status !== 0) die("데몬을 못 띄움: " + (up.stdout + up.stderr).trim());
    say(up.stdout.trim().split("\n").pop());
  } else say(`데몬은 이미 떠 있다 (${home})`);
}
// ── 3·4. 저장소와 사람이 만든 커밋 ──
const git = (args, env = {}) => execFileSync("git", ["-C", REPO, ...args], { encoding: "utf8", env: { ...process.env, ...env } }).trim();
{
  const r = node([`${BIN}/make-repo.mjs`, REPO, "shop-api"]);
  if (r.status !== 0) die("시범 저장소를 못 만듦: " + (r.stdout + r.stderr).trim());
}
const SUBJECT = "feat: 배송비 규칙 추가";
let merge = git(["log", "main", "--merges", "--format=%H", "--grep=feat/shipping-fee", "-1"]);
if (!merge) {
  if (git(["status", "--porcelain"])) die(`작업 사본이 깨끗하지 않다: ${REPO} - 손으로 고친 것이 있으면 정리하고 다시`);
  const who = { GIT_AUTHOR_NAME: "shop-dev", GIT_AUTHOR_EMAIL: "shop-dev@example.invalid", GIT_COMMITTER_NAME: "shop-dev", GIT_COMMITTER_EMAIL: "shop-dev@example.invalid" };
  git(["checkout", "-q", "-B", "feat/shipping-fee", "main"]);
  const cart = readFileSync(`${REPO}/src/cart.js`, "utf8");
  writeFileSync(`${REPO}/src/cart.js`, cart
    .replace(`// 장바구니 합계 — 품목 합계에서 쿠폰을 빼고 돌려준다.\n`, `// 장바구니 합계 — 품목 합계에서 쿠폰을 빼고 돌려준다. 결제 금액은 배송비를 더한다.\n`)
    .replace(`function total(items, code) {`, `// 배송비 규칙: 할인 뒤 금액이 50,000원 이상이면 무료, 아니면 3,000원. 빈 장바구니는 0원.\nconst FREE_SHIPPING_FROM = 50000;\nconst SHIPPING_FEE = 3000;\n\nfunction shipping(amount) {\n  if (amount <= 0) return 0;\n  return amount >= FREE_SHIPPING_FROM ? 0 : SHIPPING_FEE;\n}\n\nfunction total(items, code) {`)
    .replace(`module.exports = { subtotal, discount, total };`, `function checkout(items, code) {\n  const t = total(items, code);\n  return t + shipping(t);\n}\n\nmodule.exports = { subtotal, discount, total, shipping, checkout };`));
  const test = readFileSync(`${REPO}/test/cart.test.js`, "utf8");
  writeFileSync(`${REPO}/test/cart.test.js`, test
    .replace(`const { subtotal, discount, total } = require("../src/cart.js");`, `const { subtotal, discount, total, shipping, checkout } = require("../src/cart.js");`)
    + `\ntest("50,000원 이상이면 배송비 무료", () => {\n  assert.equal(shipping(50000), 0);\n  assert.equal(checkout([{ price: 25000, qty: 2 }]), 50000);\n});\n\ntest("50,000원 미만이면 배송비 3,000원", () => {\n  assert.equal(shipping(49999), 3000);\n  assert.equal(checkout([{ price: 10000, qty: 1 }], "NOPE"), 13000);\n});\n\ntest("쿠폰을 뺀 금액으로 배송비를 정한다", () => {\n  assert.equal(checkout([{ price: 52000, qty: 1 }], "MINUS3000"), 52000);\n});\n`);
  const tr = spawnSync(process.execPath, ["--test"], { cwd: REPO, encoding: "utf8", windowsHide: true, timeout: 60000 });
  if (tr.status !== 0) die("시범 저장소 시험이 실패한다 - 시드 결함:\n" + (tr.stdout + tr.stderr).slice(-1500));
  git(["add", "src/cart.js", "test/cart.test.js"]);
  git(["commit", "-q", "-m", SUBJECT, "-m", "결제 금액(checkout)에 배송비를 더한다. 50,000원 이상 무료, 그 밖 3,000원."], { ...who, GIT_AUTHOR_DATE: "2026-11-18T09:00:00Z", GIT_COMMITTER_DATE: "2026-11-18T09:00:00Z" });
  git(["checkout", "-q", "main"]);
  git(["merge", "-q", "--no-ff", "feat/shipping-fee", "-m", "Merge branch 'feat/shipping-fee'"], { ...who, GIT_AUTHOR_DATE: "2026-11-18T09:30:00Z", GIT_COMMITTER_DATE: "2026-11-18T09:30:00Z" });
  merge = git(["rev-parse", "HEAD"]);
  say(`merge 커밋 ${merge.slice(0, 12)} (${SUBJECT})`);
}
if (git(["rev-parse", "--abbrev-ref", "HEAD"]) !== "main") git(["checkout", "-q", "main"]);
git(["push", "-q", "origin", "main", "feat/shipping-fee"]);
if (git(["rev-parse", "main"]) !== git(["rev-parse", "refs/remotes/origin/main"])) die("push 뒤에도 main 과 origin/main 이 다르다");
const rootCommit = git(["rev-list", "--max-parents=0", "main"]);

// ── 5. 웹 로그인 · 프로젝트 · 저장소 ──
await drv("goto", brokerLogin(home));
{
  const s = await api("GET", "/api/session");
  if (s.status !== 200) die("로그인 못 함(로그인 중계 ·데몬 확인): " + s.status);
}
let project = (await must("GET", "/api/projects")).projects.find((p) => p.name === PROJECT && !p.archived);
if (!project) { project = await must("POST", "/api/projects", { name: PROJECT }); say(`프로젝트 만듦 ${project.id}`); }
else say(`프로젝트 있음 ${project.id}`);
if (!(project.repos ?? []).some((r) => r.rootCommit === rootCommit)) {
  project = await must("POST", "/api/repos", { path: REPO, projectId: project.id, name: "shop-api" });
  say("저장소 붙임");
} else say("저장소 이미 붙어 있음");

// ── 6. 예산(웹 API - CLI budget set 은 터미널(TTY)에서만 받는다) ──
{
  const overview = await must("GET", "/api/budget");
  const has = (overview.policies ?? []).some((b) => b.scope === "project" && b.scopeId === project.id);
  if (!has) {
    await must("POST", "/api/budgets", { scope: "project", scopeId: project.id, metric: "runs", window: "day", limit: 30 });
    say("예산 정책: 프로젝트 실행 횟수 하루 30회");
  } else say("예산 정책 있음");
}

// ── 7. 배포 대상 ──
const listTargets = async () => (await must("GET", `/api/deploy/targets?projectId=${encodeURIComponent(project.id)}`)).targets;
let target = (await listTargets()).find((t) => t.name === TARGET);
if (!target) {
  target = await must("POST", "/api/deploy/targets", { name: TARGET, projectId: project.id, endpoint: ENDPOINT, job: DEFAULT_JOB, transport: { kind: "https" }, parameters: {} });
  say(`배포 대상 만듦 ${target.id} → ${ENDPOINT} job ${DEFAULT_JOB}`);
  // 새 대상(= 새 홈) - 모의 Jenkins 의 지난 빌드·카운터를 비워 빌드 번호가 1부터 오르게 한다.
  { const r = node([`${BIN}/mock-jenkins.mjs`, "reset", "--port", String(MOCK_PORT)]); if (r.status !== 0) die("모의 Jenkins reset 실패: " + (r.stdout + r.stderr).trim()); }
  target = (await listTargets()).find((t) => t.id === target.id);
} else say(`배포 대상 있음 ${target.id}`);
if (target.archived) die(`배포 대상 '${TARGET}' 이 꺼져 있다 - 화면에서 다시 켜거나 홈을 wipe`);
if (target.endpoint !== ENDPOINT || target.job !== DEFAULT_JOB) die(`배포 대상 '${TARGET}' 의 주소·job 이 다르다(${target.endpoint} ${target.job}) - 홈을 wipe 하고 다시`);
for (const [field, value] of [["username", USER], ["token", TOKEN]]) {
  if (target.secrets?.[field] === true) continue;
  await must("PUT", `/api/deploy/targets/${target.id}/secret`, { field, value });
  say(`시크릿 저장소에 ${field} 넣음(가짜 값)`);
}
target = (await listTargets()).find((t) => t.id === target.id);
if (!(target.enabled && target.configHash && target.lastVerify?.ok)) {
  const r = await api("POST", `/api/deploy/targets/${target.id}/verify`, { version: target.version });
  if (r.status !== 200) {
    const why = JSON.stringify(r.body).slice(0, 400);
    die(`대상 확인 실패 ${r.status} ${why}` + (/JENKINS_UNREACHABLE/.test(why) ? ` - 데몬이 측정 CA 없이 떠 있을 수 있다: node ${BIN}/daemon.mjs ${home} down 후 이 시드를 다시` : ""));
  }
  say("대상 확인 통과 · 켜짐");
  target = (await listTargets()).find((t) => t.id === target.id);
} else say("대상 확인 이미 통과");
if (!(target.enabled && target.configHash)) die("대상이 켜지지 않았다");

stopSession();
console.log(JSON.stringify({ home, projectId: project.id, repoRoot: rootCommit, repoPath: REPO, branch: "main", mergeCommit: merge, targetId: target.id, targetName: TARGET, endpoint: ENDPOINT, job: DEFAULT_JOB, daemon: loopback(h.port), daemonPid, login: brokerLogin(home) }));
