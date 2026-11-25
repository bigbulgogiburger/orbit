# 로컬 웹 · API · 화면

> 참조 시점: `src/web/`(서버·인증·라우터·`api/*.ts`)를 고치거나, 새 API·권한 검사를 더할 때(화면 소스 `ui/` 는 `ui/.claude/docs/reference/ui.md`)
> 갱신 트리거: 서버 보안 검사·세션·CSRF 규칙이 바뀔 때, 권한 함수(`mustApprove`·`mustManage`·`mustOwner`)의 기준이 바뀔 때, API 파일·화면 페이지가 늘 때, 화면 빌드 도장 방식이 바뀔 때

## 개요
- 스캔 경로: `src/web/*.ts`, `src/web/api/*.ts`(12개, 라우트 149개), `src/org/projects.ts`(`canApprove`·`canManageProject`), `ui/src/{app,main}.tsx`·`lib/api.ts`·`pages/*.tsx`(21개)·`components/*.tsx`, `ui/package.json`, `test/web/`(28개)
- `orbit up` 데몬이 127.0.0.1 에만 웹을 띄운다. 정적 화면(`web/`)은 데이터가 없어 세션 없이, 데이터는 전부 `/api` 로 세션을 거친다
- 로그인: 터미널에만 나오는 한 번 쓰는 링크(`mintLoginToken` ttl 600초, DB 에는 해시만) → 메모리 세션(`Sessions`)

## 아키텍처
```mermaid
graph LR
  browser[브라우저 ui/ → web/] -->|Host·세션·CSRF·Origin| server[server.ts startWeb]
  server --> router[router.ts route/match]
  router --> api[api/*.ts 12개]
  api --> perm{mustApprove · mustManage · mustOwner}
  perm --> mods[org·approvals·skills·observe·tracker…]
  api --> off[offload.ts 일꾼 스레드<br/>무거운 git 읽기]
  server --> sse[/api/events SSE<br/>core/bus.ts]
```

## 핵심 패턴

### 서버가 막는 것 (`src/web/server.ts`)
| 응답 | 조건 |
|------|------|
| 403(연결) | 루프백이 아닌 실제 소켓 주소 |
| 421 | Host 가 `127.0.0.1:<port>`·`localhost:<port>`·`[::1]:<port>` 가 아님(DNS rebinding) |
| 401 | 세션 없는 API - "터미널에서 orbit open" |
| 403 | 변경 요청의 `x-orbit-csrf` 불일치(`sameSecret`)·다른 Origin·`Sec-Fetch-Site` 가 same-origin/none 아님 |
| 415 | 변경 요청 본문이 `application/json` 아님 |
- 헤더: CSP `default-src 'self'`·`frame-ancestors 'none'`·Trusted Types `'none'`(innerHTML·document.write 차단, `unsafe-eval` 없음)·COOP/CORP same-origin. 외부 글꼴·자원 금지

### 권한 - 무엇에 어떤 검사를 쓰나 (`src/web/api/core.ts:35-51`)
| 하는 일 | 검사 | 통과하는 사람 |
|---------|------|--------------|
| 프로젝트에 묶인 결정·검사(저장소 코드 실행)·스킬 결정 | `mustApprove` → `canApprove` | 전체 owner, 프로젝트 owner·approver |
| 프로젝트 설정·저장소 승인·에이전트·자동 실행 켜기 | `mustManage` → `canManageProject` | 전체 owner, 프로젝트 owner. **projectId 없으면 전체 owner 만** |
| 이 PC 전체 설정(두뇌·실행 장소·창구·트래커 비밀·관측 원천) | `mustOwner` | 전체 owner |
```ts
// src/web/api/core.ts - 프로젝트에 묶이지 않은 것은 전체 owner 만(다른 프로젝트 승인자가 넘어오지 못하게)
const ok = projectId === null ? person.role === "owner" : canManageProject(app, person.id, projectId);
```
- 각 `api/*.ts` 가 같은 이름의 지역 함수를 둔다(budget·delegate·exec·heartbeat·memory·sism, 스킬은 `mustDecide` - global 이면 전체 owner, project 면 `canApprove`). 새 파일도 같은 기준을 따르고 `test/web/authz.test.ts` 에 줄을 더한다
- 답한 사람은 **세션의 사람**(`c.person`) - 요청 본문의 이름을 믿지 않는다. 메신저 같은 신원 미확인 경로는 "보류"만(`receiveApproval`)

### API 파일 (라우트 수)
`core.ts` 48(조직·프로젝트·두뇌·승인·저장소·git 카드) · `sism.ts` 20 · `tracker.ts` 19 · `observe.ts` 15 · `skills.ts` 10(+만들기 동작 8개 루프) · `heartbeat.ts` 7 · `budget.ts` 6 · `exec.ts` 5 · `memory.ts` 5 · `delegate.ts` 4 · `gateway.ts` 4 · `merge.ts` 6
- 등록: 모듈이 `route(method, pattern, handler)` 를 import 시점에 부르고 `src/web/routes.ts` 에 import 한 줄. 고정 길(`/api/skills/drafts`)은 `:id` 보다 먼저 등록
- `GET /api/runs`의 `hide=observe-read`는 모든 모니터링 정기 읽기를, `hide=observe-read-succeeded`는 성공한 정기 읽기만 제외한다. 숨김·상태 조건을 `limit` 전에 적용한다. 홈 목록은 후자를 사용해 실패·보류·진행 중 읽기와 probe·진단을 남긴다.
- `GET /api/projects/:id`의 `runs`(최근 30건)는 성공한 모니터링 정기 읽기를 뺀다(홈과 같은 규칙). 실패·보류·도는 중인 읽기와 사람이 누른 시험·진단은 남는다. 뺀 것이 하나라도 있으면 `runsHidObserveReads: true` 를 같이 주고, 화면은 그때만 뺐다는 것과 전부 보는 법(실행 기록에서 「모니터링 정기 읽기 숨기기」 끄기)을 말한다.
- `GET /api/agents`는 기존 agents와 함께 `runStates[id] = {running, latestStatus}`를 준다. 반환할 에이전트별로 최신 1건과 진행 중 여부를 인덱스로 찾으며 전체 runs를 스캔·정렬하지 않는다(`runs_agent_latest`, 부분 인덱스 `runs_agent_running`). 최근 목록 상한은 적용하지 않는다. 같은 시작 시각은 삽입 순서로 가른다. 실행이 없으면 false/null이다. 프로젝트 범위의 에이전트만 조회하며 읽기 권한은 기존 agents·runs와 같은 로그인 범위다.

### 무거운 읽기는 일꾼 스레드로 (`offload.ts`)
- `cardStateOff`·`readContextOff`·`assessOff`·`mergeGateOff`·`issueGitCardOff` - 읽기를 일꾼에 맡긴다. 같은 일꾼의 작업은 순서대로 처리하고 실제 값을 await한 뒤 답한다. 일꾼이 거듭 죽으면 `offloadEnabled()`가 꺼지고 `inline`으로 가며, 이 대체 경로도 비동기 Git을 쓴다(ORB-79). 중단한 일을 대체 계산으로 다시 실행하지 않는다. 데몬 종료로 일꾼의 Git 을 끊으면 Windows 는 트리 전체 종료를 증명하지 못해 `WORKER_STOP_UNCONFIRMED`(모름)로 끝난다 - 읽기마다 작업 개체를 두지 않기 때문이다(ORB-176). 일꾼은 줄 둘로 나눈다(#433): 판정(`mergeGateOff`)과 저장소 화면의 `/card` 는 `read` 줄(일꾼 2), attention 의 저장소마다 카드 · 실행의 맥락 · 카드 발급 증거는 `shared` 줄 - 공용 일이 일꾼을 다 채워도 판정이 그 뒤에 줄 서지 않는다. 판정 값은 기억하지 않는다(쓰기 직전 `mergeNow` 는 일꾼을 쓰지 않고 다시 판정).
- 카드 발급 · 검사 기록 · 리뷰 알림(`card` · `receipt` · `review`)은 그 저장소를 보이는 프로젝트가 하나로 확인될 때만 `projectId` 를 단다(`gitcards.ts` `noticeProjectOf`: 첫 커밋 또는 같은 폴더로 찾은 프로젝트가 하나). 붙지 않은 저장소 · 같은 폴더를 두 프로젝트가 보임 · 문맥을 못 읽은 리뷰는 번호 없이(화면은 모두 다시 읽는다, #433).
- Git 카드 접수는 최종 재조회 뒤 본 화면·권한을 다시 확인한다. 발급·적용·위임 시작도 비동기 준비 뒤 서버의 결정 권한을 재확인한다. 게이트가 마지막 화면용 Git을 기다리는 동안 정책·리뷰·결정 기록이 바뀌면 `HOLD`와 `EVIDENCE_CHANGED`로 다시 읽기를 요구한다. API 입력·응답의 기본 모양은 같다.
- "지금 할 일"은 `attention.ts`(`decide·apply·gap·blocked·alert`) - 읽지 않은 긴급 알림도 **지금 상태**로 판정한다: 풀린 모두 멈춤·풀린 예산 사건의 알림은 '막힘'에 세지 않고, 본문이 빈 알림의 이유는 kind 원값이 아니라 쉬운 말(ORB-324), git 카드 웹 답은 `gitcards.ts`(`answerGitCard`·`applyGitCard`, 같은 상태기계 `runner/decisions.ts`)
- 바깥 변경 head 는 `externalGate`(웹·CLI 공용) - 사람이 그 커밋을 믿을 때만 검사

### 화면 (`ui/` → `web/`)
- 화면 쪽(React·해시 길·SSE 다시 읽기·CSRF 머리·빌드 도장)은 [ui/CLAUDE.md](../../../ui/CLAUDE.md) · [ui.md](../../../ui/.claude/docs/reference/ui.md) 로 옮겼다

## 의존성 & 관계
- 서버 → `core/bus.ts`(events 표, Last-Event-ID) · `core/drain.ts`(내려갈 때 요청 정리) · `org/`(사람·권한)
- 서버가 내주는 정적 화면은 `web/`(빌드 결과) - 화면 소스·재빌드 규칙은 `ui/` 쪽 문서

## 변경 시 주의사항
- NEVER 변경 API 를 "viewer 아님" 만으로 통과시키지 않는다 - 위 권한 표대로(`test/web/authz.test.ts`)
- NEVER 웹·API 가 세션 밖의 길로 승인·거절을 받게 하지 않는다 - 변경 요청은 CSRF·Origin·Host 를 거친다
- NEVER 요청 본문의 사람 이름·id 를 답한 사람으로 쓰지 않는다
- NEVER 승인 카드·머지 게이트의 효력을 접수된 답·사람 검토 기록·AI "지적 없음"으로 만들지 않는다 - **적용된** 카드 답만
- NEVER CSP·Trusted Types·COOP/CORP 머리를 느슨하게 하지 않는다(화면 쪽 금지는 `ui/CLAUDE.md`)
- NEVER API 핸들러 안에서 무거운 동기 git·폴더 훑기를 하지 않는다 - `*Off` 일꾼 또는 비동기 길
- 자주 하는 실수: 새 API 파일에 권한 검사 대신 로그인 여부만 봄

## 배포 API·화면 (ORB-168)
- [deploy.md](deploy.md) 로 옮겼다 - 대상·금고·카드·조정·잠금 해제·운반 정체·시험


## ORB-199 원격 push API
- `GET /api/projects/:id/repos/:root/push` 미리 보기 `{ok,state:"ready"|"up-to-date"|"refused",code,reason,remote,url(자격 정보 지움),branch,localBranch,sha,remoteOid,viewHash}` - 원격을 읽으므로(ls-remote) 병합 버튼과 같은 `mustBeHuman`(viewer 아님 + `canApprove`)
- `POST` 같은 길 `{viewHash}` 만 읽는다(원격·브랜치·force 등 다른 칸은 무시). CSRF·Origin·Host 는 서버 공통. 거절은 409(`REMOTE_AHEAD`·`BRANCH_MOVED`·`VIEW_CHANGED`·`PUSH_IN_PROGRESS`·보류 코드)·503(원격 못 읽음·인증 실패). ESTOP 은 사람 병합처럼 막지 않는다. `merge.ts` 라우트 6개

## ORB-195 두뇌 API
- GET /api/brains 는 brains 각 행에 auth {mode, env?}, keyPresent(true/false/null), builtin:false 를 더한다. unsupported:true 는 지원 종료 종류다. readOnly·reviewProfiles 는 유지한다. 금고 방식 외 keyPresent 는 null 이다.
- GET /api/brains/kinds 는 kinds[{kind,label,authModes,keyEnv,models}] 와 vault:{ok,reason} 을 준다. orbit 의 keyEnv 는 {anthropic,openai}, 나머지는 고정 이름 또는 null. 개발 모드만 fake 가 있다. 모델 목록은 제안이고 다른 유효 이름도 받는다.
- POST /api/brains 의 선택 칸 `createOnly`(불리언만, 다른 값 400 - ORB-196 R2): true 면 같은 이름(저장된 것·기본 제공)이 없을 때만 만든다. 있으면 409 CONFLICT "이미 같은 이름의 두뇌가 있어요" - 키 정리 전에 멈추고 tx 안에서 존재 확인 + `INSERT … ON CONFLICT DO NOTHING` 이라 기존 행·키 ref·감사가 그대로다. 첫 세팅 "이걸로 연결"은 늘 createOnly. 없거나 false 면 아래 #195 계약 그대로.
- POST /api/brains는 생성·같은 이름 수정. DELETE /api/brains/:name은 살아 있는 에이전트 참조를 확인하고 키까지 정리한다. 키 목적지의 일곱 칸(kind·auth.mode·keyEnvOf의 고정 이름·cli·location·options.api·options.baseUrl)이 바뀌면 캡처한 ref를 선행 삭제하고 같은 프로필 UPDATE에서 key_ref를 NULL로 만든다. 경쟁 중 추가로 분리된 ref도 그 이름만 사후 정리한다. orbit의 생략 api는 anthropic, 다른 종류의 api·baseUrl은 null로 비교한다.
- PUT /api/brains/:name/key 의 본문은 {value}; DELETE 같은 길은 키 지우기. 응답은 {present:true|false} 뿐이다. 프로필·키의 모든 변경은 전체 owner. 기존 CSRF·Origin·Host 검사 그대로다. 본문을 감사·오류·로그에 쓰지 않는다.
- POST /api/brains/:name/probe 는 기존 결과에 login:{status:logged-in|logged-out|unknown,authMethod} 또는 keyPresent 를 더한다. 로그아웃·키 없음은 fail, 확인 불가는 warn. 개인 정보·원문·키 값은 없다.
- CLI: brain add|edit <이름> --kind ... --auth ... [--model ...] [--env 이름,이름], brain rm <이름>, brain key set|clear <이름>. 키 값은 인자로 받지 않고 기존 트래커 숨김 입력·표준 입력 한 줄을 재사용한다.

## ORB-196 첫 세팅
- GET /api/brains/detect(전체 owner) → `{brains:[{kind:"claude-code"|"codex", found, login:{status,authMethod}|null}]}`. 만들기 전에 PATH 의 CLI 와 로그인 상태만 읽는다(`src/brains/detect.ts`). 저장·감사 없음, 모델 호출 없음, 자식 환경은 `childEnv` 뿐(구독 토큰·모델 키 없음), 진행 중 호출은 하나로 합친다. 응답에 경로·버전 원문·계정 정보 없음.
- 첫 세팅의 나머지 단계는 새 API 없이 기존 두뇌·예산·저장소·에이전트 API 를 그대로 부른다. `attention.ts` 는 `admission:BUDGET_UNSET` 보류 run 을 이유와 함께 `#/budget` 으로 보낸다.

## ORB-197 되묻기 대화 API (`src/web/api/clarify.ts`)
- 모든 길은 대화의 프로젝트를 관리하는 사람(`canManageProject`, 프로젝트 없는 대화는 전체 owner) - viewer·approver·다른 프로젝트 owner 는 403. 변경은 기존 CSRF·Origin·Host 검사.
- `POST /api/clarify` {purpose:"agent", projectId?, brain?, text} → {session, result}. `GET /api/clarify?purpose=agent&projectId=` 목록(최근 50), `GET /api/clarify/:id`.
- `POST /api/clarify/:id/turn` {text} · `POST …/draft`([지금 초안 만들기]) · `POST …/close` → {session, result}. result: asked·drafted·fallback-ask·fallback-draft·held·failed - 두뇌 출력으로는 500 이 나지 않는다. 겹치는 턴·닫힌 대화는 409 CONFLICT, 되묻기 두뇌가 claude-code·codex(ORB-219 - 읽기 전용·빈 임시 폴더, 개발 모드 fake)가 아니면 409 HOLD.
- `PUT /api/clarify/:id/saved` {agentId} - 저장 연결만 적는다(에이전트는 화면이 기존 `POST /api/agents` 로 만든다). 그 에이전트가 있고(없으면 404) 요청자가 그 에이전트 프로젝트도 관리하고 대화와 같은 프로젝트일 때만(다르면 400). 두 번째는 409.
- 응답의 session 에는 `chargedRun` 이 없다. 요청 본문의 asked·charged_run·counts_run 같은 값은 읽지 않는다. 대화 run 은 kind `manual` + `refs.clarify`.

## ORB-198 일감 대화·맡기기 (`src/web/api/clarify.ts`)
- 목적 `work` 의 대화를 바꾸는 길(시작·턴·초안·닫기·맡기기)은 그 프로젝트의 결정 권한(`canApprove` - 전체 owner·프로젝트 owner·approver, 일감 만들기·맡기기와 같은 권한). viewer·구성원 아닌 approver 는 403. 읽기(`GET /api/clarify/:id`, 목록)는 로그인한 사람 누구나.
- `POST /api/clarify` {purpose:"work", agentId, text, brain?} → {session, result}. 프로젝트는 에이전트의 것. 에이전트마다 열린 대화 하나(두 번째 시작은 409, 닫은 뒤 새로). 대화할 두뇌가 없으면 409 HOLD.
- `GET /api/clarify?purpose=work&agentId=`(또는 `&workItemId=` - 일감 상세의 "이 일감을 만든 대화") → {sessions, canChat}. 선택 조건 `refinement=0`은 일반 대화, `refinement=1`은 기존 이슈 정리 대화다. 종류 조건은 최근 50개 상한 전에 적용하며, 생략하면 두 종류를 함께 준다. canChat 은 표시용이고 서버가 매번 다시 검사한다.
- result 에 `answered`(묻는 말에 바로 답 - 질문 수 그대로)가 더해진다. 두뇌 턴 40번이면 턴·초안은 409 HOLD "새 대화를 시작하세요".
- `POST /api/clarify/:id/commit` {title, body?, kind?, priority?} - `mustApprove`, CSRF. 그 밖의 칸(assigneeAgentId·autoStart·projectId·brain…)은 400. `drafted` 가 아니면·두 번째면 409. 기존 `createWork`(담당 = 대화의 에이전트, 출처 local, 만든 이 = 누른 사람) → 대화 saved + work_item_id → 기존 `beginDelegate`(같은 `beforeStart` 권한 재확인). 응답 {session, workItemId, delegate:{runId, status, hold, error?}, note}. 맡기기가 보류·거절이면 일감은 남고 hold 에 이유. 결과 화면은 새 API 없이 기존 `GET /api/work/:id/runs`.
- `PUT /api/clarify/:id/saved` 는 에이전트 대화 전용 - 일감 대화는 400(맡기기 우회 금지).

## ORB-200 권한 넓히기 승인 요청 (`brain-permission`)
- 새 API 없음 - 위임 run 이 끝날 때 서버가 자동으로 낸다(사람 버튼 없음). 기존 `GET /api/approvals?kind=brain-permission`·`POST /api/approvals/:id/answer`·`…/apply` 를 쓴다.
- 요청의 `projectId` 는 `null`, `answerBy: "manage"` → **답은 전체 owner 만**(프로젝트 owner·approver 403). 적용 길(`mustApprove(null)`)은 전체 approver 도 통과시키므로 종류의 `apply` 가 적용하는 사람도 전체 owner 인지 본다(아니면 403, 답은 접수 상태로 남음). 메신저는 보류만.
- payload: `brain`·`brainKind`·`location`·`from`·`to`·`profileFingerprint`·`agentIds`·`evidenceRunId`·`projectId`(근거 run 의 프로젝트)·`denials`. 적용 직전에 모두 다시 본다(`staleReason`).
- (ORB-207) `GET /api/work/:id/runs` 의 run 마다 표시용 두 값 - `writeDenied`(refs 에 쓰기 도구 거부, 발급과 같은 `writeDenials` 판정)·`permissionRequestId`(그 run 을 `evidenceRunId` 로 한 **열린**(open·answered) 요청 id, 닫혔으면 `null`, `permissionRequestsByRun`). 새 길 없음, 모델 글·로그는 안 읽는다.

- (ORB-208) 같은 응답에 `permissionRequest: {id,status,answer,appliedAt,effectLive} | null`을 더한다. 정확히 같은 `payload.evidenceRunId`의 닫힌 요청도 주며 본문·payload는 더 싣지 않는다. `effectLive`는 승인 적용과 적용 시각이 있고 현재 효과가 살아 있을 때만 true다. 기존 `permissionRequestId`의 열린 요청 전용 계약은 유지한다. 새 API·권한 변경은 없다.
