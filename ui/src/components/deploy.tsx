import { useEffect, useId, useRef, useState } from "react";
import { ActionButton, EmptyState, ErrorState, FormActions, NeedBox, Notice, Section, StateBadge, StatusStrip, Tone, When, Why } from "@/components/common";
import { Plus } from "lucide-react";
import { focusSection } from "@/lib/focus-section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useApi } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { ApiError, api, del, enc, post } from "@/lib/api";
import { DEPLOY_PAGE, deploymentView, budgetHoldText, deployErrorText, deployMoreText, deployNextSteps, failureHelp, transportText } from "@/lib/deploy-text";
import { ARTIFACT_HINT, DEFAULT_PICK_HINT, FREESTYLE_STEPS, JENKINS_NEEDS, JENKINSFILE_EXAMPLE, PIPELINE_FIRST_RUN, TARGET_DELETE_CONFIRM, TARGET_DELETING_NOTE, TARGET_KEEP_NOTE, TOKEN_HOW, checkLines, checksOf, deployFormHref, pickTarget, targetOffConfirm } from "@/lib/deploy-guide";
export { DEPLOY_PANEL_ID, DEPLOY_FORM_ID, deployFormHref } from "@/lib/deploy-guide";
import { deployAddId, deployListId, deployNeed, deployOffId, deployTargetsEmpty } from "@/lib/empty";
import { secretDeleteConfirm } from "@/lib/confirm";
import { josa } from "@/lib/plain";
import { lostTargetName, lostTargetText } from "@/lib/concurrent";
import { TARGET_STATE } from "@/lib/labels";
import { deployReasonLine, deployRetryable } from "@/lib/run-text";
import { JOB_FIX_WHY, firstWhy, jobPathWhy, missingWhy } from "@/lib/form-why";
import { bumpChange, sessionStore, useStore } from "@/lib/store";
import type { Approval, DeployTarget, Deployment, JobCheck, ProjectMember } from "@/lib/types";
function SecretInput({ target, field, reload, onBusyChange }: {target:DeployTarget;field:"token"|"username";reload:()=>void;onBusyChange:(busy:boolean)=>void}) {
 const id=useId(),pending=useRef(false),[value,setValue]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false),[saved,setSaved]=useState(false);
 const ask=secretDeleteConfirm(field==="token"?"Jenkins API 토큰":"Jenkins 사용자 이름");
 return <form className="space-y-2" aria-busy={busy} onSubmit={async e=>{e.preventDefault();if(pending.current)return;pending.current=true;const secret=value;setValue("");setBusy(true);onBusyChange(true);setSaved(false);setError("");try{await api("PUT","/api/deploy/targets/"+enc(target.id)+"/secret",{field,value:secret});setSaved(true);reload();}catch{setError("저장하지 못했어요 - 시크릿 저장소 상태를 확인한 뒤 다시 입력해 주세요");}finally{pending.current=false;setBusy(false);onBusyChange(false);}}}>
  <label className="block text-sm" htmlFor={id}>{field==="token"?"Jenkins API 토큰":"Jenkins 사용자 이름"} · {target.secrets[field]===null?"확인 불가":target.secrets[field]?"있음":"없음"}</label>
  <div className="flex gap-2"><Input id={id} type="password" autoComplete="new-password" required value={value} onChange={e=>{setValue(e.target.value);setSaved(false);setError("");}} aria-label={field==="token"?"새 Jenkins API 토큰":"새 Jenkins 사용자 이름"}/>
   <Button type="submit" size="sm" disabled={busy}>{busy?"저장 중…":"저장"}</Button>
   {target.secrets[field]&&<ActionButton size="sm" variant="ghost" disabled={busy} disabledReason="저장 중… 끝나면 지울 수 있어요" busyLabel="지우는 중…" onBusyChange={onBusyChange} confirmTitle={ask.title} confirm={ask.body} confirmLabel={ask.label} danger onAct={()=>del("/api/deploy/targets/"+enc(target.id)+"/secret?field="+field)} after={reload}>지우기</ActionButton>}
  </div>{busy?<p role="status" className="text-xs text-muted-foreground">저장 중… 끝나면 대상을 확인할 수 있어요.</p>:saved&&<p role="status" className="text-xs text-muted-foreground">저장했어요. 다음: 대상 확인·사용</p>}{error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 </form>;
}
/** 처음 연결하는 사람용 Jenkins job 준비 안내(ORB-221) — 필요한 것·토큰·Freestyle 순서·Pipeline 예시(복사). */
function JenkinsGuide() {
 const [copied,setCopied]=useState("");
 return <details className="rounded-md border bg-muted/30 p-3 text-sm"><summary className="cursor-pointer font-medium">Jenkins 준비하기 - 처음 연결하면 먼저 읽어 주세요</summary>
  <div className="mt-2 space-y-3">
   <div><p className="font-medium">job 에 필요한 것</p><ul className="list-disc space-y-1 pl-5">{JENKINS_NEEDS.map(x=><li key={x}>{x}</li>)}</ul></div>
   <p>{TOKEN_HOW}</p>
   <div><p className="font-medium">Freestyle job 이면</p><ol className="list-decimal space-y-1 pl-5">{FREESTYLE_STEPS.map(x=><li key={x}>{x}</li>)}</ol></div>
   <div><div className="flex items-center gap-2"><p className="font-medium">Pipeline job 이면 - 스크립트 예시</p><Button type="button" size="xs" variant="outline" onClick={()=>{navigator.clipboard?.writeText(JENKINSFILE_EXAMPLE).then(()=>setCopied("복사했어요"),()=>setCopied("복사하지 못했어요 - 직접 골라 복사해 주세요"));}}>복사</Button>{copied&&<span role="status" className="text-xs text-muted-foreground">{copied}</span>}</div>
    <pre className="mt-1 max-h-72 overflow-auto rounded-md border bg-background p-2 text-xs">{JENKINSFILE_EXAMPLE}</pre>
    <p className="mt-1 text-xs text-muted-foreground">{PIPELINE_FIRST_RUN}</p></div>
  </div></details>;
}
/** 대상 확인 결과 체크리스트(ORB-221) — 된 것 / 빠진 것 / 고치는 법을 한 번에. */
export function CheckList({checks}:{checks:readonly JobCheck[]}) {
 const tone={ok:"ok",bad:"bad",warn:"warn",muted:"muted"} as const,sym={ok:"✓",bad:"✕",warn:"!",muted:"-"} as const; // 색만으로 구분하지 않게 기호도(ORB-255)
 return <ul aria-label="대상 확인 결과" className="space-y-1 text-sm">{checkLines(checks).map(c=><li key={c.id}><div className="flex flex-wrap items-center gap-2"><Tone tone={tone[c.tone]}><span aria-hidden="true">{sym[c.tone]}</span>{c.state}</Tone><span>{c.label}{c.required?"":" (권장)"}</span></div>{c.fix&&<p className="pl-2 text-xs text-muted-foreground">{c.fix}</p>}</li>)}</ul>;
}
/** 기본 배포 대상 정하기·풀기(ORB-233) — 켜지고 확인된 대상만. 끄거나 지우면 서버가 기본에서 뺀다. */
function DefaultButton({t,projectId,isDefault,reload}:{t:DeployTarget;projectId:string;isDefault:boolean;reload:()=>void}){
 if(isDefault)return <ActionButton variant="ghost" size="sm" onAct={()=>api("PUT","/api/deploy/default",{projectId,targetId:null})} after={reload}>기본 해제</ActionButton>;
 if(!(t.enabled&&t.configHash&&!t.archived&&!t.deleting))return null;
 return <ActionButton variant="outline" size="sm" onAct={()=>api("PUT","/api/deploy/default",{projectId,targetId:t.id})} after={reload}>기본으로</ActionButton>;
}
/** 완전히 지우기 — 한 번도 쓰이지 않은 대상만(서버도 다시 확인). 쓰인 대상은 왜 못 지우는지만 보인다. */
function DeleteTarget({t,reload}:{t:DeployTarget;reload:()=>void}){
 if(t.used)return <span className="text-xs text-muted-foreground">{TARGET_KEEP_NOTE}</span>;
 return <>{t.deleting&&<span className="text-xs text-destructive">{TARGET_DELETING_NOTE}</span>}<ActionButton variant="ghost" size="sm" disabled={t.settingsLocked} confirm={TARGET_DELETE_CONFIRM} confirmLabel="완전히 지우기" onAct={()=>del("/api/deploy/targets/"+enc(t.id)+"?version="+t.version)} disabledReason="진행 중이거나 결과를 모르는 배포가 있어 지울 수 없어요" after={reload}>완전히 지우기</ActionButton></>;
}
/** 마지막 대상 확인이 실패였으면 이유 + 고칠 곳을 칸에 남긴다(ORB-273 — 알림은 4초 뒤 사라진다). 성공·확인 전이면 아무것도 그리지 않는다. */
export function verifyFailLine(v:{ok:boolean;reason:string}|null|undefined):{text:string;fix:string}|null{
 if(!v||v.ok)return null;
 // 문장 표(deploy-text)가 이미 다음 길을 담는다 — 자격 문제만 고칠 칸(바로 아래 비밀 칸)을 가리킨다.
 const fix=v.reason==="AUTH_REJECTED"||v.reason==="CREDENTIALS_MISSING"?"사용자 이름·토큰 칸에서 바꾼 뒤 다시 확인해 주세요.":"";
 const text=deployErrorText(v.reason);
 return {text:text===v.reason?VERIFY_FAILED_TEXT:text,fix};
}
/** 대상 줄(누구나 봄)에 남는 마지막 확인 실패 — 고치는 사람이 아니어도 왜 '설정 확인 필요'인지 안다. */
function LastVerifyLine({t}:{t:DeployTarget}) {
 const fail=verifyFailLine(t.lastVerify);
 if(!fail||!t.lastVerify)return null;
 return <p role="status" className="text-xs text-pretty text-bad"><span aria-hidden="true">✕ </span>마지막 확인 실패 - {fail.text}{fail.fix&&" "+fail.fix} <When iso={t.lastVerify.at} prefix="· " className="text-xs"/></p>;
}
/** 운반 종류의 화면 이름(ORB-296 S12) — 서버 TRANSPORT_LABEL·고르는 칸과 같은 말. */
const VERIFY_FAILED_TEXT="대상 확인을 마치지 못했어요 - Jenkins 주소·연결 방식을 확인한 뒤 다시 확인해 주세요.";
function VerifyTarget({t,reload,disabled=false,onBusyChange}:{t:DeployTarget;reload:()=>void;disabled?:boolean;onBusyChange:(busy:boolean)=>void}) {
 const [checks,setChecks]=useState<JobCheck[]|null>(null);
 return <div className="space-y-2"><ActionButton variant="outline" size="sm" busyLabel="확인 중…" onBusyChange={onBusyChange} ok="대상을 확인했어요. 다음: 배포 카드 받기" disabled={disabled||t.transportIdentityChanged} disabledReason={disabled?"저장·확인 결과를 읽는 중이에요 - 끝나면 대상을 확인할 수 있어요":"연결 방식 정체가 바뀌어 지금은 확인할 수 없어요 - 위 안내대로 먼저 풀어 주세요"} onAct={async()=>{try{return await post<DeployTarget&{checks?:JobCheck[]}>("/api/deploy/targets/"+enc(t.id)+"/verify",{version:t.version});}catch(e){setChecks(checksOf(e));reload();throw e;}}} after={r=>{setChecks(checksOf(r));reload();}}>대상 확인·사용</ActionButton>{checks&&<CheckList checks={checks}/>}</div>;
}
/**
 * 배포 양식 모양을 공통 양식(SpecForm)과 같게(ORB-266 Z-21): 칸 이름 13px 굵게 · 고르기 상자 알약형 36px · 주 단추는 오른쪽 알약.
 * 칸 줄마다 클래스를 바꾸지 않고 양식 틀 한 곳에서 맞춘다(자식 선택자가 맨 select 의 rounded-md·p-2 보다 앞선다).
 */
const DEPLOY_FORM =
  "mt-3 grid gap-3 [&_label]:grid [&_label]:min-w-0 [&_label]:gap-1.5 [&_label]:text-[13px] [&_label]:font-medium [&_input]:font-normal [&_textarea]:font-normal [&_select]:h-9 [&_select]:w-full [&_select]:rounded-4xl [&_select]:border-input [&_select]:bg-input/30 [&_select]:px-3 [&_select]:py-1 [&_select]:text-sm [&_select]:font-normal [&_button[type=submit]]:justify-self-end [&_button[type=submit]]:rounded-full [&_button[type=submit]]:px-5";
/** 규칙 칸 JSON 오류 — 그 칸을 고치면 바로 지운다(ORB-297 S09: 고친 뒤에도 빨간 글이 남았다). */
export const RULES_JSON_ERROR="파라미터 규칙 JSON을 확인해 주세요";
function TargetEditor({projectId,target,reload,onSaved}:{projectId:string;target?:DeployTarget;reload:()=>void;onSaved?:()=>void}) {
 const id=useId(),[saved,setSaved]=useState(false),[name,setName]=useState(target?.name??""),[endpoint,setEndpoint]=useState(target?.endpoint??""),
 [job,setJob]=useState(target?.job??""),[kind,setKind]=useState(target?.transport.kind??"https"),
 [source,setSource]=useState(target?.transport.kind==="ssh-tunnel"?target.transport.sourceId:""),
 [rules,setRules]=useState(JSON.stringify(target?.parameters??{},null,2)),[artifact,setArtifact]=useState(target?.artifact??""),
 [error,setError]=useState(""),[busy,setBusy]=useState(false);
 const sources=useApi<{sources:{id:string;name:string;connection:{kind:string}}[];skipped?:number}>(kind==="ssh-tunnel"?"/api/observe/sources?projectId="+enc(projectId):null);
 // 브라우저 기본 풍선 대신 앱 안내(ORB-265) — 빈 필수 칸·job 경로 규칙을 저장 단추 아래 한 줄로
 const jobWhy=jobPathWhy(job);
 const missing=missingWhy([["대상 이름",name],["Jenkins 주소",endpoint],["고정 job",job],...(kind==="ssh-tunnel"?[["SSH 소스",source] as const]:[])]);
 // job 규칙 안내는 칸 바로 아래 한 번만 — 단추 아래 이유 줄은 그 칸을 가리킨다(ORB-316 G-05: 같은 안내 두 번)
 const saveWhy=firstWhy(missing,jobWhy===null?null:JOB_FIX_WHY);
 // 새 대상 양식의 입구는 칸 머리 「배포 대상 추가」 하나 — 접힘 제목은 숨기고 펼친 양식 안에 닫기(ORB-329 1·2). 펼친 뒤에만 테두리.
 return <details id={target?undefined:deployAddId(projectId)} className={target?"rounded-lg border p-3":"rounded-lg p-0 open:border open:p-3"}>{target?<summary className="cursor-pointer text-sm font-medium">연결 설정 바꾸기</summary>:<summary className="sr-only" tabIndex={-1} aria-hidden="true">배포 대상 추가</summary>}
 {!target&&<div className="flex items-center justify-between gap-2"><b className="text-sm">새 배포 대상</b><Button type="button" variant="ghost" size="sm" onClick={e=>{const d=e.currentTarget.closest("details");if(d)d.open=false;}}>닫기</Button></div>}
 <form className={DEPLOY_FORM} noValidate onSubmit={async e=>{e.preventDefault();if(busy||saveWhy!==null)return;setError("");setSaved(false);setBusy(true);try{
   const parameters:unknown=JSON.parse(rules);await api(target?"PATCH":"POST",target?"/api/deploy/targets/"+enc(target.id):"/api/deploy/targets",{name,projectId,endpoint,job,transport:kind==="https"?{kind}:{kind,sourceId:source},parameters,artifact:artifact||null,...(target?{version:target.version}:{})});setSaved(true);onSaved?.();reload();
  }catch(e){setError(e instanceof SyntaxError?RULES_JSON_ERROR:e instanceof Error?e.message:"저장 실패");}finally{setBusy(false);}}}>
  {!target&&<JenkinsGuide/>}
  <label htmlFor={id+"name"}>대상 이름<Input id={id+"name"} required value={name} onChange={e=>setName(e.target.value)}/></label>
  <label htmlFor={id+"kind"}>연결 방식<select className="block w-full rounded-md border p-2 text-sm" id={id+"kind"} value={kind} onChange={e=>setKind(e.target.value as "https"|"ssh-tunnel")}><option value="https">HTTPS</option><option value="ssh-tunnel">등록 SSH 소스의 터널</option></select></label>
  {kind==="ssh-tunnel"&&<label htmlFor={id+"source"}>SSH 소스<select id={id+"source"} className="block w-full rounded-md border p-2 text-sm" required value={source} onChange={e=>setSource(e.target.value)}><option value="">소스 선택</option>{sources.data?.sources.filter(s=>s.connection.kind==="ssh").map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
  <label htmlFor={id+"endpoint"}>Jenkins 주소<Input id={id+"endpoint"} required value={endpoint} onChange={e=>setEndpoint(e.target.value)} placeholder={kind==="https"?"https://…":"http://127.0.0.1:원격포트"}/></label>
  <label htmlFor={id+"job"}>고정 job<Input id={id+"job"} required aria-invalid={jobWhy!==null||undefined} aria-describedby={jobWhy?id+"job-why":undefined} value={job} onChange={e=>setJob(e.target.value)} placeholder="folder/job"/></label>
  {jobWhy&&<p id={id+"job-why"} className="text-xs text-pretty text-bad">{jobWhy}</p>}
  <label htmlFor={id+"rules"}>허용 파라미터 규칙(JSON)<Textarea id={id+"rules"} aria-invalid={error===RULES_JSON_ERROR||undefined} value={rules} onChange={e=>{setRules(e.target.value);if(error===RULES_JSON_ERROR)setError("");}}/></label>
  <p className="text-xs text-muted-foreground">규칙: fixed(value), enum(values), string(max), integer(min/max). ORBIT_DEPLOYMENT_ID·ORBIT_COMMIT은 자동으로 붙어요.</p>
  <label htmlFor={id+"artifact"}>앱 검증 artifact 경로(선택)<Input id={id+"artifact"} aria-describedby={id+"artifact-hint"} value={artifact} onChange={e=>setArtifact(e.target.value)} placeholder="orbit-deploy.json"/></label>
  <p id={id+"artifact-hint"} className="text-xs text-muted-foreground">{ARTIFACT_HINT}</p>
  <FormActions><Button type="submit" disabled={busy||saveWhy!==null} aria-describedby={saveWhy?id+"save-why":undefined}>{busy?"저장 중…":"연결 정보 저장"}</Button><Why id={id+"save-why"} why={saveWhy}/></FormActions>{saved&&<p role="status" className="text-xs text-muted-foreground">연결 정보를 저장했어요. 다음: 사용자 이름·토큰 입력</p>}{error&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 </form></details>;
}
function RequestCard({projectId,targets,defaultId,root,canConfigure,here,reload,pendingTargets,readingTargets}:{projectId:string;targets:DeployTarget[];defaultId:string|null;root?:string;canConfigure:boolean;here:boolean;reload:()=>void;pendingTargets:ReadonlySet<string>;readingTargets:boolean}) {
 const pending=useRef(false),formRef=useRef<HTMLFormElement>(null);
 const dir=useDir(),id=useId(),[selected,setSelected]=useState<string|null>(null),[repo,setRepo]=useState(root??""),[branch,setBranch]=useState("main"),[remote,setRemote]=useState("origin"),[reason,setReason]=useState(""),[evidence,setEvidence]=useState(""),[values,setValues]=useState<Record<string,string>>({}),[error,setError]=useState(""),[errorCode,setErrorCode]=useState<string|null>(null),[errorDetail,setErrorDetail]=useState<unknown>(null),[stale,setStale]=useState(false),[busy,setBusy]=useState(false);
 const usable=targets.filter(t=>t.enabled&&!t.archived&&!t.deleting);
 // 고르던(또는 미리 골라져 보이던) 대상이 다른 곳에서 꺼지면 한 줄 — 다른 대상으로 말없이 바꾸지 않고 사람이 다시 고른다(ORB-256).
 const [lastShown,setLastShown]=useState<string|null>(null);
 const lost=lostTargetName(targets,usable,selected,lastShown);
 const target=lost!==null?undefined:pickTarget(usable,selected,defaultId);
 const blocked=readingTargets||(target!==undefined&&pendingTargets.has(target.id));
 useEffect(()=>{if(target&&target.id!==lastShown)setLastShown(target.id);},[target?.id,lastShown]);
 const project=dir.projectOf(projectId),rootCommit=repo||project?.repos[0]?.rootCommit;
 // job 설정이 바뀌었다고 막히면(ORB-232) 전체 owner 는 그 자리에서 '이대로 다시 확인'(대상 확인)하고 카드 받기를 한 번 더 한다.
 const reconfirm=async()=>{if(!target||pending.current||blocked||formRef.current?.reportValidity()===false)return;pending.current=true;setBusy(true);setError("");setStale(false);try{await post("/api/deploy/targets/"+enc(target.id)+"/verify",{version:target.version});await requestCard();reload();}catch(e){cardError(e);reload();}finally{pending.current=false;setBusy(false);}};
 const requestCard=async()=>{
  if(!target)return;
  const parameters=Object.fromEntries(Object.entries(target.parameters).map(([name,r])=>[name,r.kind==="fixed"?r.value:values[name]??(r.kind==="enum"?r.values[0]:"")]));
  const a=await post<Approval>("/api/deploy/targets/"+enc(target.id)+"/cards",{root:rootCommit,branch,remote,reason,evidence:evidence||"검사·리뷰·머지 증거 미제공",parameters});location.hash="#/approvals/"+enc(a.id);bumpChange();
 };
 const cardError=(e:unknown)=>{setError(e instanceof Error?e.message:"카드 발급 실패");setErrorCode(e instanceof ApiError?e.hint:null);setErrorDetail(e instanceof ApiError?e.detail:null);setStale(e instanceof ApiError&&e.raw.startsWith("STALE_JOB_CONFIG"));};
 // 고를 대상·저장소가 없으면 칸 대신 먼저 할 일 + 갈 곳(ORB-247 G-33 — 칸은 다 열리고 단추만 이유 없이 꺼져 있었다)
 // 꺼진 대상만 있으면 그 대상을 가리키고, 같은 화면(프로젝트 설정)이면 그 칸을 펼친다(ORB-292 G-13·S30).
 const need=deployNeed(usable.length,targets.filter(t=>!t.archived).length,project?.repos.length??0,projectId,{offTargets:targets.filter(t=>t.archived).length,here,manage:canConfigure});
 return <details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-medium">배포 카드 받기</summary>
 {need?<div className="mt-3"><NeedBox need={need}/></div>:<form ref={formRef} className={DEPLOY_FORM} aria-busy={busy} onSubmit={async e=>{e.preventDefault();if(pending.current||blocked||!target)return;pending.current=true;setBusy(true);setError("");setStale(false);try{
  await requestCard();
 }catch(e){cardError(e);}finally{pending.current=false;setBusy(false);}}}>
  <label htmlFor={id+"target"}>배포 대상<select id={id+"target"} className="block w-full rounded-md border p-2 text-sm" value={target?.id??""} onChange={e=>{setSelected(e.target.value);setValues({});}}><option value="">대상 선택</option>{usable.map(t=><option key={t.id} value={t.id}>{t.name}{t.id===defaultId?" (기본)":""}</option>)}</select>{lost!==null&&<span role="status" className="mt-1 block text-xs text-warn" data-testid="lost-target">{lostTargetText(lost)}</span>}{!target&&usable.length>1&&<span className="mt-1 block text-xs text-muted-foreground">{DEFAULT_PICK_HINT}</span>}</label>
  <label htmlFor={id+"repo"}>저장소<select id={id+"repo"} className="block w-full rounded-md border p-2 text-sm" required value={rootCommit??""} onChange={e=>setRepo(e.target.value)}>{project?.repos.map(r=><option key={r.rootCommit} value={r.rootCommit}>{r.name}</option>)}</select></label>
  <div className="grid gap-3 sm:grid-cols-2"><label htmlFor={id+"branch"}>배포 branch<Input id={id+"branch"} required value={branch} onChange={e=>setBranch(e.target.value)}/></label><label htmlFor={id+"remote"}>원격 추적 이름<Input id={id+"remote"} required value={remote} onChange={e=>setRemote(e.target.value)}/></label></div>
  {target&&Object.entries(target.parameters).map(([name,r])=><label key={name} htmlFor={id+name}>{name}{r.kind==="enum"?<select id={id+name} className="block w-full rounded-md border p-2 text-sm" value={values[name]??r.values[0]} onChange={e=>setValues(v=>({...v,[name]:e.target.value}))}>{r.values.map(v=><option key={v}>{v}</option>)}</select>:<Input id={id+name} required readOnly={r.kind==="fixed"} value={r.kind==="fixed"?r.value:values[name]??""} onChange={e=>setValues(v=>({...v,[name]:e.target.value}))}/>}</label>)}
  <label htmlFor={id+"reason"}>배포 이유<Textarea id={id+"reason"} required value={reason} onChange={e=>setReason(e.target.value)}/></label>
  <label htmlFor={id+"evidence"}>검사·리뷰·머지 증거와 미확인 항목<Textarea id={id+"evidence"} value={evidence} onChange={e=>setEvidence(e.target.value)}/></label>
  <Button disabled={busy||blocked||!target||!rootCommit} type="submit">{busy?"받는 중…":"내용을 고정하고 카드 받기"}</Button>
  {(busy||blocked)&&<p role="status" className="text-xs text-muted-foreground">{busy?"배포 카드를 받는 중… 원격과 Jenkins 설정을 확인하고 있어요":"대상 저장·확인 결과를 읽는 중… 끝나면 카드를 받을 수 있어요"}</p>}
  {error&&<div role="alert" className="space-y-2 text-sm text-destructive"><p>{error}{budgetHoldText(error)&&<> <a className="underline" href="#/budget">예산 화면 열기</a></>}</p>
   {/* 막힘마다 풀러 갈 길(ORB-300 Z-09·Z-38) — push 안 한 커밋은 그 저장소 병합 화면, 모두 멈춤은 하트비트 */}
   {deployNextSteps(errorCode,{projectId,repoRoot:rootCommit,merged:errorDetail}).map(s=><a key={s.href} data-testid="deploy-next" className="inline-block font-medium underline" href={s.href}>{s.text}</a>)}
   {stale&&(canConfigure?<Button type="button" size="sm" variant="outline" disabled={busy||blocked} onClick={()=>void reconfirm()}>이대로 다시 확인하고 카드 받기</Button>:<p className="text-muted-foreground">전체 owner 에게 설정 화면의 '대상 확인·사용'을 부탁해 주세요.</p>)}</div>}
 </form>}</details>;
}
/** 좁은 화면에서도 현재 단계는 한 줄과 progress 요소로 항상 보인다. */
function DeployProgress({view}:{view:ReturnType<typeof deploymentView>}) {
 const symbols={done:"✓",current:"●",failed:"✕",skipped:"-",pending:"○"};
 const tones={done:"text-ok",current:"text-info",failed:"text-bad",skipped:"text-warn",pending:"text-subtle-foreground"};
 return <div aria-label="배포 진행" className="min-w-0 space-y-2">
  <p className="flex min-w-0 flex-wrap items-center gap-2 text-xs" role="status">
   {view.moving&&<span aria-label="진행 중" className="size-3 animate-spin rounded-full border-2 border-current border-r-transparent"/>}
   {view.current===null?"현재 단계 확인 못 함":`${view.current+1}/6 · ${view.steps[view.current]!.label}`}
  </p>
  <progress className="block h-1 w-full accent-primary" max={6} value={view.current===null?0:view.steps[5]?.state==="done"?6:view.current} aria-label="확인한 배포 단계"/>
  <ol className="hidden min-w-0 grid-cols-6 gap-2 md:grid">{view.steps.map(step=><li key={step.label} aria-current={step.state==="current"||step.state==="failed"?"step":undefined} className={"min-w-0 break-words text-xs "+tones[step.state]}>
   <span aria-hidden="true">{symbols[step.state]} </span>{step.label}<span className="sr-only"> · {step.state==="failed"?"실패":step.state==="done"?"확인함":step.state==="current"?"현재 단계":step.state==="skipped"?"건너뜀":"미확인"}</span>
  </li>)}</ol>
 </div>;
}

export function DeploymentStatus({d,reload}:{d:Deployment;reload:()=>void}) {
 const session=useStore(sessionStore),dir=useDir();
 const refresh=()=>{reload();bumpChange();};
 const why=deployReasonLine(d);
 const help=failureHelp(d.reason,d.failure?.kind);
 const view=deploymentView(d);
 return <div className="space-y-2 rounded-lg border p-3 text-sm">
  <DeployProgress view={view}/>
  <StatusStrip tone={view.tone} label={view.label} code={why.code}>{view.text??help?.cause??why.text}</StatusStrip>
  {help&&<p>{help.next}</p>}
  {d.status==="succeeded"&&view.steps[4]?.state==="skipped"&&<a className="inline-block text-primary underline" href={"#/projects/"+enc(d.projectId)+"?deploy=1"}>앱 확인 설정하기</a>}
  {d.failure?.kind==="repository-access"&&d.repositoryKeysUrl&&<a className="inline-block underline" href={d.repositoryKeysUrl} target="_blank" rel="noreferrer">저장소 배포 키 설정 열기</a>}
  {d.jenkinsBuildUrl&&<a className="inline-block underline" href={d.jenkinsBuildUrl} target="_blank" rel="noreferrer">Jenkins 빌드 기록 열기</a>}
  {deployRetryable(d.status)&&<p className="text-xs text-muted-foreground">같은 카드로는 다시 보내지 않아요. <a className="font-medium text-foreground underline" href={deployFormHref(d.projectId,d.targetId)}>새 배포 카드 받기</a></p>}
  {/* 고정폭은 번호에만 — 한국어 낱말(대기열·빌드·미확인)은 비례 글꼴(ORB-316 Z-21·G-31). 기록 id 는 본문에서 빼 풍선으로(ORB-317) */}
  <p className="flex flex-wrap gap-x-2 text-xs" title={"배포 기록 "+d.id}><span className="whitespace-nowrap">대기열 {d.queueId==null?"미확인":<span className="font-mono">#{d.queueId}</span>}</span><span className="whitespace-nowrap">· 빌드 {d.buildNumber==null?"미확인":<span className="font-mono">#{d.buildNumber}</span>}</span></p>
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
/** history=false — 이 자리와 이어지지 않은 지난 배포 기록은 그리지 않는다(일감 상세, ORB-255). 기록은 프로젝트 화면에 있다. */
export function DeployPanel({projectId,root,settings=false,history=true}:{projectId:string;root?:string;settings?:boolean;history?:boolean}) {
 const readable=useDeployReadable(projectId),[fresh,setFresh]=useState(0),[shownRows,setShownRows]=useState(DEPLOY_PAGE),dir=useDir();
 const q=useApi<{targets:DeployTarget[];defaultTargetId:string|null;canApprove:boolean;canConfigure:boolean}>(readable?"/api/deploy/targets?projectId="+enc(projectId):null);
 const d=useApi<{deployments:Deployment[]}>(readable&&history?"/api/deploy/deployments?projectId="+enc(projectId):null);
 const src=useApi<{sources:{id:string;name:string}[];skipped?:number}>(readable&&settings?"/api/observe/sources?projectId="+enc(projectId):null);
 const sourceNames=new Map((src.data?.sources??[]).map(s=>[s.id,s.name] as const));
 const [pendingTargets,setPendingTargets]=useState<ReadonlySet<string>>(new Set());
 const [waitingForTargets,setWaitingForTargets]=useState<typeof q.data>(undefined);
 const [expectedCredentials,setExpectedCredentials]=useState<Record<string,number>>({});
 const secretsStale=q.data?.targets.some(t=>(expectedCredentials[t.id]??0)>t.credentialRevision)??false;
 const readingTargets=secretsStale||q.refreshing||(waitingForTargets!==undefined&&waitingForTargets===q.data);
 const deployRoute=typeof location==="undefined"?"":location.hash;
 useEffect(()=>{if(q.data&&new URLSearchParams(deployRoute.split("?")[1]).get("deploy")==="1")focusSection("deploy-panel");},[q.data!==undefined,projectId,deployRoute]);
 const targetBusy=(id:string,busy:boolean)=>setPendingTargets(previous=>{const next=new Set(previous);if(busy)next.add(id);else next.delete(id);return next;});
 const reload=()=>{setWaitingForTargets(q.data);q.reload();d.reload();bumpChange();};
 const secretReload=(t:DeployTarget)=>{setExpectedCredentials(previous=>({...previous,[t.id]:t.credentialRevision+1}));reload();};
 if(q.error)return <Notice tone="warn">배포: {q.error.message}</Notice>;
 if(!q.data)return null;
 // 칸 머리 틀(ORB-316 G-31) — 저장소·에이전트 칸처럼 설명은 제목 아래 작은 부제, 대상 추가는 머리 오른쪽 단추(누르면 아래 양식을 펼쳐 첫 칸으로)
 const addHead=settings&&q.data.canConfigure?<Button variant="ghost" size="sm" className="rounded-full" onClick={()=>focusSection(deployAddId(projectId))}><Plus/> 배포 대상 추가</Button>:undefined;
 return <Section id="deploy-panel" title={settings?"배포 대상":"배포"} description="사람이 적용한 카드로 Jenkins에 한 번만 요청해요." action={addHead}><div className="space-y-4">
  {!!src.data?.skipped&&<Notice tone="warn">설정을 읽지 못한 소스 {src.data.skipped}개는 목록에서 건너뛰었어요.</Notice>}
  {settings&&!q.data.targets.some(t=>!t.archived)&&<EmptyState compact {...deployTargetsEmpty(q.data.targets.filter(t=>t.archived).length,q.data.canConfigure)}/>}
  {settings&&q.data.canConfigure&&<><Notice tone="info">연결 저장 → 사용자 이름·토큰 입력 → 대상 확인 순서예요. 계정에 Jenkins ExtendedRead 권한이 있으면 job 설정(config.xml)이 바뀐 것까지 확인하고, 없으면 파라미터 이름만 확인하고 진행해요.</Notice><TargetEditor key={"new:"+fresh} projectId={projectId} reload={reload} onSaved={()=>setFresh(n=>n+1)}/></>}
  {settings&&q.data.targets.filter(t=>!t.archived).map(t=><div key={t.id} id={t.id===q.data!.targets.find(x=>!x.archived)?.id?deployListId(projectId):undefined} tabIndex={-1} className="space-y-3 rounded-xl border p-4 outline-none"><div className="flex flex-wrap gap-2"><b>{t.name}</b><StateBadge k={t.enabled?"enabled":"unverified"} table={TARGET_STATE}/>{t.enabled&&t.configUnread&&<Tone tone="warn">job 설정 못 읽음 · 확인 없이 보냄</Tone>}{t.id===q.data!.defaultTargetId&&<Tone tone="ok">기본</Tone>}</div><p className="text-xs break-keep [overflow-wrap:anywhere]">{t.endpoint} · {t.job} · {transportText(t.transport,sourceNames)}</p>
   <LastVerifyLine t={t}/>
   {t.transportIdentityChanged&&<Notice tone="warn">연결 방식 정체가 바뀌어 조정할 수 없어요. {t.settingsLocked?"전체 owner가 결과 모름으로 확인하고 잠금을 풀어 주세요.":"연결 설정을 저장한 뒤 대상을 다시 확인해 주세요."}</Notice>}
   {q.data!.canConfigure&&<>{t.settingsLocked?<Notice tone="warn">진행 중이거나 결과를 모르는 배포가 있어 연결 설정은 잠겨 있어요. 연결 방식 정체가 같으면 사용자 이름·토큰을 바꾸고 상태를 다시 확인할 수 있어요.</Notice>:<TargetEditor key={t.id+":"+t.version} projectId={projectId} target={t} reload={reload}/>}<fieldset disabled={pendingTargets.has(t.id)||readingTargets} className="space-y-3"><SecretInput target={t} field="username" reload={()=>secretReload(t)} onBusyChange={busy=>targetBusy(t.id,busy)}/><SecretInput target={t} field="token" reload={()=>secretReload(t)} onBusyChange={busy=>targetBusy(t.id,busy)}/></fieldset><div className="flex flex-wrap items-start gap-2"><VerifyTarget t={t} reload={reload} disabled={pendingTargets.has(t.id)||readingTargets} onBusyChange={busy=>targetBusy(t.id,busy)}/><ActionButton variant="ghost" size="sm" disabled={t.settingsLocked} disabledReason="진행 중이거나 결과를 모르는 배포가 있어 끌 수 없어요" confirmTitle={`배포 대상 ${t.name}${josa(t.name,"을","를")} 끌까요?`} confirm={targetOffConfirm(t.openCards??0)} confirmLabel="끄기" onAct={()=>api("PATCH","/api/deploy/targets/"+enc(t.id),{version:t.version,archived:true})} after={reload}>끄기</ActionButton><DeleteTarget t={t} reload={reload}/><DefaultButton t={t} projectId={projectId} isDefault={t.id===q.data!.defaultTargetId} reload={reload}/></div></>}
  </div>)}
  {settings&&q.data.targets.some(t=>t.archived)&&<details id={deployOffId(projectId)} className="rounded-xl border p-3"><summary className="cursor-pointer text-sm font-medium">꺼진 대상 {q.data.targets.filter(t=>t.archived).length}개</summary><ul className="mt-2 space-y-2">{q.data.targets.filter(t=>t.archived).map(t=><li key={t.id} className="flex flex-wrap items-center gap-2 text-sm"><b>{t.name}</b><StateBadge k="archived" table={TARGET_STATE}/><span className="break-all text-xs text-muted-foreground">{t.endpoint} · {t.job}</span>{q.data!.canConfigure&&<ActionButton variant="outline" size="sm" disabled={t.settingsLocked} disabledReason="진행 중이거나 결과를 모르는 배포가 있어 다시 켤 수 없어요" onAct={()=>api("PATCH","/api/deploy/targets/"+enc(t.id),{version:t.version,archived:false})} after={reload}>다시 켜기</ActionButton>}{q.data!.canConfigure&&<DeleteTarget t={t} reload={reload}/>}</li>)}</ul></details>}
  {/* 이 칸(프로젝트 화면)에서 켜진 대상이 없으면 위 빈 상태가 이미 할 일을 말한다 — 카드 받기 칸이 같은 말을 또 하지 않게(ORB-329 2). 저장소가 없으면 그 안내는 카드 받기 칸에만 있어 남긴다 */}
  {q.data.canApprove&&!(settings&&!q.data.targets.some(t=>!t.archived)&&(dir.projectOf(projectId)?.repos.length??0)>0)&&<RequestCard pendingTargets={pendingTargets} readingTargets={readingTargets} projectId={projectId} targets={q.data.targets} defaultId={q.data.defaultTargetId} root={root} canConfigure={q.data.canConfigure} here={settings} reload={reload}/>}
  {!history&&<p className="text-xs text-muted-foreground">이 프로젝트의 배포 기록은 <a className="underline" href={"#/projects/"+enc(projectId)}>프로젝트 화면</a>에서 봐요.</p>}
  {d.error&&<ErrorState error={d.error}/>}
  {d.data?.deployments.slice(0,shownRows).map(row=><DeploymentStatus key={row.id} d={row} reload={reload}/>)}
  {d.data&&deployMoreText(d.data.deployments.length,Math.min(shownRows,d.data.deployments.length))!==null&&<div className="flex justify-center"><Button type="button" variant="ghost" size="sm" className="rounded-full" data-testid="deploy-more" onClick={()=>setShownRows(n=>n+DEPLOY_PAGE)}>{deployMoreText(d.data.deployments.length,shownRows)}</Button></div>}
 </div></Section>;
}
export function DeployApproval({a}:{a:Approval}) {
 const readable=useDeployReadable(a.projectId);
 const q=useApi<{deployments:Deployment[]}>(readable&&a.projectId?"/api/deploy/deployments?projectId="+enc(a.projectId):null);
 const d=q.data?.deployments.find(d=>d.approvalId===a.id);
 // ORB-244: 배포 기록을 읽어 이 카드의 배포가 아직 없을 때만, 그리고 결정 권한이 있을 때만 요청 단추를 그린다.
 // 기록을 못 읽는 사람(구성원 아님)·읽는 중에는 단추 대신 상태 글 — 이미 보낸 배포를 안 보낸 것처럼 보이지 않게.
 const approved=a.status==="applied"&&a.answer==="approve";
 const status=d?<DeploymentStatus d={d} reload={q.reload}/>
  :!approved?null
  :!readable?<p className="text-xs text-muted-foreground">배포 상태는 이 프로젝트 구성원·전체 owner 만 볼 수 있어요 - 구성원에게 물어봐 주세요.</p>
  :q.error?<ErrorState error={q.error} onRetry={q.reload}/>
  :q.data===undefined?<p className="text-xs text-muted-foreground">배포 기록을 읽는 중이에요…</p>
  :a.canApply!==true?<Why why="아직 배포 요청을 보내지 않았어요. 요청은 이 프로젝트의 결정 권한(프로젝트 owner·approver, 전체 owner)이 있는 사람이 보내요 - 그분께 부탁해 주세요."/>
  :<ActionButton freeze={()=>({id:a.id,version:a.version,viewHash:a.viewHash})} changed={f=>f===null||f.id!==a.id||f.version!==a.version||f.viewHash!==a.viewHash} busyLabel="요청 중…" onAct={f=>f?post("/api/deploy/cards/"+enc(f.id)+"/apply",{version:f.version,seenViewHash:f.viewHash}):Promise.reject(new Error("카드를 다시 읽어 주세요"))} after={q.reload} confirm="승인 내용을 다시 확인하고 배포 요청을 한 번 보내요.">승인한 배포 요청</ActionButton>;
 return <div className="mt-4 space-y-3">{status}</div>; // '머지 승인과 배포 승인은 별개예요'는 카드 본문에 이미 있다(ORB-296 S16 — 같은 문장 두 번)
}
