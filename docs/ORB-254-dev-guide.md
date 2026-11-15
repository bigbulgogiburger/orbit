# ORB-254 결정 카드와 승인 카드의 모양 맞추기 · 카드 안 말투

## 요구
UAT43 gates E-24·E-25 와 감사 댓글(S014·S084·S093)이에요. 같은 "사람 결정" 카드인데 결정 카드(저장소 변경)와 승인 카드의 답 순서·적용 자리·추천 모양이 달라요. 카드 안 말투도 섞여 있어요. 종류 표지와 적용 확인창의 낱말도 틀렸고, 권한 넓히기 본문에는 시각이 ISO 원문으로 나와요.

## 결정 (무인 — 이슈 '수정 방향(권장안)', `(unattended)`)
- 공통 부품은 `ui/src/components/card-answers.tsx` 하나예요: `ApplyRow`(적용 줄 — 카드 맨 위 오른쪽), `CardRecommend`('추천' + 상태 칩 + 이유 줄), `answerOptions`(답 선택지 — 승인이 마지막). 두 카드가 모두 이것만 써요.
- 순서는 승인 카드 쪽(거절·보류·승인)으로 맞췄어요. 승인을 실수로 누르기 어렵게 하려는 거예요. 순서는 표시용 사본만 바꾸고, 서버 선택지·화면 해시는 그대로예요.
- `answerOptions` 는 훅 없는 그리기 함수라 화면이 바로 불러요. 그래서 답 단추가 부르는 쪽 트리에 들어가고, 기존 화면 시험 하네스가 그대로 단추를 봐요(하네스에 진짜 부품을 잇는 `test/helpers/card-answers-mock.ts`).
- 승인 카드에서 긴 본문 앞에 답 단추를 두는 규칙(ORB-208)은 지켰어요: 적용 줄 → 추천 → 답할 수 있는 사람 → 답 → 본문 순서예요.
- 말투: 결정 카드 선택지 효과·추천 이유와 승인 카드 종류별 선택지 효과는 서버 카드 화면 해시에 든 글이에요. 그래서 서버 글은 두고, 화면에서만 해요체로 바꿔 보여요(`ui/src/lib/card-text.ts`). 모르는 글은 그대로 둬요. 서버가 새로 만드는 본문만 해요체로 고쳤어요: 무인 로컬 실행 카드 본문, 권한 넓히기 본문의 '근거 실행 기록'과 'YYYY-MM-DD HH:mm' 시각. 이미 낸 카드의 본문은 그대로예요. 전체 말투 정리는 ORB-260 이 맡아요.
- 종류 표지: 무인 로컬 실행 '끄기' 요청은 '무인 로컬 실행 끄기'로 보여요(목록·열린 카드·상세 모두).
- 적용 확인창은 '승인' 고정이 아니라 누른 선택지 낱말로 말해요(한도 올리고 재개·확정·켜기 …). 적용된 카드에는 "아래 본문은 카드를 낸 때의 상황이에요" 한 줄을 붙였어요(예산 카드 본문의 '멈춰 있어요'가 지금 상태처럼 읽히지 않게).

## 손댄 파일
- 화면: `ui/src/components/card-answers.tsx`(새), `ui/src/lib/card-text.ts`(새), `ui/src/pages/repo.tsx`, `ui/src/pages/approvals.tsx`, `ui/src/lib/decision.ts`(approvalApplyText 낱말), `web/` 다시 빌드
- 서버: `src/approvals/kinds.ts`(본문 해요체), `src/approvals/brain-permission.ts`(실행 기록 줄·시각 `whenText`)
- 시험: `test/web/orb254-card-shape.test.ts`(새 5건), `test/helpers/card-answers-mock.ts`(새). 하네스 연결은 `orb183-186-187-ui`·`orb208-actions-copy`·`repo-actions`, 바뀐 동작은 `orb208-ui`(적용 줄 안 이유 글)·`orb200-brain-permission`(본문 낱말·ISO 없음)

## DoD
- [x] 두 카드의 답 순서·적용 자리·추천 모양이 같다(화면 시험 `orb254-card-shape`)
- [x] 360·1280 스크린샷(가로 넘침 없음): `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o254/o254-decision-360.png`, `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o254/o254-decision-1280.png`, `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o254/o254-approval-360.png`, `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o254/o254-approval-1280.png`, 접수 뒤 적용 줄 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o254/o254-approval-answered-1280.png`. 확인창 글은 "'보류'(으)로 접수한 답을 적용해요"로 나와요.
