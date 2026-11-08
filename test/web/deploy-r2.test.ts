import assert from "node:assert/strict";
import test,{after} from "node:test";
import {all,one} from "../../src/core/db.ts";
import {addPerson,setMember} from "../../src/org/projects.ts";
import {execute,reconcile} from "../../src/deploy/operations.ts";
import {deployment,getTarget,record} from "../../src/deploy/store.ts";
import {world} from "../deploy/helpers.ts";
import {serve,login,client,call,cleanup} from "./helpers.ts";
after(cleanup);
async function unknown(){const w=await world();const a=await w.card();w.answer(a);w.state.queueStatus=401;const d=await execute(w.app,a.id,w.owner.id,{version:a.version,seenViewHash:a.viewHash},()=>{},w.transport);assert.equal(d.status,"unknown");return {w,d};}
test("unresolved target rejects endpoint, job and transport edits",async()=>{
 const {w}=await unknown();try{const ws=await serve(w.app),c=client(ws,await login(w.app,ws,w.owner.id));
  for(const patch of [{endpoint:"https://127.0.0.1:9443"},{job:"different"},{transport:{kind:"ssh-tunnel",sourceId:"fixture-source"},endpoint:"http://127.0.0.1:8080"},{enabled:false}]){
   const t=getTarget(w.app,w.target.id);const r=await c.patch("/api/deploy/targets/"+t.id,{version:t.version,...patch});
   assert.equal(r.status,409,r.text);assert.match(r.text,/TARGET_SETTINGS_LOCKED/);
   assert.equal(getTarget(w.app,t.id).endpoint,w.target.endpoint);assert.equal(getTarget(w.app,t.id).job,w.target.job);
  }
 }finally{await w.close();}
});
test("owner explicitly releases unknown with an audit and zero Jenkins traffic",async()=>{
 const {w,d}=await unknown();try{const ws=await serve(w.app),session=await login(w.app,ws,w.owner.id),c=client(ws,session),path="/api/deploy/deployments/"+d.id+"/release-lock";
  const before={posts:w.state.posts,gets:w.state.gets};
  const r=await c.post(path,{acknowledgeUnknown:true,seenUpdatedAt:d.updatedAt});assert.equal(r.status,200,r.text);
  const row=deployment(w.app,d.id) as typeof d&{lockReleased?:{by:string;at:string}};
  assert.equal(row.status,"unknown");assert.equal(row.lockReleased?.by,w.owner.id);assert.ok(row.lockReleased?.at);
  assert.equal(one<{unresolved:number}>(w.app.db,"SELECT unresolved FROM deployments WHERE id=?",d.id)!.unresolved,0);
  const audit=all<{actor:string;detail:string}>(w.app.db,"SELECT actor,detail FROM audit WHERE subject=? AND action='deploy.lock.release'",d.id);
  assert.equal(audit.length,1);assert.equal(audit[0]!.actor,"person:"+w.owner.id);assert.match(audit[0]!.detail,/unknown/);
  assert.deepEqual({posts:w.state.posts,gets:w.state.gets},before);
  assert.equal((await c.post(path,{acknowledgeUnknown:true,seenUpdatedAt:d.updatedAt})).status,200);
  assert.equal((await reconcile(w.app,d.id,w.owner.id,w.transport)).status,"unknown");assert.deepEqual({posts:w.state.posts,gets:w.state.gets},before);
 }finally{await w.close();}
});
test("owner release remains unknown after a late successful read",async()=>{
 const {w,d}=await unknown();let resume=()=>{};let pending:ReturnType<typeof reconcile>|undefined;
 try{const ws=await serve(w.app),c=client(ws,await login(w.app,ws,w.owner.id));w.state.queueStatus=200;
  let reached=()=>{};const atBuild=new Promise<void>(r=>reached=r),gate=new Promise<void>(r=>resume=r);
  const transport={open:async(...args:Parameters<typeof w.transport.open>)=>{const connection=await w.transport.open(...args);return {...connection,request:async(...input:Parameters<typeof connection.request>)=>{const reply=await connection.request(...input);if(input[1].endsWith("/42/api/json")){reached();await gate;}return reply;}};}};
  pending=reconcile(w.app,d.id,w.owner.id,transport);await atBuild;
  const current=deployment(w.app,d.id);
  assert.equal((await c.post("/api/deploy/deployments/"+d.id+"/release-lock",{acknowledgeUnknown:true,seenUpdatedAt:current.updatedAt})).status,200);
  resume();assert.equal((await pending).status,"unknown");
  assert.equal(deployment(w.app,d.id).status,"unknown");assert.equal(one<{unresolved:number}>(w.app.db,"SELECT unresolved FROM deployments WHERE id=?",d.id)!.unresolved,0);
 }finally{resume();await pending?.catch(()=>{});await w.close();}
});
test("release rejects a stale view and a still queued result",async()=>{
 const {w,d}=await unknown();try{const ws=await serve(w.app),c=client(ws,await login(w.app,ws,w.owner.id)),path="/api/deploy/deployments/"+d.id+"/release-lock";
  assert.equal((await c.post(path,{acknowledgeUnknown:true,seenUpdatedAt:"old"})).status,409);
  d.status="queued";record(w.app,d);
  assert.equal((await c.post(path,{acknowledgeUnknown:true,seenUpdatedAt:d.updatedAt})).status,409);
  assert.equal(one<{unresolved:number}>(w.app.db,"SELECT unresolved FROM deployments WHERE id=?",d.id)!.unresolved,1);
 }finally{await w.close();}
});
test("release requires owner, explicit acknowledgement and web request trust",async()=>{
 const {w,d}=await unknown();try{const ws=await serve(w.app),path="/api/deploy/deployments/"+d.id+"/release-lock",body={acknowledgeUnknown:true,seenUpdatedAt:d.updatedAt};
  for(const role of ["approver","viewer"] as const){const p=addPerson(w.app,{name:role,role},"test");setMember(w.app,w.project.id,p.id,role,"test");const c=client(ws,await login(w.app,ws,p.id));assert.equal((await c.post(path,body)).status,403);}
  const session=await login(w.app,ws,w.owner.id),c=client(ws,session);
  assert.equal((await c.post(path,{seenUpdatedAt:d.updatedAt})).status,400);
  assert.equal((await c.post(path,{...body,actor:w.owner.id})).status,400);
  const base={cookie:session.cookie,"x-orbit-csrf":session.csrf,"content-type":"application/json"};
  for(const headers of [{...base,"x-orbit-csrf":"wrong"},{...base,origin:"https://wrong.invalid"}])assert.equal((await call(ws.port,path,{method:"POST",headers,body})).status,403);
  assert.equal((await call(ws.port,path,{method:"POST",headers:base,host:"wrong.invalid",body})).status,421);
  ws.sessions.drop(session.cookie.split("=")[1]!);assert.equal((await c.post(path,body)).status,401);
  assert.equal(one<{unresolved:number}>(w.app.db,"SELECT unresolved FROM deployments WHERE id=?",d.id)!.unresolved,1);
 }finally{await w.close();}
});
