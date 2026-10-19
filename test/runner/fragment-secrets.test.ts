import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { outputMasker, variantsOf } from "../../src/runner/secrets.ts";

test("reject: ORB95 r5 D masks a 12 character internal fragment, keeps 11, and masks whole short secrets", () => {
  const value = "0123456789abcdefghijklmnopqrstuvwxyz";
  const mask = outputMasker([value, "pin1234"]);
  assert.equal(mask(`a ${value.slice(6, 18)} b`), "a *** b");
  assert.equal(mask(`a ${value.slice(6, 17)} b`), `a ${value.slice(6, 17)} b`);
  assert.equal(mask("a pin1234 b pin123"), "a *** b pin123");
  assert.equal(mask(`a ${value} b`), "a *** b");
});

test("reject: ORB95 r5 D merges overlapping windows and overlapping secrets without leaving their tails", () => {
  const mask = outputMasker(["abcdefghijklmnopqrstuv", "mnopqrstuv0123456789"]);
  assert.equal(mask("before abcdefghijklmnopqrstuv0123456789 after"), "before *** after");
  assert.equal(mask("abcdefghijklmno / pqrstuv0123456789"), "*** / ***");
  assert.equal(mask("normal diagnosis, code 42, README.md"), "normal diagnosis, code 42, README.md");
});

test("reject: ORB95 r5 D handles every existing JSON escape depth and fragments in the middle", () => {
  const value = 'orb95-"\\\n한글-secret-tail';
  const mask = outputMasker([value]);
  assert.equal(variantsOf(value).length, 9);
  for (const form of variantsOf(value)) {
    assert.equal(mask(`before ${form} after`), "before *** after");
    const part = form.slice(4, -4);
    assert.equal(mask(`before ${part} after`), "before *** after");
  }
});

test("reject: ORB95 r5 D short secrets use whole escaped forms rather than 12 character windows", () => {
  const value = 'ab"c\\d';
  const form = variantsOf(value).at(-1)!;
  const mask = outputMasker([value]);
  assert.equal(mask(`before ${form} after`), "before *** after");
  // A run of backslashes is only a fragment of this short secret's escaped form.
  assert.equal(mask("\\".repeat(16)), "\\".repeat(16));
});

test("reject: ORB95 r5 D keeps shape based masking with no known values", () => {
  assert.equal(outputMasker([])("key sk-abcdefghijklmnopqrstuvwxyz012345"), "key ***");
  assert.equal(outputMasker([])("ordinary text"), "ordinary text");
});

test("reject: ORB95 r5 D scans a 2MB log and 10 secrets within 500ms including preparation", (t) => {
  const values = Array.from({ length: 10 }, (_, i) => createHash("sha256").update(`fake-${i}`).digest("hex"));
  const part = values[3]!.slice(17, 50);
  const text = "ordinary log\n".repeat(Math.ceil(2 * 1024 * 1024 / 13)).slice(0, 2 * 1024 * 1024) + part;
  const start = performance.now();
  const safe = outputMasker(values)(text);
  const elapsed = performance.now() - start;
  t.diagnostic(`2MB/10 secrets prepare+scan: ${elapsed.toFixed(2)}ms`);
  assert.equal(safe.includes(part), false);
  assert.ok(safe.endsWith("***"));
  assert.ok(elapsed < 500, `event loop blocked for ${elapsed.toFixed(2)}ms`);
});

test("reject: ORB95 r5 D merges a 2MB continuous match in linear time", (t) => {
  const start = performance.now();
  assert.equal(outputMasker(["q".repeat(100_000)])("q".repeat(2 * 1024 * 1024)), "***");
  const elapsed = performance.now() - start;
  t.diagnostic(`2MB repeated match prepare+scan: ${elapsed.toFixed(2)}ms`);
  assert.ok(elapsed < 500, `repeated matches blocked for ${elapsed.toFixed(2)}ms`);
});
