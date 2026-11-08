# ORB-79 개발 설계 — 카드·출처·머지 게이트의 Git 대기 줄이기

작성일: 2026-11-08. 기준 사본: `D:\orbit-wt\ORB-79`, HEAD `1d0e4fe124d670f49a42887b26eb658ee120f496`.

1~8절은 설계 승인 시점의 계획과 기준 측정을 보존한 것이다. 2026-11-08 사용자가 구현을 승인했다. 승인 뒤 구현·검증의 차이와 추가 조건은 9절에, 실제 파일별 시험·위반 주입·최종 성능 판정은 레인 보고서(저장소 밖 작업 파일)에 기록했고, 채택 판단과 핵심 수치는 11절에 옮겼다. 계획에 적힌 시험을 실행 결과로 읽지 않는다.

## 1. 목적과 근거

카드 한 장을 계산할 때 Git 질문을 차례로 기다리는 시간을 줄인다. 질문의 명령·인자와 판정 의미는 유지한다. 요청마다 처음 정한 base/head OID(커밋 주소)와 diff를 끝까지 함께 쓰며, 다음 요청은 다시 읽는다.

확인한 요구 자료:

- 지정된 `BRIEF-COMMON.md`, `BRIEF-79.md` 전문.
- `D:\orbit\CLAUDE.md`와 이 사본의 `CLAUDE.md` 전문. 관련 reference의 architecture·testing·runner·web-api·secrets·domain-contract·build-config·workflow.
- [이슈 #79 본문과 댓글](https://github.com/bigbulgogiburger/orbit/issues/79), 특히 [2026-10-17 1단계 결과](https://github.com/bigbulgogiburger/orbit/issues/79#issuecomment-6234778342), [2단계 설계 요약](https://github.com/bigbulgogiburger/orbit/issues/79#issuecomment-6239645684), [UAT30의 대기열·worker 관측](https://github.com/bigbulgogiburger/orbit/issues/79#issuecomment-6241645031).
- [머지된 PR #81](https://github.com/bigbulgogiburger/orbit/pull/81), [기존 요청 회귀 시험](../test/runner/request-git.test.ts), 아래 변경 표의 현재 구현과 직접 호출부.

PR #81의 공유 diff는 이미 들어 있다. 이번 단계에서 `for-each-ref`로 base 후보를 고르거나, 여러 질문을 하나의 `rev-parse`로 묶지 않는다. 원래 이슈의 **Git 실행 수 절반 가까이**라는 목표는 이 방법만으로 달성한다고 약속할 수 없다. 측정된 실행 수가 그대로면 그대로 보고하며, 목표 달성이나 이슈 전체 완료로 표시하지 않는다. 2026-11-08 사용자 결정에 따라 보류했던 A1 → A2 → B를 지금 진행하는 설계다.

2026-10-17 댓글의 카드 약 28%·게이트 약 2.5% 개선과 비동기 직렬 게이트 약 2.2배 지연은 **이전 사본의 명령 재생 결과**다. 현재 제품의 개선율로 사용하지 않는다.

## 2. 현재 값 — 이번 턴의 실제 측정

### 조건

- Windows `win32/x64`, Node `v24.22.1`, Git `2.56.0.windows.3`. 같은 프로세스·같은 fixture에서 네 계산을 차례로 교차 측정했다. 다른 시험은 측정과 겹쳐 돌리지 않았다. PC의 다른 작업 부하는 통제하지 못했다.
- `cardScenario({ check: "none", review: "none" })`: main의 정책·가짜 TAP 파일, feat의 `feature.txt` 변경, 저장소 승인 설정, 가짜 리뷰 프로필. 실제 검사·모델·호스트 호출은 없다. 머지 게이트는 증거가 없으므로 `HOLD`가 정상이다.
- 각 계산 1회 예열 후 7회. 기존 불변 객체 캐시만 예열한다. 매 측정 전 fixture의 결정 서랍을 비워 발급은 매번 `issued`가 되게 했다. 준비·서랍 초기화·정리는 시간과 Git 수에서 제외했다. 시계는 `2026-11-08T00:00:00.000Z`로 고정했다.
- 대상 함수는 `cardState`, `issueGitCard`, `provenanceOf`, `mergeGate`. 게이트의 `projectRepos`에는 fixture의 root 하나를 서버 측 자료로 전달하고 head/base/target 옵션은 생략했다.
- **HTTP 요청 전체가 아닌 요청 내부 계산 기준값**이다. provenance의 중첩 worker까지 같은 자리에서 세기 위해 측정기에서 `offload-worker` 생성만 실패시켜 기존 inline 대체 경로를 사용했다. 제품 파일은 수정하지 않았다. HTTP·인증·대기열·worker 전달·시작 비용은 포함하지 않는다.
- `gitSpawns.n`의 전후 차이와 `gitSpawns.sync`의 인자 기록 길이가 매번 일치함을 단언했다. Git 시간은 측정기 안에서 `spawnSync("git", …)`를 감싸 합산했다. 값·환경 전체는 출력하지 않았다.
- 측정용 임시 저장소·설정은 이 worktree의 전용 임시 폴더 안에 만들고 제거했다. 제품 저장소의 커밋·브랜치·index는 바꾸지 않았다. 자식 환경은 도구 탐색·Windows 시스템 경로와 임시 HOME만 전달했다.

| 요청에 해당하는 계산 | Git 수, 7회 모두 | 동기 Git 수 | 전체 중앙값(ms) | Git 합계 중앙값(ms) | 전체 최소~최대(ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 카드 GET | 9 | 9 | 1198.382 | 1195.389 | 826.096~1551.247 |
| 발급 POST | 9 | 9 | 1167.760 | 1153.209 | 815.891~1617.120 |
| provenance GET, 외부 변경 없음 | 9 | 9 | 1055.700 | 1052.258 | 771.986~1480.620 |
| merge-gate GET, 기본 대상 main | 16 | 16 | 2183.462 | 2180.844 | 1466.598~2543.389 |

원시 전체 시간(ms), 측정 순서:

```text
card       1243.249 1198.382  826.096 1388.766 1551.247  891.698  828.709
issue       883.464 1171.610  855.350 1167.760 1617.120 1197.156  815.891
provenance  834.127 1201.863 1055.700  771.986 1480.620 1366.728  829.355
gate       1783.991 2183.462 2502.303 2543.389 1886.889 2475.728 1466.598
```

카드·발급·기본 provenance의 9개 질문은 아래 순서였다. `H`와 `B`는 fixture에서 처음 해석한 head/base OID다. tree·정책 blob 질의는 기존 캐시에 맞아 예열 후 실행되지 않았다.

```text
rev-parse --show-toplevel
rev-parse --verify --quiet HEAD^{commit}
log --max-parents=0 --format=%H %ct H
symbolic-ref --quiet refs/remotes/origin/HEAD
rev-parse --verify --quiet refs/heads/main^{commit}
merge-base B H
rev-parse --path-format=absolute --git-common-dir
diff --binary --full-index --no-ext-diff --no-textconv B H
patch-id --verbatim                         # stdin = 위 diff
```

게이트의 16개는 범위 읽기의 top·기본 대상 후보·대상 tip·HEAD·merge-base 5회, 명시 OID로 `readContext`를 호출하는 7회, 양방향 조상 검사 2회, worktree 목록 1회, 화면용 가지 목록 1회다. 현재 기본 대상 후보를 찾을 때와 대상 tip을 고정할 때 `main`을 각각 묻는다. 이번 설계에서는 그 순서나 질문을 합치지 않는다. 화면 목록에 이미 쓰는 `for-each-ref`는 base 선택에 재사용하지 않는다.

현재 provenance의 성공 경로는 카드의 head/tree/base를 재사용한다. 추가 Git은 카드 판을 못 만든 경우, tree를 모르는 외부 head가 있는 경우, 머지됐다는 외부 head의 로컬 통합 여부를 묻는 경우에 조건부로 생긴다. 위 표는 이 조건들을 포함하지 않는다. 정책 없음·외부 head·통합 확인·차가운 캐시의 실행 수/시간은 구현 시 별도 행으로 측정한다. 아직 측정하지 않은 수를 9회로 일반화하지 않는다.

후측정은 위 helper 옵션·기본 리비전·캐시 예열·서랍 초기화·고정 시계·계측 범위를 그대로 사용한다. A1 직렬, A2, B의 군별 결과에 `Git 총수/동기 수/전체 중앙값/범위`를 함께 적는다. 7회 소표본의 차이가 흔들리면 라운드를 늘려 전후를 교차 비교한다. 숫자를 맞추려고 시험 상한을 늘리지 않는다.

## 3. 설계 결정과 지켜야 할 순서

### A1 — 실제 비동기 Git과 await 전파

1. `git.ts`의 기존 `tryGitAsync`·`gitAsync`·`diffOfAsync`를 사용한다. top/common-dir/commit/tree/root/blob/patch-id/default-base 질의에 대응하는 비동기 도우미를 둔다. 명령 배열·stdin·환경은 기존 `invocation` 규칙과 같다. 동기 도우미는 저장소 등록 등 이번 계산 밖의 기존 용도에 남긴다.
2. `readContext`, `resolvePolicyFor`, `assessCard`, `reviewCurrent` 및 카드·게이트 계산의 직접 공개 함수는 Promise를 돌려주도록 전파한다. 같은 판정 알고리즘의 동기/비동기 복사본을 만들지 않는다. 정책의 cold Git 경로도 비동기로 바꿔 warm 측정만 동기 호출 0이 되는 일을 막는다. 작은 파일 읽기 전반의 리팩터링은 하지 않는다.
3. A1에서는 호출 순서를 먼저 보존한다. top → head OID → root/tree → 승인 확인 → base 선택 → common-dir → 고정 OID diff → patch-id다. 정책은 고정본 우선, 다음은 고정 base의 blob이며 잘못된 고정본은 `BAD_POLICY`로 닫힌다. 기본 base가 없을 때 head의 정책을 `protected-base`로 승격하지 않는다.
4. `includeDiff: true`의 diff는 patch-id와 리뷰 지문이 함께 쓴다. `undefined`는 아직 제공하지 않은 diff, `null`은 읽기 실패다. `null`을 fallback 질의로 바꾸지 않는다. 실패한 같은 diff를 한 계산에서 다시 묻지 않는다. 접수·적용의 별도 최종 재검증에는 이전 계산의 문맥을 넘겨 쓰지 않는다.
5. 카드 CLI도 표시/발급 계산에는 `includeDiff: true`를 전하고, 접수·적용 직전에는 별도 `readContext`를 await한다. 리뷰 지문을 만드는 기본 인자에서도 동기 diff가 몰래 남지 않게 함수 안에서 비동기로 읽는다.
6. worker의 `inline` 결과를 **await한 값**으로 reply에 넣는다. 예외는 기존 `errorReply`/`revive`로 돌려준다. worker가 없거나 죽었을 때의 대체 계산도 같은 비동기 함수다. `Promise.resolve(동기계산())`으로 감싸지 않는다. 취소된 요청을 대체 계산으로 다시 실행하지 않는다.
7. 비동기 message handler만 붙이면 한 worker에 여러 작업이 겹칠 수 있다. 기존 한 worker의 순차 처리 의미를 유지하도록 worker 안의 작업을 순서대로 await한다. 한 작업의 거절이 다음 작업의 큐를 끊지 않게 작업별로 오류를 reply로 바꾼다. pool 크기·새 대기열 정책은 바꾸지 않는다.
8. `gitSpawns.n`은 양쪽 실행을 모두 센다. 시험용 선택 기록 배열(`calls`)도 동기/비동기 양쪽에 붙여 명령 인자를 관찰한다. `.sync`는 동기 호출 탐지용으로 유지한다. 기존 `request-git.test.ts`의 계측 helper를 await 가능하게 바꾸되 **9회 이하·diff 1회·스냅샷 단언은 유지**한다. `.sync`가 비어서 거짓 통과하는 시험을 만들지 않는다.

`treeOf`·blob OID·blob 내용의 기존 불변 객체 캐시 범위와 바이트 상한을 유지한다. 비동기 캐시 접근도 성공 문자열만 같은 규칙으로 기억한다. 실패·진행 중 Promise·HEAD·root·merge-base·ref·설정·diff·카드·판정은 요청 사이에 새로 기억하지 않는다.

### A2 — provenance의 조건부 질문과 외부 head hook

- provenance는 현재 성공 경로의 카드 스냅샷 재사용을 유지한다. 카드 실패 때의 `resolveCommit` → `treeOf`만 비동기로 바꾸며, 성공 경로에 여분 head 조회를 추가하지 않는다. API를 합치거나 앞선 HTTP 요청의 카드를 가져다 쓰지 않는다.
- `hostChangesOfHead` → `treeMatches`와 `externalOfMatches` → `integrated`의 조건부 로컬 Git도 await한다. `localGit`의 `--no-lazy-fetch` 지원 확인 → 구버전 부분 복제 확인 → 객체 존재 → tree·통합 확인의 의존 순서를 지킨다. 수입/갱신 코드가 공유 도우미를 부르는 곳까지 await를 전파한다. 원격 fetch는 열지 않는다.
- `some`/`find`에 async 함수를 넣으면 Promise 자체가 참이 된다. 외부 head 선택·통합 여부는 기존 순서의 `for…of`와 명시적인 await/중단으로 옮긴다. 모름·오류를 `null`(외부 코드 아님)로 삼키지 않는다. 현재 head·같은 tree·옛 head·호스트의 merged 상태와 로컬 통합 확인을 구분한다.
- `ExternalHeadCheck`/`externalHeadOf`에 Promise를 전파하고 등록·호출부를 함께 바꾼다. `externalGate`, `runCheck`의 admit, 위임 base/후보 검사, custom 정기 점검이 **결과를 받은 뒤** 다음 단계로 간다. 신뢰한 커밋과 실제 검사 커밋의 일치·감사·자동 외부 코드 차단을 유지한다.
- `beginDelegate`는 사전 Git·외부 head 확인을 await한 뒤 기존 **동기** `tx`에서 일감/에이전트 version·입장 조건·run 생성·체크아웃을 처리한다. `tx(async …)`를 만들지 않는다. 새 await 사이에 종료·일감·담당·저장소 연결이 바뀌면 시작 전에 다시 확인해 닫는다. 같은 일감의 동시 시작은 조건부 체크아웃에서 한 건만 이긴다.
- `delegate()`의 `.done`, 웹 위임 시작, 착수 카드 자동 시작/대기열, 틱 작업은 모두 시작 결과를 await한다. 대기열의 선점 기록은 await 전에 확정하며, 승인 카드 apply 콜백은 지금처럼 동기로 대기열에 넣기만 한다. 적용과 실행을 합치지 않는다. 틱 작업은 시작 Promise를 반환해 하트비트가 기다릴 수 있게 한다.
- 검사 준비의 비동기 구간 뒤에도 기존 `beforeLaunch`의 최종 입장·선택 장소 확인이 실제 실행 직전에 남아야 한다. `GUARD:check-launch-admit`를 옮기거나 약화하지 않는다. 신원·권한·현재 카드·정책·기한 검증과 파일 쓰기 사이에 새 await가 생기면 쓰기 직전의 해당 검증을 다시 한다. 판정/기록에 쓰는 OID 범위는 처음 정한 것과 묶는다.

### B — 독립 질문 군을 하나씩 측정해 병렬화

기본 원칙은 동시에 최대 2개다. 새로운 전역 실행기나 설정은 만들지 않는다. 정책 base 후보 선택과 외부 head 검사·위임 입장은 직렬로 남기므로 보안 길에서의 병렬화 근거를 새로 가정하지 않는다.

| 후보 군 | 먼저 필요한 값 | 함께 시작할 수 있는 질문 | 지켜야 할 경계 |
| --- | --- | --- | --- |
| B1: head 객체 정보 | top, 한 번 해석한 head OID | root log와 head tree | 둘 다 같은 OID만 사용. 실패한 질문의 우선 오류는 원래 root→tree 순서로 선택. 승인 확인은 결과 뒤 |
| B2: 저장 위치와 변경 내용 | 승인 완료, 고정 base/head | common-dir와 diff→patch-id 사슬 | common-dir 질의를 먼저 시작. diff 실패는 null, patch는 unknown. 같은 diff를 지문에 재사용 |
| B3: 게이트의 두 조상 질문 | 고정 targetTip/head/headTree와 승인된 범위 | head가 tip의 조상인가, tip이 head의 조상인가 | 두 질문·인자는 원래대로. 두 번째가 false일 때만 merge-tree, 모름이면 RESULT_UNKNOWN. 이유 순서는 기존대로 |

```mermaid
flowchart LR
  T[top] --> H[head OID 고정]
  H --> R[root log]
  H --> HT[head tree]
  R --> A[저장소 승인 확인]
  HT --> A
  A --> B[기존 순서로 base 고정]
  B --> C[common-dir]
  B --> D[고정 base/head diff]
  D --> P[patch-id]
  D --> F[리뷰 diff 지문]
  C --> V[정책·기록·카드]
  P --> V
  F --> V
```

군마다 A1 직렬 상태와 같은 fixture/명령으로 비교한다. 성공 경로의 명령 집합은 같고 실행 시간만 겹쳐야 한다. 두 질문을 시작한 뒤 한쪽이 실패해도 다른 Promise의 거절을 회수하고 기존 오류 우선순위를 유지한다. 권한을 확인하기 전 새 후속 질문을 시작하지 않는다. 독립성이 입증되지 않거나 이득이 확인되지 않은 군은 직렬로 둔다. 화면용 가지 목록·worktree의 변경 가능한 상태 읽기를 판정 앞쪽으로 옮기지 않는다.

최종 카드 계산의 개선과 게이트의 퇴행 여부를 전체 경로로 다시 비교한다. A1 비동기 직렬만으로 속도가 좋아졌다고 판단하지 않는다. 게이트가 느려지면 B3 등의 실측을 확인하고 원인·잔여 퇴행을 보고한다. 성능 조건을 만족하지 않은 상태를 완료로 숨기지 않는다.

## 4. 바꿀 파일 표 — 구현 때의 범위

이번 턴 실제 변경은 **이 문서 한 파일**이다. 다음 표는 후속 구현 대상이며, 범위 밖 호출부가 새로 확인되면 이유를 문서에 더한 뒤 필요한 await만 전파한다.

| 단계 | 파일 | 필요한 변경 |
| --- | --- | --- |
| A1/B | `src/runner/git.ts` | 비동기 질의 도우미·기존 불변 캐시 연결·양쪽 시험 계측·선택된 독립 군의 기반 |
| A1/B | `src/runner/context.ts` | Promise 맥락/정책 API, 고정 OID와 단일 diff, 군별 의존 유지 |
| A1 | `src/runner/policy.ts` | base 정책 blob의 비동기 읽기와 고정본 우선/실패 의미 유지 |
| A1 | `src/runner/card.ts`, `src/runner/review.ts`, `src/runner/check.ts` | 정책·리뷰 지문·카드 await, 검사 admit의 Promise 수용 |
| A1 | `src/web/gitcards.ts` | 카드·발급·접수·적용·reread await, 발급 쓰기는 데몬에 유지 |
| A1 | `src/web/offload.ts`, `src/web/offload-worker.ts` | 값/오류를 await해 전달, 비동기 대체 경로, worker 내 작업 순서 |
| A1 | `src/web/attention.ts`, `src/web/api/core.ts`, `src/web/api/merge.ts` | 카드/게이트 호출부의 Promise 전파, 권한/세션 검사 보존 |
| A1/B | `src/merge/gate.ts`, `src/merge/merge.ts` | 범위·판정·현재성 재확인의 await, 같은 range로 기록·병합, 필요 Git 비동기화. 병합 순서·CAS는 보존 |
| A1 | `src/cli/card.ts`, `src/cli/main.ts`, `src/cli/merge.ts` | 표시·발급·최종 재검증·status와 merge 결과 await, 기존 종료 코드 유지 |
| A2 | `src/web/provenance.ts`, `src/tracker/hostchange.ts`, `src/core/hooks.ts` | 조건부 Git·외부 head hook을 비동기로, 선택 순서/모름 처리 보존 |
| A2 | `src/delegate/delegate.ts`, `src/delegate/start-card.ts`, `src/web/api/delegate.ts`, `src/heartbeat/reconcile.ts` | 시작/후보/정기 점검의 외부 코드 검사 await, 선점·입장 tx와 실행 직전 확인 유지 |
| 시험 | `test/runner/request-git.test.ts`, `test/runner/git.test.ts`, `test/runner/git-memo.test.ts`, `test/runner/async-git.test.ts` | 기존 단언 유지, 양쪽 호출 계측·명령 동등성·캐시·cold 비동기 검증 |
| 시험 | `test/runner/request-git-async.test.ts` (신규) | 아래 R1~R9 중 맥락/질문/병렬 군 회귀. 별도 성능 측정은 단언과 구분 |
| 시험 | `test/web/offload.test.ts`, `test/web/offload-context.test.ts`, `test/web/offload-crash.test.ts`, `test/web/gitcards.test.ts` | await된 reply·대체 경로·오류·중단·접수/적용/발급 검증 |
| 시험 | `test/tracker/hostchange.test.ts`, `test/delegate/check-launch-admission.test.ts`, `test/delegate/start-card.test.ts`, `test/delegate/start-card-unattended.test.ts`, `test/heartbeat/routines.test.ts` | 외부 코드 판별·동시 시작·최종 입장·착수 카드/정기 점검 |
| 호출부 시험 | `test/runner/helpers.ts`, `test/merge/helpers.ts`와 바뀐 API의 runner/merge/web/delegate/heartbeat/CLI 시험·종료 fixture | 타입 검사로 찾은 호출부에 await를 전파. 기존 기대값·커버리지를 줄이지 않음 |
| 문서 | 이 문서, `.claude/docs/reference/runner.md`, `.claude/docs/reference/web-api.md`, 필요 시 `architecture.md`·`testing.md`, `docs/planning/spec-v0.6.md`·README의 해당 설명 | 실제 비동기 경로와 측정/제약에 맞는 부분만 후속 갱신 |

`src/contract/`, `CLAUDE.md`, `docs/planning/decisions.md`, `docs/data-boundary/**`는 변경하지 않는다. 결정·공개 약속 변경을 요구하는 설계가 아니다. 필요가 드러나면 후속 보고서에 제안 문장만 남긴다.

## 5. 받아들일 조건과 R1~R9 증명 계획

R1~R9는 이번 설계의 회귀 묶음 이름이다. 이슈 댓글은 번호의 상세 목록을 제공하지 않아, 현재 코드의 위험과 받아들일 조건에 다음과 같이 대응시켰다. 아직 새 시험 결과가 아니다.

| 번호 | 조건·fixture | 단언과 주 시험 위치 |
| --- | --- | --- |
| R1 | 다음 요청에서 ref·고정 정책·리뷰 프로필/지적·카드 만료·저장소 승인 철회 | 새 head/tree·지문·카드 상태가 바뀜, 정책 변경은 STALE_POLICY, 철회는 FORBIDDEN. 기억된 옛 approve/PASS 불가. `request-git` 두 파일과 `gitcards` |
| R2 | head를 읽은 뒤 ref를 이동, base 후보가 해석된 뒤 그 ref를 이동 | 같은 계산의 head/base/tree/diff/patch-id/리뷰 지문·카드 대상이 처음 OID와 일치. 다음 요청만 새 ref를 봄. `request-git` 두 파일 |
| R3 | Windows loose `Main` + master 있음/없음, symbolic/direct/dangling origin/HEAD, annotated tag, base 없음 | 기존 개별 조회와 base 동일, 후보 순서·중단 동일, head 정책 보호 승격 없음(NO_BASE). 기존 Windows 2개 단언 유지. `request-git`, `policy` |
| R4 | top/head/base/diff/patch-id/정책/조상 검사 단계별 Git 실패·빈 diff·알 수 없는 결과 | 기존 BAD_REV/NOT_A_REPO/NO_POLICY/BAD_POLICY/unknown/HOLD, 실패 diff는 재시도 0, 미확인 합친 tree는 RESULT_UNKNOWN. `request-git-async`, `gate` |
| R5 | 같은 warm fixture와 실제 새 발급, B의 각 독립 군 | 총 Git 수로 카드/발급 ≤9·diff 1회, 표의 provenance 9·gate 16 유지. 선택된 군은 제어된 가짜 Git으로 최대 동시 실행 2와 의존 장벽을 단언. 시간 개선은 별도 실측표. `request-git` 두 파일 |
| R6 | sync/async 동일 입력, 하위 폴더·분리 git-dir fixture·구버전 모의, 환경/replace·diff 도구 설정 | 질문별 argv·stdin·결과 동등, top/common-dir 개별 조회, 환경 허용 목록·GIT_NO_REPLACE_OBJECTS·no-ext-diff/no-textconv·patch-id --verbatim 유지. `git`, `git-memo`, `review-hardening`, `request-git-async` |
| R7 | worker 정상/시작 실패/작업 중 종료/세 번 연속 실패, cold 객체·정책, 지연 Git, 중단 | reply는 Promise 아닌 실제 값, inline과 deepEqual, 오류 코드/종류 동일, 대체 경로도 sync Git 0, 타이머가 계산 완료 전에 돎. 한 worker의 작업/답이 섞이지 않음, 중단 후 대체 재실행·발급 쓰기 0. `offload` 3파일·`async-git`·shutdown 시험 |
| R8 | 카드 실패 provenance, 같은 tree의 외부 head·옛 head·merged 미통합/통합·구버전 부분 복제·판별 오류 | 필요한 조건에서만 Git 실행. 읽지 못한 외부 head는 자동 검사/위임을 허용하지 않음, 신뢰 OID가 다르면 실행 0. provenance의 호스트 자료는 승인 효력이 아님. `hostchange`, `gitcards`, `routines` |
| R9 | 새 await 구간에 정책/본 화면/권한/일감·에이전트 version/ESTOP·실행 장소/target ref를 바꿈, 같은 일감 두 번 시작 | 접수·적용/병합 직전 재검증 거절, await 중 변경된 위임은 held/CONFLICT와 자식 실행 0, 입장 tx·체크아웃 한 건, 선택 장소 변경 시 EXEC_LOCATION_CHANGED. 본 gateHash와 range가 맞지 않으면 기록/병합 0, update-ref CAS 보존. `check-launch-admission`, `start-card*`, `gitcards`, `gate-targets`, `api`, `cli` |

계약 기본 `HOLD`·`unknown`·적용된 결정만 쓰는 `loadEffectiveDecisionEvents`, 다른 리뷰 프로필의 열린 필수 지적, 신원·권한·게이트 해시·결과 tree/부모 확인은 그대로다. 기존 반례 시험의 호출 방식만 바꾸며 기대값을 유지한다.

## 6. 위반 주입 프로브

아래 표식은 **구현 때 해당 방어/await 줄에 한 줄 주석으로 붙일 위치**다. 이번 턴에는 제품 코드를 건드리지 않으므로 문서에만 정했다. 각 사본은 한 변이만 적용하고 대응 시험을 직접 실행한다. 정상 사본 GREEN → 약화 사본의 `not ok`와 `ERR_ASSERTION` → 원복 후 GREEN을 기록한다. 타입/컴파일 오류·하네스 예외·시간 초과만으로 빨개진 결과는 증명이 아니다.

| 표식과 붙일 코드 줄 | 약화 사본의 변경 | 반드시 실패할 단언 |
| --- | --- | --- |
| `GUARD:orb79-share-diff` — context diff를 patch/review에 전하는 줄 | 카드 리뷰 지문에서 공유 diff 대신 다시 diff 호출 | R5 총수 ≤9 및 diff 횟수=1, 기존 warm 2개 시험 |
| `GUARD:orb79-fixed-oids` — 고정 OID로 diff를 부르는 줄 | 늦은 `HEAD`/base ref를 다시 해석해 diff에 사용 | R2 처음 head/base/tree와 diff·patch·지문 일치 |
| `GUARD:orb79-base-order` — defaultBase 후보별 resolve→merge-base 줄 | 후보들을 for-each-ref 열거로 대체 | R3 loose Main 두 fixture의 base=원래 개별 조회 결과 |
| `GUARD:orb79-one-question` — top/common-dir의 개별 Git 호출 줄 | top/common-dir/head를 여러 인자의 rev-parse 한 번으로 대체 | R6 원래 질문별 argv와 호출 수 일치. 결과만 비교해 묶기 우회를 놓치지 않음 |
| `GUARD:orb79-worker-await` — worker의 `await inline(app, task)` 줄 | await된 값 대신 미완료 Promise를 reply로 전달 | R7 reply.ok=true와 실제 결과 deepEqual. 오류 reply를 받아도 시험 자체의 단언이 실패해야 함 |
| `GUARD:orb79-live-request` — 요청마다 context/정책을 새로 읽는 줄 | 이전 요청 문맥/카드 결과를 재사용 | R1 정책 변경 후 만료와 승인 철회 후 available=false |
| `GUARD:orb79-external-await` — 외부 head 결과를 await하는 줄 | 결과를 기다리지 않고 외부 아님으로 진행 | R8 지연 판별에서 외부 코드의 검사/두뇌 자식 실행 수=0 |
| `GUARD:orb79-final-admit` — await 뒤 시작/실행 직전 재검증 줄 | 사전 검사 결과만 재사용하고 마지막 입장/현재성 확인 생략 | R9 변경된 조건의 거절·실행 0. 기존 GUARD:check-launch-admit도 유지 |
| `GUARD:orb79-unknown-diff` — null diff를 그대로 전하는 줄 | null을 미제공으로 취급해 다시 조회하거나 성공 빈 diff로 처리 | R4 실패 diff 횟수=1 및 patch/리뷰 지문 unknown, approve 추천 아님 |
| `GUARD:orb79-independent-group` — 채택한 군의 두 질문 시작 줄 | 해당 군을 직렬 await로 되돌림 | R5 지연 모의 Git에서 최대 활성 질문=2. 시간 한도 실패 대신 관찰한 동시 수를 단언해 RED를 증명 |

마지막 프로브는 실제로 병렬화를 채택한 군마다 수행한다. 보안 길은 병렬화하지 않으므로 해당 길의 순서·실행 0 단언을 따로 유지한다. 약화 사본의 파일·명령·실패한 단언·원복 확인을 후속 레인 보고서(저장소 밖 작업 파일)에 적는다.

## 7. 검증 순서와 현재 수행 결과

이번 턴 실행한 기존 시험:

```powershell
npx tsx --test --test-reporter=tap test/runner/request-git.test.ts
```

결과: **10/10 통과, 실패 0, 건너뜀 0**, TAP `duration_ms 36455.4452`. Windows loose `Main` 두 경우도 실행해 통과했다. 임시 HOME·환경·저장소를 격리한 래퍼로 실행했고 전용 임시 폴더는 제거했다. 측정기 첫 시도는 worker 차단을 esbuild에도 적용해 import 준비에서 실패했으며 측정값으로 사용하지 않았다. 이후 `offload-worker`만 차단하는 측정기로 위 기준표를 얻었다. 제품 시험 실패나 약화 사본 RED로 세지 않는다.

후속 구현에서는 다음 순서로 검증한다.

1. R1~R9의 필요한 시험을 먼저 추가하고 대응 실패를 확인한다. A1 await 전파 후 `npm run typecheck`, 직접 바뀐 함수의 기존 시험을 파일별로 실행한다. 동기/비동기 호출 수를 둘 다 확인한다.
2. A2에서 `hostchange`·`gitcards`·위임/정기 점검·최종 입장 시험을 실행한다. Promise를 잘못 참으로 읽거나 tx에 넘기는 길이 없어야 한다.
3. B1~B3를 하나씩 측정해 채택한다. 각 군 변경 후 관련 R 시험과 위반 주입만 실행한다. 카드/발급 상한 9는 올리지 않는다. 조건부 경로의 수가 달라지면 실제 명령 목록과 이유를 기록한다.
4. 해당 runner·web·merge·CLI·tracker·delegate·heartbeat 파일의 시험만 명시적으로 골라 `npx tsx --test --test-reporter=tap <파일들>`로 검증한다. 동시 파일 수는 제한해 측정과 섞지 않는다. 전체 `npm test`나 전량 게이트는 레인에서 실행하지 않는다.
5. 구현 후 같은 조건의 전후 표를 완성한다. 실제 임시 데몬·모의 자료에서 카드/발급/provenance/게이트 HTTP 시간과 worker 대기/계산을 구분하고, UAT28 s3에 대응하는 클릭→발급 200→결정 대기 표시를 반복 측정한다. 실제 서비스·모델·자격증명은 사용하지 않는다. browser UAT는 이 설계 턴에서 수행하지 않았다.
6. 관련 명세/reference를 실제 코드에 맞춘 후 후속 레인 보고서(저장소 밖 작업 파일)에 파일별 통과 수·위반 주입·측정·미검증 범위를 남긴다. 전량 검증·커밋·PR·머지는 오케스트레이터 소관이다.

설계 턴에는 typecheck·새 회귀 시험·위반 주입·후측정·실제 데몬/화면 UAT를 하지 않았다. 기존 10개 시험 통과는 이번 설계의 성능 개선이나 이슈 전체 받아들일 조건 충족을 뜻하지 않는다.

## 8. 범위 밖과 남은 위험

- 요청 사이 캐시, 여러 질문의 묶음 조회, `cat-file --batch` 등 오래 사는 Git 프로세스, 새 의존성, API 응답 통합, 화면/SSE 재조회 변경, worker pool 크기 튜닝은 하지 않는다.
- 저장소 등록·정책 고정 등 계산 밖의 동기 API를 일괄 바꾸지 않는다. 단, 바뀐 Promise API의 직접 호출부와 필수 보안 재검증은 빠짐없이 전파한다.
- `ui/`·`web/` 빌드 결과는 변경 대상이 아니다. 후속 작업에서 화면 소스 변경이 생기면 사유를 먼저 기록하고 BRIEF의 UI 빌드/도장 규칙을 적용한다.
- Windows는 비동기 `spawn` 자체에도 지연이 있다. CPU/보안 프로그램·worker cold 상태·대기열 때문에 계산 속도 개선이 클릭→표시 개선과 같지 않을 수 있다. 위 표의 편차도 크므로 과거 개선율을 목표 달성 근거로 삼지 않는다.
- 게이트의 merge-tree는 Git 객체를 만들 수 있다. 병렬화하더라도 기존 조건과 명령만 실행하며, 실제 제품 저장소를 성능 fixture로 사용하지 않는다. 병합·update-ref·worktree 수명 주기 순서는 바꾸지 않는다.
- 이슈의 실행 수 절반 목표와 실제 화면 전후 UAT는 별도 완료 확인이 필요하다. B가 효과 없거나 새 await 구간의 현재성 검증을 입증하지 못하면 그 부분을 미완료로 남겨 보고한다.

## 9. 승인 뒤 구현 및 판정 규칙

추가 승인 조건은 다음과 같다.

- 최종 카드·발급·provenance가 2절의 기준보다 빠르지 않거나, 게이트가 잡음 이상 느리면 교차 라운드를 늘려 확인한다. 그 상태를 완료나 배포 가능으로 표시하지 않고, 원인과 수치를 보고서에 남긴 뒤 멈춘다.
- 정책 base·외부 head·위임 입장 tx·접수/적용/병합의 최종 재검증은 속도보다 우선한다. 불확실한 군은 직렬로 둔다.
- 바뀐 A1 파일들의 관련 기존 시험은 직접 호출·재수출·API 경로까지 포함해 명시한 파일 목록으로 실행하고, 파일별 결과를 보고한다. 전체 `npm test`·전량 게이트는 하지 않는다.

코드 조사 중 다음 범위가 더 확인됐다.

- `src/runner/change.ts`가 base tree를 동기로 읽고 있었다. cold 동기 호출 0 시험이 이를 잡아 `changeOf`도 Promise로 전파했다. `src/cli/hostchange.ts`의 검사 admit 타입에도 외부 head Promise를 전했다.
- 카드의 기록 읽기 뒤 새 await 틈이 생기지 않도록 이미 준비한 diff의 순수 지문 계산(`currentForDiff`)을 공유한다. 접수의 최종 reread 뒤에는 최신 카드 화면·권한·승인 설정을 다시 확인한다.
- 발급·적용의 서버 권한과 위임 시작 권한은 비동기 준비 뒤 동기 콜백으로 재확인한다. 위임 시작 tx는 동기로 유지한다. 착수 카드 apply는 대기열에 넣기만 하며, 시작 시점에 적용된 승인·답한 사람 권한·스냅샷의 낡음을 다시 본다. custom 정기 점검도 외부 head await 뒤 입장을 다시 확인한다.
- 게이트의 마지막 화면용 Git 동안 근거가 바뀌면 `EVIDENCE_CHANGED`와 HOLD로 닫는다. 병합/사람 검토 기록은 준비 뒤 gateHash·권한을 다시 확인한다. 계약 파일은 바꾸지 않는다.
- 정책 blob·카드의 마지막 diff를 기다리는 중 고정 정책이 추가·철회·변경되면 이전 정책으로 계속하지 않는다. `policyUnchanged`는 고정본의 현재 바이트를 동기로 확인하며 요청 사이 캐시를 두지 않는다. 병합은 마지막 gateHash를 await한 뒤 작업공간·tip·청결의 짧은 조회를 기존처럼 동기로 하고, 권한·저장소 승인도 동기로 재확인한 다음 즉시 ref 쓰기를 시작한다. 이 마지막 보안 구간은 await 틈을 피하기 위한 예외이며, 카드/게이트 읽기 계산의 동기 Git 0과 구분한다. 임시 worktree 제거도 await한다.
- B1은 warm trace에서 head tree가 기존 불변 캐시에 맞아 겹칠 두 번째 Git이 없다. B3는 5회 교차 시험에서 게이트 중앙값이 B2 3372.588ms → B3 3541.499ms로 개선되지 않아 직렬로 되돌렸다. 이 수치는 부하 편차가 큰 중간 관측이며 최종 성능 판정이 아니다. B2만 최종 비교 대상으로 남겼다.
- `test/web/offload-crash.test.ts`의 "inline이면 타이머보다 먼저 완료" 기대는 실제 비동기 대체 계산에 맞춰 "타이머 뒤 완료"로 바뀐다. 그 외 기존 판정·보안·실행 수 기대는 유지한다. 동기 예외 API가 Promise가 된 경우 같은 거절 조건을 `assert.rejects`로 기다린다.

실제 실행된 회귀, RED 사본 및 성능의 증거는 보고서에서 계획·초기 실패·재실행과 나눠 기록한다. 구현 중간 숫자로 최종 개선을 주장하지 않는다.

추가 보안 프로브는 `GUARD:orb79-policy-read`(base blob 대기 중 고정본 추가), `GUARD:orb79-card-policy`(마지막 diff 대기 중 정책 변경), 병합의 `GUARD:orb79-final-admit`(마지막 작업공간 조회 중 권한 철회)다. 각각 `policy.test.ts`의 R9, `request-git-races.test.ts`의 마지막 diff, `async-evidence.test.ts`의 마지막 작업공간 시험이 해당 검증을 제거한 사본을 단언 실패로 잡아야 한다.

`GUARD:orb79-target-recheck`는 대상 이동 훅 뒤에 마지막 작업공간·tip·청결 확인을 두는 순서다. `gate-targets.test.ts`의 R9는 체크아웃된 대상이 훅에서 head로 빨리 감겨도 `TARGET_MOVED`로 거절하고 병합 관측을 남기지 않아야 한다. 훅을 마지막 확인 뒤로 옮긴 사본은 같은 시험의 단언으로 실패해야 한다.

레인의 최종 판정은 **BLOCKED — 구현 채택 중단**이었다(채택 여부는 11절). 15회 후 별도의 31회 교차 측정에서 카드 1219.507ms(2절 1198.382ms), provenance 1148.377ms(1055.700ms)가 지정 기준보다 빠르지 않았다. 발급 1107.538ms와 게이트 2141.498ms는 각각 기준 1167.760ms·2183.462ms보다 낮은 중앙값이었다. 동시점 baseline 대비 개선과 지정 절대 기준 충족은 구분한다. Git 수는 9/9/9/16, 이 읽기 계산들의 동기 Git은 모두 0이었다. 관련 94개 파일 854 PASS/1 SKIP, 위반 주입 14종 단언 실패/원복을 확인했다. 추가 구현을 멈추고 원인·원시 수치·파일별 시험·남은 범위를 레인 보고서(저장소 밖 작업 파일, 요지는 11절)에 남겼다. 원래 이슈의 Git 수 절반 목표나 전체 이슈 완료를 주장하지 않는다.

## 10. 채택 결정 후 델타 리뷰 3회차 수정

오케스트레이터의 채택 결정 뒤 3회차 수정 지시(`FIX-79-r3.md`, 저장소 밖 작업 파일)에 따라 쓰기는 동기 Git으로 되돌린다. 2회차 목록 20곳 중 `merge-tree`는 읽기로 취급해 비동기·취소를 유지하고 나머지 19곳은 동기로 실행한다. 병합 최종 ref 쓰기·불확실한 실제 ref 재조회·관측·감사는 await 없는 같은 구간에 둔다. 위임 후보 commit/tree/부모 확인과 브랜치 기록도 동기로 끝내고 DB에 후보를 남긴 뒤 비동기 폴더 정리를 한다. 로컬 SSH 패치 적용과 직후 파일 목록 기록도 같은 동기 구간이다. 위의 임시 worktree 제거 await 설명은 이 수정으로 대체한다.

종료 확인은 취소한 프로세스에만 적용한다. 스스로 끝난 Git은 box/job 유무와 무관하게 종료 코드대로 처리하며, 취소된 Git은 부모 close만으로 성공을 인정하지 않고 트리 전체를 확인한다. `GUARD:orb79-r3-normal-exit`를 약화하면 `posix-r3`의 정상 merge-tree 비교가, 최종 쓰기와 `recordMerge` 사이에 await를 넣으면 `write-order-r3`의 구조·종료 순서 검증이 실패해야 한다. 후보 기록 구간은 `GUARD:orb79-r3-candidate-record`와 `git-writes-r3`로 검증한다.

이번 수정은 성능 재측정을 하지 않는다. 앞 절의 수치는 이전 측정 이력이며 이번 수정의 성능 통과 근거가 아니다. 정상 병합 Git 실행 수와 파일별 관련 회귀·단독 위반 주입·인덱스 및 보호 파일 보존 결과는 3회차 레인 보고서(저장소 밖 작업 파일)에 남겼다.

## 11. 오케스트레이터 채택 판단 (2026-11-08)

레인의 BLOCKED 는 2절 절대 기준과 비교한 결과다. 2절 값은 다른 시점·다른 부하에서 잰 것이다. 같은 원본·같은 fixture 로 기준선(baseline)도 다시 쟀더니 카드/provenance 가 1256.586/1261.405ms 로 2절 값(1198.382/1055.700ms)과 달랐다. 실행 환경의 영향이 섞였다는 뜻이라, 같은 시점 교차 측정(31회)의 쌍 차이로 판단했다. 쌍 차이는 같은 라운드의 current − baseline 중앙값이고, 대괄호는 95% 구간이다.

| 계산 | 쌍 차이 ms [95%] | 판단 |
|---|---|---|
| 카드 | −110.729 [−207.750, −43.716] | 빨라짐 |
| 발급 | −146.658 [−236.884, −44.294] | 빨라짐 |
| provenance | −161.728 [−263.279, −35.551] | 빨라짐 |
| 게이트 | −203.542 [−303.085, 128.770] | 구간이 0 을 포함 — 개선도 퇴행도 확정하지 않음 |

- 카드·발급·provenance 는 95% 구간이 0 미만이고, 게이트는 잡음 이상 느려지지 않았다. 그래서 채택해 리뷰·게이트로 보냈다.
- 지키지 못한 것도 그대로 남긴다.
  - 이슈의 "git 실행 수 절반 가까이" 목표는 이루지 못했다. warm 실행 수는 9/9/9/16 그대로다. 실행 수를 줄이려면 질문을 묶어야 하는데, 묶기는 1단계(PR #81) 리뷰 r1 에서 BLOCKER 가 나왔다. 대소문자만 다른 loose ref 때문에 정책 base 가 바뀔 수 있었다. 그래서 이 설계의 범위(1절·8절)에서 뺐다.
  - 2절 절대 기준(카드·provenance)을 채웠다고 주장하지 않는다.
- 리뷰: Codex 적대 리뷰 r1~r3 는 BLOCK 이었고, 지적은 레인이 고쳤다(r1·r2 는 레인 보고서, r3 는 10절). r4 델타 리뷰는 PASS 였다(tree c0d06200). 그 뒤 ORB-168 이 들어간 main 위로 합쳤고(충돌은 `src/core/hooks.ts` 한 곳), r5 에서 합친 결과 전체를 다시 리뷰했다.
- 실제 데몬에서의 전후 비교는 UAT40 7회차에서 잰다. #79 전 빌드와 머지 빌드를 같은 홈·같은 저장소에서 번갈아 띄운다.
- (2026-11-08 덧붙임) UAT40 7회차 결과, 실제 데몬에서는 오히려 느려졌다. 카드 506→960ms, provenance 459→814ms, merge-gate 1151→2276ms(중앙값)였다. 원인은 Windows 에서 git 읽기마다 작업 개체 보조와 node 실행기를 띄운 것이다(위 측정은 일꾼을 막은 인라인 경로라 이 비용을 재지 않았다). ORB-176 에서 읽기를 바로 띄우도록 고쳤다 — [ORB-176 설계](ORB-176-dev-guide.md).
