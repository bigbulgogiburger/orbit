# ORB-235 · #232 · #229 — 배포 제한 풀기

2026-11-15 사용자 지시 "너무 그렇게 강하게 모델을 제한하거나, 배포를 제한하는것도 필요하진 않아" · "물어보지말고 일단 끝까지". 맥 종단 시험 F단계(첫 배포)에서 사람이 승인·적용한 카드인데도 배포가 여러 번 막혔다(`BUDGET_UNPRICED`·`BUDGET_*`·`STALE_JOB_CONFIG`·ExtendedRead 필요).

## 결정 (unattended — 이슈 본문 "작업 범위(권장안)" 그대로)

1. **배포는 두뇌 예산 입장에서 뺀다** — `budgetAdmission` 이 deploy 를 보지 않고, `REQUIRED_ADMISSIONS.deploy` 는 `["estop"]`. 배포 run(`refs.deploy`)은 두뇌 원장·미정산 목록에 들지 않는다(`BUDGETED_SQL`·`isBudgetedRun`). 카드는 예산 판에 묶지 않는다(`budgetRevision` 제거, 옛 카드엔 남아도 안 본다). 그대로: ESTOP·대상마다 진행 중 배포 하나·적용된 웹 카드 1장 = 요청 1번·사람 승인. 예산 화면에는 이번 달 배포 수만 참고로(`budgetOverview().deploys.month`). → #229 해결(클라우드 관측의 가격 모름이 배포를 막지 않음).
2. **job 설정 지문은 정의만** (`src/deploy/job-config.ts`) — Jenkins 의 GET config.xml 은 파일이 아니라 메모리의 job 을 다시 쓴 몸이다. 빌드가 바꾸는 칸은 맨 위 `<actions>`(선언형 파이프라인의 `DeclarativeJobAction`·`DeclarativeJobPropertyTrackerAction` 이 첫 빌드 때 붙음)와 `plugin="이름@판"` 속성 — 이 둘과 주석·XML 선언·태그 사이 공백만 뺀다. 나머지 맨 위 칸은 칸마다 지문(`configParts`)으로 남기고, 모르는 칸도 빼지 않는다(fail-closed). 달라지면 `STALE_JOB_CONFIG: … 바뀐 칸: 파이프라인 정의(스크립트·SCM) …` 로 막고, 화면은 전체 owner 에게 "이대로 다시 확인하고 카드 받기" 버튼(대상 확인 → 카드 받기 한 번 더)을 준다. 실 Jenkins 실측은 하지 않았다(지시: 사람·지휘자 몫) — 코드·Jenkins 동작으로 판단.
3. **ExtendedRead 가 없으면 진행** — config.xml 이 403 이면 Read 권한만으로 되는 `api/json?tree=property[parameterDefinitions[name]]` 로 예약 파라미터(ORBIT_DEPLOYMENT_ID·ORBIT_COMMIT)만 확인하고 `configUnread=true` 로 대상을 켠다. 카드 본문에 "job 정의가 바뀌었는지 확인하지 않고 보내요", 설정 화면에 "job 설정 못 읽음 · 확인 없이 보냄". 예약 파라미터가 없으면 그대로 막는다.
4. **거절 코드는 한국어 문장 + 다음 길** — `ui/src/lib/deploy-text.ts` 표에 src/deploy 의 모든 `fail("CODE")`·결과 코드를 넣었다(빠지면 시험이 잡는다). 화면 오류는 `ApiError` 가 이미 표로 번역한다 — `RequestCard` 가 코드 원문을 보이던 이유는 표에 `STALE_JOB_CONFIG` 가 없어서였다. `ApiError.raw`(번역 전 글)로 거절 종류를 알아본다.
5. **결정 문서** — D-012·D-025·D-028 머리에 "2026-11-15 변경 — 사용자: '…'" 를 덧붙이고 원문은 남겼다.

## 바꾼 파일

| 파일 | 무엇 |
|---|---|
| `src/budget/budget.ts` | deploy 분기 제거, 배포 예산 공급자 제거, 개요에 `deploys.month` |
| `src/budget/ledger.ts` | 배포 run 을 두뇌 원장·미정산에서 뺌 |
| `src/core/hooks.ts` | `deploy: ["estop"]`, `registerDeployBudget`·`deployBudgetRevision` 제거 |
| `src/deploy/job-config.ts` (새) | 정의 지문·바뀐 칸·거절 문장 |
| `src/deploy/jenkins.ts` | `config()` → `JobConfig`, 403 이면 파라미터 이름 확인 |
| `src/deploy/operations.ts` | `sameJobConfig` — 카드 받기·보내기 전 비교, 대상 확인 때 칸 지문 저장 |
| `src/deploy/card.ts` · `types.ts` · `store.ts` · `web/api/deploy.ts` | 예산 판 묶기 제거, `configParts`·`configUnread`, 설정 잠금·PATCH 에서 새 칸 제외, 못 읽음 안내 줄 |
| `ui/src/lib/deploy-text.ts` · `lib/api.ts` · `components/deploy.tsx` · `pages/budget.tsx` | 문장 표, `ApiError.raw`, 다시 확인 버튼·못 읽음 표시, 배포 수(참고) |
| `docs/planning/decisions.md` | D-012·D-025·D-028 덧붙임 |
| 시험 | 새 `test/deploy/orb235-unlimit.test.ts`, 바뀐 규칙에 맞춘 `admission`·`cards`·`core`·`hooks`·`orb223-brainless-observe`·`orb223-deploy-text`·`orb184-185-ui`, 위반 주입 목록 `mutations.probe.ts` |

## 사람 확인 필요

- 실 Jenkins 로 job 을 안 고치고 빌드 2회 이상 → 카드 받기가 막히지 않는지, 파라미터·스크립트를 고치면 바뀐 칸이 보이는지.
- ExtendedRead 없는 계정으로 대상 확인·배포가 되고 그 사실이 카드에 보이는지.
