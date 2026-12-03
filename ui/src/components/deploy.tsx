import { useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { ActionButton, EmptyState, ErrorState, Field, fieldAria, FormActions, NeedBox, Notice, Section, StateBadge, StatusStrip, Tone, When, Why } from "@/components/common";
import { Plus } from "lucide-react";
import { focusSection } from "@/lib/focus-section";
import { Button } from "@/components/ui/button";
import { ApprovalDecision } from "@/components/approval-decision";
import { CardBody } from "@/components/card-body";
import { ConnectPastePreview, useConnectPaste } from "@/components/connect-paste";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { nextReadOrder, useApi, type ApiState } from "@/hooks/use-api";
import { useDir } from "@/hooks/use-directory";
import { ApiError, api, del, enc, post } from "@/lib/api";
import { DEPLOY_PAGE, deploymentView, budgetHoldText, deployErrorText, deployFetchCommand, deployRequestBody, deployMoreText, deployNextSteps, failureHelp, FOLLOW_COMMIT_MOVED_TEXT, PARAMS_HIDDEN_TEXT, SSH_TUNNEL_LABEL, transportText } from "@/lib/deploy-text";
import { APP_CHECK_UNSET, ARTIFACT_DETAILS, ARTIFACT_HINT, DEFAULT_PICK_HINT, FREESTYLE_STEPS, JENKINS_NEEDS, JENKINSFILE_EXAMPLE, PIPELINE_FIRST_RUN, TARGET_DELETE_CONFIRM, TARGET_DELETING_NOTE, TARGET_KEEP_NOTE, checkLines, checksOf, DEPLOY_FORM_ID, deployFormContext, deployFormHref, deploySettingsHref, deployTargetEditorId, looksLikeJenkinsToken, matchesJenkinsToken, openDeployForm, pickTarget, someParameterValue, targetOffConfirm, type DeployCommitContext, type DeployTargetList } from "@/lib/deploy-guide";
import { DEPLOY_OWNER_REASON, deployWizardHref } from "@/lib/deploy-wizard";
import { PARAM_RULES_EXAMPLE, PARAM_RULES_HELP } from "@/lib/deploy-rules-help";
export { DEPLOY_FORM_ID, deployFormHref, openDeployForm } from "@/lib/deploy-guide";
import { deployAddId, deployListId, deployNeed, deployOffId, deploySpotId, deployTargetsEmpty } from "@/lib/empty";
import { DEPLOY_REQUEST_CONFIRM, secretDeleteConfirm } from "@/lib/confirm";
import { josa } from "@/lib/plain";
import { lostTargetName, lostTargetText } from "@/lib/concurrent";
import { TARGET_STATE } from "@/lib/labels";
import { branchName, type PushPreview } from "@/lib/merge-gate";
import { deployReasonLine, deployRetryable } from "@/lib/run-text";
import { JOB_FIX_WHY, firstWhy, jobPathWhy, missingWhy } from "@/lib/form-why";
import { jenkinsPaste } from "@/lib/connect-paste-fields";
import { hasJenkinsCredentials } from "@/lib/paste-connect";
import { bumpChange, sessionStore, useStore } from "@/lib/store";
import { repoBranchOf } from "@/lib/work-links";
import type { Approval, DeployTarget, Deployment, JobCheck, ProjectMember } from "@/lib/types";
import { GONE_TARGET, ORDER_STEP, afterChoices, issueGate, orderChainNames, orderChainText, orderNext, orderOfDetail, orderStepName, repoChoicesFor, repoLabel, showAfterField, showRepoField } from "@/lib/deploy-text";
import type { HeadView, OrderView } from "../../../src/deploy/types.ts";

type DeployActionVariant = "default" | "outline";
function SecretInput({ target, field, reload, onBusyChange, actionVariant, readFailed=false }: {target:DeployTarget;field:"token"|"username";reload:()=>void;onBusyChange:(busy:boolean)=>void;actionVariant:DeployActionVariant;readFailed?:boolean}) {
 const id=useId(),pending=useRef(false),[value,setValue]=useState(""),[error,setError]=useState(""),[busy,setBusy]=useState(false),[saved,setSaved]=useState(false);
 const ask=secretDeleteConfirm(field==="token"?"Jenkins API 토큰":"Jenkins 사용자 이름");
 return <form className="space-y-2" aria-busy={busy} onSubmit={async e=>{
  e.preventDefault();if(pending.current)return;
  if(field==="token"&&value&&someParameterValue(target.parameters,parameter=>matchesJenkinsToken(parameter,value))){
   setValue("");
   setError("매개변수에 이 토큰이 들어 있어요. 연결 설정에서 먼저 빼 주세요.");
   document.getElementById(id)?.focus();
   return;
  }
  pending.current=true;const secret=value;setValue("");setBusy(true);onBusyChange(true);setSaved(false);setError("");
  try{await api("PUT","/api/deploy/targets/"+enc(target.id)+"/secret",{field,value:secret});setSaved(true);reload();}
  catch(e){setError(e instanceof ApiError&&(e.code==="BAD_INPUT"||e.code==="HOLD")?e.message:"저장하지 못했어요 - 시크릿 저장소 상태를 확인한 뒤 다시 입력해 주세요");}
  finally{pending.current=false;setBusy(false);onBusyChange(false);}
 }}>
  <label className="block text-sm" htmlFor={id}>{field==="token"?"Jenkins API 토큰":"Jenkins 사용자 이름"} · {target.secrets[field]===null?"확인 불가":target.secrets[field]?"있음":"없음"}</label>
  <div className="flex gap-2"><Input id={id} aria-invalid={!!error} aria-describedby={error?id+"-error":undefined} type="password" autoComplete="new-password" required value={value} onChange={e=>{setValue(e.target.value);setSaved(false);setError("");}} aria-label={field==="token"?"새 Jenkins API 토큰":"새 Jenkins 사용자 이름"}/>
   <Button type="submit" size="sm" variant={actionVariant} disabled={busy}>{busy?"저장 중…":"저장"}</Button>
   {target.secrets[field]&&<ActionButton size="sm" variant="ghost" disabled={busy||readFailed} disabledReason={busy?"저장 중… 끝나면 지울 수 있어요":readFailed?TARGETS_FAILED_WHY:null} busyLabel="지우는 중…" onBusyChange={onBusyChange} confirmTitle={ask.title} confirm={ask.body} confirmLabel={ask.label} danger onAct={()=>del("/api/deploy/targets/"+enc(target.id)+"/secret?field="+field)} after={reload}>지우기</ActionButton>}
  </div>{busy?<p role="status" className="text-xs text-muted-foreground">저장 중… 끝나면 대상을 확인할 수 있어요.</p>:saved&&<p role="status" className="text-xs text-muted-foreground">저장했어요. 연결을 다시 확인해 주세요.</p>}{error&&<p id={id+"-error"} role="alert" className="text-sm text-destructive">{error}</p>}
 </form>;
}
/** 처음 연결하는 사람용 Jenkins job 준비 안내(ORB-221) - 필요한 것·토큰·Freestyle 순서·Pipeline 예시(복사). */
export function JenkinsGuide() {
 const [copied,setCopied]=useState("");
 return <details className="min-w-0 rounded-md border bg-muted/30 p-3 text-sm"><summary className="cursor-pointer font-medium">Jenkins 준비하기 - 처음 연결하면 먼저 읽어 주세요</summary>
  <div className="mt-2 space-y-3">
   <div><p className="font-medium">job에 필요한 것</p><ul className="list-disc space-y-1 pl-5">{JENKINS_NEEDS.map(x=><li key={x}>{x}</li>)}</ul></div>
   <div><p className="font-medium">Freestyle job이면</p><ol className="list-decimal space-y-1 pl-5">{FREESTYLE_STEPS.map(x=><li key={x}>{x}</li>)}</ol></div>
   <div><div className="flex items-center gap-2"><p className="font-medium">Pipeline job이면 - 스크립트 예시</p><Button type="button" size="xs" variant="outline" onClick={()=>{navigator.clipboard?.writeText(JENKINSFILE_EXAMPLE).then(()=>setCopied("복사했어요"),()=>setCopied("복사하지 못했어요 - 직접 골라 복사해 주세요"));}}>복사</Button>{copied&&<span role="status" className="text-xs text-muted-foreground">{copied}</span>}</div>
    <pre className="mt-1 max-h-72 overflow-auto rounded-md border bg-background p-2 text-xs">{JENKINSFILE_EXAMPLE}</pre>
    <p className="mt-1 text-xs text-muted-foreground">{PIPELINE_FIRST_RUN}</p></div>
  </div></details>;
}
/** 대상 확인 결과 체크리스트(ORB-221) - 된 것 / 빠진 것 / 고치는 법을 한 번에. */
export function CheckList({checks}:{checks:readonly JobCheck[]}) {
 const tone={ok:"ok",bad:"bad",warn:"warn",muted:"muted"} as const,sym={ok:"✓",bad:"✕",warn:"!",muted:"○"} as const; // 색만으로 구분하지 않게 기호도(ORB-255)
 return <ul aria-label="대상 확인 결과" className="space-y-1 text-sm">{checkLines(checks).map(c=><li key={c.id}><div className="flex flex-wrap items-center gap-2"><Tone tone={tone[c.tone]}><span aria-hidden="true">{sym[c.tone]}</span>{c.state}</Tone><span>{c.label}{c.required||c.tone==="muted"?"":" (추천)"}</span></div>{c.fix&&<p className="pl-2 text-xs text-muted-foreground">{c.fix}</p>}</li>)}</ul>;
}
/** 기본 배포 대상 정하기·풀기(ORB-233) - 켜지고 확인된 대상만. 끄거나 지우면 서버가 기본에서 뺀다. */
/** 기본 대상 정하기·풀기. 목록을 다시 읽는 동안(why)은 꺼진다 - 옛 목록을 보고 고르지 않게(리뷰 C 낮음). */
function DefaultButton({t,projectId,isDefault,reload,why=null}:{t:DeployTarget;projectId:string;isDefault:boolean;reload:()=>void;why?:string|null}){
 if(isDefault)return <ActionButton variant="ghost" size="sm" disabled={why!==null} disabledReason={why} onAct={()=>api("PUT","/api/deploy/default",{projectId,targetId:null})} after={reload}>기본 해제</ActionButton>;
 if(!(t.enabled&&t.configHash&&!t.archived&&!t.deleting))return null;
 return <ActionButton variant="outline" size="sm" disabled={why!==null} disabledReason={why} onAct={()=>api("PUT","/api/deploy/default",{projectId,targetId:t.id})} after={reload}>기본으로</ActionButton>;
}
/** 완전히 지우기 - 한 번도 쓰이지 않은 대상만(서버도 다시 확인). 쓰인 대상은 왜 못 지우는지만 보인다. */
function DeleteTarget({t,reload,readFailed=false,rereading=null}:{t:DeployTarget;reload:()=>void;readFailed?:boolean;rereading?:string|null}){
 if(t.used)return <span className="text-xs text-muted-foreground">{TARGET_KEEP_NOTE}</span>;
 return <>{t.deleting&&<span className="text-xs text-destructive">{TARGET_DELETING_NOTE}</span>}<ActionButton variant="ghost" size="sm" disabled={t.settingsLocked||readFailed||rereading!==null} confirm={TARGET_DELETE_CONFIRM} confirmLabel="완전히 지우기" onAct={()=>del("/api/deploy/targets/"+enc(t.id)+"?version="+t.version)} disabledReason={t.settingsLocked?"진행 중이거나 결과를 모르는 배포가 있어 지울 수 없어요":readFailed?TARGETS_FAILED_WHY:rereading} after={reload}>완전히 지우기</ActionButton></>;
}
/** 마지막 대상 확인이 실패였으면 이유 + 고칠 곳을 칸에 남긴다(ORB-273 - 알림은 4초 뒤 사라진다). 성공·확인 전이면 아무것도 그리지 않는다. */
export function verifyFailLine(v:{ok:boolean;reason:string}|null|undefined):{text:string;fix:string}|null{
 if(!v||v.ok)return null;
 // 문장 표(deploy-text)가 이미 다음 길을 담는다 - 자격 문제만 고칠 칸(바로 아래 비밀 칸)을 가리킨다.
 const fix=v.reason==="AUTH_REJECTED"||v.reason==="CREDENTIALS_MISSING"?"사용자 이름·토큰 칸에서 바꾼 뒤 다시 확인해 주세요.":"";
 const text=deployErrorText(v.reason);
 return {text:text===v.reason?VERIFY_FAILED_TEXT:text,fix};
}
/** 대상 줄에 남는 마지막 확인 실패. */
function LastVerifyLine({t}:{t:DeployTarget}) {
 const fail=verifyFailLine(t.lastVerify);
 if(!fail||!t.lastVerify)return null;
 return <p role="status" className="text-xs text-pretty text-bad"><span aria-hidden="true">✕ </span>마지막 확인 실패 - {fail.text}{fail.fix&&" "+fail.fix} <When iso={t.lastVerify.at} prefix="· " className="text-xs"/></p>;
}
/** 운반 종류의 화면 이름(ORB-296 S12) - 서버 TRANSPORT_LABEL·고르는 칸과 같은 말. */
const VERIFY_FAILED_TEXT="대상 확인을 마치지 못했어요 - Jenkins 주소·연결 방식을 확인한 뒤 다시 확인해 주세요.";
function VerifyTarget({t,reload,disabled=false,readFailed=false,onBusyChange}:{t:DeployTarget;reload:()=>void;disabled?:boolean;readFailed?:boolean;onBusyChange:(busy:boolean)=>void}) {
 const [checks,setChecks]=useState<JobCheck[]|null>(null);
 return <div className="space-y-2"><ActionButton variant="outline" size="sm" busyLabel="확인 중…" onBusyChange={onBusyChange} ok="대상을 확인했어요. 배포 카드를 받을 수 있어요." disabled={disabled||t.transportIdentityChanged} disabledReason={readFailed?"배포 대상을 다시 읽어 주세요.":disabled?"저장·확인 결과를 읽는 중이에요 - 끝나면 대상을 확인할 수 있어요":"연결 방식 정체가 바뀌어 지금은 확인할 수 없어요 - 위 안내대로 먼저 풀어 주세요"} onAct={async()=>{try{return await post<DeployTarget&{checks?:JobCheck[]}>("/api/deploy/targets/"+enc(t.id)+"/verify",{version:t.version});}catch(e){setChecks(checksOf(e));reload();throw e;}}} after={r=>{setChecks(checksOf(r));reload();}}>대상 확인·사용</ActionButton>{checks&&<CheckList checks={checks}/>}</div>;
}

export function ArtifactHelp() {
 return <details className="min-w-0 text-xs text-muted-foreground">
  <summary className="cursor-pointer">더 알아보기</summary>
  <div className="mt-2 space-y-1 [overflow-wrap:anywhere]">{ARTIFACT_DETAILS.map(line=><p key={line}>{line}</p>)}</div>
 </details>;
}
/** 양식의 크기는 공용 입력 부품과 같은 규칙을 쓴다. */
const DEPLOY_FORM = "mt-3 grid min-w-0 gap-3 [&_button[type=submit]]:justify-self-end";
/** 브라우저 풍선 대신 Field 아래에 오류를 남기고 첫 오류 칸에 초점을 준다. blank 는 공백만 든 필수 칸(브라우저는 빈 값으로 치지 않는다)의 id. */
export function validateDeployForm(form: HTMLFormElement, blank: ReadonlySet<string> = new Set()): Map<string,string> {
 const fields=Array.from(form.querySelectorAll<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>("input,select,textarea"));
 const bad=fields.filter(field=>!field.disabled&&(!field.validity.valid||blank.has(field.id)));
 bad[0]?.focus();
 return new Map(bad.map((field):[string,string]=>[field.id,field.validity.valueMissing||blank.has(field.id)?"필수 칸이에요 - 값을 입력하거나 골라 주세요.":"값을 확인하고 칸의 규칙에 맞게 고쳐 주세요."]));
}
/** 규칙 칸 JSON 오류 - 그 칸을 고치면 바로 지운다(ORB-297 S09: 고친 뒤에도 빨간 글이 남았다). */
export const RULES_JSON_ERROR="매개변수 규칙 JSON을 확인해 주세요.";
function TargetEditor({projectId,target,reload,actionVariant}:{projectId:string;target:DeployTarget;reload:()=>void;actionVariant:DeployActionVariant}) {
 const id=useId(),[saved,setSaved]=useState(false),[name,setName]=useState(target.name??""),[endpoint,setEndpoint]=useState(target.endpoint??""),
 [job,setJob]=useState(target.job??""),[kind,setKind]=useState(target.transport.kind),
 [source,setSource]=useState(target.transport.kind==="ssh-tunnel"?target.transport.sourceId:""),
 [rules,setRules]=useState(JSON.stringify(target.parameters,null,2)),[artifact,setArtifact]=useState(target.artifact??""),
 [error,setError]=useState(""),[busy,setBusy]=useState(false),[fields,setFields]=useState<ReadonlyMap<string,string>>(new Map());
 const paste=useConnectPaste({endpoint,job}, applied=>{
   if(applied.endpoint!==undefined)setEndpoint(applied.endpoint);
   if(applied.job!==undefined)setJob(applied.job);
   setFields(prev=>{
     const next=new Map(prev);
     for(const field of Object.keys(applied))next.delete(id+field);
     return next;
   });
 },{endpoint:"Jenkins 주소",job:"고정 job"});
 const sources=useApi<{sources:{id:string;name:string;connection:{kind:string}}[];skipped?:number}>(kind==="ssh-tunnel"?"/api/observe/sources?projectId="+enc(projectId):null);
 useEffect(()=>{const ssh=sources.data?.sources.filter(s=>s.connection.kind==="ssh");if(source===""&&ssh?.length===1)setSource(ssh[0]!.id);},[sources.data,source]);
 // 브라우저 기본 풍선 대신 앱 안내(ORB-265) - 빈 필수 칸·job 경로 규칙을 저장 버튼 아래 한 줄로
 const jobWhy=jobPathWhy(job);
 const missing=missingWhy([["대상 이름",name],["Jenkins 주소",endpoint],["고정 job",job],...(kind==="ssh-tunnel"?[["SSH 소스",source] as const]:[])]);
 // job 규칙 안내는 칸 바로 아래 한 번만 - 버튼 아래 이유 줄은 그 칸을 가리킨다(ORB-316 G-05: 같은 안내 두 번)
 const saveWhy=firstWhy(missing,jobWhy===null?null:JOB_FIX_WHY);
 // 공백만 넣은 필수 칸도 저장 전에 막는다(기준선의 trim 기준 - 브라우저 required 는 공백을 값으로 친다)
 const blank=new Set(([["name",name],["endpoint",endpoint],["job",job],...(kind==="ssh-tunnel"?[["source",source]]:[])] as [string,string][]).filter(([,v])=>v.trim()==="").map(([k])=>id+k));
 return <form className={DEPLOY_FORM} noValidate onChangeCapture={e=>setFields(v=>new Map(v).set((e.target as HTMLElement).id,""))} onSubmit={async e=>{e.preventDefault();if(busy)return;const invalid=validateDeployForm(e.currentTarget,blank);if(jobWhy!==null){if(invalid.size===0)document.getElementById(id+"job")?.focus();invalid.set(id+"job",jobWhy);}setFields(invalid);if(invalid.size)return;setError("");setSaved(false);setBusy(true);try{
   const parameters:unknown=JSON.parse(rules);
   const rulesChanged=JSON.stringify(parameters)!==JSON.stringify(target.parameters);
   if(rulesChanged&&someParameterValue(parameters,looksLikeJenkinsToken)){
    setFields(new Map<string,string>().set(id+"rules","매개변수에 Jenkins 토큰이 들어 있어요. 토큰은 시크릿 저장소 칸에 넣어 주세요."));
    document.getElementById(id+"rules")?.focus();
    return;
   }
   await api("PATCH","/api/deploy/targets/"+enc(target.id),{name,projectId,endpoint,job,transport:kind==="https"?{kind}:{kind,sourceId:source},...(rulesChanged?{parameters}:{}),artifact:artifact||null,version:target.version});paste.reset();setSaved(true);reload();
  }catch(e){
    if(e instanceof ApiError&&(e.detail as {field?:string}|undefined)?.field==="parameters"){
      setFields(new Map<string,string>().set(id+"rules",e.message));
      document.getElementById(id+"rules")?.focus();
    }else{
      setError(e instanceof SyntaxError?RULES_JSON_ERROR:e instanceof Error?e.message:"저장 실패");
      if(e instanceof SyntaxError)document.getElementById(id+"rules")?.focus();
    }
  }finally{setBusy(false);}}}>
  <Field label="대상 이름" htmlFor={id+"name"} required error={fields.get(id+"name")}><Input {...fieldAria(id+"name",{required:true,error:fields.get(id+"name")})} required value={name} onChange={e=>setName(e.target.value)}/></Field>
  <Field label="연결 방식" htmlFor={id+"kind"}><NativeSelect {...fieldAria(id+"kind")} className="w-full" value={kind} onChange={e=>setKind(e.target.value as "https"|"ssh-tunnel")}><NativeSelectOption value="https">HTTPS</NativeSelectOption><NativeSelectOption value="ssh-tunnel">{SSH_TUNNEL_LABEL}</NativeSelectOption></NativeSelect></Field>
  {kind==="ssh-tunnel"&&<Field label="붙인 서버" htmlFor={id+"source"} required error={fields.get(id+"source")}><NativeSelect {...fieldAria(id+"source",{required:true,error:fields.get(id+"source")})} className="w-full" required value={source} onChange={e=>setSource(e.target.value)}><NativeSelectOption value="">서버 선택</NativeSelectOption>{sources.data?.sources.filter(s=>s.connection.kind==="ssh").map(s=><NativeSelectOption key={s.id} value={s.id}>{s.name}</NativeSelectOption>)}</NativeSelect></Field>}
  <Field label="Jenkins 주소" htmlFor={id+"endpoint"} required error={fields.get(id+"endpoint")}>
    <Input {...fieldAria(id+"endpoint",{required:true,error:fields.get(id+"endpoint")})} {...paste.bind("endpoint",jenkinsPaste)}
      required value={endpoint} onChange={e=>{
        const value=e.target.value;
        if(!paste.guard("endpoint",value,jenkinsPaste,hasJenkinsCredentials(value))){paste.edit("endpoint");setEndpoint(value);}
      }} placeholder={kind==="https"?"https://…":"http://127.0.0.1:원격포트"}/>
    <ConnectPastePreview field="endpoint" paste={paste}/>
  </Field>
  <Field label="고정 job" htmlFor={id+"job"} required error={fields.get(id+"job")||jobWhy}><Input {...fieldAria(id+"job",{required:true,error:fields.get(id+"job")||jobWhy})} required value={job} onChange={e=>{paste.edit("job");setJob(e.target.value);}} placeholder="folder/job"/></Field>
  <Field label="보낼 매개변수 규칙(JSON)" htmlFor={id+"rules"} error={error===RULES_JSON_ERROR?error:fields.get(id+"rules")} help={<>
    {PARAM_RULES_HELP.map(line => <span key={line} className="block">{line}</span>)}
    <span className="block max-w-full overflow-x-auto whitespace-pre"><code className="font-mono">{PARAM_RULES_EXAMPLE}</code></span>
  </>}><Textarea {...fieldAria(id+"rules",{help:true,error:error===RULES_JSON_ERROR?error:fields.get(id+"rules")})} value={rules} onChange={e=>{setRules(e.target.value);if(error===RULES_JSON_ERROR)setError("");}}/></Field>
  <Field label="앱 확인 파일" htmlFor={id+"artifact"} help={ARTIFACT_HINT}><Input {...fieldAria(id+"artifact",{help:true})} value={artifact} onChange={e=>setArtifact(e.target.value)} placeholder="orbit-deploy.json"/></Field>
  <ArtifactHelp/>
  <FormActions><Button type="submit" variant={actionVariant} disabled={busy} aria-describedby={saveWhy?id+"save-why":undefined}>{busy?"저장 중…":"연결 정보 저장"}</Button><Why id={id+"save-why"} why={saveWhy}/></FormActions>{saved&&<p role="status" className="text-xs text-muted-foreground">연결 정보를 저장했어요. 연결 시험이 남았어요.</p>}{error&&error!==RULES_JSON_ERROR&&<p role="alert" className="text-sm text-destructive">{error}</p>}
 </form>;
}
/** 배포 순서 고치기(ORB-475) - 저장소 · 먼저 배포할 대상만 바꾼다(Jenkins 확인은 그대로). 저장소가 하나뿐이고 고를 대상이 없으면(값도 없으면) 칸이 없다. */
function OrderEditor({projectId,target,targets,reload,actionVariant}:{projectId:string;target:DeployTarget;targets:readonly DeployTarget[];reload:()=>void;actionVariant:DeployActionVariant}) {
 const id=useId(),dir=useDir(),repos=dir.projectOf(projectId)?.repos??[];
 const choices=afterChoices(targets,target);
 const [repoRoot,setRepoRoot]=useState(target.repoRoot??""),[after,setAfter]=useState(target.after??"");
 const showRepo=showRepoField(repos,target.repoRoot),showAfter=showAfterField(choices,target.after);
 if(!showRepo&&!showAfter)return null;
 const same=repoRoot===(target.repoRoot??"")&&after===(target.after??"");
 const stuck=target.after!==undefined&&!choices.some(c=>c.id===target.after);
 return <div className="min-w-0 space-y-3 rounded-md border p-3" data-testid="order-editor">
  <div><p className="text-sm font-medium">배포 순서</p><p className="text-xs text-muted-foreground">먼저 배포할 대상을 정하면, 그 대상에 성공한 커밋만 이 대상 카드를 받을 수 있어요.</p></div>
  {showRepo&&<Field label="저장소" htmlFor={id+"repo"} help="정하면 카드를 받을 때 이 저장소만 고를 수 있어요."><NativeSelect {...fieldAria(id+"repo",{help:true})} className="w-full" value={repoRoot} onChange={e=>setRepoRoot(e.target.value)}><NativeSelectOption value="">정하지 않음</NativeSelectOption>{repos.map(r=><NativeSelectOption key={r.rootCommit} value={r.rootCommit}>{r.name}</NativeSelectOption>)}{target.repoRoot&&!repos.some(r=>r.rootCommit===target.repoRoot)&&<NativeSelectOption value={target.repoRoot}>{repoLabel(repos,target.repoRoot)}</NativeSelectOption>}</NativeSelect></Field>}
  {showAfter&&<Field label="먼저 배포할 대상" htmlFor={id+"after"} help={stuck?"지금 고른 대상은 쓸 수 없어요. 다른 대상을 고르거나 없음으로 비워 주세요.":"같은 프로젝트의 켜진 다른 대상에서 골라요."}><NativeSelect {...fieldAria(id+"after",{help:true})} className="w-full" value={after} onChange={e=>setAfter(e.target.value)}><NativeSelectOption value="">없음</NativeSelectOption>{choices.map(c=><NativeSelectOption key={c.id} value={c.id}>{c.name}</NativeSelectOption>)}{stuck&&<NativeSelectOption value={target.after}>{targets.find(x=>x.id===target.after)?.name??GONE_TARGET} (쓸 수 없음)</NativeSelectOption>}</NativeSelect></Field>}
  <FormActions><ActionButton size="sm" variant={actionVariant} disabled={same} disabledReason={same?"바꾼 칸이 없어요.":null} busyLabel="저장 중…" ok="배포 순서를 저장했어요." onAct={()=>api("PATCH","/api/deploy/targets/"+enc(target.id),{version:target.version,...(showRepo?{repoRoot:repoRoot||null}:{}),...(showAfter?{after:after||null}:{})})} after={reload}>순서 저장</ActionButton></FormActions>
 </div>;
}
/** 카드 받기의 단계 줄(ORB-475 R19) - 맨 앞 대상부터 이 대상까지. 색만으로 가르지 않게 기호 · 글자를 같이. */
function OrderSteps({order,name}:{order:OrderView;name:string}) {
 const stepToneClass="h-auto min-h-5 shrink whitespace-normal [overflow-wrap:anywhere]";
 return <ol aria-label="배포 순서" data-testid="order-steps" className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
  {order.chain.map(s=>{const m=ORDER_STEP[s.state];return <li key={s.targetId} className="flex min-w-0 max-w-full items-center gap-1"><Tone tone={m.tone} className={stepToneClass}><span aria-hidden="true">{m.sym}</span>{orderStepName(s)} {m.word}</Tone><span aria-hidden="true">→</span></li>;})}
  <li className="min-w-0 max-w-full"><Tone tone="muted" className={stepToneClass}>{name} 이번 카드</Tone></li>
 </ol>;
}
/** 순서로 막혔을 때 - 이유 한 줄 + 다음에 누를 것. 먼저 배포할 대상은 그 대상의 카드 받기로(같은 양식이면 그 대상을 고른다). */
function OrderHold({view,projectId,canConfigure,pick,retry,context}:{view:NonNullable<ReturnType<typeof orderNext>>;projectId:string;canConfigure:boolean;pick?:(id:string)=>void;retry:()=>void;context?:DeployCommitContext}) {
 const n=view.next;
 return <div role="alert" data-testid="order-hold" className="space-y-2 text-sm text-warn"><p>{view.text}</p>
  {n?.kind==="deploy-first"&&(pick?<Button type="button" size="sm" variant="outline" data-testid="order-first" onClick={()=>pick(n.targetId)}>{n.label}</Button>:<Button asChild size="sm" variant="outline"><a data-testid="order-first" href={deployFormHref(projectId,n.targetId,context)}>{n.label}</a></Button>)}
  {n?.kind==="settings"&&(canConfigure?<Button asChild size="sm" variant="outline"><a data-testid="order-settings" href={deploySettingsHref(projectId,n.targetId)}>{n.label}</a></Button>:<Why why="배포 순서는 전체 owner 가 고쳐요. 전체 owner 에게 부탁해 주세요."/>)}
  {n?.kind==="work"&&<Button asChild size="sm" variant="outline"><a data-testid="order-work" href={"#/work/"+enc(n.workId)}>{n.label}</a></Button>}
  {n?.kind==="retry"&&<Button type="button" size="sm" variant="outline" data-testid="order-retry" onClick={retry}>{n.label}</Button>}
 </div>;
}
/** 저장소를 정한 대상의 카드 받기 - 저장소 고르기 아래 한 줄(ORB-475 R6). */
export const REPO_PINNED_HELP="이 배포 대상은 이 저장소만 받아요.";
type FollowDeploy = { branch: string; remote: string; commit: string; accept: (card: Approval) => void };
const deployHeadPath=(targetId:string,root:string,branch:string,remote:string)=>
 "/api/deploy/targets/"+enc(targetId)+"/head?"+new URLSearchParams({root,branch,remote}).toString();
const CARD_ISSUING="배포 카드를 받는 중… 원격과 Jenkins 설정을 확인하고 있어요";
// 배포 링크로 양식을 다시 열어도 같은 대상의 발급은 하나씩 진행한다.
const issuingCards=new Set<string>(),issueListeners=new Set<()=>void>();
const notifyCardIssue=()=>{for(const listen of issueListeners)listen();};
function subscribeCardIssue(listen:()=>void){
 issueListeners.add(listen);
 return ()=>{issueListeners.delete(listen);};
}
function useCardIssuing(targetId:string|undefined){
 return useSyncExternalStore(subscribeCardIssue,()=>targetId!==undefined&&issuingCards.has(targetId));
}
function lockCardIssue(targetId:string){
 if(issuingCards.has(targetId))return;
 issuingCards.add(targetId);
 notifyCardIssue();
 return ()=>{issuingCards.delete(targetId);notifyCardIssue();};
}

function RequestCard({projectId,targets,defaultId,root,canConfigure,here,reload,pendingTargets,readingTargets,targetReadError,selectedTargetId,actionVariant,follow,initialContext}:{projectId:string;targets:DeployTarget[];defaultId:string|null;root?:string;canConfigure:boolean;here:boolean;reload:()=>void;pendingTargets:ReadonlySet<string>;readingTargets:boolean;targetReadError?:boolean;selectedTargetId?:string|null;actionVariant:DeployActionVariant;follow?:FollowDeploy;initialContext?:DeployCommitContext}) {
 const formRef=useRef<HTMLFormElement>(null);
 const dir=useDir(),id=useId(),[selected,setSelected]=useState<string|null>(selectedTargetId??null),[repo,setRepo]=useState(initialContext?.repoRoot??root??""),[editedBranch,setBranch]=useState<string>(),[editedRemote,setRemote]=useState<string>(),[reason,setReason]=useState(""),[evidence,setEvidence]=useState(""),[values,setValues]=useState<Record<string,string>>({}),[error,setError]=useState(""),[errorCode,setErrorCode]=useState<string|null>(null),[errorCommand,setErrorCommand]=useState<string>(),[errorDetail,setErrorDetail]=useState<unknown>(null),[stale,setStale]=useState(false),[fields,setFields]=useState<ReadonlyMap<string,string>>(new Map());
 const [linkedRepo,setLinkedRepo]=useState(initialContext?.repoRoot);
 const [failure,setFailure]=useState<{scope:string|null;readOrder:number}|null>(null);
 useEffect(()=>{if(selectedTargetId){setSelected(selectedTargetId);setValues({});}},[selectedTargetId]);
 const usable=targets.filter(t=>t.enabled&&!t.archived&&!t.deleting);
 // 고르던(또는 미리 골라져 보이던) 대상이 다른 곳에서 꺼지면 한 줄 - 다른 대상으로 말없이 바꾸지 않고 사람이 다시 고른다(ORB-256).
 const [lastShown,setLastShown]=useState<string|null>(null);
 const lost=lostTargetName(targets,usable,selected,lastShown);
 const target=lost!==null?undefined:pickTarget(usable,selected,defaultId);
 const busy=useCardIssuing(target?.id);
 const blocked=readingTargets||(target!==undefined&&pendingTargets.has(target.id));
 useEffect(()=>{if(target&&target.id!==lastShown)setLastShown(target.id);},[target?.id,lastShown]);
 // 저장소를 정한 대상은 그 저장소만 받는다(ORB-475 R6) - 고르기에도 그 저장소만 보인다.
 const project=dir.projectOf(projectId),repoOptions=repoChoicesFor(project?.repos??[],target),rootCommit=target?.repoRoot??(repo||project?.repos[0]?.rootCommit);
 const differentRepo=linkedRepo!==undefined&&target?.repoRoot!==undefined&&linkedRepo!==target.repoRoot;
 const branch=editedBranch??(differentRepo?repoBranchOf({watchBranches:project?.watchBranches??[]},project?.repos.find(r=>r.rootCommit===rootCommit)??{}):initialContext?.branch??"main");
 const remote=editedRemote??(differentRepo?"origin":initialContext?.remote??"origin");
 // ORB-434: 카드에 고정할 커밋을 사람이 먼저 본다. 일반 양식은 지금 branch 의 커밋을 읽어 보이고 카드를 받을 때 그 커밋을 그대로 보낸다(서버가 그 순간 커밋과 다르면 409 로 멈춘다).
 // 이어서 배포는 합친 커밋을 보낸다. 대상 · 저장소 · branch · 원격을 바꾸면 읽는 주소가 바뀌어 읽은 커밋이 비워지고, 다시 읽을 때까지 카드를 받지 않는다.
 const headRoot=follow?root:rootCommit,headBranch=follow?.branch??branch,headRemote=follow?.remote??remote;
 const headPath=target&&headRoot&&headBranch.trim()&&headRemote.trim()?deployHeadPath(target.id,headRoot,headBranch,headRemote):null;
 const head=useApi<HeadView>(headPath);
 // 리뷰 C 중간 1: 사람이 본 커밋을 그 주소에 고정한다. 알림으로 다시 읽은 값이 다르면 말없이 갈아 끼우지 않고 「바뀌었어요(앞 → 뒤)」로 제출을 끈다.
 // 새 값은 「새 커밋으로 다시 확인」을 눌러야 보낼 값이 된다. 주소가 바뀌면 고정을 바로 비우고 그 주소에서 읽은 값을 새로 본다(효과가 아니라 그리는 중에 맞춘다).
 const [pin,setPin]=useState<{path:string;commit:string}|null>(()=>initialContext&&headPath!==null&&headRoot===initialContext.repoRoot
  ?{path:headPath,commit:initialContext.commit}:null);
 const read=headPath!==null&&!head.error?head.data?.commit:undefined;
 let held=follow?.commit??(pin!==null&&pin.path===headPath?pin.commit:undefined);
 if(!follow&&held===undefined&&(pin!==null||read!==undefined)){held=read;setPin(headPath!==null&&read!==undefined?{path:headPath,commit:read}:null);}
 const errOrder=orderOfDetail(errorDetail);
 const orderScope=follow?JSON.stringify([target?.id,root,follow.branch,follow.remote,follow.commit]):headPath;
 const gate=issueGate({
  head,expectedCommit:held,hasAfter:target?.after!==undefined,commitChanged:!!follow&&errorCode==="COMMIT_CHANGED",
  failure:failure&&failure.scope===orderScope&&errOrder?.hold?{order:errOrder,readOrder:failure.readOrder}:undefined,
 });
 const superseded=failure!==null&&(failure.scope!==orderScope||gate.kind==="ready");
 useEffect(()=>{if(superseded){setError("");setErrorCode(null);setErrorDetail(null);setFailure(null);}},[superseded]);
 const holdView=gate.order?.hold&&target?orderNext(gate.order,targets,target):null;
 const context=headRoot&&held?{repoRoot:headRoot,branch:headBranch,remote:headRemote,commit:held}:undefined;
 const clearCardError=()=>{setError("");setErrorCode(null);setErrorDetail(null);setFailure(null);setStale(false);};
 const chooseTarget=(next:string)=>{setSelected(next);setLinkedRepo(undefined);setBranch(branch);setRemote(remote);setValues({});clearCardError();};
 const pickFirst=follow?undefined:(next:string)=>{
  chooseTarget(next);
  if(!context)return;
  const nextRoot=usable.find(t=>t.id===next)?.repoRoot??context.repoRoot;
  setRepo(context.repoRoot);
  setLinkedRepo(context.repoRoot);
  if(nextRoot!==context.repoRoot){setBranch(undefined);setRemote(undefined);}
  setPin(nextRoot===context.repoRoot?{path:deployHeadPath(next,nextRoot,context.branch,context.remote),commit:context.commit}:null);
 };
 const headWhy=gate.kind==="moved"?(follow?FOLLOW_COMMIT_MOVED_TEXT:"「새 커밋으로 다시 확인」을 먼저 눌러 주세요.")
  :holdView?holdView.text:gate.kind!=="ready"?"배포할 커밋을 아직 확인하지 못했어요.":null;
 // 리뷰 C2: 토큰을 확인하지 못해 규칙 값을 가린 대상은 가린 글을 값 칸 · 선택지로 보이거나 보내지 않아요 - 칸을 그리지 않고 제출을 꺼요
 const hidden=target?.parametersHidden==="token-unverified";
 const issueCommit=gate.kind==="ready"&&!busy&&!blocked&&!hidden?gate.commit:undefined;
 // job 설정이 바뀌었다고 막히면(ORB-232) 전체 owner 는 그 자리에서 '이대로 다시 확인'(대상 확인)하고 카드 받기를 한 번 더 한다.
 const reconfirm=async()=>{if(!target||issueCommit===undefined||!formRef.current)return;const invalid=validateDeployForm(formRef.current);setFields(invalid);if(invalid.size)return;const unlock=lockCardIssue(target.id);if(!unlock)return;setError("");setStale(false);try{await post("/api/deploy/targets/"+enc(target.id)+"/verify",{version:target.version});await requestCard(target,issueCommit);reload();}catch(e){cardError(e);reload();}finally{unlock();}};
 const requestCard=async(target:DeployTarget,expected:string)=>{
  const parameters=Object.fromEntries(Object.entries(target.parameters).filter(([,rule])=>!follow||rule.kind!=="fixed")
   .map(([name,r])=>[name,r.kind==="fixed"?r.value:values[name]??(r.kind==="enum"?r.values[0]:"")]));
  const a=await post<Approval>("/api/deploy/targets/"+enc(target.id)+"/cards",{root:follow?root:rootCommit,branch:follow?.branch??branch,remote:follow?.remote??remote,reason,evidence:evidence||undefined,parameters,expectedCommit:expected});
  if(follow){
   if(a?.payload?.commit!==follow.commit)throw new Error("그 사이 branch가 바뀌었어요. 합친 커밋을 다시 확인해 주세요.");
   follow.accept(a);
  }else location.hash="#/approvals/"+enc(a.id);
  bumpChange();
 };
 const cardError=(e:unknown)=>{setError(follow&&commitChanged(e)?FOLLOW_COMMIT_MOVED_TEXT:e instanceof Error?e.message:"카드 발급 실패");setErrorCode(e instanceof ApiError?e.hint:null);setErrorCommand(e instanceof ApiError?deployFetchCommand(e.raw):undefined);setErrorDetail(e instanceof ApiError?e.detail:null);setFailure(e instanceof ApiError&&orderOfDetail(e.detail)?.hold?{scope:orderScope,readOrder:nextReadOrder()}:null);setStale(e instanceof ApiError&&e.raw.startsWith("STALE_JOB_CONFIG"));};
 // 고를 대상·저장소가 없으면 칸 대신 먼저 할 일 + 갈 곳(ORB-247 G-33 - 칸은 다 열리고 버튼만 이유 없이 꺼져 있었다)
 // 꺼진 대상만 있으면 그 대상을 가리키고, 같은 화면(프로젝트 설정)이면 그 칸을 펼친다(ORB-292 G-13·S30).
 const need=deployNeed(usable.length,targets.filter(t=>!t.archived).length,project?.repos.length??0,projectId,{offTargets:targets.filter(t=>t.archived).length,here,manage:canConfigure});
 // 카드 받는 양식만 접는다(요약 「배포 카드 받기」). 먼저 할 일(NeedBox)은 양식이 아니라 펼쳐 둔다. openDeployForm·deploy=1 이 접힘을 펴고 첫 칸에 초점.
 return need?<div id={DEPLOY_FORM_ID} tabIndex={-1} className="min-w-0 space-y-2"><h3 className="text-sm font-medium">배포 카드 받기</h3><NeedBox need={need}/></div>
 :<details id={follow?undefined:DEPLOY_FORM_ID} open={follow?true:undefined} className="min-w-0 rounded-lg border p-3"><summary className="cursor-pointer rounded-md text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">배포 카드 받기<span className="ml-2 text-xs font-normal text-muted-foreground">커밋과 이유를 고정하고 배포를 요청해요.</span></summary><form ref={formRef} className={DEPLOY_FORM} aria-busy={busy} noValidate onChangeCapture={e=>setFields(v=>new Map(v).set((e.target as HTMLElement).id,""))} onSubmit={async e=>{e.preventDefault();if(busy||blocked||hidden)return;const invalid=validateDeployForm(e.currentTarget);setFields(invalid);if(invalid.size||!target||issueCommit===undefined)return;const unlock=lockCardIssue(target.id);if(!unlock)return;setError("");setStale(false);try{
  await requestCard(target,issueCommit);
 }catch(e){cardError(e);}finally{unlock();}}}>
  <Field label="배포 대상" htmlFor={id+"target"} required error={fields.get(id+"target")} help={!target&&usable.length>1?DEFAULT_PICK_HINT:undefined}><NativeSelect {...fieldAria(id+"target",{required:true,error:fields.get(id+"target"),help:!target&&usable.length>1})} required className="w-full" value={target?.id??""} onChange={e=>chooseTarget(e.target.value)}><NativeSelectOption value="">대상 선택</NativeSelectOption>{usable.map(t=><NativeSelectOption key={t.id} value={t.id}>{t.name}{t.id===defaultId?" (기본)":""}</NativeSelectOption>)}</NativeSelect></Field>
  {lost!==null&&<p role="status" className="text-xs text-warn" data-testid="lost-target">{lostTargetText(lost)}</p>}
  {!follow&&<Field label="저장소" htmlFor={id+"repo"} required error={fields.get(id+"repo")} help={target?.repoRoot?REPO_PINNED_HELP:undefined}><NativeSelect {...fieldAria(id+"repo",{required:true,error:fields.get(id+"repo"),help:!!target?.repoRoot})} data-pinned={target?.repoRoot?"true":undefined} className="w-full" required value={rootCommit??""} onChange={e=>setRepo(e.target.value)}>{repoOptions.map(r=><NativeSelectOption key={r.rootCommit} value={r.rootCommit}>{r.name}</NativeSelectOption>)}</NativeSelect></Field>}
  {linkedRepo&&target?.repoRoot&&linkedRepo!==target.repoRoot&&<p role="status" className="text-xs text-warn">먼저 확인하던 저장소는 「{repoLabel(project?.repos??[],linkedRepo)}」예요. 이 대상에 정해진 「{repoLabel(project?.repos??[],target.repoRoot)}」에서 커밋을 확인해요.</p>}
  <div className="grid gap-3 sm:grid-cols-2"><Field label="배포 branch" htmlFor={id+"branch"} required error={fields.get(id+"branch")}><Input {...fieldAria(id+"branch",{required:true,error:fields.get(id+"branch")})} required readOnly={!!follow} value={follow?.branch??branch} onChange={e=>setBranch(e.target.value)}/></Field><Field label="원격 추적 이름" htmlFor={id+"remote"} required help="git 원격 이름이에요. 배포할 커밋이 이 PC 가 마지막으로 받아 온(fetch) 그 원격의 branch 에 들어 있는지 확인해요. 보통은 기본값 그대로 두면 돼요." error={fields.get(id+"remote")}><Input {...fieldAria(id+"remote",{required:true,help:true,error:fields.get(id+"remote")})} required readOnly={!!follow} value={follow?.remote??remote} onChange={e=>setRemote(e.target.value)}/></Field></div>
  {gate.kind==="error"?<div role="alert" className="space-y-1 text-xs text-destructive" data-testid="deploy-head"><p>{gate.message}<FetchCommand command={head.error instanceof ApiError?deployFetchCommand(head.error.raw):undefined}/> <Button type="button" variant="link" size="sm" onClick={head.reload}>{follow?"다시 확인":"커밋 다시 읽기"}</Button></p>
    {head.error instanceof ApiError&&deployNextSteps(head.error.hint,{projectId,repoRoot:rootCommit,merged:head.error.detail}).map(s=><a key={s.href} data-testid="deploy-next" className="inline-block font-medium underline" href={s.href}>{s.text}</a>)}</div>
   :!follow&&(gate.kind==="moved"&&headPath!==null?<div role="status" className="space-y-1 text-xs text-warn" data-testid="deploy-head"><p>그 사이 커밋이 바뀌었어요(<code className="font-mono">{gate.from.slice(0,12)}</code> → <code className="font-mono">{gate.to.slice(0,12)}</code>). 새 커밋을 확인해야 카드를 받을 수 있어요.</p>
    <Button type="button" variant="outline" size="sm" data-testid="deploy-head-adopt" onClick={()=>setPin({path:headPath,commit:gate.to})}>새 커밋으로 다시 확인</Button></div>
   :<p role="status" className="text-xs text-muted-foreground" data-testid="deploy-head">{headPath===null?"배포 branch 와 원격 추적 이름을 적으면 배포할 커밋을 확인해요."
    :held===undefined?"배포할 커밋을 확인하고 있어요…"
    :<>배포할 커밋 <code className="font-mono text-foreground">{held.slice(0,12)}</code> · 카드를 받으면 이 커밋으로 고정해요.</>}</p>)}
  {target&&gate.order&&gate.order.chain.length>0&&<OrderSteps order={gate.order} name={target.name}/>}
  {target&&!hidden&&Object.entries(target.parameters).map(([name,r])=><Field key={name} label={name} htmlFor={id+"param-"+name} required error={fields.get(id+"param-"+name)}>{r.kind==="enum"?<NativeSelect {...fieldAria(id+"param-"+name,{required:true,error:fields.get(id+"param-"+name)})} required className="w-full" value={values[name]??r.values[0]} onChange={e=>setValues(v=>({...v,[name]:e.target.value}))}>{r.values.map(v=><NativeSelectOption key={v}>{v}</NativeSelectOption>)}</NativeSelect>:<Input {...fieldAria(id+"param-"+name,{required:true,error:fields.get(id+"param-"+name)})} required readOnly={r.kind==="fixed"} type={r.kind==="integer"?"number":"text"} min={r.kind==="integer"?r.min:undefined} max={r.kind==="integer"?r.max:undefined} maxLength={r.kind==="string"?r.max:undefined} value={r.kind==="fixed"?r.value:values[name]??""} onChange={e=>setValues(v=>({...v,[name]:e.target.value}))}/>}</Field>)}
  <Field label="배포 이유" htmlFor={id+"reason"} required error={fields.get(id+"reason")}><Textarea {...fieldAria(id+"reason",{required:true,error:fields.get(id+"reason")})} required value={reason} onChange={e=>setReason(e.target.value)}/></Field>
  <Field label="참고할 검사·리뷰·merge 기록이나 확인하지 못한 내용" htmlFor={id+"evidence"}><Textarea {...fieldAria(id+"evidence")} value={evidence} onChange={e=>setEvidence(e.target.value)}/></Field>
  {holdView?<OrderHold view={holdView} projectId={projectId} canConfigure={canConfigure} pick={pickFirst} retry={head.reload} context={context}/>:gate.kind==="reading"&&gate.inFlight?
   <p role="status" className="text-xs text-muted-foreground">배포할 커밋과 순서를 확인하고 있어요…</p>
   :gate.kind!=="error"&&<Button disabled={issueCommit===undefined} aria-describedby={follow&&gate.kind==="moved"?id+"card-error":hidden?id+"hidden-why":undefined} type="submit" variant={actionVariant}>{busy?"받는 중…":"내용을 고정하고 카드 받기"}</Button>}
  {follow&&gate.kind==="moved"&&errorCode!=="COMMIT_CHANGED"&&<div role="alert" className="space-y-2 text-sm text-destructive">
   <p id={id+"card-error"}>{FOLLOW_COMMIT_MOVED_TEXT}</p><Button type="button" size="sm" variant="outline" onClick={()=>openDeployForm()}>배포 칸으로</Button></div>}
  {(busy||blocked)&&<p role="status" className="text-xs text-muted-foreground">{busy?CARD_ISSUING
   :targetReadError?TARGETS_FAILED_WHY:"대상 저장·확인 결과를 읽는 중… 끝나면 카드를 받을 수 있어요"}</p>}
  {hidden&&<p id={id+"hidden-why"} role="status" className="text-xs text-warn" data-testid="deploy-params-hidden">{PARAMS_HIDDEN_TEXT}</p>}
  {error&&!errOrder?.hold&&<div role="alert" className="space-y-2 text-sm text-destructive"><p id={id+"card-error"}>{error}<FetchCommand command={errorCommand}/>{budgetHoldText(error)&&<> <a className="underline" href="#/budget">예산 화면 열기</a></>}</p>
   {/* 막힘마다 풀러 갈 길(ORB-300 Z-09·Z-38) - push 안 한 커밋은 그 저장소 병합 화면, 모두 멈춤은 하트비트 */}
   {deployNextSteps(errorCode,{projectId,repoRoot:rootCommit,merged:errorDetail}).map(s=><a key={s.href} data-testid="deploy-next" className="inline-block font-medium underline" href={s.href}>{s.text}</a>)}
   {/* 이어서 배포는 합친 커밋에 묶여 다시 읽어도 같은 요청뿐이다 - 지금 커밋은 배포 칸(일반 양식)에서 받는다(리뷰 C 낮음) */}
   {errorCode==="COMMIT_CHANGED"&&(follow?<Button type="button" size="sm" variant="outline" data-testid="commit-changed-next" onClick={()=>openDeployForm()}>배포 칸으로</Button>
    :<Button type="button" size="sm" variant="outline" onClick={()=>{setError("");setErrorCode(null);head.reload();}}>커밋 다시 읽기</Button>)}
   {stale&&(canConfigure?<Button type="button" size="sm" variant="outline" disabled={issueCommit===undefined} aria-describedby={busy||blocked?undefined:headWhy?id+"reconfirm-why":hidden?id+"hidden-why":undefined} onClick={()=>void reconfirm()}>이대로 다시 확인하고 카드 받기</Button>:<p className="text-muted-foreground">전체 owner 에게 설정 화면의 '대상 확인·사용'을 부탁해 주세요.</p>)}
   {stale&&canConfigure&&<Why id={id+"reconfirm-why"} why={busy||blocked?null:headWhy}/>}</div>}
 </form></details>;
}
function FetchCommand({command}:{command?:string}) {
 return command ? <> <code className="rounded bg-muted px-1 text-xs">{command}</code></> : null;
}

/** 좁은 화면에서도 현재 단계는 한 줄과 progress 요소로 항상 보인다. */
function DeployProgress({view}:{view:ReturnType<typeof deploymentView>}) {
 const symbols={done:"✓",current:"●",failed:"✕",skipped:"-",pending:"○"};
 const complete=view.steps.at(-1)?.state==="done";
 const tones={done:"text-ok",current:"text-info",failed:"text-bad",skipped:"text-warn",pending:"text-subtle-foreground"};
 return <div aria-label="배포 진행" className="min-w-0 space-y-2 rounded-lg bg-muted px-3 py-2.5">
  <p className="flex min-w-0 flex-wrap items-center gap-2 text-xs" role="status">
   {view.moving&&<span aria-label="진행 중" className="size-3 animate-spin rounded-full border-2 border-current border-r-transparent"/>}
   {view.current===null?"현재 단계 확인 못 함":`${view.current+1}/6 · ${view.steps[view.current]!.label}`}
  </p>
  <progress className="block h-1 w-full appearance-none overflow-hidden rounded-full bg-muted-foreground/20 [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-primary [&::-moz-progress-bar]:bg-primary" max={view.steps.length} value={complete?view.steps.length:view.current===null?undefined:view.steps.filter(step=>step.state==="done").length} aria-label="확인한 배포 단계"/>
  <ol className="grid min-w-0 gap-1.5">{view.steps.map(step=><li key={step.label} aria-current={step.state==="current"||step.state==="failed"?"step":undefined} className={"min-w-0 break-words text-xs "+tones[step.state]}>
   <span aria-hidden="true">{symbols[step.state]} </span>{step.label}<span className="sr-only"> · {step.state==="failed"?"실패":step.state==="done"?"확인함":step.state==="current"?"현재 단계":step.state==="skipped"?"건너뜀":"미확인"}</span>
  </li>)}</ol>
 </div>;
}

export function DeploymentStatus({d,reload,targetName}:{d:Deployment;reload:()=>void;targetName?:string}) {
 const session=useStore(sessionStore),dir=useDir();
 const refresh=()=>{reload();bumpChange();};
 const why=deployReasonLine(d);
 const help=failureHelp(d.reason,d.failure?.kind);
 const view=deploymentView(d);
 return <div className="space-y-2 rounded-lg border p-3 text-sm">
  {targetName!==undefined&&<p className="font-medium [overflow-wrap:anywhere]">배포 대상 {targetName}</p>}
  <DeployProgress view={view}/>
  <StatusStrip tone={view.tone} label={view.label} icon={<span aria-hidden="true">{view.symbol}</span>} code={view.calm?undefined:why.code}>{view.text??help?.cause??why.text}</StatusStrip>
  {help&&<p>{help.next}</p>}
  {d.status==="succeeded"&&view.steps[4]?.state==="skipped"&&(session?.person.role==="owner"?<a className="inline-block text-primary underline" href={deploySettingsHref(d.projectId,d.targetId)}>앱 확인 설정하기</a>:<Why why="앱 확인 설정은 전체 owner 에게 부탁해 주세요."/>)}
  {d.failure?.kind==="repository-access"&&d.repositoryKeysUrl&&<a className="inline-block underline" href={d.repositoryKeysUrl} target="_blank" rel="noreferrer">저장소 배포 키 설정 열기</a>}
  {deployRetryable(d.status)&&<p className="text-xs text-muted-foreground">같은 카드로는 다시 보내지 않아요.</p>}
  <div className="flex flex-wrap gap-2">
   {deployRetryable(d.status)&&<Button asChild variant="outline" size="sm"><a href={deployFormHref(d.projectId,d.targetId)}>새 배포 카드 받기</a></Button>}
   {d.jenkinsBuildUrl&&<Button asChild variant="outline" size="sm"><a href={d.jenkinsBuildUrl} target="_blank" rel="noreferrer">Jenkins 빌드 기록 열기</a></Button>}
  </div>
  {/* 고정폭은 번호에만 - 한국어 낱말(대기열·빌드·미확인)은 비례 글꼴(ORB-316 Z-21·G-31). 기록 id 는 본문에서 빼 풍선으로(ORB-317) */}
  <p className="flex flex-wrap gap-x-2 text-xs" title={"배포 기록 "+d.id}><span className="whitespace-nowrap">대기열 {d.queueId==null?"미확인":<span className="font-mono">#{d.queueId}</span>}</span><span className="whitespace-nowrap">· 빌드 {d.buildNumber==null?"미확인":<span className="font-mono">#{d.buildNumber}</span>}</span></p>
  {d.lockReleased?<Notice tone="warn">잠금 해제 기록: {dir.personName(d.lockReleased.by)} · <When iso={d.lockReleased.at}/></Notice>:d.status==="unknown"?<div className="flex flex-wrap gap-2">
   <ActionButton variant="outline" size="sm" onAct={()=>post("/api/deploy/deployments/"+enc(d.id)+"/reconcile")} after={refresh}>상태 다시 확인(GET만)</ActionButton>
   {session?.person.role==="owner"&&<ActionButton variant="destructive" size="sm" danger className="h-auto min-h-8 max-w-full whitespace-normal"
    freeze={()=>({id:d.id,updatedAt:d.updatedAt})} changed={f=>f===null||f.id!==d.id||f.updatedAt!==d.updatedAt}
    onAct={f=>f?post("/api/deploy/deployments/"+enc(f.id)+"/release-lock",{acknowledgeUnknown:true,seenUpdatedAt:f.updatedAt}):Promise.reject(new Error("배포 상태를 다시 읽어 주세요"))}
    confirmTitle="결과 모름으로 확인하고 잠금을 풀까요?" confirm="Jenkins에 요청을 보내지 않아요. 원격 작업이 계속 실행 중일 수 있어 다음 배포와 겹칠 수 있어요. 이 기록은 결과 모름으로 남고, 누가 언제 풀었는지 기록해요."
    confirmLabel="결과 모름으로 잠금 풀기" after={refresh}>결과 모름으로 확인하고 잠금 풀기</ActionButton>}
  </div>:null}
 </div>;
}
/** 배포 읽기는 전체 owner 이거나 그 프로젝트 구성원만 된다 - 아니면 부르지 않는다(403 콘솔 오류 없음). 권한은 서버가 정한다. */
/** 돌려주는 값: true 읽을 수 있음 · false 읽을 수 없음(구성원 아님) · undefined 구성원인지 아직 읽는 중 · Error 구성원인지 확인하지 못함(읽기 실패 - '구성원 아님'으로 말하지 않는다). 배포 API 는 true 일 때만 부른다. */
function useDeployReadable(projectId:string|null|undefined):boolean|undefined|Error {
 const session=useStore(sessionStore),owner=session?.person.role==="owner";
 const detail=useApi<{members:ProjectMember[]}>(!owner&&projectId?"/api/projects/"+enc(projectId):null);
 if(owner)return true;
 if(detail.data)return detail.data.members.some(m=>m.personId===session?.person.id);
 if(!projectId)return false;
 return detail.error??undefined;
}
/** 배포 대상 읽기가 8초를 넘겼을 때(F5) - 오류가 아니라 아직 읽는 중이다. 목록이 오면 그대로 이어 간다. */
const TARGETS_SLOW="배포 대상을 아직 읽고 있어요. 평소보다 오래 걸려요.";
/** 카드 발급이 '그 사이 커밋이 바뀌어 멈춤'(409 COMMIT_CHANGED, ORB-434)으로 끝났는가 - code 는 다른 막힘과 같은 HOLD 라 막힘 코드로 본다. */
const commitChanged=(e:unknown):boolean=>e instanceof ApiError&&(e.hint==="COMMIT_CHANGED"||e.raw.startsWith("COMMIT_CHANGED"));
/** 목록을 다시 읽는 동안(목록은 보이고 카드 받기는 끝난 뒤에) - 늦으면 같은 꼬리를 붙인다(#436 나 · 걷기 8 의 4). */
const TARGETS_REREAD="배포 대상을 다시 읽고 있어요.",TARGETS_REREAD_SLOW="배포 대상을 다시 읽고 있어요. 평소보다 오래 걸려요.";
/** 읽기에 실패해 꺼진 행동의 이유(#436 나) - 상태 · 이유 · 다음 행동. 이어서 배포 · 카드 받기 · 끄기 · 지우기가 같은 말을 쓴다. */
const TARGETS_FAILED_WHY="배포 대상을 읽지 못해 꺼져 있어요. 다시 읽어 주세요.";
/** 목록은 읽었는데 켜진 대상이 없을 때 - 이어서 배포 자리에서 할 일(#436 나). */
const TARGETS_NONE_WHY="켜진 배포 대상이 없어요. 배포 칸에서 대상을 추가하거나 확인해 주세요.";
/** 켜진 대상은 있지만 모두 다른 저장소를 받는 대상일 때(ORB-475). */
const TARGETS_OTHER_REPO_WHY="이 저장소를 받는 배포 대상이 없어요. 배포 칸에서 대상의 저장소를 확인해 주세요.";
/** 읽기에 실패한 채 전에 읽은 목록을 보일 때 붙이는 한 줄(F5). 그 목록으로는 새 행동을 켜지 않는다. */
const staleTargetsLine=(readAt?:number)=>`아래는 ${readAt===undefined?"전에":new Date(readAt).toLocaleTimeString("ko-KR",{hour:"2-digit",minute:"2-digit",hourCycle:"h23"})+" 에"} 읽은 목록이에요. 지금과 다를 수 있어요.`;
/** history=false - 이 자리와 이어지지 않은 지난 배포 기록은 그리지 않는다(일감 상세, ORB-255). 기록은 프로젝트 화면에 있다. */
export function DeployPanel({projectId,root,settings=false,history=true,actionVariant="default",targetRead}:{projectId:string;root?:string;settings?:boolean;history?:boolean;actionVariant?:DeployActionVariant;targetRead?:ApiState<DeployTargetList>}) {
 const localReadable=useDeployReadable(targetRead?null:projectId),[shownRows,setShownRows]=useState(DEPLOY_PAGE),dir=useDir();
 const readable=targetRead?true:localReadable;
 const localTargets=useApi<DeployTargetList>(!targetRead&&readable===true?"/api/deploy/targets?projectId="+enc(projectId):null);
 const q=targetRead??localTargets;
 const d=useApi<{deployments:Deployment[]}>(readable===true&&history?"/api/deploy/deployments?projectId="+enc(projectId):null);
 const src=useApi<{sources:{id:string;name:string}[];skipped?:number}>(readable===true&&settings?"/api/observe/sources?projectId="+enc(projectId):null);
 const sourceNames=new Map((src.data?.sources??[]).map(s=>[s.id,s.name] as const));
 const [pendingTargets,setPendingTargets]=useState<ReadonlySet<string>>(new Set());
 const [waitingForTargets,setWaitingForTargets]=useState<typeof q.data>(undefined);
 const [expectedCredentials,setExpectedCredentials]=useState<Record<string,number>>({});
 const secretsStale=q.data?.targets.some(t=>(expectedCredentials[t.id]??0)>t.credentialRevision)??false;
 const waitingForWrite=!!q.error||secretsStale||(waitingForTargets!==undefined&&waitingForTargets===q.data);
 const readingTargets=q.refreshing||waitingForWrite;
 // 다시 읽는 동안 대상별 쓰기(끄기 · 완전히 지우기 · 다시 켜기 · 기본)는 끈다 - 확인 창이 옛 목록의 수(열린 카드 n장)를 말하지 않게(리뷰 C 낮음)
 const rereading=!q.error&&q.refreshing?(q.slow?TARGETS_REREAD_SLOW:TARGETS_REREAD):null;
 const [deployRoute,setDeployRoute]=useState(()=>typeof location==="undefined"?"":location.hash);
 useEffect(()=>{const changed=()=>setDeployRoute(location.hash);window.addEventListener("hashchange",changed);return()=>window.removeEventListener("hashchange",changed);},[]);
 const routeQuery=new URLSearchParams(deployRoute.split("?")[1]);
 const deploySpot=routeQuery.get("deploy");
 const selectedTargetId=routeQuery.get("deployTarget");
 const initialContext=deployFormContext(routeQuery);
 const contextKey=initialContext&&JSON.stringify([selectedTargetId,initialContext]);
 const linkedTarget=q.data?.targets.find(t=>t.id===selectedTargetId&&!t.archived);
 const linkReady=deploySpot==="target"?settings&&!!q.data?.canConfigure&&!!linkedTarget
  :deploySpot==="1"&&linkedTarget?.enabled===true&&!linkedTarget.deleting;
 const waitingForLink=(deploySpot==="target"||deploySpot==="1")&&selectedTargetId!==null&&q.refreshing&&!linkReady;
 useEffect(()=>{
  if(!q.data||waitingForLink)return;
  const spot=deploySpotId(projectId,deploySpot);
  if(deploySpot==="1")openDeployForm();
  else if(deploySpot==="target"&&selectedTargetId){
   const id=deployTargetEditorId(selectedTargetId);
   focusSection(document.getElementById(id)?id:"deploy-panel");
  }
  // 다른 화면의 「배포 대상 추가」·「꺼진 대상 보기」 등(deploySpotHref) - 그 자리가 없으면(권한·대상 없음) 배포 칸으로
  else if(spot!==null)focusSection(document.getElementById(spot)?spot:"deploy-panel");
 },[q.data!==undefined,projectId,deployRoute,dir.ready,linkReady,waitingForLink]);
 const targetBusy=(id:string,busy:boolean)=>setPendingTargets(previous=>{const next=new Set(previous);if(busy)next.add(id);else next.delete(id);return next;});
 const reload=()=>{setWaitingForTargets(q.data);q.reload();d.reload();bumpChange();};
 const secretReload=(t:DeployTarget)=>{setExpectedCredentials(previous=>({...previous,[t.id]:t.credentialRevision+1}));reload();};
 if(q.error instanceof ApiError&&[401,403,404].includes(q.error.status))return <Notice tone="warn">배포: {q.error.message}</Notice>;
 // 구성원인지 확인하지 못했으면(읽기 실패) 칸을 지우지 않는다 - '없는 것'이 아니라 '확인 못 한 것'이다
 if(readable instanceof Error)return <Section id="deploy-panel" title={settings?"배포 대상":"배포"} description="사람이 적용한 카드로 Jenkins에 한 번만 요청해요."><ErrorState error={readable} onRetry={()=>bumpChange()}/></Section>;
 // 읽는 중에도 칸 제목은 먼저 보인다 - 느리게 뜨는 동안 칸이 통째로 없으면 '배포가 어디 있는지'가 화면에 없어 다른 길을 찾아 헤맨다(예행 측정 J4·J7).
 // 구성원인지 아직 읽는 중(undefined)일 때도 같다. 읽을 수 없다고 확인된 사람(false)에게만 칸 자체가 없다
 if(!q.data)return readable!==false?<Section id="deploy-panel" title={settings?"배포 대상":"배포"} description="사람이 적용한 카드로 Jenkins에 한 번만 요청해요.">
  {q.error&&!q.reloading?<ErrorState error={q.error} onRetry={q.reload}/>:<p role="status" className="text-xs text-muted-foreground">{q.slow?TARGETS_SLOW:"배포 대상을 읽는 중이에요…"}</p>}
 </Section>:null;
 const addHead=settings&&(q.data.canConfigure
  ? <Button asChild><a id={deployAddId(projectId)} href={deployWizardHref(projectId)}><Plus/> 배포 대상 추가</a></Button>
  : <div className="grid justify-items-start gap-1 sm:justify-items-end"><Button variant="outline" disabled aria-describedby="deploy-add-why"><Plus/> 배포 대상 추가</Button><Why id="deploy-add-why" why={DEPLOY_OWNER_REASON}/></div>);
 // 목록과 배포 기록은 늘 보이고, 대상별 관리 기능과 카드 받는 양식은 따로 접는다.
 return <Section id="deploy-panel" title={settings?"배포 대상":"배포"} description="사람이 적용한 카드로 Jenkins에 한 번만 요청해요." action={addHead}><div className={actionVariant==="outline"?"space-y-4 secondary-actions":"space-y-4"}>
  {/* 실패한 채 다시 읽는 중이면 오류(다시 읽기)와 읽는 중을 둘 다 - 카드 받기 이유 글의 '다시 읽어 주세요'가 가리킬 곳이 남고, 누른 다시 읽기가 도는 것도 보인다(F5) */}
  {q.error&&<ErrorState error={q.error} onRetry={q.reload}/>}{q.refreshing&&<p role="status" className="text-xs text-muted-foreground">{q.slow?TARGETS_SLOW:"배포 대상 갱신 중…"}</p>}
  {/* 마지막 읽기가 실패했으면 아래 목록은 그 전에 읽은 것이다(F5) - 지금 것처럼 두지 않고, 그 목록으로 새 행동을 켜지 않는다 */}
  {settings&&q.error&&<p className="text-xs text-muted-foreground" data-testid="deploy-targets-stale">{staleTargetsLine(q.readAt)}</p>}
  {!!src.data?.skipped&&<Notice tone="warn">설정을 읽지 못한 소스 {src.data.skipped}개는 목록에서 건너뛰었어요.</Notice>}
  {settings&&!q.data.targets.some(t=>!t.archived)&&<EmptyState compact {...deployTargetsEmpty(q.data.targets.filter(t=>t.archived).length,q.data.canConfigure)}/>}
  {/* 옛 목록(읽기 실패)이면 대상별 행동(설정 저장·끄기·지우기·기본·다시 켜기)은 모두 꺼진다(F5). 다시 읽은 목록으로만 한다 */}
  {settings&&q.data.targets.length>0&&<fieldset disabled={!!q.error} className="min-w-0 space-y-4">{q.data.targets.filter(t=>!t.archived).map((t,index)=>{
   const confirmed=t.enabled&&!!t.configHash&&!t.deleting&&!t.transportIdentityChanged&&t.lastVerify?.ok!==false;
   const login=[t.secrets?.username,t.secrets?.token];
   const loginStatus=login.some(value=>value==null)?"확인 불가":login.every(Boolean)?"있음":"없음";
   const cardHref=deployFormHref(projectId,t.id);
   const blocked=pendingTargets.has(t.id)||readingTargets;
   const isDefault=t.id===q.data!.defaultTargetId;
   const chainNames=orderChainNames(q.data!.targets,t);
   return <div key={t.id} id={index===0?deployListId(projectId):undefined} tabIndex={-1} className="min-w-0 space-y-2.5 rounded-lg border p-4 outline-none">
    <div className="flex flex-wrap items-center gap-2 [overflow-wrap:anywhere]">
     <b>{t.name}</b>{t.deleting?<Tone tone="warn">지우는 중</Tone>:q.error?<Tone tone="muted" data-testid="target-stale-state">그때 상태: {TARGET_STATE[confirmed?"enabled":"unverified"]?.text}</Tone>:<StateBadge k={confirmed?"enabled":"unverified"} table={TARGET_STATE}/>}
     {t.enabled&&t.configUnread&&<Tone tone="warn">job 설정을 끝까지 읽지 못했어요</Tone>}{isDefault&&<Tone tone="ok">기본</Tone>}
    </div>
    <div className="space-y-1 text-xs break-keep leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
     <p>연결 {transportText(t.transport,sourceNames)} · 로그인 정보 {loginStatus}</p>
     <p>연결 주소 {t.endpoint}</p>
     <p>Jenkins job {t.job}</p>
     {confirmed&&<p>마지막 확인 {t.lastVerify?.ok?<When iso={t.lastVerify.at}/>:"시각을 알 수 없어요"}{!t.artifact&&<> · {APP_CHECK_UNSET}</>}</p>}
    </div>
    <LastVerifyLine t={t}/>
    {(t.repoRoot||chainNames)&&<div className="space-y-1 text-xs break-keep leading-relaxed text-muted-foreground [overflow-wrap:anywhere]" data-testid="target-order-lines">
     {t.repoRoot&&<p data-testid="target-repo">저장소 {repoLabel(dir.projectOf(projectId)?.repos??[],t.repoRoot)}</p>}
     {chainNames&&<p data-testid="target-before">먼저: {chainNames.at(-2)}</p>}
     {chainNames&&<p data-testid="target-order">배포 순서 {orderChainText(chainNames)}</p>}
    </div>}
    {t.parametersHidden==="token-unverified"&&<p className="text-xs text-warn" data-testid="target-params-hidden">{PARAMS_HIDDEN_TEXT}</p>}
    {t.transportIdentityChanged&&<Notice tone="warn">연결 방식 정체가 바뀌어 조정할 수 없어요. {t.settingsLocked?"전체 owner가 결과 모름으로 확인하고 잠금을 풀어 주세요.":"연결 설정을 저장한 뒤 대상을 다시 확인해 주세요."}</Notice>}
    {!q.error&&confirmed&&q.data!.canApprove&&<div className="flex flex-wrap items-center gap-2"><Button asChild variant="outline" size="sm"><a href={cardHref} onClick={()=>{if(location.hash===cardHref)openDeployForm();}}>배포 카드 받기</a></Button>{q.refreshing&&<span className="text-xs text-muted-foreground" data-testid="card-link-reading">{TARGETS_REREAD} 끝나야 카드를 받을 수 있어요.</span>}</div>}
    {!q.error&&q.data!.canConfigure&&!t.enabled&&!t.settingsLocked&&!t.deleting&&<Button asChild variant="outline" size="sm"><a href={deployWizardHref(projectId,2,t.id)}>이어서 붙이기</a></Button>}
    {q.data!.canConfigure&&<details id={deployTargetEditorId(t.id)} className="min-w-0">
     <summary className="min-h-6 min-w-6 w-fit cursor-pointer text-sm leading-6 font-medium focus-visible:outline-2 focus-visible:outline-ring">설정</summary>
     <div className="mt-3 min-w-0 space-y-3 border-t pt-3">
      {t.settingsLocked?<Notice tone="warn">진행 중이거나 결과를 모르는 배포가 있어 연결 설정은 잠겨 있어요. 연결 방식 정체가 같으면 사용자 이름·토큰을 바꾸고 상태를 다시 확인할 수 있어요.</Notice>:<><TargetEditor key={t.id+":"+t.version} projectId={projectId} target={t} reload={reload} actionVariant={actionVariant}/><OrderEditor key={"order:"+t.id+":"+t.version} projectId={projectId} target={t} targets={q.data!.targets} reload={reload} actionVariant={actionVariant}/></>}
      <fieldset disabled={pendingTargets.has(t.id)||waitingForWrite} className="min-w-0 space-y-3">
       <SecretInput target={t} field="username" reload={()=>secretReload(t)} onBusyChange={busy=>targetBusy(t.id,busy)} actionVariant={actionVariant} readFailed={!!q.error}/>
       <SecretInput target={t} field="token" reload={()=>secretReload(t)} onBusyChange={busy=>targetBusy(t.id,busy)} actionVariant={actionVariant} readFailed={!!q.error}/>
      </fieldset>
      <div className="flex flex-wrap items-start gap-2">
       <VerifyTarget t={t} reload={reload} disabled={blocked} readFailed={!!q.error} onBusyChange={busy=>targetBusy(t.id,busy)}/>
       <ActionButton variant="ghost" size="sm" disabled={t.settingsLocked||!!q.error||rereading!==null} disabledReason={t.settingsLocked?"진행 중이거나 결과를 모르는 배포가 있어 끌 수 없어요":q.error?TARGETS_FAILED_WHY:rereading} confirmTitle={`배포 대상 ${t.name}${josa(t.name,"을","를")} 끌까요?`} confirm={targetOffConfirm(t.openCards??0)} confirmLabel="끄기" onAct={()=>api("PATCH","/api/deploy/targets/"+enc(t.id),{version:t.version,archived:true})} after={reload}>끄기</ActionButton>
       <DeleteTarget t={t} reload={reload} readFailed={!!q.error} rereading={rereading}/><DefaultButton t={t} projectId={projectId} isDefault={isDefault} reload={reload} why={q.error?TARGETS_FAILED_WHY:rereading}/>
      </div>
     </div>
    </details>}
   </div>;
  })}
  {q.data.targets.some(t=>t.archived)&&<details id={deployOffId(projectId)} className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-medium">꺼진 대상 {q.data.targets.filter(t=>t.archived).length}개</summary><ul className="mt-2 space-y-2">{q.data.targets.filter(t=>t.archived).map(t=><li key={t.id} className="flex flex-wrap items-center gap-2 text-sm"><b>{t.name}</b><StateBadge k="archived" table={TARGET_STATE}/><span className="break-all text-xs text-muted-foreground">{t.endpoint} · {t.job}</span>{q.data!.canConfigure&&<ActionButton variant="outline" size="sm" disabled={t.settingsLocked||!!q.error||rereading!==null} disabledReason={t.settingsLocked?"진행 중이거나 결과를 모르는 배포가 있어 다시 켤 수 없어요":q.error?TARGETS_FAILED_WHY:rereading} onAct={()=>api("PATCH","/api/deploy/targets/"+enc(t.id),{version:t.version,archived:false})} after={reload}>다시 켜기</ActionButton>}{q.data!.canConfigure&&<DeleteTarget t={t} reload={reload} readFailed={!!q.error} rereading={rereading}/>}</li>)}</ul></details>}</fieldset>}
  {/* 이 칸(프로젝트 화면)에서 켜진 대상이 없으면 위 빈 상태가 이미 할 일을 말한다 - 카드 받기 칸이 같은 말을 또 하지 않게(ORB-329 2). 저장소가 없으면 그 안내는 카드 받기 칸에만 있어 남긴다 */}
  {q.data.canApprove&&!(settings&&!q.data.targets.some(t=>!t.archived)&&(dir.projectOf(projectId)?.repos.length??0)>0)&&<RequestCard pendingTargets={pendingTargets} readingTargets={readingTargets} targetReadError={!!q.error} selectedTargetId={selectedTargetId} projectId={projectId} targets={q.data.targets} defaultId={q.data.defaultTargetId} root={root} canConfigure={q.data.canConfigure} here={settings} reload={reload} actionVariant={actionVariant} initialContext={initialContext} key={contextKey}/>}
  {!history&&<p className="text-xs text-muted-foreground">이 프로젝트의 배포 기록은 <a className="underline" href={"#/projects/"+enc(projectId)+"?deploy=panel"}>프로젝트 화면</a>에서 봐요.</p>}
  {d.error&&<ErrorState error={d.error}/>}
  {d.data?.deployments.slice(0,shownRows).map(row=><DeploymentStatus key={row.id} d={row} reload={reload} targetName={q.data!.targets.find(t=>t.id===row.targetId)?.name}/>)}
  {d.data&&deployMoreText(d.data.deployments.length,Math.min(shownRows,d.data.deployments.length))!==null&&<div className="flex justify-center"><Button type="button" variant="ghost" size="sm"  data-testid="deploy-more" onClick={()=>setShownRows(n=>n+DEPLOY_PAGE)}>{deployMoreText(d.data.deployments.length,shownRows)}</Button></div>}
 </div></Section>;
}
function useApprovalDeployments(projectId:string|null) {
 const readable=useDeployReadable(projectId);
 const q=useApi<{deployments:Deployment[]}>(readable===true&&projectId?"/api/deploy/deployments?projectId="+enc(projectId):null);
 return {readable,q};
}

export function DeployResultBadge({a}:{a:Approval}) {
 const {readable,q}=useApprovalDeployments(a.projectId);
 const d=q.error?undefined:q.data?.deployments.find(d=>d.approvalId===a.id);
 if(d){
  const view=deploymentView(d);
  return <Tone tone={view.tone}><span aria-hidden="true">{view.symbol}</span> {view.label}</Tone>;
 }
 if(readable===undefined||(readable===true&&q.loading))return <Tone tone="muted">배포 결과 읽는 중</Tone>;
 return <Tone tone="warn">배포 결과 확인 못 함</Tone>;
}

export function DeployApproval({a,allowRequest=true,initial}:{a:Approval;allowRequest?:boolean;initial?:Deployment}) {
 const {readable,q}=useApprovalDeployments(a.projectId);
 const d=q.data?.deployments.find(d=>d.approvalId===a.id)??(initial?.approvalId===a.id?initial:undefined);
 // ORB-244: 배포 기록을 읽어 이 카드의 배포가 아직 없을 때만, 그리고 결정 권한이 있을 때만 요청 버튼을 그린다.
 // 기록을 못 읽는 사람(구성원 아님)·읽는 중에는 버튼 대신 상태 글 - 이미 보낸 배포를 안 보낸 것처럼 보이지 않게.
 const approved=a.status==="applied"&&a.answer==="approve";
 const status=d?<DeploymentStatus d={d} reload={q.reload}/>
  :!approved?null
  :readable===undefined?<p className="text-xs text-muted-foreground">배포 기록을 읽는 중이에요…</p>
  :readable instanceof Error?<ErrorState error={readable} onRetry={()=>bumpChange()}/>
  :!readable?<p className="text-xs text-muted-foreground">배포 상태는 이 프로젝트 구성원·전체 owner 만 볼 수 있어요 - 구성원에게 물어봐 주세요.</p>
  :q.error?<ErrorState error={q.error} onRetry={q.reload}/>
  :q.data===undefined?<p className="text-xs text-muted-foreground">배포 기록을 읽는 중이에요…</p>
  :!allowRequest?null
  :a.canApply!==true?<Why why="아직 배포 요청을 보내지 않았어요. 요청은 이 프로젝트의 결정 권한(프로젝트 owner·approver, 전체 owner)이 있는 사람이 보내요 - 그분께 부탁해 주세요."/>
  :<ActionButton freeze={()=>({id:a.id,version:a.version,viewHash:a.viewHash})} changed={f=>f===null||f.id!==a.id||f.version!==a.version||f.viewHash!==a.viewHash} busyLabel="요청 중…" onAct={f=>f?post("/api/deploy/cards/"+enc(f.id)+"/apply",{version:f.version,seenViewHash:f.viewHash}):Promise.reject(new Error("카드를 다시 읽어 주세요"))} after={q.reload} confirmTitle={DEPLOY_REQUEST_CONFIRM.title} confirm={deployRequestBody(a)} confirmLabel={DEPLOY_REQUEST_CONFIRM.label}>승인한 배포 요청</ActionButton>;
 return <div className="mt-4 space-y-3">{status}</div>; // '머지 승인과 배포 승인은 별개예요'는 카드 본문에 이미 있다(ORB-296 S16 - 같은 문장 두 번)
}

function FixedFollowCard({target,targets,projectId,root,branch,remote,commit,disabledReason,canConfigure,onCommitChanged,accept}: {
 target:DeployTarget;targets:DeployTarget[];projectId:string;root:string;branch:string;remote:string|null;commit:string;
 disabledReason:string|null;canConfigure:boolean;onCommitChanged:()=>void;accept:FollowDeploy["accept"];
}) {
 const path=remote===null?null:deployHeadPath(target.id,root,branch,remote);
 const head=useApi<HeadView>(path);
 const [failure,setFailure]=useState<{path:string;order:OrderView;readOrder:number}|null>(null);
 const gate=issueGate({head,expectedCommit:commit,hasAfter:target.after!==undefined,failure:failure?.path===path?failure:undefined});
 const superseded=failure!==null&&path!==null&&(failure.path!==path||gate.kind==="ready");
 useEffect(()=>{if(superseded)setFailure(current=>current===failure?null:current);},[superseded,failure]);
 const holdView=gate.order?orderNext(gate.order,targets,target):null;
 const busy=useCardIssuing(target.id);
 const why=busy?CARD_ISSUING:disabledReason??(target.parametersHidden==="token-unverified"?PARAMS_HIDDEN_TEXT:null);
 const canIssue=why===null&&gate.kind==="ready";
 const handleOrderError=(e:unknown)=>{
  const order=e instanceof ApiError?orderOfDetail(e.detail):null;
  if(path===null||!order?.hold)return false;
  setFailure({path,order,readOrder:nextReadOrder()});
  return true;
 };
 const issue=async()=>{
  if(!canIssue||path===null||remote===null)throw new Error(why??holdView?.text??"배포할 커밋과 순서를 다시 확인해 주세요.");
  const unlock=lockCardIssue(target.id);
  if(!unlock)throw new Error(CARD_ISSUING);
  try{
   const a=await post<Approval>("/api/deploy/targets/"+enc(target.id)+"/cards",{
    root,branch,remote,parameters:{},reason:`${branch}에 합친 변경을 배포해요.`,expectedCommit:gate.commit,
   });
   if(a?.payload?.commit!==commit)throw new Error("그 사이 branch가 바뀌었어요. 합친 커밋을 다시 확인해 주세요.");
   return a;
  }catch(e){
   if(commitChanged(e)){onCommitChanged();throw new Error(FOLLOW_COMMIT_MOVED_TEXT);}
   throw e;
  }finally{unlock();}
 };
 const notice=gate.kind==="reading"&&!holdView?"배포할 커밋과 순서를 확인하고 있어요…":null;
 return <div className="space-y-2">
  {gate.order&&gate.order.chain.length>0&&<OrderSteps order={gate.order} name={target.name}/>}
  <ActionButton variant="outline" disabled={!canIssue} disabledReason={why??notice} onAct={issue} onError={handleOrderError} after={accept}>{target.name} 배포 카드 받기</ActionButton>
  {holdView&&remote!==null&&<OrderHold view={holdView} projectId={projectId} canConfigure={canConfigure} retry={head.reload} context={{repoRoot:root,branch,remote,commit}}/>}
  {gate.kind==="error"&&<div role="alert" className="text-xs text-destructive">{gate.message}<FetchCommand command={head.error instanceof ApiError?deployFetchCommand(head.error.raw):undefined}/> <Button type="button" variant="link" size="sm" onClick={head.reload}>다시 확인</Button></div>}
  {gate.kind==="moved"&&disabledReason===null&&<div role="alert" className="space-y-2 text-sm text-destructive"><p>{FOLLOW_COMMIT_MOVED_TEXT}</p><Button type="button" size="sm" variant="outline" onClick={()=>openDeployForm()}>배포 칸으로</Button></div>}
 </div>;
}

export function FollowOnDeploy({projectId,root,targetRef,commit,pushed,estop}: {
 projectId:string;root:string;targetRef:string;commit:string;pushed:boolean;estop?:boolean;
}) {
 const readable=useDeployReadable(projectId),whyId=useId(),[changed,setChanged]=useState(false);
 // 배포 대상 목록은 아래 배포 칸과 같은 상태를 같이 쓴다(use-api 의 useSharedApi) - 어느 쪽 「다시 읽기」로도 두 자리가 같이 바뀐다
 const targets=useApi<{targets:DeployTarget[];defaultTargetId:string|null;canApprove:boolean;canConfigure:boolean}>(
  readable===true?"/api/deploy/targets?projectId="+enc(projectId):null,
 );
 const [selected,setSelected]=useState<string>();
 const [issued,setIssued]=useState<Approval>();
 const [deployment,setDeployment]=useState<Deployment>();
 const card=useApi<Approval>(issued?"/api/approvals/"+enc(issued.id):null);
 const heading=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{if(issued)heading.current?.focus();},[issued]);
 const push=useApi<PushPreview>(targets.data?.canApprove?"/api/projects/"+enc(projectId)+"/repos/"+enc(root)+"/push":null);
 const enabled=targets.data?.targets.filter(t=>t.enabled&&!t.archived&&!t.deleting)??[];
 // 저장소를 정한 대상은 그 저장소 커밋만 받는다(ORB-475 R6) - 이 merge 의 저장소가 아닌 대상은 고를 수 없다
 const available=enabled.filter(t=>t.repoRoot===undefined||t.repoRoot===root);
 const target=available.find(t=>t.id===selected);
 const remote=push.error===null&&!push.refreshing&&push.data?.state==="up-to-date"&&push.data.sha===commit
  &&push.data.localBranch===targetRef&&push.data.branch===targetRef?push.data.remote:null;
 const reason=targets.data?.canApprove!==true?"이 배포 카드를 받을 권한이 없어요."
  :estop===true?"모두 멈춤 중이에요. 풀린 뒤 다시 눌러 주세요."
    :(push.loading||push.refreshing)?"원격에 올라간 커밋을 확인하고 있어요."
    :remote===null?(pushed?"원격에 있는 커밋을 다시 확인해 주세요.":"이 커밋을 원격으로 push한 뒤 배포 카드를 받을 수 있어요."):null;
 // 목록을 실제로 읽기 전 · 읽기에 실패한 동안은 카드 받기를 켜지 않는다. 까닭은 셋으로 가른다: 읽는 중(늦으면 그 말) · 읽기 실패 · 대상 없음
 const failed=readable instanceof Error||(!!targets.error&&!targets.reloading);
 const targetReason=failed?TARGETS_FAILED_WHY
  :readable===undefined||targets.data===undefined?(targets.slow?TARGETS_SLOW:"배포 대상을 읽고 있어요.")
  :targets.refreshing?(targets.slow?TARGETS_REREAD_SLOW:TARGETS_REREAD):null;
 const noTarget=targets.data!==undefined&&available.length===0;
 // 합친 커밋으로 받다가 409 면(그 사이 branch 가 움직임) 이 자리의 발급은 모두 끈다 - 같은 요청을 되풀이하지 않고 배포 칸으로 보낸다
 const issueReason=targetReason??(targets.data?.canApprove===true&&noTarget?(enabled.length>0?TARGETS_OTHER_REPO_WHY:TARGETS_NONE_WHY):null)??(changed?FOLLOW_COMMIT_MOVED_TEXT:null)??reason;
 const refresh=()=>{card.reload();bumpChange();};
 const accept=(a:Approval)=>{setIssued(a);bumpChange();};
 const branch=branchName(targetRef);
 // 볼 수 없는 사람, 또는 목록을 읽었는데 대상도 권한도 없는 사람에게만 자리가 없다(할 일이 없다)
 if(!issued&&(readable===false||(targetReason===null&&noTarget&&targets.data?.canApprove!==true)))return null;
 const matches=card.data?.id===issued?.id&&card.data?.kind==="deploy"&&card.data.projectId===projectId&&card.data.payload?.commit===commit;
 return <section aria-label="이어서 배포" className="surface min-w-0 space-y-3 rounded-[10px] p-4">
  <h3 ref={heading} tabIndex={-1} className="text-sm font-semibold">{issued?"이어서 배포할 대상":"이어서 배포할까요?"}</h3>
  {issued ? <>
   {card.error?<ErrorState error={card.error} onRetry={card.reload}/>:!card.data?<p role="status" className="text-xs">배포 카드를 읽고 있어요.</p>
    :!matches?<Notice tone="warn">합친 커밋의 배포 카드를 확인하지 못했어요. 승인 카드에서 확인해 주세요.</Notice>:<>
      <details open>
        <summary className="min-h-6 cursor-pointer text-sm">{card.data.title}</summary>
        <div className="mt-2"><CardBody a={card.data}/></div>
      </details>
      <ApprovalDecision key={card.data.id} card={card.data} targetName={target?.name} estop={estop}
        refresh={refresh} onDeployment={setDeployment}/>
      {(deployment||card.data.status==="applied")&&<DeployApproval a={card.data} initial={deployment} allowRequest={false}/>}
    </>}
  </> : target&&remote&&reason===null ? <RequestCard projectId={projectId} targets={[target]} defaultId={target.id} root={root}
    canConfigure={targets.data?.canConfigure===true} here={false} reload={targets.reload} pendingTargets={new Set()}
    readingTargets={targetReason!==null} targetReadError={failed}
    selectedTargetId={target.id} actionVariant="outline" follow={{branch,remote,commit,accept}}/>
   : <>
    <p className="text-xs text-muted-foreground">merge와 배포를 따로 정해요.</p>
    {available.length===0&&<div><Button type="button" variant="outline" disabled aria-describedby={whyId} data-testid="follow-placeholder">배포 카드 받기</Button><Why id={whyId} why={issueReason}/></div>}
    {available.map(t=>Object.values(t.parameters).every(rule=>rule.kind==="fixed")
     ? <FixedFollowCard key={JSON.stringify([t.id,root,branch,commit])} target={t} targets={enabled} projectId={projectId} root={root} branch={branch} remote={remote} commit={commit}
       disabledReason={issueReason} canConfigure={targets.data?.canConfigure===true} onCommitChanged={()=>setChanged(true)} accept={a=>{setSelected(t.id);accept(a);}}/>
     : <div key={t.id}><Button type="button" variant="outline" disabled={issueReason!==null} onClick={()=>setSelected(t.id)}>{t.name} 배포 카드 받기</Button><Why why={issueReason}/></div>)}
    {targetReason===null&&noTarget&&targets.data?.canApprove&&<Button type="button" variant="link" size="sm" onClick={()=>openDeployForm()}>배포 칸으로</Button>}
    {changed&&<Button type="button" variant="outline" size="sm" data-testid="commit-changed-next" onClick={()=>openDeployForm()}>배포 칸으로</Button>}
    {reason&&!changed&&!targetReason&&!noTarget&&targets.data?.canApprove&&<Button type="button" variant="link" size="sm" onClick={push.reload}>원격 다시 읽기</Button>}
   </>}
  {!issued&&failed&&<Button type="button" variant="link" size="sm" onClick={readable instanceof Error?()=>bumpChange():targets.reload}>배포 대상 다시 읽기</Button>}
 </section>;
}
