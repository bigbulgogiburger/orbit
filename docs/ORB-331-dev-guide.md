# ORB-331 dev-guide — 관측 지문이 단위 붙은 숫자를 안 지워 같은 에러가 일감 둘로

UAT46 여정 Z-02(Major). 레인 B, 무인 진행(unattended).

## 재현(최신 main 58b56b3)
- `test/observe/orb331-unit-numbers.test.ts` 가 실제 원천 읽기로 'INFO GET /api/orders/uat46jrnA-ERROR-x 404 1ms'·'… 0ms' 두 줄을 넣으면 고치기 전 코드에서 일감 2개('… <n> 1ms'·'… <n> 0ms')로 갈림 — 이슈 그대로 재현.
- 원인: `src/observe/group.ts` normalize 의 `\b\d+(?:\.\d+)?\b` 는 '1ms' 처럼 단위가 붙은 숫자 뒤에 낱말 경계가 없어 못 지운다.

## 고침
- normalize 에 한 줄: 숫자 + 영문 1~4자 또는 % 가 바로 붙고 그 뒤가 영문·숫자·_ 가 아니면 단위째 `<n>`(1ms·1532ms·2s·10KB·5%·1.5s). 낱말 안 숫자(uat46jrnA·x86_64·v2·e2e)는 앞에 경계가 없어 그대로.
- 일감 제목도 같은 normalize 를 쓰므로 제목 끝 '1ms' 가 '<n>' 이 된다.

## 결정 (unattended)
- 옛 지문 호환은 하지 않는다: 이 빌드로 올리면, 예전에 걸린 시간이 붙은 채 만들어진 열린 관측 일감은 같은 에러가 다시 나면 새 지문으로 **새 일감 하나**가 더 생긴다(그 뒤로는 하나로 묶임). 옛 지문으로도 찾아 붙이면 옛 일감이 '1ms'·'0ms' 별로 계속 따로 받아 갈림이 이어져서 오히려 덜 맞다. 옛 일감은 사람이 닫거나 취소하면 된다.

## DoD
- [x] 회귀 시험 2건(실제 읽기로 한 일감·2회 / normalize 단위·낱말 안 숫자) — 고치기 전 코드에서 둘 다 빨강
- [x] `test/observe/*.test.ts` 전부 + 지문을 쓰는 web·heartbeat 시험 단독 실행 통과

## 묶음(INT-B6) Codex MAJOR — 단위가 아닌 숫자 시작 식별자
- 처음 정규식 `[a-zµ]{1,4}` 가 `2fa`·`3ds`·`4xx` 같은 식별자까지 `<n>` 으로 지워, 서로 다른 장애(`/api/2fa` 와 `/api/3ds`, `4xx` 와 `5xx`)가 한 지문으로 합쳐질 수 있었다.
- 고침: 아는 시간·크기 단위(ns·us·µs·ms·s·sec·min·h·hr·d·b·kb·mb·gb·tb·kib…)와 % 만 지운다. 시험에 `2fa`≠`3ds`·`4xx`≠`5xx`·`/api/2fa` 원문 그대로·`3min`=`12min` 단언 추가(되돌리면 빨강).
