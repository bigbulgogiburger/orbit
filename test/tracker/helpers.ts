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
  let state: { repos: Record<string, GhIssue[]>; fail?: { code: number; stderr: string }; delays?: Record<string, number> } = { repos: {} };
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

/** GitLab 모의 서버(127.0.0.1, 포트 0). reply 가 상태·본문·머리를 정한다. */
export async function gitlabMock(reply: (req: Seen) => { status: number; body?: unknown; headers?: Record<string, string> }): Promise<Mock> {
  const seen: Seen[] = [];
  const srv = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const s: Seen = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
      seen.push(s);
      const r = reply(s);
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
