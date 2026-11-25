import {world,TOKEN} from "./helpers.ts";
import {createAgent} from "../../src/org/agents.ts";
import {addSource,getSource,saveSource} from "../../src/observe/store.ts";
import {confirmHost} from "../../src/observe/transport.ts";
import {deployTunnelProvider} from "../../src/core/hooks.ts";
import {getTarget} from "../../src/deploy/store.ts";
import {createTarget,setSecret} from "../../src/deploy/credentials.ts";
import {requestCard,verifyTarget} from "../../src/deploy/operations.ts";
import {deploymentTransport} from "../../src/deploy/transport.ts";
export async function sshWorld(){
 const w=await world(),provider=deployTunnelProvider()!,open=provider.open;
 let opens=0,closes=0;
 try{
  const lead=createAgent(w.app,{name:"lead",role:"lead",projectId:w.project.id},"test");
  const ops=createAgent(w.app,{name:"ops",role:"ops",projectId:w.project.id,reportsTo:lead.id},"test");
  const s=await addSource(w.app,{name:"fixture SSH",projectId:w.project.id,agentId:ops.id,connection:{kind:"ssh",target:{host:"127.0.0.1",port:22,user:"fixture",auth:{kind:"agent"}},log:{kind:"tail",path:"/logs/app",lines:10}}},w.owner.id);
  const changeHost=()=>{const next=getSource(w.app,s.id);next.pendingHost={key:"ssh-ed25519 ZmFrZS1uZXc=",fingerprint:"SHA256:replacement"};saveSource(w.app,next);confirmHost(w.app,s.id,next.pendingHost.fingerprint,w.owner.id);};
  s.pendingHost={key:"ssh-ed25519 ZmFrZS1vbGQ=",fingerprint:"SHA256:original"};saveSource(w.app,s);confirmHost(w.app,s.id,s.pendingHost.fingerprint,w.owner.id);
  const endpoint=w.target.endpoint.replace("https:","http:");w.state.replyOrigin=endpoint;
  provider.open=async()=>{opens++;return {origin:endpoint,alive:()=>true,close:async()=>{closes++;}};};
  let target=await createTarget(w.app,{name:"SSH Jenkins",projectId:w.project.id,endpoint,job:"release",transport:{kind:"ssh-tunnel",sourceId:s.id},parameters:{}},w.owner.id);
  await setSecret(w.app,target.id,"username","jenkins-user",w.owner.id);await setSecret(w.app,target.id,"token",TOKEN,w.owner.id);
  target=await verifyTarget(w.app,target.id,getTarget(w.app,target.id).version,w.owner.id,deploymentTransport);
  const card=()=>requestCard(w.app,target.id,{root:w.root,branch:w.branch,remote:"origin",reason:"fixture SSH deploy",parameters:{},expectedCommit:w.head()},w.owner.id,deploymentTransport);
  return {...w,target,sourceId:s.id,card,transport:deploymentTransport,rawTransport:w.transport,changeHost,counts:()=>({opens,closes,auth:w.state.auth.length,posts:w.state.posts}),close:async()=>{provider.open=open;await w.close();}};
 }catch(e){provider.open=open;await w.close();throw e;}
}
