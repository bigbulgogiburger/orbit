// ORB-209 — 데몬을 강제로 죽인 직후 같은 설정 폴더를 다시 열 때 드물게 'disk I/O error'(SQLITE_IOERR_TRUNCATE 1546)로 실패하던 것.
// Windows 에서 남은 -wal 을 되감다 자르기가 실패하면 SQLite 는 기다리지 않고 IOERR 를 낸다(busy_timeout 은 잠금에만 듣는다).
// 맥에서는 같은 파일 상태를 만들 수 없어(이슈 댓글: 300회 재현 0 · symlink 는 SQLite 가 따라가지 않음), 진짜 SQLite 연결을 감싸
// 그때 본 것과 같은 오류 코드를 여는 단계에서 던진다. 다시 시도는 I/O 계열에만 — 못 엶·잠금은 그대로 바로 올라간다(fail-closed).
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after } from "node:test";
import { DB_FILE, OPEN_IO_RETRIES, OPEN_IO_TEXT, isIoError, openDb } from "../../src/core/db.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { cleanupAll, tmp } from "../runner/helpers.ts";

after(cleanupAll);

const sqliteError = (errcode: number, message: string): Error => Object.assign(new Error(message), { code: "ERR_SQLITE_ERROR", errcode, errstr: message });
const IOERR_TRUNCATE = 1546; // SQLITE_IOERR | (6 << 8) — 게이트 로그에 찍힌 값

// -wal 자리를 폴더로 막는 진짜 고장은 운영체제마다 SQLite 가 내는 코드가 다르다(SQLite 3.53.4 실측, ORB-338).
//   맥·리눅스: 새 설정 폴더면 SQLITE_IOERR(2570) · 이미 있는 DB 면 SQLITE_CANTOPEN(14)
//   Windows  : 둘 다 SQLITE_CANTOPEN_ISDIR(526 = 14 | 2 << 8) — 새 폴더에서는 WAL 로 바꾸는 단계는 지나가고 첫 쓰기에서 난다
// 그래서 Windows 에서는 이 방법으로 I/O 계열 오류를 만들 수 없다. 다시 시도 자체는 위의 대역 시험 세 건이 Windows 에서도 확인한다.
const WAL_DIR_IS_NOT_IOERR = process.platform === "win32" ? "Windows 는 -wal 자리의 폴더를 SQLITE_CANTOPEN_ISDIR(526)로 알린다 — 이 방법으로는 I/O 오류가 나지 않는다(ORB-338)" : false;

/** 진짜 연결을 열되, WAL 로 바꾸는 단계에서 처음 n 번은 주어진 오류를 던진다(게이트 로그의 실패 자리: PRAGMA journal_mode = WAL). */
function flaky(n: number, err: () => Error) {
  const seen = { connects: 0, closed: 0 };
  const connect = (path: string): DatabaseSync => {
    seen.connects++;
    const db = new DatabaseSync(path);
    const fail = seen.connects <= n;
    const exec = db.exec.bind(db);
    const close = db.close.bind(db);
    db.exec = (sql: string) => {
      if (fail && /journal_mode\s*=\s*WAL/i.test(sql)) throw err();
      return exec(sql);
    };
    db.close = () => {
      seen.closed++;
      return close();
    };
    return db;
  };
  return { connect, seen };
}

/** 앞서 쓴 자료가 있는 설정 폴더 — 다시 열었을 때 그대로 있는지 본다. */
function homeWithRow(): string {
  const home = tmp("orbit-orb209-");
  const db = openDb(home);
  db.exec("CREATE TABLE kept (v TEXT); INSERT INTO kept VALUES ('그대로')");
  db.close();
  return home;
}

test("ORB-209 — a transient disk I/O error (IOERR_TRUNCATE) while opening is retried: the DB opens, WAL is on, earlier rows are intact, the half-open connections are closed", () => {
  const home = homeWithRow();
  const f = flaky(2, () => sqliteError(IOERR_TRUNCATE, "disk I/O error"));
  const db = openDb(home, { connect: f.connect });
  try {
    assert.equal(f.seen.connects, 3, "다시 시도하지 않고 바로 실패했다");
    assert.equal(f.seen.closed, 2, "실패한 연결을 열어 둔 채 남겼다");
    assert.equal((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
    assert.deepEqual(db.prepare("SELECT v FROM kept").all().map((r) => (r as { v: string }).v), ["그대로"]);
  } finally {
    db.close();
  }
});

test("ORB-209 — when the I/O error persists, opening stops after the retry budget with a Korean UNAVAILABLE message (no raw 'disk I/O error')", () => {
  const home = homeWithRow();
  const f = flaky(Number.MAX_SAFE_INTEGER, () => sqliteError(IOERR_TRUNCATE, "disk I/O error"));
  const started = Date.now();
  assert.throws(
    () => openDb(home, { connect: f.connect }),
    (e: unknown) => e instanceof OrbitError && e.code === "UNAVAILABLE" && e.message === OPEN_IO_TEXT && !/disk I\/O error/.test(e.message) && e.detail.errcode === IOERR_TRUNCATE,
  );
  assert.equal(f.seen.connects, 1 + OPEN_IO_RETRIES, "다시 시도 횟수가 정한 것과 다르다");
  assert.equal(f.seen.closed, 1 + OPEN_IO_RETRIES);
  assert.ok(Date.now() - started < 5000, "다시 시도가 너무 오래 기다린다");
});

test("ORB-209 — only the I/O family is retried: CANTOPEN, BUSY and plain errors surface at once, unchanged", () => {
  for (const [errcode, message] of [[14, "unable to open database file"], [5, "database is locked"], [11, "database disk image is malformed"]] as const) {
    const f = flaky(1, () => sqliteError(errcode, message));
    assert.throws(() => openDb(homeWithRow(), { connect: f.connect }), (e: unknown) => (e as Error).message === message && !(e instanceof OrbitError), String(errcode));
    assert.equal(f.seen.connects, 1, `${errcode} 를 다시 시도했다`);
  }
  const plain = flaky(1, () => new Error("다른 오류"));
  assert.throws(() => openDb(homeWithRow(), { connect: plain.connect }), /다른 오류/);
  assert.equal(plain.seen.connects, 1);
  assert.equal(isIoError(sqliteError(IOERR_TRUNCATE, "x")), true);
  assert.equal(isIoError(sqliteError(10, "x")), true);
  assert.equal(isIoError(sqliteError(14, "x")), false);
  assert.equal(isIoError(new Error("x")), false);
  assert.equal(isIoError(undefined), false);
});

test("ORB-209 — a real CANTOPEN (the -wal path is a folder) is not retried and keeps SQLite's own error", () => {
  const home = homeWithRow();
  mkdirSync(join(home, `${DB_FILE}-wal`));
  let connects = 0;
  const started = Date.now();
  assert.throws(
    () =>
      openDb(home, {
        connect: (p) => {
          connects++;
          return new DatabaseSync(p);
        },
      }),
    // 기본 코드(아래 8비트)로 본다 — Windows 는 같은 고장을 확장 코드 526(SQLITE_CANTOPEN_ISDIR)으로 알린다. 제품의 isIoError 와 같은 자.
    (e: unknown) => ((e as { errcode?: number }).errcode ?? 0) > 0 && ((e as { errcode: number }).errcode & 0xff) === 14 && !isIoError(e) && !(e instanceof OrbitError),
  );
  assert.equal(connects, 1);
  assert.ok(Date.now() - started < 1000, "못 여는 오류에서 기다렸다");
});

// 대역 없는 진짜 SQLite I/O 오류 — 새 설정 폴더에서 -wal 자리가 잠깐 막혀 있으면 WAL 로 바꾸는 단계가 SQLITE_IOERR(2570)을 낸다(게이트 로그와 같은 자리).
// 막은 것이 풀리면(쥔 프로세스가 놓음) 다음 시도에서 열린다.
test("ORB-209 real fault — a real SQLITE_IOERR at 'PRAGMA journal_mode = WAL' (the -wal slot briefly blocked) is retried and opens once the slot is free", { skip: WAL_DIR_IS_NOT_IOERR }, () => {
  const home = tmp("orbit-orb209-real-");
  const wal = join(home, `${DB_FILE}-wal`);
  mkdirSync(wal);
  const codes: number[] = [];
  let connects = 0;
  const db = openDb(home, {
    connect: (p) => {
      connects++;
      if (connects === 2) rmSync(wal, { recursive: true }); // 두 번째 시도 전에 막은 것이 풀린다
      const c = new DatabaseSync(p);
      const exec = c.exec.bind(c);
      c.exec = (sql: string) => {
        try {
          return exec(sql);
        } catch (e) {
          codes.push((e as { errcode: number }).errcode);
          throw e;
        }
      };
      return c;
    },
  });
  try {
    assert.equal(connects, 2);
    assert.equal(codes.length, 1, "첫 시도에서 진짜 오류가 나지 않았다 — 재현 조건이 바뀌었다");
    assert.equal(codes[0]! & 0xff, 10, `I/O 계열이 아닌 오류: ${codes[0]}`);
    assert.equal((db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
  } finally {
    db.close();
  }
});

test("ORB-209 real fault — when the -wal slot stays blocked, the daemon's open path ends in the Korean message with SQLite's I/O code kept for diagnosis", { skip: WAL_DIR_IS_NOT_IOERR }, () => {
  const home = tmp("orbit-orb209-stuck-");
  mkdirSync(join(home, `${DB_FILE}-wal`));
  assert.throws(
    () => openDb(home),
    (e: unknown) => e instanceof OrbitError && e.code === "UNAVAILABLE" && e.message === OPEN_IO_TEXT && ((e.detail.errcode as number) & 0xff) === 10,
  );
});
