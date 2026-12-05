# ORB-542 개발 가이드 - UAT49r3 수정 리뷰가 미룬 결함 후보 7건

근거: GitHub #542 본문 1~7, PR #540 · #541 본문(남은 것 · 기각 사유), 서버 묶음 리뷰 기록(`.claude/runtime/issues/archive/feat-ORB-534-535-538-539-*.review.detail.json` d1 · d3 · d4). 후보마다 고치기 전 코드에서 재현 시험을 먼저 돌려 단언 빨강을 봤다(후보 6 은 설계로 확정).

## 판정

| 후보 | 판정 | 근거 |
|---|---|---|
| 1 연결 확인 중 멈춘 위임이 금액 예산을 막음 | 확정 · 고침 | 재현: probe 중 멈춤 · 준비 단계 멈춤 run 의 원장이 `unpriced`(기대 none). `ledger.ts brainNotCalled` 가 held 만 보고, 위임 run outcome 은 `cancelled` 라 걸리지 않는다. PR #540 이 만든 갈래(#534) |
| 2 구독 Codex 위임 + 금액 리뷰가 전체 unpriced | 확정 · 고침 | 재현: 기본 구독(cli-login) 본 실행 usd null + claude 리뷰 금액 → 원장 `unpriced`(기대 estimated, 리뷰 금액). `addReviewSpend` 가 본 실행 usd null 이면 리뷰 금액을 버리고, `pricingOf` 는 리뷰가 붙으면 구독을 unknown 으로 바꾼다. 고치는 자리는 위임 run 금액(반증 1차) |
| 3 memory_seen 뒤 JSONL 전에 끝나면 결정 기억 영구 누락 | 확정 · 고침 | 재현: '봤다' 줄만 있고 원본 줄이 없는 상태를 심으면 `collectGitDecisions` 가 0(다시 남기지 않음) |
| 4 감사 종류를 바꾼 뒤 이전 요청 실패가 현재 종류에 남음 | 확정 · 고침 | 재현: 이어 읽기 오류가 주소 없이 글로만 담겨, 종류를 바꿔도 보이고 이어 읽기를 멈춘다 |
| 5 main 을 되돌려도 옛 승인이 효력 | 확정 · 고침 | 재현: 합친 뒤 main 을 합치기 전 커밋으로 `update-ref` 해도 `gitDecisionLive` true |
| 6 toastOnly 실패 이유 두 번 | **결함 아님 · 닫음** | ORB-528 가이드(`docs/ORB-524-dev-guide.md` R13 · D10)가 "실패 줄은 그대로" 로 정했고 `orb528-toast-once` 의 'fix4 toastOnly 버튼의 … 는 버튼 곁에 오류 줄이 남아요' 시험이 일부러 고정했다(토스트는 8초 뒤 사라짐 - 실패 이유를 남기는 자리). 바꾸려면 사람 결정 |
| 7 기다림 갈래가 이미 낸 카드 검사보다 앞섬 | 확정 · 고침 | 재현: 낸 시작 카드가 만료된 뒤 앞 이슈가 다시 열리면 '그 이슈가 끝나면 가져가요' 를 약속하지만, 앞 이슈가 끝나도 `nextPickup` 은 같은 판을 집지 않는다 |

## 요구
- R1 (후보 1) 위임이 모델을 띄우기 전에 끝난 run(연결 확인 중 멈춤 · 모델 결과가 unavailable 이고 사용량 없음)은 원장에 `none`(쓴 것 없음)으로 남아 금액 예산을 `BUDGET_UNPRICED` 로 막지 않는다. 모델이 돈 뒤 멈춘 run 과 표지 없는 사용량 모름 run 은 지금처럼 모름.
- R2 (후보 2) 기본으로 따라온 구독(그때의 로그인 방식이 이 PC 로그인 · 환경변수 구독 토큰, 정해 둔 글 없음) 위임에 금액을 아는 리뷰가 붙으면 run 줄 금액(실행 기록 화면)과 원장이 모두 리뷰 금액만이고 상태는 `estimated` 다(본 실행이 API 단가 추정 금액을 내도 더하지 않는다). 리뷰 금액을 모르면 `unpriced`, 본 실행이 쓴 만큼(API 키)이면 지금처럼(본 실행 금액 모름이면 `unpriced`), 이미 저장된 옛 run 은 지금 판정 그대로.
- R3 (후보 3) git 결정 '봤다'(memory_seen `git:*`)만 남고 원본에 끝까지 쓰인 줄이 없는 카드 버전은 다음 메모리 틱이 다시 남긴다. 60초 안에 집은 '봤다'는 건드리지 않고, 원본 줄이 있으면 두 번 남기지 않는다.
- R4 (후보 4) 감사 기록 「더 보기」 오류는 그 요청의 종류에서만 보이고 그 종류의 이어 읽기만 멈춘다. 다른 종류로 바꾸면 그 종류는 오류 없이 이어 읽는다.
- R5 (후보 5) git 결정 기억은 합친 변경(newOid)이 지금 기본 대상 branch 끝의 조상일 때만 지시문에 들어간다. 확인 전 · 끝이 움직인 뒤 다음 확인 전 · 조상 아님 · git 실패는 넣지 않는다. 앞으로 나아간 main 은 다음 확인 뒤 다시 효력.
- R7 (후보 7) 앞 이슈를 기다리는데 이 판의 집기가 이미 끝난 이슈는 '그 이슈가 끝나면 가져가요' 를 약속하지 않고, 기다림 사실과 '낸 시작 카드가 시작 없이 끝났어요 …' 를 함께 말한다. 집기가 끝나지 않은 기다림 이슈는 지금 글 그대로.

## 결정과 가정
- 무인 진행 가정은 상태 JSON `--assume` 에 있다(후보 6 닫음 · 고치는 방식 1~5 · 7 · 리뷰 수렴 기준).
- R1: 판정 근거는 위임이 남기는 서버 표지 `refs.brainNotCalled`(위임 flow 의 `finish` 가 br 없음 · 또는 `br.outcome === "unavailable" && br.usage === null` 일 때만). `cancelled + none` 만으로 가르지 않는다(회수된 run 도 none 이 기본값). 같은 표지가 붙는 보류 `brain:unavailable` 위임도 none 이 된다(registry · orb-look 의 notCalled 규칙과 같음).
- R2: 고치는 자리는 원장이 아니라 위임 run 금액이다(반증 1차 - 원장만 고치면 실행 기록 화면 `runCostText` 가 쓰는 `run.costUsd` 와 원장이 어긋난다). 위임 `flow` 가 시작할 때 `pricingFor(프로필 글, brainRunInfo(profile).brainAuth)` 로 본 실행이 기본 구독인지 정해 두고(원장 `pricingOf` 와 같은 순수 함수 · 같은 입력), 리뷰가 붙었으면 `addReviewSpend` 에 본 실행 금액을 0 으로 넘긴다 → run 금액 = 리뷰 몫(모르면 null · unpriced). 원장은 지금 규칙(리뷰가 붙은 기본 구독은 unknown → run 금액대로)을 그대로 쓴다. 동작 변경: Claude 기본 구독 + 리뷰 run 의 금액이 "본 실행 추정 + 리뷰" 에서 "리뷰 몫" 으로 준다(구독 몫은 금액 예산 밖이라는 ORB-539 규칙과 같음).
- R3: 대조는 키마다 프로세스당 한 번(이 프로세스가 쓴 키 · 대조한 키는 기억). 원본은 줄마다 JSON 으로 읽어 ref 가 같은 완전한 줄만 센다(Codex d2 와 같은 규칙). 지우기는 집은 시각까지 같을 때만(`DELETE … WHERE approval_id = ? AND at = ?`). 재시작 뒤(프로세스 기억이 빈 새 App)에도 원본 줄이 있으면 풀지 않는 것을 시험으로 잰다(반증 1차).
- R5: 확인 결과는 merge 모듈 프로세스 기억(`Map`)이다 - 재시작 뒤 첫 틱 전까지는 넣지 않는다(fail-closed 지연). 틱을 돌리지 않는 프로세스(CLI 한 번 실행 등)는 git 결정 기억을 지시문에 넣지 못한다(막는 쪽). 확인은 `git merge-base --is-ancestor`(0 = 들어 있음, 1 = 아님, 그 밖 = 모름), 끝이 앞으로 움직이면(옛 끝이 새 끝의 조상) 들어 있던 것은 그대로 이어받고 나머지만 다시 묻는다. 한 틱에 묻는 수는 저장소마다 50개까지.
- R7: 서버 `pickupStatus` 의 사람 글(묶이지 않은 글 - viewHash · 판정 · 오류 코드 입력 아님, `GET /api/work/:id` 의 `pickup.why` 로만 나감)만 고친다. `pickupBlocked` · `nextPickup` 은 그대로.

## 범위 밖
- 후보 6(위 표). 사용자가 계속 보는 것: toastOnly 버튼 실패 때 토스트 + 버튼 곁 오류 줄.
- 승인 카드 결정 기억(`collectDecisions`)의 같은 성질(seen 뒤 끝나면 누락) - 그쪽은 "못 남겨도 다시 시도하지 않는다" 가 원래 계약. 후속 후보로 PR 에 적는다.
- 모든 ActionButton 의 실패 토스트 + 곁 줄 중복(공용 동작) · `addMemory` 끊긴 줄 뒤 덧붙이기 · reftable 판별(`extensions.refStorage`) · admission 시험 사유 코드 강화(PR #540 남은 것).

## 설계
- 후보 1: `src/delegate/delegate.ts` `flow` 의 `finish` 가 `refs` 에 `brainNotCalled: true` 를 더한다(조건은 위). `src/budget/ledger.ts` `brainNotCalled` 에 `r.refs?.brainNotCalled === true` 갈래를 더한다(사용량 null 조건은 그대로).
- 후보 2: `src/delegate/delegate.ts` `flow` - `subscriptionMain`(시작할 때 `pricingFor` 로 정함), `finish` 의 `addReviewSpend` 본 실행 금액을 `subscriptionMain && rvSpend !== null ? 0 : br.cost.usd`. `ledger.ts` 는 주석만(그 run 금액은 위임이 리뷰 몫만 남긴다).
- 후보 3: `src/memory/memory.ts` 에 `repairGitSeen(app)` - `memory_seen` 의 `git:%` 줄 중 이 프로세스가 아직 확인하지 않았고 60초보다 오래된 것을 프로젝트별(키의 저장소 첫 커밋 → `project_repos`)로 묶어 원본 파일을 한 번씩 읽어 대조, 줄이 없으면 그 seen 을 지운다. `collectGitDecisions` 맨 앞에서 부른다. `rememberGitDecision` 이 새로 남긴 키는 확인한 것으로 기억한다.
- 후보 4: `ui/src/pages/settings.tsx` - `moreError` 를 `{ path, message } | null` 로, `.catch` 가 `at` 를 담는다. `moreErrorFor(err, path)`(순수, 내보냄)로 지금 종류의 오류만 고르고 `wantMore` · 오류 줄 · 「더 보기」 가 그 값을 쓴다. 다시 빌드한 `web/` 를 같은 커밋에.
- 후보 5: `src/merge/records.ts` - `refTip(common, ref)`(ref 파일 · packed-refs, `refExists` 는 이것으로), `targetRefOf`(지금 sync 길의 대상 고르기를 함수로), 모듈 `reach: Map<common\0target, {tip, yes:Set, no:Set}>`. `refreshGitDecisionReach(app)` 내보내고 `registerTickTask("merge-decision-reach", …)` 로 등록. `gitDecisionStillLive` 마지막 줄은 합친 기록 중 `reach` 의 `tip === refTip(...)` 이고 `yes.has(newOid)` 인 것이 있을 때만 true.
- 후보 7: `src/heartbeat/pickup-scope.ts` `pickupStatus` 의 `blocked !== null` 갈래 안에서 `blocked.code === "waiting_on"` 이고 `pickupSpent(...)` 면 `${blocked.why}. ${SPENT_WHY}` 로 돌려준다(쉬는 담당이 겹쳐도 약속 없는 두 사실). 이미 낸 카드 문장은 상수로 빼 두 곳이 같은 글을 쓴다.
- 기존 시험: `test/memory/orb535-git-decisions.test.ts` 의 `markMerged` 는 main 을 실제로 합친 커밋으로 옮기고(`update-ref`), 효력 확인 전 `refreshGitDecisionReach` 를 부른다 - R5 로 "합친 기록만 있고 main 에 없는" 준비물은 효력이 없어졌기 때문(바꾼 기존 시험과 이유로 PR 에 보고).
- 구현 순서: 1 → 2 → 7 → 3 → 4 → 5(가장 위험, 따로 확인).
- 반증 1차(plan-check) 막힘 2건을 반영했다: ① 후보 3 시험이 재시작 뒤 대조를 재지 않음 → 새 App 시험 2건 ② 후보 2 를 원장에서만 고치면 실행 기록 화면과 원장이 어긋남 → 위임 run 금액에서 고침.

## DoD
- D1 (R1) 연결 확인 중 · 준비 단계 멈춤 위임은 원장 none · 가격 모름 0, 모델이 돈 뒤 멈춤은 unpriced 그대로
- D2 (R2) 기본 구독 + 금액 리뷰 → run 줄 · 원장 모두 estimated · 리뷰 금액만(본 실행 추정 금액도 더하지 않음), 리뷰 금액 모름 · 쓴 만큼 본 실행은 unpriced
- D3 (R1, R2) 원장 단위: 표지 없는 cancelled · 사용량 모름은 unpriced, 리뷰가 붙은 기본 구독 run 은 run 금액대로(위임이 기대는 계약) · 옛 줄 · 쓴 만큼 · 정해 둔 구독은 예전 판정
- D4 (R3) '봤다'만 남은 카드 버전은 다음 틱이 다시 남기고 두 번 돌려도 한 줄, 막 집은 '봤다' · 원본 줄 있음은 그대로, 재시작 뒤(새 App)에도 원본 줄 있음은 풀지 않고 끊긴 줄만이면 푼다
- D5 (R4) 이어 읽기 오류는 그 종류 주소와 함께 담기고 다른 종류에서는 보이지도 멈추지도 않는다
- D6 (R5) 되돌린 main 은 효력 없음 · 확인 전 효력 없음 · 앞으로 나아간 main 은 확인 뒤 효력 · git 이 모르면(합친 커밋이 저장소에 없음) 효력 없음(반증 2차 권고)
- D7 (R7) 기다림 + 이미 낸 카드 끝남은 약속 없음, 기다림만이면 지금 글
- D8 (R1, R2, R3, R4, R5, R7) 닿는 기존 시험 초록(orb534 · orb535 · orb538 · orb539 · review-spend · review-usage · budget · orb536-537-pickup)
- D9 (R1, R2, R3, R4, R5, R7) 위반 주입: 고친 곳을 되돌리면 D1~D7 시험이 단언으로 빨강(구현 뒤 사본으로 확인, 결과는 PR 에)
- D10 (R4) 화면 빌드 도장(web/) 이 소스와 맞다

## 리스크
- R5 는 지시문에 결정 기억이 들어가는 때를 늦춘다(다음 틱까지). fail-closed 라 안전 쪽이지만 사용자가 "합쳤는데 안 들어간다" 로 볼 수 있다 - 틱 주기 안에서 풀린다.
- R2 는 새 위임 run 의 금액을 바꾼다(원장 규칙은 그대로) - 이미 저장된 run 은 그대로라 되돌리기 쉽다.
- R5 는 틱을 돌리지 않는 프로세스에서 git 결정 기억을 넣지 않는다(막는 쪽).
- 후보 3 의 남은 경우: 원본에 쓰다 끊긴 반쪽 줄 뒤에 다시 남긴 줄이 이어 붙는 것은 공용 `addMemory` 의 기존 성질(범위 밖, PR #540 남은 것)이다.
- `architecture.md` git 결정 효력 줄을 새 조건(merge 틱 확인)으로 고친다.

## 리뷰로 더한 것
- Codex r1: `addMemory` 가 끊긴 반쪽 줄 뒤에 개행을 먼저 붙인다 · 조상 확인에서 모름을 따로 기억하고 처음 묻는 것을 먼저 · 위임이 `refs.reviewOnlySpend` 를 남기고 원장이 그 run 을 구독으로 빼지 않는다 · `brainNotCalled` 는 사건 0 인 unavailable 만.
- Codex d1: 끝이 움직여도 지난 모름은 뒤로 묻는다(순서만) · `brainNotCalled` 는 로그를 보지 않는다(원격 준비 정리 로그) · 감사 「더 보기」 읽는 중도 요청 주소로 · DoD 건수 갱신.
- Codex d2: 조상 확인은 한 번도 안 물은 것부터, 그다음 오래전에 물은 것부터 돌아가며(끝이 바뀌어도 순번을 이어 감 - 모름 집합 대신) · `brainNotCalled` 는 금액이 없을 때만 · 종류를 바꾼 뒤 늦게 온 이전 종류의 이어 읽기 응답은 버림(`pathRef`, orb538 소스 모양 시험을 새 모양에 맞춤).
- Codex d3: 이어 읽기 요청 순번(`moreSeq`)으로 마지막 요청의 응답 · 오류 · 읽는 중만 담음(전체 → 작업 → 전체) · 물은 순번 정리를 Set 으로 · 금액 시험에 0.25 단언. 남김: 조상이 아닌 실제 커밋으로 한도 시험(수렴 규칙 - 동작은 코드로 맞고 모름 시험이 같은 순서 규칙을 잰다).
- Codex d4: 종류를 고르면(`pickKind`) 요청 순번을 올리고 읽는 중을 푼다 - 같은 종류로 돌아와도 앞 요청의 읽는 중 · 늦은 오류가 남지 않음 · 읽는 중 시험 더함.
- 전체 게이트 1회차(s3 `delegate-retry` '연결 전 끊겼어도 살아 있는 위임' 빨강): merge 틱이 틱마다 `git` 을 비동기로 기다리는 사이 시험의 가짜 모델(1ms 비활동)이 끝났다 - 회수 판정은 맞았다(reaped 0). 저장소 경로 → 공통 폴더를 기억해 할 일이 없는 틱은 git 을 부르지도 기다리지도 않게 고쳤다(시험은 그대로).
- 기각: 같은 끝에서 얕은 이력으로 바뀐 경우(끝 커밋이 같으면 이력은 바뀌지 않는다 - 지난 확인은 여전히 참) · 메모리 claim 뒤 60초 넘게 멈춘 프로세스의 두 번 쓰기(claim 에서 쓰기까지 동기 구간, 결과는 같은 기억 두 줄로 효력 쪽이 아님 - 파일 잠금은 범위 밖).
