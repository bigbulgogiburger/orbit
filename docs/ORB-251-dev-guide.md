# ORB-251 — 확인창: 금고 비밀 지우기 · 두뇌 지우기 · 은퇴 · 만들기 대화 닫기

이슈 #251 · 가지 `feat/ORB-251` · 무인 진행(권장안 택함, `(unattended)` 표기는 상태 기록에)

## 요구
| # | 요구 | 근거 |
|---|------|------|
| R1 | 금고 비밀 지우기 단추는 전부 확인창을 거친다 | 인수조건 1 (J-22) |
| R2 | 두뇌 지우기 확인창이 되돌릴 수 없음·금고 키도 지워짐·쓰는 에이전트를 말한다 | 인수조건 2 |
| R3 | 은퇴 확인창이 멈추는 것과 되돌릴 수 없음을 말하고, 은퇴한 에이전트 화면은 읽기 전용 | 인수조건 2 (B-36) |
| R4 | 설명해서 만들기 대화 중 Esc·바깥 누르기는 묻는다(빈 대화는 그냥 닫힘) | 인수조건 3 |
| R5 | 지울 수 없는 대상(쓰는 프로젝트가 있는 실행 장소·쓰는 에이전트가 있는 두뇌)의 확인창은 실행 단추 없이 「닫기」만 | UAT43 감사 댓글 (J-33) |

## 설계
- **문구 한 곳**(새 `ui/src/lib/confirm.ts`, 순수 함수): `secretDeleteConfirm(무엇)` → "<무엇>을 금고에서 지울까요? / 지우면 다시 넣을 때까지 이 연결을 쓰지 못해요. 되돌릴 수 없어요 — Orbit 에도 값이 남아 있지 않아요."(조사 을/를은 받침으로, 한글이 아니면 '을(를)'), `brainDeleteConfirm(두뇌, 에이전트들)`, `retireConfirm(이름)`, `builderDirty`·`CLOSE_CHAT_CONFIRM`.
- **비밀 지우기 네 곳**에 `ActionButton confirm … danger`: 트래커 토큰·이메일(`pages/trackers.tsx` 작은 `SecretDelete`), 배포 Jenkins 토큰·사용자 이름(`components/deploy.tsx`), 관측 비밀 다섯 칸(`components/observe-secrets.tsx`), 두뇌 API 키(`components/brain-dialog.tsx` — 같은 문구 + "키를 다시 넣을 때까지 이 두뇌는 돌지 않아요"). 창구는 환경변수 이름만 받아 금고 지우기가 없다.
- **두뇌 지우기**(`pages/brains.tsx`): "두뇌 <이름>을 지워요. 되돌릴 수 없어요." + 금고 키 두뇌(키 있음·모름)면 "금고에 넣어 둔 이 두뇌의 API 키도 함께 지워져요." + 이 두뇌를 쓰는 은퇴 안 한 에이전트가 있으면 "지금은 지울 수 없어요: a, b, c 외 N명 — 먼저 에이전트의 두뇌를 바꿔 주세요"(서버 `assertBrainUnused` 와 같은 기준 — 서버는 그대로 거절한다).
- **은퇴**(`pages/org.tsx`): 하트비트로 깨우지 않음 · 일을 맡지도 스스로 집지도 않음 · 대화·지침·두뇌·꾸미기를 더 고칠 수 없음 · 되돌릴 수 없음(서버 `STATUS_NEXT.retired = []`) — 새 에이전트를 만들어야 함, 지난 실행 기록은 남음. 지침·두뇌·대화 칸은 이미 은퇴 전에만 보였고, 꾸미기 칸도 은퇴하면 고칠 수 없게(`canManage` 에 은퇴 조건).
- **만들기 대화 닫기**(`components/create-dialogs.tsx`·`agent-builder.tsx`·`lib/store.ts`): 설명 칸에 글이 있거나 대화 줄이 있으면 `createDirtyStore` 가 켜지고, 창의 `onOpenChange(false)`(Esc·바깥·닫기 단추)가 바로 닫지 않고 창 안에 "대화를 닫을까요? 지금까지 답은 사라져요. [닫기][계속 쓰기]"(계속 쓰기에 초점). 저장 뒤 프로그램이 닫는 `closeCreate` 는 묻지 않고 표시도 끈다. 이 칸이 사라지면(양식으로 직접) 표시를 끈다. 묻기 상태 전이는 `closeAsk(사건, dirty)` 하나로 — 대화가 비면 묻던 것도 지워 다음 창에 남지 않는다(Codex 리뷰 MINOR).

- **할 수 없는 일**(UAT43 감사 J-33): `ActionButton` 에 `blocked` — 확인창은 이유를 말하되 실행 단추를 그리지 않고 취소 단추가 「닫기」. 실행 장소(`pages/exec.tsx`, 쓰는 프로젝트 있음)·두뇌(쓰는 에이전트 있음)에 쓴다 — 서버 거절을 일부러 부르지 않는다.

## 시험 (새 파일 없음 — 샤드 배정 그대로)
- `test/web/action-button.test.ts` — 정적 시험: `ui/src` 전체에서 금고 비밀 경로(`/secret`·`/key`·`?field=`)를 지우는 `del` 이 네 파일에 있고, 그 요소마다 `confirm=`·`danger`(트래커는 `SecretDelete` 본문) — 배포·트래커에서 확인창을 빼면 실패함을 확인 / 문구(조사 포함) / 두뇌 확인창(키 있음·없음·모름, 쓰는 에이전트·은퇴 제외·외 N명) / 은퇴 목록·소스·꾸미기 칸 / 할 수 없는 일 확인창은 실행 단추 없음·「닫기」(빼면 실패 확인) / 만들기 닫기: `closeAsk` 로 빈 대화 Esc·계속 쓰기·닫기·묻는 중 양식 전환 순서를 밟고, 화면 소스가 그 전이를 쓰는지
- 화면 시험 대역(`orb195-ui`·`orb184-185-ui`·`orb208-budget-return`·`uat40-minor-ui`)에 새 순수 모듈 `@/lib/confirm` 을 진짜로, 두뇌 화면에 `useDir`·만들기 대화에 `createDirtyStore` 대역을 더했다(단언은 그대로)

## 범위 밖
- 양식으로 직접 만들기 칸의 입력을 닫을 때 묻기(이슈는 대화만) · 서버 문구 해요체(#260) · `docs/planning/decisions.md`·`docs/data-boundary/boundary-table.md`

## 화면 확인
- 2026-11-15 맥 · 이 가지 데몬(임시 홈, 127.0.0.1:4792, 두뇌 review-brain 을 쓰는 에이전트 둘) · Aside repl: 두뇌 지우기 "두뇌 claude-code을(를) 지워요. 되돌릴 수 없어요." / review-brain 은 "…지금은 지울 수 없어요: lead, reviewer-a — 먼저 에이전트의 두뇌를 바꿔 주세요." / 은퇴 확인창 네 줄 / 에이전트 만들기에 글을 쓴 뒤 Esc → "대화를 닫을까요? 지금까지 답은 사라져요. [닫기][계속 쓰기]", 계속 쓰기는 글 유지, 닫기는 창 닫힘 — 스크린샷 scratchpad `orb251-brain.png`·`orb251-brain-used.png`·`orb251-retire.png`·`orb251-close-chat.png`(커밋 안 함). 금고 비밀 지우기는 이 PC 금고에 값을 넣어야 해서 화면으로 밟지 않고 정적 시험으로 확인

## 묶음 A2 합치기
- main 에 새로 들어온 '주소가 바뀌면 창 닫기'(`ui/src/hooks/use-hash-close.ts`)가 제어형 창에도 key 를 올려, 대화 중 닫기를 보류한 만들기 창의 입력이 사라졌다(묶음 리뷰 MAJOR) → 제어형은 `onOpenChange(false)` 만, key 는 비제어·닫힌 창만(훅 머리 주석의 원래 뜻). `orb183-186-187-ui` 의 제어형 기대를 'key 안 올림'으로 바꿈
