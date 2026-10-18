import assert from "node:assert/strict";
import test from "node:test";
import { maskTruncatedOutput, variantsOf } from "../../src/runner/secrets.ts";

const secret = `orb91_exact_secret_${"z".repeat(60)}`;

for (const length of [4, 8, 32, secret.length - 1]) {
  test(`reject: ORB91-r4 truncated prefix ${length} is masked`, () => {
    assert.equal(maskTruncatedOutput(`safe ${secret.slice(0, length)}`, [secret]), "safe ***");
  });
}

test("ORB91-r4 truncated output keeps ordinary text and fragments shorter than four", () => {
  assert.equal(maskTruncatedOutput("safe orb", [secret]), "safe orb");
  assert.equal(maskTruncatedOutput("safe ordinary", [secret]), "safe ordinary");
  assert.equal(maskTruncatedOutput("", [secret]), "");
  assert.equal(maskTruncatedOutput("safe orb91", []), "safe orb91");
});

test("ORB91-r4 complete values are masked before considering the trailing prefix", () => {
  assert.equal(maskTruncatedOutput(`safe ${secret}`, [secret]), "safe ***");
  assert.equal(maskTruncatedOutput("safe zzzzzzzz", ["zzzzzzzz"]), "safe ***");
  assert.equal(maskTruncatedOutput(`${secret} ordinary`, [secret]), "*** ordinary");
});

test("reject: ORB91-r4 truncated prefixes cover the existing zero-to-eight JSON escape layers", () => {
  const value = 'orb91_"quoted"_\\path\nend-123456';
  for (const form of variantsOf(value)) {
    for (const length of [4, Math.min(32, form.length - 1), form.length - 1]) {
      assert.equal(maskTruncatedOutput(`safe ${form.slice(0, length)}`, [value]), "safe ***", `escape prefix length ${length}`);
    }
  }
});

test("reject: ORB91-r4 a complete shorter secret must not hide an overlapping longer prefix", () => {
  const value = "orb91_long_secret_overlap_end";
  const result = maskTruncatedOutput(`safe ${value.slice(0, -4)}`, [value, "overlap"]);
  assert.equal(result.includes(value.slice(0, 8)), false);
  assert.ok(result.endsWith("***"));
});

test("reject: ORB91-r4 a byte cap inside UTF-8 does not leave the preceding secret prefix", () => {
  const value = `orb91_exact_${"z".repeat(12)}한글_tail`;
  const bytes = Buffer.from(value);
  const cut = Buffer.byteLength(value.slice(0, value.indexOf("한"))) + 1;
  assert.equal(maskTruncatedOutput(`safe ${bytes.subarray(0, cut).toString("utf8")}`, [value]), "safe ***");
  assert.equal(maskTruncatedOutput("ordinary �", [value]), "ordinary �");
});

test("reject: ORB91-r4 a literal replacement character also counts toward a four-character prefix", () => {
  assert.equal(maskTruncatedOutput("safe abc�", ["abc�tail"]), "safe ***");
});

test("reject: ORB91-r4 long repeated prefixes are handled without searching every substring", () => {
  const value = `${"a".repeat(70_000)}b`;
  assert.equal(maskTruncatedOutput(`safe ${value.slice(0, -1)}`, [value]), "safe ***");
});
