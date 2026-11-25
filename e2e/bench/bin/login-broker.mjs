// 로그인 중계 - GET 127.0.0.1:<로그인 중계 포트>/login/<홈>[/<사람>] 이 그 홈의 `orbit open [--as 사람] --json` 을 돌려 브라우저를 일회용 링크로 302 보낸다.
// 링크는 출력·기록하지 않는다(홈·사람·상태만 남김).
import http from "node:http";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { BROKER_PORT, BUILDS, ROOT, envFor, getHome, loopback, readReg } from "./lib.mjs";

mkdirSync(`${ROOT}/logs`, { recursive: true });
const LOG = `${ROOT}/logs/login-broker.log`;
const PERSON = /^[A-Za-z0-9_\-가-힣]{1,40}$/;
const log = (o) => appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...o }) + "\n");

http.createServer((req, res) => {
  const m = /^\/login\/([a-z0-9-]+)(?:\/([^/?#]+))?\/?$/.exec(req.url ?? "");
  const reg = readReg();
  if (req.method !== "GET" || !m || !Object.hasOwn(reg, m[1])) { res.writeHead(404).end("no"); return; }
  const home = m[1];
  let h, person;
  try { h = getHome(home); person = m[2] ? decodeURIComponent(m[2]) : null; }
  catch { res.writeHead(400).end("invalid benchmark home or person"); return; }
  if (person !== null && !PERSON.test(person)) { log({ home, person: "(rejected)", status: 400 }); res.writeHead(400).end("bad person"); return; }
  const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", BUILDS[h.build], "open", ...(person ? ["--as", person] : []), "--json"], { env: envFor(home, h), encoding: "utf8", timeout: 20000, windowsHide: true });
  let link = null;
  try { link = new URL(JSON.parse(r.stdout).login); } catch { link = null; }
  if (r.status !== 0 || !link || link.origin !== loopback(h.port) || link.pathname !== "/login" || !link.searchParams.get("t") || link.username || link.password) {
    log({ home, person, status: 502, exit: r.status });
    res.writeHead(502, { "content-type": "text/plain; charset=utf-8" }).end("login link unavailable (daemon down or unknown person)");
    return;
  }
  log({ home, person, status: 302 });
  res.writeHead(302, { location: link.href, "cache-control": "no-store", "referrer-policy": "no-referrer" }).end();
}).listen(BROKER_PORT, "127.0.0.1", () => console.log(`LOGIN_BROKER_READY 127.0.0.1:${BROKER_PORT}`));
