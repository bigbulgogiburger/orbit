import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import test from "node:test";

async function runSnapshot({ healthy, blockSummary = false }: { healthy: boolean; blockSummary?: boolean }) {
  const root = resolve(import.meta.dirname, "../..");
  const home = await mkdtemp(join(tmpdir(), ".orb52-red-control-"));
  try {
    for (const folder of ["src", "test/observe", "test/runner", "test/web", ".orb52-r1-before"]) {
      await mkdir(join(home, folder), { recursive: true });
    }
    await cp(join(root, "ui"), join(home, "ui"), {
      recursive: true, filter: p => basename(p) !== "node_modules",
    });
    for (const name of ["package.json", "tsconfig.json"]) {
      await cp(join(root, name), join(home, name));
    }
    await cp(join(root, "test/observe/ui-structure.test.ts"), join(home, "test/observe/ui-structure.test.ts"));
    const source = await readFile(join(root, "test/observe/fix-r1-red.mjs"), "utf8");
    const script = source.replace('join(root, "node_modules/tsx/dist/cli.mjs")',
        JSON.stringify(join(root, "node_modules/tsx/dist/cli.mjs")))
      // ORB-224: do not sit in the memory wait (macOS freemem is tiny even when memory is fine).
      .replace("const MEMORY_WAIT_MAX_MS = 60_000;", "const MEMORY_WAIT_MAX_MS = 0;")
      // Force the low-memory branch on any host so the cap and its reason line are always exercised.
      .replace("const lowMemory = freemem() < 700 * 1024 * 1024;", "const lowMemory = true;");
    assert.match(script, /const MEMORY_WAIT_MAX_MS = 0;/, "memory wait cap was not lowered in the copy");
    assert.match(script, /const lowMemory = true;/, "low memory was not forced in the copy");
    await writeFile(join(home, "test/observe/fix-r1-red.mjs"), script);
    const work = await readFile(join(root, "ui/src/pages/work.tsx"), "utf8");
    // Restore the pre-fix placement of an observation component in the work page.
    const snapshot = healthy ? work : work + "\nfunction ObservationNote() { return null; }\n";
    await writeFile(join(home, ".orb52-r1-before/work-before-6.tsx"), snapshot);
    const evidence = join(home, "evidence");
    if (blockSummary) await mkdir(join(evidence, "fix-r1/red-snapshots.json"), { recursive: true });
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = await new Promise<{ code: number | null; output: string }>((done, reject) => {
      const p = spawn(process.execPath, [join(home, "test/observe/fix-r1-red.mjs"), evidence, "6"],
        { cwd: home, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], timeout: 150_000 });
      let output = "";
      p.stdout.on("data", b => { output += b; });
      p.stderr.on("data", b => { output += b; });
      p.once("error", reject);
      p.once("close", code => done({ code, output }));
    });
    assert.deepEqual((await readdir(home)).filter(name => name.startsWith(".orb52-r1-red")), []);
    return result;
  } finally { await rm(home, { recursive: true, force: true }); }
}

test("R2-4 healthy UI copy must not be classified as a pre-fix RED", { timeout: 180_000 }, async () => {
  const result = await runSnapshot({ healthy: true });
  assert.notEqual(result.code, 0, "healthy UI was falsely reported as RED");
  assert.match(result.output, /RED not reproduced: 6/);
  assert.match(result.output, /Memory wait capped after 0ms \(freemem \d+MB < 700MB\) - continuing/);
});

test("R2-4 a failing R1-6 snapshot is classified as pre-fix RED", { timeout: 180_000 }, async () => {
  const result = await runSnapshot({ healthy: false });
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /red-6: CONFIRMED/);
});

test("R2-4 removes its scratch directory even if writing the summary fails", { timeout: 180_000 }, async () => {
  const result = await runSnapshot({ healthy: true, blockSummary: true });
  assert.notEqual(result.code, 0);
  assert.match(result.output, /(?:EISDIR|EPERM).*red-snapshots\.json/);
});
