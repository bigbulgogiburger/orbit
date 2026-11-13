// 수명 있는 외부 argv 프로세스. 부모 IPC 소실·기한에도 감독 자식이 정리한다.
import { spawn } from "node:child_process";
import { openJob, launcherEnv } from "../brains/winjob.ts";
import type { WinJob } from "../brains/winjob.ts";
import { OrbitError } from "../core/errors.ts";
export type OwnedProcess = { alive(): boolean; stderr(): string; close(): Promise<void> };
export type ProcessLauncher = (file: string, args: string[], o: { cwd: string; env: Record<string, string>; signal?: AbortSignal; lifeMs: number }) => Promise<OwnedProcess>;
const SUPERVISOR = [
  "const cp=require('node:child_process');let child,stopping=false,timer;",
  "function stop(){if(stopping)return;stopping=true;clearTimeout(timer);",
  "if(!child){process.exit(1);return;}try{if(process.platform==='win32')child.kill();else process.kill(-child.pid,'SIGTERM');}catch{}",
  "setTimeout(()=>{try{if(process.platform!=='win32')process.kill(-child.pid,'SIGKILL');else child.kill('SIGKILL');}catch{}process.exit(1)},2000).unref();}",
  "process.on('disconnect',stop);process.on('SIGTERM',stop);",
  "process.once('message',m=>{try{child=cp.spawn(m.file,m.args,{cwd:m.cwd,env:m.env,shell:false,windowsHide:true,detached:process.platform!=='win32',stdio:['ignore','inherit','inherit']});",
  "timer=setTimeout(stop,m.lifeMs);child.once('error',()=>stop());child.once('exit',code=>{clearTimeout(timer);try{if(process.platform!=='win32')process.kill(-child.pid,'SIGKILL')}catch{}process.exit(code===null?1:code)});",
  "}catch{stop()}});",
].join("\n");
export const startOwnedProcess: ProcessLauncher = async (file, args, o) => {
  o.signal?.throwIfAborted();
  let box: WinJob | null = null;
  if (process.platform === "win32") {
    const b = await openJob(); if ("error" in b) throw new OrbitError("HOLD", "PROCESS_OWNERSHIP_UNVERIFIED"); box = b;
  }
  const child = spawn(process.execPath, ["-e", SUPERVISOR], { cwd: o.cwd, env: launcherEnv(), windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  let dead = false, error = "", closing: Promise<void> | undefined;
  const ended = new Promise<void>(r => {
    const stopped = () => { dead = true; r(); };
    child.once("exit", stopped);
    child.once("close", stopped);
    child.once("error", () => { if (child.pid === undefined) stopped(); });
  });
  child.stdout?.on("data", () => {});
  child.stderr?.on("data", b => { error = (error + String(b)).slice(-32_000); });
  const close = (): Promise<void> => closing ??= (async () => {
    o.signal?.removeEventListener("abort", aborted);
    if (child.connected) child.disconnect();
    if (box) await box.kill();
    let guard: NodeJS.Timeout | undefined;
    await Promise.race([ended, new Promise<void>(r => { guard = setTimeout(() => { child.kill("SIGKILL"); r(); }, 3000); })]);
    clearTimeout(guard);
    const stopped = box ? await box.settle() : dead;
    if (box) { await box.close(); if (!stopped) await box.abandon(); }
    if (!stopped) throw new OrbitError("HOLD", "CLEANUP_UNCONFIRMED");
    dead = true; child.stdout?.destroy(); child.stderr?.destroy();
  })();
  function aborted() { void close().catch(() => {}); }
  try {
    if (box && (child.pid === undefined || await box.assign(child.pid) !== null)) throw new OrbitError("HOLD", "PROCESS_OWNERSHIP_UNVERIFIED");
    o.signal?.throwIfAborted();
    await new Promise<void>((resolve,reject) => child.send({ file, args, cwd: o.cwd, env: o.env, lifeMs: o.lifeMs }, e => e ? reject(new OrbitError("HOLD","PROCESS_START_FAILED")) : resolve()));
    o.signal?.addEventListener("abort", aborted, { once: true });
    return { alive: () => !dead, stderr: () => error, close };
  } catch { await close(); throw new OrbitError("HOLD", "PROCESS_START_FAILED"); }
};
