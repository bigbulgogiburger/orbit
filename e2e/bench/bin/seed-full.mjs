#!/usr/bin/env node
// "매일 쓰는 사람"의 찬 홈 시드 — node bin/seed-full.mjs <홈> [--reset] [--monitor]
//
//   <홈>        개발 모드(dev)로 등록된 측정 홈(runtime/homes.json). 빈 홈 + 사람 'owner' 하나에서 시작한다.
//   --reset     먼저 `daemon.mjs <홈> wipe` 로 홈을 비우고 그 홈의 시범 저장소(repos/<홈>/)도 지운 뒤 처음부터 심는다.
//   --monitor   (자리만) 모니터링 소스는 다른 레인이 만든다. bin/seed-monitor.mjs 가 있으면 마지막에
//               `node seed-monitor.mjs <홈>` 을 부른다(없으면 건너뛴다고 알리고 끝낸다).
//
// 다시 돌려도 안전하다: 홈에 이미 shop-api 프로젝트가 있으면 아무것도 바꾸지 않고 지금 개수만 보여 준 뒤 끝낸다(다시 심으려면 --reset).
// 끝나면 만든 것의 id 표를 homes-meta/<홈>.json 에 쓰고 한 줄 요약을 찍는다.
//
// 지키는 것
//  - orbit 은 래퍼(bin/orbit.mjs·daemon.mjs)로만 부른다. 웹 API 는 로그인 중계로 로그인한 세션(bin/orbit-http.mjs)으로만 — 링크·쿠키·CSRF 를 남기지 않는다.
//  - 모델은 개발 모드의 시험용 'fake' 종류만 돈다. AI 리뷰는 bin/fake-reviewer.mjs(가짜 리뷰 에이전트)를 <홈>/agents.json 의 기본 프로필로 둔다
//    (기본값이 내장 codex 라 그대로 두면 실제 CLI 가 불릴 수 있다). 'claude-api'(API 직접) 프로필은 목록에만 보이고 돌지 않는다.
//  - 트래커는 GitLab 종류 + 이 PC 의 닫힌 포트(127.0.0.1:5392) 라 바깥으로 요청이 나가지 않는다. 알림 채널 webhook 은 127.0.0.1:5391 로 꺼진 채 등록한다.
//  - 비밀 값은 만들지 않는다.
//
// 만드는 것(요지): 사람 3(owner·민지 approver·준호 viewer) · 프로젝트 3(shop-api·billing-web 저장소, shop-ops 운영 SM) · 모델 4 · 에이전트 7(1 멈춤)
//  · 예산(전체 하루 30회 + shop-api 하루 한도 → 닿음·'한도 올리고 재개' 카드) · 목표 3 · 이슈 ~20 · 위임 7(결정 대기·적용 대기·merge·검사 실패·보류 2·막힘·진행 중)
//  · 승인 카드(열린 것 5종·접수만 1·적용 2·거절 1·만료 1) · 메모리·handoff · 스킬 3 · 정기 점검 2 · 알림 채널 1 · 실행 환경 docker 1 · 트래커 1 · SI/SM.
// 걸리는 시간: 약 3~5분(위임 7건, 검사는 시범 저장소의 node --test).
import { ROOT, BIN, ports, loopback } from "./lib.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { login } from "./orbit-http.mjs";


const args = process.argv.slice(2);
const home = args.find((a) => !a.startsWith("--"));
const RESET = args.includes("--reset");
const MONITOR = args.includes("--monitor");
const buildIndex = args.indexOf("--build");
const requested = buildIndex === -1 ? undefined : args[buildIndex + 1];
if (!home || (buildIndex !== -1 && (!RESET || !requested))) {
  console.error("사용법: seed-full.mjs <홈> [--reset [--build base|after]] [--monitor]");
  process.exit(2);
}
const reg = JSON.parse(readFileSync(`${ROOT}/runtime/homes.json`, "utf8"));
if (!reg[home]) { console.error(`등록 안 된 홈: ${home}`); process.exit(2); }
if (!reg[home].dev) { console.error(`${home} 은 개발 모드(dev) 홈이 아니에요 - 시험용 모델 'fake' 가 없어 시드할 수 없어요`); process.exit(2); }
const HOME_DIR = `${ROOT}/homes/${home}`;
const REPOS = `${ROOT}/repos/${home}`;
const META = `${ROOT}/homes-meta/${home}.json`;

const t0 = Date.now();
const sec = () => ((Date.now() - t0) / 1000).toFixed(1);
const log = (s) => console.log(`[${sec()}s] ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 래퍼 호출 ──
function node(script, argv, o = {}) {
  const r = spawnSync(process.execPath, [`${BIN}/${script}`, ...argv], { encoding: "utf8", timeout: o.timeout ?? 300000, windowsHide: true, env: { ...process.env, ...(o.cwd ? { BENCH_CWD: o.cwd } : {}) }, stdio: ["ignore", "pipe", "pipe"] });
  return { code: r.status ?? 1, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function orbit(...argv) {
  const r = node("orbit.mjs", [home, ...argv]);
  if (r.code !== 0) throw new Error(`orbit ${argv.join(" ")} → ${r.code}: ${(r.err || r.out).trim().slice(0, 400)}`);
  return r.out;
}
const orbitJson = (...argv) => JSON.parse(orbit(...argv, "--json"));
const daemon = (cmd, ...options) => node("daemon.mjs", [home, cmd, ...options], { timeout: 120000 });
const buildArgs = requested === undefined ? [] : ["--build", requested];

// ── 시작 ──
if (RESET) {
  log(`초기화: ${home} 홈을 비우고 시범 저장소를 지운다`);
  const w = daemon("wipe", ...buildArgs);
  if (w.code !== 0) throw new Error("wipe 실패: " + w.out + w.err);
  for (const n of ["shop-api", "billing-web"]) {
    rmSync(`${REPOS}/${n}`, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    rmSync(`${REPOS}/${n}.git`, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
  rmSync(META, { force: true });
}
let daemonPid;
if (requested !== undefined || daemon("status").code !== 0) {
  const u = daemon("up", ...buildArgs);
  if (u.code !== 0) throw new Error("데몬을 못 띄웠어요: " + u.out + u.err);
  if (requested !== undefined) daemonPid = JSON.parse(u.out).pid;
  log(`데몬 띄움: ${loopback(reg[home].port)}`);
}
const S = await login(home);
if (S.me.role !== "owner") throw new Error("owner 로 로그인하지 못했어요");

/** 지금 개수 — 끝에 찍고 meta 에 남긴다(재현 확인용). */
async function counts() {
  const [projects, agents, work, approvals, att, runs, notes] = await Promise.all([
    S.get("/api/projects"), S.get("/api/agents"), S.get("/api/work"), S.get("/api/approvals?status=open"), S.get("/api/attention"), S.get("/api/runs?limit=200"), S.get("/api/notifications?limit=200"),
  ]);
  const byKind = {};
  for (const a of approvals.approvals) byKind[a.kind] = (byKind[a.kind] ?? 0) + 1;
  const attKinds = {};
  for (const it of att.items ?? []) attKinds[it.kind] = (attKinds[it.kind] ?? 0) + 1;
  const ws = {};
  for (const w of work.items) ws[w.status] = (ws[w.status] ?? 0) + 1;
  return {
    projects: projects.projects.length,
    agents: agents.agents.length,
    work: work.items.length,
    workByStatus: ws,
    openApprovals: approvals.approvals.length,
    openApprovalsByKind: byKind,
    attention: (att.items ?? []).length,
    attentionByKind: attKinds,
    decideWaiting: attKinds.decide ?? 0,
    runs: runs.runs.length,
    notifications: notes.notifications.length,
  };
}

const existing = (await S.get("/api/projects")).projects;
if (existing.some((p) => p.name === "shop-api")) {
  const c = await counts();
  log(`이미 시드된 홈이에요(shop-api 있음) - 바꾸지 않아요. 다시 심으려면 --reset`);
  console.log(JSON.stringify(c));
  process.exit(0);
}
if (existing.length > 0) throw new Error("빈 홈이 아니에요(다른 프로젝트가 있음) - --reset 으로 비운 뒤 시드하세요");

const meta = { home, port: reg[home].port, seededAt: new Date().toISOString(), people: {}, projects: {}, repos: {}, brains: [], agents: {}, goals: {}, work: {}, delegations: {}, approvals: {}, budgets: {}, sism: {}, other: {} };

// ── 0. 가짜 리뷰 에이전트 프로필(agents.json) — 에이전트를 만들기 전에(리뷰 이름을 저장할 때 검사한다) ──
writeFileSync(`${HOME_DIR}/agents.json`, JSON.stringify({
  schemaVersion: 0,
  default: "bench-review",
  agents: { "bench-review": { cli: process.execPath, argv: [`${BIN}/fake-reviewer.mjs`], output: "claude-json", timeoutSec: 60 } },
}, null, 2));
log("리뷰 프로필 bench-review(가짜 리뷰 에이전트)를 기본으로 둠");

// ── 1. 시범 저장소 ──
mkdirSync(REPOS, { recursive: true });
function gitIn(dir, ...a) {
  const r = spawnSync("git", ["-C", dir, ...a], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: "2026-11-02T00:00:00Z", GIT_COMMITTER_DATE: "2026-11-02T00:00:00Z" } });
  if (r.status !== 0) throw new Error(`git ${a.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
for (const n of ["shop-api", "billing-web"]) {
  if (existsSync(`${REPOS}/${n}/.git`)) {
    // 홈은 비었는데 저장소가 남아 있으면 지난 회차의 후보 브랜치·merge·검사 기록이 남아 있다 — 다시 만든다.
    rmSync(`${REPOS}/${n}`, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    rmSync(`${REPOS}/${n}.git`, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
  const r = node("make-repo.mjs", [`${REPOS}/${n}`, n]);
  if (r.code !== 0) throw new Error("make-repo 실패: " + r.err);
}
// billing-web 은 화면 쪽 저장소 — 청구서 모듈과 시험을 더한다(뿌리 커밋은 이름이 달라 이미 다르다).
{
  const d = `${REPOS}/billing-web`;
  mkdirSync(`${d}/src`, { recursive: true });
  writeFileSync(`${d}/src/invoice.js`, `"use strict";
// 청구서 금액 — 공급가에 부가세(10%)를 더하고 원 단위로 내림한다.
function vat(amount) {
  return Math.floor(amount / 10);
}

function invoiceTotal(lines) {
  const supply = lines.reduce((s, l) => s + l.unitPrice * l.qty, 0);
  return { supply, vat: vat(supply), total: supply + vat(supply) };
}

module.exports = { vat, invoiceTotal };
`);
  writeFileSync(`${d}/test/invoice.test.js`, `"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { vat, invoiceTotal } = require("../src/invoice.js");

test("부가세는 10% 내림", () => {
  assert.equal(vat(12345), 1234);
});

test("청구서 합계", () => {
  assert.deepEqual(invoiceTotal([{ unitPrice: 50000, qty: 2 }]), { supply: 100000, vat: 10000, total: 110000 });
});
`);
  writeFileSync(`${d}/README.md`, "# billing-web\n\n청구서·결제 화면의 계산 모듈입니다.\n\n- 시험: `npm test`\n- 검사 규칙: `.orbit/policy.json`\n");
  gitIn(d, "add", "-A");
  gitIn(d, "commit", "-q", "-m", "feat: 청구서 합계 모듈");
  gitIn(d, "push", "-q", "origin", "main");
}
for (const n of ["shop-api", "billing-web"]) meta.repos[n] = { path: `${REPOS}/${n}`, root: gitIn(`${REPOS}/${n}`, "rev-list", "--max-parents=0", "HEAD"), head: gitIn(`${REPOS}/${n}`, "rev-parse", "HEAD") };
log(`시범 저장소 2개: shop-api ${meta.repos["shop-api"].root.slice(0, 8)} · billing-web ${meta.repos["billing-web"].root.slice(0, 8)}`);

// ── 2. 사람 ──
const people = (await S.get("/api/people")).people;
const owner = people.find((p) => p.name === "owner");
meta.people.owner = owner.id;
const minji = await S.post("/api/people", { name: "민지", role: "approver" });
const junho = await S.post("/api/people", { name: "준호", role: "viewer" });
meta.people["민지"] = minji.id;
meta.people["준호"] = junho.id;
log("사람: owner · 민지(approver) · 준호(viewer)");

// ── 3. 모델(두뇌) 프로필 ──
const WRITE = { kind: "fake", auth: { mode: "env" }, permission: "workspace-write", timeoutSec: 600, inactivitySec: 120 };
const brain = (name, label, options, extra = {}) => S.post("/api/brains", { name, label, ...WRITE, options, ...extra });
await brain("fake", "시험용 모델(리드)", { scenario: "ok", reply: "이슈를 읽고 담당에게 넘길 준비를 했어요." });
await brain("fake-dev", "시험용 모델(구현)", { scenario: "ok" });
await brain("fake-web", "시험용 모델(화면)", { scenario: "ok" });
// 종류가 다른 모델 하나 — API 직접(키는 환경변수 이름만, 값 없음 → 연결 안 됨). 돌리지 않는다.
await S.post("/api/brains", { name: "claude-api", label: "Claude API 직접(키 미설정)", kind: "orbit", model: "claude-sonnet-4-5", auth: { mode: "env" }, envAllow: ["ANTHROPIC_API_KEY"], permission: "workspace-write", options: { api: "anthropic", keyEnv: "ANTHROPIC_API_KEY" } });
meta.brains = ["fake", "fake-dev", "fake-web", "claude-api"];
log("모델 4: fake · fake-dev · fake-web(시험용) · claude-api(API 직접, 연결 안 됨)");

// ── 4. 프로젝트·저장소·구성원 ──
const mkProject = async (name, mode) => (await S.post("/api/projects", { name, mode })).id;
const P = {
  shop: await mkProject("shop-api", "general"),
  bill: await mkProject("billing-web", "si"),
  ops: await mkProject("shop-ops", "sm"),
};
await S.post("/api/repos", { path: `${REPOS}/shop-api`, name: "shop-api", projectId: P.shop });
await S.post("/api/repos", { path: `${REPOS}/billing-web`, name: "billing-web", projectId: P.bill });
for (const pid of Object.values(P)) await S.put(`/api/projects/${pid}/members/${minji.id}`, { role: "approver" });
await S.put(`/api/projects/${P.shop}/members/${junho.id}`, { role: "viewer" });
await S.put(`/api/projects/${P.ops}/members/${junho.id}`, { role: "viewer" });
meta.projects = { "shop-api": P.shop, "billing-web": P.bill, "shop-ops": P.ops };
const ROOT_SHOP = meta.repos["shop-api"].root;
const ROOT_BILL = meta.repos["billing-web"].root;
log("프로젝트 3: shop-api(개발) · billing-web(SI 개발) · shop-ops(운영 SM, 저장소 없음)");

// ── 5. 예산 — 위임 전에(미설정은 통과 아님). shop-api 한도는 나중에 사용량에 맞춰 조인다 ──
const gBudget = await S.post("/api/budgets", { scope: "global", metric: "runs", window: "day", limit: 30, softPct: 80, hardStop: true });
const sBudget = await S.post("/api/budgets", { scope: "project", scopeId: P.shop, metric: "runs", window: "day", limit: 20, softPct: 70, hardStop: true });
const bBudget = await S.post("/api/budgets", { scope: "project", scopeId: P.bill, metric: "usd", window: "month", limit: 50, softPct: 80, hardStop: false });
meta.budgets = { global: gBudget.id, shop: sBudget.id, billUsd: bBudget.id };
log("예산: 전체 하루 30회 · shop-api 하루 실행 · billing-web 한 달 금액(알림만)");

// ── 6. 에이전트(자동 집기는 끈 채로 — 데몬이 30초마다 스스로 틱을 돈다) ──
const mkAgent = async (b) => S.post("/api/agents", { heartbeatSec: 300, ...b });
const A = {};
A.devLead = await mkAgent({ name: "dev-lead", title: "쇼핑 API 개발 리드", role: "lead", projectId: P.shop, brain: "fake", reviewBrain: "bench-review", instructions: "작은 단위로 나눠 맡기고, 검사·리뷰를 본 뒤 사람에게 결정을 올린다." });
A.backend = await mkAgent({ name: "backend-dev", title: "백엔드 개발", role: "builder", projectId: P.shop, reportsTo: A.devLead.id, brain: "fake-dev", reviewBrain: "bench-review", instructions: "src/ 와 test/ 만 고친다. 시험을 함께 쓴다." });
A.reviewer = await mkAgent({ name: "code-reviewer", title: "코드 리뷰", role: "reviewer", projectId: P.shop, reportsTo: A.devLead.id, brain: "fake", reviewBrain: "bench-review" });
A.qa = await mkAgent({ name: "qa-bot", title: "회귀 시험", role: "qa", projectId: P.shop, reportsTo: A.devLead.id, brain: "fake" });
A.webLead = await mkAgent({ name: "web-lead", title: "청구 화면 리드", role: "lead", projectId: P.bill, reportsTo: A.devLead.id, brain: "fake", reviewBrain: "bench-review" });
A.frontend = await mkAgent({ name: "frontend-dev", title: "프론트 개발", role: "builder", projectId: P.bill, reportsTo: A.webLead.id, brain: "fake-web", reviewBrain: "bench-review" });
A.ops = await mkAgent({ name: "ops-watch", title: "운영 모니터링", role: "ops", projectId: P.ops, reportsTo: A.devLead.id, brain: "fake", instructions: "장애 신호를 모아 이슈로 올리고 원인 후보를 적는다. 서버를 바꾸지 않는다." });
await S.post(`/api/agents/${A.qa.id}/status`, { status: "paused" });
for (const [k, a] of Object.entries(A)) meta.agents[a.name] = a.id;
log("에이전트 7: dev-lead·backend-dev·code-reviewer·qa-bot(멈춤) / web-lead·frontend-dev / ops-watch");

// ── 7. 목표 ──
const G = {};
G.q4 = await S.post("/api/goals", { title: "4분기 결제 전환율 3% 올리기", body: "장바구니 이탈을 줄이고 결제 오류를 없앤다." });
G.coupon = await S.post("/api/goals", { title: "쿠폰·할인 정책 정리", parentId: G.q4.id, body: "중복 할인 규칙을 한 곳으로 모은다." });
G.stable = await S.post("/api/goals", { title: "운영 장애 대응 시간 절반으로", body: "SLA 위반 0건, 첫 응답 30분 안." });
for (const [k, g] of Object.entries(G)) meta.goals[k] = g.id;
log("목표 3(상하 1단)");

// ── 8. 이슈 ──
const W = {};
const mkWork = async (key, b) => (W[key] = await S.post("/api/work", b));
// shop-api — 위임할 것
await mkWork("vip", { projectId: P.shop, title: "VIP 등급 20% 쿠폰 추가", body: "VIP20 쿠폰: 20% 비율 할인, 내림. 시험 추가.", kind: "change", priority: "P2", goalId: G.coupon.id, assigneeAgentId: A.backend.id, labels: ["쿠폰"] });
await mkWork("ship", { projectId: P.shop, title: "5만원 이상 무료 배송 계산", body: "합계 50,000원 이상이면 배송비 0원, 아니면 3,000원.", kind: "task", priority: "P2", goalId: G.q4.id, assigneeAgentId: A.backend.id, labels: ["배송"] });
await mkWork("readme", { projectId: P.shop, title: "README 에 쿠폰 목록 표 추가", body: "운영팀이 볼 수 있게 쿠폰 코드·할인 방식 표.", kind: "task", priority: "P4", assigneeAgentId: A.backend.id, labels: ["문서"] });
await mkWork("round", { projectId: P.shop, title: "비율 쿠폰 반올림 방식 변경", body: "회계팀 요청: 비율 쿠폰 할인액을 올림으로.", kind: "change", priority: "P3", goalId: G.coupon.id, assigneeAgentId: A.backend.id, labels: ["쿠폰", "회계"] });
await mkWork("stack", { projectId: P.shop, title: "쿠폰 중복 적용 막기", body: "한 주문에 쿠폰 하나만.", kind: "task", priority: "P1", goalId: G.coupon.id, assigneeAgentId: A.backend.id, labels: ["쿠폰"] });
await mkWork("hold2", { projectId: P.shop, title: "주문 취소 시 쿠폰 복구", body: "취소된 주문의 쿠폰을 다시 쓸 수 있게.", kind: "task", priority: "P3", assigneeAgentId: A.backend.id });
// shop-api — 목록용
await mkWork("perf", { projectId: P.shop, title: "장바구니 API 응답 300ms 넘는 문제 조사", body: "피크 시간대 p95 가 300ms 를 넘는다.", kind: "task", priority: "P2", goalId: G.q4.id, status: "backlog" });
await mkWork("log", { projectId: P.shop, title: "결제 로그에서 카드번호 가리기 확인", kind: "task", priority: "P1", status: "todo" });
await mkWork("old", { projectId: P.shop, title: "구버전 쿠폰 API(v1) 제거", body: "앱 4.2 이하가 아직 쓴다.", kind: "change", priority: "P4", status: "backlog" });
await mkWork("dup", { projectId: P.shop, title: "장바구니 합계 소수점 오류(중복 등록)", kind: "task", priority: "P3" });
// billing-web
await mkWork("vat", { projectId: P.bill, title: "청구서 부가세 표시 줄 추가", body: "공급가·부가세·합계 세 줄로.", kind: "task", priority: "P2", goalId: G.q4.id, assigneeAgentId: A.frontend.id });
await mkWork("pdf", { projectId: P.bill, title: "청구서 PDF 내려받기 글꼴 깨짐", body: "한글 상호가 □ 로 나온다.", kind: "task", priority: "P2", assigneeAgentId: A.frontend.id });
await mkWork("card", { projectId: P.bill, title: "법인카드 결제 수단 추가", body: "법인카드 BIN 범위로 구분.", kind: "change", priority: "P3", assigneeAgentId: A.frontend.id });
await mkWork("dark", { projectId: P.bill, title: "결제 화면 다크 모드 대비 부족", kind: "task", priority: "P4", status: "backlog" });
// refund 는 마지막에 '진행 중'으로 만든다 — 그 전까지는 백로그(리드가 먼저 집지 않게).
await mkWork("refund", { projectId: P.bill, title: "부분 환불 금액 계산 함수", body: "청구서 줄 단위 부분 환불.", kind: "task", priority: "P3", goalId: G.q4.id, status: "backlog", assigneeAgentId: A.frontend.id });
await mkWork("lint", { projectId: P.bill, title: "청구서 금액 표시 천 단위 쉼표", kind: "task", priority: "P4" });
// shop-ops 는 SM 요청으로 만든다(아래 SI/SM).
for (const [k, w] of Object.entries(W)) meta.work[k] = w.id;
log(`이슈 ${Object.keys(W).length}건 + SM 요청은 뒤에`);

// 손으로 상태 바꾸기
await S.post(`/api/work/${W.dup.id}/transition`, { status: "cancelled" });
await S.post(`/api/work/${W.log.id}/transition`, { status: "blocked" });

// ── 9. 위임(사람이 웹에서 누른 것과 같은 길 — trigger human) ──
async function waitRun(runId, maxMs = 240000) {
  const end = Date.now() + maxMs;
  for (;;) {
    const r = (await S.get(`/api/runs/${runId}`));
    const run = r.run ?? r;
    if (run.status !== "running") return run;
    if (Date.now() > end) throw new Error(`run ${runId} 이 ${maxMs / 1000}초 안에 끝나지 않았어요`);
    await sleep(1000);
  }
}
async function delegate(key, opts = {}) {
  const w = W[key];
  const s = await S.post(`/api/work/${w.id}/delegate`, {});
  const run = opts.noWait ? { id: s.runId, status: s.status } : await waitRun(s.runId);
  meta.delegations[key] = { workId: w.id, runId: s.runId, status: run.status, outcome: run.outcome ?? null, hold: s.hold ?? run.error ?? null, commit: run.refs?.commit ?? null, base: run.refs?.base ?? null, cardIds: run.refs?.cardIds ?? null, checkState: run.refs?.checkState ?? null };
  log(`위임 ${key}: ${run.status} ${run.outcome ?? ""}${run.refs?.checkState ? " · 검사 " + run.refs.checkState : ""}${run.error ? " · " + String(run.error).slice(0, 80) : ""}`);
  return { s, run };
}
const setEdits = (name, edits, extra = {}) => brain(name, name === "fake-dev" ? "시험용 모델(구현)" : "시험용 모델(화면)", { scenario: "edit", edits, ...extra });

const SHOP = `${REPOS}/shop-api`;
const cartSrc = readFileSync(`${SHOP}/src/cart.js`, "utf8");
const cartTest = readFileSync(`${SHOP}/test/cart.test.js`, "utf8");

// (c) VIP 쿠폰 — 끝까지: 후보 → 검사 통과 → 리뷰(지적 없음) → 결정 카드 승인·적용 → merge → push. main 이 움직이므로 맨 먼저.
await setEdits("fake-dev", [
  { path: "src/cart.js", content: cartSrc.replace('MINUS3000: { type: "amount", value: 3000 } };', 'MINUS3000: { type: "amount", value: 3000 }, VIP20: { type: "percent", value: 20 } };') },
  { path: "test/cart.test.js", content: cartTest + `\ntest("VIP20 은 20% 내림", () => {\n  assert.equal(discount(12345, "VIP20"), 2469);\n});\n` },
]);
const dc = await delegate("vip");
async function cardOf(root, run) {
  return S.get(`/api/projects/${P.shop}/repos/${root}/card?head=${run.refs.commit}&base=${run.refs.base}`);
}
function cardBits(st) {
  // 카드 상태 응답에서 답에 필요한 칸만 꺼낸다(모양이 바뀌면 여기서 알린다).
  const card = st.card ?? st;
  const cardId = card.cardId ?? st.cardId ?? card.id;
  const version = card.version ?? card.latest ?? st.version;
  const viewHash = card.viewHash ?? st.viewHash ?? card.hash;
  if (!cardId || !version || !viewHash) throw new Error("카드 상태 모양을 모르겠어요: " + JSON.stringify(st).slice(0, 600));
  return { cardId, version, viewHash };
}
async function answerCard(sess, pid, root, run, answer) {
  const st = await sess.get(`/api/projects/${pid}/repos/${root}/card?head=${run.refs.commit}&base=${run.refs.base}`);
  const b = cardBits(st);
  await sess.post(`/api/projects/${pid}/repos/${root}/card/answer`, { answer, seenViewHash: b.viewHash, cardId: b.cardId, version: b.version, head: run.refs.commit, base: run.refs.base });
  return b;
}
{
  const b = await answerCard(S, P.shop, ROOT_SHOP, dc.run, "approve");
  await S.post(`/api/projects/${P.shop}/repos/${ROOT_SHOP}/card/apply`, { cardId: b.cardId, version: b.version, head: dc.run.refs.commit, base: dc.run.refs.base });
  const gate = await S.get(`/api/projects/${P.shop}/repos/${ROOT_SHOP}/merge-gate?head=${dc.run.refs.commit}&base=${dc.run.refs.base}`);
  const m = await S.post(`/api/projects/${P.shop}/repos/${ROOT_SHOP}/merge`, { head: dc.run.refs.commit, base: dc.run.refs.base, seenGateHash: gate.gateHash ?? gate.hash });
  meta.delegations.vip.merge = m.commit ?? m.result ?? m;
  const pv = await S.try("GET", `/api/projects/${P.shop}/repos/${ROOT_SHOP}/push`);
  if (pv.status === 200 && pv.body.state === "ready") {
    const pu = await S.try("POST", `/api/projects/${P.shop}/repos/${ROOT_SHOP}/push`, { viewHash: pv.body.viewHash });
    meta.delegations.vip.push = pu.status === 200 ? "pushed" : `push 거절 ${pu.status}`;
  } else meta.delegations.vip.push = `미리 보기 ${pv.status} ${pv.body?.state ?? pv.body?.error?.code ?? ""}`;
  await S.post(`/api/work/${W.vip.id}/transition`, { status: "done" });
  log(`(c) 승인·적용·merge·push 끝: ${JSON.stringify(meta.delegations.vip.push)}`);
}
// main 이 움직였다 — 이후 위임은 새 main 위에서. (작업 사본은 merge 커밋을 따라가게 맞춘다 — git status 가 깨끗하게)
gitIn(SHOP, "reset", "-q", "--hard", "main");
const cart2 = readFileSync(`${SHOP}/src/cart.js`, "utf8");
const test2 = readFileSync(`${SHOP}/test/cart.test.js`, "utf8");

// (b) README 표 — 결정 카드 승인 '접수'만(민지가 답함), 적용 안 함.
await setEdits("fake-dev", [{ path: "README.md", content: readFileSync(`${SHOP}/README.md`, "utf8") + "\n## 쿠폰 목록\n\n| 코드 | 방식 | 값 |\n|---|---|---|\n| WELCOME10 | 비율 | 10% |\n| MINUS3000 | 금액 | 3,000원 |\n| VIP20 | 비율 | 20% |\n" }]);
const db = await delegate("readme");
const M = await login(home, "민지");
await answerCard(M, P.shop, ROOT_SHOP, db.run, "approve");
log("(b) 민지가 승인 접수 - 적용 대기");

// (a) 무료 배송 — 결정 카드가 답을 기다린다(리뷰 권고 지적 1).
await setEdits("fake-dev", [
  { path: "src/shipping.js", content: `"use strict";\n// 배송비 - 합계 50,000원 이상이면 무료.\n// TODO: 도서·산간 추가 배송비는 다음 이슈에서\nconst FREE_FROM = 50000;\nconst FEE = 3000;\n\nfunction shippingFee(total) {\n  return total >= FREE_FROM ? 0 : FEE;\n}\n\nmodule.exports = { shippingFee, FREE_FROM, FEE };\n` },
  { path: "test/shipping.test.js", content: `"use strict";\nconst test = require("node:test");\nconst assert = require("node:assert/strict");\nconst { shippingFee } = require("../src/shipping.js");\n\ntest("5만원 이상 무료", () => {\n  assert.equal(shippingFee(50000), 0);\n});\n\ntest("5만원 미만 3천원", () => {\n  assert.equal(shippingFee(49990), 3000);\n});\n` },
]);
await delegate("ship");

// (d) 반올림 변경 — 올림으로 바꾸며 칸 이름을 rate 로 잘못 써서 시험이 깨진다(검사 실패) + 리뷰 필수 지적.
await setEdits("fake-dev", [{ path: "src/cart.js", content: cart2.replace("Math.floor((amount * c.value) / 100)", "Math.ceil((amount * c.rate) / 100)") }]);
await delegate("round");

// 모델이 실패를 보고한 위임 — 이슈는 막힘.
await brain("fake-dev", "시험용 모델(구현)", { scenario: "fail" });
await delegate("stack");

// billing-web: 부가세 표시 — 끝까지 가서 결정 대기(지적 없음).
const BILL = `${REPOS}/billing-web`;
await setEdits("fake-web", [
  { path: "src/invoice.js", content: readFileSync(`${BILL}/src/invoice.js`, "utf8") + `\n// 청구서 화면의 세 줄 표시\nfunction invoiceLines(lines) {\n  const t = invoiceTotal(lines);\n  return [\`공급가 \${t.supply}\`, \`부가세 \${t.vat}\`, \`합계 \${t.total}\`];\n}\n\nmodule.exports.invoiceLines = invoiceLines;\n` },
  { path: "test/lines.test.js", content: `"use strict";\nconst test = require("node:test");\nconst assert = require("node:assert/strict");\nconst { invoiceLines } = require("../src/invoice.js");\n\ntest("세 줄", () => {\n  assert.equal(invoiceLines([{ unitPrice: 1000, qty: 1 }]).length, 3);\n});\n` },
]);
await delegate("vat");

// billing-web: PDF 글꼴 — 모델이 끝났다고 했지만 고친 파일이 없다(이슈 막힘, 원인은 run 에).
await brain("fake-web", "시험용 모델(화면)", { scenario: "ok", reply: "글꼴 설정을 살펴봤어요. 고칠 곳을 찾지 못했어요." });
await delegate("pdf");
// 모두 멈춤 중에 맡긴 위임 — 시작 전에 보류(이슈는 할 일로 남는다). 그 뒤 멈춤을 푼다.
await S.post("/api/heartbeat/estop", { on: true, reason: "결제 장애 대응 중 - 배포·위임 잠시 멈춤" });
W.lint = await S.patch(`/api/work/${W.lint.id}`, { version: W.lint.version, assigneeAgentId: A.frontend.id });
await delegate("lint");
{
  const es = (await S.get("/api/heartbeat")).estop;
  await S.post("/api/heartbeat/estop", { on: false, seenAt: es.at ?? null });
}

// (e) shop-api 예산을 지금 사용량에 맞춰 조여 다음 위임이 '한도 닿음'으로 보류되게 — 사건 + '한도 올리고 재개' 카드가 열린다.
{
  const ov = await S.get("/api/budget");
  const pol = ov.policies.find((p) => p.id === sBudget.id);
  await S.patch(`/api/budgets/${sBudget.id}`, { limit: Math.max(1, pol.used), version: pol.version });
  await brain("fake-dev", "시험용 모델(구현)", { scenario: "ok" });
  await delegate("hold2");
}
// 스크립트(터미널 아님)에서 CLI 로 위임 — 자동(auto)으로 보아 무인 실행 조건에서 보류된다.
{
  const r = node("orbit.mjs", [home, "work", "delegate", W.card.id, "--json"]);
  let j = null;
  try { j = JSON.parse(r.out); } catch { j = { raw: (r.out + r.err).slice(0, 300) }; }
  meta.delegations.card = { workId: W.card.id, via: "cli(auto)", runId: j.runId ?? null, status: j.status ?? null, outcome: j.outcome ?? null, hold: j.hold ?? null };
  log(`위임 card(CLI·자동): ${j.status} ${j.outcome ?? ""} ${String(j.hold ?? "").slice(0, 80)}`);
}

// 진행 중 위임에 쓸 모델 설정은 지금 정해 둔다(뒤에 낼 착수 카드가 fake-web 지문을 담을 수 있어 그 뒤엔 바꾸지 않는다).
// 오래 걸리는 시험용 모델(slow 2시간 — 고친 파일 없이 끝나 결국 막힘). 이슈는 그때까지 '진행 중'.
await brain("fake-web", "시험용 모델(화면)", { scenario: "slow", delayMs: 2 * 3600 * 1000 });

// ── 10. 손으로 리뷰 몇 번(사람이 누른 AI 리뷰 run — 실행 기록을 채운다) + 손 검사 ──
{
  // 결정 카드가 걸린 후보는 건드리지 않는다(새 증거가 생기면 카드가 낡는다) - 사람이 직접 올린 첫 커밋(root..main)을 본다.
  const vat = { commit: meta.repos["billing-web"].head, base: meta.repos["billing-web"].root };
  for (let i = 0; i < 7; i++) {
    const r = await S.try("POST", `/api/projects/${P.bill}/repos/${ROOT_BILL}/review`, { agent: "bench-review", head: vat.commit, base: vat.base });
    if (r.status !== 200) log(`손 리뷰 ${i + 1}: ${r.status} ${r.body?.error?.message ?? ""}`);
  }
  await S.post(`/api/projects/${P.bill}/repos/${ROOT_BILL}/check`, { head: vat.commit, base: vat.base });
}
log("손 리뷰 7번 · 손 검사 1번");

// ── 11. 메모리·handoff ──
const note = (projectId, title, body, kind) => S.post("/api/memory", { projectId, title, body, kind });
const MEM = [
  [P.shop, "쿠폰 할인액은 내림", "회계 기준: 비율 쿠폰 할인액은 원 단위 내림. 올림 요청은 회계팀 합의 전엔 반영하지 않는다.", "fact"],
  [P.shop, "피크 시간대 배포 금지", "매일 11:30~13:30, 19:00~22:00 에는 배포하지 않는다.", "fact"],
  [P.shop, "장바구니 합계 시험 위치", "test/cart.test.js - 쿠폰 시험도 같은 파일에 둔다.", "note"],
  [P.shop, "11월 쿠폰 행사 일정", "11/25~11/30 블랙프라이데이. VIP20 은 행사 전 merge 필요.", "note"],
  [P.bill, "부가세 계산은 서버 기준", "화면에서 다시 계산하지 않는다. 표시만.", "fact"],
  [P.bill, "PDF 글꼴 라이선스", "나눔고딕(OFL) 만 번들 가능.", "note"],
  [P.bill, "청구서 번호 규칙", "INV-YYYYMM-0001 형식, 월마다 1부터.", "fact"],
  [P.ops, "장애 1차 연락", "결제 장애는 민지 → 결제사 기술지원(평일 09~18).", "fact"],
  [P.ops, "주간 점검 체크리스트", "디스크 80% · 인증서 만료 30일 · 백업 성공 여부.", "note"],
  [P.ops, "지난달 SLA 위반 회고", "P1 응답 지연 1건 - 야간 담당 공백. 당번표 만들기로.", "note"],
];
for (const m of MEM) await note(...m);
const putHandoff = async (pid, body) => {
  const cur = await S.get(`/api/handoff/project/${pid}`);
  return S.put(`/api/handoff/project/${pid}`, { body, baseId: cur?.id ?? cur?.current?.id ?? null });
};
await putHandoff(P.shop, "# shop-api 인계\n\n- VIP20 쿠폰 merge 끝(main), 원격 push 끝.\n- 무료 배송(ship) 은 결정 카드 대기 - 도서·산간 배송비는 다음 이슈.\n- 반올림 변경(round) 은 검사 실패 - 회계팀 합의 전엔 진행하지 않음.\n- 예산: 오늘 실행 한도에 닿음. 한도 올리기 카드 확인 필요.\n");
await putHandoff(P.ops, "# shop-ops 당번 인계\n\n- 결제 지연 장애(P1) 원인 조사 중.\n- 고객사 '한빛마트' 월간 보고서 11월분 준비.\n");
log("메모리 10 · handoff 2");

// ── 12. 스킬(켜짐 1 · 제안 1 · 거절 1) ──
const md = (name, desc, body) => `---\nname: ${name}\ndescription: ${desc}\n---\n${body}\n`;
const sk1 = await S.post("/api/skills", { scope: "project", projectId: P.shop, text: md("coupon-change", "쿠폰 규칙을 바꿀 때 지킬 순서", "1. test/cart.test.js 에 시험을 먼저 쓴다\n2. 할인액은 내림\n3. README 쿠폰 표를 함께 고친다") });
const sk2 = await S.post("/api/skills", { scope: "project", projectId: P.bill, text: md("invoice-format", "청구서 금액 표시 규칙", "1. 천 단위 쉼표\n2. 공급가·부가세·합계 세 줄") });
const sk3 = await S.post("/api/skills", { scope: "project", projectId: P.shop, text: md("hotfix-direct", "급할 때 main 에 바로 고치기", "1. 시험 없이 main 에 바로 커밋") });
const skillCard = async (sk) => {
  const id = sk.approval?.id ?? sk.approvalId ?? sk.card?.id;
  if (id) return S.get(`/api/approvals/${id}`);
  const list = (await S.get("/api/approvals?status=open&kind=skill")).approvals;
  return list.find((a) => a.payload?.skillId === (sk.skill?.id ?? sk.id));
};
const answerApproval = async (sess, a, answer, apply) => {
  await sess.post(`/api/approvals/${a.id}/answer`, { answer, seenViewHash: a.viewHash });
  if (apply) await sess.post(`/api/approvals/${a.id}/apply`, {});
};
{
  const c1 = await skillCard(sk1);
  await answerApproval(S, c1, "approve", true);
  const c3 = await skillCard(sk3);
  await answerApproval(S, c3, "reject", true);
  meta.approvals.skillApplied = c1.id;
  meta.approvals.skillRejected = c3.id;
  meta.approvals.skillOpen = (await skillCard(sk2))?.id ?? null;
}
log("스킬 3: coupon-change 켜짐 · invoice-format 제안 · hotfix-direct 거절");

// ── 13. 정기 점검·알림 채널·실행 환경·트래커 ──
await S.post("/api/routines", { projectId: P.shop, agentId: A.devLead.id, kind: "deps", schedule: "0 0 * * 1", enabled: true });
await S.post("/api/routines", { projectId: P.bill, agentId: A.webLead.id, kind: "secrets", schedule: "30 23 * * *", enabled: true });
const ch = orbit("channel", "add", "team-alerts", "--kind", "webhook", "--url", `${loopback(ports.webhook)}/orbit-alerts`, "--cap", "20");
const chId = (ch.match(/(ch[a-z]*-[a-z0-9-]+)/) ?? [])[1] ?? null;
const chList = orbitJson("channel", "list");
const chRow = (chList.channels ?? chList).find?.((c) => c.name === "team-alerts");
if (chRow) orbit("channel", "disable", chRow.id);
meta.other.channel = chRow?.id ?? chId;
let dockerId = null;
try {
  // CLI 는 터미널이 아니면 실행 환경을 바꾸지 않는다 — 웹 API 로.
  const loc = await S.post("/api/exec-locations", { kind: "docker", name: "sandbox-docker", config: { image: "node:22-bookworm-slim", brainNetwork: "none" } });
  dockerId = loc.id;
  if (dockerId) await S.try("POST", `/api/exec-locations/${dockerId}/doctor`, {});
} catch (e) { log("docker 실행 환경 등록 못 함: " + e.message.slice(0, 160)); }
meta.other.docker = dockerId;
try {
  orbit("tracker", "add", "gitlab", "--project", P.bill, "--base-url", loopback(ports.gitlab), "--path", "shop/billing-web", "--auth", "none");
  meta.other.tracker = (await S.get("/api/trackers")).trackers?.[0]?.id ?? null;
} catch (e) { log("트래커 건너뜀: " + e.message.slice(0, 160)); }
log("정기 점검 2 · 알림 채널 1(꺼짐) · docker 1 · 트래커 1");

// ── 14. SI/SM ──
const day = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
const sla = await S.post("/api/sla-policies", { name: "표준 SLA(평일 09-18)", targets: { P1: { respondMin: 30, resolveMin: 240 }, P2: { respondMin: 120, resolveMin: 1440 }, P3: { respondMin: 480, resolveMin: 4320 }, P4: { respondMin: 1440, resolveMin: 10080 } }, businessHours: false, utcOffsetMin: 540 });
const cu1 = await S.post("/api/customers", { name: "한빛마트", contractStart: "2026-01-01", contractEnd: "2026-12-31", contact: "운영팀 김과장", slaPolicyId: sla.id });
const cu2 = await S.post("/api/customers", { name: "그린페이", contractStart: "2026-07-01", contractEnd: "2027-06-30", contact: "개발팀 박대리", slaPolicyId: sla.id });
await S.put(`/api/sism/projects/${P.ops}/customer`, { customerId: cu1.id });
await S.put(`/api/sism/projects/${P.bill}/customer`, { customerId: cu2.id });
meta.sism = { sla: sla.id, customers: { "한빛마트": cu1.id, "그린페이": cu2.id } };
const R = {};
const req = async (k, b) => (R[k] = await S.post("/api/sism/requests", { projectId: P.ops, ...b }));
await req("down", { kind: "incident", priority: "P1", title: "결제 승인 지연(카드사 응답 5초 이상)", body: "11시부터 결제 승인 평균 5.2초. 일부 고객 이중 결제 문의.", reporter: "한빛마트 김과장" });
await req("coupon", { kind: "change", priority: "P2", title: "회원 등급별 쿠폰 노출 순서 변경", body: "VIP 쿠폰을 맨 위로.", reporter: "한빛마트 마케팅팀" });
await req("report", { kind: "inquiry", priority: "P3", title: "10월 정산 리포트 금액 차이 문의", body: "정산 리포트와 PG 정산액이 12,000원 차이.", reporter: "한빛마트 재무팀" });
await req("cert", { kind: "incident", priority: "P2", title: "관리자 페이지 인증서 만료 경고", body: "만료 7일 전 경고 메일.", reporter: "운영 당번" });
for (const [k, r] of Object.entries(R)) meta.work["req-" + k] = r.item?.id ?? r.id;
const rid = (k) => R[k].item?.id ?? R[k].id;
// 기한: 결제 지연은 응답 기한이 이미 지났고(위반), 쿠폰 변경은 곧 닿는다(임박).
const wNow = async (id) => (await S.get(`/api/work/${id}`));
{
  const w1 = await wNow(rid("down"));
  await S.patch(`/api/work/${w1.id}`, { version: w1.version, goalId: G.stable.id, slaRespondBy: new Date(Date.now() - 50 * 60000).toISOString(), slaResolveBy: new Date(Date.now() + 90 * 60000).toISOString() });
  const w2 = await wNow(rid("coupon"));
  await S.patch(`/api/work/${w2.id}`, { version: w2.version, goalId: G.stable.id, slaRespondBy: new Date(Date.now() + 20 * 60000).toISOString() });
  const w3 = await wNow(rid("report"));
  await S.patch(`/api/work/${w3.id}`, { version: w3.version, goalId: G.stable.id });
  await S.post(`/api/work/${rid("report")}/respond`, {});
  // 인증서 경고는 사람이 끝냈다.
  await S.post(`/api/work/${rid("cert")}/respond`, {});
  await S.post(`/api/work/${rid("cert")}/transition`, { status: "done" });
}
// 공수 — shop-ops 는 민지 것만(owner 가 확정 카드 적용), shop-api 는 owner·민지 섞어서(확정 카드 열림).
const T = [
  [P.ops, minji.id, 90, day(-6), rid("report"), "정산 차이 원인 확인"],
  [P.ops, minji.id, 45, day(-5), rid("cert"), "인증서 갱신 일정 조율"],
  [P.ops, minji.id, 120, day(-2), rid("down"), "결제 지연 1차 대응"],
  [P.shop, owner.id, 60, day(-3), W.vip.id, "VIP 쿠폰 결정 카드 검토"],
  [P.shop, minji.id, 30, day(-1), W.ship.id, "무료 배송 정책 확인"],
  [P.bill, minji.id, 50, day(-4), W.vat.id, "부가세 표시 시안 검토"],
];
for (const [projectId, personId, minutes, date, workItemId, n] of T) {
  // 지난 달로 넘어가면 이번 달 확정 범위에서 빠진다 — 이번 달 안의 날짜만.
  const d = date.slice(0, 7) === new Date().toISOString().slice(0, 7) ? date : new Date().toISOString().slice(0, 8) + "01";
  await S.post("/api/time-entries", { projectId, personId, minutes, date: d, workItemId, note: n });
}
const month = new Date().toISOString().slice(0, 7);
const tcOps = await S.post("/api/sism/time-confirm", { projectId: P.ops, month });
await answerApproval(S, tcOps, "approve", true);
meta.approvals.timeConfirmApplied = tcOps.id;
log("SI/SM: SLA 1 · 고객사 2 · 요청 4(위반 1·임박 1·끝 1) · 공수 6(shop-ops 확정)");

// ── 15. 마지막 — 열린 채 남아야 하는 카드(스냅샷이 더 움직이지 않게 맨 끝에) ──
// 착수 카드는 하트비트의 '할 일 집기'만 낸다(API 없음) — billing-web 리드가 자동 집기를 켜고 틱을 돈다.
// 프로젝트에 도는 run 이 있으면 집지 않으므로 진행 중 위임(refund)은 이 뒤에 시작한다.
// 담당 없는 할 일은 리드(web-lead, 모델 fake — 더 바꾸지 않음)가 맡는다.
await mkWork("mail", { projectId: P.bill, title: "청구서 메일 발송 문구 다듬기", body: "제목에 청구 월을 넣는다.", kind: "task", priority: "P1" });
await mkWork("fail", { projectId: P.bill, title: "결제 실패 안내 문구 정리", body: "카드 한도 초과·잔액 부족을 나눠 안내.", kind: "task", priority: "P1", goalId: G.q4.id });
meta.work.mail = W.mail.id;
meta.work.fail = W.fail.id;
await S.patch(`/api/agents/${A.webLead.id}`, { version: (await S.get(`/api/agents/${A.webLead.id}`)).agent.version, autoPickup: true });
async function tickUntilStartCards(n, tries = 8) {
  let starts = [];
  for (let i = 0; i < tries; i++) {
    orbit("heartbeat", "tick");
    await sleep(800);
    starts = (await S.get("/api/approvals?status=open&kind=delegate-start")).approvals;
    if (starts.length >= n) break;
  }
  return starts;
}
let starts = await tickUntilStartCards(1);
log(`착수 카드(1차): ${starts.length}장 ${starts.map((a) => a.title).join(" | ").slice(0, 160)}`);
if (starts.length > 0) {
  // 만료 카드: 착수 카드를 낸 뒤 이슈를 고쳐 낡게 만든다(읽을 때 바로 만료).
  const first = starts[0];
  const wid = first.payload.workItemId;
  const w = await wNow(wid);
  await S.patch(`/api/work/${wid}`, { version: w.version, body: w.body + "\n(요청자가 범위를 다시 정리함)" });
  await S.try("GET", `/api/approvals/${first.id}`);
  meta.approvals.startExpired = first.id;
  starts = await tickUntilStartCards(1);
}
log(`착수 카드(열림): ${starts.length}장 ${starts.map((a) => a.title).join(" | ").slice(0, 160)}`);
meta.approvals.startOpen = starts.map((a) => a.id);
await S.patch(`/api/agents/${A.webLead.id}`, { version: (await S.get(`/api/agents/${A.webLead.id}`)).agent.version, autoPickup: false });

// 진행 중 위임 하나(2시간짜리 시험용 모델) — 이슈는 '진행 중'으로 남는다.
await S.post(`/api/work/${W.refund.id}/transition`, { status: "todo" });
await delegate("refund", { noWait: true });
// 무인 로컬 실행 허용 — billing-web 은 접수만, shop-api 는 열린 채.
const ua1 = await S.post(`/api/projects/${P.bill}/unattended`, { allow: true });
await answerApproval(S, ua1, "approve", false);
const ua2 = await S.post(`/api/projects/${P.shop}/unattended`, { allow: true });
meta.approvals.unattendedAnswered = ua1.id;
meta.approvals.unattendedOpen = ua2.id;
// 공수 확정 — shop-api 는 열린 채.
const tcShop = await S.post("/api/sism/time-confirm", { projectId: P.shop, month });
meta.approvals.timeConfirmOpen = tcShop.id;
// 예산 카드
const raise = (await S.get("/api/approvals?status=open&kind=budget-raise")).approvals;
meta.approvals.budgetRaiseOpen = raise.map((a) => a.id);

// ── 16. 하트비트 한 바퀴(정산·알림) ──
orbit("heartbeat", "tick");

// ── 17. 모니터링(자리) ──
if (MONITOR) {
  if (existsSync(`${BIN}/seed-monitor.mjs`)) {
    const r = node("seed-monitor.mjs", [home], { timeout: 600000 });
    log(`seed-monitor: 종료 ${r.code}`);
    meta.other.monitor = { exit: r.code };
  } else log("--monitor: seed-monitor.mjs 가 아직 없어 건너뜀");
}

// ── 끝: id 표·개수 ──
meta.repos["shop-api"].mainAfter = gitIn(SHOP, "rev-parse", "main");
meta.counts = await counts();
meta.seconds = Number(sec());
meta.complete = true;
mkdirSync(`${ROOT}/homes-meta`, { recursive: true });
writeFileSync(META, JSON.stringify(meta, null, 1));
const c = meta.counts;
console.log(`SEED ${home} ${sec()}s · 프로젝트 ${c.projects} · 에이전트 ${c.agents} · 이슈 ${c.work} · 열린 카드 ${c.openApprovals}(${Object.entries(c.openApprovalsByKind).map(([k, v]) => k + " " + v).join(", ")}) · 결정 대기 ${c.decideWaiting} · 볼 일 ${c.attention} · 실행 ${c.runs} · 알림 ${c.notifications} → ${META}`);
if (requested !== undefined) console.log(JSON.stringify({ daemonPid }));
