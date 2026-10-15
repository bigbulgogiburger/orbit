# pc-ui — Paperclip UI/UX 역분석 (Orbit 설계 근거)

- 레인 id: `pc-ui` / 작성일: 2026-10-13 / 대상: Paperclip `ui/`(웹 앱) + UI 가 쓰는 서버 일부(`server/src` 의 라이브 이벤트·attention·decisions) + 배포본 `ui-dist`
- 표기: **[관찰]** 코드·스크린샷에서 직접 확인 / **[추론]** 관찰에서 끌어낸 해석 / **[모름]** 확인 못함
- 근거 표기: `파일경로:줄` 은 모두 대상 repo(`PC/` = `<scratch>/ref/paperclip`) 기준. Orbit 쪽 근거는 `<orbit>\...` 로 따로 적는다.
- 이 보고서는 UI 렌더링·정보구조·갱신 방식 중심이다. 서버측 결정 카드/주의 피드는 `pc-org-goals.md`(F9·F13), 예산 화면 정보구조는 `pc-budget.md`(F13), 하트비트 서버 동작은 `pc-heartbeat.md`, 어댑터는 `pc-adapters.md` 와 겹치므로 겹치는 곳은 상호 참조로 줄였다.

---

## 0. 범위·방법·한계·증거

### 0.1 무엇을 봤나
- `PC/ui/src`: App 라우팅, 페이지(Dashboard, WhatNeedsMe, Inbox, Costs, OrgChart, Approvals, AgentDetail 일부, IssueDetail 일부), 컴포넌트(DecisionCard, DecisionResolver, ActiveAgentsPanel, TaskChatProtocolCard, MobileBottomNav 등), 상태/실시간(`context/LiveUpdatesProvider.tsx`, `lib/query-invalidation-batcher.ts`, `lib/cross-tab-poll.ts`), 디자인 문서(`DESIGN.md`, `doc/design/DECISION-SHEET.md`, `doc/composer-stop.md`, `doc/PRODUCT.md`), 스크린샷 폴더.
- 서버: `server/src/realtime/live-events-ws.ts`, `services/live-events.ts`, `services/attention.ts`, `services/decisions.ts`, `services/decision-signing.ts`, `middleware/board-mutation-guard.ts`, `middleware/private-hostname-guard.ts`.
- 배포본 `shipped/server/package/ui-dist` (JS 청크 274개, 18MB).

### 0.2 한계 (솔직하게)
- 설치·빌드·실행을 하지 않았다(규칙). 그래서 **실제 화면 동작은 스크린샷과 코드로만** 본다. 스크린샷 중 확인한 것: `PR-8000-home-flag-on.png`(대시보드), `PR-8000-task-thread-flag-on.png`(이슈 상세), `PAP-10535-live-run-menu-after.png`(라이브 런 메뉴), `PAP-9841-workspace-diff.png`(워크스페이스 diff).
- 거대 파일은 구간 열람만 했다: IssueDetail 8573줄, AgentDetail 4810줄, IssueThreadInteractionCard 4013줄, Inbox 3352줄, OnboardingWizard 3194줄, LiveUpdatesProvider 2108줄. 이 파일들에 대한 문장은 "읽은 구간 기준"이다.
- REA 그래프는 TS 소스 안의 `WebSocket` 호출을 못 잡았다(no-match). 그래서 실시간 경로는 grep + 직접 읽기로 보완했다.
- 실험 플래그가 약 40개라 "내 화면에서 보이는 것"은 설정에 따라 달라진다. 이 보고서는 플래그 on/off 를 구분해서 적는다.

### 0.3 REA 증거 id
| 분석 | evidence id | 비고 |
|---|---|---|
| `analyze_javascript_application(ui/src)` | `ev_7a541ece1b92c5c80a3310216e2b6decc2dab2b08bdccade254124ea40575309` (parent `ev_999b79318cfabf0edb59568677ce5d42d8464f69e1cac54927abb646bfa46631`) | relevant 1997 / parsed 1956 / 22.6MB / findings 15201 / coverage partial. Electron 항목 전부 0 → 순수 웹앱 |
| `analyze_javascript_application(ui-dist)` | `ev_1ca34f5bb7b54b1ba45adce165facefc9a8c9d52e5e1bc8d7f8b668e1cf086ce` (parent `ev_bb3ab36e5d256173eae21e9ea4c576173ce17fa9fdf893c57ea9d5cd7d53cd4b`) | 276 files / 274 JS / 15.6MB / partial |
| `trace_application_feature(api "WebSocket")` | `ev_df66c96f28cf5d992e89ef5937f9bf47e26ba19b2b1a7d084240a1a1154bf5e2` | no-match (REA 한계, grep 로 보완) |
| `trace(/dashboard)` | `ev_4a9c8bb3…fbfe23` | 응답 10MB 초과로 실패 |

번들 grep 으로 확인한 것: 번들 안에 `/api/companies/${…}/events/ws` 문자열 3곳, localStorage 키 `paperclip:attention:*`, `paperclip:inbox:dismissed`, `paperclip:inbox:read-items`, `paperclip:issue-comment-draft:`.

---

## 1. 질문별 직답

### Q1. 첫 화면은 무엇이고, 무엇을 가장 먼저 보여주나?
- **[관찰]** 로그인 후 `/{companyPrefix}/dashboard` 로 간다(`ui/src/App.tsx:156` index→dashboard, `:702` `CompanyRootRedirect`). URL 이 회사 접두사로 시작한다(다중 회사).
- **[관찰]** Dashboard(`ui/src/pages/Dashboard.tsx`) 위에서 아래 순서:
  1. `:377` **ActiveAgentsPanel** — 에이전트 런 카드 4장(누가 지금 무슨 태스크를 하는 중인지)
  2. `:381-398` 예산 사고 배너(있을 때만)
  3. `:400-452` 지표 4개: Agents Enabled / Tasks In Progress / Month Spend / Pending Approvals (`packages/shared/src/types/dashboard.ts:27` `DashboardSummary`)
  4. `:456-472` 14일 차트 4개
  5. `:482-555` 최근 활동 10건 + 최근 태스크 10건
  6. 전 에이전트 정지 시 "일괄 재개" 배너(`derivePausedAgentBanner` `:61`)
- **[관찰]** 즉 첫 화면의 주인공은 **"에이전트가 뭘 하고 있나"**(활동)이지 **"내가 결정해야 할 게 뭔가"**(결정)가 아니다. 결정은 지표 4개 중 마지막 숫자(Pending Approvals) 하나로만 드러난다.
- **[관찰]** 결정 큐 전용 화면 `Decisions`(`/decisions`, `pages/WhatNeedsMe.tsx`)는 실험 플래그 `enableDecisions` 뒤에 숨어 있다(`components/Sidebar.tsx:106-109, 190-198`). 모바일 하단 내비에도 없다(`components/MobileBottomNav.tsx:46-72`: Home·Chat·New Task·Tasks·Agents·Inbox).
- **[추론]** Paperclip 은 "에이전트 회사를 굴리는 대시보드"로 출발했고, 결정/주의 큐는 뒤늦게 붙인 기능이라 아직 기본 화면에 못 올라온 것으로 보인다(문서 `doc/PRODUCT.md` 의 "무슨 일이 일어나나→내가 필요한가→무엇을 하나" 순서와는 맞지만, 실제 첫 화면은 첫 단계에 머문다). **[모름]** 결정 큐를 왜 실험 플래그로 두는지(성숙도 문제인지 롤아웃 전략인지)는 코드로 알 수 없다.

### Q2. 사람의 결정·승인은 어디서, 어떤 모양으로 오나?
화면이 **다섯 겹으로 흩어져** 있다. 이게 Orbit 이 가장 크게 다르게 해야 할 곳이다.
| 위치 | 무엇이 오나 | 기본 노출 | 근거 |
|---|---|---|---|
| 사이드바 **Inbox** | 승인 + 참여 요청 + 실패한 런 + 내가 안 읽은 이슈 | 기본 | `ui/src/lib/inbox.ts:1319` (배지 계산) |
| **Decisions** (`/decisions`) | 서버가 파생한 주의 피드 11종 | **실험 플래그 뒤** | `Sidebar.tsx:106-109`, `server/src/services/attention.ts` |
| **이슈 상세 안 인터랙션 카드** | 에이전트가 스레드 안에서 던진 질문/제안/확인 6종 | 기본 | `IssueThreadInteractionCard.tsx`, `ISSUE_THREAD_INTERACTION_KINDS` |
| **Approvals** (`/approvals`) | 구형 승인 4종(hire_agent 등) | 기본(구형) | `pages/Approvals.tsx`, `api/approvals.ts` |
| **/costs** | 예산 초과 사고 해결 | 기본 | `pages/Costs.tsx` (budget_override_required 는 여기서만 해결) |
- **[관찰]** 같은 "사람이 결정해야 함"이 위치마다 다른 모양·다른 동사·다른 만료 규칙을 가진다. Decisions v1(typed effects, 서명, CAS)이 가장 정교하지만 가장 숨어 있다.

### Q3. 에이전트가 일하는 걸 어떻게 보여주나?
- 대시보드 런 카드(`ActiveAgentsPanel.tsx:171-262`): 에이전트 정체성, 상태 라벨, 연결된 태스크, 시작/종료 상대시간. 실행 중 카드는 강조.
- 에이전트 상세 → Run 상세: 스트리밍 transcript(어댑터별 stdout 을 `TranscriptEntry` 로 정규화해 표시), 로그 꼬리 읽기.
- 이슈 채팅 안: "Working for X · called N tool" 접이식, Stop run / Stop and cancel / Stop and done / View run 메뉴, 대기 메시지 QUEUED + Interrupt/Cancel (스크린샷 `PAP-10535-live-run-menu-after.png`).
- 이슈 워크스페이스 "Changes" 탭: 파일 목록 + split/unified diff + base ref·sha(스크린샷 `PAP-9841-workspace-diff.png`).
- **[관찰]** 제품 문서는 "산출물 우선, 원시 로그 중심 금지"(`doc/PRODUCT.md:148,162-169`)라고 하지만, 실제 UI 는 런 카드·transcript 가 중심이다. 문서와 실제의 간극.
- **[관찰]** 에이전트가 "다 했다"고 낸 `run_result`(verification·remainingWork·blocker)는 화면에 그려지지만 **자기보고인지 확인된 것인지의 구분이 약하고**, 서버가 만든 증거 판정(accepted/missing/rejected/unverifiable)은 UI 에 안 나온다 → F8.

### Q4. 좋은 점 / 나쁜 점 한 줄 요약
- **좋은 점**: (1) 실시간을 "더러워짐 신호 → 다시 가져오기"로 단순화한 갱신 모델과 재연결·폴백이 단단함. (2) 결정 카드가 효과를 미리 보여주고, 변경되면 막고, 파괴적 동작은 한 번 더 확인시키고, 항상 "아무것도 안 함" 출구가 있음. (3) 상태 어휘·색·아이콘이 한 벌로 통일되고 린트·시각 회귀로 지켜짐. (4) 토스트/알림 억제 정책이 명문화됨. (5) 모바일 내비·PWA 캐시 정책이 현실적.
- **나쁜 점**: (1) 결정이 첫 화면에 없고 5곳에 흩어짐. (2) 소켓이 탭당 최대 3개이고 재연결 정책이 서로 다름. (3) "에이전트가 확인했다고 말한 것"과 "시스템이 확인한 것"을 UI 가 구분해 보여주지 않음. (4) 서명이 사람이 본 제목·본문을 포함하지 않고, stale 판정이 `updatedAt` 시간 비교. (5) 거대 파일·실험 플래그 40개·18MB 번들·껍데기 i18n.

### Q5. Orbit 설계 기준 4항목으로 본 평가 (메모리 `orbit-design-priorities`)
| 기준 | Paperclip UI 평가 | Orbit 이 가져갈 것 / 버릴 것 |
|---|---|---|
| 독창성 | 보통. "에이전트 회사 대시보드"는 이미 흔한 은유. 주의 피드의 `whyNow`/`entryRule`/`exitRule`/`decisionVerbs` 구조는 독창적. | 주의 피드 구조는 가져온다. 대시보드/Inbox 은유는 가져오지 않는다(Orbit 메모리: 받은편지함 같은 구식 은유 거부). |
| 개발자 편의 | 키보드(j/k/x/Enter, Cmd+K), 딥링크(`?decisionId=`), 낙관적 처리+Undo 가 좋음. 반면 40개 플래그와 거대 화면은 학습 비용. | 키보드·딥링크·Undo 는 가져온다. 플래그 난립은 버린다. |
| 분명히 좋은 GUI | 상태 어휘 통일·AA 대비·모션 토큰은 좋음. 첫 화면 위계는 약함(결정이 안 보임). | 상태 어휘·토큰 규율은 가져온다. 첫 화면은 "결정 우선"으로 뒤집는다. |
| 많은 이들에게 이로운가 | 에이전트 팀 운영자에게는 이롭지만, 학습 비용이 크고 한국어 등 지역화가 껍데기. | Orbit 은 일반 개발자·팀 대상 → 설정 없이 첫 화면에서 "내가 결정할 것"이 바로 보여야 함. |

---

## 2. 화면 인벤토리 (읽은 범위)

라우트는 `ui/src/App.tsx` 에 약 60+개. 페이지 파일 약 80개, components 549개. 핵심만 추린다.

| 화면 | 경로(예) | 한 줄 | 갱신 방식 | Orbit 대응 |
|---|---|---|---|---|
| Dashboard | `/dashboard` | 런 카드·지표·차트·최근 | WS 무효화 + 30초 폴링 | 첫 화면을 "결정"으로 대체 |
| Live runs | `/dashboard/live` | 최근 50개 런 (`pages/DashboardLive.tsx`, `DASHBOARD_LIVE_RUN_LIMIT=50`) | WS | 에이전트 활동 보조 화면 |
| Decisions | `/decisions`, `/decisions/queues/:key` | 주의 피드 (플래그) | WS + 60초 배지 폴링 | **Orbit 첫 화면의 원형** |
| Inbox | `/inbox/*` | 승인·참여·실패·안읽음 합본 | localStorage 읽음/숨김 | skip (은유) |
| Issues / IssueDetail | `/issues`, `/issues/:id` | 태스크 목록/상세 + 스레드 + Properties 패널 | WS + 폴링 | 일감 저장소 UI 참고 |
| AgentDetail | `/agents/:id/{tab}/runs/:runId` | 에이전트 설정·런·transcript | WS(별도 소켓) + 폴링 | 담당 에이전트 상세 |
| Approvals | `/approvals` | 구형 승인 4종 | 쿼리 | skip (결정 카드로 통합) |
| Costs | `/activity/costs` 등 | 개요/예산/제공자/정산/결정 탭, 30초 폴링 | 폴링 | `pc-budget.md` 참조 |
| OrgChart | `/org` | SVG 트리, 팬/줌/핀치 (`pages/OrgChart.tsx`, 673줄) | 쿼리 | adapt (의존성 0 레이아웃) |
| Goals | `/goals` | 단순 트리(63줄+GoalTree 119줄), 사이드바 링크도 플래그 뒤(`Sidebar.tsx:105`) | 쿼리 | skip, 브레드크럼만 |
| Timeline | `/activity/timeline` | Gantt(인라인 SVG, 500행 페이지, `pages/Timeline.tsx`) | 쿼리 | adapt (SM 공수) |
| Pipelines / Cases | `/pipelines`, `/cases` | liveness 분류 + ReviewQueue 일괄 선택 | 쿼리 | 분류 방식 adopt |
| Chats / Board chat | `/chats`, `/board-chat` | CEO 채팅 | WS | skip |
| Onboarding | 모달 | 4단계 마법사 | - | adapt (단계 축소) |
| 설정 | `/company/settings/*` | 회사·플러그인·스킬 | - | 부분 |

---

## 3. 기능별 분석

각 절: 무엇 → 메커니즘 → 근거 → Orbit 대응·verdict → 함정.

### F1. 대시보드 (활동 우선 첫 화면)
- **무엇**: 에이전트 런 카드, 지표 4개, 14일 차트, 최근 활동·태스크.
- **메커니즘 [관찰]**: 단일 `DashboardSummary` 쿼리 + 별도 쿼리들을 `Dashboard.tsx` 에서 합친다. 런 카드는 `ActiveAgentsPanel` 이 `queryScope`·`fetchLimit`·`cardLimit`·`minRunCount` 를 받아 재사용(Live 페이지는 50으로 호출).
- **근거**: `ui/src/pages/Dashboard.tsx:61, 377, 381-398, 400-452, 456-472, 482-555`; `ui/src/pages/DashboardLive.tsx:9, 50-59`; 스크린샷 `PR-8000-home-flag-on.png`.
- **Orbit 대응**: ORB-14 첫 화면. **verdict: adapt** — 컴포넌트 재사용 패턴(같은 패널을 한도·범위만 바꿔 재사용)과 "전부 정지 시 일괄 재개 배너"(예외 상황 배너)는 가져오고, 위계는 뒤집는다. Orbit 첫 화면 = ① 지금 결정할 것(HOLD 사유와 범위·빈틈 포함) ② 막힌 것 ③ 담당 에이전트 상태(보조).
- **함정**: 결정(Pending Approvals)이 4번째 숫자로 묻힘. 지표 4개는 "숫자 대시보드"라 행동 유도가 약함.

### F2. 실시간 갱신 — "더러워짐 신호 + 다시 가져오기"
- **무엇**: 서버가 바뀐 사실만 알리고, 화면은 해당 쿼리를 무효화해 다시 가져온다.
- **메커니즘 [관찰]**
  - 서버 `server/src/services/live-events.ts`: `node:events` EventEmitter, 프로세스 내 단조 증가 `nextEventId`, **재생 버퍼 없음**, 재시작 시 id 리셋.
  - 서버 `server/src/realtime/live-events-ws.ts`: `ws` 라이브러리, 경로 `/api/companies/:id/events/ws`. 30초 ping/pong 후 응답 없으면 terminate(`:257-266`), 백로그가 1000 넘으면 close 1013(`:335`), **이벤트를 보낼 때마다 권한 재확인(캐시 안 함)**(`:276-343`), 페이로드 최소화(activity.logged/agent.status 는 id·action 만, `:321-327`).
  - 이벤트 종류 12개(`packages/shared/src/constants.ts:942-956`): `heartbeat.run.queued/status/progress/event/log`, `agent.session.goal.changed`, `agent.status`, `activity.logged`, `external_object.updated`, `plugin.*`.
  - 클라 `ui/src/context/LiveUpdatesProvider.tsx`(2108줄): 이벤트 → TanStack Query `invalidateQueries`(일부는 `applyRunLifecycleToCompanyLiveRuns` 로 캐시 직접 패치). `lib/query-invalidation-batcher.ts` 가 **300ms 트레일링 스로틀 + 중복 제거**, 숨김 탭은 `refetchType: none`. 탭이 숨겨지면 소켓을 닫고 돌아오면 `invalidateQueries({type:"active"})`(`:1951-1962`). 연결이 끊기면 **15초 폴링 폴백**(`:1984-1990`), 재연결은 **지수 백오프 1→15초**(`:1992-2003`), 연결되자마자 전체 reconcile("events are not replayed" 주석 `:2027-2029`), 재연결 직후 2초간 토스트 억제.
- **근거**: 위 파일:줄 + `ui/src/lib/page-visibility.ts`, `useVisibilityRefetchInterval`.
- **Orbit 대응**: ORB-14. **verdict: adapt**.
  - 가져올 것: (a) 이벤트는 "무엇이 바뀌었나(id·종류)"만, 내용은 다시 가져오기, (b) 300ms 배치·중복 제거, (c) 숨은 탭 정지, (d) 연결 끊김 폴링 폴백, (e) 재연결 시 전체 reconcile, (f) **전달 시점 권한 재확인**.
  - 바꿀 것: Node 22 에는 **WebSocket 서버가 내장돼 있지 않다**(런타임 의존성 0 제약) → `ws` 를 못 쓰고 수동 핸드셰이크를 짜야 한다 **[추론: Node 일반 지식]**. 대신 **SSE(`text/event-stream`) + `Last-Event-ID` + 작은 링버퍼**가 의존성 0 으로 가능하고, Paperclip 이 못 한 "누락 이벤트 재생"을 공짜로 준다. 단방향이라 Orbit 웹(서버→화면 알림, 화면→서버는 일반 POST)에 충분하다.
- **함정**: 재생 버퍼가 없어서 재연결할 때마다 **전체 reconcile 비용**을 치른다. 이벤트 id 가 프로세스 재시작에 리셋돼 클라이언트가 id 로 "마지막으로 본 것"을 기억할 수 없다.

### F3. 소켓 난립과 크로스탭 폴링
- **무엇 [관찰]**: 같은 `events/ws` 에 소켓이 **탭당 최대 3개**.
  - `LiveUpdatesProvider` (표준, 백오프 1→15초)
  - `components/transcript/useLiveRunTranscripts.ts:400-426` (자체 소켓, 백오프 1.5→15초)
  - `pages/AgentDetail.tsx:4285-4312` (자체 소켓, **고정 1.5초 재연결**)
  - 같은 파일 `useLiveRunTranscripts.ts:20-23` 에 `TODO(perf)`: 폴링을 서버 push 로 바꿔야 한다는 자인.
- **크로스탭 [관찰]**: `hooks/useSharedPolling.ts` + `lib/cross-tab-poll.ts`(829줄)가 **localStorage 임대 리더 선출**(TTL 8초, 숨김 탭은 4~8초 유예 후 클레임, 보이는 탭이 숨김 리더를 선점)로 한 탭만 폴링하고 `BroadcastChannel` 로 결과를 나눠준다. 복원 폭풍(restore-storm) 완화용(PAP-12556/12557).
- **로그 꼬리 읽기 [관찰]**: `GET /heartbeat-runs/:id/log?offset&limitBytes`(+`/events?afterSeq`)(`ui/src/api/heartbeats.ts:135-157`), 폴링 2초(WS 가 살아 있으면 30초 안전망 `:26-31`), 런당 2MB 바이트 예산·초과 시 눈에 보이는 마커, `dedupeKey`. 런 상세 refetch 는 queued 5초 / running 15초(`AgentDetail.tsx:432-436`).
- **요청 그래프 집계 [관찰]**: `api.get` ~329, `post` ~321, `patch` ~57, `delete` ~56, `put` ~31. 접두사 `/companies` 313, `/issues` 93, `/cases` 32 …, `/approvals` 8, `/decisions` 4. `refetchInterval: 30_000` 이 가장 흔함(Costs 7개 쿼리). `EventSource` 는 `plugins/bridge.ts` 외 미사용.
- **Orbit 대응 verdict**: 소켓/스트림은 **앱당 1개**로 강제(**adopt** — Paperclip 이 어긴 의도를 지킨다). 크로스탭 리더 선출은 **skip**: localhost 단일 사용자에겐 과하고 SSE 연결 수가 적으면 문제가 되지 않는다(브라우저는 HTTP/1.1 에서 도메인당 6연결 제한이 있으니 탭이 많으면 `BroadcastChannel` 로 한 탭만 연결하는 아주 얇은 버전만 고려).
- **함정**: 같은 의도(단일 소켓)를 문서화하고도 코드가 어겼다 → Orbit 은 "스트림을 여는 곳은 한 모듈" 규칙을 테스트(grep 린트)로 막아야 한다.

### F4. 주의 피드 (Attention) — 상태에서 파생하는 "지금 내가 필요한 것" 목록
- **무엇**: 여러 테이블의 상태를 매 요청마다 합쳐 "사람이 필요한 것"만 순서대로 보여주는 피드.
- **메커니즘 [관찰]**
  - 서버 `services/attention.ts`(2036줄): 저장 테이블이 아니라 **파생**. 11종 `sourceKind`: approval, decision, issue_thread_interaction, join_request, recovery_action, productivity_review(legacy), blocker_attention, review, failed_run, budget_alert, agent_error_alert.
  - 항목 필드(`packages/shared/src/types/attention.ts`): `whyNow`(왜 지금), `decisionVerbs[]`(할 수 있는 동사), `inlineResolvable`, `entryRule`/`exitRule`(문자열, 예 `"decisions.status = 'open'"` `attention.ts:1359-1360`), `dedupKey`/`dismissalKey`, `severity`, `rank`, `decideBy`, `snoozedUntil`, `shelf`(30일 방치 시 선반으로, `ATTENTION_AGING_DAYS`), `queues`, kind 별 `detail`, `resolverAudience`.
  - 중복 제거 `betterDuplicate`(`:1921-1925`), 정렬 activity|decide, 커서는 **항목 id 를 인코딩**한 방식이라 항목이 사라지면 400 "Attention cursor no longer matches the filtered feed"(`:1974`).
  - 클라 `ui/src/lib/attention.ts`: 인라인 해결 가능 소스 `{approval, decision, issue_thread_interaction, join_request, review}`(`:28-34`), `buildDeskShelves` 가 "Decide now / New today / Earlier" 로 나눔(`:354-378`, 서버 로직과 UTC 일 경계 lockstep). blocking→blocked 상태 글리프, review→in_review 로 색·아이콘 통일(`doc/design/DECISION-SHEET.md:103-117`, severity 는 칩이 아니라 필터/그룹 차원).
  - 사이드바 배지는 `deskBadgeCount`(오늘 새로 뜬 것 + decide-by 도래/초과, `attention.ts:2029`), 60초 폴링(`Sidebar.tsx:110-116`).
- **Orbit 대응**: Orbit 의 핵심 약속("확인된 범위와 빈틈이 붙은 결정만 사람에게")과 가장 가깝다. **verdict: adapt**.
  - 그대로 가져올 것: **파생 + entry/exit 규칙을 데이터로 남김**(항목이 왜 떴고 언제 사라지는지 설명 가능), `whyNow`, `decisionVerbs`, `dedupKey`, "방치 → 선반" 에이징, 낮은 가치의 항목을 헤더 한 줄로 묶는 번들.
  - 고칠 것: (1) 11종 → Orbit 은 처음엔 **3~4종**(검사 실패/확인 필요, 결정 대기, 만료·재확인 필요, 막힘). (2) 커서를 **정렬 키(rank, id)의 값**으로(항목 존재에 의존하지 않게). (3) 각 항목에 **범위(scope)와 빈틈(gap)** 을 필수 필드로: Paperclip `whyNow` 에는 "무엇을 확인했고 무엇은 못 했는지"가 없다. (4) 알림 피로를 줄이려고 "읽지 못한 답/지적 없음은 승인이 아니다" 같은 Orbit 규칙을 항목 문구 템플릿에 박는다.
- **함정**: 11종 난립(레거시 `productivity_review` 가 남아 있음), 커서 취약, 서버·클라가 일 경계(UTC)를 따로 구현해 lockstep 필요(깨지기 쉬움). 매 요청 파생이라 항목이 많아지면 비용이 커진다 **[추론]** — Orbit 은 로컬 단일 사용자라 괜찮다.
- **교차 참조**: 서버측 설계는 `pc-org-goals.md` F9/F13.

### F5. 결정 카드 (Decisions v1) — Orbit ORB-6 과 직접 비교
- **무엇**: 에이전트가 만든 "이 중에서 고르세요" 카드. 옵션마다 **실행될 효과**가 타입으로 정해져 있다.
- **데이터 모델 [관찰]** (`packages/shared/src/types/decision.ts`, `ui/src/api/decisions.ts`)
  - Decision: `bundleId`, `originAgentId/IssueId/RunId`, `ruleKey`, `options[]`, `inputs[]`, `status: open|decided|expired|cancelled`, `executionStatus: running|succeeded|partial|failed`, `chosenOptionId`, `expiresAt`, `idempotencyKey`, `targetSnapshots`, `continuationPolicy: none|wake_origin_agent`.
  - 옵션 효과 6종: `comment_on_issue`, `create_issue`, `update_issue_status`, `assign_issue`, `cancel_issue_tree`(strict 고정), `resolve_blocker`. 옵션 `staleness: strict|lenient`, `style: default|primary|destructive`.
- **UI [관찰]** `ui/src/components/DecisionCard.tsx`(627줄)
  - 한 줄 **효과 사전 미리보기**(`effectSummary` `:92`).
  - **stale 경고 박스**(`:389-413`, 이전→현재 상태 표시), strict 효과 옵션은 **"Blocked · stale" 비활성**(`:441-444`).
  - `cancel_issue_tree` 는 영향받는 이슈 목록을 보여주고 **식별자를 직접 타이핑**해야 활성(`:495-556`).
  - **항상 있는 "Dismiss — no effects"**(`:561-569`).
  - 종료 상태별 문구와 실행 결과 행(executed/failed/skipped/claimed). 실패 원인 4종(`FAILURE_CAUSE` `:123-128`): `deny_decision_intersection`, `invalid_effect_reference`, `target_changed`, `effect_execution_failed`. 만료 사유: `target_gone`, `target_completed`, `ttl`.
  - `DecisionResolver.tsx`: 결정 시 `crypto.randomUUID()` 로 `idempotencyKey`(`:209`), mutation `retry: 2`(`:151`).
- **서버 [관찰]** `server/src/services/decisions.ts`(786줄), `decision-signing.ts`
  - 생성: advisory lock + 멱등(같은 키·다른 payload 면 409, `:191-251`), 에이전트당 열린 카드 50개 상한, 기본 TTL 7일·최대 30일(`:213-217`).
  - 서명: `signedSpec = HMAC-SHA256(canonical{decisionId, options, targetSnapshots})`, 키는 env `PAPERCLIP_DECISION_SIGNING_SECRET` 또는 0700 디렉터리의 자동 생성 파일, `timingSafeEqual`. **title/body/inputs/expiresAt 은 서명 대상이 아니다**(`decisions.ts:54-56`).
  - `decide()`(`:638-680`): 서명 검증 → 같은 사용자 멱등 재생 → 409 `decision_already_resolved`/`decision_expired` → 옵션·필수 입력 검증 → `UPDATE … WHERE status='open'` **CAS** 로 `decided + executionStatus=running` 선점 → 효과 실행.
  - 효과별 `executeEffect`(`:392-`): 권한 = **사용자 ∩ 카드를 만든 에이전트**(`deny_decision_intersection` `:457-459`), strict 면 대상의 `updatedAt` 스냅샷이 다르면 skipped/`target_changed`(`:460-466`).
  - `sweepExpired`(`:721-783`): running 상태로 60초 넘으면 재개, continuation 재전달, ttl/target_gone/target_completed 만료.
- **Orbit ORB-6 과의 대비** (`<orbit>` 규칙: 접수≠적용, 변경·정책 tree 가 바뀌면 옛 답 만료, `loadEffectiveDecisionEvents` 는 적용된 답만)
  | 항목 | Paperclip | Orbit(ORB-6) | 판단 |
  |---|---|---|---|
  | 결정 → 실행 | 선점 즉시 효과 실행(한 단계) | 접수(accept) → 최신성 재확인 → 적용(apply) 두 단계 | Orbit 이 더 안전. 유지 |
  | 최신성 판정 | 대상 `updatedAt` 시간 비교 | 변경(tree)·정책 sha 바뀌면 만료 | Orbit 이 더 정확(내용 기반) |
  | 서명 범위 | options·targetSnapshots 만 | (카드 파일 + 발급 이벤트) | **Paperclip 은 사람이 본 제목·본문이 서명 밖** — Orbit 은 "사람이 본 것 전부"를 해시 범위에 넣을 것 |
  | 선점 | DB CAS | 파일 배타 생성 + 마지막에 issued 기록 | 같은 발상 |
  | 효과 미리보기 | 있음(typed effects) | 카드 본문 | **adopt**: 적용 시 일어날 일을 한 줄로 |
  | 출구 | 항상 "Dismiss — no effects" | reject/hold | 같음. UI 에서 항상 노출 |
  | 파괴적 확인 | 식별자 타이핑 | - | **adopt**(머지·삭제 계열 동작에) |
  | 열린 카드 상한 | 에이전트당 50 | - | **adopt**(범람 방지) |
- **verdict: adapt** (대부분 채택하되 서명 범위 확장 + 2단계 유지 + 시간 대신 해시).
- **함정**: 서명 키 파일의 "0700" 보호는 **Windows 에서 의미가 없다**(Orbit 개발 환경이 Windows 11) → Orbit 은 키 파일 권한에 기대지 말고 사용자 세션/재확인으로 막는다. `updatedAt` 비교는 내용이 같아도 갱신되면 오탐, 내용이 바뀌어도 시각을 안 건드리면 미탐. 권한 "사용자 ∩ 에이전트" 교집합은 좋은 원칙(**adopt**: 에이전트가 가진 권한 이상을 사람 승인으로 키워주지 않는다).

### F6. 구형 승인(Approvals)과 예산 사고 해결
- **무엇 [관찰]**: 구형 4종(`hire_agent`, `approve_ceo_strategy`, `budget_override_required`, `request_board_approval`), 상태 `pending/revision_requested/approved/rejected/cancelled`, 동작 approve/reject/request-revision/resubmit + 선택적 `decisionNote`. payload 해시·버전 확인 **없음**. `budget_override_required` 는 `/costs` 에서만 해결.
- **예산 사고 [관찰]**: `BudgetIncidentCard` — 해결 = `keep_paused` | `raise_budget_and_resume`(새 한도는 관측 지출보다 커야 함). "합계 < 한도인데 막힌 이유"(정산 대기 런, 미가격 이벤트, 런당 reservation)를 문구로 설명. 대시보드 배너로도 노출. (`pc-budget.md` F13 참조)
- **근거**: `ui/src/pages/Approvals.tsx`, `ApprovalDetail.tsx`, `api/approvals.ts`, `pages/Costs.tsx:49`, `packages/shared/src/types/budget.ts`.
- **Orbit 대응**: 구형 승인은 **skip**(Decisions 로 통합된 형태가 맞음). **"막힌 이유를 숫자와 함께 설명하는 문구"는 adopt** — Orbit 의 HOLD 사유 설명에 그대로 쓸 수 있는 패턴(HoldReason 코드 → 사람 말).
- **함정**: 승인 payload 가 승인 이후 바뀌어도 감지 장치가 없다(해시·버전 없음). Orbit 은 같은 약점을 갖지 않도록 모든 카드에 base/head tree 와 정책 sha 를 묶는다.

### F7. 이슈 스레드 인터랙션과 "누구의 결정인가"
- **무엇 [관찰]**: 이슈 대화 안에서 에이전트가 6종(`ISSUE_THREAD_INTERACTION_KINDS`) 질문·제안·확인을 던진다. `resolverPolicy: anyone|not_creator|human_only`, `continuationPolicy: none|wake_assignee|wake_assignee_on_accept`, 상태 `pending/accepted/rejected/answered/cancelled/expired/failed`. `IssueThreadInteractionCard.tsx` 4013줄. attention 항목에 `resolverAudience` 를 실어 "이 결정은 누구 것"을 표시.
- **실행 정책 [관찰]**: 리뷰/승인 단계가 있고 `maxReviewRounds` 초과 시 책임 있는 사람에게 에스컬레이션(`packages/shared/src/types/issue.ts:730-780`).
- **Orbit 대응**: `resolverPolicy` 의 **`human_only` / `not_creator`(만든 에이전트는 자기 것을 승인 못 함)** 는 Orbit 의 "접수≠적용, 비대화형 CLI 가 신원 확인됨으로 접수하게 하지 않는다"와 같은 방향 → **adopt**. 에스컬레이션 상한(`maxReviewRounds`)도 **adopt**(무한 리뷰 루프 방지). 4013줄 카드는 **skip**(종류 6개를 한 컴포넌트가 처리 — 분해 필요).
- **함정**: 한 파일에 종류별 로직이 몰려 있어 변경 위험이 크다.

### F8. 에이전트 진행 표시와 "확인된 것 vs 말한 것" (Orbit 과 가장 가까운 지점)
- **진행 신호 [관찰]**: `heartbeat.run.progress` 페이로드 `{runId, agentId, issueId, phase, message, currentToolName, lastAssistantSnippet, lastEventAt, updatedAt}` (`server/src/services/heartbeat/run-lifecycle.ts:355-374`). UI 는 `[phase] message` 시스템 로그 줄로 표시(`AgentDetail.tsx:412-422`).
- **정규화된 transcript [관찰]** `packages/adapter-utils/src/types.ts:690-707`: `assistant / thinking / user / tool_call / tool_result / init / result / stderr / system / diff / provider_activity / workspace_change / workspace_file_reference / runtime_request / run_result / run_terminal`.
  - `workspace_change`·`workspace_file_reference` 는 `source: harness_reported | runner_verified` 를 가진다. `complete`, `patchArtifactRef` 도 있음.
  - `run_result`: `disposition: done|blocked|needs_review|yielded`, `objectiveSatisfied`, `verification[{commandOrCheck, status: passed|failed|not_run}]`, `remainingWork[{blocksCompletion}]`, `blocker{reasonCode, unblockAction, scope}`, `artifacts`.
- **UI [관찰]** `components/task-chat/TaskChatProtocolCard.tsx`: `ResultCard :914-996` 는 verification·remainingWork·blocker 를 그리지만 **`objectiveSatisfied` 는 표시하지 않고, verification 은 자기보고인데도 출처 구분 없이 보여준다**. `WorkspaceFileCard :509-535` 는 `runner_verified` 일 때만 "completed" 톤.
- **서버 증거 판정 [관찰]** `server/src/services/native-runtime/evidence-classifier.ts`: 에이전트가 낸 증거 참조를 영구 레코드와 대조해 `accepted | missing | rejected | unverifiable` 로 판정(예: `model_result_event_is_claim_only`). 그러나 **UI 에 `unverifiable / missingRequirements / acceptedEvidenceRefs` 가 노출되지 않는다**(grep 확인). 서버 상태 전이에만 쓴다.
- **Orbit 대응**: 이것이 Orbit 의 약속 "확인된 범위와 빈틈"을 UI 로 구현하는 방법의 청사진이자, **Paperclip 이 놓친 부분**이다. **verdict: adapt (핵심)**.
  - 화면의 모든 "완료/통과" 표시에 **출처 배지**: `러너가 확인함(receipt sha)` vs `에이전트가 말함`.
  - `run_result.remainingWork` → Orbit 의 **빈틈(gap) 목록**(`blocksCompletion` 이면 결정 불가 = HOLD 사유).
  - 서버 판정(accepted/missing/rejected/unverifiable)을 그대로 화면에 노출: "확인함 2 · 확인 못함 1 · 거부 0".
  - "지적 없음 ≠ 승인"(ORB-13) 문구를 AI 리뷰 카드에 상설 표시.
  - transcript 는 `TranscriptEntry` 유니온(리터럴 유니온 + 평범한 객체)이라 Orbit 의 "클래스·enum 금지" 규칙과도 잘 맞음 → 정규화 방식 **adopt**.
- **함정**: 정규화 레이어를 어댑터별 `parseStdoutLine` 이 담당 → 어댑터 품질에 따라 UI 표시가 달라진다. 자기보고를 근거처럼 보여주는 건 사용자 신뢰를 잘못 키운다.

### F9. 중단 / 일시정지 UX
- **무엇 [관찰]**: 입력창의 Stop = "Pause work"(보류, hold)이고 **취소(cancel)와 별개**. 일시정지 중엔 amber 배너 "Task is paused. Resume this task…", 그 사이 댓글은 409, Resume 시 wake 옵션 제공. 런 메뉴: Stop run / Stop and cancel / Stop and done / View run. 대기 중 메시지는 QUEUED 로 표시되고 Interrupt/Cancel 가능. 이슈 채팅은 "MISSING ISSUE DISPOSITION" 시스템 공지도 띄운다.
- **근거**: `doc/composer-stop.md`, `DESIGN.md:104`, 스크린샷 `PAP-10535-live-run-menu-after.png`.
- **Orbit 대응**: ORB-12(에이전트 위임: 중단/권한). **verdict: adapt** — "중단 = 보류(되돌릴 수 있음) / 취소 = 종료(되돌릴 수 없음)"를 **다른 동사·다른 색**으로 분리. Orbit 은 보류 시 "worktree 후보 고정 상태 유지"가 자연스럽다.
- **함정**: 동작 4개(Stop run / Stop and cancel / Stop and done / pause)가 한 메뉴에 섞여 처음 보는 사람은 차이를 알기 어렵다 **[추론]**.

### F10. 예산·비용 화면
- **무엇 [관찰]**: Costs 탭 `overview / budgets / providers / billers / finance / decisions / fast-responses`(`pages/Costs.tsx:49`), 30초 폴링, 기간 프리셋. 정책 `scope: company|agent|project`, `metric: billed_cents`, `window: calendar_month_utc|lifetime`, `warnPercent`(소프트), `hardStopEnabled`, `unpricedUsagePolicy: block|allow`, 런당 reservation. `BudgetPolicyCard`(관측·남은 금액·진행바 상태색, "정산 대기 런 N / 미가격 이벤트 N" 경고). 에이전트 `pauseReason: manual|budget|system|company_archived|import`.
- **Orbit 대응**: 예산은 `pc-budget.md` 가 주 담당. UI 쪽에서 가져올 것은 (1) **소프트 경고 → 하드 정지 두 단계**의 시각 구분, (2) **"왜 멈췄나(pauseReason)"를 상태에 항상 표시**, (3) **미가격(모르는 비용) 정책이 `block` 이 기본**인 fail-closed 감각 — Orbit 의 "unknown 을 PASS 로 가는 길을 만들지 않는다"와 일치 → **adopt**.
- **함정**: 탭 7개로 정보가 퍼져 있음. 소프트/하드 한도가 사용자에게 설명 없이 노출됨(문구 보강 필요).

### F11. 감사·타임라인
- **무엇 [관찰]**: `activity/{runs,costs,budgets,timeline}` 허브. Work Timeline 은 의존성 없는 **인라인 SVG Gantt**, 500행 페이지(`pages/Timeline.tsx`, 타입 `work-timeline.ts`).
- **Orbit 대응**: **adapt** — SM 시나리오의 월간 보고서·공수 시각화에 Gantt 형태가 쓸 만하고 SVG 로 의존성 없이 가능함을 보여주는 사례. 영수증/결정 이벤트 로그 위에 얹는 읽기 전용 뷰로.
- **함정**: 500행 페이지 단위라 긴 기간 탐색은 불편 **[추론]**.

### F12. 조직도·목표·하트비트 설정 UI
- **조직도 [관찰]**: `pages/OrgChart.tsx`(673줄) — 라이브러리 없이 SVG 로 트리 레이아웃 계산, 팬/줌/핀치(`:19-26, 66-93`). → **adapt**: 의존성 0 제약에서 좋은 선례. 단 이것은 "보고선" 시각화이지 Orbit 의 "프로젝트별 담당 에이전트"에는 목록+상태 칩이 더 맞다 **[추론]**.
- **목표 [관찰]**: Goals 페이지는 63줄 + `GoalTree` 119줄의 단순 트리이고 사이드바 링크도 플래그 뒤(`Sidebar.tsx:105`). 제품 문서의 "모든 일은 목표로 추적"과 UI 는 약하게만 연결(이슈 `ancestors` 브레드크럼). → **skip**: 목표→일감 연결은 브레드크럼 정도면 충분. (서버 모델은 `pc-org-goals.md`)
- **하트비트 설정 [관찰]**: 에이전트 설정의 `runtimeConfig.heartbeat{enabled, intervalSec 기본 300}`(`AgentConfigForm.tsx:1976-2007`). 루틴 정책 상수: `concurrency: coalesce_if_active|always_enqueue|skip_if_active`, catch-up `skip_missed|enqueue_missed_with_cap`, trigger `schedule|webhook|api`(`constants.ts:633-668`). → UI 는 단순 폼; 정책 이름만 가져온다(**adapt**). (`pc-heartbeat.md` 참조)

### F13. 모바일
- **무엇 [관찰]**: 하단 내비(md 미만, 불투명 `bg-muted`, safe-area, 배지 99+, `MobileBottomNav.tsx`); 스크롤 누적 기반 숨김/표시(`hooks/useMobileNavVisibility.ts` + `lib/mobile-nav-scroll.ts` `MobileNavScrollTracker`, 작은 반전·Safari 바운스 무시); 터치 컨트롤 44px 토큰; 편집 컨트롤 최소 16px(Safari 자동 확대 방지); `min-h-dvh`; 모바일 태스크 패널 전체화면 + 탭 선택기; 모바일 스레드 초기 로딩 15초 상한(`DESIGN.md:50-75, 144`).
- **Orbit 대응**: Orbit 은 localhost 웹이라 모바일 우선순위는 낮지만, 메신저 게이트웨이(Hermes 방향)에서 "결정 카드를 폰으로"가 올 수 있다. 숨김/표시 스크롤 규칙, 44px, 16px 규칙은 **adopt**(CSS 몇 줄). 하단 내비에 결정 큐가 없는 점은 **반면교사**: Orbit 은 결정 큐를 모바일 내비 첫 칸에.

### F14. 디자인 시스템과 규율
- **무엇 [관찰]**
  - `DESIGN.md` 8원칙: 한 가지 방식, 토큰만 사용, 구조로 위계, **상태 체계화(running/paused/blocked/awaiting-approval/over-budget 한 벌)**, 기계값은 모노스페이스, 한 개념 한 이름("task"), 에이전트가 수정 가능.
  - 토큰 단일 소스 `ui/src/index.css`(Tailwind v4, OKLCH, `--status-task-*`/`--status-agent-*` `:206-245`, 라이트/다크 AA 튜닝, 곱셈식 radius 사다리 `--radius` 0.5rem, 모션 토큰 `--motion-duration-*`/`--motion-ease-*` + reduced-motion 시 0).
  - `scripts/check-token-gates.mjs`: 하드코딩 hex/임의 px/font-size 를 린트로 금지(+ allowlist).
  - Storybook 시각 회귀 510+ 스냅샷, `maxDiffPixels 0`(`tests/storybook-visual`).
  - `StatusGlyph`(Lucide 한 가족, 상태→아이콘, 크기 14/16/20)를 태스크 목록·결정 카드·미리보기가 공유.
  - `doc/design/DECISION-SHEET.md`: 런별 인간 리뷰 결정 기록 — 팔레트 클래스 부채 3,115곳, `animate-in` 이 `tailwindcss-animate` 미설치라 **죽은 CSS**(`:196`), 퀵룩 포커스 루프 버그 수정 등.
  - `design/pap-14557-monitor-visibility/`: SVG 와이어프레임 + 단일 HTML 리뷰 페이지. 앱 내 `/ux-lab/*` 실험 라우트, `DesignGuide` 페이지.
- **Orbit 대응**: **adopt (방식), skip (스택)**. 의존성 0 이므로 Tailwind/Storybook 대신: (1) CSS 변수 토큰 한 파일, (2) 상태 어휘 표(HOLD/PASS/EXPIRED/APPLYING… 한 벌 → 색·글리프·문구), (3) 토큰 위반을 잡는 `node --test` 린트(`test/docs/` 의 금지어 린트와 같은 방식), (4) 시각 회귀는 후순위(의존성 필요).
- **함정**: 규율이 있어도 부채 3,115곳이 남음 → 처음부터 린트를 CI 에 걸지 않으면 쌓인다. 죽은 CSS(`animate-in`)는 "린트가 못 잡는 의존 누락" 사례.

### F15. 토스트·알림 억제 정책
- **무엇 [관찰]**: `context/ToastContext.tsx:70-73` — 최대 5개, TTL ≤ 15초, dedupe 20초. `LiveUpdatesProvider` 는 쿨다운 10초당 3회, **지금 보고 있는 화면의 상태 변화는 토스트 금지**(`DESIGN.md:98-104`), 5분 이상 늦게 도착한 종료 이벤트는 조용히 갱신, 취소는 중립 회색.
- **Orbit 대응**: **adopt** — "확인이 필요한 것만 사람에게"라는 Orbit 약속을 알림 층에서 지키는 장치. 보고 있는 화면 / 늦은 이벤트 / 같은 사건 반복을 모두 침묵시키는 규칙을 표로 명문화.

### F16. 키보드·커맨드 팔레트
- **무엇 [관찰]**: Cmd/Ctrl+K 팔레트; 주의 큐 j/k/Enter/x(`WhatNeedsMe.tsx:464-507`, `lib/keyboardShortcuts.ts` `resolveAttentionQueueKeyAction`; **선택 링은 키보드로 선택했을 때만** 표시); 인박스 아카이브/실행취소; 이슈 상세 `g` 계열.
- **Orbit 대응**: **adopt** — 결정 큐를 키보드로만 처리 가능하게(개발자 편의). `?decisionId=` 딥링크(`:356-379`)도 **adopt**(터미널 CLI 출력에서 웹 카드로 바로 이동).

### F17. 결정 큐 상호작용 디테일 (WhatNeedsMe)
- **무엇 [관찰]**: 첫 인라인 해결 가능 카드를 자동 펼침(`:381-388`), 낙관적 hide/restore + **8초 Undo 토스트**(`:415-458`), 점진 렌더 50행 + 100행씩(`:59-62`), 커튼(Snoozed / Dismissed / Aging / Decided / Expired, `:633-757`), 번들 헤더("Planner proposed 6 decisions", `:768-801`), "You're all caught up" 빈 상태, 필터/그룹/정렬을 localStorage 저장.
- **Orbit 대응**: **adopt**. 특히 (1) 첫 카드 자동 펼침(빠른 처리), (2) Undo(단, Orbit 에서는 "접수 취소"만 가능하고 "적용 후"는 불가 — 적용된 것은 되돌리는 별도 결정), (3) "다 처리됨" 빈 상태가 곧 제품 약속의 증거.

### F18. 온보딩·빈 상태
- **무엇 [관찰]**: `OnboardingWizard.tsx`(3194줄) 4단계 — "Name your organization → Create your first agent → Connect a model → Review"(`components/onboarding/Stepper.tsx:34-42`), 회사당 1회 자동 열림(`claimOnboardingOffer`). 제품 목표 "첫 성공까지 5분"(`doc/PRODUCT.md`). Progressive disclosure(요약 → 체크리스트/산출물 → 원시 로그).
- **Orbit 대응**: **adapt** — Orbit 온보딩은 "저장소 승인(`orbit repo add`) → 검사 정책 확인 → 첫 검사 → 첫 영수증"이 자연스러운 3~4단계. 5분 목표는 **adopt**.
- **함정**: 마법사 한 파일이 3194줄.

### F19. PWA·캐시·보안 헤더 성격
- **무엇 [관찰]**: `public/sw.js` — 빌드 ID 스탬프, `skipWaiting` + `controllerchange` 리로드, **해시된 `/assets/*` 만 캐시, `/api`·인증 페이지는 캐시 안 함, 오프라인이면 정적 503 안내**. `site.webmanifest` 는 `display: "browser"`(standalone 아님).
- **Orbit 대응**: localhost 웹이므로 서비스 워커는 **skip**. 다만 "인증이 걸린 응답은 절대 캐시하지 않는다"는 원칙은 ORB-14 의 `Cache-Control: no-store` 로 **adopt**.

### F20. 플러그인·어댑터 UI 확장
- **무엇 [관찰]**: 플러그인 UI 가 호스트 정적 서버에서 **동적 ESM `import()`** 로 같은 출처에서 실행(`plugins/slots.tsx:1-20`, 슬롯 17종 `constants.ts:1477-1496`). 격리는 에러 바운더리뿐, **권한 격리 없음**. 외부 어댑터 transcript 파서는 Web Worker + `new Function` 이고 전역(`fetch` 등)을 `undefined` 로 덮는 방식(`adapters/sandboxed-parser-worker.ts`) — 샌드박스로는 약하다 **[추론: Worker 안에서 `importScripts`·`postMessage`·prototype 경로 등 우회 가능성; 직접 검증은 안 함]**. 어댑터별 `UIAdapterModule`(`ConfigFields`, `parseStdoutLine`, `transcriptPresentation`).
- **Orbit 대응**: **skip** (동적 코드 실행 UI 확장). 두뇌 어댑터는 서버측 규격 + **선언형 표시 규칙**(어떤 필드를 카드의 어느 칸에 놓는지 JSON) 정도만. Orbit 규칙 "AI 출력을 실행하지 않는다"와 정면으로 충돌.

### F21. 번들·의존성·i18n
- **번들 [관찰]**: `ui-dist` 18MB, JS 청크 274개, 메인 `index-xCoSuYwt.js` 6.6MB + CSS 0.5MB, 소스맵 없음. 의존성: react 19, react-router 7, @tanstack/react-query 5, i18next, lucide-react, radix-ui, tailwind 4, vite 8, storybook 10, @assistant-ui/react, @mdxeditor/editor, mermaid, cytoscape, katex.
- **i18n [관찰]**: 로케일 파일 39개지만 각 파일에 키 **3개**(`app.noCompanies.*`)뿐, `useTranslation` 쓰는 파일은 `App.tsx` 하나 → 사실상 영어 하드코딩.
- **Orbit 대응**: 번들은 **skip**(의존성 0 → 서버 렌더 HTML + 소량 바닐라 JS/TS). i18n 은 처음부터 **문구 표 하나(한국어/영어)** 로 시작하고 "가짜 로케일 파일을 늘리지 않는다"를 반면교사로.

### F22. 실시간 채널의 보안 경계 (ORB-14 에 직접 쓸 점검 항목)
- **관찰 1**: `live-events-ws.ts` 에는 `Origin`/`Host` 검사가 **없다**. 파일 안에서 URL 파싱(`:390`) 외에 헤더 검사를 하지 않는다.
- **관찰 2**: 호스트 가드 `private-hostname-guard.ts` 는 `app.use(privateHostnameGuard(...))`(`server/src/app.ts:595`)로 **Express 파이프라인**에 걸려 있다. 웹소켓 `upgrade` 는 `server.on('upgrade')` 로 별도 처리되고(`index.ts:~985`의 `setupLiveEventsWebSocketServer(server, …)`) Express 미들웨어를 지나지 않는다 **[추론: Node http `upgrade` 이벤트는 Express 라우팅을 거치지 않는다 — Node 일반 지식]**.
- **관찰 3**: `local_trusted` 모드에서 토큰이 없으면 `board`(최고 권한 사용자) 로 바로 인정(`live-events-ws.ts:147-155`), 기본 바인딩은 `127.0.0.1`(`server/src/config.ts:194`).
- **관찰 4**: 토큰은 `?token=` 쿼리로도 받는다(`:142-144`) → URL 에 남는다(접근 로그·히스토리).
- **추론(가능성)**: 로컬 사용자가 방문한 악성 웹페이지가 `ws://127.0.0.1:<port>/api/companies/<id>/events/ws` 를 열면(Cross-Site WebSocket Hijacking) 또는 DNS rebinding 으로 Host 가드를 우회하면 이벤트를 받을 수 있다. 회사 id(UUID)를 알아야 하고 페이로드가 최소화돼 있어 피해는 제한적이지만 **방어가 구조적으로 비어 있다**. **[모름]** 실제 실행으로 재현하지 않았다.
- 같은 서버의 **변경 요청(POST 등)** 은 `board-mutation-guard.ts` 가 `Origin`/`Referer` 신뢰 출처를 요구한다(local_implicit 등은 면제) → 쓰기는 막고 **읽기 스트림은 비어 있는 비대칭**.
- **Orbit 대응 (ORB-14 요구사항으로 직행)**: 스트림 엔드포인트에도 **Host allowlist + Origin allowlist + 세션 쿠키(HttpOnly, SameSite=Strict) + Cache-Control no-store** 를 일반 요청과 같은 함수로 통과시킨다. 요청 Host 값을 오류 문구에 에코하지 않는다(Paperclip `private-hostname-guard` 가 이미 그렇게 함 → **adopt**). 토큰을 쿼리스트링으로 받지 않는다.

---

## 4. Orbit 적용 제안

### 4.1 우선순위
| 순위 | 항목 | 근거 절 | verdict |
|---|---|---|---|
| P0 | 첫 화면 = 결정 큐(범위·빈틈·HOLD 사유 포함), 빈 상태 "다 처리됨" | F1·F4·F17 | adapt |
| P0 | 모든 "완료/통과" 표시에 출처 배지(러너 확인 vs 에이전트 주장) + 빈틈 목록 | F8 | adapt |
| P0 | 스트림/세션 보안: Host+Origin+세션 쿠키를 SSE 에도 적용 | F22 | adapt |
| P0 | 결정 카드: 효과 미리보기, stale 시 옵션 비활성, 파괴적 동작 식별자 타이핑, 항상 무효과 출구, 열린 카드 상한 | F5 | adopt |
| P1 | 서버→화면 SSE + `Last-Event-ID` 링버퍼, 300ms 배치, 숨은 탭 정지, 폴링 폴백, 재연결 reconcile, 스트림은 앱당 1개 | F2·F3 | adapt |
| P1 | 상태 어휘 한 벌(색·글리프·문구) + 토큰 린트 | F14 | adopt |
| P1 | 알림 억제 표(보고 있는 화면·늦은 이벤트·반복) | F15 | adopt |
| P1 | 키보드(j/k/Enter/x)·딥링크·Undo(접수 취소) | F16·F17 | adopt |
| P2 | 중단=보류 / 취소=종료 분리 (ORB-12) | F9 | adapt |
| P2 | 조직도(SVG), 타임라인(SVG Gantt), 예산 사고 카드 | F11·F12·F10 | adapt |
| skip | Inbox 은유, Conference Room 채팅, 플러그인 UI 슬롯, 샌드박스 워커, 크로스탭 리더 선출, 서비스 워커, 40개 플래그, 껍데기 i18n, React/Vite 번들 | F3·F19·F20·F21 | skip |

### 4.2 데이터 모델 스케치 (Orbit 규칙: 리터럴 유니온 + 평범한 객체, 클래스·enum 없음, 코어 파일에 호스트 단어 없음)

```ts
// 주의 항목(파생, 저장 안 함) — Paperclip attention 항목에서 범위·빈틈을 추가
type AttentionKind = "check_failed" | "decision_open" | "answer_expired" | "blocked";
type AttentionItem = {
  id: string;                    // 안정적 키: kind + dedupKey 해시
  kind: AttentionKind;
  whyNow: string;                // 왜 지금 사람에게 왔나
  scope: { repo: string; baseCommit: string; headTree: string; policySha: string };
  gaps: { code: string; text: string; blocksDecision: boolean }[];   // 확인 못 한 것 (빈틈)
  confirmed: { code: string; receiptSha: string }[];                 // 러너가 확인한 것
  claimed: { code: string; by: string }[];                           // 에이전트가 말했지만 미확인
  verbs: ("approve" | "reject" | "hold" | "open")[];
  entryRule: string;             // 사람이 읽는 문구 (왜 떴나)
  exitRule: string;              // 언제 사라지나
  decideBy?: string;
  rank: number;                  // 커서는 (rank, id) 값으로 — 항목 존재에 의존 금지
};

// 결정 카드 확장 — Paperclip 의 효과·출구 개념을 접수/적용 2단계에 맞춤
type CardOption = {
  id: string;
  label: string;
  style: "default" | "primary" | "destructive";
  effectSummary: string;         // 적용 시 일어날 일 (한 줄 미리보기)
  requiresTypedConfirm?: string; // 파괴적일 때 사람이 직접 쳐야 하는 식별자
  staleness: "strict";           // Orbit 은 기본 strict (lenient 두지 않음)
};
// 서명/해시 범위: title·body·options·inputs·scope(headTree, policySha)·expiresAt  ← 사람이 본 것 전부
```

### 4.3 SSE 이벤트 봉투 스케치
```
id: <단조 증가 정수, 재시작 후에도 이어지도록 파일/sqlite 에 마지막 값 저장>
event: dirty
data: {"topics":["attention","receipts:<repoId>"],"ts":"2026-10-13T..."}   // 내용 없이 "무엇이 바뀌었나"만
```
- 재연결 시 `Last-Event-ID` 이후만 재생(링버퍼 N개 초과면 `reset` 이벤트 → 클라는 전체 reconcile).
- 이벤트 전달 직전 세션/권한 재확인(Paperclip `live-events-ws.ts:276-343` 방식).

### 4.4 ORB-14 체크리스트 (이 레인이 직접 기여하는 항목)
1. 스트림 엔드포인트가 일반 요청과 **같은** Host/Origin/세션 검사 함수를 거친다 (Paperclip 은 WS 가 이 경로 밖).
2. 쿼리스트링 토큰 금지, 응답 `Cache-Control: no-store`.
3. 모든 결정 카드 화면에 `scope`(base/head tree·정책 sha)와 `gaps` 를 필수 표시. gaps 가 `blocksDecision` 이면 approve 버튼을 비활성화하고 사유를 문구로.
4. "완료/통과" 글리프는 `confirmed` 에서만 파생. `claimed` 는 다른 글리프·색(점선 테두리 등).
5. 스트림을 여는 모듈은 한 곳, 다른 곳에서 `EventSource` 를 쓰면 린트 실패.
6. 토큰·상태 어휘 린트는 `test/` 에 `node --test` 로.

---

## 5. 함정 모음 (Paperclip UI/UX 가 겪은/겪을 문제)
1. 결정 큐가 실험 플래그 뒤에 숨고 모바일 내비에도 없다 → 가장 중요한 기능이 가장 안 보임 (`Sidebar.tsx:106-109`, `MobileBottomNav.tsx:46-72`).
2. 같은 WS 에 탭당 최대 3개 소켓, 재연결 정책 3종(1→15초 / 1.5→15초 / 고정 1.5초). 스스로 `TODO(perf)` 를 남김 (`useLiveRunTranscripts.ts:20-23`, `AgentDetail.tsx:4285-4312`).
3. 라이브 이벤트에 재생 버퍼가 없고 id 가 재시작마다 리셋 → 재연결마다 전체 reconcile (`live-events.ts`, `LiveUpdatesProvider.tsx:2027-2029`).
4. Attention 커서가 항목 id 를 인코딩 → 항목이 사라지면 400 (`attention.ts:1974`).
5. stale 판정이 대상 `updatedAt` 시간 비교 → 오탐/미탐 (`decisions.ts:460-466`).
6. 결정 서명이 title/body/inputs/expiresAt 을 포함하지 않음 → 사람이 본 문구가 서명 밖 (`decisions.ts:54-56`).
7. `verification`(자기보고)에 출처 구분이 없고 `objectiveSatisfied` 와 서버 증거 판정이 UI 에 안 나옴 (`TaskChatProtocolCard.tsx:914-996`, `evidence-classifier.ts`).
8. WS 업그레이드 경로에 Origin/Host 검사 없음 + `local_trusted` 무토큰 board 권한 + 쿼리스트링 토큰 (`live-events-ws.ts:142-155, 390`).
9. 서명 키 파일의 0700 보호는 Windows 에서 무의미 (`decision-signing.ts`).
10. 플러그인 UI 가 같은 출처에서 동적 import 로 실행, 권한 격리 없음; 파서 샌드박스는 약함 (`plugins/slots.tsx`, `sandboxed-parser-worker.ts`).
11. i18n 껍데기: 39개 로케일에 키 3개, 실제 번역 사용 1파일.
12. 거대 파일(IssueDetail 8573줄, AgentDetail 4810, IssueThreadInteractionCard 4013, Inbox 3352, OnboardingWizard 3194), 번들 18MB.
13. 실험 플래그 약 40개 → 같은 제품이 설정마다 다른 화면(`packages/shared/src/types/instance.ts`).
14. `animate-in` 죽은 CSS(`tailwindcss-animate` 미설치), 팔레트 클래스 부채 3,115곳 (`DECISION-SHEET.md:196`).
15. 제품 문서("산출물 우선, 로그 중심 금지")와 실제 UI(런 카드·transcript 중심)의 간극.
16. Goals 문서상 핵심인데 UI 는 63줄 + 플래그 뒤 링크.

---

## 6. 열린 질문
1. **[모름]** WS 업그레이드가 어떤 형태로든 Origin/Host 검사를 거치는지 — 이 레인은 `live-events-ws.ts` 와 `app.ts` 만 확인했고 실행으로 재현하지 않았다. (리버스 프록시 등 배포 구성에서 막고 있을 가능성)
2. **[모름]** 결정 옵션 `staleness` 의 기본값과 UI 에서 어떻게 정해지는지.
3. **[모름]** Decisions 를 실험 플래그로 둔 이유(성숙도/롤아웃).
4. IssueDetail / AgentDetail 전체 동작은 샘플링만 했다 — 특히 이슈 상세에서 결정 카드가 노출되는 정확한 위치.
5. Orbit 웹을 SSE 로 갈지 수동 WS 로 갈지 — 권장은 SSE + `Last-Event-ID`(의존성 0, 재생 지원, 단방향 충분). 양방향 필요 사례(실시간 로그 입력)가 생기는지 ORB-12 와 확인.
6. 의존성 0 바닐라 TS 프런트에서 상태 어휘·토큰 린트를 어떻게 구현하나(템플릿 문자열 + CSS 변수 + `node --test` 린트 제안).
7. "범위·빈틈"을 사람이 한눈에 읽는 시각 문법(예: 확인됨=실선, 주장=점선, 빈틈=빗금)의 사용성 — 사용자 시험 필요.
8. SM 시나리오(여러 고객사)에서 첫 화면이 프로젝트별로 갈라야 하는지, 합쳐서 한 큐로 둘지.

---

## 7. 증거 인덱스

### 대상 repo (`PC/`)
- 라우팅·첫 화면: `ui/src/App.tsx:156, 702`; `ui/src/pages/Dashboard.tsx:61, 377-555`; `ui/src/pages/DashboardLive.tsx:9, 50-59`; `packages/shared/src/types/dashboard.ts:27`
- 사이드바·모바일: `ui/src/components/Sidebar.tsx:105-116, 190-198`; `ui/src/components/MobileBottomNav.tsx:46-72`; `ui/src/hooks/useMobileNavVisibility.ts`; `ui/src/lib/mobile-nav-scroll.ts`
- 배지·인박스: `ui/src/lib/inbox.ts:1319`
- 실시간(서버): `server/src/services/live-events.ts`; `server/src/realtime/live-events-ws.ts:142-155, 257-266, 276-343, 335, 390`; `server/src/index.ts:~985`; `server/src/app.ts:585-600`; `server/src/middleware/board-mutation-guard.ts`; `server/src/middleware/private-hostname-guard.ts`; `server/src/config.ts:194`; `packages/shared/src/constants.ts:942-956`
- 실시간(클라): `ui/src/context/LiveUpdatesProvider.tsx:1951-2029`; `ui/src/lib/query-invalidation-batcher.ts`; `ui/src/components/transcript/useLiveRunTranscripts.ts:20-23, 400-426`; `ui/src/pages/AgentDetail.tsx:412-436, 4285-4312`; `ui/src/api/heartbeats.ts:26-31, 135-157`; `ui/src/hooks/useSharedPolling.ts`; `ui/src/lib/cross-tab-poll.ts`; `ui/src/lib/page-visibility.ts`
- 주의 피드: `server/src/services/attention.ts:1359-1360, 1921-1925, 1974, 2029`; `packages/shared/src/types/attention.ts`; `ui/src/lib/attention.ts:28-34, 354-378`; `ui/src/pages/WhatNeedsMe.tsx:59-62, 356-388, 415-458, 464-507, 633-801`; `ui/src/lib/keyboardShortcuts.ts`
- 결정 카드: `packages/shared/src/types/decision.ts`; `ui/src/api/decisions.ts`; `ui/src/components/DecisionCard.tsx:92, 123-128, 389-413, 441-444, 495-569`; `ui/src/components/DecisionResolver.tsx:151, 209`; `server/src/services/decisions.ts:54-56, 191-251, 213-217, 392-466, 638-680, 721-783`; `server/src/services/decision-signing.ts`
- 승인·스레드: `ui/src/pages/Approvals.tsx`, `ApprovalDetail.tsx`, `api/approvals.ts`; `ui/src/components/IssueThreadInteractionCard.tsx`; `packages/shared/src/types/issue.ts:730-780`
- 진행·증거: `server/src/services/heartbeat/run-lifecycle.ts:355-374`; `packages/adapter-utils/src/types.ts:690-707`; `ui/src/components/task-chat/TaskChatProtocolCard.tsx:509-535, 914-996`; `server/src/services/native-runtime/evidence-classifier.ts`
- 예산·조직: `ui/src/pages/Costs.tsx:49`; `packages/shared/src/types/budget.ts`; `packages/shared/src/constants.ts:633-668, 875-894, 1477-1496`; `ui/src/pages/OrgChart.tsx:19-26, 66-93`; `ui/src/components/AgentConfigForm.tsx:1976-2007`; `ui/src/pages/Timeline.tsx`
- 디자인·문서: `DESIGN.md:50-75, 98-104, 144`; `ui/src/index.css:206-245`; `scripts/check-token-gates.mjs`; `doc/design/DECISION-SHEET.md:103-117, 196`; `doc/composer-stop.md`; `doc/PRODUCT.md:148, 162-169`; `ui/src/context/ToastContext.tsx:70-73`; `ui/public/sw.js`; `ui/public/site.webmanifest`
- 플러그인·파서: `ui/src/plugins/slots.tsx:1-20`; `ui/src/adapters/sandboxed-parser-worker.ts`
- 스크린샷: `screenshots/PR-8000-home-flag-on.png`, `PR-8000-task-thread-flag-on.png`, `PAP-10535-live-run-menu-after.png`, `PAP-9841-workspace-diff.png`
- 온보딩: `ui/src/components/OnboardingWizard.tsx`; `ui/src/components/onboarding/Stepper.tsx:34-42`

### Orbit 쪽 (`<orbit>`, 읽기 전용 참조)
- `CLAUDE.md`(접수≠적용, `loadEffectiveDecisionEvents`, fail-closed `HOLD`), `docs/planning/decisions.md`, 브리프 `<scratch>/orbit-brief.md`
