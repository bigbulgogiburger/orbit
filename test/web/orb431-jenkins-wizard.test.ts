import assert from "node:assert/strict";
import test from "node:test";
import { parseSpec } from "../../src/deploy/store.ts";
import { parameters } from "../../src/deploy/card.ts";
import * as wizard from "../../ui/src/lib/deploy-wizard.ts";
import type { JobParameter } from "../../src/deploy/types.ts";

const definitions: JobParameter[] = [
  { name: "DRY_RUN", type: "fixed", default: "true" }, { name: "ENV", type: "enum", choices: ["stage", "prod"] },
  { name: "NOTE", type: "string" }, { name: "COUNT", type: "integer" }, { name: "PASSWORD", type: "secret" },
  { name: "ORBIT_COMMIT", type: "string" },
];

test("S5 table rules survive the real server parser and card value resolver", () => {
  const raw = {
    DRY_RUN: { kind: "fixed", value: "false" }, ENV: { kind: "enum", values: ["stage", "prod"] },
    NOTE: { kind: "string", max: 200 }, COUNT: { kind: "integer", min: -3, max: 10 },
  };
  const result = wizard.readWizardRules(JSON.stringify(raw), definitions);
  assert.deepEqual(result, { rules: raw });
  const spec = parseSpec({ name: "stage", projectId: "project", endpoint: "https://ci.example", job: "a/b", transport: { kind: "https" }, parameters: result.rules });
  assert.deepEqual(parameters({ parameters: spec.parameters } as Parameters<typeof parameters>[0], { ENV: "prod", NOTE: "ready", COUNT: "-3" }), {
    COUNT: "-3", DRY_RUN: "false", ENV: "prod", NOTE: "ready",
  });
  for (const invalid of [
    { PASSWORD: { kind: "fixed", value: "value" } }, { ORBIT_COMMIT: { kind: "fixed", value: "value" } },
    { ENV: { kind: "enum", values: [] } }, { ENV: { kind: "enum", values: ["prod", "prod"] } },
    { ENV: { kind: "enum", values: ["other"] } }, { NOTE: { kind: "string", max: 501 } },
    { COUNT: { kind: "integer", min: 1.5, max: 10 } }, { COUNT: { kind: "integer", min: 10, max: 1 } },
    { NOTE: { kind: "fixed", value: "\u0000" } }, { NOTE: { kind: "fixed", value: "11" + "a".repeat(32) } },
  ]) assert.ok(wizard.readWizardRules(JSON.stringify(invalid), definitions).error);
  assert.ok(wizard.readWizardRules('{"OTHER":{"kind":"fixed","value":"value"}}', null).rules);
});

test("S5 maps verification states and only allows the explicit names-only fallback", () => {
  assert.deepEqual(wizard.jenkinsRows(null, false).map(s => s.state), ["wait", "wait", "wait", "wait"]);
  assert.deepEqual(wizard.jenkinsRows(null, true).map(s => s.state), ["run", "wait", "wait", "wait"]);
  const steps = (["reach", "auth", "job", "parameters"] as const).map(step => ({ step, state: "ok", reason: "ok", ms: null } as const));
  assert.equal(wizard.jenkinsProof({ steps, parameters: definitions, configHash: "hash" }, false), "table");
  const unread = steps.map(s => s.step === "parameters" ? { ...s, state: "unknown", reason: "unverified" } as const : s);
  assert.equal(wizard.jenkinsProof({ steps: unread, parameters: [], configHash: "hash" }, true), "manual");
  assert.equal(wizard.jenkinsProof({ steps: unread, parameters: [], configHash: "hash" }, false), null);
  assert.equal(wizard.jenkinsRows(unread, false).at(-1)?.state, "unknown");
  for (const [step, reason, next] of [
    ["reach", "unreachable", /주소/], ["auth", "auth-rejected", /토큰/], ["auth", "credentials-missing", /시크릿/],
    ["job", "job-not-found", /주소/], ["parameters", "required-parameters-missing", /문자열/],
  ] as const) {
    const row = wizard.jenkinsRows([{ step, state: "blocked", ms: 20, reason }], false).find(r => r.step === step)!;
    assert.equal(row.state, "fail");
    assert.match(row.next!, next);
    assert.ok(row.detail);
  }
});

test("S5 prepares only safe direct Jenkins token links and trims pasted credentials", () => {
  assert.equal(wizard.jenkinsTokenLink("https://ci.example/jenkins", "https"), "https://ci.example/jenkins/me/security");
  assert.equal(wizard.jenkinsTokenLink("https://user:token@ci.example/jenkins", "https"), null);
  assert.equal(wizard.jenkinsTokenLink("http://127.0.0.1:8080", "ssh-tunnel"), null);
  assert.equal(wizard.trimJenkinsCredential(" \t\r\nfixture-token\n "), "fixture-token");
  assert.equal(wizard.draftCredentialsStillMatch({ version: 3, credentialRevision: 2, configHash: null }), true);
  assert.equal(wizard.draftCredentialsStillMatch({ version: 4, credentialRevision: 2, configHash: null }), false);
});
