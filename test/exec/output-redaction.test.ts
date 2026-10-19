import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { after } from "node:test";
import { makeApp } from "../../src/core/app.ts";
import { openDb } from "../../src/core/db.ts";
import { doctorLocation, doctorTool, lastDoctor } from "../../src/exec/doctor.ts";
import { createLocation, setProjectLocation } from "../../src/exec/store.ts";
import { checkWrapperFor } from "../../src/core/hooks.ts";
import { addRepo } from "../../src/org/projects.ts";
import "../../src/exec/index.ts";
import { sshSession } from "../../src/exec/ssh.ts";
import { cleanupAll, initRepo, tmp } from "../runner/helpers.ts";
import { fakeBin } from "./helpers.ts";

after(cleanupAll);
const secret = `orb95_fake_secret_${"q".repeat(70_000)}_end`;

test("reject: ORB95 doctor masks a collected secret prefix before first-line display and DB storage", async () => {
  const bin = fakeBin(["docker"], { docker: { version: secret } });
  const db = openDb(":memory:");
  try {
    const app = makeApp({ db, home: tmp("orbit-orb95-home-"), env: bin.env({ ...process.env, ORBIT_TEST_TOKEN: secret }) });
    const result = await doctorTool(app, "docker", "test");
    assert.equal(result.ok, false);
    assert.equal(JSON.stringify(result).includes(secret.slice(0, 32)), false);
    assert.equal(JSON.stringify(lastDoctor(app)).includes(secret.slice(0, 32)), false);
    assert.match(result.reason ?? "", /\*\*\*/);
  } finally { db.close(); }
});

function fakeSsh(value: string): string {
  const dir = tmp("orbit-orb95-ssh-");
  const script = join(dir, "fake.mjs");
  writeFileSync(script, `process.stderr.write(${JSON.stringify(value)},()=>process.exit(255));`);
  if (process.platform !== "win32") {
    const cli = join(dir, "ssh");
    writeFileSync(cli, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
    chmodSync(cli, 0o755);
    return cli;
  }
  const cli = join(dir, "ssh.exe");
  const source = join(dir, "fake.cs");
  writeFileSync(source, `using System.Diagnostics; class P { static int Main() { var p = Process.Start(new ProcessStartInfo(@"${process.execPath}", "\\\"${script.replace(/\\/g, "\\\\")}\\\"") { UseShellExecute = false }); p.WaitForExit(); return p.ExitCode; } }`);
  const csc = join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
  const r = spawnSync(csc, ["/nologo", `/out:${cli}`, source], { encoding: "utf8", windowsHide: true });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return cli;
}

test("reject: ORB95 SSH uses parent secrets for capped diagnostics and keeps infra failure", async () => {
  const value = `orb95_fake_ssh_${"q".repeat(1024 * 1024 + 100)}_end`;
  const db = openDb(":memory:");
  try {
    const app = makeApp({ db, home: tmp("orbit-orb95-home-"), env: { ...process.env, ORBIT_TEST_TOKEN: value } });
    const loc = createLocation(app, { kind: "ssh", name: "fake", config: { host: "fake.invalid", remoteRoot: "/srv/fake" } }, "test");
    assert.equal(loc.kind, "ssh");
    if (loc.kind !== "ssh") throw new Error("fixture");
    const { dir } = initRepo({ "README.md": "fake\n" });
    const session = sshSession(app, loc, dir, fakeSsh(value));
    if ("hold" in session) throw new Error(session.hold);
    const result = await session.start();
    assert.equal(result?.temporary, true);
    assert.equal(result?.hold.includes(value.slice(0, 32)), false);
    assert.match(result?.hold ?? "", /\*\*\*/);
  } finally { db.close(); }
});

test("reject: ORB95 context diagnostics are masked for location doctor and check preparation", async () => {
  const bin = fakeBin(["docker"], { docker: { contexts: { capped: secret } } });
  const db = openDb(":memory:");
  try {
    const app = makeApp({ db, home: tmp("orbit-orb95-home-"), env: bin.env({ ...process.env, ORBIT_TEST_TOKEN: secret }) });
    createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm", context: "capped" } }, "test");
    const result = await doctorLocation(app, "box", "test");
    assert.equal(result.ok, false);
    assert.equal(JSON.stringify(result).includes(secret.slice(0, 32)), false);
    assert.match(result.reason ?? "", /\*\*\*/);
    const { dir } = initRepo({ "README.md": "fake\n" });
    const project = addRepo(app, { repoDir: dir, actor: "test" });
    setProjectLocation(app, project.id, "box", "test");
    const wrap = checkWrapperFor(app, project.id);
    assert.ok(wrap?.prepare);
    await assert.rejects(wrap.prepare(), (e: Error) => !e.message.includes(secret.slice(0, 32)) && e.message.includes("***"));
    assert.equal(bin.calls().some((c) => c.argv.includes("run")), false);
  } finally { db.close(); }
});

test("ORB95 masking a version or local endpoint never changes its validity", async () => {
  const endpoint = "unix:///var/run/docker.sock";
  const bin = fakeBin(["docker"], { docker: { version: "27.1.0", contexts: { local: endpoint } } });
  const db = openDb(":memory:");
  try {
    const app = makeApp({ db, home: tmp("orbit-orb95-home-"), env: bin.env({ ...process.env, ORBIT_TEST_TOKEN: "27.1.0", ORBIT_TEST_SECRET: endpoint }) });
    const result = await doctorTool(app, "docker", "test");
    assert.equal(result.ok, true);
    assert.equal(result.version, "***");
    createLocation(app, { kind: "docker", name: "box", config: { image: "node:22-bookworm", context: "local" } }, "test");
    assert.equal((await doctorLocation(app, "box", "test")).ok, true);
  } finally { db.close(); }
});

test("reject: ORB95 blank SSH version stays invalid when it equals a parent secret", async () => {
  const bin = fakeBin(["ssh"]);
  if (process.platform === "win32") {
    const source = join(bin.dir, "blank.cs");
    writeFileSync(source, 'class P { static int Main() { System.Console.Error.Write("\\n\\n\\n\\n"); return 0; } }');
    const csc = join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    const compiled = spawnSync(csc, ["/nologo", `/out:${join(bin.dir, "ssh.exe")}`, source], { encoding: "utf8", windowsHide: true });
    assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);
  } else writeFileSync(join(bin.dir, "ssh"), "#!/bin/sh\nprintf '\\n\\n\\n\\n' >&2\n");
  const db = openDb(":memory:");
  try {
    const app = makeApp({ db, home: tmp("orbit-orb95-home-"), env: bin.env({ ...process.env, ORBIT_TEST_TOKEN: "\n\n\n\n" }) });
    const result = await doctorTool(app, "ssh", "test");
    assert.equal(result.ok, false);
    assert.equal(result.version, null);
    assert.equal(lastDoctor(app).ssh?.ok, false);
  } finally { db.close(); }
});
