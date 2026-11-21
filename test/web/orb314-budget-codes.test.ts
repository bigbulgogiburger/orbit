// ORB-314 — 예산 멈춤 안내: 'BUDGET_HARD:'·'admission:' 원문은 본문에서 떼어 작은 표지로, 예산이면 「예산 보기」.
// 관측 원천이 예산으로 막히면 '못 읽음'이 아니라 멈춤 표지, 계속 멈춤 정책은 '창이 끝나면', soft 표지는 쉬운 말, 홈 소식 표지에 기호.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import * as route from "../../ui/src/lib/route.ts";
import * as focusReturn from "../../ui/src/lib/focus-return.ts";
import * as concurrent from "../../ui/src/lib/concurrent.ts";
import { ESTOP_LIFTED, SOURCE_STATE, diagnosisNote, probeResult, sourceProblem, sourceState } from "../../ui/src/lib/observe.ts";
import { commitText } from "../../ui/src/lib/clarify.ts";
import { heldReasonView, sharedHeldReason, testToast } from "../../ui/src/lib/skill-draft.ts";
import { heldToast, memoryBodyView } from "../../ui/src/lib/plain.ts";
import { ATTENTION } from "../../ui/src/lib/labels.ts";
import { localStamp } from "../../ui/src/lib/format.ts";
import { keptStoppedWhy } from "../../ui/src/lib/budget-view.ts";
import { ApiError } from "../../ui/src/lib/api.ts";
import { errorNext, pendingFailVerdict } from "../../ui/src/lib/concurrent.ts";
import { deployNextSteps } from "../../ui/src/lib/deploy-text.ts";
import { approvalApplyText } from "../../ui/src/lib/decision.ts";
import { cardBadge } from "../../ui/src/lib/skills.ts";
import { hideCodes, runLine, runSteps } from "../../ui/src/lib/run-text.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const ui = (p: string): string => readFileSync(join(ROOT, "ui", "src", p), "utf8").replaceAll("\r\n", "\n");
const src = (p: string): string => readFileSync(join(ROOT, "src", p), "utf8").replaceAll("\r\n", "\n");
/** 진짜 lib/store.ts 를 React 없이 — 실패 알림(failToast)이 무엇을 띄우는지 본다. */
function loadStore(): Record<string, any> {
  const module = { exports: {} as Record<string, any> };
  const deps: Record<string, unknown> = { react: { useSyncExternalStore: (_s: unknown, read: () => unknown) => read() }, "./route": route, "./focus-return": focusReturn, "./concurrent": concurrent };
  runInNewContext(transformSync(ui("lib/store.ts"), { loader: "ts", format: "cjs" }).code, { module, exports: module.exports, setTimeout, clearTimeout, require: (n: string) => deps[n] ?? {} });
  return module.exports;
}
const HARD = "BUDGET_HARD: 예산 한도에 닿아 멈춰 있어요(전체 실행 횟수 하루(UTC)) - 승인 카드로 한도를 올리고 재개하세요";

test("ORB-314 H-17 모니터링 소스 - 예산으로 막히면 표지는 '멈춤(예산)', 경고 글에 코드 접두 없음 + 「예산 보기」 + 코드는 따로", () => {
  const src = { status: "unreadable", lastReadAt: "2026-11-15T01:00:00.000Z", problem: HARD };
  assert.equal(sourceState(src), "budget");
  assert.equal(SOURCE_STATE.budget!.text, "멈춤(예산)");
  assert.notEqual(SOURCE_STATE.budget!.sym, SOURCE_STATE.unreadable!.sym);
  // 예산이 아닌 못 읽음은 그대로
  assert.equal(sourceState({ ...src, problem: "못 읽음 - 호스트 키 확인 전" }), "unreadable");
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

test("ORB-314 H-17 「연결·읽기 확인」 알림 - 코드 접두 없음 + 「예산 보기」 단추", () => {
  const t = probeResult({ status: "unreadable", problem: HARD });
  assert.equal(t.tone, "warn");
  assert.equal(t.text, "연결을 확인하지 못했어요 - 예산 한도에 닿아 멈춰 있어요(전체 실행 횟수 하루(UTC)) - 승인 카드로 한도를 올리고 재개하세요");
  assert.equal(t.action?.label, "예산 보기");
});

test("ORB-314 K-28 스킬 요약 부탁 - 알림·줄 이유 모두 코드 접두 없음, 「예산 보기」", () => {
  const t = heldToast("BUDGET_HARD: 예산 한도에 닿아 멈춰 있어요(uat-budget 실행 횟수 하루(UTC))", "제안하지 못했어요");
  assert.equal(t.text, "제안하지 못했어요: 예산 한도에 닿아 멈춰 있어요(uat-budget 실행 횟수 하루(UTC))");
  assert.equal(t.action?.label, "예산 보기");
  const page = ui("pages/skills.tsx");
  assert.match(page, /heldToast\(r\.reason \?\? r\.outcome, "제안하지 못했어요"\)/);
  assert.doesNotMatch(page, /제안하지 못했어요: \$\{/);
  // O3b-4: 이유는 (이유, 프로젝트)로 묶어 ReasonLine 에 프로젝트를 같이 넘긴다 - 코드 접두는 떼고 다음 길('무인 실행 허용 요청' 포함)이 남는다
  assert.match(page, /\[\.\.\.reasons\]\.map\(\(\[key, g\]\) => \(\s*<Notice key=\{key\} tone="warn">\s*<span className="flex min-w-0 flex-col gap-1">\s*<span className="min-w-0"><ReasonLine reason=\{g\.reason\} projectId=\{g\.projectId\} \/>/);
  assert.doesNotMatch(page, /<ReasonLine [^>]*projectId=\{null\}/, "모은 이유에서 프로젝트를 잃으면 '무인 실행 허용 요청' 길이 사라진다");
  assert.doesNotMatch(page, /\{request\.reason\}<\/span>/);
});

test("ORB-314 I-04 대화 초안 「위임」 보류 - 알림 본문에 코드 접두 없음 + 「예산 보기」", () => {
  const t = commitText({ workItemId: "w", delegate: { runId: null, status: "held", hold: "BUDGET_HARD: 예산 한도에 닿았어요(uat45-budget 실행 횟수 하루(UTC): 0회 / 0회)" } });
  assert.equal(t.tone, "warn");
  assert.equal(t.text, "이슈는 만들었고 위임은 보류됐어요: 예산 한도에 닿았어요(uat45-budget 실행 횟수 하루(UTC): 0회 / 0회)");
  assert.equal(t.action?.label, "예산 보기");
  assert.match(ui("components/work-chat.tsx"), /toast\(t\.text, t\.tone, t\.action\)/);
});

test("ORB-314 K-50 메모리 목록 - '결과: admission:BUDGET_HARD' 는 문장으로, 코드는 작은 표지·다음 길", () => {
  const v = memoryBodyView("종류: 위임 · 상태: 보류 · 결과: admission:BUDGET_HARD · 모델: codex\n오류: 예산 한도에 닿아 시작하지 않았어요");
  assert.doesNotMatch(v.text, /admission:|BUDGET_HARD/);
  assert.match(v.text, /결과: 사전 검사에서 막혔어요 · 모델: codex/);
  assert.equal(v.code, "BUDGET_HARD");
  assert.deepEqual(memoryBodyView("결과: completed"), { text: "결과: completed", code: null });
  // 스킬 요약 보류는 outcome 이 접두 없는 코드(src/skills/summary.ts) — 같은 문장·표지·다음 길(Codex r1)
  const skill = memoryBodyView("종류: 스킬 요약 · 상태: 보류 · 결과: BUDGET_HARD · 모델: codex");
  assert.equal(skill.text, "종류: 스킬 요약 · 상태: 보류 · 결과: 사전 검사에서 막혔어요 · 모델: codex");
  assert.equal(skill.code, "BUDGET_HARD");
  assert.deepEqual(memoryBodyView("결과: ESTOP").code, "ESTOP");
  // 다음 길이 없는 코드 모양 낱말·더 긴 낱말의 앞부분은 건드리지 않는다
  assert.deepEqual(memoryBodyView("결과: deploy-failed"), { text: "결과: deploy-failed", code: null });
  assert.deepEqual(memoryBodyView("결과: rejected"), { text: "결과: rejected", code: null });
  const page = ui("pages/memory.tsx");
  assert.match(page, /\{localizeTimes\(view\.text\)\}<\/div>/); // 같은 글에 ORB-315 시각 바꾸기를 씌운 꼴
  assert.doesNotMatch(page, /\{m\.body\}<\/div>/);
  assert.match(page, /nextSteps\(view\.code, m\.projectId\)/);
});

test("ORB-314 예산 화면 - 계속 멈춤 정책은 '창이 끝나면', soft 표지는 쉬운 말, 부제·사건 칸에 모니터링 읽기도 멈춘다", () => {
  const page = ui("pages/budget.tsx");
  assert.doesNotMatch(page, /soft 도달/);
  assert.match(page, /soft: \{ sym: "▲", text: "경고"/);
  // 계속 멈춤 이유는 keptStoppedWhy 로(ORB-330 — 한도 0 이면 창이 끝나도 안 풀린다는 말로 갈림). 한도 > 0 문장은 그대로
  assert.match(page, /disabledReason=\{keptNote \? keptStoppedWhy\("delete", p\.limit\) :/);
  assert.match(page, /keptNote \? keptStoppedWhy\("hardStop", p\.limit\) :/);
  assert.equal(keptStoppedWhy("delete", 3), "계속 멈춤으로 정한 동안은 지우지 못해요 - 창이 끝나 풀린 뒤에 지울 수 있어요");
  assert.match(keptStoppedWhy("hardStop", 3), /^멈춘 동안은 '한도에서 멈춤'을 바꾸지 못해요 - 계속 멈춤으로 정해 창이 끝나면 풀려요/);
  assert.match(page, /모델을 부르는 일\(위임·리뷰\)과 모니터링 읽기는 예산 안에서만 시작해요/);
  // ORB-312 2 가 soft·hard 원어를 쉬운 말로 바꿨다 — 관측 읽기도 멈춘다는 말은 그대로 본다
  assert.match(page, /한도에 닿으면 새 위임과 모니터링 읽기를 멈춰요/);
});

test("ORB-314 I-20 홈 소식 표지 - 결정 요청·적용 대기·미확인 항목·막힘·알림·알림에 기호", () => {
  for (const [k, m] of Object.entries(ATTENTION)) assert.ok(m.sym !== "", `${k} 표지에 기호가 없다`);
  assert.equal(new Set(Object.values(ATTENTION).map((m) => m.sym)).size, Object.keys(ATTENTION).length, "표지 기호가 겹친다");
  const page = ui("pages/home.tsx");
  assert.match(page, /sym: meta\.sym/);
  assert.match(page, /sym: sev\.sym/);
  assert.match(page, /\{item\.sym && <span aria-hidden="true">\{item\.sym\}<\/span>\}\{item\.label\}/);
});

// ── UAT45 재확인 댓글(같은 원인) — '멈춤(예산·모두 멈춤) 안내 전체' ──

test("ORB-314 재확인 1·3·4 같은 기한은 한 꼴 - 보류 알림·스킬 줄 이유의 '0시(UTC)' 는 이 PC 시각, 대시 세 마디 없음", () => {
  const hold = "BUDGET_HARD: 예산 한도에 닿아 멈춰 있어요(uat-budget 실행 횟수 하루(UTC)) - 계속 멈춤으로 정해서 창이 끝나는 2026-11-16 0시(UTC)에 풀려요";
  const t = heldToast(hold);
  assert.equal(t.text, `보류됐어요: 예산 한도에 닿아 멈춰 있어요(uat-budget 실행 횟수 하루(UTC)) - 계속 멈춤으로 정해서 창이 끝나는 ${localStamp("2026-11-16T00:00:00Z")}에 풀려요`);
  assert.doesNotMatch(t.text, /0시\(UTC\)/);
  assert.equal(t.text.split(" - ").length, 2, "대시로 이은 마디가 셋 이상이다");
  // 서버 문장 자체도 '정했어요 — 창이 끝나는' 두 마디를 잇지 않는다
  assert.match(src("budget/budget.ts"), /return `\$\{what\} 정해서 \$\{stuckTail\(b, u\)\}/);
  // 예산 카드의 계속 멈춤 안내도 같은 꼴로 그린다
  assert.match(ui("pages/budget.tsx"), /localizeDayStarts\(keptNote\)/);
});

test("ORB-314 재확인 5·7·8 서버 안내에 'ESTOP' 원어 대신 '모두 멈춤' - 위임 보류·예산 카드·모니터링 행동 카드", () => {
  assert.match(src("delegate/delegate.ts"), /사전 검사\(모두 멈춤·무인 실행 조건 등\)/);
  assert.doesNotMatch(src("delegate/delegate.ts"), /사전 검사\(ESTOP·/);
  const ops = src("observe/operations.ts");
  assert.doesNotMatch(ops, /[^(]ESTOP·예산/);
  assert.match(ops, /모두 멈춤·예산을 다시 확인해요/);
  assert.match(ops, /모두 멈춤·예산을 다시 보고 한 번만 실행해요/);
  const budget = src("budget/budget.ts");
  assert.match(budget, /'한도 올리고 재개'를 적용하면 이 예산의 한도를 올리고/);
  assert.match(budget, /모두 멈춤·다른 예산의 멈춤은 그대로예요/);
  assert.doesNotMatch(budget, /승인을 적용하면 이 예산/);
  // 이미 저장된 옛 줄도 화면에서 바꿔 보인다
  const old = "검사 직전 사전 검사(ESTOP·무인 실행 조건 등)에 막혀 후보를 검사하지 않았어요 - 후보 브랜치는 남아 있어요";
  assert.equal(hideCodes(old), "검사 직전 사전 검사(모두 멈춤·무인 실행 조건 등)에 막혀 후보를 검사하지 않았어요 - 후보 브랜치는 남아 있어요");
  assert.equal(runLine({ kind: "delegate", status: "held", outcome: "admission:ESTOP", summary: old, error: "ESTOP: 모두 멈춤 중이에요" }).text.includes("ESTOP"), false);
});

test("ORB-314 재확인 6 홈 알림 - 본문이 빈 알림에 종류 코드(heartbeat.estop)를 대신 그리지 않는다", () => {
  const home = ui("pages/home.tsx");
  assert.doesNotMatch(home, /body: hideCodes\(n\.body\.split\("\\n"\)\[0\] \|\| n\.kind\)/);
  assert.match(home, /body: hideCodes\(n\.body\.split\("\\n"\)\[0\] \?\? ""\)/);
});

test("ORB-314 재확인 7 예산 한도 올리기 카드 - 확인창 제목·적용 표지가 답 이름('한도 올리고 재개')으로", () => {
  const options = [{ answer: "approve", label: "한도 올리고 재개(새 한도: 5회)" }, { answer: "reject", label: "계속 멈춤" }];
  const card = { id: "apr-1", version: 1, kind: "budget-raise", title: "uat-budget: 예산 한도에 닿았어요", status: "answered", answer: "approve", answeredByName: "김하늘", answeredAt: "t", options };
  const t = approvalApplyText(card);
  assert.equal(t.title, "'한도 올리고 재개'를 적용할까요?");
  assert.doesNotMatch(t.title, /승인/);
  assert.equal(cardBadge({ status: "applied", answer: "approve", options })?.text, "적용됨 · 한도 올리고 재개");
  assert.equal(cardBadge({ status: "applied", answer: "reject", options })?.text, "적용됨 · 계속 멈춤");
  // 선택지 이름이 없는 카드(스킬 카드 등)는 그대로
  assert.equal(cardBadge({ status: "applied", answer: "approve" })?.text, "적용됨 · 승인");
});

test("ORB-314 재확인 9·10·Z-38 모두 멈춤 중 배포 거절 - 코드만 온 거절도 다음 길(하트비트), 카드 안 줄이 보이면 알림은 한 번만", () => {
  const e = new ApiError(409, { code: "HOLD", message: "ESTOP" });
  assert.equal(e.hint, "ESTOP");
  assert.match(e.message, /^모두 멈춤 중이라 배포하지 않았어요/);
  assert.deepEqual(errorNext(e), { kind: "go", label: "하트비트에서 모두 멈춤 풀기", href: "#/heartbeat" });
  // Z-38: 카드 적용 실패 줄과 일감 「배포 카드 받기」 거절 칸이 같은 코드로 「하트비트에서 모두 멈춤 풀기」를 그린다
  assert.deepEqual(deployNextSteps(e.hint, { projectId: "p", repoRoot: "r" }), [{ text: "하트비트에서 모두 멈춤 풀기", href: "#/heartbeat" }]);
  assert.match(ui("components/deploy.tsx"), /setErrorCode\(e instanceof ApiError\?e\.hint:null\)/);
  assert.match(ui("components/deploy.tsx"), /deployNextSteps\(errorCode,/);
  assert.match(ui("pages/approvals.tsx"), /deployNextSteps\(applyFail\.code\)/);
  // 코드 모양이 아닌 글은 지어내지 않는다
  assert.equal(new ApiError(400, { message: "Bad thing" }).hint, null);
  const page = ui("pages/approvals.tsx");
  // 오류 줄은 적용 칸 밖(요청 중 만료돼도 남음)이고 지금 카드의 줄만 그린다 — Codex d3(되살림, d6)
  const fail = page.indexOf('data-testid="deploy-apply-fail"');
  assert.ok(page.lastIndexOf("</ApplyRow>") >= 0 && fail > page.lastIndexOf("</ApplyRow>"), "오류 줄이 적용 칸(applyTarget) 안에 있다 - 만료되면 사라진다");
  assert.match(page, /\{applyFail !== null && applyFail\.id === id && \(/);
  // 알림은 미뤄 두고, 그 거절(번호)을 그린 줄이 실제로 커밋됐을 때만 버린다 — 오류 상자·뼈대·화면 떠남·옛 줄이면 띄운다(Codex d3~d6)
  assert.match(page, /if \(showing\.current === id && e instanceof ApiError && !isStaleConflict\(e\)\) \{ markShownFail\(e\); pendingFail\.current\.push\(\{ e, seq: failSeq\.current \}\); \}/);
  assert.match(page, /setApplyFail\(\{ id, seq: \+\+failSeq\.current, text:/);
  assert.match(page, /<p ref=\{failLine\} data-seq=\{applyFail\.seq\} role="alert" data-testid="deploy-apply-fail"/);
  assert.match(page, /const v = pendingFailVerdict\(p\.seq, lineSeq\);\n\s+if \(v === "show"\) showFail\(p\.e\);\n\s+return v === "wait";/);
  assert.match(page, /showing\.current = null;\n\s+const left = pendingFail\.current;\n\s+pendingFail\.current = \[\];\n\s+for \(const p of left\) showFail\(p\.e\);/);
  const check = page.indexOf("if (pendingFail.current.length === 0) return;");
  assert.ok(check >= 0 && check < page.indexOf("if (q.error) return <ErrorState"), "줄 확인이 없거나 조기 반환 뒤라 오류 화면에서 돌지 않는다");
  // 판정 표: 줄 없음 → 띄움 · 같은 번호 → 버림 · 옛 줄(새 상태 아직) → 기다림 · 더 새 줄(밀린 거절) → 띄움
  assert.equal(pendingFailVerdict(2, null), "show", "오류 상자·뼈대로 그렸는데 알림을 버렸다");
  assert.equal(pendingFailVerdict(2, 2), "drop");
  assert.equal(pendingFailVerdict(2, 1), "wait", "옛 거절 줄을 새 거절을 그린 것으로 쳤다");
  assert.equal(pendingFailVerdict(2, 3), "show", "밀린 거절을 버렸다");
  assert.equal(pendingFailVerdict(2, Number("x")), "show");
  // 진짜 store: 표시한 실패만 알림을 건너뛰고, 표시 안 한 실패는 그대로 알린다
  const st = loadStore();
  const shown = new ApiError(409, { code: "HOLD", message: "ESTOP" });
  st.markShownFail(shown);
  st.failToast(shown);
  assert.equal(st.toastStore.get().length, 0, "카드 안 줄이 보이는 실패를 알림으로 또 띄웠다");
  st.failToast(new ApiError(409, { code: "HOLD", message: "ESTOP" }));
  assert.equal(st.toastStore.get().length, 1, "표시하지 않은 실패 알림까지 숨겼다");
  // 표시해 둔 실패가 화면에 안 그려졌으면 showFail 이 알림을 띄운다
  st.showFail(shown);
  assert.equal(st.toastStore.get().length, 2, "그려지지 않은 실패를 끝내 띄우지 않았다");
});

test("ORB-314 재확인 12 실행 기록 - 대화 보류 줄은 이유를 한 번만, 하트비트로 가는 길", () => {
  const r = { kind: "manual", status: "held", outcome: "ESTOP", error: "되묻기 대화가 모두 멈춤으로 멈췄어요", refs: { clarify: { id: "clr-1", purpose: "work", turn: 0 } }, projectId: "p" };
  const line = runLine(r);
  assert.equal(line.reason, null, "같은 이유를 빨간 줄로 또 말한다");
  assert.equal(line.code, "ESTOP");
  assert.deepEqual(runSteps(r, line), [{ text: "하트비트에서 모두 멈춤 풀기", href: "#/heartbeat" }]);
  // 대화가 아닌 막힘의 이유 줄은 그대로
  const d = { kind: "delegate", status: "held", outcome: "admission:ESTOP", summary: "검사 직전 막혔어요", error: "ESTOP: 모두 멈춤 중이에요", refs: {}, projectId: "p" };
  assert.notEqual(runLine(d).reason, null);
  assert.equal(runSteps(d, runLine(d))[0]?.href, "#/heartbeat");
  assert.deepEqual(runSteps({ ...r, status: "succeeded" }, line), []);
  // 모두 멈춤 맥락을 같이(ORB-324) - 줄 길은 rowSteps 가 runSteps 에 estop 을 넘기고, 위임 사전 검사 막힘(admission:<코드>)도 liftSteps 를 거친다(O3b-2)
  const runsSrc = ui("pages/runs.tsx");
  assert.match(runsSrc, /rowSteps\(r, line, estop\)\.map/);
  assert.match(runsSrc, /const steps = runSteps\(r, line, estop\);/);
  assert.match(runsSrc, /liftSteps\(nextSteps\(code, r\.projectId\), estop\)/);
});

test("ORB-314 사람별 재확인 - 진단 건너뜀 문장에 '(ESTOP)' 없음, 행동 결과는 명령 출력만 고정폭", () => {
  assert.equal(diagnosisNote("ESTOP: 모두 멈춤 중이에요", "p", false).reason, ESTOP_LIFTED);
  assert.doesNotMatch(ESTOP_LIFTED, /ESTOP/);
  assert.match(ESTOP_LIFTED, /^그때 모두 멈춤 중이라 건너뛰었어요/);
  const page = ui("pages/observe.tsx");
  // ORB-316 H-21 과 합침: 성공이어도 서버가 쓴 안내 문장이면 비례 글꼴
  assert.match(page, /: e\.status === "succeeded" && !actionResultIsSentence\(e\.result\)\s*\? <pre className="whitespace-pre-wrap break-all text-xs">\{e\.result\}<\/pre>/);
  // ORB-329 8: 문장은 표지가 말한 머리를 뗀 본문(actionResultBody)으로 — 여전히 비례 글꼴 NOTE_CLASS
  assert.match(page, /<p className=\{NOTE_CLASS\} data-testid="action-result-note">\s*\{actionResultBody\(e\.status, e\.result\)\}\s*<\/p>/);
  assert.match(page, /const NOTE_CLASS = "whitespace-pre-wrap break-words text-xs text-pretty";/);
  assert.doesNotMatch(page.match(/const NOTE_CLASS = "([^"]*)"/)![1]!, /font-mono/);
});

test("ORB-314 K-49 스킬 시험이 모두 멈춤으로 막힘 - 칸 이유는 코드 떼고 한 번만·하트비트 길, 알림은 막힘 한 장", () => {
  const reason = "ESTOP: 모두 멈춤 중이에요 - 사람이 누른 일도 새로 시작하지 않아요(하트비트에서 풀 수 있어요)";
  const cells = [{ status: "held", reason }, { status: "held", reason }];
  assert.equal(sharedHeldReason(cells), reason);
  // 하나라도 다르거나 막히지 않았으면 칸마다 그대로
  assert.equal(sharedHeldReason([{ status: "held", reason }, { status: "done" }]), null);
  assert.equal(sharedHeldReason([{ status: "held", reason }, { status: "held", reason: "다른 이유" }]), null);
  assert.equal(sharedHeldReason([{ status: "held", reason }]), null);
  const t = testToast({ cells });
  assert.equal(typeof t, "object");
  const held = t as Exclude<typeof t, string>;
  assert.equal(held.tone, "warn");
  assert.doesNotMatch(held.text, /^ESTOP:|ESTOP: /);
  assert.match(held.text, /^시험을 시작하지 못했어요: 모두 멈춤/);
  assert.equal(held.action?.label, "하트비트에서 모두 멈춤 풀기");
  assert.equal(testToast({ cells: [{ status: "done" }, { status: "done" }] }), "시험이 끝났어요 - 각 칸의 상태와 채점을 확인하세요");
  const page = ui("pages/skill-draft.tsx");
  assert.match(page, /ok=\{\(r\) => testToast\(r as \{ cells\?: Cell\[\] \}\)\}>시험 돌리기/);
  assert.match(page, /const shared = sharedHeldReason\(detail\.results\?\.cells\);/);
  assert.match(page, /\{shared !== null && <HoldReason reason=\{shared\} estop=\{detail\.estop\} \/>\}/); // ORB-324: 지금 모두 멈춤인지를 같이 넘긴다
  assert.match(page, /hideReason=\{shared !== null\}/);
  assert.match(page, /\{cell\.reason && !hideReason && <HoldReason reason=\{cell\.reason\} estop=\{estop\} \/>\}/);
  assert.doesNotMatch(page, /<Notice tone="warn">\{cell\.reason\}<\/Notice>/, "코드 접두를 본문에 그대로 그린다");
  // 코드 떼기는 heldReasonView(splitCode) 가 한다(ORB-324) — 칸은 그 결과로 길과 표지를 그린다
  assert.match(page, /const \{ code, text, steps \} = heldReasonView\(reason, estop, canLift\);[\s\S]{0,300}nextSteps\(code\)[\s\S]{0,300}<CodeHint code=\{code\} className="ml-2" \/>/);
  // 길 링크를 보이면 문장 끝 '(하트비트에서 풀 수 있어요)'는 같은 말이라 뗀다(ORB-324 댓글 2)
  assert.equal(heldReasonView(reason, true).text, "모두 멈춤 중이에요 - 사람이 누른 일도 새로 시작하지 않아요"); // 표지 옆 문장에 '(ESTOP)' 원어는 빼고(ORB-327)
});
