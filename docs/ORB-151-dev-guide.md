# ORB-151·152·153·154·157 개발 가이드

> UAT40 부수 결함 네 건: 관측 제목을 읽기 쉽게 만들고, 모델 제공자에게 보내는 자료를 알리며, 프로젝트 리드에게만 적용되는 설정과 잘못된 리뷰 프로필을 구별한다.
> 후속 ORB-157은 원문 제어·보이지 않는 문자를 가림 뒤 표시하여 관측 일감 수집을 막지 않게 한다.
> 작업 폴더 `D:\orbit-wt\ORB-151`, 브랜치 `feat/ORB-151-152-153-154`. 커밋·push·PR·전체 시험은 하지 않는다.

## 요구 R

| 요구 | 결과 | 확인 |
|---|---|---|
| R1 ORB-151 | 이미 가리고 정규화한 `e.message`가 JSON 객체 글이면 문자열 level/severity/lvl, code/errorCode/error_code/type/errorType, message/msg/error/error.message로 새 제목을 만든다. 나머지는 기존 제목, 최대 180자. 기존 제목은 이전하지 않으며 ORB-157의 금지 문자 표시는 후속 예외다. | 실제 readSource→errorsIn→collect 흐름, JSON 별칭·비문자열·평문·상한·비밀 가림·기존 제목 |
| R2 ORB-152 | 사람 진단 버튼과 자동 진단 선택 각각 근처에 가린 로그 일부가 두뇌를 거쳐 모델 제공자에게 간다고 알린다. 무인 허용 카드에는 자동 진단·위임이 가린 로그·코드 조각을 보낼 수 있다고 알린다. | 실제 JSX 렌더링 및 승인 카드 발급·답 접수·적용 |
| R3 ORB-153 | 만들기 창의 autoPickup·autoStart 라벨에 프로젝트 리드만이라고 쓴다. 상세는 lead 이외 역할에서 효과 없음과 사람의 맡기기를 안내한다. 서버 동작은 유지한다. | 실제 JSX 렌더링, lead/non-lead 및 켬/끔 |
| R4 ORB-154 | 만들기·리뷰 이름 변경에서 비어 있지 않은 reviewBrain이 loadAgents(app.home)의 이름 목록에 있어야 한다. 없으면 지정 BAD_INPUT. null·빈 값이면 파일을 읽지 않는다. 파일 오류는 내용을 드러내지 않고 새 이름 저장을 막는다. 기존 이름을 유지한 다른 설정 수정은 허용한다(오케스트레이터 결정). | 실제 POST/PATCH API, 내장·사용자 이름·빈 값·손상 설정·저장 불변 |
| R5 ORB-154 | 이미 저장된 이름이 사라지면 상세 화면에 `(찾지 못함)`을 표시한다. 저장값은 유지한다. | 실제 상세 API→상세 JSX |
| R6 | 계약·HOLD·권한·결정 문서·runtime 상태·의존성은 변경하지 않는다. 새 시험 이름은 해당 ORB-15x로 시작한다. | D1~D5 및 SCOPE, 변경 줄별 위반 주입 |

## 코드로 확인한 사실

- 제목 입력은 원문이 아니다. `src/observe/transport.ts:139`의 가림 반환값이 `src/observe/index.ts:74`~76의 sshRead→errorsIn을 지나 `src/observe/group.ts:130`의 normalize(line)에서 `ErrorPiece.message`가 된다. `src/observe/index.ts:156`의 collect가 `src/observe/group.ts:237`의 새 제목을 만든다. `src/observe/group.ts:190`의 제목 도우미는 이 message와 이미 읽은 가림용 비밀 목록, 선택적 가림 완료 표시 복사본만 받으며 원문을 다시 읽지 않는다.
- 가림·정규화가 JSON 구문까지 바꾼 경우에도 원문으로 돌아가지 않는다. 최종 e.message가 JSON 객체가 아니면 기존 제목 규칙을 적용한다. 예: 숫자 값이 `<n>`으로 바뀌거나 비밀 칸의 따옴표가 가려질 수 있다.
- 카드 본문과 해시는 `src/approvals/approvals.ts:145`의 approvalViewHash와 :187의 issueApproval에서 생성되어 :205의 INSERT에 고정된다. getApproval은 저장된 본문을 읽고, receiveApproval은 저장된 viewHash와 비교한다. unattended-local의 staleReason은 프로젝트 존재·보관·unattendedRev만 확인한다(`src/approvals/kinds.ts:12`). 업그레이드만으로 열린 카드가 바뀌지 않는다. 사용자가 새 발급을 요청하면 기존 규칙대로 본문이 다른 open 카드는 superseded가 될 수 있고 answered 카드는 유지된다.
- 자동 집기 대상은 `src/heartbeat/reconcile.ts:223`의 leadOf가 고른 프로젝트 담당이며 :234에서 pickupProject로 전달된다. :160~163은 해당 lead의 autoPickup과 담당 일감을 확인한다.
- 리뷰 프로필은 실행 두뇌 등록부와 다르다. `src/runner/agents.ts`의 loadAgents가 내장 codex·claude와 home/agents.json을 합친다. `src/web/gitcards.ts:245`와 같은 `app.home`을 쓴다. 만들기에서 helper를 호출하고, 수정은 reviewBrain 값이 저장값과 달라질 때만 확인한다(오케스트레이터 결정 2026-11-08 — 저장된 이름의 프로필이 나중에 사라져도 자동 집기 끄기 같은 다른 칸 수정이 막히지 않게. 화면은 "찾지 못함" 으로 알린다). 사라진 프로필을 지우는 null/빈 값 수정은 허용한다.

## 설계

### 결정 기록 — 오케스트레이터 후속 지시(2026-11-08)

`lane151-followup.md`는 기존 시험의 **준비 순서만** 바꾸는 것을 승인했다. assert·기대값·시험 이름·시험 수는 유지한다. 하트비트·위임 world에 선택적 `reviewProfile(home)` 준비 콜백을 추가하여 에이전트 만들기 전에 프로필을 쓴다. 콜백을 주지 않은 기존 호출은 그대로이며, 리뷰 프로필이 없는 호출에는 새 동작이 없다. 나중에 프로필을 바꾸는 시험의 두 번째 쓰기는 원래 위치에 유지한다. 이 결정으로 앞선 중단 조건은 해소되었으며 나머지 W3~W6를 진행한다. 아래 첫 실행의 실패 기록은 보존한다.

| 기존 시험 | 준비 변경과 보존한 의미 |
|---|---|
| heartbeat/review: 자동 리뷰 입장 검사 | clean 등록을 world 콜백으로 이동. 예산 막힘→해제와 실제 리뷰 단언 유지 |
| heartbeat/review: runs/day 한도 1 | clean 등록을 world 콜백으로 이동. 첫 리뷰 뒤 두 번째 차단 단언 유지 |
| heartbeat/review: BEGIN IMMEDIATE | clean 등록을 world 콜백으로 이동. 리뷰 입장과 run의 트랜잭션 측정 유지 |
| heartbeat/review: not-run 예산 | 없는 CLI 프로필을 world 콜백으로 먼저 등록. 이후 `writeAgents(w.home,"clean")`은 원래 위치에 남겨 실행 시 바뀐 프로필을 다시 읽는 의미 유지 |
| heartbeat/review: 임대 시간 | timeoutSec 3000 프로필 등록을 콜백으로 이동. 실제 run 임대 측정 유지 |
| heartbeat/review: ORB-91 실패 재시도 | exit3 등록을 콜백으로 이동. 실패 이유·비용·재시도 횟수 단언 유지 |
| delegate/delegate: 후보 성공 | claude-json 등록을 콜백으로 이동. 실제 후보·훅·영수증·카드·정리 단언 유지 |
| delegate/async-git: 비동기 git | claude-json 등록을 콜백으로 이동. 측정 시작 전 준비라는 경계와 실제 위임의 git 측정 유지 |
| delegate/review-spend: codex-jsonl 합산 | codex-jsonl 등록을 콜백으로 이동. 두뇌+리뷰 사용량 합산 단언 유지 |
| delegate/review-spend: 평문 사용량 모름 | clean 등록을 콜백으로 이동. 실제 사용량 모름 판정 유지 |
| delegate/review-spend: 리뷰 기록 실패 | codex-jsonl 등록을 콜백으로 이동. 실제 리뷰를 부른 뒤 기록이 실패했을 때 두뇌 몫만 비용으로 적지 않고 사용량 모름으로 남기는 단언 유지 |

프로브는 sidecar 문자열을 scratchpad의 `.sh` 파일로 써서 `bash 파일`로 실행한다. 저장소에 실행기 임시 파일은 남기지 않는다.

1. `group.ts`에 작은 제목 도우미를 두고 collect의 새 일감 만들기에서만 호출한다. 별칭 순서대로 처음 발견한 문자열을 쓰며 문자열이 아닌 값은 건너뛴다. 결과는 `관측: <level code> — <message>` 또는 존재하는 칸만 묶고 전체 180자를 지킨다. 파싱 실패·객체 아님·쓸 문자열 없음은 기존 규칙이다.
2. `observe.tsx`의 두 위치에 같은 제공자 고지를 각각 렌더링한다. `kinds.ts`의 허용 카드 새 본문에 자동 진단·위임 고지를 추가한다. 카드 상태기계나 낡음 판정은 변경하지 않는다.
3. 만들기 라벨과 상세의 두 표시만 수정한다. 켬/끔은 유지하고 lead 이외 역할에는 효과 없음과 사람이 맡기기로 시작한다는 설명을 붙인다.
4. `org/agents.ts`의 `assertKnownReviewBrain`은 null이면 즉시 반환하고, 그 외에는 loadAgents(app.home)만 조회한다. loadAgents 예외는 파일 내용 없는 고정 BAD_INPUT으로 바꾼다. 조회 성공 후 모르는 이름은 지시된 오류로 거절한다. 검증은 INSERT/UPDATE 전에 한다.
5. 상세 API 응답에 `reviewBrainKnown: boolean | null`을 한 칸 추가했다(`src/web/api/core.ts:136`). 리뷰 없음은 null, 설정 읽기 실패·모르는 이름은 false다. 상세 화면만 사용하므로 Agent 저장 모양·DB·모든 목록/조직 트리에 파생 필드를 추가할 필요가 없다. false인 기존 이름 옆에 `(찾지 못함)`을 보이고 저장값은 고치지 않는다(`ui/src/pages/org.tsx:185`).

## 작업 W

| 순서 | 작업 | 파일 |
|---|---|---|
| W1 | 공용 계획과 sidecar 초안 | 이 문서, 지시된 scratchpad의 feat-ORB-151-152-153-154.plan.draft.json |
| W2 | 요구와 기존 시험 준비 순서의 충돌을 최소 구현으로 확인 | src/org/agents.ts, test/web/review-profile-input.test.ts, 기존 heartbeat/review.test.ts 실행만 |
| W3 | 관측 제목과 실제 읽기 경로 회귀 시험 | src/observe/group.ts, test/observe/incident-title.test.ts |
| W4 | 고지와 역할별 표시, 실제 JSX 및 카드 시험 | ui/src/pages/observe.tsx, ui/src/components/create-dialogs.tsx, ui/src/pages/org.tsx, src/approvals/kinds.ts, test/web/uat40-minor-ui.test.ts, test/approvals/provider-notice.test.ts |
| W5 | 사라진 리뷰 이름 파생 응답과 화면·API 시험 | src/web/api/core.ts, ui/src/pages/org.tsx, test/web/review-profile-input.test.ts, test/web/uat40-minor-ui.test.ts |
| W6 | UI build/verify, 집중 회귀, 위반 주입, 범위 확인 | web/ 빌드 결과와 .build-stamp 포함 |

## 시험과 DoD

정확한 명령은 scratchpad sidecar의 dod.probe가 원본이다. TAP+awk는 실제 성공/실패 건수를 요약하며 최소 건수를 둔다. 주입은 GUARD 줄을 sed로 바꾼 뒤 백업과 달라졌는지 확인하고, 해당 시험이 단언으로 실패해야 INJECTION_FIRED다. trap으로 원본을 복원한다. 시험 실패 전체 출력도 한 번씩 확인하여 구문 오류·ReferenceError가 아님을 확인한다.

| ID | 조건 |
|---|---|
| D1 | npm run typecheck → TYPECHECK_OK |
| D2 | 이름이 ORB-15로 시작하는 새 시험 → 최소 20건 |
| D3 | 기존 org/agents, runner/agents, observe/observe, approvals/kinds, web/api·authz·ui-bundle, observe/ui-structure, heartbeat/review, delegate/delegate·async-git·review-spend → 최소 100건 |
| D4 | 전체 시험 최소 1700건. 이 레인은 실행 금지, 오케스트레이터 담당 |
| D5 | UI build 뒤 npm --prefix ui run verify → 같다 |
| D6~D22 | 제목 요약·새 제목 연결·수동/자동 고지·카드 고지·두 리드 라벨·역할별 표시·만들기/수정 검증·손상 설정/빈 값·사라진 이름 API/표시의 위반 주입 |
| SCOPE | git diff --quiet main -- src/contract && echo SCOPE_OK |
| HUMAN | UAT40 2회차에서 화면 확인(human:true) |

## 첫 실행의 충돌과 중단 — 후속 결정으로 해소

`test/heartbeat/review.test.ts:30`은 `world({agent:{reviewBrain:"fake"}})` 다음 :31에서 writeAgents를 부른다. `test/heartbeat/helpers.ts:34`의 world는 그 전에 createAgent를 호출한다. `test/delegate/helpers.ts:72`와 delegate.test.ts:131~133, async-git.test.ts:16~17, review-spend.test.ts:22~23도 같은 순서다. 따라서 저장 시 즉시 알려진 프로필만 허용하는 R4는 이 기존 준비 절차를 거절한다.

시험의 준비 순서를 바꾸거나 helper가 미리 프로필을 쓰게 하면 제품 요구와 맞지만, 이 지시에는 기존 시험을 고쳐 통과시키지 말라는 제한이 있다. 제품에서 fake 이름을 예외 허용하거나 검증을 리뷰 실행 때까지 늦추는 것은 R4를 어기므로 하지 않는다. W2에서 실제로 실패하면 지시대로 멈추고 결과를 보고한다. 이후 작업과 프로브는 미실행으로 남긴다.

## 범위 밖

기존 제목 이전, 로그 가림 규칙·정규화·지문 변경, 비리드 자동 집기, 리뷰 프로필 선택 UI, 카드 자동 재발급·기존 카드 본문 교체, 계약·권한·판정·결정 문서 변경, 기존 시험의 단언·기대값·이름·건수 변경, install/ci, runtime JSON 변경, 전체 시험, commit/push/PR. 후속 결정의 기존 시험 준비 순서 변경과 ORB-157의 일감 본문 문자 표시는 허용된 예외다.

## 위험

- 가림·정규화로 JSON 모양이 깨지면 요약하지 못한다. 가리기 전 원문을 읽어 해결하지 않는다.
- agents.json을 읽지 못하면 새로 지정하는 비어 있지 않은 리뷰 이름은 막힌다. 기존 이름을 유지한 다른 설정 수정과 빈 값으로 지우는 길은 유지한다.
- 사라진 이름 표시에서 파일 손상도 찾지 못함으로 보일 수 있다. 실행 가능하다고 표시하지 않고 상세 오류 내용은 내보내지 않는다.
- 기존 open 카드에는 새 고지가 소급되지 않는다. 저장된 본문·해시를 유지하라는 요구를 따른다.
- R4와 기존 시험 준비 순서의 충돌은 위 후속 결정으로 해소했다. 준비 콜백 없는 기존 world 호출의 동작은 유지한다.

## 첫 실행 결과 — 중단 기록 보존

첫 실행에서의 실제 변경은 이 가이드, `src/org/agents.ts`의 저장 검증, 새 `test/web/review-profile-input.test.ts` 및 지시된 scratchpad의 sidecar 초안이었다. 아래 표는 후속 지시 이전의 결과이며, 현재 구현·검증 결과와 구분하여 보존한다.

| 프로브 | 실측 결과 |
|---|---|
| 새 API 시험 RED | 변경 전 2 통과·4 실패. 모르는 이름·손상 설정·사라진 유효 이름이 200으로 저장되는 현상 재현 |
| 기존 heartbeat/review 기준 실행 | 변경 전 6 통과·0 실패, 종료 0 |
| D1 | TYPECHECK_OK, 종료 0 |
| D2 | Tests 6 passed, 0 failed, 종료 0. sidecar 문자열 그대로 실행 |
| D12 | 만들기 검증 호출 삭제 → ERR_ASSERTION → INJECTION_FIRED |
| D13 | 수정 검증 호출 삭제 → ERR_ASSERTION 2건 → INJECTION_FIRED |
| D14 | null 조기 반환 삭제 → ERR_ASSERTION → INJECTION_FIRED |
| D15 | 손상 설정 예외에서 그냥 반환 → ERR_ASSERTION → INJECTION_FIRED |
| D17 | 모르는 이름 거절 끄기 → ERR_ASSERTION → INJECTION_FIRED |
| SCOPE | SCOPE_OK, 종료 0 |
| D3-PRECHECK | 기존 heartbeat/review 0 통과·6 실패, 종료 1. 모두 createAgent 준비 단계의 BAD_INPUT(모르는 리뷰 프로필 fake). 변경 전후 같은 파일로 충돌 확인 |
| D3 | 넓은 기존 회귀 묶음 미실행. 사전 확인에서 중단 조건 충족 |
| D4 | 정식 전체 시험 프로브는 실행하지 않음. 별도 집중 시험 명령을 Windows→Bash로 넘길 때 인용부호가 사라져 파일 인자가 빠지고 대상이 넓어진 실행이 잘못 시작됨. 실행 트리를 종료했으며 완료 결과로 사용하지 않음 |
| D5 | UI 미변경·중단으로 build/verify 미실행 |
| D6 | 제목 변경 미구현으로 미실행 |
| D7 | 수동 진단 고지 미구현으로 미실행 |
| D8 | 자동 진단 고지 미구현으로 미실행 |
| D9 | 카드 고지 미구현으로 미실행 |
| D10 | 만들기 라벨 변경 미구현으로 미실행 |
| D11 | 역할별 상세 표시 미구현으로 미실행 |
| D16 | 사라진 프로필 표시 미구현으로 미실행 |
| HUMAN | UAT40 2회차 화면 확인 대기 |

위반 주입은 sidecar 문자열 그대로 Git Bash에 표준 입력으로 전달했다. 각각 전체 실패 출력의 ERR_ASSERTION을 확인했으며 SyntaxError·ReferenceError가 아니었다. trap 복원 뒤 제품 파일의 SHA-256이 주입 전과 같은지 매번 확인했다. 초기에 Windows 명령 인자 인용과 PowerShell의 한국어 파이프 인코딩 오류가 있었으므로, 최종 프로브 실행기는 Node가 sidecar 문자열을 읽어 UTF-8 표준 입력으로 Bash에 전달한다.

첫 중단에서는 요구 R4를 약하게 하지 않았고 기존 시험·helper를 수정하지 않았다. 이후 오케스트레이터가 준비 순서 변경을 승인했으므로 위 결정 기록대로 재개했다.

## 후속 구현과 시험 범위

- ORB-151: 실제 `readSource → sshRead → safeLog → errorsIn → collect`로 합성 JSON 로그를 넣었다. `code`·`message`가 보이고 AWS 키 꼴 값은 기존 가림 `***`로 남는지, 별칭·비문자열·JSON이 아닌 값·180자·기존 제목 유지를 확인한다. JSON 문자열에서 풀린 줄바꿈·탭은 제목 안의 한 칸 공백으로 묶는다.
- ORB-152: 실제 JSX 렌더링으로 수동·자동 두 위치를 각각 확인한다. 새 카드 고지와 기존 본문으로 발급한 카드의 해시 유지·답 접수·적용을 시험한다.
- ORB-153: 실제 만들기 폼의 두 라벨과 lead/builder/qa/reviewer/ops의 켬·끔 상세 표시를 렌더링한다. heartbeat 제품 동작은 바꾸지 않았다.
- ORB-154: 실제 POST/PATCH/GET으로 내장·사용자 이름, 미지 이름, 빈 값·null, 손상 설정, 삭제→복원, 저장 불변을 시험한다. 실제 상세 API의 응답을 JSX 렌더링에 넣어 `(찾지 못함)`까지 확인한다.
- 기존 시험 수정 4개 파일의 모든 변경 줄이 준비 선언·프로필 쓰기뿐인지 diff로 확인했다. 시험 이름·건수와 assert를 포함한 모든 줄을 변경 전과 대조하여 일치했다: heartbeat/review 6건·assert 줄 31, delegate/delegate 12건·110, async-git 1건·7, review-spend 5건·30. 나머지 본문은 변경하지 않았다.
- React 점검: 파생 값을 렌더링 중 계산하며 새 effect·상태·요청·의존성을 추가하지 않았다. 오류 본문·프로필 파일 내용·가리기 전 로그는 화면에 추가하지 않는다.

이슈 본문의 제안과 구체화한 점: ORB-151의 문자열 `error`는 후속 지시의 우선순위대로 message 대안으로 쓴다. ORB-153은 숨기기 대신 리드 전용 라벨과 역할별 효과 없음 설명을 선택했다. ORB-154는 상세 API 한 칸을 선택하여 기존 저장 모양과 목록 응답을 바꾸지 않았다.

## 후속 최종 결과

W1~W6의 제품 구현과 자동 검증을 마쳤다. UI build 결과 `web/index.html`, 새 JS 묶음, `web/.build-stamp`를 유지했다. 이전 JS 묶음 삭제는 빌드 결과다. 기존 카드·일감의 저장값은 이전하지 않았다. 커밋·push·PR은 하지 않았다.

| 프로브 | 최종 실측 결과 |
|---|---|
| D1 | TYPECHECK_OK, 종료 0 |
| D2 | Tests 20 passed, 0 failed, 종료 0 |
| D3 | Tests 173 passed, 0 failed, 종료 0. 준비를 바꾼 4개 기존 시험 파일 모두 포함 |
| D4 | 미실행 — 전체 시험은 오케스트레이터 담당. 첫 실행의 잘못 시작된 넓은 실행 기록은 위에 보존 |
| D5 | `같다`, 종료 0. build 후 verify의 source/output 해시 일치 |
| D6 | 제목 도우미 연결 삭제 → ERR_ASSERTION → INJECTION_FIRED |
| D7 | 수동 진단 고지 삭제 → ERR_ASSERTION → INJECTION_FIRED |
| D8 | 자동 진단 고지 삭제 → ERR_ASSERTION → INJECTION_FIRED |
| D9 | 무인 카드 고지 삭제 → ERR_ASSERTION → INJECTION_FIRED |
| D10 | autoPickup 리드 표시 삭제 → ERR_ASSERTION → INJECTION_FIRED |
| D11 | 비리드를 리드로 표시 → ERR_ASSERTION → INJECTION_FIRED |
| D12 | 만들기 이름 검증 삭제 → ERR_ASSERTION → INJECTION_FIRED |
| D13 | 수정 이름 검증 삭제 → ERR_ASSERTION 2건 → INJECTION_FIRED |
| D14 | 빈 값 조기 반환 삭제 → ERR_ASSERTION → INJECTION_FIRED |
| D15 | 손상 설정 저장 허용 → ERR_ASSERTION → INJECTION_FIRED |
| D16 | 사라진 이름 화면 경고 삭제 → ERR_ASSERTION → INJECTION_FIRED |
| D17 | 모르는 이름 저장 허용 → ERR_ASSERTION → INJECTION_FIRED |
| D18 | JSON 제목 요약 제거 → ERR_ASSERTION → INJECTION_FIRED |
| D19 | autoStart 리드 표시 삭제 → ERR_ASSERTION → INJECTION_FIRED |
| D20 | 사라진 이름을 API에서 존재한다고 표시 → ERR_ASSERTION → INJECTION_FIRED |
| D21 | 깨진 설정을 API에서 정상이라고 표시 → ERR_ASSERTION → INJECTION_FIRED |
| D22 | 리뷰 없는 상세 조회에서 파일 읽기 → ERR_ASSERTION → INJECTION_FIRED |
| SCOPE | SCOPE_OK, 종료 0 |
| HUMAN | UAT40 2회차에서 화면 확인 — 대기 |

D1·D2·D3·D5·D6~D22·SCOPE는 최종 sidecar의 문자열을 그대로 UTF-8/no-BOM `.sh` 파일에 적고 Git Bash에서 실행했다. 주입 17개 모두 실패 출력의 `ERR_ASSERTION`을 확인했고 구문 오류·ReferenceError는 없었다. 일곱 제품 소스 파일의 SHA-256을 매번 주입 전과 비교해 완전히 복원됐음을 확인했다. 중간에 UI를 다시 빌드하거나 정상 소스를 새로 덮어써 복원하지 않았다.

남은 확인은 D4 전체 시험과 HUMAN 실제 화면 확인이다. 가림·정규화가 JSON 구문까지 바꿨을 때 기존 제목으로 돌아가는 한계, 기존 open 카드에 새 고지가 소급되지 않는 한계, 손상된 프로필 설정도 `(찾지 못함)`으로 표시하는 한계는 위 설계대로 유지한다.

## 후속 지시 2 — 제목의 JSON 복원 경계 수정

Codex 리뷰 `feat-ORB-151-152-153-154-codex-20261107T192657Z.md`의 MAJOR 두 건을 실제 수집 경로에서 재현했다. 앞선 20건·173건 통과는 이 두 경우를 포함하지 않았으므로 그 결과와 BLOCK을 구분한다.

| BLOCK | 원인 | 수정 |
|---|---|---|
| 비밀 복원 | 유니코드 이스케이프로 적은 AWS 키나 token 대입을 JSON에서 풀면 비밀 평문으로 바뀌는데 꺼낸 칸을 다시 가리지 않았다. | level·code·detail 각각에 기존 `transport.ts`의 safeLog를 다시 적용한다. `readSource`에서 이미 한 번 읽은 `credentials.values`를 collect에 넘겨 원천 금고·환경 비밀도 같은 목록으로 가린다. 추가 금고 조회·저장 없음. `GUARD:orb151-remask` |
| 제어·방향·폭 문자 복원 | JSON에서 풀린 NUL·방향·폭 문자가 제목의 text 검사를 깨서 정상 로그까지 같은 트랜잭션에서 롤백됐다. | 꺼낸 각 칸에서 `core/errors.ts`의 CONTROL·INVISIBLE과 같은 문자 집합을 제거한다. 제거하면서 토큰이 이어질 수 있으므로 **문자 제거 후 재가림** 순서다. 완성한 제목은 기존 text 검사와 180자 제한을 적용하고 실패하면 기존 제목으로 돌아간다. `GUARD:orb151-controls` |

제품 변경은 `src/observe/group.ts`와 `src/observe/index.ts`만 추가했다. 기존 safeLog 구현·로그 본문·지문·조각 보관은 변경하지 않았다. safeLog와 maskJournal은 모듈 초기화 중 호출하지 않는 함수 선언이므로 기존 transport/group 사이의 함수 재사용은 실제 import·수집 회귀로 확인한다. collect의 추가 비밀 목록 인자는 기본 빈 목록이며, 실제 readSource 경로는 원래 읽기에 쓴 목록을 그대로 전달한다.

오케스트레이터가 먼저 바꾼 ORB-154 규칙을 유지한다: updateAgent는 리뷰 이름이 달라질 때만 검증한다. 사라진 이름을 유지한 다른 설정 수정과 같은 이름 재전송은 허용하며, 다른 모르는 이름은 거절한다. 관련 removed·corrupt 시험과 위 23줄의 결정 기록을 되돌리지 않았다. 앞선 기록 중 '유지한 이름의 다른 칸 수정도 막힌다'는 설명·시험 결과는 당시 구현에 대한 기록이며 현재 규칙은 이 결정이다.

새 시험 네 건은 실제 readSource 경로로 (1) 일부 Unicode 이스케이프 AWS 키, (2) 비밀 대입·level/code/detail의 키·폭 문자로 나뉜 토큰, (3) 전체 문자를 이스케이프한 원천 금고 비밀, (4) JSON에서 복원된 NUL·방향·폭 문자와 같은 배치의 정상 로그를 확인한다. 신규 RED 0 통과·4 실패를 확인했고 수정 후 4건 모두 통과했다. 금고 시험은 12자 가림 창에 우연히 걸리는 부분 이스케이프 대신 전체 문자 이스케이프를 사용하여 읽기 때의 비밀 목록이 제목까지 전달되는지 확인한다.

회귀 입력은 JSON 이스케이프 복원 경로를 대상으로 한다. 원문 자체에 실제 U+200B를 넣은 별도 fixture에서는 기존 본문 검사가 거절하는 경로도 확인했다. 이것은 제목 디코딩 경계 밖이며 이번에 로그 본문을 바꿔 통과시키지 않았다.

sidecar D2 하한은 24건으로 올리고 새 주입 D23(재가림 제거)·D24(제어 문자 제거 중단)를 더한다. 모든 expect는 객체로 유지한다(HUMAN은 `{}`). D1·D2·D3·D5·D6·D18·D23·D24만 이번 지시에 따라 다시 실행하며 전체 시험은 실행하지 않는다. 기존 스테이징 내용은 유지하고 새 변경을 add하지 않는다.

### 후속 지시 2 확인 결과

| 프로브 | 실측 결과 |
|---|---|
| D1 | TYPECHECK_OK, 종료 0 |
| D2 | Tests 24 passed, 0 failed, 종료 0 |
| D3 | Tests 173 passed, 0 failed, 종료 0 |
| D5 | `같다`, 종료 0. UI source/output 해시와 번들 내용 동일 |
| D6 | 제목 도우미 연결 제거 → ERR_ASSERTION → INJECTION_FIRED |
| D18 | 제목 요약 제거 → ERR_ASSERTION → INJECTION_FIRED |
| D23 | JSON 복원 뒤 재가림 제거 → 비밀 관련 새 시험 3건 모두 ERR_ASSERTION → INJECTION_FIRED |
| D24 | 제어·방향·폭 문자 제거 중단 → 배치 시험 ERR_ASSERTION → INJECTION_FIRED |
| SCOPE | SCOPE_OK, 종료 0 |
| D4 | 전체 시험 미실행 |
| HUMAN | UAT40 2회차 실제 화면 확인 대기 |

모든 재실행은 sidecar 문자열과 동일한 scratchpad `.sh` 파일로 수행했다. 위반 주입 네 건에서 구문 오류·ReferenceError가 아닌 단언 실패 출력을 각각 확인했다. 주입 전후 group/index 및 오케스트레이터가 수정한 두 파일의 SHA-256이 같았으며 스테이징의 경로·모드·blob 목록도 같았다. CONTROL·INVISIBLE 문자 집합은 65,536개 UTF-16 문자 단위 전체를 대조하여 동일함을 확인했다. git add/commit/push는 하지 않았다.

## ORB-157 — 로그 원문의 보이지 않는 문자를 표시

### 요구와 원인

원문 ERROR 줄의 CONTROL·INVISIBLE 문자가 일감 제목·본문 검사를 깨면 같은 읽기의 정상 오류까지 롤백된다. 가린 뒤 해당 문자를 지우지 않고 `<U+XXXX>`(대문자 4~6자리)로 표시한다. 본문은 multiline 규칙대로 CRLF를 LF로 바꾸고 LF·탭·단독 CR은 허용한다. 지문·정규화·커서 계산은 유지한다.

코드 확인 결과 기존 safeLog는 비밀 가림 뒤 U+202E·U+0007 등을 이미 삭제한다. 이 반환값만 뒤에서 표시하면 삭제된 문자를 되살릴 수 없다. 따라서 기존 가림 반환값을 바꾸는 대신, **가림 완료 후·문자 삭제 전의 표시용 복사본**을 같은 읽기 안에서 별도로 받는다. 삭제 전 원문을 저장하거나 가림 전에 표시하지 않는다.

### 설계와 변경 범위

- safeLog에 선택적 표시 콜백을 추가한다. 원래 반환값은 동일하며, SSH·CloudWatch·CLI 틀의 실제 수집 경로만 콜백을 사용한다. journal은 MESSAGE를 먼저 풀어 가린 동일 결과로 표시용 record를 다시 만든다. 도구·금고를 다시 호출하지 않는다.
- errorsIn/piecesFrom은 원래 반환값으로만 에러 선택·정규화·fingerprint·eventKey를 계산한다. 표시용 줄은 별도 displayMessage/displaySnippet으로 운반한다. 커서 seen·시간·페이지 처리 규칙은 그대로다. 표시 복사본은 도구의 기존 출력 상한 안에 있고, canonical 입력의 줄·길이 검사를 바꾸지 않는다.
- `visibleWorkText`가 text의 CONTROL·INVISIBLE과 같은 집합을 `<U+XXXX>`로 바꾼다(`GUARD:orb157-visible`). 제목 대체 문자열에 적용한 뒤 제목에서 허용되지 않는 CR/LF/탭만 공백으로 바꾸고 180자를 지킨다. 표시용 복사본이 있는 경우 가린 원래 줄을 사람이 볼 수 있게 쓰며 정규화된 지문 입력에는 넣지 않는다.
- 최초 incident.snippet은 표시된 조각으로 저장하며 표시 확장 뒤에도 8,000자 제한을 적용한다. UPDATE 경로도 보관된 처음 조각에 같은 표시 함수를 적용한 뒤 incidentBody로 본문을 만든다. 이미 `<U+200B>`처럼 저장된 표시에는 실제 금지 문자가 없으므로 다시 적용해도 변하지 않는다. 새 로그로 처음 조각을 덮어쓰지 않는다. 기존 기록의 실제 금지 문자가 있으면 다음 수집 갱신에서 표시된다.
- ORB-151의 JSON 칸 clean은 삭제 후 재가림 동작을 유지한다. JSON에서 복원된 키의 보안 가림과 기존 회귀 기대값을 유지하고, ORB-157은 원문 제목 대체·본문의 표시를 맡는다. 이 선택은 후속 지시가 허용한 방식이다.

### 시험과 DoD

`test/observe/incident-title.test.ts`의 실제 readSource 경로에 ORB-157 시험 5건을 추가했다.

| 시험 | 확인 |
|---|---|
| 원문 문자와 정상 오류 동시 수집 | SSH tail·Docker·journal·CloudWatch 네 경로에서 일감 2개, 문제 제목·본문의 U+200B/U+202E/U+0007 표시, 원천 ok |
| multiline | LF·탭·단독 CR 보존, CRLF→LF |
| 표시 확장 | 제목 180자·조각 8,000자 유지 |
| 가림 우선 | token 값 안의 문자도 비밀과 함께 가려지며 그 위치 표시가 새지 않음 |
| 묶음·커서·갱신 | 기존 safeLog→errorsIn 기준과 fingerprint·seen ID 동일, 다음 읽기는 같은 일감 count 증가·처음 표시 조각과 제목 유지, UPDATE 본문도 안전 |

집중 시험 5건 통과. sidecar guides에 ORB-157을 같은 가이드로 연결하고 D2 하한을 29건으로 올린다. 변경한 transport의 기존 호출 계약을 확인하도록 D3에 template-verify·template-card 시험을 포함한다. D25는 표시 함수를 되돌려 ORB-157 수집 시험이 단언 실패하는지 확인한다. D1·D2·D3·D5·D6·D18·D23·D24·D25·SCOPE를 `.sh`로 실행하며 전체 시험·add·commit은 하지 않는다.

### ORB-157 최종 확인

| 프로브 | 실측 결과 |
|---|---|
| D1 | TYPECHECK_OK, 종료 0 |
| D2 | Tests 29 passed, 0 failed, 종료 0 |
| D3 | Tests 231 passed, 0 failed, 종료 0(template-verify·template-card 포함) |
| D5 | `같다`, 종료 0 |
| D6 | 제목 도우미 연결 제거 → ERR_ASSERTION → INJECTION_FIRED |
| D18 | 제목 요약 제거 → ERR_ASSERTION → INJECTION_FIRED |
| D23 | JSON 재가림 제거 → 새 비밀 시험 3건 ERR_ASSERTION → INJECTION_FIRED |
| D24 | JSON 칸 문자 제거 중단 → ERR_ASSERTION → INJECTION_FIRED |
| D25 | 원문 표시 함수 무효화 → ORB-157 5건 모두 ERR_ASSERTION → INJECTION_FIRED |
| SCOPE | SCOPE_OK, 종료 0 |
| D4 | 전체 시험 미실행 |
| HUMAN | UAT40 2회차 화면 확인 대기 |

모두 sidecar 문자열과 같은 scratchpad `.sh` 파일로 실행했다. 주입 다섯 건의 실패가 구문 오류·ReferenceError가 아닌 단언 실패임을 출력으로 확인했다. group/index/transport 및 오케스트레이터의 두 수정 파일은 주입 전후 SHA-256이 같았고, 스테이징 경로·모드·blob 목록도 유지됐다. normalize 소스는 HEAD의 함수와 같고, 표시 문자 집합은 core의 CONTROL·INVISIBLE과 65,536개 문자 단위 전체에서 일치했다. 표시 확장 시 제한 끝에 잘린 `<U+...>` 조각을 남기지 않는다.

앞서 남겼던 원문 U+200B 본문 거부 경로는 ORB-157로 해소했다. 남은 확인은 전체 시험과 실제 화면 UAT다. 자동 재측정으로 이슈를 닫거나 커밋·push하지 않았다.
