// 웹 시험 도우미 - 앱(메모리·디스크 DB)·서버 띄우기·http.request 로 부르기·로그인·SSE 읽기. (*.test.ts 가 아니라서 테스트로 돌지 않는다)
// Host·Origin·Sec-Fetch-Site 를 직접 넣어야 해서 fetch 대신 http.request 를 쓴다(fetch 는 Host 를 못 바꾼다).
// 정리: cleanup() 이 SSE·서버·DB 를 닫은 뒤 러너 도우미의 임시 폴더를 지운다(자기가 만든 폴더만).
import http from "node:http";
import { syncBuiltinESMExports } from "node:module";
import workerThreads from "node:worker_threads";
import { type App } from "../../src/core/app.ts";
import { makeApp } from "../helpers/app.ts";
import type { Vault } from "../../src/vault/index.ts";
import { type Db, openDb } from "../../src/core/db.ts";
import { bootstrap } from "../../src/daemon/daemon.ts";
import { mintLoginToken } from "../../src/web/auth.ts";
import "../../src/web/routes.ts";
import { type WebServer, startWeb } from "../../src/web/server.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

const servers: WebServer[] = [];
const dbs: Db[] = [];
const streams: { close: () => void }[] = [];

export async function cleanup(): Promise<void> {
  for (const s of streams.splice(0)) s.close();
  for (const w of servers.splice(0)) await w.close();
  for (const d of dbs.splice(0)) {
    try {
      d.close();
    } catch {
      /* 이미 닫힘 */
    }
  }
  cleanupAll();
}

export type Clock = { now: () => Date; advance: (ms: number) => void; set: (d: Date) => void };

/** 시험이 움직이는 시계. */
export function clock(start = new Date()): Clock {
  let t = start.getTime();
  return { now: () => new Date(t), advance: (ms) => void (t += ms), set: (d) => void (t = d.getTime()) };
}

/** 메모리 DB 앱(모든 표를 만든 상태). home 을 안 주면 빈 임시 폴더. */
export function memApp(o: { home?: string; now?: () => Date; vault?: Vault } = {}): App {
  const db = openDb(":memory:");
  dbs.push(db);
  const app = makeApp({ home: o.home ?? tmp("orbit-web-home-"), db, now: o.now, vault: o.vault });
  bootstrap(app);
  return app;
}

/** 디스크 DB 앱 - 같은 home 으로 두 번 열면 두 연결(다른 프로세스 흉내)이 같은 DB 를 쓴다. */
export function diskApp(home: string): App {
  const db = openDb(home);
  dbs.push(db);
  const app = makeApp({ home, db });
  bootstrap(app);
  return app;
}

export function trackDb(db: Db): Db {
  dbs.push(db);
  return db;
}

export async function serve(app: App): Promise<WebServer> {
  const w = await startWeb(app, { port: 0 });
  servers.push(w);
  return w;
}

export type Res = { status: number; headers: http.IncomingHttpHeaders; text: string; json: unknown; error?: string };

export type CallOpts = { method?: string; headers?: Record<string, string>; body?: unknown; raw?: string | Buffer; host?: string };

/** 한 번 부른다. 연결이 끊기면 status 0 과 error 를 돌려준다(던지지 않는다 - 시험이 "무엇이 왔는지"를 보게). */
export function call(port: number, path: string, o: CallOpts = {}): Promise<Res> {
  const headers: Record<string, string> = { ...(o.host === undefined ? {} : { host: o.host }), ...(o.headers ?? {}) };
  const payload = o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
  // 브라우저처럼 본문 길이를 적는다(Node 클라이언트는 DELETE 본문에 길이·청크 머리를 안 붙여 서버 파서가 400 을 낸다).
  if (payload !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === "content-length")) headers["content-length"] = String(Buffer.byteLength(payload));
  return new Promise((ok) => {
    const r = http.request({ host: "127.0.0.1", port, path, method: o.method ?? "GET", headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json: unknown = undefined;
        try {
          json = JSON.parse(text);
        } catch {
          /* JSON 이 아닌 응답 */
        }
        ok({ status: res.statusCode ?? 0, headers: res.headers, text, json });
      });
      res.on("error", (e) => ok({ status: 0, headers: {}, text: "", json: undefined, error: String(e) }));
    });
    r.on("error", (e) => ok({ status: 0, headers: {}, text: "", json: undefined, error: String(e) }));
    if (payload !== undefined) r.end(payload);
    else r.end();
  });
}

export type Login = { cookie: string; csrf: string; personId: string; setCookie: string };

/** 한 번 쓰는 토큰을 만들어 /login 으로 세션 쿠키를 받고, /api/session 에서 CSRF 를 읽는다. */
export async function login(app: App, ws: WebServer, personId: string): Promise<Login> {
  const t = mintLoginToken(app, personId);
  const r = await call(ws.port, `/login?t=${t}`);
  if (r.status !== 303) throw new Error(`로그인 실패: ${r.status} ${r.text}`);
  const setCookie = String((r.headers["set-cookie"] ?? [])[0] ?? "");
  const cookie = setCookie.split(";")[0] as string;
  const s = await call(ws.port, "/api/session", { headers: { cookie } });
  const csrf = (s.json as { csrf: string }).csrf;
  return { cookie, csrf, personId, setCookie };
}

/** 로그인한 사람의 API 손잡이 - 변경 요청에는 CSRF·JSON 머리를 붙인다. */
export function client(ws: WebServer, s: Login) {
  const write = (method: string) => (path: string, body: unknown = {}) =>
    call(ws.port, path, { method, headers: { cookie: s.cookie, "x-orbit-csrf": s.csrf, "content-type": "application/json" }, body });
  return {
    get: (path: string) => call(ws.port, path, { headers: { cookie: s.cookie } }),
    post: write("POST"),
    put: write("PUT"),
    patch: write("PATCH"),
    del: write("DELETE"),
  };
}

export type SseEvent = { id: number; event: string; data: Record<string, unknown> };
export type SseStream = { status: number; events: SseEvent[]; raw: () => string; ended: () => boolean; waitFor: (pred: (es: SseEvent[]) => boolean, ms?: number) => Promise<void>; close: () => void };

/** /api/events 를 열어 들어오는 이벤트를 모은다. */
export function sse(port: number, headers: Record<string, string>): Promise<SseStream> {
  return new Promise((ok, fail) => {
    const events: SseEvent[] = [];
    let buf = "";
    let all = "";
    let ended = false;
    const r = http.request({ host: "127.0.0.1", port, path: "/api/events", method: "GET", headers: { accept: "text/event-stream", ...headers }, agent: false }, (res) => {
      res.setEncoding("utf8");
      res.on("data", (c: string) => {
        all += c;
        buf += c;
        let i: number;
        while ((i = buf.indexOf("\n\n")) !== -1) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          let id: number | null = null;
          let event = "message";
          let data: string | null = null;
          for (const line of block.split("\n")) {
            if (line.startsWith("id: ")) id = Number(line.slice(4));
            else if (line.startsWith("event: ")) event = line.slice(7);
            else if (line.startsWith("data: ")) data = line.slice(6);
          }
          if (id !== null && data !== null) events.push({ id, event, data: JSON.parse(data) as Record<string, unknown> });
        }
      });
      res.on("error", () => {});
      res.on("end", () => {
        ended = true;
      });
      const stream: SseStream = {
        status: res.statusCode ?? 0,
        events,
        raw: () => all,
        ended: () => ended,
        waitFor: async (pred, ms = 5000) => {
          const until = Date.now() + ms;
          while (!pred(events)) {
            if (Date.now() > until) throw new Error(`SSE 기다림 시간 초과 - 받은 이벤트: ${JSON.stringify(events.map((e) => e.id))}`);
            await new Promise((d) => setTimeout(d, 50));
          }
        },
        close: () => r.destroy(),
      };
      streams.push(stream);
      ok(stream);
    });
    r.on("error", (e) => {
      if (!r.destroyed) fail(e);
    });
    r.end();
  });
}

/** 모든 웹 응답이 지녀야 하는 보안 머리. */
// 기대하는 CSP - 서버 상수를 가져오지 않고 시험이 따로 적는다(서버가 바뀌면 여기서 걸린다).
// 같은 출처만 · 인라인·eval 없음 · 끼워 넣기 금지 · 화면 코드가 문자열을 HTML·스크립트로 넣지 못하게(Trusted Types 'none').
// Map 이라 constructor·__proto__ 같은 물려받은 이름이 "아는 지시문"으로 보이지 않는다.
const EXPECTED_CSP: ReadonlyMap<string, readonly string[]> = new Map([
  ["default-src", ["'self'"]],
  ["script-src", ["'self'"]],
  ["style-src", ["'self'"]],
  ["img-src", ["'self'", "data:"]],
  ["font-src", ["'self'"]],
  ["connect-src", ["'self'"]],
  ["frame-ancestors", ["'none'"]],
  ["base-uri", ["'none'"]],
  ["form-action", ["'self'"]],
  ["object-src", ["'none'"]],
  ["require-trusted-types-for", ["'script'"]],
  ["trusted-types", ["'none'"]],
]);

/** CSP 를 지시문 하나하나로 나눠 기대값과 정확히 맞춘다 - 낯선 지시문(script-src-elem 등)·덧붙인 값·중복·빠짐·여러 정책(쉼표) 모두 문제다. */
// 규격(CSP3 "parse a serialized policy")대로 ; 로 나누고 ASCII 공백만 구분자로 본다 - 브라우저는 ASCII 아닌 글자가 든 지시문을 버리므로
// (예: 이름과 값 사이 U+00A0) 그런 글자는 어디에 있든 문제다. 탭·줄바꿈도 우리 머리에는 쓰지 않으므로 함께 막는다.
export function cspProblems(csp: string): string[] {
  if (/[^\x20-\x7e]/.test(csp)) return ["보이는 ASCII 밖 글자(비ASCII 공백·제어 문자 등)가 있다"];
  if (csp.includes(",")) return ["정책이 여럿이다(쉼표)"];
  const got = new Map<string, string[]>();
  const problems: string[] = [];
  for (const part of csp.split(";")) {
    const tokens = part.split(/ +/).filter((t) => t !== "");
    const name = tokens[0]?.toLowerCase();
    if (name === undefined) continue;
    if (got.has(name)) problems.push(`${name} 가 두 번 나온다`);
    else got.set(name, tokens.slice(1));
  }
  for (const [name, want] of EXPECTED_CSP) {
    const have = got.get(name);
    if (have === undefined) problems.push(`${name} 가 없다`);
    else if ([...have].sort().join(" ") !== [...want].sort().join(" ")) problems.push(`${name} 값이 다르다: ${have.join(" ")}`);
  }
  for (const name of got.keys()) if (!EXPECTED_CSP.has(name)) problems.push(`모르는 지시문 ${name}`);
  return problems;
}

export function assertSecHeaders(r: Res, what: string): string[] {
  const missing: string[] = [];
  const csp = r.headers["content-security-policy"];
  for (const p of typeof csp === "string" ? cspProblems(csp) : ["CSP 머리가 없거나 여럿이다"]) missing.push(`${what}: CSP ${p}`);
  if (r.headers["x-frame-options"] !== "DENY") missing.push(`${what}: X-Frame-Options`);
  if (r.headers["x-content-type-options"] !== "nosniff") missing.push(`${what}: nosniff`);
  return missing;
}

/**
 * Windows 에서만, 이 뒤에 띄우는 일꾼의 "정지 확인" 답을 확인됨으로 바꾼다. 돌려준 함수로 되돌린다.
 * Windows 는 진행 중이던 git 읽기를 끊으면 트리 종료를 확인하지 못해 일꾼 정지를 모름으로 보고하고 복구하지 않는다(#176).
 * 그 실제 길은 offload-cancel-r1·shutdown-signal 시험이 본다. 이 도우미는 "확인된 정지 뒤의 복구"(같은 계산·제출한 문맥·
 * 일꾼 다시 띄우기)를 보는 시험이 Windows 에서도 그 복구 길을 늘 밟게 할 때만 쓴다. POSIX 는 실제 확인 그대로 둔다.
 * 이미 떠 있는 일꾼에는 닿지 않으므로, 부르기 전에 terminateOffload() 로 일꾼을 비운다.
 */
export function confirmWorkerStopsOnWindows(): () => void {
  if (process.platform !== "win32") return () => {};
  const Original = workerThreads.Worker;
  workerThreads.Worker = new Proxy(Original, {
    construct(Target, args: ConstructorParameters<typeof Original>) {
      const w = new Target(...args);
      const on = w.on.bind(w) as (event: string, listener: (...a: unknown[]) => void) => typeof w;
      const stopped = (r: unknown): boolean => typeof r === "object" && r !== null && (r as { control?: unknown }).control === "stopped";
      w.on = ((event: string, listener: (...a: unknown[]) => void) =>
        on(event, event !== "message" ? listener : (r: unknown) => listener(stopped(r) ? { ...(r as object), confirmed: true } : r))) as typeof w.on;
      return w;
    },
  });
  syncBuiltinESMExports();
  return () => { workerThreads.Worker = Original; syncBuiltinESMExports(); };
}
