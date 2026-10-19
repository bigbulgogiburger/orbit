import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { makeApp } from "../../src/core/app.ts";
import { openDb } from "../../src/core/db.ts";
import { checkWrapperFor, locationProblem } from "../../src/core/hooks.ts";
import { createLocation, setProjectLocation } from "../../src/exec/store.ts";
import { runOnSsh, sshSession } from "../../src/exec/ssh.ts";
import { doctorTool, lastDoctor } from "../../src/exec/doctor.ts";
import { maskedOutput } from "../../src/exec/output.ts";
import type { CommandResult } from "../../src/runner/proc.ts";
import { git } from "../../src/runner/git.ts";
import { addRepo } from "../../src/org/projects.ts";
import { cleanupAll, initRepo, tmp } from "../runner/helpers.ts";
import { profile } from "../brains/helpers.ts";
import { fakeBin } from "./helpers.ts";
import "../../src/exec/index.ts";

after(cleanupAll);
const secret = `orb95_fake_${"q".repeat(90)}`;

test("reject: ORB95 r5 D SSH runId validation masks the first 40 secret chars without SSH", async () => {
  const db = openDb(":memory:");
  try {
    const app = makeApp({ db, home: tmp("orbit-r5-home-"), env: { ...process.env, ORBIT_TEST_TOKEN: secret } });
    const loc = createLocation(app, { kind: "ssh", name: "fake", config: { host: "fake.invalid", remoteRoot: "/srv/fake" } }, "test");
    const r = await runOnSsh(app, { location: "fake", runId: secret, base: "a".repeat(40), candidateDir: tmp("orbit-r5-desk-"), profile: profile(), task: { prompt: "fake" } });
    assert.equal(r.outcome, "hold");
    assert.equal(r.brain, null);
    assert.equal(r.reason?.includes("q".repeat(12)), false);
    assert.ok(r.reason?.includes("***"));
    assert.equal(loc.kind, "ssh");
    const s = sshSession(app, loc, `C:/fake/${secret}`);
    assert.ok("hold" in s);
    assert.equal(s.hold.includes("q".repeat(12)), false);
  } finally { db.close(); }
});

test("reject: ORB95 r5 D exec output masks an internal secret fragment", () => {
  const r = { stdout: `before ${secret.slice(15, 55)} after`, stderr: secret.slice(12, 40), truncated: false } as CommandResult;
  const safe = maskedOutput(r, [secret]);
  assert.equal(JSON.stringify(safe).includes("q".repeat(12)), false);
  assert.match(safe.stdout, /before \*\*\* after/);
});

test("reject: ORB95 r5 D location validation masks a partial secret before returning its diagnostic", () => {
  const db = openDb(":memory:");
  try {
    const app = makeApp({ db, home: tmp("orbit-r5-home-"), env: { ORBIT_TEST_TOKEN: secret } });
    const reason = locationProblem(app, secret.slice(0, 40));
    assert.ok(reason?.includes("***"));
    assert.equal(reason?.includes("q".repeat(12)), false);
  } finally { db.close(); }
});

test("reject: ORB95 r5 D doctor masks a pre-cut version before return and DB", async () => {
  const bin = fakeBin(["docker"], { docker: { version: `1.2.3 ${secret.slice(0, 40)}` } });
  const db = openDb(":memory:");
  try {
    const app = makeApp({ db, home: tmp("orbit-r5-home-"), env: bin.env({ ...process.env, ORBIT_TEST_TOKEN: secret }) });
    const r = await doctorTool(app, "docker", "test");
    assert.equal(r.ok, true);
    assert.equal(JSON.stringify({ r, stored: lastDoctor(app) }).includes("q".repeat(12)), false);
  } finally { db.close(); }
});

test("reject: ORB95 r5 D check wrapper after masks a cropped submodule path with parent secrets", async () => {
  const bin = fakeBin(["docker"]);
  const db = openDb(":memory:");
  try {
    const app = makeApp({ db, home: tmp("orbit-r5-home-"), env: bin.env({ ...process.env, ORBIT_TEST_TOKEN: secret }) });
    const { dir } = initRepo({ "README.md": "fake\n" });
    const base = git(dir, ["rev-parse", "HEAD"]).trim();
    git(dir, ["update-index", "--add", "--cacheinfo", `160000,${base},${secret}`]);
    git(dir, ["commit", "-q", "-m", "submodule"], { configs: ["user.name=Test", "user.email=test@example.invalid", "commit.gpgsign=false"] });
    const work = join(tmp("orbit-r5-worktree-"), "desk");
    git(dir, ["worktree", "add", "--detach", "--quiet", work, "HEAD"]);
    const project = addRepo(app, { repoDir: dir, actor: "test" });
    createLocation(app, { kind: "docker", name: "box", config: { image: "node:22" } }, "test");
    setProjectLocation(app, project.id, "box", "test");
    const wrap = checkWrapperFor(app, project.id);
    assert.ok(wrap);
    const command = await wrap({ run: "true", cwd: work });
    mkdirSync(join(work, secret, ".git"), { recursive: true });
    const reason = await command.after?.();
    assert.ok(reason?.includes("***"));
    assert.equal(reason?.includes("q".repeat(12)), false);
    assert.equal(bin.calls().some((c) => c.argv.includes("rm")), true);
  } finally { db.close(); }
});
