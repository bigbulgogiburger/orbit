# ORB-216 개발 가이드 — 맥에서 Claude Code 로그인이 "로그인 안 됨"으로 보이는 문제(자식 환경에 USER 넘기기)

## 요구

- R1. 공용 허용 목록 `ENV_ALLOW`(`src/runner/secrets.ts`)에 `USER` 를 넣는다. 두뇌 전용 목록을 따로 만들지 않는다. (ORB-216 작업 범위 · 확정 결정 2)
- R2. `childEnv(parent)` 결과에 부모의 `USER` 값이 그대로 들어 있다. (ORB-216 인수조건 1)
- R3. `brainEnv(parent, p)` 결과, 그리고 로그인 확인이 쓰는 환경(`brainEnv(parent, { ...p, envAllow: [], auth: { mode: "cli-login" } })`, `src/brains/login.ts`)에도 부모의 `USER` 가 들어 있다. (ORB-216 인수조건 1 · 확정 결정 3)
- R4. 비밀 모양 이름(토큰·키 등, `isSecretName`·`forwardBlockReason` 이 잡는 것)은 `childEnv`·`brainEnv` 결과에 여전히 없다. (ORB-216 인수조건 2)
- R5. `LOGNAME` 은 넘기지 않는다 — `childEnv` 결과에 `LOGNAME` 이 없다. (확정 결정 1: 맥 실측 `env -i` + `LOGNAME` 만 → loggedIn=false)
- R6. 시험은 기존 파일 `test/runner/secrets.test.ts`(childEnv 가 USER 를 넘김 · 비밀 모양은 막음 · LOGNAME 은 안 감)와 `test/brains/env.test.ts`(brainEnv · 로그인 확인 환경이 USER 를 넘김)에 덧붙인다. 새 시험 파일을 만들지 않는다 — `npm run test:shards-check` 가 계속 `TEST_SHARDS_OK`. (확정 결정 3 · 지시서 작업 규칙)
- R7. 검사 명령 자식에게도 USER 가 넘어가는 것이 해가 없다는 판단을 이 문서 "설계 · 검사 자식 영향 판단" 에 적는다. (ORB-216 작업 범위)
- R8. 맥 수동 확인: `env -i` 세 줄 비교를 고친 뒤 다시 돌려 결과 줄(loggedIn·authMethod 두 값)만 이 문서 "맥 수동 확인 기록" 에 적는다. `claude auth status` 원문(이메일·조직)은 어디에도 남기지 않는다. (ORB-216 인수조건 3 · 지시서)
- R9. `.claude/docs/reference/secrets.md` "자식 환경 = 허용 목록" 절에 `USER` 를 넘기는 이유(맥 키체인 계정 이름)를 한 줄로 반영한다. (ORB-216 작업 범위 · 그 문서 4행 갱신 트리거)
- R10. `npm run typecheck`·`npm test` 가 모두 통과한다. (ORB-216 인수조건 4)

## 범위 밖

- `LOGNAME` 을 `ENV_ALLOW` 에 넣는 일(확정 결정 1: 아니오).
- 두뇌 전용 목록(brainEnv 만)에 따로 넣는 방식(확정 결정 2).
- 실제 키체인이나 실제 `claude` 를 부르는 자동 시험(확정 결정 3).
- `docs/data-boundary/boundary-table.md`·`docs/planning/decisions.md` 수정 — 필요해 보이면 보고만 한다.
- `src/brains/env.ts`·`src/brains/login.ts`·`src/cli/daemon.ts` 코드 수정 — 공용 목록만 고치면 자동 반영된다.
- `.claude/docs/reference/runner.md` — 개별 이름을 열거하지 않으므로 고치지 않는다.
- PR 머지, Orbit 데몬 기동(`npm run orbit -- up`), `~/.config/orbit`·AWS·`~/development/orbit-e2e` 변경, `docs/INDEX.md` 위키 행(저장소에 없음).

## 설계

### 무엇이 문제인가
`childEnv`(`src/runner/secrets.ts`)는 부모 환경 중 `ENV_ALLOW` 에 있는 이름만, 그리고 `isSecretName` 에 안 걸리는 것만 자식에게 넘긴다. `brainEnv`(`src/brains/env.ts`)·`modelEnv`·`loginStatus`(`src/brains/login.ts`) 모두 `childEnv` 에서 시작한다. `ENV_ALLOW` 에 `USER` 가 없어서, 맥에서 키체인을 계정 이름(USER)으로 찾는 Claude Code 가 로그인 정보를 못 찾는다(윈도우는 파일이라 영향 없음).

### 바꾸는 곳
1. `src/runner/secrets.ts` — `ENV_ALLOW` 배열의 `"USERPROFILE"` 근처에 `"USER",` 한 줄을 더한다. 기존 패턴(이름 문자열 하나 추가)을 그대로 따른다. `USER` 는 `SECRET_NAME` 정규식(TOKEN·SECRET·AUTH 등)에 걸리지 않으므로 거름을 통과한다. 대소문자 무시 비교라 윈도우의 `User` 같은 이름도 같은 규칙을 따른다(값이 없으면 단순히 안 넘어감).
2. `test/runner/secrets.test.ts` — `PARENT` 픽스처에 `USER: "alice"`, `LOGNAME: "alice"` 를 더하고 다음을 덧붙인다(새 시험 이름에는 모두 `ORB-216` 을 넣는다 — `--test-name-pattern=ORB-216` 으로 골라 돌리고 건수를 센다. 아무것도 안 걸리면 파일 단위 줄만 나오므로 이름 표식으로 센다):
   - "ORB-216: 자식 환경에 USER(사용자 이름)가 간다 — 맥 키체인 로그인 찾기용": `childEnv(PARENT).USER === "alice"`.
   - "reject: ORB-216 — USER 를 넘겨도 비밀 모양 이름·LOGNAME 은 안 간다": `GITHUB_TOKEN`·`GH_TOKEN`·`MY_API_KEY`·`AWS_SECRET_ACCESS_KEY`·`USER_TOKEN`(비밀 모양) 과 `LOGNAME` 이 결과에 없음.
3. `test/brains/env.test.ts` — `PARENT` 에 `USER: "alice"` 를 더하고 덧붙인다:
   - "ORB-216: brainEnv 에 USER 가 간다": `brainEnv(PARENT, profile()).USER === "alice"`.
   - "ORB-216: 로그인 확인 환경(cli-login, envAllow 비움)에도 USER 가 가고 토큰은 안 간다": `brainEnv(PARENT, profile({ envAllow: [], auth: { mode: "cli-login" } }))` 에 USER 가 있고 `FAKE_SECRETS` 이름은 하나도 없음.
   - 기존 "허용 목록 밖 변수" 검사는 `ENV_ALLOW` 기반이라 그대로 통과한다(약하게 고치지 않는다).
4. `.claude/docs/reference/secrets.md` — "자식 환경 = 허용 목록" 절 아래에 한 줄: "`USER`(사용자 이름, 비밀 아님)도 넘긴다 — 맥 Claude Code 가 키체인 로그인을 계정 이름으로 찾는다(ORB-216). `LOGNAME` 은 실측상 필요 없어 넘기지 않는다".

### 검사 자식 영향 판단 (R7)
- `USER` 는 비밀이 아닌 사용자 이름이다. 검사 자식(정책 검사 명령)은 이미 `HOME` 경로(`/Users/<이름>`)와 `os.userInfo()` 로 같은 값을 알 수 있다 — 새로 새는 정보가 없다.
- 값 가리기(`secretValues`)는 비밀 모양 이름만 대상이라 USER 값을 가리지 않는다 — 흔한 낱말이 로그에서 가려지는 부작용도 없다.
- `src/cli/daemon.ts` 의 `BROWSER_ENV` 가 이미 `USER`·`LOGNAME`·`USERNAME`·`SHELL` 을 브라우저 자식에 넘기는 선례가 있다. `ENV_ALLOW` 에 USER 가 들어가도 Set 이라 중복은 무해하다.
- 결론: 해가 없다. 공용 목록에 넣어 두뇌·로그인 확인·검사 자식이 같은 규칙을 따르게 한다.

### 맥 수동 확인 기록 (R8 — 2026-11-14 맥 · Claude Code 2.1.325 실측)
`claude auth status` 의 loggedIn·authMethod 두 값만 적는다(원문은 남기지 않음).

| 경우 | loggedIn | authMethod |
|---|---|---|
| 평소 환경 | true | claude.ai |
| `env -i PATH HOME TMPDIR LANG NO_COLOR=1 ORBIT_BRAIN=1` | false | none |
| 위 + `USER=$USER` | true | claude.ai |
| (참고) 위 `env -i` + `LOGNAME` 만 | false | none |

Orbit 코드 경로로도 확인했다 — `loginStatus`(`src/brains/login.ts`)를 이 맥의 실제 `claude` 로 불러 상태 값만 봤다:

| 코드 | 결과 |
|---|---|
| main(고치기 전) | `logged-out` |
| 이 가지(고친 뒤) | `logged-in` · `claude.ai` |
| 이 가지 + 부모 환경에서 USER 를 뺌 | `logged-out` |

## 작업 항목

레인은 하나(`core`)다. 코드 한 줄 + 같은 규칙을 묻는 시험 두 파일 + 문서라 나눌 근거가 없다.

- core 레인
  1. `src/runner/secrets.ts` — `ENV_ALLOW` 에 `"USER"` 추가.
  2. `test/runner/secrets.test.ts` — USER 통과 · 비밀 모양/LOGNAME 거부 시험 덧붙임.
  3. `test/brains/env.test.ts` — brainEnv · 로그인 확인 환경 USER 통과 시험 덧붙임.
  4. `.claude/docs/reference/secrets.md` — 한 줄 반영.
  5. `docs/ORB-216-dev-guide.md` — 맥 수동 확인 표 채움.
- 경계(부르는 쪽 → 받는 쪽): `brainEnv`(`src/brains/env.ts`) · `loginStatus`(`src/brains/login.ts`) · 검사 러너가 `childEnv`(`src/runner/secrets.ts`)를 부르고, `childEnv` 가 `ENV_ALLOW` 를 읽는다. 이번 변경은 받는 쪽(`ENV_ALLOW`) 한 곳뿐이고 부르는 쪽 서명은 그대로다.

## DoD

| id | 확인할 것 | 프로브 명령 | 기대 | 사람 확인 |
|---|---|---|---|---|
| D1 | `ENV_ALLOW` 에 USER 는 있고 LOGNAME 은 없다 | `npx tsx -e "import {ENV_ALLOW} from './src/runner/secrets.ts'; ..."` | `ALLOW_USER_ONLY_OK` | 아니오 |
| D2 | childEnv 가 USER 를 넘기고, 비밀 모양 이름·LOGNAME 은 막는다(거부 케이스) | `npx tsx -e "import {childEnv} ..."` | `CHILDENV_OK` | 아니오 |
| D3 | brainEnv · 로그인 확인 환경(cli-login, envAllow 비움)이 USER 를 넘기고 토큰은 막는다 | `npx tsx -e "import {brainEnv} ..."` | `BRAINENV_OK` | 아니오 |
| D4 | 덧붙인 ORB-216 시험이 실제로 돈다(4건 이상) | `npx tsx --test --test-name-pattern=ORB-216 test/runner/secrets.test.ts test/brains/env.test.ts \| awk ...` (이름에 ORB-216 이 든 ok 줄 수) | `USER_TESTS_GREEN`, 4 passed 이상 | 아니오 |
| D5 | 위반 주입: `"USER"` 를 빼면 ORB-216 시험이 떨어진다(사본 복구) | cp → perl 로 줄 삭제 → 시험 → mv | `INJECTION_FIRED` | 아니오 |
| D6 | 새 시험 파일 없음 · 샤드 배정 그대로 | `npm run -s test:shards-check` | `TEST_SHARDS_OK` | 아니오 |
| D7 | 문서에 USER 반영 | `grep -wq USER .claude/docs/reference/secrets.md` | `DOC_OK` | 아니오 |
| D8 | 경계표·결정 문서 안 건드림 | `git diff --quiet main -- docs/data-boundary/boundary-table.md docs/planning/decisions.md` | `UNTOUCHED_OK` | 아니오 |
| D9 | 타입 검사 | `npm run typecheck` | `TYPECHECK_OK` | 아니오 |
| D12 | 이 문서에 "검사 자식 영향 판단" 절이 있다(R7) | `grep -q "검사 자식 영향 판단" docs/ORB-216-dev-guide.md` | `GUIDE_JUDGMENT_OK` | 아니오 |
| D11 | 맥 수동 확인 세 줄(loggedIn·authMethod)이 이 문서 표에 채워지고 원문(이메일·조직)은 없다 | — | 평소 true/claude.ai · env -i false/none · env -i+USER true/claude.ai | 예 |

전량 시험(R10)은 DoD 프로브로 두지 않고 push 전 전량 게이트(`test:s1`~`s5`)가 맡는다. 정확한 프로브 한 줄은 사이드카 `.claude/runtime/issues/feat-ORB-216.plan.json` 의 `dod[].probe` 가 원본이다.

## 리스크

- 검사 자식에도 USER 가 넘어간다 — 비밀이 아니고 HOME·`os.userInfo()` 로 이미 알 수 있어 위험 낮음. 되돌리기는 한 줄 삭제로 싸다.
- 환경 키 집합을 정확히 비교하는 시험(orb195 계열 등)이 깨질 수 있다 — push 전 전량 게이트로 확인. 깨지면 기대값에 USER 를 더하는 것이 맞는지 보고, 시험을 약하게 고치지 않는다.
- 윈도우에서는 보통 `USER` 가 없어 영향 없음(없으면 안 넘어감). 있으면 사용자 이름이 넘어갈 뿐이다.
- 경계표(`docs/data-boundary/boundary-table.md`)와 허용 목록 변경이 어긋나는지는 이 단계에서 읽지 않았다 — 어긋나면 고치지 말고 보고한다(공개 경계표는 새 태그·sha256 로 다시 고정해야 해 되돌리기 비싸다).
- 스키마·외부 계약·상태 머신 변경 없음.
