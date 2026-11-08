import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {createRequire} from "node:module";
import {existsSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import test,{after} from "node:test";
import {childEnv} from "../../src/runner/secrets.ts";
import {runStartupRecoveries} from "../../src/core/hooks.ts";
import {deployment} from "../../src/deploy/store.ts";
import {cleanup,diskApp} from "../web/helpers.ts";
import {world,TOKEN} from "./helpers.ts";
after(cleanup);
async function child(env:Record<string,string>){
 return new Promise<{code:number;output:string}>(resolve=>{
 execFile(process.execPath,[createRequire(import.meta.url).resolve("tsx/cli"),"test/deploy/fixtures/crash.ts"],{cwd:fileURLToPath(new URL("../../",import.meta.url)),env:{...childEnv(process.env),...env},timeout:30000},(error,stdout,stderr)=>resolve({code:error===null?0:Number((error as {code?:number}).code??-1),output:stdout+stderr}));
 });
}
for(const phase of ["before","after"] as const)test("file DB and process death "+phase+" POST never replay; DB/WAL/SHM contain no token",async()=>{
 const w=await world(undefined,true);try{
  const a=await w.card();w.answer(a);const home=w.app.home;w.app.db.close();
  const env={DEPLOY_FIX_HOME:home,DEPLOY_FIX_CARD:a.id,DEPLOY_FIX_PERSON:w.owner.id,DEPLOY_FIX_PHASE:phase};
  const crashed=await child(env);assert.equal(crashed.code,37,crashed.output);
  assert.equal(w.state.posts,phase==="after"?1:0);
  const fresh=diskApp(home);runStartupRecoveries(fresh);
  assert.equal(deployment(fresh,a.id).status,"unknown");
  const replay=await child({...env,DEPLOY_FIX_PHASE:"replay"});
  assert.equal(replay.code,0,replay.output);assert.match(replay.output,/REPLAY_POSTS=0/);
  assert.equal(w.state.posts,phase==="after"?1:0);
  const variants=[TOKEN,Buffer.from(TOKEN).toString("base64"),Buffer.from("jenkins-user:"+TOKEN).toString("base64"),encodeURIComponent(TOKEN)];
  const scan=()=>{let n=0;for(const file of ["orbit.db","orbit.db-wal","orbit.db-shm"]){const p=join(home,file);if(existsSync(p)){n++;const bytes=readFileSync(p);for(const marker of variants)assert.equal(bytes.includes(Buffer.from(marker)),false,file);}}assert.ok(n>=1);};
  scan();fresh.db.exec("PRAGMA wal_checkpoint(FULL)");scan();fresh.db.close();scan();
  assert.ok(Buffer.from("positive:"+TOKEN).includes(Buffer.from(TOKEN)));
 }finally{await w.close();}
});
