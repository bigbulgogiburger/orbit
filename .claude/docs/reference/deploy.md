# 배포 - 적용된 카드로 Jenkins 한 번 (ORB-168)

> 참조 시점: `src/deploy/`·`src/web/api/deploy.ts`·`src/observe/deploy-tunnel.ts`·`ui/src/components/deploy.tsx` 를 고치거나, 배포 대상·금고·카드·조정·잠금 해제 흐름을 바꿀 때, `test/deploy/` 시험을 더할 때
> 갱신 트리거: 배포 상태(`Deployment.status`)·API 길·운반(https·ssh-tunnel) 종류가 늘 때, 운반 정체(transport identity) 해시 재료가 바뀔 때, D-012 가 다시 바뀔 때

## 개요
- 스캔 경로: `src/deploy/*.ts`(9개, 약 690줄 - `types`·`store`·`credentials`·`card`·`operations`·`jenkins`·`transport`·`service`·`index`), `src/web/api/deploy.ts`, `src/observe/deploy-tunnel.ts`, `src/core/hooks.ts`(`REQUIRED_ADMISSIONS.deploy`·`deployBudgetRevision`·`deployTunnelProvider`·`registerStartupRecovery`), `test/deploy/`(15개 - 시험 12·도우미 2·`mutations.probe.ts` + `fixtures/`), `docs/ORB-168-dev-guide.md`
- 결정 근거: D-012(2026-11-08 변경 - Orbit 이 배포를 직접 한 번 보낸다, 사용자 승인)
- 한 줄: 사람이 **적용한** 배포 카드 하나 = Jenkins job POST 한 번. 응답이 사라지면 다시 보내지 않고 `unknown`(HOLD) → GET 조회로만 맞춘다
- 상태: `reserved → queued → running → succeeded | failed | aborted`, 그 밖 `unknown`(보냈는지 모름)·`held`. HTTP 200 도 "배포 완료"가 아니다 - 앱 검증(`appVerification`)은 따로
- 고지 문구 `DEPLOY_GAPS`: config.xml 밖 스크립트·의존성 내용은 확인 못 함, Jenkins·클라우드 과금은 Orbit 원장 밖

## 흐름
```mermaid
graph LR
  draft[대상 초안<br/>createTarget] --> secret[금고 입력<br/>deploy/id/username·token]
  secret --> verify[대상 확인<br/>config.xml · ExtendedRead]
  verify --> card[카드 발급<br/>requestCard · commit/tree 고정]
  card --> apply[사람이 적용<br/>execute - 원장 확정 뒤 POST 1번]
  apply --> track[queue → build 추적<br/>trackBackground · SSE]
  apply -.응답 소실.-> unknown[unknown 잠금]
  unknown --> reconcile[GET 조정 reconcile]
  unknown --> release[owner 명시 해제 release-lock]
```
- 입장 검사: `REQUIRED_ADMISSIONS.deploy = ["estop", "budget"]`(GUARD:deploy-required). 예산은 `refs.deploy` manual run 을 SQL/TS 양쪽에서 예약·정산
- 대상 변경·금고 변경은 기존 카드를 낡게 한다(`cardStale`). 적용 직전 `finalGit` 으로 commit/tree 를 다시 본다
- 대상 확인(`verifyTarget` → `Jenkins.inspect` → `jobChecks`)은 조건 목록(`JobCheck` - 필수: 문자열 파라미터 2개, 권장: Git 이 `ORBIT_COMMIT` 사용·artifact 보관)을 낸다. 필수가 빠지면 `RESERVED_PARAMETER_UNDECLARED` 의 `detail.checks` 에 **빠진 것 전부**, 권장은 확인 실패로 만들지 않고 XML 구조(Freestyle Branch Specifier·Archive 목록)로만 본다 - Pipeline 스크립트는 해석하지 않아 `unknown`(ORB-221). 화면 문장·Jenkins 준비 안내는 `ui/src/lib/deploy-guide.ts`
- 대상 이름은 같은 프로젝트 안에서 유일(공백·대소문자 무시, 꺼진 대상 포함 - 만들기·이름 바꾸기에서 `CONFLICT`). "끄기"는 `PATCH {archived:true|false}`(전체 owner, 진행 중·결과 모름 배포 잠금 그대로) - 꺼진 대상은 확인(`TARGET_ARCHIVED`)·카드를 받지 않고 지우지 않는다. 켜진 대상엔 `archived` 칸이 없다(옛 대상 정체 해시 보존, ORB-222)
- 기본 배포 대상은 프로젝트마다 하나, 표 `deploy_defaults`(대상 칸 아님 - 대상 해시 보존). `PUT /api/deploy/default` 전체 owner, 켜지고 확인된 대상만(`TARGET_NOT_READY`). 끄기·삭제 때 빠지고(감사 이유), 확인 필요면 응답 `defaultTargetId` 에서만 빠진다. 카드 받기 폼은 `pickTarget` - 기본 → 하나뿐이면 그것 → 그 밖엔 비움(ORB-233)
- 완전 삭제(`DELETE /api/deploy/targets/:id?version=`, 전체 owner)는 **한 번도 쓰이지 않은 대상만**(`targetUsed` - `deploy_intents`·`deployments` 에 이 대상 줄 0). 트랜잭션에서 확인 뒤 `deleting` 표시(판 올림·사용 끔) → 금고 `deploy/<id>/username·token` 지움(`serialTarget` 으로 같은 대상 금고 쓰기와 한 줄) → 줄 지움. 금고 실패면 "지우는 중"으로 남고 다시 지우기로 이어 간다 - 쓰인 대상은 `TARGET_USED`(끄기만, 이력 보존)

## 모듈 경계 (구 architecture.md)
src/deploy/는 대상·금고 ref·카드·원자적 소비·표준 Jenkins REST를 담당한다. 기능 모듈 간 import 대신 core/hooks의 deploy admission(estop/budget), deployBudgetRevision, deployTunnelProvider를 사용한다. budget은 refs.deploy manual run을 SQL/TS 양쪽에서 예약·정산한다. observe/deploy-tunnel은 SSH 원천과 자격을 공급하고 runner/owned-process가 argv 프로세스를 소유한다. core의 startup recovery 등록은 daemon 자리 잠금 뒤 일반 run 회수보다 먼저 호출하며 POST를 재생하지 않는다. 웹 등록은 web/routes.ts, 복구 등록은 daemon/index.ts, doctor는 공개 대상/ref 상태만 읽는다.

deployTunnelProvider의 identity는 SSH peer/실행 경로·고정 호스트 키/지문만 해시하고 자격은 제외한다. snapshot은 카드 신선도와 터널 준비를 위해 자격 판도 포함한다. deploy는 identity와 원격 loopback 포트(HTTPS는 origin)를 대상 확인·카드·소비 기록에 고정한다. 연결 전과 각 인증 요청 직전에 현재 정체를 비교하고, 달라지면 TRANSPORT_IDENTITY_CHANGED/HOLD·unknown 잠금 유지다. 자격만 교체한 같은 서버의 GET 조정은 가능하다.

## SSH 공급자 (구 observe.md)
observe/deploy-tunnel.ts는 core/hooks에 같은 프로젝트의 등록 SSH 원천 조회/일회용 터널을 등록한다. 기존 로그 읽기·행동 카드와 별개이며 AWS 관측 권한을 배포 권한으로 쓰지 않는다. 명시적 host/port/user·고정 host key·현재 자격만 사용하고 alias/포워딩 금지는 HOLD다. -N/-L·전용 known_hosts·ExitOnForwardFailure를 고정하며 읽기의 ClearAllForwardings=yes는 사용하지 않는다. Jenkins 토큰은 이 공급자가 읽지 않는다. SSH 자격은 기존 금고/ASKPASS 경계만 사용하고 이번 터널 종료와 개인 파일 정리를 확인한다.

hooks identity는 sourceId·프로젝트·SSH 실행 경로·host/port/user·확인한 host key/지문을 해시하며 SSH auth/금고 판·로그 설정은 제외한다. 기존 snapshot은 자격 판도 포함해 준비 중 변경을 감지한다. confirmHost로 새 키를 승인해도 이미 소비한 배포의 identity는 그대로다. deploy는 매 인증 요청 전에 이를 비교하므로 바뀐 원천으로 Jenkins Basic을 보내지 않는다.

## 금고·비밀 (구 secrets.md)
deploy/<targetId>/username·token은 app.vault.set/get/delete로만 저장·조회한다. vault/index.ts는 변경하지 않는다. 금고 전용 OS 도구 stdin/stdout은 D-003의 기존 한정 예외이며, 이를 두뇌·검사·리뷰·SSH/ASKPASS·터널·정리 자식으로 넓히지 않는다. Jenkins Basic은 Orbit의 HTTP 헤더에서만 만들고 URL/query/쿠키/crumb fallback은 없다. 공개 오류는 고정 코드이며 request/response/Error 객체를 직렬화하지 않는다. 시험은 금고 도구/모의 Authorization 양성 대조와 DB/WAL/SHM·감사·카드·run·SSE·다른 자식의 원문/Basic 0을 구별한다.

배포 카드 저장 전에는 문자열 값만 검사한다(JSON 키 제외). 토큰 원문·base64(token)·username:token·base64(username:token)와 각 URL 표현을 차단/가림 목록에 둔다. 공개 사용자 이름 자체는 카드 차단 목록에서 빼되 로그 가림에는 남긴다. root 같은 이름이나 토큰과 같은 JSON 키만으로 정상 발급을 막지 않는다.

운반 정체 해시는 HTTPS origin 또는 SSH peer·고정 키/지문·원격 loopback 포트에 묶고 Jenkins username/token·SSH auth/금고 판을 넣지 않는다. 모든 인증 GET/POST는 현재 정체와 고정 값을 보내기 직전에 비교한다. 관측에서 새 키를 확인했어도 기존 배포의 고정 값이 바뀌지 않으며, 불일치는 인증 요청 없이 TRANSPORT_IDENTITY_CHANGED/HOLD로 남긴다.

## API (구 web-api.md)
web/api/deploy.ts에 12개 route를 추가한다: targets GET/POST, targets/:id PATCH, /verify POST, /secret PUT/DELETE, /cards POST, deployments GET, deployments/:id GET, cards/:id/apply POST, deployments/:id/reconcile POST, deployments/:id/release-lock POST. 대상/금고/verify·명시적 잠금 해제는 전체 owner, 발급/적용/GET 조정은 해당 프로젝트 canApprove다. 목록은 해당 프로젝트 구성원 또는 전체 owner만 읽는다. 새 요청의 actor/project는 저장된 카드와 세션에서 정한다.

진행/불명 배포가 있으면 대상의 settingsLocked가 true이며 설정 저장은 TARGET_SETTINGS_LOCKED로 거절한다. 자격 교체는 가능하고, 조정은 소비 때의 인증 판과 무관한 jobIdentity를 확인한 뒤 현재 금고 자격으로 GET한다. release-lock은 acknowledgeUnknown=true·seenUpdatedAt·살아 있는 웹 세션을 요구하고 Jenkins I/O 없이 unknown 이력과 lockReleased(by/at), 감사만 남긴다. 해제 뒤 늦은 기록도 성공으로 바꾸거나 잠금을 되살리지 않는다.

대상 목록의 transportIdentityChanged는 운반 정체 변경/검증 불가를 나타낸다. HTTPS origin 또는 SSH peer·확인한 키/지문·원격 loopback 포트가 고정 값과 다르면 연결 전·각 인증 요청 직전에 TRANSPORT_IDENTITY_CHANGED/HOLD(한국어 안내)로 거절한다. 카드 발급/대상 확인도 같은 잠금을 우회하지 못한다. unknown은 owner의 명시적 확인 해제로만 풀고, 이후 연결 설정 저장→대상 확인→새 카드 순서로 새 운반을 고정한다. Jenkins username/token·SSH auth 교체는 운반 정체에서 제외한다.

적용 body는 version·seenViewHash만 받는다. Ctx.assertSessionLive가 실제 Sessions를 비동기 준비 뒤 다시 검사한다. 일반 approvals apply는 승인 기록만 적용하고 전송하지 않는다. 전용 적용은 원장을 확정한 뒤 한 번 전송하며 HTTP 200 응답의 상태도 배포 완료를 뜻하지 않는다. 진행은 trackBackground/SSE로 추적한다. 대상 변경/금고 변경은 기존 카드를 낡게 한다. 초안→금고 입력→대상 확인(config.xml/ExtendedRead) 순서다.

- 화면(`ui/src/components/deploy.tsx`)은 [ui/.claude/docs/reference/ui.md](../../../ui/.claude/docs/reference/ui.md) "배포 화면"

## 시험 (구 testing.md)
test/deploy/admission.test.ts는 기존 budget/ESTOP 함수의 deploy human/auto를 직접 검사한다. core.test.ts는 실제 loopback 모의 Jenkins의 POST 수·queue/build·SHA·응답 소실을 검사한다. persistence.test.ts는 파일 DB와 별도 프로세스의 소비 전송 경계 사망·재시작·DB/WAL/SHM 비밀 0을 검사한다. transport/tunnel은 TLS 거절·SSH 고정 옵션/자식 경계·listener/수명 종료를 검사한다. test/web/deploy.test.ts는 별도 시험 CA로 실제 HTTPS와 실제 세션 서버를 연결한다. 모의 서버/사망 실행기는 test/deploy/fixtures에만 있다.

변이 실행기는 test/deploy/mutations.probe.ts다. 기본 npm test의 test/**/*.test.ts에 포함되지 않는 이름을 유지한다. 실행 명령은 npx tsx --test --test-reporter=tap test/deploy/mutations.probe.ts이며, 다른 시험·npm test·게이트·빌드와 겹치지 않게 단독 실행한다. 제품 원본 바이트를 메모리에 보관하고 한 의미 변이씩 적용해 해당 시험의 not ok/ERR_ASSERTION·실패 종료 코드 1을 요구한 뒤 finally에서 바이트/hash를 복원한다. 강제 중단은 피하고, 중단됐다면 소스 복원 여부부터 확인한다. 타입/문법/import/실행기 오류·timeout은 RED 증거가 아니다. package-boundary는 기본 시험에서 이 실행기가 제외되는 파일명도 검사한다. 실제 tarball/source 결속은 오케스트레이터의 패키징 증거가 필요하다.

review-r1.test.ts는 POST 접수 뒤 조회 실패의 unknown 잠금, queue 만료 시 build 탐색과 정상 대기의 구별, GET 조정, 토큰 원문·base64·URL 표현의 카드 저장 차단, 공개 사용자 이름과 JSON 필드명 오탐을 검사한다. review-r2.test.ts는 자격 교체 뒤 같은 job GET, 과거 원장의 검증된 job 정체 보강, 정상 대기·취소·가상 시계 상한을 확인한다. test/web/deploy-r2.test.ts는 진행 대상 설정 거절·owner의 명시적 unknown 확인 해제·감사·웹 신뢰·늦은 조회에도 이력 보존을 확인한다.

review-r3.test.ts는 실제 confirmHost로 호스트 키를 교체한 뒤 조정/카드/대상 확인/최초 POST의 연결·인증 0, HTTPS origin 변경 잠금, 같은 서버의 자격 교체 조정, 준비 중·마지막 콜백·queue/build 사이의 정체 변경을 검사한다. SSH 공급자의 open만 모의 터널로 대체하고 제품 HTTP 클라이언트와 실제 loopback 모의 Jenkins를 연결한다. 5개 R3 의미 변이를 더해 총 42개 프로브를 단독 실행하며 자식별 상한은 300초(HTTPS 웹 시험 내부 자식 180초)다. 중첩 timeout은 RED가 아니며 비교 제거는 실제 연결/인증 수 단언을 빨갛게 해야 한다.

## 변경 시 주의사항
- NEVER 적용되지 않은·낡은 배포 카드로, 또는 같은 카드로 두 번 보내지 않는다 - 소비는 원자적, 시작 복구도 POST 를 재생하지 않는다
- NEVER 응답이 사라진 POST 를 다시 보내지 않는다 - `unknown` 잠금 뒤 GET 조정(`reconcile`) 또는 owner 의 명시 해제(`releaseUnknown`)만
- NEVER Jenkins 토큰을 금고 ref 밖(DB·감사·카드·run·SSE·URL·query·쿠키·다른 자식)에 두거나 인증 머리 밖으로 내지 않는다
- NEVER 운반 정체가 바뀌었거나 확인할 수 없는데 인증 요청을 보내지 않는다 - `TRANSPORT_IDENTITY_CHANGED`/HOLD
- NEVER AWS·관측 읽기 권한을 배포 권한으로 쓰지 않는다 · 배포 모듈에서 관측·예산 모듈을 직접 import 하지 않는다(`core/hooks.ts` 공급자만)
- NEVER `mutations.probe.ts` 를 `*.test.ts` 로 이름 바꾸거나 다른 시험·게이트와 겹쳐 돌리지 않는다
- 관련: [secrets.md](secrets.md) 금고 일반 · [observe.md](observe.md) SSH 원천 · [web-api.md](web-api.md) 권한 표 · [testing.md](testing.md)
