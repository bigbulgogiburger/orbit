import assert from "node:assert/strict";
import test, { after } from "node:test";
import https from "node:https";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { deploymentTransport } from "../../src/deploy/transport.ts";
import { ensureDeploy, parseSpec, saveTarget } from "../../src/deploy/store.ts";
import { Jenkins } from "../../src/deploy/jenkins.ts";
import { OrbitError } from "../../src/core/errors.ts";
import { cleanup, memApp } from "../web/helpers.ts";
import { tmp } from "../runner/helpers.ts";
import type { Target } from "../../src/deploy/types.ts";
import { childEnv } from "../../src/runner/secrets.ts";
after(cleanup);
const target=(endpoint:string):Target=>({...parseSpec({name:"fixture",projectId:"p",endpoint,job:"release",transport:{kind:"https"}}),id:"t",version:1,credentialRevision:0,configHash:"h",enabled:true});
test("reject nonloopback http, URL credentials and unknown transport options",()=>{
 for(const input of [
 {endpoint:"http://192.0.2.1",transport:{kind:"https"}},
 {endpoint:"https://user:secret@127.0.0.1",transport:{kind:"https"}},
 {endpoint:"https://127.0.0.1",transport:{kind:"https",insecure:true}},
 {endpoint:"http://192.0.2.1:8080",transport:{kind:"ssh-tunnel",sourceId:"s"}}
 ]) assert.throws(()=>parseSpec({name:"fixture",projectId:"p",job:"release",...input}));
 assert.equal(target("https://127.0.0.1").transport.kind,"https");
});
test("actual TLS rejects self-signed certificate even with global verification disabled",async()=>{
 const home=tmp("deploy-tls-"),key=join(home,"key.pem"),cert=join(home,"cert.pem");
 const openssl=process.platform==="win32"&&existsSync("C:/Program Files/Git/usr/bin/openssl.exe")?"C:/Program Files/Git/usr/bin/openssl.exe":"openssl";
 execFileSync(openssl,["req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN=localhost"],{stdio:"ignore",env:childEnv(process.env)});
 let auth=0;const server=https.createServer({key:readFileSync(key),cert:readFileSync(cert)},(_req,res)=>{auth++;res.end("unexpected");});
 server.listen(0,"127.0.0.1");await once(server,"listening");
 const t=target("https://127.0.0.1:"+(server.address() as {port:number}).port);
 const old=process.env.NODE_TLS_REJECT_UNAUTHORIZED;process.env.NODE_TLS_REJECT_UNAUTHORIZED="0";
 const app=memApp();ensureDeploy(app);saveTarget(app,t);
 const c=await deploymentTransport.open(app,t);
 try{await assert.rejects(c.request("GET","/job/release/config.xml","Basic fake"),/TRANSPORT_OUTCOME_UNKNOWN/);assert.equal(auth,0);}
 finally{if(old===undefined)delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;else process.env.NODE_TLS_REJECT_UNAUTHORIZED=old;await c.close();server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});
test("redirects and foreign queue/build origins never get a second authenticated request",async()=>{
 let calls=0;const t=target("https://127.0.0.1");
 const api=new Jenkins({request:async()=>{calls++;return{status:302,location:"https://invalid.example.test",body:""};},close:async()=>{}},t,"Basic fake");
 await assert.rejects(api.config(),/JOB_CONFIG_UNVERIFIED/);assert.equal(calls,1);
 assert.throws(()=>api.location("https://invalid.example.test/queue/item/3/","queue"),/ORIGIN/);
 assert.equal(api.location("https://127.0.0.1/queue/item/3/","queue"),"3");
});

const apiThat=(request:()=>Promise<{status:number;location?:string;body:string}>)=>new Jenkins({request,close:async()=>{}} as never,target("https://127.0.0.1"),"Basic fake");
const failsWith=(api:Jenkins,message:string|RegExp)=>assert.rejects(api.config(),(e:Error)=>typeof message==="string"?e.message===message:message.test(e.message));
test("ORB-185 connection failures are JENKINS_UNREACHABLE with no permission wording",async()=>{
 for(const err of [new Error("connect ECONNREFUSED"),new OrbitError("HOLD","TRANSPORT_OUTCOME_UNKNOWN"),new OrbitError("HOLD","TRANSPORT_CLOSED"),new OrbitError("HOLD","HTTP_TIMEOUT")]) await failsWith(apiThat(async()=>{throw err;}),"JENKINS_UNREACHABLE");
});
test("ORB-185 401 and 403 keep their own codes",async()=>{
 await failsWith(apiThat(async()=>({status:401,body:""})),"AUTH_REJECTED");
 await failsWith(apiThat(async()=>({status:403,body:""})),"PERMISSION_DENIED_OR_TOKEN_REVOKED");
});
test("ORB-185 wrong job config is JOB_CONFIG_UNVERIFIED and says nothing about permissions",async()=>{
 await failsWith(apiThat(async()=>({status:200,body:"<html></html>"})),"JOB_CONFIG_UNVERIFIED");
 await failsWith(apiThat(async()=>({status:404,body:""})),"JOB_CONFIG_UNVERIFIED");
});
test("ORB-185 reject: transport identity change is not flattened into a connection failure",async()=>{
 await failsWith(apiThat(async()=>{throw new OrbitError("HOLD","TRANSPORT_IDENTITY_CHANGED: x");}),/^TRANSPORT_IDENTITY_CHANGED:/);
});
test("ORB-185 reject: missing reserved parameters keep their code",async()=>{
 await failsWith(apiThat(async()=>({status:200,body:"<project></project>"})),/^RESERVED_PARAMETER_UNDECLARED/);
});
