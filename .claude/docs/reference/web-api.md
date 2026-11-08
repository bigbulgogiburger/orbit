# 로컬 웹 · API · 화면

> 참조 시점: `src/web/`(서버·인증·라우터·`api/*.ts`)나 `ui/`(React 화면)를 고치거나, 새 API·페이지·권한 검사를 더할 때
> 갱신 트리거: 서버 보안 검사·세션·CSRF 규칙이 바뀔 때, 권한 함수(`mustApprove`·`mustManage`·`mustOwner`)의 기준이 바뀔 때, API 파일·화면 페이지가 늘 때, 화면 빌드 도장 방식이 바뀔 때

## 개요
- 스캔 경로: `src/web/*.ts`, `src/web/api/*.ts`(12개, 라우트 147개), `src/org/projects.ts`(`canApprove`·`canManageProject`), `ui/src/{app,main}.tsx`·`lib/api.ts`·`pages/*.tsx`(21개)·`components/*.tsx`, `ui/package.json`, `test/web/`(28개)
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
| 401 | 세션 없는 API — "터미널에서 orbit open" |
| 403 | 변경 요청의 `x-orbit-csrf` 불일치(`sameSecret`)·다른 Origin·`Sec-Fetch-Site` 가 same-origin/none 아님 |
| 415 | 변경 요청 본문이 `application/json` 아님 |
- 헤더: CSP `default-src 'self'`·`frame-ancestors 'none'`·Trusted Types `'none'`(innerHTML·document.write 차단, `unsafe-eval` 없음)·COOP/CORP same-origin. 외부 글꼴·자원 금지

### 권한 — 무엇에 어떤 검사를 쓰나 (`src/web/api/core.ts:35-51`)
| 하는 일 | 검사 | 통과하는 사람 |
|---------|------|--------------|
| 프로젝트에 묶인 결정·검사(저장소 코드 실행)·스킬 결정 | `mustApprove` → `canApprove` | 전체 owner, 프로젝트 owner·approver |
| 프로젝트 설정·저장소 승인·에이전트·자동 실행 켜기 | `mustManage` → `canManageProject` | 전체 owner, 프로젝트 owner. **projectId 없으면 전체 owner 만** |
| 이 PC 전체 설정(두뇌·실행 장소·창구·트래커 비밀·관측 원천) | `mustOwner` | 전체 owner |
```ts
// src/web/api/core.ts — 프로젝트에 묶이지 않은 것은 전체 owner 만(다른 프로젝트 승인자가 넘어오지 못하게)
const ok = projectId === null ? person.role === "owner" : canManageProject(app, person.id, projectId);
```
- 각 `api/*.ts` 가 같은 이름의 지역 함수를 둔다(budget·delegate·exec·heartbeat·memory·sism, 스킬은 `mustDecide` — global 이면 전체 owner, project 면 `canApprove`). 새 파일도 같은 기준을 따르고 `test/web/authz.test.ts` 에 줄을 더한다
- 답한 사람은 **세션의 사람**(`c.person`) — 요청 본문의 이름을 믿지 않는다. 메신저 같은 신원 미확인 경로는 "보류"만(`receiveApproval`)

### API 파일 (라우트 수)
`core.ts` 48(조직·프로젝트·두뇌·승인·저장소·git 카드) · `sism.ts` 20 · `tracker.ts` 19 · `observe.ts` 15 · `skills.ts` 10(+만들기 동작 8개 루프) · `heartbeat.ts` 7 · `budget.ts` 6 · `exec.ts` 5 · `memory.ts` 5 · `delegate.ts` 4 · `gateway.ts` 4 · `merge.ts` 4
- 등록: 모듈이 `route(method, pattern, handler)` 를 import 시점에 부르고 `src/web/routes.ts` 에 import 한 줄. 고정 길(`/api/skills/drafts`)은 `:id` 보다 먼저 등록

### 무거운 읽기는 일꾼 스레드로 (`offload.ts`)
- `cardStateOff`·`readContextOff`·`assessOff`·`mergeGateOff`·`issueGitCardOff` — 읽기를 일꾼에 맡긴다. 같은 일꾼의 작업은 순서대로 처리하고 실제 값을 await한 뒤 답한다. 일꾼이 거듭 죽으면 `offloadEnabled()`가 꺼지고 `inline`으로 가며, 이 대체 경로도 비동기 Git을 쓴다(ORB-79). 중단한 일을 대체 계산으로 다시 실행하지 않는다. 데몬 종료로 일꾼의 Git 을 끊으면 Windows 는 트리 전체 종료를 증명하지 못해 `WORKER_STOP_UNCONFIRMED`(모름)로 끝난다 — 읽기마다 작업 개체를 두지 않기 때문이다(ORB-176).
- Git 카드 접수는 최종 재조회 뒤 본 화면·권한을 다시 확인한다. 발급·적용·위임 시작도 비동기 준비 뒤 서버의 결정 권한을 재확인한다. 게이트가 마지막 화면용 Git을 기다리는 동안 정책·리뷰·결정 기록이 바뀌면 `HOLD`와 `EVIDENCE_CHANGED`로 다시 읽기를 요구한다. API 입력·응답의 기본 모양은 같다.
- "지금 할 일"은 `attention.ts`(`decide·apply·gap·blocked·alert`), git 카드 웹 답은 `gitcards.ts`(`answerGitCard`·`applyGitCard`, 같은 상태기계 `runner/decisions.ts`)
- 바깥 변경 head 는 `externalGate`(웹·CLI 공용) — 사람이 그 커밋을 믿을 때만 검사

### 화면 (`ui/` → `web/`)
- React 19 + shadcn(radix-ui·cmdk·lucide), Tailwind 4, vite. 해시 길(`lib/route.ts`) → `pages/*.tsx`. 방향은 콘솔 + 에이전트 피드(사이드바·⌘K·홈 피드·Linear식 목록)
- 실시간: `main.tsx` 가 `/api/events`(SSE) 하나를 열고, "무엇이 바뀌었다"만 받아 데이터 훅이 다시 읽는다(이벤트에 내용 안 실음)
- 요청은 `lib/api.ts` 가 CSRF 머리를 붙인다
- 빌드: `npm --prefix ui run build`(= tsc + vite build + `scripts/stamp.mjs`) → `web/.build-stamp` 가 소스·결과 해시를 묶는다. `verify` 는 다시 빌드해 같은지 대조. 화면 도장은 무시된 잡파일까지 해시하므로 깨끗한 사본에서 빌드한다

## 의존성 & 관계
- 서버 → `core/bus.ts`(events 표, Last-Event-ID) · `core/drain.ts`(내려갈 때 요청 정리) · `org/`(사람·권한)
- 화면 소스를 고치면 `web/` 도 다시 빌드해 커밋한다(`test/web/ui-bundle.test.ts` 가 `.build-stamp` 를 본다)

## 변경 시 주의사항
- NEVER 변경 API 를 "viewer 아님" 만으로 통과시키지 않는다 — 위 권한 표대로(`test/web/authz.test.ts`)
- NEVER 웹·API 가 세션 밖의 길로 승인·거절을 받게 하지 않는다 — 변경 요청은 CSRF·Origin·Host 를 거친다
- NEVER 요청 본문의 사람 이름·id 를 답한 사람으로 쓰지 않는다
- NEVER 승인 카드·머지 게이트의 효력을 접수된 답·사람 검토 기록·AI "지적 없음"으로 만들지 않는다 — **적용된** 카드 답만
- NEVER 화면에 외부 글꼴·CDN·`innerHTML` 을 넣지 않는다(CSP·Trusted Types 가 막는다)
- NEVER API 핸들러 안에서 무거운 동기 git·폴더 훑기를 하지 않는다 — `*Off` 일꾼 또는 비동기 길
- 자주 하는 실수: 화면만 고치고 `web/` 재빌드를 잊음, 새 API 파일에 권한 검사 대신 로그인 여부만 봄

## 배포 API·화면 (ORB-168)
web/api/deploy.ts에 12개 route를 추가한다: targets GET/POST, targets/:id PATCH, /verify POST, /secret PUT/DELETE, /cards POST, deployments GET, deployments/:id GET, cards/:id/apply POST, deployments/:id/reconcile POST, deployments/:id/release-lock POST. 대상/금고/verify·명시적 잠금 해제는 전체 owner, 발급/적용/GET 조정은 해당 프로젝트 canApprove다. 목록은 해당 프로젝트 구성원 또는 전체 owner만 읽는다. 새 요청의 actor/project는 저장된 카드와 세션에서 정한다.

진행/불명 배포가 있으면 대상의 settingsLocked가 true이며 설정 저장은 TARGET_SETTINGS_LOCKED로 거절한다. 자격 교체는 가능하고, 조정은 소비 때의 인증 판과 무관한 jobIdentity를 확인한 뒤 현재 금고 자격으로 GET한다. release-lock은 acknowledgeUnknown=true·seenUpdatedAt·살아 있는 웹 세션을 요구하고 Jenkins I/O 없이 unknown 이력과 lockReleased(by/at), 감사만 남긴다. 해제 뒤 늦은 기록도 성공으로 바꾸거나 잠금을 되살리지 않는다.

대상 목록의 transportIdentityChanged는 운반 정체 변경/검증 불가를 나타낸다. HTTPS origin 또는 SSH peer·확인한 키/지문·원격 loopback 포트가 고정 값과 다르면 연결 전·각 인증 요청 직전에 TRANSPORT_IDENTITY_CHANGED/HOLD(한국어 안내)로 거절한다. 카드 발급/대상 확인도 같은 잠금을 우회하지 못한다. unknown은 owner의 명시적 확인 해제로만 풀고, 이후 연결 설정 저장→대상 확인→새 카드 순서로 새 운반을 고정한다. Jenkins username/token·SSH auth 교체는 운반 정체에서 제외한다.

적용 body는 version·seenViewHash만 받는다. Ctx.assertSessionLive가 실제 Sessions를 비동기 준비 뒤 다시 검사한다. 일반 approvals apply는 승인 기록만 적용하고 전송하지 않는다. 전용 적용은 원장을 확정한 뒤 한 번 전송하며 HTTP 200 응답의 상태도 배포 완료를 뜻하지 않는다. 진행은 trackBackground/SSE로 추적한다. 대상 변경/금고 변경은 기존 카드를 낡게 한다. 초안→금고 입력→대상 확인(config.xml/ExtendedRead) 순서다.

ui/src/components/deploy.tsx를 프로젝트 설정·일감·저장소·승인 화면이 공유한다. token은 password 입력·저장 전 비우기·있음/없음/확인 불가만 보여 준다. 카드에 전문 파라미터와 고정 commit/tree를 표시하고 “적용하고 배포 요청” 확인창을 사용한다. Jenkins 빌드 성공/앱 검증 대기/미설정/실측 대기를 구별한다.
