import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { DEFAULT_MAX_OUTPUT } from "../../src/runner/proc.ts";
import { outputMasker } from "../../src/runner/secrets.ts";

test("ORB95 r6 candidate prefixes still require all 12 code units to match", () => {
  const mask = outputMasker(["ab0123456789", "ab9876543210", "\ud800\udc00abcdefghij"]);
  assert.equal(mask("abZZZZZZZZZZ"), "abZZZZZZZZZZ");
  assert.equal(mask("a\udc00ZZZZZZZZZZ"), "a\udc00ZZZZZZZZZZ", "candidate character combinations are not matches");
  assert.equal(mask("ab0123456789 ab9876543210"), "*** ***");
  assert.equal(mask("\ud800\udc00abcdefghij"), "***");
  assert.equal(mask("\ud800\udc00ZZZZZZZZZZ"), "\ud800\udc00ZZZZZZZZZZ");
});

test("ORB95 r6 output masker covers the 16MiB check cap plus 10 secrets", (t) => {
  const values = Array.from({ length: 10 }, (_, i) => createHash("sha256").update(`fake-r6-${i}`).digest("hex"));
  const part = values[3]!.slice(17, 50);
  const text = "ordinary log\n".repeat(Math.ceil(DEFAULT_MAX_OUTPUT / 13)).slice(0, DEFAULT_MAX_OUTPUT - part.length) + part;
  const start = performance.now();
  const safe = outputMasker(values)(text);
  const elapsed = performance.now() - start;
  t.diagnostic(`${DEFAULT_MAX_OUTPUT} bytes / 10 secrets prepare+scan: ${elapsed.toFixed(2)}ms`);
  assert.equal(safe.includes(part), false);
  assert.ok(safe.endsWith("***"));
  // BRIEF-8: the relative/linear assertions for this same input live in
  // fragment-performance.test.ts; this PR's absolute time is diagnostic only.
});
