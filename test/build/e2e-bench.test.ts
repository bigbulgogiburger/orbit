import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const configModule = new URL("../../e2e/bench/bin/config.mjs", import.meta.url).href;
const sshModule = new URL("../../e2e/bench/bin/optional-ssh.mjs", import.meta.url).href;
const redactionModule = new URL("../../e2e/bench/bin/redact.mjs", import.meta.url).href;

test("benchmark configuration requires local paths and disjoint port ranges", async (t) => {
  const { loadConfig, workPath } = await import(configModule);
  const sandbox = mkdtempSync(join(tmpdir(), "orbit-bench-config-"));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const repoDir = join(sandbox, "repo");
  const workDir = join(sandbox, "work");
  const browserPath = join(sandbox, "browser");
  mkdirSync(join(repoDir, ".git"), { recursive: true });
  mkdirSync(workDir);
  writeFileSync(browserPath, "");
  const configFile = join(sandbox, "bench.config.json");
  const ports = {
    broker: 18080, driver: 18081, ssh: 18082, webhook: 18083, gitlab: 18084,
    daemonStart: 18100, daemonEnd: 18149, jenkinsOffset: 100, cdpStart: 18300, cdpEnd: 18349,
  };
  const config = { repoDir, workDir, browserPath, buildDir: "builds", openssl: "openssl", ports };
  const load = (overrides: Record<string, unknown>) => {
    writeFileSync(configFile, JSON.stringify({ ...config, ...overrides }));
    return loadConfig(configFile);
  };
  assert.throws(() => loadConfig(configFile), /bench\.config\.example\.json/);
  assert.throws(() => load({ browserPath: "" }), /browserPath/);
  assert.throws(() => load({ workDir: repoDir }), /workDir.*저장소/);
  assert.throws(() => load({ buildDir: "../repo" }), /buildDir.*workDir/);
  assert.throws(() => load({ ports: { ...ports, broker: 18101 } }), /포트.*겹/);
  assert.throws(() => load({ ports: { ...ports, driver: 4747 } }), /포트/);
  assert.equal(load({}).buildDir, join(workDir, "builds"));
  const linked = join(workDir, "linked-repo");
  symlinkSync(repoDir, linked, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => load({ workDir: linked }), /workDir.*저장소/);
  assert.throws(() => workPath(workDir, join(linked, "new-output.json")), /하위 경로/);
});

test("SSH mock dependency comes from the work folder", async (t) => {
  const { loadWorkSsh } = await import(sshModule);
  const sandbox = mkdtempSync(join(tmpdir(), "orbit-bench-ssh-"));
  t.after(() => rmSync(sandbox, { recursive: true, force: true }));
  const work = join(sandbox, "work");
  const parentPackage = join(sandbox, "node_modules", "ssh2");
  mkdirSync(work);
  mkdirSync(parentPackage, { recursive: true });
  writeFileSync(join(parentPackage, "index.js"), "module.exports = 'parent';");
  assert.throws(() => loadWorkSsh(work), /npm i ssh2/);
  const workPackage = join(work, "node_modules", "ssh2");
  mkdirSync(workPackage, { recursive: true });
  writeFileSync(join(workPackage, "index.js"), "module.exports = 'work';");
  assert.equal(loadWorkSsh(work), "work");
});

test("record redaction preserves JSON and removes login, cookie, CSRF and typed values", async () => {
  const { redact, publicArgs, shotName } = await import(redactionModule);
  const credential = "fixture-value-private";
  const url = `http://127.0.0.1:18100/login?t=${credential}`;
  const row = { url, csrf: credential, nested: { "Set-Cookie": `orbit_sid_18100=${credential}` }, error: `X-Orbit-CSRF: ${credential}` };
  const encoded = JSON.stringify(redact(row));
  assert.equal(JSON.parse(encoded).csrf, "<가림>");
  assert.ok(!encoded.includes(credential));
  assert.deepEqual(publicArgs("fill", ["Account", credential]), ["Account"]);
  assert.deepEqual(publicArgs("type", [credential]), []);
  assert.throws(() => shotName(url), /사진 이름/);
  assert.throws(() => shotName("../elsewhere"), /사진 이름/);
  assert.throws(() => shotName("orbit_sid_18100=fixture-value-private"), /사진 이름/);
  assert.equal(shotName("dlg-command.1280-light"), "dlg-command.1280-light");
});
