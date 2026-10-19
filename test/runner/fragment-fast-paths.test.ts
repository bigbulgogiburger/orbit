import assert from "node:assert/strict";
import test from "node:test";
import { maskSecrets, outputMasker, variantsOf } from "../../src/runner/secrets.ts";

// Definition-only oracle; it does not use hashes, skips, or whole extensions.
function reference(text: string, values: readonly string[]): string {
  const windows = new Set<string>(), short: string[] = [];
  for (const value of values) {
    if (value.length < 12) short.push(value);
    else for (const form of variantsOf(value)) for (let i = 0; i <= form.length - 12; i++) windows.add(form.slice(i, i + 12));
  }
  const covered = new Uint8Array(text.length);
  for (let i = 0; i <= text.length - 12; i++) if (windows.has(text.slice(i, i + 12))) covered.fill(1, i, i + 12);
  const parts: string[] = [];
  for (let i = 0; i < text.length;) {
    if (covered[i] === 0) parts.push(text[i++]!);
    else { parts.push("***"); while (covered[i] === 1) i++; }
  }
  return maskSecrets(parts.join(""), short);
}

test("ORB95 r11 whole extension keeps overlapping tails at every ring offset", (t) => {
  const value = "abcdefghijklmnopqrstuvwx", tail = value.slice(-11) + "YZ0123456789";
  let comparisons = 0;
  for (const values of [[value, tail], [tail, value]]) for (let offset = 0; offset < 33; offset++) {
    const mask = outputMasker(values);
    for (const text of [value + tail.slice(11), value + value, value.slice(0, -1), value + "!" + tail, value + "q".repeat(11)]) {
      const input = "!".repeat(offset) + text;
      assert.equal(mask(input), reference(input, values));
      comparisons++;
    }
  }
  t.diagnostic(`extension tail comparisons=${comparisons}`);
});

test("ORB95 r11 shared prefix falls through longest forms without rereading proven input", (t) => {
  const prefix = "0123456789ab";
  const values = [prefix + "x".repeat(80) + "Z", prefix + "x".repeat(40) + "Q" + "z".repeat(20), prefix + "x".repeat(30) + "Y"];
  const texts = [...values, prefix + "x".repeat(45) + "!", prefix + "x".repeat(80) + "!", prefix + "x".repeat(15)];
  let comparisons = 0;
  for (const order of [values, [...values].reverse()]) for (let offset = 0; offset < 33; offset++) {
    const mask = outputMasker(order);
    for (const text of texts) {
      const input = "!".repeat(offset) + text + "!" + values[2];
      assert.equal(mask(input), reference(input, order));
      comparisons++;
    }
  }
  t.diagnostic(`shared prefix comparisons=${comparisons}`);
});

test("ORB95 r11 failed long extension consumes only its proven prefix and resets per call", () => {
  const value = "abcdefghijkl" + "q".repeat(1000) + "Z", mask = outputMasker([value]);
  const failed = value.slice(0, -1) + "!";
  for (const text of [failed.repeat(3), value.repeat(3), failed + value, value.slice(0, -10), "abcdefghijkl" + "q".repeat(11) + "!"]) {
    assert.equal(mask(text), reference(text, [value]));
  }
});

test("ORB95 r11 whole escaped variants and UTF-16 tails retain definition semantics", () => {
  const value = "0123456789ab\"\\\r\n尾🙂end", values = [value, "pin1234"];
  for (const form of variantsOf(value)) for (const text of [form, form.slice(0, -1), form + "!pin1234!" + form, "!" + form.slice(1)]) {
    assert.equal(outputMasker(values)(text), reference(text, values));
  }
  for (const text of ["\0".repeat(63), "\ud800\udc00".repeat(40) + "x", "a".repeat(29) + "\ud800\udc00"]) {
    const secret = text.slice(0, -1);
    assert.equal(outputMasker([secret])(text), reference(text, [secret]));
  }
});
