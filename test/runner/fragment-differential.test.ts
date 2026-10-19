import assert from "node:assert/strict";
import test from "node:test";
import { maskSecrets, outputMasker, variantsOf } from "../../src/runner/secrets.ts";

// Definition-only oracle: enumerate every UTF-16 window, union its range, then whole/shape masking.
function reference(text: string, values: readonly string[]): string {
  const windows = new Set<string>();
  const short: string[] = [];
  for (const value of new Set(values)) {
    if (value.length < 12) short.push(value);
    else for (const form of variantsOf(value)) for (let i = 0; i <= form.length - 12; i++) windows.add(form.slice(i, i + 12));
  }
  const ranges: [number, number][] = [];
  for (let i = 0; i <= text.length - 12; i++) {
    if (!windows.has(text.slice(i, i + 12))) continue;
    const last = ranges.at(-1);
    if (last !== undefined && i <= last[1]) last[1] = i + 12;
    else ranges.push([i, i + 12]);
  }
  let safe = "", copied = 0;
  for (const [start, end] of ranges) { safe += text.slice(copied, start) + "***"; copied = end; }
  return maskSecrets(safe + text.slice(copied), short);
}

test("reject: ORB95 r7 differential checks hash collisions, zero hash, and exact code units", () => {
  const hash = (s: string): number => { let h = 0; for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0; return h; };
  const a = "Aaxxxxxxxxxx", b = "BBxxxxxxxxxx";
  assert.notEqual(a, b);
  assert.equal(hash(a), hash(b), "fixed Rabin-Karp collision must exercise the exact check");
  const cases: [string[], string][] = [
    [[a], `!${b}!${a}!`], [[a, b], `${b}${a}`], [[a, b], "C#xxxxxxxxxx"],
    [["\0".repeat(12)], "a" + "\0".repeat(13) + "b"],
    [["abcdefghijkl", "mnopqrstuvwx"], "abcdefghijklmnopqrstuvwx"],
    [["0123456789abcdefghijkl"], "x0123456789abcdefghijklY"],
    [["\ud800\udc00abcdefghij"], "\ud800\udc00abcdefghij / \ud800\udc00ZZZZZZZZZZ"],
    [["abcdefghijk\ud800"], "abcdefghijk\ud800\udc00"],
    [["abc\r\ndefghijklmno"], "abc\r\ndefghijklmno abc\ndefghijklmno"],
    [["ab\"c\\d", ""], "ab\"c\\d " + "\\".repeat(30)],
    [[], `normal sk-abcdefghijklmnopqrstuvwxyz012345`],
  ];
  // Move the same 12-unit window across the rolling ring's wrap and output boundaries.
  for (let offset = 0; offset < 33; offset++) cases.push([[a, b], "!".repeat(offset) + b + "?" + a + "!"]);
  for (const [values, text] of cases) assert.equal(outputMasker(values)(text), reference(text, values));
});

test("ORB95 r7 differential matches the definition for 6000 seeded mixed inputs and reused matchers", (t) => {
  let state = 0x95a7c0de;
  const pick = (n: number): number => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) % n; };
  const pools = ["0123456789abcdef", "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ", "한글가나다라마바사", "x\ud800\udc00\udbff\udfffY", "ab\r\n\t\"\\", "0aZ한\ud800\udc00\r\n\\\""];
  const make = (pool: string, n: number): string => Array.from({ length: n }, () => pool[pick(pool.length)]).join("");
  let comparisons = 0;
  for (let n = 0; n < 6000; n++) {
    const pool = pools[n % pools.length]!;
    const values = Array.from({ length: 1 + pick(4) }, () => make(pool, pick(38)));
    if (n % 7 === 0) values.push(values[0]!.slice(5) + make(pool, 14));
    if (n % 11 === 0) values.push(values[0]!);
    const form = variantsOf(values[pick(values.length)]!)[pick(9)] ?? values[0]!;
    const offset = pick(form.length + 1);
    const width = [0, 1, 11, 12, 13, 24, form.length][pick(7)]!;
    const part = form.slice(offset, offset + width);
    const texts = [make(pool, pick(80)) + part + make(pool, 17), form + make(pool, 1) + part, make(pools[(n + 1) % pools.length]!, 35)];
    const mask = outputMasker(values);
    for (const text of texts) { assert.equal(mask(text), reference(text, values), `seed 0x95a7c0de case ${n}`); comparisons++; }
    assert.equal(mask(texts[0]!), reference(texts[0]!, values), `reuse case ${n}`);
    comparisons++;
  }
  t.diagnostic(`seed=0x95a7c0de cases=6000 comparisons=${comparisons}; hex/English/Hangul/surrogates/CRLF/escape depths 0..8`);
});

test("reject: ORB95 r8 block hash collisions only shorten shifts and never skip matches", (t) => {
  const block = (s: string): number => (Math.imul(s.charCodeAt(0), 31) + s.charCodeAt(1)) & 0xffff;
  assert.equal(block("Aa"), block("BB"));
  assert.equal(block("\ud800\udc00"), block("\ud801\udbe1"));
  const groups = [
    // A later word's leading collision must not overwrite a zero/end shift.
    ["0123456789Aa", "BBqrstuvwxyz"],
    // Nor may it enlarge the two-unit interior shift needed to reach a match.
    ["01234567AaXY", "BBqrstuvwxyz"],
    ["0123456789\ud800\udc00", "\ud801\udbe1qrstuvwxyz"],
    ["abcdefghij\r\n", "klmnopqrstuv"],
    ["q".repeat(12), "abcabcabcabc"],
  ];
  let comparisons = 0;
  for (const words of groups) for (const values of [words, [...words].reverse()]) {
    const mask = outputMasker(values);
    for (let offset = 0; offset < 45; offset++) {
      const text = "!".repeat(offset) + words[0] + words[1] + "?" + words[0]!.slice(1) + "!";
      assert.equal(mask(text), reference(text, values), `offset=${offset} first=${values[0]}`);
      comparisons++;
    }
  }
  for (const [value, text] of [["q".repeat(12), "q".repeat(17)], ["abcabcabcabc", "abc".repeat(17) + "ab!abcabcabcabc"], ["q".repeat(100) + "X", "q".repeat(200) + "!" + "q".repeat(100) + "X"]]) {
    assert.equal(outputMasker([value!])(text!), reference(text!, [value!]));
    comparisons++;
  }
  const values = ["q".repeat(100) + "X", "q".repeat(50) + "Y"];
  const reused = outputMasker(values);
  for (const text of ["q".repeat(101), values[0]! + values[1]!, values[0]! + "q".repeat(17), "plain"]) {
    assert.equal(reused(text), reference(text, values));
    comparisons++;
  }
  t.diagnostic(`block collision/shift boundaries comparisons=${comparisons}; original 24044 comparisons unchanged`);
});

test("reject: ORB95 r9 three-unit block collisions only shorten shifts", (t) => {
  const block = (s: string): number => ((s.charCodeAt(0) * 31 + s.charCodeAt(1)) * 31 + s.charCodeAt(2)) & 0xffff;
  assert.equal(block("Aax"), block("BBx"));
  assert.equal(block("\ud800\udc00x"), block("\ud801\udbe1x"));
  assert.equal(block("\0\0\0"), block("\0\u0001\uffe1"), "16-bit wrap must only shorten the shift");
  const groups = [
    ["012345678Aax", "BBxqrstuvwxy"], // End/zero shift must survive a later leading collision.
    ["0123456AaxYZ", "BBxqrstuvwxy"], // A two-unit shift reaches a match at offset two.
    ["012345678\ud800\udc00x", "\ud801\udbe1xqrstuvwxy"],
    ["012345678\0\0\0", "\0\u0001\uffe1qrstuvwxy"],
  ];
  let comparisons = 0;
  for (const words of groups) for (const values of [words, [...words].reverse()]) {
    const mask = outputMasker(values);
    for (let offset = 0; offset < 45; offset++) {
      const text = "!".repeat(offset) + words[0] + words[1] + "?" + words[0]!.slice(1) + "!";
      assert.equal(mask(text), reference(text, values), `offset=${offset} first=${values[0]}`);
      comparisons++;
    }
  }
  t.diagnostic(`three-unit collisions/shift boundaries comparisons=${comparisons}; original 24501 comparisons unchanged`);
});
