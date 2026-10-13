// 실행 진입점 — bin/orbit.mjs 가 부른다. 로직은 main.ts 에 있다.
import { main } from "./main.ts";

process.exitCode = await main(process.argv.slice(2), {
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  cwd: process.cwd(),
  env: process.env,
  interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
});
