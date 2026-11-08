import assert from "node:assert/strict";
import test,{after} from "node:test";
import {one} from "../../src/core/db.ts";
import {execute,reconcile} from "../../src/deploy/operations.ts";
import {setSecret} from "../../src/deploy/credentials.ts";
import {deployment,getTarget,record,saveTarget} from "../../src/deploy/store.ts";
import {world} from "./helpers.ts";
import {cleanup} from "../web/helpers.ts";
after(cleanup);
const seen=(a:{version:number;viewHash:string})=>({version:a.version,seenViewHash:a.viewHash});
const locked=(w:Awaited<ReturnType<typeof world>>,id:string)=>one<{unresolved:number}>(w.app.db,"SELECT unresolved FROM deployments WHERE id=?",id)!.unresolved;
test("rotated credentials reconcile the original job without another POST",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);w.state.queueStatus=401;
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},w.transport);assert.equal(d.status,"unknown");
  await setSecret(w.app,w.target.id,"token","rotated-fixture-token-2026",w.owner.id);
  await setSecret(w.app,w.target.id,"username","new-fixture-user",w.owner.id);
  const target=getTarget(w.app,w.target.id);target.version++;saveTarget(w.app,target);w.state.queueStatus=200;
  await assert.doesNotReject(async()=>{const r=await reconcile(w.app,d.id,w.owner.id,w.transport);assert.equal(r.status,"succeeded");});
  assert.equal(locked(w,d.id),0);assert.equal(w.state.posts,1);
  assert.equal(w.state.auth.at(-1),"Basic "+Buffer.from("new-fixture-user:rotated-fixture-token-2026").toString("base64"));
 }finally{await w.close();}
});
test("job identity mismatch refuses reconciliation before any network access",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);w.state.queueStatus=401;
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},w.transport),target=getTarget(w.app,w.target.id);
  target.job="different";w.app.db.prepare("UPDATE deploy_targets SET data=? WHERE id=?").run(JSON.stringify(target),target.id);
  const before=w.state.gets;
  await assert.rejects(reconcile(w.app,d.id,w.owner.id,w.transport),/JOB_IDENTITY_CHANGED/);assert.equal(w.state.gets,before);assert.equal(locked(w,d.id),1);
 }finally{await w.close();}
});
test("legacy consumption pins its verified job before credential rotation",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);w.state.queueStatus=401;
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},w.transport);delete d.jobIdentity;
  w.app.db.prepare("UPDATE deployments SET data=? WHERE id=?").run(JSON.stringify(d),d.id);
  await setSecret(w.app,w.target.id,"token","legacy-rotation-fixture",w.owner.id);w.state.queueStatus=200;
  record(w.app,d);assert.ok(deployment(w.app,d.id).jobIdentity,"a stale read must retain the pinned job");
  await assert.doesNotReject(async()=>assert.equal((await reconcile(w.app,d.id,w.owner.id,w.transport)).status,"succeeded"));
  assert.equal(w.state.posts,1);assert.equal(locked(w,d.id),0);
 }finally{await w.close();}
});
for(const result of ["SUCCESS","FAILURE"])test("normal waiting queue eventually reports "+result+" without build discovery",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);w.state.queueWaitingPolls=2;w.state.result=result;
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},w.transport);
  assert.equal(d.status,result==="SUCCESS"?"succeeded":"failed");assert.equal(w.state.queuePolls,3);
  assert.equal(w.state.buildLists,0);assert.equal(locked(w,d.id),0);assert.equal(w.state.posts,1);
 }finally{await w.close();}
});
test("cancelled queue ends without a build and releases the lock",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);w.state.queueCancelled=true;w.state.queueExecutable=false;
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},w.transport);
  assert.equal(d.status,"aborted");assert.equal(d.reason,"QUEUE_CANCELLED");assert.equal(locked(w,d.id),0);assert.equal(w.state.buildLists,0);
 }finally{await w.close();}
});
test("waiting queue reaches its time limit as unknown and reconciles later",async t=>{
 const w=await world();try{const a=await w.card();w.answer(a);w.state.queueExecutable=false;
  const start=Date.now();let now=start,afterDeadline=0;t.mock.method(Date,"now",()=>now);
  const transport={open:async(...args:Parameters<typeof w.transport.open>)=>{const c=await w.transport.open(...args);return {...c,request:async(...input:Parameters<typeof c.request>)=>{if(now>start+600_000){afterDeadline++;throw new Error("fixture: forbidden GET after deadline");}const r=await c.request(...input);if(input[1].includes("/queue/item/"))now+=600_001;return r;}};}};
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},transport);
  t.mock.restoreAll();assert.equal(d.status,"unknown");assert.equal(d.reason,"POLL_LIMIT");assert.equal(afterDeadline,0);assert.equal(locked(w,d.id),1);assert.equal(w.state.buildLists,0);
  w.state.queueExecutable=true;assert.equal((await reconcile(w.app,d.id,w.owner.id,w.transport)).status,"succeeded");assert.equal(w.state.posts,1);
 }finally{t.mock.restoreAll();await w.close();}
});
