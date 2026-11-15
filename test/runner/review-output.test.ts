// 리뷰 에이전트 구조화 출력 읽기 — 실측 표본(Claude Code 2.1.300 `--output-format json`, codex-cli 0.162.1 `exec --json`, 2026-10-15)에서
// 답 글과 사용량을 읽는다. 막혀야 하는 것(reject:): JSON 아님·잘림·결과 없음·실패 알림·턴 안 끝남·같은 키 두 번은 답을 못 읽음,
// 사용량 칸이 없거나 이상하면 0 이 아니라 모름, 리뷰 사용량을 모르면 위임 run 전체 사용량도 모름.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { type ReviewSpend, addReviewSpend, readStructuredOutput } from "../../src/runner/review-output.ts";
import { parseReviewOutput } from "../../src/runner/review-parse.ts";
import { CLAUDE_SAMPLE, CODEX_SAMPLE, claudeOut, codexOut } from "./helpers.ts";

const claude = (s: string) => readStructuredOutput("claude-json", s);
const codex = (s: string) => readStructuredOutput("codex-jsonl", s);

test("claude 실측 표본: result 의 답 글과 usage 네 칸·추정 금액을 읽는다(답 글은 따로 엄격히 읽힌다)", () => {
  const r = claude(readFileSync(CLAUDE_SAMPLE, "utf8"));
  assert.equal(r.ok, true, r.ok ? "" : r.reason);
  if (!r.ok) return;
  assert.deepEqual(r.spend, { usage: { in: 4, out: 992, cacheRead: 52505, cacheWrite: 31796 }, usd: 0.28472499999999995, costStatus: "estimated" });
  const parsed = parseReviewOutput(r.text);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.ok && parsed.findings.length, 3);
  assert.equal(parsed.ok && parsed.findings.filter((f) => f.required).length, 2);
});

test("codex 실측 표본: 마지막 agent_message 가 답 글(앞의 안내 글이 아님), 사용량은 캐시 겹침을 빼고 센다, 금액은 모름", () => {
  const r = codex(readFileSync(CODEX_SAMPLE, "utf8"));
  assert.equal(r.ok, true, r.ok ? "" : r.reason);
  if (!r.ok) return;
  // input_tokens 57853 은 캐시 41088 을 포함한다 → in = 16765. 추론 85 는 output 207 에 들어 있다.
  assert.deepEqual(r.spend, { usage: { in: 16765, out: 207, cacheRead: 41088, cacheWrite: 0 }, usd: null, costStatus: "unpriced" });
  assert.match(r.text, /^\{"findings":\[\{"required":true/);
  assert.equal(parseReviewOutput(r.text).ok, true);
});

test("codex: 턴이 여럿이면 사용량을 더한다(덜 세지 않게), 캐시 쓰기 칸이 없는 판은 0(입력 칸이 이미 전부 셈)", () => {
  const two = codexOut({ map: (e) => e }).replace(/(\{"type":"turn\.completed".*\})\n$/, "$1\n{\"type\":\"turn.started\"}\n$1\n");
  const r = codex(two);
  assert.equal(r.ok, true, r.ok ? "" : r.reason);
  assert.deepEqual(r.spend.usage, { in: 33530, out: 414, cacheRead: 82176, cacheWrite: 0 });
  const noWrite = codex(codexOut({ usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 7 } }));
  assert.deepEqual(noWrite.spend.usage, { in: 60, out: 7, cacheRead: 40, cacheWrite: 0 });
});

test("reject: claude 출력이 결과 JSON 한 덩어리가 아니면 답을 못 읽음 — 평문 답·잘린 JSON·결과 아닌 이벤트·스트림 줄", () => {
  const sample = readFileSync(CLAUDE_SAMPLE, "utf8");
  const bad: [string, string][] = [
    ["평문 지적 JSON(--output-format 없음)", '{"findings":[]}'],
    ["평문 글", "Looks good to me!"],
    ["잘린 JSON", sample.slice(0, Math.floor(sample.length / 2))],
    ["결과 아닌 이벤트", JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: '{"findings":[]}' }] } })],
    ["stream-json 여러 줄", `${JSON.stringify({ type: "system", subtype: "init" })}\n${sample}`],
    ["빈 출력", ""],
  ];
  for (const [name, out] of bad) {
    const r = claude(out);
    assert.equal(r.ok, false, name);
    assert.equal(r.spend.usage, null, `${name}: 읽지 못한 출력에서 사용량을 지어냈다`);
  }
});

test("reject: claude 가 성공으로 끝내지 않았으면(subtype·is_error) 답을 못 읽음 — 사용량은 구조에 있으면 남긴다", () => {
  for (const over of [{ subtype: "error_max_turns" }, { is_error: true }, { is_error: undefined }, { is_error: "false" }]) {
    const r = claude(claudeOut(over));
    assert.equal(r.ok, false, JSON.stringify(over));
    assert.match(r.ok ? "" : r.reason, /성공으로 끝내지 않았어요/);
    assert.deepEqual(r.spend.usage, { in: 4, out: 992, cacheRead: 52505, cacheWrite: 31796 }, "쓴 토큰은 실패여도 센다");
  }
  const noResult = claude(claudeOut({ result: undefined }));
  assert.equal(noResult.ok, false);
  assert.match(noResult.ok ? "" : noResult.reason, /답 글\(result\)이 없어요/);
  assert.equal(claude(claudeOut({ result: { findings: [] } })).ok, false, "글이 아닌 result");
});

test("reject: claude 결과에 같은 키가 두 번(뒤 값만 남는 JSON.parse) — 답을 못 읽음", () => {
  const dup = claudeOut().replace(/\}\n$/, `,"result":"{\\"findings\\":[]}"}\n`);
  assert.equal(JSON.parse(dup).result, '{"findings":[]}', "시험 전제: 뒤 값이 이긴다");
  const r = claude(dup);
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.reason, /같은 키/);
});

test("reject: claude usage 칸이 빠지거나 이상하면 사용량 모름(0 으로 채우지 않음), 금액이 없으면 unpriced", () => {
  const base = JSON.parse(readFileSync(CLAUDE_SAMPLE, "utf8")).usage as Record<string, unknown>;
  const variants: [string, unknown][] = [
    ["usage 없음", undefined],
    ["캐시 읽기 칸 없음", { ...base, cache_read_input_tokens: undefined }],
    ["캐시 쓰기 칸 없음", { ...base, cache_creation_input_tokens: undefined }],
    ["음수", { ...base, output_tokens: -1 }],
    ["소수", { ...base, input_tokens: 1.5 }],
    ["글자", { ...base, input_tokens: "4" }],
    ["null", { ...base, cache_read_input_tokens: null }],
  ];
  for (const [name, usage] of variants) {
    const r = claude(claudeOut({ usage: usage === undefined ? undefined : JSON.parse(JSON.stringify(usage)) }));
    assert.equal(r.ok, true, `${name}: 답 글은 읽힌다`);
    assert.equal(r.spend.usage, null, name);
  }
  for (const cost of [undefined, -0.5, "0.28", null]) {
    const r = claude(claudeOut({ total_cost_usd: cost }));
    assert.equal(r.spend.usd, null, String(cost));
    assert.equal(r.spend.costStatus, "unpriced", String(cost));
  }
});

test("claude: modelUsage(보조 모델·하위 에이전트 몫까지)가 usage 보다 크면 큰 쪽을 센다 — usage 만 보고 덜 세지 않는다", () => {
  const sample = JSON.parse(readFileSync(CLAUDE_SAMPLE, "utf8")) as { modelUsage: Record<string, unknown> };
  const helper = { inputTokens: 300, outputTokens: 50, cacheReadInputTokens: 0, cacheCreationInputTokens: 1000, costUSD: 0.001 };
  const r = claude(claudeOut({ modelUsage: { ...sample.modelUsage, "claude-helper": helper } }));
  assert.equal(r.ok, true, r.ok ? "" : r.reason);
  assert.deepEqual(r.spend.usage, { in: 304, out: 1042, cacheRead: 52505, cacheWrite: 32796 });
  // modelUsage 가 없는 판은 usage 그대로(표본 값).
  assert.deepEqual(claude(claudeOut({ modelUsage: undefined })).spend.usage, { in: 4, out: 992, cacheRead: 52505, cacheWrite: 31796 });
});

test("reject: claude modelUsage 가 있는데 모양이 이상하면 사용량 모름 — usage 만 믿고 덜 세지 않는다", () => {
  const sample = JSON.parse(readFileSync(CLAUDE_SAMPLE, "utf8")) as { modelUsage: Record<string, Record<string, unknown>> };
  const m = sample.modelUsage["claude-opus-5-5"] as Record<string, unknown>;
  for (const [name, modelUsage] of [
    ["null", null],
    ["배열", [m]],
    ["모델 값이 객체 아님", { x: 5 }],
    ["캐시 쓰기 칸 없음", { a: { ...m, cacheCreationInputTokens: undefined } }],
    ["음수", { a: { ...m, outputTokens: -1 } }],
    ["글자", { a: { ...m, inputTokens: "4" } }],
  ] as [string, unknown][]) {
    const r = claude(claudeOut({ modelUsage: JSON.parse(JSON.stringify(modelUsage)) }));
    assert.equal(r.ok, true, `${name}: 답 글은 읽힌다`);
    assert.equal(r.spend.usage, null, name);
  }
});

test("reject: 답 글이 있는데 입력이나 출력 토큰이 0 이면 CLI 가 기본값을 채운 것 — 0 으로 믿지 않고 모름", () => {
  const zero = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  const zeroModel = { m: { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } };
  assert.equal(claude(claudeOut({ usage: zero, modelUsage: zeroModel })).spend.usage, null, "claude 0 토큰");
  assert.equal(claude(claudeOut({ usage: { ...zero, input_tokens: 10 }, modelUsage: undefined })).spend.usage, null, "claude 출력 0");
  assert.equal(codex(codexOut({ usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 } })).spend.usage, null, "codex 0 토큰");
  assert.equal(codex(codexOut({ usage: { input_tokens: 500, cached_input_tokens: 0, output_tokens: 0 } })).spend.usage, null, "codex 출력 0");
  // 답 글이 없는 실패에서는 0 이 실제일 수 있다(모델을 안 불렀음) — 그대로 둔다.
  const noReply = claude(claudeOut({ subtype: "error_during_execution", is_error: true, result: undefined, usage: zero, modelUsage: undefined }));
  assert.deepEqual(noReply.spend.usage, { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 });
});

test("reject: codex 출력에 JSON 아닌 줄·이벤트 아닌 줄·같은 키 두 번이 있으면 답을 못 읽음", () => {
  const ok = codexOut();
  const bad: [string, string][] = [
    ["평문 지적 JSON(--json 없음)", '{"findings":[]}\n'],
    ["평문 글", "Looks good to me!\n"],
    ["평문 줄이 섞임", `Reading prompt...\n${ok}`],
    ["이벤트 아닌 줄", `${ok}[1,2]\n`],
    ["type 없는 객체", `{"findings":[]}\n${ok}`],
    ["같은 키 두 번", ok.replace('{"type":"turn.started"}', '{"type":"turn.started","type":"turn.started"}')],
    ["빈 출력", "\n"],
  ];
  for (const [name, out] of bad) {
    const r = codex(out);
    assert.equal(r.ok, false, name);
    assert.equal(r.spend.usage, null, name);
  }
});

test("reject: codex 가 실패를 알렸거나(turn.failed·error) 턴이 끝나지 않았거나 답 글이 없으면 답을 못 읽음 — 사용량도 모름", () => {
  const failed = codex(codexOut({ map: (e) => (e.type === "turn.completed" ? { type: "turn.failed", error: { message: "stream error\u0007" } } : e) }));
  assert.equal(failed.ok, false);
  assert.match(failed.ok ? "" : failed.reason, /실패를 알렸어요: stream error$/, "제어 문자는 지운다");
  assert.equal(failed.spend.usage, null);

  const topError = codex(`${codexOut()}{"type":"error","message":"rate limited"}\n`);
  assert.equal(topError.ok, false);
  assert.equal(topError.spend.usage, null, "실패를 알린 출력의 사용량은 모름");

  const noTurn = codex(codexOut({ map: (e) => (e.type === "turn.completed" ? null : e) }));
  assert.equal(noTurn.ok, false);
  assert.match(noTurn.ok ? "" : noTurn.reason, /턴이 끝나지 않았어요/);
  assert.equal(noTurn.spend.usage, null);

  const reopened = codex(`${codexOut()}{"type":"turn.started"}\n`);
  assert.equal(reopened.ok, false, "끝난 뒤 새 턴이 열린 채로 끝남");
  assert.equal(reopened.spend.usage, null);

  const noAnswer = codex(codexOut({ map: (e) => ((e.item as { type?: string } | undefined)?.type === "agent_message" ? null : e) }));
  assert.equal(noAnswer.ok, false);
  assert.match(noAnswer.ok ? "" : noAnswer.reason, /agent_message/);
  assert.notEqual(noAnswer.spend.usage, null, "턴은 끝났으니 사용량은 안다");

  // 설정 경고(item 의 error)는 실패가 아니다 — 표본에 두 줄 있다.
  assert.equal(codex(codexOut()).ok, true);
});

test("reject: codex usage 칸이 빠지거나 이상하면 사용량 모름", () => {
  for (const usage of [null, {}, { input_tokens: 10, output_tokens: 1 }, { input_tokens: 10, cached_input_tokens: 20, output_tokens: 1 }, { input_tokens: 10, cached_input_tokens: 0, output_tokens: -1 }, { input_tokens: 10, cached_input_tokens: 0, output_tokens: 1, cache_write_input_tokens: "0" }]) {
    const r = codex(codexOut({ usage }));
    assert.equal(r.ok, true, `${JSON.stringify(usage)}: 답 글은 읽힌다`);
    assert.equal(r.spend.usage, null, JSON.stringify(usage));
  }
});

test("위임 run 사용량 + 리뷰 사용량: 둘 다 알면 더하고, 리뷰를 안 불렀으면 그대로", () => {
  const brain = { usage: { in: 120, out: 30, cacheRead: 0, cacheWrite: 0 }, usd: 0.01, costStatus: "estimated" as const };
  const rv: ReviewSpend = { usage: { in: 4, out: 992, cacheRead: 52505, cacheWrite: 31796 }, usd: 0.2, costStatus: "estimated" };
  assert.deepEqual(addReviewSpend(brain, null), brain);
  assert.deepEqual(addReviewSpend(brain, rv), { usage: { in: 124, out: 1022, cacheRead: 52505, cacheWrite: 31796 }, usd: 0.21000000000000002, costStatus: "estimated" });
  const sub = addReviewSpend({ ...brain, costStatus: "subscription" }, rv);
  assert.equal(sub.costStatus, "subscription", "구독 두뇌 표시는 그대로");
  const codexRv = addReviewSpend(brain, { usage: { in: 1, out: 1, cacheRead: 0, cacheWrite: 0 }, usd: null, costStatus: "unpriced" });
  assert.equal(codexRv.usd, null, "리뷰 금액을 모르면 합계 금액도 모름");
  assert.equal(codexRv.costStatus, "unpriced");
});

test("reject: 리뷰 사용량을 모르면 위임 run 사용량도 모름 — 두뇌 몫만 세어 덜 적지 않는다", () => {
  const brain = { usage: { in: 120, out: 30, cacheRead: 0, cacheWrite: 0 }, usd: 0.01, costStatus: "estimated" as const };
  const r = addReviewSpend(brain, { usage: null, usd: null, costStatus: "unpriced" });
  assert.equal(r.usage, null);
  assert.equal(r.usd, null);
  assert.equal(r.costStatus, "unpriced");
});
