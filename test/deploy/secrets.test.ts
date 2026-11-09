import assert from "node:assert/strict";
import test,{after} from "node:test";
import { createMemoryVault, createVault } from "../../src/vault/index.ts";
import { credentials, setSecret } from "../../src/deploy/credentials.ts";
import { issueCard } from "../../src/deploy/card.ts";
import { verifyTarget,execute } from "../../src/deploy/operations.ts";
import { getTarget } from "../../src/deploy/store.ts";
import { all } from "../../src/core/db.ts";
import { world,TOKEN } from "./helpers.ts";
import { cleanup } from "../web/helpers.ts";
after(cleanup);
test("D-003 vault tool input and Jenkins Authorization are positive controls; errors and all records are zero",async()=>{
 const w=await world();try{
 const values=new Map<string,string>(),calls:{args:string[];env:Record<string,string>;stdin:string}[]=[];
 w.app.vault=createVault({home:w.app.home,platform:"darwin",find:()=>"/fake/security",run:async(_file,args,env,stdin)=>{
  calls.push({args,env,stdin});
  if(args[0]==="show-keychain-info")return{code:0,stdout:"",stderr:""};
  if(args[0]==="-i"){
   const m=/-a (\S+) -w (\S+)/.exec(stdin)!;values.set(m[1]!,m[2]!);return{code:0,stdout:"",stderr:""};
  }
  const ref=args[args.indexOf("-a")+1]!,v=values.get(ref);
  if(args[0]==="delete-generic-password"){values.delete(ref);return{code:0,stdout:"",stderr:""};}
  return v?{code:0,stdout:v,stderr:""}:{code:44,stdout:"",stderr:""};
 }});
 await setSecret(w.app,w.target.id,"username","jenkins-user",w.owner.id);
 await setSecret(w.app,w.target.id,"token",TOKEN,w.owner.id);
 await verifyTarget(w.app,w.target.id,getTarget(w.app,w.target.id).version,w.owner.id,w.transport);
 const a=await w.card();w.answer(a);w.state.status=401;
 const d=await execute(w.app,a.id,w.owner.id,{version:a.version,seenViewHash:a.viewHash},()=>{},w.transport);
 assert.equal(d.reason,"AUTH_REJECTED");
 const encoded=Buffer.from(TOKEN).toString("base64"),basic=Buffer.from("jenkins-user:"+TOKEN).toString("base64");
 assert.ok(calls.some(c=>c.stdin.includes(encoded)),"positive: vault OS tool input");
 assert.ok(w.state.auth.some(h=>h==="Basic "+basic),"positive: HTTP Authorization");
 for(const c of calls)for(const data of [JSON.stringify(c.args),JSON.stringify(c.env)])for(const marker of [TOKEN,encoded,basic])assert.equal(data.includes(marker),false);
 for(const table of ["deploy_targets","deploy_intents","deployments","approvals","audit","runs","events","cost_events"]){
  const data=JSON.stringify(all(w.app.db,"SELECT * FROM "+table));
  for(const marker of [TOKEN,encoded,basic])assert.equal(data.includes(marker),false,table);
 }
 assert.equal(JSON.stringify(d).includes(TOKEN),false);
 assert.ok(("positive:"+encoded).includes(encoded));
 }finally{await w.close();}
});

test("ORB-185 empty vault is CREDENTIALS_MISSING",async()=>{
 const w=await world();try{
 w.app.vault=createMemoryVault();
 await assert.rejects(credentials(w.app,w.target.id),(e:Error)=>e.message==="CREDENTIALS_MISSING");
 }finally{await w.close();}
});
test("ORB-185 reject: a vault that cannot be read is not reported as empty",async()=>{
 const w=await world();try{
 w.app.vault={...createMemoryVault(),get:async()=>{throw new Error("keychain locked /home/secret/path");}};
 await assert.rejects(credentials(w.app,w.target.id),(e:Error)=>e.message==="CREDENTIALS_UNAVAILABLE");
 }finally{await w.close();}
});
test("ORB-185 reject: unverified target card asks for verification and does not blame permissions",async()=>{
 const w=await world();try{
 await assert.rejects(issueCard(w.app,{...getTarget(w.app,w.target.id),enabled:false},{},w.owner.id),(e:Error)=>e.message==="JOB_CONFIG_UNVERIFIED: 대상 확인을 먼저 해 주세요");
 }finally{await w.close();}
});
