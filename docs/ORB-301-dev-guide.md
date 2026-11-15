# ORB-301 — 만료 배포 카드 이유 · 하트비트·진단 줄이 바뀐 상태를 못 따라감 · 홈 칩

이슈 #301 · 가지 `feat/ORB-301` · 무인 진행(이슈 본문 '수정 방향' 그대로, `(unattended)` 표기는 상태 기록에). **판정(HOLD·STALE·적용된 답만 효력)은 바꾸지 않았다** — 보이는 글과 길, 기록의 출처만.

## 최신 main(#303 머지 뒤)에서 다시 확인
| # | 항목 | 지금 main | 고침 |
|---|------|-----------|------|
| 1 | Z-37 만료 배포 카드 영어 이유 · 만료 뒤 '기한' | **이미 고쳐짐(#303, ORB-289)** — `endedCardView` 가 배포 이유를 `deploy-text` 문장으로, 기한은 열린·접수 카드만. 남은 것: 서버 `cardStale` 의 catch 가 `STALE_COMMIT`·`INTENT_CHANGED` 같은 배포 자신의 HOLD 코드까지 `DEPLOYMENT_UNVERIFIED` 로 묶음 | `src/deploy/card.ts` `staleCode` — HOLD 코드면 그 코드, 그 밖(읽기 실패 등)만 `DEPLOYMENT_UNVERIFIED`. 어느 쪽이든 낡음(fail-closed) |
| 2 | 적용된 배포 카드 '결과는 위에' 인데 아래 · 결과 줄 'ESTOP' 원어 | 기한은 #303 에서 고쳐짐. 배포 결과(`DeployApproval`)는 아직 본문 아래, 적용 결과 문구 `…ESTOP 을 다시 확인해요` | `DeployApproval` 을 상태·결과 칸 바로 아래(본문 위)로. 서버 적용 문구 '배포 요청을 보낼 때 모두 멈춤 상태를 다시 확인해요' |
| 3 | Z-01 하트비트 '? 격리 장소 · docker 엔진 확인 전' | context 장소면 하트비트가 늘 null(`orb185-engine-context` — 기본 엔진 검진은 그 엔진을 말해 주지 못해서) | 아래 '3번' 절 |
| 4 | 진단 줄이 ESTOP 풀린 뒤에도 '모두 멈춤 중'+「모두 멈춤 풀기」 | 진단 기록(skipped `ESTOP: …`)을 지금 상태와 견주지 않음 | `GET /api/observe/work/:id` 에 `estop`(지금 값). `diagnosisNote(…, estopNow)` — ESTOP 으로 건너뛴 기록인데 지금 꺼져 있으면 '그때 모두 멈춤 중이라 건너뛰었어요 — 지금은 풀렸으니 다시 진단할 수 있어요', 링크 없음. ESTOP 을 켜고 끄면 `heartbeat` 변경 알림(SSE)으로 화면이 다시 읽는다 |
| 5 | 사람이 누른 진단이 '트래커 · 일감 집기' | 관측 점유 깨움(`registerOpsWake`)이 늘 `source:"tracker"`·`trigger:"auto"` | `OpsWake.begin` 에 `trigger` — 사람 = `manual`·`human`, 자동 = `tracker`·`auto`. 화면 `wakeWho` — 관측 진단 깨움은 '관측 진단', 출처는 '사람이 깨움' / '관측 일감' |
| 6 | 사람이 멈춘 맡기기가 홈에 '마쳤어요' · 멈춤 이유 뒤 worktree 경고 | 홈 제목이 running 아니면 늘 '마쳤어요', 맡기기 요약에 늘 `SANDBOX_NOTE` | `runNewsTitle` — 멈췄어요/실패했어요/보류했어요/마쳤어요. 요약의 작업공간 경고는 작업공간을 만든 뒤·사람이 멈추지 않은 결과에만 |
| 7 | 홈 칩 「막힘 · 빈틈」·「경보」가 같은 거르기 | 둘 다 `filter === "alert"` | 칩 하나로 합침 '막힘·빈틈 N · 경보 M'(아래 탭 '막힘·경보'와 같은 거르기). 경보가 있으면 빨강 |
| 8 | AI 리뷰 안 돌린 변경 — 카드 '오래됨(STALE_TREE)' vs 게이트 '미실행' | 카드는 이 변경 리뷰가 없으면 저장소의 다른 리뷰를 빌려 봄(`orb149-own`) | 카드도 이 변경의 리뷰만(`changeReviews`) — 게이트와 같은 출처, 없으면 '미실행'. 둘 다 HOLD 쪽이라 판정은 같다 |
| 9 | '새 커밋이 오면 답이 적용되지 않아요' vs 빈 커밋은 이어짐 | 동작은 tree 기준(맞음), 문구만 커밋 | 결정 카드 '변경 내용(tree)이나 정책이 바뀌면 … 내용이 같은 커밋(빈 커밋·메시지만 고침)은 그대로 이어져요', 다른 변경 카드 절·사람 검토 확인 글도 tree 로 |

## 3번 (B4 #304 머지 뒤 그 위에)
- #304(ORB-297)가 장소 검진 마지막 결과를 데몬이 켜진 동안 기억한다(`lastLocationDoctor` — 장소 지문이 같을 때만). 하트비트는 모듈끼리 import 하지 않으므로 `core/hooks.ts` 에 `registerLocationEngine`/`locationEngineOf` 를 두고 exec 가 등록한다(그 장소가 docker 이고 지금 설정의 검진 결과가 있으면 `ok`, 없으면 null).
- `heartbeatOverview` 는 context 장소면 그 장소의 결과를, 아니면 예전처럼 기본 엔진 검진 표를 쓴다. 읽다 오류면 null. 검진을 마치면 exec 변경 알림(SSE)으로 하트비트 화면이 다시 읽는다.
- 모름은 그대로 모름 — 검진 전·context 를 바꾼 뒤·데몬을 다시 켠 뒤는 '? 확인 전'. 실패면 '! docker 엔진이 안 돼요'.

## 시험
- 새 `test/web/orb301-display.test.ts`(s4) 6건 — context 장소 검진 뒤 하트비트 엔진 true·context 바꾸면 null / 배포 카드 STALE_COMMIT 만료·한국어·적용 문구 ESTOP 원어 없음 / 배포 결과가 본문 위 / 진단 줄 ESTOP 풀림·API 의 `estop` 이 켬·끔을 따라감 / 사람이 누른 진단 깨움 = manual·human·'사람이 깨움 · 관측 진단' / 홈 제목·칩 하나·tree 문구. 고친 파일만 되돌리면 여섯 다 단언으로 실패(확인함)
- 고친 단언: `test/runner/card.test.ts`(새 tree 의 AI 리뷰 = `NOT_RUN`·reviewId 없음 — 옛 '오래됨' 단언을 같은 세기로 바꿈) · `test/runner/request-git.test.ts`(ORB-79 — HEAD 가 움직인 뒤 새 카드 AI 칸 `NOT_RUN`·reviewId 없음, 전량 게이트에서 찾음) · `test/delegate/delegate.test.ts`(멈춤 요약에 '사람이 멈췄어요'·작업공간 경고 없음 — 단언 더함) · `test/observe/observe.test.ts`(`begin` 에 `trigger` 인자)

## 화면 확인
- 2026-11-15 맥 · 이 가지 데몬(임시 홈, ORBIT_DEV=1, 127.0.0.1:4814) · Aside repl — 씨앗: 앞 변경 검사·AI 리뷰 → 새 커밋은 검사만, 사람이 누른 관측 진단 깨움, 사람이 멈춘 맡기기 실행. 홈 요약 칩 셋('결정 0 · 적용 대기 0' / '막힘·빈틈 1 · 경보 0' / '일하는 중'), 소식 '맡기기 실행을 멈췄어요 · 사람이 멈췄어요(두뇌)'(작업공간 경고 없음) / 하트비트 최근 깨움 '사람이 깨움 · 관측 진단' / 결정 카드 AI 리뷰 '미실행'(게이트와 같음)·'변경 내용(tree)이나 정책이 바뀌면 … 내용이 같은 커밋(빈 커밋·메시지만 고침)은 그대로 이어져요' — 스크린샷 scratchpad `u301/orb301-{home,heartbeat,repo}.jpg`(커밋 안 함). 배포 카드(Jenkins)·docker 장소 검진은 실제 대상이 없어 시험으로만 확인(`orb301-display` 1·6번). 데몬 내림
