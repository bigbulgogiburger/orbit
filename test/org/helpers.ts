// 조직 시험 도우미 — 메모리 DB 앱(데몬처럼 표를 먼저 만든다)·멈춘 시계·오류 코드 검사. (*.test.ts 가 아니라서 테스트로 돌지 않는다)
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App } from "../../src/core/app.ts";
import { makeApp } from "../helpers/app.ts";
import { ensureAudit, listAudit } from "../../src/core/audit.ts";
import { type Db, openDb } from "../../src/core/db.ts";
import { type ErrorCode, OrbitError } from "../../src/core/errors.ts";
import { ensureRuns } from "../../src/org/runs.ts";
import { ensureOrg } from "../../src/org/schema.ts";

/** 손으로 움직이는 시계. */
export type Clock = { now: () => Date; advance: (sec: number) => void };

export function clock(start = "2026-10-13T09:00:00.000Z"): Clock {
  let t = new Date(start).getTime();
  return {
    now: () => new Date(t),
    advance: (sec: number) => {
      t += sec * 1000;
    },
  };
}

/** home 을 쓰지 않는 시험용 자리(쓰면 안 된다 — 저장소 승인 시험은 임시 home 을 따로 준다). */
export const NO_HOME = join(tmpdir(), "orbit-org-test-no-home-never-written");

/** 데몬의 bootstrap 처럼 감사·조직·run·이벤트 표를 tx 밖에서 먼저 만든 앱. db 를 주면 같은 DB 를 쓰는 두 번째 앱(다른 bootId)이다. */
export function orgApp(o: { home?: string; db?: Db; now?: () => Date } = {}): App {
  const app = makeApp({ home: o.home ?? NO_HOME, db: o.db ?? openDb(":memory:"), now: o.now });
  ensureAudit(app);
  ensureOrg(app);
  ensureRuns(app);
  app.bus.lastSeq();
  return app;
}

/** OrbitError 이고 code 가 맞아야 한다. */
export function throwsCode(fn: () => unknown, code: ErrorCode, label = ""): void {
  assert.throws(
    fn,
    (e: unknown) => {
      assert.ok(e instanceof OrbitError, `OrbitError 가 아니다: ${String(e)} ${label}`);
      assert.equal(e.code, code, `${label} - ${e.message}`);
      return true;
    },
    label,
  );
}

/** throwsCode 의 비동기 판 — 약속이 OrbitError(그 code)로 거절돼야 한다. */
export async function rejectsCode(fn: () => Promise<unknown>, code: ErrorCode, label = ""): Promise<void> {
  await assert.rejects(
    fn,
    (e: unknown) => {
      assert.ok(e instanceof OrbitError, `OrbitError 가 아니다: ${String(e)} ${label}`);
      assert.equal(e.code, code, `${label} - ${e.message}`);
      return true;
    },
    label,
  );
}

export const auditCount =(app: App): number => listAudit(app, { limit: 1000 }).length;
export const actionsOf = (app: App, subject?: string): string[] => listAudit(app, { limit: 1000, ...(subject === undefined ? {} : { subject }) }).map((e) => e.action);
