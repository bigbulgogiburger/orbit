import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { basename, join, resolve } from "node:path";
import test from "node:test";

test("R2-4 healthy UI copy must not be classified as a pre-fix RED", async () => {
  const root = resolve(import.meta.dirname, "../..");
  const home = await mkdtemp(join(root, ".orb52-red-control-"));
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
    const script = source.replace("[4, 5, 6]", "[6]")
      .replace('join(root, "node_modules/tsx/dist/cli.mjs")',
        JSON.stringify(join(root, "node_modules/tsx/dist/cli.mjs")));
    await writeFile(join(home, "test/observe/fix-r1-red.mjs"), script);
    // A healthy snapshot: there is intentionally no old UI defect to restore.
    await cp(join(root, "ui/src/pages/work.tsx"), join(home, ".orb52-r1-before/work-before-6.tsx"));
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = await new Promise<{ code: number | null; output: string }>((done) => {
      const p = spawn(process.execPath, [join(home, "test/observe/fix-r1-red.mjs"), join(home, "evidence")],
        { cwd: home, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      p.stdout.on("data", b => { output += b; });
      p.stderr.on("data", b => { output += b; });
      p.once("close", code => done({ code, output }));
    });
    assert.notEqual(result.code, 0, "healthy UI was falsely reported as RED");
    assert.match(result.output, /RED not reproduced: 6/);
  } finally { await rm(home, { recursive: true, force: true }); }
});
