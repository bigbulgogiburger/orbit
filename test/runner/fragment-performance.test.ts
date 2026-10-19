import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { maskSecrets, outputMasker } from "../../src/runner/secrets.ts";

const cap = 16 * 1024 * 1024;
const hashes = (prefix: string) => Array.from({ length: 10 }, (_, i) => createHash("sha256").update(`${prefix}${i}`).digest("hex"));
const repeated = (line: string, size: number) => line.repeat(Math.ceil(size / line.length)).slice(0, size);
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
const cases = [
  { name: "r7-hex-16MiB", relative: true, size: cap, make: (size: number) => { const text = repeated("hash=0123456789abcdef\n", size); return { text, values: hashes("fake-r6-"), expected: text }; } },
  { name: "all-matched-cyclic-16MiB", relative: false, size: cap, make: (size: number) => ({ text: repeated("0123456789abcdef", size), values: ["0123456789abcdef".repeat(8)], expected: "***" }) },
  { name: "all-matched-repeat-16MiB", relative: false, size: cap, make: (size: number) => ({ text: "q".repeat(size), values: ["q".repeat(100_000)], expected: "***" }) },
  { name: "r5-ordinary-2MiB", relative: true, size: 2 * 1024 * 1024, make: (size: number) => { const values = hashes("fake-"); const text = repeated("ordinary log\n", size) + values[3]!.slice(17, 50); return { text, values, expected: text.slice(0, size) + "***" }; } },
  { name: "r6-ordinary-16MiB", relative: true, size: cap, make: (size: number) => { const values = hashes("fake-r6-"); const part = values[3]!.slice(17, 50); const text = repeated("ordinary log\n", size - part.length) + part; return { text, values, expected: text.slice(0, size - part.length) + "***" }; } },
];

// BRIEF-8 replaces this PR's absolute deadlines: background load varies 2-4x.
// Alternate the old egress baseline and a fresh factory five times in one process.
// Absolute duration and setTimeout(0) delay remain evidence, not pass conditions.
// BRIEF-10: dense fragments use the deterministic work bound as the primary
// gate. maskSecrets does not mask fragments, so its relative cost there has no
// useful meaning. Keep the 2.5 ratio only for common sparse-fragment inputs.
for (const c of cases) test(`ORB95 r8 performance ${c.name} relative cost and linear scaling`, async (t) => {
  const input = c.make(c.size);
  const base: number[] = [], elapsed: number[] = [], delay: number[] = [], preparation: number[] = [];
  const measure = async (data: ReturnType<typeof c.make>, baseline = false): Promise<number> => {
    const start = performance.now();
    const tick = new Promise<number>((resolve) => setTimeout(() => resolve(performance.now() - start), 0));
    const mask = baseline ? (text: string) => maskSecrets(text, data.values) : outputMasker(data.values);
    const prepared = performance.now();
    const safe = mask(data.text);
    const duration = performance.now() - start;
    const timerDelay = await tick;
    if (!baseline) { preparation.push(prepared - start); delay.push(timerDelay); assert.equal(safe, data.expected); }
    return duration;
  };
  for (let sample = 0; sample < 5; sample++) {
    if (c.relative) base.push(await measure(input, true));
    elapsed.push(await measure(input));
  }
  const small = c.make(4 * 1024 * 1024), large = c.make(cap);
  const smallMs: number[] = [], largeMs: number[] = [];
  for (let sample = 0; sample < 5; sample++) {
    smallMs.push(await measure(small));
    largeMs.push(await measure(large));
  }
  const ratio = c.relative ? median(elapsed) / median(base) : null, linearRatio = median(largeMs) / median(smallMs);
  t.diagnostic(JSON.stringify({ input: c.name, bytes: input.text.length, secrets: input.values.length, baselineMs: base, samplesMs: elapsed, preparationMs: preparation, timerDelayMs: delay, medianBaselineMs: c.relative ? median(base) : null, medianMs: median(elapsed), medianTimerDelayMs: median(delay.slice(0, 5)), ratio, smallMs, largeMs, linearRatio }));
  if (ratio !== null) assert.ok(ratio <= 2.5, `${c.name} fresh factory/baseline median ratio ${ratio.toFixed(2)} exceeds 2.5`);
  // A 4x input scales by 4 for linear work and 16 for quadratic work.
  // Their geometric midpoint is 8; allow gate-load jitter (cyclic was 5.901 vs 6).
  assert.ok(linearRatio <= 8, `${c.name} 16MiB/4MiB median ratio ${linearRatio.toFixed(2)} exceeds 8`);
});
