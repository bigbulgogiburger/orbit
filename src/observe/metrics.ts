import { setTimeout } from "node:timers/promises";
import type { App } from "../core/app.ts";
import { OrbitError } from "../core/errors.ts";
import { bad, integer, obj, only, readWords } from "./commands.ts";
import { hash, type ErrorPiece } from "./group.ts";
import { SshClientFailure, sshRead } from "./transport.ts";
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
type MetricRead = { sample: MetricSample; failure?: never } | { sample?: never; failure: SshClientFailure | null };
export function readSshWithMetrics(app: App, s: Source, credentials: CredentialSnapshot, beforeRead: () => void, readLog: () => Promise<string>,
  limits?: { timeoutSec: () => number }): { log: Promise<string>; metrics: Promise<MetricRead> } {
  const read = (kind: "cpu-stat" | "memory-info" | "disk-usage") => sshRead(app, s, readWords({ kind }), credentials, [0], beforeRead,
    undefined, undefined, undefined, limits);
  const initial = [readLog(), read("cpu-stat"), read("memory-info"), read("disk-usage")] as const;
  let serial: Promise<unknown> = Promise.allSettled(initial);
  const retry = (attempt: Promise<string>, start: () => Promise<string>) => attempt.catch((error: unknown) => {
    if (!(error instanceof SshClientFailure) || error.classified) throw error;
    // Some servers drop excess SSH handshakes. Retry only the affected reads, after the initial connections close.
    const next = serial.then(start);
    serial = next.catch(() => undefined);
    return next;
  });
  const log = retry(initial[0], readLog);
  const firstCpu = retry(initial[1], () => read("cpu-stat"));
  const memory = retry(initial[2], () => read("memory-info"));
  const disk = retry(initial[3], () => read("disk-usage"));
  const firstWave = Promise.allSettled([log, firstCpu, memory, disk]);
  const cpu = firstCpu.then(async first => {
    await setTimeout(1000);
    // The second sample must not compete with either the initial reads or their serial retries.
    await firstWave;
    return cpuUsage(first, await read("cpu-stat"));
  });
  const reads = [cpu, memory.then(memoryUsage), disk.then(diskUsage)] as const;
  // Wait for cleanup even on failure. A classified SSH reason takes precedence over a co-occurring parse failure.
  const metrics = Promise.allSettled(reads).then((results): MetricRead => {
    const [cpu, memory, disk] = results;
    if (cpu.status === "fulfilled" && memory.status === "fulfilled" && disk.status === "fulfilled") {
      return { sample: { cpu: cpu.value, memory: memory.value, disk: disk.value } };
    }
    let failure: SshClientFailure | null = null;
    for (const result of results) {
      if (result.status !== "rejected") continue;
      const reason: unknown = result.reason;
      if (!(reason instanceof SshClientFailure) || !reason.classified) continue;
      if (reason.detail.next === "host-changed") return { failure: reason };
      failure ??= reason;
    }
    return { failure };
  });
  return { log, metrics };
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
