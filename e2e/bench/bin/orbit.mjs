#!/usr/bin/env node
// 측정용 CLI 래퍼 - node bin/orbit.mjs <홈> <orbit 명령…>
// 그 홈의 ORBIT_HOME·빌드·모드를 강제한다. 로그인 링크는 가린다. 표준 입력은 그대로 넘긴다.
import { spawnSync } from "node:child_process";
import { BUILDS, envFor, getHome, maskLinks } from "./lib.mjs";

const [home, ...args] = process.argv.slice(2);
if (!home || args.length === 0) { console.error("사용법: orbit.mjs <홈> <orbit 명령…>"); process.exit(2); }
const h = getHome(home);
if (args[0] === "up") {
  const port = args.indexOf("--port");
  if (args.some((arg, i) => arg.startsWith("--port=") || (arg === "--port" && i !== port)) || (port >= 0 && args[port + 1] !== String(h.port))) {
    console.error("벤치마크 데몬은 홈에 배정된 포트를 사용해야 합니다.");
    process.exit(2);
  }
  if (port < 0) args.push("--port", String(h.port));
}
const env = envFor(home, h);
// BENCH_CWD 가 있으면 그 폴더에서 돈다(repo add . 같은 명령용).
const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", BUILDS[h.build], ...args], { env, cwd: process.env.BENCH_CWD || process.cwd(), encoding: "utf8", timeout: 900000, windowsHide: true, stdio: ["inherit", "pipe", "pipe"], maxBuffer: 1 << 26 });
process.stdout.write(maskLinks(r.stdout));
process.stderr.write(maskLinks(r.stderr));
process.exit(r.status ?? 1);
