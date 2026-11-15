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
import { heldToast } from "../../ui/src/lib/plain.ts";
import { candidateText, runLine } from "../../ui/src/lib/run-text.ts";
import { initRepo, projectFiles, tapScript } from "../runner/helpers.ts";
import { cleanup, memApp } from "./helpers.ts";

after(cleanup);
const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");
const UTC_DAY = "창이 끝나는 2026-11-16 0시(UTC)에 풀려요";

test("ORB-315 1 착수 카드: 후보 검사 고지에 영어 사유 코드가 문장 속에 없다", () => {
  assert.doesNotMatch(CHECK_CONDITION_NOTE, /[a-z]+_[a-z_]+|\(no_/);
  assert.match(CHECK_CONDITION_NOTE, /둘 다 없으면 후보를 검사하지 않고 보류한 뒤 알려요\.$/);
});

test("ORB-315 2 착수 카드: 일감을 백로그로 옮겨 낡은 이유는 한국어 상태 이름 — todo·backlog 원값이 없다", () => {
  const app = memApp();
  const { dir } = initRepo(projectFiles(tapScript({ pass: 1 })));
  const project = addRepo(app, { repoDir: dir, actor: "test" });
  saveBrain(app, { name: "fake-edit", kind: "fake", permission: "workspace-write", timeoutSec: 10, inactivitySec: 10, options: { scenario: "edit" } }, "test");
  createAgent(app, { name: "card-lead", projectId: project.id, role: "lead", brain: "fake-edit" }, "test");
  const work = createWork(app, { projectId: project.id, title: "한 줄 더하기" }, "test");
  const card = proposeDelegateStart(app, { workItemId: work.id, actor: "test" }).approval!;
  transitionWork(app, work.id, "backlog", "test");
  const why = startStaleReason(app, card.payload, { checkBase: false }) ?? "";
  assert.equal(why, "일감이 '백로그' 상태로 바뀌어 더는 할 일이 아니에요");
  assert.doesNotMatch(why, /todo|backlog/);
});

test("ORB-315 3 맡기기 기록: 검사 결과는 실행 기록과 같은 이름표(검사 통과) — 일감 상세도 같은 함수를 쓴다", () => {
  const summary = "후보 2c4e94be7a49 · 검사 PASS · 결정 카드 v1";
  assert.equal(candidateText(summary), "후보 2c4e94be7a49 · 검사 통과 · 결정 카드 v1");
  assert.equal(candidateText(summary), runLine({ kind: "delegate", status: "succeeded", summary }).text, "일감 상세와 실행 기록의 말이 다르다");
  assert.equal(candidateText("결정 카드를 만들지 못했어요"), "결정 카드를 만들지 못했어요");
  assert.match(read("ui/src/pages/work.tsx"), /plainText\(r\.error \?\? candidateText\(r\.summary \?\? ""\)\)/);
});

test("ORB-315 6 Z-31: 실행 기록 줄·보류 토스트·예산 화면의 예산 창 끝은 이 PC 시각 — '0시(UTC)' 원문이 없다", () => {
  const held = { kind: "delegate", status: "held", outcome: "admission:BUDGET_HARD", summary: `예산 한도에 닿아 멈춰 있어요 — ${UTC_DAY}`, error: `BUDGET_HARD: 예산 한도 — ${UTC_DAY}` };
  const l = runLine(held);
  assert.doesNotMatch(l.text, /UTC/);
  assert.doesNotMatch(l.reason ?? "", /UTC/);
  assert.doesNotMatch(heldToast(`BUDGET_HARD: 계속 멈춤으로 정했어요 — ${UTC_DAY}`).text, /UTC/);
  assert.match(read("ui/src/pages/budget.tsx"), /localizeDayStarts\(keptNote\)/);
});

test("ORB-315 7 명령 틀 시험 결과: 건너뜀은 '건너뜀'만, 시험 전 글은 카드 상태로 가르고, 결과 머리 시각은 한 꼴", () => {
  const src = read("ui/src/pages/observe-template.tsx");
  assert.doesNotMatch(src, /skipped · 건너뜀/);
  assert.match(src, /applied \? "아직 시험 읽기를 하지 않았어요\. 위의 「시험 읽기」를 누르세요\." : "아직 시험 읽기를 하지 않았어요\. 먼저 카드를 승인·적용하세요\."/);
  assert.match(src, /applied=\{!notApplied\}/);
  assert.match(src, /\{localStamp\(report\.at\)\}/);
  assert.doesNotMatch(src, /\{report\.at\} ·/);
});

test("ORB-315 8 명령 틀 고정 카드: 본문은 사람이 읽는 줄(JSON 원문·영어 키·true 없음)이고, 카드 화면에 명령 틀 화면으로 가는 길이 있다", () => {
  const body = templateCardBody("aws", ["logs", "filter-log-events", "--log-group-name", "my group", "--start-time", "⟨start⟩"], "299caef9", { items: [{ rule: "program", ok: true, reason: "셸 없는 진입점 고정" }] });
  assert.doesNotMatch(body, /[{}]|"program"|\btrue\b|"argv"/);
  assert.match(body, /^실행 파일: aws$/m);
  assert.match(body, /^4\. "my group"$/m, "공백 든 인자의 경계가 보이지 않는다");
  assert.match(body, /^고정 해시: 299caef9$/m);
  assert.match(body, /^- ✓ program · 셸 없는 진입점 고정$/m);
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
  assert.match(read("ui/src/pages/approvals.tsx"), /\{a\.recommend && isOpen && \( \/\/ GUARD:orb315-recommend-open\s+<div className="mt-5">\s+<CardRecommend/);
});

test("ORB-315 9 명령 틀: Windows 진입점 안내는 Windows 데몬일 때만(세션 platform) · 만들기 대화 AI 답은 해요체 지시", () => {
  const src = read("ui/src/pages/observe-template.tsx");
  assert.match(src, /const windows = platform === "win32";/);
  assert.match(src, /<ReadOnlyCloudHelp guides=\{guides\} platform=\{session\?\.platform\} \/>/);
  assert.match(read("ui/src/pages/observe.tsx"), /<ReadOnlyCloudHelp guides=\{guides\} platform=\{session\?\.platform\} \/>/);
  for (const [cloud, auth] of [["aws", "cli-login"], ["azure", "cli-login"], ["ncp", "keys"]] as const)
    assert.match(templateInstructions(cloud, auth, "darwin"), /사람에게 보이는 말\(ask·notes\)은 해요체로 쓴다/, `${cloud} 지시에 해요체가 없다`);
});

test("ORB-315 5 Z-34 용어: worktree·tree 는 괄호 풀이, '입장 검사(ESTOP…)' 대신 쉬운 말, 테마 이름은 메뉴와 ⌘K 가 같다", () => {
  const app = memApp();
  const p = createProject(app, { name: "용어" }, "test");
  assert.match(requestUnattendedLocal(app, p.id, true, "test").body, /후보 작업공간\(worktree\)은 보안 샌드박스가 아니에요/);
  const work = read("ui/src/pages/work.tsx");
  assert.doesNotMatch(work, /[^(]worktree 는 보안/);
  assert.match(work, /변경 내용\(tree\) <IdChip id=\{tree\}/);
  assert.doesNotMatch(read("src/delegate/delegate.ts"), /입장 검사\(ESTOP/);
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
