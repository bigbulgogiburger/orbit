# 화면 (`ui/` → `web/`)

> 참조 시점: `ui/src/` 의 페이지·컴포넌트·훅·`lib/` 를 고치거나, 새 화면·버튼·카드 답 흐름·연결 마법사를 더할 때, 화면 빌드 도장(`web/.build-stamp`)이 어긋날 때
> 갱신 트리거: 해시 길(`lib/route.ts` `ROUTES`)·페이지가 늘 때, 실시간(SSE) 다시 읽기·활동 읽기 방식이 바뀔 때, CSP 우회 장치(`csp-style-singleton`)·빌드 설정(`vite.config.ts`)·도장 규칙(`scripts/stamp.mjs`)이 바뀔 때, 화면이 서버 소스를 새로 import 할 때

화면 말·틀 규칙(머리·주 버튼·양식 모양, 공용 틀, UAT43~47, #429 화면 혁신, 「버튼」·긴 줄표·해요체·조사)은 [ui-copy.md](ui-copy.md) 로 나눴다. 이 문서는 구조·데이터 흐름·기능별 메모만 둔다.

## 개요
- 스캔 경로: `ui/package.json`·`vite.config.ts`·`components.json`·`tsconfig.json`, `ui/src/{main,app}.tsx`, `pages/*.tsx`(25개), `components/*.tsx`(51개) + `components/ui/*.tsx`(shadcn 19개), `hooks/*`(7개), `lib/*.ts`(58개), `ui/scripts/stamp.mjs`, 이 화면을 읽는 루트 시험(`grep -rl "ui/src" test | wc -l` = 파일 213개, `test/helpers` 9개 포함)
- 스택: React 19.3 · TypeScript 7 · vite 8 · Tailwind 4(`@tailwindcss/vite`) · shadcn 4(style `radix-maia`, `radix-ui`·`cmdk`·`lucide-react`) · 글꼴 `pretendard`(번들 안, dynamic subset). ts·tsx 약 32K 줄
- 방향: 콘솔 + 에이전트 피드 - 사이드바(`app-sidebar.tsx`)·⌘K(`command-palette.tsx`)·홈(활동 띠 + 결정 대기열)·Linear식 목록. 마스코트 "오브"(`mascot.tsx`)
- 서버 쪽(세션·CSRF 검사·권한 표·API 길)은 [web-api.md](../../../../.claude/docs/reference/web-api.md)

## 아키텍처
```mermaid
graph TD
  main[main.tsx<br/>GET /api/session → csrf · SSE 연결] -->|401| login[pages/login.tsx]
  main --> app[app.tsx<br/>사이드바 · 위 막대 · ErrorBoundary]
  app --> route[hooks/use-route → lib/route.ts<br/>해시 길 #/projects/…]
  route --> pages[pages/*.tsx 25개]
  pages --> useApi[hooks/use-api.ts<br/>createReader 공용 읽기 · skeleton · 조용히 다시 읽기]
  pages --> action[components/common ActionButton · one-act DecidePanel<br/>변경 요청]
  useApi & action --> api[lib/api.ts<br/>JSON + X-Orbit-CSRF]
  sse[/api/events SSE 'change'/] -->|250ms 묶음 bumpChange| store[lib/store.ts changeStore · projectChange · attentionChange · deployChange]
  sse -->|topic activity 만| act[use-api bumpActivity → hooks/use-activity /api/activity]
  store --> useApi
```

## lib 묶음 (61개 - 대부분 React 없는 순수 함수, 시험이 직접 import)
| 묶음 | 파일 | 무엇 |
|------|------|------|
| 바탕 | `api` · `store` · `route` · `types` · `utils` · `format` · `csp-style-singleton` · `session-change` | 요청(CSRF)·작은 저장소·해시 길·서버 응답 사본·시각 글·CSP 우회·다른 탭 로그인 바뀜(ORB-245) |
| 권한·빈 화면·초점 | `permissions` · `empty` · `form-why` · `required-hint` · `focus-return` · `focus-section` · `project-pick` · `folders` | 권한 표 한 곳(ORB-244)·먼저 할 일·꺼진 버튼 이유·필수 칸 안내·창 닫은 뒤 초점 |
| 결정·승인 카드 | `decision` · `one-act` · `one-act-card` · `approvals` · `card-text` · `confirm` · `concurrent` | 답·적용·효력, 한 번에 끝나는 결정(#429), 카드 글, 확인창 글, 두 탭 충돌 |
| merge·배포 | `merge-gate` · `deploy-guide` · `deploy-text` · `deploy-wizard` · `deploy-rules-help` | 머지 게이트 표시, Jenkins 안내·마법사·파라미터 규칙, `deploy-text.ts`의 배포 순서·저장소 선택 도우미 |
| 연결 마법사(ORB-431) | `paste-connect` · `connect-paste-fields` · `connect-steps` · `server-wizard` | 붙여 넣은 ssh 명령·ssh config·Jenkins 주소·지문 해석, 단계 줄 |
| 실행·활동 | `activity` · `activity-view` · `run-text` · `run-filter` · `pickup` · `feed-motion` · `exec-doctor` | `/api/activity` 모양·표시(#430 · 배포 줄 `activityWho` · `activityWhat` #530), 실행 줄 글, 오브 기분(`waitsOn`) |
| 말 | `plain` · `labels` · `markdown` · `audit-text` · `login-text` · `channel-text` · `tracker-export` · `work-title` · `note-page` | 서버 글 → 화면 글·조사([ui-copy.md](ui-copy.md)), 상태 이름표 |
| 기능 | `brains` · `clarify` · `setup` · `budget-view` · `skills` · `skill-draft` · `observe` · `observe-add` · `observe-service.ts` · `check-help` · `goal-work` | 두뇌·되묻기·첫 세팅·예산·스킬·모니터링 판정, 서비스 표·저장소 선택·담당 안내 |
| 이슈 연결(MSA) | `work-links` · `work-progress` | 이슈의 저장소·먼저 끝나야 할 이슈·약속 메모·하위 이슈를 보이고 손댄 칸만 보낼 본문, 저장소 기본 branch(`repoBranchOf` = 서버 `repoBranch` 차례, #469~#473 - 판정은 서버, 모르는 앞 이슈는 기다림으로 본다) · 기다림 표지 `components/work-wait.tsx`('먼저: <제목> 외 N개' 는 목록·상세·진행 표가 `waitTitle` 하나로, #499) · 저장소별 진행과 선행 관계 순서, 3단계 제안 본문과 부분 실패 뒤 이어 만들기(#477) |
- 훅 7개: `use-api`(공용 읽기)·`use-activity`(활동 시계·다시 확인)·`use-directory`(`DirectoryProvider` 공용 목록)·`use-route`(`go`·`useQueryState`)·`use-permit`(권한 입구, ORB-244)·`use-hash-close`(길이 바뀌면 창 닫기)·`use-mobile`(`useIsMobile`·`useIsNarrow`)

## 핵심 패턴

### 읽기·실시간
- `main.tsx` 가 `/api/session` 을 먼저 읽는다 - 401 이면 `LoginScreen`, 연결 실패는 `OfflineScreen`, `/login` 으로 왔으면 `UsedLinkScreen`. 성공하면 `setCsrf` 뒤 `EventSource("/api/events")` 하나만 연다
- SSE 는 "무엇이 바뀌었다"만 알린다(내용 없음). 첫 `change`부터 250ms 뒤에 `bumpChange`로 다시 읽는다. 묶음 안의 후속 신호가 읽기 시점을 늦추지 않는다. 묶음이 `activity` 주제뿐이면 `bumpChange` 대신 `bumpActivity()`(`hooks/use-api.ts:118`) - 활동 읽기만 돈다(#430). `run` 주제는 `runChangeStore` 에도 남긴다(실행 기록 이어 읽기)
- 저장소 화면의 카드 · 판정 · 출처는 `useApi(path, projectId)` - 그 프로젝트에 닿을 수 있는 묶음에만 다시 읽는다(#433, `lib/store.ts` `projectChange`). main.tsx 가 묶음의 `{topic, projectId}` 를 `bumpChange(notes)` 로 넘기고, 다른 프로젝트 번호가 붙은 알림만 건너뛴다(한 저장소는 한 프로젝트에만 붙는다). 프로젝트 번호 없는 알림 · 못 읽은 알림 · 인자 없는 `bumpChange()`(사람이 누른 다시 읽기 · 화면 동작 뒤)는 읽는다. 시험 `test/web/orb433-repo-signal.test.ts`
- 사이드바 · 지금 할 일의 `/api/attention` 은 `attentionChange`(`lib/store.ts`, #433) - 조용한 주제(`ATTENTION_QUIET_TOPICS`: attention 이 읽는 것을 바꾸지 않는 주제)만 든 묶음에는 다시 읽지 않는다. 다른 주제가 하나라도 섞이거나 모르면 읽는다. 목록은 서버에서 attention 이 읽는 표를 쓰는 코드가 내는 주제와 겹치면 안 된다(`test/web/orb433-attention-quiet.test.ts` 소스 대조).
- 배포 대상 목록(`/api/deploy/targets`)은 화면 전체가 한 상태를 같이 쓴다(`useSharedApi`, `deployChange` = `DEPLOY_QUIET_TOPICS` 가 아닌 알림에만, #436). 8초(`DEPLOY_TARGETS_SLOW_MS`)가 지나면 '평소보다 오래 걸려요'만 알리고 끊지 않으며, 60초(`DEPLOY_TARGETS_LIMIT_MS`)에 멈추고 `DEPLOY_TARGETS_TIMEOUT_TEXT` 를 보인다(#435 금고 읽기가 느린 PC)
- `useApi(path)` - 처음엔 skeleton, 다시 읽을 땐 보던 데이터를 둔 채 바꿔 끼운다. 길이 바뀌면 그 세대 응답은 버린다(늦게 온 옛 응답이 새 화면을 덮지 않게, `test/web/use-api.test.ts`). 다시 읽는 동안은 `refreshing: true`(머지 게이트 머리 "다시 확인 중…", ORB-208). 같은 주소의 GET 은 `createReader`(`hooks/use-api.ts:24`)가 나눠 쓴다 - 주소마다 "진행 중 1 + 다음 1", 숨긴 탭에 온 신호는 다시 보일 때 한 번(ORB-369). 읽은 까닭은 `ReadKind`(`mount`·`signal`·`manual`)
- `DirectoryProvider`의 공용 최근 실행은 정기 읽기를 포함한 `/api/runs?limit=60`이다. mood는 이 목록 상한과 독립적인 `/api/agents`의 `runStates`로 계산한다. `HomePage` 피드만 `/api/runs?limit=60&hide=observe-read-succeeded`를 별도로 읽는다. 실행·알림 중 한 요청이 실패해도 받은 카드는 유지하고 해당 부분의 짧은 오류 줄과 그 요청만 다시 시도하는 버튼을 표시한다. 아직 받은 행이 없으면 로딩을 보이며, 실패를 빈 결과로 표시하지 않는다.
- 결정 목록(`/api/attention`)은 화면마다 따로 읽지 않고 `useDir().attention` 을 쓴다(`attentionError`·`attentionStale`, 자세히는 [ui-copy.md](ui-copy.md) "마지막 리뷰에서 굳힌 것")
- `lib/api.ts` - fetch 가 응답 없이 던지면(TypeError) `NETWORK_ERROR_TEXT` "Orbit 에 연결하지 못했어요 - 다시 연결되면 한 번 더 해 주세요"(`networkErrorOf`). HTTP 오류 응답의 글은 그대로
- 다른 탭에서 로그인이 바뀌면(ORB-245·276) 바꾸는 요청은 `setMutationBlock` 이 `SESSION_CHANGED` 403 으로 막고, 다른 사람 기준 응답(`X-Orbit-Person`)은 `setReaderBlock` 이 버린다. 옛 탭의 폼 제출은 캡처 단계 `submit` 처리기가 막는다(`role=search` 는 그대로). 판정은 `lib/session-change.ts`, 띠는 `components/session-banner.tsx`
- 전역 상태는 라이브러리 없이 `lib/store.ts` 의 작은 저장소(`useSyncExternalStore`) - `sessionStore`·`sessionChangeStore`·`liveStore`·`changeStore`·`runChangeStore`·`mergeRequests`·`toastStore`·`themeStore`·만들기 창(`createStore_`·`openCreate`)·⌘K(`paletteStore`)·`chatReturnStore`

### 바꾸는 요청
```ts
// ui/src/lib/api.ts:71 - GET 이 아니면 늘 JSON 본문 + CSRF 머리, 401 이면 로그인 화면으로
if (mutating) { headers["Content-Type"] = "application/json"; headers["X-Orbit-CSRF"] = csrf ?? ""; }
```
- 버튼은 `components/common.tsx` 의 `ActionButton` - 진행 중 막기·토스트(`toaster.tsx`)·포커스 되돌리기(`restoreFocus`)·확인창 최신성(`freeze`·`changed`). 직접 `fetch` 를 쓰지 않는다
- 서버 오류는 `ApiError{status, code, detail}` - 메시지는 서버 `error.message`(한국어)를 `lib/plain.ts` 로 다듬어 쓴다(`ErrorState`·`ActionButton` 토스트). 분기가 필요하면 `code` 로 가른다. 카드 신선도 사유 글만 `decision.ts` `staleText` 가 code 에서 만든다

### 결정·승인 카드 (`lib/decision.ts` - 순수 함수, 시험이 직접 import)
- `DecidePanel`(`components/one-act.tsx:367`)과 `OneAct`의 한 선택으로 접수 → 적용 → 선택한 실행을 잇는다(#429 "한 번에 끝나는 결정"). 상태 기계는 `lib/one-act.ts` `createOneAct`(`receive`·`apply`·`execute`), 카드별 행동은 `lib/one-act-card.ts` `approvalAction`(승인 카드, `components/approval-decision.tsx`)·`repoAction`(저장소 결정 카드). 접수와 적용은 기존 서버 경로와 별도 기록을 사용한다. 두 호출은 누를 때 본 `seenViewHash`를 함께 보내고, 적용 전에 다시 읽은 카드와 비교한다. 머지 게이트는 적용 뒤 판정을 다시 읽고 사람이 본 대상과 범위를 확인한다(`humanReviewWhy`, 읽은 범위 200자).
- merge·Jenkins 배포·서버 명령은 계획과 되돌릴 수 없는 효과를 한 확인 창에서 보여 준다. 보류·거절·스킬 켜기와 승인만 적용하는 길은 바로 진행한다. 원격 push와 merge 뒤 배포에는 별도 선택이 필요하다(D-012 그대로).
- 응답이 끊기면 카드·결정·실행 기록을 다시 읽는다. 접수만 확인되면 적용을 이어갈 수 있다. 적용과 미실행을 확인한 별도 실행에는 실행 버튼을 제공한다. 결과 모름에서는 조회만 제공한다. 서버는 적용 직전에 최신성과 권한을 다시 검사한다.
- 결과와 카드 기록에 접수 시각과 적용 시각을 따로 표시한다. 저장소 카드는 답의 시각과 같은 카드·버전의 웹 적용 감사 시각을 보여 준다.
- 효력 표시는 `isEffective`(적용된 답)만 "승인됨". 접수만 된 답·기록만 남은 답(`isRecordOnly`)·AI "지적 없음"을 승인처럼 보이게 하지 않는다
- 카드 상태 글(`cardStatusOf`·`cardStatusText`)과 버전 줄(`versionLine`)은 여기서만 만든다 - 페이지마다 다시 만들지 않는다

### 길
- 해시 길만 쓴다(`#/projects/:id/repos/:root` …) - 확장자 있는 id 가 서버에서 404 나지 않게. `lib/route.ts` 는 React 없는 순수 함수, 잘못 인코딩된 길은 던지지 않고 "없는 화면"(`safeDecode`)
- 새 페이지: `ROUTES` 에 한 줄 → `app.tsx` 의 `TITLES`·분기 → `app-sidebar.tsx` 메뉴(필요 시) → ⌘K
- 페이지 마법사(ORB-431): 실행 환경 `#/exec/new?step=`(`pages/exec-add.tsx`), 모니터링 `#/observe/new?kind=&step=`(`pages/observe-wizard.tsx` → `observe-cloud-add.tsx`), 배포 대상 `#/projects/:id?deploy=add&step=`(`deployWizardHref`, `components/deploy-wizard.tsx`). `observeAdd`·`execAdd`·`project` 는 `viewKey` 가 path 만이라 `step` 이 바뀌어도 화면을 새로 만들지 않는다(`app.tsx` - 진행 중 입력을 지킨다)

### CSP 안에서 그리기 (서버 머리: `default-src 'self'`, Trusted Types `'none'`)
- `vite.config.ts`: `assetsInlineLimit: 0`(data: 인라인 금지 - `font-src 'self'`), `react-style-singleton` → `src/lib/csp-style-singleton.ts`(생성자 스타일시트)로 바꿔 끼움 - Radix Dialog·Sheet·Select·DropdownMenu 의 스크롤 잠금이 `<style>` 을 꽂다 막히지 않게
- 글꼴은 `pretendard` 를 번들에 - 외부 CDN·Google Fonts 없음(폐쇄망)
- 긴 글은 `Prose`(글자로만). 승인 본문과 일감 내용 두 곳만 `Markdown`(`lib/markdown.ts`)으로 머리글·문단·중첩 목록을 그린다. HTML·링크·이미지는 글자 그대로이며 저장 본문은 바꾸지 않는다

### 비밀이 화면에 닿을 때
- 토큰·비밀 입력은 password 칸, 저장 뒤 비우고 "있음/없음/확인 불가"만 보여 준다(관측 원천 `observe-secrets.tsx`, 배포 `deploy.tsx`·`deploy-wizard.tsx`). 로그인 링크·쿠키·CSRF 값을 화면 글자로 내지 않는다
- 비밀이 아닌 칸(모델 주소·배포 고정 파라미터)에 붙여 넣은 비밀은 서버와 같은 검사로 거른다 - 모델 주소는 `src/brains/address.ts` 를 `lib/brains.ts` 가 직접 쓰고, Jenkins 토큰 모양은 `src/deploy/parameter-secrets.ts` 를 `lib/deploy-guide.ts` 가 다시 내보낸다(#412). 붙여 넣기 해석기는 개인 키·64KB 초과를 받지 않는다(`lib/paste-connect.ts` `pasteError`)

### 고르는 기준
- 읽기: 저장소 화면의 카드·판정·출처면 `useApi(path, projectId)`, 결정 목록이면 `useDir().attention`, 배포 대상이면 `useApi("/api/deploy/targets…")`(저절로 공유), 그 밖은 `useApi(path)`
- 쓰기: 카드 답·적용·실행을 잇는 결정이면 `DecidePanel`/`OneAct`, 버튼 하나로 끝나는 변경이면 `ActionButton`
- 만들기: 단계가 있고 바깥 값을 찾아와야 하는 연결(서버·실행 환경·배포 대상)이면 해시 길 페이지 마법사(`ConnectWizard`), 칸 몇 개면 만들기 창(`openCreate`)
- 글: 서버가 쓴 사실 본문(승인 본문·일감 내용)이면 `Markdown`, 그 밖 긴 글은 `Prose`

## 기능별 화면 메모

### 실시간 활동 (#429·#430)
- 읽기는 `hooks/use-activity.ts` `useActivity()` 하나 - `useApi("/api/activity")` 위에 SSE `activity` 신호와 전체 변경을 함께 받는다(`activityChange`). 실행 중인 줄이 보이는데 지난 읽기가 10초(`RECHECK_MS`)를 넘기면 다시 읽고, 요청 시작이 12초(`READ_MAX_AGE_MS`) 넘게 지났거나 실패면 '확인 못 함'. 초 글은 `useActivityClock` 이 1초마다 잎만 다시 그린다(숨긴 탭은 멈춤)
- 모양·글은 `lib/activity.ts`(`ActivityRun`·`activityStateText`·`activityVisible` - 끝난 실행은 2분 뒤 숨김)·`lib/activity-view.ts`(`activityView`·`activityAnnouncement` - 파일·도구 이름은 서버가 가린 것만 받는다). 그리는 곳은 홈 `components/live-band.tsx` `LiveBand`, 이슈 `live-strip.tsx`·`activity-stream.tsx`, 목록 `run-line.tsx` `RunLine`, 궤도 `orbit-track.tsx`
- 홈(`pages/home.tsx`)은 H1 대기열 수(`homeWaitingCount`, `lib/empty.ts`) → 거르기 칩(`?feed=`) → `LiveBand` → 결정 줄(`DecisionRow`)·막힘·세팅 순. 배치·움직임 규칙은 [ui-copy.md](ui-copy.md) ORB-362 절. 시험 `test/web/orb429-activity-*.test.ts`·`orb430-home.test.ts`·`orb430-issue-activity.test.ts`

### 두뇌 응답 (ORB-195)
- `lib/brains.ts` 가 `/api/brains`·`/api/brains/kinds`·연결 확인 응답을 읽고 표시를 정하는 유일한 곳이다. 모르는 값은 확인 불가·고를 수 없음으로 읽는다. 만들기·고치기는 `components/brain-dialog.tsx`
- 두뇌 이름(`claude-review` 등)을 기본값·비교에 쓰지 않는다. 내장 목록이 없으니 `pickableBrains`(옛 종류 제외)·`canBlockTools`(틀 제안·오브 꾸미기 조건)·`pickBrain`(없으면 고를 수 없음)을 쓴다

### 첫 세팅 (ORB-196)
- 에이전트가 하나도 없을 때(은퇴 포함 0명, `showFirstSetup`) 홈에 `components/first-setup.tsx` 카드가 뜬다 - ① 두뇌 연결 ② 예산 ③ 첫 프로젝트·저장소 ④ 첫 에이전트. 서버·브라우저에 "끝냈다" 표시를 두지 않고 지금 데이터로 계산한다(`lib/setup.ts`, 못 읽으면 "확인 필요" - 됨 아님)
- 감지(`/api/brains/detect`)는 열릴 때 한 번과 "다시 찾기"만(SSE 다시 읽기 안 함), 연결 확인(probe)은 사람이 누를 때·"이걸로 연결" 직후만. 예산 칸의 30 은 채워 둘 뿐 "정하기"를 눌러야 정책이 생긴다. 저장소 붙이기는 `openCreate("repo", {stay:"1"})` 로 홈에 머문다. 전체 owner 가 아니면 상태와 이유만
- 예산 미설정 보류(`isBudgetUnset`)는 일감 실행 줄·맡기기 직후에 이유와 "지금 정하기"(`#/budget`)

### 에이전트 만들기 대화 (ORB-197)
- 만들기 창의 에이전트는 [설명해서 만들기]·[양식으로 직접] 두 길(`create-dialogs.tsx` `AgentCreate`). 설명해서 만들기(`components/agent-builder.tsx`)는 되묻기 두뇌(`lib/clarify.ts` `clarifyBrains` - 도구를 끌 수 있는 종류만, 칸 글은 종류·로그인·모델)와 프로젝트를 고르고 `/api/clarify` 만 부른다 - 에이전트를 만들지 않는다. 전체 owner 에게 두 탭의 프로젝트 기본값은 같다 - 고를 수 있는 프로젝트가 꼭 하나면 미리 고르고(양식 `agentFields` · 설명 탭 `initialBuilderProject`), 여럿이면 '없음'(말없이 첫째로 잡지 않는다). owner 가 아니면 '없음'이 없어서 양식은 하나면 그것·여럿이면 '프로젝트를 고르세요', 설명 탭은 관리하는 첫 프로젝트로 시작한다. 설명 탭은 처음 값을 그릴 때 한 번 정하므로 `AgentCreate` 는 목록(`dir.ready`)을 받은 뒤에만 설명 탭을 그린다(그 전에는 양식 탭과 같은 뼈대 `CreateLoading` - 목록 읽기에 실패했으면 뼈대가 아니라 '사람·에이전트·프로젝트 목록을 읽지 못했어요.' + 「다시 읽기」). 이어받는 대화는 그 대화의 프로젝트 그대로
- 대화에 쓸 두뇌가 없으면 `NO_TOOL_GUARANTEE`("설명해서 만들기는 Claude Code 나 Codex 모델이 있어야 해요 - …"), 모델이 아예 없으면 `AGENT_NEED_BRAIN`, 그리고 이 PC 에서 찾기 → "이걸로 연결"(#196 R1·R2 길 그대로: 누를 때 목록 다시 읽기, `connectBody` createOnly, CONFLICT 는 `NAME_TAKEN`) · API 키 두뇌 창(`openCreate("brain")`) · 양식으로 직접
- 대화 창 `components/clarify-chat.tsx` 는 목적 중립(#198 도 씀) - 요청을 직접 보내지 않고 `onSend`·`onDraftNow` 로만, 글은 `Prose`, 진행은 서버 값 `질문 n/20`(`progressText`), 질문 보기는 버튼(추천 답에 '(추천)' 표시)
- 초안이 나오면 `draftPreset` 으로 이름·직함·역할·지침만 양식 기본값에 넣는다. 두뇌·리뷰 두뇌·보고 대상·깨우는 간격은 양식 기본값, 스스로 집기·바로 시작은 늘 꺼진 채 시작(`agentFields`). [만들기]는 기존 `POST /api/agents` 하나, 그 뒤 `PUT /api/clarify/:id/saved`
- `SpecForm` 의 `advanced` 칸은 "고급 설정" 접힘 안에 그릴 뿐 값은 같이 보낸다
- 에이전트 상세의 지침 고치기(`pages/org.tsx` `InstructionsEditor`, 관리 권한일 때만): `PATCH {instructions, version}`, 남은 글자, 성공 뒤 다시 읽기(미리 바꾸지 않음), `code === "CONFLICT"` 만 `CONFLICT_NOTICE` + 「새로 읽기」(`RELOAD_LABEL`, `lib/concurrent.ts`)(HOLD 도 409 라 status 로 가르지 않는다)
- run 줄 종류 글은 `runKindText` - `refs.clarify` 가 있는 manual run 은 `CLARIFY_RUN_LABEL` "에이전트 만들기 대화"(목적 work 면 `WORK_CHAT_RUN_LABEL` "이슈 대화")

### 에이전트와 채팅해서 일감 맡기기 (ORB-198)
- 에이전트 상세(`pages/org.tsx` `AgentPage`, 프로젝트가 있고 은퇴 전)의 "대화" 칸 = `components/work-chat.tsx` `AgentWorkChat`. `GET /api/clarify?purpose=work&agentId=…&refinement=0` 의 열린 일반 대화(`openWorkSession`) 하나를 잇거나 새로 시작, [새 대화]는 지금 대화를 닫은 뒤. 기존 이슈 정리 대화는 서버의 최근 50개 상한 전에 제외한다. 지난 일반 대화는 접힘 안에 읽기 전용(`ClarifyChat readOnly`) + 이어진 일감 링크
- 입력·[지금 초안 만들기]·[위임](정리 대화면 [같은 이슈에 저장])은 `canChat`(결정 권한)일 때만 그린다 - 권한 검사는 서버가 한다. viewer 는 읽기만, 그 자리에 `VIEWER_CHAT_NOTE`(ORB-208)
- 대화 입력(`clarify-chat`·`work-chat`)은 Enter = 보내기, Shift+Enter = 줄바꿈, 한글 조합 중(`isComposing`·keyCode 229)은 안 보냄, 보내기가 꺼져 있으면 아무 일도 안 함(`enterAction`, ORB-208)
- 열린 대화의 **마지막 막힘 줄은** 스크롤 목록 밖(입력 칸 바로 위) 띠(`Notice`) 하나에만 보인다. 지난 줄·읽기 전용 대화는 말풍선 기록으로 남긴다. 그 줄의 `code` 가 `BUDGET_UNSET` 이면 띠 안에 "지금 정하기"(#/budget, `budgetLink`) 하나. 다시 보내 이어지면 띠는 사라진다. code 가 있으면 `turnNotice` 가 일반 막힘 알림(토스트)을 띄우지 않는다(ORB-206)
- 역할로 끄는 버튼(표시용, 서버 403 은 그대로, ORB-208): 머지 게이트 `PushBox` 는 `canDecideProject`(전체 owner·프로젝트 owner·구성원 approver, 구성원을 못 읽으면 모름=끔), 승인 요청 상세의 권한 넓히기 '적용'은 `applyRoleBlock`(전체 owner 만) - 둘 다 `lib/decision.ts`
- 일감의 맡기기 기록 줄: `writeDenied`와 `permissionRequest`로 같은 근거 실행의 열림·접수·승인 적용·거절·보류·만료·대체를 구분한다(`lib/setup.ts` `writeDeniedNote`). 접수는 적용이 아니다. 과거 거부와 현재 효과는 구분하고 `effectLive`가 아니면 현재 권한 확인을 안내한다. 옛 응답은 기존 `permissionRequestId` 링크·두뇌 안내를 유지한다.
- 위에 안내: 다른 두뇌로 하는 대화면 `brainNote`, 코드 읽기는 `readNotice`("코드를 읽지 않고 진행해요(이유)" 또는 "코드를 읽으며 진행해요"), 턴 상한이면 `NEW_CHAT_HINT` "새 대화를 시작해 주세요 - 이 대화는 모델 턴 상한에 닿았어요". 진행 줄은 `질문 n/20 · 모델 턴 n/40`(`turnsText`, 상한은 서버 `src/clarify/store.ts` `MAX_ASK`·`MAX_TURNS`)
- 초안 카드 `components/work-draft-card.tsx` 는 제목·본문·종류·우선순위를 서버 초안으로 채우고 사람이 고친다. 요청을 직접 보내지 않고 [위임] 때 `onCommit(commitBody(form))` 한 번 - 네 칸만, 담당·자동 시작 칸 없음. 모델 글(`notes`)은 `Prose`
- 맡긴 뒤 `WorkResult` 가 기존 `GET /api/work/:id/runs` 로 실행 상태·착수 카드(승인 요청) 링크를 그린다. 보류면 `commitText` "이슈는 만들었고 위임은 보류됐어요: 이유"
- 대화할 두뇌가 없으면(HOLD `noChatBrain`) `CREATE_WORK_INSTEAD` "이슈를 직접 만들어 위임"(`openCreate("work")`)
- 일감 상세(`pages/work.tsx` `MadeByChat`)에 "이 이슈를 만든 대화" 접힘 - `GET /api/clarify?purpose=work&workItemId=`, 읽기 전용

### 배포 화면 (ORB-168, 구 web-api.md)
ui/src/components/deploy.tsx를 프로젝트 설정·일감·저장소·승인 화면이 공유한다. token은 password 입력·저장 전 비우기·있음/없음/확인 불가만 보여 준다. 카드에 전문 파라미터와 고정 commit/tree를 표시하고 「승인한 배포 요청」 → 확인창 `DEPLOY_REQUEST_CONFIRM`("이 배포를 요청할까요?", `lib/confirm.ts`)을 사용한다. Jenkins 빌드 성공/앱 검증 대기/미설정/실측 대기를 구별한다.
- 배포 대상 추가는 해시 길(`?deploy=add&step=…`)의 페이지 마법사다. 주소를 붙여 넣고 로그인 정보를 넣은 뒤 한 번 눌러 확인 전 저장 → 시크릿 저장소 → 읽기 시험을 잇는다. 보낼 값은 표에서 정하고 매개변수 정의를 읽지 못하면 `직접 쓰기`에서 정한다. 최종 저장과 재확인 뒤에 배포 카드에 쓸 수 있다. 확인 전 대상은 배포 대상 목록에서 이어서 붙이거나 지울 수 있다. 기존 대상 수정은 접힌 양식에서 한다.
- 카드 발급에 사람이 본 커밋을 싣는다. 그 사이 branch 가 움직이면 서버 409 `COMMIT_CHANGED` 를 `lib/deploy-text.ts` 가 상태·이유·다음 행동으로 보인다(#434)
- 배포 순서 단계 줄(`OrderSteps`)은 단계 칸이 줄고 긴 이름은 줄바꿈한다 - 공용 `Tone` 은 그대로(#498, `orb498-order-steps`). 카드 본문 표(`card-text.ts` `cardBodyView`)는 셋째 줄 '먼저 배포할 대상' 머리말도 읽는다(#499). 시작 카드 제목의 모니터링 자리표는 서버가 실은 구간(`display.issue` · 홈 `titleIssue`)이 글자까지 맞을 때만 `startCardTitleText` · `cardTitleView` 로 접는다 - 화면이 경계를 짐작하지 않는다(#519)
- 서버 쪽 흐름은 [deploy.md](../../../../.claude/docs/reference/deploy.md)

### 병합 뒤 원격 push (ORB-199)
- `merge-gate.tsx` 의 `PushBox` - `canShowPush(g, last)`(서버 병합 기록 또는 방금 받은 병합 결과)일 때만 그린다. "원격으로 push" 를 누르면 `GET …/push` 미리 보기를 읽고(저절로 다시 읽지 않는다 - 원격 접속이라서), ready 일 때만 확인창에 원격·가린 주소·브랜치·commit 7자를 보이고 `pushBody`(viewHash 하나)로 보낸다. 결과는 서버 응답(`pushResultText`)으로만, 거절은 이유·코드를 보인다. 시험 `test/merge/push-ui.test.ts`

### ORB-200 권한 넓히기·근거 run
- 승인 종류 이름표 `brain-permission` → "권한 넓히기"(`lib/labels.ts`). 본문은 서버가 쓴 사실(`Markdown`)이고 추천 표시는 없다. 새 본문만 해요체로 발급하며, 이미 발급된 글자는 바꾸지 않는다. 답·적용 버튼은 본문 위, approve는 표시 사본에서 마지막에 둔다(`lib/approvals.ts`).
- 승인 상세의 `EvidenceRuns`(`pages/approvals.tsx`) - 권한 넓히기는 `payload.evidenceRunId`, 스킬 켜기는 `payload.evidenceRunIds` 의 run id 만(모양 `run-…` 검사·10개 상한) `IdChip` + "실행 목록에서 보기"(`#/runs?run=`). run 상세 화면은 없다.
- 실행 화면은 `#/runs?run=<id>` 를 받는다(R1): `lib/route.ts` `runFocusOf`(모양 `RUN_ID_RE` - 근거 run 표시와 같은 검사)로 읽어 `App` 이 `RunsPage focus` 로 넘기고, 맞는 모양이면 `GET /api/runs/:id` 로 그 run 하나를 따로 읽어 목록 맨 위 "가리킨 실행"에 그린다(최근 100건 밖이어도). 모양이 틀리면 요청 없이, 못 읽으면(404·권한 없음) "그 실행을 찾지 못했어요".

### ORB-208 예산 복귀·병합 표시·움직임
- 예산 링크는 `chatReturnStore`에 출발 주소·대화 id·목적·프로젝트·에이전트·로그인한 사람/bootId만 메모리로 보관한다. 예산의 ‘대화로 돌아가기’는 자동 전송 없이 같은 대화를 읽는다. 만들기 창은 해시 이동 청취기가 끝난 뒤 열고, 기존 `GET /api/clarify/:id`로 다시 읽는다. 복귀 완료·새 대화·로그인 변경 때 비우며 새로고침 복원은 없다.
- `RepoPage`가 게이트 읽기 하나와 대상 선택을 가지고 `MergeGatePanel`과 공유한다. `mergedCardState`(`lib/merge-gate.ts:121`)는 현재 카드의 head/base와 맞는 `mergedStateOf` 기록이 있을 때만 '합쳤어요'를 표시한다. 오류·모름이면 원래 질문, HOLD·효력 계산은 그대로다.
- 첫 세팅은 같은 종류 연결을 다시 만들지 않고 기존 연결 확인을 안내한다. 클릭 직전 같은 종류가 생겨도 새 POST 없이 다시 읽는다(`setupConnectBody`). createOnly·이름 충돌 방어는 유지한다.
- `App`은 문서의 data-page/data-page-hidden을 초기와 탭 변경 때 갱신한다. 홈의 장식·쉬는 표정은 정지, 숨긴 탭은 의사 요소까지 일시 정지한다. 실제 작업 표정·진행 글과 움직임 줄이기 설정은 유지한다.

### 연결 마법사 (ORB-431)
- 새 서버와 실행 환경을 추가할 때는 해시 경로의 페이지 마법사를 써요. 단계는 `step` 쿼리에 두고 진행 중인 입력은 화면 메모리에 둬요. 기존 연결은 설정 창에서 고칠 수 있어요.
- 연결 시험 목록에서는 확인된 결과만 됨으로 보여요. 막힌 줄에는 이유와 고칠 길을 붙여요. 다음 단계가 꺼져 있으면 바로 아래에 이유를 보여요.
- 처음 붙는 서버는 시험 목록의 서버 확인 줄에서 한 번 확인해요. 대조할 값 붙여 넣기는 기본으로 접어 둬요. 사용자가 미리 붙여 넣은 값이 서버와 같으면 추가 확인 없이 이어 가요. 받은 값을 미리 알고 있던 값으로 보내지 않아요. 확인한 값과 다르면 로그인 전에 멈춰요.
- 확인한 서버를 실행 환경에서 다시 고르면 같은 서버 키를 써요. 프로젝트가 다르거나 아직 확인하지 않은 서버는 고를 수 없어요. 쓰지 않은 비밀 값은 화면 state에서 지우고 다음에 펼쳐도 이전 값을 다시 표시하지 않아요.
- 부품: 틀 `components/connect-wizard.tsx` `ConnectWizard`, 붙여 넣기 `connect-paste.tsx`(`useConnectPaste` → `lib/paste-connect.ts` `parseSshCommand`·`parseSshConfig`·`parseJenkinsUrl`·`findHostFingerprints`), 시험 줄 `step-test.tsx` + `lib/connect-steps.ts`·`server-wizard.ts`, 지문 대조 `fingerprint-match.tsx`, 서버 고르기 `server-pick.tsx`(`serverChoices`). 입장 막힘(예산·모두 멈춤)은 단계 실패가 아니라 시험 전체의 이유로 한 번 보인다. 시험 `test/web/orb431-*.test.ts`

## 빌드 (구 build-config.md · web-api.md)
- `npm --prefix ui run build` = `tsc --noEmit -p tsconfig.json` + `vite build`(결과 `../web`, `emptyOutDir`) + `node scripts/stamp.mjs`
- `web/.build-stamp` 가 소스·결과 해시를 묶는다. `npm --prefix ui run verify` 는 다시 빌드해 같은지 대조(`test/web/ui-bundle.test.ts`). 소스 해시에는 `ui/` 아래 파일과 공용 파일 `src/core/orb-look.ts`·`src/brains/address.ts`·`src/brains/pricing.ts`·`src/deploy/parameter-secrets.ts` 가 든다(`stamp.mjs` `sourceHash`). `node_modules`·점 이름·`public/` 밖의 `.md` 문서는 빠진다(#443, [ADR-0002](../../../../docs/adr/0002-ui-stamp-excludes-md.md)) - `ui/CLAUDE.md`·이 문서를 고쳐도 다시 빌드하지 않는다. 그 전제는 `index.css` 의 `@source not "../**/*.md";`(Tailwind 4 는 `ui/` 의 `.md` 까지 훑어 클래스를 줍는다) - 이 줄을 지우면 `.md` 를 도장에서 뺄 수 없다
- `ui/` 에 git 이 추적하지 않는 파일(무시된 `*.stackdump` 포함)이 있으면 `stamp.mjs` 가 도장을 적지 않고 종료 코드 1(`untrackedSources`, #59) → 깨끗한 사본에서 빌드한다
- 배포 꾸러미에는 `web/` 만 든다. `ui/node_modules` 는 루트 `npm ci` 와 따로 `npm --prefix ui ci`

## 시험 - `ui/` 안에는 시험이 없다
- 화면 시험은 루트 `test/` 에 있다(`grep -rl "ui/src" test` = 파일 229개: `test/web` 185 · `test/observe` 12 · `test/helpers` 9 · `test/deploy`·`test/merge` 각 5 · 그 밖). 세 갈래:
  - ① `ui/src/lib/*.ts` 순수 함수를 직접 import(`decision.ts`·`route.ts`·`plain.ts`·`one-act.ts` …)
  - ② 소스 글자를 읽어 구조·글을 확인(`readFileSync(new URL("../../ui/src/…", import.meta.url))` - `test/web/use-api`·`toaster`·`sidebar-focus`·`action-button`·`bm-frame-*`·`bm-w6-gate`·`orb432-voice`·`orb340-terms`, `test/skills/ui-source`, `test/observe/ui-structure`, `test/merge/ui` 등)
  - ③ TSX 를 esbuild 로 바꿔 `node:vm` 에서 그린다 - 가짜 `createElement`(`test/web/home-render.ts`) 또는 `ui/node_modules` 의 React `renderToStaticMarkup`(15개 파일 - `test/web/orb-mascot`·`test/observe/template-ui`·`bm-frame-common` 등, 도우미 `test/helpers/activity-render.ts`). 네트워크·SSE 는 `test/helpers/*-mock.ts` 로 막는다
- 그래서 컴포넌트 이름·파일 이름·특정 문구를 바꾸면 그 시험이 빨개질 수 있다 - 바꾸기 전에 `grep -rl "ui/src" test` 로 읽는 시험을 찾는다
- 실제 화면 확인은 브라우저 UAT(Aside, 360px 폭·다크는 헤드리스 Edge CDP) - 스크린샷에 주소·계정이 보이지 않게 가린다

## 의존성 & 관계
- 서버 계약: 응답 모양은 `src/web/api/*.ts` 가 정본, `lib/types.ts` 는 화면이 쓰는 만큼만 옮긴 사본 - 서버 필드를 바꾸면 여기도 같이
- 서버 소스 import 는 지금 여섯뿐이다(`grep -rn '\.\./\.\./\.\./src' ui/src`): 값으로 `src/core/orb-look.ts`(`parseOrbLook` - `mascot.tsx`·`pages/org.tsx`, `lib/types.ts` 는 `OrbLook` 형만)·`src/brains/address.ts`(`lib/brains.ts`, #412)·`src/brains/pricing.ts`(`lib/brains.ts` 값 매기는 방식, #539)·`src/deploy/parameter-secrets.ts`(`lib/deploy-guide.ts:3` 다시 내보내기), 형만 `src/deploy/types.ts`(배포 마법사·연결 단계)·`src/deploy/store.ts`(`lib/types.ts:269` `LastVerify`). 값으로 가져오는 넷은 import 없는 순수 파일이라 번들에 서버 코드가 딸려 오지 않는다(형만 가져오는 둘은 서버 import 가 있지만 빌드 때 지워진다). 도장 `sourceHash` 는 값으로 가져오는 넷을 모두 해시한다(`parameter-secrets.ts` 는 #443, `pricing.ts` 는 #539 에서 더함)
- 권한은 서버가 판정한다. 화면의 버튼 숨김은 편의일 뿐 검사 대신이 아니다

## 변경 시 주의사항
- NEVER `web/` 을 손으로 고치지 않는다 - `ui/` 소스를 고치고 다시 빌드해 둘 다 커밋한다
- NEVER 외부 글꼴·CDN·`innerHTML`·`dangerouslySetInnerHTML`·인라인 `<style>`/`data:` 자원을 넣지 않는다(CSP·Trusted Types 가 막는다)
- NEVER `lib/api.ts` 를 거치지 않는 변경 요청을 만들지 않는다(CSRF 머리 누락 → 403)
- NEVER 카드 답을 사람이 본 `viewHash` 없이 보내지 않는다(효력 표시는 루트 규칙 - `isEffective` 만 "승인됨")
- NEVER 루트 `package.json` 에 화면 의존성을 넣지 않는다 - `ui/package.json` 에만(루트는 런타임 의존성 0)
- NEVER 서버 소스 값 import 를 새로 늘리지 않는다 - 늘려야 하면 import 없는 순수 파일인지 보고, `stamp.mjs` `sourceHash`·`ui-bundle.test.ts` 의 공용 검증기 목록에도 넣는다
- 자주 하는 실수: 화면만 고치고 `web/` 재빌드를 잊음, 잡파일 있는 사본에서 빌드해 도장 거부, 이름 바꾼 뒤 소스 읽는 시험을 안 돌림, 화면 글을 바꾸고 [ui-copy.md](ui-copy.md) 의 말투 시험을 안 봄
