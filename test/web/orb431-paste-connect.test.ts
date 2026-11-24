import assert from "node:assert/strict";
import test from "node:test";
import { findHostFingerprints, parseJenkinsUrl, parseSshCommand, parseSshConfig } from "../../ui/src/lib/paste-connect.ts";

const emptyOptions = { unknownOptions: [], unsupported: [] };
const fp = (c: string) => "SHA256:" + c.repeat(43);

test("ORB-431 SSH commands extract only connection fields", () => {
  const cases = [
    ['ssh -o StrictHostKeyChecking=no -p2222 -i "C:\\Users\\Kim Lee\\key.pem" -J jump dev@host uptime', {
      host: "host", user: "dev", port: 2222, identityFile: "C:\\Users\\Kim Lee\\key.pem",
      unknownOptions: ["-o StrictHostKeyChecking"], unsupported: ["점프 호스트"],
    }],
    ["ssh -i '~/keys/test.pem' -L 8000:localhost:80 -- dev@host", {
      ...emptyOptions, host: "host", user: "dev", identityFile: "~/keys/test.pem", unsupported: ["포트 포워딩"],
    }],
    ["ssh://user@[::1]:22", { ...emptyOptions, host: "::1", user: "user", port: 22 }],
    ["ssh -l dev -o Port=2200 -o 'IdentityFile=/a b' server", {
      ...emptyOptions, host: "server", user: "dev", port: 2200, identityFile: "/a b",
    }],
    ["dev@server", { ...emptyOptions, host: "server", user: "dev" }],
    ["scp -r -P 2300 file dev@server:/path", {
      ...emptyOptions, host: "server", user: "dev", port: 2300, unknownOptions: ["-r"],
    }],
    ["scp -P 2300 dev@[::1]:/a C:\\Users\\dev\\file", {
      ...emptyOptions, host: "::1", user: "dev", port: 2300,
    }],
    ["sftp -P 2200 dev@server:/path", { ...emptyOptions, host: "server", user: "dev", port: 2200 }],
  ] as const;
  for (const [input, expected] of cases) assert.deepEqual(parseSshCommand(input), expected, input);
  for (const input of ["", "서버 주소", "ssh dev@서버", "ssh -p 0 dev@server", "ssh -p 65536 dev@server",
    "ssh -p 22 -o Port=23 dev@server", "ssh -i 'unterminated dev@server", "ssh dev@host;uptime",
    "ssh -o 'User=dev bad' host", "scp dev@one:/a dev@two:/b", "scp local.txt backup.txt",
    "sftp -p 2200 dev@host", "ssh -p 22\nssh other@server"]) assert.equal(parseSshCommand(input), null, input);
});

test("ORB-431 SSH config returns distinct Host blocks and names unsupported settings", () => {
  const r = parseSshConfig("Include ./secret\nHost *\nUser ignored\nHost app app-alt\n HostName=app.example\n User dev\n Port 2022\n IdentityFile \"~/read key\"\n ProxyJump relay\nHost backup\n HostName [::1]\nMatch host other\n User ignored");
  assert.deepEqual(r, {
    hosts: [
      { alias: "app", host: "app.example", user: "dev", port: 2022, identityFile: "~/read key", proxyJump: "relay" },
      { alias: "app-alt", host: "app.example", user: "dev", port: 2022, identityFile: "~/read key", proxyJump: "relay" },
      { alias: "backup", host: "::1" },
    ],
    unsupported: ["Include", "와일드카드 Host", "점프 호스트", "Match"],
  });
  for (const input of ["", "User dev", "Host 한글", "Host target\nPort 99999",
    "Host target\nPort 22\nPort 23", "Host target\nIdentityFile \"unterminated"]) assert.equal(parseSshConfig(input), null, input);
});

test("ORB-431 Jenkins URLs split nested jobs and discard suffixes, views and invisible characters", () => {
  const cases = [
    [" \u200bhttps://jenkins.example/ci/job/a/job/b/12/console\r\n ", "https://jenkins.example/ci", "a/b"],
    ["https://jenkins.example/ci/view/all/job/a/job/b/configure?x=discard", "https://jenkins.example/ci", "a/b"],
    ["https://jenkins.example/ci/blue/organizations/jenkins/a%2Fb/detail/b/12/pipeline", "https://jenkins.example/ci", "a/b"],
    ["https://jenkins.example/ci/view/all/", "https://jenkins.example/ci", undefined],
    ["https://jenkins.example/job/job%20name/build/", "https://jenkins.example", "job name"],
    ["https://jenkins.example/ci/", "https://jenkins.example/ci", undefined],
  ] as const;
  for (const [input, endpoint, job] of cases)
    assert.deepEqual(parseJenkinsUrl(input), { endpoint, ...(job === undefined ? {} : { job }), removedCredentials: false });
  for (const input of ["", "한글", "ftp://host/job/a", "https://host/job/a/job", "https://host/job/a/job/%2e%2e",
    "https://host/job/a%2Fb", "https://host/job/한글", "https://host:99999/job/a", "https://host/job/a\nhttps://other/job/b",
    "https://host/blue/organizations/jenkins/folder/unencoded-job"])
    assert.equal(parseJenkinsUrl(input), null, input);
});

test("S4 fix3 recognizes algorithms on either side of an AWS fingerprint without relabeling another key", () => {
  const value = (letter: string) => "SHA256:" + letter.repeat(43);
  assert.deepEqual(findHostFingerprints([
    `[ 4.2] cloud-init: ED25519 ${value("E")}`,
    `256 ${value("F")} hostname (ED25519)`,
    `ec2: ssh-rsa ${value("R")}`,
    `ec2: (ECDSA) ${value("C")}`,
    `[ 6.2] ED25519 host key fingerprint: ${value("G")}`,
    `ED25519 ${value("X")} (RSA)`,
  ].join("\n")), {
    fingerprints: [
      { algorithm: "ED25519", fingerprint: value("E") }, { algorithm: "ED25519", fingerprint: value("F") },
      { algorithm: "RSA", fingerprint: value("R") }, { algorithm: "ECDSA", fingerprint: value("C") }, { algorithm: "ED25519", fingerprint: value("G") },
    ], legacyMd5: false,
  });
});

test("ORB-431 fingerprints recognize EC2 and ssh-keygen output without retaining comments or MD5 values", () => {
  const r = findHostFingerprints([
    "-----BEGIN SSH HOST KEY FINGERPRINTS-----",
    "256 " + fp("E") + " system@example (ED25519)",
    "256 " + fp("C") + " system@example (ECDSA)",
    "3072 " + fp("R") + " system@example (RSA)",
    "-----END SSH HOST KEY FINGERPRINTS-----",
    "2048 MD5:" + Array(16).fill("00").join(":") + " legacy (RSA)",
    "# ssh-keyscan diagnostic", "256 " + fp("E") + " host (ED25519)",
  ].join("\n"));
  assert.deepEqual(r, {
    fingerprints: [{ algorithm: "ED25519", fingerprint: fp("E") }, { algorithm: "ECDSA", fingerprint: fp("C") },
      { algorithm: "RSA", fingerprint: fp("R") }], legacyMd5: true,
  });
  assert.deepEqual(findHostFingerprints(fp("U")), { fingerprints: [{ algorithm: null, fingerprint: fp("U") }], legacyMd5: false });
  for (const input of ["", "아무 글", "SHA256:short", fp("E") + "garbage", "prefix " + fp("E"),
    "256 " + fp("E") + " host (DSA)", fp("E") + " ".repeat(40_000) + "unexpected"])
    assert.equal(findHostFingerprints(input), null, input);
});

test("ORB-431 every parser rejects key content and limits input without returning it", () => {
  const key = "-----BEGIN OPENSSH PRIVATE KEY-----\nsynthetic-private-body\n-----END OPENSSH PRIVATE KEY-----";
  const inputs = [
    [parseSshCommand, "ssh dev@host\n"],
    [parseSshConfig, "Host host\n"],
    [parseJenkinsUrl, "https://host/job/fixture\n"],
    [findHostFingerprints, fp("E") + "\n"],
  ] as const;
  for (const [parse, prefix] of inputs) {
    assert.deepEqual(parse(prefix + key), { error: "private-key" });
    assert.deepEqual(parse(prefix + "x".repeat(100_000)), { error: "too-long" });
  }
});

test("ORB-431 URL credentials and ignored SSH option values never appear in results", () => {
  const url = parseJenkinsUrl("https://fixture-user:fixture-token@jenkins.example/ci/job/a?token=fixture-query");
  assert.deepEqual(url, { endpoint: "https://jenkins.example/ci", job: "a", removedCredentials: true });
  assert.equal(parseJenkinsUrl("https://fixture-user:fixture-token@/job/a"), null);
  assert.deepEqual(parseSshCommand("ssh -o 'ProxyCommand=fixture-token' -J jump dev@host echo fixture-secret"), {
    ...emptyOptions, host: "host", user: "dev", unsupported: ["프록시 명령", "점프 호스트"],
  });
});
