# ORB-261 — 「만들기」를 빠르게 두 번 누르면 같은 일감이 두 개 생기던 문제

이슈 #261 · 가지 `feat/ORB-261` · 무인 진행(권장안 택함, `(unattended)` 표기는 상태 기록에)

## 요구
| # | 요구 | 근거 |
|---|------|------|
| R1 | 제출을 두 번 연속 불러도 요청은 한 번 | 인수조건 1 |
| R2 | 만들기 창 공통 부품에서 한 번에(일감·목표·프로젝트·에이전트 양식·저장소·사람·두뇌) | 수정 방향 |

## 설계
- 화면은 `busy` 상태값으로만 막았는데, 상태는 다시 그린 뒤에야 단추를 끈다 → 같은 순간 두 번째 제출이 지나갔다. 그 자리에서 `true` 가 되는 ref 를 더해 다시 그리기 전 두 번째 제출을 무시한다. 끝나면(성공·실패 모두) 푼다.
- `ui/src/components/spec-form.tsx`(만들기 창 공통 양식 — 일감·목표·프로젝트·에이전트 양식·저장소·사람) `pending`, `ui/src/components/brain-dialog.tsx`(두뇌 만들기·고치기) `pending`, `ui/src/components/common.tsx` `ActionButton` `running`(눌러서 실행하는 단추 전부 — 확인창의 확인 단추 포함).
- 서버 멱등 키(선택)는 이번엔 하지 않았다 — 화면 밖(CLI·API 직접) 중복은 범위 밖.

## 시험 (새 파일 없음 — 샤드 배정 그대로)
- `test/web/action-button.test.ts` — 진짜 `common.tsx`: 같은 렌더의 처리기를 두 번 불러도 `onAct` 한 번·끝난 뒤 다시 됨·확인 단추 두 번도 한 번 / 진짜 `spec-form.tsx`: 같은 렌더의 제출을 두 번 불러도 `onSubmit` 한 번·끝난 뒤 다시 됨·실패해도 잠금 풀림 / 두뇌 양식 소스. 잠금을 빼면 해당 시험이 실패함을 확인

## 범위 밖
- 일감 대화(`work-chat`)·만들기 대화(`clarify-chat`) 보내기, 배포 카드 받기 등 양식 밖의 제출 · 서버 멱등 키 · `docs/planning/decisions.md`·`docs/data-boundary/boundary-table.md`

## 화면 확인
- 2026-11-15 맥 · 이 가지 데몬(임시 홈, 127.0.0.1:4793) · Aside repl: 일감 만들기 창에 제목을 쓰고 「만들기」를 두 번 빠르게(dblclick) → `/api/work` 에서 그 제목 일감 1건 — 스크린샷 scratchpad `orb261-work.png`(커밋 안 함)
