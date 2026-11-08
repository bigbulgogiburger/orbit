import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import test,{after} from "node:test";
import { tmp,cleanupAll } from "../runner/helpers.ts";
import { childEnv } from "../../src/runner/secrets.ts";
after(cleanupAll);
test("real HTTPS Jenkins and session-protected API flow (three child cases)",()=>{
 const dir=tmp("deploy-api-tls-"),key=join(dir,"key.pem"),cert=join(dir,"cert.pem");
 const openssl=process.platform==="win32"&&existsSync("C:/Program Files/Git/usr/bin/openssl.exe")?"C:/Program Files/Git/usr/bin/openssl.exe":"openssl";
 execFileSync(openssl,["req","-x509","-newkey","rsa:2048","-nodes","-keyout",key,"-out",cert,"-days","1","-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1"],{stdio:"ignore",env:childEnv(process.env)});
 const cli=createRequire(import.meta.url).resolve("tsx/cli");
 let output="";try{
 output=execFileSync(process.execPath,[cli,"--test","--test-reporter=tap","test/deploy/fixtures/web-flow.ts"],{cwd:fileURLToPath(new URL("../../",import.meta.url)),env:{...childEnv(process.env),NODE_EXTRA_CA_CERTS:cert,DEPLOY_TEST_KEY_FILE:key,DEPLOY_TEST_CERT_FILE:cert},timeout:180000,encoding:"utf8",stdio:["ignore","pipe","pipe"]});
 }catch(e){const err=e as {stdout?:string;stderr?:string};assert.fail(String(err.stdout??"")+String(err.stderr??""));}
 assert.match(output,/# pass 3/);assert.doesNotMatch(output,/not ok/);
});
