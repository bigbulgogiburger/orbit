import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import type { SshProbeStep as ServerStep } from "../../src/observe/probe.ts";
import { jenkinsStepRows, sshStepRows } from "../../ui/src/lib/connect-steps.ts";

test("RF2 SSH wizard keeps a server-compatible response type in UI", () => {
  type UiStep = Parameters<typeof sshStepRows>[0][number];
  const sameShape: (<T>() => T extends UiStep ? 1 : 2) extends
    (<T>() => T extends ServerStep ? 1 : 2) ? true : false = true;
  assert.equal(sameShape, true);
  const source = (file: string) => readFileSync(new URL(`../../ui/src/lib/${file}`, import.meta.url), "utf8");
  assert.match(source("types.ts"), /export type SshProbeStep = \{/);
  assert.doesNotMatch(source("connect-steps.ts") + source("types.ts"), /from ["'][^"']*src\/observe\//);
});

test("wizard rows offer one first-server confirmation and explain later skipped steps", () => {
  const [server, auth] = sshStepRows([
    { step: "hostkey", state: "blocked", ms: 12, reason: "host-unconfirmed", problemNext: "host" },
    { step: "auth", state: "skipped", ms: 0, reason: "host-unconfirmed", problemNext: null },
  ]);
  assert.deepEqual([server?.label, server?.state, server?.action], ["서버 확인", "need", "맞아요, 계속"]);
  assert.equal(auth?.state, "skip");
  assert.equal(sshStepRows([{ step: "hostkey", state: "blocked", ms: 12, reason: "host-changed", problemNext: "host-changed" }])[0]?.state, "fail");
});

test("wizard rows keep unknown visibly incomplete and use fixed words", () => {
  const [row] = jenkinsStepRows([{ step: "parameters", state: "unknown", ms: null, reason: "unverified" }]);
  assert.equal(row?.state, "fail");
  assert.match(row?.text ?? "", /확인하지 못했어요/);
  assert.ok(!JSON.stringify(row).includes("unverified"));
});
