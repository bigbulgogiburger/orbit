// 틱 돌리기 - 겹치는 틱 금지. 같은 프로세스에서는 앞 틱이 끝나지 않았으면 건너뛰고,
// 다른 프로세스(데몬과 CLI)끼리는 DB 의 틱 잠금(주인 bootId·pid)으로 하나만 돈다. 놓친 틱은 몰아서 다시 돌리지 않는다.
import type { App } from "../core/app.ts";
import { tx } from "../core/db.ts";
import { runForApp, shuttingDown } from "../core/drain.ts";
import { pidAlive } from "../org/runs.ts";
import { type TickReport, reconcile } from "./reconcile.ts";
import { deleteMeta, getMeta, setMeta } from "./store.ts";

export type TickOutcome = { ok: true; report: TickReport } | { ok: false; busy: true; reason: string };

type Lock = { bootId: string; pid: number; at: string };
const LOCK = "tick_lock";
/** 주인이 살아 있어도 이보다 오래된 잠금은 버려진 것으로 본다(멈춘 틱이 영원히 막지 않게). */
const LOCK_STALE_MS = 12 * 3600_000;

const inflight = new WeakMap<App, Promise<TickReport>>();

function acquire(app: App): boolean {
  return tx(app.db, () => {
    const cur = getMeta<Lock>(app, LOCK);
    if (cur !== null && cur.bootId !== app.bootId) {
      const alive = cur.pid === process.pid || pidAlive(cur.pid);
      const old = app.now().getTime() - Date.parse(cur.at) > LOCK_STALE_MS;
      if (alive && !old) return false;
    }
    setMeta(app, LOCK, { bootId: app.bootId, pid: process.pid, at: app.now().toISOString() } satisfies Lock);
    return true;
  });
}

function release(app: App): void {
  const cur = getMeta<Lock>(app, LOCK);
  if (cur?.bootId === app.bootId) deleteMeta(app, LOCK);
}

export const tickRunning = (app: App): boolean => inflight.has(app);

/** 한 틱을 돈다. 앞 틱이 도는 중이면(이 프로세스든 다른 프로세스든) 돌지 않고 busy 를 돌려준다. */
export async function tick(app: App, now?: Date): Promise<TickOutcome> {
  if (shuttingDown(app)) return { ok: false, busy: true, reason: "데몬이 종료 중이에요" };
  if (inflight.has(app)) return { ok: false, busy: true, reason: "앞 틱이 아직 돌아요" };
  let got: boolean;
  try {
    got = acquire(app);
  } catch (e) {
    return { ok: false, busy: true, reason: `틱 잠금을 잡지 못했어요: ${(e as Error).message}` };
  }
  if (!got) return { ok: false, busy: true, reason: "데몬이나 CLI 의 다른 실행에서 틱이 돌아요" };
  const p = runForApp(app, () => reconcile(app, now)).finally(() => {
    inflight.delete(app);
    try {
      release(app);
    } catch {
      /* DB 가 닫히는 중 */
    }
  });
  inflight.set(app, p);
  return { ok: true, report: await p };
}

type LoopState = { intervalMs: number; nextAt: number; skipped: number; stopped: boolean };
const loops = new WeakMap<App, LoopState>();

/** 정해진 간격으로 틱을 돈다. 앞 틱이 안 끝났으면 그 차례는 건너뛴다. stop 은 진행 중인 틱이 끝날 때까지 기다린다. */
export function startLoop(app: App, intervalMs: number): { stop: () => Promise<void> } {
  const st: LoopState = { intervalMs, nextAt: app.now().getTime() + intervalMs, skipped: 0, stopped: false };
  loops.set(app, st);
  const timer = setInterval(() => {
    if (st.stopped) return;
    st.nextAt = app.now().getTime() + intervalMs;
    if (inflight.has(app)) {
      st.skipped++;
      return;
    }
    void tick(app).catch((e: unknown) => {
      try {
        setMeta(app, "last_error", { at: app.now().toISOString(), error: (e as Error).message ?? String(e) });
      } catch {
        /* DB 가 닫히는 중 */
      }
    });
  }, intervalMs);
  timer.unref();
  return {
    stop: async () => {
      st.stopped = true;
      clearInterval(timer);
      if (loops.get(app) === st) loops.delete(app);
      const cur = inflight.get(app);
      if (cur !== undefined) await cur.catch(() => {});
    },
  };
}

export type TickInfo = { intervalSec: number | null; nextAt: string | null; running: boolean; skipped: number; last: Record<string, unknown> | null };

/** 이 프로세스의 틱 상태(데몬 안이면 간격·다음 틱) + 마지막 틱 기록(어느 프로세스든). */
export function tickInfo(app: App): TickInfo {
  const st = loops.get(app);
  return {
    intervalSec: st === undefined ? null : st.intervalMs / 1000,
    nextAt: st === undefined ? null : new Date(st.nextAt).toISOString(),
    running: inflight.has(app),
    skipped: st?.skipped ?? 0,
    last: getMeta<Record<string, unknown>>(app, "last_tick"),
  };
}
