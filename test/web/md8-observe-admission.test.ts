// 걷기 8(MD8) 덧붙임 10 - 예산이 없어(입장 막힘) 서버 연결 시험을 시작하지 못하면 그 이유가 「주소 찾기」 줄에 붙어
// 주소를 못 찾은 것처럼 읽혔다. 입장 막힘은 단계의 실패가 아니라 시험 전체의 이유로 보이고, 단계 줄은 '시험하지 않았어요'.
// 서버의 단계 기록(steps[0] 에 admission-blocked)과 예산 규칙(미설정은 통과가 아님)은 그대로다.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { serverTestRows } from "../../ui/src/lib/server-wizard.ts";
import type { SshProbeStep } from "../../ui/src/lib/connect-steps.ts";

const ids = ["resolve", "tcp", "hostkey", "auth", "read"] as const;
const held = (at: number, admission?: SshProbeStep["admission"]): SshProbeStep[] => ids.map((step, i) =>
  i < at ? { step, state: "ok", reason: "ok", ms: 12, problemNext: null }
    : i === at ? { step, state: "blocked", reason: "admission-blocked", ms: 0, problemNext: "retry", ...(admission ? { admission } : {}) }
      : { step, state: "skipped", reason: "previous-blocked", ms: 0, problemNext: null });

test("MD8-10 예산이 없어 시작하지 못하면 이유는 시험 전체에 - 「주소 찾기」 줄은 막힘 · 0ms 가 아니라 '시험하지 않았어요'", () => {
  const { rows, held: why } = serverTestRows(held(0, "BUDGET_UNSET"), 22);
  assert.deepEqual(why, { text: "연결을 시험하지 못했어요.", next: "예산을 아직 정하지 않았어요.", link: { text: "예산 정하러 가기", href: "#/budget" } });
  assert.equal(rows[0]?.label, "주소 찾기");
  for (const row of rows) {
    assert.equal(row.state, "skip", `${row.label} 줄이 막힘으로 보여요`);
    assert.equal(row.text, "시험하지 않았어요.");
    assert.equal(row.ms, null, `${row.label} 줄에 0ms 가 남았어요`);
    assert.equal(row.link, undefined);
    assert.equal(row.action, undefined);
  }
  assert.ok(!rows.some((row) => /예산/.test(row.text + (row.next ?? ""))), "예산 이유가 단계 줄에 붙었어요");
});

test("MD8-10 시험하는 중에 입장이 막혀도(모두 멈춤) 앞 단계 결과는 그대로, 막힌 곳부터만 '시험하지 않았어요'", () => {
  const { rows, held: why } = serverTestRows(held(2, "ESTOP"), 22);
  assert.equal(why?.next, "모두 멈춤 중이에요.");
  assert.equal(why?.link?.href, "#/heartbeat");
  assert.deepEqual(rows.map((row) => row.state), ["ok", "ok", "skip", "skip", "skip"]);
  assert.deepEqual(rows.slice(0, 2).map((row) => row.text), ["주소를 찾았어요.", "열려 있어요."]);
});

test("MD8-10 이유를 모르는 입장 막힘도 전체 이유로 - 모름을 통과처럼 보이지 않고 '다시 시험'으로", () => {
  const { rows, held: why } = serverTestRows(held(0), 22);
  assert.equal(why?.text, "연결을 시험하지 못했어요.");
  assert.match(why?.next ?? "", /이유를 확인하지 못했어요/);
  assert.equal(why?.link, undefined);
  assert.ok(rows.every((row) => row.state === "skip"), "막힌 시험의 단계를 통과로 보여요");
});

test("MD8-10 입장 막힘이 없으면 줄은 지금과 같아요(주소를 못 찾은 것은 그 줄의 막힘)", () => {
  const failed: SshProbeStep[] = ids.map((step, i) => i === 0 ? { step, state: "blocked", reason: "resolve-failed", ms: 40, problemNext: "connection" }
    : { step, state: "skipped", reason: "previous-blocked", ms: 0, problemNext: null });
  const { rows, held: why } = serverTestRows(failed, 22);
  assert.equal(why, null);
  assert.equal(rows[0]?.state, "fail");
  assert.equal(rows[0]?.text, "이 주소를 찾지 못했어요.");
});

test("MD8-10 화면: 연결 시험 줄 위에 전체 이유(예산 정하러 가기 · 다시 시험)를 그리고, 줄은 serverTestRows 로 그려요", () => {
  const src = readFileSync(new URL("../../ui/src/pages/observe-wizard.tsx", import.meta.url), "utf8");
  assert.match(src, /serverTestRows\(rows, f\.mode === "alias" \? undefined : Number\(f\.port\), keyFile\)/);
  assert.doesNotMatch(src, /return serverRows\(rows,/, "단계 줄에 입장 막힘을 붙이던 길이 남았어요");
  assert.match(src, /const admissionHeld = running \|\| progress \? null : serverTest\.held;/, "시험하는 중에는 지난 막힘을 보이지 않아요");
  assert.match(src, /const heldNotice = admissionHeld && <Notice tone="warn">[^]*?\{admissionHeld\.text\} \{admissionHeld\.next\}[^]*?admissionHeld\.link\.href[^]*?onClick=\{rerun\}[^]*?>다시 시험</);
  assert.equal(src.split("{heldNotice}").length - 1, 2, "연결 시험(2단계)과 읽기 시험(3단계) 둘 다에 보여요");
});
