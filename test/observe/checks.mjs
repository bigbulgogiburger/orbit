// Reproducible focused gate. Fresh HOME prevents any user's SSH/AWS/AI settings from being read.
import { mkdir, mkdtemp, rm, writeFile, access } from "node:fs/promises";
import { spawn } from "node:child_process";
import { freemem } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const results = process.argv[2];
const finalOnly = process.argv.includes("--observe-only");
if (!results) throw new Error("results directory required");
await mkdir(results, { recursive: true });
const home = await mkdtemp(join(root, ".orb52-test-home-"));
const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, ORBIT_HOME: home };
const exists = (p) => access(p).then(() => true, () => false);
const npm = process.platform === "win32" ? { cli: process.env.ComSpec ?? "cmd.exe", head: ["/d", "/s", "/c"] } : { cli: "npm", head: [] };
let stages = [
  { name: "typecheck", cli: npm.cli, args: [...npm.head, ...(process.platform === "win32" ? ["npm run typecheck"] : ["run", "typecheck"])] },
  { name: "ui-build", cli: npm.cli, args: [...npm.head, ...(process.platform === "win32" ? ["npm --prefix ui run build"] : ["--prefix", "ui", "run", "build"])] },
  { name: "focused-tests", cli: process.execPath, args: [join(root, "node_modules/tsx/dist/cli.mjs"), "--test", "--test-concurrency=1", "test/observe/observe.test.ts", "test/core/hooks.test.ts", "test/heartbeat/gates.test.ts", "test/budget/budget.test.ts", "test/build/egress.test.ts", "test/web/ui-bundle.test.ts", "test/doctor/doctor.test.ts"] },
];
if (finalOnly) stages = [stages[0], { name: "observe-tests", cli: process.execPath, args: [join(root, "node_modules/tsx/dist/cli.mjs"), "--test", "--test-concurrency=1", "test/observe/observe.test.ts"] }];
const summary = [];
try {
  for (const s of stages) {
    while (freemem() < 700 * 1024 * 1024 || (await exists(join(results, "PAUSE.txt")) && !await exists(join(results, "GO.txt")))) {
      process.stdout.write(`Waiting before ${s.name}: memory/PAUSE gate\n`);
      await new Promise((r) => setTimeout(r, 10000));
    }
    const r = await new Promise((done) => {
      const p = spawn(s.cli, s.args, { cwd: root, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let text = ""; p.stdout.on("data", (b) => { text += b; }); p.stderr.on("data", (b) => { text += b; });
      p.on("close", (code) => done({ code, text }));
    });
    await writeFile(join(results, `${s.name}${finalOnly ? "-final" : ""}.txt`), r.text, "utf8");
    summary.push({ stage: s.name, exitCode: r.code, ...(s.name.endsWith("tests") ? { tests: Number(/^# tests (\d+)/m.exec(r.text)?.[1]), pass: Number(/^# pass (\d+)/m.exec(r.text)?.[1]), fail: Number(/^# fail (\d+)/m.exec(r.text)?.[1]) } : {}) });
    process.stdout.write(`${s.name}: exit ${r.code}\n`);
    if (r.code !== 0) throw new Error(`stage failed: ${s.name}`);
  }
} finally {
  await writeFile(join(results, finalOnly ? "checks-final.json" : "checks.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
  if (!resolve(home).startsWith(root + "/") && !resolve(home).startsWith(root + "\\")) throw new Error("test HOME boundary");
  await rm(home, { recursive: true, force: true });
}
