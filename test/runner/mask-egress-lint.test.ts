import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = fileURLToPath(new URL("../../", import.meta.url));
const allow = [
  // C: Claude run intermediates always leave through publicBrainRun and its event callback.
  { file: "src/brains/claude.ts", line: /^\s*const mask = \(s: string\): string => maskSecrets\(s, secrets\);$/ },
  // C: Claude display version leaves through publicBrainProbe; fingerprinting keeps its own raw path.
  { file: "src/brains/claude.ts", line: /^\s*const version = await versionOfAsync\(cli, childEnv, \(s\) => maskSecrets\(s, secrets\)\);(?: \/\/.*)?$/ },
  // C: Codex run fields/events leave through publicBrainRun; raw sandbox judgment is separate.
  { file: "src/brains/codex.ts", line: /^\s*const mask = \(s: string\): string => maskSecrets\(s, secrets\);$/ },
  // C: Codex display version leaves through publicBrainProbe.
  { file: "src/brains/codex.ts", line: /^\s*const version = await versionOfAsync\(cli, childEnv, \(s\) => maskSecrets\(s, secrets\)\);$/ },
  // C: Hermes run fields/events leave through publicBrainRun, including pre-cut diagnostics.
  { file: "src/brains/hermes.ts", line: /^\s*const mask = \(s: string\): string => maskSecrets\(s, secrets\);$/ },
  // C: Hermes display version leaves through publicBrainProbe.
  { file: "src/brains/hermes.ts", line: /^\s*const version = await versionOfAsync\(cli, childEnv, \(s\) => maskSecrets\(s, secrets\)\);$/ },
  // C: Orbit intermediates leave through publish/outputMasker; tool_result goes back to the same recipient.
  { file: "src/brains/orbit.ts", line: /^\s*const mask = \(s: string\): string => maskSecrets\(s, values\);$/ },
  // B: Scan only token shapes in file bodies; partial environment values must not create new findings.
  { file: "src/heartbeat/routines.ts", line: /^\s*if \(maskSecrets\(body, \[\]\) !== body\) hits\.push\(/ },
  // B: Skill validation rejects whole values/token shapes; output fragments must not broaden rejection.
  // (ORB-132) 꾸러미 검사로 옮김 — 모든 파일 글·경로·머리말 값이 이 한 곳을 지난다.
  { file: "src/skills/package.ts", line: /^\s*if \(maskSecrets\(value, secretValues\(env\)\) !== value\) bad\(message\);$/ },
];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]);
}

test("reject: ORB95 r6 raw masking calls require a documented B or C site", () => {
  const seen = allow.map(() => 0);
  const unknown: string[] = [];
  for (const path of files(join(root, "src"))) {
    const file = relative(root, path).replaceAll("\\", "/");
    // C: Shared whole-value and collector-boundary implementation is explicitly allowed here.
    if (file === "src/runner/secrets.ts") continue;
    const lines = readFileSync(path, "utf8").split(/\r?\n/);
    for (const [index, line] of lines.entries()) for (const _ of line.matchAll(/\bmaskSecrets\s*\(/g)) {
      const allowed = allow.findIndex((site) => site.file === file && site.line.test(line));
      if (allowed < 0) unknown.push(`${file}:${index + 1}: ${line.trim()}`);
      else seen[allowed] = seen[allowed]! + 1;
    }
  }
  assert.deepEqual(unknown, [], "new raw masking exit: use outputMasker or classify the exact B/C site");
  assert.deepEqual(seen, allow.map(() => 1), "an allowed site moved, disappeared, or acquired another raw call");
});
