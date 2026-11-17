import assert from "node:assert/strict";
import test from "node:test";
import { parseTap } from "../../src/runner/tap.ts";
import { tapText } from "./helpers.ts";

test("정상 요약을 읽는다", () => {
  assert.deepEqual(parseTap(tapText({ pass: 3 })), { parsed: true, counts: { run: 3, passed: 3, failed: 0, skipped: 0 } });
});

test("건너뜀·todo 는 skipped 로, 실패·취소는 failed 로 센다", () => {
  assert.deepEqual(parseTap(tapText({ pass: 1, fail: 1, cancelled: 1, skipped: 1, todo: 2 })), {
    parsed: true,
    counts: { run: 6, passed: 1, failed: 2, skipped: 3 },
  });
});

test("node:test 실제 출력(건너뜀·todo 섞임)을 읽는다 - 합이 맞는다", () => {
  const real = [
    "TAP version 13",
    "# Subtest: a",
    "ok 1 - a",
    "1..5",
    "# tests 5",
    "# suites 0",
    "# pass 1",
    "# fail 1",
    "# cancelled 0",
    "# skipped 1",
    "# todo 2",
    "# duration_ms 159.9286",
  ].join("\n");
  const r = parseTap(real);
  assert.equal(r.parsed, true);
});

test("reject: TAP 머리 줄이 없으면 읽지 못한 것이다", () => {
  const r = parseTap(tapText({ pass: 1 }).replace("TAP version 13\n", ""));
  assert.equal(r.parsed, false);
});

test("reject: 요약 줄이 하나라도 없으면 읽지 못한 것이다", () => {
  const r = parseTap(tapText({ pass: 1 }).replace("# todo 0\n", ""));
  assert.equal(r.parsed, false);
  assert.match((r as { reason: string }).reason, /todo/);
});

test("reject: tests 와 나머지 합이 안 맞으면 읽지 못한 것이다", () => {
  const r = parseTap(tapText({ pass: 3 }).replace("# tests 3", "# tests 9"));
  assert.equal(r.parsed, false);
  assert.match((r as { reason: string }).reason, /안 맞/);
});

test("reject: 요약이 둘 이상이면(테스트 출력이 흉내 낸 경우 포함) 읽지 못한 것이다", () => {
  const r = parseTap(`${tapText({ pass: 1 })}\n# tests 1\n# pass 1`);
  assert.equal(r.parsed, false);
});

test("reject: 빈 출력은 읽지 못한 것이다", () => {
  assert.equal(parseTap("").parsed, false);
});

test("npm test 같은 실행기의 안내 줄이 TAP 앞에 있어도 읽는다", () => {
  const out = `> orbit@0.0.0 test\n> tsx --test "test/**/*.test.ts"\n\n${tapText({ pass: 2 })}`;
  assert.deepEqual(parseTap(out), { parsed: true, counts: { run: 2, passed: 2, failed: 0, skipped: 0 } });
});

test("reject: 본문에 실패(not ok)가 있는데 요약 fail 이 0 이면 읽지 못한 것이다", () => {
  const r = parseTap(tapText({ pass: 1 }).replace("1..1", "1..1\nnot ok 1 - broken"));
  assert.equal(r.parsed, false);
  assert.match((r as { reason: string }).reason, /not ok/);
});

test("TODO·SKIP 지시어가 붙은 not ok 는 실패로 세지 않는다", () => {
  const body = tapText({ pass: 1, todo: 1 }).replace("1..2", "1..2\nnot ok 2 - later # TODO not yet");
  assert.equal(parseTap(body).parsed, true);
});
