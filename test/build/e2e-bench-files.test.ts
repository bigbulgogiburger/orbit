import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const bench = new URL("../../e2e/bench/", import.meta.url);

function files(dir = bench, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = prefix + entry.name;
    assert.ok(entry.isDirectory() || entry.isFile(), path + " must be a file or real directory");
    return entry.isDirectory() ? files(new URL(entry.name + "/", dir), path + "/") : [path];
  });
}

const read = (path: string) => readFileSync(new URL(path, bench), "utf8");

test("portable benchmark sources are free of local machine paths and package manifests", () => {
  const forbidden = [/[A-Za-z]:[\\/]/, /C:\\Users/i, /\/Users\//i, /\/home\//i, /\b(?:4747|4791)\b/];
  for (const path of files()) {
    assert.notEqual(path.split("/").at(-1), "package.json", path);
    if (path === "bench.config.json") continue;
    for (const pattern of forbidden) assert.doesNotMatch(read(path), pattern, path);
  }
  const rootPackage = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  assert.deepEqual(rootPackage.files, ["bin/", "dist/", "web/", "README.md"]);
});

test("the local benchmark configuration is gitignored", () => {
  const ignore = readFileSync(new URL("../../.gitignore", import.meta.url), "utf8");
  assert.match(ignore, /^bench\.config\.json\r?$/m);
});

test("the frozen manifest covers the copied tools, rules and config template", () => {
  const expected = files().filter((path) =>
    /^(?:bin|frozen)\/.*\.(?:md|mjs|sh)$/.test(path) || path === "bench.config.example.json");
  const manifest: { files: Record<string, string> } = JSON.parse(read("frozen/SHA256SUMS.json"));
  assert.deepEqual(Object.keys(manifest.files).sort(), expected.sort());
  for (const path of expected) {
    const hash = createHash("sha256").update(read(path).replaceAll("\r\n", "\n")).digest("hex");
    assert.equal(manifest.files[path], hash, path);
  }
});
