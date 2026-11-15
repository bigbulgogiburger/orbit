# ORB-315 — 문장 속 영어 원값·내부 코드·UTC/ISO 시각 (UAT45 Z-24·Z-31·Z-34·H-26·H-18·E-22)

같은 상태를 화면마다 다른 말로 보이거나, 문장 속에 영어 코드·원값·UTC/ISO 원문이 남은 9자리를 고친다. 판정(HOLD·STALE·적용된 답만 효력)은 그대로 — 글과 이름표만 바꾼다.

## 원인 (코드 확인 — 최신 main 9104fff)
- 1 `src/delegate/start-card.ts` `CHECK_CONDITION_NOTE` 끝에 `(no_isolated_executor)` 가 박혀 있었다.
- 2 같은 파일 `snapshotFor`·`startStaleReason` 이 `(${work.status})` 로 todo·backlog 원값을 붙였다. `ui/src/pages/approvals.tsx` 는 끝난 카드에도 `CardRecommend`(추천 상자)를 그렸다.
- 3·4(Z-24) 일감 상세 맡기기 기록(`ui/src/pages/work.tsx` `DelegateRunRow`)만 서버 요약 원문('검사 PASS')을 그렸다 — 실행 기록·에이전트 최근 실행은 `runLine` 으로 '검사 통과'.
- 5(Z-34) 'tree' 칸 풀이 없음, 맡기기 확인창·무인 허용 카드 'worktree 는', 맡기기 요약 '입장 검사(ESTOP·…)', 테마 이름이 메뉴('어둡게')와 ⌘K('어두운 테마')에서 달랐다.
- 6(Z-31) 서버 `windowEndText` 의 '…0시(UTC)' 를 이 PC 시각으로 바꾸는 `localizeDayStarts` 를 홈·일감 상세만 썼다 — 실행 기록 줄·예산 화면 멈춤 글·맡기기 보류 토스트는 원문.
- 7(H-26) `ui/src/pages/observe-template.tsx` 건너뜀 표지 'skipped · 건너뜀', 시험 전 글이 적용 여부와 상관없이 '먼저 카드를 승인·적용하세요', 결과 머리 시각 ISO 원문.
- 8 `src/observe/template-card.ts` 고정 카드 본문이 JSON 원문, 카드 화면에 명령 틀 화면으로 가는 길이 없었다.
- 9(H-18) `ReadOnlyCloudHelp` 가 운영체제와 상관없이 Windows 진입점 안내를 보였고, 명령 틀 만들기 대화 지시(`templateInstructions`)에 말투 지시가 없었다.

## 결정 (unattended — 이슈 본문 '수정 방향' 그대로)
1. 문장 속 코드는 뺀다(코드는 이미 작은 표지·하트비트 쪽에 있다). 일감 상태는 화면 `WORK` 이름표와 같은 한국어('백로그'·'진행 중'…) — '일감이 '백로그' 상태로 바뀌어 더는 할 일이 아니에요', 상태는 할 일인데 이미 맡겨졌으면 '이미 맡겨져…'. 추천 상자는 아직 답을 받는(open) 카드에만.
2. 검사 판정은 `runLine` 과 같은 `candidateText`(run-text.ts) 하나로 — 일감 상세 맡기기 기록도 '검사 통과'. 서버 요약 원문은 그대로 둔다(옛 기록도 같은 함수가 바꾼다).
3. 시각은 format.ts 한 꼴: `runLine`(실행 기록·홈·에이전트 최근 실행)·`heldToast`·맡기기 결과 글(`commitText`)·예산 화면 멈춤 글이 `localizeDayStarts` 를 거친다. 명령 틀 시험 결과 머리는 `localStamp`(풍선은 `absTime`).
4. 명령 틀: 건너뜀은 '↷ 건너뜀'(하트비트 건너뜀 표지와 같은 기호), 시험 전 글은 카드가 적용됐으면 '위의 「시험 읽기」를 누르세요'. 카드 본문은 실행 파일·인자 목록(한 줄에 하나, 비었거나 공백 든 인자만 따옴표)·고정 해시·검사 줄, 카드 화면에 「명령 틀 화면으로 — 시험 읽기·켜기」. Windows 안내는 세션 `platform === "win32"` 일 때만, 대화 지시에 '해요체로 쓴다'.
5. 용어: '변경 내용(tree)', '후보 작업공간(worktree)은', '검사 직전 입장 검사(모두 멈춤·무인 실행 조건 등)'(묶음 B5 에서 ORB-314 와 같은 말로), 테마 이름은 `THEME_LABEL`(store.ts) 하나를 메뉴와 ⌘K 가 같이 쓴다('밝은 테마'·'어두운 테마'·'시스템 테마 따라가기').
6. 이미 저장된 옛 글(만료 이유 '(backlog)'·JSON 본문 카드·옛 요약 'ESTOP')은 다시 쓰지 않는다 — 카드 본문은 화면 해시에 묶여 있고, 새로 생기는 카드·기록부터 바뀐다. 검사 이름표·UTC 시각은 화면 함수라 옛 기록에도 듣는다.

## DoD
- D1 타입 검사(BE·화면) · D2 새 시험 `test/web/orb315-plain-words` + 건드린 기존 시험 · D3 위반 주입: 고친 자리를 되돌리면 ORB-315 시험이 실패 · D4 web/ 다시 빌드는 묶음 차례 때(측정 중이라 이번 커밋엔 빌드 없음) · D5 샤드 배정 · D6 결정 문서·공개 경계표 안 건드림

## 확인 기록
- 재현 안 됨 항목: 없음 — 9자리 모두 최신 main 코드에서 원인 확인(위 '원인').
- 기존 시험 중 단언을 바꾼 곳: `test/delegate/start-card-unattended`(본문 '…보류한 뒤 알려요(no_isolated_executor)' → '…알려요.' + 코드 없음 단언) · `test/observe/template-ui`(건너뜀 표지 'skipped · 건너뜀' → '↷ 건너뜀' + 'skipped' 없음 단언, Windows 안내 시험은 `platform: "win32"` 로 부르고 맥·리눅스·모름에는 안 보이는 시험 추가, 시험 도구에 진짜 `@/lib/format` 을 넣음) · `test/web/orb260-tone`(일감 상세 배선 `plainText(r.error ?? r.summary ?? "")` → 요약이 `candidateText` 를 거친 꼴) — 판정·권한 단언은 그대로.
- 기존 시험 중 시험 도구만 바꾼 곳: `test/web/orb207-ui`(일감 화면을 vm 에서 그리는 모듈 표에 진짜 `@/lib/run-text`). ⌘K 항목 이름은 `orb267-keyboard` 가 글자 그대로 읽으므로 글자로 두고, 메뉴의 `THEME_LABEL` 과 같은 말인지는 `orb315-plain-words` 가 본다.
- 시험: 새 `orb315-plain-words` 9건. 건드린 범위 113개 파일(정규 시험 아닌 도구 파일 4개 포함)을 하나씩 돌려 통과 1284건 — 실패는 위 세 파일(배선 글자·시험 도구, 고친 뒤 7·14·4건 초록)과 `ui-bundle`(측정 중이라 web/ 빌드 전 — 묶음 차례 때 빌드) 뿐.
- 위반 주입(D3): ① 상태 원값 되돌리기 ② 실행 줄 UTC 바꾸기 빼기 ③ 토스트 UTC 바꾸기 빼기 ④ 추천 상자 open 조건 빼기 ⑤ 본문 사유 코드 되돌리기 — 다섯 다 `orb315-plain-words` 실패(종료 1), 사본 복구.
- 리뷰: Codex r1 MINOR 1(명령 틀 카드 본문에서 빈 인자와 따옴표 두 글자 인자가 같게 보임 — 본문은 굵게도 해석해 별표 든 인자도 같은 문제) → 확인·고침(안전 글자만 그대로, 그 밖은 JSON 문자열·별표는 \u002a, 회귀 단언 — 옛 규칙으로 되돌리면 실패) → 델타 d1.

## UAT45 재확인 덧붙임(이슈 댓글 — 같은 가지에서)
- 이미 고친 것: 2·3·8번 — 위 1차 커밋.
- 1 T069 일감 상세 맡기기 막힘 글 `'todo' 상태일 때만…` → 화면 `WORK` 이름표('할 일'·'백로그'…) — `'할 일' 상태일 때만 맡길 수 있어요 — 지금은 '백로그' 상태예요.`
- 4 T073 맡기기 기록: 오류와 요약이 둘 다 있으면 요약 줄도(머리와 같은 말이면 생략) — 오류만 보여 '후보 브랜치는 남아 있어요'가 가려졌다. 카드가 없어도 후보 커밋이 남았으면 「저장소에서 후보 변경 보기」.
- 5 T048 승인 기록 '대상'이 `prj-…:2026-11` 원문 → `subjectText`(card-text.ts): 아는 조각(프로젝트·에이전트)만 이름으로, 원문은 풍선.
- 6 S090 실행 기억 줄 결과 원값(candidate·deploy-*·PASS·NO_FINDINGS·BUDGET_SPARE·`admission:<코드>`·코드 한 줄 요약 JENKINS_SUCCESS_APP_PENDING) → 이름(memory.ts `RUN_OUTCOME_LABEL`·`outcomeName`·`headName`). 모르는 값은 원문 그대로(지어내지 않음).
- 7 기억 화면 결정 줄 '적용: <ISO> — 설명'이 ISO 원문 → format.ts `LABELED` 가 ' — 설명' 꼬리도 받고, 기억 본문이 `localizeTimes` 를 거친다.
- 9·10 관측 진단 AI 답 말투(합니다·한다)가 섞임 → 진단 지시에 '해요체로 쓴다' 한 줄(operations.ts).
- 11 옛 빌드가 저장한 반말·조사 고정 요약('입장 검사에서 막혔다 — …', '스킬 X v2 을 제안했다 — …') → 화면 `storedSummaryText`(run-text.ts)가 같은 상태의 지금 문장으로(모르는 글은 그대로). 저장된 기록은 고치지 않는다.
- 12(실패 빌드 앱 검증·id)·13(제안 바이트)·14(SSH 원천 이름)는 같은 파일을 만지는 ORB-317 가지에서 고침(충돌을 줄이려 — ORB-317 dev-guide 재확인 절).
- 시험: `orb315-plain-words` 16건(재확인 7건 더함). 위반 주입 6개(상태 이름표·후보 변경 길·대상 이름·기억 결과 이름·결정 줄 꼬리 시각·옛 요약) 모두 실패 확인 후 복구.
- 새로 건드린 범위 76개 파일을 하나씩 돌려 통과 1045건 — 실패 3개 파일: `orb255-run-text`(옛 요약 표를 `constructor` 같은 상속 이름으로 찾으면 상속 값이 나와 글이 문자열이 아니게 됨 — 진짜 결함, `Object.hasOwn` 으로 고침) · `orb208-actions-copy`(시험 카드에 subjectKey 가 없으면 `subjectText` 가 터짐 — 값이 없으면 예전처럼 빈칸으로 고침, 시험은 그대로) · `orb196-setup-ui`(시험 도구 모듈 표에 진짜 `@/lib/run-text` — 오류·요약 둘 다 보이게 바뀌어 요약 줄도 그림). 고친 뒤 14·10·12건 초록. `ui-bundle` 은 측정 중이라 web/ 빌드 전.
- 리뷰: 재확인분 델타 d2 MINOR 1(오류와 함께 보이는 요약 줄이 머리와 같은 말로 시작하면 뒤 설명까지 숨김 — '입장 검사에서 막혔어요 — 일감은 할 일로 남아요') → 확인·고침(`summaryBesideHead`: 같은 앞머리만 떼고 뒤 설명은 남김, 함수 단언 — 되돌리면 실패, 일감 화면을 그리는 시험 4개 초록) → 델타 d3 — 이 트리(이 기록 줄까지)를 봄.

## UAT45 사람별 측정 덧붙임(이슈 댓글 2026-11-15 20:40)
- E-27 무인 허용 요청 알림 끝에 승인 카드 내부 id '(apr-…)'가 붙었다 — `ui/src/pages/projects.tsx` 의 알림 글이 `(${a.id})` 를 붙였다. 글에서 id 를 빼고 알림에 「카드 열기」 단추(그 카드로)를 단다(누른 뒤 카드 화면으로 가는 길은 그대로).
- 시험: `orb315-plain-words` 17건(1건 더함), 되돌리면 실패 확인 후 복구. 프로젝트 화면을 읽는 시험 12개 파일 통과 196건.
- 리뷰: 사람별 덧붙임 델타 d4 — 이 트리(이 기록 줄까지)를 봄.

## 묶음 B5(ORB-315·319·317) 합친 기록 — 2026-11-16 UAT45 측정 끝
- 최신 main(9104fff) 위에 ORB-315 → ORB-319 → ORB-317 순서로 옮겨 담음. 충돌 2곳: `ui/src/lib/card-text.ts`(ORB-315 `subjectText` 와 ORB-317 `receiptConfirmText` 가 같은 자리에 — 둘 다 살림) · `ui/src/pages/approvals.tsx` import 한 줄(둘이 쓰는 함수 모두, 이제 안 쓰는 `effectText` 는 뺌). 측정이 끝나 화면 소스로 web/ 다시 빌드(`ui-bundle` 27건 초록).
- 리뷰: 묶음 최종 트리를 main 과 비교한 Codex r1(71개 파일) PASS → 놓쳤던 ORB-317 댓글(20:15) 2번 대화 진행 줄 띄어쓰기를 고치고 web/ 다시 빌드(ORB-317 dev-guide '묶음 B5 에서 더한 것') → 델타 d1 — 이 트리(이 기록 줄까지)를 봄.
- 레인 A 묶음(#321, ORB-313·320·314)이 먼저 머지돼 최신 main(2bd63f8) 위로 다시 얹음. 충돌은 두 고침을 모두 살림: 옛 요약 표(ORB-320 `OLD_SUMMARY` + ORB-315 `OLD_SAID`를 `storedSummaryText` 하나가 같이 봄) · 기억 본문(ORB-314 `memoryBodyView` 를 거친 글에 ORB-315 시각 바꾸기) · 보류 알림(main 의 `splitCode` 가 이미 이 PC 시각으로 바꿔 그 꼴 그대로) · 배포 적용 실패 줄(ORB-314) 아래에 추천 상자 open 조건(ORB-315) · 적용 확인창 제목(ORB-314 재확인 7 과 ORB-317 S093 이 같은 고침 — "'확정'을 적용할까요?" 한 꼴로, 거절·보류 답도) · 맡기기 보류 요약은 ORB-314 말 '입장 검사(모두 멈춤·…)'. 기존 시험 배선 단언을 합친 꼴로 맞춘 곳(뜻 그대로): `orb314-budget-codes`(기억 본문 `localizeTimes(view.text)`) · `orb260-tone`(홈 피드 줄은 main 꼴) · `orb317-small-words`(제목 꼴). web/ 다시 빌드.
- 레인 A 가 바꾼 시험 12개 파일을 미리 하나씩 돌려(통과 252건) `action-button` 이 실패: 사람별 E-27 알림 콜백을 여러 줄로 써서 '실제 화면 ok 콜백은 한 줄에서 닫힌다'는 기존 규칙(ORB-124)에 걸림 — 그때 고른 영향 시험(파일 안에 `pages/projects.tsx` 가 적힌 것)에 이 시험이 빠져 있었다. 한 줄로 고쳐 46건 초록, web/ 다시 빌드.
- 리뷰: 다시 얹은 최종 트리를 main 과 비교한 Codex r2(콜백 한 줄 전 트리) PASS → 콜백 한 줄 델타 d2 PASS.
- 레인 C 묶음(#322, ORB-312·316·318)이 이어 머지돼 최신 main(f230d6d) 위로 한 번 더 얹음(GATE-LOCK 잡은 뒤). 충돌은 두 고침을 모두 살림: 무인 허용 카드 본문(ORB-318 격리 안내 + ORB-315 '후보 작업공간(worktree)은') · 배포 칸 import·머리 틀(ORB-316 부제·추가 단추 + ORB-317 꺼진 대상 빈 상태) · 배포 기록 줄(ORB-316 번호만 고정폭 + ORB-317 기록 id 는 풍선·실패 빌드는 앱 검증 글 없음) · 대상 줄(ORB-316 break-keep + ORB-317 `transportText` 원천 이름) · 끄기 확인창(ORB-316 `targetOffConfirm` 본문 + ORB-317 질문 제목) · 병합 칸 import · 만료 카드 다음 길(ORB-318 공수 카드 + ORB-317 스킬 카드) · empty.ts(ORB-312 `routineNeed` + ORB-317 `deployTargetsEmpty`). 시험 배선 단언을 합친 꼴로 맞춘 곳(뜻 그대로): `orb316-common-frame`(기록 id 는 풍선 — UAT45 재확인 12, 대상 줄은 `transportText`) · `orb248-layout`·`orb296-words`·`orb273-next-step`(번호 고정폭 + 대기열 맨 앞 + `transportText`) · `orb317-small-words`(끄기 본문 `targetOffConfirm`). web/ 다시 빌드. 레인 A·C 가 바꾼 시험과 묶음 새 시험 29개 파일 통과 532건(고친 2개 파일 뒤 초록).
- 리뷰: 레인 C 뒤 최종 트리 Codex r3 — 비교 기준이 낡은 로컬 main(9104fff)이라 레인 A·C 코드까지 152개 파일을 봄. MAJOR 1(`src/observe/group.ts` 로그 중복 키가 sshPath 를 안 봄)은 이 묶음 diff 밖(레인 C #322 코드)이라 기각하고 지휘자에게 후속으로 알림. 기준을 origin/main 트리(f230d6d)로 바로잡은 Codex r4(이 묶음 71개 파일만) — 이 트리(이 기록 줄까지)를 봄.
- 리뷰: r4(기준 origin/main 트리, 71개 파일) PASS. 전량 게이트 1차는 s4 에서 `orb208-actions-copy` 6건 실패: 레인 A 의 `shortLabel` 과 합친 적용 확인창 제목이 답 없는 카드(화면이 열린 카드에도 글을 미리 만든다)에서 이름이 없어 터졌다 — 진짜 결함. 답이 없으면 예전 제목 '이 답을 적용할까요?'로 고치고 회귀 단언(`orb317-small-words`) 추가, web/ 다시 빌드 → 델타 d3 — 이 트리(이 기록 줄까지)를 봄.
