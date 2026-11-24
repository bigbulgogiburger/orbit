import assert from "node:assert/strict";
import test, { after } from "node:test";
import { OrbitError } from "../../src/core/errors.ts";
import { setSecret } from "../../src/deploy/credentials.ts";
import { jobParameters } from "../../src/deploy/job-config.ts";
import { verifyTarget } from "../../src/deploy/operations.ts";
import { getTarget, lastVerify, saveTarget } from "../../src/deploy/store.ts";
import { addPerson } from "../../src/org/projects.ts";
import { cleanup } from "../web/helpers.ts";
import { world } from "./helpers.ts";

after(cleanup);

test("Jenkins wizard preview leaves a draft disabled and final confirmation binds the inspected job", async () => {
  const w = await world();
  try {
    const draft = { ...getTarget(w.app, w.target.id), configHash: null, enabled: false };
    saveTarget(w.app, draft);
    const previousVerify = lastVerify(w.app, draft.id);
    for (const role of ["viewer", "approver"] as const) {
      const actor = addPerson(w.app, { name: role, role }, "test");
      await assert.rejects(verifyTarget(w.app, draft.id, draft.version, actor.id, w.transport, { preview: true }), { code: "FORBIDDEN" });
    }
    await assert.rejects(setSecret(w.app, draft.id, "token", "superseded", w.owner.id, draft.version - 1), /SETTINGS_CHANGED/);
    const preview = await verifyTarget(w.app, draft.id, draft.version, w.owner.id, w.transport, { preview: true });
    assert.ok(preview.verification.configHash);
    assert.equal(preview.verification.steps[3]?.state, "ok");
    assert.deepEqual(getTarget(w.app, draft.id), draft);
    assert.deepEqual(lastVerify(w.app, draft.id), previousVerify);
    await assert.rejects(verifyTarget(w.app, draft.id, draft.version, w.owner.id, w.transport, { expectedConfigHash: "sha256:" + "a".repeat(64) }), /STALE_JOB_CONFIG/);
    assert.deepEqual(getTarget(w.app, draft.id), draft);
    const final = await verifyTarget(w.app, draft.id, draft.version, w.owner.id, w.transport, { expectedConfigHash: preview.verification.configHash });
    assert.equal(final.enabled, true);
    assert.equal(final.version, draft.version + 1);
    assert.equal(w.state.posts, 0);
  } finally { await w.close(); }
});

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
      define("hudson.model.BooleanParameterDefinition", "SKIP_PASS", "<defaultValue>false</defaultValue>"),
      define("hudson.model.BooleanParameterDefinition", "UNSAFE_KEY", `<defaultValue>${token}</defaultValue>`),
      define("example.credentials.IntegerParameterDefinition", "KEY_COUNT", "<defaultValue>2</defaultValue>"),
      define("hudson.model.ChoiceParameterDefinition", "SORT_KEY", `<choices><string>${token}</string><string>date</string><string>name</string></choices>`),
      define("hudson.model.ChoiceParameterDefinition", "FILTER_KEY", "<choices><string>new</string><string>old</string></choices>"),
      define("hudson.model.ChoiceParameterDefinition", "ENV", '<choices class="java.util.Arrays$ArrayList"><a class="string-array"><string>staging</string><string>prod</string></a></choices>'),
      define("hudson.model.StringParameterDefinition", "NOTE", "<defaultValue>ready &amp; waiting</defaultValue>"),
      define("example.IntegerParameterDefinition", "COUNT", "<defaultValue>3</defaultValue>"),
      define("hudson.model.PasswordParameterDefinition", "PASSWORD", `<defaultValue>${secret}</defaultValue><choices><string>${secret}</string></choices>`),
      define("com.cloudbees.plugins.credentials.CredentialsParameterDefinition", "DEPLOY_AUTH", `<defaultValue>${secret}</defaultValue>`),
      define("hudson.model.StringParameterDefinition", "PLAIN", `<defaultValue>${token}</defaultValue>`),
      ...["DB_PASSWD", "PWD", "APP_PASS", "SIGNING_KEY"].map(name =>
        define("hudson.model.StringParameterDefinition", name, `<defaultValue>${secret}</defaultValue>`)),
      define("hudson.model.StringParameterDefinition", "CACHE_KEY", "<defaultValue>v1</defaultValue>"),
      define("hudson.model.StringParameterDefinition", "BYPASS", "<defaultValue>no</defaultValue>"),
      define("hudson.model.ChoiceParameterDefinition", "REGION", `<choices><string>${token}</string><string>seoul</string></choices>`),
    ].join("");
    w.state.xml = `<project><description>discarded raw Jenkins body</description><properties><hudson.model.ParametersDefinitionProperty><parameterDefinitions>${definitions}</parameterDefinitions></hudson.model.ParametersDefinitionProperty></properties></project>`;
    const gets = w.state.gets;
    const result = await verifyTarget(w.app, w.target.id, w.target.version, w.owner.id, w.transport);
    assert.equal(w.state.gets - gets, 1);
    assert.equal(w.state.posts, 0);
    assert.deepEqual(result.verification.steps.map(s => [s.step, s.state]), [["reach", "ok"], ["auth", "ok"], ["job", "ok"], ["parameters", "ok"]]);
    assert.deepEqual(result.parameters, w.target.parameters, "configured send rules retain their original field");
    assert.deepEqual(result.verification.parameters.filter(p => !p.name.startsWith("ORBIT_")), [
      { name: "DRY_RUN", type: "fixed", default: "true" }, { name: "SKIP_PASS", type: "fixed", default: "false" },
      { name: "UNSAFE_KEY", type: "fixed" }, { name: "KEY_COUNT", type: "integer", default: "2" },
      { name: "SORT_KEY", type: "enum", choices: ["date", "name"] },
      { name: "FILTER_KEY", type: "enum", choices: ["new", "old"], default: "new" },
      { name: "ENV", type: "enum", choices: ["staging", "prod"], default: "staging" },
      { name: "NOTE", type: "string", default: "ready & waiting" }, { name: "COUNT", type: "integer", default: "3" },
      { name: "PASSWORD", type: "secret" }, { name: "DEPLOY_AUTH", type: "secret" }, { name: "PLAIN", type: "string" },
      ...["DB_PASSWD", "PWD", "APP_PASS", "SIGNING_KEY", "CACHE_KEY"].map(name => ({ name, type: "string", defaultHidden: true })),
      { name: "BYPASS", type: "string", default: "no" }, { name: "REGION", type: "enum", choices: ["seoul"] },
    ]);
    for (const raw of [token, secret, "discarded raw Jenkins body"]) assert.ok(!JSON.stringify(result).includes(raw));
  } finally { await w.close(); }
});

test("RF2 job parameter definitions exclude token-shaped defaults and choices at the response boundary", () => {
  const token = "11" + "c".repeat(32);
  const xml = `<project><properties><hudson.model.ParametersDefinitionProperty><parameterDefinitions>
    <StringParameterDefinition><name>LABEL</name><defaultValue>note: ${token}</defaultValue></StringParameterDefinition>
    <ChoiceParameterDefinition><name>ENV</name><choices><string>${token}</string><string>staging</string></choices></ChoiceParameterDefinition>
    </parameterDefinitions></hudson.model.ParametersDefinitionProperty></properties></project>`;
  assert.deepEqual(jobParameters(xml, "project", () => true), [
    { name: "LABEL", type: "string" }, { name: "ENV", type: "enum", choices: ["staging"] },
  ]);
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
