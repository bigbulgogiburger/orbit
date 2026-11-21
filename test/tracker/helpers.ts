// 트래커 시험 도우미 — 가짜 gh 를 PATH 앞에 둔 환경·메모리 DB 앱·GitLab 모의 서버·DB 전체 훑기. (*.test.ts 가 아니라서 테스트로 돌지 않는다)
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type App, makeApp } from "../../src/core/app.ts";
import { ensureAudit } from "../../src/core/audit.ts";
import { all, openDb } from "../../src/core/db.ts";
import { createProject } from "../../src/org/projects.ts";
import { ensureRuns } from "../../src/org/runs.ts";
import { ensureOrg } from "../../src/org/schema.ts";
import { ensureTracker } from "../../src/tracker/tracker.ts";
import { tmp } from "../runner/helpers.ts";

const FAKE = fileURLToPath(new URL("./fake-gh.mjs", import.meta.url));

/** PATH 를 dirs(앞) + (keepRest 면) 원래 PATH 로 바꾼 환경. Windows 의 Path·PATH 섞임을 하나로 맞춘다. */
export function withPath(base: NodeJS.ProcessEnv, dirs: string[], keepRest = true): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  let rest = "";
  for (const [k, v] of Object.entries(base)) {
    if (k.toUpperCase() === "PATH") rest = v ?? "";
    else env[k] = v;
  }
  env.PATH = [...dirs, ...(keepRest && rest !== "" ? [rest] : [])].join(delimiter);
  return env;
}

export type GhIssue = { number: number; title: string; body: string; labels: { name: string }[]; updatedAt: string; url: string; state: "OPEN" | "CLOSED" };
export type FakeGh = {
  dir: string;
  env: NodeJS.ProcessEnv;
  setIssues: (repo: string, issues: GhIssue[]) => void;
  setFail: (code: number, stderr: string) => void;
  /** 이 저장소를 부를 때 gh 가 ms 만큼 늦게 답한다(겹치는 틱 재현). */
  setDelay: (repo: string, ms: number) => void;
  /** 'gh api --method GET <경로>' 의 답(ORB-5) — 본문(JSON 값·글) 또는 {fail:{code, stderr}}. undefined 면 그 경로를 지운다(404). */
  setApi: (path: string, body: unknown) => void;
  calls: () => { args: string[]; envKeys: string[] }[];
  comments: () => { number: number; repo: string; bodyFile: string; body: string }[];
};

export function ghIssue(n: number, title: string, o: Partial<GhIssue> = {}): GhIssue {
  return { number: n, title, body: "", labels: [], updatedAt: "2026-10-14T00:00:00Z", url: `https://github.com/o/n/issues/${n}`, state: "OPEN", ...o };
}

const lines = <T>(p: string): T[] => (existsSync(p) ? readFileSync(p, "utf8").split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as T) : []);

/** 가짜 gh 를 둔 폴더와, 그 폴더를 PATH 맨 앞에 둔 환경. extraEnv 는 부모 환경에 더할 값(토큰이 자식에 안 가는지 볼 때). */
export function fakeGh(extraEnv: Record<string, string> = {}): FakeGh {
  const dir = tmp("orbit-fake-gh-");
  let state: { repos: Record<string, GhIssue[]>; fail?: { code: number; stderr: string }; delays?: Record<string, number>; api?: Record<string, unknown> } = { repos: {} };
  const save = (): void => writeFileSync(join(dir, "state.json"), JSON.stringify(state));
  save();
  if (process.platform === "win32") writeFileSync(join(dir, "gh.cmd"), `@"${process.execPath}" "${FAKE}" "${dir}" %*\r\n`);
  else {
    writeFileSync(join(dir, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" "${dir}" "$@"\n`);
    chmodSync(join(dir, "gh"), 0o755);
  }
  return {
    dir,
    env: { ...withPath(process.env, [dir]), ...extraEnv },
    setIssues: (repo, issues) => {
      state = { ...state, repos: { ...state.repos, [repo]: issues } };
      save();
    },
    setFail: (code, stderr) => {
      state = { ...state, fail: { code, stderr } };
      save();
    },
    setDelay: (repo, ms) => {
      state = { ...state, delays: { ...(state.delays ?? {}), [repo]: ms } };
      save();
    },
    setApi: (path, body) => {
      const api = { ...(state.api ?? {}) };
      if (body === undefined) delete api[path];
      else api[path] = body;
      state = { ...state, api };
      save();
    },
    calls: () => lines(join(dir, "calls.jsonl")),
    comments: () => lines(join(dir, "comments.jsonl")),
  };
}

/** 트래커 표까지 만든 메모리 DB 앱. */
export function trackerApp(o: { env?: NodeJS.ProcessEnv; now?: () => Date } = {}): App {
  const app = makeApp({ home: tmp("orbit-tracker-home-"), db: openDb(":memory:"), env: o.env ?? process.env, now: o.now });
  ensureAudit(app);
  ensureOrg(app);
  ensureRuns(app);
  ensureTracker(app);
  app.bus.lastSeq();
  return app;
}

export const project = (app: App, name = "알파"): string => createProject(app, { name }, "test").id;

/** DB 의 모든 표를 글로 훑는다 — 비밀 값이 어디에도 없는지 볼 때. */
export function dumpDb(app: App): string {
  const tables = all<{ name: string }>(app.db, "SELECT name FROM sqlite_master WHERE type = 'table'").map((r) => r.name);
  return tables.map((t) => JSON.stringify(all<Record<string, unknown>>(app.db, `SELECT * FROM "${t}"`))).join("\n");
}

export type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: string };
export type Mock = { base: string; seen: Seen[]; close: () => Promise<void> };

/** GitLab 모의 서버(127.0.0.1, 포트 0). reply 가 null 이면 요청을 받은 뒤 응답 없이 소켓을 닫는다. */
export async function gitlabMock(reply: (req: Seen) => { status: number; body?: unknown; headers?: Record<string, string> } | null): Promise<Mock> {
  const seen: Seen[] = [];
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const s: Seen = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
      seen.push(s);
      const r = reply(s);
      if (r === null) { req.socket.destroy(); return; }
      res.writeHead(r.status, { "content-type": "application/json", ...(r.headers ?? {}) });
      res.end(r.body === undefined ? "" : typeof r.body === "string" ? r.body : JSON.stringify(r.body));
    });
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", () => ok()));
  const port = (srv.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    seen,
    close: () =>
      new Promise<void>((ok) => {
        srv.closeAllConnections();
        srv.close(() => ok());
      }),
  };
}

/** GitLab 이슈 한 줄(모의 저장소용). iid 를 비우면 iid 칸 없이 내보낸다(옛·이상한 응답 흉내). */
export type GlRow = { id: number; iid?: number; title: string; state: "opened" | "closed"; updated_at: string; created_at: string; description?: string };

/**
 * GitLab REST v4 이슈 목록을 문서대로 흉내 내는 모의 서버(6단 #41 — docs.gitlab.com 대조): state 거르기, updated_after·updated_before·created_after 는
 * "on or after / on or before"(같은 시각 포함), order_by(created_at 기본·updated_at)·sort(desc 기본·asc) + 같은 값은 id 순, page·per_page(기본 20·최대 100) 오프셋.
 * onRequest(n, q) 는 n 번째 요청을 처리하기 **전에** 부른다 — 읽는 사이 이슈가 바뀌는 것을 흉내 낸다. notes POST 는 notes 에 남는다.
 * 진짜 GitLab 은 시각을 ms 보다 잘게 저장하고 JSON 에는 ms 까지 잘라 보인다(gitlab.com 실측 2026-10-15: 보인 시각 T 로 updated_after=T&updated_before=T 를
 * 물으면 그 이슈가 안 나오고, updated_before=T+1ms 면 나온다). 그래서 거르기는 "보인 시각 + 0.5ms" 를 실제 시각으로 비교한다.
 */
export async function gitlabFake(rows: GlRow[], o: { onRequest?: (n: number, q: URLSearchParams) => void } = {}): Promise<Mock & { rows: GlRow[]; notes: { path: string; body: string }[] }> {
  const notes: { path: string; body: string }[] = [];
  let n = 0;
  const ms = (s: string | null): number => (s === null ? Number.NaN : Date.parse(s));
  const actual = (s: string): number => Date.parse(s) + 0.5; // 저장된 시각(보인 ms 보다 조금 뒤)
  const m = await gitlabMock((req) => {
    const u = new URL(req.url, "http://x");
    if (req.method === "POST") {
      notes.push({ path: u.pathname, body: req.body });
      return { status: 201, body: { id: notes.length } };
    }
    const q = u.searchParams;
    n++;
    o.onRequest?.(n, q);
    const state = q.get("state");
    const ua = ms(q.get("updated_after"));
    const ub = ms(q.get("updated_before"));
    const ca = ms(q.get("created_after"));
    const key = q.get("order_by") === "updated_at" ? "updated_at" : "created_at";
    const dir = q.get("sort") === "asc" ? 1 : -1;
    const per = Math.min(100, Math.max(1, Number(q.get("per_page") ?? 20)));
    const page = Math.max(1, Number(q.get("page") ?? 1));
    const hit = rows
      .filter((r) => (state === null || state === "all" ? true : r.state === state))
      .filter((r) => (Number.isFinite(ua) ? actual(r.updated_at) >= ua : true))
      .filter((r) => (Number.isFinite(ub) ? actual(r.updated_at) <= ub : true))
      .filter((r) => (Number.isFinite(ca) ? actual(r.created_at) >= ca : true))
      .sort((a, b) => dir * (ms(a[key]) - ms(b[key])) || dir * (a.id - b.id));
    return { status: 200, body: hit.slice((page - 1) * per, page * per) };
  });
  return Object.assign(m, { rows, notes });
}

/** 분 단위 시각(ISO, ms 까지). */
export const minuteAt = (base: string, min: number): string => new Date(Date.parse(base) + min * 60_000).toISOString();

/** 같은 모의 서버로 가지만 규칙상 "이 PC 밖"으로 치는 주소 — IPv4-mapped IPv6(::ffff:127.0.0.1)는 loopback 목록에 넣지 않는다(엄격). */
export const outsideUrl = (loopbackUrl: string): string => loopbackUrl.replace("://127.0.0.1:", "://[::ffff:127.0.0.1]:");
