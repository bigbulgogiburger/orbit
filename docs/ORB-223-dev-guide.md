# ORB-223 — 관측 읽기(두뇌 안 씀)가 두뇌 예산을 먹고, 실패하면 '가격 모름'으로 배포를 막음

## 요구
2026-11-14 맥 종단 시험 F단계에서 "배포 카드 받기"가 `BUDGET_UNPRICED` 로 막혔다. 서버 지문 확인 전 probe 실패(두뇌 없음·사용량 0)가 원장에 `unpriced`·실행 1번으로 들어가, 배포 입장이 UTC 하루 창 끝까지 막혔다. 또 SSH 정기 읽기(5분마다)가 성공할 때마다 "하루 두뇌 실행 한도"를 1씩 먹었다.

## 결정 (무인 — 사람에게 묻지 않고 권장안, `(unattended)`)
1. **대상 = 두뇌 없는 관측 run**(`isBrainlessObserveRun`): `brain` 없음 · `refs.observe` · `operation != diagnosis` · 두뇌 종류(`BUDGETED_RUN_KINDS`) 아님. 고정 읽기·probe·명령 틀 시험·카드 실행이 여기 든다.
2. **실행 횟수**: 이 run 들은 원장에 `counts_run 0` — 두뇌 실행 횟수에 들지 않는다. 예산 **입장 검사는 그대로**(미설정·hard·예약 — D-028). 한도 0 이면 관측도 막힌다.
3. **가격**: 서버가 `startRun` 때 적는 연결 종류 `refs.connection` 으로만 정한다(끝낸 쪽 costStatus 는 보지 않는다 — 회수된 run 은 기본값 none 이라서, Codex 2차). SSH 읽기·카드 실행은 성공·실패·회수 모두 `none`(쓴 것 없음 — 0 이 확실). **CloudWatch·명령 틀(cli-template) 읽기는 `unpriced` 그대로** — 클라우드 쪽 API 요금은 정말 모른다(D-025, Key Rule "모름을 통과로 만들지 않는다"). 이슈 본문의 "관측 읽기는 모두 none" 보다 좁혔다: 기존 시험 `observations … CloudWatch unknown price blocks a subsequent USD admission` 이 지키는 안전 규칙이기 때문.
4. **배포 run**(`refs.deploy`)은 지금처럼 reported $0·실행 1번 — 배포를 실행 횟수 예산으로 묶는 기존 설계(#168, `deploy hard run limit includes settled manual deployment runs`)를 바꾸지 않는다.
5. **옛 줄 바로잡기**: `cost_events` 는 append-only 그대로. 이주 단계 3 이 덧붙이는 보정 표 `cost_event_fixes(event_id, status, counts_run, usage_known, reason, at)` 와 읽기 보기 `cost_ledger`(보정 우선 — 보정이 사용량을 알려진 0 으로 정하면 토큰 NULL 도 0)를 만든다. 상한 없이 한 번에 다 고친다(Codex 1차). 보정 직후 `onLedgerRepaired` → `resolveAfterRepair`: 지금 창의 열린 hard 사건 중 고친 사용량이 한도 아래·모르는 값 없음·사람이 카드로 계속 멈춤/보류를 정하지 않은 것만 `ledger-fix` 로 풀고 감사·알림(Codex 1차). `repairLedger` 가 프로세스마다 DB 하나에 한 번(바깥 트랜잭션 밖 첫 `ensureBudget`) 두뇌 없는 관측 줄을 찾아 보정을 덧붙이고 감사 `budget.ledger.fix` 를 남긴다. reported $0 와 SSH 원천의 unpriced 는 none, 클라우드 unpriced 는 상태 유지·실행 횟수만 0. 다시 불러도 같다(이미 보정된 줄·이미 맞는 줄 건너뜀). **되돌리기** = `DELETE FROM cost_event_fixes`.
6. **읽기 경로**: 예산 모듈 읽기(`usageSum`·`usageBy`·`listCosts`·`costOfRun`·`conversationCharged`)와 SI/SM 보고서(`cost_ledger` 가 있으면)는 보기를 읽는다. 존재 확인(`missingCostRuns`·`unsettledRuns`)은 원장 표 그대로.
7. **화면**: 배포 오류 표(`ui/src/lib/deploy-text.ts`)에 ESTOP·`BUDGET_*` 입장 코드의 쉬운 한국어 문장. 배포 카드 받기의 예산 막힘 문장 옆에 "예산 화면 열기"(`#/budget`). 모든 API 오류가 `ApiError` 에서 이 표를 지나므로 승인 카드 적용 오류도 같은 문장이다.

## 손댄 파일
- `src/budget/ledger.ts` — `isBrainlessObserveRun`, `costOf`·`recordRunCost` 규칙, 이주 단계 3, `repairLedger`, 읽기를 `cost_ledger` 로
- `src/observe/index.ts` — 읽기 run 의 `refs.connection`, 끝 비용 상태 `priceOf`(SSH none · 클라우드 unpriced, 실패도 같음 — run 기록용)
- `src/observe/operations.ts` — 카드 실행(SSH) run 은 `refs.connection: "ssh"`·none
- `src/budget/budget.ts` — `resolveAfterRepair`(보정 뒤 hard 사건 다시 보기)
- `src/sism/report.ts` — 보정 보기가 있으면 그것을 읽음
- `ui/src/lib/deploy-text.ts`·`ui/src/components/deploy.tsx` + 다시 빌드한 `web/`
- 시험: `test/budget/orb223-brainless-observe.test.ts`(신규 4), `test/web/orb223-deploy-text.test.ts`(신규 3), `test/observe/observe.test.ts`(기대 변경 1 — 아래)

## 기존 시험 기대 변경 (약화 아님)
`test/observe/observe.test.ts` 의 "observations are charged to agent/global budget…" 앞부분은 "에이전트 실행 한도 1 이면 두 번째 SSH 읽기가 BUDGET_HARD" 를 기대했다. 이번 이슈의 인수조건("관측 정기 읽기 100번 뒤에도 실행 횟수 예산 사용량이 늘지 않는다")과 정면으로 반대되는 옛 규칙이라 새 규칙으로 바꿨다: 두 읽기 모두 성공·원장 두 줄 `none/0`, 그리고 **한도 0 이면 읽기 전에 BUDGET_HARD·명령 호출 0**(입장 검사 유지)을 새로 단언한다. CloudWatch 가격 모름이 금액 예산을 막는 뒷부분은 그대로다.

## DoD
- [x] 지문 확인 전 probe 실패 뒤에도 배포 입장 통과(실제 `readSource` probe) — ①
- [x] 관측 읽기 100번 뒤 실행 횟수 0, 다음 관측 입장 통과, 한도 0 이면 관측도 막힘 — ②
- [x] 위반 주입: 두뇌 run·두뇌 이름 없는 위임·두뇌 이름 없는 진단·클라우드 읽기의 가격 모름은 여전히 `BUDGET_UNPRICED` — ③. 돌연변이 3개(클라우드도 none / 진단 제외 지움 / 실행 횟수 규칙 지움) 모두 시험이 잡음
- [x] 옛 줄 이주: 새 프로세스에서 자동 보정·원장 줄 불변·감사 1건·재실행 0·되돌리기 — ④, 1만 건 넘어도 한 번에 — ⑥
- [x] 잘못 센 줄로 열린 hard 사건은 보정 뒤 풀림, 진짜 사용량 사건·사람의 계속 멈춤은 그대로 — ⑤·⑤-reject
- [x] 회수된 클라우드 읽기·연결 종류 모르는 run 은 가격 모름 유지, 회수된 SSH 는 none, 옛 SSH 줄의 사용량 모름도 보정 — ③·⑦
- [x] 돌연변이 확인: 위 보호 장치를 하나씩 지우면 해당 시험이 실패(총 8개)
- [x] 배포·예산 거절 코드가 한국어 문장 + 예산 화면 링크 — `orb223-deploy-text`
- [ ] 전량 게이트 — ORB-224(맥 `red-harness` 무한 대기) 머지 뒤 지휘자 "main 위로" 신호를 받고 돈다

## 남은 것 (이번 범위 밖)
- CloudWatch·명령 틀 원천을 쓰는 사람은 읽기 한 번이면 배포가 그 예산 창 동안 `BUDGET_UNPRICED` 로 막힌다(배포 입장이 예산 종류와 상관없이 가격 모름을 막는 #168 설계). 클라우드 읽기 요금을 "알려진 0"으로 볼지, 배포 입장이 금액 예산이 있을 때만 가격 모름을 막을지는 결정(D-025·D-012)이 필요하다 — 사용자 확인 필요.
