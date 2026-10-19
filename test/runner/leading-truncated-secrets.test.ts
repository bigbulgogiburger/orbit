import assert from "node:assert/strict";
import test from "node:test";
import { maskLeadingTruncatedOutput as maskHead, variantsOf } from "../../src/runner/secrets.ts";
const value = "orb95_fake_secret_ABCDEFGHIJKLMNOPQRSTUVWXYZ";

for (const length of [4, 8, 24, value.length - 1]) {
  test(`reject: ORB95 leading-cut secret suffix ${length}`, () => {
    assert.equal(maskHead(`${value.slice(-length)} ordinary`, [value]), "*** ordinary");
  });
}

test("ORB95 leading cut preserves ordinary text, fewer than four characters, and full-value masking", () => {
  assert.equal(maskHead("XYZ ordinary", [value]), "XYZ ordinary");
  assert.equal(maskHead("ordinary", [value]), "ordinary");
  assert.equal(maskHead("", [value]), "");
  assert.equal(maskHead(`${value} ordinary`, [value]), "*** ordinary");
});

test("reject: ORB95 leading cut shares zero-to-eight JSON escape variants", () => {
  const original = 'orb95_"quoted"_\\path\nend-123456';
  for (const form of variantsOf(original)) {
    for (const length of [4, 24, form.length - 1]) {
      assert.equal(maskHead(`${form.slice(-length)} ordinary`, [original]), "*** ordinary");
    }
  }
});

test("reject: ORB95 leading cut handles overlapping values, UTF-8 replacement, and long repeated suffixes", () => {
  const overlap = "start_orb95_long_secret_overlap";
  assert.equal(maskHead(`${overlap.slice(6)} ordinary`, [overlap, "orb95"]), "*** ordinary");
  const unicode = "start_한글_orb95_suffix";
  const bytes = Buffer.from(unicode);
  assert.equal(maskHead(`${bytes.subarray(7).toString("utf8")} ordinary`, [unicode]), "*** ordinary");
  const fourBytes = Buffer.from("prefix_😀_orb95_suffix");
  for (const start of [8, 9, 10]) assert.equal(maskHead(`${fourBytes.subarray(start).toString("utf8")} ordinary`, ["prefix_😀_orb95_suffix"]), "*** ordinary");
  assert.equal(maskHead("�abc ordinary", ["start�abc"]), "*** ordinary");
  const repeated = `b${"a".repeat(70_000)}`;
  assert.equal(maskHead(`${repeated.slice(1)} ordinary`, [repeated]), "*** ordinary");
});
