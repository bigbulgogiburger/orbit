import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { visibleDiffText } from "../../ui/src/lib/plain.ts";
const src = (p: string) => readFileSync(new URL(`../../ui/src/${p}`, import.meta.url), "utf8");

test("DR: invisible diff controls are visible, signs and newlines remain text", () => {
  assert.equal(visibleDiffText("+safe\u202e\u2066\u200b\u200d\u0000\n-old"), "+safe<U+202E><U+2066><U+200B><U+200D><U+0000>\n-old");
  assert.equal(visibleDiffText("a\tb\nc", false), "a<U+0009>b<U+000A>c");
});
test("DR: decision header, strip, changed lines, sticky answers and deployment remain", () => {
  const s = src("pages/repo.tsx");
  assert.match(s, /이 변경을 merge 해도 될까요/);
  assert.match(s, /<StatusStrip/);
  assert.ok(s.indexOf("<StatusStrip") < s.indexOf('<Section title="답하기"'));
  assert.match(s, /lg:sticky lg:top-4/);
  assert.match(s, /<RepoChanges/);
  assert.match(s, /<DeployPanel/);
  assert.match(s, /variant=\{o.answer === "reject" \? "destructive" : "outline"\}/);
  assert.match(s, /freeze=\{seenNow\}/);
  assert.match(s, /gitAnswerBody\(o.answer, f\)/);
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
