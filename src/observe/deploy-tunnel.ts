import net from "node:net";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";
import type { App } from "../core/app.ts";
import { one } from "../core/db.ts";
import { OrbitError } from "../core/errors.ts";
import { registerDeployTunnel, type DeployTunnel } from "../core/hooks.ts";
import { startOwnedProcess, type ProcessLauncher, type OwnedProcess } from "../runner/owned-process.ts";
import { childEnv } from "../runner/secrets.ts";
import { getSource } from "./store.ts";
import { loadCredentials } from "./secrets.ts";
import { askpass, privateDirectory, protectKey, removePrivate } from "./credentials.ts";
const fail = (s: string): never => { throw new OrbitError("HOLD", s); };
function source(app: App, id: string, projectId: string) {
  const s = getSource(app,id);
  if (s.projectId !== projectId || s.connection.kind !== "ssh" || !s.hostKey || "alias" in s.connection.target) return fail("SSH_SOURCE_UNVERIFIED");
  return s;
}
export function tunnelSnapshot(app: App, id: string, projectId: string): string {
  const s=source(app,id,projectId);
  const revision=one<{id:number}>(app.db,"SELECT MAX(id) AS id FROM audit WHERE subject=? AND action IN ('observe.secret.set','observe.secret.clear')",id)?.id ?? 0;
  return createHash("sha256").update(JSON.stringify([s.connection,s.hostKey,revision])).digest("hex");
}
export function tunnelIdentity(app:App,id:string,projectId:string):string {
  const s=source(app,id,projectId);if(s.connection.kind!=="ssh")return fail("SSH_SOURCE_UNVERIFIED");
  const t=s.connection.target;
  const peer="alias" in t?{alias:t.alias}:{host:t.host,port:t.port,user:t.user};
  return createHash("sha256").update(JSON.stringify([s.id,s.projectId,s.connection.sshPath??"ssh",peer,s.hostKey])).digest("hex"); // GUARD:deploy-r3-peer-key
}
export function sshTunnelArgs(s: ReturnType<typeof source>, known: string, port: number, remotePort: number): string[] {
  if(s.connection.kind!=="ssh" || "alias" in s.connection.target)return fail("SSH_SOURCE_UNVERIFIED");
  const t=s.connection.target;
  return ["-F","none","-N","-v","-L","127.0.0.1:"+port+":127.0.0.1:"+remotePort,
    "-o","StrictHostKeyChecking=yes", // GUARD:deploy-host-key
    "-o","UserKnownHostsFile="+known,"-o","GlobalKnownHostsFile=none","-o","HostKeyAlias=orbit-"+s.id,
    "-o","ExitOnForwardFailure=yes","-o","ForwardAgent=no","-o","ForwardX11=no",
    "-o","PermitLocalCommand=no","-o","ControlMaster=no","-o","ControlPath=none","-o","UpdateHostKeys=no",
    "-o","ProxyCommand=none","-o","ProxyJump=none","-o","ConnectTimeout=10","-o","ConnectionAttempts=1",
    "-o","ServerAliveInterval=5","-o","ServerAliveCountMax=2","-p",String(t.port),"-l",t.user];
}
async function freePort(): Promise<number> {
  const s=net.createServer();await new Promise<void>((r,j)=>{s.once("error",j);s.listen(0,"127.0.0.1",r);});
  const p=(s.address() as net.AddressInfo).port;await new Promise<void>((r,j)=>s.close(e=>e?j(e):r()));return p;
}
export function sshTunnelProvider(launch: ProcessLauncher = startOwnedProcess): DeployTunnel {
 return {
 identity:tunnelIdentity,
 snapshot:tunnelSnapshot,
 async open(app,id,projectId,remotePort,signal){
  const stamp=tunnelSnapshot(app,id,projectId),s=source(app,id,projectId);
  if(s.connection.kind!=="ssh" || "alias" in s.connection.target)return fail("SSH_SOURCE_UNVERIFIED");
  const t=s.connection.target, creds=await loadCredentials(app,s),dir=await privateDirectory(app);
  let pass: Awaited<ReturnType<typeof askpass>> | undefined, child: OwnedProcess | undefined;
  let closed=false;
  const close=async()=>{if(closed)return;closed=true;let error=false;
    try{await child?.close();}catch{error=true;} // GUARD:deploy-tunnel-close
    try{await pass?.close();}catch{error=true;}
    try{await removePrivate(app,dir,projectId);}catch{error=true;}
    if(error)fail("CLEANUP_UNCONFIRMED");
  };
  try {
   const known=join(dir,"known_hosts");await writeFile(known,"orbit-"+s.id+" "+s.hostKey!.key+"\n",{mode:0o600});
   const port=await freePort(),args=sshTunnelArgs(s,known,port,remotePort);
   const env=childEnv(app.env); // GUARD:deploy-vault-io
   env.LC_ALL="C";
   if(app.env.SSH_AUTH_SOCK)env.SSH_AUTH_SOCK=app.env.SSH_AUTH_SOCK;
   let password:string|undefined;
   if(t.auth.kind==="password"){password=creds.fields.password;args.push("-o","PreferredAuthentications=password","-o","PubkeyAuthentication=no","-o","KbdInteractiveAuthentication=no");}
   if(t.auth.kind==="key-content"||t.auth.kind==="key-file"){
    let key=t.auth.kind==="key-file"?t.auth.path:join(dir,"identity");
    if(t.auth.kind==="key-content"){await writeFile(key,creds.fields.key!,{mode:0o600});await protectKey(app,key,dir);}
    args.push("-i",key,"-o","IdentitiesOnly=yes","-o","PreferredAuthentications=publickey");
    if(t.auth.passphrase)password=creds.fields.passphrase;
   }
   if(password){pass=await askpass(app,dir,password);Object.assign(env,pass.env);args.push("-o","BatchMode=no");}
   else args.push("-o","BatchMode=yes","-o","PasswordAuthentication=no","-o","KbdInteractiveAuthentication=no");
   args.push("--",t.host);
   if(tunnelSnapshot(app,id,projectId)!==stamp)fail("SSH_SOURCE_CHANGED");
   child=await launch(s.connection.sshPath??"ssh",args,{cwd:dir,env,signal,lifeMs:660_000});
   const until=Date.now()+20_000;
   while(Date.now()<until){
    signal?.throwIfAborted();
    if(!child.alive())fail("TUNNEL_FORWARDING_DENIED");
    const stderr=child.stderr();
    if(stderr.includes("Local forwarding listening on 127.0.0.1 port "+port) && /Authenticated to /.test(stderr)){
      if(tunnelSnapshot(app,id,projectId)!==stamp)fail("SSH_SOURCE_CHANGED");
      return {origin:"http://127.0.0.1:"+port,alive:()=>!closed&&!!child?.alive(),close};
    }
    await new Promise(r=>setTimeout(r,20));
   }
   return fail("TUNNEL_CONNECT_TIMEOUT");
  }catch{await close();return fail("TUNNEL_UNAVAILABLE");}
 }
 };
}
registerDeployTunnel(sshTunnelProvider());
