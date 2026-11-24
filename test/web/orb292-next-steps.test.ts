// ORB-292 — 막혔을 때 다음 길(UAT44): 버전 충돌만 「새로 읽기」, 막힘 코드는 그 화면, 꺼진 배포 대상·담당 중복·이미 붙은 저장소·트래커 토큰 문구.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import * as concurrent from "../../ui/src/lib/concurrent.ts";
import { codeParts, errorView, nextSteps } from "../../ui/src/lib/plain.ts";
import { deployListId, deployNeed, deployOffId } from "../../ui/src/lib/empty.ts";
import { agentFormWhy } from "../../ui/src/lib/clarify.ts";
import { focusSection } from "../../ui/src/lib/focus-section.ts";
import { ApiError } from "../../ui/src/lib/api.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { createAgent } from "../../src/org/agents.ts";
import { createProject, linkRepo } from "../../src/org/projects.ts";
import { createCustomer, deleteCustomer, linkProjectCustomer } from "../../src/sism/customers.ts";
import { githubProbeOf } from "../../src/tracker/tracker.ts";
import { githubTokenRejected } from "../../src/tracker/github-rest.ts";
import { budgetAdmission } from "../../src/budget/budget.ts";
import { cleanup, memApp } from "./helpers.ts";

after(cleanup);
const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const api = (status: number, code: string, message: string, detail?: unknown) => new ApiError(status, { code, message, detail });

// ── 「새로 읽기」는 버전 충돌에만 (B-12) ──

test("ORB-292 B-12 HOLD 409 에는 「새로 읽기」가 안 붙고 사유 코드의 다음 길 - 예산 미설정은 「예산 정하러 가기」", () => {
  const hold = api(409, "HOLD", "BUDGET_UNSET: 예산 미설정이에요 - 예산 화면에서 한도를 정하거나 무제한으로 정해 주세요", { code: "BUDGET_UNSET" });
  assert.equal(concurrent.isStaleConflict(hold), false, "판정 보류에 새로 읽기를 붙였다");
  assert.deepEqual(concurrent.errorNext(hold), { kind: "go", label: "예산 정하러 가기", href: "#/budget" });
  assert.equal(hold.message.includes("BUDGET_UNSET"), false, "코드 접두가 글에 남았다");
  // 다른 막힘 코드도 다시 읽기가 아니라 그 화면
  assert.deepEqual(concurrent.errorNext(api(409, "HOLD", "ESTOP: 모두 멈춤 중이에요")), { kind: "go", label: "하트비트에서 모두 멈춤 풀기", href: "#/heartbeat" });
  assert.deepEqual(concurrent.errorNext(api(409, "HOLD", "BUDGET_HARD: 한도를 넘었어요")), { kind: "go", label: "예산 보기", href: "#/budget" });
  // 코드도 길도 없는 보류는 단추 없음(지어내지 않는다)
  assert.equal(concurrent.errorNext(api(409, "HOLD", "못 읽음 - 연결을 확인하세요")), null);
  assert.deepEqual(nextSteps("BUDGET_UNSET"), [{ text: "예산 정하러 가기", href: "#/budget" }]);
});

test("ORB-292 B-12 버전 충돌 409 에만 「새로 읽기」 - 먼저 고침·판정 바뀜·본 카드 다름", () => {
  for (const e of [
    api(409, "CONFLICT", "다른 곳에서 먼저 고쳤어요 - 새로 읽고 다시 하세요", { version: 4 }),
    api(409, "CONFLICT", "다른 곳에서 먼저 고쳤어요"),
    api(409, "CONFLICT", "GATE_CHANGED: 화면에서 본 뒤 판정이 바뀌었어요 - 새로 고쳐 다시 확인하세요"),
    api(409, "CONFLICT", "STALE_CARD: 화면에서 본 카드가 지금 이 변경의 카드와 달라요 - 새로 고쳐 다시 확인하세요"),
    api(409, "CONFLICT", "그 사이 정책이 바뀌었어요 - 새로 읽고 다시 하세요"),
    Object.assign(new Error("판정이 바뀌었어요"), { status: 409, code: "GATE_CHANGED" }),
  ]) {
    assert.equal(concurrent.isStaleConflict(e), true, `새로 읽기가 빠졌다: ${e.message}`);
    assert.deepEqual(concurrent.errorNext(e), { kind: "reload" });
  }
});

test("ORB-292 K-42 업무 거절 409(쓰는 곳이 있어 못 지움)에는 「새로 읽기」가 없다", () => {
  for (const m of ["이 고객사에 연결된 요청 2건이 있어 지우지 않아요 - 받은 요청은 보고서가 가리키는 기록이라 지울 수 없으니 고객사를 그대로 두세요", "이 정책을 쓰는 고객사가 1곳 있어요 - 먼저 바꾸세요", "같은 이름의 프로젝트가 있어요: shop"]) {
    const e = api(409, "CONFLICT", m);
    assert.equal(concurrent.isStaleConflict(e), false, m);
    assert.equal(concurrent.errorNext(e), null, m);
  }
});

test("ORB-292 S56 다른 프로젝트를 가리키는 거절은 「그 프로젝트로 가기」", () => {
  const e = api(409, "CONFLICT", "이 저장소는 이미 'shop' 프로젝트에 붙어 있어요 - 한 저장소는 한 프로젝트에만 붙어요. 그 프로젝트에서 써 주세요", { projectId: "prj_1 2" });
  assert.deepEqual(concurrent.errorNext(e), { kind: "go", label: "그 프로젝트로 가기", href: "#/projects/prj_1%202" });
});

test("ORB-292 배선: 실행 단추·양식 제출 실패가 같은 실패 알림(failToast)을 쓴다", () => {
  assert.match(read("ui/src/components/common.tsx"), /\} catch \(e\) \{\n[^\n]*\n\s+failToast\(e\);/);
  // ORB-329 16: 한 칸의 거절(fieldError)만 그 칸 아래로, 나머지는 같은 실패 알림
  assert.match(read("ui/src/components/spec-form.tsx"), /\} catch \(err\) \{\n[^\n]*fieldError\?\.\(err\)[^\n]*\n\s+if \(fe !== null\) setFieldErr\(fe\);\n\s+else failToast\(err\);/);
  const store = read("ui/src/lib/store.ts");
  assert.match(store, /const next = errorNext\(e\);/);
  assert.doesNotMatch(read("ui/src/components/common.tsx"), /isConflictError\(e\) \?/, "모든 409 에 새로 읽기를 붙이는 옛 길이 남았다");
});

// ── 배포 대상 (G-13 · S30) ──

test("ORB-292 G-13 꺼진 대상만 있으면 새로 더하게 이끌지 않고 꺼진 대상을 가리킨다", () => {
  const n = deployNeed(0, 0, 1, "p 1", { offTargets: 2 });
  assert.match(n?.text ?? "", /켜진 배포 대상이 없어요/);
  assert.match(n?.text ?? "", /꺼진 대상을 다시 켜고/);
  assert.doesNotMatch(n?.text ?? "", /아직 배포 대상이 없어요|추가해 주세요/);
  assert.deepEqual(n?.actions, [{ label: "꺼진 대상 보기", href: "#/projects/p%201?deploy=off" }]);
  // 대상이 정말 없을 때만 「배포 대상 추가」
  assert.match(deployNeed(0, 0, 1, "p 1", { offTargets: 0 })?.text ?? "", /아직 배포 대상이 없어요/);
  assert.equal(deployNeed(0, 0, 1, "p 1")?.actions[0]?.label, "배포 대상 추가");
});

test("ORB-292 S30 같은 화면(프로젝트)에서는 주소 대신 그 칸을 펼치고 초점 - '프로젝트 설정에서' 같은 틀린 말 없음", () => {
  const off = deployNeed(0, 0, 1, "p1", { offTargets: 1, here: true });
  assert.deepEqual(off?.actions, [{ label: "꺼진 대상 보기", focus: deployOffId("p1") }]);
  assert.deepEqual(deployNeed(0, 0, 1, "p1", { here: true })?.actions, [{ label: "배포 대상 추가", href: "#/projects/p1?deploy=add" }]);
  assert.deepEqual(deployNeed(0, 1, 1, "p1", { here: true })?.actions, [{ label: "배포 대상 보기", focus: deployListId("p1") }]);
  for (const o of [{}, { here: true }, { offTargets: 1 }]) assert.doesNotMatch(deployNeed(0, 0, 1, "p1", o)?.text ?? "", /프로젝트 설정에서/);
  // 더하거나 켤 수 없는 사람에게는 할 수 없는 단추 대신 누구에게 부탁할지
  const viewer = deployNeed(0, 0, 1, "p1", { offTargets: 1, here: true, manage: false });
  assert.deepEqual(viewer?.actions, []);
  assert.match(viewer?.text ?? "", /관리하는 사람/);
  // 쓸 수 있으면 안내 없음
  assert.equal(deployNeed(1, 1, 1, "p1", { here: true }), null);
  const d = read("ui/src/components/deploy.tsx");
  assert.match(d, /<details id=\{deployOffId\(projectId\)\}/);
  assert.match(d, /here=\{settings\}/);
  assert.match(read("ui/src/components/common.tsx"), /if \(a\.focus\) focusSection\(a\.focus\);/);
});

test("ORB-292 S30 칸으로 가기: 접힌 「배포 대상 추가」를 펼치고, 펼친 뒤 보이는 첫 입력 칸에 초점 - 접히지 않은 칸은 그 칸에", () => {
  const log: string[] = [];
  type Fake = { tagName: string; open?: boolean; offsetParent?: unknown; name: string; kids: Fake[]; summary?: Fake };
  const el = (f: Fake) => ({
    ...f,
    get offsetParent() { return f.offsetParent ?? (details.open ? {} : null); },
    scrollIntoView: () => log.push(`scroll ${f.name}`),
    focus: () => log.push(`focus ${f.name}`),
    querySelector: (sel: string) => (sel === "summary" && f.summary ? el(f.summary) : null),
    querySelectorAll: () => f.kids.map(el),
  });
  const details: Fake = { tagName: "DETAILS", open: false, name: "add", kids: [{ tagName: "INPUT", name: "대상 이름", kids: [] }], summary: { tagName: "SUMMARY", name: "summary", kids: [] } };
  const node = el(details);
  Object.defineProperty(node, "open", { get: () => details.open, set: (v: boolean) => { details.open = v; } });
  const card = el({ tagName: "DIV", name: "card", kids: [{ tagName: "INPUT", name: "토큰", offsetParent: {}, kids: [] }] });
  const doc = { getElementById: (id: string) => (id === "add" ? node : id === "card" ? card : null) };
  focusSection("add", doc);
  assert.equal(details.open, true, "접힌 추가 양식을 펼치지 않았다");
  assert.deepEqual(log, ["scroll add", "focus 대상 이름"], "펼친 양식의 첫 입력 칸에 초점이 가지 않았다");
  log.length = 0;
  focusSection("card", doc);
  assert.deepEqual(log, ["scroll card", "focus card"], "접히지 않은 칸 안의 입력(토큰)으로 초점을 빼앗았다");
  log.length = 0;
  focusSection("없음", doc);
  assert.deepEqual(log, []);
  const deploy = read("ui/src/components/deploy.tsx");
  assert.match(deploy, /<details id=\{deployTargetEditorId\(t\.id\)\}/);
  assert.match(deploy, /const id=deployTargetEditorId\(selectedTargetId\);\s*focusSection\(document\.getElementById\(id\)\?id:"deploy-panel"\);/);
});

// ── 담당 중복 (B-25) ──

test("ORB-292 B-25 만들기 창: 그 프로젝트에 담당이 있으면 미리 막고 다른 역할 길 - 은퇴한 담당은 세지 않는다", () => {
  const agents = [
    { name: "shop-lead", role: "lead", projectId: "p1", status: "active" },
    { name: "old-lead", role: "lead", projectId: "p2", status: "retired" },
    { name: "shop-builder", role: "builder", projectId: "p1", status: "active" },
  ];
  const why = agentFormWhy({ role: "lead", projectId: "p1" }, true, agents);
  assert.match(why ?? "", /이미 담당 shop-lead가 있어요/, "영문 이름도 읽는 소리로 조사(리드, ORB-293)");
  assert.match(why ?? "", /역할을 구현·리뷰 등으로 바꾸면 만들 수 있어요/);
  assert.equal(agentFormWhy({ role: "builder", projectId: "p1" }, true, agents), null);
  assert.equal(agentFormWhy({ role: "lead", projectId: "p2" }, true, agents), null);
  // 묶음 C5: 두뇌를 고르는 이유가 먼저(ORB-312 3 · ORB-320 11), 그다음 담당 자리 이유(agentFormWhy)
  assert.match(read("ui/src/components/create-dialogs.tsx"), /blockWhy: \(v\) => \(d\.brains\.length > 0 && !d\.brains\.some\(\(b\) => b\.name === v\.brain\) \? AGENT_PICK_BRAIN : agentFormWhy\(v, d\.owner === true, d\.agents\)\),/);
});

test("ORB-292 B-25·S56·K-42 서버 거절 문구가 다음 길을 말한다", () => {
  const app = memApp();
  const p = createProject(app, { name: "가게" }, "test");
  createAgent(app, { name: "shop-lead", role: "lead", projectId: p.id }, "test");
  assert.throws(() => createAgent(app, { name: "shop-lead2", role: "lead", projectId: p.id }, "test"), (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT" && /shop-lead/.test(e.message) && /역할을 구현·리뷰 등으로 바꾸면/.test(e.message));
  // 이미 붙은 저장소 — 어느 프로젝트인지 + detail.projectId(화면 「그 프로젝트로 가기」)
  const repo = { rootCommit: "a".repeat(40), localName: "shop", path: "/nonexistent/orb292", hostUrl: null, approvedAt: "2026-11-15T00:00:00Z" };
  linkRepo(app, p.id, repo, "test");
  const q = createProject(app, { name: "다른 곳" }, "test");
  assert.throws(() => linkRepo(app, q.id, repo, "test"), (e: unknown) => e instanceof OrbitError && e.code === "CONFLICT" && e.message.includes("'가게' 프로젝트") && e.detail.projectId === p.id);
  // 고객사 지우기 — 0 인 항목은 말하지 않고, 있는 항목의 다음 길
  const c = createCustomer(app, { name: "고객A" }, "test");
  linkProjectCustomer(app, p.id, c.id, "test");
  assert.throws(() => deleteCustomer(app, c.id, "test"), (e: unknown) => e instanceof OrbitError && /프로젝트 1개/.test(e.message) && !/요청 0건/.test(e.message) && /프로젝트 연결/.test(e.message));
});

test("ORB-292 B-12 예산 미설정 입장 거절 글은 해요체", () => {
  const app = memApp();
  const p = createProject(app, { name: "예산없음" }, "test");
  const a = budgetAdmission(app, { kind: "delegate", trigger: "human", projectId: p.id, agentId: null });
  assert.equal(a.ok, false);
  if (!a.ok) {
    assert.equal(a.code, "BUDGET_UNSET");
    assert.match(a.reason, /예산 미설정이에요 - .*정해 주세요$/);
    assert.doesNotMatch(a.reason, /명시하세요/);
  }
});

// ── 알림·오류 상자·트래커·고객사 잇기 ──

test("ORB-292 S25·S57 알림 글의 `코드` 는 코드 모양 조각으로 - 역따옴표를 글자 그대로 보이지 않는다", () => {
  assert.deepEqual(codeParts("폴더에서 `git init` 하거나 골라 주세요"), [{ text: "폴더에서 ", code: false }, { text: "git init", code: true }, { text: " 하거나 골라 주세요", code: false }]);
  assert.deepEqual(codeParts("역따옴표 없음"), [{ text: "역따옴표 없음", code: false }]);
  assert.deepEqual(codeParts("짝 없는 ` 하나"), [{ text: "짝 없는 ` 하나", code: false }]);
  assert.match(read("ui/src/components/toaster.tsx"), /codeParts\(t\.text\)\.map/);
});

test("ORB-292 Z-27 모양이 틀린 주소도 '찾지 못했어요' + 목록 단추, 에이전트·프로젝트 상세에도 목록 단추", () => {
  const v = errorView(api(400, "BAD_INPUT", "이슈 주소가 올바르지 않아요"));
  assert.equal(v.notFound, true);
  assert.equal(v.title, "찾지 못했어요");
  assert.equal(errorView(api(400, "BAD_INPUT", "제목이 비었어요")).notFound, false);
  assert.match(read("ui/src/pages/org.tsx"), /back=\{\{ text: "에이전트·조직도로", href: "#\/org" \}\}/);
  assert.match(read("ui/src/pages/projects.tsx"), /back=\{\{ text: "프로젝트 목록으로", href: "#\/projects" \}\}/);
});

test("ORB-292 S67·S68 GitHub 토큰 거절은 가져오기·연결 확인이 같은 한 문장 - 단추 이름을 박지 않고, 같은 말은 한 줄만", () => {
  const probe = githubProbeOf("o/r", "token", { ok: true }, { ok: false, status: 401 }, "2026-11-15T00:00:00Z");
  assert.equal(probe.message, githubTokenRejected(401));
  assert.doesNotMatch(probe.message, /「바꾸기」|「넣기」/);
  assert.match(read("src/tracker/github-rest.ts"), /res\.status === 401 \|\| res\.status === 403 \? githubTokenRejected\(res\.status\)/);
  const trackers = read("ui/src/pages/trackers.tsx");
  assert.match(trackers, /t\.lastGithubProbe\?\.ok === false \? t\.lastGithubProbe\.message : null/);
  assert.match(trackers, /syncFailed && \(syncError\?\.text !== failure \|\| syncCode\) && <p role="status"/);
  assert.match(trackers, /syncError\?\.text === failure \? "가져오기 원인 코드"/);
});

test("ORB-292 S49 「고객사에 잇기」는 그 요청의 프로젝트를 골라 둔다", () => {
  const s = read("ui/src/pages/sism.tsx");
  assert.match(s, /href=\{`#\/sism\?tab=customers\$\{r\.projectId \? `&project=\$\{enc\(r\.projectId\)\}` : ""\}`\}/);
  assert.match(s, /const \[pid, setPid\] = useQueryState\("project", ""\);/);
});
