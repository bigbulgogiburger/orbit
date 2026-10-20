import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { freemem } from "node:os";
import { join, resolve } from "node:path";

const [results, phase, ...args] = process.argv.slice(2);
const root = resolve(import.meta.dirname, "../..");
if (!results || !phase) throw new Error("results and phase required");
const folder = process.env.ORBIT_OBSERVE_CHECK_FOLDER ?? "fix-r1";
if (!/^[a-z0-9-]+$/.test(folder)) throw new Error("evidence folder");
const out = join(results, folder);
await mkdir(out, { recursive: true });
const exists = p => access(p).then(() => true, () => false);
while (freemem() < 700 * 1024 * 1024 ||
  (await exists(join(results, "PAUSE.txt")) &&
    !await exists(join(results, "GO.txt")))) {
  process.stdout.write("Waiting: memory/PAUSE gate\n");
  await new Promise(r => setTimeout(r, 10000));
}
const home = await mkdtemp(join(root, ".orb52-r1-home-"));
const env = { ...process.env, HOME: home, USERPROFILE: home,
  APPDATA: home, LOCALAPPDATA: home, ORBIT_HOME: home,
  TMP: home, TEMP: home };
try {
  const npm = phase === "typecheck" || phase === "ui-build";
  const cli = npm ? process.env.ComSpec ?? "cmd.exe" : process.execPath;
  const argv = npm ? ["/d", "/s", "/c", phase === "typecheck"
    ? "npm run typecheck" : "npm --prefix ui run build"] : args;
  const r = await new Promise((done, reject) => {
    const p = spawn(cli, argv, { cwd: root, env, windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    p.stdout.on("data", b => { output += b; });
    p.stderr.on("data", b => { output += b; });
    p.on("error", reject);
    p.on("close", code => done({ code, output }));
  });
  await writeFile(join(out, `${phase}.txt`), r.output, "utf8");
  process.stdout.write(`${phase}: exit ${r.code}\n${r.output.slice(-3000)}`);
  process.exitCode = r.code;
} finally {
  if (!resolve(home).startsWith(root + "/") &&
      !resolve(home).startsWith(root + "\\")) throw new Error("HOME boundary");
  await rm(home, { recursive: true, force: true });
}
