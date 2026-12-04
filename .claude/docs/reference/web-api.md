# 로컬 웹 · API · 화면

> 참조 시점: `src/web/`(서버·인증·라우터·`api/*.ts`·변경 보기·활동)를 고치거나, 새 API·권한 검사를 더할 때(화면 소스 `ui/` 는 `ui/.claude/docs/reference/ui.md`)
> 갱신 트리거: 서버 보안 검사·세션·CSRF·정적 파일 캐시 규칙이 바뀔 때, 권한 함수(`mustApprove`·`mustManage`·`mustOwner`)의 기준이 바뀔 때, API 파일·라우트·화면 페이지가 늘 때, 일꾼 줄(`read`·`shared`)·Orbit 인증 가리기가 바뀔 때

## 개요
- 스캔 경로: `src/web/*.ts`(14개), `src/web/api/*.ts`(17개, `route(` 호출 203곳 - 스킬 만들기 동작 루프까지 펴면 210개), `src/core/auth-secrets.ts`(로그인·세션 상수와 가리기), `src/org/projects.ts:414,425`(`canManageProject`·`canApprove`), `ui/src/{app,main}.tsx`·`lib/api.ts`·`pages/*.tsx`(25개)·`components/*.tsx`, `test/web/`(216개)
- `orbit up` 데몬이 127.0.0.1 에만 웹을 띄운다. 정적 화면(`web/`)은 데이터가 없어 세션 없이, 데이터는 전부 `/api` 로 세션을 거친다. `/healthz` 는 `{ok, bootId}` 만(데이터 없음, `orbit open`·`down` 이 쓴다)
- 로그인: 터미널에만 나오는 한 번 쓰는 링크(`mintLoginToken` ttl 600초, `AUTH_TOKEN_BYTES` 24바이트, DB `web_tokens` 에는 `loginTokenHash` 해시만) → 메모리 세션(`Sessions`, 쿠키 `orbit_sid_<port>` HttpOnly·SameSite=Strict)

## 아키텍처
```mermaid
graph LR
  browser[브라우저 ui/ → web/] -->|Host·세션·CSRF·Origin| server[server.ts startWeb]
  server --> router[router.ts route/match]
  router --> api[api/*.ts 17개]
  api --> perm{mustApprove · mustManage · mustOwner}
  perm --> mods[org·approvals·skills·observe·tracker…]
  api --> off[offload.ts 일꾼 스레드<br/>read 줄 · shared 줄]
  server --> sse[/api/events SSE<br/>core/bus.ts]
```

## 핵심 패턴

### 서버가 막는 것 (`src/web/server.ts:257-320`)
| 응답 | 조건 |
|------|------|
| 403(연결) | 루프백이 아닌 실제 소켓 주소 |
| 421 | Host 가 `127.0.0.1:<port>`·`localhost:<port>`·`[::1]:<port>` 가 아님(DNS rebinding) |
| 405 | `/api/` 밖에 GET·HEAD 아닌 요청 |
| 401 | 세션 없는 API - "터미널에서 npx orbit open" |
| 403 | 다른 Origin·`Sec-Fetch-Site` 가 same-origin/none 아님. `x-orbit-csrf`(`CSRF_HEADER`) 불일치(`sameSecret` 같은 시간 비교, `server.ts:319`)는 코드 `SESSION_CHANGED`(다른 탭에서 다시 로그인한 옛 탭, ORB-245) |
| 403 | viewer 의 변경 요청 전부 |
| 415 | 변경 요청 본문이 `application/json` 아님 |
- 헤더: CSP `default-src 'self'`·`frame-ancestors 'none'`·Trusted Types `'none'`(innerHTML·document.write 차단, `unsafe-eval` 없음)·COOP/CORP same-origin. 외부 글꼴·자원 금지
- 정적 파일 캐시(ORB-369): html 은 `no-store`(ETag 없음), 이름에 내용 해시가 든 `web/assets/*-<8자>.*` 는 `immutable` 1년, 그 밖은 `no-cache` + 내용 해시 ETag(304). 글자 파일(js·css·svg·json·html)은 1KB 넘고 `Accept-Encoding` 이 gzip 을 허락할 때만 누른다. 수정 시각으로 ETag 를 만들지 않는다 - npm pack 이 모든 파일의 시각을 같게 만든다(`test/web/orb369-static.test.ts`)
- 데몬 오류 로그(`[orbit web] ...`)는 `safeDiagnostic` → `maskOrbitAuth` 를 거친다(ORB-413). 가리기가 실패하면 원문 대신 고정 문장
- 핸들러는 `clientGone()`(응답 소켓이 끊겼나, `router.ts:17`)을 받는다. 지금은 배포 대상 목록만 써서 끊긴 요청이 새 금고 읽기를 시작하지 않게 한다(#429·#435)

### 권한 - 무엇에 어떤 검사를 쓰나 (`src/web/api/core.ts:46-66`)
| 하는 일 | 검사 | 통과하는 사람 |
|---------|------|--------------|
| 프로젝트에 묶인 결정·검사(저장소 코드 실행)·스킬 결정 | `mustApprove` → `canApprove` | 전체 owner, 프로젝트 owner·approver |
| 프로젝트 설정·저장소 승인·에이전트·자동 실행 켜기 | `mustManage` → `canManageProject` | 전체 owner, 프로젝트 owner. **projectId 없으면 전체 owner 만** |
| 이 PC 전체 설정(두뇌·실행 장소·창구·트래커 비밀·관측 원천) | `mustOwner` | 전체 owner |
```ts
// src/web/api/core.ts:55 - 프로젝트에 묶이지 않은 것은 전체 owner 만(다른 프로젝트 승인자가 넘어오지 못하게)
function mustManage(app, person: Person, projectId: string | null): void {
  if (projectId === null) {
    if (person.role !== "owner") throw new OrbitError("FORBIDDEN", "프로젝트를 정하지 않은 일(새 프로젝트로 붙이기 등)은 전체 owner 만 할 수 있어요 - owner 에게 부탁해 주세요");
    return;
  }
  if (!canManageProject(app, person.id, projectId)) throw new OrbitError("FORBIDDEN", `${person.name} 님은 이 프로젝트를 관리할 권한이 없어요`);
}
```
- 각 `api/*.ts` 가 같은 이름의 지역 함수를 둔다(budget·clarify·delegate·exec·heartbeat·memory·sism·tracker, 스킬은 `mustDecide` - global 이면 전체 owner, project 면 `canApprove`, 창구는 `ownerOnly`). 새 파일도 같은 기준을 따르고 `test/web/authz.test.ts` 에 줄을 더한다
- 답한 사람은 **세션의 사람**(`c.person`) - 요청 본문의 이름을 믿지 않는다. 메신저 같은 신원 미확인 경로는 "보류"만(`receiveApproval`)
- 고르는 법: 그 일이 저장소 코드를 돌리거나 결정에 답하면 `mustApprove`, 일을 시작하는 쪽(에이전트·설정)을 바꾸면 `mustManage`, 프로젝트 밖 이 PC 전체 것이면 `mustOwner`. 읽기만 하는 길은 로그인만 본다(변경 보기·판정 보기·활동은 아래 범위 규칙)

| 서비스 지도와 저장소 설정 (ORB-476) | 권한과 요청 |
|-----------------------------------|------------|
| `GET /api/projects/:id/services` | 프로젝트를 읽을 때와 같이 로그인이 필요하다. 응답은 `{services}`다. 배포 대상을 읽을 수 있는 전체 owner·프로젝트 구성원에게만 이름이 맞는 대상의 `deployTargetId`를 싣는다. |
| `PUT /api/observe/sources/:id/service` | 전체 owner만 요청할 수 있다. 본문에 `repoRoot`를 넣고, `null`이나 빈 문자열로 비운다. 읽는 중이면 409다. |
| `PATCH /api/projects/:id/repos/:root` | `mustManage`로 전체 owner와 프로젝트 owner를 확인한다. `agentId`는 같은 프로젝트의 은퇴하지 않은 에이전트 ID다. `null`이나 빈 문자열로 비운다. 기존 `baseBranch`와 함께 보낼 수 있다. |

### API 파일 (`route(` 호출 수)
`core.ts` 56(조직·프로젝트·두뇌·승인·저장소·git 카드) · `sism.ts` 20 · `observe.ts` 21 · `tracker.ts` 19 · `deploy.ts` 15 · `skills.ts` 10(+만들기 동작 8개 루프) · `clarify.ts` 9 · `observe-templates.ts` 9 · `exec.ts` 8 · `merge.ts` 8 · `heartbeat.ts` 7 · `gateway.ts` 7 · `budget.ts` 6 · `memory.ts` 5 · `delegate.ts` 4 · `folders.ts` 1(`/api/fs/dirs`) · `activity.ts` 1
- 다시 세는 법: `for f in src/web/api/*.ts; do echo "$f $(grep -cE '^\s*route\(' $f)"; done`
- 등록: 모듈이 `route(method, pattern, handler)` 를 import 시점에 부르고 `src/web/routes.ts` 에 import 한 줄. 고정 길(`/api/skills/drafts`)은 `:id` 보다 먼저 등록
- `GET /api/runs` 는 `{runs, nextCursor}` 한 쪽씩 준다(ORB-395, `listRunPage`) - 다음 쪽은 `before=<마지막 run id>`, 같은 시작 시각은 rowid 로 가른다. 찾지 못한 위치는 400. `hide=observe-read`는 모든 모니터링 정기 읽기를, `hide=observe-read-succeeded`는 성공한 정기 읽기만 제외한다. 숨김·상태 조건을 `limit` 전에 적용한다. 홈 목록은 후자를 사용해 실패·보류·진행 중 읽기와 probe·진단을 남긴다.
- `GET /api/projects/:id`의 `runs`(최근 30건)는 성공한 모니터링 정기 읽기를 뺀다(홈과 같은 규칙). 실패·보류·도는 중인 읽기와 사람이 누른 시험·진단은 남는다. 뺀 것이 하나라도 있으면 `runsHidObserveReads: true` 를 같이 주고, 화면은 그때만 뺐다는 것과 전부 보는 법(실행 기록에서 「모니터링 정기 읽기 숨기기」 끄기)을 말한다.
- `GET /api/agents`는 기존 agents와 함께 `runStates[id] = {running, latestStatus}`를 준다(`agentRunStates`). 반환할 에이전트별로 최신 1건과 진행 중 여부를 인덱스로 찾으며 전체 runs를 스캔·정렬하지 않는다(`runs_agent_latest`, 부분 인덱스 `runs_agent_running`). 최근 목록 상한은 적용하지 않는다. 같은 시작 시각은 삽입 순서로 가른다. 실행이 없으면 false/null이다. 프로젝트 범위의 에이전트만 조회하며 읽기 권한은 기존 agents·runs와 같은 로그인 범위다.

### 무거운 읽기는 일꾼 스레드로 (`offload.ts`)
- `cardStateOff`·`readContextOff`·`assessOff`·`mergeGateOff`(`offload.ts:227-251`)와 `issueGitCardOff`(`gitcards.ts`, 안에서 `assessOff`) - 읽기를 일꾼에 맡긴다. 같은 일꾼의 작업은 순서대로 처리하고 실제 값을 await한 뒤 답한다. 일꾼이 거듭 죽으면 `offloadEnabled()`가 꺼지고 `inline`으로 가며, 이 대체 경로도 비동기 Git을 쓴다(ORB-79). 중단한 일을 대체 계산으로 다시 실행하지 않는다. 데몬 종료로 일꾼의 Git 을 끊으면 Windows 는 트리 전체 종료를 증명하지 못해 `WORKER_STOP_UNCONFIRMED`(모름)로 끝난다 - 읽기마다 작업 개체를 두지 않기 때문이다(ORB-176). 일꾼이 대답 없이 끝나거나(`error`·`exit`) `stopConfirmed: false` 로 답하면 데몬 stderr 에 `[orbit offload]` 진단 한 줄(사건 · 종료 코드 · 오류 이름 · 줄 · 일 종류, 메시지 · 경로 없음)을 남긴다(#523). 화면은 이 코드를 `plain.ts` `CODE_TEXT` 의 쉬운 말로 보인다
- 일꾼 줄 고르기(#433, `LANE_SIZE` - `shared` 는 CPU-2 개, 1~4 / `read` 는 2): 열린 저장소 화면이 merge 버튼을 켜기 전에 기다리는 읽기(판정 `mergeGateOff`, `GET …/repos/:root/card`)면 `read`, 그 밖(attention 의 저장소마다 카드 · 실행의 맥락 · 카드 발급 증거)이면 기본 `shared`. 공용 일이 일꾼을 다 채워도 판정이 그 뒤에 줄 서지 않는다. 판정 값은 기억하지 않는다(쓰기 직전 `mergeNow` 는 일꾼을 쓰지 않고 다시 판정).
- attention 의 카드는 `cardState(…, reuse=true)` 로 읽어, 살아 있는 Git 문맥과 바뀔 수 있는 카드 입력 파일의 도장(`card-state-stamp.ts` `cardStateStamp`, 경로 128개·2MB 상한)이 같을 때만 지난 결과를 다시 쓴다(ORB-371, 32개). 저장소 화면의 `/card` 는 늘 새로 읽는다.
- `GET /api/attention` 은 `attentionWithDecisionTimes`(`attention-times.ts`) - 같은 카드 묶음을 여럿이 동시에 부르면 하나로 합치고(`coalesce`), `decide` 줄에는 최신판 발급 시각, `apply` 줄에는 답한 시각을 `at` 으로 단다(ORB-373). 기다리는 이슈의 갈래 판정은 ORB-402.
- 카드 발급 · 검사 기록 · 리뷰 알림(`card` · `receipt` · `review`)은 그 저장소를 보이는 프로젝트가 하나로 확인될 때만 `projectId` 를 단다(`gitcards.ts:180` `noticeProjectOf`: 첫 커밋 또는 같은 폴더로 찾은 프로젝트가 하나). 붙지 않은 저장소 · 같은 폴더를 두 프로젝트가 보임 · 문맥을 못 읽은 리뷰는 번호 없이(화면은 모두 다시 읽는다, #433).
- Git 카드 접수는 최종 재조회 뒤 본 화면·권한을 다시 확인한다. 발급·적용·위임 시작도 비동기 준비 뒤 서버의 결정 권한을 재확인한다. 게이트가 마지막 화면용 Git을 기다리는 동안 정책·리뷰·결정 기록이 바뀌면 `HOLD`와 `EVIDENCE_CHANGED`로 다시 읽기를 요구한다. API 입력·응답의 기본 모양은 같다.
- "지금 할 일"은 `attention.ts`(`decide·apply·gap·blocked·alert`) - 읽지 않은 긴급 알림도 **지금 상태**로 판정한다: 풀린 모두 멈춤·풀린 예산 사건의 알림은 '막힘'에 세지 않고, 본문이 빈 알림의 이유는 kind 원값이 아니라 쉬운 말(ORB-324), git 카드 웹 답은 `gitcards.ts`(`answerGitCard`·`applyGitCard`, 같은 상태기계 `runner/decisions.ts`)
- 바깥 변경 head 는 `externalGate`(웹·CLI 공용) - 사람이 그 커밋을 믿을 때만 검사

### 변경 보기 (`changes.ts`·`patch-secrets.ts`, ORB-366)
- `GET /api/projects/:id/repos/:root/changes?head=&base=` - 두 커밋의 **전체 id** 사이 바뀐 파일 요약. 작은 변경(파일 5개·80줄 이하)만 파일별 patch 를 같이 싣고(응답 250KB 상한), 큰 변경은 `GET …/changes/patch?head=&base=&path=` 로 파일 하나씩 읽는다(200KB·2000줄 앞부분 + `truncated`)
- 사람이 읽는 참고 자료다 - 카드·판정·효력 계산은 이 읽기를 부르지 않는다. 로그인만 보고 권한 검사는 없다(판정 보기와 같은 읽기). 대신 승인된 저장소인지, 그 폴더가 지금도 같은 저장소(첫 커밋)인지를 읽기 앞뒤로 다시 본다(`verifyRoot`, 다르면 403)
- git 은 `invocation` 공용 격리 인자 + `--no-ext-diff --no-textconv` 로 15초, 원문 오류(절대 경로 포함 가능)는 내보내지 않고 "다시 읽어 주세요"(UNAVAILABLE)
- 가리기: 환경 비밀 값(`outputMasker`), 파일 이름에 비밀이 든 파일은 이름·내용을 숨김(`hidden`), 본문의 설정 비밀·개인 키 블록은 blob 문맥을 읽어 줄 단위로 가린다(`blobLineMask` - `[가림: 설정 비밀]`, 문맥을 못 읽으면 `[가림: 문맥 미확인]`, #394·#411). 가린 줄 수는 `patch.masked`
- `merge.ts` 가 이 두 길을 등록한다(그래서 `merge.ts` 8개)

### 활동 (`api/activity.ts`, ORB-430)
- `GET /api/activity` - 도는 실행과 최근(`ACTIVITY_RECENT_MS` 2분) 끝난 실행의 단계·에이전트·프로젝트·이슈·활동 줄(`runActivity`). 배포 실행 줄은 `deploy { target, build, by } | null`(대상 이름 · 빌드 번호 · 보낸 사람, 모르면 그 칸 null, #530)을 싣는다. `waitingForHuman` 은 위임 후보가 사람 검토(in_review)에 넘어갔다는 표시일 뿐 승인·효력이 아니다. 전체 owner 는 전부, 그 밖은 **구성원인 프로젝트**의 것만(`project_members`). 글은 `outputMasker` + `orbitAuthMasker` 로 가린다
- SSE 의 활동 주제(`ACTIVITY_TOPIC`)도 같은 범위로 보낼 때마다 다시 거른다 - 다른 주제는 기존 범위 그대로. 세션이 끝났으면 흐름을 닫는다(`sessions.isLive`, 서버 push 는 방문으로 세지 않음)

### Orbit 로그인 값 가리기 (`src/core/auth-secrets.ts`, ORB-413·415)
- 사람이 붙여 넣은 로그인 링크(`/login?t=`)·세션 쿠키(`orbit_sid_<port>=`)·`x-orbit-csrf:` 값과, 아직 안 쓴 로그인 토큰(해시로 대조)·살아 있는 세션 값(`registerSessionSecrets`)을 `***` 로 바꾼다
- 쓰는 곳: 사람 글 저장(되묻기 `humanText`·이슈), 옛 대화·이슈·승인 제목의 **읽을 때** 가리기, 트래커 요약, 데몬 오류 로그. 한 응답 안에서는 `orbitAuthMasker(app)` 하나를 다시 써서 로그인 해시 조회를 한 번만 한다(ORB-413, 이슈 목록 성능)
- 비밀·금고 쪽 전체 규칙은 [secrets.md](secrets.md)

### 화면 (`ui/` → `web/`)
- 화면 쪽(React·해시 길·SSE 다시 읽기·CSRF 머리·빌드 도장)은 [ui/CLAUDE.md](../../../ui/CLAUDE.md) · [ui.md](../../../ui/.claude/docs/reference/ui.md) 로 옮겼다

## 의존성 & 관계
- 서버 → `core/bus.ts`(events 표, Last-Event-ID) · `core/drain.ts`(내려갈 때 요청 정리, 남은 경로도 `safeDiagnostic`) · `core/auth-secrets.ts`(로그인 상수·가리기) · `org/`(사람·권한)
- 서버가 내주는 정적 화면은 `web/`(빌드 결과) - 화면 소스·재빌드 규칙은 `ui/` 쪽 문서. `startWeb({webDir})` 는 시험 전용 정적 뿌리(CLI·설정·환경변수로는 못 바꿈)

## 변경 시 주의사항
- NEVER 변경 API 를 "viewer 아님" 만으로 통과시키지 않는다 - 위 권한 표대로(`test/web/authz.test.ts`)
- NEVER 웹·API 가 세션 밖의 길로 승인·거절을 받게 하지 않는다 - 변경 요청은 CSRF·Origin·Host 를 거친다
- NEVER 요청 본문의 사람 이름·id 를 답한 사람으로 쓰지 않는다
- NEVER 승인 카드·머지 게이트의 효력을 접수된 답·사람 검토 기록·AI "지적 없음"으로 만들지 않는다 - **적용된** 카드 답만
- NEVER CSP·Trusted Types·COOP/CORP 머리를 느슨하게 하지 않는다(화면 쪽 금지는 `ui/CLAUDE.md`)
- NEVER API 핸들러 안에서 무거운 동기 git·폴더 훑기를 하지 않는다 - `*Off` 일꾼 또는 비동기 길
- NEVER 판정·효력 계산에 변경 보기(`changes.ts`)나 attention 의 재사용 카드 값을 쓰지 않는다 - 쓰기 직전 판정은 늘 새로
- NEVER 데몬 로그·오류 응답에 Orbit 로그인 링크·쿠키·CSRF 를 그대로 쓰지 않는다 - `safeDiagnostic`·`maskOrbitAuth`
- 자주 하는 실수: 새 API 파일에 권한 검사 대신 로그인 여부만 봄

## 배포 API·화면 (ORB-168)
- [deploy.md](deploy.md) 로 옮겼다 - 대상·금고·카드·조정·잠금 해제·운반 정체·시험
- 배포 순서(ORB-475)는 전체 owner의 `PATCH /api/deploy/targets/:id`로 설정한다. 본문에 `version`과 `repoRoot` 또는 `after`만 보내면 Jenkins 확인을 유지한다. 각 칸은 `null`이나 빈 문자열로 비운다. 진행 중이거나 결과를 모르는 배포로 설정이 잠겼으면 409다.
- `GET /api/deploy/targets/:id/head`는 대상에 `after`가 있거나 이슈·배포 순서 판정이 막히면 `order`도 돌려준다. 그 밖의 응답은 `{commit, tree}`다.

## 원격 push API (ORB-199)
- `GET /api/projects/:id/repos/:root/push` 미리 보기 `{ok,state:"ready"|"up-to-date"|"refused",code,reason,remote,url(자격 정보 지움),branch,localBranch,sha,remoteOid,viewHash}` - 원격을 읽으므로(ls-remote) 병합 버튼과 같은 `mustBeHuman`(`src/merge/merge.ts:32`, viewer 아님 + `canApprove`)
- `POST` 같은 길 `{viewHash}` 만 읽는다(원격·브랜치·force 등 다른 칸은 무시). CSRF·Origin·Host 는 서버 공통. 거절은 409(`REMOTE_AHEAD`·`BRANCH_MOVED`·`VIEW_CHANGED`·`PUSH_IN_PROGRESS`·보류 코드)·503(원격 못 읽음·인증 실패). ESTOP 은 사람 병합처럼 막지 않는다

## 두뇌 API (ORB-195·196)
- GET /api/brains 는 brains 각 행에 auth {mode, env?}, keyPresent(true/false/null), builtin:false 를 더한다. unsupported:true 는 지원 종료 종류다. readOnly·reviewProfiles 는 유지한다. 금고 방식 외 keyPresent 는 null 이다. `lastProbe`(ORB-272, 지금 설정에서 마지막 연결 확인 - 설정이 바뀌었으면 null)·`probeGen` 도 준다.
- GET /api/brains/kinds 는 kinds[{kind,label,authModes,keyEnv,models}] 와 vault:{ok,reason} 을 준다. orbit 의 keyEnv 는 {anthropic,openai}, 나머지는 고정 이름 또는 null. 개발 모드만 fake 가 있다. 모델 목록은 제안이고 다른 유효 이름도 받는다.
- POST /api/brains 의 선택 칸 `createOnly`(불리언만, 다른 값 400 - ORB-196 R2): true 면 같은 이름(저장된 것·기본 제공)이 없을 때만 만든다. 있으면 409 CONFLICT "이미 같은 이름의 두뇌가 있어요" - 키 정리 전에 멈추고 tx 안에서 존재 확인 + `INSERT … ON CONFLICT DO NOTHING` 이라 기존 행·키 ref·감사가 그대로다. 첫 세팅 "이걸로 연결"은 늘 createOnly. 없거나 false 면 아래 #195 계약 그대로.
- POST /api/brains는 생성·같은 이름 수정. DELETE /api/brains/:name은 살아 있는 에이전트 참조를 확인하고 키까지 정리한다. 키 목적지의 일곱 칸(kind·auth.mode·keyEnvOf의 고정 이름·cli·location·options.api·options.baseUrl)이 바뀌면 캡처한 ref를 선행 삭제하고 같은 프로필 UPDATE에서 key_ref를 NULL로 만든다. 경쟁 중 추가로 분리된 ref도 그 이름만 사후 정리한다. orbit의 생략 api는 anthropic, 다른 종류의 api·baseUrl은 null로 비교한다.
- (ORB-412) 모델 주소(baseUrl)에 자격 정보·query·fragment 가 있으면 저장 전에 거절하고, 옛 주소는 목록에서 그 부분을 지워 보인다(실행 확인은 저장된 주소로). 화면이 보인 주소를 그대로 되돌려 보내면 저장된 목적지·금고 키를 지킨다. 목록 표시용 칸은 프로필 쓰기에서 걸러 내고, 그 밖의 모르는 칸은 그대로 엄격히 검사한다. 거절 글에는 붙여 넣은 값을 싣지 않고 칸 위치만 말한다.
- PUT /api/brains/:name/key 의 본문은 {value}; DELETE 같은 길은 키 지우기. 응답은 {present:true|false} 뿐이다. 프로필·키의 모든 변경은 전체 owner. 기존 CSRF·Origin·Host 검사 그대로다. 본문을 감사·오류·로그에 쓰지 않는다.
- POST /api/brains/:name/probe 는 기존 결과에 login:{status:logged-in|logged-out|unknown,authMethod} 또는 keyPresent 를 더한다. 로그아웃·키 없음은 fail, 확인 불가는 warn. 개인 정보·원문·키 값은 없다.
- CLI: brain add|edit <이름> --kind ... --auth ... [--model ...] [--env 이름,이름], brain rm <이름>, brain key set|clear <이름>. 키 값은 인자로 받지 않고 기존 트래커 숨김 입력·표준 입력 한 줄을 재사용한다.
- 첫 세팅(ORB-196): GET /api/brains/detect(전체 owner) → `{brains:[{kind:"claude-code"|"codex", found, login:{status,authMethod}|null}]}`. 만들기 전에 PATH 의 CLI 와 로그인 상태만 읽는다(`src/brains/detect.ts`). 저장·감사 없음, 모델 호출 없음, 자식 환경은 `childEnv` 뿐(구독 토큰·모델 키 없음), 진행 중 호출은 하나로 합친다. 응답에 경로·버전 원문·계정 정보 없음.
- 첫 세팅의 나머지 단계는 새 API 없이 기존 두뇌·예산·저장소·에이전트 API 를 그대로 부른다. `attention.ts` 는 `admission:BUDGET_UNSET` 보류 run 을 이유와 함께 `#/budget` 으로 보낸다.

## 되묻기 대화 API (`src/web/api/clarify.ts`, ORB-197·198)
엔진 쪽 규칙은 [clarify.md](clarify.md). 목적별 권한 고르기: `agent` 대화면 `mustManage`(프로젝트 없는 대화는 전체 owner), `work` 대화면 바꾸는 길은 `mustApprove`·읽기는 로그인한 누구나.

**에이전트 만들기 대화(`agent`, ORB-197)**
- 모든 길은 대화의 프로젝트를 관리하는 사람(`canManageProject`, 프로젝트 없는 대화는 전체 owner) - viewer·approver·다른 프로젝트 owner 는 403. 변경은 기존 CSRF·Origin·Host 검사.
- `POST /api/clarify` {purpose:"agent", projectId?, brain?, text} → {session, result}. `GET /api/clarify?purpose=agent&projectId=` 목록(최근 50), `GET /api/clarify/:id`.
- `POST /api/clarify/:id/turn` {text} · `POST …/draft`([지금 초안 만들기]) · `POST …/close` → {session, result}. result: asked·drafted·fallback-ask·fallback-draft·held·failed - 두뇌 출력으로는 500 이 나지 않는다. 겹치는 턴·닫힌 대화는 409 CONFLICT, 되묻기 두뇌가 claude-code·codex(ORB-219 - 읽기 전용·빈 임시 폴더, 개발 모드 fake)가 아니면 409 HOLD.
- `PUT /api/clarify/:id/saved` {agentId} - 저장 연결만 적는다(에이전트는 화면이 기존 `POST /api/agents` 로 만든다). 그 에이전트가 있고(없으면 404) 요청자가 그 에이전트 프로젝트도 관리하고 대화와 같은 프로젝트일 때만(다르면 400). 두 번째는 409.
- 응답의 session 에는 `chargedRun` 이 없다. 대화 글·칸·초안·`refinement` 는 응답 때 `maskOrbitAuth` 로 가린 사본이다(저장된 원본은 그대로, ORB-413). 요청 본문의 asked·charged_run·counts_run 같은 값은 읽지 않는다. 대화 run 은 kind `manual` + `refs.clarify`.

**일감 대화·맡기기(`work`, ORB-198)**
- 목적 `work` 의 대화를 바꾸는 길(시작·턴·초안·닫기·맡기기·반영)은 그 프로젝트의 결정 권한(`canApprove` - 전체 owner·프로젝트 owner·approver, 일감 만들기·맡기기와 같은 권한). viewer·구성원 아닌 approver 는 403. 읽기(`GET /api/clarify/:id`, 목록)는 로그인한 사람 누구나.
- `POST /api/clarify` {purpose:"work", agentId, text, brain?, workItemId?} → {session, result}. 프로젝트는 에이전트의 것. 에이전트마다 열린 일반 대화 하나(두 번째 시작은 409, 닫은 뒤 새로). 대화할 두뇌가 없으면 409 HOLD.
- `GET /api/clarify?purpose=work&agentId=`(또는 `&workItemId=` - 일감 상세의 "이 일감을 만든 대화") → {sessions, canChat}. 선택 조건 `refinement=0`은 일반 대화, `refinement=1`은 기존 이슈 정리 대화다(그 밖의 값 400). 종류 조건은 최근 50개 상한 전에 적용하며, 생략하면 두 종류를 함께 준다. canChat 은 표시용이고 서버가 매번 다시 검사한다.
- result 에 `answered`(묻는 말에 바로 답 - 질문 수 그대로)가 더해진다. 두뇌 턴 40번이면 턴·초안은 409 HOLD "새 대화를 시작하세요".
- `POST /api/clarify/:id/commit` {title, body?, kind?, priority?} - `mustApprove`, CSRF. 그 밖의 칸(assigneeAgentId·autoStart·projectId·brain…)은 400. `drafted` 가 아니면·두 번째면·정리 대화면 409. 기존 `createWork`(담당 = 대화의 에이전트, 출처 local, 만든 이 = 누른 사람) → 대화 saved + work_item_id → 기존 `beginDelegate`(같은 `beforeStart` 권한 재확인). 응답 {session, workItemId, delegate:{runId, status, hold, error?}, note}. 맡기기가 보류·거절이면 일감은 남고 hold 에 이유. 결과 화면은 새 API 없이 기존 `GET /api/work/:id/runs`.
- `PUT /api/clarify/:id/saved` 는 에이전트 대화 전용 - 일감 대화는 400(맡기기 우회 금지).
- 기존 이슈 정리(#348·#349): `POST /api/clarify` 에 `workItemId` 를 주면 그 이슈(같은 프로젝트·출처 local·todo/backlog/blocked)를 Grilling 으로 정리하는 대화가 열린다(이슈마다 열린 정리 대화 하나). 결과는 `POST /api/clarify/:id/apply` {title, body?, priority?, version} 로 그 이슈에 **저장만** 한다(`clarify.ts:92`) - 그 밖의 칸 400, 시작 때와 이슈 판(version)이 다르면 409, `drafted` 일 때 한 번만, 감사 `clarify.apply`. 실행은 사람이 에이전트를 골라 기존 위임 API 로 시작한다. 정리 대화에 commit 을 부르면 409.

## 권한 넓히기 승인 요청 (`brain-permission`, ORB-200)
- 새 API 없음 - 위임 run 이 끝날 때 서버가 자동으로 낸다(사람 버튼 없음). 기존 `GET /api/approvals?kind=brain-permission`·`POST /api/approvals/:id/answer`·`…/apply` 를 쓴다.
- 요청의 `projectId` 는 `null`, `answerBy: "manage"` → **답은 전체 owner 만**(프로젝트 owner·approver 403). 적용 길(`mustApprove(null)`)은 전체 approver 도 통과시키므로 종류의 `apply` 가 적용하는 사람도 전체 owner 인지 본다(아니면 403, 답은 접수 상태로 남음). 메신저는 보류만.
- payload: `brain`·`brainKind`·`location`·`from`·`to`·`profileFingerprint`·`agentIds`·`evidenceRunId`·`projectId`(근거 run 의 프로젝트)·`denials`. 적용 직전에 모두 다시 본다(`staleReason`).
- (ORB-207) `GET /api/work/:id/runs` 의 run 마다 표시용 두 값 - `writeDenied`(refs 에 쓰기 도구 거부, 발급과 같은 `writeDenials` 판정)·`permissionRequestId`(그 run 을 `evidenceRunId` 로 한 **열린**(open·answered) 요청 id, 닫혔으면 `null`, `permissionRequestsByRun`). 새 길 없음, 모델 글·로그는 안 읽는다.
- (ORB-208) 같은 응답에 `permissionRequest: {id,status,answer,appliedAt,effectLive} | null`을 더한다. 정확히 같은 `payload.evidenceRunId`의 닫힌 요청도 주며 본문·payload는 더 싣지 않는다. `effectLive`는 승인 적용과 적용 시각이 있고 현재 효과가 살아 있을 때만 true다. 기존 `permissionRequestId`의 열린 요청 전용 계약은 유지한다. 새 API·권한 변경은 없다.
