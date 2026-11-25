#!/usr/bin/env node
// 측정용 전용 홈 데몬 - node bin/daemon.mjs <홈> <init|up|down|status|wipe|info> [--build base|after] [--dev]
//   init [--build …] [--dev]  홈을 등록한다(포트 배정). 이미 있으면 그대로.
//   up                        그 홈의 데몬을 띄운다(등록한 빌드·모드로).
//   wipe                      데몬을 내리고 홈 폴더를 비운다(등록은 남는다).
//   retarget --build …        같은 홈을 다른 빌드로 띄우게 바꾼다(성능 A/B 용 - 데몬을 내린 뒤에만).
// 로그인 링크는 출력하지 않는다 - 로그인은 127.0.0.1:<로그인 중계 포트>/login/<홈>[/<사람>].
import { loopback, BUILDS, ensureHome, envFor, getHome, homeDir, maskLinks, setHome } from "./lib.mjs";
import { assertHomeBuild, freshDaemonPid } from "./round-build.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";

const [home, cmd, ...rest] = process.argv.slice(2);
const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
if (!home || !["init", "up", "down", "status", "wipe", "info", "retarget"].includes(cmd)) {
  console.error("사용법: daemon.mjs <홈> <init|up|down|status|wipe|info|retarget> [--build base|after] [--dev]");
  process.exit(2);
}
const requested = flag("--build");
if (rest.includes("--build") && !Object.hasOwn(BUILDS, requested)) {
  console.error("모르는 빌드입니다. --build 값을 확인하세요.");
  process.exit(2);
}
const invoke = (h, args) => spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", BUILDS[h.build], ...args], {
  env: envFor(home, h), encoding: "utf8", timeout: 90000, windowsHide: true,
});
const run = (h, args) => {
  const r = invoke(h, args);
  process.stdout.write(maskLinks(`${r.stdout ?? ""}${r.stderr ?? ""}`));
  return r.status ?? 1;
};
if (cmd === "init") {
  const h = ensureHome(home, { build: requested, dev: rest.includes("--dev") });
  mkdirSync(homeDir(home), { recursive: true });
  // 첫 사람은 OS 계정 이름으로 만들어진다 - 사진에 계정 이름이 찍히지 않게 데몬을 띄우기 전에 'owner' 를 먼저 만든다.
  if (!existsSync(homeDir(home) + "/orbit.db") && run(h, ["person", "add", "owner"]) !== 0) process.exit(1);
  console.log(`HOME ${home} port ${h.port} build ${h.build} ${h.dev ? "dev" : "normal"}`);
  process.exit(0);
}
const h = getHome(home);
if ((cmd === "up" || cmd === "wipe") && requested !== undefined) assertHomeBuild(home, h, requested);
if (cmd === "info") { console.log(JSON.stringify({ home, ...h, dir: homeDir(home), url: loopback(h.port) })); process.exit(0); }
if (cmd === "retarget") {
  if (requested === undefined) { console.error("모르는 빌드"); process.exit(2); }
  if (run(h, ["down"]) !== 0) process.exit(1);
  console.log(JSON.stringify(setHome(home, { build: requested })));
  process.exit(0);
}
if (cmd === "wipe") {
  if (run(h, ["down"]) !== 0) process.exit(1);
  rmSync(homeDir(home), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  mkdirSync(homeDir(home), { recursive: true });
  if (run(h, ["person", "add", "owner"]) !== 0) process.exit(1);
  console.log(`WIPED ${home}`);
  process.exit(0);
}
mkdirSync(homeDir(home), { recursive: true });
if (cmd === "up") {
  const args = ["up", "--detach", "--quiet", "--port", String(h.port)];
  if (requested !== undefined) {
    const pid = freshDaemonPid(invoke(h, [...args, "--json"]), loopback(h.port));
    if (pid === null) { console.error(`${home} 홈에서 ${requested} 빌드로 새 데몬을 띄우지 못했습니다. 홈 상태와 데몬 로그를 확인하세요.`); process.exit(1); }
    console.log(JSON.stringify({ home, build: h.build, pid }));
    process.exit(0);
  }
  const code = run(h, args);
  console.log(`UP ${home} port ${h.port} build ${h.build} ${h.dev ? "dev(ORBIT_DEV=1)" : "normal"}`);
  process.exit(code);
}
process.exit(run(h, [cmd, ...(cmd === "status" && rest.includes("--json") ? ["--json"] : [])]));
