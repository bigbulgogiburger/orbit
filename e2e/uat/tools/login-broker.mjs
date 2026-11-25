// UAT 로그인 중계 - 127.0.0.1:4899 만.
//  GET /login/<e2e|fresh>[/<사람>]  : 한 번 쓰는 로그인 링크로 302(매번 새 세션 - 첫 로그인 화면 TC 용)
//  GET /stable/<e2e|fresh>[/<사람>] : 중계가 (데몬·사람)마다 세션 하나를 만들어 두고 같은 세션 쿠키를 심은 뒤 홈으로 302.
//      동시에 도는 레인들이 같은 브라우저 쿠키 저장소를 써도 서로의 세션을 갈아엎지 않는다(UAT43 교훈).
//      다른 사람으로 바꾸면 쿠키 이름이 같아 그 브라우저의 다른 탭도 그 사람이 된다 - 사람 바꾸기 TC 는 따로 한 레인에서만.
// 링크·세션 값은 응답 머리(Location·Set-Cookie)에만 있고 로그·출력에는 남기지 않는다.
// 띄우기: ORBIT_SRC=<측정 빌드 worktree> node login-broker.mjs  (Herdr pane 에서 상주)
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";

const SRC = process.env.ORBIT_SRC;
if (!SRC) { console.error("ORBIT_SRC(측정 빌드 worktree) 가 필요하다"); process.exit(2); }
const HOMES = {
  e2e: join(homedir(), ".config", "orbit"),
  fresh: join(homedir(), "development", "orbit-uat", "homes", "fresh"),
};
const NAME_RE = /^[\p{L}\p{N}_.-]{1,40}$/u;
const cache = new Map(); // `${daemon}/${person}` → { port, sid }

function loginLink(home, as) {
  const args = [join(SRC, "bin", "orbit.mjs"), "open", "--print", "--json", ...(as ? ["--as", as] : [])];
  const r = spawnSync(process.execPath, args, { env: { ...process.env, ORBIT_HOME: home }, encoding: "utf8", timeout: 20_000, maxBuffer: 1 << 20 });
  let login = null;
  try { login = JSON.parse(r.stdout).login ?? null; } catch { /* 아래에서 실패로 */ }
  return r.status === 0 && typeof login === "string" && /^http:\/\/127\.0\.0\.1:\d+\//.test(login) ? login : null;
}
async function alive(port, sid) {
  try { const r = await fetch(`http://127.0.0.1:${port}/api/session`, { headers: { cookie: `orbit_sid_${port}=${sid}` } }); return r.status === 200; } catch { return false; }
}
async function stableSession(daemon, as) {
  const key = `${daemon}/${as ?? ""}`;
  const had = cache.get(key);
  if (had && await alive(had.port, had.sid)) return had;
  const login = loginLink(HOMES[daemon], as);
  if (!login) return null;
  const port = Number(new URL(login).port);
  const r = await fetch(login, { redirect: "manual" });
  const m = new RegExp(`orbit_sid_${port}=([^;]+)`).exec(r.headers.get("set-cookie") ?? "");
  if (r.status !== 303 || !m) return null;
  const s = { port, sid: m[1] };
  cache.set(key, s);
  return s;
}

const HOST_OK = new Set(["127.0.0.1:4899", "localhost:4899"]); // DNS rebinding - 다른 이름으로 온 요청에는 세션 쿠키를 심지 않는다

createServer((req, res) => { handle(req, res).catch((e) => { console.log(`${new Date().toISOString()} 오류 ${e?.name ?? "?"}`); if (!res.headersSent) res.writeHead(500).end("error"); }); })
  .listen(4899, "127.0.0.1", () => console.log("로그인 중계 http://127.0.0.1:4899/{login|stable}/<e2e|fresh>[/<사람>]"));

async function handle(req, res) {
  if (!HOST_OK.has(req.headers.host ?? "")) { res.writeHead(421).end("bad host"); return; }
  const m = /^\/(login|stable)\/(e2e|fresh)(?:\/([^/?#]+))?\/?$/.exec(req.url ?? "");
  const stamp = new Date().toISOString();
  if (req.method !== "GET" || !m) { res.writeHead(404).end("not found"); return; }
  const [, mode, daemon] = m;
  let as;
  try { as = m[3] === undefined ? undefined : decodeURIComponent(m[3]); } catch { res.writeHead(400).end("bad name"); return; }
  if (as !== undefined && !NAME_RE.test(as)) { res.writeHead(400).end("bad name"); return; }
  if (mode === "login") {
    const login = loginLink(HOMES[daemon], as);
    if (!login) { console.log(`${stamp} login ${daemon} ${as ?? "-"} 실패`); res.writeHead(502, { "content-type": "text/plain; charset=utf-8" }).end("로그인 링크를 받지 못했다 - 데몬이 떠 있는지 확인"); return; }
    console.log(`${stamp} login ${daemon} ${as ?? "-"} 302`);
    res.writeHead(302, { Location: login, "Cache-Control": "no-store" }).end();
    return;
  }
  const s = await stableSession(daemon, as);
  if (!s) { console.log(`${stamp} stable ${daemon} ${as ?? "-"} 실패`); res.writeHead(502, { "content-type": "text/plain; charset=utf-8" }).end("세션을 만들지 못했다 - 데몬이 떠 있는지 확인"); return; }
  console.log(`${stamp} stable ${daemon} ${as ?? "-"} 302`);
  res.writeHead(302, { "Set-Cookie": `orbit_sid_${s.port}=${s.sid}; HttpOnly; SameSite=Strict; Path=/`, Location: `http://127.0.0.1:${s.port}/`, "Cache-Control": "no-store" }).end();
}
