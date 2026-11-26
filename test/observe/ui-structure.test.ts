import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { diagnoseToast, diagnosisNote, nextReadText, probeResult, sourceState, DIAG_STATE, SOURCE_STATE } from "../../ui/src/lib/observe.ts";
import { actionLine, actionSaveBlocked, fieldProblem, sameFingerprint } from "../../ui/src/lib/observe-add.ts";

test("R1-6 observation UI is separate and its conditions fit readable lines", () => {
  const page = new URL("../../ui/src/pages/observe.tsx", import.meta.url);
  assert.ok(existsSync(page), "observation UI needs its own source file");
  const ui = readFileSync(page, "utf8");
  const work = readFileSync(new URL("../../ui/src/pages/work.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(work, /function (?:ObservePage|AddSource|SourceSettings|ObservationNote)\(/);
  const lines = ui.split(/\r?\n/).filter(l => l.trim());
  assert.ok(Math.max(...lines.map(l => l.length)) <= 120);
  assert.ok(lines.reduce((n, l) => n + l.length, 0) / lines.length <= 60);
});

test("ORB-182-ui readable badge carries a symbol and the note explains the one-time run", () => {
  const ui = readFileSync(new URL("../../ui/src/pages/observe.tsx", import.meta.url), "utf8");
  // 표지는 원천 표지 표(ui/src/lib/observe.ts SOURCE_STATE)에서 기호+글자로 온다(ORB-259) - 확인(probe)만 한 원천은 '연결 확인됨'.
  // ORB-367: 읽는 중·쉬는 중을 먼저 말하고 나머지는 SOURCE_STATE 그대로(sourceBadge → sourceState)
  assert.match(ui, /<StateBadge k=\{sourceBadge\(s, busy\)\} table=\{SOURCE_BADGE\} \/>/);
  const lib = readFileSync(new URL("../../ui/src/lib/observe.ts", import.meta.url), "utf8");
  assert.match(lib, /ok: \{ sym: "✓", text: "읽었어요", tone: "ok" \}/);
  assert.match(lib, /SOURCE_BADGE: Record<string, StateMeta> = \{\s*\.\.\.SOURCE_STATE,/);
  assert.match(lib, /return sourceState\(s\);/);
  assert.match(ui, /<p className="text-sm">\s*\{OBSERVE_DECISION_TEXT\}\s*<\/p>/);
  const cardText = readFileSync(new URL("../../ui/src/lib/card-text.ts", import.meta.url), "utf8");
  assert.match(cardText, /^export const OBSERVE_DECISION_TEXT = "「승인하고 지금 한 번 실행」을 누르면 승인을 적용하고 서버에서 한 번만 실행해요\. 「승인만 해 두기」를 누르면 실행은 나중에 따로 눌러요\.";$/m);
});

// ORB-259 - 관측 화면 문구: 확인 결과·원천 표지·진단 표지는 사람 말로(상태 원값을 그대로 내지 않음)
test("ORB-259 probe toast says errors are gathered by regular reads; stopped/unreadable explain why", () => {
  const now = Date.parse("2026-11-15T01:00:00.000Z");
  const ok = probeResult({ status: "ok", problem: null, nextReadAt: "2026-11-15T01:05:00.000Z" }, now);
  assert.equal(ok.tone, "ok"); assert.equal(ok.text, "연결을 확인했어요 - 에러는 정기 읽기(다음: 5분 뒤)에 모아요");
  assert.equal(probeResult({ status: "ok", problem: null, nextReadAt: "2026-11-15T01:00:20.000Z" }, now).text, "연결을 확인했어요 - 에러는 정기 읽기(다음: 곧)에 모아요");
  assert.equal(probeResult({ status: "ok", problem: null }, now).text, "연결을 확인했어요 - 에러는 정기 읽기에 모아요");
  assert.equal(probeResult({ status: "stopped", problem: null }, now).text, "모두 멈춤 중이에요. 하트비트에서 풀 수 있어요.");
  assert.equal(probeResult({ status: "unreadable", problem: "못 읽음 - 호스트 키 확인 전" }, now).text, "연결을 확인하지 못했어요 - 못 읽음 - 호스트 키 확인 전");
  assert.equal(nextReadText(null, now), null); assert.equal(nextReadText("엉망", now), null);
});
test("ORB-259 source badge: probe-only source is 'connection checked', stopped is its own badge", () => {
  assert.equal(sourceState({ status: "ok", lastReadAt: null }), "checked");
  assert.equal(sourceState({ status: "ok", lastReadAt: "2026-11-15T01:00:00.000Z" }), "ok");
  assert.equal(sourceState({ status: "stopped", lastReadAt: null }), "stopped");
  for (const k of ["ok", "checked", "unreadable", "stopped", "new"]) {
    const m = SOURCE_STATE[k]!; assert.ok(m.sym && m.text); assert.doesNotMatch(m.text, /[a-z]/);
  }
  assert.equal(SOURCE_STATE.checked!.text, "연결 확인됨"); assert.equal(SOURCE_STATE.stopped!.text, "멈춤");
});
test("ORB-259 diagnosis: skipped shows a Korean badge, the reason without the code, and the next step", () => {
  for (const k of ["running", "succeeded", "skipped", "failed"]) assert.doesNotMatch(DIAG_STATE[k]!.text, /[a-z]/);
  assert.equal(DIAG_STATE.skipped!.text, "건너뜀");
  const iso = diagnosisNote("no_isolated_executor: 격리된 실행 환경이 없어요", "p 1");
  assert.equal(iso.reason, "격리된 실행 환경이 없어요");
  assert.deepEqual(iso.links.map((l) => l.href), ["#/exec", "#/projects/p%201"]);
  assert.deepEqual(diagnosisNote("ESTOP: 모두 멈춤", null).links.map((l) => l.href), ["#/heartbeat"]);
  assert.deepEqual(diagnosisNote("BUDGET_HARD: 예산 끝", null).links.map((l) => l.href), ["#/budget"]);
  assert.deepEqual(diagnosisNote("모니터링 자료를 읽었어요", null), { reason: "모니터링 자료를 읽었어요", links: [] });
  const t = diagnoseToast({ status: "skipped", data: { summary: "no_isolated_executor: 격리된 실행 환경이 없어요" } });
  assert.equal(t.tone, "warn"); assert.equal(t.text, "진단을 건너뛰었어요 - 격리된 실행 환경이 없어요");
  assert.equal(diagnoseToast({ status: "succeeded", data: { summary: "" } }).tone, "ok");
  const ui = readFileSync(new URL("../../ui/src/pages/observe.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(ui, /진단: \{x\.status\}/, "상태 원값(skipped)을 그대로 내지 않는다");
  assert.match(ui, /<StateBadge k=\{x\.status\} table=\{DIAG_STATE\} \/>/);
  assert.match(ui, /ok=\{\(r\) => probeResult\(r\)\}/); assert.match(ui, /ok=\{diagnoseToast\}/);
  assert.match(ui, /s\.status === "stopped" && <> <a href="#\/heartbeat"/);
});
// ── ORB-270 - 지문 같음 · 칸 오류는 그 단계 칸 아래 · 행동 틀 표시 이름·저장 뒤 비움 ──
test("ORB-270 받은 지문이 확인된 지문과 같으면 다시 확인을 요구하지 않는다", () => {
  const fp = "SHA256:" + "a".repeat(43);
  assert.equal(sameFingerprint({ pendingHost: { fingerprint: fp }, hostKey: { fingerprint: fp } }), true);
  assert.equal(sameFingerprint({ pendingHost: { fingerprint: fp }, hostKey: { fingerprint: "SHA256:" + "b".repeat(43) } }), false);
  assert.equal(sameFingerprint({ pendingHost: { fingerprint: fp }, hostKey: null }), false);
  assert.equal(sameFingerprint({ pendingHost: null, hostKey: { fingerprint: fp } }), false);
  const ui = readFileSync(new URL("../../ui/src/pages/observe.tsx", import.meta.url), "utf8");
  // ORB-367: 같으면 띠가 아니라 한 줄 상태(띠는 막힌 것만) · 다를 때만 확인 버튼이 든 띠
  assert.match(ui, /const matchingFingerprint = !!s\.pendingHost && sameFingerprint\(s\);/);
  assert.match(ui, /\{matchingFingerprint && \(\s*<p className=\{LINE\}>/);
  assert.match(ui, /받은 지문이 확인된 지문과 같아요/);
  assert.match(ui, /const hostBand = !!s\.pendingHost && !matchingFingerprint;/);
  assert.match(ui, /\{hostBand && \(\s*<Notice tone="warn">/, "저장 버튼은 다를 때만");
});
test("ORB-270 칸 이름이 있는 저장 거절은 그 단계·칸으로 - 해요체, 모르는 칸은 맨 아래 그대로", () => {
  const msg = (f: string) => `모니터링 설정 또는 명령의 모양이 허용 목록과 맞지 않아요 - 「${f}」 칸을 확인하세요`;
  assert.deepEqual(fieldProblem(msg("서비스 이름")), { key: "target", step: 2, text: "이 칸의 값이 받을 수 있는 모양이 아니에요 - 고친 뒤 다시 저장해 주세요" });
  assert.equal(fieldProblem(msg("읽을 줄 수"))?.key, "lines");
  assert.equal(fieldProblem(msg("서버 지문(SHA256:… 43자)"))?.step, 3);
  assert.equal(fieldProblem(msg("모르는 칸")), null);
  assert.equal(fieldProblem("모니터링 설정 또는 명령의 모양이 허용 목록과 맞지 않아요"), null);
  const ui = readFileSync(new URL("../../ui/src/pages/observe-wizard.tsx", import.meta.url), "utf8");
  assert.match(ui, /if \(mapped\) showErrors\(\{ \[mapped\.key\]: mapped\.text \}, \["target", "lines"\]\.includes\(mapped\.key\) \? 3 : 1\);/);
  assert.match(ui, /else if \(!message\) message = "요청 결과를 확인하지 못했어요[^"]*";\s*setNotice\(message\);/);
  // ORB-367: 칸 아래 오류는 공용 Field 의 error(role="alert") 로 그 칸에 묶인다
  assert.match(ui, /const fieldError = \(key: string\) => errors\[key\] \?\? \(recovery\?\.field === key \? recovery\.reason : undefined\);/);
  assert.match(ui, /<ServerInput\s+id=\{fid\(key\)\}[^\n]*\r?\n\s+onChange=\{value => change\(key, value\)\} error=\{fieldError\(key\)\}/);
  const field = readFileSync(new URL("../../ui/src/components/server-fields.tsx", import.meta.url), "utf8");
  assert.match(field, /<Field label=\{label\} htmlFor=\{htmlFor\} help=\{help\} error=\{error\} required=\{required\}>/);
  assert.match(field, /fieldAria\(htmlFor, \{ help, error, required \}\)/);
});
test("ORB-270 액션 템플릿 목록은 고를 때 보인 이름 · 저장 버튼이 꺼진 이유 · 저장 뒤 칸 비움+알림", () => {
  assert.equal(actionLine({ name: "UAT-restart", kind: "systemctl-restart", target: "orbit-e2e-app" }), "UAT-restart: 서비스 재시작 · orbit-e2e-app");
  assert.equal(actionLine({ name: "c", kind: "docker-restart", target: "app" }), "c: 컨테이너 재시작 · app");
  assert.equal(actionLine({ name: "x", kind: "future-kind", target: "t" }), "x: future-kind · t");
  assert.equal(actionSaveBlocked("", ""), "액션 템플릿 이름과 대상을 넣으면 저장할 수 있어요");
  assert.match(actionSaveBlocked("a", " ")!, /대상/);
  assert.match(actionSaveBlocked("", "t")!, /이름/);
  assert.equal(actionSaveBlocked("a", "t"), null);
  const ui = readFileSync(new URL("../../ui/src/pages/observe.tsx", import.meta.url), "utf8");
  assert.match(ui, /const newAction = \{ name: "", target: "", kind: "systemctl-restart" \};/);
  assert.match(ui, /after=\{\(\) => \{\s*setAction\(current => current === action \? \{ \.\.\.newAction, kind \} : current\);\s*setActionKind\(kind\);\s*actions\.reload\(\);\s*\}\}\s*ok="액션 템플릿을 저장했어요"/);
  assert.match(ui, /\.map\(actionLine\)/);
  assert.doesNotMatch(ui, /`\$\{a\.name\}: \$\{a\.kind\} \$\{a\.target\}`/);
});
