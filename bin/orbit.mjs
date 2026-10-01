#!/usr/bin/env node
// 얇은 실행 파일: 타입 지우기만으로 src/cli/run.ts 를 돌린다(런타임 의존성 0, tsx 없이).
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../src/cli/run.ts", import.meta.url));
const r = spawnSync(process.execPath, ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", entry, ...process.argv.slice(2)], {
  stdio: "inherit",
});
process.exit(r.status ?? 2);
