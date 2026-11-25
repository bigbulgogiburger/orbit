import assert from "node:assert/strict";
import test,{after} from "node:test";
import {all,one} from "../../src/core/db.ts";
import {execute,reconcile,requestCard,verifyTarget} from "../../src/deploy/operations.ts";
import {getTarget,saveTarget} from "../../src/deploy/store.ts";
import {setSecret} from "../../src/deploy/credentials.ts";
import {world,TOKEN} from "./helpers.ts";
import {cleanup} from "../web/helpers.ts";
after(cleanup);
const seen=(a:{version:number;viewHash:string})=>({version:a.version,seenViewHash:a.viewHash});
const unresolved=(w:Awaited<ReturnType<typeof world>>,id:string)=>one<{unresolved:number}>(w.app.db,"SELECT unresolved FROM deployments WHERE id=?",id)!.unresolved;
for(const fault of [401,403,"network","invalid"] as const)test("accepted POST followed by queue "+fault+" stays unknown and blocks another deployment",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);
  if(typeof fault==="number")w.state.queueStatus=fault;
  if(fault==="network")w.state.queueDrop=true;
  if(fault==="invalid")w.state.queueInvalid=true;
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},w.transport);
  assert.equal(d.queueId,7);assert.equal(d.status,"unknown");assert.equal(unresolved(w,d.id),1);
  const next=await w.card();w.answer(next);
  await assert.rejects(execute(w.app,next.id,w.owner.id,seen(next),()=>{},w.transport),/TARGET_UNRESOLVED/);
  assert.equal(w.state.posts,1);
  w.state.queueStatus=200;w.state.queueDrop=false;w.state.queueInvalid=false;
  assert.equal((await reconcile(w.app,d.id,w.owner.id,w.transport)).status,"succeeded");
  assert.equal(unresolved(w,d.id),0);assert.equal(w.state.posts,1);
 }finally{await w.close();}
});
for(const mode of ["404","waiting"] as const)test(mode==="404"?"expired queue 404 discovers the correlated build and releases its lock":"normal queue waits for its executable without discovery",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);w.state.buildListed=mode==="404";
  if(mode==="404")w.state.queueStatus=404;else w.state.queueWaitingPolls=2;
  let saved=false;
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},w.transport,row=>{saved=true;assert.equal(row.queueId,7);assert.equal(row.buildNumber,null);assert.equal(unresolved(w,row.id),1);});
  assert.equal(saved,true);assert.equal(d.status,"succeeded");assert.equal(d.buildNumber,42);
  assert.equal(w.state.buildLists,mode==="404"?1:0);assert.equal(unresolved(w,d.id),0);assert.equal(w.state.posts,1);
 }finally{await w.close();}
});
test("expired queue without a matching build stays unknown and reconcile discovers it later",async()=>{
 const w=await world();try{const a=await w.card();w.answer(a);w.state.queueStatus=404;
  const d=await execute(w.app,a.id,w.owner.id,seen(a),()=>{},w.transport);
  assert.equal(d.status,"unknown");assert.equal(unresolved(w,d.id),1);assert.equal(w.state.buildLists,1);
  w.state.buildListed=true;w.state.buildListQueueId=8;
  assert.equal((await reconcile(w.app,d.id,w.owner.id,w.transport)).status,"unknown");assert.equal(unresolved(w,d.id),1);
  w.state.buildListQueueId=7;
  assert.equal((await reconcile(w.app,d.id,w.owner.id,w.transport)).status,"succeeded");
  assert.equal(unresolved(w,d.id),0);assert.equal(w.state.posts,1);
 }finally{await w.close();}
});
test("ORB-412 allows a short token overlapping a normal parameter during GET-only reconciliation", async () => {
  const w = await world();
  try {
    const t = getTarget(w.app, w.target.id);
    t.parameters = { STAGE: { kind: "fixed", value: "production" } };
    saveTarget(w.app, t);
    w.state.paramNames.push("STAGE");
    w.state.xml = w.state.xml.replace("</parameterDefinitions>", "<hudson.model.StringParameterDefinition><name>STAGE</name></hudson.model.StringParameterDefinition></parameterDefinitions>");
    await verifyTarget(w.app, t.id, t.version, w.owner.id, w.transport);
    const card = await w.card();
    w.answer(card);
    w.state.queueStatus = 401;
    const d = await execute(w.app, card.id, w.owner.id, seen(card), () => {}, w.transport);
    assert.equal(d.status, "unknown");
    assert.equal(unresolved(w, d.id), 1);
    await assert.doesNotReject(setSecret(w.app, t.id, "token", "prod", w.owner.id));
    assert.deepEqual(getTarget(w.app, t.id).parameters, t.parameters);
    w.state.queueStatus = 200;
    assert.equal((await reconcile(w.app, d.id, w.owner.id, w.transport)).status, "succeeded");
    assert.equal(unresolved(w, d.id), 0);
    assert.equal(w.state.posts, 1);
  } finally { await w.close(); }
});
for(const field of ["reason","parameter"] as const)test("base64 token in "+field+" cannot enter a card or any product record",async()=>{
 const w=await world();try{
  const marker=Buffer.from(TOKEN).toString("base64"),t=getTarget(w.app,w.target.id);
  t.parameters={COMMENT:{kind:"string",max:500}};t.version++;saveTarget(w.app,t);
  await assert.rejects(requestCard(w.app,t.id,{root:w.root,branch:w.branch,remote:"origin",reason:field==="reason"?marker:"fixture",parameters:{COMMENT:field==="parameter"?marker:"public"},expectedCommit:w.head()},w.owner.id,w.transport),/SECRET_IN_CARD/);
  for(const table of ["deploy_intents","approvals","audit","events","runs"]){assert.equal(JSON.stringify(all(w.app.db,"SELECT * FROM "+table)).includes(marker),false,table);}
  assert.equal(w.state.posts,0);
 }finally{await w.close();}
});
test("public username root is allowed in card values",async()=>{
 const w=await world();try{await setSecret(w.app,w.target.id,"username","root",w.owner.id);
  await verifyTarget(w.app,w.target.id,getTarget(w.app,w.target.id).version,w.owner.id,w.transport);
  await assert.doesNotReject(async()=>{const a=await requestCard(w.app,w.target.id,{root:w.root,branch:w.branch,reason:"root 계정으로 모의 배포",parameters:{},expectedCommit:w.head()},w.owner.id,w.transport);assert.ok(a.id);});
  for(const secret of [TOKEN,Buffer.from("root:"+TOKEN).toString("base64")]){
   await assert.rejects(requestCard(w.app,w.target.id,{root:w.root,branch:w.branch,reason:secret,parameters:{},expectedCommit:w.head()},w.owner.id,w.transport),/SECRET_IN_CARD/);
  }
  assert.equal(w.state.posts,0);
 }finally{await w.close();}
});
test("secret matching checks values and ignores JSON property names",async()=>{
 const w=await world();try{await setSecret(w.app,w.target.id,"token","root",w.owner.id);
  await verifyTarget(w.app,w.target.id,getTarget(w.app,w.target.id).version,w.owner.id,w.transport);
  await assert.doesNotReject(async()=>{const a=await w.card();assert.ok(a.id);});assert.equal(w.state.posts,0);
 }finally{await w.close();}
});
test("URL-encoded token values cannot enter card evidence",async()=>{
 const w=await world();try{const token="a+b/c?d=e&f:g";await setSecret(w.app,w.target.id,"token",token,w.owner.id);
  await verifyTarget(w.app,w.target.id,getTarget(w.app,w.target.id).version,w.owner.id,w.transport);
  const marker=encodeURIComponent(token);
  await assert.rejects(requestCard(w.app,w.target.id,{root:w.root,branch:w.branch,reason:"fixture",evidence:marker,parameters:{},expectedCommit:w.head()},w.owner.id,w.transport),/SECRET_IN_CARD/);
  for(const table of ["deploy_intents","approvals","audit","events"]){assert.equal(JSON.stringify(all(w.app.db,"SELECT * FROM "+table)).includes(marker),false,table);}
 }finally{await w.close();}
});
