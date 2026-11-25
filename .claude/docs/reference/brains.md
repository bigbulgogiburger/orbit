# 두뇌 칸 · 실행 장소

> 참조 시점: `src/brains/`·`src/exec/` 를 고치거나, 새 두뇌 종류·실행 장소를 붙이거나, 두뇌에게 넘기는 인자·환경·격리를 바꿀 때
> 갱신 트리거: 두뇌 종류·CLI 판·격리 인자·읽기 전용 확인 증거 모양·실행 장소 규칙이 바뀔 때, 새 실측(버전·함정)이 생길 때

## 개요
- 스캔 경로: `src/brains/*.ts`, `src/exec/*.ts`(7개), `src/runner/secrets.ts`, `test/brains/`, `test/exec/`
- 두뇌 = 일을 맡길 AI CLI·API 하나를 감싼 칸. 종류는 `BRAIN_KINDS = ["claude-code","codex","orbit","fake"]`(`src/brains/types.ts:6`)
- 결과 없는 실행은 HOLD - `mustHold = (r) => r.outcome !== "completed" || r.providerStopped === "unknown"`(`types.ts:91`)
- 실행 장소 = 두뇌·검사가 도는 곳(local·ssh·docker). **격리로 치는 것은 docker 뿐**이다

## 아키텍처
```mermaid
graph LR
  caller[위임·요약·진단·스킬 만들기] --> runBrain[registry.ts runBrain]
  runBrain --> env[env.ts brainEnv<br/>childEnv + envAllow]
  runBrain --> loc[registerLocationWrapper<br/>exec/wrap.ts]
  loc --> local[local] & ssh[ssh.ts 세션] & docker[docker + seal.ts]
  runBrain --> ad[adapterOf kind]
  ad --> claude[claude.ts] & codex[codex.ts] & orbit[orbit.ts + orbit-tools.ts] & fake[fake.ts]
  claude & codex --> stream[stream.ts launchOf · winjob.ts 작업 개체]
```

| 파일 | 책임 |
|------|------|
| `types.ts` | `BrainProfile`(kind·model·cli·envAllow·permission·timeoutSec·inactivitySec·location·options)·`BrainRun`·`BrainProbe`·`mustHold`·`CODEX_WEAK_ISOLATION` |
| `registry.ts` | `registerAdapter`·`parseProfile`(화이트리스트)·`saveBrain`·`runBrain`·`probeBrain`(`PROBE_TTL_MS` 10분)·`registerLocationWrapper` |
| `env.ts` | `brainEnv`(허용 목록 + envAllow 이름, 일반 차단 및 `subscriptionTokenAllowed`의 Claude Code 한정 예외)·`maskFor` |
| `stream.ts`·`winjob.ts` | 띄우는 길 `launchOf`·`which`, Windows 작업 개체 상자(`openJob`) |
| `claude.ts`·`codex.ts`·`codex-trust.ts` | claude·codex 어댑터, codex 신뢰 목록 변화 감시(`watchCodexTrust`) |
| `orbit.ts`·`orbit-tools.ts` | API 직접 = Messages/OpenAI 호환 API 도구 루프(ORB-33) |
| `readonly-probe.ts` | 읽기 전용 확인 시험 |
| `operations.ts` | 관측 진단용 빈 폴더 읽기 전용 두뇌(→ [observe.md](observe.md)) |
| `output.ts`·`orb-look.ts` | 공개 출력 가림(`publicBrainRun`)·오브 꾸미기 제안 |

## 핵심 패턴

### 자식 환경 - 이름으로 허락한 것만
```ts
// src/brains/env.ts
const env = childEnv(parent);
for (const name of p.envAllow) {
  if (forwardBlockReason(name) !== null && !subscriptionTokenAllowed(name, { kind: p.kind, mode: authOf(p).mode })) continue;
  const v = parent[name];
  if (v !== undefined) env[name] = v;
}
```
비밀 이름 규칙·모델 키 목록은 [secrets.md](secrets.md).
구독 `CLAUDE_CODE_OAUTH_TOKEN`은 claude-code + env 방식에서 사용자가 envAllow에 이름을 적었을 때만 전달한다. Docker의 구독 Claude도 envAllow + bridge로 이 길을 쓰며, Codex·API 직접·검사 컨테이너에는 토큰 값이 없다. Orbit이 토큰을 금고에 넣거나 API를 직접 부르는 데 쓰지는 않는다.

### 띄우는 길 (`stream.ts` `launchOf`)
- `.exe`·Windows 밖은 셸 없이 argv 배열 - 한글·공백 인자 가능, 셸 메타·따옴표·WorstFit 글자 금지
- `.cmd`·`.bat` 은 cmd.exe(ASCII 안전 문자만). 둘 다 작업 개체 상자 안
- 지문·검진의 `which` 도 같은 규칙(현재 폴더·확장자 없는 sh 래퍼 제외)

### 사용자 계정 도구를 싣지 않는다 (#41·#42)
- **claude**: 두 모드 모두 `--restricted`(설정 파일의 허용 규칙·훅·env·플러그인 안 읽음)·`--strict-mcp-config`(사용자 MCP 서버 안 실음)·`--tools`(쓰기 = Read·Grep·Glob·Edit·Write, allowBash 면 Bash). 2026-10-15 실측(2.1.300, 구독 로그인 apiKeySource none): 쓰기 모드 도구 5개·MCP 0개
- **codex**: `codexIsolation`(`codex.ts:179`) - 이 판에 있는 apps·plugins·browser·computer 기능을 `--disable` 한 뒤 `codex mcp list --json` 에서 **켜진** 서버만 하나씩 `-c mcp_servers.<이름>.enabled=false`. 다시 읽어 남은 서버가 있거나 못 읽으면 HOLD
  - 이미 꺼진 플러그인 서버까지 끄면 transport 없는 설정이 생겨 codex 가 설정을 거절한다(실측 "invalid transport in `mcp_servers.code-review`")
  - `-c mcp_servers={}` 는 합쳐질 뿐 비우지 못한다(실측)
  - `--ignore-user-config` 는 Windows 샌드박스 설정까지 버려서 쓰지 않는다
- AI 리뷰 에이전트도 같은 격리 → [runner.md](runner.md) "AI 리뷰"

### codex Windows 샌드박스
- `windowsSandbox=user`(기본, 사용자 설정 그대로)·`unelevated` 중 고른다. unelevated 는 격리 약함(`CODEX_WEAK_ISOLATION`)으로 화면·doctor·run 에 표시하고 격리 실행 장소나 읽기 전용 증명으로 치지 않는다
- 샌드박스가 명령을 띄우지 못한 run(`CreateProcessWithLogonW` - 관리형 Windows PC 에서 간헐적, 2026-10-15 실측 1385)은 끝났다고 해도 failed + Orbit 밖 이유
- AI 리뷰는 별도의 `agents.json` 프로필이다(ORB-89)

### 사용량·검진
- 입력·출력 토큰이 없으면 0 이 아니라 **모름**. claude 는 `modelUsage` 합과 칸마다 큰 쪽
- claude·codex 검진은 찾은 실행 파일의 `--version` 이 실패하면 fail(`NOT_RUNNABLE` - 고장 난 래퍼). CLI 두뇌 검진은 async(`versionOfAsync`) - 웹 요청 안에서 이벤트 루프를 막지 않는다

### API 직접 두뇌
- `orbit`: 작업공간 안 도구만, 응답 16MB 상한. 키는 그 실행의 OS 금고 스냅샷 또는 env 방식의 envAllow 에 있고 `MODEL_KEY_NAMES` 에 있는 이름 하나에서 읽는다
  - OpenAI 공식 주소는 `max_completion_tokens`·기본 상한 16384
  - 기본 reasoning_effort 로는 도구를 못 쓴다고 그 칸을 짚어 거절하면(gpt-6-luna 실측) 사람이 값을 적지 않았을 때만 그 턴을 `none` 으로 한 번 다시 보낸다(`options.reasoningEffort` 로 적을 수 있음)
  - 요청을 보낸 뒤 그 턴 사용량을 읽기 전에 끝나면(연결 끊김·시간 초과·중단·깨진 응답) 사용량 모름. 공급자가 거절한 4xx·5xx 턴은 처리 안 된 것으로 본다

### 읽기 전용 확인 시험 (`readonly-probe.ts`)
- 결과: 증명됨·실패·증명 못 함. 화면 "읽기 전용 확인"·`POST /api/brains/:name/readonly-probe`(전체 owner, 입장 검사 review·human, 두뇌 이름 붙은 manual run 으로 예산 원장)
- `GET /api/brains` 의 `readOnly`(마지막 결과·current) - 지문은 `fingerprintOfAsync`, 같은 실행 파일은 동시에 한 번만 묻는다
- 진행 중인 확인은 데몬 서비스 `readonly-probe` 에 묶여 내려갈 때 중단 신호 → 끝 기록 뒤에 DB 가 닫힘(내려가는 중 새 확인은 HOLD). 두뇌를 부르지 않은 확인은 원장에 none(가격 모름 아님)
- **프로필 지문에 묶임** - 지문에는 인자·증거를 다루는 Orbit 소스 해시와 래퍼 대상·그 package.json 정체도 든다
  - 래퍼가 부르는 스크립트를 끝까지 따라감(`launchChain`, 32개 상한). Windows 확장자 생략 호출은 PATHEXT 로 붙여 있는 파일도 대상
  - `#!` 는 확장자 없는 셸 스크립트만 래퍼로 읽는다 - `#!/usr/bin/env node` 로 시작하는 .js(npm 의 codex.js)는 프로그램이라 그 파일 정체가 열쇠. 버전 글자가 같아도 대상만 바뀌면 낡음. 스크립트가 아닌 대상(.js)이 불러오는 모듈은 안 따라가고 package.json 정체만
  - `--version` 은 그 정체가 같을 때만 캐시. 래퍼 안의 부르는 파일 모양 글자는 따옴표 유무와 상관없이 열쇠에 넣고, 상대 경로·풀지 못한 변수면 지문에 한 번뿐인 글자를 넣는다(그 증명은 효력이 없고 `--version` 도 안 띄움)
- 증거는 구조 필드만
  - claude: `system/permission_denied`·`result.permission_denials`(읽기 전용 = `--tools=Read,Grep,Glob,Write,Edit` · 허용은 읽기 도구만 · `dontAsk` · `--restricted` · `--strict-mcp-config` · `--setting-sources user`)
  - codex: stderr 의 "patch rejected: writing is blocked by read-only sandbox" 줄 전체(JSONL 에 없음 - 0.162.1 실측). 여러 줄 메시지가 하나라도 있으면 0(패치 기대 줄로 꾸민 줄 차단)
- 한계: codex 증거는 codex 로그 모양에 기댄다(바뀌면 증명 못 함). 모델 글자를 한 줄 머리 메시지에 줄바꿈째 싣는 다른 길이 있으면 흉내 낼 수 있다

## 실행 장소 (`src/exec/`, #33·#41)
- 감싸개: `registerCheckWrapper`·`registerLocationWrapper`(두뇌 쪽은 start·stage·wrap·finish). 둘 다 Promise(docker 봉인이 git 목록을 읽는다). 장소 이름 검사·검진(`doctor.ts`)
- 두뇌가 도는 곳은 두뇌 프로필의 `location`, 검사 자리는 프로젝트의 장소

| 장소 | 규칙 |
|------|------|
| local | 무인 실행을 열지 않는다 - 적용된 "무인 로컬 실행 허용" 카드만 예외(D-024). 이 카드는 D-009 의 의도적 예외(2026-10-15 사용자 확인)로 **격리 보장이 아니다**. 아니면 자동 검사 wake `skipped(no_isolated_executor)`, 자동 집기→autoStart 위임 wake `done`(outcome `held:hold`)·run `held`(`admission:no_isolated_executor`)·`delegate.held` 알림. 둘 다 코드·모델을 실행하지 않고 알리며, 위임은 조건이 풀리면 다시 집는다. **착수 카드로 시작한 위임의 후보 검사도 같은 조건**을 검사 직전에 본다(없으면 `held` · `admission:no_isolated_executor` + 알림, 입장은 안 막음, #145) |
| docker | `.git` 울타리(`seal.ts`: 넘기기 전 gitdir 한 줄 파일만, 끝난 뒤 그대로인지 - `.git` 이 아예 없는 빈 작업공간은 두뇌만 받고 끝난 뒤 새로 생겼으면 불신). 이름 붙인 컨테이너를 끝나면 지움. 엔진은 늘 `--context`(없으면 default, 원격 엔진 context 는 HOLD - 이름 있는 파이프는 `\\.\pipe` 만 이 PC). 검사는 늘 `--network none`, 두뇌만 `brainNetwork: bridge` 를 켤 수 있음(모델 키 이름만 `-e`, 목록·검진·감사에 보임). 지시 파일은 그 파일만 든 폴더를 `/orbit-q` 로 읽기 전용. context 엔진 확인은 `CheckWrap.prepare`(비동기, 감싸개를 고른 트랜잭션 밖, #59) |
| ssh | 세션(`ssh.ts`): 원격 base 확인 → 원격 worktree → 지시 파일 stdin(새 0700 폴더 안 `dd`) → 두뇌 → 패치 받아 후보 index 로 → 원격 정리. 앞머리는 늘 BatchMode·`ForwardAgent=no`·`ForwardX11=no`·`ClearAllForwardings=yes`. 무인 실행을 열지 않는다 |

- ssh worktree 자리는 만들기 전에 비어 있어야 한다 - 이미 있으면 쓰지도 지우지도 않는 HOLD. 이 확인은 자리를 예약하지 않는다(그 경쟁은 remoteRoot 에 쓸 수 있는 원격 사용자 = 이미 저장소를 맘대로 할 수 있는 쪽으로 보고 막지 않음). 만들기가 장소 고장으로 끝나면 이번 run 이 만든 것은 지우되 `cleaned=false`(ssh 를 끊어도 원격 git 은 계속 돌 수 있다, #60)
- 위임은 따로 알 것 없이 `runBrain` 으로 이 길을 탄다 - 고장·무응답은 장소 고장, base 없음·패치 상한은 사람이 볼 HOLD
- 남은 한계: 두뇌 검진은 이 PC 의 CLI 를 본다(원격·이미지 안 CLI 는 실행 때 확인) · ssh 는 `SSH_AUTH_SOCK` 을 넘기지 않음(Windows 는 기본 agent 파이프로 됨) · `.git` 없는 빈 작업공간은 ssh 에서 HOLD · 원격 docker 엔진은 안 씀(docker cp 길 없음) · 구독 로그인(파일 자격 증명)은 컨테이너 안에 없음. 금고 키 방식은 local 에서만 허용

## 의존성 & 관계
- 두뇌를 부르는 쪽: `delegate/`(위임), `skills/`(요약·만들기·시험·채점), `observe/`(진단), `brains/orb-look.ts`. 모두 `runBrain` 하나로
- 시간 초과·중단 때 트리 끊기 `killTree`(러너·두뇌 공용, 띄우고 기다리지 않음 - [runner.md](runner.md) #59)
- 예산 입장 검사·원장은 `budget/`(hooks `REQUIRED_ADMISSIONS`)

## 변경 시 주의사항
- NEVER 두뇌 인자에 승인 우회 플래그(승인 우회 옵션 등)를 붙이지 않는다
- NEVER 확인 못 한 실행 장소를 격리로 치지 않는다 - docker 는 넘기기 전·끝난 뒤 `.git` 울타리가 깨지면 결과를 믿지 않고, ssh·local 은 무인 실행을 열지 않는다
- NEVER 착수 카드 위임의 후보 커밋 검사를 무인 실행 조건(격리 실행 장소 또는 적용된 "무인 로컬 실행 허용" 카드) 확인 없이 돌리지 않는다 - 검사 직전에 `stage: "check"` 로 다시 묻고 없으면 `held`(`admission:no_isolated_executor`)·알림. 입장(두뇌 실행)은 사람이 승인했으니 막지 않는다. ESTOP 은 사람이 시작한 위임의 새 시작과 후보 검사 직전도 막는다(사람이 직접 누른 검사·리뷰는 대상 아님, #145)
- NEVER 사용자 MCP 서버·플러그인·앱을 두뇌에 싣지 않는다 - 끄는 것을 확인 못 하면 실행하지 않는다(공개 경계표에 적힌 약속)
- NEVER 호스트·Orbit 인증 토큰을 두뇌 자식에 넘기지 않는다. 모델 키는 `MODEL_KEY_NAMES` + 프로필 `envAllow` 또는 그 실행의 금고 스냅샷으로만
- NEVER 결과 없는 실행·`providerStopped: "unknown"` 을 완료로 보지 않는다(`mustHold`)
- 자주 하는 실수: codex 의 꺼진 플러그인 서버까지 끄기(설정 거절), 버전 글자만으로 지문 캐시(래퍼 대상 바뀜을 놓침)


## ORB-195 - 사용자 프로필·로그인 방식·모델 키

- 실제 사용자 종류는 Claude Code(`claude-code`)·Codex(`codex`)·API 직접(`orbit`). 코드의 고정 내장 프로필 목록은 없다. 모두 brains 표의 사용자 행이고 builtin 은 false 다.
- 개발 모드는 실행 환경 `ORBIT_DEV=1`로만 켠다(기본 꺼짐). 이때만 저장 없는 fake 및 사용자 fake 프로필을 보고·고르고·실행한다. 웹·API·DB 로 켜지 않는다. 지원 종료된 옛 종류는 목록에서 unsupported=true 로 표시하고 실행은 unavailable(HOLD).
- (ORB-208) 옛 판의 내장 두뇌 이름(지금은 hermes 하나, `registry.ts` `retiredBrainName`)은 이관되지 않아 등록부에 줄이 없다 - 에이전트가 그 이름을 가리키고 같은 이름의 줄이 없으면 `GET /api/agents/:id` 가 `brainRetired: true` 를 싣고(`brainRetired(app, name)`), 화면은 "못 찾음" 대신 "더 지원하지 않는 종류의 두뇌예요"를 보인다. 실행·건강검진은 그대로 막힌다.
- auth.mode: cli-login(Claude·Codex만), vault-key(세 종류), env(옛 이름 허락). 옛 행은 envAllow 에 모델 이름이 있으면 env, 없으면 CLI 종류는 cli-login, API 직접은 env 로 읽는다.
- cli-login 은 저장 시 envAllow 의 모델 키·로그인 토큰 이름을 거절하고 실행 때도 뺀다. 로그인은 해당 CLI 에서 사용자가 직접 한다. 상태 읽기는 키 없는 비동기 명령과 3초 상한으로 세 상태만 반환하고 개인 정보·원문은 남기지 않는다. 기존 검진 캐시는 앱·프로필별 10분이며 키 존재는 캐시하지 않는다.
- vault-key: Claude 는 ANTHROPIC_API_KEY, Codex 는 CODEX_API_KEY, API 직접은 api 에 따라 ANTHROPIC_API_KEY 또는 OPENAI_API_KEY. 사용자가 이름을 바꿀 수 없고 구독 토큰 이름은 거절한다.
- Codex 근거: [공식 환경변수 문서](https://learn.chatgpt.com/docs/config-file/environment-variables#authentication-and-network)는 CODEX_API_KEY 를 비대화형 exec/review 용으로 설명한다. 설치 CLI 의 help 도 확인했다. 진짜 키로 인증 성공은 **미확인**이다. 모델 제안은 Claude 네 가지가 한 상수에 있고 Codex·API 직접은 빈 목록이다. 제안 밖 모델도 기존 MODEL 모양에 맞으면 받는다.
- 값은 brain/<이름>/api-key/<24자리 nonce> 금고 항목에만, DB는 key_ref만 둔다. 키 목적지의 일곱 칸(kind·auth.mode·keyEnvOf의 고정 이름·cli·location·options.api·options.baseUrl)이 바뀌면 같은 쓰기 트랜잭션에서 참조를 분리하고 그 ref만 지운다. orbit의 api 생략은 anthropic, 다른 종류의 api·baseUrl은 null로 정규화한다. API·CLI의 saveBrainWithSecrets/deleteBrainWithSecrets는 선행 삭제 실패 시 기존 설정·참조를 유지하며 낮은 동기 함수도 우회를 거절한다. 키 교체는 옛 ref 삭제 뒤 새 ref 예약·쓰기 순서여서 쓰기 실패하면 옛 키도 없다. 상세 불변식·수용 위험은 secrets.md와 dev-guide에 기록한다.
- 한 실행에서 금고를 한 번 읽어 본 실행과 가리기에 같은 값을 쓴다. 부모 app.env 를 바꾸지 않는다. 키가 없거나 읽기 실패면 unavailable 이고 같은 이름의 셸 값으로 대신하지 않는다. probe·버전·which·taskkill·Codex 격리 조회·신뢰 감시·읽기 전용 확인의 보조 자식·다른 두뇌·리뷰 프로필·검사에는 금고 값이 없다. API 직접의 도구 명령은 envAllow=[] 를 유지한다.
- Windows 에서는 Orbit 자신의 출발대 프로세스 메모리(IPC 메시지)를 거쳐 그 두뇌 CLI 의 환경변수로 간다. 출발대 초기 환경에는 키가 없고 Job Object 순서와 실행 코드는 바꾸지 않았다. macOS·Linux 는 모델 자식을 바로 띄운다. 금고 방식은 local 에서만 저장·실행 허용한다(docker·ssh 는 값 전달 경계를 검증하지 않아 거절).
- 삭제를 막는 것은 살아 있는 agents.brain 뿐(retired 제외). review_brain 은 agents.json 의 별도 리뷰 프로필 이름 공간이다. 이력·끝난 대화·진행 중 대화·착수 카드가 삭제를 막지는 않는다. 나중 실행은 없는 두뇌를 HOLD 로 처리하고 착수 카드는 재조회 때 거절한다.
- 이관은 DB 당 한 번: 살아 있는 agents.brain + 끝나지 않은 skill_drafts·observe_template_drafts 의 옛 이름 가운데 누락 행만 원래 프로필로 만든다. fake·지원 종료 종류·안 쓰는 이름은 만들지 않고 사용자 행은 덮어쓰지 않는다. brain.migrate 에 옮긴 이름만 남긴다.

## ORB-200 - 권한 거부 세기 · 권한 넓히기 승인 요청
- `BrainRun.denials?: {tool, count}[]` - 어댑터가 **이미 있는 구조 거부 경로에서만** 센다(`src/brains/denials.ts` `denialTally`): claude `system/permission_denied`·`result.permission_denials` 의 확인된 호출(같은 호출은 한 번) · codex 정확한 읽기 전용 샌드박스 stderr 줄(`apply_patch`) · orbit 도구 결과 `{denied:true}` · fake deny 시나리오(`write`). 모델 글·최종 답·stderr 일반 문장은 세지 않는다.
- **읽기 전용 프로필 실행에서만** 싣는다(쓰기 권한 실행의 거부는 근거가 아니다). 도구 이름은 고정 목록(`DENIAL_TOOLS`, `Set`)에 있을 때만 그대로, 밖이면 `기타`. 종류별 횟수 상한 999, 순서는 코드 포인트.
- 위임은 `runBrain` 바로 뒤(보류 갈래보다 앞)에 `refs.brainFingerprint`(그때 프로필 지문)와 거부가 있으면 `refs.permissionDenials` 를 run 에 남긴다. `brainFingerprint` 정의는 `registry.ts`(delegate 가 다시 내보냄).
- 권한 넓히기 요청(`src/approvals/brain-permission.ts`, 종류 `brain-permission`, 이름 "권한 넓히기")은 이 두 값만 근거로 본다 - `read-only → workspace-write` 하나만, `allowBash`·`allowCommands` 는 안 바꾸고 넓히면 그것들이 같이 열리는 프로필에는 내지 않는다. 상세는 `docs/ORB-200-dev-guide.md`.
- 본문은 늘 8000자 안(R1): 에이전트는 앞 20명(`BODY_AGENTS_MAX`)만 이름으로 적고 "외 M명 - 전부 N명이 이 두뇌를 씁니다"(정확한 총수), 이름·프로젝트 이름은 칸마다 자른다. payload `agentIds` 는 전부(적용 직전 집합 비교), payload JSON 이 64KiB(`PAYLOAD_MAX`)를 넘으면 내지 않는다. 발급이 예외로 실패하면 run 끝 리스너가 감사 `brain.permission.proposal.failed`(대상 = 프로필 이름, detail `{evidenceRunId, code}` - 오류 글 없음)를 남기고 예외는 밖으로 던지지 않는다.
- 어댑터 4개를 고쳤으므로 읽기 전용 확인 지문이 바뀐다 - 기존 확인(proved)은 다시 받아야 한다.
