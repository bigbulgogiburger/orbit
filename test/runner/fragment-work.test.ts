import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { outputMasker, variantsOf } from "../../src/runner/secrets.ts";

// Instrument the actual source in a test-only in-memory module. Production has
// no counter branches, test exports, or instrumentation imports. Preparation
// reads word.charCodeAt; only reads from the output text count toward the cap.
const source = await readFile(new URL("../../src/runner/secrets.ts", import.meta.url), "utf8");
const inputSites = source.match(/text\.charCodeAt\(/g)?.length ?? 0;
assert.ok(inputSites > 0, "instrumentation must find actual input reads");
let instrumented = source.replaceAll("text.charCodeAt(", "__readInput(text, ");
const lookupStart = instrumented.indexOf("function outputWindowSlot(");
const lookupEnd = instrumented.indexOf("\n/**", lookupStart);
assert.ok(lookupStart >= 0 && lookupEnd > lookupStart, "instrument the real lookup helper");
let lookup = instrumented.slice(lookupStart, lookupEnd);
assert.equal(lookup.match(/while \(table\[slot\] !== 0\) \{/g)?.length, 1);
lookup = lookup.replace(/^(function outputWindowSlot\([^\n]+\{)/, "$1\n  __counts.windowChecks++;");
assert.ok(lookup.includes("__counts.windowChecks++"));
lookup = lookup.replace("while (table[slot] !== 0) {", "while (table[slot] !== 0) {\n    __counts.windowChecks++;");
instrumented = instrumented.slice(0, lookupStart) + lookup + instrumented.slice(lookupEnd);
// BRIEF-11 clarification: WM3 reads a suffix before filling a candidate's
// prefix. Read order is diagnostic; only the search cursor must not rewind.
const cursorLoop = instrumented.includes("for (let i = width - 1; i < text.length;) {")
  ? "for (let i = width - 1; i < text.length;) {" : "while (true) {";
assert.equal(instrumented.split(cursorLoop).length, 2);
instrumented = instrumented.replace(cursorLoop, cursorLoop + "\n    __cursor(i);");
instrumented = instrumented.replace(/^(function extendOutputMatch\([^\n]+\{)/m, "$1\n  __counts.extensionAttempts++;");
instrumented += `
let __visits = new Uint32Array(0);
let __last = -1;
let __lastCursor = -1;
let __counts = { inputReads: 0, windowChecks: 0, maxVisits: 0, backwardsReads: 0, cursorRewinds: 0, outOfBounds: 0, extensionAttempts: 0 };
export function __resetWork(size) {
  __visits = new Uint32Array(size); __last = -1; __lastCursor = -1;
  __counts = { inputReads: 0, windowChecks: 0, maxVisits: 0, backwardsReads: 0, cursorRewinds: 0, outOfBounds: 0, extensionAttempts: 0 };
}
export function __work() { return { ...__counts }; }
function __cursor(at) {
  if (at < __lastCursor) __counts.cursorRewinds++;
  __lastCursor = at;
}
function __readInput(text, at) {
  __counts.inputReads++;
  if (at < 0 || at >= text.length) __counts.outOfBounds++;
  else {
    const visits = ++__visits[at];
    __counts.maxVisits = Math.max(__counts.maxVisits, visits);
    if (at <= __last) __counts.backwardsReads++;
    __last = at;
  }
  return text.charCodeAt(at);
}
`;
type Counts = { inputReads: number; windowChecks: number; maxVisits: number; backwardsReads: number; cursorRewinds: number; outOfBounds: number; extensionAttempts: number };
const measured = await import("data:text/javascript;base64," + Buffer.from(stripTypeScriptTypes(instrumented)).toString("base64")) as {
  outputMasker: typeof outputMasker; __resetWork(size: number): void; __work(): Counts;
};

const cap = 1024 * 1024;
const repeat = (line: string) => line.repeat(Math.ceil(cap / line.length)).slice(0, cap);
const hashes = Array.from({ length: 10 }, (_, i) => createHash("sha256").update(`fake-r6-${i}`).digest("hex"));
const long = Array.from({ length: 10 }, (_, i) => Array.from({ length: 32 }, (_, j) => createHash("sha256").update(`r10-${i}-${j}`).digest("hex")).join(""));
const cases = [
  ...[12, 24, 33, 64, 200, 1000].map((length) => {
    const values = length <= 33 ? hashes : long;
    const part = values[0]!.slice(17, 17 + length);
    return { name: `separated-fragment-${length}`, values, text: repeat(`INFO fragment=${part} status=200\n`) };
  }),
  { name: "whole-secret-repeat", values: long, text: repeat(`INFO value=${long[0]} status=200\n`) },
  { name: "all-matched-cyclic", values: ["0123456789abcdef".repeat(8)], text: repeat("0123456789abcdef") },
  { name: "all-matched-repeat", values: ["q".repeat(100_000)], text: repeat("q") },
  { name: "hex-log", values: hashes, text: repeat("hash=0123456789abcdef\n"), sparse: true },
  { name: "ordinary-English-log", values: hashes, text: repeat("ordinary log\n"), sparse: true },
  { name: "ordinary-Hangul-log", values: hashes, text: repeat("일반 처리 기록입니다\n"), sparse: true },
  { name: "mixed-escape-depths", values: ["abc\r\ndef\"ghi\\jklmnop"], text: repeat(variantsOf("abc\r\ndef\"ghi\\jklmnop").filter((_, i) => i <= 4).join(" ordinary ")) },
  { name: "hash-collision-pairs", values: ["Aaxxxxxxxxxx", "BBxxxxxxxxxx"], text: repeat("Aaxxxxxxxxxx!BBxxxxxxxxxx!C#xxxxxxxxxx!") },
  { name: "repeated-failed-prefix", values: ["abcdefghijkl" + "q".repeat(1000) + "Z"], text: repeat("abcdefghijkl" + "q".repeat(1000) + "! ordinary ") },
];

for (const c of cases) test(`ORB95 r10 bounded work ${c.name}`, (t) => {
  const mask = measured.outputMasker(c.values);
  measured.__resetWork(c.text.length);
  const safe = mask(c.text);
  const counts = measured.__work();
  // windowChecks counts one hash query plus each occupied table slot visited,
  // including hash collisions. Exact comparisons use cached integer pairs.
  t.diagnostic(JSON.stringify({ input: c.name, length: c.text.length, ...counts, inputReadSites: inputSites }));
  assert.equal(safe, outputMasker(c.values)(c.text), "instrumentation preserves product output");
  assert.ok(counts.windowChecks <= 3 * c.text.length, `${c.name}: window checks ${counts.windowChecks} > 3n`);
  assert.ok(counts.inputReads <= 3 * c.text.length, `${c.name}: input reads ${counts.inputReads} > 3n`);
  assert.ok(counts.maxVisits <= 3, `${c.name}: one input position read ${counts.maxVisits} times`);
  assert.equal(counts.cursorRewinds, 0, "search cursor never rewinds");
  assert.equal(counts.outOfBounds, 0);
  if ("sparse" in c && c.sparse) assert.ok(counts.inputReads <= 0.6 * c.text.length, `${c.name}: input reads ${counts.inputReads} > 0.6n`);
});
