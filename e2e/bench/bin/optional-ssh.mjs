import { createRequire } from "node:module";
import { join } from "node:path";
import { workPath } from "./config.mjs";

export function loadWorkSsh(workDir) {
  const require = createRequire(join(workDir, "package.json"));
  const install = "배포 SSH 흉내를 쓰려면 작업 폴더에서 `npm i ssh2` 를 하세요";
  let entry;
  try { entry = require.resolve(join(workDir, "node_modules", "ssh2")); }
  catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    throw new Error(install);
  }
  workPath(workDir, entry);
  try { return require(entry); }
  catch (error) {
    if (error.code !== "MODULE_NOT_FOUND") throw error;
    throw new Error(install);
  }
}
