import assert from "node:assert/strict";
import test from "node:test";
import { parseHash } from "../../ui/src/lib/route.ts";
import { pastedServer, probeRequest, serverChoices, serverRows } from "../../ui/src/lib/server-wizard.ts";

const fingerprint = "SHA256:" + "A".repeat(43);

test("S4 paste fills the SSH address, port, key and separately supplied fingerprint", () => {
  const ssh = "ssh -i ~/.ssh/key.pem -p 2200 ec2-user@server.example";
  assert.deepEqual(pastedServer(ssh + "\n256 " + fingerprint + " root@server (ED25519)", true)?.fields, {
    host: "server.example", user: "ec2-user", port: "2200", path: "~/.ssh/key.pem", fingerprint,
  });
  assert.deepEqual(pastedServer(ssh + "\n-----BEGIN OPENSSH PRIVATE KEY-----", true)?.fields, {});
  assert.equal(pastedServer("Host dev\n  HostName server.example\n  User ubuntu", true)?.fields.alias, "dev");
});

test("S4 login and read requests only send a fingerprint supplied in advance", () => {
  assert.deepEqual(probeRequest(false, ""), { steps: true, read: false });
  assert.deepEqual(probeRequest(false, fingerprint), { steps: true, read: false, expectedFingerprint: fingerprint });
  assert.deepEqual(probeRequest(true, ""), { steps: true, read: true });
});

test("S4 distinct failures supply their own recovery and unknown stays unverified", () => {
  const reasons = ["resolve-failed", "tcp-failed", "host-changed", "fingerprint-mismatch",
    "key-missing", "key-unreadable", "key-format", "auth-rejected", "read-rejected"];
  const rows = reasons.map(reason => serverRows([{ step: "auth", state: "blocked", ms: 1, reason, problemNext: null }], 22)[0]!);
  assert.equal(new Set(rows.map(row => row.text)).size, reasons.length);
  assert.equal(new Set(rows.map(row => row.next)).size, reasons.length);
  assert.ok(rows.every(row => row.next && row.action));
  assert.equal(serverRows([{ step: "auth", state: "unknown", ms: 1, reason: "auth-unverified", problemNext: null }], 22)[0]?.state, "unknown");
});

test("S4 execution server picker shows only project-local verified, usable choices", () => {
  const s = { id: "s", projectId: "shop", name: "Site", hostKey: { fingerprint }, pendingHost: null,
    connection: { kind: "ssh", target: { host: "server.example", auth: { kind: "key-file" } } } };
  const choices = serverChoices([s, { ...s, id: "foreign", projectId: "other" },
    { ...s, id: "pending", hostKey: null }, { ...s, id: "draft", setupPending: true },
    { ...s, id: "password", connection: { kind: "ssh", target: { auth: { kind: "password" } } } }], "shop");
  assert.deepEqual(choices.map(({ source, why }) => [source.id, !!why]), [["s", false], ["pending", true], ["draft", true], ["password", true]]);
  assert.equal(parseHash("#/observe/new?step=2").name, "observeAdd");
  assert.equal(parseHash("#/exec/new?project=shop").name, "execAdd");
});
