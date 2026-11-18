# 화면 (`ui/` → `web/`)

> 참조 시점: `ui/src/` 의 페이지·컴포넌트·훅·`lib/` 를 고치거나, 새 화면·버튼·카드 답 흐름을 더할 때, 화면 빌드 도장(`web/.build-stamp`)이 어긋날 때
> 갱신 트리거: 해시 길(`lib/route.ts` `ROUTES`)·페이지가 늘 때, 실시간(SSE) 다시 읽기 방식이 바뀔 때, CSP 우회 장치(`csp-style-singleton`)·빌드 설정(`vite.config.ts`)이 바뀔 때

## 개요
- 스캔 경로: `ui/package.json`·`vite.config.ts`·`components.json`·`tsconfig.json`, `ui/src/{main,app}.tsx`, `pages/*.tsx`(22개), `components/*.tsx`(17개) + `components/ui/*.tsx`(shadcn 19개), `hooks/*`(4개), `lib/*.ts`(10개), `ui/scripts/stamp.mjs`, 이 화면을 읽는 시험 `../test/**`(`ui/src` 를 읽는 파일 19개)
- 스택: React 19.3 · TypeScript 7 · vite 8 · Tailwind 4(`@tailwindcss/vite`) · shadcn 4(style `radix-maia`, `radix-ui`·`cmdk`·`lucide-react`) · 글꼴 `pretendard`(번들 안, dynamic subset). 약 12K 줄
- 방향: 콘솔 + 에이전트 피드 — 사이드바(`app-sidebar.tsx`)·⌘K(`command-palette.tsx`)·홈 피드·Linear식 목록. 마스코트 "오브"(`mascot.tsx`)
- 서버 쪽(세션·CSRF 검사·권한 표·API 길)은 [web-api.md](../../../../.claude/docs/reference/web-api.md)

## 아키텍처
```mermaid
graph TD
  main[main.tsx<br/>GET /api/session → csrf · SSE 연결] -->|401| login[pages/login.tsx]
  main --> app[app.tsx<br/>사이드바 · 위 막대 · ErrorBoundary]
  app --> route[hooks/use-route → lib/route.ts<br/>해시 길 #/projects/…]
  route --> pages[pages/*.tsx 22개]
  pages --> useApi[hooks/use-api.ts<br/>읽기 · skeleton · 조용히 다시 읽기]
  pages --> action[components/common ActionButton<br/>변경 요청]
  useApi & action --> api[lib/api.ts<br/>JSON + X-Orbit-CSRF]
  sse[/api/events SSE 'change'/] -->|250ms 묶음 bumpChange| store[lib/store.ts changeStore]
  store --> useApi
```

## 핵심 패턴

### 읽기·실시간
- `main.tsx` 가 `/api/session` 을 먼저 읽는다 — 401 이면 `LoginScreen`, 연결 실패는 `OfflineScreen`. 성공하면 `setCsrf` 뒤 `EventSource("/api/events")` 하나만 연다
- SSE 는 "무엇이 바뀌었다"만 알린다(내용 없음). `change` 가 몰려 와도 250ms 에 한 번 `bumpChange` → `useApi` 가 같은 길을 다시 읽는다
- `useApi(path)` — 처음엔 skeleton, 다시 읽을 땐 보던 데이터를 둔 채 바꿔 끼운다. 길이 바뀌면 그 세대 응답은 버린다(늦게 온 옛 응답이 새 화면을 덮지 않게, `test/web/use-api.test.ts`). 다시 읽는 동안은 `refreshing: true`(머지 게이트 머리 "다시 확인 중…", ORB-208)
- `DirectoryProvider`의 공용 최근 실행은 정기 읽기를 포함한 `/api/runs?limit=60`이다. mood는 이 목록 상한과 독립적인 `/api/agents`의 `runStates`로 계산한다. `HomePage` 피드만 `/api/runs?limit=60&hide=observe-read-succeeded`를 별도로 읽는다. 실행·알림 중 한 요청이 실패해도 받은 카드는 유지하고 해당 부분의 짧은 오류 줄과 그 요청만 다시 시도하는 버튼을 표시한다. 아직 받은 행이 없으면 로딩을 보이며, 실패를 빈 결과로 표시하지 않는다.
- `lib/api.ts` — fetch 가 응답 없이 던지면(TypeError) "Orbit 에 연결하지 못했어요 — 다시 연결되면 한 번 더 해 주세요"(`networkErrorOf`). HTTP 오류 응답의 글은 그대로
- 전역 상태는 라이브러리 없이 `lib/store.ts` 의 작은 저장소(`useSyncExternalStore`) — `sessionStore`·`liveStore`·`changeStore`·테마

### 바꾸는 요청
```ts
// ui/src/lib/api.ts — GET 이 아니면 늘 JSON 본문 + CSRF 머리, 401 이면 로그인 화면으로
if (mutating) { headers["Content-Type"] = "application/json"; headers["X-Orbit-CSRF"] = csrf ?? ""; }
```
- 버튼은 `components/common.tsx` 의 `ActionButton` — 진행 중 막기·토스트(`toaster.tsx`)·포커스 되돌리기(`restoreFocus`). 직접 `fetch` 를 쓰지 않는다
- 서버 오류는 `ApiError{status, code, detail}` — 메시지는 서버 `error.message`(한국어)를 그대로 쓴다(`ErrorState`·`ActionButton` 토스트). 분기가 필요하면 `code` 로 가른다. 카드 신선도 사유 글만 `decision.ts` `staleText` 가 code 에서 만든다

### 결정·승인 카드 (`lib/decision.ts` — 순수 함수, 시험이 직접 import)
- 답 본문은 사람이 **본** 카드에 묶는다: `gitAnswerBody`·`approvalAnswerBody` 가 `seenViewHash`(+`cardId`·`version`)를 함께 보낸다. 화면이 다시 그려져 카드가 바뀌었으면(`changedSince`) 서버가 `VIEW_CHANGED` 로 거절한다
- 효력 표시는 `isEffective`(적용된 답)만 "승인됨". 접수만 된 답·기록만 남은 답(`isRecordOnly`)·AI "지적 없음"을 승인처럼 보이게 하지 않는다
- 카드 상태 글(`cardStatusOf`·`cardStatusText`)과 버전 줄(`versionLine`)은 여기서만 만든다 — 페이지마다 다시 만들지 않는다

### 길
- 해시 길만 쓴다(`#/projects/:id/repos/:root` …) — 확장자 있는 id 가 서버에서 404 나지 않게. `lib/route.ts` 는 React 없는 순수 함수, 잘못 인코딩된 길은 던지지 않고 "없는 화면"(`safeDecode`)
- 새 페이지: `ROUTES` 에 한 줄 → `app.tsx` 의 `TITLES`·분기 → `app-sidebar.tsx` 메뉴(필요 시) → ⌘K

### CSP 안에서 그리기 (서버 머리: `default-src 'self'`, Trusted Types `'none'`)
- `vite.config.ts`: `assetsInlineLimit: 0`(data: 인라인 금지 — `font-src 'self'`), `react-style-singleton` → `src/lib/csp-style-singleton.ts`(생성자 스타일시트)로 바꿔 끼움 — Radix Dialog·Sheet·Select·DropdownMenu 의 스크롤 잠금이 `<style>` 을 꽂다 막히지 않게
- 글꼴은 `pretendard` 를 번들에 — 외부 CDN·Google Fonts 없음(폐쇄망)
- 긴 글은 `Prose`(글자로만). 승인 본문과 일감 내용 두 곳만 `Markdown`(`lib/markdown.ts`)으로 머리글·문단·중첩 목록을 그린다. HTML·링크·이미지는 글자 그대로이며 저장 본문은 바꾸지 않는다

### 비밀이 화면에 닿을 때
- 토큰·비밀 입력은 password 칸, 저장 뒤 비우고 "있음/없음/확인 불가"만 보여 준다(관측 원천 `observe-secrets.tsx`, 배포 `deploy.tsx`). 로그인 링크·쿠키·CSRF 값을 화면 글자로 내지 않는다

### 두뇌 응답 (ORB-195)
- `lib/brains.ts` 가 `/api/brains`·`/api/brains/kinds`·연결 확인 응답을 읽고 표시를 정하는 유일한 곳이다. 모르는 값은 확인 불가·고를 수 없음으로 읽는다. 만들기·고치기는 `components/brain-dialog.tsx`
- 두뇌 이름(`claude-review` 등)을 기본값·비교에 쓰지 않는다. 내장 목록이 없으니 `pickableBrains`(옛 종류 제외)·`canBlockTools`(틀 제안·오브 꾸미기 조건)·`pickBrain`(없으면 고를 수 없음)을 쓴다

### 첫 세팅 (ORB-196)
- 에이전트가 하나도 없을 때(은퇴 포함 0명, `showFirstSetup`) 홈에 `components/first-setup.tsx` 카드가 뜬다 — ① 두뇌 연결 ② 예산 ③ 첫 프로젝트·저장소 ④ 첫 에이전트. 서버·브라우저에 "끝냈다" 표시를 두지 않고 지금 데이터로 계산한다(`lib/setup.ts`, 못 읽으면 "확인 필요" — 됨 아님)
- 감지(`/api/brains/detect`)는 열릴 때 한 번과 "다시 찾기"만(SSE 다시 읽기 안 함), 연결 확인(probe)은 사람이 누를 때·"이걸로 연결" 직후만. 예산 칸의 30 은 채워 둘 뿐 "정하기"를 눌러야 정책이 생긴다. 저장소 붙이기는 `openCreate("repo", {stay:"1"})` 로 홈에 머문다. 전체 owner 가 아니면 상태와 이유만
- 예산 미설정 보류(`isBudgetUnset`)는 일감 실행 줄·맡기기 직후에 이유와 "지금 정하기"(`#/budget`)

### 에이전트 만들기 대화 (ORB-197)
- 만들기 창의 에이전트는 [설명해서 만들기]·[양식으로 직접] 두 길(`create-dialogs.tsx` `AgentCreate`). 설명해서 만들기(`components/agent-builder.tsx`)는 되묻기 두뇌(`lib/clarify.ts` `clarifyBrains` — 도구를 끌 수 있는 종류만, 칸 글은 종류·로그인·모델)와 프로젝트를 고르고 `/api/clarify` 만 부른다 — 에이전트를 만들지 않는다
- 두뇌가 없으면 "이 두뇌로는 도구를 끈 대화를 보장하지 못해요" + 이 PC 에서 찾기 → "이걸로 연결"(#196 R1·R2 길 그대로: 누를 때 목록 다시 읽기, `connectBody` createOnly, CONFLICT 는 `NAME_TAKEN`) · API 키 두뇌 창(`openCreate("brain")`) · 양식으로 직접
- 대화 창 `components/clarify-chat.tsx` 는 목적 중립(#198 도 씀) — 요청을 직접 보내지 않고 `onSend`·`onDraftNow` 로만, 글은 `Prose`, 진행은 서버 값 `질문 n/20`, 질문 보기는 버튼(권장 표시)
- 초안이 나오면 `draftPreset` 으로 이름·직함·역할·지침만 양식 기본값에 넣는다. 두뇌·리뷰 두뇌·보고 대상·깨우는 간격은 양식 기본값, 스스로 집기·바로 시작은 늘 꺼진 채 시작(`agentFields`). [만들기]는 기존 `POST /api/agents` 하나, 그 뒤 `PUT /api/clarify/:id/saved`
- `SpecForm` 의 `advanced` 칸은 "고급 설정" 접힘 안에 그릴 뿐 값은 같이 보낸다
- 에이전트 상세의 지침 고치기(`pages/org.tsx` `InstructionsEditor`, 관리 권한일 때만): `PATCH {instructions, version}`, 남은 글자, 성공 뒤 다시 읽기(미리 바꾸지 않음), `code === "CONFLICT"` 만 "다른 곳에서 바뀌었어요 — 새로 읽기"(HOLD 도 409 라 status 로 가르지 않는다)
- run 줄 종류 글은 `runKindText` — `refs.clarify` 가 있는 manual run 은 "에이전트 만들기 대화"(목적 work 면 "일감 대화")

### 에이전트와 채팅해서 일감 맡기기 (ORB-198)
- 에이전트 상세(`pages/org.tsx` `AgentPage`, 프로젝트가 있고 은퇴 전)의 "대화" 칸 = `components/work-chat.tsx` `AgentWorkChat`. `GET /api/clarify?purpose=work&agentId=…&refinement=0` 의 열린 일반 대화(`openWorkSession`) 하나를 잇거나 새로 시작, [새 대화]는 지금 대화를 닫은 뒤. 기존 이슈 정리 대화는 서버의 최근 50개 상한 전에 제외한다. 지난 일반 대화는 접힘 안에 읽기 전용(`ClarifyChat readOnly`) + 이어진 일감 링크
- 입력·[지금 초안 만들기]·[맡기기]는 `canChat`(결정 권한)일 때만 그린다 — 권한 검사는 서버가 한다. viewer 는 읽기만, 그 자리에 `VIEWER_CHAT_NOTE`(ORB-208)
- 대화 입력(`clarify-chat`·`work-chat`)은 Enter = 보내기, Shift+Enter = 줄바꿈, 한글 조합 중(`isComposing`·keyCode 229)은 안 보냄, 보내기가 꺼져 있으면 아무 일도 안 함(`enterAction`, ORB-208)
- 열린 대화의 **마지막 막힘 줄은** 스크롤 목록 밖(입력 칸 바로 위) 띠(`Notice`) 하나에만 보인다. 지난 줄·읽기 전용 대화는 말풍선 기록으로 남긴다. 그 줄의 `code` 가 `BUDGET_UNSET` 이면 띠 안에 "지금 정하기"(#/budget, `budgetLink`) 하나. 다시 보내 이어지면 띠는 사라진다. code 가 있으면 `turnNotice` 가 일반 막힘 알림(토스트)을 띄우지 않는다(ORB-206)
- 역할로 끄는 버튼(표시용, 서버 403 은 그대로, ORB-208): 머지 게이트 `PushBox` 는 `canDecideProject`(전체 owner·프로젝트 owner·구성원 approver, 구성원을 못 읽으면 모름=끔), 승인 요청 상세의 권한 넓히기 '적용'은 `applyRoleBlock`(전체 owner 만) — 둘 다 `lib/decision.ts`
- 일감의 맡기기 기록 줄: `writeDenied`와 `permissionRequest`로 같은 근거 실행의 열림·접수·승인 적용·거절·보류·만료·대체를 구분한다(`lib/setup.ts` `writeDeniedNote`). 접수는 적용이 아니다. 과거 거부와 현재 효과는 구분하고 `effectLive`가 아니면 현재 권한 확인을 안내한다. 옛 응답은 기존 `permissionRequestId` 링크·두뇌 안내를 유지한다.
- 위에 안내: 다른 두뇌로 하는 대화면 `brainNote`, 코드 읽기는 `readNotice`("코드를 읽지 않고 진행해요(이유)" 또는 "코드를 읽으며 진행해요"), 두뇌 턴 상한이면 "새 대화를 시작하세요". 진행 줄은 `질문 n/20 · 두뇌 턴 n/40`
- 초안 카드 `components/work-draft-card.tsx` 는 제목·본문·종류·우선순위를 서버 초안으로 채우고 사람이 고친다. 요청을 직접 보내지 않고 [맡기기] 때 `onCommit(commitBody(form))` 한 번 — 네 칸만, 담당·자동 시작 칸 없음. 모델 글(`notes`)은 `Prose`
- 맡긴 뒤 `WorkResult` 가 기존 `GET /api/work/:id/runs` 로 실행 상태·착수 카드(승인 요청) 링크를 그린다. 보류면 `commitText` "일감은 만들었고 맡기기는 보류됐어요: 이유"
- 대화할 두뇌가 없으면(HOLD `noChatBrain`) "일감을 직접 만들어 맡기기"(`openCreate("work")`)
- 일감 상세(`pages/work.tsx` `MadeByChat`)에 "이 일감을 만든 대화" 접힘 — `GET /api/clarify?purpose=work&workItemId=`, 읽기 전용

### 배포 화면 (ORB-168, 구 web-api.md)
ui/src/components/deploy.tsx를 프로젝트 설정·일감·저장소·승인 화면이 공유한다. token은 password 입력·저장 전 비우기·있음/없음/확인 불가만 보여 준다. 카드에 전문 파라미터와 고정 commit/tree를 표시하고 “적용하고 배포 요청” 확인창을 사용한다. Jenkins 빌드 성공/앱 검증 대기/미설정/실측 대기를 구별한다.
- 서버 쪽 흐름은 [deploy.md](../../../../.claude/docs/reference/deploy.md)

## 빌드 (구 build-config.md · web-api.md)
- `npm --prefix ui run build` = `tsc --noEmit -p tsconfig.json` + `vite build`(결과 `../web`, `emptyOutDir`) + `node scripts/stamp.mjs`
- `web/.build-stamp` 가 소스·결과 해시를 묶는다. `npm --prefix ui run verify` 는 다시 빌드해 같은지 대조(`test/web/ui-bundle.test.ts`)
- 화면 도장은 무시된 잡파일(`*.stackdump` 등)까지 해시한다 → 깨끗한 사본에서 빌드한다
- 배포 꾸러미에는 `web/` 만 든다. `ui/node_modules` 는 루트 `npm ci` 와 따로 `npm --prefix ui ci`

## 시험 — `ui/` 안에는 시험이 없다
- 화면 시험은 루트 `test/` 에 있고 React 를 띄우지 않는다: ① `ui/src/lib/*.ts` 순수 함수를 직접 import(`decision.ts`·`route.ts`) ② 소스 글자를 읽어 구조를 확인(`readFileSync(new URL("../../ui/src/…", import.meta.url))` — `test/web/use-api`·`toaster`·`sidebar-focus`·`action-button`·`orb-mascot`, `test/skills/ui-source`, `test/observe/ui-structure`·`template-ui`, `test/merge/ui` 등 19개)
- 그래서 컴포넌트 이름·파일 이름·특정 문구를 바꾸면 그 시험이 빨개질 수 있다 — 바꾸기 전에 `grep -rl "ui/src" test` 로 읽는 시험을 찾는다
- 실제 화면 확인은 브라우저 UAT(Aside, 360px 폭·다크는 헤드리스 Edge CDP) — 스크린샷에 주소·계정이 보이지 않게 가린다

## 의존성 & 관계
- 서버 계약: 응답 모양은 `src/web/api/*.ts` 가 정본, `lib/types.ts` 는 화면이 쓰는 만큼만 옮긴 사본 — 서버 필드를 바꾸면 여기도 같이. 예외로 공용 검증기 `src/core/orb-look.ts` 하나만 서버 소스에서 직접 가져온다 — `lib/types.ts` 는 `OrbLook` 형만, `components/mascot.tsx`·`pages/org.tsx` 는 `parseOrbLook` 값까지(순수·무의존이라 번들에 서버 코드가 딸려 오지 않음). 그래서 `stamp.mjs` `sourceHash` 가 이 파일도 해시한다. 다른 서버 파일은 새로 import 하지 않는다
- 권한은 서버가 판정한다. 화면의 버튼 숨김은 편의일 뿐 검사 대신이 아니다

## 병합 뒤 원격 push (ORB-199)
- `merge-gate.tsx` 의 `PushBox` — `canShowPush(g, last)`(서버 병합 기록 또는 방금 받은 병합 결과)일 때만 그린다. "원격으로 push" 를 누르면 `GET …/push` 미리 보기를 읽고(저절로 다시 읽지 않는다 — 원격 접속이라서), ready 일 때만 확인창에 원격·가린 주소·브랜치·commit 7자를 보이고 `pushBody`(viewHash 하나)로 보낸다. 결과는 서버 응답(`pushResultText`)으로만, 거절은 이유·코드를 보인다. 시험 `test/merge/push-ui.test.ts`

## 변경 시 주의사항
- NEVER `web/` 을 손으로 고치지 않는다 — `ui/` 소스를 고치고 다시 빌드해 둘 다 커밋한다
- NEVER 외부 글꼴·CDN·`innerHTML`·`dangerouslySetInnerHTML`·인라인 `<style>`/`data:` 자원을 넣지 않는다(CSP·Trusted Types 가 막는다)
- NEVER `lib/api.ts` 를 거치지 않는 변경 요청을 만들지 않는다(CSRF 머리 누락 → 403)
- NEVER 카드 답을 사람이 본 `viewHash` 없이 보내지 않는다(효력 표시는 루트 규칙 — `isEffective` 만 "승인됨")
- NEVER 루트 `package.json` 에 화면 의존성을 넣지 않는다 — `ui/package.json` 에만(루트는 런타임 의존성 0)
- 자주 하는 실수: 화면만 고치고 `web/` 재빌드를 잊음, 잡파일 있는 사본에서 빌드해 도장 불일치, 이름 바꾼 뒤 소스 읽는 시험을 안 돌림

## ORB-200 권한 넓히기·근거 run
- 승인 종류 이름표 `brain-permission` → "권한 넓히기"(`lib/labels.ts`). 본문은 서버가 쓴 사실(`Markdown`)이고 권장 표시는 없다. 새 본문만 해요체로 발급하며, 이미 발급된 글자는 바꾸지 않는다. 답·적용 단추는 본문 위, approve는 표시 사본에서 마지막에 둔다(`lib/approvals.ts`).
- 승인 상세의 `EvidenceRuns`(`pages/approvals.tsx`) — 권한 넓히기는 `payload.evidenceRunId`, 스킬 켜기는 `payload.evidenceRunIds` 의 run id 만(모양 `run-…` 검사·10개 상한) `IdChip` + "실행 목록에서 보기"(`#/runs?run=`). run 상세 화면은 없다.
- 실행 화면은 `#/runs?run=<id>` 를 받는다(R1): `lib/route.ts` `runFocusOf`(모양 `RUN_ID_RE` — 근거 run 표시와 같은 검사)로 읽어 `App` 이 `RunsPage focus` 로 넘기고, 맞는 모양이면 `GET /api/runs/:id` 로 그 run 하나를 따로 읽어 목록 맨 위 "가리킨 실행"에 그린다(최근 100건 밖이어도). 모양이 틀리면 요청 없이, 못 읽으면(404·권한 없음) "그 실행을 찾지 못했어요".

## ORB-208 예산 복귀·병합 표시·움직임
- 예산 링크는 `chatReturnStore`에 출발 주소·대화 id·목적·프로젝트·에이전트·로그인한 사람/bootId만 메모리로 보관한다. 예산의 ‘대화로 돌아가기’는 자동 전송 없이 같은 대화를 읽는다. 만들기 창은 해시 이동 청취기가 끝난 뒤 열고, 기존 `GET /api/clarify/:id`로 다시 읽는다. 복귀 완료·새 대화·로그인 변경 때 비우며 새로고침 복원은 없다.
- `RepoPage`가 게이트 읽기 하나와 대상 선택을 가지고 `MergeGatePanel`과 공유한다. `mergedCardState`는 현재 카드의 head/base와 맞는 `mergedStateOf` 기록이 있을 때만 ‘병합됨’을 표시한다. 오류·모름이면 원래 질문, HOLD·효력 계산은 그대로다.
- 첫 세팅은 같은 종류 연결을 다시 만들지 않고 기존 연결 확인을 안내한다. 클릭 직전 같은 종류가 생겨도 새 POST 없이 다시 읽는다(`setupConnectBody`). createOnly·이름 충돌 방어는 유지한다.
- `App`은 문서의 data-page/data-page-hidden을 초기와 탭 변경 때 갱신한다. 홈의 장식·쉬는 표정은 정지, 숨긴 탭은 의사 요소까지 일시 정지한다. 실제 작업 표정·진행 글과 움직임 줄이기 설정은 유지한다.

## ORB-266 화면 머리·주 단추·양식 모양 규칙
- **머리(`PageHeader`)**: 제목 → 한 줄 부제 → (있으면) 상태 칩 → 주 단추는 머리 **오른쪽 하나**(보조 단추는 그 왼쪽 테두리형). 목록 화면은 아이콘 타일을 쓰지 않는다(제목 왼쪽 끝이 모든 목록 화면에서 같다). 상세는 대상 자신의 얼굴(에이전트 오브)만 둔다 — 승인 카드의 도장 같은 장식 타일은 뺀다. 위 막대 제목 = 사이드바 이름(`app.tsx` TITLES).
- **만들기 주 단추**: 늘 머리 오른쪽 채운 알약. 양식이 본문(오른쪽 칸·맨 아래)에 있으면 머리 단추가 `jumpToForm(id)`(common.tsx)로 그 Section 으로 옮기고 첫 칸에 초점. 칸 머리의 투명 '더하기' 단추는 쓰지 않는다.
- **양식 모양**: 칸 이름 13px 굵게(본문색) · 고르기 상자 알약형 36px(`NativeSelect` 또는 같은 클래스) · 제출 단추는 오른쪽 알약(`px-5`). 배포 양식은 `DEPLOY_FORM` 틀 한 곳에서, 관측은 `Field`·`selectClass`, 하트비트 점검 양식도 같은 크기.
- **고정폭 글꼴**은 id·해시·숫자·명령에만 — 한국어 문장 줄(실행 장소 요약 등)은 보통 글꼴.
- **사이드바 아이콘**은 화면마다 다르게(접힌 사이드바에서 구별). 실행 기록 `History`, 관측 `Activity`.
- **홈 피드 오브**: 움직이는 오브는 위에서 `FEED_MOTION_MAX`(3)개까지, 같은 에이전트가 이어지면 첫 카드만 표정(`lib/feed-motion.ts`, 나머지는 `.mascot-still`). prefers-reduced-motion 이면 모두 멈춤.

## UAT43~47 화면 말·틀 규칙 (사용자 경험 회차에서 굳힌 것 — 시험 `test/web/orb31x-*`·`orb32x-*`)
- **꺼진 단추의 이유**는 `Why`(common.tsx)로 그 단추 **바로 아래 오른쪽 한 줄**(#316). 머리(`PageHeader`) 단추 묶음은 폭 상한이 있어 권한 없는 계정의 긴 이유 줄이 제목을 누르지 못한다(#325) — 새 이유 줄도 이 틀 안에서만.
- **같은 말은 한 화면에 한 번**(#320·#329): 띠·빈 상태·토스트·이유 줄이 같은 문장을 되풀이하지 않는다. 칸의 빈 상태는 그 칸의 상태를 말하고, 할 일이 있으면 단추를 붙인다(`EmptyState` action).
- **코드 원값은 줄 끝 작은 표지 하나만**(`CodeHint`, #314) — 문장에는 쉬운 한국어만. 서버가 `<코드>: <이유>` 로 보낸 글은 `splitCode`(lib/plain.ts)·`hideCodes`(lib/run-text.ts)로 떼어 그린다. 표지가 이미 말하면 문장 속 괄호 원어('(ESTOP)')도 쓰지 않는다(#327).
- **상태 표지는 기호+글자+색**(✓ 적용됨 · ◇ 보류 · ✕ 실패 · ◆ 결정 대기 · ↻ 만료 …). 같은 상태는 화면마다 같은 이름·기호(#326 홈 '적용 대기').
- **승인 카드 기록 '대상'** 은 `subjectParts`(lib/card-text.ts)로 종류별 이름 — 모르는 id 는 지어내지 않고 고정폭 칩으로, 원문은 풍선(title). 고정폭 글꼴은 id·해시·숫자·명령에만(#316).
- **지난 멈춤은 지난 일로**(#324): 풀린 모두 멈춤·예산 멈춤을 지금 일처럼 말하지 않는다(`heldReasonView` lib/skill-draft.ts). 「하트비트에서 모두 멈춤 풀기」 링크는 지금 멈춰 있고 보는 사람이 전체 owner 일 때만.
- **확인창·결과 줄**: 접수 확인창은 '적용해야 효력이 생긴다'를 한 번만, 거절·보류에는 효력 문장을 붙이지 않는다(`receiptConfirmText`). 적용된 결과 줄은 표지가 말한 답 이름을 되풀이하지 않는다.
- **저장된 옛 글은 다시 쓰지 않는다**(#315·#323): 옛 빌드가 저장한 카드 본문·실행 요약은 그대로 둔다 — 새로 쓰는 글과 화면 틀만 고친다.
- 확인은 Aside 브라우저로 1280·768·360 × 라이트·다크, owner·approver·viewer 세 신원(`~/.claude/skills/uat`).

