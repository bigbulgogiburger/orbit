// 5칸 cron 자체 해석(UTC) — *·숫자·,·-·/ 만, 일·요일 둘 다 정하면 하나만 맞아도 됨(하나라도 * 로 시작하면 둘 다), 요일 7 = 일요일, 오지 않는 일정은 null.
import assert from "node:assert/strict";
import test from "node:test";
import { nextRun, parseCron } from "../../src/heartbeat/cron.ts";
import { OrbitError } from "../../src/core/errors.ts";

const at = (s: string): Date => new Date(s);
const next = (expr: string, after: string): string | null => nextRun(parseCron(expr), at(after))?.toISOString() ?? null;

test("nextRun: 분·시·간격·목록·범위 - 늘 after 보다 뒤의 첫 분(UTC)", () => {
  assert.equal(next("* * * * *", "2026-10-13T09:00:30.000Z"), "2026-10-13T09:01:00.000Z");
  assert.equal(next("*/15 * * * *", "2026-10-13T09:00:00.000Z"), "2026-10-13T09:15:00.000Z", "정각이면 그 분은 지난 것");
  assert.equal(next("0 9 * * *", "2026-10-13T09:00:00.000Z"), "2026-10-14T09:00:00.000Z");
  assert.equal(next("30 8-10/2 * * *", "2026-10-13T08:31:00.000Z"), "2026-10-13T10:30:00.000Z");
  assert.equal(next("5,50 * * * *", "2026-10-13T09:06:00.000Z"), "2026-10-13T09:50:00.000Z");
  assert.equal(next("0 0 1 1 *", "2026-10-13T00:00:00.000Z"), "2027-01-01T00:00:00.000Z", "해를 넘긴다");
  assert.equal(next("0 0 29 2 *", "2026-03-01T00:00:00.000Z"), "2028-02-29T00:00:00.000Z", "윤년 2월 29일");
});

test("nextRun: 요일 - 2026-10-13 은 화요일, 7 은 일요일, 일·요일 둘 다 정하면 OR", () => {
  assert.equal(next("0 9 * * 1", "2026-10-13T00:00:00.000Z"), "2026-10-19T09:00:00.000Z", "다음 월요일");
  assert.equal(next("0 9 * * 7", "2026-10-13T00:00:00.000Z"), "2026-10-18T09:00:00.000Z", "7 = 일요일");
  assert.equal(next("0 9 * * 0", "2026-10-13T00:00:00.000Z"), "2026-10-18T09:00:00.000Z");
  assert.equal(next("0 9 15 * 3", "2026-10-13T00:00:00.000Z"), "2026-10-14T09:00:00.000Z", "15일보다 수요일(14일)이 먼저");
  // 요일이 * 로 시작하면(*/7 = 일요일) OR 가 아니라 AND — 15일이면서 일요일인 첫날(2026-11-15). 요일 값을 버리지 않는다(Vixie cron, Codex r1)
  assert.equal(next("0 9 15 * */7", "2026-10-13T00:00:00.000Z"), "2026-11-15T09:00:00.000Z", "요일이 * 로 시작하면 일·요일 둘 다 맞아야 한다");
});

test("reject: 모양이 틀린 일정은 BAD_INPUT - 칸 수·범위·이름·빈 간격·이상한 글자", () => {
  for (const bad of ["", "* * * *", "* * * * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "* * * * 8", "*/0 * * * *", "5-1 * * * *", "MON * * * *", "* * * * MON", "L * * * *", "? * * * *", "1;2 * * * *", "-1 * * * *", "a".repeat(101), "1,,2 * * * *"]) {
    assert.throws(() => parseCron(bad), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT", JSON.stringify(bad));
  }
  assert.throws(() => parseCron(5 as unknown as string), OrbitError);
});

test("reject: 오지 않는 일정(2월 30일)은 null 이고 끝없이 돌지 않는다", () => {
  assert.equal(next("0 0 30 2 *", "2026-10-13T00:00:00.000Z"), null);
  assert.equal(next("0 0 31 4 *", "2026-10-13T00:00:00.000Z"), null);
});

test("reject: 일·요일의 */N 은 '매일' 이 아니다 - 값 집합을 그대로 본다(Codex r1)", () => {
  // */2 일 = 1·3·5… — 10월 1일 0시 뒤 첫 실행은 3일(2일이 아니다)
  assert.equal(next("0 0 */2 * *", "2026-10-01T00:00:00.000Z"), "2026-10-03T00:00:00.000Z");
  // */2 요일 = 일·화·목·토 — 2026-10-13(화) 0시 뒤 첫 실행은 15일(목), 14일(수)이 아니다
  assert.equal(next("0 0 * * */2", "2026-10-13T00:00:00.000Z"), "2026-10-15T00:00:00.000Z");
  // 일이 */2 이고 요일이 정해지면 둘 다 맞아야 한다(Vixie cron) — 홀수 날 중 월요일: 2026-10-19(월, 홀수)
  assert.equal(next("0 0 */2 * 1", "2026-10-13T00:00:00.000Z"), "2026-10-19T00:00:00.000Z");
});
