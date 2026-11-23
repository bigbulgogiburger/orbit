// Local-only SSH/AWS shim. No network calls. Fixtures are synthetic and all stdin/argv/env are captured.
import { appendFileSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
const [tool, ...args] = process.argv.slice(2);
const config = JSON.parse(readFileSync(process.env.ORBIT_FAKE_CONFIG, "utf8"));
let stdin = "";
for await (const chunk of process.stdin) stdin += chunk;
const record = { tool, args, env: process.env, stdin, askpassUsed: false };
let out = config.stdout ?? "";
if (args.includes("-V")) out = "OpenSSH_for_Windows_9.5p1\n";
else if (tool === "ssh-keyscan") out = "example.internal ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\n";
else if (args.includes("-G")) out = "hostname example.internal\nport 22\n";
else if (config.askpass && process.env.SSH_ASKPASS) {
  const secret = spawnSync(process.env.SSH_ASKPASS, ["Password:"], { encoding: "utf8", env: process.env, windowsHide: true, timeout: 5000 });
  if (secret.status !== 0 || !secret.stdout) { process.stderr.write("askpass failed"); process.exit(1); }
  record.askpassUsed = true;
  out += `\nERROR echoed ${secret.stdout.trim()}\n`;
}
if (config.keyEcho && args.includes("-i")) {
  const key = args[args.indexOf("-i") + 1];
  record.keyFilePresent = true;
  out += `\n${readFileSync(key, "utf8")}`;
}
appendFileSync(process.env.ORBIT_FAKE_RECORD, `${JSON.stringify(record)}\n`);
process.stdout.write(out);
const keyscanFailure = tool === "ssh-keyscan" ? config.keyscanFailure : undefined;
process.stderr.write(keyscanFailure?.stderr ?? config.stderr ?? "");
const defaultExit = args.includes("-V") || tool === "ssh-keyscan" || args.includes("-G") ? 0 : config.exitCode ?? 0;
process.exit(keyscanFailure?.exitCode ?? defaultExit);
