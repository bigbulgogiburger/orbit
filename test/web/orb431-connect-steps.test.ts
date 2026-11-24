import assert from "node:assert/strict";
import test from "node:test";
import { jenkinsStepRows, sshStepRows } from "../../ui/src/lib/connect-steps.ts";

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
