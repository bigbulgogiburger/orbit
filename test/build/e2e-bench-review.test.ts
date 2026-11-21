import assert from "node:assert/strict";
import test from "node:test";

const moduleUrl = (name: string) => new URL(`../../e2e/bench/bin/${name}.mjs`, import.meta.url).href;

test("benchmark diagnostic output masks nested cookies, headers and login links", async () => {
  const { redact } = await import(moduleUrl("redact"));
  const diagnostic = {
    ok: true,
    result: {
      cookies: [
        { name: "orbit_sid_18100", value: "synthetic-session", httpOnly: true },
        { name: "preference", value: "abc" },
      ],
      headers: { "SET-COOKIE": ["another=synthetic-cookie"], Cookie: "preference=abc", "X-CSRF-Token": "a/b" },
      headerPairs: [{ name: "x-orbit-csrf", value: "@!" }],
      headersText: 'Set-Cookie: another="two words"; HttpOnly\r\nCookie: preference=abc\r\nX-Orbit-CSRF: @!\r\nContent-Type: text/plain',
      loginUrl: "http://localhost:18100/login?t=login-fixture",
      encoded: JSON.stringify({ name: "preference", value: "synthetic-encoded-cookie" }),
      metrics: [{ name: "LayoutCount", value: 42 }],
    },
  };
  const output = redact(diagnostic);
  const encoded = JSON.stringify(output);
  for (const secret of ["synthetic-session", "abc", "synthetic-cookie", "a/b", "@!", "two words", "login-fixture", "synthetic-encoded-cookie"]) {
    assert.ok(!encoded.includes(secret), `fixture escaped redaction: ${secret}`);
  }
  assert.deepEqual(output.result.cookies[0], { name: "orbit_sid_18100", value: "<가림>", httpOnly: true });
  assert.deepEqual(output.result.metrics, diagnostic.result.metrics);
  assert.match(output.result.headersText, /Content-Type: text\/plain/);
  assert.deepEqual(JSON.parse(output.result.encoded), { name: "preference", value: "<가림>" });
  assert.equal(redact("  {\"ok\":true}  "), "  {\"ok\":true}  ");
});
