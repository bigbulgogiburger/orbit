import { type App, newId } from "../core/app.ts";
import "./deploy-tunnel.ts";
import { all, one, run, tx } from "../core/db.ts";
import { audit } from "../core/audit.ts";
import { OrbitError } from "../core/errors.ts";
import { admit, registerContext, registerTickTask } from "../core/hooks.ts";
import { tickIntervalSec } from "../core/tick.ts";
import { notify } from "../notify/notify.ts";
import { canWork, getAgent } from "../org/agents.ts";
import { getProject } from "../org/projects.ts";
import { endRun, getRun, startRun, touchRun } from "../org/runs.ts";
import { bad, only, readWords } from "./commands.ts";
import { collect, errorsIn, errorsInMessages, hash } from "./group.ts";
import { diagnose } from "./operations.ts";
import { loadCredentials } from "./secrets.ts";
import { checkSetupName, ensureObserve, getSource, incidentFor, owner, recordRun, saveSource, sourceForProbe } from "./store.ts";
import { checkSshLogTarget, cloudRead, confirmHost, normalizeFingerprint, scanHost, SshLogTargetFailure, sshRead, TemplateReadError, templateRead } from "./transport.ts";
import { CliProblemError, type CliProblemCode, type RunOutcome, runOutcomeOf } from "./cli-guide.ts";
import { enabledTemplate } from "./template-card.ts";
import { PROBLEM_NEXT, connectionKeyPath, sourceProblemReason, type ProblemNext, type ReadResult, type Source } from "./types.ts";
import { advanceMetrics, metricPiece, readSshWithMetrics } from "./metrics.ts";
import { checkKeyFile } from "./key-file.ts";
import { admissionBlocked, inspectSshSteps, pendingProbeSteps, SSH_SETUP_LIMIT_MS, type SshProbe, waitForSsh } from "./probe.ts";

export * from "./store.ts";
export * from "./transport.ts";
export * from "./operations.ts";
export type * from "./types.ts";
export * from "./template.ts";
export * from "./template-card.ts";
export * from "./template-verify.ts";
export * from "./cli-guide.ts";

/** 모두 멈춤(ESTOP)으로 막힌 읽기(ORB-259) - 못 읽음이 아니라 멈춤. 못 읽음 알림을 보내지 않는다. */
export const STOPPED_TEXT = "모두 멈춤 중이에요. 하트비트에서 풀 수 있어요.";
/** 입장 검사 거절 - 코드를 detail 에 실어 ESTOP 을 '멈춤'으로 나눈다. */
const refused = (a: { code: string; reason: string }): OrbitError => new OrbitError("HOLD", `${a.code}: ${a.reason}`, { admission: a.code });
/** 알림 제목이 이미 '…: 못 읽음' 이라 본문 앞머리 '못 읽음 - ' 는 떼고 이유만(ORB-329 7 - 홈 경보·실행 줄의 ORB-317 과 같은 꼴). 원천의 problem 원문은 그대로. */
export const unreadableBody = (message: string): string => message.replace(/^못 읽음 [—-] /, ""); // GUARD:orb329-unreadable-body
/** 던진 곳이 붙인 다음 길(ORB-367) - 표지가 없거나 모르는 값이면 null(화면은 글 그대로 + 다시 읽기만). */
export function problemNextOf(e: unknown): ProblemNext | null {
  if (e instanceof CliProblemError) return null; // CLI 안내(설치·로그인·키)는 problemCode 가 따로 말한다
  const next = e instanceof OrbitError ? e.detail.next : undefined;
  return (PROBLEM_NEXT as readonly unknown[]).includes(next) ? next as ProblemNext : null;
}
function unreadable(app: App, s: Source, message: string, code: CliProblemCode | null = null, ran?: { templateId: string | null; outcome: RunOutcome },
  probe = false, failure?: unknown, fallbackNext: ProblemNext | null = null): Source {
  const current = getSource(app, s.id);
  if (!probe) delete current.metricState;
  current.status = "unreadable"; current.problem = message; current.problemCode = code;
  current.problemNext = problemNextOf(failure) ?? fallbackNext;
  // 원인과 그 원인을 낸 읽기의 키 경로를 함께 둔다(ORB-507) - 목록은 지금 키 경로와 같을 때만 키 권한 명령을 보인다.
  current.problemReason = sourceProblemReason(failure instanceof OrbitError ? failure.detail.reason : undefined);
  current.problemKeyPath = current.problemReason === "key-permissions" ? connectionKeyPath(s.connection) : null;
  current.catchingUp = false;
  const at = app.now().toISOString();
  if (!probe) current.lastAttemptAt = at; // 확인(probe)은 정기 읽기 일정을 밀지 않는다(ORB-259)
  if (ran) recordRun(current, { at, ...ran });
  saveSource(app, current);
  notify(app, { projectId: s.projectId, kind: "observe.unreadable", severity: "warn", title: `${s.name}: 못 읽음`, body: unreadableBody(message), ref: "#/observe", dedupeKey: `observe:${s.id}:${hash(message)}:${s.lastReadAt ?? "new"}` });
  return current;
}
/** 두뇌 없는 읽기의 비용 상태(ORB-223) - SSH 는 쓴 것 없음(0 이 확실), 클라우드 읽기는 클라우드 쪽 요금을 모른다(D-025). 실패해도 같다. */
const priceOf = (s: Source): "none" | "unpriced" => (s.connection.kind === "ssh" ? "none" : "unpriced");
/** 미확인 서버는 지문을 보여 주고 멈춘다. 사람이 본 지문(또는 미리 받은 지문)이 맞아야 읽는다. */
export async function connectSource(app: App, id: string, personId: string, input: Record<string, unknown>): Promise<Source & { readResult?: ReadResult }> {
  only(input, ["fingerprint", "expectedFingerprint", "read"]);
  if (input.read !== undefined && typeof input.read !== "boolean") return bad();
  if (input.fingerprint !== undefined && input.expectedFingerprint !== undefined) return bad();
  let s = getSource(app, id);
  if (s.connection.kind === "ssh") {
    if (input.fingerprint !== undefined) s = confirmHost(app, id, input.fingerprint, personId);
    else if (input.expectedFingerprint !== undefined || !s.hostKey) s = await scanHost(app, id, personId, input.expectedFingerprint);
    if (!s.hostKey) return s;
  }
  return readSource(app, id, input.read !== true);
}
/** 수치 감시의 기본 5분 지속을 관측할 수 있게 최대 1분 간격으로 읽는다. */
const intervalOf = (app: App, s: Source): number => {
  const heartbeat = getAgent(app, s.agentId).heartbeatSec;
  return Math.max(10, s.connection.kind === "ssh" && s.metrics?.enabled ? Math.min(60, heartbeat) : heartbeat) * 1000;
};
type FinishStep = "save-log" | "save-metrics";
type ProgressStep = SshProbe["steps"][number]["step"] | FinishStep;
type ProbeProgress = { step: ProgressStep; started: number; personId: string; retrying?: true };
const probeProgress = new WeakMap<App, Map<string, ProbeProgress>>();

export function sshProbeProgress(app: App, id: string, personId: string) {
  owner(app, personId);
  const progress = probeProgress.get(app)?.get(id);
  return progress?.personId === personId
    ? { step: progress.step, ms: Math.round(performance.now() - progress.started), ...(progress.retrying ? { retrying: true } : {}) }
    : { step: null, ms: 0 };
}

async function trackSshProgress<T>(app: App, id: string, personId: string, work: (onStep: (step: ProgressStep, retrying?: true) => void) => Promise<T>): Promise<T> {
  const active = probeProgress.get(app) ?? new Map<string, ProbeProgress>();
  probeProgress.set(app, active);
  let progress: ProbeProgress | undefined;
  try {
    return await work((step, retrying) => {
      if (retrying && progress?.step === step) progress.retrying = true;
      else {
        progress = { step, started: performance.now(), personId };
        active.set(id, progress);
      }
    });
  } finally {
    if (active.get(id) === progress) active.delete(id);
  }
}
export async function probeSshSource(app: App, id: string, personId: string, input: Record<string, unknown>) {
  owner(app, personId);
  only(input, ["steps", "read", "expectedFingerprint"]);
  if (input.read !== undefined && typeof input.read !== "boolean") return bad();
  if (getSource(app, id).connection.kind !== "ssh") return bad();
  const expected = input.expectedFingerprint === undefined ? null : normalizeFingerprint(input.expectedFingerprint);
  const steps = pendingProbeSteps();
  await trackSshProgress(app, id, personId, onStep => readSource(app, id, true, "human", { personId, read: input.read !== false, expected, steps, onStep }));
  return { steps };
}
export function finishSshSource(app: App, id: string, personId: string) {
  owner(app, personId);
  return trackSshProgress(app, id, personId, onStep => readSource(app, id, false, "human", undefined, onStep));
}
/** 읽은 뒤의 소스 - 끝까지 읽은 정기·지금 읽기(probe 아님)에만 readResult 를 붙인다. 실패·probe·이미 읽는 중에는 없다(모르는 수를 0 으로 말하지 않는다). */
export async function readSource(app: App, id: string, probe = false, trigger: "human" | "auto" = "human", sshProbe?: SshProbe,
  finishSetup?: (step: FinishStep) => void): Promise<Source & { readResult?: ReadResult }> {
  const s = probe ? sourceForProbe(app, id) : getSource(app, id);
  const connGen = s.connGen ?? 0;
  if (finishSetup && !s.setupPending) {
    if (s.connection.kind !== "ssh" || !s.hostKey || !s.lastReadAt) throw new OrbitError("HOLD", "서버 연결을 마친 기록이 없어요");
    return s;
  }
  if (s.setupPending && !sshProbe && (!finishSetup || !s.hostKey || !s.lastProbeAt || s.pendingHost)) {
    throw new OrbitError("HOLD", "서버를 확인하고 로그 읽기 시험을 끝내 주세요");
  }
  if (finishSetup) checkSetupName(app, s);
  const finishDeadline = finishSetup ? performance.now() + SSH_SETUP_LIMIT_MS : 0;
  const finishTimeout = () => new OrbitError("HOLD", "첫 읽기를 시간 안에 마치지 못했어요.", { reason: "timeout", next: "retry" });
  const remaining = () => {
    const ms = finishDeadline - performance.now();
    if (ms <= 0) throw finishTimeout();
    return ms;
  };
  const limits = finishSetup && { timeoutSec: () => {
    const sec = remaining() / 1000 - 6; // Windows process shutdown and exit confirmation.
    if (sec <= 0) throw finishTimeout();
    return Math.min(20, sec);
  } };
  let runId: string | null = null;
  let metricRead: ReturnType<typeof readSshWithMetrics>["metrics"] | undefined;
  // CLI evidence for the guidance (ORB-144): which version ran, and whether the CLI already answered.
  let templateId: string | null = null; let cliAnswered = false;
  try {
    tx(app.db, () => {
      const busy = one<{ busy_run: string | null }>(app.db, "SELECT busy_run FROM observe_sources WHERE id = ?", id)?.busy_run;
      if (busy && getRun(app, busy).status === "running") throw new OrbitError("CONFLICT", "이미 읽는 중이에요");
      if (getProject(app, s.projectId).archived || !canWork(getAgent(app, s.agentId))) throw new OrbitError("HOLD", "프로젝트 또는 모니터링 에이전트가 멈춰 있어요", { admission: "stopped" });
      const admission = admit(app, { kind: "observe", trigger: "auto", agentId: s.agentId, projectId: s.projectId });
      if (!admission.ok) throw refused(admission);
      // Metrics add four bounded SSH reads (and per-read authentication/ACL preparation).
      const leaseSec = !probe && s.connection.kind === "ssh" && s.metrics?.enabled ? 600 : 120;
      const r = startRun(app, { kind: !probe && trigger === "auto" ? "routine" : "manual", agentId: s.agentId, projectId: s.projectId,
        refs: { observe: true, sourceId: id, operation: probe ? "probe" : "read", trigger, connection: s.connection.kind, ...(probe && s.connection.kind === "ssh" ? { connGen } : {}) }, leaseSec });
      runId = r.id;
      run(app.db, "UPDATE observe_sources SET busy_run = ? WHERE id = ?", r.id, id);
    });
    const tpl = s.connection.kind === "cli-template" ? enabledTemplate(app, id) : undefined;
    const beforeRead = (): void => {
      if (finishSetup) remaining();
      const a = admit(app, { kind: "observe", trigger: "auto", agentId: s.agentId, projectId: s.projectId, runId });
      if (!a.ok) throw refused(a);
      if (s.connection.kind === "cli-template" && enabledTemplate(app, id).id !== tpl?.id) throw new OrbitError("HOLD", "못 읽음 - 켜진 템플릿이 바뀌었어요");
    };
    if (sshProbe) {
      sshProbe.expectedGen = connGen;
      await inspectSshSteps(app, s, sshProbe, () => {
        if (getProject(app, s.projectId).archived || !canWork(getAgent(app, s.agentId))) {
          throw new OrbitError("HOLD", "프로젝트 또는 모니터링 에이전트가 멈춰 있어요", { admission: "stopped" });
        }
        beforeRead();
      });
      const terminal = sshProbe.steps.find(step => step.state === "blocked" || step.state === "unknown");
      return tx(app.db, () => {
        const current = getSource(app, id);
        if (sshProbe.read && (!terminal || current.setupPending && current.lastProbeAt)) {
          current.lastProbeAt = terminal ? null : app.now().toISOString();
          saveSource(app, current);
        }
        endRun(app, runId!, { status: terminal ? "failed" : "succeeded", outcome: terminal ? "unreadable" : "observe-probed",
          ...(!terminal && sshProbe.read && !current.secretWritePending && (current.connGen ?? 0) === sshProbe.expectedGen
            ? { refs: { connGen: sshProbe.expectedGen, probeRead: true } } : {}),
          ...(terminal ? { error: terminal.reason } : {}), usage: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, costStatus: "none" });
        return current;
      });
    }
    s.lastAttemptAt = app.now().toISOString();
    templateId = tpl?.id ?? null;
    finishSetup?.("save-log");
    const checkKey = checkKeyFile(s.connection);
    await (finishSetup ? waitForSsh(checkKey, remaining()) : checkKey);
    const load = loadCredentials(app, s, tpl?.spec);
    const credentials = await (finishSetup ? waitForSsh(load, remaining()) : load);
    const events: { id: string; text: string; at: string; displayText?: string; legacyId?: string }[] = [];
    let catchingUp = false;
    const cursor = structuredClone(s.cursor);
    const clockedSsh = s.connection.kind === "ssh" &&
      s.connection.log.kind !== "tail";
    switch (s.connection.kind) {
    case "ssh": {
      const cmd = s.connection.log.kind === "tail" ? s.connection.log : {
        ...s.connection.log, since: cursor.since,
      };
      beforeRead();
      const logWords = readWords(cmd, true);
      if (cmd.kind === "journalctl") await checkSshLogTarget(app, s, cmd.service, credentials, beforeRead, limits ? limits.timeoutSec : undefined);
      const readStartedAt = app.now().getTime();
      let display: string | undefined;
      let prefixSince: string | undefined;
      const readLog = () => sshRead(app, s, logWords, credentials, [0], beforeRead, text => { display = text; }, undefined,
        since => { prefixSince = since; catchingUp = true; }, { ...(limits || {}), logTarget: "read" });
      const batch = !probe && s.metrics?.enabled ? readSshWithMetrics(app, s, credentials, beforeRead, readLog, limits) : undefined;
      metricRead = batch?.metrics;
      const raw = await (batch?.log ?? readLog());
      // Line windows let tail snapshots dedupe old occurrences while still detecting appended copies.
      const pieces = await errorsIn(raw, s, display, true);
      const occurrences = new Map<string, number>();
      const legacyOccurrences = new Map<string, number>();
      for (const e of pieces) {
        const key = e.cursorKey ?? e.eventKey;
        const occurrence = (occurrences.get(key) ?? 0) + 1;
        occurrences.set(key, occurrence);
        const legacyOccurrence = (legacyOccurrences.get(e.eventKey) ?? 0) + 1;
        legacyOccurrences.set(e.eventKey, legacyOccurrence);
        events.push({
          id: hash(`${key}:${occurrence}`),
          legacyId: hash(`${e.eventKey}:${legacyOccurrence}`),
          text: JSON.stringify(e),
          at: e.at ?? app.now().toISOString(),
        });
      }
      cursor.since = prefixSince ?? new Date(readStartedAt - 1000).toISOString();
      break;
    }
    case "cloudwatch": {
      const end = cursor.end ?? app.now().getTime();
      // One bounded page per tick. Persist pagination before advancing the time window.
      beforeRead();
      const display: string[] = [];
      const result = await cloudRead(app, s, credentials, { start: Date.parse(cursor.since), end, ...(cursor.token ? { token: cursor.token } : {}) }, beforeRead, text => { display.push(text); });
      cliAnswered = true;
      if (result.nextToken && result.nextToken === cursor.token) throw new OrbitError("HOLD", "못 읽음 - CloudWatch 페이지 커서가 나아가지 않아요");
      for (const [index, e] of result.events.entries()) events.push({ id: hash(e.eventId), text: e.message, at: new Date(e.timestamp).toISOString(), displayText: display[index] });
      if (result.nextToken) { cursor.token = result.nextToken; cursor.end = end; }
      else { delete cursor.token; delete cursor.end; cursor.since = new Date(end - 60_000).toISOString(); }
      break;
    }
    case "cli-template": {
      const end = app.now().getTime();
      // The first page's answer already proves the CLI ran and authenticated, even if a later page then fails (Codex delta7).
      const display: string[] = [];
      const read = await templateRead(app, s, tpl!, credentials, { start: cursor.since, end }, beforeRead, { response: () => { cliAnswered = true; }, parsed: async () => {} }, text => { display.push(text); });
      cliAnswered = true;
      events.push(...read.map((event, index) => ({ ...event, displayText: display[index] })));
      cursor.since = new Date(end - 60_000).toISOString();
      break;
    }
    default: throw new OrbitError("HOLD", "모르는 소스 종류");
    }
    const created: { workId: string; count: number; metric?: boolean }[] = [];
    // 읽기 결과 수(ORB-367) - 줄 수가 아니라 서로 다른 이슈 수. 겹침(다른 소스가 이미 센 줄)은 세지 않는다.
    const madeIds = new Set<string>(); const addedIds = new Set<string>();
    const tally = (c: { incident: { workItemId: string }; created: boolean; counted: boolean }): void => {
      if (c.created) madeIds.add(c.incident.workItemId); else if (c.counted) addedIds.add(c.incident.workItemId);
    };
    const issueIds = () => [...new Set([...madeIds, ...addedIds])];
    // Finish admission/ESTOP check before retaining data from an in-flight request.
    beforeRead();
    const pending: { piece: Awaited<ReturnType<typeof errorsIn>>[number]; at: string }[] = [];
    if (!probe) {
      const pageSeen = new Set(cursor.seen);
      const unseen = events.filter((e) => {
        if (clockedSsh && Date.parse(e.at) < Date.parse(s.cursor.since)) {
          return false;
        }
        if (pageSeen.has(e.id) || (e.legacyId !== undefined && pageSeen.has(e.legacyId))) return false;
        pageSeen.add(e.id);
        return true;
      });
      if (s.connection.kind === "cloudwatch" || s.connection.kind === "cli-template") pending.push(...await errorsInMessages(unseen, s));
      for (const e of unseen) {
        const pieces = s.connection.kind === "ssh" ? [JSON.parse(e.text) as Awaited<ReturnType<typeof errorsIn>>[number]] : [];
        for (const piece of pieces) pending.push({ piece, at: e.at });
        cursor.seen.push(e.id);
        if (s.connection.kind === "cloudwatch" || s.connection.kind === "cli-template" || clockedSsh) {
          cursor.seenTimes ??= {};
          cursor.seenTimes[e.id] = Date.parse(e.at);
        }
      }
      if (s.connection.kind === "cloudwatch" || s.connection.kind === "cli-template" || clockedSsh) {
        cursor.seenTimes = Object.fromEntries(
          Object.entries(cursor.seenTimes ?? {})
            .filter(([, time]) => time >= Date.parse(cursor.since)),
        );
        cursor.seen = Object.keys(cursor.seenTimes);
        if (cursor.seen.length > 20_000) {
          throw new OrbitError("HOLD", "못 읽음 - 겹침 창의 이벤트 상한(20000)을 넘었어요");
        }
      } else cursor.seen = cursor.seen.slice(-4000);
      s.cursor = cursor;
    }
    // A draft cannot be scheduled until its first read has finished, including any active metric reads.
    let setupMetrics: Awaited<typeof metricRead>;
    if (finishSetup && metricRead) {
      finishSetup("save-metrics");
      setupMetrics = await metricRead;
    }
    const current = getSource(app, id);
    const at = app.now().toISOString();
    // 확인(probe)은 연결만 본다 - 에러를 모으지 않으니 '마지막으로 읽은 때'·정기 읽기 일정을 바꾸지 않는다(ORB-259).
    if (probe) current.lastProbeAt = at;
    else { current.cursor = s.cursor; current.lastReadAt = at; current.lastAttemptAt = s.lastAttemptAt; }
    current.status = "ok"; current.problem = null; current.problemCode = null; current.problemNext = null; current.problemReason = null; current.problemKeyPath = null;
    // 저장 지문으로 읽기 전에 받아 둔 대조 지문만 지운다. 읽는 동안 새로 받은 지문은 보존한다.
    if (s.connection.kind === "ssh" && s.pendingHost && current.pendingHost?.fingerprint === s.pendingHost.fingerprint &&
      current.hostKey?.key === s.hostKey?.key) current.pendingHost = null;
    if (!probe) current.catchingUp = catchingUp;
    if (s.connection.kind !== "ssh") recordRun(current, { at, templateId, outcome: "ran" });
    const collectLog = () => {
      for (const e of pending) {
        const c = collect(app, s, e.piece, e.at, credentials.values);
        if (c.created || c.reopened) created.push({ workId: c.incident.workItemId, count: c.incident.count });
        tally(c);
      }
    };
    if (!finishSetup) {
      beforeRead();
      tx(app.db, () => {
        collectLog();
        saveSource(app, current);
        // 정기 읽기의 로그와 이슈는 독립 수치 읽기가 실패해도 보존한다.
        if (!probe) touchRun(app, runId!, { refs: { issueIds: issueIds() } });
      });
    }
    const metricOutcome = setupMetrics ?? (metricRead ? await metricRead : undefined);
    const metrics = metricOutcome?.sample;
    const metricFailed = metricOutcome !== undefined && metrics === undefined;
    const setupHostChanged = finishSetup && metricOutcome?.failure?.detail.next === "host-changed";
    if (metricFailed) beforeRead(); // admission/ESTOP failures still take the outer failure path
    const metricAt = app.now().toISOString();
    const tickMs = tickIntervalSec(app.env) * 1000;
    const readingInterval = Math.ceil(intervalOf(app, s) / tickMs) * tickMs;
    const latest = finishSetup ? current : getSource(app, id);
    const metricResult = metrics && s.metrics ? advanceMetrics(s.metrics, latest.metricState, metrics, metricAt, readingInterval) : undefined;
    if (metricResult) latest.metricState = metricResult.state;
    const metricProblem = metricOutcome?.failure?.message ?? "못 읽음 - 로그 수집은 완료했지만 서버 수치를 확인하지 못했어요";
    const summary = metricFailed ? "로그 읽기 완료 · 수치 읽기에 실패했어요" : catchingUp ? "밀린 로그 따라잡는 중" : metrics ? `고정 읽기 완료 · CPU ${metrics.cpu}% · 메모리 ${metrics.memory}% · 디스크 ${metrics.disk}%` : "고정 읽기 명령 완료";
    beforeRead();
    tx(app.db, () => {
      if (finishSetup) {
        checkSetupName(app, latest);
        collectLog();
        beforeRead();
        if (!setupHostChanged) delete latest.setupPending;
      }
      for (const name of metricResult?.exceeded ?? []) {
        const c = collect(app, s, metricPiece(s, name, metrics!, s.metrics!, metricAt), metricAt, credentials.values);
        if (c.created || c.reopened) created.push({ workId: c.incident.workItemId, count: c.incident.count, metric: true });
        tally(c);
      }
      saveSource(app, latest);
      if (finishSetup || metricResult?.exceeded.length) touchRun(app, runId!, { refs: { issueIds: issueIds() } });
      endRun(app, runId!, { status: metricFailed ? "failed" : "succeeded", outcome: metricFailed ? "unreadable" : probe ? "observe-probed" : "observed", summary,
        ...(probe && !metricFailed && s.connection.kind === "ssh" && !latest.secretWritePending && (latest.connGen ?? 0) === connGen
          ? { refs: { connGen, probeRead: true } } : {}),
        ...(metricFailed ? { error: metricProblem } : {}), usage: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, costStatus: priceOf(s) });
    });
    const result = metricFailed ? unreadable(app, latest, metricProblem, null, undefined, false, metricOutcome?.failure, "retry") : latest;
    for (const { workId, count, metric } of created) {
      notify(app, { projectId: s.projectId, kind: "observe.incident", severity: "warn", title: `${s.name}: ${metric ? "수치 초과" : "에러"} 이슈`, body: metric ? "수치와 임계값·담당 선택 근거를 이슈에서 보세요." : "가린 로그 조각과 담당 선택 근거를 이슈에서 보세요.", ref: `#/work/${workId}`, dedupeKey: `observe-work:${workId}:${count}` });
      if (s.autoDiagnose) await diagnose(app, workId, id, "auto");
    }
    const updated = [...addedIds].filter((w) => !madeIds.has(w)).length;
    if (setupHostChanged) throw new OrbitError("HOLD", "로그는 읽었어요. CPU · 메모리 · 디스크 수치는 읽지 못했어요.", {
      reason: "metrics-host-changed", next: "host-changed", created: madeIds.size, updated, issueIds: issueIds(),
    });
    if (probe || metricFailed) return result;
    // more: 밀린 로그를 따라잡는 중이거나 CloudWatch 의 다음 쪽이 남았다 - 이번 범위에 없다고 "새 에러 없음"이라 말하지 않게.
    const lines = s.connection.kind === "ssh" && s.connection.log.kind === "tail" ? s.connection.log.lines : undefined;
    return { ...result, readResult: { created: madeIds.size, updated, issueIds: issueIds(), more: catchingUp || !!result.cursor.token, ...(lines === undefined ? {} : { lines }) } };
  } catch (e) {
    // The verified log and failed metric run have already been recorded.
    if (finishSetup && e instanceof OrbitError && e.detail.reason === "metrics-host-changed") throw e;
    if (metricRead) await metricRead;
    if (sshProbe) {
      if (runId === null && e instanceof OrbitError && e.code === "HOLD") {
        admissionBlocked(sshProbe.steps[0]!, e.detail.admission);
        return s;
      }
      if (runId !== null) endRun(app, runId, { status: "failed", outcome: "unreadable", error: "probe-unverified", costStatus: "none" });
      throw e instanceof OrbitError && e.code === "CONFLICT" ? e : new OrbitError("HOLD", "연결 시험 결과를 확인하지 못했어요");
    }
    if (e instanceof OrbitError && e.code === "CONFLICT" && runId === null) {
      if (finishSetup) throw e;
      return getSource(app, id);
    }
    if (finishSetup && e instanceof OrbitError && e.code === "CONFLICT" && e.detail.field === "name") {
      endRun(app, runId!, { status: "failed", outcome: "unreadable", error: "setup-name-conflict", costStatus: "none" });
      throw e;
    }
    // Only fixed, trusted errors can be persisted. Never persist subprocess/vault exception text.
    const message = e instanceof OrbitError ? e.message : "못 읽음 - 소스 또는 인증 처리 실패";
    if (runId !== null) endRun(app, runId, { status: "failed", outcome: "unreadable", error: message, usage: { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }, costStatus: priceOf(s) });
    const code = e instanceof CliProblemError ? e.problem : e instanceof TemplateReadError ? e.problem ?? null : null;
    // A failure after the CLI answered (cursor, overlap cap, ESTOP) still proves the CLI ran and authenticated.
    const outcome = runOutcomeOf(e) ?? (cliAnswered ? "ran" : null);
    if (e instanceof OrbitError && e.detail.admission === "ESTOP") {
      const current = getSource(app, id);
      if (!probe) delete current.metricState;
      current.status = "stopped"; current.problem = STOPPED_TEXT; current.problemCode = null; current.problemNext = null; current.problemReason = null; current.problemKeyPath = null;
      const at = app.now().toISOString();
      if (!probe) current.lastAttemptAt = at;
      // CLI 가 이미 답한 뒤 멈췄으면 그 실행이 드러낸 것(인증 등)은 남긴다(ORB-144 와 같음).
      if (outcome && s.connection.kind !== "ssh") recordRun(current, { at, templateId, outcome });
      saveSource(app, current);
      return current;
    }
    const failure = unreadable(app, s, message, code, outcome && s.connection.kind !== "ssh" ? { templateId, outcome } : undefined, probe, e);
    if (finishSetup && e instanceof SshLogTargetFailure) throw e;
    if (finishSetup && e instanceof OrbitError && e.detail.reason === "timeout") throw finishTimeout();
    return failure;
  } finally {
    if (runId !== null) run(app.db, "UPDATE observe_sources SET busy_run = NULL WHERE id = ? AND busy_run = ?", id, runId);
  }
}
/** 서버 지문을 아직 확인하지 않은 ssh 원천(ORB-292 S50) - 정기 읽기를 돌리면 '못 읽음' 거짓 경보만 남는다. 사람이 지문을 확인하면 다음 틱부터 읽는다. */
const awaitingHostKey = (s: Source): boolean => s.connection.kind === "ssh" && !s.hostKey;
/** 다음 정기 읽기 시각(ORB-259·346) - 마지막 시도 + intervalOf. 정기 읽기 대상이 아니면 null. */
export function nextReadAt(app: App, s: Source): string | null {
  if (s.setupPending || awaitingHostKey(s)) return null;
  if (s.connection.kind === "cli-template" && !one(app.db, "SELECT 1 FROM observe_templates WHERE source_id = ? AND status = 'enabled'", s.id)) return null;
  const interval = intervalOf(app, s);
  const due = s.lastAttemptAt ? Date.parse(s.lastAttemptAt) + interval : app.now().getTime();
  return new Date(Math.max(due, app.now().getTime())).toISOString();
}
export async function observeTick(app: App): Promise<Source[]> {
  ensureObserve(app);
  const out: Source[] = [];
  // Enumerate identities only: parsing one broken source must not prevent the others from running.
  for (const { id } of all<{ id: string }>(app.db, "SELECT id FROM observe_sources ORDER BY id")) {
    let failure: string | null = null;
    try {
      const s = getSource(app, id); // Earlier reads may have yielded while this source was edited.
      // A blocked tick breaks continuity even when the next remote read is not due.
      if (s.metricState && !admit(app, { kind: "observe", trigger: "auto", agentId: s.agentId, projectId: s.projectId }).ok) {
        delete s.metricState;
        saveSource(app, s);
      }
      if (s.setupPending || awaitingHostKey(s)) continue;
      if (s.connection.kind === "cli-template" && !one(app.db, "SELECT 1 FROM observe_templates WHERE source_id = ? AND status = 'enabled'", s.id)) continue;
      const interval = intervalOf(app, s);
      if (s.lastAttemptAt && app.now().getTime() - Date.parse(s.lastAttemptAt) < interval) continue;
      out.push(await readSource(app, s.id, false, "auto"));
    } catch (e) {
      failure = e instanceof OrbitError ? e.code : "UNAVAILABLE";
    }
    try {
      tx(app.db, () => {
        const previous = one<{ tick_error: string | null }>(app.db, "SELECT tick_error FROM observe_sources WHERE id = ?", id);
        if (!previous || previous.tick_error === failure) return;
        run(app.db, "UPDATE observe_sources SET tick_error = ? WHERE id = ?", failure, id);
        if (failure === null) return;
        audit(app, "system", "observe.tick-failed", id, { code: failure });
        notify(app, { kind: "observe.unreadable", severity: "warn", title: "모니터링 소스 확인 실패",
          body: "소스 설정 또는 담당 에이전트를 확인하지 못했어요. 설정을 확인해 주세요.", ref: "#/observe", dedupeKey: `observe-tick:${id}:${newId("failure", app.now())}` });
      });
    } catch { /* An error-state write failure must not stop the remaining sources. */ }
  }
  return out;
}
registerTickTask("observe", (app) => observeTick(app).then(() => {}));
registerContext("observe", 35, (app, r) => {
  if (!r.workItemId) return [];
  const inc = incidentFor(app, r.workItemId);
  return inc ? [{ title: "운영 로그(자료)", body: `출처: ${inc.sourceIds.join(", ")}\n${inc.snippet}` }] : [];
});
