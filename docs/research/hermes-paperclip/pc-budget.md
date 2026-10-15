# Paperclip 예산·비용·사용량 역분석 (레인 pc-budget)

- 대상: `paperclip` (HEAD `4b958ecbd8f33a7782fe6f29ec825f80f636b833`, 2026-10-12 커밋). 읽기만 했고 설치·빌드·실행하지 않았다.
- 증거 표기: 경로는 모두 paperclip repo 루트 기준이다. 예) `server/src/services/budgets.ts:226` = 그 파일 226줄.
- 신뢰 표기: **[관찰]** 코드/문서에 그대로 있음, **[추론]** 코드를 읽고 내가 이끌어낸 해석, **[모름]** 확인 못함, **[문서만]** 문서에는 있으나 코드에서 못 찾음.
- Orbit 제약(입력 brief): 런타임 의존성 0·Node 22 내장만(node:sqlite 가능), 호스트 독립, 폐쇄망, fail-closed(기본 HOLD), git 객체 중심 증거, 접수≠적용, 비밀을 자식 프로세스에 안 넘김.

---

## 0. 한 장 요약

**Paperclip 은 "돈(billed cents)" 하나를 기준으로 예산을 걸고, 그 돈을 어댑터(=CLI 래퍼)가 보고한 영수증으로 계산한다.**

1. **측정은 "어댑터가 보고 + 서버가 보정"이다.** 어댑터가 CLI 의 JSON 출력을 파싱해 토큰·모델·(있으면) 비용·청구 유형(`billingType`)을 `AdapterUsageCheckpoint` 로 흘린다. 서버는 이를 파일 spool + DB 에 내구 저장하고, 런이 끝나면 `accountRunCost` 가 한 트랜잭션에서 `cost_events`(append-only 원장)로 확정한다. 비용이 안 오면 **버전 붙은 단가표(rate card)로 "추정"** 하거나 `unpriced`(가격 모름)로 표시한다.
2. **예산 단위는 company / agent / project 3가지, 지표는 `billed_cents` 하나, 창은 `calendar_month_utc` 와 `lifetime` 두 가지.** 기본: 회사·에이전트는 월간, 프로젝트는 평생 한도. 정책 한 줄 = (범위, 지표, 창)당 하나(UNIQUE).
3. **한도 도달 동작 = soft(80%, 경보만) → hard(100%, 자동 중단 + 사람 결정 필요).** hard 는 `budget_incidents` 행 + `approvals(type=budget_override_required)` 를 만들고, 범위를 `pause_reason=budget` 으로 멈추고, 돌고 있는 런과 대기 중 wakeup 을 취소한다. 사람은 **"새 한도로 올리고 재개" 또는 "계속 멈춤"** 두 가지만 고른다. 그냥 "Approve" 버튼은 막혀 있다(예산 해결 화면으로만).
4. **구독 기반 CLI(비용 0)는 "지출이 아니라 사용량"으로 분리한다.** Claude/Codex 어댑터는 API 키 환경변수가 없으면 `subscription` → 서버가 `subscription_included` 로 바꾸고 **비용을 0 으로 확정**(토큰은 기록). 그래서 돈 예산에 안 잡힌다. 구독의 실제 한도는 (a) 공급자 한도창 조회(표시 전용), (b) CLI 가 낸 "usage limit reached" 오류를 `provider_quota` 로 분류해 리셋 시각까지 재시도 보류, (c) 에이전트별 하루 런 수·하루 비용 상한, (d) 런당 `--max-turns`·타임아웃 으로 막는다.
5. **강점은 "회계 정합성"이다:** 회사 단위 직렬 락(`NO KEY UPDATE`), 멱등 키 + 영수증 해시, 미정산 런이 있으면 신규 작업 차단(빚이 남으면 막음), 예약(reservation), 집행 버전(`enforcement_version` vs `delivered_version`)으로 "취소는 최소 한 번 전달" 보장, 독립 재계산으로 투영값 검사·수리(지문 일치 시만), 청구서 대조.
6. **약점/함정:** 하드스톱이 사후적이라 한 런이 한도를 넘길 수 있음(코드 주석이 인정), 예산 0 = 무제한(fail-open 기본), 단가표 하드코딩, 구독 판정이 환경변수 휴리스틱, 문서와 코드가 어긋남(예산 위임 TBD 인데 권한표엔 "매니저 가능", 코드는 Board 전용).
7. **Orbit 에는** 영수증 원장 + 미정산 차단 + 불명 가격 차단(`unknown`→HOLD 와 정확히 같은 철학) + 접수≠적용형 예산 해결 카드 + 집행 버전을 거의 그대로 가져가고, 지표를 돈 하나가 아니라 `runs / wall_ms / tokens / billed_micro_usd` 로 넓히는 것이 핵심 변형이다(Orbit 의 주력은 구독 CLI 라서 돈 예산만으로는 막을 게 없다).

---

## 1. 범위·방법·한계

- 읽은 것: `doc/SPEC.md §6`, `doc/SPEC-implementation.md §9·§13`, `doc/PRODUCT.md`, `doc/plans/2026-03-14-budget-policies-and-enforcement.md`(설계 의도 문서), `doc/AGENT-LIFECYCLE.md`, `doc/execution-semantics.md`(예산 관련 줄), `doc/decision-models.md`, `doc/fast-responses.md`, `releases/*.md`(예산 언급), DB 스키마(`packages/db/src/schema/{budget_policies,budget_incidents,cost_events,finance_events,accounting,ai_subscriptions,heartbeat_runs,agents,companies,projects}.ts`), 서버 서비스(`budgets.ts`, `budget-reservations.ts`, `costs.ts`, `run-cost-accounting.ts`, `usage-receipts.ts`, `accounting-transaction.ts`, `accounting-integrity.ts`, `billing-reconciliation.ts`, `finance.ts`, `cost-data-quality.ts`, `quota-windows.ts`, `*-pricing.ts`), 하트비트(`heartbeat/queue.ts`, `heartbeat/run-control.ts`, `heartbeat/retries.ts`, `recovery/service.ts`), 라우트(`routes/costs.ts`), 에이전트 생명주기(`modules/agent-lifecycle/…`), 어댑터(`packages/adapters/{claude,codex,grok,…}-local`, `packages/adapter-utils`), 공유 타입(`packages/shared/src/{constants,money,accounting,subscriptions}.ts`, `types/budget.ts`, `validators/{budget,cost}.ts`), UI 일부(`BudgetIncidentCard.tsx`, `ApprovalCard.tsx`, `ApprovalDetail.tsx`).
- 읽지 못했거나 얕게 본 것: `provider-billing-import.ts`(376줄, 제공자 비용 보고서 가져오기 — 이름·스키마만 확인), UI `Costs.tsx` 전체, `heartbeat.ts` 의 네이티브 러너(paperclip_runner) 세부, Postgres 마이그레이션 SQL, 실제 런타임 동작(실행하지 않음). 이 부분은 **[모름]**.
- 코드 안의 날짜(예: 단가표 `2026-10-07`, 구독 플랜 `checkedAt: 2026-10-08`)는 코드가 주장하는 값이고 나는 외부로 검증하지 않았다.

---

## 2. 전체 흐름 한눈에

```
[입장 게이트: "이 런을 시작해도 되나"]
  wake/claim ──▶ budgetService.getInvocationBlock(company, agent, {project})   (heartbeat/queue.ts:989, :2533)
                   └ 범위(company→agent→project)마다 reconcileScope()            (budgets.ts:837-854, :559-604)
                        · 관측 지출 계산 computeObservedSpends                   (budgets.ts:178-218)
                        · 막힘 판정 observedBlocks                              (budgets.ts:224-227)
                        · 막히면 incident+approval 생성, 범위 pause, 집행버전 +1   (budgets.ts:569-570)
                        · 안 막히고 budget 이 건 pause 면 자동 재개               (budgets.ts:587-600)
              ──▶ getHeartbeatDailyCapBlock (에이전트별 하루 런/비용 상한)         (queue.ts:457-520)
              ──▶ reserveRunBudget (예약: 큰 estimate 를 미리 잡아 둠)             (budget-reservations.ts:11-67)
              ──▶ 어댑터 실행 (CLI 자식 프로세스)

[실행 중: 사용량 체크포인트]
  CLI stdout(JSON) ──▶ createUsageCheckpointLog(요약·길이 제한·민감문자열 폐기)     (adapter-utils/src/usage-checkpoint.ts:68-125)
                   ──▶ createRunUsageRecorder.capture                              (usage-receipts.ts:189-297)
                        · 단가표 추정(Anthropic/Codex) priceAnthropicReceipt/priceCodexReceipt (usage-receipts.ts:249)
                        · 파일 spool(fsync) → DB persistUsageReceipt              (usage-receipts.ts:43-90, :293-295)
                        · 런 usage_json 에 {accountingReceiptReady, sequence, …}   (usage-receipts.ts:76-88)

[런 종료 후: 정산]
  accountRunCost(runId)  (회사 락 안, 한 트랜잭션)                                  (run-cost-accounting.ts:19-153)
     · 미완 영수증/캡처 실패/네이티브 마무리 중이면 정산 보류(=빚 유지)
     · 예약 settled/released, cost_events 삽입(멱등 키 heartbeat:<run>:final|model:i)
     · evaluateCostEvent → soft/hard incident, 범위 pause, 집행버전 +1              (costs.ts:155, budgets.ts:773-835)
  deliverBudgetEnforcement (트랜잭션 밖)                                            (budgets.ts:974-997)
     · cancelWorkForScope → 돌고 있는 런 취소 + 대기 wakeup 취소                   (run-control.ts:1295-1306)
     · 성공 시 delivered_version = enforcement_version
  reconcileRunCosts / reconcilePolicies  (스케줄러 tick 마다, 기본 30초)             (run-cost-accounting.ts:157-183, server/src/index.ts:1792, config.ts:364)
```

---

## 3. 기능별 분석

### F1. 비용 측정 파이프라인 — "어댑터가 보고하고, 서버가 확정한다"

**무엇을 하나(사용자 입장):** 에이전트가 일하는 동안·끝난 뒤 토큰/비용이 `/costs` 에 에이전트·프로젝트·모델·공급자별로 보인다. 정산이 덜 된 런은 "영수증 기다리는 중"으로 따로 표시된다.

**메커니즘 [관찰]**
- 어댑터 → 서버 계약: `AdapterUsageCheckpoint` = `{ attemptId?, usage{inputTokens, outputTokens, cachedInputTokens?, cacheWriteTokens?}, usageByModel[{model, usage, costUsd}], usageBasis('per_run'|'session_cumulative'), provider, biller, model, billingType, costUsd, costUsdExact(문자열), cacheAdjustedCostUsd, costStatus('reported'|'estimated'|'unpriced'), pricingContext, pricingProvenance, providerRequestId, complete }` (`packages/adapter-utils/src/types.ts:33-60`). 최종 결과 `AdapterExecutionResult` 에도 같은 필드가 있고 `usageComplete` 플래그가 붙는다(`:102-151`).
- Claude 어댑터는 `result` 이벤트의 `total_cost_usd` 를 `costUsd` 로, `modelUsage` 를 모델별 영수증 `usageByModel` 로 만든다(`packages/adapters/claude-local/src/server/parse.ts:57-64`, `:144-160`). Codex 어댑터는 비용을 못 얻으므로 `costUsd: null` 로 보고하고 서버가 단가표로 추정한다(`codex-local/src/server/execute.ts:1340`, `server/src/services/codex-pricing.ts:18-98`).
- 스트림 요약: CLI stdout 을 줄 단위로 받아 **계정 관련 키만 남기는 화이트리스트 투영**(`usage-checkpoint.ts:5-27`), 문자열은 250자로 잘라 내용·프롬프트를 버린다(`:32-62`), 한 줄 8 MiB·누적 8 MiB 초과 시 실패로 표시(`:85`, `:106`). 같은 스냅샷이면 재전송하지 않는다(`:99`).
- 영수증 봉투 `paperclip/accounting-receipt/v1` = `{id, companyId, runId, sourceId(레코더 인스턴스), sequence, receivedAt, adapterType, receipt}` (`usage-receipts.ts:35-39`). **파일 spool 먼저**(0o600, `fsync` + 디렉터리 `fsync`, rename; `:43-56`) → DB `run_usage_receipts` 삽입(소스·시퀀스 유니크, 해시 다르면 충돌 오류; `:58-90`). DB 가 죽어도 spool 이 남아 `replayUsageReceipts`(최대 100개/회; `:92-112`)가 재생한다.
- 소스 펜싱: 런마다 `accountingReceiptSourceId` 를 DB 에 바인딩. 교체된 컨트롤러(재시작)의 옛 파일은 감사용으로만 남고 새 스냅샷을 덮지 못한다(`:71-73`, `:199-201`).
- 세션 누적 vs 런당: `usageBasis='session_cumulative'` 이면 `accountingReceiptReady` 가 true 가 되지 않고(`:83`) 서버가 직전 런과의 차분으로 정규화한다(`server/src/services/heartbeat/run-state.ts:697-723`, `:1213-1239`). 이유: 과거에 Codex 세션 누적 토큰을 런마다 합산해 수십억 토큰이 찍힌 문제(`doc/plans/2026-03-13-TOKEN-OPTIMIZATION-PLAN.md:40-66`).
- 정산: `accountRunCost`(`run-cost-accounting.ts:19-153`) — 회사 락 안에서 런 행을 `FOR UPDATE`, 다음 경우 **정산하지 않고 빚으로 남김**: 캡처 실패(`:53`), 네이티브 코디네이터가 마무리 중(`:57-64`), 영수증이 아직 미완(`accountingReceiptReady===false`, `:66`). 공급자 일 시작 전 실패(`providerWorkStarted===false`)는 예약을 `released` 로 풀고 비용 이벤트를 만들지 않는다(`:54-71`). 그 외엔 예약 `settled`, `cost_events` 삽입(멱등 키 `heartbeat:<run>:final`, 모델별 분해 시 `heartbeat:<run>:model:<i>`; `:93`, `:121`), 에이전트 런타임 누계 갱신, `costAccountedAt` 기록(`:146`).
- 모델별 분해 검증: `usageByModel` 의 토큰 합·비용 합이 총계와 일치하고 모델 중복이 없을 때만 분해 삽입, 마지막 조각이 나머지(반올림 오차)를 흡수(`:107-125`).
- 원장 행 `cost_events`: `{company, agent, usageKind('agent'|'decision'|'fast_response'), issue/project/goal/heartbeatRun, subscription_id, billing_code, idempotency_key, receipt_hash, provider_request_id, reported_cost_cents, pricing_provenance(jsonb), provider, biller, billing_type, cost_status, model, input/cached/output tokens, cost_cents numeric(24,7), occurred_at}`; 유니크 `(company, idempotency_key)`, 음수 금지 CHECK, 미가격/품질용 부분 인덱스(`packages/db/src/schema/cost_events.ts:10-60`).
- 삽입 시: 입력 검증(zod; 에이전트 API 는 `agentId` 필수·본인만, `routes/costs.ts:195-199`) → 영수증 지문 sha256(정렬된 JSON; `receipt-fingerprint.ts:1-12`) → 같은 멱등 키가 오면 **해시 같으면 기존 행 반환, 다르면 409**(`costs.ts:106-115`) → 연결 엔티티가 같은 회사 소속인지 검증(`:116-126`) → 월 투영 갱신(`:45-61`) → **같은 트랜잭션에서 `evaluateCostEvent`**(`:155`) → 활동 로그.
- 돈 연산: 모두 **정수(bigint) 나노달러**: `MONEY_SCALE=10^7`(cent당), USD 는 10^9, 한 번만 반올림(half away from zero), 한도 `numeric(24,7)`(`packages/shared/src/money.ts:1-50`). 이유: 옛 영수증은 number 로 해시했기에 `legacyHash` 호환까지 둠(`costs.ts:99-105`).

**근거:** 위 경로·줄. **Orbit 대응:** 영수증(receipts)·결정 카드 파이프라인(ORB-3·13) 위에 "사용량 영수증"을 얹는 형태. Orbit 은 임베디드 SQLite 라 파일 spool 은 불필요(직접 `BEGIN IMMEDIATE` 한 번이면 내구). **판정: adapt** — 봉투(멱등 키·해시·시퀀스·소스 펜싱)·화이트리스트 투영·세션누적 차분은 가져오고, spool 은 생략.

---

### F2. 청구 유형·가격 출처·미가격(unpriced) — "모르는 비용은 0 이 아니라 '모름'이다"

**메커니즘 [관찰]**
- `billingType` 값: 어댑터 쪽 `api | subscription | metered_api | subscription_included | subscription_overage | credits | fixed | unknown`(`adapter-utils/src/types.ts:62-70`), 서버 상수는 `metered_api | subscription_included | subscription_overage | credits | fixed | unknown`(`packages/shared/src/constants.ts:826-833`). 서버 변환: `api→metered_api`, `subscription→subscription_included`(`usage-receipts.ts:75`).
- `costStatus`: `reported`(공급자 보고) / `estimated`(우리 단가표 추정) / `unpriced`(사용량은 있는데 가격 불명)(`constants.ts:836`). 판정(`run-cost-accounting.ts:100`): 비용 값이 없거나 `unpriced` 표시이고, 구독이 아니며, **과금 증거(토큰>0, provider 알려짐, process 어댑터가 아님 등)가 있으면 `unpriced`**. 구독 포함분은 가격이 없어도 `reported`(0원).
- `pricingProvenance`: `source ∈ {provider_reported, provider_invoice, operator, rate_card, unknown}` + `version`, `evidence`(URL·가정), 백만 토큰당 단가(`packages/shared/src/accounting.ts:14-24`). 영수증에 없으면 "비용 값 있으면 provider_reported, 없으면 unknown" 기본 부여(`usage-receipts.ts:86`, `:251-254`).
- 단가표 추정(둘 다 **완결 영수증 + per_run + 직접 API 청구 + 비용값 없음**일 때만):
  - Anthropic: 한 모델(`claude-sonnet-5`)만, 표준 요금 가정, 캐시 쓰기 TTL 을 몰라 1시간 요율(상한)로 계산, "not an invoice" 문구를 evidence 에 박음(`anthropic-pricing.ts:4-31`).
  - Codex/OpenAI: 불변·검토된 단가표(`openai-standard-2026-09-30`), 모델 5종, 서비스 티어(priority 2배, flex/batch 1/2)·긴 컨텍스트 가정을 evidence 에 기록(`codex-pricing.ts:4-98`).
  - 그 외 모델·청구자·`unknown` billing 은 추정하지 않고 `unpriced` 로 남긴다(`doc/SPEC-implementation.md:1569-1575`).
- 캐시 보정: `cacheAdjustedCostUsd ?? costUsdExact ?? costUsd` 순서로 청구 금액을 고른다(`run-cost-accounting.ts:83`). 공급자가 낸 `costUsd` 는 기본적으로 "이미 캐시 할인 반영된 청구액"으로 취급(`adapter-utils/src/types.ts:146-151` 주석).
- 어댑터별 billingType 판정은 **환경변수 휴리스틱**: Claude(`ANTHROPIC_API_KEY` 있으면 api, Bedrock이면 metered_api, 아니면 subscription; `claude-local/src/server/execute.ts:162-173`), Codex(`OPENAI_API_KEY`; `codex-local/src/server/execute.ts:193-196`), Grok(`XAI_API_KEY`), Pi 는 항상 `unknown`(`pi-local/src/server/execute.ts:745`), OpenCode 는 API 키가 있을 때만 `metered_api` 아니면 `unknown`(`adapter-utils/src/api-billing-type.ts:10-17` — "모델 이름만으로 청구 방식을 증명할 수 없다. 일치하는 API 자격만이 API 사용을 확정한다").
- 데이터 품질 보고: `unknown_billing`, `missing_model`, `missing_price` 사유로 이벤트 나열, 런은 `waiting_for_receipt`→15분 후 표시만 `receipt_unavailable`(**표시 구분일 뿐 0원으로 확정하는 권한이 아님**; `cost-data-quality.ts:7-9`, `:42-43`).

**Orbit 대응:** `unknown→HOLD` 와 철학이 같다. `unpriced` 를 "0원"이 아니라 "차단 사유"로 취급하는 것이 핵심. **판정: adopt** (상태값·판정 규칙은 거의 그대로), 단가표는 **adapt**(Orbit 은 외부 URL 을 못 보므로 단가표를 사용자 설정/동봉 JSON 으로, 출처·날짜·"not an invoice" 문구를 증거 필드에 보존).

---

### F3. 구독 기반 CLI(비용 0) 처리

**질문의 직접 답:** "구독은 지출로 안 치고(0원 확정), 토큰은 기록하고, 별도 보고 분류(구독 포함 vs API)로 보여준다. 한도는 돈이 아니라 공급자 창/오류/런 수 상한으로 막는다."

**메커니즘 [관찰]**
1. **판정:** F2 의 환경변수 휴리스틱으로 `subscription` → `subscription_included`.
2. **0원 확정:** `costUnits = billingType==='subscription_included' ? 0n : usdToUnits(costUsd)` (`run-cost-accounting.ts:86`), 모델 분해에서도 0(`:117`), 다중 시도 합산에서도 구독은 0(`usage-receipts.ts:267-268`). 공급자가 낸 `total_cost_usd`(구독이어도 환산값이 나올 수 있음 **[추론]**)는 `usage_json.costUsd` 에만 남고 지출에는 안 들어간다(`usage-receipts.ts:81`).
3. **예산 합산에서 제외:** 하드스톱 집계는 `cost_cents` 합이라 0원은 자연히 빠지고, "미가격 차단" 조건에서도 `billing_type <> 'subscription_included'` 로 제외(`budgets.ts:203`, `cost_events.ts:48`). 설계 문서의 결정: `subscription_included` 는 보고에는 보이되 돈 예산엔 안 잡히고, `subscription_overage` 와 `metered_api` 는 잡힌다(`doc/plans/2026-03-14-budget-policies-and-enforcement.md:79-97`, `:503-517`).
4. **분리 보고:** 에이전트·공급자·청구자별 집계에 `apiRunCount` / `subscriptionRunCount` / 구독 토큰 합을 따로 낸다(`costs.ts:442-481`, `:483-518`). `SubscriptionCostReport` 가 `api` / `subscription` / `unknown` / `unattributedSubscription` 사용량을 나눈다(`packages/shared/src/subscriptions.ts:79-107`).
5. **구독 요금(월정액) 추정은 영수증과 분리:** `ai_subscriptions`(공급자·계정·플랜·소유자·`identity_verified`) + `ai_subscription_prices`(리비전, `amount_cents`, `cadence month|year`, `status active|ended|excluded`, `source catalog|user|unknown`) + 커넥션 바인딩 `ai_subscription_connections`(`packages/db/src/schema/ai_subscriptions.ts`). 코드 주석: "반복 계정 수수료의 *추정*, 의도적으로 영수증과 분리". 카탈로그 가격은 웹 정가이며 "견적일 뿐 청구서가 아니다"(`subscriptions.ts:26-45`). 구독 이벤트는 런의 `contextSnapshot.aiConnection.subscriptionId` 로 계정에 귀속(`costs.ts:127-135`).
6. **구독의 실제 한도 통제 수단**(돈이 아님):
   - **공급자 한도창 조회(표시 전용):** `QuotaWindow{label, usedPercent, resetsAt, valueLabel}`(`adapter-utils/src/types.ts:421-432`). Claude: ①OAuth 토큰으로 `api.anthropic.com/api/oauth/usage`(5시간·주간·모델별·extra usage) → 실패 시 ②`claude` CLI `/usage` 화면 스크랩(`claude-local/src/server/quota.ts:275-340`, `:544-600`). Codex: ①`codex app-server` RPC `fetchRateLimits` → ②`chatgpt.com/backend-api/wham/usage`(`codex-local/src/server/quota.ts:640-700`). 서버는 연결 계정 자격으로 조회하고 결과를 30초 캐시·최대 500키·동시 4개·20초 타임아웃으로 제한(`quota-windows.ts:13`, `:116-133`, `:137`), 오류는 일반 문구로 가림(`:14`, `:107`). **이 값은 입장 게이트에 쓰이지 않는다** — 라우트에서만 호출됨(`routes/costs.ts:331-345`; 전체 grep 으로 확인).
   - **반응형 백오프:** CLI 가 "usage limit reached / 5-hour limit / weekly limit / extra usage" 등을 내면 어댑터가 `errorFamily='provider_quota'` + `retryNotBefore` 를 반환(`claude-local/src/server/parse.ts:24`, `adapter-utils/src/types.ts:102-120`). 서버는 `resultJson.retryNotBefore` → 오류문 속 "resets/try again at 3:45pm (TZ)" 시계 파싱(`recovery/service.ts:548-600`) → 못 읽으면 1시간 후(`:536`)로 재시도 예약을 잡고, 이 대기는 **사람(board) 소유가 아니라 system 소유 복구 액션**으로 둔다(`recovery/service.ts:2503-2560`, `:663-694`).
   - **에이전트별 하루 상한:** 하트비트 정책에 `maxDailyRuns`·`maxDailyCostCents`(UTC 하루; 별칭 `dailyRunLimit`/`dailyRunCap`/`maxRunsPerDay`, `dailyCostCentsLimit`/`dailySpendCentsLimit`/`dailyBudgetCents`) — 시작된 런 수와 `cost_events` 합을 세어 넘으면 큐의 런을 `cancelled`(errorCode `heartbeat.daily_run_limit|daily_cost_limit`)로 닫는다(`heartbeat/queue.ts:395-421`, `:457-520`, `:1002-1015`). 릴리스 노트의 "Heartbeat preflight budget caps"(`releases/v2026.626.0.md:28`)가 이 기능으로 **[추론]**. 구독(비용 0)에서는 **런 수 상한만이 유효**하다.
   - **런당:** `maxTurnsPerRun`→`--max-turns`(`claude-local/src/server/execute.ts:439`, `:870`), 타임아웃 `timeoutSec`(`:1020-1040`), 에이전트당 동시 런 수 `maxConcurrentRuns`(`queue.ts:402-407`). `--max-budget-usd` 류 CLI 비용 상한은 쓰지 않음 **[관찰: grep 결과 없음]**.

**약점 [관찰/추론]**
- 구독 판정이 **환경변수 존재 여부**뿐이다. Claude 의 `apiKeySource` 같은 CLI 자체 신호는 쓰지 않는다(grep 결과 없음). **[추론]** `settings.json` 의 키 헬퍼·ambient 자격으로 실제로는 API 과금인데 `subscription` 으로 분류되면 0원으로 확정돼 돈 예산을 우회할 수 있다(미검증).
- 한도창 조회는 비공식 OAuth/백엔드 엔드포인트와 TTY 스크랩에 의존 → 깨지기 쉽고 약관 위험.

**Orbit 대응/판정:** Orbit 은 자식 프로세스에 비밀을 안 주므로 **"키를 안 넘기면 구독"이 확정적**이다(판정 휴리스틱이 필요 없고 더 안전). 단 CLI 가 자기 설정으로 키를 쓰는 경우를 막으려면 계정 종류(`auth status` 류 신호)를 증거로 받는 것을 검토. 한도창 조회는 **skip(토큰 읽기) / adapt(CLI 자신에게 묻는 RPC·`app-server` 방식만, 표시·참고용, 기본은 게이트 아님)**. 반응형 백오프(오류문→`retryNotBefore`)는 **adopt**. 하루 런 수 상한은 **adopt**(Orbit 에서는 구독 에이전트의 사실상 유일한 "예산").

---

### F4. 예산 정책 모델 — 범위·지표·창·기본값

**테이블 `budget_policies`** (`packages/db/src/schema/budget_policies.ts:6-49`)

| 필드 | 의미 | 기본/제약 |
|---|---|---|
| `scope_type` / `scope_id` | `company`·`agent`·`project` / 대상 uuid | 상수 `BUDGET_SCOPE_TYPES`(`constants.ts:875`) |
| `metric` | 지금은 `billed_cents` 하나(`constants.ts:878`) | 기본 `billed_cents` |
| `window_kind` | `calendar_month_utc` \| `lifetime`(`constants.ts:881`) | 입력 기본: 프로젝트=lifetime, 그 외=월간(`budgets.ts:631`) |
| `amount` | 센트 정수 (0=끔) | 최대 2,147,483,647(`validators/budget.ts:123`) |
| `reservation_cents` | 런 시작 시 잡아 둘 추정액 | 기본 0 |
| `warn_percent` | soft 경보 비율(1~99) | 기본 80 |
| `hard_stop_enabled` | false 면 경보 전용 | 기본 true |
| `unpriced_usage_policy` | `block` \| `allow` | 기본 **block** |
| `notify_enabled`, `is_active` | | 기본 true |
| `enforcement_version` / `enforcement_delivered_version` | "취소를 전달해야 함" 표식 | 0 / 0 |
| 유니크 | `(company, scope_type, scope_id, metric, window_kind)` | |

- 호환용 비정규화 컬럼도 남아 있다: `companies/agents.budget_monthly_cents`, `spent_monthly_cents`, `spend_month_utc`(`schema/agents.ts:40-42`, `companies.ts:15-17`). `upsertPolicy` 가 월간 company/agent 정책을 쓸 때 `budget_monthly_cents` 도 같이 갱신(`budgets.ts:690-708`). 집행·보고는 **원장 합계를 읽고**, 투영값은 보조(`costs.ts:42-44` 주석).
- 지출 집계(`computeObservedSpends`, `budgets.ts:178-218`): 정책마다 윈도(월간=UTC 달력월 `[start,end)`, 평생=1970~9999)를 구해 `sum(cost_events.cost_cents) filter (scope, window)` 를 **한 번의 스캔으로** 여러 정책분 계산하고, 별도로 **"정산 대기 런 수(`cost_accounting_pending`)"·"복구 중 런 수"·"미가격 이벤트 수"** 를 함께 센다. 에이전트 범위는 `agent_id`, 프로젝트 범위는 `project_id`(대기 런은 `usage_json->'ledgerScope'->>'projectId'`).
- 상태 산출: `amount<=0` → ok, 관측≥amount → hard_stop, 관측≥`ceil(amount*warn%/100)` → warning(`budgets.ts:76-85`).
- 단위 설계 의도(문서): "에이전트는 지속 근로자 → 월간 반복, 프로젝트는 유한 작업 → 평생 상한" / "토큰은 공급자마다 달라 첫 하드스톱 지표로 부적절 → 돈이 가장 깨끗" / 토큰 예산은 *나중에 advisory* (`doc/plans/2026-03-14-budget-policies-and-enforcement.md:47-78`, `:519-539`).
- 문서에 기록된 "SPEC 열린 질문": 기간을 일/주/월/롤링 중 무엇으로 할지(`doc/SPEC.md:385-387`) → 구현은 월(UTC)+평생만. 일 단위는 하트비트 정책에만 있다.

**Orbit 대응/판정:** 범위·창·soft/hard·`unpriced=block` 구조는 **adopt**. 지표는 **adapt**(돈 1개 → `billed_micro_usd | runs | wall_ms | tokens`), 창은 **adapt**(UTC 월 → 사용자/고객사 시간대의 일·월 + 평생. SM 월간 보고서와 정렬), 범위는 **adapt**(company/agent/project → workspace/고객사/프로젝트(repo)/에이전트).

---

### F5. 임계 판정과 인시던트(soft / hard)

**메커니즘 [관찰]** (`budgets.ts`)
- 판정 규칙 `observedBlocks`(`:224-227`): 정책이 active & hardStop & amount>0 일 때 **다음 중 하나면 차단**: ① 관측 지출 ≥ 한도, ② **정산 대기 런이 (복구 중 제외하고) 1건 이상**, ③ `unpriced_usage_policy!=='allow'` 이고 미가격 이벤트가 1건 이상. → "빚(미정산)·가격 모름이 있으면 새 일을 안 받는다"가 기본.
- 평가 시점 2곳: (a) **비용 이벤트 삽입 시** `evaluateCostEvent`(`:773-835`) — 해당 이벤트의 agent/project/company 정책 후보를 모아 한 번에 집계 후 soft/hard 처리, (b) **입장 확인 시** `reconcileScope`(`:559-604`)가 지연 평가·자가치유(월 경계 지나면 hard 인시던트 자동 해소+재개).
- soft 인시던트: `notify_enabled` 이고 관측≥`ceil(amount*warn/100)` 이고 (hardStop 꺼짐 or 관측<amount) 일 때 생성(`:792`). **승인(approval)은 만들지 않는다.** hard 가 되면 열린 soft 는 `resolved` 로 닫는다(`:813`).
- hard 인시던트: `thresholdType='hard'` 이면 `approvals` 행 `type='budget_override_required', status='pending', payload{scope, metric, window, threshold, budgetAmount, observedAmount(+Exact), warnPercent, windowStart/End, policyId, guidance}` 를 같이 삽입(`:233-258`, `:441-454`).
- **중복 방지:** 부분 유니크 `(policy_id, window_start, threshold_type) WHERE status='open'`(`budget_incidents.ts:36-40`) + 코드에서 `open` 이거나 **`dismissed` 인데 `amount_limit` 이 같은** 인시던트가 있으면 새로 만들지 않음(`budgets.ts:414-427`). 즉 "계속 멈춤"으로 닫은 건 한도가 바뀌기 전엔 다시 안 만들어진다.
- 인시던트 필드: `{policy_id, scope, metric, window_kind, window_start/end, threshold_type, amount_limit, amount_observed numeric, status open|resolved|dismissed, approval_id, resolved_at}`(`budget_incidents.ts:8-26`). (설계 문서의 `acknowledged` 상태·`activity_id`·`topDrivers` 는 구현에 없음 — §6 참고)
- 활동 로그: `budget.soft_threshold_crossed`, `budget.hard_threshold_crossed`, `budget.policy_upserted`, `budget.incident_resolved`. 로그 상세에 프롬프트·메시지·범위 이름 속 비밀이 새지 않음을 테스트로 고정(`server/src/__tests__/budgets-service.test.ts:202-234`).

**Orbit 대응:** hard → 결정 카드(ORB-6)로 직결. `open/resolved/dismissed` + "한도 같으면 dismissed 재생성 안 함"은 카드 중복 억제에 그대로 유용. **판정: adopt** (판정 함수를 `judge.ts` 식 순수 함수로 두고 기본값 HOLD).

---

### F6. 한도 도달 시 집행 — 일시정지·취소·승인

**메커니즘 [관찰]**
- **범위별 정지 수단이 다르다**:
  - company: `companies.status='paused', pause_reason='budget', paused_at`(이미 수동 정지가 걸려 있으면 건드리지 않음 — 조건 `status='active' OR (paused AND reason=budget)`; `budgets.ts:299-307`).
  - project: `projects.pause_reason='budget', paused_at` (수동 정지 안 덮음; `:287-296`).
  - agent: 정책 코드는 아무것도 안 하고(`:285`), **에이전트 생명주기의 "hold" 집합**으로 처리: `lifecycleHolds` ⊂ {`manual`,`budget`,`company_archived`,`company_paused`}. `reconcile` 명령이 정책을 다시 계산해 `budget` hold 를 넣고 뺀다(`modules/agent-lifecycle/adapters/postgres.ts:38-52`). hold 가 하나라도 있으면 `pausing→paused`, 모두 사라지면 `resuming→ready`(`:54-66`). **수동·예산·회사 정지가 서로 독립**이라 수동 재개가 예산 hold 를 못 지우고(`doc/AGENT-LIFECYCLE.md:162-165`), 예산 재개가 수동 정지를 못 푼다.
- **집행 전달(outbox 비슷한 패턴):** 정지 시 `pauseAndCancelScopeForBudget` 가 `enforcement_version += 1`(`budgets.ts:310-315`). 트랜잭션 **밖**에서 `deliverBudgetEnforcement`(`:974-997`)가 `enforcement_version > delivered_version` 인 정책을 찾아 (1) 에이전트 hold 재계산, (2) `cancelWorkForScope` 콜백 호출 → 성공하면 `delivered_version=enforcement_version`(조건부 UPDATE). 실패하면 경고 로그만 남기고 **커밋된 회계는 롤백하지 않으며** 다음 재조정 틱이 재시도(`:972-973` 주석 "취소는 최소 한 번 전달되는 외부 효과"). 상태 점검 API 가 `pendingCancellationCount` 를 노출(`accounting-integrity.ts:106`).
- **취소 내용:** 해당 범위의 취소 가능 상태 런을 `cancelRunInternal(..., "Cancelled due to budget pause", {budgetEnforcement: scope})` 로 하나씩 취소하고, 대기 wakeup(`queued`, `deferred_issue_execution`, run 미연결)을 `cancelled` 로 닫는다(`heartbeat/run-control.ts:1295-1306`, `:799-850`).
- **경합 방지 펜스:** 취소 대상은 `createdBefore`(락 안에서 찍은 시각) 이전에 만들어진 것만, 그리고 `withCurrentBudgetEnforcement` 가 취소 쓰기 직전에 회사 락 안에서 정책이 **같은 범위·같은 `enforcement_version`·여전히 `policyBlocks`** 인지 재확인(`budgets.ts:959-970`). 한도를 올려 새 일이 들어온 뒤 늦게 도착한 취소가 새 일을 죽이는 것을 막는다.
- **사람에게 가는 것:** hard 인시던트의 `approvals(budget_override_required)`. UI 는 이 유형의 일반 Approve/Reject 버튼을 **숨긴다**(`ui/src/components/ApprovalCard.tsx:50-53`, `pages/ApprovalDetail.tsx:265`) — 안내문으로 `/costs` 예산 화면 이동만 허용(`:285-289`). 해결은 전용 엔드포인트 `POST /companies/:id/budget-incidents/:incidentId/resolve`(Board 전용; `routes/costs.ts:366-377`).
- **응답 정의:** 막힌 호출은 조용히 무시하지 않고 사유 포함 오류: 하트비트 wake 는 `agent_wakeup_requests` 에 `budget.blocked` 스킵 기록 후 `conflict(reason, {scopeType, scopeId})`(`queue.ts:2533-2547`), 큐에 이미 있는 런은 `cancelRunInternal(runId, reason)`(`:989-1000`). 사유 문구는 사람이 읽는 영어 한 줄(`budgets.ts:571-580`).

**Orbit 대응/판정:** 이 절이 가장 가치가 크다. Orbit 의 "중단/권한(ORB-12)"과 "알림(예산소진)"에 직결. **adopt**: 독립 hold 집합(수동/예산/…), 집행 버전·전달 버전, 취소 펜스. **adapt**: Orbit 에선 취소 대상이 "worktree 에서 도는 CLI 자식 프로세스"이므로 `cancelWorkForScope` = 프로세스 트리 종료 + worktree 후보 고정 유지. **adapt**: 사람에게 가는 것은 승인 행이 아니라 Orbit 의 결정 카드.

---

### F7. 입장 게이트와 예약(reservation)

**메커니즘 [관찰]**
- `getInvocationBlock(company, agent, {project})`(`budgets.ts:837-854`)는 `company → agent → project` 순서로 `reconcileScope` 를 돌려 **처음 막힌 범위의 사유**를 돌려준다. 범위가 다른 회사 소속이면 404. 사용처: 하트비트 큐 2곳, 이슈 라우트, 브라우저 사용 서비스, 결정모델·빠른응답·플러그인 호스트·복구 서비스·청구서 정정 등 **LLM/비용이 드는 모든 진입점**(grep: `heartbeat/queue.ts`, `routes/issues.ts:7233`, `services/browser-use.ts:227`, `decision-models.ts:205`, `fast-responses.ts:857`, `recovery/service.ts:2118`, `plugin-host-services.ts:2369` …).
- `reserveRunBudget`(`budget-reservations.ts:11-67`): 회사 락 안에서 런을 `FOR UPDATE`; 취소 요청 있으면 409; 이미 정산됐거나 `queued|running` 이 아니면 409; **같은 런에 예약이 이미 있으면** 네이티브 코디네이터의 리스 소유자일 때만 재사용, 아니면 "Provider dispatch has already reserved this run"(중복 디스패치 펜스). 새 예약이면 (1) `getInvocationBlock`, (2) 적용 정책 중 `hard_stop && amount>0 && billed_cents` 의 **`reservation_cents` 최댓값**을 예약액으로, (3) 각 정책마다 `관측 지출 + 이미 잡힌(held) 예약 합`이 한도에 이미 도달했거나 `+ 예약액 > 한도` 면 409 "Available budget is reserved by unfinished runs", (4) `budget_reservations` 삽입(예약액 0 이어도 삽입 — 중복 디스패치 펜스 역할; `:60`) + 런을 `cost_accounting_pending=true, accountingReceiptReady=false` 로 표시(`:63-65`).
- `budget_reservations`: `{company, run_id | decision_invocation_id | fast_response_request_id (정확히 하나, CHECK), agent_id, project_id, amount_cents, state held|settled|released, provider_started_at, settled_at}` (`schema/accounting.ts:52-73`).
- 코드 주석이 못박은 한계: **"Estimates constrain admission; they cannot cap a provider's bill."**(`budget-reservations.ts:9`). 예약은 출발선 통제일 뿐 실제 청구를 막지 못한다. 기본 `reservation_cents=0` 이라 별도 설정 없이는 "여러 런 동시 시작 → 모두 통과 → 합계가 한도 초과" 가능(단, 정산 대기 런이 있으면 차단되는 조항이 일부 완화).

**Orbit 대응/판정:** 게이트를 "한 함수, 모든 진입점"으로 모으는 구조는 **adopt**(Orbit 의 담당 에이전트 대장·위임·정기점검 모두 같은 `admit()` 통과). 예약은 **adapt**(런 단위 최대 허용 `runs/wall_ms/tokens` 예약 — 돈 예약보다 이쪽이 구독 CLI 에 의미 있음).

---

### F8. 해제·재개 — "올리고 재개" / "계속 멈춤" / 자동 해제

**메커니즘 [관찰]**
- `resolveIncident`(`budgets.ts:856-952`), 액션 2개(`constants.ts:890-893`):
  - `raise_budget_and_resume {amount}`: 서버가 **현재 상태로 다시 검증** — 미가격 사용량이 남아 있고 `allow` 가 아니면 거절("Resolve unpriced usage or explicitly allow it…"), **정산 대기 런이 있으면 거절**("Completed runs must finish accounting before resuming"), **새 한도가 관측 지출보다 커야** 함("New budget must exceed current observed spend"). 통과하면 정책 `amount` 갱신+`is_active=true`, 월간 company/agent 면 비정규화 컬럼도 갱신, 범위 재개, 열린 인시던트 `resolved`, 연결된 승인 `approved`.
  - `keep_paused`: 인시던트 `dismissed`, 승인 `rejected`.
  - 두 경우 모두 활동 로그 `budget.incident_resolved` + 해결자 기록.
- `resumeScopeFromBudget`(`:317-349`): 같은 범위의 **다른 활성 hard 정책이 여전히 막고 있으면 재개하지 않는다**. 재개는 `pause_reason='budget'` 인 것만 풀고 수동 정지는 보존.
- **자동 해제:** 월 경계가 지나 새 윈도 지출이 한도 아래가 되면 `reconcileScope` 가 열린 hard/soft 인시던트를 `resolved`(승인은 `approved`, 결정자 `budget_service`)로 닫고 budget 정지를 푼다(`:587-600`). 정책을 끄거나(`is_active=false`) 금액을 0 으로 저장해도 풀림(`:731-734`, `:648-650`).
- 정책 수정(`upsertPolicy`, `:619-752`)은 즉시 재평가: 한도 상향으로 해소되면 재개+hard 닫기+(필요 시) soft 생성, 아직 막히면 soft 정리 후 hard 유지·정지 재확인.
- 설계 문서의 "resume once(한도 안 바꾸고 한 번만 재개)"는 **구현에 없다**(액션이 위 2개뿐; `plans/…enforcement.md:365-375` 대비 `constants.ts:890-893`).

**Orbit 대응/판정:** 결정 카드 응답 선택지로 `raise`(금액 입력) / `hold`. **접수≠적용**과 정확히 맞물린다: 접수(카드에 답이 달림)와 적용(서버가 *지금* 지출·정산 대기·미가격 상태로 재검증 후 정책 변경)을 분리, 그 사이 상태가 바뀌면 거절/만료. Paperclip 도 `expectedRevision`/`expectedCents`(낙관적 동시성; `subscriptions.ts:9-16`, `accounting.ts:244-251`)로 같은 발상. **판정: adopt**(재검증 3조건 + 수동/예산 정지 분리), **adapt**(승인 테이블 대신 ORB-6 카드/적용 상태기계 재사용; "새 한도 > 관측 지출" 규칙 포함).

---

### F9. 동시성·잠금·내구성

**메커니즘 [관찰]**
- **회사 단위 직렬화:** `withAccountingTransaction`(`accounting-transaction.ts:10-23`) = 트랜잭션 + `SELECT … FROM companies WHERE id=? FOR NO KEY UPDATE`. 원장 쓰기·정책 변경·예약·정산·취소 펜스 전부 이 락 안. **락 순서 규칙:** 회사 락 → (이슈 `FOR KEY SHARE`) → 런 `FOR UPDATE`/정책 (`run-cost-accounting.ts:31-37` 주석). `NO KEY UPDATE` 인 이유: 복구 호출자가 쥔 FK `KEY SHARE` 와 공존(`accounting-transaction.ts:7-9` 주석).
- **읽기 스냅샷:** 보고서는 `REPEATABLE READ, READ ONLY`(`:25-32`) → 쓰기를 막지도 지연시키지도 않는다. 단 수리는 락 안에서 재검증.
- **멱등성:** 원장 `(company, idempotency_key)` 유니크 + 지문 비교(F1). `heartbeat:` 네임스페이스는 예약어라 외부 API 가 못 씀(`costs.ts:169`).
- **내구 spool + 재생:** F1.
- **재조정 루프:** `createCostAccountingReconciler`(`run-cost-accounting.ts:185-199`)가 한 번에 하나만 돌고(겹치는 tick 은 같은 약속을 공유) `replayUsageReceipts` → `reconcileRunCosts`(정산 대기 런 최대 100건, `updatedAt` 오름차순; 실패한 건은 `updated_at` 을 갱신해 뒤로 밀어 한 독성 영수증이 배치를 독점 못 하게 함; `:157-175`) → `budgetService.reconcilePolicies()`(모든 정책 범위를 범위별 독립 트랜잭션으로 재조정, 404 는 무시; `budgets.ts:1009-1022`). 서버 시작 시 1회 + 스케줄러 tick(기본 30초, 최소 10초; `config.ts:364`)마다 + 하트비트 스케줄러가 꺼져 있어도 도는 별도 경로(`index.ts:1859-1862`).
- **정산 시도 상태:** `heartbeat_runs.{cost_accounting_pending, cost_accounted_at, accounting_projection_version('v2'), accounting_last_attempt_at, accounting_last_error, accounting_attempt_count}`(`schema/heartbeat_runs.ts:49-55`) + 부분 인덱스(대기 런·데이터 품질).
- **mutate 래퍼:** 서비스의 쓰기 호출은 항상 `withAccountingTransaction` 안에서 실행 후 `deliverBudgetEnforcement` 를 트랜잭션 밖에서 호출(`budgets.ts:1001-1005`) → "회계 커밋 → 외부 효과" 순서 고정.

**Orbit 대응/판정:** 임베디드 SQLite 에서는 **`BEGIN IMMEDIATE`(DB 단일 쓰기자)** 가 회사 락을 대신한다 — 락 순서 문제가 사실상 사라짐(adapt). 읽기는 WAL 스냅샷으로 충분. 멱등 키·지문·미정산 대기열·재조정 루프(한 번에 하나, 독성 항목 뒤로 밀기, 배치 상한)는 **adopt**. 파일 spool·`fsync` 디렉터리 동기화는 **skip**(SQLite 가 내구 보장).

---

### F10. 에이전트 단위 일일 상한 (하트비트 정책)

- 위 F3-6 참조. 정리: 정책 필드 `maxDailyRuns`, `maxDailyCostCents`(null=무제한), **UTC 하루 창**(`queue.ts:431-455`), 검사 시점: 큐에서 런을 집을 때(`:1002`), 연속 실행 재개 전(`:3878`), 새 런 시작 전(`:4239`). 초과 시 대기 런을 `cancelled`+`stopReason` 으로 닫고 wakeup 을 `skipped` 로(`:522-565`).
- 이 상한은 `budget_policies` 와 **별개 체계**(범위=에이전트 정책 JSON, 인시던트·승인 없음, 자동 다음날 해제). 두 체계가 공존해 개념이 이중이다(§6).

**Orbit 판정: adopt**(런 수·시간 기준), 단 정책 JSON 이 아니라 같은 `budget_policies`(metric=`runs`, window=`day_local`)로 통합 권장 — 인시던트·카드·재개 로직을 재사용.

---

### F11. 서비스 LLM 호출도 같은 원장·같은 예산

- Paperclip 자체가 부르는 LLM(결정 모델 `decision_invocations`, 빠른 응답 `fast_response_requests`)도 `usageKind` 로 구분해 같은 `cost_events`·`budget_reservations` 에 넣고 같은 `getInvocationBlock`·예약 로직을 탄다(`decision-models.ts:200-232`, `schema/cost_events.ts:43`, `accounting.ts:55-69` CHECK "정확히 하나의 출처"). 정산은 멱등, 출력이 억제돼도 실제 청구는 남김(`doc/fast-responses.md:29`). 문서: "예약은 해당 범위의 적용 가능한 예약액 중 최대값"(`doc/decision-models.md:45`).
- `responsible_user_id` 로 "누가 책임자인가"별 비용 집계(`costs.ts:371-440` `byUser`) — 에이전트 런은 런의 책임 사용자, 서비스 호출은 이벤트의 책임 사용자.

**Orbit 판정: adopt** — "자체 최소 두뇌(LLM API 직접)"가 생기면 그 호출도 영수증 원장·예산 게이트에 반드시 태운다(`usageKind` 구분).

---

### F12. 무결성 검사·수리·청구서 대조·정정

- **독립 재계산 검사** `accountingIntegrityService.inspect`(`accounting-integrity.ts:12-69`): 쓰기 경로의 투영값을 *재사용하지 않고* 원장에서 다시 합산해 (1) 회사·에이전트 월 투영, (2) 런타임 누계(기준선 `accounting_runtime_baselines` + v2 정산분), (3) 정산 누락/영수증 누락, (4) 런 usage_json 과 원장 불일치를 찾아 `findings[]` 와 **지문(fingerprint)** 을 만든다. `repair` 는 지문이 현재와 같을 때만(검사 후 상태 변화 시 409), 이유 필수, 재계산 가능한 투영 3종만 고치고 활동 로그에 남긴다(`:74-88`). 정산 누락 등은 `repairable:false`.
- **상태 요약** `health`: 정산 대기 수, 미가격 수, 가장 오래된 대기 시각, 전달 대기 취소 수, 예약 합(`:101-119`).
- **청구서 가져오기·대조**(`billing-reconciliation.ts`): 청구서(`billing_invoices`+`lines`, 멱등: 같은 외부 ID 인데 내용이 다르면 409), 줄 상태 `matched / difference / ambiguous / unmatched / non_inference / unsupported_currency`. 애매하면 새 차변을 만들지 않는다(`:65-70`).
- **정정** `adjust`: 이벤트 하나의 *유효 단가*를 `cost_adjustments`(append-only: 이전값·정정값·이전 상태·이전 provenance·이유·행위자)로 정정, 원본 값은 `reported_cost_cents` 에 보존, `expectedCents` 로 낙관적 동시성, 청구서 줄 근거는 한 줄당 한 번만 사용(`:112-170`). 정정 후 예산 재평가·집행 전달.
- **제공자 비용 보고서 가져오기:** `importProviderCostsSchema`(openai/anthropic, 최대 31일, 완료된 UTC 일만, 범위 ID 최대 25개; `accounting.ts:254-267`) → `provider_billing_snapshots`(일·계정·범위별 금액 + 리비전; `schema/accounting.ts:7-20`). 구현 본문은 읽지 않음 **[모름]**.

**Orbit 판정:** 독립 재계산 검사 + 지문 조건 수리는 **adopt**(Orbit 의 "영수증은 증거" 원칙과 일치). 청구서 대조·제공자 비용 가져오기는 **skip(MVP)**/후순위(폐쇄망, API 키 비주력). 정정 append-only 는 **adopt**(필요해질 때).

---

### F13. 보고·UI 정보 구조

- 비용 요약: 이벤트 수, 미가격 수, 추정 수, 알 수 없는 billing 수, **정산 대기 런 수**, `pricingComplete = unpriced==0 && pending==0`, 지출·한도·사용률(`costs.ts:175-226`). 기본 범위 = 현재 UTC 월(예산 창과 일치; `cost-date-range.ts:9-12`), 전체 기간은 명시 요청(`allTime`).
- 분해: 에이전트·프로젝트·공급자·청구자·에이전트×모델·사용자(`byUser`: 탈퇴자 지출 보존, 귀속 없는 지출은 "Unattributed"로 합계 유지; `:371-440`)·이슈 트리(재귀 CTE로 하위 이슈 합산 + 런 시간; `:228-369`)·최근 5시간/24시간/7일 롤링 공급자 지출(`windowSpend`, `:561-608`).
- 예산 개요 `overview`(`budgets.ts:754-771`): 정책별 요약(관측·남은 금액·사용률·상태 ok/warning/hard_stop·정지 여부·사유·윈도), 열린 인시던트, 정지된 에이전트/프로젝트 수, 대기 승인 수. UI 인시던트 카드 문구는 "정산이 미완이면 '아는 지출 X, 대기/미가격 사용량을 확인하라'"로 **합계가 한도 미만인데도 hard 인 이유**를 설명(`BudgetIncidentCard.tsx` 의 `amountObserved < amountLimit` 분기).
- 데이터 품질 화면(`cost-data-quality.ts`): 25건 페이지, 사유 `unknown_billing/missing_model/missing_price`·`retryable/waiting_for_receipt/receipt_unavailable`, 재시도 버튼은 멱등 정산 서비스만 호출(에이전트를 실행하지 않음; `doc/SPEC-implementation.md:1604-1617`). 에러 원문·자격·프롬프트는 노출 금지.

**Orbit 판정: adapt** — "합계가 한도 미만인데 막힌 이유(정산 대기·가격 모름)"를 UI/카드에 *명시*하는 것이 핵심 UX. 웹(ORB-14)·월간 보고서(SM)에 재사용.

---

### F14. 권한 경계

- 에이전트는 **자기 비용만** 보고(`routes/costs.ts:195-199`), 재무 이벤트(`finance-events`)·예산 정책·한도 수정·인시던트 해결·정산 수리·청구서 가져오기는 **Board 전용**(`:209-212`, `:354-377`, `:388-428`, `:434-441`). 에이전트가 자신의 예산을 못 올림(테스트: 대상 에이전트 본인/동료 에이전트의 예산 수정은 정책 불변으로 거절; `__tests__/costs-service.test.ts:331-367`). 공개 에이전트 갱신 스키마가 지출 합계를 거부(`doc/AGENT-LIFECYCLE.md:24-29`).
- 한도창 조회(`quota-windows`)는 Board 전용이며 연결된 계정 자격으로만, 호스트 로그인을 몰래 대체하지 않는다(`quota-windows.ts:16-17` 주석, `routes/costs.ts:331-345`).
- 자격 복구 저널은 평문 토큰을 남기지 않고 로컬 암호화 공급자로 봉인(`quota-credential-recovery.ts:128-130`).

**Orbit 판정: adopt** — "에이전트가 자기 한도·정산·정정에 손대지 못함" 불변식은 Orbit 의 "NEVER 접수만으로 승인 아님·비대화형 CLI 가 신원 확인됨으로 접수 금지"와 같은 계열. 예산 변경 카드는 터미널/웹 세션의 사람만 답하게.

---

## 4. 데이터 모델 요약

| 엔티티 | 핵심 필드 | 역할 |
|---|---|---|
| `cost_events` | company, agent?, usage_kind, issue/project/goal/run, subscription_id, billing_code, idempotency_key, receipt_hash, provider_request_id, reported_cost_cents, **cost_cents**(유효값), pricing_provenance, provider/biller/billing_type/cost_status/model, tokens×3, occurred_at | append-only 원장(정정은 `cost_adjustments`) |
| `finance_events` | event_kind(inference_charge/platform_fee/credit_purchase/…), direction debit\|credit, biller, amount_cents, currency, estimated, external_invoice_id, cost_event_id | 토큰 외 비용(수수료·크레딧·프로비저닝). 돈 예산엔 **미포함**(문서 `plans/…:515`) |
| `budget_policies` | §F4 | 한도 정의 + 집행 버전 |
| `budget_incidents` | policy, window, threshold(soft/hard), amount_limit/observed, status, approval_id | 임계 돌파 기록(중복 억제) |
| `budget_reservations` | run \| decision \| fast_response, amount, state(held/settled/released) | 출발 전 예약 |
| `run_usage_receipts` | run, source_id, sequence, receipt_hash, receipt_json, complete | 체크포인트 저널(불변) |
| `heartbeat_runs`(회계 칼럼) | cost_accounting_pending, cost_accounted_at, accounting_*, usage_json(ledgerScope, accountingReceiptReady/CaptureFailed/ProviderWorkStarted…) | 런 단위 정산 상태기계 |
| `agent_runtime_state`, `accounting_runtime_baselines` | 누계 토큰·비용, 기준선 | 에이전트 누계 투영 + 마이그레이션 기준선 |
| `companies/agents/projects` | budget_monthly_cents, spent_monthly_cents, spend_month_utc, pause_reason, paused_at | 호환 투영 + 정지 상태 |
| `ai_subscriptions` / `_prices` / `_connections` | provider, account_key, identity_verified, plan, owner_user_ids, price revision | 구독 계정·요금 추정 |
| `billing_invoices` / `_lines` / `cost_adjustments` / `provider_billing_snapshots` | | 청구서 대조·정정·공급자 비용 가져오기 |
| `approvals(type=budget_override_required)` | payload(범위·지표·관측·한도·윈도·guidance) | 사람에게 가는 hard 알림 |

**런 정산 상태기계 [관찰/추론 종합]**

```
(시작 전)     reserveRunBudget  → pending=true, receiptReady=false, reservation=held
(실행 중)     체크포인트 capture → receiptReady 는 complete && !captureFailed && basis!=cumulative 일 때만 true
(종료 후)     accountRunCost:
                captureFailed            → 보류(빚 유지)  ──┐
                네이티브 마무리 진행 중       → 보류             │  reconcile 틱이 재시도
                receiptReady==false      → 보류(빚 유지)  ──┘  (정산 시도 횟수·오류 기록)
                providerWorkStarted==false → 예약 released, 비용 이벤트 없음
                그 외                      → 예약 settled + cost_events + 누계 갱신 + accounted_at
```

---

## 5. 정리: 질문별 직접 답

| 질문 | 답 | 근거 |
|---|---|---|
| 비용을 어디서·어떻게 측정? | **어댑터가 CLI 출력에서 파싱해 보고 → 서버가 공급자 보고값 우선, 없으면 버전 붙은 단가표 *추정*, 그것도 안 되면 `unpriced`**. 서버가 임의 추정치를 낼 수 있는 것은 단가표에 있는 소수 모델뿐. 에이전트가 REST 로 직접 비용 보고도 가능하나 본인 것만·`heartbeat:` 네임스페이스 금지 | F1·F2, `routes/costs.ts:195`, `costs.ts:169` |
| 예산 단위? | company / agent / project × (월간 UTC \| 평생) × 지표는 billed_cents 하나. 하트비트 정책에 에이전트별 UTC 하루 런 수·비용 상한 별도 | F4·F10 |
| 한도 도달 시? | soft(80%): 인시던트+활동+알림, 일 안 멈춤. hard(100%): 범위 정지 + 진행 중 런/대기 wakeup 취소 + 승인 행 + 신규 입장 거절(사유 포함 오류). 해제는 Board 가 "올리고 재개"/"계속 멈춤", 또는 새 윈도·정책 변경 시 자동 | F5·F6·F8 |
| 데이터 모델? | §4 | |
| 구독 CLI(비용 0)? | `subscription_included` → 0원 확정·토큰만 기록·돈 예산 제외·별도 분류 보고. 통제는 하루 런 수 상한·`--max-turns`·타임아웃·provider_quota 백오프, 공급자 한도창은 *표시 전용* | F3 |

---

## 6. 함정·한계·문서↔코드 괴리 (Orbit 이 피하거나 의식할 것)

1. **하드스톱은 사후적이다 [관찰].** 비용 이벤트는 런 종료 정산 때 생기고(`accountRunCost`), 그때 `evaluateCostEvent` 가 hard 를 판정한다. 런 도중 지출을 실시간으로 끊는 메커니즘은 없고 예약(기본 0)과 타임아웃·`--max-turns` 에 기댄다. 코드 주석이 직접 인정("추정은 입장을 제한할 뿐 공급자 청구를 상한하지 못한다", `budget-reservations.ts:9`). 큰 한 런이 한도를 크게 넘길 수 있음.
2. **예산 0 = 무제한 / 예산 없음 = 무제한 [관찰].** `amount<=0` 이면 `ok`(`budgets.ts:81`), 저장된 0 은 정책을 끈다(`:648-650`). 정책이 없으면 입장 게이트가 아무것도 안 막는다. Orbit 의 fail-closed 원칙과 *반대 방향의 기본값*이므로 그대로 가져오면 안 된다.
3. **구독 판정이 환경변수 휴리스틱 [관찰/추론].** F3 약점 참고. 잘못 분류하면 0원 확정으로 예산이 우회된다. 반대로 `unknown` billing(Pi, 키 없는 OpenCode)은 `unpriced`→기본 `block` 으로 *해당 범위 전체* 신규 작업이 막힌다 → 운영자가 데이터 품질 화면에서 풀어야 함.
4. **정산 빚이 입장을 막는다 [관찰].** 장점(fail-closed)이자 단점: 영수증이 영영 안 오면(프로세스 강제 종료 등) 해당 범위가 막힌 채로 남는다. Paperclip 은 15분 뒤 라벨만 바꾸고(`RECEIPT_WAIT_MS`) *0원으로 확정하는 권한은 절대 주지 않으며*, 사람이 재시도하거나 정산 수리를 해야 한다. 정산 시도 횟수·마지막 오류를 남기는 이유.
5. **이중 체계: 정책형 예산 + 하트비트 일일 상한 + 회사/에이전트 월 칼럼 [관찰].** 같은 개념이 세 곳(정책 테이블, 하트비트 JSON, 호환 칼럼)에 있고, 투영값이 어긋나면 `accounting-integrity` 로 고쳐야 한다(`costs.ts:42-44` 주석: 투영은 보조, 판정은 원장). Orbit 은 처음부터 정책 테이블 하나 + 원장 합계만.
6. **문서와 코드가 어긋난다 [관찰].**
   - 예산 위임: `doc/SPEC.md:73-75` 는 "TBD", `doc/SPEC-implementation.md:689-690` 권한표는 "하위 예산 설정: 에이전트 yes(매니저 하위 트리만)" 라 적혀 있지만, 라우트는 Board 전용이고 에이전트의 예산 수정은 테스트로 거절 확인(`routes/costs.ts:388-428`, `costs-service.test.ts:331-367`).
   - 설계 문서(`plans/2026-03-14-…`)의 `acknowledged` 인시던트 상태, `activity_id`, `topDrivers`, "resume once", 정책 보관(archive) 라우트는 구현에 없다(`constants.ts:887-894`, `budget_incidents.ts`).
   - SPEC §13.2 "에이전트 status 를 `paused`" 라 적었지만 실제는 생명주기 hold 의 합성 결과(`status` 는 호환 필드; `modules/agent-lifecycle/adapters/postgres.ts:73`).
   - SPEC §13.3 예시 `costCents: 89`(정수 센트)지만 구현은 7자리 소수 문자열(`exactCentsSchema`).
7. **입장 확인이 "읽기"가 아니다 [관찰].** `getInvocationBlock` 은 항상 `mutate` 로 감싸 회사 락을 잡고(`budgets.ts:1027-1028`) `reconcileScope` 가 인시던트 생성·정지·재개를 *부작용으로* 수행한다. 모든 진입점이 회사 직렬화에 걸리고 읽기 호출이 상태를 바꾼다는 점은 테스트·추론을 어렵게 한다. Orbit 은 `judge`(순수 판정)와 `apply`(부작용)를 분리하는 쪽이 낫다.
8. **돈 정밀도 사고의 흔적 [관찰].** 옛 number 해시와의 호환 코드, 소수 7자리 bigint 연산, 합계가 int32 를 넘는 집계 테스트(`costs-service.test.ts:484-565`) — float/int32 로 시작하면 나중에 마이그레이션이 비싸다. Orbit 은 처음부터 정수 단위로.
9. **토큰 텔레메트리 오염 [관찰].** 세션 누적 토큰을 런마다 합산해 비현실적 수치(수십억)가 쌓인 사례(`TOKEN-OPTIMIZATION-PLAN.md:40-66`). 각 CLI 가 per-run 인지 cumulative 인지 파서 테스트로 고정해야 한다.
10. **단가표 하드코딩·수명 [관찰].** 공급자 단가가 소스에 날짜와 함께 박혀 있고(`anthropic-pricing.ts:4`, `codex-pricing.ts:4-13`) "한 모델만"처럼 매우 보수적. 단가 변경은 코드 배포를 요구. Orbit 은 사용자 파일/설정으로 두고 provenance 에 버전을 남기는 쪽.
11. **취소의 외부 효과 경합 [관찰].** 집행 버전·`createdBefore`·펜스·조건부 UPDATE 로 풀었지만 복잡하다(`budgets.ts:959-997`). Orbit 에서 "한도를 올렸더니 늦게 도착한 취소가 새 작업을 죽인다" 류 레이스는 *같은 문제*가 생긴다 — 설계 때부터 버전 펜스를 넣을 것.
12. **한도창 조회의 취약성·정책 위험 [관찰].** 비공식 엔드포인트·TTY 스크랩·토큰 직접 읽기. 폐쇄망/텔레메트리 없음/비밀 비전달 원칙과 충돌.
13. **"budget" 이라는 단어가 두 의미로 쓰임 [관찰].** 돈 예산과 "재시도 예산"(자동 재시도 2회·공급자 시도 3회 등; `doc/execution-semantics.md:546`, `:568`, `:1106`)이 같은 말이다. Orbit 은 이름을 분리(예산 vs 시도 횟수 상한).
14. **해결 흐름의 UX 함정 [관찰].** 일반 승인함에서 예산 승인에 "Approve"를 눌러도 아무 일도 안 일어나게 막고 `/costs` 로 보낸다. 사람이 "승인하면 풀리겠지"라고 오해할 수 있는 영역을 UI 가 막는 설계(접수≠적용과 같은 발상).

---

## 7. Orbit 반영 설계안 (제안)

> 이 절은 **추론/제안**이다. Paperclip 코드는 근거, 형태는 Orbit 제약에 맞춘 것.

### 7.1 큰 그림

```
src/budget/ (신규, 계약 코어와 같은 순수 함수 + 얇은 러너 계층)
  units.ts       정수 micro-USD / runs / wall_ms / tokens 단위, 한 번만 반올림
  judge.ts       judgeBudget(policy, observed) → OK | WARN | HOLD(reason)   ← 기본값 HOLD
  ledger.ts      usage_events append-only + 멱등 키 + 지문
  admit.ts       admit(scopes) = 모든 진입점이 통과하는 단일 게이트
  settle.ts      런 종료 후 정산 + 빚(pending) 상태기계
  enforce.ts     집행 버전 + 취소 전달(재시도) + 펜스
  card.ts        예산 해결 카드(raise/hold) 접수→적용 (ORB-6 재사용)
```

### 7.2 SQLite 스키마 스케치 (node:sqlite, 의존성 0)

```sql
-- 원장(append-only). cost 단위 = micro-USD 정수. 구독 포함분은 0.
CREATE TABLE usage_events (
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL, repo_identity TEXT, agent_id TEXT, run_id TEXT,
  card_id TEXT, receipt_id TEXT,              -- Orbit 영수증/결정 카드와 연결
  base_commit TEXT, head_commit TEXT,         -- git 객체 중심 귀속(변경 단위 비용)
  usage_kind TEXT NOT NULL DEFAULT 'agent',   -- agent | brain_min(자체 두뇌) | review | check
  brain TEXT NOT NULL,                        -- claude-code | codex | hermes | orbit-min
  provider TEXT, biller TEXT, model TEXT,
  billing_type TEXT NOT NULL DEFAULT 'unknown',   -- metered_api|subscription_included|subscription_overage|credits|fixed|unknown
  cost_status  TEXT NOT NULL DEFAULT 'reported',  -- reported|estimated|unpriced
  input_tokens INTEGER NOT NULL DEFAULT 0, cached_input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
  wall_ms INTEGER NOT NULL DEFAULT 0,
  cost_micro_usd INTEGER NOT NULL CHECK (cost_micro_usd >= 0),
  reported_cost_micro_usd INTEGER,
  pricing_provenance TEXT,                    -- JSON {source, version, evidence, rates}
  idempotency_key TEXT NOT NULL, receipt_hash TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  UNIQUE (workspace, idempotency_key)
);
-- 정책
CREATE TABLE budget_policies (
  id TEXT PRIMARY KEY, workspace TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK (scope_type IN ('workspace','customer','project','agent')),
  scope_id TEXT NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('billed_micro_usd','runs','wall_ms','tokens')),
  window_kind TEXT NOT NULL CHECK (window_kind IN ('day_local','month_local','lifetime')),
  window_tz TEXT, amount INTEGER NOT NULL,
  warn_percent INTEGER NOT NULL DEFAULT 80, hard_stop INTEGER NOT NULL DEFAULT 1,
  unpriced_policy TEXT NOT NULL DEFAULT 'block', reservation INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  enforcement_version INTEGER NOT NULL DEFAULT 0, enforcement_delivered INTEGER NOT NULL DEFAULT 0,
  UNIQUE (scope_type, scope_id, metric, window_kind)
);
-- 인시던트(중복 억제)
CREATE TABLE budget_incidents (
  id TEXT PRIMARY KEY, policy_id TEXT NOT NULL REFERENCES budget_policies(id),
  window_start TEXT NOT NULL, window_end TEXT NOT NULL,
  threshold TEXT NOT NULL CHECK (threshold IN ('soft','hard')),
  amount_limit INTEGER NOT NULL, amount_observed INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  card_id TEXT, resolved_at TEXT
);
CREATE UNIQUE INDEX budget_incident_open ON budget_incidents(policy_id, window_start, threshold) WHERE status='open';
-- 예약
CREATE TABLE budget_reservations (
  id TEXT PRIMARY KEY, run_id TEXT NOT NULL UNIQUE, agent_id TEXT, project_id TEXT,
  amount INTEGER NOT NULL CHECK (amount >= 0), state TEXT NOT NULL CHECK (state IN ('held','settled','released'))
);
-- 런 정산 상태(빚)
-- runs 테이블에: accounting_pending, accounted_at, receipt_ready, capture_failed, provider_started, attempt_count, last_error
```

- 쓰기 경로 = `BEGIN IMMEDIATE` 한 트랜잭션(정산·정책 변경·예약·인시던트 생성). 조회는 읽기 전용 스냅샷.
- 부분 UNIQUE 인덱스는 SQLite 지원. 누적 합계는 원장에서 `SUM(...) WHERE ...` 로 계산(투영 칼럼을 두지 않으면 Paperclip 식 투영 드리프트 문제 자체가 사라짐; 필요해지면 그때 투영 + 검사기).

### 7.3 판정 함수 (Orbit 식 fail-closed)

```
judgeBudget(policy, observed): OK | WARN | HOLD(reason)
  if !policy.active or policy.amount == 0  → (정책 없음/0)  ※ Paperclip 은 무제한. Orbit 은 'workspace 기본 정책 없음'을 경고로 표시하고
                                              'unmetered' 상태를 명시(조용한 OK 금지)
  if observed.pendingRuns > 0 (복구 중 제외)         → HOLD('accounting_pending')
  if policy.unpriced=='block' && observed.unpricedEvents > 0 → HOLD('unpriced_usage')
  if observed.total >= amount && hard_stop            → HOLD('over_limit')
  if observed.total >= ceil(amount*warn/100)          → WARN
  else OK
```
- Paperclip `observedBlocks` 와 1:1 대응(`budgets.ts:224-227`). `unknown`/가격 모름이 PASS 로 가는 길은 없다.
- `admit(scopes)`: workspace → customer → project → agent 순서로 첫 HOLD 를 사유와 함께 반환. 담당 에이전트 대장·위임·정기 점검·자동 리뷰·두뇌 칸 **모든 호출**이 이 하나를 통과.

### 7.4 구독 CLI 와 두뇌 칸

- Orbit 은 CLI 에 키를 넘기지 않으므로 `claude-code`/`codex` 두뇌의 기본 `billing_type = subscription_included`(0 µUSD). 두뇌 규격에 `reportUsage()` 훅(토큰·모델·가능하면 CLI 가 낸 비용·`complete`)을 넣고 `provider/billing_type` 가 모호하면 `unknown`→`unpriced`→기본 HOLD.
- 구독에서 의미 있는 지표: **`runs`/일, `wall_ms`/월(공수), `tokens`(참고)**. 돈 한도는 *API 키로 도는 두뇌(Orbit 자체 최소 두뇌, Hermes+API LLM)* 에만 적용.
- `provider_quota` 백오프: CLI 오류문에서 `usage limit / 5-hour / weekly limit / resets at HH:MM (TZ)` 를 파싱해 `retry_not_before` 를 잡고 그 시각까지 해당 두뇌를 `HOLD('provider_quota')`(사람 개입 불필요 상태로 분류 — Paperclip 이 system 소유 복구 액션으로 둔 것과 동일). 파싱 실패 시 기본 대기(1시간) — 사용자 설정.
- 공급자 한도창 조회: 기본 **끔**. 켜더라도 Orbit 이 토큰을 읽지 않고 CLI 가 제공하는 로컬 RPC(Codex `app-server` 식)나 CLI 명령 출력만 사용, **표시·알림 전용**(게이트 아님), 실패는 일반 문구로.

### 7.5 결정 카드 연결 (접수≠적용)

- hard 인시던트 → 결정 카드 `budget_hold`(범위·지표·창·관측·한도·보이는 빈틈: 정산 대기 N건, 가격 모름 M건). 선택지: `raise(amount)` / `hold`. (원하면 `grant_once(런 N회)` — Paperclip 이 미구현으로 남긴 "resume once".)
- **접수:** 사람이 터미널/웹 세션에서 답(비대화형 CLI 로 접수 불가). **적용:** 서버가 그 시점 *재검증* — 새 한도 > 관측 지출, 정산 대기 0, 미가격 해소 또는 `allow` 명시, 정책 `revision` 이 카드 발급 시와 같음(`expectedRevision`) — 하나라도 어긋나면 만료/거절(ORB-6 의 "tree·정책 바뀌면 옛 답 만료"와 동형).
- 카드에 *수동 정지 vs 예산 정지* 구분을 보여주고, 예산 재개는 `pause_reason='budget'` 만 풀게(수동 정지 보존).

### 7.6 하트비트/스케줄 연결

- 재조정 틱(ORB 하트비트): ① 정산 대기 런 재시도(배치 상한 100, 독성 항목 뒤로 미룸, 한 번에 하나 실행) ② 정책 재조정(윈도 경계 자동 해제) ③ 집행 전달 재시도 — Paperclip `createCostAccountingReconciler` 구조 그대로. 틱 간격은 기본 30초, 최소 10초.
- 알림(brief 항목 "예산소진"): soft 인시던트 생성 시 1회 알림(중복 억제는 인시던트 유니크가 담당), hard 는 결정 카드 + 알림.

### 7.7 보고서(SM 월간)와의 연결

- `usage_events` 를 (고객사=customer scope, 프로젝트=repo, 에이전트, 달) 로 집계 → SM 월간 보고서의 "공수(wall_ms)·토큰·(API 두뇌의) 비용". `pricingComplete = unpriced==0 && pending==0` 을 보고서 머리에 표기(불완전하면 "집계 미완" 배지) — Paperclip `summary` 와 같은 정직한 표기.

---

## 8. 채택 판정 표

| # | 기능 | 판정 | 한 줄 이유 |
|---|---|---|---|
| F1 | 사용량 영수증 파이프라인(멱등 키·지문·시퀀스·소스 펜싱·화이트리스트 투영·세션누적 차분) | adapt | 파일 spool 생략, SQLite 내구 사용 |
| F2 | 청구 유형 + cost_status(`reported/estimated/unpriced`) + provenance | adopt | 모르는 비용은 0 이 아님 = fail-closed |
| F2b | 버전 붙은 단가표 추정 | adapt | 외부 URL 없이 동봉/사용자 설정, "not an invoice" 증거 유지 |
| F3 | 구독 포함분 0원 확정 + 별도 분류 보고 | adopt | Orbit 주력 두뇌가 구독 CLI |
| F3b | 환경변수 휴리스틱 billingType 판정 | adapt | Orbit 은 키를 안 넘기므로 더 확정적 + 모호하면 unknown |
| F3c | 공급자 한도창 조회(OAuth 토큰/TTY 스크랩) | skip(토큰 읽기) / adapt(CLI 자체 RPC, 표시 전용) | 폐쇄망·비밀 비전달 |
| F3d | `provider_quota` 오류문 → 리셋 시각 파싱 → 재시도 보류 | adopt | 구독의 실제 한도 신호 |
| F4 | 정책 모델(scope/metric/window/warn/hard/unpriced/reservation/활성) | adapt | 지표 4종·시간대 창·고객사 범위 추가 |
| F5 | soft/hard 인시던트 + 중복 억제(open 유니크, dismissed+같은 한도 억제) | adopt | 카드 스팸 방지 |
| F5b | 미정산 런·미가격 이벤트가 있으면 차단하는 판정 | adopt | `unknown→HOLD` 와 동일 철학 |
| F6 | 독립 hold 집합(수동/예산/…) + 집행 버전·전달 버전 + 취소 펜스 | adopt | 중단/권한(ORB-12) 직결 |
| F7 | 단일 입장 게이트 + 예약(held/settled/released) | adapt | 예약 단위를 runs/wall_ms 로 |
| F8 | 해결 액션(raise+재검증 3조건 / keep paused) + 월 경계 자동 해제 | adopt | 접수≠적용과 정확히 일치 |
| F9 | 회사 락 직렬화·락 순서·읽기 스냅샷 | adapt | `BEGIN IMMEDIATE`+WAL 로 단순화 |
| F9b | 재조정 루프(한 번에 하나, 배치 100, 독성 항목 뒤로) | adopt | 하트비트와 결합 |
| F10 | 에이전트 일일 런 수/비용 상한 | adapt | 별도 JSON 이 아니라 같은 정책 테이블(metric=runs) |
| F11 | 자체 LLM 호출도 같은 원장·예산(usageKind) | adopt | 자체 최소 두뇌에 필수 |
| F12 | 독립 재계산 검사 + 지문 조건 수리 + append-only 정정 | adopt(검사·정정) / skip(청구서·제공자 비용 가져오기, MVP) | 증거 원칙 일치 / 폐쇄망 |
| F13 | "합계 < 한도인데 막힌 이유"(정산 대기·가격 모름) 명시 UI | adopt | 사람에게 빈틈을 보여주는 제품 철학 |
| F14 | 에이전트는 자기 한도·정산·정정 불가, 변경은 사람만 | adopt | 접수≠적용 계열 |
| — | 예산 0 / 정책 없음 = 무제한 기본값 | skip | fail-open. Orbit 은 'unmetered' 를 명시 상태로 |
| — | 구독 가격 추정(`ai_subscriptions` 카탈로그 정가) | skip(MVP) | 외부 가격 카탈로그·웹 정가 의존 |
| — | 승인 테이블 + 전용 해결 화면 이중 구조 | adapt | 결정 카드 하나로 통합 |

---

## 9. 열린 질문 (Orbit 결정 필요)

1. **금액 단위:** micro-USD(1e-6) 정수로 충분한가, 나노(1e-9)+BigInt 까지 가야 하는가? node:sqlite 는 기본 number(53비트)라 나노는 BigInt 읽기 모드가 필요.
2. **정책 없음 기본값:** Orbit 은 "예산 미설정" 을 어떻게 보일 것인가 — 조용한 OK 금지, `unmetered` 배지 + 첫 설정 유도? 아니면 설치 시 보수적 기본값(예: 에이전트당 일 N 런)?
3. **구독 판정 신호:** 키를 안 넘기는 것만으로 충분한가, CLI 가 설정 파일로 키를 쓰는 경우를 어떻게 탐지/차단할까(예: 자식 `HOME`/설정 디렉터리 격리 — ORB-12 와 연결)?
4. **창 시간대:** 고객사별 시간대의 월(SM 월간 보고서 정렬) vs 사용자 로컬 vs UTC. 한 작업이 여러 고객사에 걸리면?
5. **토큰 지표를 하드로 둘지:** Paperclip 은 의도적으로 보류(공급자별 정규화 문제). Orbit 의 구독 두뇌에선 사실상 유일한 사용량 신호인데 CLI 별 정확도가 다름 — 기본은 advisory?
6. **예약 단위와 동시 런:** 같은 프로젝트에 위임이 동시에 N개 뜰 때 `runs`/`wall_ms` 예약을 어떻게 나눌지, 에이전트당 `maxConcurrentRuns` 와의 관계.
7. **provider_quota 대기를 "사람 개입 없음"으로 분류할지:** Paperclip 은 system 소유 복구로 두었다. Orbit 은 알림 정책(조용히 기다림 vs 1회 알림)을 정해야 한다.
8. **Hermes/기타 두뇌 영수증 규격:** `reportUsage()` 최소 필드, `complete` 의미, per-run vs cumulative 선언을 두뇌 규격에 포함할지(포함 권장).
9. **취소 전달 수단:** 자식 프로세스 트리 종료 후 worktree 후보 고정 유지/폐기 정책(ORB-12)과 `enforcement_delivered` 의 결합.

---

## 10. 증거 색인 (주요)

| 주제 | 파일:줄 |
|---|---|
| 정책 스키마 | `packages/db/src/schema/budget_policies.ts:6-49` |
| 인시던트 스키마·유니크 | `packages/db/src/schema/budget_incidents.ts:8-42` |
| 원장 스키마 | `packages/db/src/schema/cost_events.ts:10-60` |
| 예약·영수증 저널·정정·청구서 | `packages/db/src/schema/accounting.ts:7-126` |
| 구독 계정·가격 | `packages/db/src/schema/ai_subscriptions.ts:1-65` |
| 윈도 계산·상태 | `server/src/services/budgets.ts:58-85` |
| 지출 집계 | `server/src/services/budgets.ts:178-218` |
| 차단 판정 | `server/src/services/budgets.ts:224-231` |
| 인시던트 생성·중복 억제 | `server/src/services/budgets.ts:408-476` |
| 범위 재조정(자가치유) | `server/src/services/budgets.ts:559-604` |
| 정책 upsert | `server/src/services/budgets.ts:619-752` |
| 비용 이벤트 평가 | `server/src/services/budgets.ts:773-835` |
| 입장 확인 | `server/src/services/budgets.ts:837-854` |
| 해결 | `server/src/services/budgets.ts:856-952` |
| 집행 펜스·전달 | `server/src/services/budgets.ts:959-997` |
| 서비스 래퍼·전체 재조정 | `server/src/services/budgets.ts:999-1031` |
| 예약 | `server/src/services/budget-reservations.ts:8-67` |
| 회계 트랜잭션·읽기 스냅샷 | `server/src/services/accounting-transaction.ts:10-35` |
| 런 정산·재조정 | `server/src/services/run-cost-accounting.ts:19-199` |
| 영수증 저널·레코더 | `server/src/services/usage-receipts.ts:19-319` |
| 원장 삽입·월 투영 | `server/src/services/costs.ts:42-163` |
| 보고서 집계 | `server/src/services/costs.ts:175-711` |
| 단가표 | `server/src/services/anthropic-pricing.ts:4-31`, `codex-pricing.ts:4-98` |
| 무결성·수리·health | `server/src/services/accounting-integrity.ts:12-121` |
| 청구서 대조·정정 | `server/src/services/billing-reconciliation.ts:25-179` |
| 데이터 품질 | `server/src/services/cost-data-quality.ts:7-57` |
| 한도창 | `server/src/services/quota-windows.ts:18-205`, `packages/adapters/claude-local/src/server/quota.ts:275-340,544-600`, `packages/adapters/codex-local/src/server/quota.ts:640-700` |
| provider_quota 복구 | `server/src/services/recovery/service.ts:536-694`, `:2503-2560` |
| 하트비트 입장·일일 상한 | `server/src/services/heartbeat/queue.ts:395-565`, `:989-1015`, `:2533-2547` |
| 예산 취소 집행 | `server/src/services/heartbeat/run-control.ts:799-850`, `:1295-1306` |
| 에이전트 hold(수동/예산/회사) | `server/src/modules/agent-lifecycle/adapters/postgres.ts:38-66`, `doc/AGENT-LIFECYCLE.md:157-165` |
| 라우트·권한 | `server/src/routes/costs.ts:99-141,191-221,331-428` |
| 스케줄 | `server/src/index.ts:1479,1792,1859-1862`, `server/src/config.ts:364` |
| 어댑터 계약 | `packages/adapter-utils/src/types.ts:33-151,421-445`, `usage-checkpoint.ts:5-125`, `api-billing-type.ts:1-17`, `billing.ts:1-41` |
| Claude/Codex billingType | `claude-local/src/server/execute.ts:162-173,499`, `codex-local/src/server/execute.ts:193-202,998` |
| 돈 연산 | `packages/shared/src/money.ts:1-50`, `accounting.ts:1-60` |
| 상수 | `packages/shared/src/constants.ts:673-674,826-837,875-894` |
| 설계 의도(예산) | `doc/plans/2026-03-14-budget-policies-and-enforcement.md` 전체, `doc/SPEC.md:356-389`, `doc/SPEC-implementation.md:1543-1620` |
| 토큰 텔레메트리 문제 | `doc/plans/2026-03-13-TOKEN-OPTIMIZATION-PLAN.md:40-66,152-176` |
| UI 승인 차단 | `ui/src/components/ApprovalCard.tsx:50-53`, `ui/src/pages/ApprovalDetail.tsx:265,285-289`, `ui/src/components/BudgetIncidentCard.tsx` |
| 테스트(행동 고정) | `server/src/__tests__/budgets-service.test.ts:116-235`, `costs-service.test.ts:296-440` |
