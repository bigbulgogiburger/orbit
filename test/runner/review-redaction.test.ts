// ORB-91 r1: 구조화 오류는 원문 전체를 가린 뒤 축약한다. 값 모양이 토큰 같지 않은 환경 비밀도 포함한다.
import assert from "node:assert/strict";
import test from "node:test";
import { readStructuredOutput } from "../../src/runner/review-output.ts";
import { maskSecrets } from "../../src/runner/secrets.ts";
import { claudeOut } from "./helpers.ts";

const longSecret = `orb91_fixture_secret_${"z".repeat(60)}`;
const shortSecret = `orb91_fixture_secret_${"z".repeat(4)}`;
const cases = [
  { name: "codex error", kind: "codex-jsonl", secret: longSecret, positions: [0, 240, 320], payload: (s: string) => JSON.stringify({ type: "error", message: s }) },
  { name: "codex turn.failed", kind: "codex-jsonl", secret: longSecret, positions: [0, 240, 320], payload: (s: string) => JSON.stringify({ type: "turn.failed", error: { message: s } }) },
  { name: "claude subtype", kind: "claude-json", secret: shortSecret, positions: [0, 24, 48], payload: (s: string) => claudeOut({ subtype: s, is_error: true }) },
  { name: "claude long subtype", kind: "claude-json", secret: longSecret, positions: [0, 24, 48], payload: (s: string) => claudeOut({ subtype: s, is_error: true }) },
] as const;

function noFragments(text: string, secret: string): void {
  for (let i = 0; i <= secret.length - 8; i++) assert.equal(text.includes(secret.slice(i, i + 8)), false, `비밀의 8자 조각 노출: offset ${i}`);
}

for (const c of cases) {
  for (const position of c.positions) {
    test(`reject: ORB91-r2 parser ${c.name} boundary ${position}`, () => {
      const result = readStructuredOutput(c.kind, c.payload(`${"a".repeat(position)}${c.secret} tail`), (s) => maskSecrets(s, [c.secret]));
      assert.equal(result.ok, false);
      if (result.ok) throw new Error("실패 이벤트를 성공으로 읽음");
      noFragments(result.reason, c.secret);
      assert.ok(result.reason.length <= 500);
      assert.match(result.reason, c.kind === "claude-json" ? /claude 가 성공으로 끝내지 않았어요/ : /codex 가 실패를 알렸어요/);
    });
  }
  test(`reject: ORB91-r2 parser ${c.name} control characters are masked before cleaning`, () => {
    const secret = `orb91_fixture_\nsecret_${"z".repeat(12)}`;
    const result = readStructuredOutput(c.kind, c.payload(secret), (s) => maskSecrets(s, [secret]));
    assert.equal(result.ok, false);
    if (result.ok) throw new Error("실패 이벤트를 성공으로 읽음");
    noFragments(result.reason, secret);
    assert.equal(result.reason.includes("\n"), false);
  });
}

// r2 재현: 정리가 공백 든 비밀을 다시 만들어도, 다시 가린 다음 경계에서 잘라야 한다.
const whitespaceForms = [
  { name: "newline", value: "\n" },
  { name: "tab", value: "\t" },
  { name: "spaces", value: "   " },
] as const;

for (const c of cases) for (const form of whitespaceForms) for (const position of c.positions) {
  test(`reject: ORB91-r3 parser ${c.name} ${form.name} boundary ${position}`, () => {
    const secret = c.secret.replace("_secret_", " secret_");
    const text = `${"a".repeat(position)}${secret.replace(" ", form.value)}`;
    const result = readStructuredOutput(c.kind, c.payload(text), (s) => maskSecrets(s, [secret]));
    assert.equal(result.ok, false);
    if (result.ok) throw new Error("실패 이벤트를 성공으로 읽음");
    noFragments(result.reason, secret);
    assert.doesNotMatch(result.reason, /[\p{Cc}\p{Cf}]/u);
    assert.equal(result.reason.includes("   "), false);
    assert.ok(result.reason.length <= 500);
  });
}

test("reject: ORB91-r3 parser sandbox normalizes before its earlier 500 boundary", () => {
  const secret = longSecret.replace("_secret_", " secret_");
  const payload = JSON.stringify({ type: "item.completed", item: {
    type: "command_execution", status: "failed", exit_code: -1,
    aggregated_output: `Failed to create unified exec process: helper_unknown_error: ${"a".repeat(120)}${" ".repeat(300)}${secret.replace(" ", "\t")}`,
  } });
  const result = readStructuredOutput("codex-jsonl", payload, (s) => maskSecrets(s, [secret]));
  assert.equal(result.ok, false);
  if (result.ok) throw new Error("샌드박스 실패를 성공으로 읽음");
  noFragments(result.reason, secret);
});
