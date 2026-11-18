import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as merge from "../../ui/src/lib/merge-gate.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as guide from "../../ui/src/lib/deploy-guide.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as concurrent from "../../ui/src/lib/concurrent.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as confirm from "../../ui/src/lib/confirm.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as deployText from "../../ui/src/lib/deploy-text.ts";
import * as format from "../../ui/src/lib/format.ts";

type Node = { type: string; props: Record<string, any>; children: unknown[] };
function screen(file: string, name: string, props: Record<string, any>, api: Record<string, any> = {}, queries: Record<string, any> = {}) {
  const slots: any[] = []; let slot = 0;
  const module = { exports: {} as Record<string, any> };
  const parts = new Proxy({}, { get: (_, key) => String(key) });
  const react = {
    useState(init: any) { const i=slot++; if(!(i in slots))slots[i]=typeof init==="function"?init():init; return [slots[i],(v:any)=>{slots[i]=typeof v==="function"?v(slots[i]):v;}]; },
    useRef(init:any) { const i=slot++; if(!(i in slots))slots[i]={current:init};return slots[i]; },
    useId:()=>"test-id", useEffect:()=>{},
  };
  const raw=readFileSync(new URL(`../../ui/src/${file}`,import.meta.url),"utf8");
  const source=raw+(raw.includes(`export function ${name}(`)?"":`\nexport { ${name} };`);
  runInNewContext(transformSync(source,{loader:"tsx",format:"cjs",jsx:"transform",jsxFactory:"jsx",jsxFragment:"Fragment"}).code,{
    module,exports:module.exports,Error,URLSearchParams,location:{hash:"#/projects/p"},Fragment:"Fragment",
    jsx:(type:string,props:Node["props"]|null,...children:unknown[])=>({type,props:props??{},children}),
    require(key:string) {
      if(key==="react")return react;
      if(key==="@/lib/api")return {enc:encodeURIComponent,ApiError:class extends Error {},...api};
      if(key==="@/hooks/use-api")return {useApi:(path:string)=>queries[path]??{data:undefined,reload:()=>{}}};
      if(key==="@/hooks/use-directory")return {useDir:()=>({projectOf:()=>({repos:[{rootCommit:"root",name:"repo"}]}),personName:()=>"person"})};
      if(key==="@/lib/store")return {useStore:()=>({person:{id:"owner",role:"owner"}}),bumpChange:()=>{}};
      const libs:Record<string,unknown>={"merge-gate":merge,decision,"deploy-guide":guide,empty,concurrent,plain,confirm,"form-why":formWhy,"deploy-text":deployText,format};
      if(key.startsWith("@/lib/")&&libs[key.slice(6)])return libs[key.slice(6)];
      if(key==="cn")return {cn:()=>""};
      return parts;
    },
  });
  const render=()=>{slot=0;return module.exports[name](props);};
  const nodes=(node:unknown):Node[]=>Array.isArray(node)?node.flatMap(nodes):node!==null&&typeof node==="object"&&"type" in node?[node as Node,...nodes((node as Node).children)]:[];
  const all=(type:string)=>nodes(render()).filter(n=>n.type===type||(typeof n.type==="function"&&(n.type as Function).name===type));
  return {render,all,props};
}
function deferred<T>() { let resolve!:(value:T)=>void,reject!:(error:Error)=>void;const promise=new Promise<T>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject}; }
const target={id:"t",name:"target",version:1,credentialRevision:1,enabled:true,configHash:"hash",secrets:{username:true,token:true},parameters:{},transport:{kind:"https"},endpoint:"https://example.invalid",job:"job",projectId:"p"};
const event={preventDefault(){}};

test("ORB-355 비밀 저장은 이중 제출을 막고 입력을 즉시 비우며 끝·실패 후 잠금을 푼다",async()=>{
  const request=deferred<unknown>(),busy:boolean[]=[],sent:unknown[]=[];
  const s=screen("components/deploy.tsx","SecretInput",{target,field:"token",reload:()=>{},onBusyChange:(v:boolean)=>busy.push(v)},{api:(_m:string,_p:string,body:unknown)=>{sent.push(body);return request.promise;}});
  s.all("Input")[0]!.props.onChange({target:{value:"fixture-secret"}});
  const submit=s.all("form")[0]!.props.onSubmit;
  const a=submit(event),b=submit(event);
  assert.equal(sent.length,1);assert.equal(s.all("Input")[0]!.props.value,"");
  assert.equal(s.all("Button")[0]!.props.disabled,true);assert.match(JSON.stringify(s.render()),/저장 중…/);
  request.resolve({});await a;await b;
  assert.deepEqual(busy,[true,false]);assert.match(JSON.stringify(s.render()),/저장했어요/);
  assert.doesNotMatch(JSON.stringify(s.render()),/fixture-secret/);
  const fail=screen("components/deploy.tsx","SecretInput",{target,field:"token",reload:()=>{},onBusyChange:()=>{}},{api:async()=>{throw new Error("fixture-secret");}});
  await fail.all("form")[0]!.props.onSubmit(event);
  assert.equal(fail.all("Button")[0]!.props.disabled,false);
  assert.equal(fail.all("p").find(n=>n.props.role==="alert")!==undefined,true);
  assert.doesNotMatch(JSON.stringify(fail.render()),/fixture-secret/);
});

test("ORB-355 대상 저장 중과 저장 후 재조회 중에는 확인·카드 받기가 꺼진다",()=>{
  const q={data:{targets:[target],defaultTargetId:null,canApprove:true,canConfigure:true},reload:()=>{},refreshing:false};
  const queries={"/api/deploy/targets?projectId=p":q};
  const s=screen("components/deploy.tsx","DeployPanel",{projectId:"p",settings:true}, {},queries);
  s.all("SecretInput")[0]!.props.onBusyChange(true);
  assert.equal(s.all("VerifyTarget")[0]!.props.disabled,true);
  assert.equal(s.all("RequestCard")[0]!.props.pendingTargets.has("t"),true);
  s.all("SecretInput")[0]!.props.reload();
  s.all("SecretInput")[0]!.props.onBusyChange(false);
  assert.equal(s.all("VerifyTarget")[0]!.props.disabled,true,"옛 대상 응답으로 확인하면 안 된다");
  assert.equal(s.all("RequestCard")[0]!.props.readingTargets,true);
  q.data={...q.data,targets:[{...target}]};
  assert.equal(s.all("VerifyTarget")[0]!.props.disabled,true,"저장 전 자격 판의 늦은 응답은 잠금을 풀지 않는다");
  q.data={...q.data,targets:[{...target,credentialRevision:2}]};
  assert.equal(s.all("VerifyTarget")[0]!.props.disabled,false);
});

test("ORB-355 카드 받기는 지연·실패 동안 상태가 보이고 재시도할 수 있다",async()=>{
  const request=deferred<unknown>();let calls=0;
  const s=screen("components/deploy.tsx","RequestCard",{projectId:"p",targets:[target],defaultId:"t",root:"root",pendingTargets:new Set(),readingTargets:false,canConfigure:true,here:false,reload:()=>{}},{post:()=>{calls++;return request.promise;}});
  const submit=s.all("form")[0]!.props.onSubmit;
  const a=submit(event),b=submit(event);assert.equal(calls,1);
  assert.match(JSON.stringify(s.render()),/받는 중…/);
  assert.equal(s.all("Button").find(n=>n.props.type==="submit")!.props.disabled,true);
  request.reject(new Error("Jenkins 응답을 확인해 주세요"));await a;await b;
  assert.match(JSON.stringify(s.render()),/Jenkins 응답/);
  assert.equal(s.all("Button").find(n=>n.props.type==="submit")!.props.disabled,false);
  s.props.readingTargets=true;
  await s.all("form")[0]!.props.onSubmit(event);assert.equal(calls,1,"대상 재조회 중엔 카드 요청 금지");
});

test("ORB-355 다시 확인하고 카드 받기도 필수 입력 검사를 거친다",async()=>{
  class Stale extends Error { raw="STALE_JOB_CONFIG";hint="STALE_JOB_CONFIG"; }
  let calls=0;
  const s=screen("components/deploy.tsx","RequestCard",{projectId:"p",targets:[target],defaultId:"t",root:"root",pendingTargets:new Set(),readingTargets:false,canConfigure:true,here:false,reload:()=>{}},{ApiError:Stale,post:async()=>{calls++;throw new Stale("설정이 바뀌었어요");}});
  await s.all("form")[0]!.props.onSubmit(event);
  const form=s.all("form")[0]!;
  assert.ok(form.props.ref,"다시 받기에서도 브라우저의 필수 입력 검사가 필요하다");
  form.props.ref.current={reportValidity:()=>false};
  s.all("Button").find(n=>n.props.type==="button")!.props.onClick();
  await new Promise(r=>setImmediate(r));
  assert.equal(calls,1,"필수 입력이 비어 있는데 대상 확인을 보내면 안 된다");
});

test("ORB-355 push 미리 읽기는 완료까지 기다리고 이중 읽기·옛 push를 막는다",async()=>{
  const request=deferred<unknown>();let calls=0;
  const s=screen("components/merge-gate.tsx","PushBox",{base:"/api/repos/r",projectId:"p",onPushed:()=>{}},{get:()=>{calls++;return request.promise;}});
  const load=s.all("ActionButton")[0]!.props.onAct;
  let done=false;const a=load().then(()=>{done=true;});await load();
  assert.equal(calls,1);assert.equal(done,false);assert.match(JSON.stringify(s.render()),/push 미리 보기를 읽는 중/);
  assert.equal(s.all("ActionButton")[0]!.props.disabled,true);
  request.resolve({ok:true,state:"ready",viewHash:"hash",remote:"origin",url:"https://example.invalid/repo",branch:"refs/heads/main",sha:"a".repeat(40)});await a;
  assert.equal(s.all("ActionButton").length,2);
  s.all("ActionButton")[1]!.props.onBusyChange(true);
  assert.equal(s.all("ActionButton")[0]!.props.disabled,true,"push 중엔 미리 읽기 금지");
  s.all("ActionButton")[1]!.props.onBusyChange(false);
  const again=load();assert.equal(s.all("ActionButton").length,1,"다시 읽는 동안 옛 push 단추 제거");await again;
});

test("ORB-355 트래커·모니터링 비밀도 지연·성공·실패를 칸에 보이고 중복 저장하지 않는다",async()=>{
  for(const kind of ["tracker","observe"]){
    const request=deferred<unknown>();let calls=0;
    const props=kind==="tracker"?{t:{id:"t",tokenPresent:false},field:"token",onChange:()=>{},onBusyChange:()=>{}}:{sourceId:"s",field:"password",present:false,ready:true,reload:()=>{}};
    const s=screen(kind==="tracker"?"pages/trackers.tsx":"components/observe-secrets.tsx","SecretEditor",props,{api:()=>{calls++;return request.promise;}});
    s.all("Button")[0]!.props.onClick();
    const submit=s.all("form")[0]!.props.onSubmit;
    const a=submit(event),b=submit(event);
    assert.equal(calls,1);assert.match(JSON.stringify(s.render()),/저장 중…/);
    request.resolve({});await a;await b;await new Promise(r=>setImmediate(r));
    assert.match(JSON.stringify(s.render()),/저장했어요/);
    const fail=screen(kind==="tracker"?"pages/trackers.tsx":"components/observe-secrets.tsx","SecretEditor",props,{api:async()=>{throw new Error("fixture-secret");}});
    fail.all("Button")[0]!.props.onClick();await fail.all("form")[0]!.props.onSubmit(event);await new Promise(r=>setImmediate(r));
    assert.ok(fail.all("p").some(n=>n.props.role==="alert"));
    assert.doesNotMatch(JSON.stringify(fail.render()),/fixture-secret/);
  }
});
