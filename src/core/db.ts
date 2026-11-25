// 제어면 저장소 - ORBIT_HOME/orbit.db 한 파일(node:sqlite, 런타임 의존성 0).
// 증거(영수증·리뷰·결정 카드)는 여기가 아니라 저장소의 git 공통 폴더 서랍에 그대로 둔다. DB 는 그 id 만 가리킨다.
// 모듈마다 자기 표를 `migrate(db, 모듈, 단계들)` 로 만든다 - 가운데 목록이 없어 모듈을 따로 더해도 서로 부딪히지 않는다.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { OrbitError } from "./errors.ts";

export type Db = DatabaseSync;
export type Row = Record<string, unknown>;

export const DB_FILE = "orbit.db";

/** 여는 단계의 I/O 계열 오류(SQLITE_IOERR_* - 기본 코드 10)를 다시 시도하는 횟수·간격. 합쳐 1초 남짓 - 잠금 거절·다른 오류는 다시 하지 않는다. */
export const OPEN_IO_RETRIES = 5;
const OPEN_IO_WAIT_MS = 200;
export const OPEN_IO_TEXT = "설정 폴더의 DB 를 열지 못했어요(디스크 입출력 오류) - 방금 꺼진 Orbit 이나 다른 프로그램이 파일을 잠깐 쥐고 있을 수 있어요. 잠시 뒤 다시 실행해 주세요. 계속되면 디스크 공간과 설정 폴더 권한을 확인해 주세요";

/** SQLite 확장 오류 코드의 기본 코드가 SQLITE_IOERR(10)인가 - 잠금(5 BUSY)·못 엶(14 CANTOPEN)·손상(11) 등은 아니다. */
export const isIoError = (e: unknown): boolean => typeof (e as { errcode?: unknown })?.errcode === "number" && ((e as { errcode: number }).errcode & 0xff) === 10;

const pause = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * 디스크 DB 를 연다. WAL·바쁨 대기·외래 키를 켠다. path 가 ":memory:" 면 시험용 메모리 DB.
 * 강제 종료 직후 다시 열 때 남은 -wal 을 되감다 자르기가 실패하면(Windows 에서 죽은 프로세스의 핸들·백신이 파일을 잠깐 쥠) SQLite 는
 * 기다리지 않고 SQLITE_IOERR_TRUNCATE(1546)를 낸다 - busy_timeout 은 잠금에만 듣는다(ORB-209). 여는 단계의 I/O 계열 오류만 짧게 다시
 * 시도하고, 끝내 안 되면 사람 말(UNAVAILABLE)로 알린다. 다른 오류는 그대로 올린다(fail-closed). connect 는 시험이 SQLite 연결을 감쌀 자리.
 */
export function openDb(homeOrMemory: string, o: { connect?: (path: string) => DatabaseSync } = {}): Db {
  const path = homeOrMemory === ":memory:" ? ":memory:" : (mkdirSync(homeOrMemory, { recursive: true, mode: 0o700 }), join(homeOrMemory, DB_FILE));
  const connect = o.connect ?? ((p: string) => new DatabaseSync(p));
  for (let attempt = 0; ; attempt++) {
    let db: DatabaseSync | undefined;
    try {
      db = connect(path);
      return setUp(db, path);
    } catch (e) {
      try {
        db?.close();
      } catch {
        /* 열다 만 연결 - 이미 닫혔다 */
      }
      if (!isIoError(e)) throw e;
      if (attempt >= OPEN_IO_RETRIES) throw new OrbitError("UNAVAILABLE", OPEN_IO_TEXT, { errcode: (e as { errcode: number }).errcode });
      pause(OPEN_IO_WAIT_MS);
    }
  }
}

function setUp(db: DatabaseSync, path: string): Db {
  // 안전 모드(defensive)는 Node 24 부터 기본으로 켜진다 - 고를 수 있는 Node 에서는 같이 켜서 시작 상태를 하나로 둔다(migrate 가 돌려놓을 곳).
  db.enableDefensive?.(true);
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;");
  db.exec("CREATE TABLE IF NOT EXISTS schema_steps (module TEXT NOT NULL, step INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY (module, step))");
  // 이벤트 표는 여는 순간 만든다 - 첫 이벤트가 든 덩어리가 되돌려져도 표가 남는다.
  db.exec("CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, topic TEXT NOT NULL, ref_id TEXT, project_id TEXT, at TEXT NOT NULL)");
  return db;
}

const done = new WeakMap<Db, Set<string>>();

/**
 * 모듈의 표 만들기 단계를 차례로 적용한다. 적용한 단계 번호는 schema_steps 에 남아 다시 돌지 않는다.
 * 단계는 덧붙이기만 한다(이미 나간 단계를 고치지 않는다 - 고칠 일은 새 단계로).
 */
export function migrate(db: Db, module: string, steps: readonly string[]): void {
  let seen = done.get(db);
  if (seen === undefined) done.set(db, (seen = new Set()));
  if (seen.has(module)) return;
  // 바깥 덩어리 안에서 만든 표는 그 덩어리가 되돌려지면 사라진다 - 그때는 "끝남"을 기억하지 않는다(다음 호출이 다시 확인).
  const nested = inTx(db);
  tx(db, () => {
    const have = new Set((db.prepare("SELECT step FROM schema_steps WHERE module = ?").all(module) as { step: number }[]).map((r) => r.step));
    steps.forEach((sql, i) => {
      if (have.has(i + 1)) return;
      execStep(db, sql);
      db.prepare("INSERT INTO schema_steps (module, step, at) VALUES (?, ?, ?)").run(module, i + 1, new Date().toISOString());
    });
  });
  if (!nested) seen.add(module);
}

/**
 * 안전 모드는 writable_schema 로 표 정의를 고치는 SQLite 공식 CHECK 완화 절차(tracker 5단계)를 막는다.
 * 그 글자가 든 단계만 잠깐 끄고, 끝나면(실패해도) 다시 켠다. enableDefensive 가 없는 Node 는 원래 꺼져 있다.
 */
function execStep(db: Db, sql: string): void {
  if (!/writable_schema/i.test(sql) || db.enableDefensive === undefined) {
    db.exec(sql);
    return;
  }
  db.enableDefensive(false);
  try {
    db.exec(sql);
  } finally {
    db.enableDefensive(true);
  }
}

let depth = new WeakMap<Db, number>();
let pending = new WeakMap<Db, (() => void)[]>();

/** 지금 덩어리가 커밋된 뒤에 할 일(밖으로 나가는 일 - 알림 배송 등). 덩어리 밖이면 바로 한다. 되돌려지면 버린다. */
export function afterCommit(db: Db, fn: () => void): void {
  if (!inTx(db)) {
    fn();
    return;
  }
  const q = pending.get(db) ?? [];
  q.push(fn);
  pending.set(db, q);
}

function runPending(db: Db): void {
  const q = pending.get(db) ?? [];
  pending.delete(db);
  for (const fn of q) {
    try {
      fn();
    } catch {
      /* 커밋 뒤 일의 오류는 이미 끝난 쓰기를 바꾸지 않는다 */
    }
  }
}

/** 지금 tx 덩어리 안인가(바깥에서 시작한 덩어리 포함). */
export const inTx = (db: Db): boolean => (depth.get(db) ?? 0) > 0;

/** 한 덩어리로 쓴다. 안쪽에서 다시 부르면 바깥 덩어리에 합친다. 쓰기 경쟁은 IMMEDIATE 로 시작 시점에 잡는다. */
export function tx<T>(db: Db, fn: () => T): T {
  const d = depth.get(db) ?? 0;
  if (d > 0) {
    depth.set(db, d + 1);
    try {
      return fn();
    } finally {
      depth.set(db, d);
    }
  }
  db.exec("BEGIN IMMEDIATE");
  depth.set(db, 1);
  try {
    const out = fn();
    db.exec("COMMIT");
    depth.set(db, 0);
    runPending(db);
    return out;
  } catch (e) {
    pending.delete(db);
    try {
      db.exec("ROLLBACK");
    } catch {
      /* 이미 끝난 덩어리 */
    }
    throw e;
  } finally {
    depth.set(db, 0);
  }
}

/** 시험에서 DB 를 새로 열 때 덩어리 깊이 기록을 비운다. */
export function resetTxState(): void {
  depth = new WeakMap();
  pending = new WeakMap();
}

export const all = <T>(db: Db, sql: string, ...args: (string | number | null)[]): T[] => db.prepare(sql).all(...args) as T[];
export const one = <T>(db: Db, sql: string, ...args: (string | number | null)[]): T | undefined => db.prepare(sql).get(...args) as T | undefined;
export const run = (db: Db, sql: string, ...args: (string | number | null)[]): number => Number(db.prepare(sql).run(...args).changes);

/** JSON 칸 읽기 - 못 읽으면 기본값(칸이 깨져도 화면 전체가 죽지 않게). */
export function jsonCol<T>(v: unknown, fallback: T): T {
  if (typeof v !== "string") return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}
