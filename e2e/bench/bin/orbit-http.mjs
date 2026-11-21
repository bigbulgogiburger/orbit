// 측정용 웹 API 클라이언트 — 로그인 중계로 그 홈의 사람으로 로그인하고 쿠키·CSRF는 메모리에 둔다.
// 링크·쿠키·CSRF 는 출력·파일에 남기지 않는다.
//   import { login } from "./orbit-http.mjs";
//   const s = await login("t3-a");              // owner
//   const m = await login("t3-a", "민지");       // 그 사람으로(사람이 먼저 있어야 한다)
//   await s.get("/api/projects"); await s.post("/api/work", {...}); await s.req("PATCH", "/api/work/x", {...})
//   실패(HTTP 4xx·5xx)는 Error(코드·메시지) — s.try(...) 는 던지지 않고 {status, body} 를 돌려준다.
import { loopback, brokerLogin, getHome } from "./lib.mjs";
import { maskText, redact } from "./redact.mjs";

export async function login(home, person = null) {
  const port = getHome(home).port;
  const base = loopback(port);
  const b = await fetch(brokerLogin(home, person), { redirect: "manual" });
  const link = b.headers.get("location");
  if (b.status !== 302 || !link) throw new Error(`로그인 중계 실패(${b.status}) - 데몬이 떠 있나요?`);
  const target = new URL(link, base);
  if (target.origin !== base || target.pathname !== "/login") throw new Error("등록된 측정 데몬의 로그인 링크가 아닙니다.");
  const r = await fetch(target, { redirect: "manual" }).catch(() => { throw new Error("측정 데몬에 로그인하지 못했습니다."); });
  const sc = r.headers.get("set-cookie");
  if (!sc) throw new Error(`로그인 실패(${r.status})`);
  const cookie = sc.split(";")[0];
  const sess = await fetch(`${base}/api/session`, { headers: { cookie } });
  if (!sess.ok) throw new Error(`세션 실패(${sess.status})`);
  const sj = await sess.json();
  const csrf = sj.csrf;
  const me = sj.person;
  async function raw(method, path, body) {
    if (typeof path !== "string" || !path.startsWith("/api/")) throw new Error("API 경로는 /api/로 시작해야 합니다.");
    const headers = { cookie, connection: "close" };
    const init = { method, headers, redirect: "error" };
    if (method !== "GET") {
      headers["content-type"] = "application/json";
      headers["x-orbit-csrf"] = csrf;
      headers.origin = base;
      init.body = JSON.stringify(body ?? {});
    }
    let res;
    try { res = await fetch(base + path, init); }
    catch (e) {
      // 연결이 끊긴 GET 은 한 번 더(읽기라 두 번 해도 같다). 변경 요청은 다시 보내지 않는다.
      if (method !== "GET") throw new Error(maskText(`${method} ${path} 연결 실패: ${e.cause?.code ?? e.message}`));
      await new Promise((r) => setTimeout(r, 300));
      res = await fetch(base + path, init);
    }
    const t = await res.text();
    let j = t;
    try { j = JSON.parse(t); } catch { /* 글 그대로 */ }
    return { status: res.status, body: redact(j) };
  }
  async function req(method, path, body) {
    const r = await raw(method, path, body);
    if (r.status >= 400) {
      const e = r.body?.error ?? {};
      const err = new Error(`${method} ${path} → ${r.status} ${e.code ?? ""}: ${e.message ?? JSON.stringify(r.body).slice(0, 300)}`);
      err.status = r.status; err.code = e.code; err.body = r.body;
      throw err;
    }
    return r.body;
  }
  return { home, port, base, me, req, try: raw, get: (p) => req("GET", p), post: (p, b) => req("POST", p, b), put: (p, b) => req("PUT", p, b), patch: (p, b) => req("PATCH", p, b), del: (p) => req("DELETE", p) };
}
