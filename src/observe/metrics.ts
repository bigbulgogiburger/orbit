import { setTimeout } from "node:timers/promises";
import type { App } from "../core/app.ts";
import { OrbitError } from "../core/errors.ts";
import { bad, integer, obj, only, readWords } from "./commands.ts";
import { hash, type ErrorPiece } from "./group.ts";
import { sshRead } from "./transport.ts";
import type { CredentialSnapshot } from "./secrets.ts";
import type { MetricConfig, MetricName, MetricSample, MetricState, Source } from "./types.ts";

export const METRIC_NAMES: MetricName[] = ["cpu", "memory", "disk"];
export function metricConfig(input: unknown): MetricConfig {
  if (input === undefined) return { enabled: true, cpuPercent: 90, memoryPercent: 90, diskPercent: 90, durationMinutes: 5 };
  const c = obj(input);
  only(c, ["enabled", "cpuPercent", "memoryPercent", "diskPercent", "durationMinutes"]);
  if (typeof c.enabled !== "boolean") return bad("수치 감시");
  return { enabled: c.enabled, cpuPercent: integer(c.cpuPercent, 1, 100, "CPU %"), memoryPercent: integer(c.memoryPercent, 1, 100, "메모리 %"), diskPercent: integer(c.diskPercent, 1, 100, "디스크 %"), durationMinutes: integer(c.durationMinutes, 1, 1440, "지속 분") };
}
const unreadable = (): never => { throw new OrbitError("HOLD", "못 읽음 - 서버 수치를 확인하지 못했어요", { next: "retry" }); };
const percent = (n: number): number => Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 100) / 100 : unreadable();
function cpuCounters(raw: string): number[] {
  const line = raw.split(/\r?\n/).find(l => /^cpu\s/.test(l));
  const parts = line?.trim().split(/\s+/).slice(1);
  if (!parts || parts.length < 4 || parts.some(x => !/^\d+$/.test(x) || !Number.isSafeInteger(Number(x)))) return unreadable();
  // guest/guest_nice are already included in user/nice, so count only the first eight counters.
  return parts.slice(0, 8).map(Number);
}
export function cpuUsage(first: string, second: string): number {
  const a = cpuCounters(first), b = cpuCounters(second);
  if (a.length !== b.length || b.some((n, i) => n < a[i]!)) return unreadable();
  const delta = b.map((n, i) => n - a[i]!);
  const total = delta.reduce((sum, n) => sum + n, 0);
  if (total <= 0 || !Number.isSafeInteger(total)) return unreadable();
  return percent(100 * (1 - (delta[3]! + (delta[4] ?? 0)) / total));
}
export function memoryUsage(raw: string): number {
  const field = (key: string) => {
    const matches = [...raw.matchAll(new RegExp(`^${key}:\\s+(\\d+)\\s+kB\\s*$`, "gm"))];
    if (matches.length !== 1) return unreadable();
    const n = Number(matches[0]![1]);
    return Number.isSafeInteger(n) ? n : unreadable();
  };
  const total = field("MemTotal"), available = field("MemAvailable");
  if (total <= 0 || available > total) return unreadable();
  return percent(100 * (1 - available / total));
}
export function diskUsage(raw: string): number {
  const lines = raw.trim().split(/\r?\n/).slice(1);
  if (!lines.length || lines.length > 1000) return unreadable();
  return Math.max(...lines.map(line => {
    // Filesystem/mount names are data only and are never retained.
    const m = /^\S+\s+\d+\s+\d+\s+\d+\s+(\d+)%\s+.+$/.exec(line.trim());
    return m ? percent(Number(m[1])) : unreadable();
  }));
}
export async function readMetrics(app: App, s: Source, credentials: CredentialSnapshot, beforeRead: () => void): Promise<MetricSample> {
  const read = (kind: "cpu-stat" | "memory-info" | "disk-usage") => sshRead(app, s, readWords({ kind }), credentials, [0], beforeRead);
  const cpuSample = async () => {
    const first = await read("cpu-stat");
    // Start the wait after the first CPU read, on this PC.
    await setTimeout(1000);
    return cpuUsage(first, await read("cpu-stat"));
  };
  const reads = [cpuSample(), read("memory-info").then(memoryUsage), read("disk-usage").then(diskUsage)] as const;
  try {
    const [cpu, memory, disk] = await Promise.all(reads);
    return { cpu, memory, disk };
  } catch (e) {
    // Keep the source busy until each SSH call has cleaned up its own credentials.
    await Promise.allSettled(reads);
    throw e;
  }
}
/** Only observed consecutive samples count. Unknown reads and gaps break continuity. */
export function advanceMetrics(config: MetricConfig, previous: MetricState | undefined, sample: MetricSample, at: string, intervalMs: number): { state: MetricState; exceeded: MetricName[] } {
  const elapsed = previous ? Date.parse(at) - Date.parse(previous.last.at) : NaN;
  const consecutive = elapsed > 0 && elapsed <= intervalMs * 2;
  const aboveSince: MetricState["aboveSince"] = {};
  const exceeded: MetricName[] = [];
  for (const name of METRIC_NAMES) {
    if (!config.enabled || sample[name] <= config[`${name}Percent`]) continue;
    aboveSince[name] = consecutive ? previous?.aboveSince[name] ?? at : at;
    if (Date.parse(at) - Date.parse(aboveSince[name]!) >= config.durationMinutes * 60000) exceeded.push(name);
  }
  return { state: { last: { ...sample, at }, aboveSince }, exceeded };
}
const LABELS: Record<MetricName, string> = { cpu: "CPU", memory: "메모리", disk: "디스크" };
/** Stable per-source/metric identity. Reuse collect's routing, count, reopening and export behavior. */
export function metricPiece(s: Source, name: MetricName, sample: MetricSample, config: MetricConfig, at: string): ErrorPiece {
  const message = `${LABELS[name]} ${sample[name]}% - 임계값 ${config[`${name}Percent`]}% 초과 ${config.durationMinutes}분 지속`;
  return { fingerprint: hash(`metric:${s.id}:${name}`), eventKey: hash(`metric:${s.id}:${name}:${at}`), message, snippet: message };
}
