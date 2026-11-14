import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { diagnoseToast, diagnosisNote, nextReadText, probeResult, sourceState, DIAG_STATE, SOURCE_STATE } from "../../ui/src/lib/observe.ts";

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
  // 표지는 원천 표지 표(ui/src/lib/observe.ts SOURCE_STATE)에서 기호+글자로 온다(ORB-259) — 확인(probe)만 한 원천은 '연결 확인됨'.
  assert.match(ui, /<StateBadge k=\{sourceState\(s\)\} table=\{SOURCE_STATE\} \/>/);
  const lib = readFileSync(new URL("../../ui/src/lib/observe.ts", import.meta.url), "utf8");
  assert.match(lib, /ok: \{ sym: "✓", text: "읽었어요", tone: "ok" \}/);
  assert.match(ui, /적용 뒤 카드의 '한 번 실행' 을 눌러야 실행돼요/);
});

// ORB-259 — 관측 화면 문구: 확인 결과·원천 표지·진단 표지는 사람 말로(상태 원값을 그대로 내지 않음)
test("ORB-259 probe toast says errors are gathered by regular reads; stopped/unreadable explain why", () => {
  const now = Date.parse("2026-11-15T01:00:00.000Z");
  const ok = probeResult({ status: "ok", problem: null, nextReadAt: "2026-11-15T01:05:00.000Z" }, now);
  assert.equal(ok.tone, "ok"); assert.equal(ok.text, "연결을 확인했어요 — 에러는 정기 읽기(다음: 5분 뒤)에 모아요");
  assert.equal(probeResult({ status: "ok", problem: null, nextReadAt: "2026-11-15T01:00:20.000Z" }, now).text, "연결을 확인했어요 — 에러는 정기 읽기(다음: 곧)에 모아요");
  assert.equal(probeResult({ status: "ok", problem: null }, now).text, "연결을 확인했어요 — 에러는 정기 읽기에 모아요");
  assert.match(probeResult({ status: "stopped", problem: null }, now).text, /모두 멈춤\(ESTOP\) 중이에요/);
  assert.equal(probeResult({ status: "unreadable", problem: "못 읽음 — 호스트 키 확인 전" }, now).text, "연결을 확인하지 못했어요 — 못 읽음 — 호스트 키 확인 전");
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
  const iso = diagnosisNote("no_isolated_executor: 격리된 실행 장소가 없어요", "p 1");
  assert.equal(iso.reason, "격리된 실행 장소가 없어요");
  assert.deepEqual(iso.links.map((l) => l.href), ["#/exec", "#/projects/p%201"]);
  assert.deepEqual(diagnosisNote("ESTOP: 모두 멈춤", null).links.map((l) => l.href), ["#/heartbeat"]);
  assert.deepEqual(diagnosisNote("BUDGET_HARD: 예산 끝", null).links.map((l) => l.href), ["#/budget"]);
  assert.deepEqual(diagnosisNote("관측 자료를 읽었어요", null), { reason: "관측 자료를 읽었어요", links: [] });
  const t = diagnoseToast({ status: "skipped", data: { summary: "no_isolated_executor: 격리된 실행 장소가 없어요" } });
  assert.equal(t.tone, "warn"); assert.equal(t.text, "진단을 건너뛰었어요 — 격리된 실행 장소가 없어요");
  assert.equal(diagnoseToast({ status: "succeeded", data: { summary: "" } }).tone, "ok");
  const ui = readFileSync(new URL("../../ui/src/pages/observe.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(ui, /진단: \{x\.status\}/, "상태 원값(skipped)을 그대로 내지 않는다");
  assert.match(ui, /<StateBadge k=\{x\.status\} table=\{DIAG_STATE\} \/>/);
  assert.match(ui, /ok=\{\(r\) => probeResult\(r\)\}/); assert.match(ui, /ok=\{diagnoseToast\}/);
  assert.match(ui, /s\.status === "stopped" && <> <a href="#\/heartbeat"/);
});
