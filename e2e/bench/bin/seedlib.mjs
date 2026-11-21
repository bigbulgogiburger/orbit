// 시드 공통 도구 — CLI 래퍼(orbit.mjs)와 브라우저 드라이버(web.mjs api)를 자식 프로세스로 부른다.
// 로그인 링크·쿠키는 다루지 않는다(로그인은 중계 주소로, API 는 로그인한 브라우저 세션 안에서).
import { BIN, ROOT, brokerLogin, homeDir, workFile } from "./lib.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { normalize } from "node:path";
import { existsSync, mkdirSync, rmSync } from "node:fs";

export { ROOT };
const node = process.execPath;
const SEED_RUN = `${ROOT}/runs/_seed`;

export function daemon(home, ...args) {
  const r = spawnSync(node, [`${BIN}/daemon.mjs`, home, ...args], { encoding: "utf8", timeout: 180000, windowsHide: true });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`.trim();
  if (r.status !== 0) throw new Error(out || "측정 데몬 명령 실패");
  return out;
}
export function orbit(home, args, cwd) {
  const r = spawnSync(node, [`${BIN}/orbit.mjs`, home, ...args], { encoding: "utf8", timeout: 180000, windowsHide: true, env: { ...process.env, ...(cwd ? { BENCH_CWD: cwd } : {}) } });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
}
export function orbitJson(home, args, cwd) {
  const r = orbit(home, [...args, "--json"], cwd);
  const i = r.out.indexOf("{");
  try { return JSON.parse(r.out.slice(i)); } catch { throw new Error(`JSON 아님(${args.join(" ")}): ${r.out.slice(0, 300)}`); }
}
export function web(session, ...args) {
  mkdirSync(SEED_RUN, { recursive: true });
  const r = spawnSync(node, [`${BIN}/web.mjs`, session, ...args], { encoding: "utf8", timeout: 240000, windowsHide: true, env: { ...process.env, BENCH_RUN: process.env.BENCH_RUN || SEED_RUN } });
  if (r.status !== 0) throw new Error(`web ${args[0]} 실패: ${(r.stderr || r.stdout || "").slice(0, 400)}`);
  return (r.stdout ?? "").trim();
}
export function login(session, home, person) {
  web(session, "start", "1280", "800");
  web(session, "goto", brokerLogin(home, person));
}
/** 로그인한 세션 안에서 웹 API 를 부른다. 실패 상태면 던진다(okStatuses 로 허용 상태를 넓힐 수 있다). */
export function api(session, method, path, body, okStatuses = [200, 201]) {
  const out = web(session, "api", method, path, ...(body === undefined ? [] : [JSON.stringify(body)]));
  const j = JSON.parse(out);
  if (!okStatuses.includes(j.status)) throw new Error(`${method} ${path} → ${j.status}: ${JSON.stringify(j.body).slice(0, 400)}`);
  return j.body;
}
export function git(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_DATE: "2026-11-02T00:00:00Z", GIT_COMMITTER_DATE: "2026-11-02T00:00:00Z" } }).trim();
}
/** 시범 저장소를 처음 상태로 다시 만든다(뿌리 커밋은 늘 같다). */
export function freshRepo(home, name = "shop-api") {
  homeDir(home);
  const dir = workFile(`${ROOT}/repos/${home}/${name}`);
  for (const p of [dir, dir + ".git"]) rmSync(workFile(p), { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  mkdirSync(`${ROOT}/repos/${home}`, { recursive: true });
  execFileSync(node, [`${BIN}/make-repo.mjs`, dir, name], { encoding: "utf8" });
  if (!existsSync(dir + "/.git")) throw new Error("저장소를 만들지 못했다: " + dir);
  return normalize(dir);
}
