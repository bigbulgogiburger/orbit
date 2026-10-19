// 웹의 무거운 읽기를 데몬 이벤트 루프 밖에서(ORB-48) — 카드 화면(cardState)·머지 게이트 판정(mergeGate)은 동기 git 을 여러 번 불러
// 요청 하나가 몇 초씩 데몬 전체(다른 요청·SSE·하트비트)를 멈췄다. 같은 함수를 일꾼 스레드(worker_threads)에서 돌리고 결과만 받는다.
// 두 함수는 DB 를 쓰지 않는다(설정 폴더·시계·git·파일만) — 머지 게이트의 "이 프로젝트의 저장소인가"는 여기서 DB 를 읽어 projectRepos 로 넘긴다.
// 효력 경로(접수·적용·병합·사람 검토)는 일꾼을 쓰지 않고 지금처럼 새로 읽는다. 일꾼을 못 띄우거나 일꾼이 죽으면 같은 계산을 여기서 그대로 한다(결과는 같다).
import { availableParallelism } from "node:os";
import { AsyncResource } from "node:async_hooks";
import { Worker } from "node:worker_threads";
import type { App } from "../core/app.ts";
import { assertActive, shutdownSignal } from "../core/drain.ts";
import { type ErrorCode, OrbitError } from "../core/errors.ts";
import { type GateRequest, type GateResult, mergeGate } from "../merge/gate.ts";
import { getProject } from "../org/projects.ts";
import type { Assessment } from "../runner/card.ts";
import { type ContextOptions, type ContextResult, type RepoContext, readContext } from "../runner/context.ts";
import { type CardState, assessFor, cardState } from "./gitcards.ts";

/**
 * context(#55): 검사·리뷰가 처음 읽는 저장소 맥락(승인·head·base·patch-id — 동기 git 8~9번). 데몬의 실행 경로가 넘긴다.
 * assess(#55): 카드 발급 전의 증거 읽기(맥락 + 카드 화면) — 발급(쓰기)은 부른 쪽이 한다.
 */
export type Job =
  | { kind: "card"; path: string; head?: string; base?: string; reviewBrain?: string }
  | { kind: "gate"; req: GateRequest }
  | { kind: "context"; opts: ContextOptions }
  | { kind: "assess"; path: string; head?: string; base?: string };
export type Task = Job & { id: number; home: string; nowMs: number };
/** code: Orbit 오류(OrbitError)일 때만 그 코드, 아니면 null(이름·스택으로 같은 꼴의 오류를 되살린다). */
export type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false; code: ErrorCode | null; name: string; message: string; stack: string; detail: Record<string, unknown> };

const SIZE = Math.max(1, Math.min(4, availableParallelism() - 2));
const WORKER = new URL(`./offload-worker${import.meta.url.endsWith(".ts") ? ".ts" : ".js"}`, import.meta.url);

type Slot = { w: Worker; busy: number; dead: boolean; answered: boolean };
type Wait = { slot: Slot; finish: (reply?: Reply) => void; off: () => void };
const pool: Slot[] = [];
const waiting = new Map<number, Wait>();
let seq = 0;
/** 일꾼이 한 번도 답하지 못하고 연달아 죽으면 이 프로세스에서는 일꾼을 쓰지 않는다. */
let crashes = 0;
const MAX_CRASHES = 3;

/** 이 프로세스에서 지금 일꾼을 쓰는가(시험·진단용). */
export const offloadEnabled = (): boolean => crashes < MAX_CRASHES;

/** 같은 계산을 이 스레드에서 — 일꾼이 없을 때의 길이자 일꾼(offload-worker.ts)이 그대로 부르는 정의. */
export function inline(app: App, j: Job): unknown {
  switch (j.kind) {
    case "card":
      return cardState(app, j.path, j.head, j.base, j.reviewBrain);
    case "gate":
      return mergeGate(app, j.req);
    case "context":
      return readContext(j.opts);
    case "assess":
      return assessFor(app, j.path, j.head, j.base);
  }
}

/** 일꾼에서 난 오류를 답으로 — Orbit 오류만 코드째 보낸다(파일 오류 EPERM 등의 code 는 Orbit 오류 코드가 아니다). 나머지는 이름·스택만. */
export function errorReply(id: number, e: unknown): Extract<Reply, { ok: false }> {
  const x = e instanceof Error ? e : new Error(String(e));
  const base = { id, ok: false as const, name: x.name, message: x.message, stack: x.stack ?? "" };
  return e instanceof OrbitError ? { ...base, code: e.code, detail: e.detail } : { ...base, code: null, detail: {} };
}

/** 일꾼이 보낸 오류를 이 스레드에서 같은 꼴로 — Orbit 오류는 코드째, JSON 읽기 오류(SyntaxError)는 그 종류로(서버가 400 으로 본다), 나머지는 이름·스택을 지닌 Error. */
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

function spawnSlot(): Slot | null {
  let w: Worker;
  try {
    w = new Worker(WORKER);
  } catch {
    crashes = MAX_CRASHES;
    return null;
  }
  const s: Slot = { w, busy: 0, dead: false, answered: false };
  w.unref();
  w.on("message", (r: Reply) => {
    const x = waiting.get(r.id);
    if (x === undefined) return;
    waiting.delete(r.id);
    settle(x);
    s.answered = true;
    crashes = 0;
    x.finish(r);
  });
  const down = (): void => {
    if (s.dead) return;
    s.dead = true;
    if (!s.answered) crashes++;
    // 죽은 일꾼에 맡긴 일은 여기서 같은 계산으로 끝낸다 — 일꾼은 속도를 위한 것이지 판정을 바꾸지 않는다.
    for (const [id, x] of [...waiting]) {
      if (x.slot !== s) continue;
      waiting.delete(id);
      settle(x);
      x.finish();
    }
  };
  w.on("error", down);
  w.on("exit", down);
  pool.push(s);
  return s;
}

function pick(): Slot | null {
  for (let i = pool.length - 1; i >= 0; i--) if (pool[i]?.dead === true) pool.splice(i, 1);
  const idle = pool.find((s) => s.busy === 0);
  if (idle !== undefined) return idle;
  if (pool.length < SIZE) return spawnSlot();
  return pool.reduce((a, b) => (a.busy <= b.busy ? a : b));
}

function run<T>(app: App, j: Job): Promise<T> {
  assertActive(app);
  const s = offloadEnabled() ? pick() : null;
  if (s === null) return new Promise((ok) => ok(inline(app, j) as T));
  const task: Task = { ...j, id: ++seq, home: app.home, nowMs: app.now().getTime() };
  return new Promise<T>((ok, bad) => {
    const signal = shutdownSignal(app);
    const abort = (): void => {
      const x = waiting.get(task.id);
      if (x === undefined) return;
      waiting.delete(task.id);
      settle(x);
      // 중단한 계산은 inline 으로 다시 실행하지 않는다. 같은 앱의 마지막 일이 빠지면 worker 도 끝낸다.
      if (s.busy === 0) {
        s.dead = true;
        // 종료 대기가 계산뿐 아니라 worker의 실제 끝도 포함하게 한다.
        void s.w.terminate().then(() => bad(signal.reason), () => bad(signal.reason));
      } else bad(signal.reason);
    };
    // 공용 worker의 리스너 문맥이 아니라 이 일을 제출한 호출의 ALS 문맥에서 복구·응답한다.
    const finish = AsyncResource.bind((reply?: Reply): void => {
      try {
        assertActive(app);
        if (reply === undefined) ok(inline(app, task) as T);
        else if (reply.ok) ok(reply.value as T);
        else bad(revive(reply));
      } catch (e) { bad(e as Error); }
    });
    waiting.set(task.id, { slot: s, finish, off: () => signal.removeEventListener("abort", abort) });
    signal.addEventListener("abort", abort, { once: true });
    s.busy++;
    s.w.ref();
    s.w.postMessage(task);
  });
}

/** 시험용: 지금 일꾼을 모두 끝낸다 — 일꾼이 죽은 것과 같고, 맡긴 일은 이 스레드에서 같은 계산으로 끝난다. */
export async function terminateOffload(): Promise<void> {
  await Promise.all(pool.map((s) => s.w.terminate()));
}

/** cardState 를 일꾼 스레드에서. */
export function cardStateOff(app: App, path: string, head?: string, base?: string, reviewBrain?: string): Promise<CardState> {
  return run<CardState>(app, { kind: "card", path, head, base, reviewBrain });
}

/** readContext 를 일꾼 스레드에서(#55) — runCheck·runReview 의 readContext 칸에 넘긴다. 결과는 같은 함수의 값이다. */
export function readContextOff(app: App, opts: ContextOptions): Promise<ContextResult> {
  return run<ContextResult>(app, { kind: "context", opts });
}

/** 카드 발급 전 증거 읽기(assessFor)를 일꾼 스레드에서(#55) — issueGitCardOff 가 쓴다. */
export function assessOff(app: App, path: string, head?: string, base?: string): Promise<{ ctx: RepoContext; a: Assessment }> {
  return run<{ ctx: RepoContext; a: Assessment }>(app, { kind: "assess", path, head, base });
}

/** mergeGate 를 일꾼 스레드에서 — 프로젝트의 저장소 목록은 여기서(DB) 읽어 넘긴다. */
export function mergeGateOff(app: App, req: GateRequest): Promise<GateResult> {
  const projectRepos = req.projectRepos ?? getProject(app, req.projectId).repos.map((r) => r.rootCommit);
  return run<GateResult>(app, { kind: "gate", req: { ...req, projectRepos } });
}
