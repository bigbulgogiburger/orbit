# ORB-218 · ORB-219 개발 가이드 — Codex 로도 '설명해서 만들기', 두뇌 없을 때 안내를 '양식으로 직접' 먼저

> 한 가지(`feat/ORB-218-219`)에서 두 이슈를 함께 한다. #219 가 되면 Codex 만 있어도 설명해서 만들기가 열리므로, #218 의 안내는 "되묻기 두뇌가 하나도 없을 때"(Claude Code·Codex 둘 다 없거나 로그인 안 됨)의 화면이 된다.
> 이 가이드는 #197 갈림길 G3(되묻기는 Claude Code 만, `docs/ORB-197-dev-guide.md`)을 뒤집는다. G3 은 결정 문서(`docs/planning/decisions.md`) 항목이 아니므로 결정 문서는 고치지 않는다.

## 요구

| id | 확인할 수 있는 문장 | 근거 |
|---|---|---|
| R1 | 되묻기 두뇌가 하나도 없을 때(Claude Code·Codex 둘 다 없거나 로그인 안 됨) 에이전트 만들기 창은 경고(warn) 톤이 아니라 안내(info) 톤이고, "도구를 끈 대화를 보장하지 못해요" 같은 오류처럼 보이는 문구가 없다 | #218 범위 1 · 결정 4 |
| R2 | 그 화면의 맨 위 주 버튼은 `양식으로 직접`(FORM_INSTEAD)이고, 설명해서 만들기는 Claude Code 나 Codex 를 연결하면 된다는 쉬운 한 줄이 붙는다 | #218 범위 2 · 결정 4 |
| R3 | 첫 세팅 카드 4번(`ui/src/components/first-setup.tsx` 의 `openCreate("agent")`)으로 연 경우도 같은 `AgentBuilder` 를 거쳐 R1·R2 와 같다 | #218 범위 3 |
| R4 | Codex 두뇌만 연결된 상태에서 에이전트 만들기를 열면 오류처럼 보이는 문구 없이 설명해서 만들기 양식이 열리고, 그 안의 `양식으로 직접` 버튼으로 바로 양식으로 갈 수 있다 | #218 인수조건 1 · #219 인수조건 1 |
| R5 | Claude Code 두뇌가 연결돼 있으면 지금처럼 설명해서 만들기가 열린다 | #218 인수조건 2 · #219 인수조건 4 |
| R6 | R4·R5 두 경우를 루트 `test/web` 화면 시험으로 고정한다 | #218 인수조건 3 |
| R7 | "이 PC 에서 찾기" 결과의 "찾았지만 로그인이 확인되지 않았어요 / 찾지 못했어요" 줄을 Claude Code 와 Codex 둘 다 보여 준다 | 결정 4 |
| R8 | 서버 되묻기 두뇌 종류(`clarifyKind`)에 `codex` 를 더한다 — 일감 대화(work)·에이전트 만들기(agent) 두 목적 모두 | #219 범위 1 · 결정 3 |
| R9 | Codex 되묻기 턴은 `-s read-only`, `-a never`, 빈 임시 폴더 cwd, 그리고 이 판 `codex features list` 에 있는 명령 실행 기능(`shell_tool`·`unified_exec`)을 `--disable` 로 끈 채 돈다 | #219 범위 1 · 결정 1 |
| R10 | 명령 실행 기능 끄기·`-a never` 는 되묻기만이 아니라 `options.noTools === true` 인 codex 실행 전부(진단·관측 틀 초안 등)에 붙는다. 이 판 목록에 없는 기능 이름은 넘기지 않는다 | 결정 2 |
| R11 | Codex 턴에 도구 흔적(`kind: "tool"` 이벤트)이 하나라도 있으면 맞는 JSON 이어도 그 턴은 버리고(run outcome `rejected`) 서버 대체 질문으로 간다 | #219 범위 1 · 결정 1 |
| R12 | 대화할 두뇌로 Codex 를 고르면 "이 대화에서 Codex 는 아무것도 바꾸지 못해요" 한 줄이 보인다 | #219 범위 3 · 결정 4 |
| R13 | 코드 읽기(repo-read, Read·Grep·Glob)는 지금처럼 Claude Code(개발 모드 fake)만 — Codex 는 늘 도구 0개 대화 | 결정 3 |
| R14 | 시험으로 Codex 턴의 인자(읽기 전용·`-a never`·명령 끄기)와 빈 임시 폴더를 고정한다 | #219 인수조건 2 |
| R15 | 시험으로 도구 흔적이 섞인 Codex 턴이 버려지는 것을 고정한다(위반 주입으로 시험이 실제로 잡는지 확인) | #219 인수조건 2 |
| R16 | 실제 Codex(맥 codex-cli 0.169.0, 로그인됨)로 한 번 돌려 JSON 초안이 오는지 확인하고, 결과 **줄만** 이 문서 끝 "맥 실측" 에 적는다(원문·계정 정보 금지) | #219 인수조건 3 · 작업 규칙 1 |
| R17 | Claude Code 경로(되묻기·코드 읽기)의 동작·인자는 그대로다 | #219 인수조건 4 |
| R18 | 옛 'codex=HOLD' 단언(`test/clarify/engine.test.ts` 107행 시험의 codex 부분, 202행 `clarifyKind(codex)===false`, `test/web/orb197-clarify-lib.test.ts` 의 `clarifyBrains → ["cc"]`)은 새 요구로 바꾸고, PR 본문에 "약화가 아니라 #197 G3 를 뒤집은 요구 변경"이라고 적는다 | 결정 5 |
| R19 | orbit·hermes·비개발모드 fake 등 다른 종류의 HOLD 단언은 그대로 둔다 | 결정 5 |
| R20 | 화면 소스를 고친 커밋에는 `npm --prefix ui run build` 로 다시 만든 `web/` 을 같이 넣는다 | 작업 규칙 2 · CLAUDE.md |

## 범위 밖

- #216(맥에서 Claude Code 로그인이 '안 됨'으로 나오는 결함) 자체의 수정 — 별도 가지·PR
- Claude Code 두뇌 경로(로그인 확인·되묻기·코드 읽기)의 동작 변경
- Codex 에 코드 읽기(repo-read) 허용
- `ui/src/lib/brains.ts` 의 `canBlockTools`·`TOOL_BLOCK_KINDS` 변경 — 오브 꾸미기(`org.tsx`)·관측 틀(`observe-template.tsx`)·`src/brains/orb-look.ts` 가 함께 쓰므로 이번엔 건드리지 않는다(오브 꾸미기에 codex 를 넣는 일은 이 이슈가 아님)
- orbit·hermes 등 다른 종류의 되묻기 허용
- `docs/planning/decisions.md`·`docs/ORB-197-dev-guide.md` 수정(옛 가이드는 기록으로 둔다)
- 두뇌 없음 화면에서 Codex "이걸로 연결" 버튼 새로 만들기 — 결정 4 는 찾기 결과 줄만 Codex 까지 넓힌다
- 지휘자 요청 ①(`test/observe/red-harness.test.ts` 멈춤 원인) — 이 가지의 계획 범위가 아니다

## 설계

### 서버 — `src/clarify/engine.ts` (기존 패턴 그대로, 종류만 넓힘)

- `clarifyKind`: `b.kind === "claude-code" || b.kind === "codex" || (b.kind === "fake" && developmentMode(app))` 로 넓힌다. 위 주석의 "codex·orbit 은 명령·읽기 도구를 끌 수 없다"는 "codex 는 읽기 전용·명령 끄기·빈 폴더로 바꿀 수 없게 돌리고, 도구 흔적이 오면 버린다 — orbit 은 아직 끌 길이 없다"로 고친다.
- `NO_TOOL_GUARANTEE` 상수 이름은 그대로 두고 글만 쉬운 말로 바꾼다: `"이 두뇌로는 설명해서 만들기를 할 수 없어요 — Claude Code 나 Codex 두뇌를 고르거나 양식으로 직접 만들어 주세요"`. `clarifyBrain` 의 HOLD 던지는 자리·순서는 그대로(orbit·hermes 는 계속 HOLD).
- `noToolProfile` 은 그대로(이미 `permission: "read-only"` + `noTools: true` + 빈 `toolsets`/`allowedTools`) — codex 어댑터가 이 `noTools` 를 읽어 인자로 번역한다(claude 어댑터가 `options.noTools` 를 읽는 것과 같은 방식).
- `readPlan` 의 코드 읽기 조건(`claude-code` / 개발 모드 `fake`)은 **고치지 않는다** → codex 는 늘 `none("이 두뇌는 Claude Code 가 아니에요")` 로 도구 0개 대화(R13). 이 이유 글은 일감 대화의 `repo.reason` 으로 이미 화면에 보인다.
- 빈 임시 폴더 cwd·도구 이벤트 세기·`toolUsed → rejected → 서버 대체 질문`(293~320행)은 이미 종류와 무관하게 동작하므로 고치지 않는다(R11 은 시험으로만 고정).

### 서버 — `src/brains/codex.ts` (선례 패턴을 넓힘)

- `codexArgs`: `const locked = diagnosis || p.options?.noTools === true;` 로 두고 `-a never` 와 `-s read-only` 를 `locked` 일 때 붙인다(지금은 `diagnosis` 일 때만 `-a never`). 옵션 없는 호출(`windows-sandbox.test.ts` 의 deepEqual)은 그대로라 결과가 바뀌지 않는다.
- 새 상수 `export const CODEX_EXEC_FEATURES = ["shell_tool", "unified_exec"] as const;` — 맥 0.169.0 `codex features list` 에서 stable true 로 확인된 명령 실행 기능. 구현 시 맥에서 목록을 다시 보고 명령·패치 실행 기능이 더 있으면 같은 배열에 넣고 이 문서 "맥 실측" 에 이름만 적는다. 이 배열 리터럴 모양은 DoD D6 위반 주입의 토큰이므로 한 줄로 둔다.
- `codexIsolation(cli, cwd, env, signal?, noTools = false)` — 끌 목록을 `[...CODEX_DENY_FEATURES, ...(noTools ? CODEX_EXEC_FEATURES : [])]` 로 만든 뒤 **지금처럼 `present` 에 있는 이름만** `--disable` 한다(R10, 없는 이름은 codex 가 거절). 끈 뒤 다시 읽어 확인하는 기존 흐름(`mid`·`after`)은 그대로 쓴다.
- `codexAdapter.run` 의 호출부 한 곳: `codexIsolation(cli, task.cwd, childEnv, task.signal, p.options?.noTools === true)`.
- `assertSafeArgs`(adapters 시험이 쓰는 허용 목록)에 `--disable shell_tool`·`--disable unified_exec`·`-a never` 가 허용되는지 확인하고, 아니면 허용 목록에 그 값만 더한다.
- 영향권(결정 2): `src/brains/operations.ts`(진단, 이미 `diagnosis` 라 `-a never` 있음 → 명령 끄기만 더해짐)·`src/observe/template-draft-runs.ts`(noTools·read-only → `-a never`·명령 끄기 더해짐). 둘 다 도구 흔적이면 버리는 길이라 더 엄격해질 뿐이므로 이 파일들은 고치지 않는다. `src/brains/orb-look.ts` 는 codex 를 쓰지 않으므로(23행 주석) 그대로.

### 화면 — `ui/src/lib/clarify.ts` (판정은 lib 에만, 기존 패턴)

- `clarifyBrains` 를 `canBlockTools` 대신 되묻기 전용 판정으로: `const CLARIFY_KINDS = ["claude-code", "codex", "fake"]` + `pickableBrains(raw).filter((b) => !isUnsupported(b) && CLARIFY_KINDS.includes(b.kind))`. 주석은 "서버 `clarifyKind` 와 같다"로. `canBlockTools` 는 그대로 둔다.
- `NO_TOOL_GUARANTEE`(화면 글)를 `"설명해서 만들기는 Claude Code 나 Codex 두뇌가 있어야 해요 — 지금은 양식으로 바로 만들 수 있어요."` 로 바꾼다(이름 유지, `orb197-builder-ui` 시험이 이름을 찾는다).
- 새 순수 함수 둘:
  - `clarifyBrainNote(b: Brain): string | null` — codex 면 `"이 대화에서 Codex 는 아무것도 바꾸지 못해요"`, 아니면 null(R12).
  - `detectLines(detected: DetectedBrain[] | null): string[]` — claude-code·codex 각각, 찾았는데 `detectView !== "ready"` 면 `"<DETECT_LABEL> 는 찾았지만 로그인이 확인되지 않았어요 — 터미널에서 <CLI_NAME> 로 로그인해 주세요."`, 못 찾았으면 `"이 PC 에서 <DETECT_LABEL> 를 찾지 못했어요."`, ready 면 줄 없음(R7). `ui/src/lib/setup.ts` 의 `detectView`·`DETECT_LABEL`·`CLI_NAME` 을 쓴다.
- 컴포넌트에 `"claude-code" ||`·`kind === "codex"` 글자를 넣지 않는다(`orb197-builder-ui` 48행 소스 검사) — 종류 판단은 전부 위 함수로.

### 화면 — `ui/src/components/agent-builder.tsx` (#218 핵심)

- `usable.length === 0` 분기(약 83~140행): 순서를 바꾼다.
  1. 맨 위: `<Button>` 주 버튼 `{FORM_INSTEAD}`(`onFormInstead`) — 지금 맨 아래에 있는 것을 올린다.
  2. `<Notice tone="info">{NO_TOOL_GUARANTEE}</Notice>` — `tone="warn"` 과 "— 설명해서 만들기에는 Claude Code 두뇌가 필요해요." 꼬리를 없앤다.
  3. owner 면 지금의 "이 PC 에서 찾기"·"이걸로 연결"(Claude Code, `connectBody("claude-code", taken, fresh)` 모양 그대로)·"API 키로 두뇌 만들기" 를 보조(outline/ghost) 로.
  4. `detected !== null` 이면 `detectLines(detected)` 줄들을 작은 글로(지금 claude 한 줄짜리 135행을 대체).
- 두뇌 고르기 칸(약 155행) "도구를 끄고 대화만 해요…" 줄 아래에 `clarifyBrainNote(picked 두뇌)` 가 있으면 한 줄 더.
- 첫 세팅 4번(`first-setup.tsx` 289행)·상단 메뉴·조직 화면 모두 `openCreate("agent")` → `create-dialogs.tsx` → `AgentBuilder` 라 따로 고칠 곳이 없다(R3). `canMakeAgent`(두뇌가 하나라도 있으면 4번 버튼 켜짐)는 그대로.
- 끝나면 `npm --prefix ui run build` 로 `web/` 을 다시 만들어 같은 커밋에 넣는다. 화면 도장은 무시된 잡파일까지 해시하므로 깨끗한 사본에서 빌드하고(`git status --ignored ui` 로 잡파일 없는지 확인), worktree 의 `node_modules` 가 본 저장소로 가는 심볼릭 링크인 점을 확인한 뒤 빌드한다.

### 시험 (새 파일 없이 기존 파일에 덧붙임 — 샤드 검사 회피)

- `test/brains/fake-brain-cli.mjs`: `FAKE_FEATURES` 에 `shell_tool` 만 더한다(`unified_exec` 는 일부러 뺀다 — "이 판에 없는 이름은 넘기지 않는다"를 거부 사례로 고정. 가짜 CLI 는 모르는 `--disable` 이름을 실제 codex 처럼 거절한다).
- `test/brains/adapters.test.ts` 에 `ORB-219-codex …` 시험:
  - `codexArgs({ …, options: { noTools: true } })` 에 `-a never`·`-s read-only` 가 있고, 옵션 없는 호출은 예전 그대로.
  - 가짜 CLI 로 `codexIsolation(..., true)` → `--disable shell_tool` 있음·`--disable unified_exec` 없음·결과가 hold 아님. `noTools=false` 면 `shell_tool` 을 끄지 않음.
  - `assertSafeArgs("codex", …)` 통과.
- `test/clarify/engine.test.ts`(+ 필요하면 `test/clarify/helpers.ts` 에 codex 종류 기록 어댑터 — 같은 파일 프로세스 안에서만 `registerAdapter`):
  - 107행 시험을 `ORB-219-engine codex 두뇌로 agent·work 대화가 열린다 — 프로필 read-only·noTools·빈 toolsets, 빈 임시 폴더 cwd, 코드 읽기 없음(repo.read false)` 로 바꾼다. 같은 시험 안의 "work 목적 builder HOLD" 단언과 두뇌 부름 0 검사는 **orbit 두뇌**로 옮겨 남긴다(`kind: "orbit"` → HOLD + 새 문구 `/설명해서 만들기를 할 수 없어요/`).
  - `ORB-219-engine 도구 흔적이 섞인 codex 턴은 버린다` — 기록 어댑터가 맞는 JSON 과 함께 `kind: "tool"` 이벤트를 내면 `result === "fallback-ask"`, run outcome `rejected`, 마지막 줄 `fallback: true`.
  - 202행: `clarifyKind(prod, {kind: "codex"}) === true` 로 바꾸고, 같은 자리에 `kind: "orbit"`·`kind: "hermes"` false 단언을 둔다(R19).
- `test/web/orb197-clarify-lib.test.ts` 에 `ORB-218-lib …`·`ORB-219-lib …`: `clarifyBrains` → `["cc", "cx"]`(orbit·unsupported hermes 는 계속 빠짐 — 기존 단언은 이 새 기대로 교체), `clarifyBrainNote` codex/claude, `detectLines` 의 claude·codex 로그인 안 됨/못 찾음/ready 줄.
- `test/web/orb197-builder-ui.test.ts` 에 `ORB-218-ui …`: 두뇌 없음 분기에서 `FORM_INSTEAD` 버튼이 `NO_TOOL_GUARANTEE` Notice 보다 앞에 있고 그 Notice 가 `tone="info"`, `tone="warn"` 과 "Claude Code 두뇌가 필요해요" 꼬리가 없음, `detectLines(` 사용, `clarifyBrainNote(` 사용, 소스에 "로그인이 확인되지 않았어요" 가 직접 박혀 있지 않음(lib 로 옮겨짐), `first-setup.tsx` 가 `openCreate("agent"` 를 부르고 `create-dialogs.tsx` 가 `AgentBuilder` 를 그린다(R3). 기존 48행 소스 검사는 그대로 둔다.

## 작업 항목

| 레인 | 소유 파일 | 구성 요소 |
|---|---|---|
| `be-codex-clarify` | `src/clarify/engine.ts`, `src/brains/codex.ts`, `test/clarify/engine.test.ts`, `test/clarify/helpers.ts`, `test/brains/adapters.test.ts`, `test/brains/fake-brain-cli.mjs` | ① `clarifyKind` 에 codex·주석·`NO_TOOL_GUARANTEE` 서버 글 ② `codexArgs` 의 `locked`(-a never·read-only) ③ `CODEX_EXEC_FEATURES` + `codexIsolation(noTools)` + 어댑터 호출부 ④ 필요 시 `assertSafeArgs` 허용 값 ⑤ 서버 시험(인자·격리·엔진 허용·도구 흔적 버림·orbit HOLD) ⑥ 맥 실제 codex 한 번(R16) |
| `fe-builder` | `ui/src/lib/clarify.ts`, `ui/src/components/agent-builder.tsx`, `web/**`, `test/web/orb197-clarify-lib.test.ts`, `test/web/orb197-builder-ui.test.ts` | ① `clarifyBrains` 되묻기 전용 판정 ② 화면 `NO_TOOL_GUARANTEE` 글 ③ `clarifyBrainNote`·`detectLines` ④ 두뇌 없음 분기 순서·톤·찾기 줄, 두뇌 칸 codex 한 줄 ⑤ 화면 시험 ⑥ `web/` 다시 빌드 |

레인 경계(부르는 쪽 → 받는 쪽):
- 화면 `clarifyBrains` 의 종류 목록(`claude-code`·`codex`·`fake`)은 서버 `clarifyKind` 와 **같아야** 한다 — 화면이 고를 수 있게 보인 두뇌를 서버가 HOLD 하면 안 된다. 서버 레인이 `clarifyKind` 를 바꾸고, 화면 레인은 같은 목록을 lib 에 둔다(주석으로 서로 가리킴).
- 서버 `NO_TOOL_GUARANTEE` 글은 API HOLD 오류로 화면에 그대로 뜰 수 있다(`clarifyBrain` 에 이름을 직접 줬을 때). 두 레인의 글은 같은 뜻의 쉬운 말이어야 한다(서버: "이 두뇌로는 설명해서 만들기를 할 수 없어요 — …", 화면: "설명해서 만들기는 Claude Code 나 Codex 두뇌가 있어야 해요 — …").
- 일감 대화(work)에서 codex 는 `repo.read === false`·`repo.reason` 이 서버에서 오고, 화면은 그 값을 이미 그대로 보여 준다 — 화면 레인은 work 쪽을 고치지 않는다.
- 두 레인은 파일이 겹치지 않으므로 같은 worktree 에서 나란히 해도 된다. 커밋은 한 가지에 레인별로, 화면 커밋에 `web/` 포함.

## DoD

| id | 확인할 것 | 프로브 명령 | 기대 | 사람 확인 |
|---|---|---|---|---|
| D1 | 타입 검사 통과 | `npm run -s typecheck && echo TYPECHECK_OK` | `TYPECHECK_OK` | 아니오 |
| D2 | codex noTools 인자(-a never·read-only)·명령 끄기(이 판에 있는 이름만 — 없는 `unified_exec` 는 안 넘김, 거부 사례)·허용 목록 | `npx tsx --test --test-name-pattern="^ORB-219-codex" test/brains/adapters.test.ts` | `fail 0`, 3건 이상 | 아니오 |
| D3 | 엔진: codex 로 agent·work 대화 열림, 프로필 read-only·noTools·빈 폴더, 코드 읽기 없음, 도구 흔적 턴 버림, orbit 은 HOLD | `npx tsx --test --test-name-pattern="^ORB-219-engine" test/clarify/engine.test.ts` | `fail 0`, 3건 이상 | 아니오 |
| D4 | 화면 lib·소스: 되묻기 두뇌에 codex, codex 한 줄, 찾기 줄 둘 다, 두뇌 없음 화면이 양식 먼저·info 톤, 첫 세팅 4번 같은 길 | `npx tsx --test --test-name-pattern="^ORB-21[89]-(lib\|ui)" test/web/orb197-clarify-lib.test.ts test/web/orb197-builder-ui.test.ts` | `fail 0`, 4건 이상 | 아니오 |
| D5 | 위반 주입: 엔진의 도구 이벤트 세기를 지우면 D3 의 도구 흔적 시험이 실패한다 | (사이드카 D5 한 줄 — 사본 → 주입 → 시험 → 복구) | `INJECTION_FIRED` | 아니오 |
| D6 | 위반 주입: `CODEX_EXEC_FEATURES` 를 비우면 D2 가 실패한다 | (사이드카 D6 한 줄) | `INJECTION_FIRED` | 아니오 |
| D7 | Claude Code 되묻기·일감 대화·첫 세팅 경로 퇴행 없음 | `npx tsx --test test/clarify/engine.test.ts test/clarify/orb198-work.test.ts test/clarify/safety.test.ts test/clarify/orb206-hold.test.ts test/web/orb197-builder-flow.test.ts test/web/orb196-first-run.test.ts test/web/orb196-setup-ui.test.ts` | `fail 0`, 50건 이상 | 아니오 |
| D8 | codex 어댑터·격리·Windows 샌드박스 인자 퇴행 없음 | `npx tsx --test test/brains/adapters.test.ts test/brains/windows-sandbox.test.ts test/brains/winjob.test.ts test/brains/codex-sandbox.test.ts` | `fail 0`, 70건 이상 | 아니오 |
| D9 | noTools codex 영향권(관측 틀 초안·진단) 퇴행 없음 | `npx tsx --test test/observe/template-draft.test.ts test/brains/orb195-final-text.test.ts` | `fail 0`, 15건 이상 | 아니오 |
| D10 | 다시 빌드한 `web/` 이 화면 소스와 맞다 | `npx tsx --test test/web/ui-bundle.test.ts` | `fail 0`, 25건 이상 | 아니오 |
| D11 | 새 시험 파일 없이 샤드 배정 그대로 | `npm run -s test:shards-check` | `TEST_SHARDS_OK` | 아니오 |
| D12 | 실제 Codex(맥 0.169.0)로 되묻기 한 턴 → JSON 질문/초안이 오고 도구 흔적 0 — 결과 줄만 아래 "맥 실측" 에 | 사람이 맥에서 `orbit up` → Codex 두뇌만 둔 상태로 에이전트 만들기 | 초안 JSON 수신, run outcome 이 rejected 아님 | 예 |

전량 게이트(`npm test`)는 gate 단계에서 GATE-LOCK(`mkdir ~/development/orbit-wt/GATE-LOCK`)을 잡고 한 번에 하나로 돌린다(맥 약 9분).

## 리스크

| 되돌리기 비싼 결정 | 완화 |
|---|---|
| codex 를 되묻기에 허용(#197 G3 뒤집기) — 증명 대신 "바꿀 수 없게" | 읽기 전용 + `-a never` + 명령 기능 끄기 + 빈 임시 폴더 + 도구 흔적이면 턴 버림의 다섯 겹. 코드 읽기는 여전히 Claude Code 만(R13). 위반 주입 D5·D6 로 시험이 실제로 잡는지 확인. 되돌릴 땐 `clarifyKind`·`CLARIFY_KINDS` 두 줄만 빼면 된다 |
| noTools codex 전부에 명령 끄기(결정 2) — 진단·관측 틀 초안 인자가 바뀜 | 이 판 `features list` 에 있는 이름만 넘기고(D2 거부 사례), 끈 뒤 다시 목록을 읽는 기존 확인을 그대로 탄다. 맥 실측(D12)에서 `shell_tool`·`unified_exec` 를 끈 read-only codex 가 실행을 거절하지 않는지 먼저 확인하고, 거절하면 구현을 멈추고 지휘자에게 보고(조용히 끄기 목록을 줄이지 않는다) |
| 옛 'codex=HOLD' 단언 교체 | 약화가 아니라 요구 변경임을 PR 본문에 적는다. orbit·hermes·비개발모드 fake HOLD 단언은 남기고(R19), 지워진 단언 자리마다 새 기대(허용·인자·버림)가 들어갔는지 리뷰에서 대조 |
| `canBlockTools` 를 건드리지 않고 되묻기 전용 판정을 따로 둠 | 오브 꾸미기·관측 틀 화면이 codex 로 바뀌는 범위 확대를 막는다. 대신 화면과 서버의 종류 목록이 어긋날 수 있으니 레인 경계에 적고 D4·D3 가 양쪽을 고정 |
| `web/` 다시 빌드 — worktree 의 심볼릭 링크 `node_modules`·잡파일 해시 | 깨끗한 사본 상태에서 빌드하고 D10 으로 확인. 깨지면 환경 탓인지(본 저장소 main 에서 같은 빌드 재현) 먼저 가린다 |
| 실제 codex 판이 바뀌어 기능 이름이 사라짐 | 이름이 없으면 넘기지 않으므로 실행은 막히지 않는다. 대신 그 판에서는 그 기능이 꺼지지 않을 수 있으므로 도구 흔적 버림(R11)이 마지막 겹으로 남는다 |

## 맥 실측

결과 줄만 적는다(원문·계정 정보 없음). 데몬을 띄우지 않고 엔진(`startClarify`)을 시험 앱에서 실제 codex 두뇌로 직접 불렀다.

- 2026-11-14 맥 · codex-cli 0.169.0 · `codex features list` 의 명령 기능: `shell_tool`(stable, true) · `unified_exec`(stable, true)
- `codex --disable shell_tool --disable unified_exec features list` → `shell_tool` false · `unified_exec` **true 그대로**(`-c features.unified_exec=false` 도 같음) — 0.169 에서 unified_exec 는 끌 수 없다. 그래도 넘겨도 거절하지 않으므로 `CODEX_EXEC_FEATURES` 에 둔다. 남는 막이: 읽기 전용 샌드박스 · `-a never` · 빈 임시 폴더 · 도구 흔적이면 턴 버림
- 되묻기 1턴(구체적인 설명) → result `drafted` · run `completed`/`succeeded` · 대체 질문 아님(도구 흔적 0) · 약 10초
- 되묻기 1턴(막연한 설명 "에이전트가 하나 필요해") → result `asked`(보기 3개) · run `completed` · 대체 질문 아님(도구 흔적 0)
- 2026-11-15 rebase 뒤 Codex 리뷰가 찾은 것: codex 파서가 추론 요약(`reasoning` 항목)을 도구 이벤트로 세고 있어, 추론 요약을 내는 모델·설정에서는 도구를 안 쓴 정상 답도 "도구 흔적"으로 버려질 수 있었다(위 실측 두 번은 추론 요약이 안 와서 드러나지 않음). `reasoning` 은 행동이 아니므로 `other`("생각 중", 본문 없음)로 바꿨다. 명령·파일·MCP·웹 검색·할 일 목록·모르는 항목은 계속 도구로 센다(시험 `ORB-219-codex 파서`).
