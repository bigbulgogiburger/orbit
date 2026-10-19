import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { VERSION } from "../src/version.ts";

test("VERSION is a semver string", () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
});

test("VERSION is the package.json version (orbit --version must not drift from the package)", () => {
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(VERSION, pkg.version);
});
