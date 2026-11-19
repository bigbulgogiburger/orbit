import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

type Problem = { file: string; line: number; rule: string; value: string };
const patterns: [string, RegExp][] = [
  ["tiny-text", /\btext-\[(?:9|10|10\.5|11|11\.5)px\]/g],
  ["old-frame", /\b(?:rounded-(?:2xl|3xl|4xl)|text-brand|bg-brand|shadow-soft|shadow-lift|backdrop-blur(?:-[\w.\[\]-]+)?|font-(?:bold|extrabold|black))\b|(?<![\w-])(?:aurora|lift|page-in)(?![\w-])/g],
  ["direct-color", /#[0-9a-f]{3,8}\b|rgba?\(|\b(?:text|bg|border|ring|from|via|to|fill|stroke|shadow)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})(?:\/\d+)?\b/gi],
  ["gradient", /\bbg-(?:linear|gradient)-[\w-]+/g],
];

function scan(source: string, file: string): Problem[] {
  // CSS palette and quiet compatibility definitions are covered by bm-frame-tokens.
  if (file.endsWith(".css")) return [];
  const blankComment = (s: string) => s.replace(/[^\n]/g, " ");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, blankComment).replace(/^[ \t]*\/\/[^\n]*/gm, blankComment);
  const problems: Problem[] = [];
  const largeEmpty: number[] = [];
  const line = (at: number) => code.slice(0, at).split("\n").length;
  for (const [rule, pattern] of patterns) {
    if ((rule === "direct-color" || rule === "gradient") && ["components/mascot.tsx", "components/orbit-hero.tsx"].includes(file)) continue;
    for (const m of code.matchAll(pattern)) problems.push({ file, line: line(m.index), rule, value: m[0] });
  }
  for (const m of code.matchAll(/<EmptyState\b([\s\S]*?)\/>/g)) {
    const definitelyCompact = /\bcompact(?:\s*=\s*\{true\})?(?=\s|\/|$)/.test(m[1]!);
    if (!definitelyCompact) largeEmpty.push(line(m.index));
  }
  // A conservative source candidate: alternate render paths still need screen-lane review.
  if (file.startsWith("pages/") && largeEmpty.length > 1) problems.push({ file, line: largeEmpty[0]!, rule: "multiple-large-empty-candidate", value: largeEmpty.join(",") });
  return problems;
}

const root = new URL("../../ui/src/", import.meta.url);
const files: string[] = [];
function walk(dir: string) {
  for (const e of readdirSync(new URL(dir, root), { withFileTypes: true })) {
    const path = dir + e.name;
    if (e.isDirectory()) walk(path + "/");
    else if (/\.(?:ts|tsx|css)$/.test(path)) files.push(path);
  }
}
walk("");
const problems = files.flatMap(f => scan(readFileSync(new URL(f, root), "utf8"), f));
const owned = (file: string) => file === "index.css" || file === "app.tsx" || file === "pages/login.tsx" || file.startsWith("components/ui/") || ["common", "app-sidebar", "topbar", "command-palette", "toaster", "mascot", "orbit-hero"].some(n => file === `components/${n}.tsx`);

test("ORB-362 frame pins: F-owned files contain no forbidden frame values", () => {
  assert.deepEqual(problems.filter(p => owned(p.file)), []);
});

test("ORB-362 frame pins: all UI files converge on the same rules after the screen lanes merge", t => {
  const summary: Record<string, Record<string, number>> = {};
  for (const p of problems) { const f = summary[p.file] ??= {}; f[p.rule] = (f[p.rule] ?? 0) + 1; }
  t.diagnostic(`FRAME_PIN_REMAINDER=${JSON.stringify(summary)}`);
  assert.deepEqual(problems, [], "Other screen lanes must remove their remaining values before the integrated gate passes.");
});

test("ORB-362 frame pins: scanner rejects tiny text, old shapes, colors, gradients and multiple large empty states", () => {
  const broken = '<><div className="text-[11px] rounded-4xl bg-violet-500 bg-linear-135"/><EmptyState title="a"/><EmptyState title="b"/></>';
  assert.deepEqual(scan(broken, "pages/fixture.tsx").map(p => p.rule).sort(), ["direct-color", "gradient", "multiple-large-empty-candidate", "old-frame", "tiny-text"]);
  assert.deepEqual(scan('<><EmptyState compact/><EmptyState compact={true}/><ListRow title="a"/></>', "pages/fixture.tsx"), []);
  assert.equal(scan('// text-[11px] rounded-4xl\nconst x = "#/work";', "fixture.ts").length, 0, "Comments and route hashes are not color or class values.");
});
