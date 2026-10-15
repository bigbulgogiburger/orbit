# Paperclip 어댑터 계약 역공학 보고서 (레인 pc-adapters)

작성일 2026-10-13. 대상은 Paperclip 의 "에이전트 어댑터 계약" 이다. Orbit 의 "두뇌 끼우는 칸"(claude-code·codex CLI, Hermes, Orbit 자체 최소 두뇌를 같은 규격으로 꽂는 칸)에 바로 가져다 쓸 수 있게 정리했다.

## 0. 읽는 법

### 0.1 범위와 안전
- 분석 대상: `ref/paperclip` (스크래치패드 안 사본). 아래 모든 경로는 이 저장소 루트 기준 상대 경로다. 예: `packages/adapter-utils/src/types.ts:503`.
- 읽기만 했다. 설치·빌드·실행을 하지 않았다. 내려받은 코드는 믿지 않는 자료로 다뤘다. <orbit> 도 읽기만 했다.
- REA(정적 분석 도구)는 `packages/adapter-utils` 와 `packages/adapters/hermes` 에 돌렸다. REA 는 "문법에 보이는 것"만 알려 주고 실행 중 사실은 증명하지 못한다. 특히 자식 프로세스 호출은 인자가 동적이라 대부분 "모름(unknown)"으로 남았다. 그래서 spawn 지점은 소스를 직접 읽어 확인했다.

### 0.2 증거 표기
- 관측(관): 코드나 문서 줄을 직접 읽었다. `경로:줄` 로 적는다.
- 추론(추): 관측에서 내가 이끌어 낸 결론. 반드시 "추론"이라고 표시한다.
- 모름(모): 읽지 않았거나 이 저장소에 코드가 없다.
- 줄 번호는 읽을 당시 값이다. 앞에 `~` 가 붙으면 대략의 위치다.
- REA 증거 id:
  - `ev_cd06d44c5403121a235ad03598668233ab596ff8466a742c38a0c94e9b9ee66c` — `packages/adapter-utils` 요약(141개 관련 파일, 138개 JS 파싱, 실패 0).
  - `ev_f8cefc05ecc4e76b94146d7c6269321295dc9834a90ffc49e89c6449c3d180da` — 위의 부모 증거.
  - `ev_96490aa4ad5070be9163327fcd98053d079d051c82b0469f8b5e43b956cbca05` — `packages/adapters/hermes` 뷰(42개 파일, 40개 JS 파싱).
  - `ev_c0c962cbe7d3114f74acfc8a59375b6e05d3c35ac1ce683d03c77cae8b5e2b19` — 위의 부모 증거.
  - REA 의미 계열은 전부 "partial". adapter-utils 는 child-process 4건 보존 + 123건 unknown, promise-ownership 105건. Hermes 는 child-process 5건 보존 + 1건 unknown, fetch 요청 14건.

### 0.3 Orbit 쪽 제약 (판정 기준)
런타임 의존성 0(Node 22 내장만, `node:sqlite` 는 허용) · 호스트 독립·폐쇄망 · 판정 기본값 HOLD(fail-closed) · git 객체 중심 증거 · 접수 ≠ 적용 · 검사/리뷰 자식 프로세스에 토큰류 환경변수를 넘기지 않음 · 에이전트 출력은 실행하지 않음 · 읽지 못한 답을 "지적 없음"으로 보지 않음.

### 0.4 한 문장 결론
Paperclip 의 어댑터 계약은 "문 하나(`execute`) + 건강검진(`testEnvironment`) + 이어쓰기 열쇠(`sessionCodec`)" 로 단순하게 시작했지만, 실제로는 수천 줄짜리 부가 장치(세션 지문, 자원 원장, 제공자 정지 경계, 원격 동기화)가 붙어 매우 커졌다. Orbit 은 문 하나와 건강검진, 오류 분류, 사용량 영수증, 환경변수 차단 목록 대신 허용 목록, "증거가 없으면 믿지 않는다" 원칙만 가져오면 된다. 나머지는 뒤 이슈에서 필요할 때 얹는다.

---

## 1. Orbit 이 이미 가진 것과의 비교 (출발선)

`<orbit>\src\runner\agents.ts`(137줄)를 읽었다(관).

- 프로파일 5칸 `{cli, argv, model, env, timeoutSec}` 와 내장 `codex`·`claude` 두 개.
- 명령줄 조각은 안전 문자 정규식(`SAFE_ARG`)만 통과한다. 따옴표·`% ^ & | < > ` $ ; ( ) !`·줄바꿈이 없다. 첫 마디 `REVIEW_ENTRY` 는 고정 문장이고 diff·이슈 글은 들어가지 않는다.
- `env` 는 "부모 환경에서 명시적으로 넘길 변수 이름"이고 기본은 하나도 안 넘긴다. 최대 8개.
- 설정 파일 `agents.json` 은 `schemaVersion: 0`, 모르는 키가 하나라도 있으면 통째로 거절한다.
- `timeoutSec` 10~3600, 에이전트 최대 16개, 이름 정규식 제한.

이 점을 Paperclip 과 비교하면 Orbit 이 이미 더 엄격한 곳이 많다.

| 항목 | Paperclip (관) | Orbit (관) |
|---|---|---|
| 자식 환경변수 | CLI 레인은 서버 `process.env` 전체를 물려줌(`packages/adapter-utils/src/server-utils.ts:4719`) | 기본 0개, 이름을 적은 것만 |
| 추가 인자 | `extraArgs` 는 자유 문자열 배열(`packages/adapters/hermes/src/index.ts:113`, 문서) | 안전 문자 정규식 통과 필수 |
| 권한 기본값 | 건너뛰기(`--dangerously-skip-permissions`, `--yolo`, approve-all) | 읽기 전용 플래그 |
| 설정 검증 | 느슨 | 모르는 키 거절, 버전 고정 |

그래서 Orbit 은 Paperclip 을 "따라 하기"보다 "Paperclip 에 없는 것(오류 분류, 사용량 영수증, 건강검진 게이트, 세션 신원 지문, 정지 증거)을 고른 부분만 얹기"가 맞다.

---

## 2. 기능별 분석

### F1. 어댑터 모듈 인터페이스 (`ServerAdapterModule`)

**무엇을 하나.** 두뇌 하나를 꽂는 구멍의 모양. 서버는 어댑터 종류가 무엇인지 몰라도 이 모양만 보고 실행·점검·이어쓰기를 한다.

**어떻게 (관).** `packages/adapter-utils/src/types.ts:503-597`(types.ts 는 806줄).
- 필수: `type: string`, `execute(ctx)`, `testEnvironment(ctx)`.
- 선택: `acp`(ACP 대상 서술자 `{agentId, skillsMode, prerequisites}`), `listSkills`/`syncSkills`, `sessionCodec`, `sessionManagement`, `supportsToolRefreshOnResume`, `supportsLocalAgentJwt`, `runtimeToolDelivery`(`native_mcp`|`environment`|`invocation_context`), `models`/`listModels`/`refreshModels`, `agentConfigurationDoc`, `onHireApproved`, `getQuotaWindows`, `detectModel`, `getConfigSchema`, `supportsInstructionsBundle`/`instructionsPathKey`/`requiresMaterializedRuntimeSkills`, `getRuntimeCommandSpec {command, detectCommand, installCommand}`, `loginCapability`.
- 어댑터는 npm 패키지로 `createServerAdapter()` 를 내보낸다(Hermes 예: `packages/adapters/hermes/src/index.ts:164-183`).
- 서버 레지스트리 `server/src/adapters/registry.ts` 는 변경 가능한 맵에 내장 어댑터 + 외부 플러그인 로더를 둔다. 개발 노트 `adapter-plugin.md` 는 `registerServerAdapter`/`unregisterServerAdapter` 와 "adapterType 입력 검증을 아무 문자열로 열기"를 적는다(문서뿐, 이 노트가 현재 상태인지는 모름).
- 일반 어댑터로 `process`(`server/src/adapters/process/execute.ts`)와 `http`(`.../http/execute.ts`, `fetch` 전에 `onDispatch()` 호출)가 있다.
- 문서: `docs/adapters/{overview,creating-an-adapter,external-adapters,process,http}.md`.

**추론.** 선택 칸이 너무 많다. 대부분은 Paperclip 의 UI·회사 모델·청구에 묶여 있어 Orbit 에는 필요 없다. `types.ts` 의 `CreateConfigValues` 에는 Cursor·OpenClaw 전용 폼 칸까지 섞여 있다(관, 요약 시점 확인) — 어댑터가 늘 때마다 공용 타입이 부푼 흔적이다.

**Orbit 대응.** 새로 만들 "두뇌 칸". 현재 `agents.ts` 의 프로파일(정적 설정)에 "동작 계약"을 얹는 모양이 된다.

**판정: adapt.** 필수 3개(`type`, `run`, `probe`) + 이어쓰기 열쇠(선택) + 능력 표시(선택)만 가져온다. 이유: 의존성 0·JSON Schema 전환 계획과 맞게 "평범한 객체 + 함수"로 작게.

**함정.**
- `execute()` 가 순수하지 않다. `process.env`, 파일, 전역 상태를 읽고 쓴다(추론, `server-utils.ts` 와 각 어댑터의 `execute.ts` 읽은 결과). 그래서 같은 입력으로 재현하기 어렵다. Orbit 은 입력·출력을 값으로만 오가게 해야 영수증이 재현된다.

---

### F2. 실행 컨텍스트와 실행 결과 (`AdapterExecutionContext` / `AdapterExecutionResult`)

**무엇을 하나.** 두뇌에게 주는 입력 한 묶음과, 두뇌가 돌려주는 출력 한 묶음의 모양.

**어떻게 (관).**
- 입력 `types.ts:237-294`:
  - 식별·제어: `runId`, `agent {id, companyId, name, adapterType, adapterConfig}`, `runtime {sessionId, sessionParams, sessionDisplayId, taskKey}`, `config`, `context`, `signal: AbortSignal`.
  - 콜백: `onLog(stream, chunk)`, `onMeta(AdapterInvocationMeta)`(명령·cwd·인자·**가려진 env**·프롬프트·측정값), `onEvent`, `onUsage(AdapterUsageCheckpoint)`, `onSpawn({pid, processGroupId, startedAt})`, `onDispatch`, `onProviderStopped`, `onCancellationReady`, `stopRemoteStartup`, `onExecutionPhase`.
  - 실행 장소·도구: `executionTarget`(local/ssh/sandbox), `runtimeMcp`, `runtimeTools`, `getFreshSessionHandoff`, `agentIdentity`, `authToken`.
- 출력 `types.ts:102-175`:
  - 프로세스 결과: `exitCode`, `signal`, `timedOut`, `errorMessage`, `errorCode`, `errorFamily`(`configuration`|`transient_upstream`|`provider_quota`|`model_refusal`|`refresh_token_*`), `retryNotBefore`(ISO), `errorMeta`.
  - 사용량·비용: `usage {inputTokens, outputTokens, cachedInputTokens, cacheWriteTokens}`, `usageByModel`, `usageBasis`(`per_run`|`session_cumulative`), `usageComplete`, `costUsd`/`costUsdExact`, `costStatus`(`reported`|`estimated`|`unpriced`), `pricingProvenance`, `billingType`, `provider`, `biller`, `model`.
  - 세션: `sessionId`, `sessionParams`, `sessionDisplayId`, `clearSession`.
  - 기타: `resultJson`, `summary`, `question`, `runtimeServices`, `nativeFinalization`.
  - `executionRecovery`: `{kind:"bootstrap", providerWorkStarted:false}` 또는 `{kind:"interrupted", providerStopped:true, sessionPreserved:true, actionOutcomes:"settled"}`. 이 칸 옆 주석이 "absent evidence never authorizes replay"(증거가 없으면 재실행을 허락하지 않는다)라고 못 박는다.

**추론.** 출력에서 가장 값진 것은 "결과 상태가 닫힌 집합"이라는 점이다. `errorFamily` 5종 + `costStatus` 3종 + `executionRecovery` 2종은 서버가 문자열 해석 없이 분기하게 해 준다. 반대로 `runtimeServices`·`nativeFinalization` 등은 Paperclip 의 서비스 모델 전용이다.

**Orbit 대응.** 영수증의 "두뇌 실행 부분". 입력은 `{runId, cwd, 고정 프롬프트 파일 경로, 환경 허용 목록, AbortSignal, 타임아웃}`, 출력은 아래 4절의 `BrainRunResult` 스케치.

**판정: adapt.**

**함정.**
- `usage.inputTokens` 의 뜻이 어댑터마다 다르다. Claude 는 `input + cache_creation`, 캐시 읽기는 따로(`packages/adapters/claude-local/src/server/parse.ts`). Codex 는 `input − cached`(`packages/adapters/codex-local/src/server/parse.ts`). 규격에 "합산 규칙"을 적지 않으면 예산 계산이 어긋난다. `usageBasis` 로 `per_run`/`session_cumulative` 를 구분하는 것도 이 때문이다(관, `types.ts`).

---

### F3. 환경 점검 `testEnvironment` + "hello 프로브" + 활성화 게이트

**무엇을 하나.** 두뇌를 쓰기 전에 "정말 켜지나"를 건강검진한다. CLI 가 있는지, 로그인했는지, 버전이 충분한지, 작은 질문에 실제로 대답하는지.

**어떻게 (관).**
- 결과 모양 `AdapterEnvironmentTestResult {adapterType, status: pass|warn|fail, checks[{code, level: info|warn|error, message, detail, hint}], testedAt}`.
- Claude `packages/adapters/claude-local/src/server/test.ts`: cwd 확인 → 명령 실행 가능 확인 → 인증 방식 판별(Bedrock / API 키 / OAuth 토큰 / 구독) → CLI 버전 하한 → **hello 프로브**(`claude --print - --output-format stream-json --verbose`, 표준입력 "Respond with hello.", 45초). 결과 코드: `claude_hello_probe_passed`, `…_unexpected_output`, `…_auth_required`, `…_usage_limited`, `…_transient_upstream`, `…_timed_out`, `…_failed`. 믿을 수 없는 프로브 출력은 되돌려 보여 주지 않고 **고정 문구만** 반환한다.
- 프로브 환경 `packages/adapters/claude-local/src/server/probe-env.ts` `buildLocalAdapterTestProbeEnv`: 기본 거부. 허용된 Anthropic/AWS 키만, 프록시 변수는 신뢰한 환경에서만, Windows 인터프리터 변수는 절대 안 넘기고, `claude` 실행 파일은 신뢰한 PATH 로만 찾는다.
- Hermes `packages/adapters/hermes/src/server/test.ts`: `hermes --version`, 버전, Python ≥ 3.10, 모델, API 키(여러 출처), 공급자 일관성. 관리형 라우팅 모드는 `hermes chat -Q -q "Respond with hello. Do not use tools." --max-turns 1` 로 45초 프로브.
- **활성화 게이트** `server/src/services/agent-harness-verification.ts:19-25` `assertHarnessTestPassed`: info 수준 점검 중 `hello_probe_(passed|succeeded)` 또는 `ai_connection_api_key_reverified` 가 있어야만 통과. 상태가 fail 이거나 "인증 없음" 점검이 있거나 "검증된 프로브 없음 + warn 상태나 hello_probe 점검 존재(불완전)"이면 `harness_test_failed` 를 던진다. 즉 fail-closed.
- `testEnvironment` 호출처: `server/src/routes/agents.ts:3296`, `server/src/services/agent-environment-test.ts:486`, `server/src/services/agent-harness-verification.ts:69`. **heartbeat 디스패치에서는 호출을 찾지 못했다**(관: 해당 검색에서 없음. 단, 정적 검색의 한계가 있어 "없다"는 단정은 아니고 "찾지 못했다"). 디스패치 직전의 막이는 별도다 — `ConfigurationIncompleteFailure`("configuration_incomplete"), Codex 자격 준비 확인 `evaluateCodexCredentialReadiness`(`server/src/services/heartbeat/run-preparation.ts` ~630).

**추론.** 문서의 "error 점검이 있으면 실행이 막힌다"는 문장과 달리, 막는 지점은 "에이전트 활성화 시점 + 일부 사전 확인"이다. 실행마다 프로브하는 것이 아니다. 이건 합리적이다(실행마다 프로브하면 비용·시간이 든다). 다만 Orbit 은 "프로브 통과 기록의 신선도"(어느 CLI 버전·어느 인증 상태에서 통과했나)까지 영수증에 남기는 편이 안전하다 — Paperclip 은 그 신선도를 묻지 않는다(추론).

**Orbit 대응.** 두뇌 등록 시 `orbit brain probe <name>` → 통과 기록(`checks[]`, CLI 버전, 시각, 프로브 입력 sha)을 저장. 기록이 없거나 오래됐거나 CLI 버전이 달라졌으면 그 두뇌를 쓰는 일감은 HOLD.

**판정: adopt.** 단 신선도 규칙을 추가.

**함정.**
- hello 프로브는 "대답한다"만 증명한다. 읽기 전용이 정말 지켜지는지, 저장소를 못 보는지는 증명하지 않는다. Orbit 은 ORB-13 의 "저장소를 안 준다"와 같은 방식으로 별도 불변식 시험이 필요하다.
- Hermes 프로브는 API 키를 `process.env`·`~/.hermes/.env`·`config.yaml` 등 여러 곳에서 찾는다(관). 폐쇄망·키 비전달 원칙에서는 "찾아본다" 자체가 경계 위반일 수 있다(추론).

---

### F4. 자식 프로세스 러너 `runChildProcess`

**무엇을 하나.** CLI 두뇌를 띄우고, 출력을 모으고, 시간 초과나 취소 때 확실히 끝낸다.

**어떻게 (관).** `packages/adapter-utils/src/server-utils.ts:4693-4975`(파일 4975줄).
- 시그니처 `(runId, command, args, opts{cwd, env, timeoutSec, graceSec, onLog, onSpawn, terminalResultCleanup, stdin, remoteExecution, localProcessSandbox})`.
- 생성: `spawn(..., {detached: process.platform !== "win32", shell: false, stdio: [stdin ? "pipe" : "ignore", "pipe", "pipe"]})`. 프롬프트는 `stdin` 으로 넣는다.
- 출력 압력 조절: 청크마다 `pause()` 하고 직렬화된 `logChain` 이 끝나면 `resume()`. 그래서 로그 순서가 보존되고 느린 소비자에게 밀리지 않는다. 캡처는 `appendWithCap` 이 `MAX_CAPTURE_BYTES`(4 MiB) 까지만 꼬리를 남긴다.
- 시간 초과: SIGTERM → `graceSec` 후 SIGKILL. `signalRunningProcess`(124-146줄)가 `process.kill(-pgid)` 로 프로세스 그룹 전체를 죽이고 실패하면 `child.kill` 로 후퇴.
- 실행 중인 것은 `runningProcesses` 맵에 runId 로 보관.
- 명령이 없으면(ENOENT) 명령·cwd·PATH 를 적은 오류를 낸다.
- 중첩 방지 환경변수 제거: 주석상 Claude 의 `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_SESSION`, `CLAUDE_CODE_PARENT_SESSION` 를 지워서 안에서 `claude` 가 다시 뜰 수 있게 한다.
- Windows: `.cmd/.bat` 은 `cmd.exe /d /s /c` + `quoteForCmd`(3691-3703줄)로 감싼다. `quoteForCmd` 는 `[\s"&<>|^()]` 만 따옴표 처리한다. `resolveCommandPath` 는 PATHEXT 를 쓴다.
- Windows 에서 `processGroupId` 는 null(118-121줄) — 그룹 종료가 없다.

**추론.**
- Windows 에서는 그룹 종료가 없으므로 손자 프로세스가 살아남을 수 있다. Orbit 의 개발 환경은 Windows 11 이므로 직접 문제다. 대안: 내장 `taskkill /PID <pid> /T /F` 를 쓰면 의존성 없이 트리 종료가 된다(제안, 미검증).
- `quoteForCmd` 는 `%` 를 처리하지 않는다. `cmd.exe` 에서 `%VAR%` 은 확장되므로, 인자에 외부 글이 섞이면 주입 통로가 될 수 있다(추론, 미재현). Orbit 의 `SAFE_ARG` 가 `%` 를 금지하는 것이 바로 이 구멍을 막는 올바른 설계다.

**Orbit 대응.** `src/runner/review.ts`(206줄)의 spawn 부분과 겹친다. 이미 `shell` 을 쓰는 이유는 Windows `.cmd` 설치 때문이라고 `agents.ts` 주석이 적는다(관).

**판정: adapt.** 가져올 것: 청크 단위 일시정지 + 직렬 로그, 4 MiB 꼬리 캡, SIGTERM→SIGKILL 단계, runId 맵. 바꿀 것: Windows 트리 종료, 쉘 없이 `.cmd` 를 다루는 방법 재검토(별도 이슈).

**함정.**
- 출력 캡이 "꼬리만" 남기므로, 앞쪽에 있는 `system/init` 이벤트(세션 id)를 놓칠 수 있다. Paperclip 은 파서가 스트림을 실시간으로 먹기 때문에 괜찮지만, 캡처본을 나중에 파싱하는 구조로 만들면 깨진다(추론).

---

### F5. 끝난 뒤 정리(`terminalResultCleanup`)와 무활동 감시

**무엇을 하나.** (a) 두뇌가 "최종 결과"를 이미 냈는데 백그라운드 일이 남아 프로세스가 안 끝나는 경우 강제로 끝낸다. (b) 아무 출력도 없이 멈춘 두뇌를 시간 초과 전에 잡는다.

**어떻게 (관).**
- (a) `server-utils.ts` `terminalResultCleanup`: `hasTerminalResult(stdout)` 가 참이 되면 타이머(기본 `graceMs` 5000)가 돌아 프로세스 그룹에 SIGTERM, 그다음 SIGKILL. 결과에 `terminalResultCleanup` 증거가 실린다.
- (b) Codex `packages/adapters/codex-local/src/server/output-inactivity-monitor.ts`, `process-activity-monitor.ts`: 기본 30분. stdout/stderr 바이트가 오면 리셋. Linux 에서는 `/proc` 을 15초마다 읽어 CPU 틱·IO 바이트·pid 집합 변화도 "활동"으로 친다. 발동하면 진단을 로그에 남기고 그룹에 SIGTERM, 5초 뒤 SIGKILL, `errorCode: "codex_output_inactivity_monitor"`, `sessionId: null`, `exitCode: null` 을 돌려준다. `outputInactivityTimeoutMs=null` 이면 끔, 0 이하 값은 기본으로 되돌린다.

**추론.** (a)는 "결과 이벤트가 진실, 프로세스 종료는 부수적"이라는 사고방식이다. 이것은 Orbit 의 원칙(종료 코드 0 만으로 통과로 치지 않는다)과 같은 방향이다. (b)의 `/proc` 보조 신호는 Linux 전용이라 Windows·macOS 에서는 바이트 활동만 쓴다 — Orbit 은 바이트 활동만으로 충분히 단순하다.

**Orbit 대응.** `timeoutSec`(총 시간)에 `inactivitySec`(무활동 시간)을 더하는 것. 에이전트 프로파일에 칸 하나 추가.

**판정: adapt.** 무활동 감시는 바이트 기준만. `sessionId: null` 로 이어쓰기 열쇠를 버리는 선택은 맞다(멈춘 세션을 다시 잇지 않는다).

**함정.**
- 무활동 시간 기본 30분은 사람 기준으로 길다. Orbit 리뷰 기본 timeout 이 900초(15분)이므로 무활동은 그보다 짧아야 한다(추론).

---

### F6. 자식 프로세스 환경변수 — 차단 목록 vs 허용 목록 (핵심 발견)

**무엇을 하나.** 두뇌에게 어떤 환경변수를 줄지 정한다. 잘못하면 서버의 다른 비밀(API 키)이 두뇌에게 새어 나간다.

**어떻게 (관).** Paperclip 에는 두 레인이 있고 정반대다.

**(A) CLI 레인 — 거의 전부 상속.**
- `server-utils.ts:4719-4722`: `{...sanitizeInheritedPaperclipEnv(process.env), ...opts.env}`.
- `sanitizeInheritedPaperclipEnv`(3513-3530)는 `PAPERCLIP_*`(단 `PAPERCLIP_RUNTIME_API_URL`, `PAPERCLIP_LISTEN_HOST`, `PAPERCLIP_LISTEN_PORT` 제외), 에이전트 신원 키, `PAPERCLIPAI_CMD` 만 지운다. 그 밖의 `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` 등은 그대로 물려준다.
- 설정 환경변수 쪽 필터 `isForbiddenConfigEnvKey`(171줄)는 `PAPERCLIP_API_KEY`, `PAPERCLIP_WAKE_PAYLOAD_JSON`, 신원 키를 막고, 런타임 `PAPERCLIP_*` 가 항상 설정을 이긴다.
- Codex 는 "새 codex 에이전트는 빈 `OPENAI_API_KEY` 덮어쓰기를 저장해 호스트의 `OPENAI_API_KEY` 가 상속으로 새지 않게 한다"고 문서에 적는다(`packages/adapters/codex-local/src/index.ts:230` 근처, 관). 즉 **키 하나씩 막는 땜질**이다.
- Hermes 로컬은 `{...process.env, ...userEnv, ...buildPaperclipEnv}`(`packages/adapters/hermes/src/server/execute.ts:499-505`)이고, 이후 `PAPERCLIP_API_KEY`·`PAPERCLIP_WAKE_PAYLOAD_JSON` 을 지우고 실행 토큰을 다시 넣는다.

**(B) ACP 레인 — 기본 거부(허용 목록).** `packages/adapter-utils/src/acpx-engine/execute.ts`
- `ACPX_INHERITED_HOST_ENV_KEYS`(564-594): PATH, HOME, LANG, TZ, TMP*, XDG_*, SSL_CERT_*, 프록시 변수 등의 허용 목록.
- `ACPX_INHERITED_PROVIDER_ENV_KEYS`(596-638): codex·claude·pi·gemini·kimi·grok 별 허용 목록.
- `projectAcpxInheritedHostEnvironment`(646-668)가 적용. 원격 샌드박스는 아무것도 상속하지 않는다.
- `finalizeLaunchEnvironment`(681-698)가 브랜드가 붙은 얼린 `LaunchEnvironment` 를 만든다.
- 런타임 옵션 `inheritProcessEnv: false`(4381줄 근처).
- `patches/acpx@0.12.0.patch`: 외부 `acpx` 의 `buildAgentEnvironment` 가 기본적으로 `{...process.env}` 를 쓰던 것을 `inheritProcessEnv=false` 옵션으로 고친 패치. 즉 **제3자 ACP 클라이언트는 기본이 새는 쪽**이다.

**(C) 로그 가리기.**
- `redactEnvForLogs`: `SENSITIVE_ENV_KEY = /(key|token|secret|password|passwd|authorization|cookie)/i` 이면 값을 `***REDACTED***`. `redactCommandText`(`command-redaction.ts`), 홈 경로 사용자명 가리기 `log-redaction.ts`, Hermes 게이트웨이 `createTextRedactor`.
- Codex `shell_environment_policy.include_only`(`codex-local/src/server/execute.ts:1235-1246`): 두뇌 자신의 셸 도구에 `key|secret|token` 이름의 변수는 `PAPERCLIP_API_KEY` 외에는 안 준다.

**추론.** 같은 제품 안에서 (B)가 맞는 설계이고 (A)가 레거시임을 Paperclip 스스로 인정한 셈이다(패치 주석과 Codex 문서의 땜질이 증거). Orbit 의 "env 기본 0개 + 이름 허용 목록"은 (B)와 같은 방향이며 더 엄격하다.

**Orbit 대응.** 이미 있음: `AgentProfile.env`. 보강할 것:
1. PATH·HOME·TMP·LANG·TZ 등 "비밀이 아닌 기본 키" 목록을 코드에 상수로 두고(Windows: `SystemRoot`, `PATHEXT`, `COMSPEC`, `USERPROFILE`, `APPDATA`… 필요 여부는 실측), 두뇌별 인증 키는 이름 허용 목록으로.
2. 최종 환경은 값이 아니라 **키 이름 목록의 해시**를 영수증에 남겨 "무엇을 줬는지"를 감사 가능하게(Paperclip 의 `secretManifestHash`·`adapterEnvHash` 발상, F9 참고).
3. 금지 목록(`PAPERCLIP_*` 같은) 방식은 쓰지 않는다.

**판정: adopt (B 방식), 더 강하게.**

**함정.**
- 허용 목록은 CLI 가 새 변수를 요구할 때(예: 새 인증 방식) 조용히 깨진다. 그래서 F3 프로브가 필수다 — 프로브가 "왜 실패했는지"를 `…_auth_required` 같은 코드로 알려 줘야 한다.
- 허용 목록 키 이름이 곧 비밀 이름일 수 있다(예: `OPENAI_API_KEY`). 영수증에는 이름만, 값은 절대 안 남긴다.

---

### F7. 스트림 JSONL 파서 — "최종 결과 이벤트"가 권위, 구조로 판정

**무엇을 하나.** CLI 두뇌가 쏟는 한 줄 한 줄의 JSON 이벤트를 읽어 세션 id·모델·사용량·최종 결과·오류를 뽑는다.

**어떻게 (관).**
- Claude `packages/adapters/claude-local/src/server/parse.ts` `createClaudeStreamParser`:
  - `system/init` → `session_id`, `model`.
  - `assistant` 의 사용량은 `message.id` 별로 최대값으로 중복 제거, 텍스트 블록 수집.
  - `result` 이벤트가 최종: `total_cost_usd`, `modelUsage`(모델별 권위 합계), `subtype`, `is_error`.
- Codex `packages/adapters/codex-local/src/server/parse.ts` `createCodexJsonlParser`:
  - `thread.started`(`thread_id` → 세션 id), `item.completed`(`agent_message`), `turn.completed`/`turn.failed`/`error`(`input_tokens`, `cached_input_tokens`, `output_tokens`).
  - `usageComplete` 는 안전 정수이고 cached ≤ input 일 때만 참.
  - `isCodexHarnessCrash`: 프로토콜 이벤트가 나온 뒤 종료 이벤트 없이 0이 아닌 코드로 끝나면 구조적 크래시. 문자열 매칭이 아니다.
- OpenCode `packages/adapters/opencode-local/src/server/parse.ts`: `text`, `step_finish`(토큰·비용), `tool_use`(상태 error), `error`, `sessionID`. 비용이 없으면 `costUsd` 는 null(가격 미상).
- 분류기: `detectClaudeLoginRequired`, `isClaudeProviderQuotaError`, `isClaudeTransientUpstreamError`, `isClaudeModelNotFoundError`, `isClaudeMaxTurnsResult`, `isClaudeRefusalResult`(종료 코드 0 인데 거절), `isClaudeUnknownSessionError`, `isClaudePoisonedPreviousMessageIdError`, `isCodexUnknownSessionError`, `classifyCodexAuthRefreshFailure`(`refresh_token_reused|expired|invalidated`), `isOpenCodeUnknownSessionError`.
- **반 주입(anti-injection) 규칙**: 토큰 실패 표식은 "실패한 실행의 파싱된 종료 결과"에만 맞추고, 원시 stdout 전체에는 맞추지 않는다(Claude 파서, 관).
- `extractClaudeRetryNotBefore`: "resets at 5pm (TZ)" 같은 글을 ISO `retryNotBefore` 로.

**추론.** "종료 코드 0 인데 거절"(`isClaudeRefusalResult`)이 있다는 건 Orbit 이 "종료 코드 0 만으로 통과로 치지 않는다"고 정한 것과 정확히 같은 현실 문제를 만난다는 뜻이다. 원시 stdout 에 대고 정규식을 돌리지 않고 파싱된 종료 이벤트에 대해서만 분류하는 것은, 모델이 출력에 "login required" 를 써서 판정을 흔드는 공격(출력 주입)을 막는 방법이다.

**Orbit 대응.** ORB-13 `review.ts` 가 이미 "읽지 못한 답을 '지적 없음'으로 보지 않는다"를 하고 있다. 이 파서 계층을 어댑터 쪽으로 옮겨 "두뇌별 파서 → 공통 `BrainRunResult`" 로 만들면 된다.

**판정: adopt.** 파서는 두뇌 구현의 일부로, 공통 결과는 닫힌 집합으로.

**함정.**
- 파서는 CLI 버전마다 이벤트 모양이 바뀌면 깨진다. Paperclip 도 Codex/Claude 최소 버전 지도를 둔다(`minimumCodexCliVersionForModel`, 관). Orbit 은 프로브(F3)가 CLI 버전을 기록하고, 파서가 모르는 이벤트 모양을 만나면 "모름"으로 올려 HOLD 하게 해야 한다.
- 모르는 이벤트를 조용히 무시하면 `usageComplete` 가 거짓이 된다. Paperclip 은 `usageComplete` 플래그로 이를 드러낸다(좋은 점).

---

### F8. 사용량·비용 영수증 (`usage-checkpoint`, `billing`)

**무엇을 하나.** 두뇌가 쓴 토큰·돈을 실행 중에 조금씩, 그리고 끝에 한 번 기록한다. 예산 한도의 입력이 된다.

**어떻게 (관).**
- `packages/adapter-utils/src/usage-checkpoint.ts` `createUsageCheckpointLog`: `onLog` 를 감싸 JSONL 을 점진 파싱한다. `project()` 가 **허용 목록에 있는 회계 필드만** 남긴다. 문자열은 id 처럼 생긴 필드만, 250자까지만 유지하고 내용 문자열은 `false` 로 바꾼다. 줄/청크 8 MiB 상한 + 문자열 압축기로 내용이 회계 버퍼에 못 들어온다. 스냅샷이 바뀔 때만 `AdapterUsageCheckpoint {attemptId, usage, costUsd, complete}` 를 낸다. `flush()` 는 회계 오류를 다시 던진다. 영수증 실패가 제공자 로그를 숨기지는 않는다.
- `packages/adapter-utils/src/billing.ts`: `apiKeyBillingType` 은 맞는 API 키가 있을 때만 "metered_api", 아니면 "unknown". `inferOpenAiCompatibleBiller` 는 api.openai.com 이 아닌 엔드포인트면 "unknown". `resolveClaudeBillingType`: Bedrock → metered_api, `ANTHROPIC_API_KEY` → api, 그 외 subscription. Codex: 키 있으면 api, 아니면 subscription.
- `costStatus` 는 `reported|estimated|unpriced`. 가격 모르면 `unpriced`.
- `getQuotaWindows()` → `ProviderQuotaResult {provider, ok, windows[{label, usedPercent, resetsAt, valueLabel}]}`. Claude `quota.ts`(604줄)와 Codex `quota.ts`(712줄)가 구현 — 깊이 읽지 않았다(모).

**추론.** 핵심 설계 두 개가 훌륭하다.
1. 회계 파이프에 "내용"이 들어오지 못하게 허용 목록 + 길이 제한 — 비밀·코드 조각이 비용 기록에 섞이는 것을 구조로 막는다.
2. "알 수 없음"을 값으로 표현한다(`unpriced`, `unknown` 청구, `usageComplete=false`). 예산 한도를 걸 때, 모르는 비용은 0 이 아니라 "모름"이어야 fail-closed 가 된다.

**Orbit 대응.** 하트비트·예산 이슈(새 방향 3)의 입력. 영수증 안에 `usage`, `cost {usd|null, status}`, `billingType`, `usageComplete` 를 넣는다.

**판정: adapt.** 예산 판정에서 `unpriced`/`usageComplete=false` 는 "한도 도달 여부 모름 → 새 일을 시작하지 않음(HOLD)" 로 처리하도록 규칙을 명시.

**함정.**
- 구독형 두뇌(Claude 구독 등)는 돈이 안 나가므로 `costUsd` 가 0 이거나 없다. 예산을 달러로만 잡으면 구독 두뇌는 무한히 돈다(추론). 토큰·실행 횟수·시간 한도를 같이 둔다.
- `cacheAdjustedCostUsd`, `pricingProvenance` 같은 세부는 Orbit 첫 판에는 과하다.

---

### F9. 세션 이어쓰기와 "신원 지문" (`sessionCodec`, fingerprint)

**무엇을 하나.** 두뇌가 이전 대화를 이어 쓰게 하되, 조건이 바뀌었으면 옛 세션을 버린다.

**어떻게 (관).**
- 코덱 `{deserialize, serialize, getDisplayId}`. Claude(`claude-local/src/index.ts:73-134`)는 `{sessionId, cwd, promptBundleKey, mcpServerIdentity, workspaceId, repoUrl, repoRef}` 를 저장하고 acpx 코덱으로 후퇴한다.
- Claude 이어쓰기 허용 조건 4개: 세션 id 가 UUID, `promptBundleKey` 일치, cwd 일치, 원격 실행 신원 일치(`claude-local/src/server/execute.ts`).
- 이어쓰기 시도가 "알 수 없는 세션", "독 있는 이전 메시지 id"(`previous_message_id` 가 `msg_` 로 시작하지 않음), "이미지 처리 오류" 로 실패하면: 로그를 남기고, 독 있는 jsonl(`~/.claude/projects/<encodedCwd>/<sid>.jsonl`)을 지우고, **새 세션으로 재시도**하며, 결과에 `clearSession` 을 싣는다.
- ACP 쪽 `packages/adapter-utils/src/acpx-engine/run-contracts.ts` `SessionFingerprintIdentity` 는 17칸: agentIdentityKeyId, acpxAgent, agentCommand, cwd, mode, permissionMode, nonInteractivePermissions, requestedModel, requestedThinkingEffort, fastMode, remoteExecutionIdentity, additionalSourcesIdentity, skillsIdentity, skillPromptInstructions, paperclipClaudeSettings, mcpServers, secretManifestHash, adapterEnvHash. `buildSessionFingerprint` 는 `shortHash`. 세션 키는 `paperclip:companyId:agentId:taskKey:fingerprint`. 어느 칸이든 바뀌면 따뜻한 핸들도 이어쓰기도 무효. `referencedSourceContentSignature` 는 실제 파일 바이트를 해시해서 브랜치가 옮겨지면 캐시가 깨진다.
- 세션 코덱 `session-codec.ts` 는 `{runtimeSessionName, acpSessionId, agentSessionId, sessionKey, acpxRecordId, agent, cwd, mode, stateDir, configFingerprint, mcpFingerprint, workspaceId, repoUrl, repoRef, remoteExecution, interruptedCheckpoint}` 를 저장.
- Hermes: `{sessionId}` 만 저장하고 `persistSession` 으로 켠다. 이어쓰기 실패는 실패로 두고 자동 재시작하지 않는다.
- 세션 압축 정책 `session-compaction.ts`: 기본 200회, 입력 토큰 2,000,000, 72시간. Claude·Codex·Hermes 는 자체 컨텍스트 관리를 하므로 임계값 0.

**추론.** 이것이 Orbit 의 "tree·정책이 바뀌면 옛 답이 만료된다"(ORB-6)와 **같은 모양의 문제를 두뇌 쪽에서 푼 것**이다. 지문 한 칸이라도 바뀌면 옛 것을 쓰지 않는다는 규칙이 같다. 다만 Paperclip 의 17칸은 서버·청구·원격 사정이 많이 섞인 것이다.

**Orbit 대응.** Orbit 의 "이어쓰기 열쇠"는 훨씬 작게:
`{brainId, cliVersion, repoId, baseCommit, headTree, policyDigest, envKeyNamesDigest, permissionMode, promptTemplateDigest}`.
하나라도 다르면 이어쓰기 금지(= 새 세션). 접수≠적용 원칙을 위해 "두뇌 세션 이어쓰기"가 결정 카드의 응답을 대신하지 않는다.

**판정: adapt.** 지문 발상은 adopt, 17칸은 skip, 필요한 7~9칸만.

**함정.**
- 독 있는 세션 파일을 두뇌의 홈(`~/.claude/projects/...`)에서 지운다(관). 이것은 Orbit 의 "에이전트 홈을 건드리지 않는다"와 충돌할 수 있다. Orbit 은 세션을 이어쓰지 않고 항상 새 세션으로 시작하는 쪽이 기본(리뷰는 고정 diff 한 번이면 되므로)이다. 이어쓰기는 ORB-12 위임처럼 긴 작업에서만 선택.
- 이어쓰기 세션의 기억에 이전 diff 내용이 남아 새 diff 판정에 섞일 수 있다(추론). 리뷰 두뇌는 stateless 가 안전하다.

---

### F10. 오류 분류와 재시도 시각 (`errorFamily`, `retryNotBefore`)

**무엇을 하나.** 실패를 "설정 문제 / 일시적 상류 문제 / 한도 / 모델 거절 / 로그인 갱신" 으로 나눠서, 서버가 재시도 시점을 정할 수 있게 한다.

**어떻게 (관).** 값은 `types.ts:102-175`, 분류기는 F7. Hermes 게이트웨이는 HTTP 상태(401/403 → auth_failed, 404 → runs_unsupported, 429/5xx → `transient_upstream`)와 네트워크 원인 코드로 분류하고, `Retry-After` 를 `retryNotBefore` 로 바꾼다. 네트워크 원인은 타입이 있는 `ConnectionFailure` 로 올리되 `WeakMap` 출처 기록으로 원격 페이로드가 이를 위조하지 못하게 한다(`packages/adapters/hermes/src/gateway/server/`, 관).

**미확인(모).** heartbeat 가 `retryNotBefore`·`errorFamily` 를 어떻게 소비하는지는 읽지 않았다(다른 레인).

**Orbit 대응.** 하트비트/알림 이슈에서 "빌드 깨짐·예산 소진" 알림과 연결. 닫힌 집합: `configuration`, `transient_upstream`, `provider_quota`, `model_refusal`, `auth_expired`, `timeout`, `inactivity`, `crash`, `unparseable`(Orbit 추가), `cancelled`.

**판정: adopt.** `unparseable` 을 추가해 "읽지 못한 답"을 표현.

**함정.** "일시적"이라고 자동 재시도하면 같은 diff 를 두 번 읽혀 비용이 두 배가 된다. 재시도 횟수·간격 상한이 필요(추론).

---

### F11. 제공자 정지 경계와 "양성 증거" 복구 (`provider-stopped-boundary`, `executionRecovery`)

**무엇을 하나.** 취소·타임아웃 뒤에 "두뇌가 정말 멈췄다"는 증거가 있을 때만 상태를 되돌리거나 재실행한다.

**어떻게 (관).**
- `packages/adapter-utils/src/provider-stopped-boundary.ts` `createProviderStoppedBoundary`: 호출 울타리. `beginInvocation` 이 정지 콜백을 돌려주고, 이전 시도의 늦은 콜백은 정지 영수증을 되살릴 수 없다. `collectBeforeRestore` 가 `onProviderStopped` 를 한 번만 부른다.
- Claude `execute.ts` 의 `finally`: `providerStop.collectBeforeRestore()` → 브리지 정지 → 원격 작업공간 복원 순서.
- `executionRecovery` 의 `interrupted` 는 `providerStopped:true`, `sessionPreserved:true`, `actionOutcomes:"settled"` 3개가 모두 있어야 한다. 주석: 증거가 없으면 재실행을 허락하지 않는다.
- ACP: `ensureSession` 이 AbortSignal 을 받지 않으므로 마감 시간과 경주시키고, 늦게 온 핸들은 `HandshakeAbandonmentFence` 로 정확히 한 번 닫는다.

**추론.** 이것이 "접수 ≠ 적용"과 같은 계열이다. "멈췄을 것이다"로 다음 단계에 가지 않고 "멈췄다는 기록이 있다"로만 간다. 이중 실행(두뇌가 아직 파일을 쓰는 중에 새 두뇌를 같은 worktree 에 붙임)을 막는다.

**Orbit 대응.** ORB-12 (에이전트 위임·중단/권한). 위임 중단 후 worktree 를 "후보 고정"하기 전에 `providerStopped` 증거(프로세스 종료 확인 또는 종료 대기 완료)가 있어야만 한다. 없으면 후보 상태 = 증거 불명 → HOLD.

**판정: adopt.**

**함정.** Windows 에서는 프로세스 그룹이 없어(F4) "정지 확인"의 근거가 약하다. `taskkill /T` 후에도 pid 존재 확인을 하는 것이 필요(추론).

---

### F12. 실행 자원 원장과 정산 순서 (`run-resource-ledger`, `run-coordinator`)

**무엇을 하나.** 실행 하나가 만든 임시 자원(런타임, 스테이징 디렉터리, 브리지, 홈, 임대)을 빠짐없이 기록하고, 정해진 순서로 정리한다.

**어떻게 (관).** `doc/acp-run-lifecycle.md`, `packages/adapter-utils/src/acpx-engine/run-coordinator.ts`, `run-resource-ledger.ts`.
- 흐름: 시작(Startup) → 턴(Turn) → 정산(Settlement) → 결과 재현(Result reproduction). 정산은 결과 반환 전에 한다.
- 원장은 6가지 자원: `acp_runtime`, `staged_runtime`, `control_bridge`, `agent_bridge`, `managed_home`, `staging_lease`.
- 상태기계 open → sealed → consumed. 연산은 `register`, `seal(required)`, `takeForSettlement` 뿐이고 오용하면 `LedgerStateError`.
- 정리 범위 두 가지: `startup_rollback`, `per_run`.
- 정산 순서: `end_session` → `settle_reuse` → `stop_transport` → `sync_back` → `release_staging_lease`(마지막, `finally`). 한 단계가 실패해도 뒤 단계를 막지 않는다.
- 재사용 결정은 닫기 전에 내리는 순수 함수.
- **호스트 레인의 따뜻한 재사용은 꺼져 있다**: 실행이 발급한 API 키가 폐기되지 않으므로 따뜻한 런타임은 아직 유효한 자격증명을 들고 있게 된다. `Amendment B`: `RunScopedContribution` 브랜드(실행 API 키, 브리지 토큰)는 재사용 페이로드에 들어갈 수 없다.
- 단계별 실행 로그에는 단계·시간·결과만 남기고 명령·경로·환경은 안 남기며, 로그 쓰기 실패가 실행을 실패시키지 않는다.

**추론.** 자원 원장은 좋은 아이디어지만 Paperclip 규모(원격, 브리지, 임대)의 복잡도다. Orbit 은 자원이 "임시 worktree 하나 + 임시 프롬프트 폴더 + 자식 프로세스 하나"뿐이므로 `try/finally` 한 단 + 정리 순서 표(프로세스 정지 확인 → 출력 flush → 영수증 기록 → worktree 삭제)로 충분하다.

**판정: adapt (가볍게).** 발상 두 개만 채택: (1) 정리 순서가 표로 고정, (2) 한 정리가 실패해도 다음 정리를 막지 않고 실패는 영수증에 기록.

**함정.** "따뜻한 재사용을 끈 이유"가 교훈이다 — 두뇌에게 준 단기 토큰은 실행이 끝나면 확실히 폐기되어야 한다. Orbit 은 애초에 두뇌에게 토큰을 안 주므로 이 문제를 구조로 피한다.

---

### F13. 지시문·스킬 주입 방식

**무엇을 하나.** 두뇌에게 "이렇게 일하라"는 지시문과 스킬 파일을 작업공간을 더럽히지 않고 건넨다.

**어떻게 (관).** `doc/creating-an-adapter.md`가 4가지 선택지를 순서대로 적는다: 임시 디렉터리 + 플래그(최선), 전역 설정 디렉터리, 환경변수, 프롬프트 주입(최후).
- Claude `claude-local/src/server/prompt-cache.ts` `prepareClaudePromptBundle`: `bundleKey` = 지시문 + 정렬된 스킬 내용의 sha256. 폴더 `<instance>/companies/<cid>/claude-prompt-cache/<bundleKey>/{agent-instructions.md, .claude/skills/<name>→심볼릭 링크}` 를 tmp+rename 으로 원자적으로 쓰고 `--add-dir` 로 넘긴다. 이어쓰기는 bundleKey 에 묶인다. 시스템 프롬프트 추가는 `--append-system-prompt-file` 이며 **새 세션에만**.
- Codex: 지시문을 stdin 프롬프트 앞에 붙이고, 스킬은 `CODEX_HOME/skills` 에 주입. 저장소의 `AGENTS.md` 를 Codex 가 자동으로 읽는 것은 막을 수 없다(문서가 인정, `codex-local/src/index.ts` 안내문).
- Hermes: `HERMES_EPHEMERAL_SYSTEM_PROMPT` 환경변수로 요청 시점에만 덮어씌움(기록에 남지 않음). 섹션은 운영자 값, 에이전트 지시문 파일 내용, Paperclip API 안내 템플릿.
- `skill-library-manifest.ts`: 지시문 끝에 "켜진 스킬 / 설치됐지만 꺼진 스킬" 목록을 결정적으로 덧붙이되 텍스트를 한 줄로 정리해 스킬 작성자의 프롬프트 주입을 막는다.
- Hermes 스킬: `skills.ts` `reconcileHermesPaperclipSkills` 가 `~/.hermes/skills` 에 심볼릭 링크로 넣고 **남이 설치한 것은 덮어쓰지 않는다**.

**추론.** Orbit ORB-13 의 방식(작업 폴더에 `prompt.md` 를 두고 첫 마디는 고정 문장)이 이미 "임시 디렉터리 + 고정 첫 문장" 계열이다. 스킬 자동 생성(Hermes 에서 가져올 것)에서는 "결정적 목록 + 한 줄 정리"가 직접 쓸모 있다.

**판정: adapt.** 가져올 것: 내용 sha256 으로 번들 키, 원자적 쓰기, 스킬 목록 정리. 버릴 것: 두뇌 홈 디렉터리 안에 쓰기.

**함정.** `AGENTS.md` 자동 로드는 "저장소를 안 준다"는 Orbit 원칙과 직결: 저장소가 없으면 AGENTS.md 도 없으니 안전하지만, 위임(ORB-12)에서는 worktree 안 `AGENTS.md` 가 두뇌 행동을 바꾼다 → 신뢰할 수 없는 입력으로 취급해야 한다(추론).

---

### F14. Hermes 로컬 어댑터 (`hermes_local`)

**어떻게 (관).** `packages/adapters/hermes/src/server/execute.ts`(648줄).
- 명령: `hermes chat -q "<프롬프트>" [-Q] [-m model] [--provider P] [-t toolsets] [--max-turns n] [-w] [--checkpoints] [-v] --source tool --yolo [--resume <sid>] [extraArgs]`. `--yolo` 는 TTY 가 없어 승인 절차를 건너뛰기 위한 것.
- 프롬프트가 **argv** 에 들어간다(표준입력 아님).
- 출력 해석은 정규식 긁어내기: `^session_id:\s*(\S+)`, 레거시 정규식, `TOKEN_USAGE_REGEX`, `COST_REGEX = /(?:cost|spent)[:\s]*\$?([\d.]+)/i`, stderr 의 오류 줄. `cleanResponse` 가 도구·배너 줄을 걷어내고, 무해한 stderr(타임스탬프, INFO/DEBUG, MCP 초기화)는 stdout 으로 재분류한다. 요약은 2000자로 자른다.
- 공급자 결정 순서: 명시 설정 > `~/.hermes/config.yaml`(모델이 맞을 때만) > 모델 접두사 힌트(`MODEL_PREFIX_PROVIDER_HINTS`) > "auto". `detectModel` 은 yaml 을 정규식으로 읽는다(YAML 의존성 없음). 기본값 `DEFAULT_TIMEOUT_SEC` 1800, `DEFAULT_GRACE_SEC` 10, `DEFAULT_MODEL` "auto".
- `sessionManagement` 는 `nativeContextManagement: "confirmed"`.
- Hermes → Paperclip 다리 스킬 `skills/paperclip-task-bridge`: `task_bridge` 범위 키 + 부모 이슈/프로젝트 경계. 문서(`src/index.ts:125-146`)가 "인터넷에 면한 Hermes 채팅/웹훅에 일반 에이전트 키를 노출하지 말라"고 명시한다.

**추론.**
- 정규식 긁어내기는 취약하고, **모델 출력이 가짜 `session_id:` 줄이나 `cost: $0` 줄을 찍어 비용·세션 기록을 속일 수 있다**(모델 출력이 stdout 에 섞이므로). 이건 F7 의 반 주입 원칙에 어긋난다.
- argv 로 프롬프트를 주면 OS 명령줄 길이 제한과 프로세스 목록 노출 위험이 있다(추론). Orbit 은 파일(`prompt.md`)로 준다.

**Orbit 대응.** Hermes 두뇌(새 방향 4, "아무 LLM"): CLI 로 붙이려면 `hermes chat -Q ... --max-turns 1` 에 JSON 출력 요청을 해야 한다. 가능하면 Hermes 의 API 서버(F15)로 붙이는 편이 안전하다.

**판정: adapt (플래그·공급자 순서만), 긁어내기는 skip.**

**함정.** `--yolo` 는 읽기 전용이 아니다. Orbit 의 리뷰 두뇌로 쓰려면 도구 세트를 비우는(`-t ""` 또는 제한된 toolsets) 설정이 필요한데, 그게 실제로 도구를 막는지는 이 저장소에서 확인할 수 없다(모, Hermes 본체 코드는 다른 레인).

---

### F15. Hermes 게이트웨이 어댑터 (`hermes_gateway`) — HTTP/SSE

**무엇을 하나.** 이미 켜져 있는 Hermes API 서버에 HTTP 로 일을 넘기고 SSE(서버가 줄줄이 보내는 스트림)로 결과를 받는다. CLI 를 띄우지 않으므로 환경변수 상속 문제가 구조적으로 없다.

**어떻게 (관).** `packages/adapters/hermes/src/gateway/server/execute.ts`(1078줄), `packages/adapters/hermes/src/gateway/shared/constants.ts`(`DEFAULT_TIMEOUT_SEC` 600, `DEFAULT_EVENT_RECONNECT_MS` 2000, `DEFAULT_POLL_INTERVAL_MS` 1000, `STOP_GRACE_MS` 10000).
- `POST {apiBaseUrl}/v1/runs` 본문 `{...payloadTemplate, input, instructions, session_id}`, 헤더 `Authorization: Bearer`, **`Idempotency-Key: <Paperclip runId>`**, `X-Hermes-Session-Key`.
- `GET /v1/runs/{id}/events`(SSE, 프레임은 `\n\n` 로 나눔, 이벤트 `message.delta`·`run.*`). `GET /v1/runs/{id}` 폴링 보조(기본 1초, 250~10000ms 로 제한). SSE 재접속 기본 2초(250~30000).
- SSE 와 폴링을 하나의 종료 약속(terminal promise)에 경주시킨다. 종료 상태: completed/failed/error/cancelled/canceled/stopped/interrupted. 매핑: completed → 종료 코드 0, failed/error → 1 `hermes_gateway_run_failed`, cancelled → SIGTERM `hermes_gateway_cancelled`, 시간 초과 → `hermes_gateway_timeout`.
- 시간 초과 시 `POST /v1/runs/{id}/stop` 후 `fetchFinalStatus` 를 `STOP_GRACE_MS`(10초) 안에.
- 세션 키 전략: issue|agent|run|none (`paperclip:company:{c}:agent:{a}:issue:{i}`).
- `/health` 를 2초 제한으로 프로브(테스트에서). 대시보드 포트 9119 URL 은 `/api` 로 매핑.
- **전송 보안** `transport-security.ts`: 루프백이 아닌 평문 http 는 `dangerouslyAllowInsecureRemoteHttp` 가 없으면 거부.
- 비밀: `createTextRedactor`·`redactForLog` 가 키·Bearer 토큰을 가림. `CRITICAL_HEADERS` 는 사용자 헤더로 덮어쓸 수 없다. 사용량·비용은 페이로드 필드(`input_tokens` 등, `cost_usd`)에서 읽는다 — 스트림 규약은 없다.
- `ctx.onDispatch()` 를 첫 요청 전에 호출한다(`http/execute.ts` 도 동일).
- 문서 `doc/HERMES_GATEWAY_ONBOARDING.md`, `doc/HERMES_GATEWAY_SMOKE.md`: 게이트웨이 키(`API_SERVER_KEY`) ≠ Paperclip 에이전트 키 ≠ 공급자 키. 스모크 스크립트는 비밀의 sha256 앞부분과 길이만 출력.
- `packages/adapters/hermes-gateway` 는 통합 Hermes 패키지를 재수출하는 폐기 예정 껍데기(타입 `hermes_local`/`hermes_gateway`).

**추론.**
- 멱등 키(`Idempotency-Key`)로 같은 runId 의 중복 시작을 서버가 막는다 — 재시도 시 이중 실행을 막는 좋은 방식.
- 이 레인은 내장 `fetch` 만 쓰므로 Orbit 의 의존성 0 과 맞다. Node 22 에는 `fetch` 와 `ReadableStream` 이 있어 SSE 프레임 파서를 직접 쓸 수 있다.
- "시작 요청 전 `onDispatch`" 는 "요청이 나갔을 수 있다"를 기록하는 지점이다. 이후 응답이 없으면 "시작됐는지 모름"이 된다 → Orbit 은 이 상태를 HOLD 로 둬야 한다.

**Orbit 대응.** Hermes 두뇌와 "Orbit 자체 최소 두뇌(LLM API 직접)"의 공통 전송 계층. 후자는 같은 모양으로 `POST /v1/chat/completions` 류를 직접 호출한다(공급자 규약은 이 레인 밖).

**판정: adopt (HTTP 두뇌의 기본 틀).** 멱등 키, 루프백 외 평문 거부, 헤더 덮어쓰기 금지, 종료 상태 닫힌 집합, 정지 후 최종 상태 확인.

**함정.**
- SSE 와 폴링의 경주에서 둘이 다른 종료 상태를 말하면? 코드상 먼저 도착한 것이 이긴다(관: terminal promise, 세부 우선순위는 추가 확인 못 함 — 모).
- 사용량이 페이로드 필드에 의존하므로 서버가 필드를 안 주면 `usageComplete=false`(F8).
- 키가 설정 파일에 들어 있다면 접수 로그에 남지 않게 해야 한다. Paperclip 은 `redactForLog` 로 막는다.

---

### F16. ACP (Agent Client Protocol) 엔진 — 외부 의존성으로만 사용

**사실 확인(관).** Paperclip 은 ACP 를 쓴다. 단 ACP 프로토콜 코드는 이 저장소에 없고 외부 npm 패키지 **`acpx` 0.12.0** 에 있다.
- `packages/adapter-utils/package.json` 의 `dependencies.acpx` 와 `bundleDependencies`, 패치 `patches/acpx@0.12.0.patch`·`acpx@0.13.1.patch`. acpx 클라이언트는 `@agentclientprotocol/sdk` 를 쓴다.
- ACP 에이전트 서버: `@agentclientprotocol/claude-agent-acp`(0.73.0, 패치) · `@agentclientprotocol/codex-acp`(1.6.2, 패치). Kimi·Gemini 어댑터도 ACP 를 가진다.
- Node 24.11.0 이상 필요(ACP 레인).

**엔진.** `packages/adapter-utils/src/acpx-engine/execute.ts`(5674줄) `createAcpxEngineExecutor`.
- 쓰는 표면: `createAcpRuntime`, `createAgentRegistry`, `createRuntimeStore({stateDir})`, `runtime.ensureSession({sessionKey, agent, mode, cwd, resumeSessionId, sessionOptions:{env}})`, `runtime.startTurn({handle, text, mode:"prompt", requestId: runId, timeoutMs, signal, onTerminalSessionFailure})`, `turn.events`(비동기 이터러블), `turn.result`, `turn.cancel`, `turn.closeStream`, `runtime.close({handle, reason, discardPersistentState})`, `setConfigOption`, `onAgentSpawn`/`onAgentStderr`.
- 이벤트: `text_delta`(스트림 thought|output), `tool_call`(toolCallId, status, kind), `status`(`usage_update` with used/size/cost/breakdown), `done`(stopReason), `error`. JSONL 로 다시 내보내기(`acpx.session|text_delta|tool_call|tool_result|status|result|error`, `ui.ts`).
- 기본값 `constants.ts`: `mode` "persistent", `permissionMode` "approve-all", `nonInteractivePermissions` "deny"(또는 fail), 핸드셰이크 타임아웃 `ACPX_HANDSHAKE_TIMEOUT_MS` 60000, `ACPX_DUPLEX_LOSS_CANCEL_DEADLINE_MS` 30000, `ACP_TOOL_KINDS`, `ACPX_ADAPTER_AGENT_IDS`(claude_local→claude, codex_local→codex, gemini_local→gemini, kimi_local→kimi).
- 운영자 중지: `ctx.signal` 중단 → `turn.cancel`, `graceSec`(기본 15) 후 `killCapturedLocalProcess` 또는 `runtime.close(discardPersistentState:true)`.
- 엔진 선택: `engine` 미지정 또는 auto 이면 ACP 가 기본, `engine=cli` 는 명시적. **조용한 전환 금지**: 필요 조건이 없으면 `adapter_engine_unavailable` 로 실패(Claude `execute.ts`, Codex 문서 마지막 줄 "the adapter never switches engines automatically").
- 로컬 파일시스템·네트워크 격리는 `engine=cli` 에서만 가능(F22).

**미확인(모).** ACP 와이어 규약(JSON-RPC 메서드 이름, 메시지 모양) 자체. 이 저장소에서는 `acpx` 의 호출 표면과 이벤트 이름만 알 수 있다. Orbit 이 직접 ACP 클라이언트를 구현하려면 공식 ACP 스펙을 별도로 조사해야 한다.

**추론.** 의존성 0 원칙 때문에 Orbit 이 `acpx` 를 그대로 쓸 수는 없다. 대안: (1) ACP 를 아예 첫 판에서 빼고 각 CLI 의 `--print`/`exec --json` 모드(F7)로만 간다. (2) 나중에 최소 stdio JSON-RPC 클라이언트를 직접 쓴다. ACP 의 이점(도구 호출 이벤트와 권한 요청을 구조로 받는다)은 ORB-12 위임에서 가치가 크다 — 지금은 선택 사항.

**판정: skip (첫 판) / adapt (ORB-12 이후 선택 레인).**

**함정.** 제3자 클라이언트 `acpx` 가 환경을 기본으로 새게 하는 것을 Paperclip 이 패치해야 했다(F6). 외부 에이전트 클라이언트 라이브러리를 들일 때 "기본 상속" 여부를 먼저 봐야 한다는 교훈. 또 5674줄 엔진은 Paperclip 도 AGENTS.md 로 테스트 소유 규칙을 둘 만큼 복잡하다(관, `acpx-engine` 의 `AGENTS.md`).

---

### F17. 권한 모드 카탈로그와 기본값 (Orbit 과 반대)

**어떻게 (관).**
- Claude: `dangerouslySkipPermissions` 기본 true (`claude-local/src/server/execute.ts`), 샌드박스에서는 `IS_SANDBOX=1` 환경변수(`permissions.ts`).
- Codex: 위 4절 요약처럼 `DEFAULT_CODEX_LOCAL_BYPASS_APPROVALS_AND_SANDBOX = true`(`codex-local/src/index.ts:14`), `codex-args.ts:62-65`가 "명시적 샌드박스·권한 제한이 없으면 우회(bypass)가 기본 true". 같은 기본이 `agents.ts:2297-2300`(서버 라우트), `ui/build-config.ts:54-57` 에도 있다.
  - **문서와 코드가 충돌한다(관).** `codex-local/src/index.ts` 의 설정 안내문은 "CLI 엔진은 쓰기 가능한 작업공간 샌드박스 + 네트워크가 기본이며 위험한 우회 플래그는 켜지 않는다"고 적는다. 그러나 `codex-args.ts` 는 기본으로 `--dangerously-bypass-approvals-and-sandbox` 를 붙인다. 코드가 실제 동작이므로, 별도 설정이 없으면 우회가 기본으로 켜진다(코드 관측; 안내문은 낡은 것으로 추정).
- OpenCode: `dangerouslySkipPermissions` 기본 true, 임시 `XDG_CONFIG_HOME` 의 `opencode.json` 에 `permission:"allow"`, `OPENCODE_DISABLE_PROJECT_CONFIG=true`.
- Hermes: `--yolo`.
- ACP: `permissionMode` 기본 "approve-all".
- 실행기(`packages/paperclip-runner/docs/adding-a-harness.md`): Codex `never|on-request|untrusted`, OpenCode `allow|ask|deny`, ACPX `approve-all|approve-paperclip|approve-reads|deny-all`. 기본은 "가장 높은 비대화형 모드". 모르는 모드는 네이티브 경계가 거절. 권한을 바꾸면 호환되지 않는 따뜻한 세션을 교체한다.

**추론.** Paperclip 은 "자율 직원"이 목표라 권한 완화가 기본이다. Orbit 은 "검증 도구"라 정반대 기본(읽기 전용)이어야 한다.

**Orbit 대응.** 두뇌 규격에 `permission: "read-only" | "workspace-write" | "delegate"` 3단을 두고, 기본은 `read-only`. 각 두뇌 어댑터가 자기 CLI 플래그로 번역(현재 `agents.ts` 의 `--sandbox read-only`, `--allowedTools=Read` 등). "번역이 실제로 적용되었는가"는 F3 프로브가 못 잡으므로 음성 시험(쓰기 시도가 막히는지)이 필요.

**판정: adapt (카탈로그만, 기본값은 반대로).**

**함정.** 권한 모드 이름은 CLI 마다 의미가 달라 "같은 읽기 전용"이 아니다. 규격 이름을 CLI 이름과 1:1 로 맞추려 하지 말고, 어댑터별로 시험으로 증명한다.

---

### F18. 완료를 "도구 호출"로 증명 + 버전이 있는 JSON Schema 프로토콜 (PRP)

**무엇을 하나.** 두뇌의 마지막 말(텍스트)을 완료로 치지 않고, 두뇌가 특정 도구(`paperclip_finish`/`paperclip_block`)를 호출해 서버가 받아들였을 때만 완료로 친다. 또 이 오가는 메시지를 버전이 있는 JSON Schema 로 고정한다.

**어떻게 (관).** `packages/paperclip-runner`(Rust 러너 + TS 참조 구현). 이 저장소에서 가장 새로운 방향이다.
- 프로토콜 PRP v1/v2/v3 를 `protocol/schemas/`(`event`, `command`, `result`, `terminal`, `usage`, `stop-reason` 등)에 JSON Schema 로 두고, fixture 와 SHA-256 다이제스트 manifest 를 같이 둔다.
- 소비자는 지원하지 않는 필수 버전·스키마 구분자를 만나면 **닫힌 채로 실패**하고, 모르는 선택 필드는 무시한다. 양쪽은 가장 높은 공통 버전을 협상한다.
- `terminal.schema.json`: `turnTerminalState` completed|failed|interrupted|cancelled; `runTerminalState` succeeded|failed|cancelled; `reportedWorkDisposition` done|blocked|needs_review|yielded.
- `stop-reason.schema.json`: `kind` budget|cost, `limitClass`(company_monthly|actor_monthly|project_monthly|run_cost|provider_quota), `aggregate {unit, observed, limit, window}`.
- `usage.schema.json`: `cumulative` 와 `runDelta` 를 모두 가진다.
- README: "Provider final text alone remains insufficient" — 승인된 `paperclip_finish` 또는 `paperclip_block` 도구 결과가 있어야 완료. 새 대화로 넘기는 결정적 인수인계는 24,000바이트 상한 + 잘림 표식. `HarnessDriver` 계약은 codex, opencode, ACPX, claude-managed, dot 용.
- 레거시 어댑터 계약과의 다리가 `AdapterExecutionResult.nativeFinalization`.

**추론.** 이것은 Orbit 의 원칙 "지적 없음 ≠ 승인", "종료 코드 0 만으로 통과로 치지 않는다"를 **프로토콜로 올린** 것이다. 최종 텍스트를 믿지 않고 "구조화된 종료 신호"만 믿는다. 또 JSON Schema + 다이제스트 manifest + 닫힌 버전 협상은 Orbit 계약 v0 의 "나중 JSON Schema 전환" 계획과 일치한다.

**Orbit 대응.**
- 리뷰 두뇌: 지금은 "JSON 객체 하나로만 답하라"(`REVIEW_ENTRY`)이고 읽지 못하면 HOLD. 이를 `{schemaVersion, outcome: "findings"|"no_findings"|"cannot_review", findings[], scope{files[], treeId}}` 로 닫힌 집합화하면 "무엇을 봤는지(범위)"가 영수증에 박힌다.
- 위임 두뇌(ORB-12): "끝냈다"는 말이 아니라 "후보 커밋/tree 가 worktree 에 고정되고 정지 증거가 있다"가 완료.

**판정: adopt (원칙 + 버전 협상 + 닫힌 상태 집합), 도구 호출 기반 완료는 ORB-12 에서 검토.**

**함정.** 도구 호출 완료를 쓰려면 두뇌 쪽에 Orbit 의 도구를 꽂을 방법(MCP 등)이 필요하다. 이는 두뇌마다 다르고 의존성·네트워크 문제를 만든다(추론). 첫 판은 "파일 하나로 JSON 을 쓰게 하고 Orbit 이 검증"(현재 방식)이 더 단순하다.

---

### F19. 실행 장소(local · ssh · sandbox)와 작업공간 동기화

**무엇을 하나.** 같은 두뇌를 로컬, SSH 원격, 샌드박스(컨테이너 계열)에서 돌리고, 결과 작업공간을 로컬로 되돌린다.

**어떻게 (관).**
- `packages/adapter-utils/src/execution-target.ts`(4972줄): `AdapterExecutionTarget` = local | ssh | sandbox, `EffectiveExecutionCapabilities`.
- **원격 git 없음 계약** (`packages/adapters/AUTHORING.md`, `packages/adapter-utils/README.md`): 교차 실행 영속성은 로컬 worktree 하나뿐. 어댑터는 `git push` 를 하지 않는다(정적 검사 `scripts/check-no-git-push.mjs`, 예외 주석 `// paperclip:allow-git-push: <reason>`). 원격에는 `prepareWorkspaceForSshExecution`(git bundle)로 올리고 `restoreWorkspaceFromSshExecution` 로 되돌린다. 되돌리기(sync-back) 실패는 실행 수준 오류이며 `workspace_finalize=failed` 를 기록하고 의존하는 이슈 깨우기를 막는다. `sanitizeGitRemoteUrl` 은 사용자 정보를 지우고 모르는 모양은 버리는 허용 목록이다.
- 샌드박스 제어 명령은 호스트가 강제하는 30초 마감. 브리지: Paperclip 콜백 브리지 + 프로세스 세션 브리지, HTTP/2 와 양방향 프레이밍. 64 KiB 를 넘는 봉투는 청크 업로드. 양방향 채널 유실은 `duplex_channel_lost` 로 타입을 붙여, 턴이 "completed" 라고 해도 닫힌 채로 실패 처리.

**추론.** "git bundle 로 올리고 되돌린다"는 Orbit 의 git 객체 중심 증거와 정확히 맞는다 — bundle 은 객체 그대로이고 tree id 로 검증할 수 있다. "원격에서 push 하지 않는다"도 Orbit 의 "호스트 독립" 원칙과 같다. "되돌리기 실패 = 실행 실패 + 후속 차단"은 접수≠적용과 같은 정신이다.

**Orbit 대응.** 새 방향 4 의 "여러 실행 장소(Docker·SSH)". 장소를 어댑터가 아니라 **두뇌 밖의 실행기(executor)** 로 분리해, 두뇌 규격은 "프로세스를 띄운다"만 알고 실행기가 "어디서"를 맡게 한다.

**판정: adapt (후속 이슈).** 채택: no-remote-git, bundle 왕복, sync-back 실패의 실행 실패화, URL 허용 목록 정리. 제외: HTTP/2 브리지, 청크 업로드 봉투.

**함정.** SSH 원격의 환경변수·인증은 로컬과 다른 경계다. 비밀을 원격 셸에 넘기는 경로가 새로 생긴다(추론). 어떤 값도 argv/환경으로 보내지 않고 stdin 으로만 보내는 쪽이 낫다.

---

### F20. 에이전트 파일 동기화와 "마지막 동기화가 이긴다" (참고)

**어떻게 (관).** `doc/agent-files.md`.
- 에이전트마다 `<instance>/companies/<c>/agents/<a>/instructions/AGENTS.md` + 자유 파일. `file-sync/` 에 컨트롤러 전용 상태(`adopted.json`, 정규 manifest 해시 캐시, `runs/<run>/owner.json`, `live/`). 실행에서는 `AGENT_HOME` 이 쓰기 가능한 복사본을 가리킨다.
- 한도: 항목 100,000개, 파일당 256 MiB, 총 2 GiB. 지시문 항목은 ≤1 MiB UTF-8 이고 지울 수 없다. 심볼릭 링크·하드 링크·특수 파일은 거절.
- 생애: 에이전트 락 아래에서 경로·종류·모드·해시 기준선으로 복원 → 스테이지 → 각 종료 턴에서 캡처 → 같은 락 아래서 마지막 기준선 대비 바뀐 파일만 적용. **충돌은 파일 단위로 "마지막 동기화가 이긴다"**. 편집기는 해시를 쓰고 낡은 저장에는 409. 한도 초과는 비차단 경고 + API 저장 422, 이번 실행의 변경은 저장되지 않고 영수증이 `AGENT_FILES_LIMIT_EXCEEDED` 를 보고. 소유권 인수 표식, 수거 전 은퇴, 정지 증거 없이는 저장 영수증 없음.

**추론.** "정지 증거 없이는 저장 영수증 없음"은 F11 과 같은 원칙이라 가치가 있다. 반면 "마지막 동기화가 이긴다"는 Orbit 의 접수≠적용·옛 답 만료 원칙과 맞지 않는다 — 조용히 덮어쓰기이기 때문이다.

**판정: skip.** 단, 프로젝트별 기억/스킬(Hermes 에서 가져올 것)을 파일로 둘 때 "심볼릭 링크·특수 파일 거절", "낡은 저장은 거절(409 식)" 규칙은 참고.

---

### F21. 레지스트리와 외부 어댑터 로더

**어떻게 (관).** `server/src/adapters/registry.ts`(변경 가능한 맵 + 외부 플러그인 로더), `docs/adapters/external-adapters.md`, `adapter-plugin.md`(개발 브랜치 노트 feat/external-adapter-phase1: `registerServerAdapter`/`unregisterServerAdapter`, adapterType 입력 검증 개방, 서버 레지스트리가 진실의 원천).

**추론.** 외부 npm 패키지를 서버 프로세스 안에 불러오는 방식이라 어댑터가 서버와 같은 권한·같은 `process.env` 에 접근한다. 신뢰 경계가 없다.

**Orbit 대응.** 의존성 0·무설치 원칙 때문에 npm 플러그인 로더는 쓰지 않는다. 대신 `agents.json`(이미 있음)에 두뇌 항목을 선언하고, 어댑터 코드는 repo 안 `src/runner/brains/<kind>.ts` 로 둔다. 외부 두뇌는 "별도 프로세스 + 규격된 stdin/stdout JSON" 로 붙인다(프로세스 경계가 신뢰 경계).

**판정: skip (npm 로더) / adapt (선언형 등록).**

**함정.** 어댑터 종류 문자열을 아무거나 허용하면(노트가 말한 방향) 오타가 조용히 "없는 어댑터"가 된다. Orbit 은 모르는 종류는 설정 로드 단계에서 거절(현재 `onlyKeys` 방식 유지).

---

### F22. 로컬 프로세스 격리 (Bubblewrap + 네트워크 허용 프록시)

**어떻게 (관).** Claude 의 `filesystemScope`/`networkScope`, `local-process-sandbox.ts`. Bubblewrap(Linux 전용)로 파일시스템을 가두고, 허용 호스트 이름만(와일드카드 없음) 통과시키는 네트워크 프록시(`SANDBOX_PROXY_PORT` 31337). `engine=cli` 가 필요.

**판정: skip.** 이유: Windows 개발 환경에서 쓸 수 없고 외부 도구(bwrap)가 필요. 다만 "정확한 호스트명 허용 목록, 와일드카드 없음"은 Orbit 의 두뇌 HTTP 호출(F15)에 같은 규칙으로 쓸 만하다.

---

### F23. 설치 안내·명령 해석(`getRuntimeCommandSpec`, `resolveCommandPath`, `ensureCommandResolvable`)

**어떻게 (관).** 어댑터가 `{command, detectCommand, installCommand}` 를 선언한다. 샌드박스 설치는 OpenCode 가 `curl | bash` 를 체크섬 없이 쓴다(보안 절충이라는 주석이 달려 있음), Codex 는 `npm install -g @openai/codex`(`codex-local/src/index.ts:8`).

**판정: adapt (탐지만).** Orbit 은 설치를 대신하지 않는다. `detectCommand` 로 존재·버전만 확인하고 설치 방법은 안내문으로만. 이유: 폐쇄망·무설치 원칙, 설치 실행은 자격증명·네트워크 경계를 넘는다.

**함정.** `curl | bash` 는 Orbit 에 절대 들이지 않는다.

---

## 3. 데이터 모델 요약

(필드는 모두 관측. 출처는 해당 기능 절)

- **ServerAdapterModule** — `type`, `execute`, `testEnvironment`, 선택: `sessionCodec`, `sessionManagement`, `models`, `getConfigSchema`, `getRuntimeCommandSpec`, `supportsInstructionsBundle`, `runtimeToolDelivery`, ...
- **AdapterExecutionContext** — `runId`, `agent`, `runtime{sessionId,sessionParams,taskKey}`, `config`, `context`, `signal`, 콜백 9종(`onLog`,`onMeta`,`onEvent`,`onUsage`,`onSpawn`,`onDispatch`,`onProviderStopped`,`onCancellationReady`,`onExecutionPhase`), `executionTarget`.
- **AdapterExecutionResult** — `exitCode`, `signal`, `timedOut`, `errorCode`, `errorFamily`, `retryNotBefore`, `usage`, `usageBasis`, `usageComplete`, `costUsd`, `costStatus`, `billingType`, `provider`, `model`, `sessionId/Params/DisplayId`, `clearSession`, `summary`, `executionRecovery`.
- **AdapterEnvironmentTestResult** — `{adapterType, status, checks[{code, level, message, detail, hint}], testedAt}`.
- **AdapterUsageCheckpoint** — `{attemptId, usage, costUsd, complete}`.
- **AdapterSessionCodec** — `{deserialize, serialize, getDisplayId}`.
- **AdapterSessionManagement** — `{supportsSessionResume, nativeContextManagement, defaultSessionCompaction{enabled,maxSessionRuns,maxRawInputTokens,maxSessionAgeHours}}`.
- **SessionFingerprintIdentity** — 17칸(F9).
- **ProviderQuotaResult** — `{provider, ok, windows[{label, usedPercent, resetsAt, valueLabel}]}`.
- **TranscriptEntry** — 약 15종 유니온(assistant/thinking/tool_call/tool_result/init/result/run_result/run_terminal 등).
- **Run resource ledger** — 6종 자원 × 상태 open→sealed→consumed.
- **PRP 스키마** — event, command, result, terminal, usage, stop-reason + manifest(sha256).

## 4. Orbit "두뇌 칸 규격 v0" 스케치 (제안; Paperclip 관측 아님)

Paperclip 에서 고른 것만으로 만든 최소 안이다. 의존성 0, JSON 직렬화 가능, 기본 거부.

```ts
// 정적 설정 (agents.json 의 항목, 모르는 키 거절)
type BrainProfile = {
  name: string;
  kind: "cli" | "http" | "api";       // 첫 판은 cli, http(Hermes 게이트웨이/자체 최소 두뇌)
  cli?: string; argv?: string[];       // kind=cli, 안전 문자 화이트리스트(현행 agents.ts)
  endpoint?: string;                   // kind=http|api, 루프백 외 평문 http 거절
  model: string | null;
  env: string[];                       // 이름 허용 목록(기본 0), 값은 영수증에 안 남김
  permission: "read-only" | "workspace-write" | "delegate"; // 기본 read-only
  timeoutSec: number; inactivitySec: number;
  caps: { resume: boolean; usage: boolean; cost: boolean; structured: boolean };
};

// 건강검진 (F3)
type ProbeResult = {
  status: "pass" | "warn" | "fail";
  checks: { code: string; level: "info"|"warn"|"error"; message: string }[]; // 고정 문구만
  cliVersion: string | null; testedAt: string; envKeyNamesDigest: string;
};

// 한 번의 실행 결과 (F2, F7, F8, F10, F11)
type BrainRunResult = {
  outcome: "completed" | "failed" | "timeout" | "inactivity" | "cancelled" | "crash" | "unparseable";
  exitCode: number | null; signal: string | null;
  errorFamily?: "configuration" | "transient_upstream" | "provider_quota" | "model_refusal" | "auth_expired";
  retryNotBefore?: string;
  usage: { in: number; out: number; cacheRead: number; cacheWrite: number } | null;
  usageComplete: boolean;
  cost: { usd: number | null; status: "reported" | "estimated" | "unpriced" };
  providerStopped: true | "unknown";   // 증거가 없으면 "unknown" -> HOLD
  sessionKey?: string;                 // 지문이 같을 때만 재사용 (F9)
  payload: unknown;                    // 두뇌 출력 (자료일 뿐, 실행하지 않음)
};
```

불변식(제안):
1. `outcome !== "completed"` 이거나 `providerStopped === "unknown"` 이면 판정은 HOLD.
2. `payload` 는 파서가 닫힌 스키마로 검증한 뒤에만 영수증에 들어간다. 못 읽으면 `unparseable`.
3. 두뇌 출력 안의 비용·세션 문자열은 믿지 않는다(구조 이벤트에서만 읽음).
4. 환경은 `envKeyNamesDigest` 로만 남기고 값은 남기지 않는다.
5. 프로브가 없거나 낡았으면 그 두뇌의 일감은 HOLD.

## 5. 함정 모음

1. CLI 레인 환경 상속: 서버 환경 전체가 자식에게 간다(`server-utils.ts:4719`). `PAPERCLIP_*` 만 지운다. Codex 문서는 키 하나씩 땜질한다.
2. 권한 우회가 기본값: Claude `dangerouslySkipPermissions` true, Codex bypass true, OpenCode allow, Hermes `--yolo`, ACP approve-all.
3. Codex 문서와 코드가 충돌: 문서는 우회 플래그를 켜지 않는다고 하나 `codex-args.ts:62-65` 는 기본 true.
4. Hermes 로컬 출력 긁어내기(`session_id:`, `cost:` 정규식): 모델 출력으로 위조 가능.
5. Hermes 로컬은 프롬프트를 argv 로 넘긴다(명령줄 길이·프로세스 목록 노출).
6. Windows 에서 프로세스 그룹이 없어 손자 프로세스가 남을 수 있다.
7. `quoteForCmd` 가 `%` 를 처리하지 않는다(추론, 미재현).
8. `testEnvironment` 가 디스패치에서 강제되지 않는다(찾지 못함) — 문서의 "error 면 막힌다"와 다름.
9. 제3자 `acpx` 가 기본으로 환경을 새게 한다 — 패치 필요.
10. 호스트 레인의 따뜻한 핸들 재사용을 끈 이유: 실행이 발급한 키가 폐기되지 않음.
11. 어댑터 표면이 너무 크다. 공용 `types.ts` 에 Cursor/OpenClaw 전용 폼 칸이 섞였고, 레거시 어댑터 + 네이티브 러너(PRP)의 이중 스택이다.
12. `execute()` 가 순수하지 않다(전역 env·파일·상태).
13. OpenCode 설치기는 `curl | bash` 에 체크섬이 없다.
14. 사용량 합산 규칙이 어댑터마다 다르다(Claude `input + cache_creation`, Codex `input − cached`).
15. 구독형 두뇌는 비용 0 으로 보여 달러 예산만으로는 못 막는다(추론).
16. Codex 는 repo `AGENTS.md` 자동 로드를 끌 수 없다.
17. 독 있는 세션 복구가 두뇌의 홈 디렉터리 파일을 지운다.
18. 출력 캡이 꼬리만 남겨 나중 파싱 방식에서는 앞쪽 이벤트(세션 id)를 잃는다(추론).
19. 에이전트 파일 동기화의 "마지막 동기화가 이긴다"는 조용한 덮어쓰기.

## 6. 열린 질문

1. ACP 와이어 규약(JSON-RPC 메서드·메시지 모양)은 이 저장소에 없다. Orbit 이 직접 클라이언트를 쓸지, 공식 스펙을 따로 조사할지.
2. heartbeat 가 `retryNotBefore`·`errorFamily` 를 어떻게 소비해 재시도·알림을 정하는지(다른 레인).
3. 예산 집행 경로(영수증을 소비해 한도를 막는 곳)는 다른 레인.
4. Codex 우회 기본값이 실제 런타임에서 true 인지(코드는 true, 문서는 반대 — 실행해 보지 않았다).
5. Claude·Codex `quota.ts` 내부(쿼터 창 조회 방식, 네트워크 호출 여부)는 읽지 않았다.
6. REA 의 child-process 계수는 부분적(동적 argv 가 unknown)이라 모든 spawn 지점을 열거했다고 보장하지 못한다.
7. SSE 와 폴링이 다른 종료 상태를 줄 때의 세부 우선순위.
8. Windows 에서 쉘 없이 `.cmd` 를 안전히 실행하는 방법과 `taskkill /T` 기반 트리 종료의 실제 동작(Orbit 쪽 실측 필요).
9. Hermes 의 도구 비활성화(`-t`)가 읽기 전용을 보장하는지(Hermes 본체 레인).

## 7. 우선순위 제안 (Orbit 순서와 맞춤)

- 두뇌 칸 뼈대(1단계): F1(축소), F2(축소), F6(허용 목록 강화), F7(공통 결과 + 파서), F10(오류 집합), F17(권한 3단, 기본 read-only).
- 하트비트·예산(2단계): F8(영수증, unpriced 규칙), F3(프로브 신선도), F5(무활동 감시).
- 위임(ORB-12 연계): F9(지문), F11(정지 증거), F12(정리 순서 표), F18(완료 증명), F13(번들 키).
- 두뇌 확장(3단계): F15(HTTP 두뇌, 멱등 키·루프백 외 평문 거절), F14(Hermes CLI), F19(Docker/SSH 실행기), F16(ACP 는 선택).
