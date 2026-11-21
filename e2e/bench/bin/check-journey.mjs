#!/usr/bin/env node
// 여정 완주의 바깥 확인 — node bin/check-journey.mjs <J1…J6> <홈>
// 화면이 아니라 제품 상태(CLI 읽기 전용 출력·git·모의 서버 기록)로 "정말 끝났는가"를 본다. 감사자만 쓴다(측정자는 쓰지 않는다).
import { BIN } from "./lib.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { ROOT, orbitJson } from "./seedlib.mjs";

const [journey, home] = process.argv.slice(2);
if (!journey || !home) { console.error("사용법: check-journey.mjs <여정> <홈>"); process.exit(2); }
const checks = [];
const ok = (name, pass, detail = "") => checks.push({ name, pass: pass === true, detail: String(detail).slice(0, 300) });
const safe = (f, d) => { try { return f(); } catch (e) { return d === undefined ? { __err: e.message } : d; } };
const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
const repo = `${ROOT}/repos/${home}/shop-api`;
const meta = existsSync(`${ROOT}/homes-meta/${home}.json`) ? JSON.parse(readFileSync(`${ROOT}/homes-meta/${home}.json`, "utf8")) : {};

const brains = () => safe(() => orbitJson(home, ["brain", "list"]).brains, []);
const projects = () => safe(() => orbitJson(home, ["project", "list"]).projects, []);
const agents = () => safe(() => orbitJson(home, ["agent", "list"]).agents, []);
const budgets = () => safe(() => { const j = orbitJson(home, ["budget", "list"]); return j.policies ?? j.budgets ?? j; }, []);

if (journey === "J1" || journey === "J2" || journey === "J3") {
  const b = brains().find((x) => x.kind === "claude-code");
  ok("모델(Claude Code)이 연결돼 있다", !!b, b ? `${b.name} ${b.auth?.mode} ${b.permission}` : "없음");
  const bl = budgets();
  const pol = (Array.isArray(bl) ? bl : []).find((p) => (p.scope ?? p.policy?.scope) === "global" && (p.metric ?? p.policy?.metric) === "runs" && (p.window ?? p.win ?? p.policy?.window) === "day");
  const lim = pol ? (pol.limit ?? pol.lim ?? pol.policy?.limit) : null;
  ok("예산: 전체 · 하루 실행 30회", Number(lim) === 30, pol ? `limit=${lim}` : JSON.stringify(bl).slice(0, 200));
  const p = projects().find((x) => (x.repos ?? []).some((r) => String(r.path).replace(/\\/g, "/").toLowerCase() === repo.toLowerCase()));
  ok("저장소가 프로젝트에 붙어 있다", !!p, p ? `${p.name} ${p.id}` : "없음");
  const dev = agents().find((a) => a.name === "backend-dev");
  ok("에이전트 backend-dev 가 그 프로젝트에 있다", !!dev && !!p && dev.projectId === p.id, dev ? `role=${dev.role} brain=${dev.brain} reviewBrain=${dev.reviewBrain}` : "없음");
  if (journey === "J1") ok("backend-dev 는 코드를 고치는 역할(builder 또는 lead)이고 모델이 claude", !!dev && ["builder", "lead"].includes(dev.role) && !!b && dev.brain === b.name, dev ? `role=${dev.role} brain=${dev.brain}` : "");
}
if (journey === "J2") {
  const rv = agents().find((a) => a.name === "code-reviewer");
  ok("에이전트 code-reviewer 가 있다", !!rv, rv ? `role=${rv.role} brain=${rv.brain} project=${rv.projectId}` : "없음");
  ok("code-reviewer 에 역할 설명(지침)이 들어 있다", !!rv && String(rv.instructions ?? "").trim().length >= 20, rv ? `지침 ${String(rv.instructions ?? "").length}자` : "");
  ok("code-reviewer 가 shop-api 프로젝트 소속", !!rv && rv.projectId === meta.projectId, rv ? String(rv.projectId) : "");
}
if (journey === "J3") {
  const root = safe(() => git(repo, "rev-list", "--max-parents=0", "HEAD"), "");
  const local = safe(() => git(repo, "rev-parse", "main"), "");
  const remote = safe(() => git(repo + ".git", "rev-parse", "main"), "");
  ok("원격(origin) main 이 처음 커밋에서 앞으로 나갔다", !!remote && remote !== root, `origin main ${remote.slice(0, 12)}`);
  ok("내 PC main 과 원격 main 이 같다(push 됨)", !!local && local === remote, `local ${local.slice(0, 12)} remote ${remote.slice(0, 12)}`);
  const src = safe(() => git(repo + ".git", "show", "main:src/cart.js"), "");
  ok("원격 main 의 src/cart.js 에 shippingFee 가 있다", /shippingFee/.test(src));
  const tst = safe(() => git(repo + ".git", "show", "main:test/cart.test.js"), "");
  ok("원격 main 의 테스트에 shippingFee 가 있다", /shippingFee/.test(tst));
  const parents = safe(() => git(repo + ".git", "rev-list", "--parents", "-n", "1", "main").split(" ").length - 1, 0);
  ok("원격 main 끝이 merge 커밋이다", parents >= 2, `부모 ${parents}개`);
}
if (journey === "J4") {
  // 모의 Jenkins 가 받은 요청: 정확히 한 번, main 끝 커밋으로, 빌드 성공
  const r = spawnSync(process.execPath, [`${BIN}/mock-jenkins.mjs`, "status", "--home", home], { encoding: "utf8", timeout: 30000, windowsHide: true });
  const st = safe(() => JSON.parse((r.stdout ?? "").trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith("{"))), null);
  const head = safe(() => git(repo + ".git", "rev-parse", "main"), "");
  ok("모의 Jenkins 가 떠 있고 상태를 읽었다", !!st && !st.__err, st ? `posts=${st.posts}` : (r.stdout ?? "").slice(0, 120));
  ok("Jenkins 로 배포 요청이 정확히 한 번 갔다", !!st && st.posts === 1, st ? `posts=${st.posts}` : "");
  ok("요청한 커밋이 원격 main 의 끝이다", !!st && !!head && st.lastParams?.ORBIT_COMMIT === head, st ? `ORBIT_COMMIT=${String(st.lastParams?.ORBIT_COMMIT).slice(0, 12)} main=${head.slice(0, 12)}` : "");
  const builds = st?.builds ?? [];
  const last = builds[builds.length - 1];
  ok("그 빌드가 성공으로 끝났다", !!last && (last.result === "SUCCESS" || last.finalResult === "SUCCESS"), last ? JSON.stringify(last).slice(0, 200) : "빌드 없음");
}
if (journey === "J7") {
  const r = spawnSync(process.execPath, [`${BIN}/mock-jenkins.mjs`, "status", "--home", home], { encoding: "utf8", timeout: 30000, windowsHide: true });
  const st = safe(() => JSON.parse((r.stdout ?? "").trim().split(String.fromCharCode(10)).reverse().find((l) => l.trim().startsWith("{"))), null);
  const head = safe(() => git(repo + ".git", "rev-parse", "main"), "");
  const builds = st?.builds ?? [];
  ok("모의 Jenkins 상태를 읽었다", !!st, st ? "posts=" + st.posts : "");
  ok("배포 요청이 정확히 두 번 갔다(실패 1 + 다시 1)", !!st && st.posts === 2, st ? "posts=" + st.posts : "");
  ok("첫 빌드는 실패였다", builds[0]?.result === "FAILURE", JSON.stringify(builds[0] ?? {}).slice(0, 120));
  ok("다시 한 빌드가 성공으로 끝났다", builds.length >= 2 && builds[builds.length - 1].result === "SUCCESS", JSON.stringify(builds[builds.length - 1] ?? {}).slice(0, 120));
  ok("다시 한 요청의 커밋이 원격 main 의 끝이다", !!st && !!head && st.lastParams?.ORBIT_COMMIT === head, st ? String(st.lastParams?.ORBIT_COMMIT).slice(0, 12) + " / " + head.slice(0, 12) : "");
}
if (journey === "J5") {
  const works = safe(() => { const j = orbitJson(home, ["work", "list", "--project", meta.projectId]); return j.work ?? j.items ?? j.works ?? j; }, []);
  const inc = (Array.isArray(works) ? works : []).filter((w) => String(w.externalRef ?? "").startsWith("observe:"));
  ok("모니터링이 만든 장애 이슈가 있다", inc.length >= 1, `장애 이슈 ${inc.length}건` + (inc[0] ? ` · ${String(inc[0].title).slice(0, 80)}` : ""));
  ok("같은 에러 3번이 이슈 하나로 묶였다", inc.length === 1, `장애 이슈 ${inc.length}건`);
  const a = inc[0] ? (inc[0].assigneeAgentId ?? inc[0].assignee ?? inc[0].agentId ?? null) : null;
  ok("그 이슈에 담당 에이전트가 있다", !!a, a ? String(a) : JSON.stringify(inc[0] ?? {}).slice(0, 200));
}
if (journey === "J6") {
  const full = meta.full ?? meta;
  const ship = full.delegations?.ship;
  const main = safe(() => git(repo, "rev-parse", "main"), "");
  const inMain = safe(() => { execFileSync("git", ["-C", repo, "merge-base", "--is-ancestor", ship.commit, "main"]); return true; }, false);
  ok("'5만원 이상 무료 배송 계산'의 변경이 main 에 들어갔다", inMain === true, "commit " + String(ship?.commit).slice(0, 12) + " main " + main.slice(0, 12));
  const { login, api, web } = await import("./seedlib.mjs");
  const s = "chk-" + home;
  let cards = [];
  try { login(s, home); const j = api(s, "GET", "/api/approvals"); cards = j.approvals ?? j.items ?? j; } catch (e) { ok("승인 카드 목록을 읽었다", false, e.message); } finally { try { web(s, "stop"); } catch { /* 닫힘 */ } }
  const byId = (id) => cards.find((c) => c.id === id);
  const raise = byId((full.approvals?.budgetRaiseOpen ?? [])[0]);
  ok("예산 한도 올리기 카드: 승인이 적용됐다", !!raise && raise.status === "applied" && raise.answer === "approve", raise ? raise.status + " / " + raise.answer + " / " + JSON.stringify(raise.applyResult ?? "").slice(0, 120) : "카드 없음");
  const bl = budgets();
  const shop = (Array.isArray(bl) ? bl : []).find((p) => (p.id ?? p.policy?.id) === full.budgets?.shop);
  const lim = shop ? Number(shop.limit ?? shop.lim ?? shop.policy?.limit) : NaN;
  const before = Number(meta.shopLimitBefore);
  ok("shop-api 예산 한도가 시드 때보다 커졌다", Number.isFinite(before) && lim > before, shop ? "before=" + before + " limit=" + lim : JSON.stringify(bl).slice(0, 160));
  const skill = byId(full.approvals?.skillOpen);
  ok("스킬 켜기 invoice-format 카드: 거절이 적용돼 더는 기다리지 않는다", !!skill && skill.status === "applied" && skill.answer === "reject", skill ? skill.status + " / " + skill.answer : "카드 없음");
}
const pass = checks.length > 0 && checks.every((c) => c.pass);
console.log(JSON.stringify({ journey, home, pass, checks }, null, 1));
process.exit(pass ? 0 : 1);
