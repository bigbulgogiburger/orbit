import assert from "node:assert/strict";
import test, { after } from "node:test";
import { failureKind, consoleTail, deployKeySettings } from "../../src/deploy/failure.ts";
import { failureHelp } from "../../ui/src/lib/deploy-text.ts";
import { execute } from "../../src/deploy/operations.ts";
import { deployment } from "../../src/deploy/store.ts";
import { all } from "../../src/core/db.ts";
import { world, TOKEN } from "./helpers.ts";
import { cleanup } from "../web/helpers.ts";
import { git } from "../../src/runner/git.ts";
after(cleanup);

test("ORB-356 deploy-key links only use known hosted repository paths, never URL credentials", () => {
  assert.equal(deployKeySettings("git@github.com:team/app.git"), "https://github.com/team/app/settings/keys");
  assert.equal(deployKeySettings("https://user:secret@github.com/team/app.git"), "https://github.com/team/app/settings/keys");
  assert.equal(deployKeySettings("ssh://git@gitlab.com/team/sub/app.git"), "https://gitlab.com/team/sub/app/-/settings/repository");
  for (const url of ["https://selfhost.example/team/app", "javascript:alert(1)", "https://github.com/team/app?token=secret", "https://github.com/team/app/other"]) assert.equal(deployKeySettings(url), null);
});

for (const line of ["Permission denied (publickey)", "fatal: Authentication failed", "Repository not found", "fatal: unable to access: The requested URL returned error: 403"])
  test("ORB-356 repository failure: " + line, () => {
    assert.equal(failureKind(line), "repository-access");
    const help = failureHelp("JENKINS_FAILURE", failureKind(line));
    assert.match(help!.cause, /Jenkins.*저장소/);
    assert.match(help!.next, /SSH 공개 키.*배포 키.*자격/);
  });
test("ORB-356 authentication/job/script are distinct; unknown is not invented", () => {
  assert.equal(failureKind("ERROR: script returned exit code 1"), "build-script");
  assert.equal(failureKind("Build step 'Execute shell' marked build as failure"), "build-script");
  assert.equal(failureKind("unrecognized plugin problem"), "unknown");
  assert.equal(failureHelp("JENKINS_FAILURE", "unknown"), null);
  assert.match(failureHelp("AUTH_REJECTED")!.cause, /인증/);
  assert.match(failureHelp("JOB_NOT_FOUND")!.cause, /job/);
  assert.equal(failureHelp("BUILD_UNKNOWN"), null);
});
test("ORB-356 console masks before taking bounded last 40 lines", () => {
  const raw = ["first", "-----BEGIN PRIVATE KEY-----", ...Array(45).fill("private-material"), "-----END PRIVATE KEY-----",
    TOKEN, Buffer.from("jenkins-user:" + TOKEN).toString("base64"), "password=unknown-secret cookie=session-value csrf=csrf-value",
    "https://user:pw@private.example/repo?token=x", "git@private.example:team/repo.git", "192.168.2.3 /var/lib/jenkins/workspace/app C:\\secret\\repo",
    ...Array.from({ length: 35 }, (_, i) => "line " + i), "Permission denied (publickey)"].join("\n");
  const tail = consoleTail(raw, [TOKEN, "jenkins-user", Buffer.from("jenkins-user:" + TOKEN).toString("base64")]);
  for (const secret of ["first", "private-material", TOKEN, "unknown-secret", "session-value", "csrf-value", "private.example", "192.168.2.3", "/var/lib", "C:\\secret"])
    assert.equal(tail.includes(secret), false, secret);
  assert.ok(tail.split("\n").length <= 40);
  assert.ok(tail.length <= 12000);
  assert.match(tail, /Permission denied/);
  assert.equal(consoleTail("x".repeat(256 * 1024 + 1), []), "");
  assert.equal(consoleTail("password:\nmultiline-secret", []), "");
  assert.doesNotMatch(consoleTail("host fd00::1234", []), /fd00/);
  assert.equal(consoleTail("x".repeat(13000) + "\nPermission denied (publickey)", []), "[긴 줄 가림]\nPermission denied (publickey)");
});
test("ORB-356 failure console is classified, persisted only after masking, and never reposted", async () => {
  const w = await world();
  try {
    git(w.repo.dir, ["remote", "add", "origin", "git@github.com:team/app.git"]);
    const a = await w.card(); w.answer(a); w.state.result = "FAILURE";
    let reads = 0;
    const transport = { open: async (...args: Parameters<typeof w.transport.open>) => {
      const c = await w.transport.open(...args);
      return { ...c, request: async (...request: Parameters<typeof c.request>) => {
        if (request[1].endsWith("/42/consoleText")) { reads++; return { status: 200, body: "token=" + TOKEN + "\nhttps://secret.example/repo\nPermission denied (publickey)" }; }
        return c.request(...request);
      } };
    } };
    const d = await execute(w.app, a.id, w.owner.id, { version: a.version, seenViewHash: a.viewHash }, () => {}, transport);
    assert.equal(d.status, "failed"); assert.equal(d.reason, "JENKINS_FAILURE");
    assert.equal(d.failure?.kind, "repository-access"); assert.equal(reads, 1); assert.equal(w.state.posts, 1);
    assert.equal(d.repositoryKeysUrl, "https://github.com/team/app/settings/keys");
    assert.deepEqual(deployment(w.app, d.id).failure, d.failure);
    const publicData = JSON.stringify([d, ...["deployments", "audit", "events", "runs"].map(t => all(w.app.db, "SELECT * FROM " + t))]);
    assert.equal(publicData.includes(TOKEN), false); assert.equal(publicData.includes("secret.example"), false);
  } finally { await w.close(); }
});
for (const reply of ["throw", "large", "404"])
  test("ORB-356 console read failure quietly retains build failure: " + reply, async () => {
    const w = await world();
    try {
      const a = await w.card(); w.answer(a); w.state.result = "FAILURE";
      const transport = { open: async (...args: Parameters<typeof w.transport.open>) => {
        const c = await w.transport.open(...args);
        return { ...c, request: async (...request: Parameters<typeof c.request>) => {
          if (request[1].endsWith("/consoleText")) {
            if (reply === "throw") throw new Error(TOKEN);
            return { status: reply === "404" ? 404 : 200, body: "x".repeat(reply === "large" ? 300000 : 1) };
          }
          return c.request(...request);
        } };
      } };
      const d = await execute(w.app, a.id, w.owner.id, { version: a.version, seenViewHash: a.viewHash }, () => {}, transport);
      assert.equal(d.status, "failed"); assert.equal(d.reason, "JENKINS_FAILURE"); assert.equal(d.failure, undefined); assert.equal(w.state.posts, 1);
    } finally { await w.close(); }
  });
