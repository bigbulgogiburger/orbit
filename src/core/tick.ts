// Shared daemon cadence for scheduling and observation continuity.
export const DEFAULT_TICK_SEC = 30;
export const MIN_TICK_SEC = 5;

/** Invalid or nonpositive intervals use 30 seconds; the minimum is 5 seconds. */
export function tickIntervalSec(env: NodeJS.ProcessEnv): number {
  const raw = env.ORBIT_TICK_SEC;
  if (raw === undefined || raw.trim() === "") return DEFAULT_TICK_SEC;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TICK_SEC;
  return Math.max(MIN_TICK_SEC, Math.floor(n));
}
