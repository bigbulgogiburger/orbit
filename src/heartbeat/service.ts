// 데몬 서비스 "heartbeat" — orbit up 데몬 안에서 정해진 간격(기본 30초, ORBIT_TICK_SEC, 최소 5초)으로 틱을 돈다.
import type { App } from "../core/app.ts";
import { registerService } from "../daemon/services.ts";
import { startLoop } from "./loop.ts";

export const DEFAULT_TICK_SEC = 30;
export const MIN_TICK_SEC = 5;

/** 틱 간격(초). 숫자가 아니거나 0 이하면 기본 30초, 5초보다 짧으면 5초. */
export function tickIntervalSec(env: NodeJS.ProcessEnv): number {
  const raw = env.ORBIT_TICK_SEC;
  if (raw === undefined || raw.trim() === "") return DEFAULT_TICK_SEC;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TICK_SEC;
  return Math.max(MIN_TICK_SEC, Math.floor(n));
}

registerService({
  name: "heartbeat",
  start: (app: App) => {
    const loop = startLoop(app, tickIntervalSec(app.env) * 1000);
    return () => loop.stop();
  },
});
