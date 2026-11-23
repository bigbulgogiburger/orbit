import assert from "node:assert/strict";
import test from "node:test";
import { makeApp } from "../../src/core/app.ts";
import { maskOrbitAuth } from "../../src/core/auth-secrets.ts";
import { openDb } from "../../src/core/db.ts";
import { consumeLoginToken, mintLoginToken, Sessions } from "../../src/web/auth.ts";

test("RVU-6a preserves Orbit auth documentation and empty values", () => {
  const db = openDb(":memory:");
  try {
    const app = makeApp({ home: ":memory:", db });
    const documentation = [
      "x-orbit-csrf: required",
      "x-orbit-csrf: optional",
      "X-Orbit-CSRF: <token>",
      "x-orbit-csrf: none",
      "x-orbit-csrf: ***",
      "x-orbit-csrf: not-required",
      "orbit_sid_4747=",
      "orbit_sid_4747=none",
      "http://localhost:4747/login?t=preview",
      "/login?t=preview",
      "/login?t=a1B2c",
    ].join("\n");
    assert.equal(maskOrbitAuth(app, documentation), documentation);
  } finally {
    db.close();
  }
});

test("RVU-6a masks issued Orbit auth values and token-like clipped prefixes", () => {
  const db = openDb(":memory:");
  try {
    const app = makeApp({ home: ":memory:", db });
    const login = mintLoginToken(app, "test");
    assert.equal(consumeLoginToken(app, login), "test");
    const { sid, csrf } = new Sessions().create("test");
    const example = "a1B2c3_d-E" + "x".repeat(22);
    for (const [field, value] of [
      ["http://localhost:4747/login?t=", login],
      ["/login?t=", login],
      ["orbit_sid_4747=", sid],
      ["X-Orbit-CSRF: ", csrf],
    ] as const) {
      for (const token of [value, example.slice(0, 10), example.slice(0, 6), "x".repeat(16)]) {
        assert.equal(maskOrbitAuth(app, `${field}${token}; next`), `${field}***; next`);
      }
    }
  } finally {
    db.close();
  }
});
