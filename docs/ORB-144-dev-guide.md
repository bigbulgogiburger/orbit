# ORB-144 개발 가이드 — 관측 원천의 클라우드 CLI 없음·로그인 필요 안내

관측 원천(`cloudwatch`·`cli-template`)은 이 PC 의 aws·az·gcloud 를 실행해서 로그를 읽는다. 지금은 CLI 가 없으면 **읽을 때가 되어서야** 멈춘다(`src/observe/transport.ts` `checked()` 의 "못 읽음 — aws CLI 필요", `src/observe/template-verify.ts` 시험 ①). 이번 일은 **읽기 전에** doctor 와 관측 화면이 "CLI 없음 / 로그인 필요"를 보여 주고, 공식 설치 문서 링크와 로그인 명령(복사용)을 안내하는 것이다. Orbit 은 아무것도 설치·다운로드·실행하지 않는다.

## 요구

| id | 요구(검증 가능한 문장) | 근거 |
|----|------------------------|------|
| R1 | aws 가 PATH 에 없는 PC 에서 `orbit doctor` 가 그 원천(cloudwatch·cli-template)에 `!`(warn) 와 공식 설치 문서 링크·로그인 명령을 보인다 | ORB-144 인수조건 1 · 작업 범위(doctor) |
| R2 | CLI 있음 판정은 PATH 와 틀의 절대 경로에서 **파일을 찾기만** 한다. CLI 실행·`--version` 확인을 하지 않는다 | 결정 1 |
| R3 | 관측 화면의 원천 카드가 **읽기 전에**(읽기 기록이 없어도) CLI 없음을 보인다 | 인수조건 2 · 결정 4 |
| R4 | CLI 없음일 때 카드에 공식 설치 문서 링크와 로그인 명령을 보이고, 로그인 명령은 복사 버튼으로 복사할 수 있다 | 작업 범위(관측 화면) · 결정 4 |
| R5 | 로그인 명령은 aws `aws login --profile <프로필>`(프로필 방식이 아니면 `aws login`), az `az login`, gcloud `gcloud auth login` 이다 | 작업 범위(관측 화면) |
| R6 | 마지막 읽기 또는 마지막 틀 시험이 자격 실패(로그인 없음·만료)면 그 클라우드의 로그인 명령을 안내한다 | 인수조건 3 · 결정 2 |
| R7 | 로그인 상태를 미리 CLI 를 실행해서 확인하지 않는다. "로그인 필요"는 직전 읽기·시험의 **구조화된 실패 코드**에서만 얻는다 | 결정 2 |
| R8 | 설치 문서 URL·로그인 명령·안내 문구는 `src/observe/cli-guide.ts` 한 곳에 있고 doctor·API·화면이 이것을 같이 쓴다(화면은 API 로 받는다) | 결정 3 |
| R9 | 읽기 경로의 CLI 없음 HOLD(`transport.ts` `checked()`)와 시험 ① ✕(`template-verify.ts`)·자격 실패 문구도 같은 `cli-guide.ts` 문구를 쓴다 | 배경 · 인수조건 2 · 결정 3 |
| R10 | Orbit 에 설치 프로그램을 받거나 실행하는 길이 없음을 시험으로 고정한다 | 인수조건 4 · 결정 5 |
| R11 | 안내 생성(doctor 의 관측 CLI 항목 계산·`GET /api/observe/sources`·`cliStatusOf`) 동안 자식 프로세스 생성·네트워크 호출이 0 회다 | 결정 5 |
| R12 | 안내 링크는 공식 https 문서 주소(허용 호스트 목록)만 쓴다 | 결정 5 |

## 범위 밖

- CLI 자동 설치, 설치 프로그램 다운로드·실행(인수조건 4)
- CLI 버전 확인(`versionOf` 사용 금지 — 결정 1)
- 로그인 상태를 미리 CLI 를 실행해서 확인(결정 2) · 로그인 명령 자동 실행(화면은 복사용만)
- aws·az·gcloud 밖의 클라우드(ncloud·nhncloud) 안내 — 이 둘은 `READ_VERBS` 가 비어 카드 발급부터 막혀 있으므로 `cli` 안내는 `null`(표시 안 함)
- CLI 가 없을 때 "연결·읽기 확인" 버튼을 막는 새 차단 — 지금처럼 읽기는 fail-closed HOLD 로 끝나고, 문구만 안내로 바뀐다
- `docs/planning/decisions.md`·`docs/data-boundary/boundary-table.md` 변경 — 링크는 화면에 보이는 글자일 뿐 Orbit 이 접속하지 않으므로 "바깥으로 보내는 곳"이 늘지 않는다
  - 단 `test/build/egress.test.ts` 는 src 에 적힌 주소 호스트를 표(`KNOWN_HOSTS`)로 거른다. 문서 링크 호스트 3개(docs.aws.amazon.com·learn.microsoft.com·cloud.google.com)는 **별도 표 `DOC_LINK_HOSTS`** 에 까닭과 함께 두고, 같은 시험이 ① 그 호스트 글자가 `observe/cli-guide.ts` 에만 있고 ② 그 파일은 네트워크를 쓰지 않음(네트워크 파일 표 밖)을 단언한다. 텔레메트리·업데이트 주소 검출은 그대로라 시험을 약하게 하는 것이 아니다(주소 글자를 쪼개 숨기는 우회는 금지)

## 설계

### 1. `src/observe/cli-guide.ts` (신규 — 결정 3 의 한 곳)

```ts
export type GuidedCli = "aws" | "az" | "gcloud";
export const CLI_GUIDE: Readonly<Record<GuidedCli, { installUrl: string; login: (profile?: string) => string }>>;
//   aws    → https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html · profile ? `aws login --profile ${profile}` : "aws login"
//   az     → https://learn.microsoft.com/cli/azure/install-azure-cli                        · "az login"
//   gcloud → https://cloud.google.com/sdk/docs/install                                      · "gcloud auth login"
export const OFFICIAL_DOC_HOSTS = ["docs.aws.amazon.com", "learn.microsoft.com", "cloud.google.com"] as const;
export type CliProblemCode = "cli-missing" | "login";
export const CLI_TEXT: { missing(cli): string; missingEntry: string; login(cli): string; ... }; // 아래 기존 문구를 그대로 옮겨 온다
export class CliProblemError extends OrbitError { readonly problem: CliProblemCode }   // code 는 늘 "HOLD"
export function loginFailed(stderr: string): boolean;          // transport.ts:220 의 자격 실패 정규식을 그대로 옮김(새 판별 규칙 없음)
export function findCli(program: { exe: string; prefix: string[] }, env: Record<string, string>): string | null;
export type CliStatus = { cli: GuidedCli; state: "found" | "missing" | "unknown"; path: string | null;
  installUrl: string; loginCommand: string | null; loginNeeded: boolean; message: string };
export function cliStatus(input: { cli: string; program: { exe: string; prefix: string[] } | null;
  profile: string | null; auth: "default" | "profile" | "keys"; lastProblem: CliProblemCode | null }, env: Record<string, string>): CliStatus | null;
```

- **찾기만**(결정 1): `findCli` 는 `src/runner/proc.ts` 의 `resolveExecutable`(fs `statSync`·`accessSync` 만) + python 진입 파일 `statSync` 확인. 이 로직은 지금 `template-verify.ts` 시험 ① 에 있는 것을 **옮겨 와서** 시험 ①·doctor·API 가 같은 판정을 쓰게 한다.
  - **기존 doctor 패턴에서 벗어나는 점**: doctor 의 두뇌·리뷰 에이전트는 `brains/stream.ts` 의 `which()` 를 쓰지만, `which()` 는 Windows 밖에서 `spawnSync("which")` 로 **자식을 띄우고**, Windows 에서는 `.cmd` 를 찾아 실제 읽기(`runArgv` → `resolveExecutable`, `.exe`·`.com` 만)와 판정이 어긋난다. 그래서 관측 CLI 는 `which()`·`versionOf()` 를 쓰지 않고 실제 읽기와 같은 `resolveExecutable` 을 쓴다.
- 판정 규칙:
  - cli-template: 켜진 틀 → 없으면 가장 최근 버전의 적용된(`applied`) 틀의 `spec.program` 으로 `findCli`(승인 전 틀은 보지 않음 — 델타9). 틀이 하나도 없으면 맨 이름(`aws`/`az`/`gcloud`)으로 `resolveExecutable`. 단 Windows 에서 az·gcloud 는 `.cmd` 래퍼라 맨 이름으로는 못 찾으므로 틀이 없을 때 `state: "unknown"`(문구: "틀의 python 진입점을 정하면 확인해요" — `!` 아님, 거짓 "없음" 방지).
  - cloudwatch: 늘 맨 이름 `aws`(틀 절대 경로가 없다).
  - `loginNeeded`: `auth !== "keys"` 이고 `lastProblem === "login"` 일 때만. keys 방식의 자격 실패는 로그인 명령이 아니라 "금고 키를 확인하세요" 문구(로그인 명령 `null`).
  - `cli` 가 aws·az·gcloud 가 아니면(ncloud·nhncloud·ssh) `null`.
- 이 파일은 `node:child_process`·네트워크 모듈을 import 하지 않는다(시험으로 고정). 링크는 문자열일 뿐이다.

### 2. 실패를 구조화 코드로 남기기 (결정 2 — 문자열을 파싱하지 않는다)

- `src/observe/types.ts`
  - `Step` 에 선택 필드 `code?: CliProblemCode` 추가(시험 결과 JSON `observe_templates.test` 에만 들어감 — `spec`·해시와 무관).
  - `Source` 에 선택 필드 `problemCode?: CliProblemCode | null` 추가. `observe_sources.data` JSON 덩어리에 들어가므로 **마이그레이션 없음**. `connection` 이 아니므로 카드 payload 비교(`template-card.ts`)·틀 해시에 영향 없음.
- `src/observe/transport.ts`
  - `checked()`: `!r.started` 이고 `cli` 가 aws·az·gcloud 면 `new CliProblemError("cli-missing", CLI_TEXT.missing(cli))`(ssh·ssh-keyscan 은 지금 문구 그대로). 주석 표지 `// GUARD:cli-missing`.
  - `cloudRead()`: 지금은 자격 실패도 "연결·권한·명령…" 일반 HOLD 다. `checked()` 전에 `loginFailed(r.stderr)` 면 `new CliProblemError("login", CLI_TEXT.login("aws"))`. 주석 표지 `// GUARD:cli-login`. stderr 본문은 어디에도 남기지 않는다(기존 templateRead 규칙과 같음).
  - `templateRead()`: 정규식을 `loginFailed()` 호출로 바꾸고 `TemplateReadError` 에 선택 인자 `code` 를 더해 `"login"` 을 싣는다. 문구는 `CLI_TEXT.login` (지금 문구 "CLI 로그인이 없거나 만료됐어요 — CLI 에서 다시 로그인하세요" 를 그대로 옮김 — 기존 시험 `/로그인.*만료/` 유지).
- `src/observe/template-verify.ts`: 시험 ① 을 `findCli` 로 바꾸고 실패 시 Step `{ step: "cli", ok: false, code: "cli-missing", reason: CLI_TEXT.missingEntry }`(기존 문구 "CLI 실행 파일 또는 python 진입 파일을 못 찾았어요 — …" 그대로 옮김). catch 에서 `TemplateReadError.code` 가 있으면 실패 Step 에 `code` 를 싣는다. "금고에 필요한 인증이 없어요"(keys 방식)는 `code` 없음.
- `src/observe/index.ts`: `unreadable(app, s, message, code)` 가 `current.problemCode = code ?? null` 을 저장하고, 성공 경로(지금 `current.problem = null` 하는 곳)에서 `problemCode = null`. 코드는 `e instanceof CliProblemError ? e.problem : e instanceof TemplateReadError ? e.code ?? null : null`.

### 3. 서버가 안내를 계산해 덧붙인다 (기존 `secretPresent` 파생 필드 패턴을 따름)

- `src/observe/store.ts`: `cliStatusOf(app, s, env)` — 원천 종류·auth·켜진/최신 틀·`s.problemCode`·최신 틀 시험의 `credentials` Step `code` 를 모아 `cliStatus()` 를 부른다(DB 읽기 + fs 찾기만). `sourcePresence` 반환에 `cli: CliStatus | null` 을 더한다(env = `childEnv(app.env)` — 실제 읽기 자식과 같은 PATH).
- `src/web/api/observe.ts`: `GET /api/observe/sources` 응답을 `{ sources, cliGuides }` 로 — `cliGuides` 는 `CLI_GUIDE` 를 `{ installUrl, loginCommand }` 로 펼친 표(원천 추가 폼의 도움말이 하드코딩 대신 쓴다).
- `src/cli/doctor.ts`: 기존 `for (const s of sources)` 루프에서 cloudwatch·cli-template 이면 `cliStatusOf(app, s, cenv)` 로 섹션 `"관측 CLI"` 항목을 `add()` 한다(기존 `add(section, name, level, detail)` 패턴).
  - missing → `warn`(`!`): `"<cli> 을 이 PC 에서 찾지 못했다 — 설치 안내 <installUrl> · 설치 뒤 로그인 <loginCommand>(Orbit 은 설치·실행하지 않는다)"`
  - found & loginNeeded → `warn`: `"마지막 읽기·시험이 로그인 실패 — <loginCommand>"`
  - found → `ok`: `"<cli> 찾음 (<path>) — 실행해 보지는 않았다"` · unknown → `info`.
  - 기존 `"관측"` 항목·egress 목록은 그대로 둔다.

### 4. 화면 (`ui/` → `web/`)

- `ui/src/pages/observe-template.tsx`: `export function CliNotice({ cli }: { cli: CliStatus | null })` 추가 — `missing` 이면 `Notice tone="warn"` 에 문구 + 설치 문서 링크(`<a href target="_blank" rel="noreferrer noopener">`) + 로그인 명령 `<code>` + 복사 버튼, `loginNeeded` 면 로그인 명령 + 복사 버튼, `unknown` 이면 info 문구, `found` 이고 로그인 필요 없음이면 아무것도 안 그림. 복사는 `components/common.tsx` `IdChip` 과 같은 방식(`navigator.clipboard.writeText` 실패 시 `toast("복사하지 못했어요", "bad")`, 명령은 `<code>` 로 늘 보여 손으로 복사 가능). 링크·명령은 **API 값만** 쓴다.
- **틀 화면**(요구 R3 의 "틀 카드"): `TemplateVersionPanel` 의 시험 읽기 결과(`TestReport.steps`)에서 `step.code === "cli-missing"` 이면 그 클라우드의 설치 링크·로그인 명령, `"login"` 이면 로그인 명령을 `CliNotice` 로 그 단계 아래에 보인다. 값은 틀 API 응답의 `cliGuides`(server 레인이 `src/web/api/observe-templates.ts` 에 덧붙임)에서만 가져온다.
- `ReadOnlyCloudHelp` 가 선택 prop `guides` 를 받아 `az login`·`gcloud auth login` 하드코딩 대신 `cliGuides` 값을 보인다. `ui/src/pages/observe.tsx:398` 의 하드코딩 문구도 같은 값으로 바꾼다.
- `ui/src/pages/observe.tsx`: 원천 카드에서 `s.problem` Notice 위에 `<CliNotice cli={s.cli ?? null} />`. 타입 `cli?: CliStatus | null` 추가. 이 파일의 줄 길이·평균 길이 제한(`test/observe/ui-structure.test.ts`)을 지킨다.
- 고친 뒤 `npm --prefix ui run build` 로 `web/` 재생성(깨끗한 사본에서 — 도장은 무시된 잡파일까지 해시), `npm --prefix ui run verify` 로 재현 확인.

### 5. 문서

- `.claude/docs/reference/observe.md`: "클라우드 CLI 없음·로그인 필요 안내(ORB-144)" 절 — `cli-guide.ts` 한 곳, 찾기만(`resolveExecutable`, `which`·`versionOf` 금지), 구조화 코드 `problemCode`·`Step.code`, 안내 생성 자식·네트워크 0.

### 기존 패턴과의 관계

- 따름: doctor `add()`·warn=`!`, 서버 파생 필드(`sourcePresence`)·화면은 표시만, fail-closed `OrbitError("HOLD")`, 고정 문구만 저장(stderr 미보관), 테스트 주입점 `injectTool`.
- 벗어남: doctor 의 CLI 찾기에 `which()` 대신 `resolveExecutable` 사용(이유는 §1). 자격 실패를 문자열이 아닌 `problemCode`/`Step.code` 로 남김(새 필드).
- 구현 중 바뀜(Codex r1~델타10): 안내 근거는 "마지막 읽기의 `problemCode`" 가 아니라 실행 결과 `RunOutcome`(`missing·login·keys·permission·ran`)이고, 읽기와 시험 읽기가 모두 원천의 `lastAuth`(원천 공통)·`programRuns`(틀 버전마다) 에 남긴다 — 실행 전에 멈춘 실패·시작 실패·원인 모를 실패(시간 초과·서명 없는 종료 코드)는 근거를 바꾸지 않고, 인증 뒤 실패(응답 해석 실패·권한 부족·응답 직후 ESTOP)는 로그인·설치 안내를 내린다. 다음 페이지의 로그인 실패는 해석 실패로 바뀌어도 로그인 실패로 남는다. 권한 부족은 `permission` 코드(로그인 안내 없음). `aws login` 세션 만료(`LoginRefreshRequired`)·SSO 토큰 만료도 로그인 실패로 읽고, default 방식이 넘긴 환경변수 AWS 키의 거절은 로그인이 아니라 키 문제(`keys`)로 안내한다 — 원천 카드·doctor 모두 키 안내(`keysRejected`, 로그인 명령 없음)를 보인다(델타9). 안내 찾기는 사람이 적용한 틀(`applied`·`enabled`)의 실행 파일만 보고 승인 전(`proposed`) 틀의 경로는 fs 로도 건드리지 않는다. UNC·장치 경로(`\\server\share`·`//host`)는 틀 검사가 거절하고 `findCli` 도 찾지 않는다(찾기만으로 바깥 SMB 연결이 열릴 수 있다 — 델타9). AWS SSO(IAM Identity Center) 세션·토큰 만료는 `sso` 코드로 따로 남기고 `aws sso login [--profile <이름>]` 을 안내한다(`aws login` 으로는 갱신되지 않음 — 델타10, aws 에만).

## 작업 항목

### 레인 `server` (opus)

- `src/observe/cli-guide.ts` 신규(표·문구·`findCli`·`cliStatus`·`loginFailed`·`CliProblemError`)
- `src/observe/types.ts`(`Step.code`, `Source.problemCode`), `transport.ts`(`checked`·`cloudRead`·`templateRead`), `template-verify.ts`(시험 ①·code), `index.ts`(`unreadable`·성공 경로), `store.ts`(`cliStatusOf`·`sourcePresence`), `src/web/api/observe.ts`(`cliGuides`), `src/cli/doctor.ts`("관측 CLI")
- 시험: `test/observe/cli-guide.test.ts`(신규), `test/observe/cli-guide-offline.test.ts`(신규 — 자식·네트워크 0, 설치 경로 없음), `test/observe/observe.test.ts`·`template-verify.test.ts`·`test/doctor/doctor.test.ts` 에 케이스 추가
- `.claude/docs/reference/observe.md`

### 레인 `ui` (sonnet)

- `ui/src/pages/observe-template.tsx`(`CliNotice`, `ReadOnlyCloudHelp guides`), `ui/src/pages/observe.tsx`(카드 연결·타입·398행 문구), `web/**` 재빌드, `test/observe/template-ui.test.ts` 케이스 추가

### 레인 경계 (server 가 내놓고 ui 가 받는 지점)

`GET /api/observe/sources` 응답:

```ts
{ sources: (Source & { secretPresent; secretProblems; cli: CliStatus | null })[],
  cliGuides: Record<"aws" | "az" | "gcloud", { installUrl: string; loginCommand: string }> }
// CliStatus = { cli; state: "found" | "missing" | "unknown"; path: string | null; installUrl: string;
//               loginCommand: string | null; loginNeeded: boolean; message: string }
```

ui 레인은 이 모양을 시험 고정값(fixture)으로 먼저 개발하고, server 레인 머지 뒤 실제 응답으로 한 번 맞춘다. 두 레인은 파일이 겹치지 않는다.

## DoD

| id | 확인할 것 | 프로브 명령 | 기대 | 사람 확인 |
|----|-----------|-------------|------|-----------|
| D1 | 타입 검사 통과 | `npm run typecheck && echo TYPECHECK_OK` | `TYPECHECK_OK` | 아니오 |
| D2 | `cli-guide` 표·판정: aws·az·gcloud 설치 URL 이 모두 https + 공식 호스트 목록, 로그인 명령 3종(aws 는 프로필이면 `--profile <이름>`), PATH 빈 env 에서 missing, 절대 경로 `.exe` 있으면 found, **거부 케이스**: Windows `.cmd` 절대 경로·없는 python 진입 파일은 missing, http·다른 호스트 URL 은 허용 목록 검사가 거절, keys 방식 자격 실패는 로그인 명령 없음, ncloud·nhncloud·ssh 는 `null` | `npx tsx --test --test-reporter=tap test/observe/cli-guide.test.ts` | `# pass N … # fail 0`, N≥8 | 아니오 |
| D3 | 안내 생성 동안 자식 프로세스·네트워크 0 회(`child_process` spawn/spawnSync/execFile 를 `syncBuiltinESMExports` 로 세는 스텁 + `fetch` 스텁 + `injectTool` 카운터), `cli-guide.ts` 에 `child_process`·네트워크 import 없음, `src/` 에 설치 프로그램 길(msiexec·winget·choco·brew/apt/pip install 등) 없음 | `npx tsx --test --test-reporter=tap test/observe/cli-guide-offline.test.ts` | `# pass N … # fail 0`, N≥3 | 아니오 |
| D4 | doctor: aws 없는 PATH 에서 cloudwatch·cli-template 원천에 섹션 "관측 CLI" warn + 설치 URL + 로그인 명령, 가짜 aws 가 있으면 ok 이고 실행 표시 파일이 안 생김, 마지막 읽기가 로그인 실패면 warn + 로그인 명령 | `npx tsx --test --test-reporter=tap test/doctor/doctor.test.ts` | `# pass N … # fail 0`, N≥7 | 아니오 |
| D5 | 읽기 경로: aws 없음 → unreadable + `problemCode "cli-missing"` + 안내 문구, stderr `ExpiredToken` → `problemCode "login"` 이고 stderr 본문은 DB·감사·알림에 없음, 다음 성공 읽기에서 `problemCode null`, `GET /api/observe/sources` 에 `cli`·`cliGuides` | `npx tsx --test --test-reporter=tap test/observe/observe.test.ts` | `# pass N … # fail 0`, N≥52 | 아니오 |
| D6 | 틀 시험: ① ✕ Step 에 `code "cli-missing"`·기존 문구 유지, 로그인 만료 3종 Step 에 `code "login"`, **거부 케이스**: 금고 필드 없음(keys)은 `code` 없음 | `npx tsx --test --test-reporter=tap test/observe/template-verify.test.ts` | `# pass N … # fail 0`, N≥20 | 아니오 |
| D7 | 위반 주입: `cloudRead` 의 로그인 분류 줄(`GUARD:cli-login`)을 지우면 observe 시험이 실패한다 | `f=src/observe/transport.ts; grep -q "GUARD:cli-login" $f \|\| { echo NO_TOKEN; exit 3; }; cp $f $f.bak && sed -i "/GUARD:cli-login/d" $f; npx tsx --test test/observe/observe.test.ts >/dev/null 2>&1; r=$?; mv $f.bak $f; [ $r -ne 0 ] && echo INJECTION_FIRED` | `INJECTION_FIRED` | 아니오 |
| D8 | 위반 주입: `checked()` 의 CLI 없음 코드 줄(`GUARD:cli-missing`)을 지우면 observe 시험이 실패한다 | `f=src/observe/transport.ts; grep -q "GUARD:cli-missing" $f \|\| { echo NO_TOKEN; exit 3; }; cp $f $f.bak && sed -i "/GUARD:cli-missing/d" $f; npx tsx --test test/observe/observe.test.ts >/dev/null 2>&1; r=$?; mv $f.bak $f; [ $r -ne 0 ] && echo INJECTION_FIRED` | `INJECTION_FIRED` | 아니오 |
| D9 | 화면: `CliNotice` 가 missing 이면 설치 링크(https)·로그인 명령·복사 버튼, loginNeeded 면 로그인 명령, found 면 아무것도 안 그림, unknown 은 info, `ReadOnlyCloudHelp` 가 `guides` 값을 보임, 틀 화면 시험 결과의 cli-missing·login 단계 아래 `CliNotice` | `npx tsx --test --test-reporter=tap test/observe/template-ui.test.ts` | `# pass N … # fail 0`, N≥12 | 아니오 |
| D10 | 화면 소스에 로그인 명령 하드코딩 없음(결정 3 — API 값만) | `! grep -rnE "az login\|gcloud auth login\|aws login" ui/src && echo UI_NO_HARDCODED_LOGIN` | `UI_NO_HARDCODED_LOGIN` | 아니오 |
| D11 | 화면 빌드 재현 | `npm --prefix ui run verify && echo UI_VERIFY_OK` | `UI_VERIFY_OK` | 아니오 |
| D12 | 바깥으로 나가는 코드 자리 그대로(새 네트워크 파일 없음) + 문서 링크 호스트는 `cli-guide.ts` 에만·그 파일은 네트워크 없음 | `npx tsx --test --test-reporter=tap test/build/egress.test.ts` | `# pass N … # fail 0`, N≥6 | 아니오 |
| D13 | 관측·doctor 묶음 회귀 | `npx tsx --test --test-concurrency=4 --test-reporter=tap "test/observe/*.test.ts" test/doctor/doctor.test.ts` | `# pass N … # fail 0`, N≥85 | 아니오 |
| D14 | 전체 시험 | `npx tsx --test --test-concurrency=4 --test-reporter=tap "test/**/*.test.ts"` | `# pass N … # fail 0`, N≥162 | 아니오 |
| D15 | 실제 브라우저: aws 가 PATH 에 없는 env 로 띄운 데몬에서 CloudWatch 원천 카드가 읽기 전에 "CLI 없음"·설치 링크·로그인 명령을 보이고, 복사 버튼이 클립보드에 명령을 넣는다(라이트·다크·좁은 폭) | — | 스크린샷 | 예 |

## 리스크

| 되돌리기 비싼 결정 | 완화책 |
|--------------------|--------|
| `Source.problemCode`·`Step.code` 를 저장 JSON 에 새로 넣음 | 둘 다 선택 필드 — 옛 행은 `undefined` 를 `null` 로 읽어 안내만 안 뜬다(문제 문구 `problem` 은 그대로 보임). `connection`·`spec` 밖이라 카드 payload·틀 해시·적용된 카드가 무효화되지 않는다. 마이그레이션 없음 |
| CLI 찾기를 `which()` 가 아닌 `resolveExecutable` 로 | 실제 읽기와 같은 함수라 "doctor 는 있음, 읽기는 못 찾음" 어긋남이 없다. 대신 Windows az·gcloud(.cmd)는 틀 없이 판정 못 하므로 `unknown`(info)로 두어 거짓 `!` 를 막는다 |
| 로그인 만료 판별이 CLI stderr 문구(정규식)에 의존 | 새 규칙을 만들지 않고 ORB-143 에서 시험된 정규식을 `loginFailed()` 로 옮겨 cloudwatch 에도 적용. 못 맞추면 지금처럼 일반 HOLD(fail-closed) 로 끝나고 안내만 빠진다 — "에러 없음"으로 보이는 길은 없다. stderr 본문은 저장·표시하지 않고 코드만 남긴다 |
| 공식 설치 문서 URL 이 바뀌거나 사라짐 | URL 은 `cli-guide.ts` 한 곳 — 한 줄 고치면 doctor·API·화면이 같이 바뀐다. 시험은 https·공식 호스트 목록만 고정(경로까지 접속 확인은 하지 않음 — 오프라인 원칙) |
| `aws login` 은 최신 AWS CLI v2 명령 | 이슈 본문이 정한 명령(결정 범위). 화면은 복사용 문자열일 뿐이고, 설치 문서 링크를 같이 보여 구버전이면 업데이트하도록 안내한다 |
| 안내 생성이 언젠가 자식·네트워크를 부르게 바뀌는 회귀 | D3 시험(스텁 카운터 0)과 D10·설치 경로 금지 grep 이 막는다. `cli-guide.ts` 에 `child_process`·네트워크 import 가 생기면 실패 |
| 화면 빌드 도장 | 깨끗한 사본에서 `npm --prefix ui run build`, D11 `verify` 로 재현 확인 후 `web/` 커밋 |
