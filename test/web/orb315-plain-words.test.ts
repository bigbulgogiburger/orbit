// ORB-315 — 문장 속 영어 원값·내부 코드·UTC/ISO 시각. 같은 상태는 모든 화면에서 같은 이름표(PASS → 검사 통과), 시각은 format.ts 한 꼴,
// 코드는 문장에서 빼고(필요하면 작은 표지), 명령 틀 카드 본문은 사람이 읽는 줄 + 명령 틀 화면으로 가는 길.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import { requestUnattendedLocal } from "../../src/approvals/kinds.ts";
import { saveBrain } from "../../src/brains/index.ts";
import { CHECK_CONDITION_NOTE, proposeDelegateStart, startStaleReason } from "../../src/delegate/index.ts";
import { templateCardBody } from "../../src/observe/template-card.ts";
import { templateInstructions } from "../../src/observe/template-draft-format.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addRepo, createProject } from "../../src/org/projects.ts";
import { createWork, transitionWork } from "../../src/org/work.ts";
import { recordRun } from "../../src/memory/memory.ts";
import { diagnosisPrompt } from "../../src/observe/operations.ts";
import type { Run } from "../../src/org/runs.ts";
import { subjectText } from "../../ui/src/lib/card-text.ts";
import { localizeTimes } from "../../ui/src/lib/format.ts";
import { heldToast } from "../../ui/src/lib/plain.ts";
import { candidateText, runLine, storedSummaryText, summaryBesideHead } from "../../ui/src/lib/run-text.ts";
import { initRepo, projectFiles, tapScript } from "../runner/helpers.ts";
import { cleanup, memApp } from "./helpers.ts";

after(cleanup);
const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const UTC_DAY = "창이 끝나는 2026-11-16 0시(UTC)에 풀려요";

test("ORB-315 1 착수 카드: 후보 검사 고지에 영어 사유 코드가 문장 속에 없다", () => {
  assert.doesNotMatch(CHECK_CONDITION_NOTE, /[a-z]+_[a-z_]+|\(no_/);
  assert.match(CHECK_CONDITION_NOTE, /둘 다 없으면 후보를 검사하지 않고 보류한 뒤 알려요\.$/);
});

test("ORB-315 2 착수 카드: 이슈를 백로그로 옮겨 낡은 이유는 한국어 상태 이름 - todo·backlog 원값이 없다", () => {
  const app = memApp();
  const { dir } = initRepo(projectFiles(tapScript({ pass: 1 })));
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  saveBrain(app, { name: "fake-edit", kind: "fake", permission: "workspace-write", timeoutSec: 10, inactivitySec: 10, options: { scenario: "edit" } }, "test");
  createAgent(app, { name: "card-lead", projectId: project.id, role: "lead", brain: "fake-edit" }, "test");
  const work = createWork(app, { projectId: project.id, title: "한 줄 추가" }, "test");
  const card = proposeDelegateStart(app, { workItemId: work.id, actor: "test" }).approval!;
  transitionWork(app, work.id, "backlog", "test");
  const why = startStaleReason(app, card.payload, { checkBase: false }) ?? "";
  assert.equal(why, "이슈가 '백로그' 상태로 바뀌어 더는 할 일이 아니에요");
  assert.doesNotMatch(why, /todo|backlog/);
});

test("ORB-315 3 위임 기록: 검사 결과는 실행 기록과 같은 이름표(검사 통과) - 이슈 상세도 같은 함수를 쓴다", () => {
  const summary = "후보 2c4e94be7a49 · 검사 PASS · 결정 카드 v1";
  assert.equal(candidateText(summary), "후보 2c4e94be7a49 · 검사 통과 · 결정 카드 v1");
  assert.equal(candidateText(summary), runLine({ kind: "delegate", status: "succeeded", summary }).text, "이슈 상세와 실행 기록의 말이 다르다");
  assert.equal(candidateText("결정 카드를 만들지 못했어요"), "결정 카드를 만들지 못했어요");
  assert.match(read("ui/src/pages/work.tsx"), /plainText\(r\.error \?\? candidateText\(r\.summary \?\? ""\)\)/);
});

test("ORB-315 6 Z-31: 실행 기록 줄·보류 토스트·예산 화면의 예산 창 끝은 이 PC 시각 - '0시(UTC)' 원문이 없다", () => {
  const held = { kind: "delegate", status: "held", outcome: "admission:BUDGET_HARD", summary: `예산 한도에 닿아 멈춰 있어요 - ${UTC_DAY}`, error: `BUDGET_HARD: 예산 한도 - ${UTC_DAY}` };
  const l = runLine(held);
  assert.doesNotMatch(l.text, /UTC/);
  assert.doesNotMatch(l.reason ?? "", /UTC/);
  assert.doesNotMatch(heldToast(`BUDGET_HARD: 계속 멈춤으로 정했어요 - ${UTC_DAY}`).text, /UTC/);
  assert.match(read("ui/src/pages/budget.tsx"), /localizeDayStarts\(keptNote\)/);
});

test("ORB-315 7 명령 템플릿 시험 결과: 건너뜀은 '건너뜀'만, 시험 전 글은 카드 상태로 가르고, 결과 머리 시각은 한 꼴", () => {
  const src = read("ui/src/pages/observe-template.tsx");
  assert.doesNotMatch(src, /skipped · 건너뜀/);
  assert.match(src, /applied \? "아직 시험 읽기를 하지 않았어요\. 위의 「시험 읽기」를 누르세요\." : "아직 시험 읽기를 하지 않았어요\. 먼저 카드를 승인·적용하세요\."/);
  assert.match(src, /applied=\{!notApplied\}/);
  assert.match(src, /\{localStamp\(report\.at\)\}/);
  assert.doesNotMatch(src, /\{report\.at\} ·/);
});

test("ORB-315 8 명령 템플릿 고정 카드: 본문은 사람이 읽는 줄(JSON 원문·영어 키·true 없음)이고, 카드 화면에 명령 템플릿 화면으로 가는 길이 있다", () => {
  const body = templateCardBody("aws", ["logs", "filter-log-events", "--log-group-name", "my group", "--start-time", "⟨start⟩"], "299caef9", { items: [{ rule: "program", ok: true, reason: "셸 없는 진입점 고정" }] });
  assert.doesNotMatch(body, /[{}]|"program"|\btrue\b|"argv"/);
  assert.match(body, /^실행 파일: aws$/m);
  assert.match(body, /^4\. "my group"$/m, "공백 든 인자의 경계가 보이지 않는다");
  assert.match(body, /^고정 해시: 299caef9$/m);
  assert.match(body, /^- ✓ 실행 파일 · 셸 없는 진입점 고정$/m); // 규칙 키(program) 대신 이름(ORB-327 ⑩)
  // Codex r1: 서로 다른 인자가 같게 보이면 안 된다 — 빈 값·따옴표 두 글자·별표(본문 굵게 해석)·역슬래시
  const tricky = ["", '""', "a**b**", "a\\b", "x y"];
  const lines = templateCardBody("aws", tricky, "h", { items: [] }).split("\n").filter((l) => /^\d+\. /.test(l)).map((l) => l.replace(/^\d+\. /, ""));
  assert.equal(new Set(lines).size, tricky.length, `인자 표시가 겹친다: ${JSON.stringify(lines)}`);
  for (const [i, l] of lines.entries()) {
    assert.doesNotMatch(l, /\*\*/, "별표가 본문 굵게로 먹힌다");
    assert.equal(JSON.parse(l.replace(/\\u002a/g, "*")), tricky[i], "표시에서 원래 인자를 되살릴 수 없다");
  }
  assert.match(read("src/observe/template-card.ts"), /body: templateCardBody\(payload\.program\.exe, argvPreview, hash, payload\.check\)/);
  const approvals = read("ui/src/pages/approvals.tsx");
  assert.match(approvals, /a\.kind === "observe-template" && typeof a\.payload\?\.sourceId === "string"[^]*?href=\{`#\/observe\?source=\$\{enc\(a\.payload\.sourceId\)\}`\}/);
});

test("ORB-315 2 끝난 카드: 추천 상자는 아직 답을 받는 카드에만", () => {
  const s=read("ui/src/pages/approvals.tsx"); const at=s.indexOf('{isOpen && <section id="answer-card" tabIndex={-1} aria-label="답하기"'); assert.ok(at>0); const answers=s.slice(at,s.indexOf('</section>}',at)); assert.match(answers, /answerOptions\(a\.options, a\.recommend, /); assert.equal(s.split("answerOptions(").length - 1, 1, "답하기 구역 밖에서도 추천을 그린다"); assert.match(read("ui/src/components/card-answers.tsx"), /recommend === o\.answer && <Tone/);
});

test("ORB-315 9 명령 템플릿: Windows 진입점 안내는 Windows 데몬일 때만(세션 platform) · 만들기 대화 AI 답은 해요체 지시", () => {
  const src = read("ui/src/pages/observe-template.tsx");
  assert.match(src, /const windows = platform === "win32";/);
  assert.match(src, /<ReadOnlyCloudHelp guides=\{guides\} platform=\{session\?\.platform\} \/>/);
  assert.match(read("ui/src/pages/observe-cloud-add.tsx"), /<ReadOnlyCloudHelp guides=\{q\.data\.cliGuides\} platform=\{session\?\.platform\} \/>/);
  for (const [cloud, auth] of [["aws", "cli-login"], ["azure", "cli-login"], ["ncp", "keys"]] as const)
    assert.match(templateInstructions(cloud, auth, "darwin"), /사람에게 보이는 말\(ask·notes\)은 해요체로 쓴다/, `${cloud} 지시에 해요체가 없다`);
});

test("ORB-315 5 Z-34 용어: worktree·tree 는 괄호 풀이, '사전 검사(ESTOP…)' 대신 쉬운 말, 테마 이름은 메뉴와 ⌘K 가 같다", () => {
  const app = memApp();
  const p = createProject(app, { name: "용어" }, "test");
  assert.match(requestUnattendedLocal(app, p.id, true, "test").body, /worktree 는 보안 샌드박스가 아니에요/);
  const work = read("ui/src/pages/work.tsx");
  assert.doesNotMatch(work, /[^(]worktree 는 보안/);
  assert.match(work, /변경 내용\(tree\) <IdChip id=\{tree\}/);
  assert.doesNotMatch(read("src/delegate/delegate.ts"), /사전 검사\(ESTOP/);
  const store = read("ui/src/lib/store.ts");
  assert.match(store, /THEME_LABEL: Readonly<Record<Theme, string>> = \{ system: "시스템 테마 따라가기", light: "밝은 테마", dark: "어두운 테마" \}/);
  const topbar = read("ui/src/components/topbar.tsx");
  assert.match(topbar, /label: THEME_LABEL\.dark/);
  assert.doesNotMatch(topbar, /"어둡게"|"밝게"/);
  // ⌘K 는 이름을 글자 그대로 둔다(ORB-267 시험이 보이는 이름을 읽는다) — 그 글자가 메뉴의 THEME_LABEL 과 같아야 한다
  const palette = read("ui/src/components/command-palette.tsx");
  for (const [icon, label] of [["Sun", "밝은 테마"], ["Moon", "어두운 테마"], ["Monitor", "시스템 테마 따라가기"]])
    assert.match(palette, new RegExp(`<${icon} \\/> ${label}\n`), `⌘K '${label}' 이 메뉴 이름과 다르다`);
});

// ── UAT45 재확인 덧붙임(이슈 댓글) ──

test("ORB-315 재확인 T069: 위임 막힘 글의 이슈 상태는 한국어 이름표 - todo·backlog 원값이 없다", () => {
  const work = read("ui/src/pages/work.tsx");
  assert.match(work, /`'할 일' 상태일 때만 위임할 수 있어요 - 지금은 '\$\{WORK\[w\.status\]\?\.text \?\? "다른"\}' 상태예요\.` \/\/ GUARD:orb315-todo-word/);
  assert.doesNotMatch(work, /'todo' 상태일 때만/);
});

test("ORB-315 재확인 T073: 위임 기록은 오류와 요약을 둘 다 보이고, 카드가 없어도 후보 커밋이 있으면 저장소에서 볼 길이 있다", () => {
  const work = read("ui/src/pages/work.tsx");
  assert.match(work, /const besideHead = r\.error && r\.summary \? summaryBesideHead\(candidateText\(r\.summary\), outcomeText\(r\.outcome\)\) : null;/);
  assert.match(work, /\{besideHead !== null && <p[^>]*>\{localizeDayStarts\(besideHead\)\}<\/p>\}/);
  // Codex d2: 머리와 앞머리만 같으면 뒤 설명은 남긴다 — 같은 말만 빼고, 다른 말은 그대로
  assert.equal(summaryBesideHead("사전 검사에서 막혔어요 - 이슈는 할 일로 남아요", "사전 검사에서 막혔어요"), "이슈는 할 일로 남아요", "뒤 설명까지 숨겼다");
  assert.equal(summaryBesideHead("사전 검사에서 막혔어요", "사전 검사에서 막혔어요 - 예산"), null, "같은 말을 두 번 보인다");
  assert.equal(summaryBesideHead("후보 브랜치는 남아 있어요", "검사 직전 보류"), "후보 브랜치는 남아 있어요");
  assert.equal(summaryBesideHead("사전 검사에서 막혔어요요약", "사전 검사에서 막혔어요"), "사전 검사에서 막혔어요요약", "낱말 중간에서 잘랐다");
  assert.match(work, /const candidateHref = cards\.length === 0 && r\.status !== "running" \? rangeHref : null; \/\/ GUARD:orb315-candidate-link/);
  assert.match(work, /\{candidateHref !== null && \([^]*?href=\{candidateHref\}[^]*?저장소에서 후보 변경 보기/);
});

test("ORB-315 재확인 T048: 승인 기록 '대상'은 원문 id 대신 이름 - 아는 조각만 바꾸고 원문은 풍선으로", () => {
  const names: Record<string, string> = { "prj-abc": "주문 앱", "agt-1": "dev-lead" };
  assert.equal(subjectText("prj-abc:2026-11", (id) => names[id]), "주문 앱 · 2026-11");
  assert.equal(subjectText("agt-1", (id) => names[id]), "dev-lead");
  assert.equal(subjectText("work-zz", (id) => names[id]), "work-zz", "모르는 id 를 지어냈다");
  // ORB-326: 화면은 종류별 이름 조각(subjectParts)으로 그린다 — 원문은 여전히 풍선(title)
  assert.match(read("ui/src/pages/approvals.tsx"), /\[a\.kind === "deploy" \? "배포 번호" : "결정 대상", <SubjectLine a=\{a\} \/>\]/);
  const page = read("ui/src/pages/approvals.tsx");
  const subject = page.slice(page.indexOf("function SubjectLine("), page.indexOf("function CardState("));
  assert.match(subject, /const parts = subjectParts\(a, nameOf\);/);
  assert.match(subject, /const shown = a\.kind === "deploy" && parts\.some\(\(p\) => p\.id\) \? parts\.filter\(\(p\) => p\.id\) : parts;/);
  assert.match(subject, /title=\{a\.subjectKey\}>\s*\{shown\.map\(/);
  assert.match(subject, /p\.id \? <IdChip id=\{p\.text\} \/> : <span[^>]*>\{p\.text\}<\/span>/);
});

test("ORB-315 재확인 S090: 실행 메모리 줄의 결과는 이름 - candidate·admission 코드·코드 한 줄 요약이 원값으로 남지 않는다", () => {
  const app = memApp();
  const p = createProject(app, { name: "메모리" }, "test");
  const base = { agentId: null, projectId: p.id, workItemId: null, kind: "delegate", brain: null, error: null, leaseUntil: null, bootId: null, pid: null, usage: null, costUsd: null, costStatus: "none", sessionKey: null, refs: {}, logPath: null, startedAt: new Date().toISOString(), endedAt: new Date().toISOString() };
  recordRun(app, { ...base, id: "run-a", status: "succeeded", outcome: "candidate", summary: "후보 2c4e94be7a49 · 검사 통과" } as unknown as Run);
  recordRun(app, { ...base, id: "run-b", status: "held", outcome: "admission:BUDGET_HARD", summary: "예산 한도에 닿아 멈춰 있어요" } as unknown as Run);
  recordRun(app, { ...base, id: "run-c", kind: "deploy", status: "succeeded", outcome: "deploy-succeeded", summary: "JENKINS_SUCCESS_APP_PENDING" } as unknown as Run);
  const row = (ref: string) => app.db.prepare("SELECT title, body FROM memories WHERE ref = ? AND kind = 'run'").get(ref) as { title: string; body: string };
  assert.match(row("run-a").body, /결과: 후보 준비됨/);
  assert.match(row("run-b").body, /결과: 시작 조건에 막힘\(예산 한도\)/);
  assert.match(row("run-c").title, /: Jenkins 빌드 성공\(앱 확인은 따로\)$/);
  for (const ref of ["run-a", "run-b", "run-c"]) assert.doesNotMatch(row(ref).body.split("\n")[0]!, /결과: [a-z]+[-:_]|결과: [A-Z_]{4,}/, `${ref} 결과가 원값이다`);
});

test("ORB-315 재확인: 메모리 결정 줄 '적용: <ISO> - 설명'도 이 PC 시각으로 바꾸고 설명은 그대로", () => {
  const line = "적용: 2026-11-15T09:30:00.000Z - 배포 승인을 적용했어요";
  const out = localizeTimes(line);
  assert.doesNotMatch(out, /T09:30:00/, "꼬리 붙은 줄의 ISO 시각을 그대로 뒀다");
  assert.match(out, /^적용: .+ - 배포 승인을 적용했어요$/);
  assert.match(read("ui/src/pages/memory.tsx"), /\{localizeTimes\(view\.text\)\}/); // ORB-320 memoryBodyView 를 거친 글에
});

test("ORB-315 재확인: 진단 지시는 AI 답을 해요체로 - Orbit 이 덧붙이는 말과 말투가 같다", () => {
  assert.match(read("src/observe/operations.ts"), /"summary 와 action\.reason 은 해요체로 쓴다 — 예: '확인했어요'\('확인했습니다'·'확인했다'가 아니다\)\.", \/\/ [^\n]*GUARD:orb315-diag-haeyo/);
  assert.equal(typeof diagnosisPrompt, "function");
});

test("ORB-315 재확인: 옛 빌드가 저장한 반말·조사 고정 요약은 지금 말로 - 모르는 글은 그대로", () => {
  assert.equal(storedSummaryText("입장 검사에서 막혔다 — 일감은 할 일로 남는다"), "사전 검사에서 막혔어요 - 이슈는 할 일로 남아요");
  assert.equal(storedSummaryText("스킬 deploy-check v2 을 제안했다 — 승인 카드를 적용해야 켜진다"), "스킬 deploy-check v2를 제안했어요 - 승인 카드를 적용해야 켜져요");
  assert.equal(storedSummaryText("처음 보는 글이다"), "처음 보는 글이다");
  assert.equal(runLine({ kind: "delegate", status: "held", summary: "입장 검사에서 막혔다 — 일감은 할 일로 남는다" }).text.includes("막혔다"), false, "실행 기록 줄이 옛 반말을 그대로 그린다");
});

test("ORB-315 사람별 E-27: 무인 허용 요청 알림은 카드 내부 id 를 글에 붙이지 않고 카드로 가는 단추를 단다", () => {
  const src = read("ui/src/pages/projects.tsx");
  assert.doesNotMatch(src, /효력이 생겨요 \(\$\{a\.id\}\)/, "알림 글 끝에 카드 id 원문이 붙는다");
  assert.match(src, /text: "승인 카드를 만들었어요 - 답하고 적용해야 효력이 생겨요",\s+tone: "ok",\s+action: \{ label: "카드 열기", run: \(\) => go\(`#\/approvals\/\$\{enc\(a\.id\)\}`\) \}/);
});
