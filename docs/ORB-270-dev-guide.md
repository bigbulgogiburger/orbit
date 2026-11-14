# ORB-270 — 관측: ssh 경고 줄이 조각에 붙음 · 같은 지문 재확인 · 원천 더하기 칸 오류 위치 · 행동 틀 표시 이름

이슈 #270 · 가지 `feat/ORB-270` · 무인 진행(권장안 택함, `(unattended)` 표기는 상태 기록에)

## 요구
| # | 요구 | 근거 |
|---|------|------|
| R1 | 관측 조각·일감 내용에 `** WARNING` ssh 줄이 없다 | 인수조건 1 (S098) |
| R2 | 같은 지문이면 다시 확인을 요구하지 않는다 | 인수조건 2 (S033) |
| R3 | 2단계 칸 오류가 2단계 칸 아래에 보인다 | 인수조건 3 (S100) |
| R4 | 행동 틀 목록에 '서비스 재시작', 저장 단추 꺼진 이유, 저장 뒤 칸 비움 + 알림 | 인수조건 3 (H-13·S099) |

## 설계
- **ssh 경고**(`src/observe/transport.ts`): 읽기 ssh 옵션에 `-o LogLevel=ERROR`(OpenSSH 10 의 양자 내성 경고는 INFO 등급). 그래도 오는 판(다른 빌드·래퍼)을 위해 `withoutSshNotices` 가 정해진 세 줄(`** WARNING: connection is not using a post-quantum…`·`** This session may be vulnerable…`·`** The server may need to be upgraded.…`)만 stderr 에서 지운다 — 원격 명령의 stderr 와 비슷한 앱 로그 줄은 그대로, 지울 게 없으면 원문 그대로.
- **같은 지문**(`ui/src/pages/observe.tsx`, `ui/src/lib/observe-add.ts` `sameFingerprint`): 받은 지문 = 확인된 지문이면 초록 "✓ 받은 지문이 확인된 지문과 같아요 — 다시 확인하지 않아도 돼요." 만, 「지문 확인·저장」 없음. 다르면 전과 같이 노란 안내 + 저장 단추.
- **칸 오류**(`fieldProblem`): 서버 거절 문구의 「칸 이름」(`commands.ts` `bad(field)`)을 표로 단계·칸 열쇠에 맞춰, 그 단계로 돌아가고 그 칸 아래에 해요체 "이 칸의 값이 받을 수 있는 모양이 아니에요 — 고친 뒤 다시 저장해 주세요"(`role=alert`, `aria-invalid`). 칸을 고치면 지운다. 표에 없는 칸·칸 이름 없는 거절은 맨 아래 그대로.
- **행동 틀**: 종류 선택지와 목록이 같은 `ACTION_KIND` 표 — 목록 "UAT-restart: 서비스 재시작 · orbit-e2e-app"(`actionLine`). 꺼진 저장 단추 아래 이유(`actionSaveBlocked`), 저장 뒤 이름·대상 칸 비움 + "행동 틀을 저장했어요".

## 시험 (새 파일 없음 — 샤드 배정 그대로)
- `test/observe/observe.test.ts` — 가짜 ssh 가 경고 3줄을 stderr 로 내도 일감·사건에 없음, 인자에 `-o LogLevel=ERROR`(대상 앞) / 지우기는 정해진 세 줄만(CRLF·비슷한 줄·빈 글)
- `test/observe/ui-structure.test.ts` — 지문 같음 판정·화면 분기 / 칸 오류 표·모르는 칸 / 행동 틀 표시·꺼진 이유·저장 뒤 비움

## 범위 밖
- 서버 오류 문구 해요체 전체(#260) — 맨 아래 오류(칸 이름 없는 거절)는 서버 글 그대로
- `docs/planning/decisions.md`·`docs/data-boundary/boundary-table.md`

## 화면 확인
- 2026-11-15 맥 · 이 가지 데몬(임시 홈, 127.0.0.1:4797, 지문이 같은 ssh 원천 + 행동 틀 UAT-restart) · Aside repl: 원천 카드에 초록 "받은 지문이 확인된 지문과 같아요" · 「지문 확인·저장」 없음 / 행동 틀 "UAT-restart: 서비스 재시작 · orbit-e2e-app", 빈 칸에 꺼진 이유 / db-restart 저장 → 알림 "행동 틀을 저장했어요" · 두 칸 비움 / 원천 더하기에 서비스 이름 "bad name!" → 원천 저장 누르면 2/3 단계로 돌아가 「서비스 이름」 칸 아래 붉은 해요체 — 스크린샷 scratchpad `orb270-source.png`·`orb270-action-saved.png`·`orb270-field-error.png`(커밋 안 함)

## 리뷰
- Codex 1라운드 PASS
