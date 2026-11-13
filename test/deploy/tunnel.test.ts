import assert from "node:assert/strict";
import test, {after} from "node:test";
import net from "node:net";
import cp, { execFile, spawnSync } from "node:child_process";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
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

test("ORB212 D3: 감독 exit만 와도 close는 끝나고, 종료 응답이 없으면 HOLD", async (t) => {
 const platform=Object.getOwnPropertyDescriptor(process,"platform")!;
 Object.defineProperty(process,"platform",{...platform,value:"linux"});
 t.mock.timers.enable({apis:["setTimeout"]});
 let emitsExit=true;
 const fake=()=>{const events=new EventEmitter();return Object.assign(events,{pid:123456,connected:true,stdout:new PassThrough(),stderr:new PassThrough(),
  send(_m:unknown,done:(e:null)=>void){done(null);},
  disconnect(){this.connected=false;if(emitsExit)queueMicrotask(()=>events.emit("exit",0));},kill(){return true;}});};
 t.mock.method(cp,"spawn",fake);syncBuiltinESMExports();
 try {
  const c=await startOwnedProcess("fixture",[],{cwd:process.cwd(),env:{},lifeMs:60000});
  const closing=c.close();assert.equal(c.close(),closing);
  const ended=await Promise.race([closing.then(()=>true),new Promise<boolean>(r=>setImmediate(()=>r(false)))]);
  t.mock.timers.tick(3000);await closing;
  assert.equal(ended,true,"exit가 왔는데 파이프 close/상한까지 기다렸다");
  assert.equal(c.alive(),false);
  emitsExit=false;
  const unknown=await startOwnedProcess("fixture",[],{cwd:process.cwd(),env:{},lifeMs:60000});
  const rejected=assert.rejects(unknown.close(),/CLEANUP_UNCONFIRMED/);
  t.mock.timers.tick(3000);await rejected;
  assert.equal(unknown.alive(),true,"확인 못 한 프로세스를 끝났다고 표시했다");
 } finally {Object.defineProperty(process,"platform",platform);t.mock.restoreAll();t.mock.timers.reset();syncBuiltinESMExports();}
});

test("reject: ORB212 D3: 시작 실패는 거절하고 TERM을 무시하는 자식·손주도 KILL로 끝낸다",async()=>{
 const app=memApp();
 await assert.rejects(startOwnedProcess(process.execPath,[],{cwd:join(app.home,"absent"),env:childEnv(process.env),lifeMs:60000}),/PROCESS_START_FAILED/);
 const ready=join(app.home,"grand-ready");
 const grand=`process.on('SIGTERM',()=>{});require('node:fs').writeFileSync(${JSON.stringify(ready)},'ready');setInterval(()=>{},1000);`;
 const code=`const g=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(grand)}],{stdio:'ignore'});process.on('SIGTERM',()=>{});process.stderr.write(JSON.stringify([process.pid,g.pid]));setInterval(()=>{},1000);`;
 const c=await startOwnedProcess(process.execPath,["-e",code],{cwd:app.home,env:childEnv(process.env),lifeMs:60000});
 let pids:number[]=[];
 const alive=(pid:number)=>{try{process.kill(pid,0);}catch(e){return(e as NodeJS.ErrnoException).code!=="ESRCH";}if(process.platform==="win32")return true;const r=spawnSync("ps",["-o","stat=","-p",String(pid)],{encoding:"utf8"});return r.status!==0||!/^Z\S*$/.test(r.stdout.trim());};
 try {
  const until=Date.now()+5000;while(!existsSync(ready)&&Date.now()<until)await new Promise(r=>setTimeout(r,20));
  assert.equal(existsSync(ready),true);pids=JSON.parse(c.stderr()) as number[];assert.equal(pids.length,2);assert.ok(pids.every(alive));
  const at=Date.now();await c.close();assert.ok(Date.now()-at<5000);assert.equal(c.alive(),false);
  const stopped=Date.now()+3000;while(pids.some(alive)&&Date.now()<stopped)await new Promise(r=>setTimeout(r,20));
  assert.deepEqual(pids.filter(alive),[]);
 } finally {await c.close();for(const pid of pids)if(alive(pid))try{process.kill(pid,"SIGKILL");}catch{ /* 소유한 fixture만 */ }}
});
