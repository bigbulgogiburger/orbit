# ORB-300 — 여정에서 멈추거나 다음 길이 없던 곳 (UAT44 Z-04·Z-05·Z-09·Z-38)

관측 에러 → 일감 → 맡기기 → 병합 → 배포 여정에서 사람 손 없이 넘어가야 할 곳이 멈추거나, 막혔을 때 다음 길이 없던 8가지. 판정(HOLD·STALE·적용된 카드 답만 효력)·입장 규칙은 그대로 — 집는 범위와 안내만 바꾼다.

## 원인 (코드 확인)
- 1 Z-05: `src/heartbeat/reconcile.ts` `pickupProject` 의 `pick` 조건이 담당 없음·리드 자신만. 관측 일감은 수리 담당(ops)이 정해져 끝내 집히지 않았다. `doPickup` 의 낡음 검사도 같은 조건.
- 2·3: `ui/src/pages/projects.tsx` 가 `p.allowUnattendedLocal` 만 보고 '격리 실행 장소가 없으면…'이라 말했다. 실제 입장 규칙(`src/heartbeat/gates.ts` unattended)은 격리 장소면 자동 검사는 열고, 맡기기·진단은 두뇌 실행 장소까지 격리여야 한다.
- 4·5: 카드 받기 칸(`ui/src/components/deploy.tsx`)은 막힘 글만, 배포 카드 적용(`ui/src/pages/approvals.tsx`)은 4초 알림만 — 다음 길·카드 안 이유가 없었다.
- 6·7: 하트비트 화면·ESTOP 서버 글의 'ESTOP 파일'·'설정 폴더', 원천 카드에 `autoDiagnose` 표시 없음.

## 결정 (unattended — 이슈 본문 '수정 방향(권장안)' 그대로)
1. 리드 스스로 집기 대상 = 담당 없음·리드 자신·**리드 직속(reportsTo = 리드)** 담당(`src/heartbeat/pickup-scope.ts` `pickupCovers`, 손자 이하는 아님). 담당은 바꾸지 않고, 하트비트는 일꾼에 `agentId = 담당`·`pickedBy = 리드` 를 넘긴다 → 착수 카드는 그 담당이 일하는 카드, 본문에 '집은 리드: X · 일할 담당: Y — 담당은 바꾸지 않았어요'. 직속 담당이 자동 착수(autoStart)하면 run 은 그 담당 것이라, 집기 종료(`finishPickupRun`)는 `pickupRunOwner`(리드 자신 또는 지금 일감 담당인 리드 직속)로 run 과 wake 를 맞춘다. 카드를 낸 이(createdBy)는 집은 리드라 화면 담당 칸 '집음:'은 리드를 가리킨다(`ui/src/lib/pickup.ts`, 사람이 낸 카드는 예전처럼 카드의 에이전트). 일감 상세 API `pickup{by,why}` 가 같은 규칙으로 '누가 집는지 / 왜 안 집는지'를 말하고, 화면 담당 칸에 한 줄 + 「담당에게 맡기기」(그 단추로 초점).
2. 무인 실행 안내는 입장 규칙 하나에서: `unattendedAdmission` 을 꺼내 등록하고, `unattendedView` 가 watch·delegate 가상 요청으로 같은 함수를 불러 프로젝트 상세 `unattended` 에 싣는다. 화면은 '격리 실행 장소가 있어요' + ✓/✕ 자동 검사 + ✓/◇ 무인 맡기기·진단(두뇌 실행 장소 이유)을 그대로 보인다.
3. 배포 막힘 다음 길 `deployNextSteps`(ui/src/lib/deploy-text.ts): `COMMIT_NOT_ON_REMOTE` → 그 저장소 병합 화면(「원격으로 push」가 있는 곳), 나머지는 화면 공통 `nextSteps`(ESTOP → 하트비트). 카드 받기 칸은 `ApiError.hint` 로 단추를, 배포 카드 적용 실패는 이유·다음 길을 카드 안 줄로 남기고 다시 눌러 성공하면 지운다.
4. 'ESTOP 파일' → '모두 멈춤 표시', '설정 폴더에 ESTOP 파일이 생기고' → '이 PC 의 Orbit 이 … 멈춰요', 멈춤 확인창·멈춤 띠에 '배포도 멈춰요'. 관측 원천 카드에 `diagnoseStartText`(자동이면 조건까지, 값을 모르면 사람 단추 쪽).
5. Z-04(진단 건너뜀 알림 'no_isolated_executor:'): **이미 고쳐짐(#304, ORB-291 65d86a7)** — 서버 알림 본문은 코드 접두를 가진 채지만 홈 피드가 `hideCodes`·`codeIn` 으로 떼고 코드로 다음 길을 붙인다(최신 main 에서 같은 본문으로 확인: 본문 '두뇌가 이 PC 에서 돌아요 — …', 코드 `no_isolated_executor`). 이번엔 손대지 않음.

## DoD
- D1 타입 검사(BE·화면) · D2 새 시험 `test/heartbeat/orb300-direct-pickup`(실제 하트비트로 직속 담당 일감 → 착수 카드) · `test/web/orb300-ui`(API·배선·문구) + 건드린 기존 시험 · D3 위반 주입: `GUARD:orb300-direct-report` 를 옛 조건(담당 없음·리드만)으로 되돌리면 ORB-300 시험이 실패 · D4 web/ 다시 빌드가 소스와 맞음 · D5 샤드 배정 · D6 결정 문서·공개 경계표 안 건드림

## 확인 기록
- 재현 안 됨 항목: Z-04(8번) — 이미 고쳐짐(#304). 나머지 7항목은 코드에서 원인 확인(위 '원인').
- 기존 시험 중 단언을 바꾼 곳: `test/heartbeat/api.test.ts`(깨진 모두 멈춤 안내 문구) · `test/web/orb184-185-ui.test.ts`(다시 돌리기 확인창 문구) — 판정·권한 단언은 그대로.
- 시험: 새 `orb300-direct-pickup` 5건(직속 담당 자동 착수 → run 끝나면 리드 wake done / 실제 하트비트로 ops 담당 일감 → 착수 카드·만든 이 리드·담당 그대로 / 손자 담당은 안 집음+이유 / 집기 꺼짐 이유 / docker 격리 장소 unattendedView) · `orb300-ui` 7건(API 두 칸·화면 배선·deployNextSteps·카드 안 이유·모두 멈춤 문구·진단 시작 방식·'집음:' 규칙). 건드린 범위 125개 파일을 하나씩 돌려 통과 1540건 — 실패는 `observe/ui-structure`(관측 화면 한 줄 120자 규칙, 줄을 나눠 고침)·그에 딸린 `red-harness`·`ui-bundle`(빌드 전) 뿐이었고 고친 뒤 초록. `test/deploy/mutations.probe.ts`(정규 시험 아님, `src/deploy` 는 안 건드림)는 이번 변경과 무관.
- 위반 주입(D3): `GUARD:orb300-direct-report` 를 옛 조건(`assigneeAgentId === null || === lead.id`)으로 되돌리면 `orb300-direct-pickup` 이 실패(종료 1) — 사본 복구.
- 화면 확인: 2026-11-16 맥 · 이 가지 데몬(임시 홈, ORBIT_DEV=1, 127.0.0.1:4796) · Aside repl — 프로젝트(docker 장소 box): '격리 실행 장소가 있어요 — …' / '✓ 자동 검사 — 격리 실행 장소가 검사를 감싸 자동 검사가 열려요' / '◇ 무인 맡기기·진단 — 두뇌가 이 PC 에서 돌아요 — …' · 손자 담당 일감: '스스로 집지 않아요 — 담당이 리드 shop-lead 의 직속이 아니라 스스로 집지 않아요' + 「담당에게 맡기기」 → 초점 `work-delegate-start` · ops 담당 일감: 틱 전 '스스로 집기: 리드 shop-lead · 다음 틱에 집어요(담당은 그대로)' → 1분 뒤 '집음: shop-lead · 착수 카드 결정 대기', 카드 본문 '집은 리드: shop-lead · 일할 담당: ops-watch — 담당은 바꾸지 않았어요' · 하트비트: '누르면 이 PC 의 Orbit 이 새 자동 실행·맡기기(사람이 시작한 것도)·배포를 바로 멈춰요…', 모두 멈춤 확인창 끝 '배포도 멈춰요 — 배포 카드를 받거나 적용할 수 없어요.' 배포 막힘 단추·카드 안 이유는 Jenkins 대상 없이 막힘을 재현하기 어려워 정적 배선 시험(`orb300-ui`)과 함수 시험으로 대신. 데몬 내림.
- 리뷰: Codex r1 MAJOR 1(직속 담당이 자동 착수하면 run 종료가 리드의 집기에 반영되지 않아 wake 가 claimed 로 남아 프로젝트를 막음) → 확인·고침(`pickupRunOwner`, 실제 tick·fake 두뇌 회귀 시험 — 고친 것을 되돌리면 실패) → 델타 d1 MAJOR 1(run 을 wake 에 잇기 전에 죽으면 재시작 복구 쿼리가 리드 run 만 찾음) → 확인·고침(쿼리는 wakeId 로만 찾고 소유 판정은 `pickupRunOwner` 한 곳, 회귀 시험 — 옛 쿼리로 되돌리면 실패) → 델타 d2 PASS. 최신 main(#305) 위로 rebase(충돌: `src/heartbeat/gates.ts` import 한 줄 — 둘 다 살림, web/ 다시 빌드) → 델타 d3 PASS. PR #308 이 #306·#309 머지 뒤 web/ 충돌 → 최신 main(4ae5a27) 위로 다시 rebase(src 는 자동 병합, web/ 다시 빌드) → 델타 d4.
