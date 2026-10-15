# Paperclip 하트비트·에이전트 수명주기·작업 실행/재시도·watchdog·wakeup 역분석 (lane `pc-heartbeat`)

작성: 2026-10-13. 대상: 오픈소스 Paperclip (읽기만 함, 설치·빌드·실행 없음). 근거 경로는 모두 Paperclip repo 루트 기준 상대경로이고, 서버 코드는 `server/src/`.
표기: **[관찰]** 코드·문서에서 직접 확인 / **[추론]** 관찰에서 이끌어낸 해석 / **[모름]** 읽지 못했거나 확인 불가.

---

## 0. 한 줄 요약 (쉬운 말)

Paperclip 의 "하트비트"는 에이전트가 계속 켜져 있는 것이 아니라, **"깨우기 신호가 오면 짧게 한 번 일하고 끝나는 출근 도장"** 이다. 그 도장 한 번이 DB 한 줄(`heartbeat_runs`)이고, 누가 왜 깨웠는지도 전부 `agent_wakeup_requests` 라는 영수증 줄로 남는다. 깨우는 쪽(타이머·이벤트)은 많고 쉽게 겹치기 때문에, 코드 대부분(수만 줄)은 **"중복으로 깨우지 않기 / 죽은 줄 치우기 / 너무 자주 깨우지 않기 / 한계에 닿으면 사람에게 넘기기"** 에 쓰인다. Orbit 에 가장 값진 것은 기능 자체가 아니라 이 **"안전장치 패턴"** 이고, Postgres 행 락·회사/보드 UI·Rust runner 같은 덩치는 가져올 이유가 없다.

---

## 1. 전체 구조와 규모

- pnpm 모노레포, Postgres(embedded 가능) + Drizzle. 별도 큐 인프라 없이 **서버 프로세스 안의 스케줄러**가 DB 를 보고 일을 시킨다 (`doc/SPEC-implementation.md:116-124`). [관찰]
- 핵심 파일과 크기 [관찰]:
  - `server/src/services/heartbeat.ts` (4055줄) — 조립부
  - `server/src/services/heartbeat/queue.ts` (4662줄: wake 접수·큐·클레임), `scheduling.ts` (1248: 타이머·monitor), `recovery.ts` (2494: 고아 run 회수), `retries.ts` (1853), `run-state.ts` (1923: 세션 상태), `run-lifecycle.ts`, `run-completion.ts`
  - `server/src/services/recovery/service.ts` (6307: stranded 조정·락 청소), `task-watchdogs.ts` (1815), `routines.ts` (3390), `budgets.ts`
  - `server/src/modules/agent-lifecycle/` (수명주기 상태기계), `server/src/modules/active-run-watchdog/` (침묵 감시)
  - `packages/db/src/schema/*` (테이블)
- 공식 설명 문서: `doc/execution-semantics.md`(1756줄, "실행 모델"의 정본), `doc/AGENT-LIFECYCLE.md`, `doc/TASK-WATCHDOG.md`, `doc/architecture/durable-continuation-scheduler.md`, `doc/architecture/paperclip-runner.md`, `docs/guides/agent-developer/{heartbeat-protocol,how-agents-work}.md`, `docs/agents-runtime.md`.
- [추론] 규모(queue.ts 한 파일 4662줄)는 "분기마다 fail-closed + 영수증 남기기"가 레거시 호환과 함께 쌓인 결과다. Orbit 은 같은 패턴을 훨씬 작은 표면에서 시작해야 한다.

---

## 2. 하트비트의 정의: 런타임이 아니라 프로토콜

- `doc/SPEC.md:236`: 에이전트는 상시 실행하지 않는다. 짧은 "run"(`heartbeat_runs` 행)을 시작 → 작업 → 종료. [관찰]
- 어댑터 인터페이스는 `invoke / status / cancel` 셋 (`doc/SPEC.md:262-272`, `doc/SPEC-implementation.md:1375-1383`). 기본 어댑터: `process`(command/args/cwd/env/timeoutSec 900/graceSec 15), `http`(payloadTemplate, 2xx = 접수됨, 완료는 콜백으로 비동기) (`doc/SPEC-implementation.md:1396-1437`). [관찰]
- 깨움 source 4종: `timer | assignment | on_demand | automation` (`docs/agents-runtime.md` §2). 코드는 source + triggerDetail(`manual|ping|callback|system`). [관찰]
- 기본값은 **이벤트 기반**: 타이머 하트비트는 UI 기본 off (`ui/src/lib/new-agent-runtime-config.ts`: heartbeatEnabled false, intervalSec 300; import 기본 3600), `parseHeartbeatPolicy` 의 `enabled` 도 기본 false (`server/src/services/heartbeat/queue.ts:391-423`). [관찰]
- [관찰] `cooldownSec: 10` 이 기본 설정값에만 있고 서버 코드가 읽지 않는다 — 죽은 설정의 예.
- 문서 `doc/SPEC.md:297-303` 의 "Open Questions"(하트비트 빈도·실패 처리·stuck vs long task·자가 트리거)는 초안 상태로 남아 있고, 구현은 그 뒤에 답을 줬다. [관찰]

**Orbit 대응**: Orbit 의 `orbit check run`/`review run` 은 이미 "짧게 한 번 하고 끝나는 run" 이다 (`src/runner/check.ts`, `review.ts`). 새 방향의 "담당 에이전트"도 상주 프로세스가 아니라 **"깨워지면 한 run 하고 영수증 남김"** 으로 두는 것이 Orbit 의 영수증 철학과 곧바로 맞는다. 판정: **adopt (개념)**.

---

## 3. 무엇이 언제 깨우나

### 3.1 서버 틱 루프
- 설정: `HEARTBEAT_SCHEDULER_ENABLED`(기본 켜짐), `HEARTBEAT_SCHEDULER_INTERVAL_MS` 기본 30000, 최소 10000 (`server/src/config.ts:363-364`). [관찰]
- 틱 본체 `server/src/index.ts:1674-1853` (`startHeartbeatSchedulerInterval`). 한 틱의 순서 [관찰]:
  1. `tickTimers` (타이머 하트비트)
  2. `routines.tickScheduledTriggers` (`index.ts:1721`)
  3. 결정(decision) 만료 sweep
  4. `reapOrphanedRuns({ staleThresholdMs: 5분 })` (`index.ts:1802`)
  5. `promoteDueScheduledRetries` → `resumeQueuedRuns` (`index.ts:1803-1805`)
  6. `reconcileStrandedAssignedIssues` → `reconcileResolvedDependencyWakes`
  7. `reconcileTaskWatchdogs` (`index.ts:1829`) → `scanSilentActiveRuns` (`index.ts:1835`) → `sweepStaleIssueLocks` (`index.ts:1841`)
- 별도로 15초 간격의 단일비행(single-flight) sweep 큐: `EXECUTION_RECONCILIATION_INTERVAL_MS`(`execution-control-deadline.ts:3`), `setInterval(sweepExecutionControl, …)` (`index.ts:1185-1208`). [관찰]
- **시작 시 복구 패스** (`index.ts:1490-1618`): native 복구 → hot-restart adoption → `reapOrphanedRuns`(2회 재시도, `index.ts:1536`) → `promoteDueScheduledRetries`(`1554`) → `resumeQueuedRuns`(`1555`) → `reconcileStrandedAssignedIssues` → … → `reconcileTaskWatchdogs`(`1597`) → `scanSilentActiveRuns`(`1605`) → `sweepStaleIssueLocks`(`1610`). **타이머 틱이 돌기 전에 reap 부터** 한다 — 죽은 "running" 행에 새 wake 가 병합(coalesce)되는 것을 막으려는 순서다 (`index.ts:1482-1483` 주석). [관찰]
- [추론] "시작할 때 한 번 + 주기적으로 같은 복구 패스" 구조는 재시작 후 상태가 항상 수렴하게 하는 단순한 방법이다. Orbit 은 데몬 유무와 상관없이 `reconcile()` 하나를 만들고 "`orbit tick` 호출 / 데몬 시작 / 주기" 에서 같은 함수를 부르게 하면 된다.

### 3.2 타이머 틱 (`tickTimers`, `heartbeat/scheduling.ts:1155-1240`)
- 활성 회사의 에이전트 순회 → 호출 가능(invokable) 확인 → `parseHeartbeatPolicy` (`queue.ts:391-423`): `enabled`(기본 false), `intervalSec`, `wakeOnDemand`(기본 true), `maxConcurrentRuns`(1..50, 기본 20), `skipTimerWhenNoActionableWork`, `maxDailyRuns`, `maxDailyCostCents`. [관찰]
- 경과 ≥ intervalSec 이면 `claimDueTimerHeartbeat` (`queue.ts:606-635`): `UPDATE agents SET last_heartbeat_at = now WHERE id AND (last_heartbeat_at <= now - interval OR (null AND created_at <= …))` — **compare-and-swap** 이라 다중 프로세스가 같은 타이머를 중복으로 쏘지 못한다 (`scheduling.ts:1209`). 성공하면 `enqueueWakeup(source "timer", reason heartbeat_timer, actor system/heartbeat_scheduler)`. [관찰]
- 틱 끝에 `tickDueIssueMonitors` (한 번에 최대 50건, `scheduling.ts:1233`). [관찰]

### 3.3 타이머가 LLM 비용을 쓰기 전에 DB 로 거르는 사전검사
- `skipTimerWhenNoActionableWork`(UI 기본 true) → `hasActionableTimerWork` (`queue.ts:572-590`): 에이전트 담당 todo/in_progress 이슈가 없으면(사람 담당·hidden·대화 이슈 제외) **깨우지 않고** skipped 영수증 `heartbeat.timer.no_actionable_work` 를 기록하고 `last_heartbeat_at` 만 갱신 (`queue.ts:2578-2595`). [관찰]
- [추론] "무엇이 비싼가(모델 호출)를 알고, 그 앞에 값싼 DB 질문 하나를 둔다"가 핵심. Orbit 의 값싼 사전검사 = **"마지막 점검 이후 HEAD/tree 가 바뀌었나"** (git rev-parse 한 번). 새 변경이 없으면 AI 리뷰를 부르지 않는다.

### 3.4 이벤트 깨움
이슈 할당(`issue-assignment-wakeup.ts`: backlog 면 안 깨움), 댓글(`issue-comment-wakeup.ts` `shouldWakeAssigneeForIssueComment`: 자기 댓글·종결 이슈 억제), 블로커 해소(`issue-dependency-wakeups.ts`, reason `issue_blockers_resolved`), interaction 응답, monitor 도래(`issue_monitor_due`), 승인, 자식 전부 종료(`issue_children_completed`), task watchdog, routine cron/webhook, 복구 wake. **@멘션은 wake 가 아니다** (`queue.ts:2130` 에서 무시; `doc/execution-semantics.md:473`). 문서 댓글은 기본 wake 아님. 수동: 보드가 Retry/Interrupt/Wake (권한 `agent:wake`), `manualUserWake` 는 인증 사용자 필요 (`queue.ts:2097-2102`). [관찰]

---

## 4. 중복 깨움·동시 실행 방지 (이 제품의 핵심 메커니즘)

### 4.1 `enqueueWakeup` 게이트 순서 (`queue.ts:2083-4347`)
[관찰] 순서대로 거른다. 각 단계에서 막히면 **조용히 버리지 않고 이유와 함께 wake 영수증(skipped 등)을 남긴다.**
1. 회사 active
2. 스케줄링 억제 (task_drain 은 요청을 보존)
3. 예산 `budgets.getInvocationBlock` (company → agent → project 스코프). 막히면 skipped `budget.blocked`
4. 에이전트 invokable
5. timer disabled / wakeOnDemand off → skipped `heartbeat.disabled` (`queue.ts:2570`)
6. 이슈 트리 pause hold → deferred (`issue_tree_hold_active`)
7. **이슈 행 `SELECT … FOR UPDATE`** (`queue.ts:2662-2666`) — 이슈 단위 직렬화
8. 의존성 미해소 → skipped `issue_dependencies_blocked` (`queue.ts:3490`; 단 사람 댓글 interaction 모드는 예외)
9. 활성 실행(`issues.executionRunId`)이 이미 있으면 `wakeQueue.admitWakeBehindIssueExecution` → coalesced 또는 `deferred_issue_execution` (`queue.ts:3123`) 또는 proceed
10. 재깨움 스로틀 (§4.5) → `issue_rewake_throttled` (`queue.ts:3852`)
11. 일일 한도 (`heartbeat.daily_run_limit / cost_limit`)
12. wake 행 + run 행 삽입 (둘 다 status queued, wake.runId 연결)

이슈가 없는 wake 는 에이전트 단위: 같은 taskKey 의 queued/scheduled_retry/running run 이 있으면 `mergeCoalescedContextSnapshot` 으로 병합하고 wake 행을 `coalesced` 로 (`queue.ts:4158-4232`, 대상 선택 `queue.ts:4190`), 없으면 `SELECT agents … FOR UPDATE` (`queue.ts:4236`) 후 일일 한도 확인 → 삽입.

### 4.2 wake 영수증 테이블 `agent_wakeup_requests`
- 열: source, triggerDetail, reason, payload, status(`queued | deferred_issue_execution | claimed | coalesced | skipped | completed | failed | cancelled`), coalescedCount, requestedBy*, idempotencyKey, runId, claimedAt/finishedAt, error (`packages/db/src/schema/agent_wakeup_requests.ts`). [관찰]
- idempotencyKey 는 **접두사별 partial unique index** (`issue_review_path_lost:`, `issue_disposition_repair:`, `question-response:`, `connection-intent:`, `tool-action-response:`, `chat-completion:`). [관찰]
- [추론] 스킵·병합·지연까지 전부 행으로 남기는 것이 사후에 "왜 안 깨웠나/왜 한 번만 깨웠나"를 답하게 한다. Orbit 의 "지적 없음≠승인", "왜 HOLD 인가" 철학과 같은 방향.

### 4.3 레벨 트리거 멱등키 (`issue-dependency-wakeups.ts:65`)
- 키 = `issue_blockers_resolved:state:<issueId>:<n>:<sha256(정렬된 blockerIds + blockedTransitionAt 사이클)[:32]>`. **"같은 준비 상태는 한 번만, 새로 막혔다 풀리면(새 사이클) 새 키"**. [관찰]
- 키가 레거시 per-edge 키 → no-cycle 상태키 → cycle 키로 진화한 흔적이 있다 — 과거 중복/누락 버그의 흔적 [추론].
- 다른 키: task watchdog wake = (watchdogId, stopFingerprint), 라이브니스 연속 = `run_liveness_continuation:issueId:sourceRunId:state:attempt`. [관찰]
- [추론] "사건(edge)에 키를 붙이면 사건이 두 번 보이면 두 번 깨운다; **상태 지문**에 키를 붙이면 같은 상태는 몇 번을 관찰해도 한 번이다." Orbit 도 `(프로젝트, base, head tree, 정책 sha, 담당에이전트 설정)` 해시를 wake 키로 쓰면 같은 변경에 대한 중복 검사/리뷰가 구조적으로 사라진다. 이미 Orbit 계약이 tree/정책 기반 최신성을 쓰므로 거의 공짜.

### 4.4 지연 락 (Fix A) + compare-and-clear
- wake 접수 시에는 `executionRunId` 를 박지 않는다. `claimQueuedRun` (`queue.ts:936~`)이 queued → running 전이와 **같은 트랜잭션**에서 이슈 `FOR UPDATE` 후 `lockIssueExecutionClaim` (`queue.ts:1139`; 이전 run 이 terminal 이 아니거나 환경 lease/finalization 이 정리 안 됐으면 blocked) → `executionRunId / executionAgentNameKey / executionLockedAt` 설정 (`queue.ts:1584-1621`, 주석 "Fix A (lazy locking)"; 같은 계열 주석 `queue.ts:4092`). [관찰]
- 담당 에이전트가 바뀌면 queued 보유자를 취소 (`lock_released_on_reassignment`, `queue.ts:3341-3385`; 주석에 "대기 중인 queued 보유자가 재할당 후 영원히 deferred" 버그가 남아 있음 `queue.ts:3326-3333`). [관찰]
- 종료 시 **자기 run 을 가리킬 때만** 비우는 compare-and-clear. 남은 stale 은 `sweepStaleIssueLocks` 가 청소 (§6.3). [관찰]
- [추론] 락을 "접수 시"가 아니라 "실제로 시작할 때" 잡으면, 접수된 뒤 죽은 요청이 락을 영구 점유하는 문제가 줄어든다.

### 4.5 에이전트당 동시 실행 상한과 시작 락
- `startNextQueuedRunForAgent` (`queue.ts:1899-2062`): 프로세스 내 `withAgentStartLock(agentId, …)` (`queue.ts:1908`; `agent-start-lock.ts`: `Map<agentId, promise>`, **30초 stale 이면 경고 로그 후 락을 무시하고 진행**, `agent-start-lock.ts:3,10,28`), `maxConcurrentRuns − running` 슬롯 (`queue.ts:1920`), 정렬 = (이슈 준비+in_progress=0, 준비+기타=1, 이슈 없음=2, 의존성 미해소=3) → priority(critical..low) → createdAt. claim 이 4xx 이면: 403 영구거절은 run 취소(`queued_run_claim_rejected`), 기타 4xx 는 큐에 남김. [관찰]
- [추론] 프로세스 내 Map 락은 보조일 뿐이다. 다중 프로세스 안전은 DB 락/CAS 가 진짜 방어선(30초 stale 시 무시하고 진행하므로 Map 단독으로는 보장 못 함).

### 4.6 재깨움 스로틀 (PAP-13775, `issue-rewake-throttle.ts`)
- 대상은 **상태성** wake 이유만 (`issue_assigned, issue_continuation_needed, issue_assignment_recovery, issue_graph_liveness_backstop` 및 reason 없음). 최근 6시간(`:37`)·최대 8개(`:40`) terminal run 을 보고, **"이슈 가시 진척(활동 로그 `ISSUE_PROGRESS_ACTIVITY_ACTIONS`, `:62`) 없이 succeeded" 가 연속 2 이상**이면 쿨다운 `120s × 2^(streak−2)` (`:31`, `:151`), 상한 30분 (`:34`), 마지막 run finishedAt 기준. 새 입력/forceFreshSession/명시 resume/이벤트성 이유/사람 댓글은 통과, 서버 복구 재시도는 run 을 직접 insert 하므로 면제. [관찰]
- 동기(문서·테스트 근거): 폴러가 5초마다 깨워 25 세션·2.4배 비용을 낭비한 사례. [관찰: `server/src/services/issue-rewake-throttle.ts:1-24` 헤더 주석 — 프로세스 사망 후 폴러·stranded 조정기·on-demand 호출이 몇 초마다 같은 이슈를 다시 깨움; 상수 `ISSUE_REWAKE_NO_PROGRESS_THRESHOLD = 2`; 에이전트가 쓴 댓글 wake 는 일부러 일반 스로틀 등급에 두어 다른 이슈에 쓴 댓글로 사람 권한을 위조하지 못하게 함]
- [추론] **"성공했지만 아무것도 안 바뀜"** 을 실패로 취급해 간격을 늘리는 것이 요점. 종료코드 0 만으로 통과로 치지 않는 Orbit 입장과 일치.

---

## 5. 깨운 뒤 에이전트가 하는 일 (thin ping + 원자적 checkout)

- wake payload/contextSnapshot 은 가볍다: issueId, taskKey, wakeReason, wakeCommentId 정도. env: `PAPERCLIP_AGENT_ID / COMPANY_ID / API_URL / API_KEY(단기 JWT) / RUN_ID / TASK_ID / WAKE_REASON / WAKE_COMMENT_ID / APPROVAL_*` (`docs/guides/agent-developer/how-agents-work.md`). [관찰]
- 에이전트 절차 (`docs/guides/agent-developer/heartbeat-protocol.md`): identity → approval 후속 → assignments 조회(우선순위순) → 작업 선택(in_progress > in_review(댓글로 깨운 경우) > todo; blocked 제외) → `POST /issues/:id/checkout` (**단일 SQL UPDATE**, 409 면 재시도 금지; `doc/SPEC-implementation.md:1238-1261`) → 컨텍스트 → 작업 → 상태 PATCH(`X-Paperclip-Run-Id` 헤더) → 위임. [관찰]
- `renderPaperclipWakePrompt` (`packages/adapter-utils/src/server-utils.ts:2243~`): 세션 재개(resumedSession)면 delta 프롬프트만. [관찰]
- Run-scoped HS256 JWT (`server/src/agent-auth-jwt.ts`): `node:crypto createHmac` (`:1`), company+instance 별 파생키 (`:91`), claims sub/company_id/run_id/responsible_user_id/key_scope, 기본 TTL 48h (`:51`). **취소된 run 은 쓰기 권한 상실(읽기만).** PAP-12896: fork 토큰이 live plane 인증을 통과한 사건 → 인스턴스별 서명키 파생으로 대응. [관찰]
- [추론] Orbit 은 localhost 단일 사용자 + 에이전트에 토큰을 안 주는 설계라 JWT 자체는 skip. 다만 **"run 이 끝나면 그 run 이 만든 쓰기 경로가 닫힌다"** 는 원칙은 ORB-12(담당 에이전트가 만든 후보 worktree 에 쓰기)의 중단/권한에 그대로 대응.

---

## 6. 실패·재시도·복구

### 6.1 run 상태와 제한적 재시도
- `heartbeat_runs.status`: `queued | running | scheduled_retry | succeeded | failed | cancelled | timed_out | interrupted`. `scheduled_retry` 는 "실행 경로 있음"으로 취급(`EXECUTION_PATH_HEARTBEAT_RUN_STATUSES`). [관찰]
- 일시 실패 재시도 (`heartbeat/retries.ts`): `BOUNDED_TRANSIENT_HEARTBEAT_RETRY_DELAYS_MS = [30000, 30000]` (`:113`) — 최대 2회, jitter 0. 소진 시 `retryExhaustion` 이벤트 후 `retry_exhausted`. 재시도 전에 agent invokable 과 이슈 게이트를 **재검증**. 제공사 쿼터 `retryNotBefore` 가 더 늦으면 그 시각을 따름. codex 일시 실패는 attempt 별 `same_session → safer_invocation → fresh_session`. workspace_busy 는 60s + jitter 0..60s 로 scheduled_retry(공유 워크스페이스 홀더가 1시간 stale 이면 무시). 프로세스 소실 재시도는 `processLossRetryCount < 1` 로 1회 (`heartbeat/recovery.ts:2318`). 서버 `promoteDueScheduledRetries` 가 도래분을 queued 로 승격. [관찰]
- 2026-09-25 배포 재시작 3회가 재시도 예산을 소진 → 이슈가 in_progress 로 무경로 방치된 사건 → `retryExhausted` 시 에스컬레이션 (`recovery/service.ts:1949-1957`). [관찰]

### 6.2 컨트롤러 임대와 고아 run 회수
- `legacy-controller-lease.ts`: run 마다 `controllerBootId`(부팅 UUID) + `controllerLeaseExpiresAt`. 임대 60s (`:7`), 10s 마다 renew (`:8`), 시각은 **DB 시계 `clock_timestamp()`** 사용 (`:17,34,60`), `revokeExpiredLegacyController` 가 원자적으로 회수, 임대를 잃으면 AbortController 로 어댑터 중단 (`:100-108`). [관찰]
- `reapOrphanedRuns` (`heartbeat/recovery.ts:1915-2482`): status=running 이면서 로컬 추적 없음 + live 컨트롤러 임대 없음 + 자식 PID/프로세스그룹 사망 확인 → `failed / process_lost` (`:2339`). 자식이 살아 있으면 `process_detached`(`:149`) 로 **표시만 하고 죽이지 않는다.** 조건이 맞으면 1회 재시도 enqueue(`enqueueProcessLossRetry`), 아니면 `releaseIssueExecutionAndPromote`. 네이티브 runner 는 소유권이 불확실(live PID 등)하면 건드리지 않고 `markNativeOwnershipUnverified`(자동 신호/재시도 금지). [관찰]

### 6.3 stale 락 청소·고아 running 확정
- `sweepStaleIssueLocks` (`recovery/service.ts:6117-6292`): `issues.checkoutRunId / executionRunId` 가 terminal 이거나 없는 run 을 가리키면 compare-and-clear. 선행으로 `terminalizeOrphanedRunningRun` (`:5889~`): 이슈가 done/cancelled 인데 run 이 running → "issue-terminal authority"; 프로세스·핸들이 모두 사라졌으면 "process-death authority" → interrupted / succeeded / cancelled 로 확정, **쓰기 시점에 소유권 재확인**. (함정 흔적: "Live" 표시가 영원히 남는 running 행.) [관찰]

### 6.4 stranded 작업 재조정 (`reconcileStrandedAssignedIssues`, `recovery/service.ts:4358-5583`)
- 후보: 에이전트 담당 todo/in_progress/in_review. **건너뜀 조건**: 라이브 경로(queued/running/scheduled_retry run, deferred wake, native 복구 상태)·대기 interaction·보드 소유 recovery action 존재·pause hold·operator 취소·세션 goal·예산 차단·에이전트 not invokable(→ 보드 에스컬)·내구 대기 경로. [관찰]
- 그 외 처리 [관찰]:
  - todo + 이전 run 없음 → `issue_assigned` 최초 디스패치
  - todo + 실패 run → `issue_assignment_recovery` 1회, 그래도 `didAutomaticRecoveryFail` 이면 blocked + 보드 소유 recovery action
  - in_progress → `issue_continuation_needed` (`classifyContinuationFailure` `:709`: transient_infra 최대 3회 백오프 `60s × 2^(n−1)`; default 1회; non_retryable 코드집합은 즉시 에스컬; 성공했는데 상태 미정리는 successful-run handoff 1회 교정 후 에스컬; 반복되는 생산적 연속은 최근 30분 진척이 있으면 면제 — GGU-809 오탐 대응)
- 소진 시 `escalateStrandedAssignedIssue` (`:3931`): 이슈를 blocked 로, `issue_recovery_actions` 행 생성 (ownerType board, **담당자 변경 안 함**, `routingPolicy: board_escalation_no_takeover_v1` `:179`, preservesSourceAssignee). 원칙: **"자동 재할당 없음, 원 소유자 유지, 한계 초과 시 사람."** [관찰]
- `issue_recovery_actions` 테이블: sourceIssueId, recoveryIssueId, kind, status(active|escalated|resolved…), ownerType/Agent/User, previousOwner/returnOwner, cause, fingerprint, evidence(jsonb), nextAction, wakePolicy, monitorPolicy, attemptCount, maxAttempts, timeoutAt, lastAttemptAt, outcome, resolutionNote. **partial unique index**: 소스 이슈당 active/escalated 1개 (`issue_recovery_actions_active_source_uq`), (source, cause, fingerprint) active 유일. 새 내구 활동이 라이브 경로를 복원하면 action 을 resolve/cancel 로 **접는다(삭제 아님)**; 댓글만으로는 stale 취급 안 함. [관찰]

### 6.5 Disposition repair (`recovery/disposition-repair.ts`)
- "의도적으로 대기 중인데 대기 대상이 없는" 상태를 원 소유자에게 최대 5회 고치게 한다: 지연 `[0, 60s, 120s, 240s, 480s]` (`:18-19`) + **결정론적 지터** 최대 10% (`sha256(fingerprint:attempt)` 앞 8자, `:62` — 재시작해도 같은 값). 시도 전 blockers/children/interactions/approvals/monitor/실행 스테이지/queued wake/work product/예산·거버넌스를 전부 재검증. fingerprint (`:231`) 로 카운터를 유지해 댓글 같은 prose 로는 리셋되지 않음. 소진되면 보드 소유 단일 recovery action. 실제 대기 대상(열린 하위 이슈·블로커)이 있으면 blocked 의존성 대기로 바꾸고 `issue_blockers_resolved` 로 자동 재개. [관찰]

### 6.6 성공했는데 상태가 안 정리된 경우, 그리고 라이브니스 분류
- successful-run handoff: 옵션(done/cancelled, review/입력요청, blocked, 위임/체크포인트 계속)을 안내하는 교정 wake 를 1회(`DEFAULT_MAX_SUCCESSFUL_RUN_HANDOFF_ATTEMPTS = 1`, `recovery/service.ts:126,762`) 보낸 뒤, 소진되면 보드 에스컬. 플러그인 관리 이슈는 제외. [관찰]
- `services/run-liveness.ts`: 상태 `completed | advanced | blocked | failed | needs_followup | plan_only | empty_response`. **구체적 행동 증거**(이슈 댓글·문서 리비전·work product·활동 이벤트·tool/action 이벤트; 워크스페이스 생성은 제외)의 유무 + 정규식(계획만 말함/차단/승인 필요)으로 판정. `plan_only`·`empty_response` 만 `run_liveness_continuation` 자동 연속 wake 대상: 최대 2회 (`recovery/run-liveness-continuations.ts:9`), 소진 시 **감사 댓글만 남기고 blocked/done 으로 자동 변경하지 않는다.** [관찰]
- DOT-2 루프(`doc/architecture/durable-continuation-scheduler.md`): 성공 run 이 done 을 보고했지만 증거 분류가 실패 → in_progress 유지 → 30초 틱마다 `issue_continuation_needed` 재생성. 문서의 결론: 폴링 간격을 늘리는 것은 가림막이고, 처방은 **상태/연속 결정이 수렴하도록** 하는 것. [관찰]

### 6.7 결정론·가시성 계약
- `doc/execution-semantics.md` §8: **"비종결 에이전트 소유 이슈는 라이브 경로(활성 run · queued wake · typed participant · 대기 interaction/approval · monitor · 사람 담당 · 건강한 블로커 체인 · 열린 recovery action) 중 하나가 항상 있어야 한다."** blocked 진입은 라우팅 가능한 대기 경로(blockers / 대기 interaction / `{owner, action}` 구조화 unblock)가 필수이고 prose-only 는 거부 또는 needs_attention. 로컬 `nohup`/백그라운드 감시자는 라이브 경로로 인정하지 않고 내구 상태만 인정한다. [관찰]
- 정상 종료는 30초 공유 창에서 어댑터 취소 후 정착(§13). hot-restart 시 네이티브 세션을 분리했다가 재부착. [관찰]

---

## 7. Watchdog 계열

### 7.1 silent active-run watchdog (`modules/active-run-watchdog/domain/policy.ts`, `recovery/service.ts:171-173`)
- 침묵 시계 = `lastOutputAt ?? processStartedAt ?? startedAt ?? createdAt`. 상태 `ok / suspicious(5분) / critical(15분) / snoozed / not_applicable`. [관찰]
- **정보용 UI 신호일 뿐**: 이슈 생성·댓글·차단·취소를 하지 않는다. 보드 결정 `snooze` / `continue`(기본 30분 재무장) / `dismissed_false_positive`(영구 억제)를 `heartbeat_run_watchdog_decisions` 에 기록. 소스 이슈가 terminal 이고 같은 run 의 내구 종결 증거가 있으면 접기(fold). 과거에는 평가 이슈를 만들었으나 폐기됨(레거시 링크만 유지). [관찰]
- [추론] "장시간 침묵 = 고장" 이라고 자동 단정하지 않고 사람이 판단하게 둔 설계. Orbit 의 "자동 kill 안 함, 결정 카드로 올림" 과 같다.

### 7.2 task watchdog (`doc/TASK-WATCHDOG.md`, `task-watchdogs.ts`, 테이블 `issue_watchdogs`)
- 이슈 하나(+ `parent_id` 하위 서브트리; `originKind='task_watchdog'` 및 그 하위는 제외, 깊이 100 `:28,904`)에 감시 에이전트 1명 + 지시문(지시문은 **좁히기만** 가능). [관찰]
- 발동 조건: 서브트리 전체가 정지(done/cancelled/blocked/in_review/대기)이고 라이브 경로(queued/running/scheduled_retry run, queued·deferred wake, 예약 재시도)가 없을 때만. 첫 실행 유예 15초(`:40`, 방금 만든 이슈 오탐 방지; 완료 run 이 있는 이슈는 제외). [관찰]
- **정지 지문(stop fingerprint)** (`:311-317`) = `task_watchdog_stop:` + sha256(JSON `{version:2, companyId, watchedIssueId, materialLeaves[issueId,status,assignee*,blockerIssueIds,pendingInteractionIds,pendingApprovalIds], waitsByIssueId}`). `lastReviewedFingerprint` 와 같으면 억제. 감시 설정(에이전트·지시문) 변경도 지문에 반영. [관찰]
- 발동 시 재사용 가능한 단일 리뷰 이슈(child, originKind task_watchdog)를 생성/재오픈하고 `reason task_watchdog_stopped_subtree` wake (멱등키 watchdogId + fingerprint). reconcile 시점: 서버 시작, 매 하트비트 사이클 끝, 서브트리 변경 mutation 후. [관찰]
- **실행 권한 엔벨로프** `task-watchdog-scope.ts` (서버가 `contextSnapshot.taskWatchdog` 로 강제). 허용: 댓글, 하위 후속 이슈 생성, 재할당, 상태 이동, 명시 resume 으로 reopen, 블로커 변경, monitor, 일반 해석자 경로의 interaction 해소, 자기 리뷰 이슈 상태. 금지: 서브트리 밖 변경, 승인(approvals) 처리, 예산/비밀/에이전트 설정, run 취소·락 강제 해제, 감시자 설정 변경/중첩 생성, 탐침용 이슈 생성 (`doc/SPEC-implementation.md:905-994`). 기본 지시문 `WATCHDOG_DEFAULT_MANDATE` (`packages/adapter-utils/src/server-utils.ts:223-247`): 정지한 리프를 "검증해야 할 주장"으로 취급하고 "I could not" / "waiting for approval" 같은 말을 자동 수용하지 않는다. [관찰]
- **원자적 복구 배치**: 최대 3개 변경, 관찰한 fingerprint 로 검증하고 중간에 바뀌면 전부 중단·증거 기록. **복원 검증**: "live path restored" 처분은 영구 억제가 아니다 — 같은 fingerprint 로 다시 정지가 관찰되면 attempt 를 올려 재발동, N=2~3 후 사람에게 에스컬레이션(시도 계보 영속). 중간 노드의 활동이 fingerprint 에 반영돼야 "실패한 복원"과 "이미 검토한 정지"가 구분된다. [관찰: 문서 계약] / [모름: 구현이 이 계약을 전부 충족하는지는 코드를 전수 확인하지 못함]

### 7.3 Monitor (일회성 예약 재점검) (`doc/execution-semantics.md` §8 "Issue monitors", `heartbeat/scheduling.ts:811-992`)
- 열: `issues.monitorNextCheckAt / monitorWakeRequestedAt`, `executionPolicy.monitor{nextCheckAt, notes, serviceName, externalRef(비밀 인접·redact), timeoutAt, maxAttempts, recoveryPolicy(wake_owner | create_recovery_issue | escalate_to_board)}`. [관찰]
- **반복이 아니다**: 도래하면 소비하고 `issue_monitor_due` wake 를 보낸다. 외부가 계속 pending 이면 에이전트가 다시 무장한다. 클레임 = `monitorWakeRequestedAt` 을 5분 stale 임계로 CAS (`scheduling.ts:868,912,943`; `tickDueIssueMonitors` 한 번에 50건, `noActiveNativeMonitorRun` 확인). 소비한 run 이 유실되면 정확히 1회 연속을 복원한다. [관찰]

---

## 8. Routines (정기 점검에 가장 가까운 것) — `routines.ts`, `schema/routines.ts`

- routine: assigneeAgentId, `concurrencyPolicy`(기본 `coalesce_if_active` | `skip_if_active` | `always_enqueue`), `catchUpPolicy`(기본 `skip_missed` | `enqueue_missed_with_cap`, `MAX_CATCH_UP_RUNS = 25` `routines.ts:88`; 분 단위 이하 cron 은 제외), `activityGatePolicy`(`always` | **`require_external_activity`**: 마지막 디스패치 이후 외부 활동이 없으면 `no_external_activity` 로 skip; 자기 활동·무시 액션 제외; scope company/project), variables 보간, 리비전 `routine_revisions`. 트리거 `routine_triggers`(kind schedule/webhook/…, cronExpression, timezone, nextRunAt, publicId, signingMode, replayWindowSec). [관찰]
- `tickScheduledTriggers`: 도래한 트리거에 대해 **`nextRunAt` CAS 로 먼저 클레임**(다음 cron 틱 계산, 프로젝트 pause 중이면 backfill 없이 skip) → `dispatchRoutineRun`: routine 행 `FOR UPDATE`, idempotencyKey 재사용, 실행마다 dispatchFingerprint(payload + 프로젝트 + 워크스페이스 + 리비전 + env 지문 + 제목·설명) 계산, 활성 실행 이슈(`issues_open_routine_execution_uq` unique 위반 포함)가 있으면 skipped/coalesced, 아니면 이슈 생성(originKind `routine_execution`) + assignment wake. 즉 **"정기 점검 = 일감 이슈를 만들어 담당 에이전트를 깨움"**. [관찰]
- [추론] Orbit 의 "정기 점검(의존성·보안·문서)"은 이 모양을 그대로 쓸 수 있다: (a) 다음 실행 시각을 CAS 로 먼저 소비, (b) 겹침 정책 기본 coalesce, (c) 놓친 틱은 기본 skip(랩탑 슬립/폐쇄망), (d) activity gate = "마지막 점검 이후 새 커밋/잠금파일 변경 없음 → skip".

---

## 9. 에이전트 수명주기 (`doc/AGENT-LIFECYCLE.md`, `modules/agent-lifecycle`)

- 상태: `pending_approval → preparing → verifying → ready ⇄ (pausing → paused → resuming) → terminating → cleaning_up → terminated`, 그리고 `rejected`. 전이 규칙은 `domain/policy.ts transition()`. 레거시 `status` 와의 호환 매핑(compatibilityStatus). [관찰]
- **명령은 상태만 기록**한다 (pause/resume/terminate 는 외부 자원 작업을 기다리지 않음). 실제 작업은 워커가 한다. [관찰]
- **DB 임대 워커** (`application/worker.ts`, `adapters/postgres.ts`): `agents.lifecycleOperation` jsonb = `{id, hostComplete, completedPluginIds, attempts, leaseOwner, leaseUntil, retryAt}`. claim 시 `leaseUntil = now+120s`(조건: leaseUntil/retryAt ≤ now), 30초마다 renew, defer 시 `retryAt` = +2s(대기 중) / +60s(오류), **`lifecycleVersion` 으로 CAS 펜싱**(옛 워커의 결과는 새 작업을 완료시킬 수 없음), 최대 8 step 루프·4병렬 sweep(100건). [관찰]
- **holds 집합**: 일시정지 사유(`manual | budget | company_paused | company_archived`)는 독립 집합이고 `reconcile` 이 예산·회사 상태로 다시 계산한다. 수동 resume 이 예산/회사 hold 를 지우지 못한다. 정책 hold 점검은 매분 최대 100 에이전트 페이지네이션. [관찰]
- 종료 시 API 키 revoke. 준비 중에 들어온 wake 는 큐에 두었다가 ready 커밋 직후 `onReady` 로 즉시 디스패치(실패해도 ready 유지, 주기 sweep 이 재시도). 삭제는 terminated/rejected 만. `pnpm check:module-boundaries` 로 상태 쓰기 경계를 강제. [관찰]
- [추론] 핵심 세 가지는 (1) 명령과 실행의 분리(상태를 먼저 기록) (2) 버전 번호 펜싱 (3) 정지 사유의 집합 표현. Orbit 의 "프로젝트마다 담당 에이전트 대장"에 그대로 쓸 수 있고, 이미 Orbit 이 가진 "접수 ≠ 적용" 상태기계(ORB-6 `decisions.ts`)와 같은 족보다.

---

## 10. 세션 유지(resume), 회전, 요약 handoff

- 테이블 `agent_task_sessions` (unique company+agent+adapterType+**taskKey**; sessionParamsJson, sessionDisplayId, lastRunId, lastError, goal* 열) + `agent_runtime_state`. taskKey = `contextSnapshot.taskKey ?? taskId ?? issueId` (`heartbeat/run-preparation.ts:1559 deriveTaskKey`) → **이슈별 세션**. 이슈 없는 타이머 wake 는 `HEARTBEAT_TASK_KEY` 공용 키 (`run-state.ts:757`). [관찰]
- `shouldResetTaskSessionForWake` (`run-state.ts:770`): forceFreshSession, wakeReason `issue_assigned / execution_approval_requested` / review participant recovery, 이슈 없는 `heartbeat_timer` 는 새 세션; 이슈 범위 타이머는 세션 재사용. 어댑터별 `sessionCodec` 으로 직렬화, 종료 후 `resolveNextSessionState`(clearSession 지원). 명시 resume: `payload.resumeFromRunId`. [관찰]
- **세션 회전** (`packages/adapter-utils/src/session-compaction.ts`, `run-state.ts:1241-1385 evaluateSessionCompaction`): 기본 maxSessionRuns 200 / maxRawInputTokens 2,000,000 / maxSessionAgeHours 72. claude_local·codex_local 은 네이티브 컨텍스트 관리라 임계 0(회전하지 않음). 회전 시 `handoffMarkdown`("Paperclip session handoff: 이전 세션, 이슈, 사유, 마지막 run 요약, continuation summary 1500자…")을 새 세션에 전달. [관찰]
- 이슈 단위 영속 요약 문서 "Continuation Summary" (`issue-continuation-summary.ts`, 본문 상한 8000자, Next Action 섹션 추출). 복구/신규 대화 handoff 는 24,000바이트 상한 (`packages/paperclip-runner` README). [관찰]
- [추론] 세션을 모델 내부 기억에 맡기지 않고 **"이슈 단위 사람이 읽을 수 있는 요약 문서"** 로 잇는 것이 핵심. Orbit 에서는 프로젝트별 기억(node:sqlite FTS)과 별개로, 담당 에이전트의 "다음 할 일" 한 문서를 남기면 어떤 두뇌(claude-code/codex/Hermes/자체)를 꽂아도 인계가 된다.

---

## 11. 예산 게이트와의 접점 (본격 분석은 다른 레인)

- `budgets.ts`: `getInvocationBlock`(company → agent → project 정책, `reconcileScope`), `hard_stop`(`observed >= amount`) / `warning`(warnPercent 기본 80). 초과하면 회사/프로젝트 pause(`pauseReason budget`) + `enforcementVersion` 증가, 진행 중 작업 취소는 `deliverBudgetEnforcement` / `cancelWorkForScope`. `resolveIncident raise_budget_and_resume` 는 미청구 사용량·미정산 run 이 있으면 거부. [관찰]
- 하트비트는 enqueue 와 claim **두 지점**에서 예산을 재확인한다 (§4.1-3, `queue.ts:936~`). [관찰]
- 일일 한도(`maxDailyRuns`, `maxDailyCostCents`)가 에이전트 정책에도 별도로 있다. [관찰]

---

## 12. 자식 프로세스 / 비밀 경계

- `runChildProcess` (`packages/adapter-utils/src/server-utils.ts:4693-4900`): `spawn(shell:false, detached(비Windows), stdio pipe)`, env = `sanitizeInheritedPaperclipEnv(process.env)` + `opts.env`. 이 sanitize 는 `PAPERCLIP_*`·에이전트 신원 키·Claude 중첩 가드 변수를 **삭제하는 denylist** 이고 나머지 서버 env 는 그대로 상속한다. timeoutSec 후 SIGTERM, graceSec 후 SIGKILL, 프로세스 그룹 신호, 터미널 결과 감지 후 정리, 출력 상한(`appendWithCap`), `onSpawn` 으로 pid/pgid 영속(고아 판정용). [관찰]
- 대비: Orbit 은 `src/runner/proc.ts runCommand` 가 spawn + detached + taskkill /T /F + KILL_GRACE_MS 2000 + maxBytes 16MiB 이고 토큰류 환경변수를 **자식에게 안 넘기는 allowlist 입장**. Paperclip 의 denylist 는 새 환경변수가 생기면 새는 구조라 **skip(반례)**. 다만 `onSpawn` 으로 pid/pgid 를 영속해 두고 reap 때 "자식이 살아 있는가"를 확인하는 부분은 **adapt** 가치가 있다. [추론]
- 네이티브 Paperclip Runner(Rust `runnerd`, PRP v1 WebSocket `/api/runner/v1/connect/:runId`, 1회용 부트스트랩 티켓 → 단기 lease, 이벤트 영속 후 송신 + 누적 ACK 커서, 커맨드 멱등키): **결과를 "신뢰할 수 없는 주장"으로 보고 서버가 검증·증거 분류 후 상태에 반영**한다 (`doc/architecture/paperclip-runner.md`). 실험적·기본 off. [관찰] 구현 덩치는 skip, "에이전트 보고 = 주장, 서버가 증거로 확정" 원칙만 Orbit 의 "지적 없음 ≠ 승인"과 맞닿는다. [추론]

---

## 13. 데이터 모델 요약

[관찰: 스키마 `packages/db/src/schema/*`]
- `agents`: lastHeartbeatAt, runtimeConfig.heartbeat(정책), lifecycleOperation(jsonb 임대), lifecycleVersion, holds/status.
- `agent_wakeup_requests`: §4.2.
- `heartbeat_runs`: scopeKind(company|issue), issueId, invocationSource, triggerDetail, status, responsibleUserId, wakeupRequestId, retryOfRunId, processLossRetryCount, scheduledRetryAt/Attempt/Reason, continuationAttempt, livenessState/Reason, lastUsefulActionAt, nextAction, issueCommentStatus, contextSnapshot(jsonb), sessionIdBefore/After, controllerBootId/LeaseExpiresAt/executionStage, processPid/GroupId/StartedAt, lastOutputAt/Seq/Stream/Bytes, usage/result json, 로그 참조(logStore/logRef/logSha256), nextEventSeq.
- `heartbeat_run_events`: run 별 seq unique, eventType/stream/level/message/payload, sourceEventId/sourceSeq 로 dedupe.
- `agent_task_sessions`, `agent_runtime_state`: §10.
- `issues`: checkoutRunId, executionRunId, executionAgentNameKey, executionLockedAt, monitorNextCheckAt, monitorWakeRequestedAt, executionPolicy(jsonb).
- `issue_recovery_actions`: §6.4. `issue_watchdogs`: §7.2. `heartbeat_run_watchdog_decisions`: §7.1. `routines / routine_triggers / routine_revisions`: §8.

---

## 14. Orbit 대응과 차용 판정

범례: adopt = 개념과 구조를 거의 그대로, adapt = 모양은 쓰되 저장소·단위를 바꿈, skip = 가져오지 않음.

| # | 기능 | 판정 | Orbit 에서의 모양 |
|---|------|------|------------------|
| 1 | 하트비트=짧은 run 프로토콜 | adopt | 담당 에이전트 = 깨워지면 한 번 일하고 영수증을 남기는 run. 상주 프로세스 아님 |
| 2 | 이벤트 + 타이머 이중 깨움, 시작 시 복구 패스, 단일 `reconcile()` | adapt | `orbit tick` / 데몬 시작 / 주기 모두 같은 함수 호출. reap 먼저, 새 wake 나중 |
| 3 | 타이머 전 무비용 사전검사 + activity gate | adopt | "마지막 점검 이후 HEAD/tree 변화 없음 → 모델 호출 없이 skipped 영수증" |
| 4 | wake 영수증(queued/deferred/claimed/coalesced/skipped/completed, idempotencyKey, coalescedCount) | adopt 개념 / adapt 저장소 | `<git common dir>/orbit/wakes/` 파일 서랍(기존 `store.ts` atomicWrite) 또는 `node:sqlite`. 스킵·병합도 이유와 함께 기록 |
| 5 | 레벨 트리거(상태 지문) 멱등키 | adopt | 키 = 해시(프로젝트, base, head tree, 정책 sha, 담당 설정). 같은 상태는 1회 |
| 6 | 이슈/프로젝트 단위 단일 실행 락, 지연 락, compare-and-clear, stale 청소 | adapt | 락 파일/행 + (부팅 UUID, 만료 시각) 임대. 락 단위는 프로젝트 또는 (프로젝트, 일감) — 미정 |
| 7 | 재깨움 스로틀(진척 없는 성공 연속 → 지수 쿨다운) | adopt | 진척 = 새 영수증/리뷰/카드/커밋. 상한과 기준 시각을 영수증에서 계산 |
| 8 | stranded 조정 + 상한 있는 재시도 + 소진 시 사람, 소유자 불변(no-takeover) | adopt | 소진 시 결정 카드(HOLD 사유 포함). 담당 에이전트를 자동으로 바꾸지 않음. 결정론적 지터(sha256) |
| 9 | 행동 증거 기반 라이브니스 분류 | adopt | 말이 아니라 영수증·커밋·파일 변화로 "진척" 판정. plan_only 연속은 상한 2 |
| 10 | task-watchdog: 정지 지문 + 복원 시도 계보 + N회 후 사람 + 권한 엔벨로프 | adapt | ORB-12 담당 에이전트 감독. 엔벨로프는 서버가 강제, 지시문은 좁히기만 |
| 11 | monitor(일회성 예약 재점검) | adapt | "빌드 대기/외부 체크 후 재방문". 반복 아님, notes 비밀 금지, 상한·시한·recoveryPolicy |
| 12 | silent-run watchdog(정보 신호만, 자동 kill 없음, snooze/continue/dismiss 기록) | adopt | 5분/15분 신호 → 결정 카드의 "계속/중단/무시" 기록 |
| 13 | 에이전트 수명주기 상태기계 + holds 집합 + 버전 CAS + 임대 워커 | adapt | "프로젝트마다 담당 에이전트 대장". 명령은 상태만 기록, 정지 사유는 집합 |
| 14 | 세션 taskKey 별 저장, 회전 임계 + handoff 요약 문서 | adapt | 프로젝트/일감 별 "다음 할 일" 문서. 두뇌가 바뀌어도 인계. 24KB 상한 |
| 15 | Routines(coalesce 기본, skip_missed 기본, 상한 25 catch-up) | adapt | 정기 점검(의존성·보안·문서). 기본값은 coalesce + skip_missed |
| 16 | 제한적 재시도(30s×2, 재시도 전 게이트 재검증) | adopt | 일시 실패만, 소진 시 사람. 재시도 직전에 정책·tree 최신성 재확인 |
| 17 | 예산 게이트(enqueue + claim 두 지점 재확인) | adapt | 별도 레인과 조율 |
| 18 | 자식 env denylist 상속 | skip(반례) | Orbit allowlist 유지 |
| 19 | Postgres/Drizzle, 다중 회사·보드 UI, Rust runnerd/PRP, 샌드박스 lease, plugin lifecycle, 레거시 호환 분기 | skip | 해당 없음 |

---

## 15. Orbit 이식 설계 스케치 (추론 — 코드 아님)

1. **wake 영수증**: `{id, projectId, agentId, source(change|timer|tracker|manual), reason, stateKey(=지문 해시), status, coalescedCount, runId?, createdAt, claimedAt?, finishedAt?, skipReason?}`. `stateKey` 에 unique 제약(같은 상태 1회). 병합·스킵도 행으로 남김. 저장은 파일 서랍이면 stateKey 를 파일명에 넣어 `O_EXCL` 생성으로 멱등, sqlite 면 unique index.
2. **한 틱의 순서**: (1) 임대 만료된 run 회수(reap) → (2) 도래한 재시도 승격 → (3) 새 변경 감지(HEAD/tree 변화) → wake 접수 → (4) 슬롯 있으면 claim → (5) stranded/watchdog 조정 → (6) 만료 카드 sweep. reap 이 항상 먼저.
3. **claim 은 한 번에 원자적으로**: queued→running 전환과 프로젝트 락 획득을 같은 임계구역에서. sqlite 면 `BEGIN IMMEDIATE`, 파일이면 락 파일 `wx` 생성 + (bootId, leaseUntil). Windows 에서 파일 락 해제·rename 의 원자성 차이는 별도 확인 필요 [모름].
4. **시계**: Paperclip 은 DB 시계로 임대를 판단한다. Orbit 은 단일 호스트라 `Date.now()` 로 충분해 보이지만 **슬립/시계 점프**가 있으므로 임대 만료에 여유를 두고, 만료 판정은 "임대 + 자식 pid 사망 확인" 두 신호를 함께 쓴다. [추론]
5. **놓친 틱**: 기본 `skip_missed`. 깨어난 직후 한 번의 reconcile 이 "현재 상태 기준"으로 필요한 wake 만 만든다 (과거 틱을 재생하지 않음).
6. **사람에게 가는 길**: 재시도·연속·복원 시도 상한이 소진되면 새 에이전트에게 넘기지 말고 **결정 카드 + HOLD 사유**로 올린다. 원 소유자 유지.
7. **진척 정의**: 영수증(검사/리뷰), 카드 발급·적용, 커밋/tree 변화. "에이전트가 성공을 말함" 은 진척이 아님.

---

## 16. 함정·교훈 (문서/코드 주석 근거)

1. **DOT-2 루프**: 성공이지만 증거 분류 실패 → 상태 유지 → 틱마다 재생성. 간격을 늘리는 건 가림막. 상태가 수렴하도록 설계. (`doc/architecture/durable-continuation-scheduler.md`)
2. **PAP-13775 폴러 재깨움 폭풍**: 5초 폴러가 25세션·2.4배 비용을 낭비. 진척 없는 성공 연속에 지수 쿨다운.
3. **재시작이 재시도 예산을 태움** (2026-09-25): 배포 재시작 3회로 무경로 방치. 소진 시 반드시 에스컬 (`recovery/service.ts:1949-1957`).
4. **영원히 Live 인 running 행**: 프로세스가 사라져도 행이 running 으로 남음 → process-death authority 로 확정 + 쓰기 시점 소유권 재확인.
5. **재할당 후 영원히 deferred 인 queued 보유자** (`queue.ts:3326-3333`): 담당 변경 시 취소 필요.
6. **GGU-809 오탐**: 배치 작업이 "생산적 하트비트 2번"만으로 에스컬 → 최근 30분 진척 면제 추가.
7. **플러그인 관리 이슈의 상태 되돌림 + 재넛지 루프**: 별도 제외(`isPluginManagedIssueLifecycle`).
8. **PAP-12896**: fork 토큰이 live plane 인증 통과 → 인스턴스별 서명키 파생.
9. **멱등키가 per-edge 였다가 상태 지문으로 진화**: 사건 기준 키는 중복/누락 둘 다 만든다.
10. **프로세스 내 시작 락은 30초 후 무시됨**: 단독 방어선이 아님. 진짜 방어는 DB 락/CAS.
11. **`cooldownSec` 미사용**: 설정 필드가 코드와 어긋나 있음.
12. **env denylist 상속**: 새 비밀 변수가 생기면 자식으로 샌다. (Orbit 은 allowlist)
13. **복잡도 누적**: queue.ts 4662줄, 분기마다 "fail-closed + 영수증". 같은 패턴이 반복되나 파일이 커져 읽기·검증이 어렵다.
14. **task-watchdog 복원 계보**: 문서 계약은 명확하지만 구현 완전성은 전수 확인하지 못함 [모름].

---

## 17. 읽지 못한/불확실한 영역 [모름]

- `reconcileResolvedDependencyWakeBackstop`, `issue-graph-liveness.ts`(747줄), native-runtime 상태 중재는 읽지 않았다.
- task-watchdog 의 "복원 시도 계보 / N회 후 사람" 이 코드에서 어떤 열·카운터로 구현됐는지는 문서 계약 위주로만 확인.
- `doc/idle-sleep-safety.md` 는 클라우드 호스팅 중심이라 Orbit 관련도가 낮다고 판단(핵심 교훈: 내구 상태 없이 메모리 타이머에만 의존하지 말 것).
- Postgres 행 락을 쓰는 전 구간의 정확한 격리 수준은 확인하지 않았다 (`FOR UPDATE` 사용 위치만 확인).

---

## 18. 열린 질문 (Orbit 쪽 결정 필요)

1. Orbit 에 **상주 데몬**이 있는가 (ORB-14 localhost 웹이 호스트?) 아니면 CLI 호출 시점 reconcile(`orbit tick`)만인가? 폐쇄망·랩탑 슬립 시 놓친 틱 정책(skip_missed 기본 vs 상한 25)?
2. wake 영수증·run·세션 저장소를 `node:sqlite` 로 둘지 기존 git-common-dir 파일 서랍을 유지할지 (동시성·원자성, Node 22 에서 sqlite 가 experimental 경고를 내는지 버전 확인 필요).
3. 동시 실행 상한과 단일 실행 락의 **단위**: 프로젝트? 브랜치? worktree? 일감?
4. "진척"의 정의: Paperclip 은 이슈 활동 로그, Orbit 은 영수증·tree 변화·결정 카드 중 무엇?
5. 예산 hard stop·pause hold 와 하트비트 게이트의 접점은 예산 레인과 조율.
6. 놓친 틱·중복 틱의 Windows 파일 락 의미(rename 원자성, 삭제 대기)를 어떻게 검증할지.
