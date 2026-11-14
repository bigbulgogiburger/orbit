# ORB-255 — 실행 기록·배포 기록의 원문 코드 · 실행 종류 '직접' · 상태 표지 기호 · '맡기기' 한 낱말

UAT43(맥) work·deploy·projects 레인 — D-19·G-26·G-31 Major + D-26·부수.

## 결정 (unattended — 이슈 본문 '수정 방향(권장안)' 그대로)

- **본문은 한국어, 코드는 보조 표지**: 실행 줄 글은 `ui/src/lib/run-text.ts`(React 없는 순수 함수, 시험이 직접 import)가 정한다. `runLine(run)` → `{text, code, reason, reasonCode}` — 띄어쓰기 없는 영어 낱말(`JENKINS_FAILURE`·`unreadable`·`deploy-failed`…)은 코드로 보고 표(OUTCOME·입장 막힘 ADMISSION·`deployErrorText`·STATE)로 문장을 만든다. 표에 없는 코드는 상태 문장("끝났어요" 등). 원래 코드는 `CodeHint`(작은 회색 mono, title "원인 코드 — 문의할 때 알려 주세요")로만.
  - 배포 run 의 사유는 `deployErrorText` 를 먼저 쓴다 — 레인 C ORB-235(미머지)가 그 표를 넓히면 그 문장이 그대로 나온다(이 가지는 표를 고치지 않았다 — 충돌 피함). 배포가 아닌 run 의 예산·ESTOP 막힘은 "시작하지 않았어요" 문장(배포 문장을 빌리지 않음).
  - 쓰는 곳: 실행 기록(#/runs), 홈 피드 실행 줄, 스킬의 맡기기 줄, 하트비트 깨우기 결과(`outcomeLabel`), 머지 게이트 보류 이유·push 막힘 코드(이미 작던 코드 표시를 같은 `CodeHint` 로).
- **실행 종류 이름** `runKindLabel(run)`: 서버가 `manual` 하나로 남기는 것을 refs 로 나눈다 — `deploy`→배포, `observe`+operation `read`→관측 읽기·`probe`→연결 확인·`diagnosis`→장애 진단·`template-test`→명령 틀 시험·없음(승인 카드 행동)→서버 행동, `observe-template`→명령 틀 만들기. 되묻기 대화 이름은 기존 `runKindText`(clarify.ts) 그대로. 프로젝트 상세 '● 지금 delegate 실행 중'·하트비트 '… 도는 중'도 이 함수.
- **상태 표지는 기호 + 글자 + 색**: `labels.ts` 에 `DEPLOY_STATE`(요청 준비 ○·대기 ◷·실행 중 ●·성공 ✓·실패 ✕·중단 ✕·모름 ?·보류 ◇)·`TARGET_STATE`(확인됨 ✓·설정 확인 필요 !·꺼짐 —) — 배포 기록·대상 칸이 `StateBadge` 로 그린다. 대상 확인 체크리스트 표지에도 기호. `StateBadge` 는 표에 없는 키에 '?' 를 붙이지 않고 글자만. 지난 대화 목록 '맡김'은 일감 상태표(WORK, ✓)로.
- **실패 뒤 다음 길**: 배포 기록이 실패·중단이면 "같은 카드로는 다시 보내지 않아요. 새 배포 카드 받으러 가기"(프로젝트 화면 링크). 결과 모름은 지금처럼 '상태 다시 확인'이 먼저라 링크 없음.
- **일감 상세의 배포 칸**: 서버의 배포 기록에는 일감과 이어진 키가 없다 → 일감 상세(`DeployPanel history={false}`)는 지난 배포 기록을 읽지도 그리지도 않고 "이 프로젝트의 배포 기록은 프로젝트 화면에서 봐요" 링크 한 줄. 카드 받기는 그대로.
- **용어 '맡기기' 하나**: 화면 글의 '위임'을 모두 '맡기기'로(조사 맞춤, 주석은 그대로). `RUN_KIND.delegate`·`APPROVAL_KIND["delegate-start"]`(맡기기 착수)도 공용 표에서 바꿨다 — ORB-208 은 실행 기록만 덮어썼는데 이번엔 표 자체. CLI 명령 `orbit work delegate` 는 명령이라 그대로.
- **머리 모양**: 목록 화면 중 하트비트·예산·SI/SM 만 머리에 아이콘 상자가 있어 제목 위치가 달랐다 → 뺐다(제목 왼쪽 끝이 다른 목록 화면과 같음). 승인 카드·에이전트 상세의 아이콘은 그 대상의 정체 표시라 둔다.
- 서버는 바꾸지 않았다(코드 문자열은 기록·판정에 그대로 쓴다).

## 넓힌 범위 — UAT43 design 레인 Z-24(이슈 댓글, 같은 가지 두 번째 커밋)

- **홈 피드 경보 카드**: 서버 경보(`src/web/attention.ts`)가 실패·보류 run 에 화면용 사본 `run`(종류·상태·결과·요약·오류·두뇌·refs)을 붙이고, 화면(`home.tsx` `attentionTitle`·`attentionBody`)이 'run delegate · c1' 대신 "맡기기 실행 · c1", '실패: rejected' 대신 "실패: 두뇌 답을 받아들이지 않았어요"(run-text 표). 서버 `why` 글은 다른 쓰임(채널·시험)을 위해 그대로 둔다. 예산 미설정 경보(#/budget)는 서버 글이 이미 이유 + 할 일이라 그대로.
- **낡은 카드 경보**: `why` 에서 '(STALE_UNKNOWN)' 을 빼고 코드는 `code` 로 — 화면이 `staleTextKnown`(decision.ts 표)으로 "지금도 최신인지 확인할 수 없어요 — 옛 카드가 만료돼 새 카드가 필요해요". 표에 없는 코드는 코드 없이 서버 글.
- **알림 본문**: 맡기기 보류 알림이 'BUDGET_HARD: …' 를 본문에 넣던 것 → 이유만(제목도 '맡기기 보류'). 이미 쌓인 예전 알림·카드 만료 이유는 화면의 `hideCodes`(run-text)가 '(CODE)'·'CODE: '·내부 id(time-…)를 걷어 낸다(다 지우면 원문 그대로). 코드는 밑줄 든 대문자 낱말(STALE_UNKNOWN·BUDGET_HARD)과 ESTOP 만 — '(UTC)'·'SSH:' 같은 보통 약어는 남긴다(SLA 알림 기한의 시간대가 지워지면 9시간 어긋남, Codex Z-24 r2 MAJOR 확정·수정).
- **승인 카드 만료 이유**: 공수 확정 카드의 낡음 이유에 내부 id 를 붙이지 않는다(`src/sism/time.ts` — "카드를 낸 뒤 공수 기록이 지워졌다/바뀌었다"), 예전 카드는 화면 `hideCodes`.
- **배포 '빌드 성공 · 앱 검증 대기'**: 아직 대기라 초록(ok ✓) → 대기 색·기호(info ◷).
- 맡기기 입장 막힘 결과 `admission:BUDGET_HARD` 도 문장으로. 서버가 "ESTOP: 모두 멈춤 중이다" 꼴로 남긴 실행 이유·요약도 `runLine` 이 앞머리 코드를 걷고(본문은 이유만) 코드는 보조 표지로(Codex Z-24 r1 MINOR 확정·수정).
- 시험 4건 추가(같은 파일, 모두 12건): 서버 경보 run 사본·code · hideCodes · **home.tsx 의 경보 제목·본문 함수를 실제로 불러** 코드 없음 · 배포 성공 색.
- 실제 화면: 임시 홈 홈 피드 1280/360 밝게·어둡게 — 본문 영어 코드 0건, 경보 제목 "맡기기 실행·관측 읽기 실행·배포 실행", 넘침 0.

## 기존 시험을 바꾼 것

- `orb208-actions-copy`: "공용 kind는 그대로(labels delegate: 위임)" → labels 가 '맡기기'(이 이슈의 요구), runs.tsx 는 `runKindLabel(r)`.
- `orb197-builder-ui`: runs·home 이 `runKindLabel(r)` 을 부르고, 그 함수가 되묻기 이름을 `runKindText(r, RUN_KIND)` 에 맡기는지까지 본다(같은 세기).
- `orb183-186-187-ui`: 배포 기록 읽기 조건 정규식이 `readable&&history?` — readable 이 먼저인 것은 그대로 본다.
- `run-error`·`run-isolation-warning`·`orb200-ui`·`orb184-185-ui`: runs.tsx·deploy.tsx 를 실제로 그리는 시험에 `@/lib/run-text` 진짜 모듈을 넘긴다(가짜 Proxy 면 함수 호출에서 깨짐). 단언은 그대로.

## 시험

- `test/web/orb255-run-text.test.ts`(8건) — 고정 run 7개의 `runLine` 본문에 영어 코드 없음 · **runs.tsx 를 실제로 그려** 본문에 코드 없음·종류 배포/관측 읽기/맡기기·코드는 보조 표지에만 · `runKindLabel` 전 갈래 + 서버 refs 모양 · 배포 표지 기호·이유 문장·다시 받기 링크 · 일감 상세 기록 안 읽음 · StateBadge '?' 없음·게이트 코드 표지 · 화면 글 '위임'·한국어 문장 속 'delegate' 0(주석 제외) · 목록 머리 아이콘 상자 없음.

## 실제 화면 확인 (헤드리스 Chrome, 임시 홈 — 배포 대상 3·배포 기록 3·관측·맡기기 run 을 DB 에 심음 · 1280/360 · 밝게/어둡게)

- 실행 기록: 본문 영어 코드 0건(보조 표지 7개), 종류 "배포·관측 읽기·연결 확인·맡기기", 예산 막힌 맡기기 줄은 "예산이 정해지지 않아 시작하지 않았어요". 넘침 0.
- 프로젝트 배포 칸: 대상 "✓ 확인됨·! 설정 확인 필요·— 꺼짐", 기록 "✕ 실패·✕ 중단·✓ Jenkins 빌드 성공…" + 실패·중단 두 줄에 '새 배포 카드 받으러 가기'. 일감 상세 배포 칸: 기록 0줄 + 프로젝트 화면 링크. 하트비트·예산·SI/SM 제목 위치가 같음(1280: 288,88 · 360: 16,80), 아이콘 상자 없음.
- 스크린샷: `/private/tmp/claude-501/-Users-pyeondohun-development-orbit/781e098d-c558-4e82-873f-ccc0c8baa87e/scratchpad/ui255/shots/*.png`(28장).
