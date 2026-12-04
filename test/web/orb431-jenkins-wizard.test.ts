import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { transformSync } from "esbuild";
import { parseSpec } from "../../src/deploy/store.ts";
import { parameters } from "../../src/deploy/card.ts";
import { jobParameters } from "../../src/deploy/job-config.ts";
import * as wizard from "../../ui/src/lib/deploy-wizard.ts";
import type { JobParameter, ParameterRule, Target } from "../../src/deploy/types.ts";

const definitions: JobParameter[] = [
  { name: "DRY_RUN", type: "fixed", default: "true" }, { name: "ENV", type: "enum", choices: ["stage", "prod"] },
  { name: "NOTE", type: "string" }, { name: "COUNT", type: "integer" }, { name: "PASSWORD", type: "secret" },
  { name: "ORBIT_COMMIT", type: "string" },
];

test("RF1 N2: 이름만 비밀처럼 보이는 문자열은 기본값을 가리고 기존 규칙을 받을 수 있어요", () => {
  const definitions = jobParameters(`<project><properties><hudson.model.ParametersDefinitionProperty><parameterDefinitions>
    <StringParameterDefinition><name>CACHE_KEY</name><defaultValue>v1</defaultValue></StringParameterDefinition>
    <StringParameterDefinition><name>DB_PASSWD</name><defaultValue>sample-password</defaultValue></StringParameterDefinition>
    <StringParameterDefinition><name>BYPASS</name><defaultValue>shown-candidate</defaultValue></StringParameterDefinition>
    <PasswordParameterDefinition><name>AUTH</name><defaultValue>declared-secret</defaultValue></PasswordParameterDefinition>
    <BooleanParameterDefinition><name>SKIP_PASS</name><defaultValue>true</defaultValue></BooleanParameterDefinition>
    <ChoiceParameterDefinition><name>SORT_KEY</name><choices><string>date</string><string>name</string><string>${"11" + "a".repeat(32)}</string></choices></ChoiceParameterDefinition>
    </parameterDefinitions></hudson.model.ParametersDefinitionProperty></properties></project>`, "project", () => true);
  assert.deepEqual(definitions, [
    { name: "CACHE_KEY", type: "string", defaultHidden: true }, { name: "DB_PASSWD", type: "string", defaultHidden: true },
    { name: "BYPASS", type: "string", default: "shown-candidate" }, { name: "AUTH", type: "secret" },
    { name: "SKIP_PASS", type: "fixed", default: "true" }, { name: "SORT_KEY", type: "enum", choices: ["date", "name"], default: "date" },
  ]);
  assert.ok(definitions);
  type Node = { type: string; props: Record<string, any>; children: unknown[] };
  type Drafts = Record<string, { kind: ParameterRule["kind"]; value: string; min: string; max: string }>;
  const module = { exports: {} as {
    ParamTable(props: { definitions: JobParameter[]; drafts: Drafts; change: (next: Drafts) => void; disabled: boolean }): unknown;
    tableRules(definitions: JobParameter[], drafts: Drafts): string;
  } };
  const source = readFileSync(new URL("../../ui/src/components/param-table.tsx", import.meta.url), "utf8");
  runInNewContext(transformSync(source, { loader: "tsx", format: "cjs", jsx: "transform", jsxFactory: "jsx", jsxFragment: "Fragment" }).code, {
    module, exports: module.exports, Fragment: "Fragment",
    jsx: (type: string, props: Node["props"] | null, ...children: unknown[]) => ({ type, props: props ?? {}, children }),
    require(name: string) {
      if (name === "@/lib/deploy-wizard") return wizard;
      if (name === "@/components/ui/native-select") return { NativeSelect: "select", NativeSelectOption: "option" }; // ORB-525: 공용 꺾쇠 고르기 - 안쪽은 select · option
      if (name === "@/components/ui/input") return { Input: "Input" };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const nodes = (value: unknown): Node[] => Array.isArray(value) ? value.flatMap(nodes)
    : value && typeof value === "object" && "children" in value ? [value as Node, ...nodes((value as Node).children)] : [];
  let drafts: Drafts = {};
  const render = () => nodes(module.exports.ParamTable({ definitions, drafts, change: next => { drafts = next; }, disabled: false }));
  const dump = JSON.stringify(render());
  assert.doesNotMatch(dump, /"v1"|sample-password|declared-secret|11a{32}/);
  assert.match(dump, /shown-candidate/);
  assert.match(dump, /ORBIT_COMMIT/);
  assert.equal(render().filter(row => row.props.role === "row" && JSON.stringify(row).includes("이름이 비밀처럼 보여 기본값을 가렸어요")).length, 2);
  assert.equal(render().find(n => n.props["aria-label"] === "AUTH 보낼 값"), undefined);
  for (const name of ["CACHE_KEY", "DB_PASSWD"]) {
    const select = () => render().find(n => n.props["aria-label"] === `${name} 보낼 값`)!;
    assert.deepEqual(nodes(select().children).map(n => n.props.value), ["omit", "fixed", "string"]);
    select().props.onChange({ target: { value: "fixed" } });
    render().find(n => n.props["aria-label"] === `${name} 늘 보낼 값`)!.props.onChange({ target: { value: "chosen" } });
    const rules = (): Target["parameters"] | undefined =>
      wizard.readWizardRules(module.exports.tableRules(definitions, drafts), definitions).rules;
    assert.deepEqual(rules()?.[name], { kind: "fixed", value: "chosen" });
    select().props.onChange({ target: { value: "string" } });
    assert.deepEqual(rules()?.[name], { kind: "string", max: 200 });
    select().props.onChange({ target: { value: "omit" } });
    assert.equal(rules()?.[name], undefined);
    assert.ok(wizard.readWizardRules(JSON.stringify({ [name]: { kind: "fixed", value: "11" + "a".repeat(32) } }), definitions).error);
  }
  for (const [name, kind] of [["SKIP_PASS", "fixed"], ["SORT_KEY", "enum"]]) {
    const select = render().find(n => n.props["aria-label"] === `${name} 보낼 값`)!;
    select.props.onChange({ target: { value: kind } });
  }
  assert.deepEqual(wizard.readWizardRules(module.exports.tableRules(definitions, drafts), definitions).rules, {
    SKIP_PASS: { kind: "fixed", value: "true" }, SORT_KEY: { kind: "enum", values: ["date", "name"] },
  });
});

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
