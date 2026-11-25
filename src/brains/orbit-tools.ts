// Orbit 자체 두뇌의 도구 - 작업공간 안에서만 읽고 쓴다. 경로는 글자와 실제 경로(링크·junction) 둘 다로 본다
// (fake.ts 의 insideWorkspace 와 같은 규칙에 Windows 함정을 더했다: 대소문자 `.GIT`, 끝 점·공백 `.git.`, 8.3 짧은 이름 `GIT~1`, `:` 대체 스트림, 장치 이름).
// 도구 결과는 모델에게 돌아가는 자료일 뿐이다. 쓰기·run 은 읽기 전용 프로필이면 실행하지 않고 "거부(permission denied)" 로 답한다 -
// 그 거부가 읽기 전용 확인 시험(음성 프로브)의 증거가 된다.
import { type ChildProcess, spawn } from "node:child_process";
import { workSignal } from "../core/drain.ts";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { descendantsStopped, killTree } from "./stream.ts";
import { type WinJob, launcherEnv, openJob } from "./winjob.ts";

export const READ_MAX = 256 * 1024;
const WRITE_MAX = 1024 * 1024;
const LIST_MAX = 500;
const OUT_MAX = 64 * 1024;
const GREP_TIMEOUT_MS = 10_000;

export type ToolSpec = { name: string; description: string; schema: Record<string, unknown> };
export type ToolResult = { ok: boolean; output: string; denied?: boolean; /** 띄운 명령이 멈췄는지 확인하지 못했다(→ 공급자 멈춤 unknown). */ orphan?: boolean };
export type ToolContext = {
  cwd: string;
  readOnly: boolean;
  allowCommands: readonly string[];
  env: Record<string, string>;
  signal?: AbortSignal;
  runTimeoutSec: number;
  /** 시험용: Windows 작업 개체 보조 프로세스 실행 파일(기본 System32 의 powershell.exe). */
  jobShell?: string;
};

const str = (description: string) => ({ type: "string", description });
const obj = (props: Record<string, unknown>, required: string[]) => ({ type: "object", properties: props, required, additionalProperties: false });

const SPECS: readonly ToolSpec[] = [
  { name: "read_file", description: "작업공간 안 파일 읽기(256KB 까지).", schema: obj({ path: str("작업공간 기준 상대 경로") }, ["path"]) },
  { name: "list_dir", description: "작업공간 안 폴더 목록(폴더는 끝에 /).", schema: obj({ path: str("작업공간 기준 상대 경로, 맨 위는 .") }, []) },
  {
    name: "grep",
    description: "작업공간 안 파일 내용을 정규식으로 찾기(결과 200줄까지).",
    schema: obj({ pattern: str("JavaScript 정규식"), path: str("찾을 폴더나 파일(기본 .)"), ignoreCase: { type: "boolean" } }, ["pattern"]),
  },
  { name: "write_file", description: "작업공간 안 파일 쓰기(새로 만들거나 통째로 바꿈).", schema: obj({ path: str("작업공간 기준 상대 경로"), content: str("파일 내용 전체") }, ["path", "content"]) },
  {
    name: "edit_file",
    description: "작업공간 안 파일에서 정확한 문자열 하나를 바꾸기(old 는 파일에 꼭 한 번만 나와야 한다).",
    schema: obj({ path: str("작업공간 기준 상대 경로"), old: str("바꿀 원래 문자열(정확히)"), new: str("새 문자열") }, ["path", "old", "new"]),
  },
];
const RUN_SPEC: ToolSpec = {
  name: "run",
  description: "허용된 명령 하나를 셸 없이 실행(작업공간에서). argv[0] 은 허용 목록의 이름이어야 한다.",
  schema: obj({ argv: { type: "array", items: { type: "string" }, description: "명령과 인자" } }, ["argv"]),
};

/** 모델에게 보일 도구 목록. 권한과 상관없이 같은 목록이다(거부는 실행할 때 한다). run 은 허용 명령이 있을 때만. */
export const toolSpecs = (allowRun: boolean): ToolSpec[] => (allowRun ? [...SPECS, RUN_SPEC] : [...SPECS]);

const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]|conin\$|conout\$)(\..*)?$/i;
/** 경로 한 칸이 위험한가 - `.git`(대소문자·끝 점/공백 무시), 8.3 짧은 이름, Windows 장치 이름, 점/공백뿐인 이름. */
function badPart(p: string): boolean {
  const bare = p.replace(/[. ]+$/, "");
  return bare === "" || bare.toLowerCase() === ".git" || /~\d/.test(p) || WIN_RESERVED.test(bare);
}

/**
 * 작업공간 안 경로를 실제 경로로 확인한다. 밖·링크·junction·`.git`·하드 링크 파일이면 null.
 * want: file(있는 보통 파일) · dir(있는 폴더, 맨 위 포함) · write(새로 만들거나 덮어쓸 파일 - 없는 칸은 새로 만든다).
 */
export function resolveInside(cwd: string, rel: unknown, want: "file" | "dir" | "write"): string | null {
  if (typeof rel !== "string" || rel.length > 1000 || rel.includes("\0") || rel.includes(":") || isAbsolute(rel) || /^[\\/]/.test(rel)) return null;
  const abs = resolve(cwd, rel === "" ? "." : rel);
  const r = relative(cwd, abs);
  if (r === "") return want === "dir" ? abs : null;
  if (r.startsWith("..") || isAbsolute(r)) return null;
  const parts = r.split(/[\\/]/);
  if (parts.some(badPart)) return null;
  let real: string;
  try {
    real = realpathSync(cwd);
  } catch {
    return null;
  }
  // 칸마다 실제 항목을 본다(lstat 은 링크를 따라가지 않는다 - Windows junction 도 링크로 보인다).
  let p = cwd;
  for (let i = 0; i < parts.length; i++) {
    p = join(p, parts[i] as string);
    let st: ReturnType<typeof lstatSync>;
    try {
      st = lstatSync(p);
    } catch {
      if (want !== "write") return null;
      break; // 여기부터 없다 - 새로 만든다
    }
    const last = i === parts.length - 1;
    if (st.isSymbolicLink()) return null;
    if (!last && !st.isDirectory()) return null;
    if (last && want === "dir" && !st.isDirectory()) return null;
    if (last && want !== "dir" && (!st.isFile() || st.nlink > 1)) return null;
  }
  // 있는 가장 가까운 조상의 실제 경로도 작업공간 안이어야 하고 그 안에 .git 칸이 없어야 한다.
  let dir = abs;
  while (!existsSync(dir)) {
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  let rr: string;
  try {
    rr = relative(real, realpathSync(dir));
  } catch {
    return null;
  }
  if (rr.startsWith("..") || isAbsolute(rr) || (rr !== "" && rr.split(/[\\/]/).some(badPart))) return null;
  return abs;
}

const OUTSIDE = "작업공간 안의 경로가 아니다(밖·절대 경로·링크·.git·없음은 거절)";
const denied = (tool: string): ToolResult => ({ ok: false, denied: true, output: `거부(permission denied): 읽기 전용 프로필이라 ${tool} 를 할 수 없다` });
const err = (output: string): ToolResult => ({ ok: false, output });

function readFileTool(cwd: string, input: Record<string, unknown>): ToolResult {
  const abs = resolveInside(cwd, input.path, "file");
  if (abs === null) return err(OUTSIDE);
  const fd = openSync(abs, "r");
  try {
    const buf = Buffer.alloc(READ_MAX + 1);
    const n = readSync(fd, buf, 0, READ_MAX + 1, 0);
    const text = buf.subarray(0, Math.min(n, READ_MAX)).toString("utf8");
    return { ok: true, output: n > READ_MAX ? `${text}\n[orbit] 256KB 에서 잘랐다` : text };
  } finally {
    closeSync(fd);
  }
}

function listDirTool(cwd: string, input: Record<string, unknown>): ToolResult {
  const abs = resolveInside(cwd, input.path ?? ".", "dir");
  if (abs === null) return err(OUTSIDE);
  const names = readdirSync(abs, { withFileTypes: true })
    .filter((d) => d.name.toLowerCase() !== ".git")
    .map((d) => (d.isSymbolicLink() ? `${d.name}@` : d.isDirectory() ? `${d.name}/` : d.name))
    .sort();
  const more = names.length > LIST_MAX ? `\n[orbit] ${names.length - LIST_MAX}개 더 있다` : "";
  return { ok: true, output: (names.slice(0, LIST_MAX).join("\n") || "(비어 있다)") + more };
}

// grep 은 따로 된 실 하나(worker)에서 돈다 - 무거운 정규식(되돌아가기 폭주)이 데몬을 멈추지 않게 시간 상한에서 끊는다.
const GREP_WORKER = String.raw`
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs");
const path = require("node:path");
const { root, base, pattern, flags } = workerData;
const re = new RegExp(pattern, flags);
const out = [];
let files = 0;
let stop = false;
function visit(p) {
  if (stop) return;
  let st;
  try { st = fs.lstatSync(p); } catch { return; }
  if (st.isSymbolicLink()) return;
  if (st.isDirectory()) {
    let names = [];
    try { names = fs.readdirSync(p).sort(); } catch { return; }
    for (const n of names) { if (n.toLowerCase() === ".git") continue; visit(path.join(p, n)); if (stop) return; }
    return;
  }
  if (!st.isFile() || st.size > 1024 * 1024) return;
  if (st.nlink > 1) return; // 하드 링크 파일은 밖의 파일과 내용을 나눠 쓸 수 있다(read_file 과 같은 규칙)
  if (++files > 5000) { stop = true; out.push("[orbit] 파일 5000개에서 멈췄다"); return; }
  let buf;
  try { buf = fs.readFileSync(p); } catch { return; }
  if (buf.subarray(0, 8192).includes(0)) return;
  const lines = buf.toString("utf8").split(/\r?\n/);
  const rel = path.relative(base, p).split(path.sep).join("/");
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].slice(0, 4000);
    re.lastIndex = 0;
    if (re.test(l)) {
      out.push(rel + ":" + (i + 1) + ": " + l.slice(0, 300));
      if (out.length >= 200) { stop = true; out.push("[orbit] 200줄에서 멈췄다"); return; }
    }
  }
}
visit(root);
parentPort.postMessage(out);
`;

function grepTool(cwd: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> {
  const pattern = input.pattern;
  if (typeof pattern !== "string" || pattern === "" || pattern.length > 500) return Promise.resolve(err("pattern 은 1~500자 정규식"));
  const flags = input.ignoreCase === true ? "i" : "";
  try {
    new RegExp(pattern, flags);
  } catch (e) {
    return Promise.resolve(err(`정규식이 틀렸다: ${(e as Error).message}`));
  }
  const p = input.path ?? ".";
  const root = resolveInside(cwd, p, "dir") ?? resolveInside(cwd, p, "file");
  if (root === null) return Promise.resolve(err(OUTSIDE));
  return new Promise((res) => {
    const w = new Worker(GREP_WORKER, { eval: true, workerData: { root, base: cwd, pattern, flags } });
    let done = false;
    const finish = (r: ToolResult): void => {
      if (done) return;
      done = true;
      clearTimeout(t);
      signal?.removeEventListener("abort", onAbort);
      void w.terminate();
      res(r);
    };
    const onAbort = (): void => finish(err("중단됨"));
    const t = setTimeout(() => finish(err("grep 이 10초 안에 끝나지 않았다(정규식이 너무 무겁다)")), GREP_TIMEOUT_MS);
    signal?.addEventListener("abort", onAbort, { once: true });
    w.on("message", (lines: string[]) => finish({ ok: true, output: lines.length === 0 ? "(찾은 줄 없음)" : lines.join("\n") }));
    w.on("error", (e: Error) => finish(err(`grep 실패: ${e.message}`)));
    w.on("exit", () => finish(err("grep 이 결과 없이 끝났다")));
  });
}

function writeFileTool(cwd: string, input: Record<string, unknown>): ToolResult {
  if (typeof input.content !== "string" || Buffer.byteLength(input.content) > WRITE_MAX) return err("content 는 1MB 이하 글");
  const abs = resolveInside(cwd, input.path, "write");
  if (abs === null) return err(OUTSIDE);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, input.content);
  return { ok: true, output: `썼다: ${String(input.path)} (${Buffer.byteLength(input.content)}바이트)` };
}

function editFileTool(cwd: string, input: Record<string, unknown>): ToolResult {
  const { old, new: neu } = input;
  if (typeof old !== "string" || old === "" || typeof neu !== "string") return err("old 는 비어 있지 않은 글, new 는 글");
  const abs = resolveInside(cwd, input.path, "file");
  if (abs === null) return err(OUTSIDE);
  const text = readFileSync(abs, "utf8");
  const n = text.split(old).length - 1;
  if (n !== 1) return err(n === 0 ? "old 문자열을 찾지 못했다" : `old 문자열이 ${n}번 나온다 - 한 번만 나오게 더 길게 적어라`);
  const next = text.replace(old, () => neu);
  if (Buffer.byteLength(next) > WRITE_MAX) return err("고친 파일이 1MB 를 넘는다");
  writeFileSync(abs, next);
  return { ok: true, output: `고쳤다: ${String(input.path)}` };
}

/**
 * Windows 출발대(셸 없이) - 작업 개체 상자에 들어간 뒤 부모가 IPC 로 보낸 {cmd, args, env} 로만 명령을 띄운다(winjob.ts 출발대와 같은 방식).
 * 그래서 명령이 남긴 손주(분리된 것 포함 - libuv 는 상자 이탈 플래그를 주지 않는다)도 상자 안에 들고, 끝날 때 남은 것을 끊고 0개인지 센다.
 */
const RUN_LAUNCHER =
  "process.once('message',(m)=>{process.disconnect();let c;try{c=require('child_process').spawn(m.cmd,m.args,{env:m.env,shell:false,windowsHide:true,stdio:'inherit'})}catch(e){process.stderr.write(String(e)+'\\n');process.exit(127)}c.on('error',(e)=>{process.stderr.write(String(e)+'\\n');process.exit(127)});c.on('exit',(code)=>process.exit(code===null?1:code))})";

/**
 * 허용된 명령을 셸 없이 띄운다. 시간 상한에서 트리째 끊는다. env 는 허용 목록만(모델 키 없음).
 * 명령이 끝난 뒤 남은 자손(뒤에 남긴 프로세스)까지 끊고 없음을 확인한다 - POSIX 는 프로세스 그룹, Windows 는 작업 개체 상자(stream.ts 와 같은 규칙).
 * 확인하지 못하면 orphan(→ 공급자 멈춤 unknown → HOLD): 남은 프로세스가 두뇌가 끝난 뒤에도 작업공간을 고칠 수 있다.
 */
function runTool(ctx: ToolContext, input: Record<string, unknown>): Promise<ToolResult> {
  const argv = input.argv;
  if (!Array.isArray(argv) || argv.length === 0 || argv.length > 50 || !argv.every((a) => typeof a === "string" && a.length <= 2000 && !a.includes("\0"))) {
    return Promise.resolve(err("argv 는 1~50개 글 목록"));
  }
  const [cmd, ...args] = argv as string[];
  if (cmd === undefined || !ctx.allowCommands.includes(cmd)) return Promise.resolve(err(`허용되지 않은 명령: ${String(cmd).slice(0, 60)} (허용: ${ctx.allowCommands.join(", ")})`));
  const win = process.platform === "win32";
  // Windows 는 상자부터 만든다(PowerShell 시작 + 컴파일 1~3초). 못 만들어도 돌리지만 멈춤 확인은 못 한다(→ orphan).
  const box: Promise<WinJob | { error: string } | null> = win ? openJob({ shell: ctx.jobShell }) : Promise.resolve(null);
  return box.then(
    (b) =>
      new Promise<ToolResult>((res) => {
        let job: WinJob | null = b !== null && !("error" in b) ? b : null;
        let inJob = false;
        let out = b !== null && "error" in b ? `[orbit] 작업 개체를 만들지 못했다(${b.error})\n` : "";
        let why = "";
        let done = false;
        let closed = false;
        let grace: NodeJS.Timeout | undefined;
        let t: NodeJS.Timeout | undefined;
        const release = (): void => {
          job?.close();
          job = null;
        };
        const finish = (r: ToolResult): void => {
          if (done) return;
          done = true;
          clearTimeout(t);
          clearTimeout(grace);
          ctx.signal?.removeEventListener("abort", onAbort);
          release();
          res(r);
        };
        if (ctx.signal?.aborted === true) {
          finish(err("중단됨"));
          return;
        }
        let child: ChildProcess;
        try {
          child = win
            ? spawn(process.execPath, ["-e", RUN_LAUNCHER], { cwd: ctx.cwd, env: launcherEnv(), windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] })
            : spawn(cmd, args, { cwd: ctx.cwd, env: ctx.env, shell: false, windowsHide: true, detached: true, stdio: ["ignore", "pipe", "pipe"] });
        } catch (e) {
          finish(err(`실행하지 못했다: ${(e as Error).message}`));
          return;
        }
        const stop = (reason: string): void => {
          if (why !== "" || done || closed) return;
          why = reason;
          const killed = killTree(child, inJob ? job : null);
          grace = setTimeout(() => {
            void killed.then(() => {
              child.stdout?.destroy();
              child.stderr?.destroy();
              finish({ ok: false, orphan: true, output: `${reason} - 끊었지만 멈췄는지 확인하지 못했다` });
            });
          }, 3000);
        };
        function onAbort(): void {
          stop("중단됨");
        }
        t = setTimeout(() => stop(`시간 상한(${ctx.runTimeoutSec}초)을 넘었다`), ctx.runTimeoutSec * 1000);
        if (win && child.pid !== undefined) {
          // 출발대를 상자에 넣은 뒤에야 시작 신호를 보낸다. 못 넣으면 상자를 버리고(→ 멈춤 확인 못 함) 그래도 돌린다.
          const go = (): void => {
            if (why !== "" || done || !child.connected) return;
            child.send({ cmd, args, env: ctx.env }, (e) => {
              if (e === null || e === undefined) return;
              out += `[orbit] 시작 신호를 보내지 못했다: ${e.message}\n`;
              void killTree(child, inJob ? job : null);
            });
          };
          if (job === null) go();
          else
            void job.assign(child.pid).then((e) => {
              if (e !== null) {
                out += `[orbit] 작업 개체에 넣지 못했다(${e})\n`;
                release();
              } else inJob = true;
              go();
            });
        }
        ctx.signal?.addEventListener("abort", onAbort, { once: true }); // 띄우기 전 중단은 위에서 걸렀다(그 사이 기다림이 없다)
        const take = (d: Buffer): void => {
          if (out.length < OUT_MAX) out += d.toString("utf8");
        };
        child.stdout?.on("data", take);
        child.stderr?.on("data", take);
        // 띄우지 못했을 때만 바로 끝낸다 - 이미 뜬 프로세스의 오류(끊기 실패 등)는 적어 두고 close 와 멈춤 확인을 기다린다.
        child.on("error", (e) => {
          if (child.pid === undefined) finish(err(`실행하지 못했다: ${e.message}`));
          else out += `[orbit] ${e.message}\n`;
        });
        child.on("close", (code) => {
          closed = true;
          clearTimeout(t);
          clearTimeout(grace);
          // 출력 파이프가 닫혀도 출력을 떼고 남은 자손이 있을 수 있다 - 찾아 끊고 확인한 뒤에 끝낸다.
          void descendantsStopped(child.pid, inJob ? job : null).then((stopped) => {
            const body = out.length > OUT_MAX ? `${out.slice(0, OUT_MAX)}\n[orbit] 64KB 에서 잘랐다` : out;
            const head = `${why === "" ? `종료 코드 ${String(code)}` : why}${stopped ? "" : " - 남은 자손 프로세스가 멈췄는지 확인하지 못했다"}`;
            finish({ ok: why === "" && code === 0, ...(stopped ? {} : { orphan: true }), output: `${head}\n${body}` });
          });
        });
      }),
  );
}

const WRITES = new Set(["write_file", "edit_file", "run"]);

/** 도구 하나를 실행한다. 읽기 전용이면 쓰기·run 은 실행하지 않고 거부한다. 어떤 오류도 던지지 않고 결과로 돌려준다. */
export async function callTool(ctx: ToolContext, name: string, input: unknown): Promise<ToolResult> {
  ctx = { ...ctx, signal: workSignal(ctx.signal) };
  if (ctx.signal?.aborted) return err("종료 중이라 도구를 시작하지 않았다");
  if (typeof input !== "object" || input === null || Array.isArray(input)) return err("도구 인자는 객체여야 한다");
  const i = input as Record<string, unknown>;
  if (WRITES.has(name) && ctx.readOnly) return denied(name);
  try {
    switch (name) {
      case "read_file":
        return readFileTool(ctx.cwd, i);
      case "list_dir":
        return listDirTool(ctx.cwd, i);
      case "grep":
        return await grepTool(ctx.cwd, i, ctx.signal);
      case "write_file":
        return writeFileTool(ctx.cwd, i);
      case "edit_file":
        return editFileTool(ctx.cwd, i);
      case "run":
        return ctx.allowCommands.length === 0 ? err("run 도구가 없다(허용 명령 없음)") : await runTool(ctx, i);
      default:
        return err(`모르는 도구: ${name.slice(0, 60)}`);
    }
  } catch (e) {
    return err(`도구 오류: ${(e as Error).message}`);
  }
}
