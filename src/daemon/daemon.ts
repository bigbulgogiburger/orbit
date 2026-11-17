// Orbit 데몬 — 내 PC 에서 한 개만 뜬다. 웹(127.0.0.1)과 등록된 서비스(하트비트 등)를 함께 돌린다.
// 자기 위치를 ORBIT_HOME/daemon.json 에 적고, 같은 폴더의 daemon.stop 파일을 보면 스스로 내려간다(Windows 에서도 우아한 종료).
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import "../approvals/kinds.ts";
import { ensureApprovals, sweepExpired } from "../approvals/approvals.ts";
import "../brains/index.ts";
import { ensureBrains } from "../brains/index.ts";
import { type App, makeApp } from "../core/app.ts";
import { ensureAudit, audit } from "../core/audit.ts";
import { openDb } from "../core/db.ts";
import { beginShutdown, drain, drainBackground, finishShutdown } from "../core/drain.ts";
import { runStartupRecoveries } from "../core/hooks.ts";
import { ensureRuns, reapRuns } from "../org/runs.ts";
import { ensureOrg } from "../org/schema.ts";
import { ensureNotify } from "../notify/notify.ts";
import { syncProjects } from "../org/projects.ts";
import { type WebServer, startWeb } from "../web/server.ts";
import "../web/routes.ts";
import "./index.ts";
import { type Stop, services } from "./services.ts";
import { VERSION } from "../version.ts";

export const DEFAULT_PORT = 4747;
export const DAEMON_FILE = "daemon.json";
export const STOP_FILE = "daemon.stop";
export const SEAT_FILE = "daemon.seat";

export type DaemonInfo = { pid: number; port: number; url: string; bootId: string; startedAt: string; version: string };

/** 모든 모듈의 표를 만든다(데몬·CLI 공통). */
export function bootstrap(app: App): void {
  ensureAudit(app);
  ensureOrg(app);
  ensureRuns(app);
  ensureApprovals(app);
  ensureBrains(app);
  ensureNotify(app);
}

export function openApp(home: string, env: NodeJS.ProcessEnv = process.env): App {
  const app = makeApp({ home, db: openDb(home), env });
  bootstrap(app);
  return app;
}

export function readDaemonFile(home: string): DaemonInfo | null {
  const f = join(home, DAEMON_FILE);
  if (!existsSync(f)) return null;
  try {
    const v = JSON.parse(readFileSync(f, "utf8")) as DaemonInfo;
    return typeof v.pid === "number" && typeof v.port === "number" && typeof v.bootId === "string" ? v : null;
  } catch {
    return null;
  }
}

const BUSY = "이미 다른 Orbit 데몬이 이 설정 폴더를 쓰고 있어요 - orbit status";
const SEAT_TRIES = 15; // × 100ms — 막 죽은 프로세스의 잠금을 OS 가 푸는 동안만 기다린다
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

type Seat = { release: () => void; lost: () => boolean };

/** 자리 파일의 정체(장치+inode, 정확한 bigint). */
const seatId = (file: string): string => {
  const st = statSync(file, { bigint: true });
  return `${st.dev}:${st.ino}`;
};

/**
 * 한 설정 폴더에는 데몬 하나만 — 폴더 안 `daemon.seat` 파일을 SQLite 독점 잠금(BEGIN EXCLUSIVE, 끝내지 않음)으로 쥔다.
 * OS 파일 잠금이라 프로세스가 어떻게 죽든 OS 가 푼다 — pid 판정도, 남이 쓰던 파일을 지울 일도 없다(자리 파일은 지우지 않는다).
 * 잠금은 파일에 걸리므로 어떤 경로(8.3 짧은 이름·대소문자·링크)로 열어도 같은 자리다. 링크·junction 은 처음에 한 번 풀어 실제 경로만
 * 쓰고(잠근 뒤 링크가 바뀌어도 잠근 파일과 지켜보는 파일이 같다), 잠그기 전후의 파일 정체가 같을 때만 자리를 잡은 것으로 본다.
 * 자리 파일은 나만 읽고 쓰게(0600) 둔다 — 다른 OS 사용자가 읽기 잠금만으로 기동을 막지 못하게.
 * 유닉스는 열린 파일도 지울 수 있으니, 자리 파일이 사라지거나 바뀌면 lost() 가 참이 된다.
 */
async function takeSeat(home: string): Promise<Seat> {
  const file = join(home, SEAT_FILE); // home 은 부르는 쪽이 푼 실제 경로
  let db: DatabaseSync | undefined;
  let id = "";
  for (let attempt = 0; db === undefined; attempt++) {
    // 없을 때만 만든다 — 이미 있는 자리 파일을 fs 로 열고 닫으면, 유닉스는 이 프로세스가 그 파일에 쥔 잠금(먼저 뜬 데몬의 것)이
    // 모두 풀린다(POSIX fcntl). 있는 파일은 경로로만 다룬다(chmod·stat 은 파일을 열지 않는다).
    try {
      closeSync(openSync(file, "wx", 0o600));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    if (process.platform !== "win32") chmodSync(file, 0o600); // 예전에 넓은 권한으로 생긴 파일도 좁힌다
    const before = seatId(file);
    const c = new DatabaseSync(file);
    let after: string;
    try {
      c.exec("PRAGMA journal_mode=MEMORY"); // 옆에 -journal 파일을 남기지 않는다
      c.exec("BEGIN EXCLUSIVE");
      after = seatId(file);
    } catch (e) {
      c.close();
      const code = ((e as { errcode?: number }).errcode ?? 0) & 0xff;
      if (code !== SQLITE_BUSY && code !== SQLITE_LOCKED) throw e;
      if (attempt + 1 >= SEAT_TRIES) throw new Error(BUSY);
      await new Promise((r) => setTimeout(r, 100));
      continue;
    }
    if (after !== before) {
      // 여는 사이 자리 파일이 바뀌었다 — 잠근 것이 지켜볼 파일인지 모르니 놓고 다시 잡는다.
      c.close();
      if (attempt + 1 >= SEAT_TRIES) throw new Error("설정 폴더의 자리 파일(daemon.seat)이 계속 바뀌어 자리를 잡지 못했어요");
      continue;
    }
    db = c;
    id = after;
  }
  const held: DatabaseSync = db;
  const lost = (): boolean => {
    try {
      return seatId(file) !== id;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "ENOENT"; // 잠깐의 다른 오류로 데몬을 내리지 않는다
    }
  };
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    try {
      held.exec("ROLLBACK");
    } catch {
      /* 거래가 이미 끝났다 — 닫으면 잠금도 풀린다 */
    }
    held.close();
  };
  return { release, lost };
}

export type Daemon = { app: App; web: WebServer; info: DaemonInfo; stop: (why: string) => Promise<void>; stopped: Promise<void> };

export async function startDaemon(o: { home: string; env?: NodeJS.ProcessEnv; port?: number; log?: (s: string) => void }): Promise<Daemon> {
  const log = o.log ?? ((s: string) => process.stderr.write(`${s}\n`));
  mkdirSync(o.home, { recursive: true, mode: 0o700 }); // 새로 만드는 설정 폴더는 나만 들어간다
  // 링크·junction 은 한 번 풀어 실제 폴더만 쓴다 — 도는 동안 링크가 바뀌어도 DB·자리·표식 파일이 한 폴더에 머문다.
  const home = realpathSync.native(o.home);
  // 유닉스: 내 설정 폴더가 다른 사용자에게 열려 있으면 좁힌다 — 다른 사용자가 자리·DB 파일을 열어 읽기 잠금으로 막거나 읽지 못하게.
  // (이미 열어 둔 핸들은 OS 가 끊지 못한다 — 그 뒤의 접근을 막는다.) 남의 폴더는 건드리지 않는다.
  if (process.platform !== "win32") {
    const st = statSync(home);
    if (st.uid === process.getuid?.() && (st.mode & 0o077) !== 0) chmodSync(home, 0o700);
  }
  const seat = await takeSeat(home);
  let app!: App; // 아래 try 에서 열고, 열기 전에 실패하면 catch 가 undefined 로 본다
  let web: WebServer;
  try {
    app = openApp(home, o.env);
    rmSync(join(home, STOP_FILE), { force: true });
    runStartupRecoveries(app);
    const reaped = reapRuns(app);
    if (reaped.length > 0) log(`[orbit] 지난 실행에서 주인이 사라진 run ${reaped.length}건을 정리했어요`);
    syncProjects(app);
    sweepExpired(app);
    try {
      web = await startWeb(app, { port: o.port ?? DEFAULT_PORT });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EADDRINUSE" || o.port !== undefined) throw e;
      log(`[orbit] 포트 ${DEFAULT_PORT} 가 쓰이고 있어 빈 포트를 골라요`);
      web = await startWeb(app, { port: 0 });
    }
  } catch (e) {
    // 준비·웹 시작 중 무엇이 실패해도 DB 를 열어 둔 채·잠금을 쥔 채 남기지 않는다(같은 프로세스에서 다시 시도할 수 있게).
    try {
      (app as App | undefined)?.db.close();
    } catch {
      /* 이미 닫혔다 */
    }
    seat.release();
    throw e;
  }

  const info: DaemonInfo = { pid: process.pid, port: web.port, url: web.url, bootId: app.bootId, startedAt: app.now().toISOString(), version: VERSION };
  writeFileSync(join(home, DAEMON_FILE), `${JSON.stringify(info, null, 2)}\n`);
  audit(app, "system", "daemon.up", app.bootId, { port: web.port, pid: process.pid });

  const stops: { name: string; stop: Stop }[] = [];
  for (const s of services()) {
    try {
      stops.push({ name: s.name, stop: await s.start(app) });
    } catch (e) {
      log(`[orbit] 서비스 ${s.name} 를 켜지 못했어요: ${(e as Error).message}`);
    }
  }

  let done!: () => void;
  const stopped = new Promise<void>((r) => {
    done = r;
  });
  let stopping = false;
  const watch = setInterval(() => {
    if (existsSync(join(home, STOP_FILE))) void stop("daemon.stop 파일");
    else if (seat.lost()) void stop("설정 폴더의 자리 파일(daemon.seat)이 지워지거나 바뀌었어요");
  }, 1000);
  watch.unref();

  async function stop(why: string): Promise<void> {
    if (stopping) return stopped;
    stopping = true;
    beginShutdown(app);
    // 서비스가 멈추기를 기다리는 동안에도 새 웹 요청은 바로 503 으로 막는다.
    const webClosed = web.close();
    const backgroundClosed = drainBackground(app);
    clearInterval(watch);
    log(`[orbit] 내려가요 - ${why}`);
    const serviceStops = new Map<Promise<void>, string>();
    for (const s of stops.reverse()) {
      try {
        const finished = Promise.resolve(s.stop()).catch((e: unknown) => {
          log(`[orbit] 서비스 ${s.name} 를 끄다 오류: ${(e as Error).message}`);
        });
        serviceStops.set(finished, `service/${s.name}`);
        void finished.then(() => serviceStops.delete(finished));
      } catch (e) {
        log(`[orbit] 서비스 ${s.name} 를 끄다 오류: ${(e as Error).message}`);
      }
    }
    await Promise.all([webClosed, backgroundClosed, drain(serviceStops, "services")]);
    try {
      audit(app, "system", "daemon.down", app.bootId, { why });
    } catch {
      /* 닫히는 중 */
    }
    const cur = readDaemonFile(home);
    if (cur?.bootId === app.bootId) rmSync(join(home, DAEMON_FILE), { force: true });
    rmSync(join(home, STOP_FILE), { force: true });
    finishShutdown(app);
    app.db.close();
    seat.release();
    done();
  }

  return { app, web, info, stop, stopped };
}
