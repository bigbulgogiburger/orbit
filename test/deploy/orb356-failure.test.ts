import assert from "node:assert/strict";
import test, { after } from "node:test";
import { failureKind, deployKeySettings } from "../../src/deploy/failure.ts";
import { failureHelp } from "../../ui/src/lib/deploy-text.ts";
import { execute } from "../../src/deploy/operations.ts";
import { deployment, deployments, record } from "../../src/deploy/store.ts";
import { all, run } from "../../src/core/db.ts";
import { world, TOKEN } from "./helpers.ts";
import { cleanup, client, login, serve } from "../web/helpers.ts";
import { git } from "../../src/runner/git.ts";
after(cleanup);

test("ORB-356 deploy-key links only use known hosted repository paths, never URL credentials", () => {
  assert.equal(deployKeySettings("git@github.com:team/app.git"), "https://github.com/team/app/settings/keys");
  assert.equal(deployKeySettings("https://user:secret@github.com/team/app.git"), "https://github.com/team/app/settings/keys");
  assert.equal(deployKeySettings("ssh://git@gitlab.com/team/sub/app.git"), "https://gitlab.com/team/sub/app/-/settings/repository");
  for (const url of ["https://selfhost.example/team/app", "javascript:alert(1)", "https://github.com/team/app?token=secret", "https://github.com/team/app/other"]) assert.equal(deployKeySettings(url), null);
});

for (const line of ["Permission denied (publickey)", "fatal: Authentication failed for 'https://example.test/app'", "Repository not found", "fatal: Could not read from remote repository.", "fatal: unable to access 'https://example.test/app': The requested URL returned error: 403"])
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
test("RG repository access requires the git error line itself, never checkout context", () => {
  for (const operation of ["git fetch origin", "git clone https://example.test/app"]) {
    assert.equal(failureKind(operation + "\nfatal: unable to access: The requested URL returned error: 403\nERROR: script returned exit code 128"), "repository-access");
  }
  // A preceding git command is not repository-error evidence by itself.
  assert.equal(failureKind("git clone https://example.test/app\nCloning into 'app'...\nremote: HTTP 403\nERROR: script returned exit code 128"), "build-script");
  for (const log of [
    "curl: (22) The requested URL returned error: 403\nERROR: script returned exit code 22",
    "git fetch origin\n[Pipeline] stage\n[Pipeline] { (Verify app)\ncurl: (22) The requested URL returned error: 403\nERROR: script returned exit code 22",
    "git clone https://example.test/app\n+ npm run verify\nHTTP 403\nProcess exited with code 1",
    "+ git fetch origin\n[Pipeline] httpRequest\nResponse Code: HTTP/1.1 403 Forbidden\nERROR: script returned exit code 1",
    "git fetch origin\nAuthentication failed for API request\nERROR: script returned exit code 1",
  ]) assert.equal(failureKind(log), "build-script", log);
  assert.equal(failureKind("HTTP 403"), "build-script");
});

test("RG non-git HTTP 403 remains build-script without a shell exit marker", () => {
  for (const log of [
    "+ git fetch origin\n[Pipeline] httpRequest\nResponse Code: HTTP/1.1 403 Forbidden",
    "curl: (22) The requested URL returned error: 403",
  ]) assert.equal(failureKind(log), "build-script", log);
});

test("RH git access failures require an authentication or permission cause on the same line", () => {
  for (const cause of ["The requested URL returned error: 401", "The requested URL returned error: 403", "401 Unauthorized", "HTTP/1.1 403 Forbidden", "Authentication failed", "Permission denied"]) {
    assert.equal(failureKind(`fatal: unable to access 'https://example.test/app': ${cause}`), "repository-access", cause);
  }
  for (const cause of ["Could not resolve host: example.test", "SSL certificate problem: certificate has expired",
    "Could not resolve host: 403.Authentication.example.test", "SSL certificate problem: Permission CA 401 certificate has expired"]) {
    for (const suffix of ["", "\nERROR: script returned exit code 128", "\nAuthentication failed for API request"]) {
      assert.equal(failureKind(`fatal: unable to access 'https://example.test/app': ${cause}${suffix}`), "build-script", cause + suffix);
    }
    assert.equal(failureKind(`fatal: unable to access 'https://example.test/403/Authentication/Permission': ${cause}`), "build-script");
  }
});

test("RH2 a quote inside the repository URL does not hide git's 403 on the same line", () => {
  assert.equal(failureKind("fatal: unable to access 'http://127.0.0.1:8080/team's-app.git/': The requested URL returned error: 403"), "repository-access");
  assert.equal(failureKind("fatal: unable to access 'http://127.0.0.1:8080/team's-app.git/': Could not resolve host: x"), "build-script");
  // A quoted value inside the cause is not the cause: TLS file permission stays build-script.
  assert.equal(failureKind("fatal: unable to access 'https://h/r.git/': error setting certificate file: '/etc/ssl/c.pem': Permission denied"), "build-script");
  assert.equal(failureKind("fatal: unable to access 'https://h/r.git/': Could not resolve host: h' : 403"), "build-script");
});

test("RH2 a 256 KiB console line of repeated git prefixes is classified in linear time", () => {
  assert.equal(failureKind("Build step 'Execute shell' marked build as failure"), "build-script");
  for (const line of ["fatal: unable to access '".repeat(10082), "fatal: unable to access ''".repeat(10000), "Build step ".repeat(23000)]) {
    const started = performance.now();
    failureKind(line);
    assert.ok(performance.now() - started < 1000, `${line.length} chars took too long`);
  }
});

test("ORB-356 failure console is classified in memory, only kind is persisted, and never reposted", async () => {
  const w = await world();
  try {
    git(w.repo.dir, ["remote", "add", "origin", "git@github.com:team/app.git"]);
    const a = await w.card(); w.answer(a); w.state.result = "FAILURE";
    let reads = 0;
    const transport = { open: async (...args: Parameters<typeof w.transport.open>) => {
      const c = await w.transport.open(...args);
      return { ...c, request: async (...request: Parameters<typeof c.request>) => {
        if (request[1].endsWith("/42/consoleText")) { reads++; return { status: 200, body: "job-only-opaque-value\ntoken=" + TOKEN + "\nhttps://secret.example/repo\nPermission denied (publickey)" }; }
        return c.request(...request);
      } };
    } };
    const d = await execute(w.app, a.id, w.owner.id, { version: a.version, seenViewHash: a.viewHash }, () => {}, transport);
    assert.equal(d.status, "failed"); assert.equal(d.reason, "JENKINS_FAILURE");
    assert.deepEqual(d.failure, { kind: "repository-access" }); assert.equal(reads, 1); assert.equal(w.state.posts, 1);
    assert.equal(d.repositoryKeysUrl, "https://github.com/team/app/settings/keys");
    assert.deepEqual(deployment(w.app, d.id).failure, d.failure);
    const publicData = JSON.stringify([d, ...["deployments", "audit", "events", "runs"].map(t => all(w.app.db, "SELECT * FROM " + t))]);
    assert.equal(publicData.includes(TOKEN), false); assert.equal(publicData.includes("secret.example"), false);
    assert.equal(publicData.includes("job-only-opaque-value"), false);
    assert.equal(publicData.includes("Permission denied"), false);
    const legacy = { ...d, failure: { kind: "repository-access", console: "job-only-opaque-value" } };
    run(w.app.db, "UPDATE deployments SET data=? WHERE id=?", JSON.stringify(legacy), d.id);
    assert.deepEqual(deployment(w.app, d.id).failure, { kind: "repository-access" });
    assert.deepEqual(deployments(w.app, d.projectId)[0]!.failure, { kind: "repository-access" });
    const ws = await serve(w.app);
    const c = client(ws, await login(w.app, ws, w.owner.id));
    for (const path of [`/api/deploy/deployments/${d.id}`, `/api/deploy/deployments?projectId=${d.projectId}`]) {
      const response = await c.get(path);
      assert.equal(response.status, 200);
      assert.doesNotMatch(JSON.stringify(response.json), /job-only-opaque-value|console/);
    }
    record(w.app, legacy as typeof d);
    assert.doesNotMatch(JSON.stringify(all(w.app.db, "SELECT data FROM deployments")), /job-only-opaque-value|console/);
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
