import assert from "node:assert/strict";
import http from "node:http";
import { openApp } from "../../../src/daemon/daemon.ts";
import { getApproval } from "../../../src/approvals/approvals.ts";
import { execute } from "../../../src/deploy/operations.ts";
import { createMemoryVault } from "../../../src/vault/index.ts";
import { XML,TOKEN } from "../helpers.ts";
import { secretRef } from "../../../src/deploy/credentials.ts";
import { intentOf } from "../../../src/deploy/card.ts";
import { getTarget } from "../../../src/deploy/store.ts";
import type { DeploymentTransport } from "../../../src/deploy/types.ts";
const app=openApp(process.env.DEPLOY_FIX_HOME!),a=getApproval(app,process.env.DEPLOY_FIX_CARD!);
const i=intentOf(app,a),t=getTarget(app,i.targetId),phase=process.env.DEPLOY_FIX_PHASE;
app.vault=createMemoryVault();await app.vault.set(secretRef(t.id,"username"),"jenkins-user");await app.vault.set(secretRef(t.id,"token"),TOKEN);
let opens=0;
const transport:DeploymentTransport={open:async()=>{
 opens++;assert.notEqual(phase,"replay","consumed card must never open a transport");
 return {close:async()=>{},request:async(method,path,authorization,body,before)=>{
  if(method==="GET")return{status:200,body:XML};
  before?.();
  if(phase==="before")process.exit(37);
  const endpoint=new URL(t.endpoint);
  return new Promise(()=>{const r=http.request({host:"127.0.0.1",port:endpoint.port,path,method:"POST",headers:{authorization}},()=>process.exit(37));r.on("error",()=>process.exit(38));r.end(body);});
 }};
}};
const result=await execute(app,a.id,process.env.DEPLOY_FIX_PERSON!,{version:a.version,seenViewHash:a.viewHash},()=>{},transport);
assert.equal(phase,"replay");assert.equal(opens,0);assert.equal(result.attempts,1);assert.equal(result.status,"unknown");
app.db.close();console.log("REPLAY_POSTS=0");
