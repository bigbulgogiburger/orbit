// ORB-523 R6 - 일꾼 스레드가 답 없이 끝나면(exit · error) 또는 정리를 확인 못 했다고 답하면(stopConfirmed: false) 데몬 출력(stderr)에
// 고정 꼴 진단 한 줄 "[orbit offload] …" 을 남긴다. 왜 끝났는지 가를 칸(event · exit · name · code · lane · job · answered)만 싣고
// 메시지 · 스택 · 홈 경로는 싣지 않는다. 거절은 지금처럼 WORKER_STOP_UNCONFIRMED(UNAVAILABLE, 서버 글 원문 그대로)다.
// 일꾼 죽이기는 offload-cancel-r1.test.ts 의 Worker Proxy + preload 꼴 - 제품 소스는 고치지 않고 일꾼 스레드 안의 받는 쪽만 바꾼다.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import workerThreads from "node:worker_threads";
import test, { after } from "node:test";
import { OrbitError } from "../../src/core/errors.ts";
import * as offload from "../../src/web/offload.ts";
import { assessOff, cardStateOff, offloadEnabled, terminateOffload } from "../../src/web/offload.ts";
import { tmp } from "../runner/helpers.ts";
import { cleanup, memApp } from "./helpers.ts";

after(async () => { await terminateOffload(); await cleanup(); });

/** offload.ts:91 의 서버 글 - 말투 때문에 바꾸지 않는다(#436). */
const SERVER_TEXT = "WORKER_STOP_UNCONFIRMED: 일꾼의 Git 프로세스 트리 종료를 확인하지 못했어요";
const SECRET = "비밀-메시지-ORB523";
const delay = (ms: number) => new Promise(r => setTimeout(r, ms));

type Mode = "exit" | "error" | "reply" | "mixed";

/**
 * 일꾼 스레드 안에서만 받는 쪽을 바꾼다: 일 메시지가 오면 exit → process.exit(7), error → 메시지에 홈 경로 · 비밀 글을 담은 RangeError(code ERR_FAKE_DOWN)를 던짐,
 * reply → 계산 없이 stopConfirmed: false 로 답함. 정지(control) 메시지는 진짜 받는 쪽으로 그대로 보낸다. 진짜 계산(git)은 시작하지 않는다.
 */
function preloadFor(dir: string, mode: Mode, home: string): string {
  const file = join(dir, `preload-${mode}.mjs`);
  const fail = `const e=new RangeError(${JSON.stringify(`${home} ${SECRET}`)});e.code='ERR_FAKE_DOWN';throw e;`;
  const mixed = "if(m.kind==='card'){card=m.id;return;}if(card!==undefined){parentPort.postMessage({id:card,ok:true,value:null,stopConfirmed:false});card=undefined;}parentPort.postMessage({id:m.id,ok:true,value:null});";
  const act = mode === "exit" ? "process.exit(7);" : mode === "error" ? fail : mode === "mixed" ? mixed : "parentPort.postMessage({id:m.id,ok:true,value:null,stopConfirmed:false});return;";
  writeFileSync(file, `import{isMainThread,parentPort}from'node:worker_threads';if(!isMainThread){let card;const on=parentPort.on.bind(parentPort);parentPort.on=(ev,fn)=>on(ev,ev!=='message'?fn:(m)=>{if(m&&typeof m==='object'&&'control' in m)return fn(m);${act}});}`);
  return file;
}

/** 실제 cardStateOff 길로 일 하나를 맡기고, 일꾼이 그 일을 받자마자 mode 대로 끝나게 한다. stderr 의 [orbit offload] 줄을 모은다. */
async function downWith(mode: Mode, want: number) {
  await terminateOffload(); // 살아 있는 일꾼이 있으면 그 일꾼이 받아 Proxy · preload 를 타지 않는다
  assert.equal(offloadEnabled(), true, "시험 전제: 일꾼이 켜져 있다(답 못 한 죽음이 3번 쌓이면 이 스레드에서 계산해 헛통과한다)");
  const dir = tmp("orbit-523-");
  const app = memApp();
  const preload = preloadFor(dir, mode, app.home);
  const Original = workerThreads.Worker;
  let spawned = 0;
  workerThreads.Worker = new Proxy(Original, {
    construct(Target, args: ConstructorParameters<typeof Original>) {
      spawned++;
      return new Target(args[0], { ...args[1], execArgv: ["--import", "tsx", "--import", pathToFileURL(preload).href] });
    },
  });
  syncBuiltinESMExports();
  const lines: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
    const s = String(chunk);
    if (s.includes("[orbit offload]")) { lines.push(s); return true; }
    return (write as (...a: unknown[]) => boolean).call(process.stderr, chunk, ...rest);
  }) as typeof process.stderr.write;
  try {
    const pending = cardStateOff(app, dir).then(() => null, (e: unknown) => e);
    // shared 슬롯은 최대 4개라 이 제출들이 끝나기 전에 card 슬롯도 assess 를 받아요.
    if (mode === "mixed") await Promise.all(Array.from({ length: 4 }, () => assessOff(app, dir)));
    const error = await pending;
    const end = Date.now() + 10_000;
    while (lines.length < want && Date.now() < end) await delay(20);
    await delay(200); // 더 오는 줄이 없는지
    return { error, lines: [...lines], spawned, home: app.home, dir };
  } finally {
    process.stderr.write = write;
    workerThreads.Worker = Original;
    syncBuiltinESMExports();
  }
}

/** 한 줄 꼴: 머리 "[orbit offload] ", 끝 줄바꿈 하나, 홈 · 저장소 경로 · 메시지 없음. */
function assertOneLine(line: string, home: string, dir: string): void {
  assert.match(line, /^\[orbit offload\] [^\r\n]+\n$/, `한 줄 꼴이 아니다: ${JSON.stringify(line)}`);
  assert.equal(line.includes(home), false, "진단 줄에 홈 경로가 실렸다");
  assert.equal(line.includes(dir), false, "진단 줄에 저장소 경로가 실렸다");
  assert.equal(line.includes(SECRET), false, "진단 줄에 오류 메시지가 실렸다");
  assert.equal(/\bat\s+\S+\s+\(|stack/i.test(line), false, "진단 줄에 스택이 실렸다");
}

function assertServerText(error: unknown, forced: boolean): void {
  assert.ok(error instanceof OrbitError, `거절이 Orbit 오류가 아니다: ${String(error)}`);
  assert.equal(error.code, "UNAVAILABLE", "503(UNAVAILABLE)이 아니다");
  assert.equal(error.message, SERVER_TEXT, "서버 글 원문이 바뀌었다(#436)");
  assert.deepEqual(error.detail, { stopConfirmed: false, forced }, "fail-closed 표지(stopConfirmed: false)가 바뀌었다");
}

test("ORB-523 D7 offloadDiagnostic: 고정 key=value 한 줄 - 이름 · 코드는 식별자 꼴만, 메시지 · 경로 · 줄바꿈은 싣지 않는다", () => {
  const diag = offload.offloadDiagnostic;
  assert.equal(typeof diag, "function", "offloadDiagnostic 이 없다");
  const ok = diag({ event: "error", lane: "read", job: "gate", name: "RangeError", code: "ERR_WORKER_OUT_OF_MEMORY", answered: true, busy: 2, crashes: 1 });
  assert.equal(ok, "[orbit offload] event=error exit=- name=RangeError code=ERR_WORKER_OUT_OF_MEMORY lane=read job=gate answered=true busy=2 crashes=1");
  const bad = diag({ event: "error", lane: "shared", job: null, name: "Error: /home/u/.orbit 열쇠\n두 번째 줄", code: "enoent /home/u", answered: false, busy: 1, crashes: 0 });
  assert.equal(bad, "[orbit offload] event=error exit=- name=- code=- lane=shared job=- answered=false busy=1 crashes=0");
  assert.equal(diag({ event: "exit", lane: "shared", job: "card", exitCode: 7, answered: false, busy: 1, crashes: 0 }), "[orbit offload] event=exit exit=7 name=- code=- lane=shared job=card answered=false busy=1 crashes=0");
  assert.equal(diag({ event: "reply", lane: "shared", job: "context", answered: true, busy: 0, crashes: 0 }), "[orbit offload] event=reply exit=- name=- code=- lane=shared job=context answered=true busy=0 crashes=0");
});

test("ORB-523 D7 일꾼이 답 전에 process.exit(7) - 거절은 WORKER_STOP_UNCONFIRMED 그대로, stderr 에 event=exit · exit=7 · job=card · answered=false 한 줄", async () => {
  const r = await downWith("exit", 1);
  assert.equal(r.spawned, 1, "시험 전제: 가짜 일꾼 하나가 떴다");
  assertServerText(r.error, true);
  assert.equal(r.lines.length, 1, `진단 줄이 하나가 아니다: ${JSON.stringify(r.lines)}`);
  const line = r.lines[0]!;
  assertOneLine(line, r.home, r.dir);
  for (const kv of ["event=exit", "exit=7", "lane=shared", "job=card", "answered=false"]) assert.match(line, new RegExp(`(^| )${kv}( |\\n)`), `${kv} 가 없다: ${line}`);
});

test("ORB-523 D7 · K3 일꾼이 stopConfirmed: false 로 답함 - 거절은 WORKER_STOP_UNCONFIRMED 그대로, stderr 에 event=reply 한 줄", async () => {
  const r = await downWith("reply", 1);
  assert.equal(r.spawned, 1, "시험 전제: 가짜 일꾼 하나가 떴다");
  assertServerText(r.error, false);
  assert.equal(r.lines.length, 1, `진단 줄이 하나가 아니다: ${JSON.stringify(r.lines)}`);
  const line = r.lines[0]!;
  assertOneLine(line, r.home, r.dir);
  for (const kv of ["event=reply", "lane=shared", "job=card", "answered=true"]) assert.match(line, new RegExp(`(^| )${kv}( |\\n)`), `${kv} 가 없다: ${line}`);
});

test("ORB-523 D7 일꾼 안의 잡히지 않은 오류 - event=error 줄에 오류 이름 · 코드만(메시지 · 홈 경로 없음), 뒤따른 exit 도 한 줄", async () => {
  const r = await downWith("error", 2);
  assert.equal(r.spawned, 1, "시험 전제: 가짜 일꾼 하나가 떴다");
  assertServerText(r.error, true);
  assert.equal(r.lines.length, 2, `error · exit 두 줄이 아니다: ${JSON.stringify(r.lines)}`);
  const [err, exit] = r.lines as [string, string];
  for (const line of r.lines) assertOneLine(line, r.home, r.dir);
  for (const kv of ["event=error", "name=RangeError", "code=ERR_FAKE_DOWN", "lane=shared", "job=card", "answered=false"]) assert.match(err, new RegExp(`(^| )${kv}( |\\n)`), `${kv} 가 없다: ${err}`);
  for (const kv of ["event=exit", "exit=1", "job=card"]) assert.match(exit, new RegExp(`(^| )${kv}( |\\n)`), `${kv} 가 없다: ${exit}`);
});

test("ORB-521-fix1: 같은 슬롯에 card 와 assess 가 겹쳐도 답 ID의 작업을 진단해요", { timeout: 20_000 }, async () => {
  const r = await downWith("mixed", 1);
  assertServerText(r.error, false);
  assert.equal(r.lines.length, 1);
  const line = r.lines[0]!;
  assertOneLine(line, r.home, r.dir);
  assert.match(line, / event=reply .* job=card /);
});

test("ORB-523 D7 의도한 정지(terminateOffload)는 진단 줄을 남기지 않는다", async () => {
  await terminateOffload();
  const lines: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) => {
    const s = String(chunk);
    if (s.includes("[orbit offload]")) { lines.push(s); return true; }
    return (write as (...a: unknown[]) => boolean).call(process.stderr, chunk, ...rest);
  }) as typeof process.stderr.write;
  try {
    const app = memApp();
    const dir = tmp("orbit-523-stop-");
    const p = cardStateOff(app, dir).then(() => null, (e: unknown) => e);
    await terminateOffload();
    await p;
    await delay(200);
  } finally { process.stderr.write = write; }
  assert.deepEqual(lines, [], "의도한 정지에도 진단 줄을 남겼다");
});
