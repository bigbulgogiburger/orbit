import { test } from "node:test";
import assert from "node:assert/strict";
import { VERSION } from "../src/version.ts";

test("VERSION is a semver string", () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/);
});
