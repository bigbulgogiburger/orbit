# ORB-327 — 새로 쓰는 글의 영어 원값·내부 표지 (UAT46, Minor 14항목)

이 빌드가 **새로 쓰는** 글과 화면 틀에서 영어 원값(PASS)·꺾쇠 표지([통과]·[실패])·내부 표지·규칙 키·문장 속 'ESTOP' 원어를 쉬운 한국어로. 코드는 줄 끝 작은 표지 하나만(#314).
저장된 옛 글(옛 알림 본문·옛 실행 요약·옛 기억 줄·옛 카드 본문)은 다시 쓰지 않는다. 판정(HOLD·통과 기준)은 그대로.

## 항목별 (최신 main 58b56b3 에서 코드로 재확인)
| # | 자리 | 원인 | 고침 |
|---|---|---|---|
| 1~3 | '후보가 준비됐어요' 알림 본문 '검사 PASS' | `src/delegate/delegate.ts` 맡기기 요약이 `검사 ${chk.status.state}` 원값 → 알림 본문·기억 줄로 그대로 | `STATUS_NAME`(runner/status.ts, 꺾쇠 없는 낱말 — 통과·보류·실패·미검증·미실행·오래됨)로 '검사 통과'. 화면 후보 줄 정규식은 새 꼴(낱말)·옛 꼴(원값) 둘 다 읽어 해시를 고정폭으로 |
| 4 | 지켜보기 실행 요약 '검사 [통과]' | `src/heartbeat/reconcile.ts` 가 `STATUS_LABEL`(꺾쇠) | `STATUS_NAME` — 모르는 값은 '결과 모름' |
| 5 | 출처별 근거 '…통과가 아니에요: [실패]' | `src/web/provenance.ts` 가 `checks.label` | `STATUS_NAME[checks.state]` |
| 6·8 | 결정 기억 본문 첫 줄 '[orbit:decision-summary:v1]' | 저장 형식 표지가 본문에 그대로 보임 | 저장은 그대로, 화면 `memoryBodyView` 가 보일 때 뗀다 |
| 6 | 결정 기억 '범위: 프로젝트 prj-…' | `src/skills/skills.ts` memoryText 가 projectId 원값(memoryText 는 app 을 못 받아 이름을 못 읽는다) | 결정 기억은 그 프로젝트 기억에만 남으니 '범위: 이 프로젝트'(전체면 '전체(모든 프로젝트)') |
| 7·9 | 기억 제목 '직접 보류: BUDGET_HARD'·'스킬 시험 보류: ESTOP', 결과 'stopped-by-person' | `src/memory/memory.ts` `outcomeName` 이 'admission:' 접두 없는 입장 코드·사람 멈춤 결과를 몰라 원값 | 접두 없는 입장 코드도 '시작 조건에 막힘(예산 한도)'·'…(모두 멈춤)', 'stopped-by-person' → '사람이 멈춤'. 입장 이름표 '예산 미설정' → '예산을 정하지 않음' 외 3종 더함. 코드는 본문 '코드: <코드>' 줄로 남기고(검색·표지·풀러 가는 길), 화면 `memoryBodyView` 가 그 줄을 감추고 작은 표지로(Codex r1) |
| 9 | 기억 본문 '오류: ESTOP: 모두 멈춤…' | 앞머리 코드가 본문 글자로 | 화면 `memoryBodyView` 가 '오류: <코드>: ' 앞머리를 떼고 코드는 작은 표지로(옛 줄에도 닿음) |
| 9 | '맡기기 성공: 후보 … · 검사 PASS' | 1~3 과 같은 요약 | 1~3 으로 고쳐짐(새 줄) |
| 10 | 명령 틀 정적 검사 줄 '✓ program · …' | 카드 본문·화면이 규칙 키를 그대로 | 규칙 이름 표(실행 파일·읽기 명령·인자·빈칸·결과 읽기·쪽 넘김·환경 변수·프로필·틀 모양, 모르는 키는 '검사') — 서버 카드 본문(`template-card.ts`)과 화면(`observe-template.tsx`) 같은 표 |
| 11·12 | 대화 띠 '모두 멈춤(ESTOP)이 켜져 있어…'·실행 기록 '모두 멈춤(ESTOP) 중이라…'·착수 카드 '모두 멈춤(ESTOP)이 켜지면…' — 옆에 ESTOP 표지 | 표지와 문장 속 괄호 원어가 겹침 | **ESTOP 표지와 같이 보이는 문장**에서만 '(ESTOP)' 를 뺐다: 되묻기 띠(`heldText`)·화면 `clarify.ts`·실행 줄(`run-text`)·배포 줄(`deploy-text`)·착수 카드 고지·착수 대기 알림 제목·일감 착수 대기 줄·입장 검사 거절 이유(`gates.ts`). 풀이 한 번은 남김: 하트비트 화면 제목 '모두 멈춤(ESTOP) 중'·모두 멈춤 알림 제목·CLI |
| 13 | 예산 원장 빈 상태 '두뇌를 부른 run 이' · 정책 없음 띠와 빈 상태가 같은 말 두 번 | 낱말 섞임·문장 겹침 | '실행'으로 · 전체 정책 없음 띠가 보일 때 빈 상태는 할 일만('아래에서 한도를 정하거나 …') |
| 14 | 예산 지우기 확인창 "'예산 미설정'으로 막혀요" | 딱딱한 말 | '예산이 정해지지 않아 맡기기가 막혀요' |

## 결정 (unattended — 이슈 본문 '수정 방향' 그대로, 갈린 곳만)
- 11·12 의 범위: 표지 없이 혼자 보이거나 기록·검색용인 글(되묻기 실행 error, 관측 HOLD 메시지 '모두 멈춤(ESTOP) 중이라 실행하지 않았어요', 관측 멈춤 글 `STOPPED_TEXT`)은 원어를 둔다 — 기존 시험이 그 글로 '모두 멈춤 때문'임을 확인하고, 화면에서 ESTOP 표지와 나란히 보이지 않는다.
- 6 의 프로젝트 이름: 승인 카드 payload 에 이름을 더하는 길(새 카드만 닿음)보다 '이 프로젝트'가 단순하고 옛 카드에도 맞다.
- 1~5 의 낱말은 새 표를 만들지 않고 `STATUS_LABEL` 과 같은 낱말에서 꺾쇠만 뺐다(시험이 둘이 같은 말인지 본다).

## DoD
- D1 타입 검사(BE·화면) · D2 새 시험 `test/web/orb327-raw-words` + 건드린 기존 시험 · D3 위반 주입(`GUARD:orb327-candidate-name`·`orb327-watch-name`·`orb327-bare-admission`·`orb327-decision-marker`·`orb327-error-code`·`orb327-scope-name`·`orb327-rule-name`·`orb327-keep-code`)을 되돌리면 새 시험이 실패 · D4 web/ 다시 빌드는 묶음 차례 때(측정 중) · D5 결정 문서·공개 경계표 안 건드림
- 묶음 때 주의: ORB-324 시험(`orb324-lifted-blocks` ④)이 실행 줄 '모두 멈춤(ESTOP) 중이라 시작하지 않았어요'를 정규식으로 본다 — 이 가지가 그 문장에서 '(ESTOP)'를 뺐으니 합칠 때 그 단언을 '모두 멈춤 중이라 시작하지 않았어요'로 맞춘다.

## 확인 기록
- 재현(코드): 항목마다 최신 main 코드에서 글을 만드는 자리를 찾아 확인(위 표 '원인'). 실행 기억은 새 시험이 실제 `startRun`·`endRun`·`recordRun` 으로 만든 줄을 `searchMemory` 로 읽는다.
- 위반 주입(D3): 8종 각각 되돌리면 새 시험 1건씩 실패, 사본 복구.
- 시험: 새 7건(코드 보존 단언 포함) + 바뀐 파일·문구를 읽는 기존 시험 139개 파일을 하나씩 — 모두 통과(140개 파일 1822건). 기존 시험 중 바뀐 문구를 글자 그대로 고정한 9개 파일은 새 문구로 같은 세기로 고침('모두 멈춤(ESTOP)' → '모두 멈춤', 정적 검사 줄 'program' → '실행 파일', 예산 빈 상태 삼항식, 결정 기억 범위 줄은 '범위: 이 프로젝트' 가 있고 프로젝트 id 가 없음을 단언), `template-ui` 시험의 화면 모듈 대역에 `@/lib/observe` 를 더함.
- 화면 확인(Aside)은 측정 중이라 web/ 을 다시 빌드하지 않아 묶음 차례 때 — PR '사람 확인' 절에 남긴다.
- 리뷰: Codex r1 MAJOR 1 — 입장 거절 결과를 이름으로 적으며 기억 줄에서 코드가 사라져(코드 접두 없는 오류 글이면) 「예산 보기」·표지가 안 보임 → 확인·고침(본문 '코드:' 줄 + 화면에서 표지로), 회귀 단언(되돌리면 실패) → 기억을 읽는 시험 13개 파일 모두 다시 통과 → 최종 트리로 Codex r2 PASS(지적 0).

## UAT46 사람별·여정 댓글 항목 (2026-11-16 덧붙임)
| # | 자리 | 원인 | 고침 |
|---|---|---|---|
| 15 | 진단 결과 자료가 journald JSON 원문(`{"MESSAGE":…,"__REALTIME_TIMESTAMP":"<마이크로초>"}`) | 화면이 `rounds[].result` 를 그대로 | `readableResult`(`ui/src/lib/observe.ts`) — journald JSON 줄은 '<이 PC 시각> <MESSAGE>', 그 밖·MESSAGE 없는 줄은 그대로(원문을 지어내지 않음). 저장값은 그대로 |
| 16 | 착수 카드 '출처: local · 만든 이: observe' | `start-card.ts` 가 출처·만든 이 원값 | 출처: 관측 일감은 '관측 원천 <이름표> 에서 모은 에러', 사람·대화로 만든 일감은 'Orbit 에서 만든 일감', 트래커는 'GitHub 에서 가져온 일감' 꼴 · 만든 이: observe → '관측(자동)', system → 'Orbit(자동)'. 새로 내는 카드만(옛 카드 본문은 그대로) |
| 17 | 사람이 만든 일감 상세 '출처 local' | `workOriginView` 가 관측 아닌 출처를 원값 그대로 | 'Orbit 에서 만든 일감'·'GitHub · <참조>' 꼴, 모르는 값은 그대로 |
- 시험: `orb327-raw-words` 에 2건(9건) + 새 `test/delegate/orb327-card-origin`(실제 착수 카드 본문). 위반 주입 3종 더(`GUARD:orb327-work-source`·`orb327-journald-line`·`orb327-card-origin`) — 각각 실패 확인. 기존 `orb302-small-words` 의 출처 단언 둘을 새 이름으로 같은 세기로. 관련 147개 파일 1864건 통과.
- 리뷰(덧붙임): Codex 델타 d1(since 145c3ba) MAJOR 1 — 진단 결과의 앱 JSON 로그(`{"MESSAGE":…,"status":503,"path":…}`, tail·docker-logs)도 MESSAGE 만 남겨 다른 칸을 잃음 → 확인·고침(journald 꼴만: 시각 `__REALTIME_TIMESTAMP` 이 있고 모든 키가 journald 필드 꼴일 때, `GUARD:orb327-journald-only`), 회귀 단언 3꼴(시각 없는 앱 JSON·시각 있는 앱 JSON·시각 없는 MESSAGE, 되돌리면 실패) → 관측 화면 시험 다시 통과 → 최종 트리로 델타 d2 PASS(지적 0).
