import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("S4 fix3 direct execution paste explains where to prepare its key and drops the pasted key path", () => {
  const keyPath = "/fixture/do-not-copy.pem";
  const result = pastedServer(`Host ship\n HostName fixture.invalid\n IdentityFile ${keyPath}`, false, "exec");
  assert.equal(result?.fields.host, "fixture.invalid");
  assert.equal(result?.fields.path, undefined);
  assert.doesNotMatch(JSON.stringify(result), /do-not-copy/);
  assert.match(result!.notes.join(" "), /이 PC의 SSH 설정/);
  assert.match(result!.notes.join(" "), /키 파일 경로는 실행 환경에 넣지 않아요.*~\/\.ssh\/config.*모니터링/);
});

test("S4 fix3 gives concrete help for source types, private keys, sudo and the remote Git directory", () => {
  const source = (file: string) => readFileSync(new URL(`../../ui/src/pages/${file}.tsx`, import.meta.url), "utf8");
  const monitor = source("observe-wizard");
  const connectionKinds = source("observe-template");
  for (const help of [/서버에서 서비스나 파일의 로그/, /AWS 로그 그룹의 로그/, /이 PC의 클라우드 CLI로 로그/]) {
    assert.match(connectionKinds, help);
  }
  assert.match(monitor, /<ObserveConnectionKind current="ssh"/);
  for (const help of [/개인 키 파일을 여는 암호/, /~\/\.ssh\/나 .pem 파일을 내려받은 폴더/, /비밀번호 없는 sudo -n/]) {
    assert.match(monitor, help);
  }
  assert.match(source("exec-add"), /서버에서 git clone으로 받아 둔 저장소 폴더예요\. 커밋이 없으면 서버에서 git fetch를 해 주세요\./);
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
