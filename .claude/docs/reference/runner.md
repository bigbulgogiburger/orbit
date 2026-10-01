# 검사 러너

> 참조 시점: `src/runner/`·`src/cli/`·`.orbit/policy.json` 을 고치거나, 영수증·정책·비밀·AI 리뷰 규칙을 쓰는 이슈(ORB-6·12·14·15)를 만들 때
> 갱신 트리거: 정책 파일 모양·영수증 채우는 법·상태 판정·환경변수 허용 목록·에이전트 프로파일(`agents.json`)·AI 리뷰 답 약속이 바뀔 때

## 개요
- 스캔 경로: `src/runner/*.ts`, `src/cli/*.ts`, `bin/orbit.mjs`, `.orbit/policy.json`, `docs/ORB-3-dev-guide.md`, `docs/ORB-13-dev-guide.md`
- 하는 일: 승인한 repo 의 확정한 **head 커밋**을 임시 worktree 에 꺼내 정책대로 `typecheck → test` 를 직접 돌리고, 계약 `CheckReceipt` 한 장을 `<git 공통 폴더>/orbit/receipts/` 에 남긴다. 영수증 판정·유효기간은 계약(`judgeEvidence`·`freshnessOf`)이 한다 — 러너는 계약 파일을 고치지 않는다.
- AI 리뷰(ORB-13): 고정 diff(base→head)를 내 PC 의 에이전트 CLI 에게 **읽기만** 시키고 계약 `AiReview` 한 장을 `<git 공통 폴더>/orbit/reviews/` 에 남긴다. 에이전트에게 저장소를 주지 않는다(아래 "AI 리뷰")
- 실행: `npm run orbit -- check run` · `npm run orbit -- review run --agent <이름>` (= `node bin/orbit.mjs`, 타입 지우기만으로 `src/cli/run.ts` 실행, tsx 불필요)

## 아키텍처
```mermaid
graph LR
  main[cli/main.ts] --> check[check.ts]
  main --> status[status.ts]
  check --> ctx[context.ts] --> repos[repos.ts]
  check --> policy[policy.ts]
  check --> tap[tap.ts]
  check --> sec[secrets.ts]
  check --> store[store.ts]
  check --> proc[proc.ts]
  main --> review[review.ts]
  review --> agents[agents.ts]
  review --> rparse[review-parse.ts]
  review --> proc
  review --> ctx
  review --> store
  main --> rstatus[review-status.ts]
  status --> J[contract: judgeEvidence · freshnessOf]
  rstatus --> J
  check --> J
```

| 파일 | 책임 |
|------|------|
| `git.ts` | `git` 을 셸 없이 인자 배열로 실행(허용 목록 환경 + `core.fsmonitor=false`), 루트 커밋·tree·blob·patch-id·원격 주소(자격 정보 제거)·기본 base |
| `links.ts` | 연결(junction) 전부 끊기(`removeLinks`)·연결한 폴더의 전후 지문(`snapshotDir`·`diffSnapshots`) |
| `home.ts` | 설정 폴더: `ORBIT_HOME` > `%APPDATA%\orbit` > `$XDG_CONFIG_HOME/orbit` > `~/.config/orbit` |
| `repos.ts` | 승인 repo 목록(`config.json`). 승인 안 된 repo 에서는 명령을 안 돌린다 |
| `policy.ts` | `parsePolicy`(엄격) · `resolvePolicy`: **사용자 고정본 > base 커밋의 `.orbit/policy.json`**, head 는 안 읽음 |
| `tap.ts` | TAP 요약 해석: `tests = pass+fail+cancelled+skipped+todo`, 요약 없음·중복·불일치 → 읽지 못함 |
| `secrets.ts` | 환경변수 허용 목록·비밀 이름 거름·값 가리기·`readSecret`(`ORBIT_` 이름만) |
| `store.ts` | `receipts/`·`reviews/`·`changes/`·`logs/`, 쓰기 전 계약 검사기로 검증(`saveReview`·`loadReviews` 는 깨진 파일을 숨기지 않고 `invalid` 로 알림) |
| `context.ts` | 저장소·head·base·승인 항목을 읽어 `RepoContext`, 계약 `Current` 만들기, `resolvePolicyFor`(기본 base 를 못 찾았는데 정책이 base 에서 오면 `NO_BASE` 로 거절) |
| `check.ts` | `runCheck`: worktree → 실행 → 낯선 파일 → 영수증 → 정리 |
| `status.ts` | `statusOf`: 통과/보류/실패/미검증/미실행/오래됨 |
| `proc.ts` | 셸 명령 실행: 제한 시간·출력 상한·프로세스 트리 종료(`runCommand`). 검사와 AI 리뷰가 같이 씀 |
| `change.ts` | `changeOf(ctx)`: 영수증·리뷰가 가리킬 최소 변경 기록(id = 루트·base·head tree) |
| `agents.ts` | 에이전트 프로파일: `agents.json` 엄격 검사(안전 문자 화이트리스트)·내장 `codex`·`claude`·명령줄 만들기 |
| `review-parse.ts` | 고정 지침·`prompt.md` 만들기·지침 지문·에이전트 답 해석(JSON 하나만) |
| `review.ts` | `runReview`: 컨텍스트 → diff → 빈 임시 폴더 → 에이전트 → 해석 → `AiReview` 기록 |
| `review-status.ts` | `reviewStatusOf`: 지적/지적 없음(승인 아님)/미실행/실패·중단/오래됨 |

## 핵심 패턴
영수증 결과는 기본 `"failed"` 이고, 증거가 명시적으로 갖춰질 때만 `"passed"` 가 된다(D8 이 이 줄을 바꿔 테스트가 잡는지 본다):
```ts
// src/runner/check.ts
let result: CheckReceipt["result"] = "failed";
if (executed.length === 0) result = "not-run";
else if (!failedEvidence && insufficient) result = "unknown";
else if (!failedEvidence && !insufficient) result = "passed";
```
- `failed`: 명령 실패·시간 초과 / 실패 테스트 / 가려진 실패(종료 코드 0 인데 실패) / 낯선 파일
- `unknown`(미검증): 모두 0 으로 끝났지만 TAP 을 못 읽었거나 최소 실행 수 미달·건너뜀 초과(E1)
- `not-run`: 어느 명령도 실행되지 못함. 영수증이 아예 없으면 `status` 가 `NOT_RUN`
- `runner.identityVerified` = 검사 **전과 후** 모두 임시 worktree 의 HEAD 커밋·tree 가 영수증과 같음. 검사 중 `git reset`·커밋으로 바뀌면 false + 낯선 파일 목록에 `(검사 중 HEAD 가 바뀜…)` (자기 신고, OS 계정 방어 아님)
- TAP 요약은 **원본 stdout** 으로 해석하고 저장(로그·`report.sha256`)만 값 가리기를 거친다 — 숫자 비밀 값(`SESSION_TOKEN_TTL=3600`)이 `# tests 3600` 을 `***` 로 바꿔 정상 검사를 거짓 미검증으로 만들지 않게. **원본에서 파생한 문장(해석 실패 사유 `tap.reason`)도 저장 전에 가린다** — 새로 원본에서 문장을 만들어 저장할 때는 반드시 `mask()` 를 거친다
- TAP 출력이 상한(기본 16MB)을 넘어 잘렸으면 읽지 못한 것으로 친다(앞쪽 통과 요약을 위조하고 뒤쪽 실패 요약을 밀어내는 길 차단). 안내 줄(`> test`)이 앞에 있어도 첫 `TAP version N` 줄부터 읽는다

## AI 리뷰 (ORB-13)
읽기 전용을 **플래그가 아니라 구조로** 보장한다 — 에이전트에게 저장소를 주지 않고, 답은 읽기만 하고 실행하지 않는다:
```ts
// src/runner/review.ts — 에이전트는 빈 임시 폴더에서 prompt.md 한 장만 본다
let status: AiReview["status"] = "failed";   // D9 가 이 기본값을 succeeded 로 바꿔 해석 실패 테스트가 잡는지 본다
const dir = mkdtempSync(join(tmpdir(), "orbit-review-"));
writeFileSync(join(dir, "prompt.md"), buildPrompt(diff));
const r = await runCommand(commandLine, dir, env /* childEnv + 프로파일이 적은 이름만 */, profile.timeoutSec, maxBytes);
const parsed = parseReviewOutput(r.stdout);   // {"findings":[{"required":bool,"text":str}]} 하나만. 못 읽으면 failed
```
- 상태: `succeeded`(지적 있음/없음)·`failed`(비정상 종료·출력 상한·해석 실패)·`aborted`(시간 초과)·`not-run`(CLI 없음·빈 diff·너무 큰 diff). 사유는 `notRunReason`. **어느 것도 "지적 없음"으로 보지 않는다**
- 지문: `diffFingerprint` = 고정 diff(`--binary --full-index --no-ext-diff --no-textconv`)의 sha256, `instructionsFingerprint` = 지침 + 프로파일(이름·cli·argv·model)의 sha256. 바뀌면 지적·무지적 모두 오래됨. **오래됨 기준은 tree·diff 지문·지침 지문뿐**이다 — 같은 diff 에서 base 커밋이 옮겨지거나 amend 되어도, 시간 제한·환경변수 이름이 바뀌어도 오래됨이 아니다(계약 `freshnessOf` 와 같다)
- 상태 선택: 맞는(오래되지 않은) 리뷰 중 **성공한 최신**이 우선 — 나중의 실패가 앞의 유효한 성공을 가리지 않는다(계약 `aiOk` 와 같은 기준). 라벨에 통과·승인됨 말이 없고 지적 없음은 `[지적 없음 · 승인 아님]`
- 에이전트 지정: `<설정 폴더>/agents.json`(+ 내장 `codex`·`claude`, 같은 이름은 설정이 이김). 명령줄 조각은 `[A-Za-z0-9_@+=:,./\\ -]` 만 허용하고 cli 는 이름 또는 절대 경로. 부모 환경은 `childEnv` 허용 목록만, 인증 키는 프로파일 `env` 에 이름을 적어야 간다(저장할 땐 가림)
- 답 해석은 같은 객체에 같은 키가 두 번 나오면(`{"findings":[필수…],"findings":[]}`) 읽지 못한 답이다 — `JSON.parse` 는 뒤 값만 남겨 앞의 필수 지적이 조용히 사라진다
- 종료 코드: `review run` 0 = 끝나 기록됨(지적 유무 무관) · 1 = 안 끝남, `review status` 0 = 최신 리뷰가 지적 없음일 때만, 2 = 시작 못 함, 64 = 사용법. AI 가 쓴 글은 터미널에 낼 때 제어 문자를 지운다

## 의존성 & 관계
- 종료 코드: 0 통과 · 1 통과 아님 · 2 실행·발행 못 함(거절) · 64 사용법
- 정책 명령은 셸로 실행한다(Windows 의 `npm.cmd`). 샌드박스가 아니다 — 같은 OS 사용자 권한. 그래서 ① 승인한 repo 만 ② 정책은 head 가 아닌 base·고정본 ③ 외부 PR 코드는 돌리지 않는다(격리는 ORB-12)
- 임시 책상: `git worktree add --detach`(훅 끔) + 정책 `borrow` 폴더(`node_modules`)를 junction 으로 연결. 끝나면 worktree **전체를 훑어 모든 연결(검사 대상이 이름을 바꾼 것 포함)을 먼저 끊고** 지운다. **연결을 하나라도 못 끊었으면 아무것도 재귀 삭제하지 않고** 남기며 notes 로 알린다(원본 폴더 보호). 정리 실패는 예외가 아니라 notes(`정리 못 함: …`)다
- 연결한 폴더는 막을 수 없어서 **전후 파일 지문(경로·크기·시각, 최상위 도구 캐시 폴더 `TOOL_CACHE_DIRS` = `.cache`·`.vite`·`.vite-temp`·`.tmp`·`.turbo`·`.parcel-cache` 제외)을 비교**하고, 바뀌었으면 낯선 파일로 적고 `failed` 로 만든다(복구는 못 한다). 서브모듈 변경은 `git status --ignore-submodules=none` 으로 head 의 `ignore = all` 을 무시하고 잡는다
- 영수증은 **마지막에** 확정한다: 변경 기록 → 로그 → 영수증 순서라 로그 저장이 실패하면 통과 영수증이 남지 않는다
- 뒤 이슈: ORB-6 이 `changes/`·결정 기록을 같은 서랍(`.git/orbit`)에 쓴다 / ORB-15 가 영수증 목록을 `judgeMergeGate` 에 넣는다

## 변경 시 주의사항
- NEVER AI 리뷰 에이전트에게 저장소(작업 폴더·`.git`)·부모의 토큰 환경변수를 주지 않는다 — 빈 임시 폴더 + `prompt.md` 한 장 + 허용 목록 환경
- NEVER 러너가 부르는 `git diff` 에서 `--no-ext-diff --no-textconv` 를 빼지 않는다 — `patchIdOf`(readContext 가 부름)·`diffOf` 모두. 저장소 설정의 `diff.external`·`diff.<드라이버>.textconv` 프로그램이 리뷰·검사 준비 중에 실행된다(`review-hardening.test.ts` 가 대조까지 막는다)
- NEVER 값 가리기를 원문 문자열 치환만으로 하지 않는다 — 에이전트 답이 JSON 이라 값의 JSON 이스케이프 모양(`"` → `\"`, 중첩될수록 백슬래시가 불어난다)이 로그·중첩 지적에 남는다. `maskSecrets` 가 8겹까지 변형을 가린다(깊은 겹의 폭주만 `max(1MiB, 값 길이×4)` 상한으로 막고, 0~2겹은 값이 길어도 버리지 않는다) — 9겹 이상 중첩은 일부러 짜야 나오는 우회라 한계다
- NEVER 시간 제한 처리를 `close` 이벤트만 기다리게 되돌리지 않는다 — 부모가 먼저 끝나고 자식이 파이프를 쥐면 영원히 안 돌아온다. `KILL_GRACE_MS` 뒤 파이프를 끊고 반환한다(`proc.test.ts`)
- NEVER AI 출력(지적 텍스트의 명령·패치)을 실행·적용하지 않는다 — 문자열로만 저장하고, 터미널에 낼 때 제어 문자를 지운다
- NEVER 읽지 못한 AI 답·미실행·너무 큰 diff 를 "지적 없음"으로 기록하지 않는다 — `failed`·`not-run` 이다. 새 상태 경로를 만들 때 기본값은 `failed` 다
- NEVER `agents.json` 조각에 셸 메타문자·따옴표를 허용하지 않는다(웹·이슈 글이 명령에 끼는 길). 한 줄도 바깥 글로 명령줄을 만들지 않는다
- NEVER 정책을 head 에서 읽지 않는다 — `resolvePolicy` 는 base blob·고정본만. 읽은 쪽이 틀렸으면 다른 쪽으로 넘어가지 않고 닫힌 채로 실패(`BAD_POLICY`)
- NEVER 검사 자식 프로세스에 토큰류 환경변수를 넘기지 않는다 — 허용 목록 + `*TOKEN*`·`*SECRET*`·`*PASSPHRASE*`·`*_URL`·`*_DSN` 등 거름. **러너의 git 호출도 같은 허용 목록 환경**으로 돌린다(head 가 저장소 설정에 심은 `core.fsmonitor` 같은 프로그램이 부모 비밀을 받지 않게). 로그·영수증 `cmd`·낯선 파일 이름도 값 가리기를 거친다(4자 이상. 숫자만 된 값도 가린다 — `true`·`false`·`none` 류 낱말만 제외). 비밀 이름 패턴은 `AUTH` 를 잡되 `GIT_AUTHOR_*` 는 빼고 `AUTHORIZATION` 은 잡는다
- NEVER 기본 base 를 못 찾았을 때 head 를 base 삼아 그 정책을 `protected-base` 로 쓰지 않는다 — `NO_BASE`(`--base` 를 주거나 정책 고정)
- NEVER 같은 CLI 옵션을 두 번 받지 않는다·값 자리에 다음 옵션을 먹지 않는다(`--base` 두 번으로 정책 기준 바꾸기 차단)
- NEVER 종료 코드 0 만으로 `passed` 를 만들지 않는다 — TAP 요약·최소 실행·건너뜀·가려진 실패·낯선 파일을 함께 본다
- NEVER `rmSync(recursive)` 를 연결(junction)이 남은 폴더에 쓰지 않는다
- 새 문법은 타입 지우기만으로 돌아야 한다(`erasableSyntaxOnly`) — enum·namespace·파라미터 프로퍼티 금지(런처가 `--experimental-strip-types` 로 실행)
- AI 리뷰 한계: 에이전트 CLI 는 사용자가 고른 신뢰된 도구이며 샌드박스가 아니다(같은 OS 사용자 권한). 에이전트도 `HOME`·`USERPROFILE`·`APPDATA` 를 받으므로(자기 인증 파일 `~/.codex`·`~/.claude` 가 필요) 사용자 전역 git·CLI 설정까지 격리되지는 않는다. 검사 러너가 임시 worktree 를 만들 때는 저장소·전역 설정에 정의된 필터 드라이버(`filter.<이름>.smudge`, 예: git-lfs)가 체크아웃 중 실행된다(실측) — git 에 일괄 끄는 스위치가 없고 설정 정의는 사용자 몫이라 한계로 둔다. 우리 보장은 "저장소를 안 줌 · 출력을 실행 안 함 · 정직한 기록" — 쓰기 금지 격리는 ORB-12. 내장 프로파일의 읽기 전용 플래그는 CLI 버전마다 다를 수 있어 실측하지 않은 기본값이다
- 한계: `.npmrc` 같은 파일에 든 토큰은 환경변수가 아니라 가릴 수 없다 · 정상 종료한 명령이 남긴 detached 자식 프로세스는 정리하지 않는다(끝난 뒤 PID 로 죽이면 재사용된 남의 프로세스를 죽일 수 있다) — 그 자식이 **검사가 끝난 뒤** 연결한 폴더를 고치면 탐지하지 못한다(격리·프로세스 그룹은 ORB-12) · 도구 캐시 폴더(`TOOL_CACHE_DIRS`) 안의 변경은 탐지하지 않는다(거짓 실패를 막으려는 선택, 캐시 속 실행 파일을 고의로 바꾸는 것은 못 잡는다) — Windows 에서 임시 폴더를 쥐고 있으면 `정리 못 함` 알림이 뜬다 · 정책 명령은 같은 OS 사용자 권한(샌드박스 아님)
