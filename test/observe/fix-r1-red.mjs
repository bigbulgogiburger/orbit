// Run pre-fix snapshots after the orchestrator releases the test gate.
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { freemem } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");
const results = process.argv[2];
if (!results) throw new Error("results directory required");
const out = join(results, "fix-r1");
const before = join(root, ".orb52-r1-before");
const exists = p => access(p).then(() => true, () => false);
const summary = [];
const MEMORY_WAIT_MAX_MS = 60_000;
async function runTest(copy, number) {
  const file = number === 6 ? "ui-structure.test.ts" : "observe.test.ts";
  return new Promise((done, reject) => {
    const p = spawn(process.execPath, [
      join(root, "node_modules/tsx/dist/cli.mjs"), "--test", "--test-reporter=tap",
      "--test-concurrency=1", `--test-name-pattern=R1-${number}`,
      join(copy, "test/observe", file),
    ], { cwd: copy, env: process.env, windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    p.stdout.on("data", b => { output += b; });
    p.stderr.on("data", b => { output += b; });
    p.on("error", reject);
    p.on("close", code => done({ code, output }));
  });
}
await mkdir(out, { recursive: true });
const container = await mkdtemp(join(root, ".orb52-r1-red-"));
try {
  for (const number of process.argv[3] === "6" ? [6] : [4, 5, 6]) {
    // macOS freemem counts only completely free pages, so it can stay far below 700MB
    // while plenty of memory is reclaimable. Cap the memory wait so the run never hangs (ORB-224).
    const waitStart = Date.now();
    for (;;) {
      const paused = await exists(join(results, "PAUSE.txt")) &&
        !await exists(join(results, "GO.txt"));
      const lowMemory = freemem() < 700 * 1024 * 1024;
      if (!paused && lowMemory && Date.now() - waitStart >= MEMORY_WAIT_MAX_MS) {
        process.stdout.write(`Memory wait capped after ${MEMORY_WAIT_MAX_MS}ms ` +
          `(freemem ${Math.round(freemem() / 1048576)}MB < 700MB) - continuing\n`);
        break;
      }
      if (!paused && !lowMemory) break;
      process.stdout.write("Waiting: memory/PAUSE gate\n");
      await new Promise(r => setTimeout(r, 10000));
    }
    const copy = resolve(container, String(number));
    if (dirname(copy) !== container) throw new Error("copy boundary");
    await mkdir(copy, { recursive: true });
    for (const folder of ["src", "test/observe", "test/runner", "test/web", "ui"]) {
      await cp(join(root, folder), join(copy, folder), {
        recursive: true, filter: p => basename(p) !== "node_modules",
      });
    }
    for (const file of ["package.json", "tsconfig.json"]) {
      await cp(join(root, file), join(copy, file));
    }
    if (number === 6) {
      const control = await runTest(copy, number);
      await writeFile(join(out, "green-6-control.txt"), control.output, "utf8");
      if (control.code !== 0) throw new Error("current UI control failed");
    }
    const snapshots = number === 4 ? {
      "index-before-4.ts": "src/observe/index.ts",
    } : number === 5 ? {
      "index-before-5.ts": "src/observe/index.ts",
      "commands-before-5.ts": "src/observe/commands.ts",
      "group-before-5.ts": "src/observe/group.ts",
    } : { "work-before-6.tsx": "ui/src/pages/work.tsx" };
    const hashes = {};
    for (const [name, target] of Object.entries(snapshots)) {
      await mkdir(dirname(join(copy, target)), { recursive: true });
      const bytes = await readFile(join(before, name));
      await writeFile(join(copy, target), bytes);
      hashes[target] = createHash("sha256").update(bytes).digest("hex");
    }
    const r = await runTest(copy, number);
    await writeFile(join(out, `red-${number}.txt`), r.output, "utf8");
    const red = r.code !== 0 && /^# fail [1-9]/m.test(r.output) &&
      r.output.split("\n").some(l => /^not ok \d+ - R1-/.test(l));
    summary.push({ number, exitCode: r.code, red, beforeSha256: hashes });
    process.stdout.write(`red-${number}: ${red ? "CONFIRMED" : "MISSING"}\n`);
    await rm(copy, { recursive: true, force: true });
    if (!red) throw new Error(`RED not reproduced: ${number}`);
  }
} finally {
  try {
    await writeFile(join(out, "red-snapshots.json"),
      JSON.stringify(summary, null, 2) + "\n", "utf8");
  } finally {
    if (dirname(container) !== root) throw new Error("container boundary");
    await rm(container, { recursive: true, force: true });
  }
}
