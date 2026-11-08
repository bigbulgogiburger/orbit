import assert from "node:assert/strict";
import test, {after} from "node:test";
import net from "node:net";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { addSource, saveSource } from "../../src/observe/store.ts";
import { createAgent } from "../../src/org/agents.ts";
import { addPerson, createProject } from "../../src/org/projects.ts";
import { createMemoryVault } from "../../src/vault/index.ts";
import { sshTunnelProvider } from "../../src/observe/deploy-tunnel.ts";
import { startOwnedProcess } from "../../src/runner/owned-process.ts";
import { childEnv } from "../../src/runner/secrets.ts";
import { cleanup, memApp } from "../web/helpers.ts";
after(cleanup);
test("owned argv close stops a live process before its lifetime expires",async()=>{
 const app=memApp();const c=await startOwnedProcess(process.execPath,["-e","process.stderr.write('ready');setInterval(()=>{},1000)"],{cwd:app.home,env:childEnv(process.env),lifeMs:60000});
 try{const until=Date.now()+5000;while(!c.stderr().includes("ready")&&c.alive()&&Date.now()<until)await new Promise(r=>setTimeout(r,20));assert.equal(c.alive(),true);}
 finally{await c.close();}assert.equal(c.alive(),false);
});
test("supervisor closes its fixture child after abrupt owner process death",async()=>{
 const app=memApp(),pidFile=join(app.home,"owned-child.pid");
 const code=await new Promise<number>(resolve=>execFile(process.execPath,[createRequire(import.meta.url).resolve("tsx/cli"),"test/deploy/fixtures/owned-parent.ts"],{cwd:fileURLToPath(new URL("../../",import.meta.url)),env:{...childEnv(process.env),DEPLOY_PARENT_PID_FILE:pidFile,DEPLOY_PARENT_HOME:app.home},timeout:30000},e=>resolve(e===null?0:Number((e as {code?:number}).code??-1))));
 assert.equal(code,37);const pid=Number(readFileSync(pidFile,"utf8"));assert.ok(Number.isSafeInteger(pid)&&pid>0);
 const alive=()=>{try{process.kill(pid,0);return true;}catch{return false;}};
 try{const until=Date.now()+8000;while(alive()&&Date.now()<until)await new Promise(r=>setTimeout(r,30));assert.equal(alive(),false);}
 finally{if(alive())try{process.kill(pid,"SIGKILL");}catch{ /* own fixture has already ended */ }}
});
test("SSH uses pinned key, explicit loopback forwarding, zero Jenkins child token and cleans owned listener",async()=>{
 const app=memApp({vault:createMemoryVault()}),o=addPerson(app,{name:"owner"},"test"),p=createProject(app,{name:"ssh"},"test");
 const lead=createAgent(app,{name:"lead",role:"lead",projectId:p.id},"test");
 const agent=createAgent(app,{name:"watch",role:"ops",projectId:p.id,reportsTo:lead.id},"test");
 const s=await addSource(app,{name:"fixture SSH",projectId:p.id,agentId:agent.id,connection:{kind:"ssh",target:{host:"127.0.0.1",port:22,user:"fixture",auth:{kind:"agent"}},log:{kind:"tail",path:"/logs/app",lines:10}}},o.id);
 s.hostKey={key:"ssh-ed25519 ZmFrZS1maXh0dXJl",fingerprint:"SHA256:fixture"};saveSource(app,s);
 const token="tunnel-forbidden-sentinel-87";app.env.JENKINS_API_TOKEN=token;
 let closed=0;let listener:net.Server|undefined;let capturedArgs:string[]=[];let capturedEnv:Record<string,string>={};
 const provider=sshTunnelProvider(async(_file,args,options)=>{
   const port=Number(args[args.indexOf("-L")+1]!.split(":")[1]);
   capturedArgs=args;capturedEnv=options.env;
   listener=net.createServer();listener.listen(port,"127.0.0.1");await once(listener,"listening");
   return {alive:()=>closed===0,stderr:()=>"Authenticated to fixture\nLocal forwarding listening on 127.0.0.1 port "+port,
    close:async()=>{closed++;await new Promise<void>(r=>listener!.close(()=>r()));}};
 });
 assert.throws(()=>provider.snapshot(app,s.id,"different-project"));
 const handle=await provider.open(app,s.id,p.id,8080);
 try {
  assert.ok(capturedArgs.includes("StrictHostKeyChecking=yes"));
  assert.ok(capturedArgs.includes("ExitOnForwardFailure=yes"));assert.equal(capturedArgs.includes("ClearAllForwardings=yes"),false);
  assert.equal(JSON.stringify({args:capturedArgs,env:capturedEnv}).includes(token),false);
  assert.match(handle.origin,/^http:\/\/127\.0\.0\.1:/);assert.equal(handle.alive(),true);
  await handle.close();assert.equal(closed,1);assert.equal(handle.alive(),false);assert.equal(listener!.listening,false);
 } finally {if(listener?.listening)await new Promise<void>(r=>listener!.close(()=>r()));await handle.close();}
});
test("owned argv process closes and its own supervisor enforces lifetime",async()=>{
 const app=memApp();const c=await startOwnedProcess(process.execPath,["-e","process.stderr.write('ready');setInterval(()=>{},1000)"],{cwd:app.home,env:childEnv(process.env),lifeMs:300});
 const until=Date.now()+8000;while(c.alive()&&Date.now()<until)await new Promise(r=>setTimeout(r,50));
 assert.equal(c.alive(),false);await c.close();
});
