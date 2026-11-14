import { useId, useState } from "react";
import { ActionButton, ErrorState, Notice, Section, Tone, When } from "@/components/common";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { api, del, enc, post } from "@/lib/api";
import { budgetHoldText, deployErrorText } from "@/lib/deploy-text";
import { bumpChange, sessionStore, useStore } from "@/lib/store";
import type { Approval, DeployTarget, Deployment, ProjectMember } from "@/lib/types";
const states: Record<string,string> = {reserved:"요청 준비",queued:"대기",running:"실행 중",succeeded:"Jenkins 빌드 성공 · 앱 검증 대기",failed:"실패",aborted:"중단",unknown:"모름 · 재전송하지 않음",held:"보류"};
function SecretInput({ target, field, reload }: {target:DeployTarget;field:"token"|"username";reload:()=>void}) {
 const id=useId(),[value,setValue]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 return <form className="space-y-2" onSubmit={async e=>{e.preventDefault();const secret=value;setValue("");setBusy(true);setError("");try{await api("PUT","/api/deploy/targets/"+enc(target.id)+"/secret",{field,value:secret});reload();}catch(e){setError(e instanceof Error?e.message:"금고 저장 실패");}finally{setBusy(false);}}}>
  <label className="block text-sm" htmlFor={id}>{field==="token"?"Jenkins API 토큰":"Jenkins 사용자 이름"} · {target.secrets[field]===null?"확인 불가":target.secrets[field]?"있음":"없음"}</label>
  <div className="flex gap-2"><Input id={id} type="password" autoComplete="new-password" required value={value} onChange={e=>setValue(e.target.value)} aria-label={field==="token"?"새 Jenkins API 토큰":"새 Jenkins 사용자 이름"}/>
   <Button type="submit" size="sm" disabled={busy}>저장</Button>
   {target.secrets[field]&&<ActionButton size="sm" variant="ghost" onAct={()=>del("/api/deploy/targets/"+enc(target.id)+"/secret?field="+field)} after={reload}>지우기</ActionButton>}
  </div>{error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 </form>;
}
function TargetEditor({projectId,target,reload}:{projectId:string;target?:DeployTarget;reload:()=>void}) {
 const id=useId(),[name,setName]=useState(target?.name??""),[endpoint,setEndpoint]=useState(target?.endpoint??""),
 [job,setJob]=useState(target?.job??""),[kind,setKind]=useState(target?.transport.kind??"https"),
 [source,setSource]=useState(target?.transport.kind==="ssh-tunnel"?target.transport.sourceId:""),
 [rules,setRules]=useState(JSON.stringify(target?.parameters??{},null,2)),[artifact,setArtifact]=useState(target?.artifact??""),
 [error,setError]=useState(""),[busy,setBusy]=useState(false);
 const sources=useApi<{sources:{id:string;name:string;connection:{kind:string}}[]}>(kind==="ssh-tunnel"?"/api/observe/sources?projectId="+enc(projectId):null);
 return <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-medium">{target?"연결 설정 바꾸기":"배포 대상 추가"}</summary>
 <form className="mt-3 grid gap-3" onSubmit={async e=>{e.preventDefault();setError("");setBusy(true);try{
   const parameters:unknown=JSON.parse(rules);await api(target?"PATCH":"POST",target?"/api/deploy/targets/"+enc(target.id):"/api/deploy/targets",{name,projectId,endpoint,job,transport:kind==="https"?{kind}:{kind,sourceId:source},parameters,artifact:artifact||null,...(target?{version:target.version}:{})});reload();
  }catch(e){setError(e instanceof SyntaxError?"파라미터 규칙 JSON을 확인해 주세요":e instanceof Error?e.message:"저장 실패");}finally{setBusy(false);}}}>
  <label htmlFor={id+"name"}>대상 이름<Input id={id+"name"} required value={name} onChange={e=>setName(e.target.value)}/></label>
  <label htmlFor={id+"kind"}>운반<select className="block w-full rounded-md border p-2 text-sm" id={id+"kind"} value={kind} onChange={e=>setKind(e.target.value as "https"|"ssh-tunnel")}><option value="https">HTTPS</option><option value="ssh-tunnel">등록 SSH 원천의 터널</option></select></label>
  {kind==="ssh-tunnel"&&<label htmlFor={id+"source"}>SSH 원천<select id={id+"source"} className="block w-full rounded-md border p-2 text-sm" required value={source} onChange={e=>setSource(e.target.value)}><option value="">원천 선택</option>{sources.data?.sources.filter(s=>s.connection.kind==="ssh").map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
  <label htmlFor={id+"endpoint"}>Jenkins 주소<Input id={id+"endpoint"} required value={endpoint} onChange={e=>setEndpoint(e.target.value)} placeholder={kind==="https"?"https://…":"http://127.0.0.1:원격포트"}/></label>
  <label htmlFor={id+"job"}>고정 job<Input id={id+"job"} required value={job} onChange={e=>setJob(e.target.value)}/></label>
  <label htmlFor={id+"rules"}>허용 파라미터 규칙(JSON)<Textarea id={id+"rules"} value={rules} onChange={e=>setRules(e.target.value)}/></label>
  <p className="text-xs text-muted-foreground">규칙: fixed(value), enum(values), string(max), integer(min/max). ORBIT_DEPLOYMENT_ID·ORBIT_COMMIT은 자동으로 붙어요.</p>
  <label htmlFor={id+"artifact"}>앱 검증 artifact 경로(선택)<Input id={id+"artifact"} value={artifact} onChange={e=>setArtifact(e.target.value)}/></label>
  <Button type="submit" disabled={busy}>연결 정보 저장</Button>{error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 </form></details>;
}
function RequestCard({projectId,targets,root}:{projectId:string;targets:DeployTarget[];root?:string}) {
 const dir=useDir(),id=useId(),[selected,setSelected]=useState(""),[repo,setRepo]=useState(root??""),[branch,setBranch]=useState("main"),[remote,setRemote]=useState("origin"),[reason,setReason]=useState(""),[evidence,setEvidence]=useState(""),[values,setValues]=useState<Record<string,string>>({}),[error,setError]=useState(""),[busy,setBusy]=useState(false);
 const target=targets.find(t=>t.id===selected)??targets.find(t=>t.enabled);
 const project=dir.projectOf(projectId),rootCommit=repo||project?.repos[0]?.rootCommit;
 return <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-medium">배포 카드 받기</summary>
 <form className="mt-3 grid gap-3" onSubmit={async e=>{e.preventDefault();if(!target)return;setBusy(true);setError("");try{
  const parameters=Object.fromEntries(Object.entries(target.parameters).map(([name,r])=>[name,r.kind==="fixed"?r.value:values[name]??(r.kind==="enum"?r.values[0]:"")]));
  const a=await post<Approval>("/api/deploy/targets/"+enc(target.id)+"/cards",{root:rootCommit,branch,remote,reason,evidence:evidence||"검사·리뷰·머지 증거 미제공",parameters});location.hash="#/approvals/"+enc(a.id);bumpChange();
 }catch(e){setError(e instanceof Error?e.message:"카드 발급 실패");}finally{setBusy(false);}}}>
  <label htmlFor={id+"target"}>배포 대상<select id={id+"target"} className="block w-full rounded-md border p-2 text-sm" value={target?.id??""} onChange={e=>{setSelected(e.target.value);setValues({});}}><option value="">대상 선택</option>{targets.filter(t=>t.enabled).map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
  <label htmlFor={id+"repo"}>저장소<select id={id+"repo"} className="block w-full rounded-md border p-2 text-sm" required value={rootCommit??""} onChange={e=>setRepo(e.target.value)}>{project?.repos.map(r=><option key={r.rootCommit} value={r.rootCommit}>{r.name}</option>)}</select></label>
  <div className="grid gap-3 sm:grid-cols-2"><label htmlFor={id+"branch"}>배포 가지<Input id={id+"branch"} required value={branch} onChange={e=>setBranch(e.target.value)}/></label><label htmlFor={id+"remote"}>원격 추적 이름<Input id={id+"remote"} required value={remote} onChange={e=>setRemote(e.target.value)}/></label></div>
  {target&&Object.entries(target.parameters).map(([name,r])=><label key={name} htmlFor={id+name}>{name}{r.kind==="enum"?<select id={id+name} className="block w-full rounded-md border p-2 text-sm" value={values[name]??r.values[0]} onChange={e=>setValues(v=>({...v,[name]:e.target.value}))}>{r.values.map(v=><option key={v}>{v}</option>)}</select>:<Input id={id+name} required readOnly={r.kind==="fixed"} value={r.kind==="fixed"?r.value:values[name]??""} onChange={e=>setValues(v=>({...v,[name]:e.target.value}))}/>}</label>)}
  <label htmlFor={id+"reason"}>배포 이유<Textarea id={id+"reason"} required value={reason} onChange={e=>setReason(e.target.value)}/></label>
  <label htmlFor={id+"evidence"}>검사·리뷰·머지 증거와 빈틈<Textarea id={id+"evidence"} value={evidence} onChange={e=>setEvidence(e.target.value)}/></label>
  <Button disabled={busy||!target||!rootCommit} type="submit">내용을 고정하고 카드 받기</Button>
  {error&&<p role="alert" className="text-sm text-destructive">{error}{budgetHoldText(error)&&<> <a className="underline" href="#/budget">예산 화면 열기</a></>}</p>}
 </form></details>;
}
export function DeploymentStatus({d,reload}:{d:Deployment;reload:()=>void}) {
 const session=useStore(sessionStore),dir=useDir();
 const refresh=()=>{reload();bumpChange();};
 return <div className="space-y-2 rounded-lg border p-3 text-sm">
  <div className="flex flex-wrap gap-2"><Tone tone={d.status==="succeeded"?"ok":d.status==="failed"?"bad":"warn"}>{states[d.status]??d.status}</Tone><span>{d.reason==="COMMIT_NOT_ON_REMOTE"?"원격에 올라가지 않은 커밋일 수 있어요":d.reason==="TRANSPORT_IDENTITY_CHANGED"?"운반 정체가 바뀌어 조정할 수 없어요. 전체 owner가 결과 모름으로 확인하고 잠금을 풀어 주세요.":d.lockReleased?"결과 모름 확인됨":deployErrorText(d.reason)}</span></div>
  <p className="break-all font-mono text-xs">{d.id} · queue {d.queueId??"미확인"} · build {d.buildNumber??"미확인"}</p><p>{d.appVerification}</p>
  {d.lockReleased?<Notice tone="warn">결과를 모른 채 사람이 잠금을 풀었어요. {dir.personName(d.lockReleased.by)} · <When iso={d.lockReleased.at}/></Notice>:d.status==="unknown"?<div className="flex flex-wrap gap-2">
   <ActionButton variant="outline" size="sm" onAct={()=>post("/api/deploy/deployments/"+enc(d.id)+"/reconcile")} after={refresh}>상태 다시 확인(GET만)</ActionButton>
   {session?.person.role==="owner"&&<ActionButton variant="destructive" size="sm" danger
    freeze={()=>({id:d.id,updatedAt:d.updatedAt})} changed={f=>f===null||f.id!==d.id||f.updatedAt!==d.updatedAt}
    onAct={f=>f?post("/api/deploy/deployments/"+enc(f.id)+"/release-lock",{acknowledgeUnknown:true,seenUpdatedAt:f.updatedAt}):Promise.reject(new Error("배포 상태를 다시 읽어 주세요"))}
    confirmTitle="결과 모름으로 확인하고 잠금을 풀까요?" confirm="Jenkins에 요청을 보내지 않아요. 원격 작업이 계속 실행 중일 수 있어 다음 배포와 겹칠 수 있어요. 이 기록은 결과 모름으로 남고, 누가 언제 풀었는지 기록해요."
    confirmLabel="결과 모름으로 잠금 풀기" after={refresh}>결과 모름으로 확인하고 잠금 풀기</ActionButton>}
  </div>:null}
 </div>;
}
/** 배포 읽기는 전체 owner 이거나 그 프로젝트 구성원만 된다 — 아니면 부르지 않는다(403 콘솔 오류 없음). 권한은 서버가 정한다. */
function useDeployReadable(projectId:string|null|undefined):boolean {
 const session=useStore(sessionStore),owner=session?.person.role==="owner";
 const detail=useApi<{members:ProjectMember[]}>(!owner&&projectId?"/api/projects/"+enc(projectId):null);
 return owner||detail.data?.members.some(m=>m.personId===session?.person.id)===true;
}
export function DeployPanel({projectId,root,settings=false}:{projectId:string;root?:string;settings?:boolean}) {
 const readable=useDeployReadable(projectId);
 const q=useApi<{targets:DeployTarget[];canApprove:boolean;canConfigure:boolean}>(readable?"/api/deploy/targets?projectId="+enc(projectId):null);
 const d=useApi<{deployments:Deployment[]}>(readable?"/api/deploy/deployments?projectId="+enc(projectId):null);
 const reload=()=>{q.reload();d.reload();bumpChange();};
 if(q.error)return <Notice tone="warn">배포: {q.error.message}</Notice>;
 if(!q.data)return null;
 return <Section title={settings?"배포 대상":"배포"}><div className="space-y-4">
  <p className="text-sm text-muted-foreground">사람이 적용한 카드로 Jenkins에 한 번만 요청해요.</p>
  {settings&&q.data.canConfigure&&<><Notice tone="info">연결 저장 → 사용자 이름·토큰 입력 → 대상 확인 순서예요. config.xml 읽기에 Jenkins ExtendedRead 권한이 필요해요.</Notice><TargetEditor projectId={projectId} reload={reload}/></>}
  {settings&&q.data.targets.map(t=><div key={t.id} className="space-y-3 rounded-xl border p-4"><div className="flex flex-wrap gap-2"><b>{t.name}</b><Tone tone={t.enabled?"ok":"warn"}>{t.enabled?"확인됨":"설정 확인 필요"}</Tone></div><p className="break-all text-xs">{t.endpoint} · {t.job} · {t.transport.kind}</p>
   {t.transportIdentityChanged&&<Notice tone="warn">운반 정체가 바뀌어 조정할 수 없어요. {t.settingsLocked?"전체 owner가 결과 모름으로 확인하고 잠금을 풀어 주세요.":"연결 설정을 저장한 뒤 대상을 다시 확인해 주세요."}</Notice>}
   {q.data!.canConfigure&&<>{t.settingsLocked?<Notice tone="warn">진행 중이거나 결과를 모르는 배포가 있어 연결 설정은 잠겨 있어요. 운반 정체가 같으면 사용자 이름·토큰을 바꾸고 상태를 다시 확인할 수 있어요.</Notice>:<TargetEditor key={t.id+":"+t.version} projectId={projectId} target={t} reload={reload}/>}<SecretInput target={t} field="username" reload={reload}/><SecretInput target={t} field="token" reload={reload}/><div className="flex gap-2"><ActionButton variant="outline" size="sm" disabled={t.transportIdentityChanged} onAct={()=>post("/api/deploy/targets/"+enc(t.id)+"/verify",{version:t.version})} after={reload}>대상 확인·사용</ActionButton><ActionButton variant="ghost" size="sm" disabled={t.settingsLocked} onAct={()=>api("PATCH","/api/deploy/targets/"+enc(t.id),{version:t.version,enabled:false})} after={reload}>사용 중지</ActionButton></div></>}
  </div>)}
  {q.data.canApprove&&<RequestCard projectId={projectId} targets={q.data.targets} root={root}/>}
  {d.error&&<ErrorState error={d.error}/>}
  {d.data?.deployments.slice(0,10).map(row=><DeploymentStatus key={row.id} d={row} reload={reload}/>)}
 </div></Section>;
}
export function DeployApproval({a}:{a:Approval}) {
 const readable=useDeployReadable(a.projectId);
 const q=useApi<{deployments:Deployment[]}>(readable&&a.projectId?"/api/deploy/deployments?projectId="+enc(a.projectId):null);
 const d=q.data?.deployments.find(d=>d.approvalId===a.id);
 return <div className="mt-4 space-y-3">{d?<DeploymentStatus d={d} reload={q.reload}/>:a.status==="applied"&&a.answer==="approve"?<ActionButton freeze={()=>({id:a.id,version:a.version,viewHash:a.viewHash})} changed={f=>f===null||f.id!==a.id||f.version!==a.version||f.viewHash!==a.viewHash} onAct={f=>f?post("/api/deploy/cards/"+enc(f.id)+"/apply",{version:f.version,seenViewHash:f.viewHash}):Promise.reject(new Error("카드를 다시 읽어 주세요"))} after={q.reload} confirm="승인 내용을 다시 확인하고 배포 요청을 한 번 보내요.">승인한 배포 요청</ActionButton>:null}<p className="text-xs text-muted-foreground">머지 승인과 배포 승인은 별개예요.</p></div>;
}
