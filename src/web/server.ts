// 로컬 웹 서버 — 127.0.0.1 에만 뜬다. 막는 것:
//  · 루프백이 아닌 상대(실제 소켓 주소) · 허용하지 않은 Host(DNS rebinding) · 세션 없는 API(401)
//  · 변경 요청의 CSRF 토큰 불일치·다른 Origin·교차 사이트 요청(403) · JSON 이 아닌 변경 요청 본문(415)
//  · 외부 자원(CSP default-src 'self') · 화면 끼워 넣기(frame-ancestors 'none')
//  · 문자열을 HTML·스크립트로 넣는 화면 코드(Trusted Types 'none' — innerHTML·document.write 대입이 브라우저에서 막힌다. eval·Function 은 'unsafe-eval' 없음으로 막힌다)
// 정적 화면(web/)은 데이터가 없어 세션 없이 내주고, 데이터는 전부 /api 로 세션을 거쳐 읽는다.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { ACTIVITY_TOPIC } from "../core/activity-types.ts";
import type { App } from "../core/app.ts";
import { CSRF_HEADER, LOGIN_PATH, LOGIN_TOKEN_PARAM, SESSION_COOKIE_PREFIX, maskOrbitAuth, registerSessionSecrets } from "../core/auth-secrets.ts";
import { drain, runForApp, shuttingDown } from "../core/drain.ts";
import { HTTP_OF, OrbitError } from "../core/errors.ts";
import { getPerson, myRolesOf } from "../org/projects.ts";
import { type Session, Sessions, consumeLoginToken, sameSecret } from "./auth.ts";
import { type Method, match } from "./router.ts";

/** 옛 탭의 바꾸는 요청이 CSRF 로 막혔을 때의 글(ORB-245). 비밀 값·용어 없이 다음 할 일만. */
export const SESSION_CHANGED_TEXT = "다른 탭에서 로그인이 바뀌었어요 - 새로 고침해 주세요";

export const WEB_DIR = resolve(fileURLToPath(new URL("../../web/", import.meta.url)));

function safeDiagnostic(app: App, text: string): string {
  try { return maskOrbitAuth(app, text); }
  catch { return "진단에 비밀이 있는지 확인하지 못했어요"; }
}

const MIME: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'; require-trusted-types-for 'script'; trusted-types 'none'";
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const MAX_BODY = 1024 * 1024;

export type WebServer = { server: Server; port: number; url: string; sessions: Sessions; close: (testWaitMs?: number) => Promise<void> };

function secHeaders(res: ServerResponse): void {
  res.setHeader("Content-Security-Policy", CSP);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function cookieOf(req: IncomingMessage, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i === -1) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        // 응답(400)이 나갈 수 있게 소켓은 끊지 않고, 나머지는 모으지 않고 흘려 읽는다.
        chunks.length = 0;
        fail(new OrbitError("BAD_INPUT", "요청 본문이 너무 커요(1MB)"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => ok(Buffer.concat(chunks).toString("utf8")));
    req.on("error", fail);
  });
}

/**
 * 정적 파일의 뿌리 — 기본은 꾸러미의 web/ 하나다. startWeb 의 webDir 은 시험이 진짜 web/ 에 파일을 쓰지 않고 임시 폴더로
 * 캐시·ETag 를 재려고 둔 자리다(CLI·설정·환경변수로는 바꿀 수 없다). 경로 확인은 어느 뿌리든 같다. 실제 경로는 처음 쓸 때 한 번 푼다.
 */
type StaticRoot = { dir: string; assets: string; real: () => string };
function staticRoot(dir: string): StaticRoot {
  let real: string | null = null;
  return { dir, assets: join(dir, "assets") + sep, real: () => (real ??= realpathSync(dir)) };
}

function serveStatic(root: StaticRoot, req: IncomingMessage, res: ServerResponse, path: string): void {
  const rel = path === "/" ? "index.html" : path.slice(1);
  const file = normalize(join(root.dir, rel));
  // SPA 길(/projects/…)은 index.html 로. 정적 폴더 밖·숨김 파일은 거절.
  if (!file.startsWith(root.dir + sep) || rel.split("/").some((s) => s.startsWith("."))) {
    res.writeHead(404).end();
    return;
  }
  const target = existsSync(file) && statSync(file).isFile() ? file : extname(rel) === "" ? join(root.dir, "index.html") : null;
  if (target === null) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("없음");
    return;
  }
  // 링크·junction 을 따라 web/ 밖으로 나가는 파일은 내주지 않는다(실제 경로로 다시 본다).
  let real: string;
  try {
    real = realpathSync(target);
  } catch {
    res.writeHead(404).end();
    return;
  }
  if (!real.startsWith(root.real() + sep)) {
    res.writeHead(404).end();
    return;
  }
  const ext = extname(target);
  const st = statSync(real);
  const cache = cacheOf(root, target, ext);
  const head: Record<string, string | number> = { "Content-Type": MIME[ext] ?? "application/octet-stream", "Cache-Control": cache };
  // 계산해 둔 ETag·압축본을 찾는 열쇠(실제 경로+크기+수정 시각) - 이름에 내용 해시가 든 파일에만 쓴다. 경로 확인은 위에서 매번 한다.
  // 그 밖(index.html·icon.svg 등)은 이름이 같은 채 내용이 바뀔 수 있고 npm pack 은 수정 시각까지 같게 만든다 - 작은 파일이라 매번 내용으로 계산한다.
  const key = cache === IMMUTABLE ? `${real}\n${st.size}\n${st.mtimeMs}` : null;
  let raw: Buffer | null = null;
  const bytes = (): Buffer => (raw ??= readFileSync(real));
  // index.html 등 html 은 늘 새로(no-store) — 검증값도 주지 않는다. 그 밖은 ETag 로 바뀌지 않았으면 본문 없이 304(ORB-369).
  if (ext !== ".html") head.ETag = etagOf(key, bytes);
  if (COMPRESSIBLE.has(ext)) head.Vary = "Accept-Encoding";
  if (head.ETag !== undefined && etagMatches(req.headers["if-none-match"], String(head.ETag))) {
    res.writeHead(304, head).end();
    return;
  }
  let body: Buffer = bytes();
  if (COMPRESSIBLE.has(ext) && body.length > GZIP_MIN && acceptsGzip(req.headers["accept-encoding"])) {
    body = gzipOf(key, body);
    head["Content-Encoding"] = "gzip";
  }
  head["Content-Length"] = body.length;
  res.writeHead(200, head);
  res.end(body);
}

// ── 정적 파일 캐시·압축(ORB-369) — 새로 고칠 때마다 1.75MB 를 통째로 다시 받던 것 ──
/** vite 가 이름에 내용 해시를 넣은 파일(web/assets/name-<8자>.js 등) — 내용이 바뀌면 이름도 바뀐다. */
const HASHED = /-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/;
const IMMUTABLE = "public, max-age=31536000, immutable";
const cacheOf = (root: StaticRoot, target: string, ext: string): string =>
  ext === ".html" ? "no-store" : target.startsWith(root.assets) && HASHED.test(target.slice(root.assets.length)) ? IMMUTABLE : "no-cache";

/**
 * ETag 는 내용 해시로 — npm pack 은 모든 파일의 수정 시각을 같은 고정값으로 넣어서, 크기+시각만으로는 같은 크기로 바뀐
 * theme-init.js 같은 파일이 옛 판으로 304 를 받는다. 이름에 내용 해시가 든 파일만 한 번 계산해 둔다(개수 상한을 넘으면 비운다).
 */
const ETAG_MAX = 4096;
const etags = new Map<string, string>();
function etagOf(key: string | null, bytes: () => Buffer): string {
  const make = (): string => `W/"${createHash("sha256").update(bytes()).digest("base64url").slice(0, 22)}"`;
  if (key === null) return make();
  let e = etags.get(key);
  if (e === undefined) {
    if (etags.size >= ETAG_MAX) etags.clear();
    e = make();
    etags.set(key, e);
  }
  return e;
}

function etagMatches(header: string | undefined, etag: string): boolean {
  if (header === undefined) return false;
  const bare = etag.replace(/^W\//, "");
  return header.split(",").some((t) => { const v = t.trim(); return v === "*" || v.replace(/^W\//, "") === bare; });
}

/** 글자 종류만 누른다(woff2·png 는 이미 눌려 있다). */
const COMPRESSIBLE = new Set([".js", ".css", ".svg", ".json", ".html"]);
const GZIP_MIN = 1024;
/** q=0 으로 거절한 gzip 은 누르지 않는다. */
export function acceptsGzip(header: string | undefined): boolean {
  // gzip 을 이름으로 적은 항목이 * 보다 앞선다(적힌 순서와 무관 - RV1-9). 둘 다 없으면 누르지 않는다.
  let star: boolean | undefined;
  for (const part of (header ?? "").split(",")) {
    const [name = "", ...params] = part.toLowerCase().split(";").map((p) => p.trim());
    if (name !== "gzip" && name !== "*") continue;
    const q = params.find((p) => p.startsWith("q="));
    const ok = q === undefined || Number(q.slice(2)) > 0;
    if (name === "gzip") return ok;
    star ??= ok;
  }
  return star ?? false;
}

/** 눌린 결과는 이름에 내용 해시가 든 파일만 한 번 만들어 둔다 — 총량 상한을 넘으면 오래된 것부터 버린다. 경로 확인은 매번 위에서 다시 한다. */
const GZIP_CACHE_MAX = 16 * 1024 * 1024;
const gzCache = new Map<string, Buffer>();
let gzBytes = 0;
function gzipOf(key: string | null, raw: Buffer): Buffer {
  if (key === null) return gzipSync(raw);
  const hit = gzCache.get(key);
  if (hit !== undefined) return hit;
  const z = gzipSync(raw);
  if (z.length > GZIP_CACHE_MAX) return z;
  for (const [k, v] of gzCache) {
    if (gzBytes + z.length <= GZIP_CACHE_MAX) break;
    gzCache.delete(k);
    gzBytes -= v.length;
  }
  gzCache.set(key, z);
  gzBytes += z.length;
  return z;
}

/** 화면 빌드(web/index.html)가 없을 때의 쓴 링크 안내 — 해요체 평문 한 줄(인라인 스타일·스크립트 없음, CSP 그대로). */
export const USED_LINK_FALLBACK =
  "<!doctype html><meta charset=utf-8><meta name=color-scheme content=\"light dark\"><title>Orbit</title><p>이 링크는 이미 썼거나 맞지 않아요. 터미널에서 <code>npx orbit open</code> 으로 새 링크를 받아 주세요.</p>";

/**
 * 쓴(틀린·지난) 로그인 링크 — 401 그대로, 본문은 앱 화면(index.html)이라 같은 CSS·다크·해요체로 안내한다(ORB-258).
 * 화면(main.tsx)이 /login 경로를 보고 '이미 쓴 링크' 안내를 그리고 주소의 링크 값을 지운다. 쿠키는 주지 않는다. 링크 값은 본문·로그 어디에도 넣지 않는다.
 */
function sendUsedLink(root: StaticRoot, res: ServerResponse): void {
  let body: Buffer;
  try {
    const real = realpathSync(join(root.dir, "index.html"));
    if (!real.startsWith(root.real() + sep)) throw new Error("web 밖");
    body = readFileSync(real);
  } catch {
    body = Buffer.from(USED_LINK_FALLBACK, "utf8");
  }
  res.writeHead(401, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Length": body.length }).end(body);
}

/** webDir 은 시험용 정적 뿌리다(위 StaticRoot) - orbit up 은 주지 않는다. */
export function startWeb(app: App, o: { port?: number; host?: string; webDir?: string } = {}): Promise<WebServer> {
  const host = o.host ?? "127.0.0.1";
  const root = staticRoot(o.webDir === undefined ? WEB_DIR : resolve(o.webDir));
  if (!LOOPBACK.has(host)) return Promise.reject(new Error("웹은 루프백 주소에만 띄워요"));
  const sessions = new Sessions(() => app.now().getTime());
  const pending = new Map<Promise<void>, string>();
  const streams = new Set<() => void>();
  let closing = false;
  let closed: Promise<void> | undefined;
  let port = 0;
  const cookieName = (): string => `${SESSION_COOKIE_PREFIX}${port}`;
  const allowedHosts = (): Set<string> => new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]);

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    secHeaders(res);
    const remote = req.socket.remoteAddress ?? "";
    if (!LOOPBACK.has(remote)) {
      res.writeHead(403).end();
      return;
    }
    const hostHeader = (req.headers.host ?? "").toLowerCase();
    if (!allowedHosts().has(hostHeader)) {
      res.writeHead(421, { "Content-Type": "text/plain; charset=utf-8" }).end("허용하지 않은 Host");
      return;
    }
    const url = new URL(req.url ?? "/", `http://${hostHeader}`);
    const method = (req.method ?? "GET").toUpperCase();

    if (url.pathname === LOGIN_PATH && method === "GET") {
      const personId = consumeLoginToken(app, url.searchParams.get(LOGIN_TOKEN_PARAM) ?? "");
      if (personId === null) {
        sendUsedLink(root, res);
        return;
      }
      const s = sessions.create(personId);
      res.writeHead(303, { "Set-Cookie": `${cookieName()}=${s.sid}; HttpOnly; SameSite=Strict; Path=/`, Location: "/" }).end();
      return;
    }

    // 데몬 살아 있음 확인(orbit open·down 이 쓴다). 데이터는 없다.
    if (url.pathname === "/healthz" && method === "GET") return sendJson(res, 200, { ok: true, bootId: app.bootId });

    if (!url.pathname.startsWith("/api/")) {
      if (method !== "GET" && method !== "HEAD") {
        res.writeHead(405).end();
        return;
      }
      serveStatic(root, req, res, url.pathname);
      return;
    }

    const session = sessions.get(cookieOf(req, cookieName()));
    if (session === null) {
      sendJson(res, 401, { error: { code: "UNAUTHENTICATED", message: "로그인이 필요해요 - 터미널에서 npx orbit open 으로 새 링크를 받아 주세요" } });
      return;
    }
    // 이 응답을 누구 기준으로 만들었는지(ORB-276) — 같은 브라우저의 다른 탭이 다시 로그인하면 옛 탭의 읽기가 새 사람으로 나간다.
    // 화면은 이 탭 사람 것이 아니면 띠를 먼저 띄우고 결과(권한 값·403)를 버린다 — 적던 폼이 지워지지 않게. 사람 id 만, 비밀 값 없음.
    res.setHeader("X-Orbit-Person", encodeURIComponent(session.personId));

    if (url.pathname === "/api/events" && method === "GET") {
      const stop = streamEvents(app, req, res, session.personId, () => sessions.isLive(session.sid));
      streams.add(stop);
      res.once("close", () => streams.delete(stop));
      return;
    }

    const mutating = method !== "GET" && method !== "HEAD";
    if (mutating) {
      const origin = req.headers.origin;
      if (origin !== undefined && !allowedHosts().has(origin.replace(/^http:\/\//, "").toLowerCase())) return sendJson(res, 403, { error: { code: "FORBIDDEN", message: "다른 출처의 요청" } });
      const site = req.headers["sec-fetch-site"];
      if (site !== undefined && site !== "same-origin" && site !== "none") return sendJson(res, 403, { error: { code: "FORBIDDEN", message: "교차 사이트 요청" } });
      const csrf = req.headers[CSRF_HEADER];
      // CSRF 불일치는 거의 늘 "같은 브라우저의 다른 탭에서 다시 로그인해 쿠키가 바뀐 옛 탭"이다(ORB-245) — 화면이 알아보게 따로 코드를 주고, 값·용어는 싣지 않는다.
      if (typeof csrf !== "string" || !sameSecret(csrf, session.csrf)) return sendJson(res, 403, { error: { code: "SESSION_CHANGED", message: SESSION_CHANGED_TEXT } });
      if (!(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return sendJson(res, 415, { error: { code: "BAD_INPUT", message: "본문은 JSON 이어야 해요" } });
    }

    const m = match(method, url.pathname);
    if (m === null) return sendJson(res, 404, { error: { code: "NOT_FOUND", message: "없는 주소예요" } });
    if (m === "method") return sendJson(res, 405, { error: { code: "BAD_INPUT", message: "허용하지 않은 메서드" } });
    try {
      let body: Record<string, unknown> = {};
      if (mutating) {
        const raw = await readBody(req);
        if (raw.trim() !== "") {
          const parsed: unknown = JSON.parse(raw);
          if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new OrbitError("BAD_INPUT", "본문은 JSON 객체여야 해요");
          body = parsed as Record<string, unknown>;
        }
      }
      const person = getPerson(app, session.personId);
      // 보기만 하는 사람(viewer)은 아무것도 바꾸지 못한다 — 저장소 승인·에이전트·일감·답 모두.
      if (mutating && person.role === "viewer") throw new OrbitError("FORBIDDEN", "보기만 할 수 있는 계정이에요");
      const assertSessionLive = (): void => {
        const live = sessions.get(session.sid);
        if (!live || live.personId !== session.personId) throw new OrbitError("FORBIDDEN", "웹 세션이 만료됐어요");
      };
      // 응답 소켓이 닫혔으면 받을 쪽이 없다(F5) - 끊긴 요청은 res.destroyed 가 참이 된다. 길이 쓸 때만 본다.
      const clientGone = (): boolean => res.destroyed;
      const out = await m.handler({ app, params: m.params, query: url.searchParams, body, person, session, assertSessionLive, actor: `person:${person.id}`, clientGone });
      sendJson(res, 200, out ?? { ok: true });
    } catch (e) {
      if (e instanceof OrbitError) return sendJson(res, HTTP_OF[e.code], { error: { code: e.code, message: e.message, detail: e.detail } });
      if (e instanceof SyntaxError) return sendJson(res, 400, { error: { code: "BAD_INPUT", message: "JSON 을 읽지 못했어요" } });
      sendJson(res, 500, { error: { code: "INTERNAL", message: "처리 중 오류가 났어요 - 데몬 로그를 보세요" } });
      process.stderr.write(`[orbit web] ${safeDiagnostic(app, `${method} ${url.pathname}: ${(e as Error).stack ?? String(e)}`)}\n`);
    }
  };

  return new Promise((ok, fail) => {
    const server = createServer((req, res) => {
      if (closing || shuttingDown(app)) {
        secHeaders(res);
        res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", Connection: "close" }).end("Orbit 종료 중이에요. 잠시 뒤 다시 시도하세요.");
        return;
      }
      const sent = new Promise<void>((done) => {
        res.once("finish", done);
        res.once("close", done);
      });
      const handled = runForApp(app, () => handler(req, res)).catch((e) => {
        process.stderr.write(`[orbit web] ${safeDiagnostic(app, (e as Error).stack ?? String(e))}\n`);
        if (!res.headersSent) res.writeHead(500).end();
      });
      // 클라이언트가 끊겨도 handler는 끝까지, handler가 끝나도 응답은 전송 끝까지 기다린다.
      const done = Promise.all([handled, sent]).then(() => {});
      let path = "/";
      try { path = new URL(req.url ?? "/", "http://127.0.0.1").pathname; } catch { /* 잘못된 URL 은 handler 가 거절한다 */ }
      pending.set(done, path);
      void done.then(() => pending.delete(done));
    });
    server.on("error", fail);
    server.listen(o.port ?? 0, host, () => {
      server.once("close", registerSessionSecrets(app, () => sessions.secretValues()));
      const addr = server.address();
      port = typeof addr === "object" && addr !== null ? addr.port : 0;
      const url = `http://127.0.0.1:${port}`;
      ok({
        server,
        port,
        url,
        sessions,
        close: (testWaitMs = 5_000) => {
          if (closed !== undefined) return closed;
          const deadline = performance.now() + testWaitMs;
          closing = true;
          for (const stop of streams) stop();
          streams.clear();
          closed = (async () => {
            await drain(pending, "web", testWaitMs, (path) => safeDiagnostic(app, path));
            await new Promise<void>((done) => {
              // 요청 콜백 전의 헤더 미완성 연결도 같은 종료 상한에 묶는다.
              const timer = setTimeout(() => server.closeAllConnections(), Math.max(0, deadline - performance.now()));
              server.close(() => { clearTimeout(timer); done(); });
              if (pending.size > 0) server.closeAllConnections();
            });
          })();
          return closed;
        },
      });
    });
  });
}

/** SSE — events 표를 seq 순서로 흘린다. Last-Event-ID 가 있으면 그 다음부터(놓친 것 다시). 1초마다 다른 프로세스의 기록도 읽는다. */
function streamEvents(app: App, req: IncomingMessage, res: ServerResponse, personId: string, sessionLive: () => boolean): () => void {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store", Connection: "keep-alive" });
  res.write("retry: 3000\n\n");
  const last = Number(req.headers["last-event-id"] ?? NaN);
  let seq = Number.isInteger(last) && last >= 0 ? last : app.bus.lastSeq();
  // 지금 위치를 먼저 알린다 — 데이터 없는 id 줄도 브라우저의 마지막 id 가 된다(HTML SSE 처리 규칙). 아무 변경도 받기 전에 끊겨도
  // 다시 붙을 때 Last-Event-ID 로 이 위치부터 놓친 변경을 받는다(#65, UAT24 실측: 없으면 "지금"부터 흘려 끊긴 동안의 변경을 놓쳤다).
  res.write(`id: ${seq}\n\n`);
  let off = (): void => {};
  let poll: NodeJS.Timeout | undefined;
  let ping: NodeJS.Timeout | undefined;
  let stopped = false;
  const stop = (): void => {
    stopped = true;
    off();
    clearInterval(poll);
    clearInterval(ping);
    res.end();
  };
  // DB 가 닫힌 뒤(데몬 종료 중)에 도는 폴링이 프로세스를 죽이지 않게 — 읽지 못하면 이 흐름만 끝낸다(브라우저는 retry 로 다시 붙는다).
  const flush = (): void => {
    if (stopped) return;
    try {
      // Existing topics keep their current scope. Check the activity scope anew on delivery and replay.
      let scope: { owner: boolean; roles: Record<string, string> } | undefined;
      for (const e of app.bus.since(seq, 200)) {
        seq = e.seq;
        if (e.topic === ACTIVITY_TOPIC) {
          if (scope === undefined) {
            if (!sessionLive()) { stop(); return; }
            const owner = getPerson(app, personId).role === "owner";
            scope = { owner, roles: owner ? {} : myRolesOf(app, personId) };
          }
          if (!scope.owner && (e.projectId === undefined || !Object.hasOwn(scope.roles, e.projectId))) continue;
        }
        res.write(`id: ${e.seq}\nevent: change\ndata: ${JSON.stringify({ topic: e.topic, id: e.id ?? null, projectId: e.projectId ?? null })}\n\n`);
      }
    } catch {
      stop();
    }
  };
  flush();
  if (stopped) return stop;
  off = app.bus.on(() => setImmediate(flush));
  poll = setInterval(flush, 1000);
  ping = setInterval(() => res.write(": ping\n\n"), 20_000);
  req.on("close", stop);
  return stop;
}

export type { Method, Session };
