# ORB-3 개발 가이드 — [0a-2] 에이전트·사람 변경의 고정 tree 로컬 검사와 E1/E2 영수증

> **한 줄로(ELI5)**: 변경을 내 PC 에서 **깨끗한 임시 책상**에 꺼내 놓고, 미리 정해 둔 규칙표대로 `typecheck → test` 를 직접 돌린 뒤, 결과를 **영수증 한 장**으로 남기는 도구를 만든다. 영수증에는 "어느 tree 를, 어떤 규칙으로, 몇 개 돌려 몇 개 통과했는지"가 적힌다. 전부 건너뛰었거나(E1) 실패를 숨겼으면(E2) 영수증이 있어도 통과 도장이 안 찍힌다. 규칙표나 코드가 바뀌면 옛 영수증은 "오래됨"이 된다.
>
> 계약 v0(ORB-11)의 `CheckReceipt`·`Policy`·`judgeEvidence`·`freshnessOf` 를 **그대로 쓰고** 계약 파일은 건드리지 않는다. 이 이슈는 그 양식을 실제 git·프로세스로 채우는 첫 번째 기계다.
>
> 설계 갈림길(검사 장소·정책 위치·영수증 보관·CLI 모양·비밀 약속)은 사용자가 "제품 개발은 묻지 말고 진행"이라고 해서 **권장안으로 정하고 상태 JSON 에 `(독단·권장안)` 으로 기록**했다. 첫 갈림길(검사 장소)만 사용자가 직접 골랐다.

## 확정한 결정

| # | 결정 | 고른 쪽 | 이유 |
|---|---|---|---|
| 1 | 검사 장소 | `git worktree` 임시 체크아웃(detached). 의존 폴더(`node_modules`)는 사용자 폴더 것을 junction 으로 연결하고 정책이 이름을 적는다 | 사용자 선택. 작업 폴더를 안 건드리고, 끝난 뒤 `git status` 로 낯선 파일을 잡는다 |
| 2 | 정책 위치 | base 커밋의 `.orbit/policy.json`(protected-base, 지문 `blob:<oid>`) + 사용자 고정본(user-pinned, 지문 `sha256:<hex>`), 둘 다 있으면 **고정본 우선**, 둘 다 없으면 영수증 발행 안 함 | head 가 규칙을 못 고치게. 계약 `Policy.source` 두 값이 이미 판정을 통과시킨다 |
| 3 | 영수증 보관 | `<git-common-dir>/orbit/receipts/<tree>-<id>.json`, 원본 출력은 `logs/<id>.txt`. 승인 repo 목록·고정 정책은 내 PC 설정 폴더(`%APPDATA%\orbit`, 그 밖 `~/.config/orbit`, `ORBIT_HOME` 으로 덮어씀) | 내가 정한 것 = 내 PC 폴더, 증거 = 저장소 안쪽(작업 폴더를 안 더럽힘, worktree 들이 공유) |
| 4 | CLI | `orbit repo add\|list` · `orbit policy pin\|show` · `orbit check run\|status\|list`. 종료 코드 0 통과 · 1 통과 아님 · 2 발행·실행 못 함 · 64 사용법 오류. `--json` 지원. 의존성 없이 직접 짠 인자 파서 | 런타임 의존성 0 유지 |
| 5 | 비밀 | 환경변수로만 읽고(`ORBIT_` 이름만), 검사 자식 프로세스에는 **허용 목록** 환경변수만 넘기며 `*TOKEN*`·`*SECRET*` 등은 어떤 경우에도 뺀다. 영수증·로그에는 값을 쓰지 않고, 로그 속 비밀 값은 `***` 로 가린다 | 이슈 인수조건 3 "비밀은 repo 에 기록되지 않는다" |

덧붙인 설계 판단(묻지 않고 정함):
- **승인한 repo 에서만 명령을 돌린다.** 정책의 명령은 곧 "내 PC 에서 실행되는 코드"라서, 승인 목록에 없는 저장소는 `NOT_APPROVED` 로 거절한다.
- **정책 명령은 셸로 실행한다.** `npm` 이 Windows 에서 `.cmd` 라서다. 정책은 head 가 아니라 base·고정본에서만 오므로 head 가 명령을 끼워 넣을 수 없다. 이것은 샌드박스가 아니다(같은 OS 사용자 권한). 외부 PR 코드를 자동으로 돌리지 않는 것은 ORB-12 의 격리 몫이다.
- **`identityVerified`**: 러너가 head 커밋을 직접 체크아웃했고 그 자리의 `HEAD^{tree}` 가 영수증의 tree 와 같음을 확인했다는 뜻이다(OS 계정·악성 프로세스 방어가 아님, 자기 신고).
- **결과 4갈래**: `passed`(모두 정상) · `failed`(명령이 실패/시간 초과, 실패 테스트, 가려진 실패, 낯선 파일) · `unknown`(미검증: 모두 0 으로 끝났지만 보고를 못 읽었거나 최소 실행 수 미달·건너뜀 초과) · `not-run`(어느 명령도 실행되지 못함). 영수증이 아예 없으면 `status` 가 `NOT_RUN` 으로 보여 준다.
- **Change 기록**: 영수증이 가리킬 `changeId` 는 `chg-` + sha256(루트 커밋·base 커밋·head tree) 앞 16자로 만들고 `<common>/orbit/changes/<id>.json` 에 최소 기록을 둔다. 변경의 정식 관리·중복 거부는 ORB-6 의 몫이다.

## 요구

| # | 요구(검증 가능한 문장) | DoD |
|---|---|---|
| R1 | `orbit repo add` 가 루트 커밋 OID·로컬 이름·호스트 주소(자격 정보 제거)를 승인 목록에 적고, 승인 안 된 repo 의 `check run` 은 영수증 없이 거절된다 | D4, D6 |
| R2 | 정책은 head 가 아니라 base 커밋의 `.orbit/policy.json` 또는 사용자 고정본에서만 읽는다. head 가 정책 파일을 약하게 고쳐도 적용되지 않는다. 둘 다 없으면 영수증을 만들지 않는다 | D2, D4 |
| R3 | 정책 파일은 엄격히 검사한다(모르는 키 거부, 명령 1~8개, TAP 보고 명령 정확히 1개, 최소 실행 수 ≥ 1, 의존 폴더 이름은 폴더 한 단계) | D2 |
| R4 | 검사는 head 커밋만 꺼낸 임시 worktree 에서 돌고, 끝나면 worktree·junction 이 지워지되 사용자의 `node_modules` 는 남는다 | D4 |
| R5 | 영수증의 `subject.commit`·`subject.tree` 는 실제로 검사한 head 의 값이다(`HEAD^{tree}` 로 재확인) | D4 |
| R6 | TAP 요약을 직접 읽는다: `tests = pass+fail+cancelled+skipped+todo` 가 안 맞거나 요약이 없거나 둘 이상이면 미검증. 종료 코드 0 만으로 성공이라 하지 않는다 | D3, D4 |
| R7 | E1(전부 건너뜀)·E2(종료 코드 0 인데 실패 테스트 있음)·낯선 파일 혼입이 영수증에 기록되고 `judgeEvidence` 가 HOLD(`NO_REPORT_OR_ZERO_RUN`·`MASKED_FAILURE`·`DIRTY_WORKTREE`)로 판정한다 | D4 |
| R8 | 정책(지문)이나 head tree 가 바뀌면 옛 영수증은 `STALE_POLICY`·`STALE_TREE` 로 오래됨이다. `status` 가 통과·실패·미검증·미실행·오래됨·보류를 구분해 보여 주고, 통과 표시는 `judgeEvidence` 가 PASS 일 때만이다 | D5, D7 |
| R9 | 검사 자식 프로세스는 허용 목록 환경변수만 받고 `*TOKEN*` 등은 못 받는다. 영수증·로그에는 비밀 값이 없다 | D6, D4 |
| R10 | 런타임 의존성 0, 계약 파일(`src/contract/**`) 무수정, 새 코드는 지울 수 있는 문법만 쓴다(`erasableSyntaxOnly`) | D1, D8 |

## 범위 밖

- JUnit XML 해석, 호스트 CI 결과 읽기(1a 어댑터), 결정 카드·접수·적용(ORB-6), 머지 명령·훅(머지 게이트 이슈), 에이전트 위임·worktree 후보 고정(ORB-12), AI 리뷰(ORB-13), 로컬 웹(ORB-14).
- 정책 파일이 head 에서 바뀌었다는 사실의 재승인 절차 — 지금은 안내 문구만 낸다. base 가 바뀌어 지문이 달라지면 자동으로 오래됨이 된다.
- `.npmrc` 같은 파일에 든 토큰은 환경변수가 아니라 가릴 수 없다 — 문서에 한계로 적는다.
- `docs/planning/decisions.md` 수정.

## 설계

### 파일

| 파일 | 내용 |
|---|---|
| `src/runner/git.ts` | `git` 실행(셸 없이 인자 배열)·저장소 정보(루트 커밋·tree·blob·patch-id·원격 주소 정리·기본 base)·`GitError` |
| `src/runner/fsx.ts` | 원자적 파일 쓰기(임시 파일 → 이름 바꿈)·파일 이름 안전 검사 |
| `src/runner/links.ts` | 연결(junction) 전부 끊기·연결한 폴더의 전후 지문 비교 |
| `src/runner/home.ts` | 설정 폴더 위치(`ORBIT_HOME` > `%APPDATA%\orbit` > `$XDG_CONFIG_HOME/orbit` > `~/.config/orbit`) |
| `src/runner/repos.ts` | 승인 repo 설정 읽기·쓰기(원자적)·검사 |
| `src/runner/policy.ts` | `parsePolicy`(엄격) · `resolvePolicy`(고정본 > base) · 계약 `Policy` 로 변환 |
| `src/runner/tap.ts` | `parseTap` — 요약 줄을 읽어 `ReportCounts` 로 |
| `src/runner/secrets.ts` | 환경변수 허용 목록·비밀 이름 거름·값 가리기·`readSecret` |
| `src/runner/context.ts` | 저장소·head·base·승인 항목을 읽어 `RepoContext`, 계약 `Current` 만들기 — 승인 안 된 repo 는 여기서 거절 |
| `src/runner/store.ts` | `<common>/orbit/{receipts,changes,logs}` 읽기·쓰기(계약 검사 뒤 원자적 쓰기) |
| `src/runner/check.ts` | `runCheck` — worktree·실행·낯선 파일·영수증 만들기 |
| `src/runner/status.ts` | `statusOf` — 영수증들 + 현재 값 → 통과/보류/실패/미검증/미실행/오래됨 |
| `src/cli/main.ts` | 명령 해석·출력·종료 코드(`main(argv, io)` 순수 진입점) |
| `src/cli/run.ts` | 실행 진입점 — `bin/orbit.mjs` 가 부른다 |
| `bin/orbit.mjs` | 얇은 실행 파일 — `node --experimental-strip-types` 로 `src/cli/main.ts` 실행 |
| `.orbit/policy.json` | Orbit 자신의 정책(`typecheck` → `test`, TAP, `node_modules` 연결) |
| `test/runner/*.test.ts` | 아래 표 |
| `tsconfig.json` | `erasableSyntaxOnly: true` 한 줄(런처가 타입 지우기만으로 돌 수 있게) |
| `package.json` | `bin.orbit`, `scripts.orbit` |

### 정책 파일 모양 (`.orbit/policy.json`)

```json
{
  "schemaVersion": 0,
  "commands": [
    { "name": "typecheck", "run": "npm run typecheck", "report": "none" },
    { "name": "test", "run": "npx tsx --test --test-reporter=tap \"test/**/*.test.ts\"", "report": "tap" }
  ],
  "minRun": 1,
  "maxSkipped": 0,
  "timeoutSec": 900,
  "borrow": ["node_modules"]
}
```

`timeoutSec`(기본 900)·`borrow`(기본 `[]`)만 생략할 수 있다.

### 영수증 채우기 (계약 `CheckReceipt` 그대로)

| 칸 | 값 |
|---|---|
| `provenance` | `"self-reported"` |
| `subject` | 승인 repo identity, head 커밋, head tree |
| `policy` | `{ fingerprint, source, protection: "tool-path", minRun, maxSkipped }` |
| `scope` | 명령 이름들 + `borrow:<폴더>`(연결한 것) |
| `commands` | `{ cmd, toolVersion(첫 낱말 --version), exitCode(시간 초과·실행 못 함 = "unknown") }` |
| `report` | `{ format: "tap", parsed, sha256(가린 뒤 TAP 출력), counts }` — 요약을 못 읽으면 `parsed:false`·`counts:"unknown"` |
| `maskedFailures` | 종료 코드 0 인데 실패·취소 테스트 수. 요약을 못 읽으면 `"unknown"` |
| `worktree` | 끝난 뒤 `git status` 의 낯선 파일(연결한 폴더 제외) |
| `runner.identityVerified` | 임시 worktree 의 `HEAD^{tree}` = subject.tree |

### 상태 판정 (`status.ts`)

현재 값(`Current`)을 git 에서 다시 읽고 → 같은 저장소의 영수증 중 `freshnessOf` 가 fresh 인 최신 것을 고른다. 있으면 결과로 `passed`+`judgeEvidence` PASS → **통과**, passed 인데 HOLD → **보류(+이유)**, `failed` → **실패**, `unknown` → **미검증**, `not-run` → **미실행**. fresh 가 하나도 없고 옛 영수증만 있으면 **오래됨(+STALE 이유)**, 영수증이 없으면 **미실행**.

### 테스트 (`test/runner/*.test.ts`)

| 파일 | 담는 것 |
|---|---|
| `policy.test.ts`(23) | 정상 정책 통과 · `reject:` 거부들(모르는 키·TAP 보고 명령 0개/2개·최소 실행 0·이름 중복·`borrow` 에 경로 구분자·`..`·`.git`) · 고정본 우선/ base 읽기/ head 변경 무시/ 둘 다 없음/ 틀린 정책 |
| `tap.test.ts`(11) | 정상 · skip·todo 계산 · 요약 없음 · 합 불일치 · 요약 중복 → 미검증 |
| `secrets.test.ts`(13) | 허용 목록·비밀 이름 제거 · 값 가리기(패턴·실제 값) · `readSecret` 이름 제한 |
| `check.test.ts`(38) | 임시 git repo 에서: 정상 PASS · E1 · E2 · 낯선 파일 · 낯선 변경 · 정책 head 변경 무시 · 정책 없음 거절 · 승인 안 됨 거절 · 명령 실패 · 시간 초과 · 비밀 새지 않음 · worktree 정리 · `node_modules` 남음 |
| `status.test.ts`(13) | 통과 · 보류 · 실패 · 미검증 · 미실행 · 새 커밋 후 오래됨 · 정책 변경 후 오래됨 |
| `cli.test.ts`(14) |
| `git.test.ts`(4) | git 호출 환경(부모 비밀 미전달·fsmonitor 끔)·옵션처럼 보이는 리비전 거절·원격 주소 자격 정보 제거 | `repo add/list` · `policy pin/show` · `check run/status/list` 종료 코드와 JSON · 사용법 오류 64 · 런처(`bin/orbit.mjs`) 실제 실행 |

## 작업 항목

레인 1개(메인이 직접). 파일 쓰기 겹침이 없고, 영수증·정책은 보안 핵심이라 위임하지 않는다.

1. `git.ts`·`home.ts`·`secrets.ts`·`tap.ts`·`policy.ts`·`repos.ts` → 각 테스트.
2. `store.ts`·`check.ts`·`status.ts` → `check.test.ts`·`status.test.ts`.
3. `cli/main.ts`·`bin/orbit.mjs`·`.orbit/policy.json`·`tsconfig`·`package.json` → `cli.test.ts`.
4. 문서(CLAUDE.md 영역 표·키 규칙, `.claude/docs/reference/*`) 동기화.

## DoD

| id | 확인할 것 | 프로브 | 사람 확인 |
|---|---|---|---|
| D1 | 타입 검사 통과 | `npx tsc` | 아니오 |
| D2 | 정책 파일 검사: 통과 + `reject:` 거부 | `policy.test.ts` | 아니오 |
| D3 | TAP 해석: skip·todo·불일치·요약 없음 | `tap.test.ts` | 아니오 |
| D4 | 실제 git 에서 검사·영수증: E1·E2·낯선 파일·정책 head 변경 무시·정리 | `check.test.ts` | 아니오 |
| D5 | 상태 판정: 통과·보류·실패·미검증·미실행·오래됨 | `status.test.ts` | 아니오 |
| D6 | 비밀: 허용 목록·가리기·`readSecret` | `secrets.test.ts` | 아니오 |
| D7 | CLI 종료 코드·JSON·런처 | `cli.test.ts` | 아니오 |
| D8 | **위반 주입**: `check.ts` 의 `let result: CheckReceipt["result"] = "failed";` 를 `"passed"` 로 바꾸면 E2 테스트가 실패한다(사본 복구, 토큰 없으면 종료 코드 2) | `node -e` 사본 치환 probe | 아니오 |
| D9 | 런타임 의존성 0 · 계약 파일 무수정 | `package.json`·`git diff` 확인 | 아니오 |
| D10 | 전체 테스트(223건) | `tsx --test "test/**/*.test.ts"` | 아니오 |
| D11 | git 호출: 부모 비밀 미전달·fsmonitor 끔·위험한 리비전 거절·원격 자격 정보 제거 | `git.test.ts` | 아니오 |

> **Codex 1라운드 반영(BLOCKER 9·MAJOR 5·MINOR 3, 전부 확인 후 수정)**: 검사 대상이 연결 이름을 바꾸면 정리 때 원본이 지워짐 → worktree 전체의 연결을 먼저 끊고 못 끊으면 아무것도 안 지움 · 연결한 폴더 수정 → 전후 지문 비교로 낯선 파일 · 검사 중 `git reset`·커밋 → 검사 뒤 HEAD 재확인 · 16MB 초과 출력 → 잘렸으면 요약을 믿지 않음 · base 없으면 head 정책 승격 → `NO_BASE` 거절 · git 후속 호출이 부모 비밀을 받음 → 허용 목록 환경 + fsmonitor 끔 · 비밀 이름/길이 → 패턴 보강·4자 · 낯선 파일 이름 가림 · 서브모듈 `ignore = all` → `--ignore-submodules=none` · 정리 실패 → 알림 · 로그 실패 전 영수증 → 영수증은 마지막 · `npm test` 안내 줄 → TAP 머리를 어디서든 찾음 · 옵션 파서 누락·중복 거절 · TAP 본문 `not ok` 모순 거절. 고친 줄을 하나씩 되돌리는 약화 사본 14개가 모두 해당 테스트에 잡혔다. 정상 종료한 명령이 남긴 detached 자식은 정리하지 않고(PID 재사용 위험) 알림으로 남긴다.

> **Codex 2라운드(델타) 반영**: 1라운드 지적 17건은 15건 막힘 확인. 우리 수정이 만든 새 문제 3건을 고쳤다 — 숫자로만 된 비밀 토큰이 가려지지 않던 것(숫자 제외 예외 삭제) · `HTTP_AUTHORIZATION` 이름이 `AUTH(?!OR)` 에 걸려 빠지던 것(`AUTH(?!OR(?!IZ))`) · 정상 Vite 가 만드는 `node_modules/.vite` 캐시를 원본 훼손으로 오판하던 것(`TOOL_CACHE_DIRS` 로 최상위 도구 캐시 폴더를 지문에서 제외, `.bin` 등은 여전히 감시). 리뷰어가 BLOCKER 로 본 '검사가 끝난 뒤 detached 자식이 연결 폴더를 고치는 것'은 막을 수 없는 한계(탐지만 가능)라 MINOR 로 내리고 문서에 한계로 적었다(격리는 ORB-12).
> **Codex 3라운드(마지막 확인)**: 2라운드 3건 모두 막힘 확인, N10 강등에 리뷰어 동의. 새 MAJOR 1건 — 숫자 비밀 가림이 TAP 요약 숫자를 바꿔 정상 검사를 거짓 미검증으로 만들던 것 → TAP 요약은 원본 stdout 으로 해석하고 저장·해시만 가림(`check.ts`). MINOR 1건(도구 캐시 속 JS 고의 변조)은 한계 문구에 추가.

> **Codex 4라운드**: 3라운드 MAJOR 막힘 확인. 그 수정이 만든 새 BLOCKER 1건 — 요약을 원본으로 읽으면서 원본에서 만든 해석 실패 사유(`tests 3600 ≠ 합 3601`)가 가림 없이 로그에 저장돼 숫자 비밀 값이 노출 → `mask(tap.reason)`. 원본에서 파생한 문장을 저장할 때는 늘 가린다.

> 구현 중 보정: 테스트(`check.test.ts` 비밀)가 **로그의 `$ 명령` 줄과 영수증 `commands[].cmd` 가 값 가리기를 안 거치던 구멍**을 잡았다 — 정책 명령에 비밀 값이 박혀 있으면 샌다. 두 곳 모두 `maskSecrets` 를 거치게 고쳤다. 또 `package.json`·`tsconfig.json`(`erasableSyntaxOnly`)·`CLAUDE.md`·`.claude/docs/reference/{runner,architecture,testing,build-config}.md` 를 같이 고쳤다. 실제 repo 로 돌려 보면(정책 고정 + `node bin/orbit.mjs check run`) 테스트 107/107 통과, 검사한 tree 가 caseworker 게이트가 본 tree 와 같았다.

## 리스크

| 되돌리기 비싼 결정 | 영향 | 완화 |
|---|---|---|
| 정책 명령을 셸로 실행 | 정책이 곧 코드 실행 | 승인한 repo + base/고정본 정책만, head 정책 무시(D4), 샌드박스가 아님을 문서에 |
| 영수증 보관 위치(`.git/orbit`) | 나중 ORB-6 결정 기록이 같은 서랍을 씀 | 하위 폴더 분리(`receipts`·`changes`·`logs`), 모든 기록에 `schemaVersion` |
| `identityVerified` 의 뜻 | 약하게 읽히면 자기 신고가 검증처럼 보임 | 뜻을 가이드·문서에 못 박고 표시는 `자기 신고` 이름표를 쓴다 |
| `node_modules` 연결 | 의존 폴더는 tree 에 없는 입력 | `scope` 에 `borrow:` 로 남기고, 낯선 파일 검사에서만 제외 |
| 비밀 | 로그·영수증에 새면 되돌릴 수 없음 | 허용 목록 + 이름 거름 + 값 가리기 + 값 주입 테스트(D4·D6) |
