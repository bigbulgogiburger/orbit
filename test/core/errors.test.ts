// 입력 검사(core/errors) — 글·선택지·정수·숫자·id 검사의 경계값. 경계 밖·제어 문자·모양이 틀린 id 는 BAD_INPUT 으로 막혀야 한다.
import assert from "node:assert/strict";
import test from "node:test";
import { newId } from "../../src/core/app.ts";
import { type ErrorCode, HTTP_OF, OrbitError, idOf, intIn, isId, numIn, oneOfValue, optText, text } from "../../src/core/errors.ts";

const badInput = (fn: () => unknown, label: string): void => {
  assert.throws(fn, (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT", `BAD_INPUT 으로 막혀야 한다: ${label}`);
};

test("text: 글이 아니면 막는다", () => {
  for (const v of [undefined, null, 0, 1, true, {}, [], ["a"]]) badInput(() => text(v, "제목"), JSON.stringify(v) ?? "undefined");
});

test("text: 한 줄 칸은 앞뒤 공백을 걷고, 걷은 뒤 비면 막는다", () => {
  assert.equal(text("  제목  ", "제목"), "제목");
  badInput(() => text("", "제목"), "빈 글");
  badInput(() => text("    ", "제목"), "공백만");
  badInput(() => text("\n\t ", "제목"), "공백 문자만");
});

test("text: 길이 경계 — 기본 1~200, max·min 을 주면 그 안만", () => {
  assert.equal(text("a".repeat(200), "제목").length, 200);
  badInput(() => text("a".repeat(201), "제목"), "201자");
  assert.equal(text("a".repeat(80), "이름", { max: 80 }).length, 80);
  badInput(() => text("a".repeat(81), "이름", { max: 80 }), "max+1");
  badInput(() => text("ab", "코드", { min: 3 }), "min-1");
  assert.equal(text("abc", "코드", { min: 3 }), "abc");
});

test("reject: 한 줄 칸의 줄바꿈·탭·CR 은 막는다(로그·헤더 끼워넣기 방지)", () => {
  for (const v of ["a\nb", "a\rb", "a\tb", "a\r\nb"]) badInput(() => text(v, "제목"), JSON.stringify(v));
});

test("reject: 제어 문자(NUL·BEL·ESC·DEL·C1)는 한 줄·여러 줄 모두 막는다 — 터미널 색 코드 끼워넣기 방지", () => {
  const ctrls = ["a\u0000b", "a\u0007b", "\u001b[31mred\u001b[0m", "a\u007fb", "a\u0085b", "a\u009b31mb", "a\u000bb", "a\u000cb"];
  for (const v of ctrls) {
    badInput(() => text(v, "제목"), `한 줄 ${JSON.stringify(v)}`);
    badInput(() => text(v, "본문", { multiline: true, max: 1000 }), `여러 줄 ${JSON.stringify(v)}`);
  }
});

test("reject: 방향 제어·보이지 않는 글자(U+202E·U+2066·U+200B·U+FEFF 등)는 막는다 — 카드 제목 눈속임 방지, 이모지 이음(U+200D)은 받는다", () => {
  const tricks = ["승인‮거절", "a‪b", "a⁦b⁩", "a​b", "a﻿b", "a‎b", "a‏b"];
  for (const v of tricks) {
    badInput(() => text(v, "제목"), `한 줄 ${JSON.stringify(v)}`);
    badInput(() => text(v, "본문", { multiline: true, max: 1000 }), `여러 줄 ${JSON.stringify(v)}`);
  }
  assert.equal(text("팀 \u{1F468}‍\u{1F469}", "제목"), "팀 \u{1F468}‍\u{1F469}");
});

test("text multiline: 줄바꿈·탭은 받고 CRLF 는 LF 로 맞춘다, 공백은 걷지 않는다", () => {
  assert.equal(text("a\r\nb\r\nc", "본문", { multiline: true }), "a\nb\nc");
  assert.equal(text("a\tb\nc", "본문", { multiline: true }), "a\tb\nc");
  assert.equal(text(" a ", "본문", { multiline: true }), " a ");
  badInput(() => text("a".repeat(201), "본문", { multiline: true }), "여러 줄도 max 를 지킨다");
});

test("text: 오류는 OrbitError(BAD_INPUT)이고 어떤 칸인지 말한다", () => {
  try {
    text(5, "프로젝트 이름");
    assert.fail("던져야 한다");
  } catch (e) {
    assert.ok(e instanceof OrbitError);
    assert.equal(e.code, "BAD_INPUT");
    assert.match(e.message, /프로젝트 이름/);
  }
});

test("optText: 없음(undefined·null·빈 글)은 null, 있으면 text 와 같은 규칙", () => {
  assert.equal(optText(undefined, "고객사"), null);
  assert.equal(optText(null, "고객사"), null);
  assert.equal(optText("", "고객사"), null);
  assert.equal(optText(" acme ", "고객사"), "acme");
  badInput(() => optText(0, "고객사"), "숫자 0 은 없음이 아니다");
  badInput(() => optText(false, "고객사"), "false 는 없음이 아니다");
  badInput(() => optText("a".repeat(41), "고객사", { max: 40 }), "max+1");
  badInput(() => optText("a\nb", "고객사"), "한 줄 칸 줄바꿈");
});

test("oneOfValue: 목록에 정확히 있는 글만 — 대소문자·공백·프로토타입 이름은 막는다", () => {
  const xs = ["owner", "approver", "viewer"] as const;
  assert.equal(oneOfValue("viewer", xs, "역할"), "viewer");
  for (const v of ["Owner", " owner", "owner ", "", "admin", "__proto__", "constructor", "toString", "length"]) badInput(() => oneOfValue(v, xs, "역할"), JSON.stringify(v));
  for (const v of [undefined, null, 0, true, ["owner"], { toString: () => "owner" }]) badInput(() => oneOfValue(v, xs, "역할"), String(v));
});

test("intIn: 경계 포함 — min·max 는 받고 하나 밖은 막는다, 숫자 모양 글도 받는다", () => {
  assert.equal(intIn(10, "간격", 10, 86_400), 10);
  assert.equal(intIn(86_400, "간격", 10, 86_400), 86_400);
  assert.equal(intIn("300", "간격", 10, 86_400), 300);
  assert.equal(intIn("007", "간격", 1, 10), 7);
  assert.equal(intIn("-3", "차이", -5, 5), -3);
  assert.equal(intIn(5.0, "간격", 1, 10), 5);
  badInput(() => intIn(9, "간격", 10, 86_400), "min-1");
  badInput(() => intIn(86_401, "간격", 10, 86_400), "max+1");
  badInput(() => intIn("9", "간격", 10, 86_400), "글 min-1");
});

test("reject: intIn 은 소수·지수·16진·공백 섞인 글·NaN·무한·불리언·전각 숫자를 막는다", () => {
  const bad: unknown[] = [1.5, "1.5", "1e3", "0x10", " 5", "5 ", "", "abc", "5abc", Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, true, null, undefined, [], {}, [5], "５", 2 ** 53 + 2];
  for (const v of bad) badInput(() => intIn(v, "간격", 0, 1_000_000), String(v));
});

test("numIn: 경계 포함, 소수 받음 — 경계 밖·NaN·무한·빈 글은 막는다", () => {
  assert.equal(numIn(0, "비율", 0, 1), 0);
  assert.equal(numIn(1, "비율", 0, 1), 1);
  assert.equal(numIn(0.25, "비율", 0, 1), 0.25);
  assert.equal(numIn("0.5", "비율", 0, 1), 0.5);
  for (const v of [-0.0001, 1.0001, Number.NaN, Number.POSITIVE_INFINITY, "Infinity", "-Infinity", "", "   ", "abc", "0.5.1", null, undefined, true, [0.5], {}]) badInput(() => numIn(v, "비율", 0, 1), String(v));
});

test("isId·idOf: newId 가 만든 id 는 통과하고 그대로 돌려준다", () => {
  for (const prefix of ["prj", "agt", "work", "goal", "run", "psn"]) {
    const id = newId(prefix, new Date("2026-10-13T09:00:00Z"));
    assert.equal(isId(id), true, id);
    assert.equal(idOf(id, "대상"), id);
  }
  assert.equal(isId("a-0-00000000"), true);
  assert.equal(isId(`${"a".repeat(12)}-${"z".repeat(12)}-deadbeef`), true);
});

test("reject: 모양이 틀린 id — 대문자·자릿수·끝 줄바꿈·경로·공백·글 아닌 값은 막는다", () => {
  const bad: unknown[] = [
    "",
    "PRJ-abc-12345678",
    "prj-ABC-12345678",
    "prj-abc-1234567",
    "prj-abc-123456789",
    "prj-abc-1234567g",
    "prj-abc-ABCDEF12",
    "prj--12345678",
    "-abc-12345678",
    "prj-abc-",
    "prj-abc-12345678\n",
    " prj-abc-12345678",
    "prj-abc-12345678 ",
    "../prj-abc-12345678",
    "prj-abc-12345678/../x",
    "prj-abc-12345678' OR '1'='1",
    `${"a".repeat(13)}-abc-12345678`,
    `prj-${"a".repeat(13)}-12345678`,
    "prj_abc_12345678",
    123,
    null,
    undefined,
    {},
    ["prj-abc-12345678"],
  ];
  for (const v of bad) {
    assert.equal(isId(v), false, `id 로 통과했다: ${JSON.stringify(v)}`);
    badInput(() => idOf(v, "프로젝트"), JSON.stringify(v) ?? "undefined");
  }
});

test("HTTP_OF: 모든 거절 코드는 4xx·5xx 로 간다(HOLD 가 성공 상태로 새지 않는다)", () => {
  const codes: ErrorCode[] = ["BAD_INPUT", "NOT_FOUND", "CONFLICT", "FORBIDDEN", "HOLD", "UNAVAILABLE"];
  for (const c of codes) assert.ok(HTTP_OF[c] >= 400, `${c} → ${HTTP_OF[c]}`);
  assert.equal(HTTP_OF.HOLD, 409);
  assert.equal(HTTP_OF.FORBIDDEN, 403);
  assert.deepEqual(Object.keys(HTTP_OF).sort(), [...codes].sort());
});

test("reject: 단어 이음·보이지 않는 구분자·소프트 하이픈·한글 채움 문자도 보이지 않는 글자로 거절", () => {
  for (const ch of ["\u2060", "\u2061", "\u2062", "\u2063", "\u2064", "\u00ad", "\u3164", "\u115f", "\u180e"])
    assert.throws(() => text(`결제${ch}승인`, "제목"), (e: unknown) => e instanceof OrbitError && e.code === "BAD_INPUT", ch.codePointAt(0)?.toString(16));
  assert.equal(text("👨‍👩‍👧 가족", "제목"), "👨‍👩‍👧 가족", "이모지 이음(U+200D)은 허용");
});
