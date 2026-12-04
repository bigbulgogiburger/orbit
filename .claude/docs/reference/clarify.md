# 되묻기 대화 (`src/clarify/`, ORB-197·198)

> 참조 시점: 되묻기 대화(에이전트 만들기 대화 · #198 일감 대화 · #349 기존 이슈 정리 대화)를 고치거나 목적을 더할 때. API 는 [web-api.md](web-api.md), 화면은 [ui.md](../../../ui/.claude/docs/reference/ui.md), 두뇌 실행은 [brains.md](brains.md).
> 갱신 트리거: 목적(`ClarifyPurpose`)·칸·초안 키가 바뀔 때, 되묻기 두뇌 종류(`clarifyKind`)·코드 읽기 조건이 바뀔 때, 표 `clarify_sessions` 에 칸이 늘 때, 턴 진행 단계·상한(20 질문·40 턴)·가리기 규칙이 바뀔 때

## 개요
사람이 설명을 적으면 두뇌가 필요한 것만 되물어(최대 20번) 칸을 채우고, 초안을 낸다. **초안은 자료일 뿐**이다 - 이 모듈에는 에이전트를 만드는 길이 없고(`createAgent` import 금지, 시험이 소스를 읽어 확인), 저장은 화면이 사람이 누른 기존 `POST /api/agents` 로 한다. 장치는 하나, 목적(`purposes.ts` 의 `ClarifyPurpose`)마다 칸 목록·초안 모양·도구 범위만 다르다.

- ORB-343: 에이전트 목적의 지시문에 실제 모니터링 경계를 준다. 로그 에러는 고정 로그 읽기·에러 패턴, 수치 감시는 **SSH 모니터링 소스의 임계값 설정**(기본 켜짐·CPU/메모리/디스크 90%·5분)이다. 에이전트 지침만으로 수치 감시가 켜진다고 약속하지 않고, 소스 설정과 생성된 이슈에 대응할 담당 역할을 안내한다. CloudWatch 수치·서버 장치 설치를 약속하지 않는다. 로그 에러 담당 요청은 기존 초안 경로를 쓴다.
- 모델 또는 서버 대체 초안의 `does`·`report`가 직접 수치 임계값 감시를 약속하면 `agentScope`가 이슈 대응 역할로 바꾸고 notes에 설정 안내(`METRIC_GUIDANCE`)를 남긴다. 원래 대화는 보존한다. 자연어의 모든 동의어를 완전 검증하는 장치는 아니며 주된 경계는 모델 지시문이다.

| 파일 | 하는 일 |
|------|--------|
| `format.ts` | 사람 글(`humanText(input, app, max)` - 모양·크기 확인 뒤 Orbit 로그인 값(`maskOrbitAuth`)과 환경 비밀을 가림), 두뇌 글(`brainText` - 비밀·`***` 가 섞이면 거절), JSON 한 덩어리·모르는 키 금지(`object`)·질문(`parseQuestion` 보기 2~4·권장 번호)·`dataBlock`(자료 울타리) |
| `purposes.ts` | 목적 설정. `agent`: 칸 name(필수, 에이전트 이름 규칙)·does·doesNot·report(필수)·role·title, 지침 묶기(`## 할 일/하지 말 일/보고 방식`, 8000자), 초안 키는 name·title·role·does·doesNot·report·look 만, 대체 초안. `work`(ORB-198): 칸 goal·done(필수)·scope·constraints·priority, `mayAnswer:true`, `tools:"repo-read"`, 초안 `{title, body, kind, priority, openQuestions}`(본문은 칸 머리 + 메모 + "확인 필요" 절) |
| `store.ts` | 표 `clarify_sessions`(대화 하나 = 행 하나: asked 0~20 CHECK·charged_run·busy/busy_pid·`turn_progress`·data JSON - data 에 두뇌 턴 수 `turns`·코드 읽기 `repo`·다른 두뇌 안내 `brainNote`·정리 전 원문 `refinement`), 일감 대화는 에이전트마다 열린(open·drafted) 일반 대화 하나 · 이슈마다 열린 정리 대화 하나(`createSession` 이 같은 tx 에서 확인), `linkWork`(commit·apply 점유 주인 + drafted 일 때만 saved·work_item_id), 점유·풀기(죽은 pid 면 읽을 때 푼다), `recordTurnStage`(턴 진행 단계), `noteCharge`(원장을 SQL 로 읽어 charged_run 적기) |
| `engine.ts` | 턴(시작·이어 쓰기·[지금 초안 만들기])·닫기(점유 중이면 `close_requested` 에 요청만 남기고, 점유가 풀리는 길(`release`·죽은 pid 되찾기)에서 닫힌다 - `clarify.close` 감사 1줄, #538)·저장 연결(`markSaved`, 에이전트 대화만)·되묻기 두뇌 고르기(`clarifyKind`·`clarifyBrain`), 일감 대화 시작(`startWorkClarify`·`workBrain`)·코드 읽기 조건(`readPlan`)·읽기 도구 판정(`readTool`), 응답 사본 가리기(`viewOf` → `maskStoredText`) |
| `src/runner/tree-copy.ts` | (러너 쪽) 확정 commit 의 tree 를 임시 폴더에 푸는 읽기 전용 사본 - `ls-tree` + `cat-file --batch`(같은 `invocation` 규칙), 원본 `.git` 에 쓰지 않는다 |

### 어느 길로 저장하나 (선택 기준)
| 대화 | 끝내는 길 | 권한 | 결과 |
|------|----------|------|------|
| `agent`(에이전트 만들기) | 화면이 `POST /api/agents` 로 만든 뒤 `PUT /api/clarify/:id/saved` | `canManageProject`(프로젝트 없으면 전체 owner) | 저장 연결만 |
| `work` 일반(에이전트와 채팅) | `POST /api/clarify/:id/commit` | `canApprove` | 새 이슈 + 위임 시작 |
| `work` 정리(기존 이슈, `refinement`) | `POST /api/clarify/:id/apply` | `canApprove` | 그 이슈의 제목·본문·우선순위만 고침, 위임은 안 함 |

## 턴 하나
1. 점유(`busy`) - 같은 대화의 턴이 겹치면 CONFLICT. 대화가 `open` 이 아니면 CONFLICT. 점유와 함께 `turn_progress = {receivedAt, stage:"accepted"}` 를 적는다(ORB-375).
2. tx 안에서: `charged_run` 읽기 → `admit({kind:"review", trigger:"human", skillDraft:true, clarify:{id, chargedRun}})` → `startRun(kind:"manual", refs.clarify:{id, purpose, turn})` → 감사 `clarify.turn|draft`. 막히면 run `held`, 질문 수 그대로, 대체 질문 없음. 막힌 대화 줄에는 거절 코드 `code`(대문자·밑줄만, `HOLD_CODE`)와 코드별 글(`heldText` - BUDGET_UNSET·ESTOP·BUDGET_HARD·BUDGET_UNSETTLED, 그 밖은 일반 글)을 싣는다(ORB-206). 옛 줄(code 없음)은 그대로 읽히고, 모양이 틀린 code 는 읽을 때 버린다.
3. 빈 임시 폴더 + 프로필 덮기(`read-only`, `noTools:true`, `allowBash:false`, `toolsets:[]`, `allowedTools:[]`) → 두뇌 직전 입장 → `runBrain` → 끝난 뒤 입장(막히면 답을 버리고 held).
4. 도구 이벤트가 하나라도 있었거나·`mustHold`·빈 답·형식 오류(모르는 키·모드와 다른 답·비밀)면 run `rejected` → **서버 대체**: 질문 단계면 첫 빈 필수 칸의 미리 적은 질문(asked+1, 줄에 `fallback`·`slot`), 아니면 칸 값으로 대체 초안. 대체 질문에 사람이 답하면 칸 검사를 통과할 때만 서버가 그 칸에 넣는다.
5. 5·10·15번째 질문 뒤 서버가 칸 값으로 만든 요약 줄. 끝: 빈 필수 칸 0 이거나 [지금 초안 만들기] 거나 asked=20 이면 지시문 단계가 `mode=draft`.
6. finally: 임시 폴더 지우기, `noteCharge`, 점유 풀기. 어떤 두뇌 출력으로도 던지지 않는다(500 없음).

### 턴 진행 단계 (ORB-375, `store.ts:177` `recordTurnStage`)
`accepted`(점유) → `prepare`(입장·run 준비에 들어갈 때) → `model`(두뇌 자식이 떴거나 `init` 이벤트, 한 번만) → `validate`(답 형식 검사). 턴 상한 대체 초안은 `fallback-draft`. 점유 주인 토큰이 맞을 때만 적고, 적을 때마다 `bus.emit("clarify", {id, projectId})` 로 화면이 다시 읽는다(`ui/src/lib/clarify.ts` `turnStage`). 죽은 pid 의 점유는 읽을 때 풀리고 진행 표시도 끝난다. 진행 단계는 표시용이다 - 질문 수·예산·결과에 쓰지 않는다.

## 예산(G1) - run 은 턴마다, "실행 횟수"만 대화 하나를 1번
- 원장 `cost_events.counts_run`(덧붙인 마이그레이션, 기본 1, CHECK 0/1). `recordRunCost` 가 run 의 `refs.clarify.id` 로 같은 대화에서 이미 `counts_run=1`·`status != 'none'` 인 줄이 있으면 0 으로 적는다. 토큰·시간·금액은 턴마다 그대로.
- 입장 검사 `budgetAdmission` 은 `conversationContinues`(charged_run 의 run 이 정말 그 대화의 것이고 원장에 1번·none 아님으로 정산됐는가)일 때만 runs 의 "+1" 을 뺀다. 미설정·hard(사용 ≥ 한도)·가격·사용량 모름·미정산 검사는 그대로 - 한도 1/1 이 찬 뒤 이어지는 턴도 막힌다.
- 첫 턴이 두뇌를 못 부르고 끝나면(원장 status none) 다음 턴이 1번을 맡는다.

## 두뇌(G3)
되묻기 두뇌는 `claude-code`·`codex`(ORB-219 - 증명 대신 "바꿀 수 없게": 읽기 전용·`-a never`·명령 기능 끄기·빈 임시 폴더) 와 개발 모드 `fake` 만, 지원 종료(`unsupported`)는 제외. `orbit`(API 직접)을 고르거나 고를 두뇌가 하나도 없으면 HOLD `NO_TOOL_GUARANTEE` "이 모델로는 설명해서 만들기를 할 수 없어요 - Claude Code 나 Codex 모델을 고르거나 양식으로 직접 만들어 주세요". 에이전트가 일할 두뇌는 저장 때 따로 고른다. `agent` 목적은 `tools:"none"` 고정, `repo-read`(#198)는 아래 조건을 다 만족할 때만 켜진다(claude-code 만).
```ts
// src/clarify/engine.ts:40
export const clarifyKind = (app: App, b: BrainProfile): boolean => !b.unsupported && (b.kind === "claude-code" || b.kind === "codex" || (b.kind === "fake" && developmentMode(app)));
```

## 변경 시 주의사항
- NEVER 초안에 권한·autoPickup·autoStart·heartbeatSec·brain·reviewBrain·reportsTo 키를 더하지 않는다 - 모르는 키는 형식 오류 → 대체 초안. 화면은 초안으로 이름·직함·역할·지침만 채우고 스위치는 늘 꺼진 채로 시작한다.
- NEVER 이 모듈에서 `createAgent`·`createWork`·`beginDelegate`·`updateWork` 를 import 하지 않는다 - 만들기·맡기기·반영은 웹 API 층(`src/web/api/clarify.ts`)만
- NEVER 감사(`clarify.start|turn|draft|result|close|saved|apply`)에 사람·두뇌 원문을 넣지 않는다 - id·목적·턴 번호·결과·run id·사람만. run `error` 는 고정 문구.
- NEVER 대화 글·칸·초안·정리 원문을 가리지 않고 응답·지시문에 싣지 않는다 - 응답은 `viewOf` 가, 지시문은 `promptFor` 가 `maskStoredText`(Orbit 로그인 값)로 가린 **사본**을 쓰고 저장된 원본은 고치지 않는다(ORB-413·415). 지시문 전체는 다시 `outputMasker` 를 거친다.
- 글 검사는 `src/skills/draft-format.ts`·`src/observe/template-draft-format.ts` 와 같은 규칙의 **자기 복사본**이다(기능 모듈끼리 import 금지). 한쪽 규칙을 바꾸면 셋을 같이 본다.
- 표 `clarify_sessions` 는 마이그레이션 단계 덧붙이기만. #198 은 `work_item_id`·`agent_id` 칸, `mayAnswer`·`{answer}` 형식, 목적 중립 화면 `clarify-chat.tsx` 를 쓴다. ORB-375 는 `turn_progress` 칸.
- 사람에게 보이는 대화 글은 "모델"이라 부른다(ORB-340, 해요체는 #436 - 코드·문서 안의 이름은 두뇌 그대로).

## 일감 대화 (목적 `work`, ORB-198)
에이전트 상세 화면에서 그 에이전트와 채팅한다. 묻는 말엔 바로 답(`{"answer"}`), 시키는 일은 되물어(`{fill, ask}`) 일감 초안(`{fill, draft}`)을 낸다. **일감을 만들고 맡기는 길은 이 모듈에 없다** - 웹 API 층의 `POST /api/clarify/:id/commit`(`src/web/api/clarify.ts:124`)만 기존 `createWork`·`beginDelegate` 를 부른다.
- **시작**: `startWorkClarify({agentId})`(`engine.ts:457`) - 프로젝트는 에이전트의 것(본문 값 아님), 프로젝트 없는 에이전트는 BAD_INPUT. 옛 `startClarify` 로 `work` 를 열면 HOLD.
- **두뇌**(`workBrain`): 에이전트 두뇌가 `clarifyKind` 면 그것, 아니면 고를 수 있는 다른 되묻기 두뇌 하나 + `brainNote` "이 대화는 <라벨> 로 해요", 없으면 HOLD `NO_WORK_BRAIN`(화면은 "일감을 직접 만들어 맡기기"). 에이전트 이름·직함·역할·지침은 지시문에 `dataBlock` 자료로.
- **답 턴**: `{"answer"}` 는 혼자만(다른 키와 섞이면 형식 오류), 질문 단계에서만. `asked` 를 올리지 않는다. `agent` 목적에서는 계속 형식 오류.
- **40턴 상한**(`MAX_TURNS`): 두뇌를 부른 턴(답·형식 오류·무효 포함)을 `data.turns` 로 센다. 40 이면 말하기는 입장·run 전에 HOLD "새 대화를 시작하세요". [지금 초안 만들기]는 두뇌를 부르지 않고 서버 대체 초안(`limitDraft`, 감사 `code:"turn-limit"`, run·예산 변화 없음, R1 보충 A). 질문 20번 상한·5번마다 요약·형식 오류 대체는 #197 그대로.
- **코드 읽기(`repo-read`)** - 아래를 **전부** 만족할 때만 저장된 프로필 그대로(읽기 전용 → `--allowedTools=Read,Grep,Glob`) + cwd = 사본. 하나라도 아니면 `noToolProfile`(도구 0개)·빈 폴더로 계속하고 `data.repo = {read:false, reason}` 을 화면이 "코드를 읽지 않고 진행해요(이유)" 로 보인다.
  1. 두뇌가 claude-code(개발 모드 fake)
  2. `readOnlyStatus(app, 두뇌)` 가 `verdict === "proved"` **그리고** `current`(지금 지문) - 비동기 지문(`fingerprintOfAsync`). 쓰기 프로필이면 null → 0개
  3. 프로젝트 저장소가 정확히 하나
  4. 기본 브랜치(`watchBranches[0] ?? "main"`) 끝 commit 을 `copyTree` 로 풀었다 - 추적 파일만(작업 폴더의 `.env`·추적 안 된 파일 없음), `.git` 없음, 심볼릭 링크·하위 모듈·위험한 경로 건너뜀, 상한 3000개·30MB(`TREE_COPY_LIMITS`)를 **풀기 전에** 판정(넘으면 0개)
  - 저장된 프로필은 cwd 말고 바꾸지 않는다(바꾸면 증명한 지문과 달라진다). 지시문에 원본 저장소 경로를 넣지 않는다.
  - 도구 판정(R1): 표시용 이벤트 글(200자에서 잘림)이 아니라 **도구 입력 구조 원문**(`BrainTask.onToolUse` - claude 어댑터가 stream-json `tool_use` 입력을 자르지 않고 낸다, 판정 뒤 버림)으로 `readToolCall` 이 본다. 아는 도구·칸만: Read `file_path`(+offset·limit·pages) / Grep `pattern`·`path`·`glob`(+옵션 칸) / Glob `pattern`·`path`. 경로는 사본 기준으로 풀고 실제 경로까지 맞춰 사본 안일 때만, `~`·UNC 거절. glob 칸은 절대 경로·드라이브·`..` 조각이면 거절. 모르는 도구·칸·형, 구조 값 없는 도구 이벤트(표시 이벤트가 구조 호출보다 많음)는 턴 무효(감사 `clarify.result` 의 `code:"tool"` - 입력 원문은 남기지 않는다). 턴 뒤 사본 지문(`treeCopyDigest`)이 바뀌었으면 무효(`code:"copy-changed"`). 사본은 finally 에서 지운다.
- **맡기기 전**: `work_items`·위임 run 은 0행이다(대화는 초안 자료만 남긴다).

### 기존 이슈 정리 대화 (`refinement`, #348·#349)
SI/SM 에서 받은 요청(이미 있는 로컬 이슈)을 Grilling 으로 정리한다. 새 이슈를 만들지 않는다.
- 시작: 웹 API 가 이슈를 읽고 권한(`canApprove`)을 본 뒤 `startWorkClarify({…, existing})` 로 넘긴다. 같은 프로젝트의 에이전트만(아니면 FORBIDDEN), 출처 local·상태 todo/backlog/blocked 만(아니면 CONFLICT). 첫 말은 서버가 정한 "이 요청을 Grilling으로 정리해 주세요."
- `refinement = {version, title, body, kind, priority}` 를 시작 때 가려(`humanText`) data 에 둔다. 칸 `priority` 는 원래 값으로 채워 시작. 지시문에는 "원문에서 알 수 있는 것은 다시 묻지 않고 빈 칸만 하나씩" + 원문을 `dataBlock` 자료로.
- 목록 조건 `refinement=1`(정리)·`0`(일반)은 `json_extract(data,'$.refinement')` 로 가른다(`listSessions`).
- 끝내기는 `apply` 만(commit 은 409). 시작 때 판(version)과 지금 이슈 판이 다르면 409 - 그 사이 사람이 고친 것을 덮지 않는다. 한 tx 에서 `updateWork` + `linkWork` + 감사 `clarify.apply`.

## 맡기기 (`POST /api/clarify/:id/commit`, 웹 API 층)
`mustApprove`(일감 만들기·맡기기와 같은 권한) → 정리 대화면 409 → 본문 칸은 `title·body·kind·priority` 만(그 밖은 400) → 대화가 `drafted` 가 아니면 409 → 사람 글 비밀 가리기(`humanText`) → `claim(commit)` → `createWork`(담당 = 대화의 에이전트, 출처 local, 만든 이 = 누른 사람 `person:<id>`) → `linkWork`(saved + work_item_id, **맡기기 전에** 적어 두 번째 commit 이 409) → 점유 풀기 → `beginDelegate`(웹 맡기기와 같은 `beforeStart` 권한 재확인). 맡기기가 던지거나 보류되면 일감은 남고 `delegate.hold` 에 이유. 초안 값을 서버가 몰래 쓰지 않는다 - 본문은 사람이 화면에서 본 값.
