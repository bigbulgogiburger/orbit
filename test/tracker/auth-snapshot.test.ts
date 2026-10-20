import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { main } from "../../src/cli/main.ts";
import { trackerSecretCommand } from "../../src/cli/tracker.ts";
import { one, run } from "../../src/core/db.ts";
import { addRepo } from "../../src/org/projects.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { secretRef, setTrackerSecret } from "../../src/tracker/secrets.ts";
import { importHostChange, refreshHostChange } from "../../src/tracker/hostchange.ts";
import { addTracker, commentOnWork, probeGithubTracker, probeJiraTracker, probeTracker, syncTracker } from "../../src/tracker/tracker.ts";
import { cleanup, diskApp } from "../web/helpers.ts";
import { initRepo, tmp } from "../runner/helpers.ts";
import { dumpDb, gitlabMock, project, type Mock, type Seen } from "./helpers.ts";

const OLD = "fake-old-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const NEXT = "fake-new-zyxwvutsrqponmlkjihgfedcba9876543210";
const EMAIL = "snapshot@example.test";
const mocks: Mock[] = [];
const nativeFetch = globalThis.fetch;
let githubBase = "";
before(() => {
  globalThis.fetch = (input, init) => {
    const url = String(input);
    if (url.startsWith("https://api.github.com/") && githubBase)
      return nativeFetch(url.replace("https://api.github.com", githubBase), init);
    assert.ok(url.startsWith("http://127.0.0.1:"), "only loopback mock requests allowed");
    return nativeFetch(input, init);
  };
});
after(async () => {
  globalThis.fetch = nativeFetch;
  for (const m of mocks) await m.close();
  await cleanup();
});

function requestToken(s: Seen): string {
  const auth = String(s.headers.authorization ?? "");
  if (auth.startsWith("Basic ")) return Buffer.from(auth.slice(6), "base64").toString().split(":")[1]!;
  return auth.startsWith("Bearer ") ? auth.slice(7) : String(s.headers["private-token"] ?? "");
}
const fragments = (token: string): string[] => Array.from({ length: token.length - 11 }, (_, i) => token.slice(i, i + 12));

async function fixture(kind: "github" | "gitlab" | "jira") {
  const home = tmp("orbit-auth-snapshot-");
  const app = diskApp(home), other = diskApp(home);
  app.env = {}; other.env = {};
  const vault = createMemoryVault();
  app.vault = vault; other.vault = vault;
  let omitIssue = false;
  const m = await gitlabMock((s) => {
    const path = new URL(s.url, "http://127.0.0.1").pathname;
    // Reflect 12-character fragments of the token actually received, not a fixture constant.
    const echo = fragments(requestToken(s)).join(" ");
    if (s.method === "POST") return { status: 201, body: { id: 1 } };
    if (/\/pulls\/2$/.test(path)) return { status: 200, body: { number: 2, title: echo, user: { login: echo }, state: "open", head: { sha: "a".repeat(40), repo: { full_name: "o/n" } }, base: { sha: "b".repeat(40), ref: "main", repo: { full_name: "o/n" } } } };
    if (/\/merge_requests\/2$/.test(path)) return { status: 200, body: { iid: 2, title: echo, author: { username: echo }, state: "opened", sha: "a".repeat(40), target_branch: "main" } };
    if (/\/check-runs$/.test(path)) return { status: 200, body: { total_count: 1, check_runs: [{ id: 1, head_sha: "a".repeat(40), name: echo, status: "completed", conclusion: "success" }] } };
    if (/\/status$/.test(path)) return { status: 200, body: { total_count: 0, statuses: [] } };
    if (/\/issues\/1$/.test(path)) return { status: 200, body: { number: 1, title: echo, body: echo, labels: [{ name: echo }], state: "closed" } };
    if (/\/issues$/.test(path)) return { status: 200, body: omitIssue ? [] : [{ id: 1, iid: 1, number: 1, title: echo, body: echo, description: echo, labels: kind === "github" ? [{ name: echo }] : [echo], state: kind === "github" ? "open" : "opened", updated_at: "2026-10-20T00:00:00Z" }] };
    if (path === "/rest/api/3/myself") return { status: 200, body: { accountId: "fake", active: true } };
    if (path === "/rest/api/3/project/EX") return { status: 200, body: { key: "EX" } };
    if (path === "/rest/api/3/serverInfo") return { status: 200, body: { deploymentType: "Cloud", version: echo } };
    if (path === "/rest/api/3/search/jql") return { status: 200, body: { isLast: true, issues: [{ id: "1", key: "EX-1", fields: { summary: echo, description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: echo }] }] }, labels: [echo], assignee: { displayName: echo }, updated: "2026-10-20T00:00:00Z", status: { statusCategory: { key: "new" } } } }] } };
    if (/\/version$/.test(path)) return { status: 200, body: { version: `16.1.0 ${echo}` } };
    if (/\/projects\/[^/]+$/.test(path)) return { status: 200, body: { id: 1, path_with_namespace: "g/p", default_branch: "main" } };
    if (/^\/repos\/[^/]+\/[^/]+$/.test(path)) return { status: 200, body: { id: 1 } };
    return { status: 200, body: [] };
  });
  mocks.push(m); githubBase = m.base;
  const t = addTracker(app, { projectId: project(app), kind, auth: "token", repo: "o/n", baseUrl: m.base, projectPath: "g/p", projectKey: "EX" }, "test");
  await setTrackerSecret(other, t.id, "token", OLD, "test");
  if (kind === "jira") await setTrackerSecret(other, t.id, "email", EMAIL, "test");
  const reads = new Map<string, number>();
  let firstToken: string | null = null;
  let rotated = false;
  const rotate = () => {
    m.seen.length = 0;
    app.vault = { ...vault, get: async (ref) => {
      reads.set(ref, (reads.get(ref) ?? 0) + 1);
      const value = await vault.get(ref);
      if (ref === secretRef(t.id, "token") && reads.get(ref) === 1) firstToken = value;
      if (!rotated) {
        rotated = true;
        await setTrackerSecret(other, t.id, "token", NEXT, "test");
      }
      return value;
    } };
  };
  const verify = (result: unknown) => {
    assert.ok(m.seen.length > 0, "operation must actually call the mock server");
    const output = dumpDb(app) + JSON.stringify(result);
    for (const s of m.seen) for (const fragment of fragments(requestToken(s)))
      assert.equal(output.includes(fragment), false, "request-token fragment escaped into DB/result");
    assert.ok(firstToken !== null && m.seen.every((s) => requestToken(s) === firstToken), "requests must reuse the first token read despite rotation");
    assert.equal(reads.get(secretRef(t.id, "token")), 1, "one token read per operation");
    if (kind === "jira") assert.equal(reads.get(secretRef(t.id, "email")), 1, "one email read per operation");
  };
  return { app, t, m, reads, rotate, verify, omit: () => { omitIssue = true; } };
}

for (const kind of ["github", "gitlab", "jira"] as const) {
  for (const op of ["sync", "probe"] as const) test(`${kind} ${op}: two Apps rotate a shared vault after the first read`, async () => {
    const f = await fixture(kind); f.rotate();
    const result = op === "sync" ? await syncTracker(f.app, f.t.id, "test")
      : kind === "github" ? await probeGithubTracker(f.app, f.t.id, "test")
      : kind === "gitlab" ? await probeTracker(f.app, f.t.id, "test") : await probeJiraTracker(f.app, f.t.id, "test");
    if (op === "sync") assert.equal("status" in result && result.status, "ok", JSON.stringify(result));
    else assert.ok("ok" in result ? result.ok : "project" in result && result.project.state === "available");
    f.verify(result);
  });
}
test("Jira invalid authentication does not reread the vault to mask a rejected probe", async () => {
  const f = await fixture("jira");
  await f.app.vault.set(secretRef(f.t.id, "email"), "invalid-email");
  f.rotate();
  const result = await probeJiraTracker(f.app, f.t.id, "test");
  assert.equal(result.ok, false);
  assert.equal(result.code, "NO_AUTH");
  assert.equal(f.m.seen.length, 0);
  assert.equal(f.reads.get(secretRef(f.t.id, "email")), 1);
  assert.equal(f.reads.get(secretRef(f.t.id, "token")), 1);
});
for (const kind of ["github", "gitlab"] as const) {
  for (const op of ["comment", "import", "refresh"] as const) test(`${kind} ${op}: reuse the request snapshot after another App rotates`, async () => {
    const f = await fixture(kind);
    if (op !== "comment") addRepo(f.app, { projectId: f.t.projectId, repoDir: initRepo({ "fixture.txt": "snapshot" }).dir, actor: "test" });
    let change;
    if (op === "refresh") change = await importHostChange(f.app, f.t.id, 2, "test");
    if (op === "comment") assert.equal((await syncTracker(f.app, f.t.id, "test")).status, "ok");
    f.rotate();
    if (op === "comment") {
      const w = one<{ id: string }>(f.app.db, "SELECT id FROM work_items WHERE project_id = ?", f.t.projectId)!;
      run(f.app.db, "UPDATE work_items SET status = 'in_review' WHERE id = ?", w.id);
      f.verify(await commentOnWork(f.app, w.id, "human-requested comment", "test"));
    } else f.verify(op === "refresh" ? await refreshHostChange(f.app, change!.id, "test") : await importHostChange(f.app, f.t.id, 2, "test"));
  });
}
test("GitHub single issue read reuses the sync snapshot", async () => {
  const f = await fixture("github");
  assert.equal((await syncTracker(f.app, f.t.id, "test")).status, "ok");
  f.omit(); f.rotate();
  const result = await syncTracker(f.app, f.t.id, "test");
  assert.equal(result.closed, 1);
  assert.ok(f.m.seen.some((s) => s.url.endsWith("/issues/1")));
  f.verify(result);
});
for (const op of ["set", "clear"] as const) test(`CLI secret ${op}: token-shaped id never reaches stdout/stderr or input reader`, async () => {
  const home = tmp("orbit-secret-id-");
  const app = diskApp(home);
  const out: string[] = [], err: string[] = [];
  const io = { cwd: home, env: { ORBIT_HOME: home }, out: (s: string) => out.push(s), err: (s: string) => err.push(s) };
  for (const invoke of [() => main(["tracker", "secret", op, NEXT], io),
    () => trackerSecretCommand(app, op, NEXT, "token", io, async () => { assert.fail("invalid id must not read a secret"); })]) {
    out.length = 0; err.length = 0;
    assert.notEqual(await invoke(), 0);
    assert.equal(out.join("").includes(NEXT), false);
    assert.equal(err.join("").includes(NEXT), false);
    assert.ok(err.join("").length > 0);
  }
});
