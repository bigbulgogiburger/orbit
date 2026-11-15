# ORB-289 — 낡은·만료된 승인 카드가 답할 수 있게 보이던 것 · 만료 이유 영어 원값

이슈 #289 · 가지 `feat/ORB-289` · 무인 진행(권장안 택함, `(unattended)` 표기는 상태 기록에)

## 항목별 원인과 고침
| 항목 | 원인 | 고침 |
|------|------|------|
| E-22 낡은 착수 카드가 '결정 대기'+답 단추 | `delegate-start` 의 낡음 판정(`startStaleReason`)이 적용 때만 돌았다 | 종류에 `expireWhenStale: true` — 카드를 읽을 때(GET·목록·쓸기)도 낡음을 보고 바로 만료. 낡은 카드엔 답도 접수되지 않는다(`receiveApproval` 이 만료 상태로 거절). 적용 막힘(fail-closed)은 그대로 |
| G-27 '만료 — deadline' · G-34 '만료 — TARGET_UNAVAILABLE' | 화면이 서버 원값을 `hideCodes` 로만 거쳐 보였다(한 낱말 코드는 그대로 남음) | `ui/src/lib/card-text.ts` `endedCardView` — 한국어 문장 + 다음 길(새 판 보기 / 배포 카드 새로 받기 → 프로젝트 / 일감 보기), 원값은 `CodeHint` 작은 표지 |
| G-34·S54 끝난 카드에 '기한: N분 뒤' | 기한 줄을 상태와 무관하게 보였다 | 열린·접수 카드에만 |
| S54 '적용한 결과는 위에 있어요' 인데 결과가 아래 | 상태·결과 칸과 서버 행동 실행 칸이 본문 아래였다 | 둘 다 본문 위로 옮김(적용 단추·추천 다음) |
| S15 거절 적용도 초록 '✓ 적용됨' | 머리 칩이 `StateBadge k={a.status}` | 스킬 카드의 `cardBadge` 재사용 — ✓ 적용됨 · 승인(초록) / ✕ 적용됨 · 거절 / ◇ 적용됨 · 보류. 목록·머리·적용 줄 셋 다 |
| E-24 '승인 요청이 기다려요' | 대화 칸만 다른 이름 | '착수 카드가 결정을 기다려요' |
| 대체됨(↻)에 이유·새 판 링크 없음 | superseded 는 아무 안내가 없었다 | 같은 `endedCardView` — 같은 카드의 열린 새 판을 찾아 '새 판 보기' |

## 범위 밖
- 스킬 화면(`skills.tsx`)·명령 틀 화면(`observe-template.tsx`)의 카드 만료 이유 원문 — 이번 이슈 목록 밖(승인 카드 화면만), 같은 함수로 바꿀 수 있다
- 착수 카드 제목의 '을(를)'(서버 문구, #293)

## 시험
- 새 `test/web/orb289-ended-cards.test.ts`(s4): 실제 착수 카드 — 일감 백로그→할 일 뒤 `getApproval` 만으로 만료·보류 답 거절·화면 글 '카드를 낸 뒤 일감이 바뀌었어요'+일감 보기 / `endedCardView` 원값 표(deadline·TARGET_UNAVAILABLE·CARD_EXPIRED·모르는 코드·대체·새 판) — 어떤 종류·상태에서도 영어 원값이 본문에 없음 / 승인 화면 소스: 기한 조건·결과가 본문 위·다음 길 링크·적용 칩 셋·대화 칸 이름
- 고친 단언(새 동작에 맞춤, 세기 같거나 더 셈): `test/delegate/start-card.test.ts`(적용 전 읽기만으로 만료 단언 추가, 적용 거절 문구는 만료 상태+이유), `test/approvals/orb200-brain-permission.test.ts`(넓힌 순간 만료·답 거절·적용 거절), `test/web/orb183-186-187-ui.test.ts`(적용 칩 = `CardState`/`cardBadge`, 승인만 초록), `test/web/orb255-run-text.test.ts`(만료 줄이 `endedCardView`·`CodeHint`)
- 단일 파일로 돌림(측정 중 메모리): 착수 카드·승인 화면 관련 18개 파일 초록

## 화면 확인
- 2026-11-15 맥 · 이 가지 데몬(임시 홈, 127.0.0.1:4812, ORBIT_DEV) · Aside repl: 스스로 집기 리드 → 「지금 한 바퀴」로 착수 카드(결정 대기·기한 보임) → 일감 백로그→할 일 → 카드를 다시 열자 '↻ 만료 — 카드를 낸 뒤 일감이 바뀌었어요 · 일감 보기', 답 단추 0개, 기한 줄 없음 — 스크린샷 scratchpad `u289/orb289-card.jpg`(커밋 안 함)

## 리뷰
- Codex r1: PASS · 지적 0(관련 시험 153건·타입 검사·빌드 확인)
