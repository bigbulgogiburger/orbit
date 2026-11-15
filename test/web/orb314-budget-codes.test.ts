// ORB-314 — 예산 멈춤 안내: 'BUDGET_HARD:'·'admission:' 원문은 본문에서 떼어 작은 표지로, 예산이면 「예산 보기」.
// 관측 원천이 예산으로 막히면 '못 읽음'이 아니라 멈춤 표지, 계속 멈춤 정책은 '창이 끝나면', soft 표지는 쉬운 말, 홈 소식 표지에 기호.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SOURCE_STATE, probeResult, sourceProblem, sourceState } from "../../ui/src/lib/observe.ts";
import { commitText } from "../../ui/src/lib/clarify.ts";
import { heldToast, memoryBodyView } from "../../ui/src/lib/plain.ts";
import { ATTENTION } from "../../ui/src/lib/labels.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const ui = (p: string): string => readFileSync(join(ROOT, "ui", "src", p), "utf8");
const HARD = "BUDGET_HARD: 예산 한도에 닿아 멈춰 있어요(전체 실행 횟수 하루(UTC)) — 승인 카드로 한도를 올리고 재개하세요";

test("ORB-314 H-17 관측 원천 — 예산으로 막히면 표지는 '멈춤(예산)', 경고 글에 코드 접두 없음 + 「예산 보기」 + 코드는 따로", () => {
  const src = { status: "unreadable", lastReadAt: "2026-11-15T01:00:00.000Z", problem: HARD };
  assert.equal(sourceState(src), "budget");
  assert.equal(SOURCE_STATE.budget!.text, "멈춤(예산)");
  assert.notEqual(SOURCE_STATE.budget!.sym, SOURCE_STATE.unreadable!.sym);
  // 예산이 아닌 못 읽음은 그대로
  assert.equal(sourceState({ ...src, problem: "못 읽음 — 호스트 키 확인 전" }), "unreadable");
  const pr = sourceProblem(HARD, "prj-1");
  assert.doesNotMatch(pr.text, /BUDGET_HARD/);
  assert.match(pr.text, /^예산 한도에 닿아 멈춰 있어요/);
  assert.equal(pr.code, "BUDGET_HARD");
  assert.deepEqual(pr.steps, [{ text: "예산 보기", href: "#/budget" }]);
  // 화면이 이 도우미로 그린다(원문 {s.problem} 을 그대로 두지 않는다)
  const page = ui("pages/observe.tsx");
  assert.match(page, /sourceProblem\(s\.problem, s\.projectId\)/);
  assert.doesNotMatch(page, /\{s\.problem\}/);
  assert.match(page, /<CodeHint code=\{pr\.code\} \/>/);
});

test("ORB-314 H-17 「연결·읽기 확인」 알림 — 코드 접두 없음 + 「예산 보기」 단추", () => {
  const t = probeResult({ status: "unreadable", problem: HARD });
  assert.equal(t.tone, "warn");
  assert.equal(t.text, "연결을 확인하지 못했어요 — 예산 한도에 닿아 멈춰 있어요(전체 실행 횟수 하루(UTC)) — 승인 카드로 한도를 올리고 재개하세요");
  assert.equal(t.action?.label, "예산 보기");
});

test("ORB-314 K-28 스킬 요약 부탁 — 알림·줄 이유 모두 코드 접두 없음, 「예산 보기」", () => {
  const t = heldToast("BUDGET_HARD: 예산 한도에 닿아 멈춰 있어요(uat-budget 실행 횟수 하루(UTC))", "제안하지 못했어요");
  assert.equal(t.text, "제안하지 못했어요: 예산 한도에 닿아 멈춰 있어요(uat-budget 실행 횟수 하루(UTC))");
  assert.equal(t.action?.label, "예산 보기");
  const page = ui("pages/skills.tsx");
  assert.match(page, /heldToast\(r\.reason \?\? r\.outcome, "제안하지 못했어요"\)/);
  assert.doesNotMatch(page, /제안하지 못했어요: \$\{/);
  assert.match(page, /<ReasonLine reason=\{request\.reason\}/);
  assert.doesNotMatch(page, /\{request\.reason\}<\/span>/);
});

test("ORB-314 I-04 대화 초안 「맡기기」 보류 — 알림 본문에 코드 접두 없음 + 「예산 보기」", () => {
  const t = commitText({ workItemId: "w", delegate: { runId: null, status: "held", hold: "BUDGET_HARD: 예산 한도에 닿았어요(uat45-budget 실행 횟수 하루(UTC): 0회 / 0회)" } });
  assert.equal(t.tone, "warn");
  assert.equal(t.text, "일감은 만들었고 맡기기는 보류됐어요: 예산 한도에 닿았어요(uat45-budget 실행 횟수 하루(UTC): 0회 / 0회)");
  assert.equal(t.action?.label, "예산 보기");
  assert.match(ui("components/work-chat.tsx"), /toast\(t\.text, t\.tone, t\.action\)/);
});

test("ORB-314 K-50 기억 목록 — '결과: admission:BUDGET_HARD' 는 문장으로, 코드는 작은 표지·다음 길", () => {
  const v = memoryBodyView("종류: 맡기기 · 상태: 보류 · 결과: admission:BUDGET_HARD · 두뇌: codex\n오류: 예산 한도에 닿아 시작하지 않았어요");
  assert.doesNotMatch(v.text, /admission:|BUDGET_HARD/);
  assert.match(v.text, /결과: 입장 검사에서 막혔어요 · 두뇌: codex/);
  assert.equal(v.code, "BUDGET_HARD");
  assert.deepEqual(memoryBodyView("결과: completed"), { text: "결과: completed", code: null });
  // 스킬 요약 보류는 outcome 이 접두 없는 코드(src/skills/summary.ts) — 같은 문장·표지·다음 길(Codex r1)
  const skill = memoryBodyView("종류: 스킬 요약 · 상태: 보류 · 결과: BUDGET_HARD · 두뇌: codex");
  assert.equal(skill.text, "종류: 스킬 요약 · 상태: 보류 · 결과: 입장 검사에서 막혔어요 · 두뇌: codex");
  assert.equal(skill.code, "BUDGET_HARD");
  assert.deepEqual(memoryBodyView("결과: ESTOP").code, "ESTOP");
  // 다음 길이 없는 코드 모양 낱말·더 긴 낱말의 앞부분은 건드리지 않는다
  assert.deepEqual(memoryBodyView("결과: deploy-failed"), { text: "결과: deploy-failed", code: null });
  assert.deepEqual(memoryBodyView("결과: rejected"), { text: "결과: rejected", code: null });
  const page = ui("pages/memory.tsx");
  assert.match(page, /\{view\.text\}<\/div>/);
  assert.doesNotMatch(page, /\{m\.body\}<\/div>/);
  assert.match(page, /nextSteps\(view\.code, m\.projectId\)/);
});

test("ORB-314 예산 화면 — 계속 멈춤 정책은 '창이 끝나면', soft 표지는 쉬운 말, 부제·사건 칸에 관측 읽기도 멈춘다", () => {
  const page = ui("pages/budget.tsx");
  assert.doesNotMatch(page, /soft 도달/);
  assert.match(page, /soft: \{ sym: "▲", text: "경고 비율 넘음"/);
  assert.match(page, /disabledReason=\{keptNote \? "계속 멈춤으로 정한 동안은 지우지 못해요 — 창이 끝나 풀린 뒤에 지울 수 있어요" :/);
  assert.match(page, /keptNote \? "멈춘 동안은 '한도에서 멈춤'을 바꾸지 못해요 — 계속 멈춤으로 정해 창이 끝나면 풀려요/);
  assert.match(page, /두뇌를 부르는 일\(맡기기·리뷰\)과 관측 읽기는 예산 안에서만 시작해요/);
  assert.match(page, /hard 는 새 맡기기와 관측 읽기를 멈춰요/);
});

test("ORB-314 I-20 홈 소식 표지 — 결정 요청·적용 대기·빈틈·막힘·경보·알림에 기호", () => {
  for (const [k, m] of Object.entries(ATTENTION)) assert.ok(m.sym !== "", `${k} 표지에 기호가 없다`);
  assert.equal(new Set(Object.values(ATTENTION).map((m) => m.sym)).size, Object.keys(ATTENTION).length, "표지 기호가 겹친다");
  const page = ui("pages/home.tsx");
  assert.match(page, /sym: meta\.sym/);
  assert.match(page, /sym: sev\.sym/);
  assert.match(page, /\{item\.sym && <span aria-hidden="true">\{item\.sym\}<\/span>\}\{item\.label\}/);
});
