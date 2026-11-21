import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ui = (path: string) => readFileSync(new URL(`../../ui/src/${path}`, import.meta.url), "utf8");

test("ORB-388: only single-line text uses the fit-or-hide layout", () => {
  const row = ui("components/common.tsx");
  assert.match(row, /const fitMeta = !twoLine && !wrapTitle && typeof title === "string"/);
  assert.match(row, /typeof meta === "string" \|\| \(href !== undefined && isValidElement/);
  assert.match(row, /data-list-row-fit-meta=\{fitMeta \? "" : undefined\}/);
  const css = ui("index.css");
  const wide = css.slice(css.indexOf("@media (width >= 40rem) {"), css.indexOf("@media (width < 40rem) {"));
  assert.match(wide, /\[data-list-row-fit-meta\] \{\s*flex-wrap: wrap;\s*max-block-size:[^;]+;\s*overflow: clip;/);
  assert.match(wide, /\[data-list-row-fit-meta\] > :first-child \{\s*max-inline-size: 100%;/);
  assert.match(wide, /\[data-list-row-fit-meta\] > :nth-child\(2\) \{\s*flex: 1 0 auto;/);
});
