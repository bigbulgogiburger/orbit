import { type Ctx, route } from "../router.ts";
import { one, tx } from "../../core/db.ts";
import { trackBackground } from "../../core/drain.ts";
import { audit } from "../../core/audit.ts";
import { OrbitError, intIn, text } from "../../core/errors.ts";
import { getPerson } from "../../org/projects.ts";
import { canApprove } from "../../org/projects.ts";
import { assertNameFree, assertOrder, orderFields, assertTunnelSource, getTarget, targets, saveTarget, parseSpec, owner, only, deployments, deployment, fail, openCards, settingsLocked, targetUsed, transportIdentityChanged, defaultTarget, setDefaultTarget, dropDefault, lastVerify } from "../../deploy/store.ts";
import { assertPublicParameters, clearSecret, createTarget, holdVaultCheck, keepRetiredTokenSlots, restoreMaskedParameters, retainedRuleTokenMatcher, serialTarget, serialTargets, setSecret, shownTarget, targetSecretSnapshot, targetSecretSnapshots } from "../../deploy/credentials.ts";
import { approve, gitSnapshot, orderView } from "../../deploy/card.ts";
import { execute, requestCard, verifyTarget, reconcile, releaseUnknown, deleteTarget } from "../../deploy/operations.ts";
import { deploymentTransport } from "../../deploy/transport.ts";
function read(c: Ctx, projectId: string): void {
  if (getPerson(c.app,c.person.id).role!=="owner" && !one(c.app.db,"SELECT 1 FROM project_members WHERE project_id=? AND person_id=?",projectId,c.person.id)) throw new OrbitError("FORBIDDEN","이 프로젝트의 구성원이 아니에요");
}
route("GET","/api/deploy/targets",async c=>{
  const projectId=c.query.get("projectId")??undefined;
  if(!projectId&&c.person.role!=="owner")throw new OrbitError("FORBIDDEN","프로젝트를 지정해 주세요");
  if(projectId)read(c,projectId);
  const ids=targets(c.app,projectId).map(t=>t.id);
  const exists=(id:string)=>!!one(c.app.db,"SELECT 1 FROM deploy_targets WHERE id=?",id);
  // 요청한 쪽이 끊겼으면(F5) 금고를 새로 읽지 않는다. 이미 시작한 금고 읽기는 끝나게 두고, 잘린 목록은 돌려주지 않는다.
  // 같은 대상 줄에서 기다리다 차례가 온 끊긴 요청도 여기서 멈춘다.
  const gone=()=>{if(c.clientGone?.())throw new OrbitError("UNAVAILABLE","요청이 끊겨 배포 대상 읽기를 멈췄어요");};
  // 모든 대상의 금고 칸을 금고 호출 한 번에 읽는다(#435). 그동안 대상 줄을 모두 잡아 두고 대상 줄은 금고를 읽은 뒤에 읽는다 -
  // 토큰 바꾸기가 그 사이에 끼어 옛 토큰이 가려지지 않은 채 나가지 않게.
  const result=await serialTargets(ids,async()=>{
    const live=ids.filter(exists);
    const secrets=await targetSecretSnapshots(c.app,live,gone);
    return live.filter(exists).map(id=>{
      const t=getTarget(c.app,id),s=secrets.get(id)!;
      return {...shownTarget(t,s),settingsLocked:settingsLocked(c.app,id),openCards:openCards(c.app,t.id),used:targetUsed(c.app,id),transportIdentityChanged:transportIdentityChanged(c.app,t),lastVerify:lastVerify(c.app,t.id),secrets:s.presence,credentialRefs:{token:"deploy/"+id+"/token",username:"deploy/"+id+"/username"}};
    });
  });
  return {targets:result,defaultTargetId:projectId?defaultTarget(c.app,projectId):null,canApprove:projectId?canApprove(c.app,c.person.id,projectId):false,canConfigure:c.person.role==="owner"};
});
route("POST","/api/deploy/targets",c=>createTarget(c.app,c.body,c.person.id));
route("PATCH","/api/deploy/targets/:id",c=>{
  owner(c.app,c.person.id);
  const id=c.params.id!;const version=intIn(c.body.version,"version",1,Number.MAX_SAFE_INTEGER);
  return serialTarget(id,async()=>{
    getTarget(c.app,id);
    const secrets=await targetSecretSnapshot(c.app,id);
    return tx(c.app.db,()=>{
      owner(c.app,c.person.id);
      const t=getTarget(c.app,id);
      if(t.version!==version)fail("SETTINGS_CHANGED");
      if(t.deleting)fail("TARGET_DELETING"); // 지우는 중인 대상은 다시 지우기만
      if(c.body.enabled===false){
        only(c.body,["version","enabled"]);
        if(settingsLocked(c.app,t.id))fail("TARGET_SETTINGS_LOCKED: 진행 중이거나 결과를 모르는 배포가 있어요. 사용자 이름·토큰만 바꿀 수 있어요."); // GUARD:deploy-r2-disable-lock
        t.enabled=false;
      }
      else if(typeof c.body.archived==="boolean"){
        // 끄기·다시 켜기(ORB-222) - 지우지 않는다. 끄면 확인·카드 발급을 받지 않고, 다시 켜도 대상 확인을 새로 해야 쓸 수 있다.
        only(c.body,["version","archived"]);
        if (settingsLocked(c.app,t.id)) fail("TARGET_SETTINGS_LOCKED: 진행 중이거나 결과를 모르는 배포가 있어요. 끝나거나 결과 모름을 확인한 뒤 꺼 주세요.");
        if(c.body.archived){t.archived=true;dropDefault(c.app,t,c.actor,"archived");}else delete t.archived;
        t.enabled=false;
      }
      else if(Object.keys(c.body).every(k=>["version","repoRoot","after"].includes(k))&&("repoRoot" in c.body||"after" in c.body)){
        // 순서 칸만 바꾸기(#475) - Jenkins 확인(configHash)·사용 여부·연결 정체는 그대로 둔다. null · "" 은 칸 지우기.
        const order=orderFields(c.body);
        for(const k of ["repoRoot","after"] as const)if(k in c.body){if(order[k]===undefined)delete t[k];else t[k]=order[k];}
        assertOrder(c.app,t,getTarget(c.app,id));
      }
      else {
        const {id:_id,version:_v,credentialRevision:_cr,configHash:_hash,configParts:_parts,configUnread:_unread,enabled:_on,transportIdentity:_pin,archived:_off,deleting:_del,retiredTokenSlots:_slots,...spec}=t;
        const {version:_version,...input}=c.body;
        if(input.projectId!==undefined&&input.projectId!==t.projectId)throw new OrbitError("BAD_INPUT","대상의 프로젝트는 바꿀 수 없어요");
        if(typeof input.name==="string"&&input.name.trim()!==t.name.trim())assertNameFree(c.app,t.projectId,input.name,t.id);
        const next=parseSpec({...spec,...input});
        const retained = retainedRuleTokenMatcher(t);
        const matches = (value: string) => secrets.matches(value) || retained(value);
        const supplied = input.parameters === undefined ? next.parameters : restoreMaskedParameters(next.parameters, t, matches);
        if (JSON.stringify(next.parameters) !== JSON.stringify(t.parameters)) {
          if (!secrets.known) holdVaultCheck();
          assertPublicParameters(supplied, matches);
          keepRetiredTokenSlots(t, next.parameters);
        }
        assertOrder(c.app,next,t);
        Object.assign(t,next);if(next.repoRoot===undefined)delete t.repoRoot;if(next.after===undefined)delete t.after; // 비운 순서 칸은 칸째 지운다(#475)
        t.configHash=null;delete t.configParts;delete t.configUnread;t.enabled=false;
        if(!settingsLocked(c.app,t.id))assertTunnelSource(c.app,t); // 잠긴 대상은 saveTarget 이 설정 변경을 거절한다
        if(!settingsLocked(c.app,t.id))delete t.transportIdentity;
      }
      t.version++;saveTarget(c.app,t);
      audit(c.app,c.actor,"deploy.target.update",t.id,{version:t.version,fields:Object.keys(c.body).filter(k=>k!=="version")}); // 필드 이름만 - 값은 넣지 않는다(D-003)
      return shownTarget(t,secrets);
    });
  });
});
route("PUT","/api/deploy/default",c=>{
  only(c.body,["projectId","targetId"]);
  const targetId=c.body.targetId===null?null:text(c.body.targetId,"배포 대상",{max:100});
  return setDefaultTarget(c.app,text(c.body.projectId,"프로젝트",{max:100}),targetId,c.person.id);
});
route("DELETE","/api/deploy/targets/:id",c=>deleteTarget(c.app,c.params.id!,intIn(Number(c.query.get("version")),"version",1,Number.MAX_SAFE_INTEGER),c.person.id));
route("POST","/api/deploy/targets/:id/verify",c=>{
  only(c.body,["version","preview","expectedConfigHash"]);
  const {preview,expectedConfigHash}=c.body;
  if (preview !== undefined && (preview !== true || expectedConfigHash !== undefined) ||
      expectedConfigHash !== undefined && (typeof expectedConfigHash !== "string" || !/^sha256:[a-f0-9]{64}$/.test(expectedConfigHash))) {
    throw new OrbitError("BAD_INPUT","연결 시험을 다시 해 주세요.");
  }
  return verifyTarget(c.app,c.params.id!,intIn(c.body.version,"version",1,Number.MAX_SAFE_INTEGER),c.person.id,deploymentTransport,{preview,expectedConfigHash});
});
route("PUT","/api/deploy/targets/:id/secret",async c=>{
  only(c.body,["field","value","version"]);
  const version=c.body.version===undefined ? undefined : intIn(c.body.version,"version",1,Number.MAX_SAFE_INTEGER);
  const next=await setSecret(c.app,c.params.id!,c.body.field,c.body.value,c.person.id,version);
  return version===undefined ? {ok:true} : {ok:true,version:next};
});
route("DELETE","/api/deploy/targets/:id/secret",async c=>{await clearSecret(c.app,c.params.id!,c.query.get("field"),c.person.id);return {ok:true};});
route("POST","/api/deploy/targets/:id/cards",c=>requestCard(c.app,c.params.id!,c.body,c.person.id,deploymentTransport));
// 카드 받기 양식이 사람에게 보여 줄 commit(#434) - 발급 때 고정할 바로 그 값(로컬 branch, 원격 추적 branch 에 들어 있음까지). 쓰기 없음, 발급과 같은 권한.
route("GET","/api/deploy/targets/:id/head",async c=>{
  const t=getTarget(c.app,c.params.id!);approve(c.app,c.person.id,t.projectId);
  const root=text(c.query.get("root"),"저장소",{max:100});
  const snap=await gitSnapshot(c.app,{projectId:t.projectId,root,branch:c.query.get("branch")??"",remote:c.query.get("remote")??"origin"});
  const order=await orderView(c.app,t,root,snap.commit);
  return t.after!==undefined||order.hold!==null?{...snap,order}:snap;
});
route("GET","/api/deploy/deployments",c=>{
  const projectId=c.query.get("projectId")??undefined;if(projectId)read(c,projectId);else if(c.person.role!=="owner")throw new OrbitError("FORBIDDEN","프로젝트 필요");
  return {deployments:deployments(c.app,projectId)};
});
route("GET","/api/deploy/deployments/:id",c=>{const d=deployment(c.app,c.params.id!);read(c,d.projectId);return d;});
route("POST","/api/deploy/cards/:id/apply",async c=>{
  only(c.body,["version","seenViewHash"]);
  if(!c.assertSessionLive)throw new OrbitError("FORBIDDEN","현재 웹 세션 확인 필요");
  const seen={version:intIn(c.body.version,"version",1,Number.MAX_SAFE_INTEGER),seenViewHash:text(c.body.seenViewHash,"본 화면 hash",{max:100})};
  let started!:(d:unknown)=>void,failed!:(e:unknown)=>void;
  const response=new Promise((resolve,reject)=>{started=resolve;failed=reject;});
  const live=()=>c.assertSessionLive!(); // GUARD:deploy-session
  const done=execute(c.app,c.params.id!,c.person.id,seen,live,deploymentTransport,d=>started(d));
  void done.then(started,failed);
  trackBackground(c.app,"deploy",done);
  return response;
});
route("POST","/api/deploy/deployments/:id/reconcile",c=>{
  const d=deployment(c.app,c.params.id!);approve(c.app,c.person.id,d.projectId);
  return reconcile(c.app,d.id,c.person.id,deploymentTransport);
});
route("POST","/api/deploy/deployments/:id/release-lock",c=>{
  only(c.body,["acknowledgeUnknown","seenUpdatedAt"]);
  if(c.body.acknowledgeUnknown!==true)throw new OrbitError("BAD_INPUT","결과 모름을 명시적으로 확인해 주세요"); // GUARD:deploy-r2-release-ack
  if(!c.assertSessionLive)throw new OrbitError("FORBIDDEN","현재 웹 세션 확인 필요");
  return releaseUnknown(c.app,c.params.id!,c.person.id,text(c.body.seenUpdatedAt,"본 배포 시각",{max:50}),()=>c.assertSessionLive!());
});
