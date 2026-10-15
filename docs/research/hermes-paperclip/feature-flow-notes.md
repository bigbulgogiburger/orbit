# Paperclip 배포본 기능 흐름 정적 보조 관찰

대상은 `shipped/server/package/dist`의 배포 JS이다. 아래 경로는 모두 그 디렉터리에 상대적이다. 설치, 서버 기동, DB/HTTP 호출, 배포 코드 실행을 하지 않았다. REA 호출은 부모 분석 레인에서 수행하므로 이 메모는 REA Evidence ID를 만들지 않는다. `orbit-brief.md`의 읽기 전용·오프라인·영수증·접수와 적용 구분 요구를 적용했다. 비교용 ref 소스와 <orbit>은 이 메모의 근거로 읽지 않았다.

## 1. 하트비트·wakeup: 진입 → 저장 → 실행 → 결과

- **진입:** `routes/agents.js:5241–5245`의 POST `/agents/:id/wakeup`은 `handleWakeupRoute`로 간다. `:5247–5249`의 POST `/agents/:id/heartbeat/invoke`는 legacy 진입이며 `source: on_demand`를 고정한다. `services/heartbeat.js:22330–22337`은 공개 invoke도 trackWakeup으로 수렴시키고 wakeup을 trackWakeup으로 내보낸다.
- **타이머 진입:** `config.js:242–243`의 인스턴스 스케줄러 기본값은 enabled, `HEARTBEAT_SCHEDULER_ENABLED=false`로 끌 수 있으며 간격은 `max(10000, Number(HEARTBEAT_SCHEDULER_INTERVAL_MS)||30000)`이다. `index.js:929–934`는 setInterval/unref로 tick callback을 부르고 warm standby이면 부르지 않는다. `index.js:1344–1354`는 scheduling suppression 해제 때 `heartbeat.tickTimers(new Date())`를 실행한다.
- **개별 에이전트 기본값:** `services/heartbeat.js:11677–11695`에서 runtimeConfig.heartbeat.enabled 기본 false, intervalSec 기본 0, maxConcurrentRuns, actionable-work-only, UTC 일별 run/cost cap을 읽는다. 즉 인스턴스 스케줄러 ON은 모든 에이전트 주기 실행 ON을 뜻하지 않는다. `services/heartbeat-policy.js:2–8`의 demand 기본값은 true이고 wakeOnDemand→wakeOnAssignment→wakeOnOnDemand→wakeOnAutomation 호환 키를 순서대로 읽는다.
- **주기 도래 판정:** `services/heartbeat.js:22383–22443`은 scheduling suppression을 먼저 확인하고 active 회사의 에이전트를 읽어 조직·상태 invokability, enabled/intervalSec, worktree cutoff를 검사한다. baseline=`lastHeartbeatAt ?? createdAt`, elapsed>=interval이면 `claimDueTimerHeartbeat`를 부른다. `:11815–11828`은 agent.lastHeartbeatAt을 now로 바꾸되 lastHeartbeatAt/createdAt이 dueBefore 이하인 경우에만 UPDATE RETURNING하여 한 도래 시각을 claim한다. claim 뒤 source=timer, reason=heartbeat_timer로 enqueue한다. `:22444–22448`은 issue monitor tick도 합산한다.
- **입장 제한:** `services/heartbeat.js:19755–19787`은 wake context와 durable receipt origin을 구성하고 caller가 넣은 queuedCommentInterrupt/manualUserWake 표시를 지운다. manualUserWake는 user actor와 actorId가 있어야 하고 failedRunId와 함께 쓸 수 없다. `:19794–19797`의 mentions-only wake는 실행하지 않는다. `:20127–20150`에서 company/agent/project budget와 invokability가 막히면 skipped receipt+409. `:20154–20175`에서 timer.enabled, demand.enabled와 선택적인 actionable-work gate를 적용한다. `:20113–20121`은 책임 사용자를 못 정하면 422 responsible_user_unresolved다.
- **저장:** issue가 있는 큐 경로의 `services/heartbeat.js:21163–21179`, `:21227–21265`는 트랜잭션 내 agentWakeupRequests(status=queued, actor/idempotency)와 heartbeatRuns(status=queued, responsibleUserId, contextSnapshot, wakeupRequestId)를 쓰고 연결한다. issue 없는 경로도 `:21426–21465`에서 같은 두 레코드를 만든다. `:21313–21325`, `:21471–21483`은 commit 후 heartbeat.run.queued live event를 발행하고 startNextQueuedRunForAgent를 부른다.
- **실행:** `services/heartbeat.js:14066–14192`는 agent start lock 안에서 runningCount와 availableSlots를 구하고 queued runs를 claim해 비동기로 executeRun을 시작한다. queued issue readiness와 issue 우선순위/기존 진행 중/createdAt으로 정렬한다(`:14114–14151`). `:12068–12099`의 claim 단계는 다시 invokability, budget, 일별 cap을 확인한다. concurrent cap은 min1/max50(`:190–192`, `:2420–2424`); default는 외부 shared 상수이며 이 메모에서는 값 미확정이다.
- **어댑터 호출 연결:** `services/heartbeat.js:18213–18235`의 guardedDispatch는 adapter.execute에 runId, agent, runtime, runtimeConfig, adapterContext, executionTarget, remote execution transport, runtimeMcp/runtimeTools와 log/meta/event callback을 전달한다. 실제 프로세스 argv/env/stdio는 어댑터 분석 레인의 근거와 결합해야 한다.
- **결과:** `services/heartbeat.js:18724–18739`는 finishedAt/error/errorCode/exitCode/signal/usageJson/resultJson/sessionIdAfter/stdout·stderr/log hash를 finalRunPatch로 저장하되 running 상태 compare-and-set을 쓴다. `:18741–18773`은 이미 다른 terminal 상태가 이겼으면 덮어쓰지 않고, 같은 native/cancellation outcome이면 제한적인 메타데이터 보완만 한다. `:18779–18795`은 wake receipt completed/terminal 상태와 lifecycle event를 남긴다. `:19029`의 updateRuntimeState 및 `:14010–14038`은 누적 token/cost를 갱신하고 비용 event를 만든다. run status/event 조회 라우트는 `routes/agents.js:5971`, `:6355`, `:6372`이다.

**정적 한계·추론:** interval callback은 기다리지 않고 work set에 promise를 등록한다(`index.js:1331–1354`), 따라서 한 tick이 오래 걸리면 다음 tick과 중첩 가능한 구조다. agent timer CAS와 routine trigger CAS가 중복 claim 방어를 담당한다. agent start lock은 프로세스 Map이며 30초 뒤 stale lock을 기다리지 않는다(`services/agent-start-lock.js:2–40`); 이것 하나만으로 다중 서버 전역 mutual exclusion을 주장할 수 없다. timer claim(lastHeartbeatAt 갱신) 뒤 admission/dispatch는 별도 호출이므로 enqueue 실패가 같은 interval의 즉각 재시도를 보장하지 않는다. 실제 중복 실행이나 실패 재현은 하지 않았다.

## 2. 비용·예산·hard-stop

- **입력:** POST `/companies/:companyId/cost-events`(`routes/costs.js:82–104`)은 company access와 agent 자기 비용만 보고할 수 있는 제한을 적용한다. 내부 adapter 결과도 `services/heartbeat.js:14020–14038`에서 costService.createEvent로 보고한다.
- **저장과 집계:** `services/costs.js:42–83`은 agent 소속을 확인하고 costEvents를 INSERT한다. `biller ?? provider`, billingType unknown, cachedInputTokens 0 기본값을 채운다. 이후 UTC 월의 agent/company 총합을 병렬 계산해 agents.spentMonthlyCents와 companies.spentMonthlyCents에 쓰고 budgets.evaluateCostEvent를 기다린다.
- **예산 정책:** `services/budgets.js:97–116`은 billed_cents만 합산한다. scope는 company/agent/project이고 month UTC 또는 lifetime(`:13–20`). `:524–542`는 active relevant policies만 검사하며 amount<=0은 threshold 평가를 하지 않는다. upsert 기본 warnPercent80/hardStopEnabled true(`:441–442`).
- **경고:** notifyEnabled && observed>=ceil(amount*warnPercent/100)면 soft incident와 budget.soft_threshold_crossed activity(`services/budgets.js:542–560`).
- **hard-stop:** hardStopEnabled && observed>=amount이면 soft incident를 닫고 hard incident와 pending `budget_override_required` approval을 만든다(`services/budgets.js:294–326`, `:562–581`). `:150–183`은 agent→status paused/pauseReason budget, project→pausedAt/pauseReason budget, company→status paused/pauseReason budget을 저장한다. `:185–191`은 cancelWorkForScope hook을 기다린다. HTTP route와 heartbeat 비용 집계 모두 이 hook을 heartbeat.cancelBudgetScopeWork로 연결한다(`routes/costs.js:31–39`, `services/heartbeat.js:6275–6278`).
- **실행 차단:** `services/budgets.js:586–699`는 company/agent/project pause와 현재 observed amount를 확인한다. wake enqueue(`services/heartbeat.js:20127–20138`)와 queued claim(`:12084–12099`) 두 곳에서 검사된다. 이는 실시간 소비 예약 모델이 아니라 기록된 소비를 조회하는 admission 모델이다.
- **해제:** POST budget-incidents/:id/resolve는 board+company scope(`routes/costs.js:262–268`). `services/budgets.js:712–749`의 raise_budget_and_resume은 newAmount>currentObserved일 때 정책/월 한도 갱신→budget pause만 resume→open incidents resolved→approval approved. 다른 action은 incident dismissed+approval rejected(`:751–760`)이고 resume하지 않는다.
- **중요한 승인 구분:** generic POST approval/:id/approve는 `services/approvals.js:117–159`의 hire_agent 외에는 status만 resolve한다. budget_override_required를 generic approval API로 approved로 바꾸는 것과 incident resolution으로 한도 올리고 scope를 재개하는 것은 다른 경로다. Orbit 결정 카드의 승인→적용 계약처럼 모델링하려면 별도 적용 결과를 기록해야 한다.

**정적 한계·추론:** cost insert→sum→캐시 갱신→budget 평가가 `services/costs.js:53–82`에서 하나의 트랜잭션으로 둘러싸여 있지 않다. incident lookup→approval insert→incident insert도 `services/budgets.js:276–327`에 순서상 분리되어 있다. 동시 비용 event 때 한도 초과량·incident dedupe·복구 atomicity를 이 코드만으로 보장할 수 없다. 실제 DB unique constraints는 외부 @paperclipai/db에 있으므로 중복 incident 버그로 단정하지 않는다. 별도 선예약/잔액 원자 차감 코드가 이 기능 경로에서 관찰되지 않으며 실행 중 비용 보고 지연으로 초과 지출 가능성은 추론이다.

## 3. 승인 상태기계

- 진입: company approvals 목록/생성, approval 단건, approve/reject/request-revision/resubmit/comments(`routes/approvals.js:167–185`, `:241`, `:348`, `:380`, `:400`, `:430–438`). approve/reject는 board actor를 요구한다(`:242`, `:349`). status-only recovery run은 approval 생성/변경을 거절한다(`:136–164`).
- 저장: approvals, approvalComments 및 issue-approval 연결은 서비스가 맡는다. `services/approvals.js:37–65`는 pending 또는 revision_requested에서 approved/rejected로 CAS하며 이미 같은 target이면 applied=false를 반환한다. 반대 resolved outcome은 거절한다. `:187–223`은 revision_requested→pending resubmit를 처리한다.
- 적용: `services/approvals.js:109–160`의 approve 트랜잭션은 applied && hire_agent일 때 pending agent 활성화 또는 신규 idle agent 생성 및 양수 monthly budget policy 생성. reject는 applied && hire_agent이면 pending agent를 terminate(`:173–184`). `services/agents.js:524–544`는 pending approval agent를 일반 update로 활성화하거나 승인 전 설정 변경하지 못하게 막는다.
- 결과: approve route는 applied일 때 activity와 requesting-agent wakeup, 추가 linked issue review-path wake를 큐에 넣는다(`routes/approvals.js:249–274`, `:334–345`). wakeup 실패를 기록하는 분기(`:318–323`)가 있어 승인 레코드 변경 성공을 후속 실행 성공과 혼동하면 안 된다. 응답은 approval row다(`:346`).
- **Orbit 대비:** 이 approval 기능은 일반 거버넌스/채용/예산 상태를 관리한다. repo identity/base/head/tree/policy digest에 묶인 검증 승인, 코드 merge 실행 권한 또는 결과 영수증을 이 경로만으로 대체할 수 없다. Paperclip에는 별도 issue interactions/merge-confirmation 기능도 배포되어 있으므로 제품 전체에 merge 기능이 없다고 주장하지 않는다.

## 4. 조직도·역할·reportsTo

- 진입: agent creation/update(`routes/agents.js:4006`, `:4552`), GET company org/org.svg/org.png(`:3464–3482`).
- 저장 제약: `services/agents.js:307–327`, `:540–544`는 manager의 같은 company와 자기 자신/상향 cycle을 검사한다. reportsTo는 agent config snapshot에도 포함되며 서비스가 agent row에 저장한다.
- 읽기 결과: `services/agents.js:1078–1096`은 terminated 에이전트를 빼고 reportsTo grouping으로 nested reports를 만든다. manager가 active rows에 없으면 root로 보인다. route는 actor별 필터와 lean tree 적용 후 JSON을 반환(`routes/agents.js:3464–3469`). chain-of-command는 visited set과 max50으로 상향 탐색(`services/agents.js:1098–1110`).
- 실행 영향: `services/agent-assignability.js:75–133`은 same company, pending_approval/terminated/unknown status, ancestor cycle/missing/terminated 등 shared work-eligibility 판정을 사용해 work/routine assignment를 거절한다. timer도 조직 invokability를 검사(`services/heartbeat.js:22401–22407`). 조직도가 표시만을 위한 자료가 아니다.
- **정적 한계:** cycle 검사 후 DB update 사이에 전체 company 그래프를 원자적으로 잠그는 근거는 이 읽은 경로에서 미확정이다. 서로 다른 동시 reportsTo 변경의 결과를 보장한다고 쓰지 않는다. @paperclipai/shared eligibility 세부 구현은 별도 배포 의존성이며 여기서는 호출 사실·거절 분기만 확정한다.

## 5. 목표→프로젝트/일감

- 진입: GET/POST company goals, GET/PATCH/DELETE goal(`routes/goals.js:11–85`), company 접근 확인→goalService→activity→JSON.
- 저장: `services/goals.js:29–51`은 goals CRUD를 바로 수행한다. 이 서비스 자체에서는 parent hierarchy DAG/cross-company FK 검사를 볼 수 없다. Zod shared schema/DB constraint는 외부 근거 없이 미확정이다.
- 기본 목표: `services/goals.js:3–25`는 oldest active company root→any company root→any company-level 순서로 선택한다.
- issue 연결: `services/issue-goal-fallback.js:1–6`는 explicit goalId→project goalId(프로젝트가 있는데 목표가 없으면 null)→프로젝트 없으면 company defaultGoalId. 업데이트 `:8–31`은 기존 목표가 fallback 값이면 프로젝트 변경에 따라 이동하고 explicit 목표는 보존한다. `services/issues.js:6691–6695`, `:6894–6915`가 create 때 적용하며 update는 `:7282–7289`. routine execution issue도 routine.goalId와 parentIssueId를 전달한다(`services/routines.js:1508–1525`).
- **Orbit 제안:** 프로젝트 담당 에이전트·일감·상위 목표 관계를 채택할 수 있지만 goal 완료 자체를 검사/merge 승인으로 취급하지 않아야 한다.

## 6. issue checkout·실행 소유권

- 진입: POST `/issues/:id/checkout`(`routes/issues.js:10707`)은 accessible issue/project pause, agent 자기 checkout 등을 검사하고 actor runId로 checkoutRunId를 결정한다. `:10772`에서 서비스 호출. POST release는 `:10819`.
- 저장: `services/issues.js:7600–7658`은 assignable agent, subtree pause hold, terminal run lock 정리, blocker readiness를 확인한다. expectedStatuses와 assignee null/동일 run 소유, execution lock null/동일 run 조건을 UPDATE WHERE에 포함해 assigneeAgentId, checkoutRunId, executionRunId, status in_progress, startedAt을 한 번에 쓴다.
- 결과: 같은 agent/run이 이미 in_progress면 idempotent하게 row 반환(`services/issues.js:7754–7766`), 다른 소유권이면 409 conflict에 현 상태/assignee/run을 제공(`:7768–7774`). stale checkout/execution terminal/missing run takeover 보완 분기 `:7676–7751`도 존재한다.
- 후속 wake: checkout activity 후 board/다른-agent/no-run checkout은 assignment wake를 fire-and-forget한다(`routes/issues.js:10787–10817`). `routes/issues-checkout-wakeup.js:1–10`은 agent가 자기 자신이고 checkoutRunId가 있으면 자기 wake를 만들지 않는다. wake 오류는 warn 후 이미 checkout된 row를 응답한다.
- release: `services/issues.js:7890–7940`은 issue FOR UPDATE 뒤 assignee/run owner(또는 stale run)를 검사해 locks를 지운다. in_progress→todo, unfinished assignee→null; done/cancelled는 assignee 이력을 보존한다. 이것은 git checkout가 아니라 DB의 작업/실행 소유권이다.
- **Orbit 제안:** 조건부 단일 UPDATE와 run 소유권·stale recovery 원리를 가져가되 worktree 후보 tree 고정·중단·권한 계약과 결합해야 한다. checkout 반환을 에이전트 실행 시작 또는 완료로 표시하면 안 된다.

## 7. 루틴·스케줄·공개 트리거

- 진입: routine CRUD/trigger CRUD, POST `/routines/:id/run`(`routes/routines.js:552–577`), POST `/routine-triggers/public/:publicId/fire`(`:578–595`), scheduler `index.js:1370–1378`의 routines.tickScheduledTriggers.
- 수동 실행은 archived routine을 거절하고 assignee/project/trigger를 검증한다(`services/routines.js:2362–2390`). run route 응답 202는 실행 완료가 아니라 routine run row다.
- scheduler: `services/routines.js:2690–2707`은 enabled/non-archived schedule trigger + active routine + nextRunAt<=now를 조회한다. project pause/worktree activation cutoff/activity gate를 적용한다. `:2735–2745`는 원래 nextRunAt와 enabled/archive 상태 조건으로 nextRunAt을 CAS한다. paused/worktree suppressed는 다음 cron tick으로 advancing 후 suppression run만 기록하여 missed firing을 replay하지 않는다(`:2712–2715`, `:2746–2754`). activity quiet도 suppress 기록(`:2756–2774`).
- catch-up: `services/routines.js:26` cap25. enqueue_missed_with_cap일 때 sub-hourly 스케줄은 now 다음 한 tick으로 이동하고, 아니면 cursor를 최대25번 진행하여 dispatch(`:2721–2733`, `:2776–2784`). cron timezone 계산은 한 분씩 최대 `366*24*60*5` 검색한다(`:168–193`). days-of-month와 days-of-week를 AND로 비교한다(`:171–175`); 일반 cron의 다른 의미를 가정하면 안 된다.
- 공개 webhook: JSON object만 수락하고 authorization/signature/timestamp/idempotency header+rawBody를 서비스에 넘긴다(`routes/routines.js:578–595`). 기본 replayWindowSec300, HMAC SHA256(timestamp+'.'+rawBody), timingSafeEqual과 payload 해시 replay key(`services/routines.js:2506–2534`). setupPending은 test receipt만 만들고 routineStarted=false(`:2552–2572`). 앱별 webhook 검증 별도 경로도 있으므로 모든 트리거가 같은 HMAC 방식이라고 쓰지 않는다.
- dispatch/store: `services/routines.js:1356–1409`은 assignee, variable interpolation, project/goal/workspace/description/revision/env 등을 포함한 fingerprint를 만든다. `:1411–1435`은 routine row FOR UPDATE와 idempotency replay 판정을 한다. routineRuns received INSERT(`:1454–1468`)→live issue 존재시 skip/coalesce(`:1477–1505`) 또는 todo issue 생성(goal,parent,originRunId/fingerprint)(`:1508–1530`)→assignment wake(`:1573–1582`)→routine run issue_created/linkedIssueId(`:1583–1595`). concurrencyPolicy는 skip_if_active/coalesce/always_enqueue. open-routine-execution DB constraint 이름으로 unique conflict를 처리하는 분기도 있다(`:1533–1547`).
- failure/result: dispatch 오류는 created issue 정리와 failed routine run/failureReason(`:1597–1614`). later issue done→routine completed, blocked/cancelled→routine failed+transientFailure, 이후 회복 시 issue_created 재개(`:2788–2862`). `:2630–2679`는 linked issue status를 별도로 조회해 run 결과에 함께 제공한다.
- **정적 한계:** routine row transaction 잠금은 명확하지만 issueSvc/heartbeat 인스턴스는 base db에 묶여 있다(`services/routines.js:519–526`). `issueSvc.create` 및 queueIssueAssignmentWakeup은 txDb 대신 그 인스턴스로 호출된다(`:1508`, `:1574`). 따라서 run/issue/wake 모두 하나의 DB 트랜잭션으로 commit된다고 단정할 수 없다. scheduler nextRunAt CAS도 dispatch보다 먼저 별도 저장한다. 실패·프로세스 중단 후 missed firing 재생 보장은 모름이다.

## 8. 실시간 이벤트·WebSocket

- 진입: HTTP upgrade `/api/companies/:companyId/events/ws` 정규식(`realtime/live-events-ws.js:36–45`), company-scoped 연결 승인(`:70–146`). bearer 또는 query token은 agent API key hash+미회수 상태+same company로 검증한다. no token local_trusted는 board context, authenticated mode는 session user membership/instance_admin, cloud actor이면 companyIds를 확인한다.
- 이벤트 전달: `services/live-events.js:1–43`는 process-local EventEmitter와 메모리 nextEventId++로 event를 만들고 company channel과 내부 all-company observer에 동시 발행한다. publishGlobal은 '*' 별도 채널. WS는 연결된 company의 emitter event를 그대로 JSON send한다(`realtime/live-events-ws.js:168–183`). run DB persist와 별개의 알림 경로다.
- timer: `realtime/live-events-ws.js:152–161`은 30초마다 ping, pong 없는 socket terminate; close 때 unsubscribe/map cleanup, wss close 때 interval clear(`:175–190`).
- **관찰:** 이 모듈은 DB event table, cursor replay, Last-Event-ID, 재연결 catch-up, 외부 pubsub를 사용하지 않는다. event id는 restart 시 0부터 다시 시작한다. heartbeat durable event는 별도로 존재(`services/heartbeat-run-events.js:82–100`, `routes/agents.js:6355`).
- **추론:** WS event는 UI cache invalidation/새 조회 신호로 쓰기에 적합하다. Offline receipt와 완료 판단의 authoritative store로 그대로 가져가면 재시작/다중 프로세스/미접속 기간 보장을 잃는다. live-events authorization은 연결 시 company를 검증하지만 이 연결 전 단계의 Host/Origin upgrade admission은 index/middleware 분석과 결합해 판단해야 한다.

## 9. API mount와 heartbeat 외 주요 timer

- `app.js:475–483`은 api Router, boardMutationGuard, health/openapi/cloud/company mount. agent/routine/goal/approval/cost/issue mount는 `:556`, `:576`, `:589`, `:592`, `:605`, `:655`. 전체 api는 `/api`에 mount(`:752`), 나머지 `/api`는 JSON404(`:753–755`). 위 기능 경로의 외부 prefix는 모두 /api다.
- `index.js:660–665`는 scheduler off이면 이 index의 heartbeat 인스턴스가 null이며 decision origin wake도 null로 넘긴다. 그러나 route별 heartbeatService는 별도로 생성되므로 이 코드만으로 demand API 전체가 disabled라고 결론내리면 안 된다.
- `index.js:1511–1522`는 heartbeat scheduler disabled여도 interval을 만들어 external refresh/environment lease cleanup/GitHub poll을 유지한다.
- `app.js:126–127`, `:928–965`: feedback pending export 5초(interval/unref/startup), chat publication reconciliation 1초(interval/unref/startup+event notification). `:984–993`: browser-use reconciliation 3초(interval/unref/startup), import transfer spool sweep interval. `index.js:1524–1537`: configured DB backup interval.
- graceful shutdown: `index.js:1605–1618`은 heartbeat stopped flag, executionControl/heartbeat interval clear와 scheduler idle coordination. `services/heartbeat.js:14201–14215`는 wake promises와 실행 finalizers를 둘 다 drain해 아직 등록되지 않은 wake까지 기다린다. 실제 종료/중단 동작은 실행하지 않았다.

## 10. Orbit에 가져갈 것·다듬을 것

1. 프로젝트 담당 에이전트의 timer/demand 입구를 같은 dispatch 규격으로 수렴시키고 durable wake receipt와 actual run을 분리한다. 설정된 interval·활동 없는 프로젝트 skip·pause/suppression 이유를 사용자 영수증에 넣는다.
2. company/agent/project 비용 scope, 경고→hard-stop→사람 결정→별도 resume 적용을 가져간다. Orbit은 실행 전 소비 예약과 취소 실패/실제 비용 오차를 명확히 정의해야 한다. 단순 approved 상태가 resume/merge 완료라는 암묵적 계약을 만들지 않는다.
3. 목표→프로젝트→일감 연결, reportsTo·조직 건강·agent lifecycle에 따른 assignment 제약을 가져간다. SI/SM에서는 회사 전체 조직만이 아니라 각 고객 프로젝트의 담당 범위를 첫 객체로 둔다.
4. routine revision/env/fingerprint, idempotency, bounded catch-up, skip/coalesce, 실행 issue 연계와 status recovery를 가져간다. 알림이나 UI202를 성공 영수증으로 사용하지 않는다.
5. live WS는 새 authoritative 조회를 유도하는 신호로만 사용하고 receipt는 로컬 DB/파일의 durable id·cursor에 묶는다.
6. 배포본의 Postgres/Drizzle/Express/ws/shared package/plugin/cloud/telemetry/provider·GitHub polling 전체를 Orbit runtime dependency0/offline/no-telemetry 요구에 그대로 복제하지 않는다. 파일/SQLite 등 기존 Orbit 선택 안에서 원리를 재구현해야 한다. goal/routine telemetry conditional call은 `routes/goals.js:39–42`, `services/routines.js:1639–1644`에서 실제로 존재한다.

## 관찰·추론·모름

- **관찰:** 위 entry/store/result 호출·조건·정적 상수·status transition은 shipped JS를 직접 읽어 확인했다.
- **추론:** 예약 없는 비용 합산의 overspend 위험, timer 중첩, live-event durability 한계, 별도 트랜잭션 사이 실패 window, Orbit 적용 제안.
- **모름:** npm 의존성 DB schema/unique/FK와 eligibility exact rule, 설정된 runtime cap 값, 실제 스케줄 오차/분산 중복/WS 재연결, providers의 실제 사용 비용/취소 효력, API 권한/Host/Origin 동작의 동적 결과. 시험을 실행하지 않았다.
