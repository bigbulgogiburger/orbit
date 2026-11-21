import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { ROOT, config } from "./lib.mjs";

const [name, commit, tgz] = process.argv.slice(2);
const record = `${ROOT}/runtime/builds.json`;
const builds = existsSync(record) ? JSON.parse(readFileSync(record, "utf8")) : {};
const bytes = readFileSync(tgz);
const { version } = JSON.parse(readFileSync(`${dirname(tgz)}/package/package.json`, "utf8"));
builds[name] = {
  commit,
  tgz: relative(config.buildDir, tgz).replaceAll("\\", "/"),
  sha256: createHash("sha256").update(bytes).digest("hex"),
  bytes: bytes.length,
  version,
  how: name === "snap" ? "preview with a separately built web/" : "clean checkout, npm pack",
};
mkdirSync(dirname(record), { recursive: true });
const pending = `${record}.${process.pid}.tmp`;
writeFileSync(pending, JSON.stringify(builds, null, 2) + "\n");
renameSync(pending, record);
console.log(JSON.stringify(builds[name]));
