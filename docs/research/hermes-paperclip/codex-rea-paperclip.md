# Paperclip npm 배포본 REA 역분석

분석일: 2026-10-13. 대상: `paperclipai@2026.1012.0`, `@paperclipai/server@2026.1012.0`. 정적 분석 보고서이며 설치·서버 기동·배포 코드 실행·HTTP/DB/WebSocket 접속을 수행하지 않았다. `<orbit>`은 읽기 전용으로 취급했다. 제품 판단의 기준은 이 과제와 함께 제공된 `orbit-brief.md`의 2026-10-13 방향이다.

배포본에서 확인한 중요한 차이는 다음과 같다. 현재 참조 소스와 CLI 소스맵의 86개 파일 내용이 다르며, local Claude/Codex 어댑터의 실행 구현은 별도 npm 의존성이다. 일반 approval의 `approved`는 예산 재개나 Orbit의 merge 적용 완료를 뜻하지 않는다. live WebSocket 이벤트는 프로세스 메모리 알림이며, 별도의 durable run 기록과 구분해야 한다. board-chat의 Claude 자식에는 조건부로 서버 환경 전체가 상속된다. 이 문장들은 실행 결과가 아니라 아래 배포 바이트와 코드 경로의 관찰·추론이다.

## 대상 식별(sha256)

이 보고서에서 `S/`는 `<scratch>/shipped/server/package/dist/`, `U/`는 `<scratch>/shipped/server/package/ui-dist/`, `C/`는 `<scratch>/shipped/paperclipai/package/`, `R/`는 `<scratch>/ref/paperclip/`를 뜻한다. 전체 절대 경로와 개별 파일 SHA-256은 `artifact-inventory.json`(원본 분석 폴더, 저장소에 싣지 않음)에 있다. 아래 directory digest는 REA가 반환한 원래 입력의 `root_artifact_sha256`이다. 보조 인벤토리의 `manifest_sha256`은 명시된 별도 JSON 해시 규격이므로 REA digest와 비교하여 같아야 한다고 요구하지 않는다.

| 대상 | SHA-256 | 전체 파일 수 | 전체 byte 수 | 근거 |
| --- | --- | --- | --- | --- |
| server 원래 입력 | cd06c5b0168a88626d28b600a4d6d3abbaae7e824a4d5eea4a41782119532ee6 | 5499 | 102431096 | E-S |
| ui 원래 입력 | bf983d1defc3438cc60abc9ec8fdb6ef881487fff7622184a5bc1d1562587b4e | 429 | 17613093 | E-U |
| cli 원래 입력 | e9520aa5305f1ff270da6948aa71df8807ad73ee298c85380198c6f50e6af02f | 5 | 8678777 | E-C |
| CLI dist/index.js | dfffab3c12e6ab6169b5e2fc1427168c98180b77a2bf5fc5fdf7e11c044289b8 | 1 | 2836733 | C/ 바이트 |
| CLI dist/index.js.map | 7ef75486411357f02a72d45ea981774a34c68801a9fdb7ec36cc26989ab38931 | 1 | 5803887 | C/ 바이트 |

두 package.json은 버전 `2026.1012.0`, ESM, Node `>=24.11.0`을 선언한다. 서버 `S/build-info.json`의 commit은 `bba6a45f0d364cfd962ac59b3bdf2426a8222adb`이다. 참조 저장소의 현재 HEAD는 `4b958ecbd8f33a7782fe6f29ec825f80f636b833`, `R/server/package.json`의 버전은 `0.3.1`이다. 버전 문자열과 build stamp는 배포 파일의 선언을 관찰한 것이며 npm registry 서명이나 원래 tarball 무결성의 독립 검증은 아니다.

### 분석 범위와 회수한 부분 근거

요구된 원래 `dist`와 `ui-dist`에 `analyze_javascript_application(detail:"summary", max_heap_mb:4096)`를 각각 직접 호출했다. 두 초기 MCP 응답은 300초 client timeout이었다. 즉시 ledger를 조회했을 때는 CLI만 있었으나, 이후 같은 세션에 원래 두 입력의 분석 record가 보존됐다. 이를 `get_evidence_bundle(detail:"summary")`로 발견하고, 반복 분석 없이 `inspect_analysis_view`로 회수했다. 원래 서버·UI의 parent는 **E-S, E-U**이다. 보존된 graph는 둘 다 partial이며 timeout이 사라졌다고 complete로 바꾸지 않았다.

그 사이 필요한 배포 JS 26개를 내용 변경 없이 `reports/rea-focus/{core,api,process}`에 복사해 범위를 좁혔다. 복사본과 원본의 SHA-256 일치는 `rea-focus/provenance.json`(원본 분석 폴더, 저장소에 싣지 않음)에 기록했다. 이 부분 집합에서 빠진 import는 원래 배포본의 누락으로 해석하지 않는다. 큰 UI chunk 세 개의 제한 분석도 timeout 부분 근거 E-UP를 남겼다. UI request helper는 원본의 UTF-8 byte range `129525,132370)`를 그대로 추출했으며 [별도 provenance(`rea-focus/ui-snippets/provenance.json`, 원본 분석 폴더 — 저장소에 싣지 않음)에 원본 digest·범위를 기록했다. 주변 binding이 없는 excerpt를 전체 앱의 실행 증거로 사용하지 않았다.

| 근거 | relevant files | REA parsed JS 집계 | application | semantic | app unknown | semantic unknown |
| --- | --- | --- | --- | --- | --- | --- |
| E-S | 5484 | 2742 | partial | partial | 5258 | 38116 |
| E-U | 276 | 274 | partial | partial | 519 | 8766 |
| E-C | 3 | 1 | complete | partial | 0 | 90220 |
| E-K | 12 | 12 | partial | partial | 2 | 10781 |
| E-A | 8 | 8 | partial | partial | 2 | 4931 |
| E-P | 6 | 6 | complete | unknown | 0 | 1520 |
| E-UP | 3 | 1 | partial | partial | 3 | 36 |
| E-UH | 2 | 1 | complete | unknown | 0 | 214 |

원래 서버 module view는 6,207개, UI는 464개다. 각각 offset 0/64의 64개 페이지를 읽었고, 좁힌 core 883개·api 711개·process 176개 module identities는 cursor 끝까지 읽었다. asset, export binding, source-map source를 구분하고 실제 반환된 node ID를 선택해 item을 조회했다. 같은 파일 경로의 모든 node가 같은 역할은 아니다. CLI는 application inventory complete지만 semantic graph는 100,000 node ceiling으로 partial이며 unknown 90,220개다. source-map의 `source-module`은 generated callable과 다르다.

## API 표면

### 요청 관계와 라우트 목록의 증거 수준

REA request 관계는 `fetch`·WebSocket·node:http/https 구문과 지역 response consumer를 복원한다. Express router registration 전체나 minified API wrapper→동적 URL→fetch의 완전한 연결을 보장하지 않는다. 원래 E-S/E-U의 request family와 작은 request-helper E-UH에서 실제 보존된 관계를 추출했다. 해당 원본 Evidence ID, relation ID, node properties, source range는 `rea-relation-extract.json`(원본 분석 폴더, 저장소에 싣지 않음)에 있다.

| 근거 | retained request 관계 | request unknown | 보존 request node 위치 | endpoint 속성 |
| --- | --- | --- | --- | --- |
| E-S | 4 | 2631 | adapters/codex-models.js | None |
| E-U | 1 | 266 | sw.js | None |
| E-UH | 3 | 1 | request-helper.js | None |

따라서 이 보고서는 **REA request 관계만으로 API 전체 대조를 완료했다고 주장하지 않는다**. `unk_b1da96cfb5558d7d129c438bf105e7964c8c97e208ea2275e915236f9c890e8f`를 open으로 남겼다. 다음 목록은 배포 JS의 router·mount·literal wrapper 호출을 별도로 읽고 추출한 보조 목록이다. 런타임 요청 캡처가 아니다.

API 전체 목록(`api-surface-appendix.md`, 원본 분석 폴더 — 저장소에 싣지 않음)은 직접 literal 선언 917개와 built UI wrapper 호출 후보 646개를 메서드·경로·용도(라우트 모듈 영역)·파일/행 또는 UTF-8 offset까지 수록한다. `api-surface.json`(원본 분석 폴더, 저장소에 싣지 않음)은 기계 판독 원본이다. 정적 직접 mount가 해석된 선언은 916개이고 1개는 이 추출기에서 mount 미해결이다. 동적 메서드·공유 상수·URL builder·추가 WebSocket ingress·외부 auth handler 등은 이 숫자에 완전히 포함되지 않는다. query를 제거하고 경로 parameter만 정규화한 첫 대조는 610개 일치·36개 미해결이다. 이 숫자는 전체 API 수, 실제 호출 횟수, 제품 결함 수가 아니다.

`S/app.js:475–483,556–605,655,752–755`에서 대부분의 업무 router가 `/api`에 mount되고 나머지 `/api`는 JSON 404로 끝난다. company router는 추가 `/companies` prefix를 갖는다. `/api/auth`와 protocol ingress에는 별도 mount/위임이 있다.

| 외부 경로(대표) | 메서드 | 용도·진입 | 배포 근거 |
|---|---|---|---|
| `/api/agents/:id/wakeup` | POST | wake 접수·큐잉 | `S/routes/agents.js:5241` |
| `/api/agents/:id/heartbeat/invoke` | POST | legacy on-demand wake | `S/routes/agents.js:5247` |
| `/api/heartbeat-runs/:runId` | GET | 실행 기록 단건 | `S/routes/agents.js:5971` |
| `/api/heartbeat-runs/:runId/events`, `/log` | GET | durable 실행 이벤트·로그 조회 | `S/routes/agents.js:6355,6372` |
| `/api/companies/:companyId/cost-events` | POST | 사용 비용 보고 | `S/routes/costs.js:82` |
| `/api/companies/:companyId/finance-events` | POST | 재무 이벤트 입력 | `S/routes/costs.js:106` |
| `/api/companies/:companyId/costs/summary`, `by-agent`, `by-provider` 등 | GET | 비용 집계 | `S/routes/costs.js:132–197` |
| `/api/companies/:companyId/budgets/overview`, `/budgets/policies` | GET, POST | scope 예산 조회·정책 설정 | `S/routes/costs.js:247,255` |
| `/api/companies/:companyId/budget-incidents/:incidentId/resolve` | POST | 한도 인상·재개 또는 incident dismiss | `S/routes/costs.js:262` |
| `/api/companies/:companyId/approvals` | GET/POST | 승인 목록·생성 | `S/routes/approvals.js:167,185` |
| `/api/approvals/:id/approve`, `reject`, `request-revision`, `resubmit` | POST | 승인 상태기계 | `S/routes/approvals.js:241,348,380,400` |
| `/api/companies/:companyId/org`, `org.svg`, `org.png` | GET | 조직도 결과 | `S/routes/agents.js:3464–3482` |
| `/api/companies/:companyId/goals`, `/api/goals/:id` | GET/POST, GET/PATCH/DELETE | 목표 CRUD | `S/routes/goals.js:11–85` |
| `/api/issues/:id/checkout`, `/release` | POST | 작업/run 소유권 획득·해제 | `S/routes/issues.js:10707,10819` |
| `/api/routines/:id/run` | POST | routine 실행 접수(202) | `S/routes/routines.js:552` |
| `/api/routine-triggers/public/:publicId/fire` | POST | 공개 webhook trigger | `S/routes/routines.js:578` |
| `/api/companies/:companyId/events/ws` | WebSocket upgrade | 회사 live event 구독 | `S/realtime/live-events-ws.js:36–45` |
| `/api/runner/v1/connect/:runId` | WebSocket upgrade | UUID run의 등록된 PRP authority로 연결 위임 | `S/realtime/runner-prp-ws.js:3,34–55` |
| `/api/environment-custom-image-setup-sessions/:setupSessionId/terminal/ws` | WebSocket upgrade | custom-image 설정 terminal; terminalSessionId/cols/rows query | `S/realtime/environment-custom-image-terminal-ws.js:38–45,533–569` |

위 세 WebSocket 서버 setup 호출은 `S/index.js:742–746`에서 확인했다. runner PRP는 일반 UI 조회와 다른 native-runner 통신 경로이며, 등록 여부와 UUID 검사 뒤 authority에 위임한다. custom-image terminal은 `S/routes/environments.js:696`에서 발급하는 websocketPath를 UI가 사용한다. `S/realtime/runner-prp-outbound.js`는 outbound client이므로 서버 ingress 목록과 구분했다. dev mode의 Vite HMR 별도 listener와 static managed-mode 426 placeholder는 `S/app.js:812–850`의 조건부 경로이며, 업무 REST/WebSocket 완료 증거가 아니다.

### UI↔서버 차이 검토

미일치 후보를 그대로 서버 누락으로 쓰지 않았다. [수동 대조 근거](api-mismatch-notes.md)에 정적 query·동적 method·상수·builder를 해석한 결과가 있다.

| 첫 미일치/오해 후보 | 실제 배포본에서 확인한 내용 | 결론 |
|---|---|---|
| company chats GET/POST | `router[method]`, method 목록 `[get,post]`, `S/routes/issues.js:12394–12424` | regex에서 빠진 동적 등록, API 부재 아님 |
| runtime-commands/repair POST | `S/routes/execution-workspaces.js:909`의 `:action` route와 repair 분기 | parameter route가 받음 |
| companies/import POST | `S/routes/company-import-paths.js:1`의 `/import` 상수, `S/routes/companies.js:578`, `S/app.js:483` | 상수 registration, API 부재 아님 |
| plugins DELETE의 두 번째 interpolation | `?purge=true` query, `S/routes/plugins.js:1537`의 DELETE | URL query를 path로 잘못 본 후보 |
| costs 등의 끝 `{param}` | 조건부 query suffix를 lexical extractor가 parameter처럼 남김 | 해당 raw_argument를 확인해야 함; 서버 누락 증거 아님 |

후속으로 미일치 후보 **36개 전부**의 local URL helper·상수·등록 방식을 읽어 `api-comparison-resolutions.json`(원본 분석 폴더, 저장소에 싣지 않음)에 file+UTF-8 offset별 근거를 기록했다. 분류는 query suffix 25개, shared constant 8개, dynamic method 2개, 조건부 서버 route 1개다. 그중 31개는 제공 서버의 local/literal 경로로 대응되고, transfer 5개는 별도 `@paperclipai/shared@2026.1012.0` binding 값에 조건부다. 서버의 exact-version dependency, 같은 버전 CLI의 `/import/transfers` initializer(`C/dist/index.js:56456`), built UI 상수를 근거로 한 정적 추론이며 외부 패키지 resolve를 실행해 확인한 사실은 아니다. 첫 610개와 이 36개로 **646개 lexical 호출 후보의 대응 근거를 설명했으며**, 아직 분류하지 못한 이 후보는 0개다. REA request 그래프 전체 복원이나 모든 실제 UI 요청·권한·응답의 동등성은 여전히 미확정이다.

UI에 없는 것으로 잘못 읽기 쉬운 checkout도 `U/assets/router-ByYbJGEF.js:15`, UTF-8 offset 65841에 wrapper가 있다. 그러나 `.checkout(` direct component 호출은 확인하지 못했으므로 **wrapper 구현 존재**와 **실제 UI 도달 가능성**을 분리한다. heartbeat invoke는 `U/assets/agents-Cf2S6arr.js:1`의 builder wrapper와 `U/assets/index-xCoSuYwt.js:441`, offset 2650759/2651350의 실제 component 호출식까지 존재한다.

서버 반대쪽 예로 cost-events POST와 공개 routine webhook은 273개 built asset JS의 해당 path token 검색에서 UI 대응 호출이 관찰되지 않았다. finance-events는 UI GET wrapper는 있으나 POST 호출식은 관찰되지 않았다. 이는 에이전트·외부 호출용 API가 UI보다 넓다는 정적 예이며 dead route 판정이 아니다. 동적 URL 구성, plugin, service worker, 외부 client는 이 음성 검색 범위 밖이다. 확인된 대표 미일치 후보에서는 서버 API 부재를 확정하지 않았으며, 전체 동등성은 미확정이다.

## 기능별 흐름(하트비트·예산·승인·조직도·목표·일감 checkout·루틴)

이 절의 E-*는 module/import/containment trace 근거이고, 각 CRUD·분기·호출 순서는 표시한 **원래 배포 JS의 행을 직접 읽은 정적 관찰**이다. REA가 모든 진입→DB→결과 edge를 복원했다는 의미는 아니다. broad module trace가 sibling/import를 따라간 것을 모두 해당 기능의 실행 참여자로 취급하지 않았다. 자세한 분기와 근거는 [feature-flow-notes.md](feature-flow-notes.md)에 있다.

### 하트비트·wakeup [T-H, T-W]

route 또는 timer → `trackWakeup/enqueueWakeup` → `agentWakeupRequests`와 `heartbeatRuns` queued row → queue claim → `adapter.execute` → terminal run·wake receipt·runtime usage/cost이다. issue가 있는 큐와 없는 큐 모두 두 레코드를 만들고 연결한다(`S/services/heartbeat.js:21163–21265,21426–21483`). commit 뒤 live `heartbeat.run.queued`를 발행하고 `startNextQueuedRunForAgent`를 부른다. 실행 전 claim은 상태·budget·일별 cap을 다시 검사한다(`:12068–12099,14066–14192`).

실행 context에는 runId, agent, runtime, runtimeConfig, executionTarget, remote transport, MCP/tools 및 log/meta/event callback이 전달된다(`:18213–18235`). 결과는 running 상태 CAS로 finishedAt/error/exitCode/signal/usage/result/session/log hash를 쓰며 이미 이긴 다른 terminal 상태를 덮어쓰지 않는다(`:18724–18795`). 비용·token 누계와 별도 cost event는 후속 경로다(`:14010–14038,19029`). queued 응답·실행 시작·실행 성공은 서로 다른 상태다.

인스턴스 scheduler는 기본 enabled, interval `max(10000, Number(HEARTBEAT_SCHEDULER_INTERVAL_MS)||30000)`이다(`S/config.js:242–243`). 개별 agent는 heartbeat enabled 기본 false·intervalSec 기본 0이고, demand는 기본 true다(`S/services/heartbeat.js:11677–11695`, `S/services/heartbeat-policy.js:2–8`). 따라서 기본 scheduler ON은 모든 agent의 주기 실행 ON이 아니다. `setInterval(...).unref()`에서 warm standby와 scheduling suppression을 확인한다(`S/index.js:929–934,1331–1354`).

`tickTimers`는 active 회사·invokable agent만 보고 `lastHeartbeatAt ?? createdAt`의 elapsed를 계산한 뒤 조건부 UPDATE RETURNING으로 도래 시각을 claim한다(`S/services/heartbeat.js:11815–11828,22383–22448`). demand/wake gate·actionable-work·manualUserWake actor 검증과 책임 사용자 해석도 있다(`:19755–19797,20113–20175`). UTC 일별 run/cost cap은 선택 설정이다. timer callback은 promise를 기다리지 않는 구조여서 tick 중첩 가능성은 **추론**이다. CAS 뒤 별도 enqueue 실패, 프로세스 Map 기반 agent start lock, 분산 실행의 실효성은 실행 검증하지 않았다.

### 비용·예산 [T-C, T-B]

POST cost event 또는 adapter 결과 → `costEvents` INSERT → UTC 월 agent/company 합계 → spentMonthlyCents cache → active company/agent/project budget 평가 → soft incident 또는 hard incident·pending approval·pause·cancel hook이다(`S/services/costs.js:42–83`, `S/services/budgets.js:97–116,150–191,294–326,524–581`). billed_cents 기준이고 scope별 UTC month/lifetime 정책이다. 기본 warning 80%, hardStopEnabled true이며 amount<=0은 threshold 평가하지 않는다(`:441–442,524–542`).

wakeup 접수와 queued run claim에서 두 번 admission 검사한다(`S/services/heartbeat.js:20127–20138,12084–12099`). 관찰된 설계는 기록된 지출을 조회하는 모델이다. 실행 전 소비 예약·원자적 잔액 차감의 근거는 이 기능 경로에서 보지 못했다. 비용 보고 지연에 따른 초과 지출 가능성은 **추론**이고, 실제 초과 금액·취소 효력은 **모름**이다. cost insert→집계→cache→평가는 하나의 트랜잭션으로 묶인 코드가 아니다. 외부 DB schema 없이 incident 중복 결함으로 단정하지 않는다.

incident resolve의 `raise_budget_and_resume`은 `newAmount > currentObserved`를 요구하고 policy/월 한도 갱신 → budget pause만 resume → incident resolved → approval approved로 간다(`S/services/budgets.js:712–749`). dismiss는 resume하지 않는다(`:751–760`). 일반 approval API의 approved만으로 이 적용이 발생하지 않는다.

### 승인 [T-A]

생성 pending → approve/reject 또는 request-revision → revision_requested → resubmit pending이다. `services/approvals.js:37–65`는 pending/revision_requested의 status CAS를 수행하며 이미 같은 target이면 applied=false, 반대 resolved outcome이면 거절한다. approve/reject는 board actor 진입이다(`S/routes/approvals.js:241–242,348–349`).

approve의 concrete side effect는 `hire_agent`에서 pending agent 활성화 또는 신규 idle agent 생성·양수 월 예산 정책 생성이다(`S/services/approvals.js:109–160`). reject는 pending agent terminate(`:173–184`). 일반 update로 승인 전 agent를 활성화하지 못하게 막는다(`S/services/agents.js:524–544`). route는 approval commit 뒤 requesting agent와 linked issue를 wake하며 wake 실패를 기록하는 분기가 있다(`S/routes/approvals.js:249–345`). 승인 저장 성공은 후속 wake/실행 성공이 아니다.

이 일반 approval 경로에서 Orbit의 repo identity/base/head/tree/policy digest·만료·접수/적용·merge 관찰 계약은 확인하지 못했다. 제품에 별도 merge 관련 기능이 없다는 주장도 하지 않는다. 검토한 approval 상태를 Orbit merge 승인으로 대체하는 것은 근거가 없다.

### 조직도·reportsTo [T-O]

agent create/update → manager의 same company·자기 참조·상향 cycle 검사 → agent row의 reportsTo 저장 → 조직도 grouping/JSON·SVG·PNG다(`S/services/agents.js:307–327,540–544,1078–1110`, `S/routes/agents.js:3464–3482`). terminated agent는 tree에서 빠지고 현재 목록에 manager가 없으면 root로 표시된다. chain-of-command는 visited set과 최대50을 사용한다.

조직은 표시 전용이 아니다. assignment와 timer가 조직/lifecycle 건강을 확인한다(`S/services/agent-assignability.js:75–133`, `S/services/heartbeat.js:22401–22407`). 그러나 shared eligibility의 정확한 구현과 동시 reportsTo 변경의 전역 cycle 방지는 제공된 외부 의존성·DB 증거 없이는 확정할 수 없다.

### 목표 [T-G]

company-scoped goal route → goals CRUD → activity/JSON이며, oldest active company root 등의 순서로 기본 목표를 고른다(`S/routes/goals.js:11–85`, `S/services/goals.js:3–51`). issue는 explicit goalId → project goalId → 프로젝트가 없으면 company default goal 순서다. 프로젝트에 목표가 없으면 null이 될 수 있으며 프로젝트 변경 시 fallback 목표만 이동하고 explicit 목표는 보존한다(`S/services/issue-goal-fallback.js:1–31`, `S/services/issues.js:6691–6695,6894–6915,7282–7289`). routine도 goalId와 parentIssueId를 실행 issue에 전달한다.

goal CRUD 서비스만으로 목표 hierarchy DAG나 cross-company FK 검증 전체를 확정하지 않는다. goal 완료는 검사·merge 승인 증거가 아니다.

### issue checkout [T-I]

route의 접근·project pause·agent 자기 checkout 검증 → expected status와 assignee/run/execution lock을 WHERE에 둔 단일 UPDATE → in_progress·소유권·startedAt → activity·조건부 assignment wake다(`S/routes/issues.js:10707–10817`, `S/services/issues.js:7600–7658`). 같은 agent/run의 재호출은 idempotent하고 다른 소유권은 현 상태와 run을 포함한 409다. terminal/missing stale run takeover 보완도 존재한다(`:7676–7774`).

자기 agent가 runId를 갖고 checkout하면 자기 wake를 만들지 않는다(`S/routes/issues-checkout-wakeup.js:1–10`). 후속 wake 실패는 이미 성공한 checkout을 되돌렸다는 뜻이 아니다. release는 FOR UPDATE 후 소유권/stale run 확인, locks 해제, in_progress→todo이며 done/cancelled의 assignee 이력은 보존한다(`S/services/issues.js:7890–7940`). 여기의 checkout은 DB 작업 소유권이며 git worktree checkout과 다르다.

### 루틴·스케줄 [T-R]

CRUD·수동 run·public webhook·scheduler → trigger admission → routine run/idempotency → skip/coalesce 또는 execution issue 생성(goal/project/revision/env/fingerprint) → assignment wake → linked issue의 후속 상태로 routine 결과 갱신이다(`S/routes/routines.js:552–595`, `S/services/routines.js:1356–1614,2630–2679,2788–2862`). route의 202는 접수이고 완료가 아니다. concurrencyPolicy는 skip_if_active/coalesce/always_enqueue다.

scheduler는 heartbeat interval을 사용한다(`S/index.js:1370–1378`). enabled/non-archived schedule + active routine + nextRunAt<=now를 읽고 원래 nextRunAt 조건 CAS로 전진시킨다. pause/worktree suppression은 missed firing을 그대로 replay하지 않는다. quiet 활동 gate도 suppression 기록을 남긴다. `enqueue_missed_with_cap`은 최대25이고 sub-hourly schedule은 다음 한 tick으로 이동하는 분기가 있다(`S/services/routines.js:26,2690–2786`). timezone cron은 한 분씩 제한 검색하며 day-of-month와 day-of-week를 AND로 비교한다(`:168–193`). 다른 cron 제품의 의미를 가정하지 않는다.

일반 공개 trigger는 timestamp+rawBody HMAC SHA256, timingSafeEqual, 기본 replayWindowSec300, payload hash replay key를 사용하며 setupPending은 test receipt만 남기고 routineStarted=false다(`S/services/routines.js:2506–2572`). 앱별 별도 검증 경로가 있으므로 모든 webhook이 같은 방식은 아니다.

routine row FOR UPDATE는 있으나 issueSvc/heartbeat는 base db 인스턴스이고 nextRunAt CAS도 dispatch 전에 별도로 저장된다(`S/services/routines.js:519–526,1411–1435,1508,1574,2735–2745`). run·issue·wake가 전부 하나의 트랜잭션으로 commit된다고 쓰지 않는다. 프로세스 중단 후 전체 missed firing 복구 보장은 **모름**이다.

### WebSocket·live events [T-L]

회사 경로 upgrade → token/session/local-trusted company authorization → 회사 EventEmitter 구독 → JSON send다(`S/realtime/live-events-ws.js:36–45,70–146,168–190`). 30초 ping/pong, 응답 없는 socket terminate, close 때 unsubscribe, 서버 close 때 interval clear다(`:152–161,175–190`).

`S/services/live-events.js:1–43`는 메모리 EventEmitter와 nextEventId++를 사용한다. 이 모듈에서는 DB replay/cursor/외부 pubsub를 관찰하지 않았다. heartbeat durable event table과 조회 경로는 별개다(`S/services/heartbeat-run-events.js:82–100`, `S/routes/agents.js:6355`). restart·다중 프로세스·미접속 기간의 전달 보장은 이 WS 모듈에서 확정할 수 없다. Orbit에서는 authoritative receipt를 다시 조회하게 하는 신호로 사용하는 설계가 적합하다는 **제안**이다.

## 어댑터 프로세스 실행

### 외부 local 어댑터 경계 [E-P, T-X]

`S/adapters/registry.js:5–8,127–156,200–229`는 Claude/Codex execute를 `@paperclipai/adapter-claude-local/server`, `@paperclipai/adapter-codex-local/server`에서 import한다. `S/adapters/utils.js:2–25,48–53`의 runChildProcess는 외부 adapter-utils에 위임한다. package.json의 dependencies에는 있지만 bundleDependencies에는 없다. 제공된 이 두 unpacked npm artifact만으로 해당 패키지의 생성 JS 실행 구현이 완성되지 않는다.

generic process adapter는 config.command/args/cwd, 문자열 env, forbidden key 제외, runtime Paperclip 키, run ID/API_KEY authToken을 전달한다(`S/adapters/process/execute.js:7–37,66–68`). instructions는 0600 임시 JSON과 env 경로를 사용하고 finally 삭제한다(`:54–72`). 여기서 external helper의 실제 stdio·host env sanitizer·kill 세부 동작은 **모름**이다. 코드 주석의 sanitizer 설명을 구현 증거로 승격하지 않았다.

CLI 소스맵에는 adapter-utils server-utils.ts의 sourceContent가 있지만 generated CLI JS에서 runChildProcess/sanitizeInheritedPaperclipEnv 이름이 관찰되지 않았다. 그 source-module trace는 1 node·0 edge다(E-CS). 이름 검색과 source-map provenance만으로 모든 minified 코드에 실행 구현이 없다고 증명하지 않으며, 반대로 sourceContent가 들어 있다는 이유로 실행한다고 주장하지 않는다.

### 제공 JS에서 실제로 관찰한 spawn 경계

| 경로 | argv·cwd·stdio·env의 정적 관찰 | 한계 |
|---|---|---|
| board-chat Claude | `claude -p - --output-format stream-json --include-partial-messages --verbose --append-system-prompt <systemPrompt> --model sonnet --dangerously-skip-permissions`; cwd `/tmp`; stdin/out/err pipe; prompt stdin 후 end; 120초 SIGTERM | feature flag·company 접근 조건부; 일반 claude_local adapter와 다른 경로 |
| vendored Codex app server | 기본 `codex app-server`, 지정 cwd, pipe stdio, Unix process group; default environment는 allowlist+GitHub projection | options.environment 직접 입력이 default sanitizer를 대체; 외부 local adapter의 동작과 같다고 단정하지 않음 |
| active native runner | connect/listen, state/run/session/turn/item/lease ID, binary version/digest, runtime/reconnect/lifecycle/idle 제한 및 선택 sidecar/proxy; bootstrap ticket과 제한 env; diagnosticsDirectory이면 stdio ignore, 아니면 pipe; Unix detached/unref | 실제 native binary 내부의 재전달·환경·취소 효과는 정적 JS만으로 미확정 |

근거: `S/routes/board-chat.js:81–90,188–227,350–352`; `S/vendor/paperclip-runner/drivers/codex/app-server-transport.js:119–167,264–269`; `S/vendor/paperclip-runner/control-plane/durable-prp-control-plane.js:2468–2692`.

active native input은 `S/services/native-runtime/native-session-executor.js:369–408`의 host 14개 allowlist와 configured env, heartbeat의 runtime MCP URL/token을 거쳐 runnerEnvironment로 전달된다(`S/services/heartbeat.js:18075–18091`). 별도 `native-codex-runner.js:263–282`의 raw spawn helper는 전체 process.env를 상속하지만 현재 서버 소비자는 이 파일에서 binary resolver만 import하므로 이를 정상 native 실행 경로라고 쓰지 않는다. 제공 `bin/paperclip-runnerd`는 36,987,800 byte ELF64 little-endian이고 해당 bin 디렉터리의 .exe는 관찰되지 않았다. Windows에서 실행 가능하다는 검증은 수행하지 않았다.

## 비밀·환경변수

### 비밀 저장→실행 projection→로그 마스킹

local_encrypted는 환경 또는 key 파일의 master key를 사용하고 필요 시 randomBytes(32)·0600 파일을 생성한다. AES-256-GCM, 12-byte IV, tag/ciphertext 저장 후 resolveVersion에서 복호화한다(`S/secrets/local-encrypted-provider.js:6–61,168–195,241–244`). provider registry는 실제 AWS 구현과 GCP/Vault stub을 구분한다(`S/secrets/provider-registry.js:1–10`, `S/secrets/external-stub-providers.js:50–70`).

company·scope·active version을 확인하고, **bindingContext가 있으면** consumer/configPath와 low-trust allowedBindingIds를 검증한다. context가 없으면 이 binding 검사는 생략된다. strictMode는 sensitive key의 plain nonempty 저장을 제한한다(`S/services/secrets.js:687–713,845–885,1285–1314`). 실행 직전 secret_ref/user_secret_ref는 plaintext env로 해석되어 runtimeConfig에 들어가 adapter에 전달되고 secretKeys/manifest는 추적에 사용한다(`:4148–4233,4291`, `S/services/heartbeat.js:1010–1080,17749–17761,18215–18223`). legacy local adapter에 사용할 authToken은 비밀 manifest와 별개로 생성하는 agent JWT다(`S/services/heartbeat.js:17749–17752,18281`). metadata의 secretKeys 해당 값을 마스킹하고, run redaction은 registry의 암호화 비밀을 복호화해 반환 문자열을 치환하고 registry 필드를 응답에서 제거한다. registry 자체는 암호화 material을 contextSnapshot에 저장한다(`S/services/heartbeat.js:16978–16991`, `S/services/run-secret-redaction.js:27–55,70–92,117–120`). **로그 마스킹은 자식 환경 전달 차단과 별개다.**

### 자식에게 비밀이 넘어가는가

board-chat은 `env:{...process.env,PAPERCLIP_API_URL,PAPERCLIP_COMPANY_ID}`다(`S/routes/board-chat.js:214–218`, E-P). 두 키 외의 host 환경을 지우는 코드가 이 spawn 옵션에는 없다. feature가 켜지고 서버 환경에 DB/JWT/master/provider secret이 있다면 같은 값이 Claude 자식에 전달될 수 있다는 **정적 추론**이다. 실제 환경 값·자식 실행·외부 유출은 관찰하지 않았다.

active native 경로는 platform allowlist와 explicitSource provider credential allowlist를 사용한다. vendored GitHub projection은 GH_TOKEN/GITHUB_TOKEN·enterprise token·askpass/socket/broker·bounded GIT_CONFIG_KEY_/VALUE_ 등 필요한 credential도 넘긴다(`S/vendor/paperclip-runner/github-credential-environment.js:1–33,50–70`). 따라서 allowlist가 있다는 것과 비밀을 하나도 넘기지 않는다는 것은 다르다. 외부 local adapters의 sanitizer는 `unk_cdb3b6f72ec13e19f3c335550a78a8257aabd0063fa71d2284224a58fdd5837e`에 open으로 기록했다.

### process.env literal 이름 목록

`process-env-inventory.json`(원본 분석 폴더, 저장소에 싣지 않음)은 generated JS에서 lexical 후보를 수집했다. 원래 집계는 서버 앱 795개 파일/175개 이름/275개 후보, vendor 303개 파일/22개 이름/38개 후보, CLI 1개 파일/101개 이름/217개 후보다. `*.test.js`, `__tests__`, source-map source는 제외했다. 쓰기·bundled dependency·문자열 내부 텍스트도 후보에 섞일 수 있어 AST 확정 환경 읽기 목록이 아니다. 범위 간 중복이 있으므로 합산을 unique name 수로 쓰지 않는다. 실제 값은 수집하지 않았다.

vendor 38개 context를 수동 검토해 `$` 10건을 generated template의 `process.env.${CONSTANT}` 오탐으로 제외하고, `PAPERCLIP_ACPX_NATIVE_GUARDED` 1건은 생성될 자식 JS 문자열로 재분류했다. 포함 모듈 표현은 20개 이름/27개 후보이고 자식 코드 문자열 1개 이름/1건은 별도다. 아래 vendor 목록은 이 정정 결과이며 demo/mock의 도달 가능성을 뜻하지 않는다. 서버 175개·CLI 101개는 lexical 후보를 유지했다. 원래 집계·오탐 위치·수동 검토 범위는 `process-env-inventory-corrections.json`(원본 분석 폴더, 저장소에 싣지 않음)에 보존했다.

### server_application (175 lexical 후보 이름)

`AWS_ACCESS_KEY_ID`, `AWS_CONFIG_FILE`, `AWS_CONTAINER_CREDENTIALS_FULL_URI`, `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`, `AWS_DEFAULT_REGION`, `AWS_PROFILE`
`AWS_REGION`, `AWS_ROLE_ARN`, `AWS_SECRET_ACCESS_KEY`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_WEB_IDENTITY_TOKEN_FILE`, `BETTER_AUTH_BASE_URL`
`BETTER_AUTH_SECRET`, `BETTER_AUTH_TRUSTED_ORIGINS`, `BETTER_AUTH_URL`, `CLAUDE_HOME`, `CLAUDE_LOGIN_EDGE_TLS_TERMINATED`, `CLAUDE_LOGIN_TRUSTED_PROXIES`
`DATABASE_MIGRATION_URL`, `DATABASE_URL`, `HEARTBEAT_SCHEDULER_ENABLED`, `HEARTBEAT_SCHEDULER_INTERVAL_MS`, `HOME`, `HOST`
`HOSTNAME`, `LOGNAME`, `NODE_ENV`, `NODE_PATH`, `NOTIFY_SOCKET`, `OPENAI_API_KEY`
`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_SERVICE_NAME`, `OTEL_SERVICE_VERSION`, `PAPERCLIP_ADAPTER_MODELS`, `PAPERCLIP_AGENT_JWT_AUDIENCE`
`PAPERCLIP_AGENT_JWT_DISABLE_LEGACY_FALLBACK`, `PAPERCLIP_AGENT_JWT_ISSUER`, `PAPERCLIP_AGENT_JWT_SECRET`, `PAPERCLIP_AGENT_JWT_TTL_SECONDS`, `PAPERCLIP_ALLOWED_ATTACHMENT_TYPES`, `PAPERCLIP_ALLOWED_HOSTNAMES`
`PAPERCLIP_ANNOUNCEMENTS_ENABLED`, `PAPERCLIP_ANNOUNCEMENTS_FEED_URL`, `PAPERCLIP_API_URL`, `PAPERCLIP_ATTACHMENT_MAX_BYTES`, `PAPERCLIP_AUTH_BASE_URL_MODE`, `PAPERCLIP_AUTH_DISABLE_SIGN_UP`
`PAPERCLIP_AUTH_PUBLIC_BASE_URL`, `PAPERCLIP_AUTH_RATE_LIMIT_ENABLED`, `PAPERCLIP_BIND`, `PAPERCLIP_BIND_HOST`, `PAPERCLIP_BUILD_COMMIT`, `PAPERCLIP_BUILD_VERSION`
`PAPERCLIP_CHAT_WEBHOOK_PUBLIC_URL`, `PAPERCLIP_CLOUD_API_ORIGIN`, `PAPERCLIP_CLOUD_TENANT_SERVER_TOKEN`, `PAPERCLIP_CONFIG`, `PAPERCLIP_CONTEXT`, `PAPERCLIP_DB_BACKUP_ALERT_FILE`
`PAPERCLIP_DB_BACKUP_DIR`, `PAPERCLIP_DB_BACKUP_ENABLED`, `PAPERCLIP_DB_BACKUP_INTERVAL_MINUTES`, `PAPERCLIP_DB_BACKUP_MAX_AGE_HOURS`, `PAPERCLIP_DB_BACKUP_RETENTION_DAYS`, `PAPERCLIP_DEBUG_VERSION_RESOLUTION`
`PAPERCLIP_DECISIONS_OPEN_CAP`, `PAPERCLIP_DECISIONS_RECOVERY_GRACE_MS`, `PAPERCLIP_DECISIONS_SWEEP_BATCH_SIZE`, `PAPERCLIP_DECISION_SIGNING_SECRET`, `PAPERCLIP_DEPLOYMENT_EXPOSURE`, `PAPERCLIP_DEPLOYMENT_ID`
`PAPERCLIP_DEPLOYMENT_MODE`, `PAPERCLIP_DEV_SERVER_STATUS_TOKEN`, `PAPERCLIP_EMBEDDED_POSTGRES_VERBOSE`, `PAPERCLIP_ENABLE_COMPANY_DELETION`, `PAPERCLIP_FEEDBACK_EXPORT_BACKEND_TOKEN`, `PAPERCLIP_FEEDBACK_EXPORT_BACKEND_URL`
`PAPERCLIP_HOME`, `PAPERCLIP_IMPORT_ZIP_MAX_BYTES`, `PAPERCLIP_INSTANCE_ID`, `PAPERCLIP_IN_WORKTREE`, `PAPERCLIP_LISTEN_HOST`, `PAPERCLIP_LISTEN_PORT`
`PAPERCLIP_LOG_LEVEL`, `PAPERCLIP_MANAGED_RUNTIME_EXPOSURE`, `PAPERCLIP_MANAGED_RUNTIME_HTTPS`, `PAPERCLIP_MANAGED_RUNTIME_PUBLIC_URL`, `PAPERCLIP_MCP_GATEWAY_AUTH_FAILURE_LIMIT`, `PAPERCLIP_MCP_GATEWAY_AUTH_FAILURE_WINDOW_MS`
`PAPERCLIP_MCP_GATEWAY_REQUEST_LIMIT`, `PAPERCLIP_MCP_GATEWAY_REQUEST_WINDOW_MS`, `PAPERCLIP_MCP_GATEWAY_SESSION_SETUP_LIMIT`, `PAPERCLIP_MCP_GATEWAY_SESSION_SETUP_WINDOW_MS`, `PAPERCLIP_MCP_GATEWAY_TOKEN_REQUEST_LIMIT`, `PAPERCLIP_MCP_GATEWAY_TOKEN_REQUEST_WINDOW_MS`
`PAPERCLIP_MIGRATION_AUTO_APPLY`, `PAPERCLIP_MIGRATION_PROMPT`, `PAPERCLIP_ONBOARDING_SEED_ADAPTER_TYPE`, `PAPERCLIP_OPENCODE_STORAGE_DIR`, `PAPERCLIP_OPEN_ON_LISTEN`, `PAPERCLIP_PAGES_API_URL`
`PAPERCLIP_PUBLIC_URL`, `PAPERCLIP_RESPONSIBLE_USER_AUTHZ_MODE`, `PAPERCLIP_RESPONSIBLE_USER_AUTHZ_SHADOW`, `PAPERCLIP_RUNNER_API_COMPANY_CAPTURE_MAX_BYTES`, `PAPERCLIP_RUNNER_BINARY`, `PAPERCLIP_RUNNER_NETWORK_ACCESS`
`PAPERCLIP_RUNNER_STATE_DIR`, `PAPERCLIP_RUNTIME_API_CANDIDATES_JSON`, `PAPERCLIP_RUNTIME_API_URL`, `PAPERCLIP_SECRETS_AWS_DELETE_RECOVERY_DAYS`, `PAPERCLIP_SECRETS_AWS_DEPLOYMENT_ID`, `PAPERCLIP_SECRETS_AWS_ENDPOINT`
`PAPERCLIP_SECRETS_AWS_ENVIRONMENT`, `PAPERCLIP_SECRETS_AWS_KMS_KEY_ID`, `PAPERCLIP_SECRETS_AWS_PREFIX`, `PAPERCLIP_SECRETS_AWS_PROVIDER_OWNER`, `PAPERCLIP_SECRETS_AWS_REGION`, `PAPERCLIP_SECRETS_MASTER_KEY`
`PAPERCLIP_SECRETS_MASTER_KEY_FILE`, `PAPERCLIP_SECRETS_PROVIDER`, `PAPERCLIP_SECRETS_STRICT_MODE`, `PAPERCLIP_STORAGE_LOCAL_DIR`, `PAPERCLIP_STORAGE_PROVIDER`, `PAPERCLIP_STORAGE_S3_BUCKET`
`PAPERCLIP_STORAGE_S3_ENDPOINT`, `PAPERCLIP_STORAGE_S3_FORCE_PATH_STYLE`, `PAPERCLIP_STORAGE_S3_PREFIX`, `PAPERCLIP_STORAGE_S3_REGION`, `PAPERCLIP_TAILNET_BIND_HOST`, `PAPERCLIP_TAILSCALE_BROKER_SOCKET`
`PAPERCLIP_TAILSCALE_DNS_NAME`, `PAPERCLIP_TEAMS_CATALOG_DEFAULT_ADAPTER_TYPE`, `PAPERCLIP_TEAMS_CATALOG_DIR`, `PAPERCLIP_TELEMETRY_BACKEND_TOKEN`, `PAPERCLIP_TELEMETRY_BACKEND_URL`, `PAPERCLIP_TEST_CONNECTION_DELIVERY_HOLD`
`PAPERCLIP_TOKEN_BROKER_ALLOWED_HOSTS`, `PAPERCLIP_TOOL_ACTION_SIGNING_SECRET`, `PAPERCLIP_TOOL_OAUTH_CLIENT_ID`, `PAPERCLIP_TOOL_OAUTH_CLIENT_SECRET`, `PAPERCLIP_TOOL_RUNTIME_TRUSTED_HOST`, `PAPERCLIP_TRUSTED_MCP_RUNTIME_HOST`
`PAPERCLIP_UI_DEV_MIDDLEWARE`, `PAPERCLIP_VITE_CACHE_DIR`, `PAPERCLIP_VITE_HMR_PROTOCOL`, `PAPERCLIP_WORKSPACE_REAPER_COOLDOWN_DAYS`, `PAPERCLIP_WORKTREES_DIR`, `PAPERCLIP_WORKTREE_NAME`
`PATH`, `PORT`, `PROVIDER_TRACE_BASE_PATH`, `RUN_LOG_BASE_PATH`, `RUN_LOG_S3_BUCKET`, `RUN_LOG_S3_ENDPOINT`
`RUN_LOG_S3_FORCE_PATH_STYLE`, `RUN_LOG_S3_INFLIGHT_MIRROR_SECONDS`, `RUN_LOG_S3_PREFIX`, `RUN_LOG_S3_REGION`, `SANDBOX_ORPHAN_CLEANUP_SPOOL_DIR`, `SENTRY_ENVIRONMENT`
`SENTRY_NAME`, `SENTRY_RELEASE`, `SERVE_UI`, `SHELL`, `STRANDED_RECENT_PROGRESS_EXEMPTION_MS`, `SystemRoot`
`TMPDIR`, `TRUST_PROXY`, `TZ`, `USER`, `USERNAME`, `USERPROFILE`
`WORKSPACE_OPERATION_LOG_BASE_PATH`

### server_vendor (20 포함 모듈 표현 이름, 수동 검토)

`ACPX_CLAUDE_ACP_SESSION_CREATE_TIMEOUT_MS`, `ACPX_DEVIN_WINDSURF_VERSION`, `ACPX_GEMINI_ACP_STARTUP_TIMEOUT_MS`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `PAPERCLIP_ACPX_BUILTIN_ROOT`
`PAPERCLIP_ACPX_PROVIDER_PACKAGE_MANIFEST`, `PAPERCLIP_ACPX_PROVIDER_PACKAGE_ROOT`, `PAPERCLIP_NATIVE_RUNTIME_CONTEXT_PATH`, `PAPERCLIP_NORMALIZED_SESSION_ID`, `PAPERCLIP_OPENCODE_PERMISSION_MODE`, `PAPERCLIP_OPENCODE_RUNTIME_DIR`
`PAPERCLIP_RUNNER_INSTANCE_ID`, `PAPERCLIP_RUN_ID`, `PATH`, `SCENARIO_CHAT_ALLOW_INSECURE_HTTP`, `SCENARIO_CHAT_BASE_PATH`, `SCENARIO_CHAT_COMMIT_SHA`
`SCENARIO_CHAT_PUBLIC_ORIGIN`, `SCENARIO_CHAT_SOCKET_PATH`

### cli_bundle (101 lexical 후보 이름)

`AWS_ACCESS_KEY_ID`, `AWS_CONFIG_FILE`, `AWS_CONTAINER_CREDENTIALS_FULL_URI`, `AWS_CONTAINER_CREDENTIALS_RELATIVE_URI`, `AWS_DEFAULT_REGION`, `AWS_PROFILE`
`AWS_REGION`, `AWS_ROLE_ARN`, `AWS_SECRET_ACCESS_KEY`, `AWS_SHARED_CREDENTIALS_FILE`, `AWS_WEB_IDENTITY_TOKEN_FILE`, `BETTER_AUTH_BASE_URL`
`BETTER_AUTH_SECRET`, `BETTER_AUTH_TRUSTED_ORIGINS`, `BETTER_AUTH_URL`, `CLAUDE_HOME`, `CODEX_HOME`, `DATABASE_URL`
`DO_NOT_TRACK`, `GH_TOKEN`, `GITHUB_TOKEN`, `HEARTBEAT_SCHEDULER_ENABLED`, `HEARTBEAT_SCHEDULER_INTERVAL_MS`, `HOME`
`HOST`, `KIMI_CODE_HOME`, `NODE_PG_FORCE_NATIVE`, `PAPERCLIP_AGENT_JWT_AUDIENCE`, `PAPERCLIP_AGENT_JWT_ISSUER`, `PAPERCLIP_AGENT_JWT_SECRET`
`PAPERCLIP_AGENT_JWT_TTL_SECONDS`, `PAPERCLIP_ALLOWED_HOSTNAMES`, `PAPERCLIP_API_KEY`, `PAPERCLIP_API_URL`, `PAPERCLIP_AUTH_BASE_URL_MODE`, `PAPERCLIP_AUTH_PUBLIC_BASE_URL`
`PAPERCLIP_AUTH_STORE`, `PAPERCLIP_BIND`, `PAPERCLIP_BIND_HOST`, `PAPERCLIP_COMPANY_ID`, `PAPERCLIP_CONFIG`, `PAPERCLIP_CONTEXT`
`PAPERCLIP_DB_BACKUP_DIR`, `PAPERCLIP_DB_BACKUP_ENABLED`, `PAPERCLIP_DB_BACKUP_INTERVAL_MINUTES`, `PAPERCLIP_DB_BACKUP_RETENTION_DAYS`, `PAPERCLIP_DEPLOYMENT_EXPOSURE`, `PAPERCLIP_DEPLOYMENT_MODE`
`PAPERCLIP_DISABLE_CWD_ENV_FILE`, `PAPERCLIP_EMBEDDED_POSTGRES_PORT`, `PAPERCLIP_ENABLE_DARWIN_SSH_ENV_LAB`, `PAPERCLIP_HOME`, `PAPERCLIP_INSTANCE_ID`, `PAPERCLIP_IN_WORKTREE`
`PAPERCLIP_NO_BROWSER`, `PAPERCLIP_OPEN_ON_LISTEN`, `PAPERCLIP_PG_DUMP_PATH`, `PAPERCLIP_PROJECT_WORKSPACE_ID`, `PAPERCLIP_PSQL_PATH`, `PAPERCLIP_PUBLIC_URL`
`PAPERCLIP_RUNTIME_TOOLS_TOKEN`, `PAPERCLIP_RUN_ID`, `PAPERCLIP_SECRETS_AWS_DEPLOYMENT_ID`, `PAPERCLIP_SECRETS_AWS_KMS_KEY_ID`, `PAPERCLIP_SECRETS_AWS_REGION`, `PAPERCLIP_SECRETS_MASTER_KEY`
`PAPERCLIP_SECRETS_MASTER_KEY_FILE`, `PAPERCLIP_SECRETS_PROVIDER`, `PAPERCLIP_SECRETS_STRICT_MODE`, `PAPERCLIP_SEED_EXPECTED_COMPANY_ID`, `PAPERCLIP_SERVER_HOST`, `PAPERCLIP_SERVER_PORT`
`PAPERCLIP_SERVICE_MANAGED`, `PAPERCLIP_SHIM_PATH`, `PAPERCLIP_STORAGE_LOCAL_DIR`, `PAPERCLIP_STORAGE_PROVIDER`, `PAPERCLIP_STORAGE_S3_BUCKET`, `PAPERCLIP_STORAGE_S3_ENDPOINT`
`PAPERCLIP_STORAGE_S3_FORCE_PATH_STYLE`, `PAPERCLIP_STORAGE_S3_PREFIX`, `PAPERCLIP_STORAGE_S3_REGION`, `PAPERCLIP_TAILNET_BIND_HOST`, `PAPERCLIP_TASK_ID`, `PAPERCLIP_TELEMETRY_DISABLED`
`PAPERCLIP_TELEMETRY_ENDPOINT`, `PAPERCLIP_TEST_POSTGRES_RESERVED_PORTS`, `PAPERCLIP_TOOL_ACTION_SIGNING_SECRET`, `PAPERCLIP_UI_DEV_MIDDLEWARE`, `PAPERCLIP_UPDATE_CHECK`, `PAPERCLIP_WORKSPACE_BASE_CWD`
`PAPERCLIP_WORKTREES_DIR`, `PAPERCLIP_WORKTREE_START_POINT`, `PATH`, `PGCONNECT_TIMEOUT`, `PGSSLMODE`, `PORT`
`SERVE_UI`, `SHELL`, `USER`, `USERNAME`, `USERPROFILE`

동적 process.env key 참조는 앱/vendor/CLI 각각 5/3/19건, 전체 객체 alias·spread·전달 후보는 109/51/17건이다. 또한 `env/source` 별칭·임의 configured env·OAuth 계산 이름이 있으므로 위 목록은 모든 runtime env name의 완전한 목록이 아니다. 대표 동적 경계는 `S/services/tool-access.js:6374–6382`, `S/services/tool-gateway.js:3275`다. 전체 파일/행·occurrence와 process 실행 표는 [process-env-notes.md](process-env-notes.md)에 있다.

## 소스↔배포본 차이

`compare_source_to_bundle`의 application 입력은 준비됐으나 reference에는 cryptographically committed HistoricalSourceGraph가 필요하다. 제공된 ref는 일반 파일 저장소이고 연결된 MCP 목록에는 해당 graph 생성기가 없으며 reference 입력은 `unknown` schema로만 노출됐다. 검증된 serializer/provenance 규격을 확보하지 못해 임의 graph/digest를 만들어 도구 성공처럼 보고하지 않았다. 이 선택 항목은 **미호출**이며 이유를 `unk_e74fdf5bc03615ea7c11b9c28f1323ba223cbba7e6335d825b0b5282e3535874`에 남겼다. 자동 unchanged/modified/removed/split 판정 결과는 없다.

대신 CLI map의 실제 577개 고유 source/sourceContent를 같은 map-relative 규칙으로 참조 파일에 대응시켜 독립 바이트 비교했다(`artifact_inventory.py`(원본 분석 폴더, 저장소에 싣지 않음), `artifact-inventory.json`(원본 분석 폴더, 저장소에 싣지 않음)). 532개 파일은 존재하고 45개는 참조 tree에 없으며 주로 `node_modules/.pnpm` 의존성 경로다. 45개를 제품의 배포 전용 신규 기능으로 해석하지 않는다. 532개 모두 raw byte는 달랐으나 CRLF→LF 정규화 후 **446개 동일·86개 내용 상이**다. 따라서 raw diff 532를 기능 차이로 과장하지 않았다.

확인한 차이 예:

- `packages/shared/src/constants.ts`: shipped map의 COST_STATUSES는 reported/unpriced, 현재 ref는 estimated도 포함한다.
- `packages/adapter-utils/src/server-utils.ts`: shipped map의 isForbiddenConfigEnvKey는 PAPERCLIP_API_KEY/PAPERCLIP_WAKE_PAYLOAD_JSON, 현재 ref는 AGENT_IDENTITY_ENV_KEYS도 검사한다. 이는 **source-map embedded reference 차이**이며 제공되지 않은 npm helper의 실행 정책 차이까지 입증하지 않는다.
- CLI `worktree-lib.ts`, `worktree.ts`, `index.ts`, client/issue.ts, test-drive.ts, adapter-utils workspace diagnostics/permissions 등에 내용 차이가 있다. 전체 86개 경로와 각 digest는 JSON에 있다.

서버 `.js.map`의 heartbeat map에는 source path/mappings는 있으나 sourcesContent가 없다. UI `.map`은 제공 tree에서 0개다. 원래 서버 source-map 경로에는 vendor·test·declaration 역할도 섞인다. TS↔JS의 바이트 차이, basename 일치, source-map 경로만으로 전체 기능 동등성이나 제거를 판정하지 않았다. build stamp와 ref HEAD 차이도 참조 소스를 배포본의 현재 진실로 취급할 수 없는 이유다.

## Orbit이 가져갈 것·버릴 것

다음은 Orbit brief와 위 배포 관찰을 결합한 **설계 제안**이며 Orbit 구현 완료 보고가 아니다.

| 가져갈 원리 | Orbit에서 적용할 계약 | 그대로 가져가지 않을 부분 |
|---|---|---|
| timer/demand/assignment 입구 통합, wake receipt와 run 분리 | 프로젝트 담당 agent마다 동작 이유·중단·책임자·worktree/tree를 영수증에 결합 | interval tick 또는 queued를 실행 성공으로 표시 |
| company/agent/project budget, 경고→hard-stop→사람 결정→resume | 비용 예약/보고 오차/취소 결과와 승인·적용 영수증을 명시 | 기록된 월 누계만으로 동시 지출 상한 보장 |
| 조직·역할·reportsTo와 lifecycle assignment 제약 | 고객 프로젝트별 담당 범위와 목표→일감 연결 | 전사 org tree를 프로젝트 권한 경계로 대체 |
| conditional checkout, run 소유권, stale recovery | worktree 후보 고정·권한·중단과 host-independent change 계약 결합 | DB checkout을 git checkout 또는 실행 완료로 해석 |
| routine revision/fingerprint/idempotency/catch-up cap | SM 장애/변경/SLA/월 보고/점검을 선택 확장 묶음으로 구성 | 암묵적 missed-firing 복구와 전체 transaction 보장 |
| adapter 실행 context·usage·취소·session handoff | Claude/Codex/Hermes/최소 API brain을 동일 receipt/card 규격으로 수렴 | 외부 provider별 argv/권한을 하나의 동일 동작으로 가정 |
| secret reference·binding·실행 직전 projection | explicit env allowlist, 필요한 자격증명만 투입, 로그 마스킹 별도 | 전체 process.env 상속·skip-permissions 고정·/tmp 고정 cwd |
| live WS로 새 조회 유도 | durable receipt ID/cursor와 tree·policy 만료 확인 | 메모리 event ID를 완료의 authoritative evidence로 사용 |

Orbit의 Node22·런타임 의존성0·폐쇄망 설치·텔레메트리 없음 요구에 Paperclip의 Node>=24.11/Express/Postgres/Drizzle/ws/cloud/plugin/provider 의존성 전체를 그대로 복사할 수는 없다. 해당 package.json과 `S/routes/goals.js:39–42`, `S/services/routines.js:1639–1644`의 telemetry 호출은 실제 배포 관찰이다. 여기서는 telemetry 전송을 실행/관찰하지 않았다. 기존 Orbit 검증 계약의 fail-closed HOLD·repo/base/head/tree·정책 고정·만료·접수와 적용 분리는 담당 agent 기능을 추가해도 유지하는 것이 제안이다.

## 관찰·추론·모름 구분

| 수준 | 이 보고서가 말할 수 있는 것 | 말하지 않는 것 |
|---|---|---|
| 관찰 | 제공 artifact 바이트·SHA·메타데이터, generated JS 구문/조건/호출식, literal env 이름, REA가 보존한 node/edge·coverage·source-map 내용 차이 | 실제 호출·실행·권한·취소 성공 |
| 추론 | timer 중첩 가능성, 비용 보고 지연의 초과 지출 가능성, board-chat 조건부 secret 전달, 별도 commit 사이 실패 window, live WS를 조회 신호로 사용하는 Orbit 설계 | 재현된 장애/비밀 유출/동시성 결함 |
| 모름 | 외부 local adapter 구현, DB 제약/분산 동시성, 모든 UI→API 정적 연결, native ELF 내부, live 비용·schedule 오차·WS replay·실제 auth, 전체 source↔bundle 의미 동등성 | partial graph나 no-match를 근거로 기능 부재·전체 PASS |

필수 요청 중 원래 입력 분석·module paging·feature trace 호출·타이머/프로세스/환경/소스맵 검토·한국어 보고·bundle export를 수행했다. API 전체의 **REA request 관계만을 이용한 완전 대조**는 partial이며, 그 대신 전체 lexical 후보 목록과 수동 해석을 제공했다. HistoricalSourceGraph 비교는 위 이유로 생략했다. HTTP/DB/브라우저·테스트·빌드·대상 실행 검증은 이 과제의 정적 분석 제한에 따라 하지 않았다.

## Evidence ID 표

본문의 약칭은 아래 전체 ID를 가리킨다. export는 같은 세션의 **완전한 보존 record**를 저장한다. record 보존이 complete라는 말과 분석 coverage가 complete라는 말은 다르다. 모든 아래 ID와 보존된 transport-overflow trace는 `rea-paperclip-evidence.json`(원본 분석 폴더, 저장소에 싣지 않음)에 있다.

| 약칭 | 전체 Evidence ID | operation | coverage/요약 |
| --- | --- | --- | --- |
| E-S | ev_4705cb8444b018d45b0646845b3d7d696fb22a7c0139dd3fddf358a31e2fde5e | analyze_javascript_application | partial / semantic partial |
| E-U | ev_4dba8055870166884db2993610d9a316b1b0d9017b445f74c652a784273b3677 | analyze_javascript_application | partial / semantic partial |
| E-C | ev_b78abecbc219193cdf7a2563513e6508c08686ceeb9935cbeeabb98eb324395e | analyze_javascript_application | complete / semantic partial |
| E-K | ev_f8019c4c5a22cc1c7d4e0681ea38b55214ae790188df64718af3612d624a9cb4 | analyze_javascript_application | partial / semantic partial |
| E-A | ev_64cc9cdf4fef0758a3c7ba19bbd113224e24b5a8419f251f7f872ea88a05e409 | analyze_javascript_application | partial / semantic partial |
| E-P | ev_be36bdb959f036ca8d2401bddbabc96fd57da3cfab6dc4d577981476869eca1c | analyze_javascript_application | complete / semantic unknown |
| E-UP | ev_e0b6a5be3be57b33ee787162dd658c9f2b6db1f75bc776b9630e540765c8c06d | analyze_javascript_application | partial / semantic partial |
| E-UH | ev_239da031aa5cb15fb95deeea8e2e1b7b50d357931d3e9eaadba157dca9cf49f2 | analyze_javascript_application | complete / semantic unknown |
| E-CS | ev_59641bd8c69c3c37df96cc4c82008ebb82ada0b8e405e32e5f032fba67b0dcb9 | trace_application_feature | complete-within-source; 1 nodes/0 edges |
| T-H | ev_b3a37cc4a6855d563c32328e5eb886b0fe104c85e128232cb952c420db49c2df | trace_application_feature | partial; 659 nodes/1226 edges |
| T-W | ev_99356dd449b1a8f9f6c13b3a62829e77709ea70936361d61aeb1284e7cdb0094 | trace_application_feature | partial; 253 nodes/410 edges |
| T-B | ev_c46eed209ba8e360e472bc77daa5ed873db95e308081b45095731e02f0fd5e11 | trace_application_feature | partial; 14 nodes/27 edges |
| T-C | ev_f4455898734ae7b8db9a68a03701c7d6f2c180e4a2c96ceb1f5a236f5119712d | trace_application_feature | partial; 31 nodes/60 edges |
| T-A | ev_f5e01c27f1b3fbc4baa1a1f73b6078d976cdc9171af53e431782749e4d67feac | trace_application_feature | partial; 69 nodes/138 edges |
| T-G | ev_e265a1f1a9285f13fbe55025c9c60bbe35506ea93861eb1c9dd3a2a709919bb4 | trace_application_feature | partial; 9 nodes/11 edges |
| T-O | ev_89c1d4537a35e5685ec2471ca66e18c5778896f63956b1b5ac77d2120db38423 | trace_application_feature | partial; 36 nodes/83 edges |
| T-I | ev_1d0b7f55e826d88c80babac12a660cff042b90db85301f8fb6f0d2ebce1f22ad | trace_application_feature | partial; 659 nodes/1226 edges |
| T-R | ev_c9a7c2721c4923400ed4ec5e4f42e39a7a267e254b0298d6dcdcb400471d35d4 | trace_application_feature | partial; 705 nodes/1325 edges |
| T-L | ev_a9985e769e82bbd1ab52fbbbb30276c94e18838b8ef2d019e6d3e698b4f6a358 | trace_application_feature | partial; 25 nodes/29 edges |
| T-X | ev_e0f38ee8c634bd496140316dbae7b79333ac68723f5247ab4f22458b7dc73bca | trace_application_feature | complete-within-source; 42 nodes/78 edges |
| T-UA | ev_5fb41e57490e2d4ce7dc3fb8bf98ab1022c5fe442785d4b27c4a6109de83e28c | trace_application_feature | partial; 4 nodes/2 edges |
| V-S | ev_afe0ac2b647a5ffba7eb39a7e69e74268cb9fb5b17f297451d18bd2f8dbf69f0 | inspect_analysis_view | summary |
| V-U | ev_294926befa146c4d1afec993932204963e16c114b11e3a9fb93d4ff88ce516f8 | inspect_analysis_view | summary |
| V-H | ev_aab2241932b51ad3b7b3ef49a33d13638f6c99d35dd466b709e695742fda739b | inspect_analysis_view | item |
| V-P | ev_fcb1450b31259d349442dbc23cecb7afc0028147411304b11143e3a51421de2e | inspect_analysis_view | item |
| 미해결 paperclip-api-static-coverage | ev_1be99ad19533ab26e6483abcf4d1932732d2032345a411452500b8df6ebcaa41 | record_unknown | open |
| 미해결 paperclip-external-adapter-boundary | ev_e352fcf0407d932d545363f4b5f3c5ad93864d56f38b3b90ad1e6766c5d6b5b2 | record_unknown | open |
| 미해결 paperclip-historical-source-comparison | ev_8d17865b3e3862ade6b347466e69b3edc4dafcebe40a1ae6639ca69c6b101382 | record_unknown | open |

route/string/API exact seeds가 no-match인 호출도 bundle에 보존했다. 이를 이어 module seed를 추적했다. 루틴 module trace의 응답은 MCP 10MiB transport budget을 넘었지만 record `ev_c9a7c2721c4923400ed4ec5e4f42e39a7a267e254b0298d6dcdcb400471d35d4`는 남아 export에서 검토했다. display 제한 때문에 동일 producer를 재실행하지 않았다.

산출물 검증: exported bundle 전체 JSON 파싱 성공, 70개 고유 record와 3개 open unknown 확인. 본문 약칭의 모든 Evidence ID가 bundle에 존재함을 검사했다. 보고서 UTF-8/no BOM, 필수 절·placeholder 제거·로컬 부속 파일 존재를 검증했다. bundle 429564296 bytes, SHA-256 `1b1eccaa2164b30b9ea588df9bbe06f329f31e27a2cbb63f8de1ff8c531269bb`. 보존된 부분 근거의 coverage를 complete로 승격하지 않았다.
