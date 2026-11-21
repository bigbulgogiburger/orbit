#!/usr/bin/env node
// node bin/freeze.mjs [--check]
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const manifest = join(root, "frozen/SHA256SUMS.json");

// Git may check out the same text with different line endings.
export function sha256(path) {
  const text = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
  return createHash("sha256").update(text).digest("hex");
}

export function snapshot() {
  const paths = ["bin", "frozen", "frozen/journeys"].flatMap((dir) =>
    readdirSync(join(root, dir), { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(md|mjs|sh)$/.test(entry.name))
      .map((entry) => `${dir}/${entry.name}`)
  ).sort();
  paths.push("bench.config.example.json");
  return { files: Object.fromEntries(paths.map((path) => [path, sha256(join(root, path))])) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const current = snapshot();
  if (process.argv.includes("--check")) {
    const previous = JSON.parse(readFileSync(manifest, "utf8")).files;
    const changed = [...new Set([...Object.keys(previous), ...Object.keys(current.files)])]
      .filter((path) => previous[path] !== current.files[path]);
    console.log(changed.length ? "달라진 파일 " + changed.join(", ") : "고정본 일치 " + Object.keys(current.files).length + "개");
    process.exitCode = changed.length ? 1 : 0;
  } else {
    writeFileSync(manifest, JSON.stringify(current, null, 2) + "\n");
  }
}
