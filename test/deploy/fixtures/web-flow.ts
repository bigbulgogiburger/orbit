import assert from "node:assert/strict";
import test,{after} from "node:test";
import { readFileSync } from "node:fs";
import { world } from "../helpers.ts";
import { serve,login,client,call,cleanup } from "../../web/helpers.ts";
import { addPerson,setMember } from "../../../src/org/projects.ts";
import { deployment } from "../../../src/deploy/store.ts";
import { getApproval } from "../../../src/approvals/approvals.ts";
const w=await world({key:readFileSync(process.env.DEPLOY_TEST_KEY_FILE!),cert:readFileSync(process.env.DEPLOY_TEST_CERT_FILE!)});
const ws=await serve(w.app);
after(async()=>{await w.close();await cleanup();});
test("real TLS + web API issues, receives and applies once; viewer/outsider/owner boundaries",async()=>{
 const owner=client(ws,await login(w.app,ws,w.owner.id));
 const viewer=addPerson(w.app,{name:"viewer",role:"viewer"},"test");setMember(w.app,w.project.id,viewer.id,"viewer","test");
 const outsider=addPerson(w.app,{name:"outsider"},"test");
 const projectOwner=addPerson(w.app,{name:"project owner"},"test");setMember(w.app,w.project.id,projectOwner.id,"owner","test");
 for(const person of [viewer,outsider,projectOwner]){
  const c=client(ws,await login(w.app,ws,person.id));
  assert.equal((await c.put("/api/deploy/targets/"+w.target.id+"/secret",{field:"token",value:"forbidden-write"})).status,403);
 }
 const approver=addPerson(w.app,{name:"approver"},"test");setMember(w.app,w.project.id,approver.id,"approver","test");
 const c=client(ws,await login(w.app,ws,approver.id));
 const issued=await c.post("/api/deploy/targets/"+w.target.id+"/cards",{root:w.root,branch:w.branch,remote:"origin",parameters:{},reason:"real API fixture",expectedCommit:w.head()});
 assert.equal(issued.status,200,issued.text);const a=issued.json as {id:string;version:number;viewHash:string};
 assert.equal(w.state.posts,0);
 assert.equal((await c.post("/api/approvals/"+a.id+"/answer",{answer:"approve",seenViewHash:a.viewHash})).status,200);
 assert.equal(w.state.posts,0);
 const responses=await Promise.all([c.post("/api/deploy/cards/"+a.id+"/apply",{version:a.version,seenViewHash:a.viewHash}),c.post("/api/deploy/cards/"+a.id+"/apply",{version:a.version,seenViewHash:a.viewHash})]);
 for(const r of responses)assert.equal(r.status,200,r.text);
 const until=Date.now()+5000;while(deployment(w.app,a.id).status!=="succeeded"&&Date.now()<until)await new Promise(r=>setTimeout(r,30));
 assert.equal(deployment(w.app,a.id).status,"succeeded");assert.equal(w.state.posts,1);
 const listing=await owner.get("/api/deploy/targets?projectId="+w.project.id);
 assert.equal(listing.status,200);assert.equal(JSON.stringify(listing.json).includes("deploy-sentinel"),false);
});
test("actual server rejects CSRF, Origin and Host before target mutation",async()=>{
 const session=await login(w.app,ws,w.owner.id);
 const path="/api/deploy/targets/"+w.target.id+"/verify",body={version:w.target.version};
 const base={cookie:session.cookie,"x-orbit-csrf":session.csrf,"content-type":"application/json"};
 for(const headers of [{...base,"x-orbit-csrf":"wrong"},{...base,origin:"https://wrong.invalid"},{...base,"sec-fetch-site":"cross-site"}]){
  assert.equal((await call(ws.port,path,{method:"POST",body,headers})).status,403);
 }
 assert.equal((await call(ws.port,path,{method:"POST",body,headers:base,host:"wrong.invalid"})).status,421);
});
test("session dropped during config GET cannot dispatch; body actor spoof refused",async()=>{
 const a=await w.card();w.answer(a);
 const session=await login(w.app,ws,w.owner.id),c=client(ws,session);
 assert.equal((await c.post("/api/deploy/cards/"+a.id+"/apply",{version:a.version,seenViewHash:a.viewHash,actor:"owner"})).status,400);
 const before=w.state.posts,gets=w.state.gets;
 let release!:()=>void;w.state.configWait=new Promise<void>(r=>release=r);
 const pending=c.post("/api/deploy/cards/"+a.id+"/apply",{version:a.version,seenViewHash:a.viewHash});
 try{
  const until=Date.now()+5000;while(w.state.gets===gets&&Date.now()<until)await new Promise(r=>setTimeout(r,10));
  assert.ok(w.state.gets>gets);ws.sessions.drop(session.cookie.split("=")[1]!);release();
  const result=await pending;assert.equal(result.status,403,result.text);assert.equal(w.state.posts,before);
 }finally{release();w.state.configWait=null;}
 assert.equal(getApproval(w.app,a.id).status,"answered");
});
