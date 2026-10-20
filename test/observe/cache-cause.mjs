// Controlled PowerShell cache reproduction. Every location is owned by this probe.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
const root = resolve(import.meta.dirname, "../..");
const base = await mkdtemp(join(root, ".orb52-cache-cause-"));
const result = [];
try {
  for (const mode of ["missing-localappdata", "relative-localappdata", "fixed"]) {
    const caller = join(base, mode, "caller");
    const privateDir = join(base, mode, "private");
    await mkdir(caller, { recursive: true });
    await mkdir(privateDir, { recursive: true });
    const env = {};
    for (const name of ["SystemRoot", "WINDIR", "PATH", "PATHEXT", "ComSpec"]) {
      if (process.env[name]) env[name] = process.env[name];
    }
    Object.assign(env, { HOME: privateDir, USERPROFILE: privateDir,
      APPDATA: privateDir, TEMP: privateDir, TMP: privateDir });
    if (mode === "relative-localappdata") env.LOCALAPPDATA = ".";
    if (mode === "fixed") Object.assign(env, { LOCALAPPDATA: privateDir,
      PSModuleAnalysisCachePath: join(privateDir, "module-analysis-cache") });
    const r = await new Promise(done => {
      execFile("C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command",
          "Get-Acl . | Out-Null; Get-Command Get-Acl | Out-Null; Start-Sleep -Seconds 12"],
        { cwd: mode === "fixed" ? privateDir : caller, env, windowsHide: true,
          timeout: 20000, encoding: "utf8" },
        (err, _stdout, stderr) => done({ code: err?.code ?? 0, stderr }));
    });
    result.push({ mode, ...r, callerFiles: await readdir(caller, { recursive: true }),
      privateFiles: await readdir(privateDir, { recursive: true }) });
  }
  await writeFile(process.argv[2], JSON.stringify(result, null, 2) + "\n", "utf8");
  console.log(JSON.stringify(result));
} finally {
  if (!base.startsWith(root + "\\")) throw Error("probe boundary");
  await rm(base, { recursive: true, force: true });
}
