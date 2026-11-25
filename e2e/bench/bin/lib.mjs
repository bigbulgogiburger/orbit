// 측정 환경 공통 - 홈 등록부(이름 → 포트·빌드·모드). 사용자 홈과 포트는 쓰지 않는다.
import { fileURLToPath } from "node:url";
import { loadConfig, workPath } from "./config.mjs";
import { assertHomeBuild } from "./round-build.mjs";
export { maskText as maskLinks } from "./redact.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

export const config = loadConfig();
export const ROOT = config.workDir.replaceAll("\\", "/");
export const BIN = fileURLToPath(new URL(".", import.meta.url)).replaceAll("\\", "/").replace(/\/$/, "");
export const BENCH_DIR = fileURLToPath(new URL("..", import.meta.url)).replaceAll("\\", "/").replace(/\/$/, "");
export const { ports } = config;
export const REG = `${ROOT}/runtime/homes.json`;
export const BROKER_PORT = ports.broker;
export const DRIVER_PORT = ports.driver;
const FIRST_PORT = ports.daemonStart;
const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;
export const safeName = (name) => typeof name === "string" && NAME.test(name);
export const workFile = (path) => workPath(config.workDir, path).replaceAll("\\", "/");

/** 빌드 이름 → orbit.mjs 경로. base·after 는 고정한 tgz 를 푼 것, src 는 작업 사본(개발 실행). */
export const BUILDS = {
  base: `${config.buildDir}/base/package/bin/orbit.mjs`,
  after: `${config.buildDir}/after/package/bin/orbit.mjs`,
  snap: `${config.buildDir}/snap/package/bin/orbit.mjs`, // 커밋 전 스냅숏 미리보기(기록용 측정에는 안 씀, 2026-11-20 23:55)
};

export function readReg() {
  if (!existsSync(REG)) return {};
  return JSON.parse(readFileSync(REG, "utf8"));
}
function writeReg(r) {
  mkdirSync(`${ROOT}/runtime`, { recursive: true });
  writeFileSync(REG, JSON.stringify(r, null, 1));
}
export function homeDir(home) {
  if (!safeName(home)) throw new Error("홈 이름은 소문자·숫자·-를 쓰세요.");
  return workFile(`${ROOT}/homes/${home}`);
}

/** 홈을 등록한다. 기존 홈에 빌드를 명시하면 등록된 빌드와 일치해야 한다. */
export function ensureHome(home, opts = {}) {
  homeDir(home);
  const r = readReg();
  if (r[home]) return opts.build === undefined ? r[home] : assertHomeBuild(home, r[home], opts.build);
  const build = opts.build ?? "base";
  if (!Object.hasOwn(BUILDS, build)) throw new Error("모르는 빌드입니다. base, after, snap 중 하나를 고르세요.");
  const used = new Set(Object.values(r).map((h) => h.port));
  let port = FIRST_PORT;
  while (used.has(port)) port++;
  if (port > ports.daemonEnd) throw new Error("벤치마크 데몬 포트가 부족합니다(ports.daemonEnd).");
  r[home] = { port, build, dev: opts.dev === true };
  writeReg(r);
  return r[home];
}
export function getHome(home) {
  homeDir(home);
  const h = readReg()[home];
  if (!h) throw new Error(`등록 안 된 홈: ${home} - 먼저 daemon.mjs ${home} init --build base|after [--dev]`);
  if (!Object.hasOwn(BUILDS, h.build) || !Number.isInteger(h.port) || h.port < FIRST_PORT || h.port > ports.daemonEnd) {
    throw new Error("runtime/homes.json의 빌드나 데몬 포트가 현재 설정 범위를 벗어납니다.");
  }
  return h;
}
export function setHome(home, patch) {
  const r = readReg();
  if (!r[home]) throw new Error("등록 안 된 홈: " + home);
  r[home] = { ...r[home], ...patch };
  writeReg(r);
  return r[home];
}
export function dropHome(home) {
  const r = readReg();
  delete r[home];
  writeReg(r);
}

/** 그 홈의 orbit 을 돌릴 환경 - ORBIT_HOME 을 늘 강제한다. */
export function envFor(home, h) {
  const env = { ...process.env, ORBIT_HOME: homeDir(home), ORBIT_TICK_SEC: "30" };
  delete env.ORBIT_DEV;
  if (h.dev) env.ORBIT_DEV = "1";
  // 측정 CA 묶음(mock-jenkins.mjs tls 가 만듦) - 모의 Jenkins(127.0.0.1 (HTTPS)) 를 인증서 검증을 켠 채 믿게 한다. 원래 추가 CA 도 묶음 안에 있다.
  if (existsSync(`${ROOT}/tls/bundle.pem`)) env.NODE_EXTRA_CA_CERTS = `${ROOT}/tls/bundle.pem`;
  return env;
}
export const loopback = (port, protocol = "http") => `${protocol}://127.0.0.1:${port}`;
export const brokerLogin = (home, person) => `${loopback(BROKER_PORT)}/login/${home}${person ? "/" + encodeURIComponent(person) : ""}`;
