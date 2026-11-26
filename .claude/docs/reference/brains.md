# 두뇌 칸 · 실행 장소

> 참조 시점: `src/brains/`·`src/exec/` 를 고치거나, 새 두뇌 종류·실행 장소를 붙이거나, 두뇌에게 넘기는 인자·환경·격리·모델 주소를 바꾸거나, 실행 환경(ssh) 시험·연결 확인을 고칠 때
> 갱신 트리거: 두뇌 종류·CLI 판·격리 인자·읽기 전용 확인 증거 모양·실행 장소 규칙·로그인 확인 상한·모델 주소 검사·활동 신호·ssh 서버 고정 열쇠가 바뀔 때, 새 실측(버전·함정)이 생길 때

## 목차
- 개요 · 아키텍처 · 핵심 패턴(자식 환경 · 띄우는 길 · 사용자 도구 · codex 샌드박스 · 사용량·검진 · 로그인 확인 · API 직접 · 모델 주소 · 활동 신호 · 읽기 전용 확인)
- 실행 장소 · ssh 실행 환경 만들기·시험(#431) · 선택 기준 · 의존성 · 변경 시 주의사항
- ORB-195 사용자 프로필·로그인 방식·모델 키 · ORB-200 권한 거부 세기

## 개요
- 스캔 경로: `src/brains/*.ts`(24개), `src/exec/*.ts`(9개), `src/runner/secrets.ts`, `src/web/api/exec.ts`, `test/brains/`, `test/exec/`
- 두뇌 = 일을 맡길 AI CLI·API 하나를 감싼 칸. 종류는 `BRAIN_KINDS = ["claude-code","codex","orbit","fake"]`(`src/brains/types.ts:7`)
- 결과 없는 실행은 HOLD - `mustHold = (r) => r.outcome !== "completed" || r.providerStopped === "unknown"`(`types.ts:112`)
- 실행 장소 = 두뇌·검사가 도는 곳(local·ssh·docker). **격리로 치는 것은 docker 뿐**이다
- 화면·오류 글에서는 두뇌 → 「모델」, 실행 장소 → 「실행 환경」, 건강검진 → 「헬스 체크」로 쓴다(#340, 린트 `test/web/orb340-terms.test.ts`). 코드 이름(`brain*`·`exec*`)과 이 문서는 옛 낱말 그대로. 사람에게 보이는 글은 해요체(#436, `test/web/orb260-tone.test.ts`)

## 아키텍처
```mermaid
graph LR
  caller[위임·요약·진단·스킬 만들기] --> runBrain[registry.ts runBrain]
  runBrain --> env[env.ts brainEnv<br/>childEnv + envAllow]
  runBrain --> act[activityEvents<br/>activity.ts · org/run-activity.ts]
  runBrain --> loc[registerLocationWrapper<br/>exec/wrap.ts]
  loc --> local[local] & ssh[ssh.ts 세션 + ssh-pin.ts] & docker[docker + seal.ts]
  runBrain --> ad[adapterOf kind]
  ad --> claude[claude.ts] & codex[codex.ts] & orbit[orbit.ts + orbit-tools.ts] & fake[fake.ts]
  claude & codex --> stream[stream.ts launchOf · winjob.ts 작업 개체]
```

| 파일 | 책임 |
|------|------|
| `types.ts` | `BrainProfile`(kind·model·cli·envAllow·permission·timeoutSec·inactivitySec·location·options)·`BrainRun`·`BrainProbe`·`BrainEvent`(`activityTool` 칸)·`mustHold`·`CODEX_WEAK_ISOLATION` |
| `registry.ts` | `registerAdapter`·`parseProfile`(화이트리스트, `:51`)·`saveBrain`·`runBrain`(`:273`)·`probeBrain`(`PROBE_TTL_MS` 10분, `:439`)·`probeTicket`·`recordProbe`·`registerLocationWrapper` |
| `env.ts` | `brainEnv`(허용 목록 + envAllow 이름, 일반 차단 및 `subscriptionTokenAllowed`의 Claude Code 한정 예외)·`maskFor` |
| `auth.ts`·`secrets.ts`·`migration.ts` | 로그인 방식 `authOf`·`keyEnvOf`·`keyDestination`·`withBrainKey` / 금고 키 저장·교체·삭제 줄 세우기(`saveBrainWithSecrets`) / 옛 이름 이관(ORB-195) |
| `login.ts`·`detect.ts` | CLI 로그인 확인 `loginCheck`(`LOGIN_LIMITS`, #377) / 첫 세팅의 CLI 감지(저장·모델 호출 없음, ORB-196) |
| `address.ts` | API 직접 모델 주소 검사·공개 표시(#412) |
| `activity.ts` | 도구 이름 → 활동 종류·짧은 대상(`activityTool`, #430) |
| `stream.ts`·`winjob.ts` | 띄우는 길 `launchOf`·`which`, Windows 작업 개체 상자(`openJob`) |
| `claude.ts`·`codex.ts`·`codex-trust.ts` | claude·codex 어댑터, codex 신뢰 목록 변화 감시(`watchCodexTrust`) |
| `orbit.ts`·`orbit-tools.ts` | API 직접 = Messages/OpenAI 호환 API 도구 루프(ORB-33) |
| `readonly-probe.ts`·`denials.ts` | 읽기 전용 확인 시험 / 구조 거부 세기(ORB-200) |
| `operations.ts` | 관측 진단용 빈 폴더 읽기 전용 두뇌(→ [observe.md](observe.md)) |
| `output.ts`·`orb-look.ts` | 공개 출력 가림(`publicBrainRun`)·오브 꾸미기 제안 |

`src/exec/`: `store.ts`(표·입력 검사·`checkedPin`·`sshCopyPin`) · `wrap.ts`(감싸기·`sshBase`·`remoteWords`) · `ssh.ts`(세션) · `seal.ts`(docker `.git` 울타리) · `doctor.ts`(검진·`GIT_NOT_FOUND`) · `ssh-pin.ts`·`ssh-preview.ts`(#431) · `output.ts` · `index.ts`(등록)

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
- 저장 때 거절 글은 몇 번째 칸인지만 말하고 넣은 값·키 이름은 싣지 않는다(#412, `test/web/orb412-config-errors.test.ts`)

### 띄우는 길 (`stream.ts` `launchOf`)
- `.exe`·Windows 밖은 셸 없이 argv 배열 - 한글·공백 인자 가능, 셸 메타·따옴표·WorstFit 글자 금지
- `.cmd`·`.bat` 은 cmd.exe(ASCII 안전 문자만). 둘 다 작업 개체 상자 안
- 지문·검진의 `which` 도 같은 규칙(현재 폴더·확장자 없는 sh 래퍼 제외)

### 사용자 계정 도구를 싣지 않는다 (#41·#42)
- **claude**: 두 모드 모두 `--restricted`(설정 파일의 허용 규칙·훅·env·플러그인 안 읽음)·`--strict-mcp-config`(사용자 MCP 서버 안 실음)·`--tools`(쓰기 = Read·Grep·Glob·Edit·Write, allowBash 면 Bash). 2026-10-15 실측(2.1.300, 구독 로그인 apiKeySource none): 쓰기 모드 도구 5개·MCP 0개
- **codex**: `codexIsolation`(`codex.ts:198`) - 이 판에 있는 apps·plugins·browser·computer 기능을 `--disable` 한 뒤 `codex mcp list --json` 에서 **켜진** 서버만 하나씩 `-c mcp_servers.<이름>.enabled=false`. 다시 읽어 남은 서버가 있거나 못 읽으면 HOLD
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

### 로그인 확인 (#377)
- `loginCheck`(`login.ts:17`)는 `claude auth status`·`codex login status` 를 키 없는 환경으로 한 번 띄운다. 상한은 `LOGIN_LIMITS = { timeoutSec: 10 }`(`login.ts:14`) - 바쁜 PC 실측 claude 1.9~5.5초·codex 2.1~3.4초(2026-11-23)라 예전 3초는 로그인된 CLI 를 "확인하지 못했어요"로 만들었다. 다시 해 보기 대신 넉넉한 한 번
- 상한을 넘기면 `slow: true` 지만 결과는 그대로 **모름(warn)** - 안내 글만 "PC 가 바쁘면 늦을 수 있어요 · 잠시 뒤 다시"로 바뀐다
- 겹친 확인은 **늦게 시작한 쪽이 이긴다**: 검진 캐시(`probeCache` 의 `seq`)와 사람이 누른 마지막 연결 확인(`probeTicket` 의 `seq` → `recordProbe`) 모두 먼저 시작해 늦게 끝난 결과가 새 결과를 덮지 않는다. cli-login 방식은 로그인까지 본 결과만 캐시에 남긴다(설치 검사만 끝난 "통과"를 그 사이 다른 호출이 읽지 않게)
- 시험: `test/brains/orb377-login-slow.test.ts`

### API 직접 두뇌
- `orbit`: 작업공간 안 도구만, 응답 16MB 상한(`MAX_RESPONSE_BYTES`). 키는 그 실행의 OS 금고 스냅샷 또는 env 방식의 envAllow 에 있고 `MODEL_KEY_NAMES` 에 있는 이름 하나에서 읽는다
  - OpenAI 공식 주소는 `max_completion_tokens`·기본 상한 16384
  - 기본 reasoning_effort 로는 도구를 못 쓴다고 그 칸을 짚어 거절하면(gpt-6-luna 실측) 사람이 값을 적지 않았을 때만 그 턴을 `none` 으로 한 번 다시 보낸다(`options.reasoningEffort` 로 적을 수 있음)
  - 요청을 보낸 뒤 그 턴 사용량을 읽기 전에 끝나면(연결 끊김·시간 초과·중단·깨진 응답) 사용량 모름. 공급자가 거절한 4xx·5xx 턴은 처리 안 된 것으로 본다

### 모델 주소 (`address.ts`, #412)
- `options.baseUrl` 은 http(s) 로 시작하는 300자 이하만(`modelAddress`). 사용자 정보(`user:pass@` - 빈 `@` 도 원문으로 다시 봄)·비어 있지 않은 질의(`?…`)·조각(`#…`)이 있으면 저장 거절(빈 `?`·`#` 은 통과)(`hasModelAddressSecrets`) - API 키는 시크릿 저장소로
- 검사는 **새로 받는 입력에만**(`parseProfile` → `readProfile(v, false)`, `registry.ts:55`). 저장된 옛 줄은 `readProfile(…, true)` 로 읽어 목록·읽기가 던지지 않게 하고, 실행 검사는 저장된 주소로 `orbit.ts` 가 같은 규칙으로 한다
- 공개 응답은 `publicBrainProfile` 로 질의·사용자 정보를 뗀 `origin + pathname` 만 보이고 `baseUrlWarning: "query" | "hidden"` 을 붙인다. 화면이 그 표시값을 그대로 돌려보내면 `keepDisplayedAddress`(`saveBrain` 의 `preserveDisplayedAddress`)가 서버에 저장된 원래 값을 지킨다 - 키 목적지(`keyDestination`)도 그 값으로 비교
- 화면 편집기도 같은 검사를 쓴다(`ui/src/lib/brains.ts`). 시험 `test/web/orb412-brain-address.test.ts`

### 활동 신호 (`activity.ts`, #430)
- 어댑터는 도구 이벤트에 `activityTool: { kind: "read"|"write"|"command"|"tool", target }` 을 붙인다. 대상은 **전용 칸**(파일 경로 필드)의 마지막 이름만, 80자·안전 글자·가림 전후가 같을 때만. 명령·다른 도구의 인자는 대상이 될 수 없다
```ts
// src/brains/activity.ts - 경로 전체를 먼저 보고 basename 을 뗀다. URL·대입·자유 글 모양은 버린다
const parts = /^(?:[A-Za-z]:)?[\p{L}\p{N}._/\\ -]{1,4096}$/u.test(path) ? path.split(/[\\/]/) : [];
```
- `runBrain` 이 `activityEvents`(`registry.ts:253`)로 원래 `onEvent` 를 감싸, 도는 중인 `delegate` run 과 관측 진단 run 만 `recordRunActivity`(`src/org/run-activity.ts`)에 남긴다. 기록 실패는 삼킨다 - 표시 신호가 모델 실행 결과를 바꾸지 않는다
- `output.ts` 는 가림 뒤 대상이 바뀌면 `target: null`. 개발용 fake 의 `steps` 시나리오가 읽기 이벤트를 흘린다(`options.intervalMs`·`steps`)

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
- 어댑터 소스를 고치면(#430 활동 신호 포함) 지문이 바뀌어 기존 증명은 다시 받아야 한다

## 실행 장소 (`src/exec/`, #33·#41)
- 감싸개: `registerCheckWrapper`·`registerLocationWrapper`(두뇌 쪽은 start·stage·wrap·finish). 둘 다 Promise(docker 봉인이 git 목록을 읽는다). 장소 이름 검사·검진(`doctor.ts`)
- 두뇌가 도는 곳은 두뇌 프로필의 `location`, 검사 자리는 프로젝트의 장소

| 장소 | 규칙 |
|------|------|
| local | 무인 실행을 열지 않는다 - 적용된 "무인 로컬 실행 허용" 카드만 예외(D-024, 화면 이름 「이 PC 무인 실행 허용」 `src/approvals/kinds.ts:10`). 이 카드는 D-009 의 의도적 예외(2026-10-15 사용자 확인)로 **격리 보장이 아니다**. 아니면 자동 검사 wake `skipped(no_isolated_executor)`, 자동 집기→autoStart 위임 wake `done`(outcome `held:hold`)·run `held`(`admission:no_isolated_executor`)·`delegate.held` 알림. 둘 다 코드·모델을 실행하지 않고 알리며, 위임은 조건이 풀리면 다시 집는다. **착수 카드로 시작한 위임의 후보 검사도 같은 조건**을 검사 직전에 본다(없으면 `held` · `admission:no_isolated_executor` + 알림, 입장은 안 막음, #145) |
| docker | `.git` 울타리(`seal.ts`: 넘기기 전 gitdir 한 줄 파일만, 끝난 뒤 그대로인지 - `.git` 이 아예 없는 빈 작업공간은 두뇌만 받고 끝난 뒤 새로 생겼으면 불신). 이름 붙인 컨테이너를 끝나면 지움. 엔진은 늘 `--context`(없으면 default, 원격 엔진 context 는 HOLD - 이름 있는 파이프는 `\\.\pipe` 만 이 PC). 검사는 늘 `--network none`, 두뇌만 `brainNetwork: bridge` 를 켤 수 있음(모델 키 이름만 `-e`, 목록·검진·감사에 보임). 지시 파일은 그 파일만 든 폴더를 `/orbit-q` 로 읽기 전용. context 엔진 확인은 `CheckWrap.prepare`(비동기, 감싸개를 고른 트랜잭션 밖, #59) |
| ssh | 세션(`ssh.ts`): 원격 base 확인 → 원격 worktree → 지시 파일 stdin(새 0700 폴더 안 `dd`) → 두뇌 → 패치 받아 후보 index 로 → 원격 정리. 앞머리는 늘 BatchMode·`ForwardAgent=no`·`ForwardX11=no`·`ClearAllForwardings=yes`(`sshBase`, `wrap.ts:46`). 서버 열쇠를 고정한 장소면 그 앞에 `prepareSshPin` 인자가 붙는다(아래). 무인 실행을 열지 않는다 |

- ssh worktree 자리는 만들기 전에 비어 있어야 한다 - 이미 있으면 쓰지도 지우지도 않는 HOLD. 이 확인은 자리를 예약하지 않는다(그 경쟁은 remoteRoot 에 쓸 수 있는 원격 사용자 = 이미 저장소를 맘대로 할 수 있는 쪽으로 보고 막지 않음). 만들기가 장소 고장으로 끝나면 이번 run 이 만든 것은 지우되 `cleaned=false`(ssh 를 끊어도 원격 git 은 계속 돌 수 있다, #60)
- 위임은 따로 알 것 없이 `runBrain` 으로 이 길을 탄다 - 고장·무응답은 장소 고장, base 없음·패치 상한은 사람이 볼 HOLD
- 검진(`doctorLocation`)의 `unreachable: true` = 엔진·서버에 닿지 못함(docker 데몬·ssh 이름 풀기·포트·시간 초과). 권한 거절·지문 다름은 닿은 것이라 붙지 않는다. docker 데몬 판정은 "connect 실패·refused·timed out" 문장으로만 하고 permission denied 는 빼고 본다
- 남은 한계: 두뇌 검진은 이 PC 의 CLI 를 본다(원격·이미지 안 CLI 는 실행 때 확인) · 고정 열쇠 없는 ssh 장소는 `SSH_AUTH_SOCK` 을 넘기지 않음(Windows 는 기본 agent 파이프로 됨) - 고정 열쇠 장소는 `IdentityAgent=<SSH_AUTH_SOCK>` 를 절대 경로·공백 없을 때만 인자로 붙인다 · `.git` 없는 빈 작업공간은 ssh 에서 HOLD · 원격 docker 엔진은 안 씀(docker cp 길 없음) · 구독 로그인(파일 자격 증명)은 컨테이너 안에 없음. 금고 키 방식은 local 에서만 허용

### ssh 실행 환경 만들기·시험 (#431)
- 두 길: (1) 같은 프로젝트의 **모니터링에서 이미 확인한 SSH 서버**를 고름(`sourceId`·`projectId`·`remoteRoot`) - 비밀번호 인증 서버·확인 대기·지문 바뀜(`host-changed`)·보관 프로젝트는 HOLD. (2) 주소를 직접 넣고 `POST /api/exec-locations/ssh-host` 로 받은 지문을 사람이 대조해 `fingerprint` 로 보냄 - 서버가 다시 받아 다르면 HOLD(`fingerprint-mismatch`). 둘 다 전체 owner
- 확인한 열쇠는 `exec_locations.ssh_pin`(`{key, fingerprint, identityFile?}`, ed25519 만, `checkedPin` 이 키·지문 일치를 다시 계산)에 남고, 그 장소의 doctor·세션·시험은 `prepareSshPin`(`ssh-pin.ts:12`)이 만든 임시 `known_hosts` 하나로 `StrictHostKeyChecking=yes`·`HostKeyAlias=orbit-exec`·`GlobalKnownHostsFile=none`·`UpdateHostKeys=no`·`ControlMaster=no` 등을 박는다. 고정 장소에서 지문이 다르면 "모니터링에서 서버를 확인하고 실행 환경을 다시 만들어 주세요"
- 시험 `POST /api/exec-locations/ssh-preview` → `previewSshLocation`(`ssh-preview.ts:16`): 원격 `git -C <remoteRoot> -c core.fsmonitor=false -c core.hooksPath=/dev/null rev-parse --git-dir` → 이 PC 저장소가 하나면 그 HEAD 를 원격 `cat-file -t` 로 찾는다(`hasCommit`)
- **127 구분**: 원격 셸이 git 을 못 찾으면 종료 코드 127(`GIT_NOT_FOUND`, `doctor.ts:52`) → `gitMissing`("서버에서 git 을 찾지 못했어요 - 설치·ssh 셸의 PATH 확인"). 경로 틀림·저장소 없음은 그 밖의 실패. 보내는 명령은 그대로이고 종료 코드만 더 읽는다(doctor 도 같은 이유)
- **방금 통과한 시험 잇기**: 시험 결과는 서버 메모리(`commitPreviews`, owner 한 사람당 하나)에 설정·열쇠·프로젝트 해시로 묶여 `PREVIEW_KEEP_MS` 10분 남는다. 저장할 때 같은 묶음이고 이 PC HEAD 가 시험 때와 같으면 목록을 「확인 전」 대신 확인됨(`rememberLocationDoctor`)으로, commit 없음이었으면 `commitMissing`. 근거는 서버 기록뿐(화면 값은 안 봄). 기한은 App 시계, 거꾸로 가면 지난 것
- 시험: `test/exec/md8-exec-addendum.test.ts`

## 선택 기준
- **무인(사람 없는) 실행이 필요할 때** → docker(격리). ssh·local 은 사람이 누른 실행만, local 무인은 적용된 D-024 카드가 있을 때만
- **원격 서버에서 모델만 돌려야 할 때** → ssh. 검사는 이 PC 에서 돌아 격리가 아니다(`SSH_NOT_ISOLATED`). 모니터링에서 서버를 이미 확인했으면 그 서버를 골라 열쇠를 복사하고, 아니면 지문을 직접 대조한다
- **모델 키를 넘길 때** → local 이면 vault-key(금고 스냅샷), docker 면 env 방식 envAllow + `brainNetwork: bridge`, ssh·docker 에 vault-key 는 거절
- **CLI 로그인 상태가 "모름"일 때** → 실패로 바꾸지 말고 warn 그대로. 상한을 줄이거나 다시 해 보기 고리를 넣지 않는다(#377)
- **주소를 다룰 때** → 새 입력은 `parseProfile`(거절), 저장된 줄은 `readProfile(…, true)`, 응답은 `publicBrainProfile`. 셋을 섞지 않는다

## 의존성 & 관계
- 두뇌를 부르는 쪽: `delegate/`(위임), `skills/`(요약·만들기·시험·채점), `observe/`(진단), `brains/orb-look.ts`. 모두 `runBrain` 하나로
- 활동 기록은 `org/run-activity.ts`·`core/activity-types.ts`, 화면 API 는 `web/api/activity.ts`(#430)
- ssh 실행 환경의 서버 선택은 `observe/` 의 소스(`hostKey`)를 `web/api/exec.ts` 가 읽는다 - `exec/` 는 `observe/` 를 import 하지 않는다
- 시간 초과·중단 때 트리 끊기 `killTree`(러너·두뇌 공용, 띄우고 기다리지 않음 - [runner.md](runner.md) #59)
- 예산 입장 검사·원장은 `budget/`(hooks `REQUIRED_ADMISSIONS`)

## 변경 시 주의사항
- NEVER 두뇌 인자에 승인 우회 플래그(승인 우회 옵션 등)를 붙이지 않는다
- NEVER 확인 못 한 실행 장소를 격리로 치지 않는다 - docker 는 넘기기 전·끝난 뒤 `.git` 울타리가 깨지면 결과를 믿지 않고, ssh·local 은 무인 실행을 열지 않는다
- NEVER 착수 카드 위임의 후보 커밋 검사를 무인 실행 조건(격리 실행 장소 또는 적용된 "무인 로컬 실행 허용" 카드) 확인 없이 돌리지 않는다 - 검사 직전에 `stage: "check"` 로 다시 묻고 없으면 `held`(`admission:no_isolated_executor`)·알림. 입장(두뇌 실행)은 사람이 승인했으니 막지 않는다. ESTOP 은 사람이 시작한 위임의 새 시작과 후보 검사 직전도 막는다(사람이 직접 누른 검사·리뷰는 대상 아님, #145)
- NEVER 사용자 MCP 서버·플러그인·앱을 두뇌에 싣지 않는다 - 끄는 것을 확인 못 하면 실행하지 않는다(공개 경계표에 적힌 약속)
- NEVER 호스트·Orbit 인증 토큰을 두뇌 자식에 넘기지 않는다. 모델 키는 `MODEL_KEY_NAMES` + 프로필 `envAllow` 또는 그 실행의 금고 스냅샷으로만
- NEVER 결과 없는 실행·`providerStopped: "unknown"` 을 완료로 보지 않는다(`mustHold`)
- NEVER 모델 주소에 사용자 정보·질의·조각을 받아 저장하거나, 공개 응답에 원래 주소를 싣지 않는다(#412)
- NEVER 활동 신호에 명령 인자·URL·가림 전 글을 대상으로 싣지 않는다 - 전용 경로 칸의 마지막 이름만(#430)
- NEVER 고정 열쇠 ssh 장소에서 사용자 `known_hosts`·`StrictHostKeyChecking=no` 로 물러서지 않는다 - 지문이 다르면 다시 확인으로 보낸다(#431)
- 자주 하는 실수: codex 의 꺼진 플러그인 서버까지 끄기(설정 거절), 버전 글자만으로 지문 캐시(래퍼 대상 바뀜을 놓침), 로그인 확인 상한을 다시 줄이기(바쁜 PC 에서 로그인된 CLI 가 "모름"), 127 을 "경로 틀림"으로 말하기

## ORB-195 - 사용자 프로필·로그인 방식·모델 키

- 실제 사용자 종류는 Claude Code(`claude-code`)·Codex(`codex`)·API 직접(`orbit`). 코드의 고정 내장 프로필 목록은 없다. 모두 brains 표의 사용자 행이고 builtin 은 false 다.
- 개발 모드는 실행 환경 `ORBIT_DEV=1`로만 켠다(기본 꺼짐). 이때만 저장 없는 fake 및 사용자 fake 프로필을 보고·고르고·실행한다. 웹·API·DB 로 켜지 않는다. 지원 종료된 옛 종류는 목록에서 unsupported=true 로 표시하고 실행은 unavailable(HOLD).
- (ORB-208) 옛 판의 내장 두뇌 이름(지금은 hermes 하나, `registry.ts` `retiredBrainName`)은 이관되지 않아 등록부에 줄이 없다 - 에이전트가 그 이름을 가리키고 같은 이름의 줄이 없으면 `GET /api/agents/:id` 가 `brainRetired: true` 를 싣고(`brainRetired(app, name)`), 화면은 "못 찾음" 대신 `UNSUPPORTED_BRAIN`("더 지원하지 않는 종류의 모델이에요 - 모델을 다시 골라 주세요", `ui/src/lib/brains.ts:83`)을 보인다. 실행·건강검진은 그대로 막힌다.
- auth.mode: cli-login(Claude·Codex만), vault-key(세 종류), env(옛 이름 허락). 옛 행은 envAllow 에 모델 이름이 있으면 env, 없으면 CLI 종류는 cli-login, API 직접은 env 로 읽는다.
- cli-login 은 저장 시 envAllow 의 모델 키·로그인 토큰 이름을 거절하고 실행 때도 뺀다. 로그인은 해당 CLI 에서 사용자가 직접 한다. 상태 읽기는 키 없는 비동기 명령과 10초 상한(`LOGIN_LIMITS`, #377 - 예전 3초)으로 세 상태만 반환하고 개인 정보·원문은 남기지 않는다. 기존 검진 캐시는 앱·프로필별 10분이며 키 존재는 캐시하지 않는다.
- vault-key: Claude 는 ANTHROPIC_API_KEY, Codex 는 CODEX_API_KEY, API 직접은 api 에 따라 ANTHROPIC_API_KEY 또는 OPENAI_API_KEY. 사용자가 이름을 바꿀 수 없고 구독 토큰 이름은 거절한다.
- Codex 근거: [공식 환경변수 문서](https://learn.chatgpt.com/docs/config-file/environment-variables#authentication-and-network)는 CODEX_API_KEY 를 비대화형 exec/review 용으로 설명한다. 설치 CLI 의 help 도 확인했다. 진짜 키로 인증 성공은 **미확인**이다. 모델 제안은 Claude 네 가지가 한 상수에 있고 Codex·API 직접은 빈 목록이다. 제안 밖 모델도 기존 MODEL 모양에 맞으면 받는다.
- 값은 brain/<이름>/api-key/<24자리 nonce> 금고 항목에만, DB는 key_ref만 둔다. 키 목적지의 일곱 칸(kind·auth.mode·keyEnvOf의 고정 이름·cli·location·options.api·options.baseUrl)이 바뀌면 같은 쓰기 트랜잭션에서 참조를 분리하고 그 ref만 지운다. orbit의 api 생략은 anthropic, 다른 종류의 api·baseUrl은 null로 정규화한다. API·CLI의 saveBrainWithSecrets/deleteBrainWithSecrets는 선행 삭제 실패 시 기존 설정·참조를 유지하며 낮은 동기 함수도 우회를 거절한다. 키 교체는 옛 ref 삭제 뒤 새 ref 예약·쓰기 순서여서 쓰기 실패하면 옛 키도 없다. 표시용 주소를 돌려받은 편집은 `keepDisplayedAddress` 뒤의 주소로 목적지를 비교한다(#412). 상세 불변식·수용 위험은 secrets.md와 dev-guide에 기록한다.
- 한 실행에서 금고를 한 번 읽어 본 실행과 가리기에 같은 값을 쓴다. 부모 app.env 를 바꾸지 않는다. 키가 없거나 읽기 실패면 unavailable 이고 같은 이름의 셸 값으로 대신하지 않는다. probe·버전·which·taskkill·Codex 격리 조회·신뢰 감시·읽기 전용 확인의 보조 자식·다른 두뇌·리뷰 프로필·검사에는 금고 값이 없다. API 직접의 도구 명령은 envAllow=[] 를 유지한다.
- Windows 에서는 Orbit 자신의 출발대 프로세스 메모리(IPC 메시지)를 거쳐 그 두뇌 CLI 의 환경변수로 간다. 출발대 초기 환경에는 키가 없고 Job Object 순서와 실행 코드는 바꾸지 않았다. macOS·Linux 는 모델 자식을 바로 띄운다. 금고 방식은 local 에서만 저장·실행 허용한다(docker·ssh 는 값 전달 경계를 검증하지 않아 거절).
- 삭제를 막는 것은 살아 있는 agents.brain 뿐(retired 제외). review_brain 은 agents.json 의 별도 리뷰 프로필 이름 공간이다. 이력·끝난 대화·진행 중 대화·착수 카드가 삭제를 막지는 않는다. 나중 실행은 없는 두뇌를 HOLD 로 처리하고 착수 카드는 재조회 때 거절한다.
- 이관은 DB 당 한 번: 살아 있는 agents.brain + 끝나지 않은 skill_drafts·observe_template_drafts 의 옛 이름 가운데 누락 행만 원래 프로필로 만든다. fake·지원 종료 종류·안 쓰는 이름은 만들지 않고 사용자 행은 덮어쓰지 않는다. brain.migrate 에 옮긴 이름만 남긴다.

## ORB-200 - 권한 거부 세기 · 권한 넓히기 승인 요청
- `BrainRun.denials?: {tool, count}[]` - 어댑터가 **이미 있는 구조 거부 경로에서만** 센다(`src/brains/denials.ts` `denialTally`): claude `system/permission_denied`·`result.permission_denials` 의 확인된 호출(같은 호출은 한 번) · codex 정확한 읽기 전용 샌드박스 stderr 줄(`apply_patch`) · orbit 도구 결과 `{denied:true}` · fake deny 시나리오(`write`). 모델 글·최종 답·stderr 일반 문장은 세지 않는다.
- **읽기 전용 프로필 실행에서만** 싣는다(쓰기 권한 실행의 거부는 근거가 아니다). 도구 이름은 고정 목록(`DENIAL_TOOLS`, `Set`)에 있을 때만 그대로, 밖이면 `기타`. 종류별 횟수 상한 999(`MAX_DENIAL_COUNT`), 순서는 코드 포인트.
- 위임은 `runBrain` 바로 뒤(보류 갈래보다 앞)에 `refs.brainFingerprint`(그때 프로필 지문)와 거부가 있으면 `refs.permissionDenials` 를 run 에 남긴다. `brainFingerprint` 정의는 `registry.ts`(delegate 가 다시 내보냄).
- 권한 넓히기 요청(`src/approvals/brain-permission.ts`, 종류 `brain-permission`, 이름 "권한 넓히기")은 이 두 값만 근거로 본다 - `read-only → workspace-write` 하나만, `allowBash`·`allowCommands` 는 안 바꾸고 넓히면 그것들이 같이 열리는 프로필에는 내지 않는다. 상세는 `docs/ORB-200-dev-guide.md`.
- 본문은 늘 8000자 안(R1): 에이전트는 앞 20명(`BODY_AGENTS_MAX`)만 이름으로 적고 "외 M명 - 전부 N명이 이 모델을 써요"(정확한 총수), 이름·프로젝트 이름은 칸마다 자른다. 이슈 제목은 공용 Orbit 인증 가림(`maskOrbitAuth`, `src/core/auth-secrets.ts`, #413)을 거친다. payload `agentIds` 는 전부(적용 직전 집합 비교), payload JSON 이 64KiB(`PAYLOAD_MAX`)를 넘으면 내지 않는다. 발급이 예외로 실패하면 run 끝 리스너가 감사 `brain.permission.proposal.failed`(대상 = 프로필 이름, detail `{evidenceRunId, code}` - 오류 글 없음)를 남기고 예외는 밖으로 던지지 않는다.
- 어댑터 4개를 고쳤으므로 읽기 전용 확인 지문이 바뀐다 - 기존 확인(proved)은 다시 받아야 한다.
