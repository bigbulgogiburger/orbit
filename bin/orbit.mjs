#!/usr/bin/env node
// 얇은 실행 파일(런타임 의존성 0).
//  · 개발 사본(src 있음): src/cli/run.ts 를 타입 지우기로 돌린다(tsx 없이) — 낡은 dist 가 있어도 늘 지금 소스.
//  · 배포본(npm pack·npx, src 없음): 빌드한 dist/cli/run.js — Node 는 node_modules 안의 .ts 를 타입 지우기로 돌리지 않는다.
// node:sqlite 의 ExperimentalWarning 은 숨긴다(Node 22).
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  process.stderr.write(`Orbit 은 Node 22.13 이상이 필요합니다(지금 ${process.versions.node}).\n`);
  process.exit(2);
}

const built = fileURLToPath(new URL("../dist/cli/run.js", import.meta.url));
const source = fileURLToPath(new URL("../src/cli/run.ts", import.meta.url));
const args = existsSync(source) ? ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", source] : ["--disable-warning=ExperimentalWarning", built];
const r = spawnSync(process.execPath, [...args, ...process.argv.slice(2)], { stdio: "inherit" });
process.exit(r.status ?? 2);
