#!/usr/bin/env node
// 얇은 실행 파일(런타임 의존성 0).
//  · 개발 사본(src 있음): src/cli/run.ts 를 타입 지우기로 돌린다(tsx 없이) - 낡은 dist 가 있어도 늘 지금 소스.
//  · 배포본(npm pack·npx, src 없음): 빌드한 dist/cli/run.js - Node 는 node_modules 안의 .ts 를 타입 지우기로 돌리지 않는다.
// node:sqlite 의 ExperimentalWarning 은 숨긴다(Node 22).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { constants } from "node:os";
import { fileURLToPath } from "node:url";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  process.stderr.write(`Orbit 은 Node 22.13 이상이 필요합니다(지금 ${process.versions.node}).\n`);
  process.exit(2);
}

const built = fileURLToPath(new URL("../dist/cli/run.js", import.meta.url));
const source = fileURLToPath(new URL("../src/cli/run.ts", import.meta.url));
const args = existsSync(source) ? ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", source] : ["--disable-warning=ExperimentalWarning", built];
// 껍데기는 자식이 정리를 마칠 때까지 살아 있어야 한다 - 부모가 먼저 끝나면 Windows job(KILL_ON_JOB_CLOSE)이 정리 중인 자식까지 죽인다.
//  · Windows: 콘솔 신호(Ctrl+C·Ctrl+Break)는 같은 콘솔의 자식도 받는다. 넘기지 않는다(process.kill 은 강제 종료라 정리를 끊는다).
//  · POSIX: 껍데기 pid 에만 온 신호(kill <pid>·서비스 관리자)는 자식이 모른다 - 받은 SIGINT·SIGTERM 을 자식에게 넘긴다.
//    터미널 Ctrl+C 처럼 무리 전체에 온 신호는 자식이 두 번 받을 수 있다 - 데몬은 겹친 신호를 하나로 본다(src/cli/daemon.ts signalGate).
const child = spawn(process.execPath, [...args, ...process.argv.slice(2)], { stdio: "inherit" });
const forward = process.platform !== "win32";
for (const signal of ["SIGINT", "SIGTERM", ...(process.platform === "win32" ? ["SIGBREAK"] : [])]) {
  process.on(signal, () => {
    if (forward && child.exitCode === null && child.signalCode === null) child.kill(signal);
  });
}
child.on("error", () => process.exit(2));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 128 + constants.signals[signal] : 2)));
