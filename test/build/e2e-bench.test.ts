import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const configModule = new URL("../../e2e/bench/bin/config.mjs", import.meta.url).href;
const sshModule = new URL("../../e2e/bench/bin/optional-ssh.mjs", import.meta.url).href;

test("benchmark configuration requires local paths and disjoint port ranges", async (t) => {
  const { loadConfig } = await import(configModule);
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
