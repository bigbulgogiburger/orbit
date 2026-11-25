import assert from "node:assert/strict";
import test,{after} from "node:test";
import {execute,reconcile,requestCard,verifyTarget} from "../../src/deploy/operations.ts";
import {deployment,getTarget,record,saveTarget,transportIdentity} from "../../src/deploy/store.ts";
import {one} from "../../src/core/db.ts";
import {setSecret} from "../../src/deploy/credentials.ts";
import {getSource,saveSource} from "../../src/observe/store.ts";
import {deployTunnelProvider} from "../../src/core/hooks.ts";
import {audit} from "../../src/core/audit.ts";
import {serve,login,client,cleanup} from "../web/helpers.ts";
import {sshWorld} from "./ssh-helpers.ts";
import {world} from "./helpers.ts";
after(cleanup);
const seen=(a:{version:number;viewHash:string})=>({version:a.version,seenViewHash:a.viewHash});
test("changed SSH host refuses reconcile, issuance and verify before connections or auth",async()=>{
 const w=await sshWorld();try{const a=await w.card();w.answer(a);w.state.queueStatus=401;
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},w.transport);assert.equal(d.status,"unknown");w.changeHost();
  const before=w.counts();let error:unknown;
  try{await reconcile(w.app,d.id,w.owner.id,w.transport);}catch(e){error=e;}
  assert.deepEqual(w.counts(),before,"changed host must receive zero connections and auth");assert.match(String(error),/TRANSPORT_IDENTITY_CHANGED/);
  await assert.rejects(w.card(),/TRANSPORT_IDENTITY_CHANGED/);
  await assert.rejects(verifyTarget(w.app,w.target.id,getTarget(w.app,w.target.id).version,w.owner.id,w.transport),/TRANSPORT_IDENTITY_CHANGED/);
  assert.deepEqual(w.counts(),before);assert.equal(one<{unresolved:number}>(w.app.db,"SELECT unresolved FROM deployments WHERE id=?",d.id)!.unresolved,1);
  const ws=await serve(w.app),c=client(ws,await login(w.app,ws,w.owner.id));
  const response=await c.get("/api/deploy/targets?projectId="+w.project.id);
  const row=(response.json as {targets:Record<string,unknown>[]}).targets.find(t=>t.id===w.target.id)!;
  assert.equal(row.settingsLocked,true);assert.equal(row.transportIdentityChanged,true);
 }finally{await w.close();}
});
test("same SSH peer permits current credentials and reconciles with one POST",async()=>{
 const w=await sshWorld();try{const a=await w.card();w.answer(a);w.state.queueStatus=401;
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},w.transport);
  await setSecret(w.app,w.target.id,"token","rotated-r3-fixture",w.owner.id);await setSecret(w.app,w.target.id,"username","new-user",w.owner.id);
  const s=getSource(w.app,w.sourceId);if(s.connection.kind==="ssh"&&!("alias" in s.connection.target))s.connection.target.auth={kind:"password"};saveSource(w.app,s);
  audit(w.app,"test","observe.secret.set",s.id,{field:"password"});
  w.state.queueStatus=200;assert.equal((await reconcile(w.app,d.id,w.owner.id,w.transport)).status,"succeeded");assert.equal(w.state.posts,1);
  assert.equal(w.state.auth.at(-1),"Basic "+Buffer.from("new-user:rotated-r3-fixture").toString("base64"));
 }finally{await w.close();}
});
test("changed SSH peer rejects initial POST before connection and auth",async()=>{
 const w=await sshWorld();try{const a=await w.card();w.answer(a);w.changeHost();const before=w.counts();
  await assert.rejects(execute(w.app,a.id,w.owner.id,seen(a),()=>{},w.transport),/TRANSPORT_IDENTITY_CHANGED/);
  assert.deepEqual(w.counts(),before);assert.equal(w.state.posts,0);
 }finally{await w.close();}
});
test("native HTTP rechecks identity after the last callback for GET and POST",async()=>{
 const w=await sshWorld();try{const c=await w.transport.open(w.app,getTarget(w.app,w.target.id));const auth=w.state.auth.length;
  try{await assert.rejects(c.request("GET","/job/release/config.xml","Basic fixture",undefined,w.changeHost),/TRANSPORT_IDENTITY_CHANGED/);
   await assert.rejects(c.request("POST","/job/release/buildWithParameters","Basic fixture","x=y"),/TRANSPORT_IDENTITY_CHANGED/);
   assert.equal(w.state.auth.length,auth);assert.equal(w.state.posts,0);
  }finally{await c.close();}
 }finally{await w.close();}
});
test("SSH identity changes immediately before POST send no authenticated POST",async()=>{
 const w=await sshWorld();try{const a=await w.card();w.answer(a);const auth=w.state.auth.length;
  const transport={open:async(...args:Parameters<typeof w.transport.open>)=>{const c=await w.transport.open(...args);return {...c,request:(...input:Parameters<typeof c.request>)=>c.request(input[0],input[1],input[2],input[3],()=>{if(input[0]==="POST")w.changeHost();input[4]?.();})};}};
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},transport);assert.equal(d.status,"held");assert.equal(d.reason,"TRANSPORT_IDENTITY_CHANGED");
  assert.equal(w.state.posts,0);assert.equal(w.state.auth.length-auth,1,"only the earlier config GET");
 }finally{await w.close();}
});
test("injected transport rechecks at authenticated send before card config GET",async()=>{
 const w=await sshWorld();try{const auth=w.state.auth.length;
  const transport={open:async(...args:Parameters<typeof w.rawTransport.open>)=>{const c=await w.rawTransport.open(...args);return {...c,request:(...input:Parameters<typeof c.request>)=>c.request(input[0],input[1],input[2],input[3],()=>{w.changeHost();input[4]?.();})};}};
  let error:unknown;try{await requestCard(w.app,w.target.id,{root:w.root,branch:w.branch,reason:"fixture",expectedCommit:w.head()},w.owner.id,transport);}catch(e){error=e;}
  assert.equal(w.state.auth.length,auth,"last callback must prevent actual authenticated GET");assert.match(String(error),/TRANSPORT_IDENTITY_CHANGED/);
 }finally{await w.close();}
});
test("host replacement during asynchronous tunnel open closes without auth",async()=>{
 const w=await sshWorld(),provider=deployTunnelProvider()!,open=provider.open;try{const auth=w.state.auth.length,before=w.counts();
  provider.open=async(...args)=>{const c=await open(...args);w.changeHost();return c;};
  await assert.rejects(w.card(),/TRANSPORT_IDENTITY_CHANGED/);assert.equal(w.state.auth.length,auth);
  assert.equal(w.counts().opens,before.opens+1);assert.equal(w.counts().closes,before.closes+1);
 }finally{provider.open=open;await w.close();}
});
test("transport pin covers SSH peer, key and loopback port while excluding auth and log",async()=>{
 const w=await sshWorld();try{const s=getSource(w.app,w.sourceId),t=getTarget(w.app,w.target.id),pin=transportIdentity(w.app,t);
  for(const field of ["host","port","user","sshPath","key","fingerprint"]){const changed=structuredClone(s);
   assert.equal(changed.connection.kind,"ssh");if(changed.connection.kind!=="ssh"||"alias" in changed.connection.target)throw new Error("fixture SSH");
   if(field==="host")changed.connection.target.host="localhost";
   if(field==="port")changed.connection.target.port=2222;
   if(field==="user")changed.connection.target.user="other";
   if(field==="sshPath")changed.connection.sshPath="/fixture/ssh";
   if(field==="key")changed.hostKey!.key="ssh-ed25519 ZmFrZS1vdGhlcg==";
   if(field==="fingerprint")changed.hostKey!.fingerprint="SHA256:other";
   saveSource(w.app,changed);assert.notEqual(transportIdentity(w.app,t),pin,field);saveSource(w.app,s);
  }
  assert.notEqual(transportIdentity(w.app,{...t,endpoint:t.endpoint.replace(/:\d+$/,":1")}),pin,"remote loopback port");
  const changed=structuredClone(s);if(changed.connection.kind==="ssh"&&!("alias" in changed.connection.target)){changed.connection.target.auth={kind:"key-file",path:"/fixture/key",passphrase:false};changed.connection.log={kind:"tail",path:"/logs/other",lines:20};}
  saveSource(w.app,changed);audit(w.app,"test","observe.secret.set",s.id,{field:"key"});assert.equal(transportIdentity(w.app,t),pin);
  assert.equal(transportIdentity(w.app,{...t,endpoint:"http://127.0.0.1:"+new URL(t.endpoint).port+"/context"}),pin);
 }finally{await w.close();}
});
test("legacy transport pin survives a stale record after credential rotation",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);w.state.queueStatus=401;
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},w.transport);delete d.transportIdentity;
  w.app.db.prepare("UPDATE deployments SET data=? WHERE id=?").run(JSON.stringify(d),d.id);
  await setSecret(w.app,w.target.id,"token","legacy-r3-token",w.owner.id);record(w.app,d);
  assert.ok(deployment(w.app,d.id).transportIdentity,"a stale writer must retain the transport pin");
  w.state.queueStatus=200;assert.equal((await reconcile(w.app,d.id,w.owner.id,w.transport)).status,"succeeded");assert.equal(w.state.posts,1);
 }finally{await w.close();}
});
test("HTTPS origin edits are locked and a bypassed origin cannot open a connection",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);w.state.queueStatus=401;
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},w.transport),t=getTarget(w.app,w.target.id);t.endpoint="https://127.0.0.1:9443";
  assert.throws(()=>saveTarget(w.app,t),/TARGET_SETTINGS_LOCKED/);
  w.app.db.prepare("UPDATE deploy_targets SET data=? WHERE id=?").run(JSON.stringify(t),t.id);
  let opens=0;const transport={open:async(...args:Parameters<typeof w.transport.open>)=>{opens++;return w.transport.open(...args);}};
  const auth=w.state.auth.length;await assert.rejects(reconcile(w.app,d.id,w.owner.id,transport),/TRANSPORT_IDENTITY_CHANGED/);assert.equal(opens,0);assert.equal(w.state.auth.length,auth);
  await assert.rejects(requestCard(w.app,t.id,{root:w.root,branch:w.branch,reason:"fixture",expectedCommit:w.head()},w.owner.id,transport),/TRANSPORT_IDENTITY_CHANGED/);
  await assert.rejects(verifyTarget(w.app,t.id,t.version,w.owner.id,transport),/TRANSPORT_IDENTITY_CHANGED/);assert.equal(opens,0);assert.equal(w.state.auth.length,auth);
 }finally{await w.close();}
});
test("peer changes between queue and build GET retain unknown lock without more auth",async()=>{
 const w=await sshWorld();try{const a=await w.card();w.answer(a);const auth=w.state.auth.length;
  const transport={open:async(...args:Parameters<typeof w.transport.open>)=>{const c=await w.transport.open(...args);return {...c,request:async(...input:Parameters<typeof c.request>)=>{const r=await c.request(...input);if(input[1].includes("/queue/item/"))w.changeHost();return r;}};}};
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},transport);
  assert.equal(d.status,"unknown");assert.equal(d.reason,"TRANSPORT_IDENTITY_CHANGED");assert.equal(w.state.auth.length-auth,3,"only config, POST and first queue GET");
  assert.equal(w.state.posts,1);assert.equal(one<{unresolved:number}>(w.app.db,"SELECT unresolved FROM deployments WHERE id=?",d.id)!.unresolved,1);
 }finally{await w.close();}
});
