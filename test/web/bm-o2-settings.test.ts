import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (name: string) => readFileSync(new URL(`../../ui/src/${name}`, import.meta.url), "utf8");
const pages = ["sism", "trackers", "channels", "exec", "brains"];
for (const page of pages) {
  test(`O2 ${page}: short task subtitle, shared list, no legacy decoration`, () => {
    const text = source(`pages/${page}.tsx`);
    const header = text.slice(text.indexOf("<PageHeader"));
    const subtitle = /description="([^"]+)"/.exec(header)?.[1];
    assert.ok(subtitle && subtitle.length <= 80);
    assert.equal((subtitle.match(/[.!?](?:\s|$)/g) ?? []).length, 1);
    assert.match(text, /<ListGroup/);
    assert.match(text, /<ListRow/);
    assert.doesNotMatch(text, /text-\[(?:9|10|10\.5|11|11\.5)px\]|rounded-(?:2xl|3xl|4xl)|text-brand|bg-brand|\baurora\b|\blift\b|shadow-(?:soft|lift)|shadow-\[var|page-in|backdrop-blur|font-(?:bold|extrabold|black)|(?:radial|linear)-gradient|from-\[#/);
  });
}
test("O2 creation forms are opened from one header action", () => {
  for (const page of ["trackers", "channels", "exec"]) {
    const text = source(`pages/${page}.tsx`);
    assert.match(text, /adding &&/);
    assert.match(text, /variant="boxed"/);
    assert.doesNotMatch(text, /grid-cols-\[minmax\(0,1fr\)_(?:340|360)px\]/);
  }
});
test("O2 model form uses named fields and advanced settings", () => {
  const text = source("components/brain-dialog.tsx");
  assert.match(text, /<Field/);
  assert.match(text, /fieldAria/);
  assert.match(text, />고급 설정<\/summary>/);
  assert.match(text, /type="password"/);
  assert.match(text, /setKeyDraft\(""\)/);
});
