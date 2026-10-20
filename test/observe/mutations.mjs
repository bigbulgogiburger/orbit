// Four physical, isolated weakened copies. The working source is never mutated.
import { cp, mkdir, readFile, rm, writeFile, access } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { freemem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const results = resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("result directory required");
// A new evidence folder can share the orchestrator's original control gate.
const control = process.argv[3] ? resolve(process.argv[3]) : results;
const container = resolve(root, ".orb52-mutants");
if (!container.startsWith(root + "\\") && !container.startsWith(root + "/")) throw new Error("copy boundary");
await mkdir(container, { recursive: true });
await mkdir(results, { recursive: true });
const exists = async (file) => access(file).then(() => true, () => false);
async function gate() {
  while (freemem() < 700 * 1024 * 1024 || (await exists(join(control, "PAUSE.txt")) && !await exists(join(control, "GO.txt")))) {
    process.stdout.write("Waiting before mutation test: memory/PAUSE gate\n");
    await new Promise((r) => setTimeout(r, 10000));
  }
}
const mutations = [
  { name: "allowlist", file: "commands.ts", from: 'if (typeof k !== "string" || !Object.hasOwn(keys, k) || (logsOnly && !["journalctl", "docker-logs", "tail"].includes(k))) return bad(); // OBSERVE_ALLOWLIST', to: 'if (typeof k !== "string" || !Object.hasOwn(keys, k)) return ["sh", "-c", String(k)]; // intentionally weakened', test: "allowlist rejects" },
  { name: "applied-card", file: "operations.ts", from: 'if (a.kind !== "observe-action" || a.status !== "applied" || a.answer !== "approve" || a.identityVerified !== true || a.channel === "messenger")', to: 'if (false)', test: "applied card required" },
  { name: "redaction", file: "transport.ts", from: 'export function safeLog(raw: string, secrets: string[]): string {', to: 'export function safeLog(raw: string, secrets: string[]): string { return raw; // intentionally weakened\n', test: "vault absent is closed" },
  { name: "fail-closed", file: "transport.ts", from: 'function checked(r: ArgvResult, cli: string): ArgvResult {', to: 'function checked(r: ArgvResult, cli: string): ArgvResult { return r; // intentionally weakened\n', test: "failed/truncated/malformed" },
];
const summary = [];
try {
  for (const m of mutations) {
    const copy = resolve(container, m.name);
    if (dirname(copy) !== container) throw new Error("copy boundary");
    await cp(join(root, "src"), join(copy, "src"), { recursive: true });
    for (const folder of ["observe", "runner", "web"]) await cp(join(root, "test", folder), join(copy, "test", folder), { recursive: true });
    await cp(join(root, "package.json"), join(copy, "package.json"));
    await cp(join(root, "tsconfig.json"), join(copy, "tsconfig.json"));
    const file = join(copy, "src", "observe", m.file);
    const original = await readFile(file, "utf8");
    if (original.split(m.from).length !== 2) throw new Error(`mutation anchor not unique: ${m.name}`);
    await writeFile(file, original.replace(m.from, m.to), "utf8");
    await gate();
    const output = await new Promise((done) => {
      const p = spawn(process.execPath, [join(root, "node_modules", "tsx", "dist", "cli.mjs"), "--test", "--test-concurrency=1", `--test-name-pattern=${m.test}`, join(copy, "test", "observe", "observe.test.ts")], { cwd: copy, env: process.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let text = ""; p.stdout.on("data", (b) => { text += b; }); p.stderr.on("data", (b) => { text += b; });
      p.on("close", (code) => done({ code, text }));
    });
    await writeFile(join(results, `mutation-${m.name}.tap`), output.text, "utf8");
    const failedTest = output.text.split("\n").find((line) => /^not ok \d+ -/.test(line) && line.includes(m.test));
    const killed = output.code !== 0 && /^# fail [1-9]/m.test(output.text) && failedTest !== undefined;
    summary.push({ name: m.name, exitCode: output.code, killed, failedTest, sourceSha256: createHash("sha256").update(original).digest("hex") });
    process.stdout.write(`${m.name}: ${killed ? "EXPECTED_TEST_FAILURE" : "NOT_DETECTED"}\n`);
    // The verified target contains only our source copies, never borrowed node_modules/junctions.
    await rm(copy, { recursive: true, force: true });
    if (!killed) throw new Error(`weakening not detected: ${m.name}`);
  }
} finally {
  await writeFile(join(results, "mutations.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
}
await rm(container, { recursive: true, force: true });
