# ORB-168 개발 설계 — 사람 카드 적용 뒤 Jenkins 실행 요청을 많아야 한 번 보낸다

- 작성일: 2026-11-08
- 작업 사본: D:/orbit-wt/ORB-168
- 확인한 HEAD: 1d0e4fe124d670f49a42887b26eb658ee120f496
- 상태: FIX-168-design.md의 네 가지 교정 반영 후 P1~P4 구현. 실행 증거와 남은 실측 범위는 .lane-report.md 참조.

## 1. 목표와 이번 산출물

프로젝트의 승인권자가 정확한 배포 내용을 보고 카드를 적용하면 Orbit 자체 REST 클라이언트가 고정 Jenkins 작업에 실행 요청을 보낸다. 카드 하나의 POST 시도는 많아야 한 번이다. 접수·머지 승인·Jenkins HTTP 접수는 배포 실행 승인이나 배포 완료를 대신하지 않는다.

설계는 사용자 승인 뒤 FIX-168-design.md의 네 가지 교정을 우선 반영했다. 아래 표의 검증 계약에 따라 P1~P4를 구현하고 실행 결과는 .lane-report.md에 기록한다. 실제 Jenkins 회차 B와 최종 tarball 검증은 별도다. 커밋·push·브랜치·worktree 조작은 하지 않는다.

읽은 근거:

- 레인 폴더의 BRIEF-COMMON.md, BRIEF-168.md 전문.
- D:/orbit/CLAUDE.md 전문과 이 작업 사본의 reference: architecture, testing, web-api, secrets, observe, domain-contract, brains, build-config.
- [이슈 #168](https://github.com/bigbulgogiburger/orbit/issues/168)의 배경·요구 1~10·인수조건.
- UAT40 설계 원문의 F-DEPLOY·F-JENKINS 절. 회사·환경 이름과 실제 주소는 이 문서에 옮기지 않았다.
- 아래의 현행 코드. 결정 원본은 읽기만 했다. D-012의 2026-11-08 개정 내용은 이슈와 BRIEF의 사용자 승인 사항을 근거로 삼는다.

## 2. 구현 전 코드에서 확인한 연결 지점

| 근거 | 현재 동작 | 설계에 미치는 영향 |
|---|---|---|
| src/core/hooks.ts:9,45,74 | deploy 종류 없음. 모르는 종류·필수 검사 누락·검사 예외는 이미 막음 | 기존 거부를 유지하고 deploy에 estop·budget 필수 등록 |
| src/approvals/approvals.ts:145,263,325 | payload 포함 viewHash, 정각 포함 만료, 적용 시 답한 사람의 권한 재검사. apply는 동기 트랜잭션 | 상태기계를 재사용하되 네트워크를 apply 콜백 안에 넣지 않음 |
| src/observe/operations.ts:44,62,77,316 | 적용된 카드 확인, I/O 전 소비 INSERT, 틱에서 실행 | 소비 선례는 따르되 배포 POST를 틱·재시작으로 재생하지 않음 |
| src/observe/template-card.ts | 현재 payload·해시·프로젝트·신원을 재확인 | 배포의 설정·실행 내용도 재계산 |
| src/budget/budget.ts:510 | 알려진 두뇌/observe 종류 외에는 통과. 일반 정책은 hardStop·지표별 검사 | 등록표 외에 실제 deploy 분기와 엄격한 차단 조건 필요 |
| src/budget/ledger.ts:45,126,187,288 | SQL과 isBudgetedRun이 두뇌 또는 refs.observe를 예산 대상으로 셈 | refs.deploy manual run도 SQL·TS 양쪽 예약·정산 대상에 포함 |
| src/heartbeat/gates.ts:80 | 일부 종류 외에는 human 요청이 ESTOP 검사를 우회 | deploy human·auto 모두 ESTOP 검사 |
| src/core/db.ts | BEGIN IMMEDIATE, WAL, synchronous=NORMAL | 소비 유일성과 내구성을 별도로 보장. 배포 소비는 FULL 필요 |
| src/observe/transport.ts, credentials.ts | 고정 호스트 키·SSH 자격·정리. 읽기 옵션에 ClearAllForwardings=yes | 읽기 함수를 그대로 터널로 재사용하지 않음 |
| src/vault/index.ts:40,146,157,164,201 | D-003 금고 전용 OS 도구의 stdin/stdout 사용 | 이 한정 예외를 그대로 사용하고 금고 밖 자식 전달을 금지 |
| src/web/auth.ts, server.ts, router.ts | 세션과 권한은 요청 입구에서 확인, handler에는 세션 객체 전달 | 비동기 배포 준비 후 실제 세션이 살아 있는지 다시 확인할 연결 필요 |
| src/cli/doctor.ts, test/build/egress.test.ts | 통신 코드 위치와 사용자 지정 전송처를 관리 | 새 통신 파일만 허용표에 추가하고 doctor·문서와 맞춤 |

## 3. 선결 조건과 완료 판정의 한계

### 3.1 기존 금고(D-003)
FIX-168-design.md의 승인된 해석을 적용한다. 금고 전용 OS 도구의 stdin/stdout은 D-003의 한정 예외다. app.vault.set/get/delete만 사용하고 ref는 deploy/<targetId>/token·username이다. src/vault/index.ts와 무자식 능력 정보는 변경하지 않는다. 금고 바깥의 두뇌·검사·리뷰·SSH/ASKPASS·터널·정리 자식에는 원문·Basic·복원 가능한 변형 모두 0이어야 한다. 시험은 금고 도구 입력과 모의 Jenkins Authorization의 양성 대조를 나머지 0과 분리한다.

### 3.2 표준 Jenkins API·로컬 git
비활성 대상 초안을 저장하고 금고를 입력한 뒤, 확인·활성화 시 고정 job의 config.xml을 GET하여 sha256만 저장한다. 발급·POST 직전에 다시 읽어 비교하고 읽기/형식/상한 실패는 JOB_CONFIG_UNVERIFIED/HOLD다. Jenkins ExtendedRead 권한 안내를 제공한다. 별도 JSON manifest나 artifact는 필수 조건이 아니다.
카드는 로컬 배포 branch tip의 commit/tree에 묶는다. POST 직전에 tip 일치와 refs/remotes/<remote>/<branch>에 commit이 포함됨을 확인한다. fetch는 하지 않는다. 미포함이면 COMMIT_NOT_ON_REMOTE/HOLD와 "원격에 올라가지 않은 커밋일 수 있어요"를 보인다.
queue→executable.number→build parameters의 ORBIT_DEPLOYMENT_ID·ORBIT_COMMIT 둘을 대조한다. ORBIT_TREE는 전송하지 않는다. lastBuiltRevision.SHA1이 없으면 빌드 커밋 미확인, 다르면 BUILT_OTHER_COMMIT이며 성공으로 올리지 않는다. SUCCESS는 "Jenkins 빌드 성공 · 앱 검증 대기". artifact는 선택이고 미설정은 "앱 검증 미설정". config.xml 밖 script/deps는 확인되지 않는다는 빈틈을 카드에 고정한다.

### 3.3 비용·실측
관측 행동 선례대로 usage 0, costUsd 0, costStatus reported로 정산한다. Jenkins·클라우드 과금은 Orbit 원장 밖이라고 카드·문서에 알린다. 기존 unpriced·unsettled 차단과 refs.deploy 예약/정산은 유지한다. 회차 B는 사용자가 토큰을 넣은 뒤 별도 수행하며 지금은 실측 대기다.

## 4. 모듈 경계와 변경 파일

deploy는 budget·heartbeat·observe를 직접 import하지 않는다. core/hooks의 입장 검사와 두 생산용 공급자를 통해 연결한다. 미등록·조회 실패는 HOLD다.

1. 예산 모듈이 등록하는 배포 budget snapshot: 정책 id/version·창·한도·차단 상태를 반환한다. 실제 검사는 budgetAdmission이 담당한다.
2. 관측 모듈이 등록하는 SSH 원천 조회/터널 열기: 비밀 없는 연결 지문과 이번 배포가 소유한 TunnelHandle을 반환한다. deploy에는 SSH 비밀을 반환하지 않는다.

| 단계 | 파일 | 필요한 변경 |
|---|---|---|
| P1 | src/deploy/types.ts | 대상·파라미터·snapshot·상태·생산용 운반 인터페이스 |
| P1 | src/deploy/store.ts | 모듈 마이그레이션, 대상 CAS, 불변 요청, 소비 원장·상태 전이 |
| P1 | src/deploy/credentials.ts | 기존 D-003 deploy ref, 비밀 있음/없음/확인 불가 |
| P1 | src/deploy/card.ts | 승인 종류, TTL 1200초, 본문·payload·낡음 검사 |
| P1 | src/deploy/jenkins.ts | 고정 POST, queue/build GET, 결과 파싱·상한·고정 오류 |
| P1 | src/deploy/operations.ts, index.ts | 발급·사전 확인·적용·소비·단회 전송·GET 조정과 등록 |
| P1 | src/core/hooks.ts | deploy 종류·필수 목록, 예산 snapshot/SSH 공급자 등록·조회 |
| P1 | src/budget/budget.ts, ledger.ts | 실제 deploy 검사·snapshot 등록, refs.deploy의 SQL/TS 예약·회수·정산 |
| P1 | src/heartbeat/gates.ts | human deploy도 ESTOP 검사. watch/review의 기존 예외 유지 |
| P1 | src/vault/index.ts | 변경 없음. 기존 D-003 API만 사용 |
| P2 | src/deploy/transport.ts | Node HTTPS와 소유한 SSH 터널의 loopback HTTP |
| P2 | src/observe/deploy-tunnel.ts, index.ts | 등록 원천·고정 키·자격으로 터널 공급자 등록 |
| P2 | src/runner/owned-process.ts | 기존 proc 경로를 바꾸지 않고 argv 프로세스의 소유·부모 소실·중단·종료 확인 |
| P3 | src/web/api/deploy.ts, src/web/routes.ts | 대상/금고/카드/적용/상태/GET 조정 API와 import 등록 |
| P3 | src/web/server.ts, router.ts | Ctx의 생산용 세션 재확인 콜백. 배포 전 현재 Sessions를 재검사 |
| P3 | ui/src/components/deploy.tsx | 대상·금고·카드 발급·배포 상태 화면 조각 |
| P3 | ui/src/pages/projects.tsx, work.tsx, repo.tsx, approvals.tsx | 프로젝트 설정·일감·저장소·승인 화면에 연결 |
| P3 | ui/src/lib/types.ts, web/**, web/.build-stamp | 비밀 없는 DTO, 화면 빌드와 도장 |
| P4 | src/deploy/service.ts, src/daemon/index.ts, src/daemon/daemon.ts | 자리 잠금 뒤 일반 run 회수 전 복구. POST 재전송 없음 |
| P4 | src/cli/doctor.ts | 운반·origin·금고 ref 상태·막힘. 연결 시험 없음 |
| P4 | docs/planning/spec-v0.6.md, README.md, .claude/docs/reference/{architecture,web-api,secrets,observe,testing}.md | 실제 구현·제약과 문서 일치 |
| P1~P4 | test/deploy/**, test/web/deploy.test.ts, test/doctor/doctor.test.ts, test/build/{egress,package}.test.ts, test/core/hooks.test.ts, test/budget/budget.test.ts, test/heartbeat/gates.test.ts | 인수조건·회귀·위반 주입 |

approvals/approvals.ts·kinds.ts와 기존 금고 입력 화면은 선례로 재사용한다. 동기 승인 API를 비동기로 전면 변경하거나 기존 관측 행동을 리팩터링하지 않는다. 보호 파일 decisions.md·CLAUDE.md·docs/data-boundary/**는 변경하지 않는다.

## 5. 대상·불변 요청·카드

### 대상 설정

대상은 비활성 연결 초안→금고 입력→표준 config.xml 확인·활성화 순서다. 초안 저장만으로 발급/배포를 허용하지 않는다.

프로젝트마다 여러 대상을 둘 수 있다. 저장 항목은 targetId·projectId·이름·version·enabled·Jenkins base/context·job 경로·운반·파라미터 허용표·선택 artifact·job 설정 hash·credentialRef·credentialRevision이다. 변경은 version CAS이고, 삭제는 이력 보존을 위해 비활성화로 한다.

HTTPS는 https 주소만 받는다. SSH는 sourceId·원천 연결/호스트 키 지문·고정 원격 bind·context를 받는다. 첫 구현의 원격 bind는 원격 호스트의 loopback으로 제한한다. URL 자격·query·fragment·우회 인증 옵션은 거절한다. targetHash는 운반·원천 지문·job·파라미터 규칙·선택 artifact·job 설정 hash·자격 revision을 정해진 키 순서로 묶는다. 토큰 값의 hash는 저장하지 않는다.

job 경로 조각을 각각 검증·인코딩한다. 폴더 job은 /job/<folder>/job/<job> 형태다. 빈 조각·점 경로·encoded slash·제어 문자·query 삽입은 거절한다. 자유 URL이나 실행 스크립트를 받지 않는다.

사용자 파라미터 규칙은 고정 문자열·제한된 enum·길이 제한 문자열·범위 있는 정수다. commit/tree는 Git에서 고정하며 ORBIT_COMMIT은 예약값으로 넣는다. 사용자 정규식이나 셸 해석을 추가하지 않는다. 모르는 이름·빠진 필수 값·예약값 덮어쓰기를 거절한다. 비밀 없는 전체 값이 본문 상한을 넘으면 발급을 거절하며, 잘라 보여 준 카드로 실행하지 않는다.

### 불변 요청과 화면 묶음

deploymentId는 카드 발급 전에 만든다. job에 ORBIT_DEPLOYMENT_ID·ORBIT_COMMIT 예약 파라미터 계약을 요구하고 사용자 덮어쓰기를 막는다. 실제 POST의 모든 파라미터가 발급 때부터 고정된다.

본문에는 대상·전체 파라미터·commit/tree·이유·미검증 증거·빈틈을 표시한다. payload와 불변 intent에는 다음을 묶는다.

- 프로젝트·targetId·repo identity·branch/remote·고정 commit/tree.
- 파라미터 전문, deploymentId, 대상 version·credentialRevision·job config.xml·SSH 원천 지문을 포함한 targetHash.
- 이유·증거 문자열. 제공된 증거는 검증된 검사/리뷰/머지 결과로 승격하지 않으며 누락도 본문에 표시한다. 머지와 배포 승인이 별개라는 설명.
- 정책 id/version/창을 정렬한 budgetRevision, TTL 1200초, 단회 소비, 실패/불명/완료 관측 조건.

subjectKey는 deploymentId로 고정한다. payload는 불변 요청 행과 대조하고 approvalViewHash도 재계산한다. 최신 card version만 사용하며 deploymentId가 소비 원장의 PK여서 같은 intent를 새 version으로 재실행할 수 없다. 별도 발급은 새 요청·카드를 만들고 target에 불명 실행이 있으면 실행을 막는다.

발급은 canApprove를 요구하고 POST를 보내지 않는다. 누락된 증거는 빈틈으로 보이되 commit/tree·운반 신뢰·job 설정 hash 등 실행 필수값이 모르면 적용/전송을 막는다. 가변 branch·사용자 evidence 문자열을 검증된 사실로 쓰지 않는다. git 읽기는 기존 비동기/일꾼 경로를 쓰고 fetch·clone은 하지 않는다.

## 6. 적용·소비·재시작

기존 answer API는 답만 접수한다. deploy의 동기 apply 콜백은 로컬 낡음·신원을 검사하고 승인 기록만 확정한다. 네트워크나 전송 예약을 그 콜백에 넣지 않는다.

화면의 “적용하고 배포 요청”은 POST /api/deploy/cards/:id/apply를 사용하며 순서는 다음과 같다.

1. 세션의 사람·실제 카드 projectId·version·seenViewHash를 확인한다. body actor/project는 신원 근거가 아니다.
2. 이미 소비된 카드/intent는 현재 권한 확인 후 기존 deploymentId와 상태를 반환한다. 자격 조회·터널·POST는 추가로 시작하지 않는다.
3. 현재 카드·답한 사람/적용하는 사람의 권한·신원·TTL·최신 version·불변 요청·targetHash·budgetRevision·입장을 검사한다. 기존 금고로 운반을 열고 표준 config.xml hash와 로컬 branch/remote-tracking commit/tree를 확인한다.
4. 비동기 준비 뒤 BEGIN IMMEDIATE 안에서 로컬 조건을 다시 읽는다. answered이면 applyApproval을 호출한다. applied여도 그 공통 함수의 빠른 반환에 기대지 않고 같은 조건을 재검사한다. 확인된 웹 세션의 applied approve만 인정한다.
5. 같은 트랜잭션에서 예산 run 예약·유일한 소비 INSERT·감사를 확정한다. 경쟁에서 진 요청은 기존 원장을 반환하고 자기 터널을 정리한다. 트랜잭션 안에 네트워크는 없다.
6. COMMIT 성공 뒤 HTTP 전송 함수에서 세션 생존·현재 권한·신선도·ESTOP·예산·shutdown·사전 확인 snapshot의 설정 묶음을 마지막 검사한다. branch tip과 로컬 remote-tracking ref의 commit 포함 여부도 동기 Git 읽기로 다시 검사한다. 이 검사와 요청 시작 사이에 await를 넣지 않는다. 추가 준비를 기다렸다면 다시 검사한다.
7. 고정 파라미터로 POST 한 번을 보내고 그 queue/build만 GET으로 추적한다. 응답/오류와 무관하게 소비를 전송 대기열로 되돌리지 않는다. finally에서 운반을 닫고 run을 정산한다.

세션 재확인은 웹 입구가 소유한 Sessions.get으로 같은 세션의 생존·사람을 확인하는 콜백으로 제공한다. 배포 API에서 콜백이 없으면 실행하지 않는다. 승인권한은 snapshot c.person 대신 현재 getPerson/canApprove로 재검사한다. 준비 중 로그아웃·세션 만료·권한 회수도 POST를 막는다. 세션 객체나 쿠키를 원장에 저장하지 않는다.

일반 /api/approvals/:id/apply를 직접 호출하면 승인 기록만 적용되며 POST 0이다. 전용 적용 API가 그 카드를 나중에 실행할 때도 동일한 소비/재검사를 거친다. 이를 숨은 틱 전송으로 보완하지 않는다.

### 영속 원장

모듈별 migrate에 deploy_targets·deploy_intents·deployments를 추가한다. 기존 마이그레이션은 수정하지 않는다.

deployments에는 deploymentId(불변 intent의 id) PK, approvalId UNIQUE, (cardId,version) UNIQUE, targetId와 unresolved 색인 열, JSON 상태를 둔다. JSON에는 project·actor·card/version·viewHash/targetHash·jobIdentity·transportIdentity·runId/bootId·attempts=1·queue/build·상태/고정 이유·생성/갱신 시각을 둔다. answerer와 budgetRevision은 연결된 승인/intent에서 확인한다. unresolved 행의 targetId에 UNIQUE 부분 색인을 두어 대기/실행/불명 배포가 겹치지 않게 한다. 감사는 식별자·검사 결과·상태만 남긴다.

attempts=1은 “한 번 전송할 권리를 소비했다”는 뜻이며 실제 HTTP 관측 수와 같지 않다. 소비 직후 사망하면 실제 POST는 0일 수 있다. 전송 여부를 나타내는 별도 확정 플래그는 두지 않으며, 재시작 복구는 unknown으로 처리한다.

소비 전에 해당 DB 연결의 synchronous=FULL을 트랜잭션 밖에서 설정·확인한다. 이미 바깥 트랜잭션 안이거나 설정 실패면 실행하지 않는다. durable COMMIT보다 POST가 앞설 수 없게 한다. 저장 장치 고장·DB 과거 사본 복원까지 네트워크 단회 보장이라고 주장하지 않는다.

| 상황 | 기록과 다음 동작 |
|---|---|
| 소비 전 검증/입장 거절 | POST 0, 이유 표시. 다음 요청도 모든 조건 재검사 |
| 소비 뒤 미전송이 확실한 조건 거절 | held, 전송 0을 확인한 이유. 소비를 복구하지 않음 |
| 소비 뒤 사망, 전송 여부 미확인 | unknown/HOLD, 재전송 없음 |
| POST 응답 소실·timeout·5xx·올바른 Location 없음 | unknown/HOLD, GET 조정만 허용 |
| POST 접수 뒤 queue/build 조회의 401·403·연결/형식 실패 | unknown/HOLD, 대상 unresolved 잠금 유지. 새 카드의 POST도 막고 GET 조정만 허용 |
| 동일 카드·두 탭·재시작 후 재요청 | 기존 원장, 추가 POST 0 |
| queue/build 확인 | 같은 deploymentId에 연결해 대기/실행/결과로 전이 |

새 데몬은 이전 boot의 진행 행을 unknown으로 표시하고 POST를 재생하지 않는다. 사람이 조정을 누르면 한도 있는 GET만 한다. queueId가 없으면 queue/최근 build에서 deploymentId·job·commit·전체 파라미터가 맞는 유일한 후보만 연결한다. queue 404이면 해당 job의 최근 build 최대 20개에서 deploymentId·commit·기존 queueId가 같은 유일한 후보를 찾는다. queue 200·executable 없음·미취소는 정상 대기이므로 탐색하지 않고 한도 안에서 계속 폴링한다. cancelled=true는 aborted로 닫고 잠금을 푼다. 대기 상한이나 후보 없음·여러 개·자료 만료·불완전 응답은 unknown과 잠금을 유지한다. 실행과 GET 조정 모두 같은 규칙이며 다른 성공 build로 메우지 않는다.

GET 조정의 jobIdentity는 소비 때 고정한 대상 id·프로젝트·endpoint origin·context를 포함한 job 경로·운반 종류·SSH sourceId다. 별도 transportIdentity는 HTTPS origin(scheme/host/port), 또는 SSH sourceId·프로젝트·SSH 실행 경로·연결 peer(host/port/user)·확인한 호스트 키/지문·원격 loopback 포트의 해시다. SSH alias는 고정 연결을 입증하지 못하므로 HOLD다. credentialRevision·token·Jenkins username·SSH auth/금고 판·version·enabled·로그 설정은 운반 정체에서 제외한다. POST 신선도에는 기존 전체 targetHash를 그대로 쓴다.

대상 확인에서 운반 정체를 고정하고 카드와 소비 기록에 이어 저장한다. 연결 전·금고 조회 뒤·터널 준비 뒤와 각 인증 요청의 마지막 동기 콜백 뒤에 현재 DB/원천 정체를 다시 비교한다. 이미 바뀌었으면 실제 연결·인증 요청 0, 전송 직전 바뀌었으면 인증 요청 0이다. config GET(대상 확인/카드 발급)·POST·queue/build GET·조정에 같은 경계를 적용한다. 다른 키를 관측 화면에서 확인해도 기존 배포의 정체는 바뀌지 않는다. TRANSPORT_IDENTITY_CHANGED/HOLD와 한국어 안내를 반환하고 결과 모름 잠금을 유지한다. API의 transportIdentityChanged와 화면이 조정 불가를 알린다.

진행/불명 배포가 있으면 대상 설정 저장은 원자적으로 막고, 같은 운반 정체에서 사용자 이름·토큰 교체와 대상 확인은 허용한다. 이전 행에 job/transportIdentity가 없으면 자격 변경 전의 전체 targetHash가 승인 당시와 같을 때만 정체를 보강하며, 늦은 쓰기도 이미 저장한 정체를 보존한다. 과거 정체가 확인되지 않으면 GET하지 않으며 전체 owner의 명시적 결과 모름 확인 해제만 가능하다. 해제 후 새 운반으로 배포하려면 연결 설정을 명시적으로 저장하고 대상을 다시 확인해 새 카드를 받는다.

전체 owner는 unknown 행의 본 시각(seenUpdatedAt)과 acknowledgeUnknown=true를 보내 “결과 모름으로 확인하고 잠금 풀기”를 할 수 있다. 현재 웹 세션·CSRF·Origin·Host·owner를 검사하고 Jenkins에는 요청하지 않는다. 행은 unknown/OWNER_ACKNOWLEDGED_UNKNOWN, lockReleased(by/at), unresolved=0으로 남기며 deploy.lock.release 감사를 기록한다. 기존 카드를 재전송하지 않고 새 배포에는 새 카드가 필요하다. 늦은 조회 기록도 원자적으로 해제 표식을 보존하여 unknown 이력과 잠금 0을 뒤집지 못한다.

## 7. 입장·예산 예약과 정산

REQUIRED_ADMISSIONS.deploy = [estop, budget]로 한다. 실제 budgetAdmission과 ESTOP 함수가 deploy human·auto를 검사한다. 기존의 모르는 kind 거절도 유지한다. auto 요청 검사 통과가 자동 배포 허용을 뜻하지는 않는다. 승인된 카드 없이 실행하는 worker는 없다.

- 정책 없음, 유효 한도 0, hard 사건/한도 도달, unpriced, unsettled, 필수 검사 누락/예외는 차단한다. deploy의 unpriced·unsettled 차단은 일반 검사에서 특정 지표에만 적용하던 통과 경로로 빠지지 않게 별도 검사한다.
- budgetRevision은 관련 global/project 정책 목록·id/version·한도·unlimited·hardStop·창의 정렬된 hash다. 정책 추가/삭제·한도 변경·창 변경도 낡음이다. 현재 사용량은 별도 재검사한다.
- 소비와 같은 BEGIN IMMEDIATE 안에서 startRun(kind=manual, refs.deploy=true, approvalId, deploymentId, commit/tree)을 예약한다. 필요 없는 가짜 agent/brain을 만들지 않는다.
- refs.deploy를 isBudgetedRun과 BUDGETED_SQL 양쪽에 넣는다. 진행·미정산·회수된 run이 예산에 잡히고 마지막 검사의 runId는 자기 예약만 제외한다. 다른 target 두 개가 남은 실행 한도를 함께 넘을 수 없다.
- 횟수는 예약/정산 1건, wall_ms는 실제 경과 시간, 모델 토큰은 두뇌 미호출이 확인되므로 0이다. 관측 행동 선례대로 costUsd=0, costStatus=reported다. Jenkins/클라우드 원격 과금은 Orbit 원장 밖이다.
- 소비 뒤 전송 불명은 held다. 비용은 reported 0으로 정산하며 결과 불명과 비용을 혼동하지 않는다.

ESTOP이 이미 전송된 요청이나 원격 빌드를 취소한다고 약속하지 않는다. 마지막 확인 뒤의 외부 상태 변경까지 HTTP와 원자적으로 묶을 수는 없다. 시험은 마지막 비동기 준비가 끝난 뒤 전송 직전에 재검사하는 경계를 증명한다.

## 8. Jenkins REST 계약

[공식 Remote Access API](https://www.jenkins.io/doc/book/using/remote-access-api/)의 parameterized job POST와 [스크립트 인증](https://www.jenkins.io/doc/book/system-administration/authenticating-scripted-clients/)의 username/API token Basic을 사용한다. 첫 요청부터 인증 헤더를 보낸다. [CSRF 문서](https://www.jenkins.io/doc/book/security/csrf-protection/)의 API 토큰 인증 예외를 사용하며 비밀번호·쿠키·crumb fallback이나 CSRF 끄기 옵션은 추가하지 않는다.

| 단계 | 요청/해석 | 제한 |
|---|---|---|
| 사전 확인 | 고정 job config.xml GET, 로컬 branch/remote ref | 읽기 실패·hash 변경·commit 미포함은 HOLD |
| 실행 | POST <base>/job/<job>/buildWithParameters, form-urlencoded 전체 파라미터 | 201과 유효한 queue Location 기대. 자동 재시도 0 |
| queue | GET <base>/queue/item/<id>/api/json | id·취소·executable.number/url의 고정 job 검증 |
| build | GET <base>/job/<job>/<number>/api/json | queueId·number·deploymentId·실제 파라미터·building·result 검증 |
| 결과 자료 | 선택한 경우 해당 build의 고정 artifact GET | 미설정은 앱 검증 미설정 |

Authorization은 메모리의 HTTP 헤더로만 조립한다. request 객체·응답 헤더 전체·body·Error/cause/stack을 직렬화하지 않는다. 오류는 상태와 고정 코드로 바꾼다. 401은 AUTH_REJECTED, 403은 PERMISSION_DENIED_OR_TOKEN_REVOKED로 구분하되 403 하나로 철회를 확정하지 않는다. POST 자체의 인증 거절과 접수 뒤 조회의 인증 실패를 구별하며, 후자는 실행 결과를 모르므로 unknown과 대상 잠금을 유지한다. 자동 재인증·POST·GET 재시도는 0이고 사람이 누르는 GET 조정은 별도다.

Location·executable.url은 origin/context/job/id 검증 뒤 경로를 재구성한다. URL 자격·job 탈출·예상하지 않은 query를 거절한다. 모든 3xx를 거절하여 자동 redirect를 없앤다. 다른 origin으로 인증을 보내지 않는다.

상한은 HTTP 한 요청 10초·응답 256KiB, Jenkins 클라이언트별 GET 총 120회 또는 생성부터 600초 중 먼저 도달하는 쪽이다. 폴링 반복 사이 간격은 2초, SSH 준비는 20초, 감독 자식 최대 수명은 660초다. 사전 확인·queue·build·결과 자료·조정도 각 작업의 총 GET 한도에 포함한다. GET 오류도 횟수/시간에 센다. 인증·TLS·URL 신뢰 실패는 즉시 멈춘다. 수치는 첫 구현에서 고정이며 B의 capacity/D0 측정은 별도다.

201/Location과 queue/build JSON 형식·실제 파라미터 노출은 모의 시험의 제품 계약이다. 실제 설치 API/job이 이를 제공하는지는 B 전에 확인한다. 공식 문서가 설치 환경 검증은 아니다.

| 원격 결과 | 제품 표시 |
|---|---|
| queue 대기 / building=true | 대기 / 실행 중 |
| FAILURE | 실패, JENKINS_FAILURE |
| ABORTED / queue cancelled | 중단, JENKINS_ABORTED / QUEUE_CANCELLED |
| SUCCESS + 같은 deploymentId·파라미터·commit SHA | Jenkins 빌드 성공. 로컬 tree에 묶이며 앱 검증 상태 별도 |
| 결과 누락·UNSTABLE·NOT_BUILT·다른 SHA·상한 | 실패 또는 unknown과 구체적 이유. SUCCESS 승격 없음 |

SUCCESS와 lastBuiltRevision.SHA1 일치를 확인하면 "Jenkins 빌드 성공 · 앱 검증 대기"다. SHA 자료가 없으면 "빌드 커밋 미확인"으로 두고 성공으로 올리지 않는다. 선택 artifact가 없으면 "앱 검증 미설정"을 별도로 표시한다. config.xml 밖 script/deps 자체의 현재 내용은 확인되지 않는다.

## 9. 운반과 비밀 경계

### HTTPS

전용 Node HTTPS는 rejectUnauthorized=true와 기본 CA/호스트 이름 검증을 유지한다. 환경의 NODE_TLS_REJECT_UNAUTHORIZED=0에도 검증이 꺼지지 않게 명시한다. insecure·allowPlainHttp·임의 Agent·checkServerIdentity 우회 입력은 없다. 전송과 조회에 같은 정책을 쓴다. 자체 서명/호스트 불일치는 거절한다. 신뢰 저장소 구성이 필요해도 검증 끄기로 대체하지 않는다.

### SSH 터널

관측 공급자는 같은 프로젝트의 등록 SSH 원천만 받는다. 연결·고정 키·자격 revision을 snapshot으로 묶고 열기 직전에 재검사한다. 별도 hooks identity는 자격을 제외한 연결 peer·SSH 실행 경로·고정 키/지문만 해시하여 소비 당시 서버와 비교한다. deploy는 관측을 직접 import하지 않는다. 첫 구현은 명시적 host/port/user가 있는 원천만 사용한다. SSH config alias를 고정 연결로 확인할 수 없으면 HOLD이며 ProxyCommand 등을 몰래 실행하지 않는다.

형태는 ssh -N -L 127.0.0.1:<임시포트>:<고정 원격 loopback bind>다. 셸·원격 명령·curl을 호출하지 않는다. -F none, StrictHostKeyChecking=yes, 전용 known_hosts/HostKeyAlias, GlobalKnownHostsFile=none, ExitOnForwardFailure=yes, ForwardAgent=no, ForwardX11=no, PermitLocalCommand=no, ControlMaster=no, ControlPath=none을 고정한다. 읽기용 ClearAllForwardings=yes는 -L을 지울 수 있으므로 복사하지 않는다.

SSH 자격은 원천의 기존 agent·개인 키·일회용 ASKPASS로만 준비한다. 이는 SSH 자격의 기존 경계이며 Jenkins 토큰 예외가 아니다. token·Basic 값은 SSH·ASKPASS·ACL·정리 자식의 env/argv/stdin/IPC에 넣지 않는다.

등록 원천의 서버 계정이 포워딩을 금지하면 TUNNEL_FORWARDING_DENIED/HOLD다. 읽기 전용 계정의 제한을 완화하거나 다른 계정·사람이 띄운 터널로 자동 전환하지 않는다. B에는 사용자가 별도로 등록한 포워딩 가능 원천과 신뢰 확인이 필요하다.

포트 예약 뒤 bind 경쟁이 나면 실패로 닫는다. 기존 포트의 HTTP 응답만 보고 터널로 인정하지 않는다. 소유한 SSH 프로세스의 인증·forward 성립을 확인한 뒤 TunnelHandle을 반환한다. 물리 HTTP 목적지는 이 handle이 소유한 literal 127.0.0.1:port뿐이다.

카드/hash에는 논리 Jenkins origin/context·원격 bind·원천 지문을 고정하고, 임시 포트는 실행 handle에만 둔다. Location의 논리 origin과 해당 handle의 물리 origin 사이에 한 가지 명시적 변환만 허용한다. 다른 origin·이전 배포 포트로 재접속하지 않는다.

터널은 이번 사전 확인·POST·한도 있는 GET 동안만 산다. 성공·실패·인증 거절·소실·timeout·취소·shutdown의 finally에서 닫고 프로세스 종료/포트 해제를 확인한다. Windows는 기존 작업 개체 인프라로 소유권을 묶고 상자 실패 때 무보호 실행으로 내려가지 않는다. POSIX는 소유 프로세스/그룹의 종료를 확인한다. 부모 사망도 감시하는 소유 실행기로 수명을 제한하고 실제 종료 시험을 한다. 종료 확인 실패는 CLEANUP_UNCONFIRMED/HOLD와 경고다.

### 저장·출력

DB에는 deploy/<targetId>/token·username ref와 자격 revision만 남긴다. 공개 목록에는 존재 상태만 보인다. 입력은 이 두 field만 받고 크기·빈 값·NUL/CR/LF를 검사하며 username의 콜론도 거절한다. 실패 원문·Authorization·쿠키·crumb·로그인 링크·원격 출력은 감사/화면에 반사하지 않는다.

token 원문·base64(token)·username:token·base64(username:token)와 각각의 URL 인코딩·JSON escape 변형도 가림 대상으로 삼는다. 기본은 원격 문자열을 저장하지 않는 것이다. 카드 차단은 intent의 문자열 값만 검사하고 JSON 필드명은 검사하지 않는다. 사용자 이름은 공개 값이므로 차단 목록에서 제외하되 로그 가림에는 남긴다. 파라미터·이유·증거 등에 토큰이나 파생 표현이 섞이면 저장 전 SECRET_IN_CARD로 거절한다. 메신저에는 카드 본문·파라미터를 보내지 않는다.

## 10. API와 화면

새 API도 기존 소켓·세션·Host·CSRF·Origin·Sec-Fetch-Site·JSON Content-Type 검사를 통과한다. 저장된 대상/카드의 projectId로 권한을 검사한다. 대상·금고 변경은 **전체 owner**만 허용한다.

| API | 권한·효과 |
|---|---|
| GET /api/deploy/targets?projectId=... | 같은 프로젝트 공개 설정·자격 상태. 전체 owner는 전체 조회 |
| POST /api/deploy/targets | 전체 owner, 비활성 연결 초안 등록 |
| POST /api/deploy/targets/:id/verify | 전체 owner, 금고 입력 뒤 config.xml GET/hash 고정·사용 |
| PATCH /api/deploy/targets/:id | 전체 owner, version CAS·비활성화 |
| PUT /api/deploy/targets/:id/secret | 전체 owner, field/value만 허용·기존 금고 사용 |
| DELETE /api/deploy/targets/:id/secret?field=... | 전체 owner, 자격 revision 변경·기존 카드 낡음 |
| POST /api/deploy/targets/:id/cards | canApprove. repo/work의 같은 프로젝트 확인, 전송 없음 |
| GET /api/approvals/:id, 기존 answer | 기존 읽기/접수. deploy 공개 자료만 |
| POST /api/deploy/cards/:id/apply | canApprove, version/seenViewHash 필수. 적용·소비·전송 |
| GET /api/deploy/deployments?projectId=..., /:id | 같은 프로젝트 구성원에게 비밀 없는 원장/상태 |
| POST /api/deploy/deployments/:id/reconcile | canApprove, 기존 실행의 GET 조정만 |
| POST /api/deploy/deployments/:id/release-lock | 전체 owner, acknowledgeUnknown=true·seenUpdatedAt·현재 웹 세션. unknown 이력 유지·로컬 잠금 해제·감사만 |

전송/폴링은 trackBackground로 추적하고 종료 시 shutdown·정리·drain을 거쳐 DB보다 먼저 끝낸다. 적용 API는 기존 라우터의 HTTP 200 응답으로 Deployment(id·현재 상태 포함)를 반환한다. 응답 자체를 배포 성공으로 보지 않는다. 세션 재검사는 실제 POST 시작까지 유지한다. 브라우저 연결이 끊겨도 새 작업을 만들지 않는다. SSE deploy 알림에는 id/projectId만 싣고 화면이 API로 다시 읽는다.

프로젝트 상세 설정에 “배포 대상”을 두고 전체 owner만 변경/금고 입력을 보게 한다. 일감·저장소의 canApprove 사용자에게 “배포 카드 받기”를 제공한다. 여러 target/repo는 사용자가 선택하고 서버가 고정 identity·commit/tree를 확인한다.

승인 화면은 파라미터 전문·신선도·빈틈·남은 기한과 “적용하고 배포 요청”을 보인다. 거절/보류에는 실행이 없다. 중복 클릭 방지는 편의 기능이고 단회 보장의 근거는 DB다. 일반 승인 API로만 적용된 카드에는 전용 배포 동작이 아직 필요함을 표시한다.

대기·실행·성공·실패·중단·모름, “빌드 성공 · 앱 검증 대기”, “실측 대기”를 구별한다. 불명 상태에는 재배포 대신 “상태 다시 확인”만 제공한다.

토큰 입력은 기존 금고 화면처럼 password·저장 직전 입력 상태 비우기·성공/취소 뒤 비우기를 따른다. 응답은 있음/없음/확인 불가만 온다. localStorage·sessionStorage·URL·로그·오류에 값을 보관하지 않는다. ObserveSecrets를 일반화하는 리팩터링은 하지 않는다.

## 11. 시험과 인수조건 대응

새 시험은 node:test·assert/strict, 임시 ORBIT_HOME·파일 SQLite·기존 createMemoryVault·시험 모의 Jenkins/SSH만 사용한다. 실제 금고·토큰·Jenkins·SSH·AWS는 호출하지 않는다.

모의 HTTP 서버/집계기는 test/deploy/helpers.ts에만 둔다. 생산용 DeploymentTransport 인터페이스의 시험 구현을 주입하고 같은 URL·소비·신선도 규칙을 거친다. testMode·skipTls·barrier·fault endpoint·새 injectTool 같은 시험 전용 제품 API는 만들지 않는다.

다음 표는 검증 계약이다. 실제 실행 파일·건수와 별도 실측 범위는 §15와 .lane-report.md에 구분한다.

| 인수조건 | 시험 파일·단언 |
|---|---|
| 권한 | test/web/deploy.test.ts, test/deploy/cards.test.ts: approver/전체 owner 양성 대조, viewer·다른 프로젝트·만료/준비 중 폐기 세션·body actor 위조·권한 회수·메신저 거절, POST 0 |
| 웹 신뢰 | web/deploy.test.ts: CSRF·Origin·Host·Sec-Fetch-Site·세션·JSON 거부. 일반 승인/전용 적용 모두 검사 |
| 카드 | cards.test.ts: 접수만 0, TTL 1199/1200초, viewHash/version/payload/commit/tree/원격 해시·대상/자격/예산 revision 변경이면 POST 0 |
| 단회 소비 | test/deploy/core.test.ts: 동시 2개·정상 API 두 탭·순차 중복·독립 DB 연결/프로세스·재시작 뒤 동일 카드의 실제 POST 총수 <=1 |
| 소실/복구 | test/deploy/core.test.ts: 서버가 POST를 센 뒤 연결 종료, unknown/HOLD·추가 POST 0. 정확한 상관관계가 있는 GET만 복구 |
| 소비 후 crash | test/deploy/persistence.test.ts와 test/deploy/fixtures 별도 실행기: 소비 뒤 미전송/전송 직후 사망·재시작해도 총 POST 0/1. 제품 fault API 없음 |
| 토큰 0 | test/deploy/secrets.test.ts: set/get/실패·원격 반사·오류·자식 입력. 금고 OS 도구·Authorization 양성 대조와 나머지 0을 분리 |
| 운반 | test/deploy/transport.test.ts: 실제 loopback 모의 서버, 비루프백 http·URL 자격·동일/다른 origin redirect 거절. 자체 서명·호스트 불일치·TLS 비검증 환경에도 실패 |
| SSH 수명 | test/deploy/tunnel.test.ts: 고정 키·source project·변경 지문·bind 경쟁·ASKPASS·종료. 성공/실패/401/소실/timeout/shutdown/부모 사망 뒤 해당 프로세스/포트 0 |
| 입장 | test/deploy/admission.test.ts, test/core/hooks.test.ts: 실제 estop/budget 등록, human/auto, 검사 누락·예외·알 수 없는 종류 거절 |
| 예산 | admission.test.ts, test/budget/budget.test.ts: unset·0·hard·unpriced·unsettled·준비 중 변경, refs.deploy SQL/TS 일치·동시 한도·자기 run 제외·정산 1회 |
| Jenkins | test/deploy/core.test.ts: Location→queue→특정 build→결과 자료. 다른 job/build SUCCESS·queueId 불일치·다른 SHA는 성공 아님. FAILURE/ABORTED/401/403/unknown·상한 구별 |
| 화면 | test/web/ui-bundle.test.ts, web/deploy.test.ts: 실제 DTO/권한/파라미터 전문/상태/금고 폼. 구현 시 모의 환경 화면 확인, 소스 문자열 검사만으로 화면 PASS 선언 금지 |
| doctor/꾸러미 | test/doctor/doctor.test.ts, test/deploy/package-boundary.test.ts, test/build/{egress,package}.test.ts: 사용자 대상 표시·값/연결 호출 0·런타임 의존성 0·새 시험용 제품 hook/서버/fixture 없음 |
| 문서·실측 | P4 문서 대조·오케스트레이터의 보호 문서 반영. 실제 B 전 실측 대기, 실측 전 실측 대기 |

비밀 시험은 시험 안에서 고른 표지 값과 username:token/Basic·base64·URL/JSON 변형을 검사한다. DB 본체·WAL·SHM 존재 목록을 기록하고 열린 시점과 checkpoint/close 뒤 파일 바이트를 검사한다. 승인 payload·감사·run·SSE·응답·UI·stdout/stderr·Error/cause·자식 env/argv/stdin/IPC·지시문도 검사한다. 검사 못 한 면은 누락으로 실패시킨다.

양성 대조는 같은 탐지기에 표지 값을 넣어 검출을 확인한다. 금고 전용 OS 도구 stdin/stdout과 모의 Jenkins Authorization만 허용한다. 다른 자식 env/argv/stdin/IPC·제품 기록·응답·오류에는 원문/Basic/인코딩 변형이 0이어야 한다. 금고 조회 stdout은 D-003 경계이고 공개 로그로 복사하지 않는다.

UAT의 S01은 토큰이 자식 입력·제품 기록·출력으로 전달되지 않는다는 검사다. local S02는 같은 사용자 권한의 프로세스가 로컬 파일을 읽거나 DPAPI를 쓸 수 있는 한계를, 실제 비밀 없이 읽기 가능/복호화 가능 여부만으로 확인하는 별도 검사다. S01 통과를 로컬 파일 격리나 같은 OS 사용자의 접근 차단으로 확대하지 않는다. 둘 다 실제 B에서 미실행이면 미실행으로 남긴다.

POST 수는 queue/build 수 대신 서버의 실제 method/path/deploymentId별 수로 센다. queue가 중복을 합쳐도 요청 수를 숨기지 못하는 대조를 둔다. B도 Authorization/Cookie/crumb/body 비밀을 남기지 않는 독립 집계가 필요하며 자료가 없으면 BLOCKED다.

이슈 요구 번호의 연결은 1=대상/금고, 2=운반, 3=카드, 4=단회 소비, 5=입장/예산, 6=Jenkins 추적, 7=비밀 없는 원장/감사, 8=doctor/공개 경계표 제안, 9=API/화면, 10=시험 이음매/꾸러미 검사다. 위 표의 자동 시험과 P4 문서 대조를 같은 source/tree에 묶고, B의 실제 측정 결과는 별도로 기록한다.

## 12. 위반 주입 프로브

표식은 **보호하는 실제 코드 줄**에 단다. 문서의 표식만으로 완료가 아니다. test/deploy/mutations.probe.ts에 42개 의미 변이를 두고, 지정 시험의 not ok/ERR_ASSERTION과 원본 바이트 hash 복원을 확인한다. 실행 로그가 최종 증거이며 아래 표는 검증 계약이다.

| 묶음 | 구현 위치/표식 | 약화 사본 | 실패해야 할 단언 |
|---|---|---|---|
| 권한 | deploy/card.ts / GUARD:deploy-auth | 현재 권한 검사 통과 처리 | core.test.ts: 권한 없는 사람 거절·POST 0 |
| 전체 owner | deploy/store.ts / GUARD:deploy-owner | 전체 owner 검사 통과 처리 | web/deploy.test.ts: 프로젝트 owner의 대상/금고 변경 403 |
| 세션 | web/api/deploy.ts / GUARD:deploy-session | 비동기 준비 뒤 세션 생존 검사 생략 | web/deploy.test.ts: 준비 중 로그아웃 뒤 POST 0 |
| 카드 | deploy/card.ts / GUARD:deploy-view | 재계산 payload/viewHash·최신 version 대조 중 하나 제거 | cards.test.ts: 타입은 맞는 payload/구판 변조 거절·POST 0 |
| 신선도 | deploy/card.ts / GUARD:deploy-fresh | 정각 기한 또는 target/budgetRevision 비교 통과 처리 | cards.test.ts: TTL 정각·설정/정책 변경 거절 |
| 원격 ref | deploy/card.ts / GUARD:deploy-remote-ref | 마지막 remote-tracking 포함 검사 생략 | git.test.ts: 소비 뒤 원격 ref 삭제 시 실제 POST 0 |
| 단회 | deploy/operations.ts / GUARD:deploy-consume | 소비 소유자 확인을 제거해 경쟁에서 진 호출도 전송 | core.test.ts: 순차/재시작 총 POST 1 |
| 순서 | deploy/operations.ts / GUARD:deploy-before-io | claim보다 POST를 먼저 수행 | core.test.ts: 양성 배포의 실제 POST 총수 1 |
| 응답 소실 | deploy/jenkins.ts / GUARD:deploy-no-repost | 연결 종료 catch에서 POST 재호출 | core.test.ts: unknown·서버 POST 1 |
| 금고 경계 | observe/deploy-tunnel.ts / GUARD:deploy-vault-io | 터널 자식 env에 표지 토큰 전달 | tunnel.test.ts: 캡처한 env/argv의 토큰 0 |
| 비밀 반사 | deploy/operations.ts / GUARD:deploy-secret-output | 고정 이유 코드를 임의 접두 문자열로 변경 | core.test.ts: AUTH_REJECTED 고정 이유. 표지 누출 탐지는 별도 secrets/persistence 시험 |
| TLS | deploy/transport.ts / GUARD:deploy-tls | rejectUnauthorized=false | transport.test.ts: 자체 서명 연결 거절·인증 수신 0 |
| URL | deploy/jenkins.ts / GUARD:deploy-origin | redirect/Location origin 검사 통과 처리 | transport.test.ts: 두 번째 origin 요청·인증 0 |
| SSH 종료 | observe/deploy-tunnel.ts / GUARD:deploy-tunnel-close | finally의 close 생략 | tunnel.test.ts: 작업 후 소유 프로세스·포트 0 |
| SSH 신뢰 | observe/deploy-tunnel.ts / GUARD:deploy-host-key | StrictHostKeyChecking=no | tunnel.test.ts: 변경 키 거절·POST 0, 고정 옵션 대조 |
| 예산 실검사 | budget/budget.ts / GUARD:deploy-budget | deploy를 기존 미지원 통과 분기로 돌림 | admission.test.ts: 실제 human/auto unset·0·hard·unpriced 거절 |
| ESTOP 실검사 | heartbeat/gates.ts / GUARD:deploy-estop | human deploy를 early return에 포함 | admission.test.ts: ESTOP human 거절·POST 0 |
| 필수 입장 | core/hooks.ts / GUARD:deploy-required | deploy의 budget 필수 항목 제거 | core/hooks.test.ts: budget 미등록 시 ADMISSION_MISSING |
| 마지막 검사 | deploy/operations.ts / GUARD:deploy-send-admit | 소비 뒤 최종 입장 재검사 생략 | cards.test.ts: 실제 POST 생성 직전 ESTOP 변경 뒤 POST 0 |
| 예약·정산 | budget/ledger.ts / GUARD:deploy-budgeted | refs.deploy를 SQL 집계에서 제외 | admission.test.ts: 다른 deploy run의 unsettled/unpriced 차단 |
| build 연결 | deploy/jenkins.ts / GUARD:deploy-build-chain | executable.number 대신 다른 성공 build 선택 | core.test.ts: 이번 FAILURE·다른 SUCCESS이면 실패 |
| 완료 판정 | deploy/jenkins.ts / GUARD:deploy-result | 다른 SHA 대조를 통과 처리 | core.test.ts: 다른 SHA이면 BUILT_OTHER_COMMIT/실패 |
| 접수 뒤 불명 | deploy/operations.ts / GUARD:deploy-r1-post-phase | 접수 여부 검사를 제거하고 조회 인증 실패를 failed로 확정 | review-r1.test.ts: 접수 뒤 401도 unknown·잠금 1·새 카드 POST 차단 |
| 토큰 파생 표현 | deploy/credentials.ts / GUARD:deploy-r1-token-forms | base64(token)·URL 표현을 목록에서 제거 | review-r1.test.ts: reason의 base64 토큰 저장 거절·기록 0 |
| 만료 queue 복구 | deploy/jenkins.ts / GUARD:deploy-r1-queue-recover | build 탐색 대신 QUEUE_UNKNOWN으로 종료 | review-r1.test.ts: queue 404의 같은 build로 복구·잠금 해제 |
| 공개 사용자 이름 | deploy/card.ts / GUARD:deploy-r1-public-username | 차단 목록에 username도 포함 | review-r1.test.ts: root 계정을 값에 써도 발급 가능 |
| 값만 검사 | deploy/card.ts / GUARD:deploy-r1-value-only | Object.values 대신 Object.entries로 키까지 검사 | review-r1.test.ts: token과 같은 JSON 키는 오탐하지 않음 |
| 기본 시험 제외 | test/deploy/package-boundary.test.ts / GUARD:deploy-r1-probe-discovery | 옛 mutations.test.ts 이름의 무해한 파일 재주입 | 기본 시험 제외 단언 실패. 실제 변이 실행기는 *.probe.ts 유지 |
| 조정의 job 정체 | operations.ts / GUARD:deploy-r2-job-identity | 전체 targetHash를 다시 요구 | review-r2.test.ts: 자격 교체 뒤 같은 job GET 복구·POST 1 |
| job 정체 보존 | store.ts / GUARD:deploy-r2-job-pin | 늦은 쓰기에서 저장된 jobIdentity를 버림 | review-r2.test.ts: 과거 원장 보강 뒤에도 정체 유지·자격 교체 조정 가능 |
| 진행 대상 설정 | store.ts / GUARD:deploy-r2-settings-lock | 대상 설정 변경 비교 생략 | web/deploy-r2.test.ts: endpoint/job/운반 변경 409 |
| 진행 대상 중지 | web/api/deploy.ts / GUARD:deploy-r2-disable-lock | 잠금 중 설정 중지 허용 | web/deploy-r2.test.ts: 자격 외 설정은 고정 코드로 거절 |
| 확인 해제 권한 | operations.ts / GUARD:deploy-r2-release-owner | 전체 owner 검사 제거 | web/deploy-r2.test.ts: approver/viewer 403 |
| 명시적 확인 | web/api/deploy.ts / GUARD:deploy-r2-release-ack | acknowledgeUnknown 검사 제거 | web/deploy-r2.test.ts: 확인 없는 요청 400 |
| 해제 이력 보존 | store.ts / GUARD:deploy-r2-release-terminal | 해제 뒤 unknown 고정 생략 | web/deploy-r2.test.ts: 늦은 성공 조회도 unknown·잠금 0 |
| 정상 queue 대기 | jenkins.ts / GUARD:deploy-r2-queue-wait | 대기 중 즉시 build 탐색 | review-r2.test.ts: 몇 번 대기 뒤 특정 build, 탐색 0 |
| 대기 시간 상한 | jenkins.ts / GUARD:deploy-r2-poll-limit | 600초 상한 제거 | review-r2.test.ts: 가상 시계로 상한 뒤 GET 0·POLL_LIMIT·잠금 유지 |
| 운반 정체 비교 | store.ts / GUARD:deploy-r3-transport-bind | 현재 정체와 소비 당시 정체 비교 제거 | review-r3.test.ts: confirmHost 뒤 실제 연결·인증 수가 늘어나 단언 실패 |
| SSH 키 결속 | observe/deploy-tunnel.ts / GUARD:deploy-r3-peer-key | identity에서 호스트 키/지문 제거 | review-r3.test.ts: 같은 sourceId의 바뀐 서버에 인증 요청 0 단언 실패 |
| 주입 운반 전송 경계 | operations.ts / GUARD:deploy-r3-send-bind | 마지막 콜백의 정체 비교 제거 | review-r3.test.ts: 실제 config GET 인증 수 0 단언 실패 |
| 제품 HTTP 전송 경계 | transport.ts / GUARD:deploy-r3-http-bind | Node HTTP 호출 직전 비교 제거 | review-r3.test.ts: 콜백에서 키 변경 시 GET/POST 거절 단언 실패 |
| 운반 정체 보존 | store.ts / GUARD:deploy-r3-pin-retain | 늦은 쓰기에서 저장된 transportIdentity를 버림 | review-r3.test.ts: 과거 원장 보강 뒤 운반 정체 유지 단언 실패 |

변이 실행기는 test/deploy/mutations.probe.ts에만 둔다. 원본 바이트를 보관하고 CRLF 정규화 뒤 교체할 코드가 정확히 한 번인지 확인한다. 의미 변이 하나만 적용하고 finally에서 원본 복구·hash 대조한다. 여러 변이는 동시에 실행하지 않는다.

기본 npm test의 test/**/*.test.ts와 겹치지 않는 파일명을 유지한다. 이 프로브는 다른 시험·npm test·게이트·빌드와 겹치지 않게 단독 실행하며, 시작 전에 작업 사본/인덱스 상태를 확인하고 강제 중단 뒤에는 원본 복원 여부를 확인한다. 이 레인의 승인된 수정은 인덱스와 다른 작업 사본에 있으므로 HEAD/인덱스 동일성을 강제하여 실행을 막지는 않는다.

판정은 해당 TAP 시험의 not ok·ERR_ASSERTION과 정상적인 실패 종료 코드 1이다. 각 자식 시험 상한은 300초, HTTPS 웹 시험 내부 자식은 180초로 두며 중첩 timeout도 RED에서 제외한다. 문법/타입/import 오류·실행기 오류·서버 준비 timeout은 “프로브 증명 실패”다. 약화 사본의 assert 실패와 복구 뒤 같은 시험의 GREEN을 파일별로 기록한다. 경합/사망 시점은 시험 운반 Promise와 별도 시험 실행기로 통제하며 제품에 barrier를 넣지 않는다.

## 13. P1~P4 순서와 검증

1. **P1: 핵심 원장·카드·클라이언트·입장.** 기존 금고·표준 Jenkins config/commit 검증부터 시험한다. 실패 시험→최소 구현→각 프로브 RED→복구 GREEN. 생산용 운반의 시험 구현으로 먼저 증명한다. 실제 서버 연결은 실측 대기다.
2. **P2: 운반.** HTTPS·SSH 공급자와 소유 프로세스 수명 구현. 실제 loopback/시험 SSH로 TLS·키·redirect·정리를 증명하고 P1과 결합해 준비 중 조건 변경을 확인한다.
3. **P3: API·화면.** 세션/권한/적용/중복 통합 시험 후 화면 연결. 모의 환경에서 설정→발급→접수→적용→상태/GET 조정을 확인한다. UI 변경 후 git status --short ui/로 잡파일을 확인하고 npm --prefix ui run build로 web/와 도장을 갱신한다.
4. **P4: doctor·문서.** 통신 허용표·doctor·명세/참조/README 일치, 시험 전용 코드 부재, 재시작/종료 정리를 검사한다. 보호 파일 제안·실측 대기·미해결 조건을 보고한다.

구현 시 각 단계가 끝날 때 .lane-report.md에 파일·시험별 통과 수·명령·프로브 assert 증거·복구 hash·남은 위험을 덧붙이고 한 줄로 진행을 보고한다. 진행과 최초 실패/재실행을 보고서에 보존한다.

허용 검증 명령 예시:

~~~text
npm run typecheck
npx tsx --test --test-reporter=tap test/deploy/cards.test.ts test/deploy/core.test.ts test/deploy/persistence.test.ts
npx tsx --test --test-reporter=tap test/deploy/git.test.ts
npx tsx --test --test-reporter=tap test/deploy/admission.test.ts test/core/hooks.test.ts test/budget/budget.test.ts test/heartbeat/gates.test.ts
npx tsx --test --test-reporter=tap test/deploy/secrets.test.ts test/deploy/transport.test.ts test/deploy/tunnel.test.ts test/deploy/core.test.ts
npx tsx --test --test-reporter=tap test/web/deploy.test.ts test/web/ui-bundle.test.ts
npx tsx --test --test-reporter=tap test/doctor/doctor.test.ts test/deploy/package-boundary.test.ts test/build/egress.test.ts test/build/package.test.ts
npx tsx --test --test-reporter=tap test/deploy/mutations.probe.ts
~~~

자원이 큰 파일은 한 파일씩 순차 실행한다. 필요한 승인/관측 회귀만 추가한다. 전체 npm test·전량 게이트·설치·npm pack/prepack은 레인에서 실행하지 않는다. package files와 포함 관계는 우선 읽기로 검사한다. 실제 tarball의 dist/web 바이트·동일 source/tree 증거는 오케스트레이터의 패키징 단계에서 확인하며, 없으면 R03/배포물 검증을 완료했다고 쓰지 않는다.

## 14. 보호 파일 제안과 범위 밖

다음은 오케스트레이터에게 전달할 제안이며 이 레인에서 보호 파일을 수정하지 않는다.

- **D-012 제안:** “2026-11-08 변경(사용자 승인): 첫 배포는 OS 금고의 Jenkins API 토큰으로, 사람이 적용한 카드에 묶인 고정 job·commit/tree·파라미터만 Orbit REST 클라이언트가 많아야 한 번 요청한다. 머지와 배포 승인은 별개이며 불명 응답을 재전송하지 않는다. 금고 전용 OS 도구 표준입출력은 D-003의 기존 한정 예외이며 금고 바깥 자식에 토큰을 전달하지 않는다.” 기존 원문은 보존한다.
- **공개 경계표 제안:** “배포: 사람이 고정한 Jenkins에 카드의 공개 파라미터를 직접 HTTP로 보내고 queue/build/결과를 읽는다. 토큰은 OS 금고 ref로만 연결하며 금고 전용 OS 도구 표준입출력과 HTTP 인증 헤더만 허용하고 DB·감사·오류·화면·금고 밖 자식에는 남기지 않는다. SSH는 확인한 원천으로 이번 터널만 소유·정리한다. 운반·금고 경계를 확인할 수 없으면 실행하지 않는다.” 사람이 전문 검토 후 공개 태그·sha256을 다시 고정한다.
- **CLAUDE.md 제안:** 실제 구현·제한에 맞게 deploy 모듈 지도와 사람 승인·단회 소비·토큰 경계 규칙을 추가한다.

범위 밖은 자동 배포·자동 재전송·자동 롤백·GitHub Actions/CLI 배포·Jenkins job/script 생성/수정·repo 안 Jenkinsfile/.orbit/deploy 진입점 변경·공개 포트·Caddy·공개 proxy·운영 자격 발급·회차 B 실측이다. 기존 관측/AWS CLI 권한을 배포 권한으로 확대하지 않는다.

완료 판단은 문서 준비·모의 시험·제품 패키지·실제 Jenkins 측정으로 나누어 기록한다. 표준 Jenkins 실측·독립 POST 집계·보호 문서 반영이 남아 있으면 해당 인수조건을 BLOCKED/실측 대기로 남긴다.

## 15. 구현된 검증 파일

자동 시험은 admission(입장/예산·소진 한도), cards(화면 변조/기한/설정·자격·예산·payload 변경/마지막 입장), core(실제 모의 HTTP·단회·GET 조정·빌드 사슬·예약 파라미터 누락·정리 실패), transport/TLS, tunnel/소유 프로세스, secrets/D-003 양성 대조, persistence/별도 프로세스 사망·DB/WAL/SHM, package-boundary/doctor로 나눈다. 실제 웹/TLS 통합은 test/web/deploy.test.ts의 별도 시험 CA 자식에서 실행한다. UI 번들/CSP·확인창 회귀와 브라우저의 모의 배포 흐름도 확인한다. 보고서의 파일별 건수와 프로브 결과가 실행 범위를 정의하며, 초기 실패는 지우지 않는다.

git.test.ts는 소비 뒤 HTTP 생성 직전에 원격 추적 ref를 삭제하는 재현 시험이다. 시험 운반은 제품과 같은 agent:false를 사용해 연결을 재사용하지 않는다. 실제 POST 수를 세며 새 대상이나 재시도 없이 거절해야 한다.

금고 OS 도구와 실제 SSH 서버/실제 Jenkins는 동일한 증거가 아니다. 실제 SSH 신원 교환·운영 권한·회차 B·최종 tarball은 실측 대기/오케스트레이터 인계 범위다. 제품에 시험 전용 barrier/fault API를 넣지 않는다.
