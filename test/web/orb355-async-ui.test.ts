import { settingsFrame } from "../helpers/settings-frame.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { transformSync } from "esbuild";
import * as merge from "../../ui/src/lib/merge-gate.ts";
import * as decision from "../../ui/src/lib/decision.ts";
import * as guide from "../../ui/src/lib/deploy-guide.ts";
import * as deployWizard from "../../ui/src/lib/deploy-wizard.ts";
import * as empty from "../../ui/src/lib/empty.ts";
import * as concurrent from "../../ui/src/lib/concurrent.ts";
import * as plain from "../../ui/src/lib/plain.ts";
import * as confirm from "../../ui/src/lib/confirm.ts";
import * as formWhy from "../../ui/src/lib/form-why.ts";
import * as deployText from "../../ui/src/lib/deploy-text.ts";
import * as format from "../../ui/src/lib/format.ts";
import * as checkHelp from "../../ui/src/lib/check-help.ts";
import { fieldAria } from "../helpers/field-mock.ts";

type Node = { type: string; props: Record<string, any>; children: unknown[] };
function screen(file: string, name: string, props: Record<string, any>, api: Record<string, any> = {}, queries: Record<string, any> = {}) {
  const slots: any[] = []; let slot = 0;
  const module = { exports: {} as Record<string, any> };
  const parts = new Proxy({}, { get: (_, key) => String(key) });
  const react = {
    useState(init: any) { const i=slot++; if(!(i in slots))slots[i]=typeof init==="function"?init():init; return [slots[i],(v:any)=>{slots[i]=typeof v==="function"?v(slots[i]):v;}]; },
    useRef(init:any) { const i=slot++; if(!(i in slots))slots[i]={current:init};return slots[i]; },
    useId:()=>"test-id", useEffect:()=>{},
    useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  };
  const raw=readFileSync(new URL(`../../ui/src/${file}`,import.meta.url),"utf8");
  const source=raw+(raw.includes(`export function ${name}(`)?"":`\nexport { ${name} };`);
  runInNewContext(transformSync(source,{loader:"tsx",format:"cjs",jsx:"transform",jsxFactory:"jsx",jsxFragment:"Fragment"}).code,{
    module,exports:module.exports,Error,URLSearchParams,location:{hash:"#/projects/p"},Fragment:"Fragment",
    document:{getElementById:()=>null},
    jsx:(type:string,props:Node["props"]|null,...children:unknown[])=>({type,props:props??{},children}),
    require(key:string) {
      if(key==="react")return react;
      // 공용 부품 갈래는 하나 - 실제 Field·ListGroup 이 그린 오류(role=alert)까지 본다(TESTS-2: 갈래가 둘이면 먼저 것만 돈다)
      if(key==="@/components/common")return new Proxy({...settingsFrame,fieldAria},{get:(target,key)=>key==="__esModule"?false:(target as Record<string,unknown>)[String(key)]??String(key)});
      if(key==="@/lib/api")return {enc:encodeURIComponent,ApiError:class extends Error {},...api};
      if(key==="@/hooks/use-api")return {useApi:(path:string)=>queries[path]??{data:undefined,reload:()=>{}}};
      if(key==="@/hooks/use-directory")return {useDir:()=>({projectOf:()=>({repos:[{rootCommit:"root",name:"repo"}]}),personName:()=>"person"})};
      if(key==="@/lib/store")return {useStore:()=>({person:{id:"owner",role:"owner"}}),bumpChange:()=>{}};
      const libs:Record<string,unknown>={"merge-gate":merge,decision,"deploy-guide":guide,"deploy-wizard":deployWizard,empty,concurrent,plain,confirm,"form-why":formWhy,"deploy-text":deployText,format,"check-help":checkHelp};
      if(key.startsWith("@/lib/")&&libs[key.slice(6)])return libs[key.slice(6)];
      if(key==="cn")return {cn:()=>""};
      return parts;
    },
  });
  const render=()=>{slot=0;return module.exports[name](props);};
  const nodes=(node:unknown):Node[]=>Array.isArray(node)?node.flatMap(nodes):node!==null&&typeof node==="object"&&"type" in node?typeof (node as Node).type==="function"&&Object.values(settingsFrame).includes((node as Node).type)?nodes(((node as Node).type as unknown as Function)({...((node as Node).props),children:(node as Node).children})):[node as Node,...nodes((node as Node).children)]:[];
  const all=(type:string)=>nodes(render()).filter(n=>n.type===type||(typeof n.type==="function"&&(n.type as Function).name===type));
  return {render,all,props};
}
function deferred<T>() { let resolve!:(value:T)=>void,reject!:(error:Error)=>void;const promise=new Promise<T>((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject}; }
const target={id:"t",name:"target",version:1,credentialRevision:1,enabled:true,configHash:"hash",secrets:{username:true,token:true},parameters:{},transport:{kind:"https"},endpoint:"https://example.invalid",job:"job",projectId:"p"};
const event={preventDefault(){},currentTarget:{querySelectorAll:()=>[]}};
// ORB-434: 일반 「배포 카드 받기」는 배포할 커밋을 먼저 읽는다 - 읽은 커밋이 있어야 카드를 받는다
const headRead={"/api/deploy/targets/t/head?root=root&branch=main&remote=origin":{data:{commit:"a".repeat(40),tree:"b".repeat(40)},error:null,reload:()=>{}}};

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

test("ORB-412 token entry blocks matching fixed and enum values before sending", async () => {
  const long = "mock-only-" + "a1".repeat(16);
  for (const parameters of [
    { SAMPLE: { kind: "fixed", value: "prod" } },
    { SAMPLE: { kind: "enum", values: ["public", `prefix-${long}`] } },
  ]) {
    let requests = 0;
    const s = screen("components/deploy.tsx", "SecretInput", { target: { ...target, parameters }, field: "token", reload() {}, onBusyChange() {} },
      { api: async () => { requests++; } });
    s.all("Input")[0]!.props.onChange({ target: { value: parameters.SAMPLE.kind === "fixed" ? "prod" : long } });
    await s.all("form")[0]!.props.onSubmit(event);
    assert.equal(requests, 0);
    assert.equal(s.all("Input")[0]!.props.value, "");
    assert.equal(s.all("Input")[0]!.props["aria-invalid"], true);
    assert.match(JSON.stringify(s.all("p").find(n => n.props.role === "alert")?.children), /매개변수에 이 토큰/);
  }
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
  const s=screen("components/deploy.tsx","RequestCard",{projectId:"p",targets:[target],defaultId:"t",root:"root",pendingTargets:new Set(),readingTargets:false,canConfigure:true,here:false,reload:()=>{}},{post:()=>{calls++;return request.promise;}},headRead);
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
  const s=screen("components/deploy.tsx","RequestCard",{projectId:"p",targets:[target],defaultId:"t",root:"root",pendingTargets:new Set(),readingTargets:false,canConfigure:true,here:false,reload:()=>{}},{ApiError:Stale,post:async()=>{calls++;throw new Stale("설정이 바뀌었어요");}},headRead);
  await s.all("form")[0]!.props.onSubmit(event);
  const form=s.all("form")[0]!;
  assert.ok(form.props.ref,"다시 받기에서도 브라우저의 필수 입력 검사가 필요하다");
  let focused=false;
  form.props.ref.current={querySelectorAll:()=>[{id:"reason",disabled:false,validity:{valid:false,valueMissing:true},focus(){focused=true;}}]};
  s.all("Button").find(n=>n.props.type==="button")!.props.onClick();
  await new Promise(r=>setImmediate(r));
  assert.equal(calls,1,"필수 입력이 비어 있는데 대상 확인을 보내면 안 된다");
  assert.equal(focused,true,"다시 확인에서도 첫 오류 칸으로 초점을 옮긴다");
});

test("ORB-355 push 미리 읽기는 완료까지 기다리고 이중 읽기·옛 push를 막는다",async()=>{
  const request=deferred<unknown>();let calls=0;
  const s=screen("components/merge-gate.tsx","PushBox",{base:"/api/repos/r",projectId:"p",onPushed:()=>{}},{get:()=>{calls++;return request.promise;}});
  const load=s.all("ActionButton")[0]!.props.onAct;
  let done=false;const a=load().then(()=>{done=true;});await load();
  assert.equal(calls,1);assert.equal(done,false);assert.match(JSON.stringify(s.render()),/push할 원격과 branch를 확인하고 있어요\./); // ORB-513 R27: 무엇을 기다리는지(첫 읽기라 원격을 아직 모름)
  assert.equal(s.all("ActionButton")[0]!.props.disabled,true);
  request.resolve({ok:true,state:"ready",viewHash:"hash",remote:"origin",url:"https://example.invalid/repo",branch:"refs/heads/main",sha:"a".repeat(40)});await a;
  assert.equal(s.all("ActionButton").length,2);
  s.all("ActionButton")[1]!.props.onBusyChange(true);
  assert.equal(s.all("ActionButton")[0]!.props.disabled,true,"push 중엔 미리 읽기 금지");
  s.all("ActionButton")[1]!.props.onBusyChange(false);
  const again=load();assert.equal(s.all("ActionButton").length,1,"다시 읽는 동안 옛 push 버튼 제거");await again;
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

const mergeSha="a".repeat(40),otherSha="b".repeat(40);
const pushPreview=(state:string,sha:string|null)=>({ok:state!=="refused",state,sha,remote:"origin",url:"https://example.invalid/repo",branch:"refs/heads/main",viewHash:"hash"});
const gateData=(o:Partial<merge.MergeGate>={}):merge.MergeGate=>({
  verdict:"HOLD",blockers:[],reasons:[],explain:[],notes:[],recentMerges:[],branches:["refs/heads/main"],projectId:"p",targetRef:"refs/heads/main",gateHash:"hash",evidence:null,checkedOut:null,
  targetOid:otherSha,head:mergeSha,base:otherSha,headTree:mergeSha,resultTree:mergeSha,changeId:"change",policy:null,requiredScopes:[],...o,
});

test("FX 5: 진행 막대는 확인한 단계만 세고 건너뛰었어도 종료를 표시한다", () => {
  for (const [status, appVerification, reason, count, label] of [
    ["succeeded", "앱 검증 미설정", "", 6, "끝 · 앱 확인 안 함"], // ORB-511 R19: 끝난 배포는 앱 확인을 건너뛰었어도 막대를 끝까지(글이 건너뜀을 말한다)
    ["succeeded", "앱 자료의 커밋 일치", "", 6, "끝"],
    ["succeeded", "앱 검증 대기", "", 4, "앱 확인"],
    ["failed", "", "JENKINS_FAILURE", 3, "빌드"],
    ["unknown", "", "", undefined, "현재 단계 확인 못 함"],
  ] as const) {
    const view = deployText.deploymentView({ status, appVerification, reason });
    const rendered = screen("components/deploy.tsx", "DeployProgress", { view });
    assert.deepEqual(rendered.all("progress").map((n) => [n.props["aria-label"], n.props.value, n.props.max]), [["확인한 배포 단계", count, 6]]);
    assert.ok(JSON.stringify(rendered.all("p")).includes(label));
  }
});

test("ORB-199 화면 렌더: merge 전·기록 없음·다른 branch·읽기 실패에는 PushBox가 없고 해당 merge 뒤에만 그린다",()=>{
  const record={targetRef:"refs/heads/main",newOid:mergeSha,at:"now"};
  const alreadyMerged={code:"ALREADY_MERGED",message:"이미 합쳤어요"};
  const cases:[merge.MergeGate|undefined,boolean][]=[
    [undefined,false],
    [gateData(),false],
    [gateData({verdict:"PASS"}),false],
    [gateData({blockers:[alreadyMerged]}),false],
    [gateData({mergedRecord:record}),false],
    [gateData({blockers:[alreadyMerged],mergedRecord:{...record,targetRef:"refs/heads/other"}}),false],
    [gateData({blockers:[alreadyMerged],mergedRecord:record}),true],
  ];
  for(const [data,visible] of cases) {
    const s=screen("components/merge-gate.tsx","MergeGatePanel",{base:"/api/repos/r",gate:{data,reload:()=>{}},setTarget:()=>{}});
    assert.equal(s.all("PushBox").length,visible?1:0,JSON.stringify(data));
    if(visible) {
      assert.equal(s.all("PushBox")[0]!.props.base,"/api/repos/r");
      assert.equal(s.all("PushBox")[0]!.props.projectId,"p");
    }
  }
  const failed=screen("components/merge-gate.tsx","MergeGatePanel",{base:"/api/repos/r",gate:{data:gateData({blockers:[alreadyMerged],mergedRecord:record}),error:new Error("read failed"),reload:()=>{}},setTarget:()=>{}});
  assert.equal(failed.all("PushBox").length,0);
});

test("RF2 push 응답 SHA만 단계에 기록하고 다른 merge의 결과로 배포 단계에 가지 않는다",()=>{
  for(const restored of [true,false]) {
    const data=gateData({verdict:restored?"HOLD":"PASS",blockers:restored?[{code:"ALREADY_MERGED",message:"이미 합쳤어요"}]:[],mergedRecord:restored?{targetRef:"refs/heads/main",newOid:mergeSha,at:"now"}:null});
    const s=screen("components/merge-gate.tsx","MergeGatePanel",{base:"/api/repos/r",gate:{data,reload:()=>{}},setTarget:()=>{}});
    if(!restored) {
      assert.equal(s.all("PushBox").length,0);
      s.all("ActionButton").find(n=>n.props.busyLabel==="merge 중…")!.props.after({newOid:mergeSha,targetRef:"refs/heads/main",oldOid:otherSha});
      s.props.settling=true;
    }
    assert.equal(s.all("ActionProgress")[0]!.props.current,"push");
    const box=s.all("PushBox")[0]!;
    box.props.onPushed(otherSha);
    assert.equal(s.all("ActionProgress")[0]!.props.current,"push","다른 merge의 SHA는 이 화면의 완료 근거가 아니다");
    assert.equal(box.props.mergeSha,mergeSha);
    box.props.onPushed(mergeSha);
    assert.equal(s.all("ActionProgress")[0]!.props.current,"deploy");
  }
});

test("RG main merge·push 뒤 branch를 바꾸면 이전 완료 상태와 PushBox가 사라진다",()=>{
  for(const pushed of [false,true]) {
    const q={data:gateData({verdict:"PASS"}),reload:()=>{}};
    const s=screen("components/merge-gate.tsx","MergeGatePanel",{base:"/api/repos/r",gate:q,setTarget:()=>{}});
    s.all("ActionButton").find(n=>n.props.busyLabel==="merge 중…")!.props.after({newOid:mergeSha,targetRef:"refs/heads/main",oldOid:otherSha});
    s.props.settling=true;
    assert.equal(s.all("PushBox").length,1);
    if(pushed)s.all("PushBox")[0]!.props.onPushed(mergeSha);
    assert.equal(s.all("ActionProgress")[0]!.props.current,pushed?"deploy":"push");
    q.data=gateData({targetRef:"refs/heads/other"});
    s.props.settling=false;
    assert.equal(s.all("PushBox").length,0);
    assert.equal(s.all("ActionProgress")[0]!.props.current,"decision");
    assert.doesNotMatch(JSON.stringify(s.render()),/merge 했어요|push 미리 보기를 읽고/);
    q.data=gateData({blockers:[{code:"ALREADY_MERGED",message:"이미 합쳤어요"}],mergedRecord:{targetRef:"refs/heads/main",newOid:mergeSha,at:"now"}});
    assert.equal(s.all("PushBox").length,1,"같은 branch로 돌아오면 서버가 확인한 해당 결과를 쓴다");
    assert.equal(s.all("ActionProgress")[0]!.props.current,pushed?"deploy":"push");
  }
});

test("RF2 up-to-date 미리 보기는 실제 SHA를 전달하고 같은 merge일 때만 배포를 안내한다",async()=>{
  for(const [state,sha] of [["up-to-date",mergeSha],["up-to-date",otherSha],["up-to-date",null],["ready",mergeSha],["refused",mergeSha]] as const) {
    const seen:unknown[]=[];
    const s=screen("components/merge-gate.tsx","PushBox",{base:"/api/repos/r",projectId:"p",mergeSha,onPushed:(sha:unknown)=>seen.push(sha)},{get:async()=>pushPreview(state,sha)});
    const reading=s.all("ActionButton")[0]!.props.onAct();
    assert.deepEqual(seen,[null]);
    await reading;
    assert.deepEqual(seen,state==="up-to-date"&&sha!==null?[null,sha]:[null]);
    const next=s.all("Button").filter(n=>n.children.includes("배포 칸으로"));
    assert.equal(next.length,state==="up-to-date"&&sha===mergeSha?1:0);
    if(state==="up-to-date"&&sha===otherSha) assert.match(JSON.stringify(s.render()),/다른 커밋/);
  }
});

test("RF2 push 실행 결과도 응답 SHA를 전달하고 같은 merge일 때만 배포를 안내한다",async()=>{
  for(const state of ["pushed","up-to-date"]) for(const sha of [mergeSha,otherSha]) {
    const seen:unknown[]=[];
    const s=screen("components/merge-gate.tsx","PushBox",{base:"/api/repos/r",projectId:"p",mergeSha,onPushed:(sha:unknown)=>seen.push(sha)},{get:async()=>pushPreview("ready",mergeSha),post:async()=>pushPreview(state,sha)});
    await s.all("ActionButton")[0]!.props.onAct();
    assert.deepEqual(seen,[null]);
    const action=s.all("ActionButton")[1]!;
    const result=await action.props.onAct(action.props.freeze());
    action.props.after(result);
    assert.deepEqual(seen,[null,sha]);
    assert.equal(s.all("Button").filter(n=>n.children.includes("배포 칸으로")).length,sha===mergeSha?1:0);
    if(sha===otherSha) assert.match(JSON.stringify(s.render()),/다른 커밋/);
  }
});

test("RF2 이미 push된 커밋도 배포 카드가 원격 미반영으로 막히면 fetch 후 다시 받도록 안내한다",async()=>{
  const s=screen("components/merge-gate.tsx","PushBox",{base:"/api/repos/r",projectId:"p",mergeSha,onPushed:()=>{}},{get:async()=>pushPreview("up-to-date",mergeSha)});
  await s.all("ActionButton")[0]!.props.onAct();
  const tree=JSON.stringify(s.render());
  assert.match(tree,/배포 카드가.*원격에 없다고 하면/);
  assert.match(tree,/git fetch/);
  assert.ok(s.all("code").some(n=>n.children.includes("origin")),"미리 보기에서 확인한 원격 이름을 안내한다");
  assert.match(tree,/새 배포 카드를 받아/);
});
