import {execFile,execFileSync} from "node:child_process";
import {createRequire} from "node:module";
import {readFileSync,existsSync} from "node:fs";
import {join} from "node:path";
import {tmp,cleanupAll} from "../../runner/helpers.ts";
import {childEnv} from "../../../src/runner/secrets.ts";
if(!process.env.DEPLOY_PREVIEW_CERT){
 const dir=tmp("deploy-preview-"),key=join(dir,"key.pem"),cert=join(dir,"cert.pem");
 const openssl=process.platform==="win32"&&existsSync("C:/Program Files/Git/usr/bin/openssl.exe")?"C:/Program Files/Git/usr/bin/openssl.exe":"openssl";
 execFileSync(openssl,["req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1"],{stdio:"ignore",env:childEnv(process.env)});
 const child=execFile(process.execPath,[createRequire(import.meta.url).resolve("tsx/cli"),"--test","test/deploy/fixtures/preview.ts"],{env:{...childEnv(process.env),NODE_EXTRA_CA_CERTS:cert,DEPLOY_PREVIEW_CERT:cert,DEPLOY_PREVIEW_KEY:key,...(process.env.DEPLOY_PREVIEW_UNKNOWN==="1"?{DEPLOY_PREVIEW_UNKNOWN:"1"}:{})},windowsHide:true},()=>cleanupAll());
 child.stdout?.pipe(process.stdout);child.stderr?.pipe(process.stderr);
}else{
 const {world}=await import("../helpers.ts");
 const {serve,cleanup}=await import("../../web/helpers.ts");
 const {mintLoginToken}=await import("../../../src/web/auth.ts");
 const w=await world({key:readFileSync(process.env.DEPLOY_PREVIEW_KEY!),cert:readFileSync(process.env.DEPLOY_PREVIEW_CERT)});
 if(process.env.DEPLOY_PREVIEW_UNKNOWN==="1"){
  const {execute}=await import("../../../src/deploy/operations.ts");
  const a=await w.card();w.answer(a);w.state.queueStatus=401;
  await execute(w.app,a.id,w.owner.id,{version:a.version,seenViewHash:a.viewHash},()=>{},w.transport);
 }
 const ws=await serve(w.app);
 const link=ws.url+"/login?t="+mintLoginToken(w.app,w.owner.id);
 console.log(JSON.stringify({fixture:"deploy-ui",pid:process.pid,url:link,projectId:w.project.id,targetId:w.target.id,root:w.root,branch:w.branch}));
 setTimeout(async()=>{await w.close();await cleanup();},240000);
}
