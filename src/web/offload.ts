// 웹의 무거운 읽기를 데몬 이벤트 루프 밖에서(ORB-48) - 카드 화면(cardState)·머지 게이트 판정(mergeGate)은 동기 git 을 여러 번 불러
// 요청 하나가 몇 초씩 데몬 전체(다른 요청·SSE·하트비트)를 멈췄다. 같은 함수를 일꾼 스레드(worker_threads)에서 돌리고 결과만 받는다.
// 일꾼은 DB 를 쓰지 않는다. 머지 게이트의 저장소 목록과 이슈 순서는 여기서 DB 를 읽어 넘긴다.
// 효력 경로(접수·적용·병합·사람 검토)는 일꾼을 쓰지 않고 지금처럼 새로 읽는다. 일꾼 정리가 확인된 경우만 같은 계산으로 복구한다.
import { availableParallelism } from "node:os";
import { AsyncResource } from "node:async_hooks";
import { Worker } from "node:worker_threads";
import type { App } from "../core/app.ts";
import { assertActive, runForAppTask, shutdownSignal } from "../core/drain.ts";
import { type ErrorCode, OrbitError } from "../core/errors.ts";
import { type GateRequest, type GateResult, mergeGate } from "../merge/gate.ts";
import { orderWaits } from "../org/order.ts";
import { getProject } from "../org/projects.ts";
import type { Assessment } from "../runner/card.ts";
import { gitStopConfirmed } from "../runner/git.ts";
import { type ContextOptions, type ContextResult, type RepoContext, readContext } from "../runner/context.ts";
import { type CardState, assessFor, cardState } from "./gitcards.ts";

/**
 * context(#55): 검사·리뷰가 처음 읽는 저장소 맥락(승인·head·base·patch-id - 동기 git 8~9번). 데몬의 실행 경로가 넘긴다.
 * assess(#55): 카드 발급 전의 증거 읽기(맥락 + 카드 화면) - 발급(쓰기)은 부른 쪽이 한다.
 */
export type Job =
  | { kind: "card"; path: string; head?: string; base?: string; reviewBrain?: string; reuse?: boolean }
  | { kind: "gate"; req: GateRequest }
  | { kind: "context"; opts: ContextOptions }
  | { kind: "assess"; path: string; head?: string; base?: string };
export type Task = Job & { id: number; home: string; nowMs: number };
/** code: Orbit 오류(OrbitError)일 때만 그 코드, 아니면 null(이름·스택으로 같은 꼴의 오류를 되살린다). */
export type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false; code: ErrorCode | null; name: string; message: string; stack: string; detail: Record<string, unknown> };

const SIZE = Math.max(1, Math.min(4, availableParallelism() - 2));
const WORKER = new URL(`./offload-worker${import.meta.url.endsWith(".ts") ? ".ts" : ".js"}`, import.meta.url);

/**
 * 일꾼 줄(#433). "read" 는 열어 둔 저장소 화면이 merge 버튼을 켜기 전에 기다리는 읽기(판정 · 그 화면의 카드)만 쓴다.
 * attention 의 저장소마다 카드 · 실행의 맥락 읽기 · 카드 발급 증거가 "shared" 일꾼을 다 채워도 그 뒤에 줄 서지 않게
 * (저장소 20개에서 판정 GET 이 그 뒤에서 가운데값 15초를 기다렸다). 같은 줄의 일꾼끼리만 일을 나눈다.
 */
export type Lane = "shared" | "read";
const LANE_SIZE: Readonly<Record<Lane, number>> = { shared: SIZE, read: 2 };

export type OffloadStop = { confirmed: boolean; forced: boolean };
/** job: 이 일꾼에 마지막으로 맡긴 일 종류(#523 진단 줄) - 아직 맡긴 일이 없으면 null. */
type Slot = { w: Worker; lane: Lane; busy: number; dead: boolean; answered: boolean; job: Job["kind"] | null; stop?: { ack: (confirmed: boolean) => void; done: Promise<OffloadStop> } };
type Wait = { slot: Slot; job: Job["kind"]; finish: (reply?: Reply) => void; off: () => void };
const pool: Slot[] = [];
const waiting = new Map<number, Wait>();
let seq = 0;
/** 일꾼이 한 번도 답하지 못하고 연달아 죽으면 이 프로세스에서는 일꾼을 쓰지 않는다. */
let crashes = 0;
const MAX_CRASHES = 3;

/** 이 프로세스에서 지금 일꾼을 쓰는가(시험·진단용). */
export const offloadEnabled = (): boolean => crashes < MAX_CRASHES;

/** 같은 계산을 이 스레드에서 - 일꾼이 없을 때의 길이자 일꾼(offload-worker.ts)이 그대로 부르는 정의. */
export async function inline(app: App, j: Job): Promise<unknown> {
  switch (j.kind) {
    case "card":
      return (await cardState(app, j.path, j.head, j.base, j.reviewBrain, j.reuse));
    case "gate":
      return (await mergeGate(app, j.req));
    case "context":
      return (await readContext(j.opts));
    case "assess":
      return (await assessFor(app, j.path, j.head, j.base));
  }
}

/** 일꾼에서 난 오류를 답으로 - Orbit 오류만 코드째 보낸다(파일 오류 EPERM 등의 code 는 Orbit 오류 코드가 아니다). 나머지는 이름·스택만. */
export function errorReply(id: number, e: unknown): Extract<Reply, { ok: false }> {
  const x = e instanceof Error ? e : new Error(String(e));
  const base = { id, ok: false as const, name: x.name, message: x.message, stack: x.stack ?? "" };
  return e instanceof OrbitError ? { ...base, code: e.code, detail: e.detail } : { ...base, code: null, detail: {} };
}

/** 일꾼이 보낸 오류를 이 스레드에서 같은 꼴로 - Orbit 오류는 코드째, JSON 읽기 오류(SyntaxError)는 그 종류로(서버가 400 으로 본다), 나머지는 이름·스택을 지닌 Error. */
export function revive(r: Extract<Reply, { ok: false }>): Error {
  const e = r.code !== null ? new OrbitError(r.code, r.message, r.detail) : r.name === "SyntaxError" ? new SyntaxError(r.message) : new Error(r.message);
  if (r.code === null && e.name !== r.name) e.name = r.name;
  if (r.stack !== "") e.stack = r.stack;
  return e;
}

function settle(w: Wait): void {
  w.off();
  w.slot.busy--;
  if (w.slot.busy === 0) w.slot.w.unref();
}

/**
 * 일꾼이 답 없이 끝났거나(exit · error) 정리를 확인 못 했다고 답했을 때(reply) 데몬 출력에 남길 한 줄(#523).
 * 왜 끝났는지 가를 칸만 고정 key=value 로 싣는다 - 메시지 · 스택 · 홈 · 저장소 경로는 싣지 않는다. 이름 · 코드는 식별자 꼴일 때만, 그 밖은 "-".
 */
export function offloadDiagnostic(x: { event: "exit" | "error" | "reply"; lane: Lane; job: Job["kind"] | null; exitCode?: number; name?: string; code?: string; answered: boolean; busy: number; crashes: number }): string {
  const name = x.name !== undefined && /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/.test(x.name) ? x.name : "-";
  const code = x.code !== undefined && /^[A-Z][A-Z0-9_]{1,63}$/.test(x.code) ? x.code : "-";
  const exit = Number.isInteger(x.exitCode) ? String(x.exitCode) : "-";
  return `[orbit offload] event=${x.event} exit=${exit} name=${name} code=${code} lane=${x.lane} job=${x.job ?? "-"} answered=${x.answered} busy=${x.busy} crashes=${x.crashes}`;
}

const stopUnknown = (forced: boolean): OrbitError => new OrbitError("UNAVAILABLE", "WORKER_STOP_UNCONFIRMED: 일꾼의 Git 프로세스 트리 종료를 확인하지 못했어요", { stopConfirmed: false, forced });

function finishSlot(s: Slot, result: OffloadStop): void {
  for (const [id, x] of [...waiting]) {
    if (x.slot !== s) continue;
    waiting.delete(id);
    settle(x);
    x.finish(result.confirmed ? undefined : errorReply(id, stopUnknown(result.forced)));
  }
}

/** 먼저 취소를 전달해 Git 트리 정리를 기다린다. 응답 상한/스레드 종료 상한을 넘기면 모름으로 남긴다. */
function stopSlot(s: Slot, countCrash = true): Promise<OffloadStop> {
  if (s.stop !== undefined) return s.stop.done;
  s.dead = true;
  if (countCrash && !s.answered) crashes++;
  const stop = { ack: (_confirmed: boolean): void => {}, done: Promise.resolve<OffloadStop>({ confirmed: false, forced: true }) };
  s.stop = stop;
  stop.done = (async () => {
    let timer: NodeJS.Timeout | undefined;
    const confirmed = await new Promise<boolean>(done => {
      stop.ack = done;
      timer = setTimeout(() => done(false), 8000);
      try { s.w.postMessage({ control: "stop" }); } catch { done(false); }
    });
    clearTimeout(timer);
    const exited = await Promise.race([
      s.w.terminate().then(() => true, () => false),
      new Promise<boolean>(done => { timer = setTimeout(() => done(false), 1000); }),
    ]);
    clearTimeout(timer);
    const result = { confirmed: confirmed && exited, forced: !confirmed || !exited };
    finishSlot(s, result);
    return result;
  })();
  return stop.done;
}

function spawnSlot(lane: Lane): Slot | null {
  let w: Worker;
  try {
    w = new Worker(WORKER);
  } catch {
    crashes = MAX_CRASHES;
    return null;
  }
  const s: Slot = { w, lane, busy: 0, dead: false, answered: false, job: null };
  w.unref();
  w.on("message", (r: (Reply & { stopConfirmed?: boolean }) | { control: "stopped"; confirmed: boolean }) => {
    if ("control" in r) { s.stop?.ack(r.confirmed); return; }
    if (s.stop !== undefined) return;
    const x = waiting.get(r.id);
    if (x === undefined) return;
    waiting.delete(r.id);
    settle(x);
    s.answered = true;
    crashes = 0;
    if (r.stopConfirmed === false) process.stderr.write(offloadDiagnostic({ event: "reply", lane: s.lane, job: x.job, answered: s.answered, busy: s.busy, crashes }) + "\n"); // GUARD:orb523-log-reply
    x.finish(r.stopConfirmed === false ? errorReply(r.id, stopUnknown(false)) : r);
  });
  const down = (): void => {
    if (s.stop !== undefined) { s.stop.ack(false); return; }
    if (s.dead) return;
    s.dead = true;
    if (!s.answered) crashes++;
    // 갑자기 죽은 스레드만으로는 자식의 끝을 알 수 없다. 모르는 일을 성공적인 복구로 바꾸지 않는다.
    finishSlot(s, { confirmed: false, forced: true });
  };
  // 의도한 정지(stopSlot)가 아닌 끝만 사건마다 한 줄 남긴다(#523) - error 다음 exit 이 와도 두 줄, 종료 코드를 잃지 않게.
  w.on("error", (e: unknown) => {
    if (s.stop === undefined) {
      const x = typeof e === "object" && e !== null ? e as { name?: unknown; code?: unknown } : {};
      const name = typeof x.name === "string" ? x.name : undefined, code = typeof x.code === "string" ? x.code : undefined;
      process.stderr.write(offloadDiagnostic({ event: "error", lane: s.lane, job: s.job, name, code, answered: s.answered, busy: s.busy, crashes }) + "\n"); // GUARD:orb523-log-error
    }
    down();
  });
  w.on("exit", (code: number) => {
    if (s.stop === undefined) {
      process.stderr.write(offloadDiagnostic({ event: "exit", lane: s.lane, job: s.job, exitCode: code, answered: s.answered, busy: s.busy, crashes }) + "\n"); // GUARD:orb523-log
    }
    down();
  });
  pool.push(s);
  return s;
}

function pick(lane: Lane): Slot | null {
  for (let i = pool.length - 1; i >= 0; i--) if (pool[i]?.dead === true) pool.splice(i, 1);
  const mine = pool.filter((s) => s.lane === lane);
  const idle = mine.find((s) => s.busy === 0);
  if (idle !== undefined) return idle;
  if (mine.length < LANE_SIZE[lane]) return spawnSlot(lane);
  return mine.reduce((a, b) => (a.busy <= b.busy ? a : b));
}

async function run<T>(app: App, j: Job, lane: Lane = "shared"): Promise<T> {
  assertActive(app);
  const s = offloadEnabled() ? pick(lane) : null;
  if (s === null) {
    const value = await runForAppTask(app, async signal => {
      const value = await inline(app, j);
      if (!gitStopConfirmed(signal)) throw stopUnknown(false);
      return value;
    });
    assertActive(app);
    return value as T;
  }
  const task: Task = { ...j, id: ++seq, home: app.home, nowMs: app.now().getTime() };
  return new Promise<T>((ok, bad) => {
    const signal = shutdownSignal(app);
    const abort = (): void => {
      const x = waiting.get(task.id);
      if (x === undefined) return;
      // 같은 슬롯의 다른 앱은 정리를 확인한 뒤 자기 ALS 문맥에서 복구한다. 취소한 앱은 다시 시작하지 않는다.
      void stopSlot(s, false);
    };
    // 공용 worker의 리스너 문맥이 아니라 이 일을 제출한 호출의 ALS 문맥에서 복구·응답한다.
    const finish = AsyncResource.bind(async (reply?: Reply): Promise<void> => {
      try {
        if (reply !== undefined && !reply.ok && reply.detail.stopConfirmed === false) throw revive(reply);
        assertActive(app);
        if (reply === undefined) {
          const value = await runForAppTask(app, async signal => {
            const value = await inline(app, task);
            if (!gitStopConfirmed(signal)) throw stopUnknown(false);
            return value;
          });
          assertActive(app);
          ok(value as T);
        }
        else if (reply.ok) ok(reply.value as T);
        else bad(revive(reply));
      } catch (e) { bad(e as Error); }
    });
    waiting.set(task.id, { slot: s, job: j.kind, finish, off: () => signal.removeEventListener("abort", abort) });
    signal.addEventListener("abort", abort, { once: true });
    s.busy++;
    s.job = j.kind;
    s.w.ref();
    s.w.postMessage(task);
  });
}

/** 시험용: 정리 확인 후 끝낸 일만 같은 계산으로 복구한다. 확인 못 한 종료는 호출자에게도 모름으로 돌려준다. */
export async function terminateOffload(): Promise<OffloadStop> {
  const results = await Promise.all(pool.filter(s => !s.dead || s.stop !== undefined).map(s => stopSlot(s)));
  return { confirmed: results.every(r => r.confirmed), forced: results.some(r => r.forced) };
}

/** cardState 를 일꾼 스레드에서. lane: 저장소 화면이 merge 버튼 전에 기다리는 카드 읽기만 "read"(#433). */
export function cardStateOff(app: App, path: string, head?: string, base?: string, reviewBrain?: string, reuse?: boolean, lane: Lane = "shared"): Promise<CardState> {
  return run<CardState>(app, { kind: "card", path, head, base, reviewBrain, reuse }, lane);
}

/** readContext 를 일꾼 스레드에서(#55) - runCheck·runReview 의 readContext 칸에 넘긴다. 결과는 같은 함수의 값이다. */
export function readContextOff(app: App, opts: ContextOptions): Promise<ContextResult> {
  return run<ContextResult>(app, { kind: "context", opts });
}

/** 카드 발급 전 증거 읽기(assessFor)를 일꾼 스레드에서(#55) - issueGitCardOff 가 쓴다. */
export function assessOff(app: App, path: string, head?: string, base?: string): Promise<{ ctx: RepoContext; a: Assessment }> {
  return run<{ ctx: RepoContext; a: Assessment }>(app, { kind: "assess", path, head, base });
}

/** mergeGate 를 일꾼 스레드에서(판정 읽기 줄 "read", #433) - 저장소 목록과 기다리는 이슈는 DB 에서 읽어 넘긴다. */
export function mergeGateOff(app: App, req: GateRequest): Promise<GateResult> {
  const projectRepos = req.projectRepos ?? getProject(app, req.projectId).repos.map((r) => r.rootCommit);
  const waitsByRoot = Object.fromEntries(projectRepos.flatMap((root) => {
    try {
      return [[root, orderWaits(app, req.projectId, root)] as const];
    } catch {
      return []; // 읽지 못한 저장소의 키는 비워 둔다. 일꾼은 그 저장소를 ORDER_UNKNOWN 으로 본다.
    }
  }));
  return run<GateResult>(app, { kind: "gate", req: { ...req, projectRepos, orderWaits: waitsByRoot } }, "read");
}
