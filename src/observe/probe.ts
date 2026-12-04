import dns from "node:dns/promises";
import { createConnection } from "node:net";
import type { App } from "../core/app.ts";
import { OrbitError } from "../core/errors.ts";
import { runOutcomeOf } from "./cli-guide.ts";
import { readWords } from "./commands.ts";
import { checkKeyFile } from "./key-file.ts";
import { loadCredentials } from "./secrets.ts";
import { getSource, owner, saveSource, sshHostIdentity } from "./store.ts";
import { checkSshLogTarget, confirmHost, scanSshHostKey, SSH_HOST_SCAN_SEC, sshAddress, sshRead } from "./transport.ts";
import { PROBLEM_NEXT, type ProblemNext, type Source } from "./types.ts";

export const SSH_PROBE_STEPS = ["resolve", "tcp", "hostkey", "auth", "read"] as const;
export const SSH_SETUP_LIMIT_MS = 75_000;
const SSH_ADMISSIONS = ["BUDGET_HARD", "BUDGET_UNSET", "BUDGET_RESERVED", "BUDGET_UNSETTLED", "BUDGET_UNKNOWN_USAGE", "BUDGET_UNPRICED", "ESTOP", "stopped"] as const;
export type SshProbeAdmission = (typeof SSH_ADMISSIONS)[number];
export type SshProbeStep = {
  step: typeof SSH_PROBE_STEPS[number];
  state: "ok" | "blocked" | "skipped" | "unknown";
  ms: number;
  reason: string;
  problemNext: ProblemNext | null;
  admission?: SshProbeAdmission;
  hostKey?: { algorithm: "ED25519"; fingerprint: string };
};
export type SshProbe = { personId: string; read: boolean; expected: string | null; expectedGen?: number; steps: SshProbeStep[]; onStep?: (step: SshProbeStep["step"], retrying?: true) => void };

export const pendingProbeSteps = (): SshProbeStep[] => SSH_PROBE_STEPS.map(step => ({ step, state: "skipped", ms: 0, reason: "previous-blocked", problemNext: null }));
export const admissionBlocked = (row: SshProbeStep, code: unknown, problemNext: ProblemNext = "retry"): void => {
  const admission = SSH_ADMISSIONS.find(value => value === code);
  Object.assign(row, { state: "blocked", reason: "admission-blocked", problemNext, ...(admission ? { admission } : {}) });
};

const timeout = () => new OrbitError("HOLD", "연결 시험 시간이 지났어요", { reason: "timeout", next: "retry" });
export function waitForSsh<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(timeout()), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

function testPort(host: string, port: number, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port, signal: AbortSignal.timeout(ms) });
    socket.once("error", e => reject(e.name === "AbortError" ? timeout() : e));
    socket.once("connect", () => { socket.destroy(); resolve(); });
  });
}

/** 지문을 못 받았을 때 포트부터 가른다(#482, 목록 연결 시험) - 닫혔으면 붙이기 화면의 포트 단계와 같은 tcp-failed.
 * 주소를 못 찾았거나 포트 확인도 시간 초과면 모르는 것이라 그냥 돌아가 지문 단계 판정을 그대로 둔다. */
export async function refuseClosedPort(host: string, port: number): Promise<void> {
  try { await testPort(host, port, 5_000); } catch (e) {
    if (e instanceof OrbitError || (e as NodeJS.ErrnoException).syscall === "getaddrinfo") return;
    throw new OrbitError("HOLD", "SSH 포트에 닿지 않았어요. 포트 번호가 맞는지, 서버 방화벽이나 AWS 보안 그룹이 이 PC의 접속을 허용하는지 확인해 주세요.",
      { reason: "tcp-failed", next: "connection" });
  }
}

const REASONS = new Set(["timeout", "hostkey-timeout", "host-unconfirmed", "host-changed", "fingerprint-mismatch", "key-missing", "key-unreadable", "key-format", "key-unverified", "key-permissions",
  "service-not-found", "container-not-found", "log-file-not-found", "log-target-unverified", "log-permission-denied"]);

/** Read-only evidence on the same lock/admission path as readSource(probe). Only a public key fingerprint can leave this function. */
export async function inspectSshSteps(app: App, initial: Source, probe: SshProbe, admitted: () => void): Promise<void> {
  let source = initial;
  let address: Awaited<ReturnType<typeof sshAddress>>;
  let credentials: Awaited<ReturnType<typeof loadCredentials>>;
  const endAt = performance.now() + SSH_SETUP_LIMIT_MS;
  let deadline = endAt;
  const remaining = (): number => {
    const ms = Math.floor(deadline - performance.now());
    if (ms <= 0) throw timeout();
    return ms;
  };
  const timeoutSec = (): number => Math.min(20, Math.max(1, Math.floor(remaining() / 1000)));
  const fresh = (): Source => {
    remaining();
    admitted();
    owner(app, probe.personId);
    const current = getSource(app, source.id);
    if (sshHostIdentity(current.connection) !== sshHostIdentity(source.connection) || current.hostKey?.key !== source.hostKey?.key ||
        current.hostKey?.fingerprint !== source.hostKey?.fingerprint) {
      throw new OrbitError("HOLD", "확인한 서버 설정이 바뀌었어요", { reason: "host-changed", next: "host-changed" });
    }
    return current;
  };

  async function check(index: number, limitMs: number, fallback: string, next: ProblemNext, task: (row: SshProbeStep) => Promise<void>): Promise<boolean> {
    const row = probe.steps[index]!;
    const start = performance.now();
    deadline = Math.min(endAt, start + limitMs);
    probe.onStep?.(row.step);
    try {
      fresh();
      await task(row);
      fresh();
      Object.assign(row, { state: "ok", reason: "ok" });
      return true;
    } catch (e) {
      const detail = e instanceof OrbitError ? e.detail : {};
      const specific = runOutcomeOf(e) === "login" ? "auth-rejected" : typeof detail.reason === "string" && REASONS.has(detail.reason) ? detail.reason : undefined;
      const reason = detail.admission ? "admission-blocked" : row.step === "hostkey" && specific === "timeout" ? "hostkey-timeout"
        : specific ?? (detail.next === "host-changed" ? "host-changed" : fallback);
      const problemNext = PROBLEM_NEXT.find(value => value === detail.next) ?? next;
      const known = specific !== "log-target-unverified" && (!!(specific || detail.admission || detail.next === "host-changed" || typeof detail.serverExit === "number") || index < 2);
      if (detail.admission) admissionBlocked(row, detail.admission, problemNext);
      else Object.assign(row, { state: known ? "blocked" : "unknown", reason, problemNext });
      if (reason === "host-unconfirmed") for (const later of probe.steps.slice(index + 1)) later.reason = reason;
      return false;
    } finally { row.ms = Math.round(performance.now() - start); }
  }

  if (!await check(0, 5_000, "resolve-failed", "connection", async () => {
    address = await sshAddress(app, source, timeoutSec());
    fresh();
    await waitForSsh(dns.lookup(address.host), remaining());
  })) return;
  if (!await check(1, 5_000, "tcp-failed", "connection", async () => testPort(address.host, address.port, remaining()))) return;
  if (!await check(2, SSH_HOST_SCAN_SEC * 1000, "hostkey-unverified", "host", async row => {
    const received = await scanSshHostKey(app, address, {
      deadline, sshPath: source.connection.kind === "ssh" ? source.connection.sshPath : undefined,
      beforeRetry: () => { fresh(); probe.onStep?.(row.step, true); },
    });
    const current = fresh();
    row.hostKey = { algorithm: "ED25519", fingerprint: received.fingerprint };
    const saved = current.hostKey;
    if (saved && (saved.key !== received.key || saved.fingerprint !== received.fingerprint)) {
      current.pendingHost = received;
      saveSource(app, current);
      throw new OrbitError("HOLD", "저장한 지문과 달라요", { reason: "host-changed", next: "host-changed" });
    }
    if (probe.expected !== null && probe.expected !== received.fingerprint) {
      if (current.pendingHost) { current.pendingHost = null; saveSource(app, current); }
      throw new OrbitError("HOLD", "받은 지문과 붙여 넣은 지문이 달라요", { reason: "fingerprint-mismatch", next: "host" });
    }
    if (!saved) {
      current.pendingHost = received;
      saveSource(app, current);
      if (probe.expected === null) throw new OrbitError("HOLD", "서버를 먼저 확인해 주세요", { reason: "host-unconfirmed", next: "host" });
      source = confirmHost(app, current.id, probe.expected, probe.personId);
      // Only the probe's own host confirmation may advance its evidence generation.
      if (probe.expectedGen !== undefined && (current.connGen ?? 0) === probe.expectedGen && source.connGen === probe.expectedGen + 1) {
        probe.expectedGen = source.connGen;
      }
    } else if (current.pendingHost) {
      current.pendingHost = null;
      saveSource(app, current);
    }
  })) return;
  // A slow key scan must not consume the time reserved for a requested log read.
  const authLimit = probe.read ? Math.min(32_000, endAt - performance.now() - 15_000) : 32_000;
  if (!await check(3, authLimit, "auth-unverified", "secrets", async () => {
    await waitForSsh(checkKeyFile(source.connection), remaining());
    credentials = await waitForSsh(loadCredentials(app, source), remaining());
    try {
      await sshRead(app, source, ["true"], credentials, [0], fresh, undefined, undefined, undefined, { loginOnly: true, timeoutSec });
    } catch (e) {
      // A complete remote exit proves login even when the account disallows the test command.
      if (!(e instanceof OrbitError) || typeof e.detail.serverExit !== "number") throw e;
    }
  })) return;
  if (!probe.read) { probe.steps[4]!.reason = "read-not-requested"; return; }
  await check(4, 24_000, "read-rejected", "settings", async () => {
    if (source.connection.kind !== "ssh") return;
    const log = source.connection.log;
    const words = readWords(log.kind === "tail" ? log : { ...log, since: source.cursor.since }, true);
    if (log.kind === "journalctl") await checkSshLogTarget(app, source, log.service, credentials, fresh, timeoutSec);
    await sshRead(app, source, words, credentials, [0], fresh, undefined, undefined, undefined, { timeoutSec, logTarget: "read" });
  });
}
