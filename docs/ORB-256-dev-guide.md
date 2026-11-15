# ORB-256 같은 것을 두 탭(또는 두 사람)이 볼 때

## 요구
UAT43 B-32·배포 부수·E-10 이에요. 다른 탭이 저장하면 지침 칸이 되돌아가 멈추고 「새로 읽기」 단추가 없어요. 409 알림에서 풀 길이 없어요. 고르던 배포 대상이 꺼지면 단추가 이유 없이 꺼져요. 다른 탭이 먼저 답하면 열린 확인창이 말없이 사라져요.

## 확인한 것과 결정 (무인 — 이슈 '수정 방향(권장안)', `(unattended)`)
- 지침 칸 두 시나리오는 최신 main(#277 의 ORB-240)에서 다시 재 봤어요. 안 고친 탭은 조용히 새 글을 받고 입력도 되돌아가지 않아요. 고치던 탭은 덮지 않고 띠와 「새로 읽기」를 보여요. 그래서 남은 것만 고쳤어요: 띠 글을 "무엇을 누르면 어떻게 되는지"(지금 고친 것은 사라져요)로 바꿨고, 알림 글과 단추가 '새로 읽기'를 두 번 말하지 않게 했어요. 두 시나리오는 실제 컴포넌트를 그리는 시험으로 고정했어요.
- 409(지금 상태와 부딪힘)는 모든 실행 단추(`ActionButton`)에서 공통으로 처리해요: 알림에 「새로 읽기」 단추가 붙고, 누르면 화면의 읽기를 모두 다시 해요(`bumpChange`). 알림 상자 본문은 여전히 클릭이 통과하고, 클릭을 받는 건 닫기 단추와 이 알림 단추뿐이에요. 오류 글을 바꿔 다시 던지는 지침 저장도 코드를 남겨요.
- 승인 카드: 열려 있던 같은 판이 내가 보내지 않은 답으로 닫히면 "다른 곳에서 먼저 답했어요" 알림을 띄워요. 결정 카드 쪽은 ORB-252 가 같은 규칙으로 처리해요(묶음에서 합쳐짐).
- 배포 카드 받기: 고르던 대상이 다시 읽은 목록에서 쓸 수 없게 되면(꺼짐·다시 확인 필요·지움) 그 이름으로 한 줄을 보여요. 단추가 이유 없이 꺼지지 않아요.
- "내 글로 덮어쓰기"는 만들지 않았어요(이슈 권장안대로).

## 손댄 파일
- 화면: `ui/src/lib/concurrent.ts`(새), `ui/src/lib/store.ts`(알림 단추), `ui/src/components/toaster.tsx`, `ui/src/components/common.tsx`(409 → 새로 읽기), `ui/src/pages/org.tsx`, `ui/src/pages/approvals.tsx`, `ui/src/components/deploy.tsx`, `ui/src/lib/clarify.ts`(알림 글), `web/` 다시 빌드
- 시험: `test/web/orb256-concurrent.test.ts`(새 5건). 기존 시험은 `toaster`(클릭 받는 요소에 알림 단추 더함), `orb197-builder-ui`(띠 글 이름), `orb183-186-187-ui`(react 대역)를 고쳤어요.

## DoD
- [x] 두 탭 지침 시나리오 둘 다 — 입력이 되돌아가지 않고 「새로 읽기」로 풀려요(화면 시험 + 브라우저 두 탭)
- [x] 409 알림에 「새로 읽기」 — 브라우저: 실시간 소식을 끊은 탭이 낡은 판으로 저장 → 알림 "다른 곳에서 먼저 바뀌었어요 [새로 읽기]" → 누르면 다시 읽고 편집 칸 띠로 이어져요. 사진 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o256/o256-409-toast.png`, 편집 칸 띠 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o256/o256-conflict.png`
- [x] 다른 탭 답 → "먼저 답했어요" 알림 — 브라우저: 확인창을 연 채 다른 곳에서 답함 → 확인창이 닫히고 알림이 떠요. 사진 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o256/o256-answered-elsewhere.png`
- 배포 대상 한 줄은 Jenkins 대상이 있어야 화면에 나와서 화면 시험으로만 확인했어요.
