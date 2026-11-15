# ORB-265 꺼진 단추에는 눈에 보이는 이유 한 줄

## 요구
UAT43 에서 양식 단추가 꺼져 있는데 왜 꺼졌는지 보이는 글이 없었어요(이유가 마우스를 올려야 뜨는 title, 글을 넣으면 사라지는 자리글, 브라우저 기본 풍선뿐). K-55·A-12·B-22·G-05·I-03·I-09·I-23·K-08·K-37·S056·S126·Z-23, 반대 경우 S079(끊을 고객사가 없는데 「끊기」가 켜짐).

## 확인한 것과 결정 (무인 — 이슈 '수정 방향(권장안)', `(unattended)`)
- 공통 부품: `ActionButton` 이 `disabledReason` 을 받아, 꺼졌을 때 단추 바로 뒤에 이유 한 줄(`Why`)을 그리고 `aria-describedby` 로 묶어요. title 은 보조로만 남겼어요. 다른 탭 로그인이 바뀐 띠(ORB-245) 때는 그 이유가 우선이라 이 줄을 그리지 않아요.
- 끄는 조건과 이유를 한 목록에서 같이 만들어요(`ui/src/lib/form-why.ts` 의 `firstWhy`) — 조건만 바뀌고 이유가 어긋나는 일이 없게요. 화면별 이유 함수: `evalsWhy`(채점 기준 최대 8개), `overSizeWhy`(24KB), `draftLockWhy`, `jobPathWhy`(서버 job 규칙과 같은 판정), `missingWhy`.
- 정적 시험: 화면 소스의 꺼질 수 있는 실행 단추(73곳) 모두가 `disabledReason` 을 갖거나, 같은 파일에서 `<Why why={…Why}>` 로 이유를 보여야 해요. 허용 목록은 7곳이고 각자 이유가 바로 옆에 이미 보이거나(머지·push·승인 적용·첫 세팅 목록) "바꾼 것이 없어 꺼진" 저장 단추예요.
- "바꾼 것이 없어 꺼진" 저장 단추(역할 바꾸기·지침 저장·두뇌 저장·상한 저장·실행 장소 같은 곳)는 줄을 깔지 않고 title 로만 둬요 — 입력하기 전부터 화면 곳곳에 같은 줄이 늘어서지 않게요. 고를 다른 실행 장소가 아예 없으면(Z-23) 그건 이유 줄로 보여요.
- 필수 칸: 브라우저 기본 풍선 대신 앱 안내. 화면 전체에 한 번 거는 `installRequiredHint`(`ui/src/lib/required-hint.ts`)가 제출 때 오는 invalid 이벤트를 막고, 틀린 칸에 빨간 테두리(aria-invalid)와 "대상 이름·Jenkins 주소을(를) 모두 채워 주세요" 한 줄 알림을 띄우고 첫 칸에 초점을 줘요. 검사 규칙은 그대로라 제출은 여전히 막혀요. 배포 대상 폼은 저장 단추 아래에 빈 칸·job 경로 이유를 따로 보여요.
- job 경로: 서버 글 "job 경로 오류" 를 "job 경로는 '/' 로 나눈 이름(영문·숫자·_ . - 와 띄어쓰기)만 … — 예: folder/job" 로 바꾸고, 화면도 입력 중에 같은 글을 칸 아래 보여요.
- 할 일이 없으면 주 단추를 꺼요: 끊을 고객사가 없으면 「끊기」, 이미 이은 고객사면 「잇기」가 꺼지고 이유가 보여요(S079).
- 권한 때문에 꺼진 단추(#244 후속 — 두뇌·하트비트·스킬·기억·관측 틀·배포 대상)도 같은 줄로 이유를 보여요.

## 손댄 파일
- 공통: `ui/src/components/common.tsx`(ActionButton disabledReason, Why id), `ui/src/lib/form-why.ts`(새), `ui/src/lib/required-hint.ts`(새), `ui/src/main.tsx`
- 화면: skill-draft·skills·memory·budget·sism·channels·exec·heartbeat·brains·observe·observe-template·projects·trackers·work·approvals 페이지, deploy·first-setup·agent-builder·brain-dialog·host-changes·merge-gate·observe-secrets 부품, `web/` 다시 빌드
- 서버: `src/deploy/store.ts`(job 경로 거절 글)
- 시험: `test/web/orb265-disabled-why.test.ts`(새 5건), `test/web/action-button.test.ts`(+1), `test/web/orb195-ui.test.ts`(하네스에 form-why·permissions)

## DoD
- [x] 목록의 각 화면에서 꺼진 단추 옆 이유 — 시험(UAT 항목별 표) + 브라우저: 예산 새 정책 "한도를 넣거나 '무제한'을 골라 주세요" 사진 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o265/o265-budget.png`, SI/SM 프로젝트 잇기 「끊기」 꺼짐 + "끊을 고객사가 없어요 — 이을 고객사를 골라 주세요" 사진 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o265/o265-sism-link.png`, 공수 「확정 카드 받기」 이유 연결, 스킬 제안 25KB → "24KB 를 넘었어요(지금 25.0KB) — 줄여 주세요" 사진 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o265/o265-skill-propose.png`
- [x] 정적 시험 — 이유 없이 꺼지는 실행 단추가 생기면 실패(약화 사본: 예산 이유 하나 빼면 실패)
- [x] 필수 칸이 비면 풍선 대신 앱 안내 — 브라우저(실제 앱에 건 전역 안내로 필수 칸 둘 빈 폼 제출): 제출 안 됨, 빈 두 칸 빨간 테두리, 첫 칸 초점, 알림 "대상 이름·Jenkins 주소을(를) 모두 채워 주세요", 입력하면 그 칸 테두리 풀림. 사진 `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/f755ee84-d197-40db-a426-035514eabfcc/scratchpad/o265/o265-required.png`
