import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { visibleDiffText } from "../../ui/src/lib/plain.ts";
const src = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");

test("DR: invisible diff controls are visible, signs and newlines remain text", () => {
  assert.equal(visibleDiffText("+safe\u202e\u2066\u200b\u200d\u0000\n-old"), "+safe<U+202E><U+2066><U+200B><U+200D><U+0000>\n-old");
  assert.equal(visibleDiffText("a\tb\nc", false), "a<U+0009>b<U+000A>c");
});
test("DR-7: multi-line diff keeps tabs, hides line-end CR only, and marks mid-line CR and line separators", () => {
  // 탭 들여쓰기(Go·Makefile)와 CRLF 파일은 읽을 수 있게
  assert.equal(visibleDiffText("+\tif x {\r\n-\t\treturn\r\n"), "+\tif x {\n-\t\treturn\n");
  assert.equal(visibleDiffText("+last line\r"), "+last line");
  // 줄 가운데 CR·U+2028·U+2029 는 <pre> 안에서 줄을 흉내 낼 수 있어 표지로
  assert.equal(visibleDiffText("+a\rb\n+c -fake x"), "+a<U+000D>b\n+c<U+2028>-fake<U+2029>x");
  // 방향 바꾸기 문자는 그대로 표시
  assert.equal(visibleDiffText("+‮evil⁦\t\r\n"), "+<U+202E>evil<U+2066>\t\n");
  // 한 줄(경로)은 탭·CR 도 표시한다
  assert.equal(visibleDiffText("a\r", false), "a<U+000D>");
  // 옛 목록(소프트 하이픈·결합 자모 이음·채움 문자·변형 선택자 등)은 유니코드 속성 묶음으로 바꾼 뒤에도 모두 표지로
  for (const cp of [0xad, 0x34f, 0x61c, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x180e, 0x3164, 0xfe00, 0xfe0f, 0xffa0]) {
    const hex = cp.toString(16).toUpperCase().padStart(4, "0");
    assert.equal(visibleDiffText(`+a${String.fromCodePoint(cp)}b`), `+a<U+${hex}>b`, hex);
  }
  assert.equal(visibleDiffText("+한글 abc é"), "+한글 abc é", "보이는 글자는 그대로");
});
test("DR: decision header, strip, changed lines, sticky answers and deployment remain", () => {
  const s = src("pages/repo.tsx");
  assert.match(s, /이 변경을 merge 해도 될까요/);
  assert.match(s, /<StatusStrip/);
  assert.ok(s.indexOf("<StatusStrip", s.indexOf("return <div")) < s.indexOf("{decisionActions}"));
  assert.match(s, /min-\[960px\]:data-\[merged=false\]:sticky min-\[960px\]:top-\[72px\]/);
  assert.match(s, /<RepoChanges/);
  assert.match(s, /<DeployPanel/);
  assert.match(s, /<DecidePanel[^]*?defer=\{canAnswer[^]*?reject=\{canAnswer/);
  assert.match(s, /repoAction\(\{/);
  assert.match(src("lib/one-act-card.ts"), /gitAnswerBody\(answer, \{[^]*?viewHash: seen\.seenViewHash/);
  assert.match(src("components/one-act.tsx"), /\[defer, reject\]\.map\(\(item, index\)[^]*?onClick=\{e => press\(item, index === 0 \? "defer" : "reject", e\.currentTarget\)\}/);
  assert.match(src("components/merge-gate.tsx"), /<NextUp/);
});
test("DR: diff is immutable read separate from SSE, accessible and errors are explicit", () => {
  const s = src("components/repo-changes.tsx");
  assert.doesNotMatch(s, /useApi|dangerouslySetInnerHTML|innerHTML|overflow-y|max-h-/);
  assert.match(s, /cache.current.get\(url\)/);
  assert.match(s, /aria-expanded=\{open\}/);
  assert.match(s, /tabIndex=\{0\}/);
  assert.match(s, /overflow-x-auto/);
  assert.match(s, /바뀐 파일을 읽지 못했어요/);
  assert.match(s, /내용을 읽지 못했어요/);
  assert.match(s, /totals.added \+ data.totals.deleted <= 80/);
});
