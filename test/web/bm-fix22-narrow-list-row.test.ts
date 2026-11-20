import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const css = readFileSync(new URL("../../ui/src/index.css", import.meta.url), "utf8").replaceAll("\r\n", "\n");

/** 여는 중괄호 위치에서 짝이 맞는 닫는 중괄호까지 - 블록 본문을 돌려준다. */
function blockAt(source: string, open: number) {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "{") depth++;
    else if (source[i] === "}" && --depth === 0) return { start: open, end: i, body: source.slice(open + 1, i) };
  }
  throw new Error("닫는 중괄호 없음");
}
const narrowAt = css.indexOf("@media (width < 40rem) {");
const narrow = blockAt(css, css.indexOf("{", narrowAt));
const outside = css.slice(0, narrowAt) + css.slice(narrow.end + 1);

test("fix22 좁은 폭에서 덧붙임은 제목 아래 둘째 줄 왼쪽에서 시작한다(360 오른쪽 맞춤 꺾임 막기)", () => {
  assert.ok(narrowAt > 0);
  assert.match(narrow.body, /\n  \[data-list-row-end\] \{\s*flex-basis: 100%;\s*justify-content: flex-start;\s*\}/);
  assert.match(narrow.body, /\n  \[data-list-row-time\] \{\s*min-width: 0;\s*text-align: left;\s*\}/);
  // 좁은 폭에서는 빈 줄의 행동 칸 자리와 빈 시각 칸 자리를 비우지 않는다
  assert.match(narrow.body, /\[data-list-rows\]:has\(> li \[data-list-row-action\]:not\(:empty\)\) \{\s*--list-row-reserve: 0px;\s*\}/);
  assert.match(narrow.body, /\[data-list-rows\]:has\(\[data-list-row-time\]:not\(:empty\)\) \[data-list-row-time\]:empty \{\s*display: none;\s*\}/);
  // 이미 있던 좁은 폭 쌓기(스킬)는 그대로
  assert.match(narrow.body, /\.list-row-stack-sm \[data-list-row-end\] \{\s*justify-content: flex-start;\s*\}/);
  assert.match(narrow.body, /\.list-row-stack-sm > :first-child,\s*\.list-row-stack-sm \[data-list-row-end\] \{\s*flex-basis: 100%;\s*\}/);
  assert.match(narrow.body, /\.list-row-stack-sm \[data-list-row-text\] \{\s*flex-flow: row wrap;\s*align-items: baseline;\s*\}/);
  // 보이는 표지·시각이 없는 오른쪽 묶음은 둘째 줄을 따로 차지하지 않는다 - 둘째 줄 규칙들보다 뒤에 있어야 이긴다(RV12)
  const empty = narrow.body.indexOf("[data-list-row-end]:not(:has(> :not(:empty))) {");
  assert.ok(empty > narrow.body.lastIndexOf("[data-list-row-end] {"), "빈 묶음 규칙이 마지막 둘째 줄 규칙 뒤");
  assert.match(narrow.body.slice(empty), /^\[data-list-row-end\]:not\(:has\(> :not\(:empty\)\)\) \{\s*flex-basis: auto;\s*\}/);
});

test("fix22 넓은 폭(640px 이상) 목록 줄 규칙은 바뀌지 않고 좁은 규칙은 조건 블록 밖으로 새지 않는다", () => {
  assert.match(outside, /\[data-list-rows\]:has\(> li \[data-list-row-action\]:not\(:empty\)\) \{\s*--list-row-reserve: var\(--list-row-action-width, 7rem\);\s*\}/);
  assert.match(outside, /\[data-list-rows\]:has\(\[data-list-row-time\]:not\(:empty\)\) \[data-list-row-time\]:empty \{\s*display: inline-block;\s*min-width: 4\.5rem;/);
  assert.doesNotMatch(outside, /\[data-list-row-end\] \{[^}]*justify-content: flex-start/);
  assert.doesNotMatch(outside, /\[data-list-row-end\]:not\(:has/);
  // 넓은 폭의 행동 칸 자리 0 은 맨 처음 기본값 한 곳뿐 - 좁은 폭의 0 이 조건 블록 밖에 복제되면 640px 이상 자리도 0 이 된다(RV12)
  assert.equal(outside.split("--list-row-reserve: 0px;").length - 1, 1);
  assert.ok(outside.indexOf("--list-row-reserve: 0px;") < outside.indexOf("--list-row-reserve: var(--list-row-action-width, 7rem);"));
});

test("fix22 목록 줄 규칙은 @layer 밖이라 Tailwind 유틸리티(justify-end·min-w)를 이긴다", () => {
  const layers: { start: number; end: number }[] = [];
  for (let at = css.indexOf("@layer"); at >= 0; at = css.indexOf("@layer", at + 1)) {
    const brace = css.indexOf("{", at);
    const semi = css.indexOf(";", at);
    if (semi >= 0 && semi < brace) continue; // 층 이름 선언만
    const b = blockAt(css, brace);
    layers.push({ start: at, end: b.end });
  }
  for (const needle of ["[data-list-rows] {", "[data-list-row-action] {", "@media (width < 40rem) {"]) {
    const pos = css.indexOf(needle);
    assert.ok(pos > 0, needle);
    assert.ok(!layers.some((l) => pos > l.start && pos < l.end), needle + " 가 @layer 안에 있다");
  }
});
