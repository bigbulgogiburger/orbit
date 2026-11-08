import {startOwnedProcess} from "../../../src/runner/owned-process.ts";
import {childEnv} from "../../../src/runner/secrets.ts";
const pidFile=process.env.DEPLOY_PARENT_PID_FILE!;
await startOwnedProcess(process.execPath,["-e","require('node:fs').writeFileSync(process.env.DEPLOY_CHILD_PID_FILE,String(process.pid));process.stderr.write('ready');setInterval(()=>{},1000)"],{cwd:process.env.DEPLOY_PARENT_HOME!,env:{...childEnv(process.env),DEPLOY_CHILD_PID_FILE:pidFile},lifeMs:60000});
const fs=await import("node:fs");const until=Date.now()+10000;
while(!fs.existsSync(pidFile)&&Date.now()<until)await new Promise(r=>setTimeout(r,20));
if(!fs.existsSync(pidFile))process.exit(38);
process.exit(37);
