import http from "node:http";
import https from "node:https";
import type { App } from "../core/app.ts";
import { deployTunnelProvider } from "../core/hooks.ts";
import { OrbitError } from "../core/errors.ts";
import { assertTransportIdentity, fail, pinnedTransportIdentity } from "./store.ts";
import type { DeploymentConnection, DeploymentTransport, Target } from "./types.ts";
export const deploymentTransport: DeploymentTransport = {
 async open(app:App,target:Target,signal?:AbortSignal):Promise<DeploymentConnection>{
  const identity=pinnedTransportIdentity(app,target,target.transportIdentity);
  const logical=new URL(target.endpoint);
  if(logical.username||logical.password||logical.search||logical.hash)fail("URL_CREDENTIALS_REJECTED");
  const tunnel=target.transport.kind==="ssh-tunnel"?
    await (deployTunnelProvider()??fail("TUNNEL_PROVIDER_MISSING")).open(app,target.transport.sourceId,target.projectId,Number(logical.port),signal):null;
  const physical=tunnel?new URL(tunnel.origin):logical;
  try{assertTransportIdentity(app,target,identity);}catch(e){await tunnel?.close();throw e;}
  if(tunnel ? physical.protocol!=="http:"||physical.hostname!=="127.0.0.1" : logical.protocol!=="https:") {await tunnel?.close();fail("TRANSPORT_REJECTED");}
  let closed=false;const requests=new Set<http.ClientRequest>();
  return {
   async request(method,path,authorization,body,beforeSend){
    signal?.throwIfAborted();
    if(closed||tunnel&&!tunnel.alive())fail("TRANSPORT_CLOSED");
    if(!path.startsWith("/")||path.startsWith("//")||path.includes("..")||/[\r\n\\]/.test(path))fail("REQUEST_PATH_REJECTED");
    return new Promise((resolve,reject)=>{
     let settled=false;let timer:NodeJS.Timeout|undefined;
     const finish=(error?:string,value?:{status:number;body:string;location?:string})=>{
      if(settled)return;settled=true;clearTimeout(timer);requests.delete(req);
      if(error)reject(new OrbitError("HOLD",error));else resolve(value!);
     };
     // No redirect, cookies, global proxy agent, or automatic retry.
     try{beforeSend?.();assertTransportIdentity(app,target,identity);}catch(e){reject(e);return;} // GUARD:deploy-r3-http-bind
     const req=(physical.protocol==="https:"?https:http).request({
      hostname:physical.hostname,port:physical.port,method,path,agent:false,signal,
      rejectUnauthorized:true, // GUARD:deploy-tls
      headers:{Host:logical.host,Authorization:authorization,Accept:"application/json,application/xml",...(body?{"Content-Type":"application/x-www-form-urlencoded","Content-Length":Buffer.byteLength(body)}:{})},
     },res=>{
      const chunks:Buffer[]=[];let size=0;
      res.on("data",(b:Buffer)=>{size+=b.length;if(size>256*1024){finish("RESPONSE_LIMIT");req.destroy();}else chunks.push(b);});
      res.on("error",()=>finish("TRANSPORT_OUTCOME_UNKNOWN"));
      res.on("aborted",()=>finish("TRANSPORT_OUTCOME_UNKNOWN"));
      res.on("end",()=>{
       try { finish(undefined,{status:res.statusCode??0,location:res.headers.location,body:new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks))}); }
       catch { finish("RESPONSE_ENCODING_INVALID"); }
      });
     });
     requests.add(req);timer=setTimeout(()=>{finish("HTTP_TIMEOUT");req.destroy();},10_000);
     req.on("error",()=>finish("TRANSPORT_OUTCOME_UNKNOWN"));req.end(body);
    });
   },
   async close(){if(closed)return;closed=true;for(const r of requests)r.destroy();requests.clear();await tunnel?.close();}
  };
 }
};
