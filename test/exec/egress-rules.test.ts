import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import test, { after } from "node:test";
import { makeApp } from "../helpers/app.ts";
import { openDb } from "../../src/core/db.ts";
import { doctorTool, lastDoctor } from "../../src/exec/doctor.ts";
import { createLocation } from "../../src/exec/store.ts";
import { sshSession } from "../../src/exec/ssh.ts";
import { engineProblem } from "../../src/exec/wrap.ts";
import { maskSecrets } from "../../src/runner/secrets.ts";
import { cleanupAll, initRepo, tmp } from "../runner/helpers.ts";
import { git } from "../../src/runner/git.ts";
import { fakeBin } from "./helpers.ts";
import { fakeBrainOnPath } from "./helpers.ts";
import { adapterOf, registerAdapter, runBrain } from "../../src/brains/index.ts";
import { emptyRun } from "../../src/brains/types.ts";
import "../../src/exec/index.ts";
import { profile } from "../brains/helpers.ts";

after(cleanupAll);
const tail = "q".repeat(400);
function brainDesk(): string {
  const { dir } = initRepo({ "README.md": "fake\n" });
  const work = join(tmp("orbit-r4-worktree-"), "run-1");
  git(dir, ["worktree", "add", "--detach", "--quiet", work, "HEAD"]);
  return work;
}
test("reject: ORB95 r4 A doctor masks its prefix and raw version before its cap and DB", async () => {
  const secret = `알 수 없는 답 - 서버 버전을 읽지 못했어요: ${tail}`;
  const bin = fakeBin(["docker"], { docker: { version: tail } });
  const db = openDb(":memory:");
  try {
    const app = makeApp({ db, home: tmp("orbit-r4-home-"), env: bin.env({ ...process.env, ORBIT_TEST_TOKEN: secret }) });
    const r = await doctorTool(app, "docker", "test");
    assert.equal(r.ok, false);
    assert.equal(JSON.stringify({ r, stored: lastDoctor(app) }).includes(tail.slice(0, 35)), false);
    assert.ok(r.reason?.includes("***"));
  } finally { db.close(); }
});

for (const mode of ["context-error", "remote-engine", "remote-scheme"] as const) test(`reject: ORB95 r4 A engineProblem ${mode} masks assembled diagnosis before its cap`, () => {
  const text = mode === "context-error" ? tail : mode === "remote-scheme" ? `${tail}://fake` : `tcp://${tail}`;
  const secret = mode === "context-error" ? `docker context fake 를 읽지 못했어요 - ${tail}` : `원격 docker 엔진이에요(${mode === "remote-scheme" ? tail : "tcp"}://…). 원격 엔진에는 이 PC 작업공간을 -v 로 붙일 수 없어서 돌리지 않아요`;
  const r = engineProblem("fake", { ok: mode !== "context-error", stdout: text, stderr: text }, (s) => maskSecrets(s, [secret]));
  assert.ok(r?.includes("***"));
  assert.equal(r?.includes(tail.slice(0, 35)), false);
});

test("reject: ORB95 r4 A SSH masks a composed infrastructure reason without changing its classification", async () => {
  const secret = "원격에 연결하지 못했어요. 실행 환경 고장이에요 - ssh: connect to host fake.invalid port 22: Connection refused";
  const bin = fakeBin(["ssh"], { ssh: { fail: true } });
  const db = openDb(":memory:");
  try {
    const app = makeApp({ db, home: tmp("orbit-r4-home-"), env: bin.env({ ...process.env, ORBIT_TEST_TOKEN: secret }) });
    const loc = createLocation(app, { kind: "ssh", name: "fake", config: { host: "fake.invalid", remoteRoot: "/srv/fake" } }, "test");
    assert.equal(loc.kind, "ssh");
    const { dir } = initRepo({ "README.md": "fake\n" });
    const session = sshSession(app, loc, dir, join(bin.dir, process.platform === "win32" ? "ssh.exe" : "ssh"));
    if ("hold" in session) throw new Error(session.hold);
    const r = await session.start();
    assert.equal(r?.temporary, true);
    assert.equal(r?.hold.includes(secret), false);
    assert.ok(r?.hold.includes("***"));
  } finally { db.close(); }
});

for (const problem of ["cleanup", "git-tamper"] as const) test(`reject: ORB95 r4 C a called brain keeps usage and cost after location ${problem} fails`, async () => {
  const bin = fakeBin(["docker"], { docker: problem === "cleanup" ? { rmFails: true } : { tamperGit: "/tmp/evil/.git" } });
  fakeBrainOnPath(bin.dir);
  const db = openDb(":memory:");
  try {
    const app = makeApp({ db, home: tmp("orbit-r4-home-"), env: bin.env() });
    createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
    const r = await runBrain(app, profile({ kind: "claude-code", cli: "fake-claude", location: "box" }), { cwd: brainDesk(), prompt: "MODE=ok" });
    assert.equal(r.outcome, "failed", r.error ?? "");
    assert.ok(bin.calls().some((c) => c.argv.includes("run")));
    assert.deepEqual(r.usage, { in: 10, out: 20, cacheRead: 3, cacheWrite: 4 });
    assert.equal(r.usageComplete, true);
    assert.deepEqual(r.cost, { usd: 0.0123, status: "estimated" });
  } finally { db.close(); }
});

test("reject: ORB95 r4 C a called brain keeps spend when the executor was bypassed and its result is refused", async () => {
  const original = adapterOf("claude-code");
  assert.ok(original);
  let called = false;
  registerAdapter({ ...original, async run() {
    execFileSync(process.execPath, ["-e", "process.exit(0)"], { windowsHide: true });
    called = true;
    return { ...emptyRun("completed", ""), usage: { in: 17, out: 9, cacheRead: 2, cacheWrite: 1 }, usageComplete: true, cost: { usd: 0.25, status: "estimated" } };
  } });
  const bin = fakeBin(["docker"]);
  const db = openDb(":memory:");
  try {
    const app = makeApp({ db, home: tmp("orbit-r4-home-"), env: bin.env() });
    createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm" } }, "test");
    const r = await runBrain(app, profile({ name: "r4-bypass", kind: "claude-code", location: "box", cli: process.execPath }), { cwd: brainDesk(), prompt: "fake" });
    assert.equal(called, true, r.error ?? "");
    assert.equal(r.outcome, "unavailable");
    assert.deepEqual(r.usage, { in: 17, out: 9, cacheRead: 2, cacheWrite: 1 });
    assert.equal(r.usageComplete, true);
    assert.deepEqual(r.cost, { usd: 0.25, status: "estimated" });
  } finally { registerAdapter(original); db.close(); }
});
