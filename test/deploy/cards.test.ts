import assert from "node:assert/strict";
import test,{after} from "node:test";
import {applyApproval,getApproval} from "../../src/approvals/approvals.ts";
import {execute} from "../../src/deploy/operations.ts";
import {setEstop} from "../../src/heartbeat/index.ts";
import {world} from "./helpers.ts";
import {cleanup} from "../web/helpers.ts";
import {getTarget,saveTarget} from "../../src/deploy/store.ts";
import {setSecret} from "../../src/deploy/credentials.ts";
import {createBudget} from "../../src/budget/budget.ts";
import {TOKEN} from "./helpers.ts";
after(cleanup);
test("tampered visible card body with unchanged payload/hash cannot dispatch",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);
 w.app.db.prepare("UPDATE approvals SET body=? WHERE id=?").run("different visible decision",a.id);
 await assert.rejects(execute(w.app,a.id,w.owner.id,{version:a.version,seenViewHash:a.viewHash},()=>{},w.transport));assert.equal(w.state.posts,0);
 }finally{await w.close();}
});
test("already applied card still expires at the exact 1200 second dispatch boundary",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);applyApproval(w.app,a.id,"person:"+w.owner.id);
 w.app.now=()=>new Date(a.expiresAt!);
 await assert.rejects(execute(w.app,a.id,w.owner.id,{version:a.version,seenViewHash:a.viewHash},()=>{},w.transport));assert.equal(w.state.posts,0);
 }finally{await w.close();}
});
test("ESTOP changing after consumption but immediately before HTTP leaves POST zero",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);w.state.beforePost=()=>setEstop(w.app,{on:true,by:"test"});
 const d=await execute(w.app,a.id,w.owner.id,{version:a.version,seenViewHash:a.viewHash},()=>{},w.transport);
 assert.equal(w.state.posts,0);assert.equal(d.status,"held");assert.equal(d.reason,"ESTOP");
 }finally{await w.close();}
});
test("target, credential and immutable payload changes block dispatch; a budget change does not (ORB-235)",async()=>{
 for(const change of ["target","credential","budget","payload"] as const){
  const w=await world();try{const a=await w.card();w.answer(a);
   if(change==="target"){const t=getTarget(w.app,w.target.id);t.version++;saveTarget(w.app,t);}
   if(change==="credential")await setSecret(w.app,w.target.id,"token",TOKEN,w.owner.id);
   if(change==="budget")createBudget(w.app,{scope:"project",scopeId:w.project.id,metric:"runs",window:"day",unlimited:true},"test");
   if(change==="payload")w.app.db.prepare("UPDATE approvals SET payload=? WHERE id=?").run(JSON.stringify({...a.payload,reason:"changed"}),a.id);
   if(change==="budget"){applyApproval(w.app,a.id,"person:"+w.owner.id);const cur=getApproval(w.app,a.id);const d=await execute(w.app,a.id,w.owner.id,{version:cur.version,seenViewHash:cur.viewHash},()=>{},w.transport);assert.equal(d.status,"succeeded");assert.equal(w.state.posts,1,change);continue;}
   await assert.rejects(execute(w.app,a.id,w.owner.id,{version:a.version,seenViewHash:a.viewHash},()=>{},w.transport),change);
   assert.equal(w.state.posts,0,change);
  }finally{await w.close();}
 }
});
