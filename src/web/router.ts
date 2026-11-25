// API 라우터 - 경로 패턴(":이름" 칸) → 처리 함수. 모듈마다 registerRoutes 로 자기 길을 더한다.
import type { App } from "../core/app.ts";
import type { Person } from "../org/projects.ts";
import type { Session } from "./auth.ts";

export type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
export type Ctx = {
  assertSessionLive?: () => void;
  app: App;
  params: Record<string, string>;
  query: URLSearchParams;
  body: Record<string, unknown>;
  person: Person;
  session: Session;
  actor: string;
  /** 요청한 쪽이 응답 전에 끊겼는지(F5). 긴 읽기가 남은 일을 멈출 때만 본다 - 지금은 배포 대상 목록만 쓴다. */
  clientGone?: () => boolean;
};
export type Handler = (c: Ctx) => unknown | Promise<unknown>;
type Route = { method: Method; parts: string[]; handler: Handler };

const routes: Route[] = [];

export function route(method: Method, pattern: string, handler: Handler): void {
  if (!pattern.startsWith("/api/")) throw new Error(`API 길은 /api/ 로 시작해요: ${pattern}`);
  routes.push({ method, parts: pattern.split("/").filter(Boolean), handler });
}

const SEG = /^[A-Za-z0-9._~:@-]{1,200}$/;

export function match(method: string, path: string): { handler: Handler; params: Record<string, string> } | "method" | null {
  const segs = path.split("/").filter(Boolean);
  let methodMismatch = false;
  for (const r of routes) {
    if (r.parts.length !== segs.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    for (let i = 0; i < r.parts.length; i++) {
      const p = r.parts[i] as string;
      let s: string;
      try {
        s = decodeURIComponent(segs[i] as string);
      } catch {
        ok = false; // 깨진 퍼센트 인코딩은 어떤 길과도 맞지 않는다(404)
        break;
      }
      if (p.startsWith(":")) {
        if (!SEG.test(s)) {
          ok = false;
          break;
        }
        params[p.slice(1)] = s;
      } else if (p !== s) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    if (r.method !== method) {
      methodMismatch = true;
      continue;
    }
    return { handler: r.handler, params };
  }
  return methodMismatch ? "method" : null;
}

export const routeCount = (): number => routes.length;
