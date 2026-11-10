import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeApp, type App } from "../../src/core/app.ts";
import { openDb } from "../../src/core/db.ts";
import { ensureBrains } from "../../src/brains/index.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { createMemoryVault, type Vault } from "../../src/vault/index.ts";
import { tmpDir } from "./helpers.ts";

// 토큰 모양 자동 가림에 기대지 않고 실행 스냅샷 가림 자체를 검증하는 가짜 값.
export const FAKE_KEY = "orb195-fixture-model-key-0123456789";
export function productionApp(o: { dev?: boolean; vault?: Vault; disk?: boolean; env?: NodeJS.ProcessEnv; now?: () => Date } = {}): App {
  const home = tmpDir("orbit-195-home-");
  const app = makeApp({ home, db: openDb(o.disk ? home : ":memory:"), env: { ...childEnv(process.env), HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, ...o.env, ORBIT_DEV: o.dev ? "1" : "" }, vault: o.vault ?? createMemoryVault(), now: o.now });
  ensureBrains(app);
  return app;
}
export function latch() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
/** 가짜 값은 메모리 금고에만. 기록·항목 집합·멈춤 문에는 ref만 남긴다. */
export function recordingVault() {
  const base = createMemoryVault();
  type Op = "set" | "get" | "delete";
  const calls: { op: Op; ref: string }[] = [];
  const items = new Set<string>();
  const stops: { op: Op; at: number; phase: "before" | "after"; entered: ReturnType<typeof latch>; release: ReturnType<typeof latch> }[] = [];
  const pause = async (op: Op, at: number, phase: "before" | "after") => {
    for (const stop of stops) if (stop.op === op && stop.at === at && stop.phase === phase) {
      stop.entered.resolve(); await stop.release.promise;
    }
  };
  const around = async <T>(op: Op, ref: string, action: () => Promise<T>): Promise<T> => {
    calls.push({ op, ref }); const at = calls.filter(c => c.op === op).length;
    await pause(op, at, "before"); const value = await action(); await pause(op, at, "after"); return value;
  };
  const vault: Vault = {
    status: base.status,
    set: (ref, value) => around("set", ref, async () => { await base.set(ref, value); items.add(ref); }),
    get: ref => around("get", ref, () => base.get(ref)),
    delete: ref => around("delete", ref, async () => { await base.delete(ref); items.delete(ref); }),
  };
  return { ...vault, calls, items, stopNext(op: Op, phase: "before" | "after" = "before", offset = 1) {
    const entered = latch(), release = latch();
    stops.push({ op, at: calls.filter(c => c.op === op).length + offset, phase, entered, release });
    return { entered: entered.promise, release: release.resolve };
  } };
}
export type Trace = { args: string[]; keys: string[] };
export function modelFixture(kind: "claude-code" | "codex", login: "in" | "out" | "bad" = "in", diagnosis = false) {
  const cwd = tmpDir("orbit-195-model-");
  const trace = join(cwd, "trace.jsonl");
  const script = join(cwd, "model.mjs");
  const source = `import {appendFileSync} from 'node:fs';
const args=process.argv.slice(2);
const names=['ANTHROPIC_API_KEY','OPENAI_API_KEY','CODEX_API_KEY','CLAUDE_CODE_OAUTH_TOKEN','ANTHROPIC_AUTH_TOKEN'];
const keys=names.filter(n=>process.env[n]!==undefined);
appendFileSync(${JSON.stringify(trace)},JSON.stringify({args,keys})+'\\n');
if(args.includes('--version')){console.log('fixture 1.0');process.exit(0)}
if(args.includes('features')){console.log('apps stable false');process.exit(0)}
if(args.includes('mcp')){console.log('[]');process.exit(0)}
if(args.includes('status')){
 if(${JSON.stringify(login)}==='bad')console.log('broken output');
 else if(${JSON.stringify(kind)}==='codex'){console.log(${JSON.stringify(login)}==='in'?'Logged in using ChatGPT':'Not logged in');if(${JSON.stringify(login)}==='out')process.exitCode=1}
 else console.log(JSON.stringify({loggedIn:${JSON.stringify(login)}==='in',authMethod:'claude.ai',email:'private-person@example.invalid',orgName:'private-fixture-org',id:'private-fixture-id'}));
}else{
 let input='';for await(const c of process.stdin)input+=c;
 const name=${JSON.stringify(kind === "codex" ? "CODEX_API_KEY" : "ANTHROPIC_API_KEY")};
 const text=JSON.stringify(${diagnosis}?{reads:[],summary:process.env[name]??'fixture-plain-summary'}:{keys,echo:process.env[name]??'none'});
 if(${JSON.stringify(kind)}==='codex'){
  console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}}));
  console.log(JSON.stringify({type:'turn.completed',usage:{input_tokens:2,output_tokens:3}}));
 }else console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:text,usage:{input_tokens:2,output_tokens:3}}));
}`;
  writeFileSync(script, source);
  const cli = join(cwd, process.platform === "win32" ? "model.cmd" : "model");
  writeFileSync(cli, process.platform === "win32" ? `@"${process.execPath}" "${script}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  if (process.platform !== "win32") chmodSync(cli, 0o755);
  const traces = (): Trace[] => {
    try { return readFileSync(trace, "utf8").trim().split("\n").filter(Boolean).map((s) => JSON.parse(s) as Trace); } catch { return []; }
  };
  return { cwd, cli, traces };
}
