# 화면 (`ui/` → `web/`)

> 참조 시점: `ui/src/` 의 페이지·컴포넌트·훅·`lib/` 를 고치거나, 새 화면·버튼·카드 답 흐름을 더할 때, 화면 빌드 도장(`web/.build-stamp`)이 어긋날 때
> 갱신 트리거: 해시 길(`lib/route.ts` `ROUTES`)·페이지가 늘 때, 실시간(SSE) 다시 읽기 방식이 바뀔 때, CSP 우회 장치(`csp-style-singleton`)·빌드 설정(`vite.config.ts`)이 바뀔 때

## 개요
- 스캔 경로: `ui/package.json`·`vite.config.ts`·`components.json`·`tsconfig.json`, `ui/src/{main,app}.tsx`, `pages/*.tsx`(22개), `components/*.tsx`(17개) + `components/ui/*.tsx`(shadcn 19개), `hooks/*`(4개), `lib/*.ts`(10개), `ui/scripts/stamp.mjs`, 이 화면을 읽는 시험 `../test/**`(`ui/src` 를 읽는 파일 19개)
- 스택: React 19.3 · TypeScript 7 · vite 8 · Tailwind 4(`@tailwindcss/vite`) · shadcn 4(style `radix-maia`, `radix-ui`·`cmdk`·`lucide-react`) · 글꼴 `pretendard`(번들 안, dynamic subset). 약 12K 줄
- 방향: 콘솔 + 에이전트 피드 - 사이드바(`app-sidebar.tsx`)·⌘K(`command-palette.tsx`)·홈 피드·Linear식 목록. 마스코트 "오브"(`mascot.tsx`)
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
- `main.tsx` 가 `/api/session` 을 먼저 읽는다 - 401 이면 `LoginScreen`, 연결 실패는 `OfflineScreen`. 성공하면 `setCsrf` 뒤 `EventSource("/api/events")` 하나만 연다
- SSE 는 "무엇이 바뀌었다"만 알린다(내용 없음). 첫 `change`부터 250ms 뒤에 `bumpChange`로 다시 읽는다. 묶음 안의 후속 신호가 읽기 시점을 늦추지 않는다.
- 저장소 화면의 카드 · 판정 · 출처는 `useApi(path, projectId)` - 그 프로젝트에 닿을 수 있는 묶음에만 다시 읽는다(#433, `lib/store.ts` `projectChange`). main.tsx 가 묶음의 `{topic, projectId}` 를 `bumpChange(notes)` 로 넘기고, 다른 프로젝트 번호가 붙은 알림만 건너뛴다(한 저장소는 한 프로젝트에만 붙는다). 프로젝트 번호 없는 알림 · 못 읽은 알림 · 인자 없는 `bumpChange()`(사람이 누른 다시 읽기 · 화면 동작 뒤)는 읽는다. 시험 `test/web/orb433-repo-signal.test.ts`
- 사이드바 · 지금 할 일의 `/api/attention` 은 `attentionChange`(`lib/store.ts`, #433) - 조용한 주제(`ATTENTION_QUIET_TOPICS`: attention 이 읽는 것을 바꾸지 않는 주제)만 든 묶음에는 다시 읽지 않는다. 다른 주제가 하나라도 섞이거나 모르면 읽는다. 목록은 서버에서 attention 이 읽는 표를 쓰는 코드가 내는 주제와 겹치면 안 된다(`test/web/orb433-attention-quiet.test.ts` 소스 대조).
- `useApi(path)` - 처음엔 skeleton, 다시 읽을 땐 보던 데이터를 둔 채 바꿔 끼운다. 길이 바뀌면 그 세대 응답은 버린다(늦게 온 옛 응답이 새 화면을 덮지 않게, `test/web/use-api.test.ts`). 다시 읽는 동안은 `refreshing: true`(머지 게이트 머리 "다시 확인 중…", ORB-208)
- `DirectoryProvider`의 공용 최근 실행은 정기 읽기를 포함한 `/api/runs?limit=60`이다. mood는 이 목록 상한과 독립적인 `/api/agents`의 `runStates`로 계산한다. `HomePage` 피드만 `/api/runs?limit=60&hide=observe-read-succeeded`를 별도로 읽는다. 실행·알림 중 한 요청이 실패해도 받은 카드는 유지하고 해당 부분의 짧은 오류 줄과 그 요청만 다시 시도하는 버튼을 표시한다. 아직 받은 행이 없으면 로딩을 보이며, 실패를 빈 결과로 표시하지 않는다.
- `lib/api.ts` - fetch 가 응답 없이 던지면(TypeError) "Orbit 에 연결하지 못했어요 - 다시 연결되면 한 번 더 해 주세요"(`networkErrorOf`). HTTP 오류 응답의 글은 그대로
- 전역 상태는 라이브러리 없이 `lib/store.ts` 의 작은 저장소(`useSyncExternalStore`) - `sessionStore`·`liveStore`·`changeStore`·테마

### 바꾸는 요청
```ts
// ui/src/lib/api.ts - GET 이 아니면 늘 JSON 본문 + CSRF 머리, 401 이면 로그인 화면으로
if (mutating) { headers["Content-Type"] = "application/json"; headers["X-Orbit-CSRF"] = csrf ?? ""; }
```
- 버튼은 `components/common.tsx` 의 `ActionButton` - 진행 중 막기·토스트(`toaster.tsx`)·포커스 되돌리기(`restoreFocus`). 직접 `fetch` 를 쓰지 않는다
- 서버 오류는 `ApiError{status, code, detail}` - 메시지는 서버 `error.message`(한국어)를 그대로 쓴다(`ErrorState`·`ActionButton` 토스트). 분기가 필요하면 `code` 로 가른다. 카드 신선도 사유 글만 `decision.ts` `staleText` 가 code 에서 만든다

### 결정·승인 카드 (`lib/decision.ts` - 순수 함수, 시험이 직접 import)
- `DecidePanel`과 `OneAct`의 한 선택으로 접수 → 적용 → 선택한 실행을 잇는다. 접수와 적용은 기존 서버 경로와 별도 기록을 사용한다. 두 호출은 누를 때 본 `seenViewHash`를 함께 보내고, 적용 전에 다시 읽은 카드와 비교한다. 머지 게이트는 적용 뒤 판정을 다시 읽고 사람이 본 대상과 범위를 확인한다.
- merge·Jenkins 배포·서버 명령은 계획과 되돌릴 수 없는 효과를 한 확인 창에서 보여 준다. 보류·거절·스킬 켜기와 승인만 적용하는 길은 바로 진행한다. 원격 push와 merge 뒤 배포에는 별도 선택이 필요하다.
- 응답이 끊기면 카드·결정·실행 기록을 다시 읽는다. 접수만 확인되면 적용을 이어갈 수 있다. 적용과 미실행을 확인한 별도 실행에는 실행 버튼을 제공한다. 결과 모름에서는 조회만 제공한다. 서버는 적용 직전에 최신성과 권한을 다시 검사한다.
- 결과와 카드 기록에 접수 시각과 적용 시각을 따로 표시한다. 저장소 카드는 답의 시각과 같은 카드·버전의 웹 적용 감사 시각을 보여 준다.
- 효력 표시는 `isEffective`(적용된 답)만 "승인됨". 접수만 된 답·기록만 남은 답(`isRecordOnly`)·AI "지적 없음"을 승인처럼 보이게 하지 않는다
- 카드 상태 글(`cardStatusOf`·`cardStatusText`)과 버전 줄(`versionLine`)은 여기서만 만든다 - 페이지마다 다시 만들지 않는다

### 길
- 해시 길만 쓴다(`#/projects/:id/repos/:root` …) - 확장자 있는 id 가 서버에서 404 나지 않게. `lib/route.ts` 는 React 없는 순수 함수, 잘못 인코딩된 길은 던지지 않고 "없는 화면"(`safeDecode`)
- 새 페이지: `ROUTES` 에 한 줄 → `app.tsx` 의 `TITLES`·분기 → `app-sidebar.tsx` 메뉴(필요 시) → ⌘K

### CSP 안에서 그리기 (서버 머리: `default-src 'self'`, Trusted Types `'none'`)
- `vite.config.ts`: `assetsInlineLimit: 0`(data: 인라인 금지 - `font-src 'self'`), `react-style-singleton` → `src/lib/csp-style-singleton.ts`(생성자 스타일시트)로 바꿔 끼움 - Radix Dialog·Sheet·Select·DropdownMenu 의 스크롤 잠금이 `<style>` 을 꽂다 막히지 않게
- 글꼴은 `pretendard` 를 번들에 - 외부 CDN·Google Fonts 없음(폐쇄망)
- 긴 글은 `Prose`(글자로만). 승인 본문과 일감 내용 두 곳만 `Markdown`(`lib/markdown.ts`)으로 머리글·문단·중첩 목록을 그린다. HTML·링크·이미지는 글자 그대로이며 저장 본문은 바꾸지 않는다

### 비밀이 화면에 닿을 때
- 토큰·비밀 입력은 password 칸, 저장 뒤 비우고 "있음/없음/확인 불가"만 보여 준다(관측 원천 `observe-secrets.tsx`, 배포 `deploy.tsx`). 로그인 링크·쿠키·CSRF 값을 화면 글자로 내지 않는다

### 두뇌 응답 (ORB-195)
- `lib/brains.ts` 가 `/api/brains`·`/api/brains/kinds`·연결 확인 응답을 읽고 표시를 정하는 유일한 곳이다. 모르는 값은 확인 불가·고를 수 없음으로 읽는다. 만들기·고치기는 `components/brain-dialog.tsx`
- 두뇌 이름(`claude-review` 등)을 기본값·비교에 쓰지 않는다. 내장 목록이 없으니 `pickableBrains`(옛 종류 제외)·`canBlockTools`(틀 제안·오브 꾸미기 조건)·`pickBrain`(없으면 고를 수 없음)을 쓴다

### 첫 세팅 (ORB-196)
- 에이전트가 하나도 없을 때(은퇴 포함 0명, `showFirstSetup`) 홈에 `components/first-setup.tsx` 카드가 뜬다 - ① 두뇌 연결 ② 예산 ③ 첫 프로젝트·저장소 ④ 첫 에이전트. 서버·브라우저에 "끝냈다" 표시를 두지 않고 지금 데이터로 계산한다(`lib/setup.ts`, 못 읽으면 "확인 필요" - 됨 아님)
- 감지(`/api/brains/detect`)는 열릴 때 한 번과 "다시 찾기"만(SSE 다시 읽기 안 함), 연결 확인(probe)은 사람이 누를 때·"이걸로 연결" 직후만. 예산 칸의 30 은 채워 둘 뿐 "정하기"를 눌러야 정책이 생긴다. 저장소 붙이기는 `openCreate("repo", {stay:"1"})` 로 홈에 머문다. 전체 owner 가 아니면 상태와 이유만
- 예산 미설정 보류(`isBudgetUnset`)는 일감 실행 줄·맡기기 직후에 이유와 "지금 정하기"(`#/budget`)

### 에이전트 만들기 대화 (ORB-197)
- 만들기 창의 에이전트는 [설명해서 만들기]·[양식으로 직접] 두 길(`create-dialogs.tsx` `AgentCreate`). 설명해서 만들기(`components/agent-builder.tsx`)는 되묻기 두뇌(`lib/clarify.ts` `clarifyBrains` - 도구를 끌 수 있는 종류만, 칸 글은 종류·로그인·모델)와 프로젝트를 고르고 `/api/clarify` 만 부른다 - 에이전트를 만들지 않는다. 전체 owner 에게 두 탭의 프로젝트 기본값은 같다 - 고를 수 있는 프로젝트가 꼭 하나면 미리 고르고(양식 `agentFields` · 설명 탭 `initialBuilderProject`), 여럿이면 '없음'(말없이 첫째로 잡지 않는다). owner 가 아니면 '없음'이 없어서 양식은 하나면 그것·여럿이면 '프로젝트를 고르세요', 설명 탭은 관리하는 첫 프로젝트로 시작한다. 설명 탭은 처음 값을 그릴 때 한 번 정하므로 `AgentCreate` 는 목록(`dir.ready`)을 받은 뒤에만 설명 탭을 그린다(그 전에는 양식 탭과 같은 뼈대 `CreateLoading` - 목록 읽기에 실패했으면 뼈대가 아니라 '못 읽었어요' + 「다시 읽기」). 이어받는 대화는 그 대화의 프로젝트 그대로
- 두뇌가 없으면 "이 두뇌로는 도구를 끈 대화를 보장하지 못해요" + 이 PC 에서 찾기 → "이걸로 연결"(#196 R1·R2 길 그대로: 누를 때 목록 다시 읽기, `connectBody` createOnly, CONFLICT 는 `NAME_TAKEN`) · API 키 두뇌 창(`openCreate("brain")`) · 양식으로 직접
- 대화 창 `components/clarify-chat.tsx` 는 목적 중립(#198 도 씀) - 요청을 직접 보내지 않고 `onSend`·`onDraftNow` 로만, 글은 `Prose`, 진행은 서버 값 `질문 n/20`, 질문 보기는 버튼(권장 표시)
- 초안이 나오면 `draftPreset` 으로 이름·직함·역할·지침만 양식 기본값에 넣는다. 두뇌·리뷰 두뇌·보고 대상·깨우는 간격은 양식 기본값, 스스로 집기·바로 시작은 늘 꺼진 채 시작(`agentFields`). [만들기]는 기존 `POST /api/agents` 하나, 그 뒤 `PUT /api/clarify/:id/saved`
- `SpecForm` 의 `advanced` 칸은 "고급 설정" 접힘 안에 그릴 뿐 값은 같이 보낸다
- 에이전트 상세의 지침 고치기(`pages/org.tsx` `InstructionsEditor`, 관리 권한일 때만): `PATCH {instructions, version}`, 남은 글자, 성공 뒤 다시 읽기(미리 바꾸지 않음), `code === "CONFLICT"` 만 "다른 곳에서 바뀌었어요 - 새로 읽기"(HOLD 도 409 라 status 로 가르지 않는다)
- run 줄 종류 글은 `runKindText` - `refs.clarify` 가 있는 manual run 은 "에이전트 만들기 대화"(목적 work 면 "일감 대화")

### 에이전트와 채팅해서 일감 맡기기 (ORB-198)
- 에이전트 상세(`pages/org.tsx` `AgentPage`, 프로젝트가 있고 은퇴 전)의 "대화" 칸 = `components/work-chat.tsx` `AgentWorkChat`. `GET /api/clarify?purpose=work&agentId=…&refinement=0` 의 열린 일반 대화(`openWorkSession`) 하나를 잇거나 새로 시작, [새 대화]는 지금 대화를 닫은 뒤. 기존 이슈 정리 대화는 서버의 최근 50개 상한 전에 제외한다. 지난 일반 대화는 접힘 안에 읽기 전용(`ClarifyChat readOnly`) + 이어진 일감 링크
- 입력·[지금 초안 만들기]·[맡기기]는 `canChat`(결정 권한)일 때만 그린다 - 권한 검사는 서버가 한다. viewer 는 읽기만, 그 자리에 `VIEWER_CHAT_NOTE`(ORB-208)
- 대화 입력(`clarify-chat`·`work-chat`)은 Enter = 보내기, Shift+Enter = 줄바꿈, 한글 조합 중(`isComposing`·keyCode 229)은 안 보냄, 보내기가 꺼져 있으면 아무 일도 안 함(`enterAction`, ORB-208)
- 열린 대화의 **마지막 막힘 줄은** 스크롤 목록 밖(입력 칸 바로 위) 띠(`Notice`) 하나에만 보인다. 지난 줄·읽기 전용 대화는 말풍선 기록으로 남긴다. 그 줄의 `code` 가 `BUDGET_UNSET` 이면 띠 안에 "지금 정하기"(#/budget, `budgetLink`) 하나. 다시 보내 이어지면 띠는 사라진다. code 가 있으면 `turnNotice` 가 일반 막힘 알림(토스트)을 띄우지 않는다(ORB-206)
- 역할로 끄는 버튼(표시용, 서버 403 은 그대로, ORB-208): 머지 게이트 `PushBox` 는 `canDecideProject`(전체 owner·프로젝트 owner·구성원 approver, 구성원을 못 읽으면 모름=끔), 승인 요청 상세의 권한 넓히기 '적용'은 `applyRoleBlock`(전체 owner 만) - 둘 다 `lib/decision.ts`
- 일감의 맡기기 기록 줄: `writeDenied`와 `permissionRequest`로 같은 근거 실행의 열림·접수·승인 적용·거절·보류·만료·대체를 구분한다(`lib/setup.ts` `writeDeniedNote`). 접수는 적용이 아니다. 과거 거부와 현재 효과는 구분하고 `effectLive`가 아니면 현재 권한 확인을 안내한다. 옛 응답은 기존 `permissionRequestId` 링크·두뇌 안내를 유지한다.
- 위에 안내: 다른 두뇌로 하는 대화면 `brainNote`, 코드 읽기는 `readNotice`("코드를 읽지 않고 진행해요(이유)" 또는 "코드를 읽으며 진행해요"), 두뇌 턴 상한이면 "새 대화를 시작하세요". 진행 줄은 `질문 n/20 · 두뇌 턴 n/40`
- 초안 카드 `components/work-draft-card.tsx` 는 제목·본문·종류·우선순위를 서버 초안으로 채우고 사람이 고친다. 요청을 직접 보내지 않고 [맡기기] 때 `onCommit(commitBody(form))` 한 번 - 네 칸만, 담당·자동 시작 칸 없음. 모델 글(`notes`)은 `Prose`
- 맡긴 뒤 `WorkResult` 가 기존 `GET /api/work/:id/runs` 로 실행 상태·착수 카드(승인 요청) 링크를 그린다. 보류면 `commitText` "일감은 만들었고 맡기기는 보류됐어요: 이유"
- 대화할 두뇌가 없으면(HOLD `noChatBrain`) "일감을 직접 만들어 맡기기"(`openCreate("work")`)
- 일감 상세(`pages/work.tsx` `MadeByChat`)에 "이 일감을 만든 대화" 접힘 - `GET /api/clarify?purpose=work&workItemId=`, 읽기 전용

### 배포 화면 (ORB-168, 구 web-api.md)
ui/src/components/deploy.tsx를 프로젝트 설정·일감·저장소·승인 화면이 공유한다. token은 password 입력·저장 전 비우기·있음/없음/확인 불가만 보여 준다. 카드에 전문 파라미터와 고정 commit/tree를 표시하고 “적용하고 배포 요청” 확인창을 사용한다. Jenkins 빌드 성공/앱 검증 대기/미설정/실측 대기를 구별한다.
- 배포 대상 추가는 해시 길(`?deploy=add&step=…`)의 페이지 마법사다. 주소를 붙여 넣고 로그인 정보를 넣은 뒤 한 번 눌러 확인 전 저장 → 시크릿 저장소 → 읽기 시험을 잇는다. 보낼 값은 표에서 정하고 매개변수 정의를 읽지 못하면 `직접 쓰기`에서 정한다. 최종 저장과 재확인 뒤에 배포 카드에 쓸 수 있다. 확인 전 대상은 배포 대상 목록에서 이어서 붙이거나 지울 수 있다. 기존 대상 수정은 접힌 양식에서 한다.
- 서버 쪽 흐름은 [deploy.md](../../../../.claude/docs/reference/deploy.md)

## 빌드 (구 build-config.md · web-api.md)
- `npm --prefix ui run build` = `tsc --noEmit -p tsconfig.json` + `vite build`(결과 `../web`, `emptyOutDir`) + `node scripts/stamp.mjs`
- `web/.build-stamp` 가 소스·결과 해시를 묶는다. `npm --prefix ui run verify` 는 다시 빌드해 같은지 대조(`test/web/ui-bundle.test.ts`)
- 화면 도장은 무시된 잡파일(`*.stackdump` 등)까지 해시한다 → 깨끗한 사본에서 빌드한다
- 배포 꾸러미에는 `web/` 만 든다. `ui/node_modules` 는 루트 `npm ci` 와 따로 `npm --prefix ui ci`

## 시험 - `ui/` 안에는 시험이 없다
- 화면 시험은 루트 `test/` 에 있고 React 를 띄우지 않는다: ① `ui/src/lib/*.ts` 순수 함수를 직접 import(`decision.ts`·`route.ts`) ② 소스 글자를 읽어 구조를 확인(`readFileSync(new URL("../../ui/src/…", import.meta.url))` - `test/web/use-api`·`toaster`·`sidebar-focus`·`action-button`·`orb-mascot`, `test/skills/ui-source`, `test/observe/ui-structure`·`template-ui`, `test/merge/ui` 등 19개)
- 그래서 컴포넌트 이름·파일 이름·특정 문구를 바꾸면 그 시험이 빨개질 수 있다 - 바꾸기 전에 `grep -rl "ui/src" test` 로 읽는 시험을 찾는다
- 실제 화면 확인은 브라우저 UAT(Aside, 360px 폭·다크는 헤드리스 Edge CDP) - 스크린샷에 주소·계정이 보이지 않게 가린다

## 의존성 & 관계
- 서버 계약: 응답 모양은 `src/web/api/*.ts` 가 정본, `lib/types.ts` 는 화면이 쓰는 만큼만 옮긴 사본 - 서버 필드를 바꾸면 여기도 같이. 예외로 공용 검증기 `src/core/orb-look.ts` 하나만 서버 소스에서 직접 가져온다 - `lib/types.ts` 는 `OrbLook` 형만, `components/mascot.tsx`·`pages/org.tsx` 는 `parseOrbLook` 값까지(순수·무의존이라 번들에 서버 코드가 딸려 오지 않음). 그래서 `stamp.mjs` `sourceHash` 가 이 파일도 해시한다. 다른 서버 파일은 새로 import 하지 않는다
- 권한은 서버가 판정한다. 화면의 버튼 숨김은 편의일 뿐 검사 대신이 아니다

## 병합 뒤 원격 push (ORB-199)
- `merge-gate.tsx` 의 `PushBox` - `canShowPush(g, last)`(서버 병합 기록 또는 방금 받은 병합 결과)일 때만 그린다. "원격으로 push" 를 누르면 `GET …/push` 미리 보기를 읽고(저절로 다시 읽지 않는다 - 원격 접속이라서), ready 일 때만 확인창에 원격·가린 주소·브랜치·commit 7자를 보이고 `pushBody`(viewHash 하나)로 보낸다. 결과는 서버 응답(`pushResultText`)으로만, 거절은 이유·코드를 보인다. 시험 `test/merge/push-ui.test.ts`

## 변경 시 주의사항
- NEVER `web/` 을 손으로 고치지 않는다 - `ui/` 소스를 고치고 다시 빌드해 둘 다 커밋한다
- NEVER 외부 글꼴·CDN·`innerHTML`·`dangerouslySetInnerHTML`·인라인 `<style>`/`data:` 자원을 넣지 않는다(CSP·Trusted Types 가 막는다)
- NEVER `lib/api.ts` 를 거치지 않는 변경 요청을 만들지 않는다(CSRF 머리 누락 → 403)
- NEVER 카드 답을 사람이 본 `viewHash` 없이 보내지 않는다(효력 표시는 루트 규칙 - `isEffective` 만 "승인됨")
- NEVER 루트 `package.json` 에 화면 의존성을 넣지 않는다 - `ui/package.json` 에만(루트는 런타임 의존성 0)
- 자주 하는 실수: 화면만 고치고 `web/` 재빌드를 잊음, 잡파일 있는 사본에서 빌드해 도장 불일치, 이름 바꾼 뒤 소스 읽는 시험을 안 돌림

## ORB-200 권한 넓히기·근거 run
- 승인 종류 이름표 `brain-permission` → "권한 넓히기"(`lib/labels.ts`). 본문은 서버가 쓴 사실(`Markdown`)이고 권장 표시는 없다. 새 본문만 해요체로 발급하며, 이미 발급된 글자는 바꾸지 않는다. 답·적용 버튼은 본문 위, approve는 표시 사본에서 마지막에 둔다(`lib/approvals.ts`).
- 승인 상세의 `EvidenceRuns`(`pages/approvals.tsx`) - 권한 넓히기는 `payload.evidenceRunId`, 스킬 켜기는 `payload.evidenceRunIds` 의 run id 만(모양 `run-…` 검사·10개 상한) `IdChip` + "실행 목록에서 보기"(`#/runs?run=`). run 상세 화면은 없다.
- 실행 화면은 `#/runs?run=<id>` 를 받는다(R1): `lib/route.ts` `runFocusOf`(모양 `RUN_ID_RE` - 근거 run 표시와 같은 검사)로 읽어 `App` 이 `RunsPage focus` 로 넘기고, 맞는 모양이면 `GET /api/runs/:id` 로 그 run 하나를 따로 읽어 목록 맨 위 "가리킨 실행"에 그린다(최근 100건 밖이어도). 모양이 틀리면 요청 없이, 못 읽으면(404·권한 없음) "그 실행을 찾지 못했어요".

## ORB-208 예산 복귀·병합 표시·움직임
- 예산 링크는 `chatReturnStore`에 출발 주소·대화 id·목적·프로젝트·에이전트·로그인한 사람/bootId만 메모리로 보관한다. 예산의 ‘대화로 돌아가기’는 자동 전송 없이 같은 대화를 읽는다. 만들기 창은 해시 이동 청취기가 끝난 뒤 열고, 기존 `GET /api/clarify/:id`로 다시 읽는다. 복귀 완료·새 대화·로그인 변경 때 비우며 새로고침 복원은 없다.
- `RepoPage`가 게이트 읽기 하나와 대상 선택을 가지고 `MergeGatePanel`과 공유한다. `mergedCardState`는 현재 카드의 head/base와 맞는 `mergedStateOf` 기록이 있을 때만 ‘병합됨’을 표시한다. 오류·모름이면 원래 질문, HOLD·효력 계산은 그대로다.
- 첫 세팅은 같은 종류 연결을 다시 만들지 않고 기존 연결 확인을 안내한다. 클릭 직전 같은 종류가 생겨도 새 POST 없이 다시 읽는다(`setupConnectBody`). createOnly·이름 충돌 방어는 유지한다.
- `App`은 문서의 data-page/data-page-hidden을 초기와 탭 변경 때 갱신한다. 홈의 장식·쉬는 표정은 정지, 숨긴 탭은 의사 요소까지 일시 정지한다. 실제 작업 표정·진행 글과 움직임 줄이기 설정은 유지한다.

## ORB-266 화면 머리·주 버튼·양식 모양 규칙
- **머리(`PageHeader`)**: 제목 → 한 줄 부제 → (있으면) 상태 칩 → 주 버튼은 머리 **오른쪽 하나**(보조 버튼은 그 왼쪽 테두리형). 목록 화면은 아이콘 타일을 쓰지 않는다(제목 왼쪽 끝이 모든 목록 화면에서 같다). 상세는 대상 자신의 얼굴(에이전트 오브)만 둔다 - 승인 카드의 도장 같은 장식 타일은 뺀다. 위 막대 제목 = 사이드바 이름(`app.tsx` TITLES).
- **만들기 주 버튼**: 머리 오른쪽에 단색 보라 버튼 하나, 높이 32px·모서리 6px. 양식이 본문에 있으면 `jumpToForm(id)`로 그 구역의 첫 칸에 초점. 다만 결정·적용·merge 같은 여정의 행동은 첫 화면에서 바로 실행한다. 확인창과 접수·적용 두 단계는 유지한다.
- **양식 모양**: 칸 이름 13px/500·본문색, 입력·고르기 32px·모서리 6px·`input` 테두리, 제출 버튼은 오른쪽. 창의 주 버튼은 36px, 줄 안 버튼은 28px. `Field`와 `fieldAria`로 이름·도움말·오류를 칸에 잇는다. 도움말은 칸 아래 12px, 필수는 별표 대신 "필수" 글자, 오류는 아래 `role="alert"`로 보인다.
- **고정폭 글꼴**은 id·해시·숫자·명령에만 - 한국어 문장 줄(실행 장소 요약 등)은 보통 글꼴.
- **사이드바 아이콘**은 화면마다 다르게(접힌 사이드바에서 구별). 실행 기록 `History`, 관측 `Activity`.
- **홈 오브**: 활동 띠와 사이드바의 `RunLine`은 활동 상태가 `active`일 때만 2초 주기로 2px 이내 움직인다. 에이전트 소식에는 `FEED_MOTION_MAX`(3)와 같은 에이전트 반복 정지를 적용한다. 화면 밖의 실행 중 오브, 숨긴 탭, `prefers-reduced-motion`에서는 멈춘다.

## ORB-362 공용 틀 규칙

조용한 관제 콘솔을 유지한다. 색이 많은 그림은 에이전트 오브이고, 보라는 주 버튼·현재 선택·초점 고리에 쓴다. 상태색은 기호·글자와 함께 쓴다. 제목 위 장식 표지, 한쪽 색 막대, 카드 안 카드, 장식 그러데이션과 오로라, 화면 들어오기 효과는 쓰지 않는다.

### 토큰·글자·간격
- 색은 `index.css`의 토큰만 사용한다. 라이트 본문은 `background #f8f8fa`·`foreground #17171c`·카드 흰색·`primary #5b3fd6`, 다크는 `background #111114`·`foreground #ededf0`·`card #18181d`·`primary #8f7cff`. 활동은 `live`·`live-soft`, 띠는 `band`, 궤도는 `track-done`·`track-next`·`track-line`, 활동 전환 곡선은 `ease-out`을 쓴다. 본문·placeholder 대비는 4.5:1 이상, 조작 경계는 3:1 이상이다. 보조 글은 `muted-foreground`, 시각·개수·코드 표지는 `subtle-foreground`를 쓴다. 글자색에 투명도를 섞어 대비를 낮추지 않는다.
- Pretendard 하나, 글자 크기는 12/16(`text-xs`), 13/18(`text-[13px] leading-[18px]`), 14/20(`text-sm`), 16/24(구역 제목), 20/28(화면 제목), 24/32(주인공 숫자)만 사용한다. 굵기는 400·500·600, 제목 자간은 -0.01em이다. 숫자·시각은 `tnum`, 문단 폭은 최대 72ch다. 12px 미만 글씨는 만들지 않는다.
- 모서리는 4px(표지), 6px(버튼·입력), 8px(상자·알림), 10px(창·메뉴). 원형은 오브·아바타·점·개수 표지만 쓴다. 화면 좌우 여백 16px, 1024px 이상은 24px. 구역 사이는 28px, 제목과 내용 사이는 12px, 목록 줄 좌우는 12px다.
- `surface`는 카드 바탕+1px 테두리+8px 모서리이며 그림자가 없다. 그림자는 창·메뉴·토스트의 `--shadow-pop`만 쓴다. 창 뒤 가림은 `--overlay`(불투명도 40%)이며 blur를 쓰지 않는다. 기존 화면 호환용 유틸리티 정의는 남겨도 새 화면에서는 쓰지 않는다.

### 공용 부품과 화면 틀
- `PageHeader`: 위치 줄 → h1(20px/600) → 한 문장 부제(14px, 80자 이내) → 상태, 주 버튼은 오른쪽 하나. 아래 여백 20px, 제목·오류는 잘리지 않게 줄바꿈한다. 말줄임한 보조 글은 `title`에 전체 글을 둔다.
- `Section`의 기본은 `plain`(테두리·바탕·좌우 여백 없음), h2 16px/600. 설정·양식 묶음만 `variant="boxed"`로 16px 안쪽 여백을 둔다. 목록은 `ListGroup` 상자 하나가 경계를 가진다. 상자 안 묶음은 선이나 옅은 바탕으로 나눈다.
- `ListGroup`의 머리는 32px·12px/500, `ListRow`는 40px(두 줄 56px), 제목 14px/500·덧붙임 13px·시각 12px다. 줄 전체 링크 안에 다른 링크·버튼을 넣지 않는다. `action`은 링크 바깥 형제다. 행동이 있는 목록은 빈 줄에도 같은 행동 칸 폭을 둔다(최소 폭이라 긴 버튼은 넓어진다 - 시각 쪽으로 넘치지 않는다. 최소 폭도 줄 폭을 넘지 않는다). 같은 목록에 시각 있는 줄이 있으면 시각 없는 줄도 시각 칸 자리(`data-list-row-time`, 시각 칸과 같은 4.5rem)를 비워 표지 세로 열을 맞춘다. 여러 버튼이나 고르는 칸이 필요하면 묶음의 `--list-row-action-width`를 정한다. 덧붙임이 내려가면 제목 시작선에서 시작하고 표지·시각·행동은 첫 줄 높이에 맞춘다. 좁은 폭에서 자리가 모자라면 오른쪽 칸도 줄을 바꾼다. 640px 미만에서는 덧붙임(표지·시각)이 늘 제목 아래 둘째 줄 왼쪽에서 시작하고(오른쪽 맞춤으로 꺾지 않는다), 빈 줄의 행동 칸 자리와 빈 시각 칸 자리를 비우지 않는다. 보이는 표지·시각이 하나도 없으면 둘째 줄을 만들지 않는다 - 이 규칙은 `index.css` 의 `@media (width < 40rem)` 블록 안에만 둔다(넓은 폭 배치는 그대로). 중요한 제목은 `wrapTitle`, 표지는 셋 이하다.
- 상세는 `PageHeader` → `StatusStrip` → 본문과 280px 곁칸이다. `StatusStrip`은 상태·한 문장·다음 행동 하나, `bad`·`warn`만 옅은 상태 바탕이다. 사람의 답·적용·merge·push는 1280×800 첫 화면에 두며 곁칸 위쪽에서 따라오게 한다. 1024px 아래는 곁칸이 내려간다. 상태 줄의 버튼이 바로 행동을 실행해야 한다.
- 목록 화면은 머리 → 32px 거르기 → 목록 → 더 보기이며 1280×900 첫 화면에 10줄 이상 보인다. 설정은 머리 → 설정 목록 → 만들기 창 또는 boxed 양식 하나다. 여정에서 지나던 조작을 탭·접힘·메뉴 뒤에 숨겨 누름을 늘리지 않는다.
- `Tone`·`StateBadge`는 20px·4px 모서리·12px/500·기호+글자이며 상태 soft 바탕 위에 상태 글자를 쓴다. 이름·색·기호는 `lib/labels.ts`를 따른다. `CodeHint`·`IdChip`은 줄 끝에 12px 고정폭·subtle 색으로 둔다.
- `StatusStrip`의 `state`에 공용 상태 키를 주면 목록과 같은 `StateBadge`를 쓴다. `WORK`같은 별도 상태표는 `table`에 준다. `tone`과 `label`을 받는 상태 줄은 `icon` 또는 `labels.ts`의 톤별 기호를 표시한다. 표에 없는 `state` 키를 받으면 함께 온 `tone`·`label`(예: 성공)을 믿지 않고 '확인 못 함'(warn)을 그린다.
- 큰 `EmptyState`는 화면당 하나, 멈춘 48px 오브·14px/500 제목·13px 다음 할 일·주 버튼으로 구성한다. 구역 안 `compact`는 그림 없는 줄이다. `Notice`는 8px 모서리·soft 바탕·앞 아이콘·13px·두 문장 이하·오른쪽 행동 하나이며 같은 안내는 한 번만 보인다.
- 스킬 요약의 이유, 다음 행동 링크, 줄 끝 `CodeHint`는 간격을 두고 각각 보여 준다. 예산 계산식은 아래 덧붙임에 놓고 모델 결과 원값은 `CodeHint`로 옮긴다. 좁은 스킬 목록은 제목 다음 줄에 상태 표지·카드 링크를 놓는다.
- 홈은 대기열 상태를 H1에 쓰고, 결정·막힘/확인·일하는 중 칩으로 거른다(`aria-pressed`, `?feed=`). 머리 바로 아래에 `LiveBand`, 그 아래에 결정과 막힘·세팅·에이전트 소식, 곁칸에 프로젝트를 둔다. 세팅은 일하는 실행이나 기다리는 결정이 있으면 접는다.
- 처음 읽는 숫자·목록은 자리 표시와 `ListSkeleton`을 쓴다. 모르면 `-`, 확인한 0이면 `0`을 쓴다. 사이드바의 메뉴 숫자는 `DirectoryProvider`에서 받아 읽기 전·0·읽기 실패·세션 변경 때 숨긴다. 홈의 대기열 머리와 메뉴의 홈 숫자는 `homeWaitingCount`로 센다. 알림과 모니터링 묶음, 출처를 모르는 이슈는 집계에서 빼고 각 목록에 남긴다. 모니터링 목록을 받기 전에는 빈 홈을 확정하지 않는다. 홈·승인 카드 개수만 보라 바탕을 쓴다.
- 활동 띠와 담당 에이전트 미니 줄은 `useActivity`의 읽기를 공유한다. 팀 전체는 `모두 보기`에서 열고, 좁은 화면에서는 메뉴를 열어 같은 미니 줄을 본다. 화면에 실행 중인 줄이 있고 지난 읽기가 10초를 넘기면 공용 큐로 다시 읽는다. 탭을 숨겼으면 돌아올 때 확인한다. 마지막 읽기의 요청 시작이 12초 이상 지났거나 읽기가 실패했으면 현재 활동을 확인 못 한 상태로 보여 준다. SSE가 끊겼다 이어지면 연결이 복구된 뒤 시작한 읽기를 기다린다.
- `NextUp`은 답 적용이나 merge를 끝낸 뒤 다음 사람의 결정·적용 대기로 연결한다. 지금 화면은 제외하고, 읽지 못했거나 더 없으면 아무것도 그리지 않는다.

### 조작·진행·접근성
- 버튼 변형은 default·outline·ghost·destructive를 쓴다. 기존 secondary·link와 크기 이름은 호환을 유지한다. 기본 32px, 작은 것 28px, 큰 것 36px, 아이콘 버튼 최소 28px. 눌렀을 때 이동하지 않으며 꺼짐은 투명도 50% 하나다. 모든 조작은 최소 24×24px이고 이름과 2px 초점 고리를 가진다.
- 주 버튼(default)은 화면 본문이나 창마다 최대 하나다. 상세 화면은 `StatusStrip`의 다음 행동에 우선 쓰고 구역의 반복 행동에는 outline이나 글 링크를 쓴다. 양식을 열어 머리 버튼과 제출 버튼이 같이 나올 때는 머리 버튼을 outline으로 내릴 수 있다.
- 상세 화면(프로젝트·이슈·에이전트·저장소)이 공용 부품(`DeployPanel`·`ClarifyChat` 등)을 부를 때는 `actionVariant="outline"` 을 준다. 변형을 받지 않는 공용 빈 상태·`NeedBox`·`RunRows` 는 구역을 `secondary-actions` 로 감싸 테두리형으로 보인다. 머리의 만들기('+ 이슈')·구역 저장은 outline, 문장 끝 이동('하트비트로')은 글 링크다. 프로젝트 상태 줄의 표지는 '프로젝트' 같은 이름이 아니라 지금 상태다.
- 프로젝트의 '기다리는 결정'은 홈 결정 줄(`DecisionRow`)을 공유한다. 줄 끝에 상태 표지와 시각, 상세로 가는 버튼 하나를 둔다. 홈 대기열 맨 위의 갈 수 있는 줄 하나에 주 버튼을 쓴다. `정하기`와 `이어서 적용`은 상세로 이동한다. 답의 효력은 카드 화면의 적용 상태에서 확인한다.
- 트래커 줄의 '열림·닫힘' 수는 Orbit 이 가져온 이슈 수다. 한 번도 가져오지 못했으면(`lastSyncAt` 없음) 수 대신 '아직 못 가져왔어요', 마지막 시도가 실패했으면 '마지막으로 가져온 이슈'를 붙인다 - 모름을 0 으로 그리지 않는다.
- 알림 채널·스킬·정기 점검의 켜기/끄기는 `PowerActionButton`(outline, 28px, Power 기호)과 기존 `ActionButton` 확인창을 쓴다. 제안 거두기도 outline이다. destructive는 되돌릴 수 없는 행동에 쓴다. 비어 있는 담당·저장소로 깨울 수 없는 프로젝트에는 꺼진 깨우기 버튼과 보이는 이유 한 줄을 둔다.
- 탭은 2px primary 밑줄과 현재 글자 굵기 500으로 표시하며 알약 묶음은 쓰지 않는다. 탭 개수 0은 숨긴다. 확인창은 한 줄 질문·짧은 항목 셋 이하·취소/행동 이름, 되돌릴 수 없으면 첫 줄에 설명하고 마지막 버튼을 destructive로 표시한다.
- `ActionButton`은 기존 `busyLabel`과 `aria-busy`를 유지한다. 2초 이상 걸리면 버튼 뒤에 초 숫자만 초마다 갱신하고 숫자는 고정 폭 `tnum`·`aria-hidden`으로 표시한다. 빠른 작업에는 숫자가 없고 성공·실패·언마운트 때 타이머를 정리한다. 중복 실행과 열린 확인의 최신성·권한 확인은 그대로다.
- 움직임은 hover·초점·접힘·창·토스트에 150~200ms ease-out. 무한 반복은 `m-working`·`orb-progress`·`shimmer`만 허용한다. 활동을 표시하는 오브는 `active`일 때만 움직인다. 신호 고리(`tick`), 새 줄(`line-in`), 궤도 채움은 한 번만 움직인다. 숨긴 탭과 움직임 줄이기에서는 멈추고 상태 글은 남긴다. 움직임 줄이기에서는 최신 활동 줄의 바탕만 표시한다. 360px에서도 가로 넘침·겹침 없이 모든 조작에 Tab으로 닿아야 한다. 화면 h1 하나와 main·nav를 유지한다.
- 이슈 상세의 현재 실행은 이슈의 점유 실행 ID로 활동과 대조한다. 머리 아래에 `LiveStrip`, 본문 첫 구역에 `ActivityStream`을 두고 위임·속성은 280px 곁칸에 둔다. 좁은 폭에서는 본문과 곁칸을 세로로 쌓는다. 샌드박스 고지는 위임 칸에서 한 번 보여 준다.
- 활동 줄기는 지금 단계의 마지막 6줄을 기본으로 보여 준다. 앞의 활동은 최대 50줄까지 펼칠 수 있다. 지난 단계에는 이름만 표시한다. 줄기를 멈추면 받는 활동의 개수를 세고, 이어 보면 최신 줄을 보여 준다. 끝난 실행의 활동은 2분 뒤 숨긴다.
- 완료 영수증은 같은 실행의 기록과 고정된 후보 범위에서 확인한 값만 표시한다. 검사·리뷰 수는 원 기록과 대조하며 AI 지적 수에는 승인 아님을 표시한다.
- 이슈 목록·실행 기록의 진행 중 행에는 `RunLine variant="row"`를 쓰고 좁으면 제목 아래에 놓는다. 에이전트·조직도와 에이전트 상세에는 실행 중일 때 `variant="mini"`를 쓴다. 시각이나 연결 상태를 확인하지 못하면 움직이는 점이나 오브를 그리지 않는다.
- 로그인은 터미널에서 링크를 받는 행동을 제목으로 안내하고 멈춘 오브 하나(48px)와 명령 상자를 보인다. 종료·쓴 링크·연결 실패는 구분하고 실제 로그인 링크·쿠키·CSRF 값은 표시하지 않는다. HOLD·적용된 답만 효력·접수와 적용 두 단계·CSP는 화면 모양과 무관하게 유지한다.

### 통합 때 굳힌 것 (ORB-362~370)
- `Section` 본문에는 안쪽 여백을 주지 않는다(`bodyClassName` 에 `p*-` 금지). 목록의 왼쪽 끝은 구역 제목과 같다. 기계 검사는 `bm-frame-pins` 의 `section-inset`.
- `ListGroup collapsed` 는 머리만 보이는 접힌 묶음이다. 개수는 접혀도 보인다. 여정에서 지나던 줄은 접지 않는다.
- `CodeHint` 의 `title` 은 그 원값이 무엇인지 말한다. 기본은 "원인 코드 - 문의할 때 알려 주세요", 파일 권한은 "git 파일 mode" 처럼 종류를 적는다.
- 읽는 중은 노란 '확인 못 함'이 아니라 중립 띠 `StatusStrip tone="muted" label="읽는 중"` 이다. '확인 못 함'은 읽기에 실패했을 때만 쓴다.
- 화면 확인은 1280·768·360 에 더해 1920(꽉 채운 창)에서도 한다. 본문은 1280px 상한 + 가운데 정렬이다. 상세 화면의 본문과 280px 곁칸은 넓은 화면에서 나란히 떠서(float) 짧은 본문 아래에 빈 자리를 남기지 않는다. DOM 차례와 보이는 차례는 같다.
- 역할 이름은 바꾸지 않는다. 문장에서는 '전체 owner'·'프로젝트 owner'·'approver'·'viewer' 를 쓴다(서버 문장·설정 화면 역할표 `PERSON_ROLE`·`MEMBER_ROLE` 과 같은 말). 카드의 '답할 수 있는 사람'만 한국어 뜻 + 괄호 원래 이름이다(ORB-296 S16). 역할 이름을 한국어로 바꾸는 일은 제품 개념 이름 변경이라 사용자 승인이 필요하다.
- 첫 말 예시 문장(`FIRST_SAY_EXAMPLES`)은 누르면 칸에 채워질 뿐 보내지 않는다. 사람이 보내기 전에는 모델을 돌리지 않는다.
- 사이드바·로그인의 로고(orbit 고리)는 브랜드 색을 그대로 쓴다. '색이 많은 그림은 오브뿐' 규칙의 예외다.
- 예산이 모름(가격 모름·사용량 모름·정산 전)으로 막힌 줄은 '… - 막힘'(bad)으로 보인다. 펼친 안내는 서버가 주는 길만 말하고, 막힘을 끄라고 새로 권하지 않는다.
- 칸 오류처럼 이름으로 찾는 값은 객체의 계산된 속성 이름(`x[id + "name"]`) 대신 `Map` 에 담는다(`ui-bundle` 금지 규칙). 카드 상태 비교(`.state ===`)는 `lib/decision.ts` 에서만 한다.
### 마지막 리뷰에서 굳힌 것 (ORB-362~370)
- 오브 기분 '사람을 기다려요'는 `lib/pickup.ts` 의 `waitsOn` 한 곳에서 정한다: 그 카드를 낸 에이전트(`by`), 그 후보를 만든 에이전트(서버가 후보 줄에 싣는 `agentId`), 담당(lead)이면 사람·Orbit·에이전트가 낸 것이 아닌 그 프로젝트의 결정(낸 이가 없거나 하트비트·터미널이 낸 것 - 홈 피드가 담당을 묻는 이로 그리는 줄과 같다). 같은 프로젝트라는 이유만으로 모든 에이전트가 기다리지 않고, 사람·Orbit 이 낸 카드는 어느 에이전트도 기다리지 않는다. 화면의 실행 목록(최근 N건)으로 주인을 찾지 않는다 - 다른 실행이 쌓이면 같은 자료인데 기분이 뒤집힌다. 에이전트 상세의 상태 띠도 같은 함수를 같은 인자로 부른다.
- 곁가지 읽기(결정 목록 등)가 아직 오는 중이면 상태 띠는 `읽는 중`(muted)이다. 그 읽기에 실패했을 때만 `확인 못 함`(warn)이다. 어느 쪽이든 평온한 말(쉬는 중·없어요)은 하지 않는다.
- 결정 목록(`/api/attention`)은 화면마다 따로 다시 읽지 않고 디렉터리(`useDir().attention`)의 것을 쓴다 - 한 번 읽는 데 몇 초가 걸려, 상세 화면이 열 때마다 다시 읽으면 그동안 띠가 `읽는 중`이었다. 디렉터리는 받은 것 없이 실패하면 `attentionError`, 보던 목록은 있는데 가장 최근 읽기가 실패하면 `attentionStale` 로 알린다(상태 띠는 둘 다 `확인 못 함`).
- 막힘·실패의 이유와 풀러 가는 길은 접지 않는다. 접는 것은 볼 일이 적은 설명(건너뜀 이유, 규칙 풀이)뿐이다. 풍선말(`title`)로만 있는 사실을 두지 않는다(키보드·터치로는 볼 수 없다).
- 보이는 칸 이름(`Field label`)이 있으면 다른 글의 `aria-label` 을 또 주지 않는다. 줄마다 가르거나 단위를 붙이려고 주는 `aria-label` 은 보이는 이름을 그대로 품는다(전체 소스를 `test/web/bm-w6-gate.test.ts` 가 훑는다). 줄 안의 칸처럼 이름을 눈에서 숨길 때는 `className="[&>label]:sr-only"` 로 숨기고 이름은 남긴다.
- 고르는 칸의 선택지가 서로 다른 일을 뜻하면 선택지 글에 쓰임을 한마디 붙인다(`lib/setup` 의 `ROLE_USE` - '담당 - 프로젝트마다 하나인 대표'. 이름은 `labels` 의 `ROLE` 한 곳에서 가져온다). 고른 뒤에만 나오는 설명으로는 고를 수 없다. 좁은 화면의 고르기 상자에 들어가게 짧게 쓴다.
- 목록 줄(`ListRow`)의 덧붙임이 칩 여러 개(에이전트·모델·id…)면 `twoLine` 으로 둔다(위: 제목, 아래: 덧붙임). 한 줄 줄은 제목이 먼저라 긴 제목이 덧붙임을 줄인다(덧붙임에 바닥 폭을 주면 홈 피드처럼 좁은 칸에서 제목이 더 잘린다) - 덧붙임이 꼭 보여야 하면 `twoLine`. 앞 기호는 글과 한 묶음이라 좁은 화면에서도 혼자 한 줄에 남지 않는다.
- 상자(구역·펼친 칸) 안에 넣는 목록은 `ListGroup bare`(테두리·바탕 없이 줄 사이 선만) - 상자 안에 상자를 만들지 않는다.
- 화면 머리(`PageHeader`)는 아래 여백을 갖지 않는다 - 머리와 본문 사이는 화면 바깥 틀의 구역 간격(`space-y-7`) 하나다. 머리에 여백을 또 주면 둘이 겹쳐 48px 로 벌어진다.
- 체크 상자는 보이는 상자 18px · 누르는 자리 32px(가짜 요소 `after:-inset-[7px]`). 입력 칸 높이(32px)로 그리면 빈 입력 칸처럼 보인다.
- 작은 사람 아바타(28px 아래)는 첫 글자만 그린다(`PersonAvatar`) - 두 글자는 20px 원에 들어가지 않아 세로로 쪼개진다.
- 버튼은 알약 모양(`rounded-full`)을 쓰지 않는다 - 공용 `Button` 의 모서리(6px) 그대로(`test/web/bm-w6-gate.test.ts` 가 훑는다).
- 맨 `<select>` 는 `SELECT_CLASS`(`components/common.tsx`)를 쓴다 - 입력 칸과 같은 높이·테두리·바탕·초점 고리. 화면마다 모양을 따로 적지 않는다(`test/web/bm-w6-gate.test.ts` 가 훑는다).
- 상세 화면 틀: 머리 아래 첫 단은 본문 + 오른쪽 280px 곁칸(`grid lg:grid-cols-[minmax(0,1fr)_280px]` + `aside`). 곁칸이 길면(이슈·승인 카드) 본문 전체가 그 옆에 서고, 곁칸이 속성 표 하나뿐이면(프로젝트·에이전트) 첫 묶음만 그 옆에 두고 줄이 긴 목록(최근 실행)과 설정은 그 아래 전폭으로 둔다. 읽기 전용 속성은 곁칸 '속성'에, 바꾸는 양식은 본문의 '설정'에 둔다. 1024px 아래에서는 곁칸이 첫 묶음 바로 아래로 온다.
- 조용한 상태 표지의 기호: 비어 있음(꺼짐·은퇴·아직 안 함·확인 전)은 `○`, 해당 없음(취소·기한 없음)은 `-` 다. 문장처럼 긴 표지에는 `-` 를 쓰지 않는다(목록 점처럼 보인다). 한 표 안에서 두 상태가 같은 기호를 쓰지 않고(이슈 표: 백로그 `○` · 취소 `-`), SLA 표는 서버 보고서(`src/sism/report.ts`)와 글자까지 같다.
- 원인 코드 표지는 막힘·실패·모름에만 붙인다. 성공했거나 도는 중인 것(배포 진행 등)에는 붙이지 않는다 - 문의할 원인이 없다.
- 늦게 뜨는 칸도 제목은 먼저 보인다(`DeployPanel` - '배포 대상을 읽는 중이에요…'). 읽는 동안 칸이 통째로 없으면 사람은 그 기능이 없는 줄 알고 다른 길을 찾는다.
- 사람이 방금 끝낸 일(merge)은 다시 읽기를 기다리지 않고 맨 위 띠에 바로 말한다(`pages/repo.tsx` 의 `settling`). 옛 버튼이 남으면 끝난 줄 모르고 또 누른다. 표시만 바꾸고 판정·효력은 서버가 다시 읽힌 값으로만 정한다.
- 공용 `Field` 의 '필수' 표지는 `data-required-mark` 를 단다. 빈 칸 안내(`lib/required-hint.ts`)가 칸 이름에서 이 표지를 뺀다.
- 줄이면서 사실을 빼지 않는다. 머리 설명을 한 줄로 줄일 때 조건·예외는 접힌 설명(`<details>` + `Why`)으로 옮기고, 시험의 고정도 그 자리로 옮긴다.
- 끝난 AI 리뷰는 어디서나 리뷰 결과 표지(`reviewBadge`)로 그린다. 초록 '성공'으로 그리지 않는다('지적 없음'은 승인이 아니다).
- 다른 칸으로 옮겨 주기만 하는 버튼(좁은 화면의 뛰어가기)은 도착하는 곳의 이름으로 부른다. 실제 동작 버튼과 같은 글을 쓰지 않는다.
- 색 띠(`Notice`) 안의 글 링크는 띠의 글색 + 밑줄이다(공용 틀이 건다). 띠 안 링크에 `text-primary` 를 따로 주지 않는다 - 다크 경고 띠 위에서 대비가 모자란다.
기계 검사는 `test/web/bm-frame-*.test.ts`에 있다. 전체 소스 규칙 검사는 다른 화면 레인의 잔여 항목도 실패로 남기며, 파일별 개수와 큰 빈 상태의 정적 후보를 보고한다. 실제 360px 배치와 여정 누름 수는 통합 빌드의 브라우저 재측정으로 확인한다.

## UAT43~47 화면 말·틀 규칙 (사용자 경험 회차에서 굳힌 것 - 시험 `test/web/orb31x-*`·`orb32x-*`)
- **꺼진 버튼의 이유**는 `Why`(common.tsx)로 그 버튼 **바로 아래 오른쪽 한 줄**(#316). 머리(`PageHeader`) 버튼 묶음은 폭 상한이 있어 권한 없는 계정의 긴 이유 줄이 제목을 누르지 못한다(#325) - 새 이유 줄도 이 틀 안에서만.
- **같은 말은 한 화면에 한 번**(#320·#329): 띠·빈 상태·토스트·이유 줄이 같은 문장을 되풀이하지 않는다. 칸의 빈 상태는 그 칸의 상태를 말하고, 할 일이 있으면 버튼을 붙인다(`EmptyState` action).
- **코드 원값은 줄 끝 작은 표지 하나만**(`CodeHint`, #314) - 문장에는 쉬운 한국어만. 서버가 `<코드>: <이유>` 로 보낸 글은 `splitCode`(lib/plain.ts)·`hideCodes`(lib/run-text.ts)로 떼어 그린다. 표지가 이미 말하면 문장 속 괄호 원어('(ESTOP)')도 쓰지 않는다(#327).
- **상태 표지는 기호+글자+색**(✓ 적용됨 · ◇ 보류 · ✕ 실패 · ◆ 결정 대기 · ↻ 만료 …). 같은 상태는 화면마다 같은 이름·기호(#326 홈 '적용 대기').
- **승인 카드 기록 '대상'** 은 `subjectParts`(lib/card-text.ts)로 종류별 이름 - 모르는 id 는 지어내지 않고 고정폭 칩으로, 원문은 풍선(title). 고정폭 글꼴은 id·해시·숫자·명령에만(#316).
- **지난 멈춤은 지난 일로**(#324): 풀린 모두 멈춤·예산 멈춤을 지금 일처럼 말하지 않는다(`heldReasonView` lib/skill-draft.ts). 「하트비트에서 모두 멈춤 풀기」 링크는 지금 멈춰 있고 보는 사람이 전체 owner 일 때만.
- **확인창·결과 줄**: 접수 확인창은 '적용해야 효력이 생긴다'를 한 번만, 거절·보류에는 효력 문장을 붙이지 않는다(`receiptConfirmText`). 적용된 결과 줄은 표지가 말한 답 이름을 되풀이하지 않는다.
- **저장된 옛 글은 다시 쓰지 않는다**(#315·#323): 옛 빌드가 저장한 카드 본문·실행 요약은 그대로 둔다 - 새로 쓰는 글과 화면 틀만 고친다.
- 확인은 Aside 브라우저로 1280·768·360 × 라이트·다크, owner·approver·viewer 세 신원(`~/.claude/skills/uat`).

## 연결 마법사 (ORB-431)

- 새 서버와 실행 환경을 추가할 때는 해시 경로의 페이지 마법사를 써요. 단계는 `step` 쿼리에 두고 진행 중인 입력은 화면 메모리에 둬요. 기존 연결은 설정 창에서 고칠 수 있어요.
- 연결 시험 목록에서는 확인된 결과만 됨으로 보여요. 막힌 줄에는 이유와 고칠 길을 붙여요. 다음 단계가 꺼져 있으면 바로 아래에 이유를 보여요.
- 처음 붙는 서버는 시험 목록의 서버 확인 줄에서 한 번 확인해요. 대조할 값 붙여 넣기는 기본으로 접어 둬요. 사용자가 미리 붙여 넣은 값이 서버와 같으면 추가 확인 없이 이어 가요. 받은 값을 미리 알고 있던 값으로 보내지 않아요. 확인한 값과 다르면 로그인 전에 멈춰요.
- 확인한 서버를 실행 환경에서 다시 고르면 같은 서버 키를 써요. 프로젝트가 다르거나 아직 확인하지 않은 서버는 고를 수 없어요. 쓰지 않은 비밀 값은 화면 state에서 지우고 다음에 펼쳐도 이전 값을 다시 표시하지 않아요.

