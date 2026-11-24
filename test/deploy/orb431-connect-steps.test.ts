import assert from "node:assert/strict";
import test, { after } from "node:test";
import { OrbitError } from "../../src/core/errors.ts";
import { verifyTarget } from "../../src/deploy/operations.ts";
import { cleanup } from "../web/helpers.ts";
import { world } from "./helpers.ts";

after(cleanup);

test("Jenkins verify projects four rule types, strips secret values, and only uses the existing GET", async () => {
  const w = await world();
  try {
    const token = "11" + "a".repeat(32);
    const secret = "masked-password-default";
    const define = (kind: string, name: string, value: string) => `<${kind}><name>${name}</name>${value}</${kind}>`;
    const definitions = [
      define("hudson.model.StringParameterDefinition", "ORBIT_DEPLOYMENT_ID", ""),
      define("hudson.model.StringParameterDefinition", "ORBIT_COMMIT", ""),
      define("hudson.model.BooleanParameterDefinition", "DRY_RUN", "<defaultValue>true</defaultValue>"),
      define("hudson.model.ChoiceParameterDefinition", "ENV", '<choices class="java.util.Arrays$ArrayList"><a class="string-array"><string>staging</string><string>prod</string></a></choices>'),
      define("hudson.model.StringParameterDefinition", "NOTE", "<defaultValue>ready &amp; waiting</defaultValue>"),
      define("example.IntegerParameterDefinition", "COUNT", "<defaultValue>3</defaultValue>"),
      define("hudson.model.PasswordParameterDefinition", "PASSWORD", `<defaultValue>${secret}</defaultValue><choices><string>${secret}</string></choices>`),
      define("hudson.model.StringParameterDefinition", "PLAIN", `<defaultValue>${token}</defaultValue>`),
    ].join("");
    w.state.xml = `<project><description>discarded raw Jenkins body</description><properties><hudson.model.ParametersDefinitionProperty><parameterDefinitions>${definitions}</parameterDefinitions></hudson.model.ParametersDefinitionProperty></properties></project>`;
    const gets = w.state.gets;
    const result = await verifyTarget(w.app, w.target.id, w.target.version, w.owner.id, w.transport);
    assert.equal(w.state.gets - gets, 1);
    assert.equal(w.state.posts, 0);
    assert.deepEqual(result.verification.steps.map(s => [s.step, s.state]), [["reach", "ok"], ["auth", "ok"], ["job", "ok"], ["parameters", "ok"]]);
    assert.deepEqual(result.parameters, w.target.parameters, "configured send rules retain their original field");
    assert.deepEqual(result.verification.parameters.filter(p => !p.name.startsWith("ORBIT_")), [
      { name: "DRY_RUN", type: "fixed", default: "true" }, { name: "ENV", type: "enum", choices: ["staging", "prod"], default: "staging" },
      { name: "NOTE", type: "string", default: "ready & waiting" }, { name: "COUNT", type: "integer", default: "3" },
      { name: "PASSWORD", type: "secret" }, { name: "PLAIN", type: "string" },
    ]);
    for (const raw of [token, secret, "discarded raw Jenkins body"]) assert.ok(!JSON.stringify(result).includes(raw));
  } finally { await w.close(); }
});

test("Jenkins verify reports denied authentication, missing job, or unread definitions with fixed stage states", async () => {
  const w = await world();
  try {
    for (const [httpStatus, code, states] of [
      [401, "AUTH_REJECTED", ["ok", "blocked", "skipped", "skipped"]],
      [404, "JOB_NOT_FOUND", ["ok", "unknown", "blocked", "skipped"]],
      [500, "JOB_CONFIG_UNVERIFIED", ["ok", "unknown", "unknown", "unknown"]],
    ] as const) {
      w.state.configStatus = httpStatus;
      await assert.rejects(verifyTarget(w.app, w.target.id, w.target.version, w.owner.id, w.transport), e => {
        assert.ok(e instanceof OrbitError);
        assert.equal(e.message, code);
        assert.deepEqual((e.detail.steps as { state: string }[]).map(s => s.state), states);
        return true;
      });
    }
    w.state.configStatus = 403;
    const fallback = await verifyTarget(w.app, w.target.id, w.target.version, w.owner.id, w.transport);
    assert.equal(fallback.verification.steps.at(-1)?.state, "unknown");
    assert.deepEqual(fallback.verification.parameters, []);
    assert.equal(w.state.posts, 0);
  } finally { await w.close(); }
});
