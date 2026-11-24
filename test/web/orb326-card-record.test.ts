// ORB-326 — 승인 카드 기록 칸 '대상' 원값·카드 id 어긋남·상태 표지 한 꼴·결과 줄 되풀이·거절 확인창 엇갈림. 고친 것을 되돌리면 여기 단언이 빨개진다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { noticeSummary } from "../../src/delegate/delegate.ts";
import { receiptConfirmText, subjectParts, type SubjectPart } from "../../ui/src/lib/card-text.ts";
import { appliedLineText } from "../../ui/src/lib/decision.ts";
import { ATTENTION, STATE } from "../../ui/src/lib/labels.ts";

const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const names: Record<string, string> = { "prj-mwi1abcd-11111111": "UAT46-scratch-b", "work-mwiezo2o-cf4acc6d": "주문 서버 재시작 필요", "agt-mwi1abcd-22222222": "dev-lead" };
const nameOf = (id: string): string | null => names[id] ?? null;
const shown = (ps: SubjectPart[]): string => ps.map((p) => (p.id ? `[${p.text}]` : p.text)).join(" · ");
const ENGLISH_WORD = /\b(skill|on|off|brain)\b/;

test("ORB-326 1 스킬 켜기 카드 대상: 'skill · skl-…' 대신 '스킬 · 이름 v판'", () => {
  const ps = subjectParts({ kind: "skill-activate", subjectKey: "skill:skl-mwii5x9w-936ee010", title: "스킬 켜기: uat-hello46 v1", payload: { name: "uat-hello46", version: 1 } }, nameOf);
  assert.equal(shown(ps), "스킬 · uat-hello46 v1");
  assert.doesNotMatch(shown(ps), ENGLISH_WORD);
  // 이름을 모르면 지어내지 않고 id 칩으로
  assert.equal(shown(subjectParts({ kind: "skill-activate", subjectKey: "skill:skl-mwii5x9w-936ee010", payload: {} }, nameOf)), "스킬 · [skl-mwii5x9w-936ee010]");
});

test("ORB-326 2 예산 한도 카드 대상: 사건 id 대신 예산 이름·지표, 꼴이 다르면 id 칩", () => {
  const ps = subjectParts({ kind: "budget-raise", subjectKey: "bin-mwii6qmq-84565d40", title: "uat-budget: 예산 한도에 닿았어요 - 실행 횟수 하루", payload: {} }, nameOf);
  assert.equal(shown(ps), "uat-budget · 실행 횟수 하루 멈춤"); // ORB-432: 예산 '사건' → '멈춤'
  assert.equal(shown(subjectParts({ kind: "budget-raise", subjectKey: "bin-mwii6qmq-84565d40", title: "다른 제목", payload: {} }, nameOf)), "예산 멈춤 · [bin-mwii6qmq-84565d40]");
});

test("ORB-326 3 모니터링 행동 카드 대상: 이슈 제목·소스 이름·행동 이름(원문 id 는 아는 이름이 없을 때만 칩)", () => {
  const card = { kind: "observe-action", subjectKey: "work-mwiezo2o-cf4acc6d:obs-mwgez9al-6d927f7f:UAT-restart", title: "e2e-server: UAT-restart 실행할까요?", payload: {} };
  assert.equal(shown(subjectParts(card, nameOf)), "주문 서버 재시작 필요 · e2e-server · UAT-restart");
  assert.equal(shown(subjectParts(card, () => null)), "[work-mwiezo2o-cf4acc6d] · e2e-server · UAT-restart");
});

test("ORB-326 4 배포 카드: 대상 배포 id 는 고정폭 칩, '카드' 줄은 주소와 같은 id 이고 카드 지문은 따로", () => {
  const ps = subjectParts({ kind: "deploy", subjectKey: "dpl-mwif0exa-e0bcab20", title: "app: Jenkins 배포 요청", payload: {} }, nameOf);
  assert.deepEqual(ps, [{ text: "배포" }, { text: "dpl-mwif0exa-e0bcab20", id: true }]);
  const page = read("ui/src/pages/approvals.tsx");
  assert.match(page, /\["카드 번호", <span title=\{a\.id\}><IdChip id=\{a\.id\} \/><\/span>\]/, "'카드' 줄이 주소의 카드 id 가 아니다");
  assert.match(page, /\["같은 요청의 공통 번호", <span title=\{a\.cardId\}><IdChip id=\{a\.cardId\} \/><\/span>\]/);
  assert.doesNotMatch(page, /\["카드 번호", [^\n]*<IdChip id=\{a\.cardId\}/);
  // id 조각은 IdChip(고정폭)으로 그린다
  assert.match(page, /\{p\.id \? <IdChip id=\{p\.text\} \/> : /);
});

test("ORB-326 5·6 무인 허용·착수·기타: 'on' 은 '켜기', 아는 id 는 이름, 모르는 id 는 칩", () => {
  assert.equal(shown(subjectParts({ kind: "unattended-local", subjectKey: "prj-mwi1abcd-11111111:on", payload: { allow: true } }, nameOf)), "UAT46-scratch-b · 켜기");
  assert.equal(shown(subjectParts({ kind: "unattended-local", subjectKey: "prj-mwi1abcd-11111111:off", payload: { allow: false } }, nameOf)), "UAT46-scratch-b · 끄기");
  assert.equal(shown(subjectParts({ kind: "delegate-start", subjectKey: "work-mwiezo2o-cf4acc6d", payload: {} }, nameOf)), "주문 서버 재시작 필요");
  assert.equal(shown(subjectParts({ kind: "delegate-start", subjectKey: "work-mwieoywj-80c271f5", payload: {} }, nameOf)), "[work-mwieoywj-80c271f5]");
  // 일감 목록에 없으면 카드 제목에서 일감 제목을 빌린다
  assert.equal(shown(subjectParts({ kind: "delegate-start", subjectKey: "work-mwieoywj-80c271f5", title: "orbit-e2e-app: 'UAT46 주문 조회 API 404'를 dev-lead 에게 위임할까요?", payload: {} }, nameOf)), "UAT46 주문 조회 API 404");
  assert.equal(shown(subjectParts({ kind: "time-confirm", subjectKey: "prj-mwi1abcd-11111111:2026-11", payload: {} }, nameOf)), "UAT46-scratch-b · 2026-11");
  assert.equal(shown(subjectParts({ kind: "heartbeat-stuck", subjectKey: "prj-mwi1abcd-11111111:agt-mwi1abcd-22222222:hin-mwi1abcd-33333333", payload: {} }, nameOf)), "UAT46-scratch-b · dev-lead · [hin-mwi1abcd-33333333]");
  assert.equal(shown(subjectParts({ kind: "brain-permission", subjectKey: "brain:claude-main:workspace-write", payload: {} }, nameOf)), "모델 · claude-main · 작업공간 쓰기");
  assert.equal(shown(subjectParts({ kind: "observe-template", subjectKey: "tpl-mwi1abcd-44444444", title: "aws-prod: 명령 템플릿 v2 고정", payload: {} }, nameOf)), "aws-prod · 명령 템플릿 v2");
  for (const k of ["skill-activate", "unattended-local", "brain-permission"]) {
    const key = k === "skill-activate" ? "skill:skl-a1b2c3d4" : k === "unattended-local" ? "prj-mwi1abcd-11111111:on" : "brain:x:workspace-write";
    assert.doesNotMatch(shown(subjectParts({ kind: k, subjectKey: key, payload: {} }, nameOf)), ENGLISH_WORD, `${k} 대상에 영어 종류 낱말이 남았다`);
  }
  assert.deepEqual(subjectParts({ kind: "deploy", subjectKey: "", payload: {} }, nameOf), []);
});

test("ORB-326 7 홈 '적용 대기' 표지는 승인 화면과 같은 꼴, 새 알림 본문은 '검사 PASS' 대신 '검사 통과'", () => {
  assert.equal(ATTENTION.apply!.sym, STATE.ANSWERED!.sym);
  assert.equal(ATTENTION.apply!.label, STATE.ANSWERED!.text);
  assert.notEqual(ATTENTION.apply!.sym, "✓", "적용 전 카드에 성공 기호(✓)");
  assert.equal(noticeSummary("후보 9cc69ce4e4ff · 검사 PASS · 결정 카드 v1"), "후보 9cc69ce4e4ff · 검사 통과 · 결정 카드 v1");
  assert.equal(noticeSummary("후보 9cc69ce4e4ff · 검사 FAILED · 리뷰 있음 · 결정 카드 v2"), "후보 9cc69ce4e4ff · 검사 실패 · 리뷰 있음 · 결정 카드 v2");
  assert.equal(noticeSummary("후보 9cc69ce4e4ff · 검사 WEIRD"), "후보 9cc69ce4e4ff · 검사 WEIRD", "모르는 코드를 지어냈다");
  assert.match(read("src/delegate/delegate.ts"), /`후보가 준비됐어요: \$\{w\.title\}`, `\$\{noticeSummary\(o\.summary\)\}\. /);
});

test("ORB-326 8 적용된 카드 결과 줄: 표지가 말한 답 이름(켜기·한도 올리고 재개)을 되풀이하지 않고 괄호 덧말만", () => {
  const skill = [{ answer: "approve", label: "켜기" }];
  assert.equal(appliedLineText({ answer: "approve", options: skill, applyResult: "스킬 uat-hello46 v1을 켰어요" }, true), "스킬 uat-hello46 v1을 켰어요");
  const budget = [{ answer: "approve", label: "한도 올리고 재개(새 한도: 1회)" }];
  const line = appliedLineText({ answer: "approve", options: budget, applyResult: "한도를 올렸어요" }, true);
  assert.equal(line, "새 한도: 1회 · 한도를 올렸어요");
  assert.doesNotMatch(line, /한도 올리고 재개/);
});

test("ORB-326 9·10 거절 접수 확인창: '효력이 생겨요' 와 '효과는 없어요' 가 엇갈리지 않는다", () => {
  const t = receiptConfirmText("reject", "거절로 기록합니다. 효과는 없습니다.");
  assert.equal(t, "접수만으로는 아직 확정이 아니에요 - '적용'을 눌러야 거절이 확정돼요. 거절로 기록해요. 이 카드의 요청은 실행하지 않아요."); // ORB-432: '효과는 없어요' 대신 무엇을 안 하는지
  assert.doesNotMatch(t, /효력이|생겨요/);
  // 승인은 그대로 '적용해야 효력이 생겨요'
  assert.match(receiptConfirmText("approve", "접수한 뒤 적용할 때 조건을 다시 확인하고 효과를 냅니다."), /^접수만으로는 효력이 없어요 - '적용'을 눌러야 생겨요\./);
});

test("ORB-326 덧붙임 1 홈 소식: 사람이 받은 카드의 '누가'는 리드가 아니라 카드를 낸 사람", async () => {
  const { memApp, cleanup } = await import("./helpers.ts");
  const { addPerson, createProject } = await import("../../src/org/projects.ts");
  const { createAgent } = await import("../../src/org/agents.ts");
  const { requestUnattendedLocal } = await import("../../src/approvals/kinds.ts");
  const { attention } = await import("../../src/web/attention.ts");
  try {
    const app = memApp();
    const owner = addPerson(app, { name: "주인" }, "t");
    const p = createProject(app, { name: "알파" }, "t");
    createAgent(app, { name: "dev-lead", role: "lead", projectId: p.id }, "t");
    const card = requestUnattendedLocal(app, p.id, true, `person:${owner.id}`);
    const item = (await attention(app, owner)).items.find((i) => i.href === `#/approvals/${card.id}`);
    assert.equal(item?.by, `person:${owner.id}`, "카드를 낸 이가 소식에 실리지 않는다");
  } finally {
    cleanup();
  }
  const home = read("ui/src/pages/home.tsx");
  assert.match(home, /author: authorFor\(dir, i\.projectId, href, i\.by \?\? \(i\.agentId \? `agent:\$\{i\.agentId\}` : undefined\)\),/);
  // 사람이 낸 카드면 리드를 짐작하기 전에 그 사람으로
  assert.match(home, /const who = by \? dir\.actor\(by\) : null;[^\n]*\n\s*if \(who\?\.kind === "person" && who\.id\) return \{ kind: "person", id: who\.id, name: who\.name \};/);
  assert.ok(home.indexOf('if (who?.kind === "person"') < home.indexOf("const lead = dir.leadOf(projectId);"));
  // Orbit(system)이 낸 카드도 리드로 짐작하지 않는다
  assert.match(home, /if \(who\?\.kind === "system"\) return \{ kind: "system" \};/);
  assert.ok(home.indexOf('if (who?.kind === "system")') < home.indexOf("const lead = dir.leadOf(projectId);"));
});
